"""SEC-03/SEC-10: HttpOnly cookie sessions for the web origin, Origin checks on cookie-authenticated
mutations, the explicit CORS allowlist, the tight CSP and the 60 s speech token."""

from __future__ import annotations

from typing import Any

from starlette.testclient import TestClient

from sotto_worker.cloud import app as cloud_app
from tests.cloud.conftest import ORIGIN, PASSWORD, SignUp

COOKIE = {"x-sotto-transport": "cookie", "origin": ORIGIN}
EVIL = "https://evil.example"
EMAIL = "admin@acme.test"


def login(client: TestClient, headers: dict[str, str] | None = None) -> Any:
    return client.post(
        "/api/v1/auth/login",
        json={"email": EMAIL, "password": PASSWORD, "session": "pair"},
        headers=headers or {},
    )


def set_cookies(r: Any) -> dict[str, str]:
    return {c.split("=", 1)[0]: c for c in r.headers.get_list("set-cookie")}


def test_cookie_login_sets_http_only_cookies_and_no_tokens_in_body(
    client: TestClient, sign_up: SignUp
) -> None:
    sign_up()
    client.cookies.clear()
    r = login(client, COOKIE)
    assert r.status_code == 200, r.text
    body = r.json()
    assert "token" not in body
    assert "refresh_token" not in body
    assert {"access_expires_at", "user", "company", "features"} <= set(body)
    cookies = set_cookies(r)
    access, refresh = cookies["sotto_app"].lower(), cookies["sotto_refresh"].lower()
    for c in (access, refresh):
        assert "httponly" in c
        assert "samesite=lax" in c
        assert "secure" not in c.replace("samesite", "")  # fixture: secure_cookies=False
    assert "path=/api/v1" in access
    assert "max-age=3600" in access
    assert "path=/api/v1/auth/refresh" in refresh
    assert f"max-age={90 * 86400}" in refresh


def test_secure_flag_follows_config(store: Any, seed: Any) -> None:
    from sotto_worker.cloud.app import CloudConfig, create_cloud_app

    config = CloudConfig(public_origin=ORIGIN, static_dir=None, secure_cookies=True)
    c = TestClient(create_cloud_app(config, store, seed), base_url=ORIGIN)
    r = c.post(
        "/api/v1/auth/signup",
        json={"company": "Acme", "name": "Ada", "email": EMAIL, "password": PASSWORD},
        headers=COOKIE,
    )
    assert r.status_code == 201, r.text
    assert "token" not in r.json()
    assert all("; secure" in v.lower() for v in set_cookies(r).values())


def test_bundle_works_via_cookie(client: TestClient, sign_up: SignUp) -> None:
    sign_up()
    client.cookies.clear()
    assert client.get("/api/v1/bundle").status_code == 401
    assert login(client, COOKIE).status_code == 200
    assert client.get("/api/v1/bundle").status_code == 200


def test_refresh_rotates_both_cookies(client: TestClient, sign_up: SignUp) -> None:
    sign_up()
    client.cookies.clear()
    first = login(client, COOKIE)
    old = set_cookies(first)
    r = client.post("/api/v1/auth/refresh", json={}, headers=COOKIE)
    assert r.status_code == 200, r.text
    assert "token" not in r.json()
    assert "refresh_token" not in r.json()
    new = set_cookies(r)
    assert set(new) == {"sotto_app", "sotto_refresh"}
    assert new["sotto_app"] != old["sotto_app"]
    assert new["sotto_refresh"] != old["sotto_refresh"]
    assert client.get("/api/v1/bundle").status_code == 200


def test_refresh_from_cookie_needs_own_origin(client: TestClient, sign_up: SignUp) -> None:
    sign_up()
    client.cookies.clear()
    assert login(client, COOKIE).status_code == 200
    r = client.post("/api/v1/auth/refresh", json={}, headers={"origin": EVIL})
    assert r.status_code == 403
    assert r.json()["code"] == "origin"
    r = client.post("/api/v1/auth/refresh", json={})
    assert r.status_code == 403
    assert r.json()["code"] == "origin"


def test_logout_clears_cookies_and_revokes(client: TestClient, sign_up: SignUp) -> None:
    sign_up()
    client.cookies.clear()
    assert login(client, COOKIE).status_code == 200
    r = client.post("/api/v1/auth/logout", json={}, headers=COOKIE)
    assert r.status_code == 200, r.text
    cleared = set_cookies(r)
    assert set(cleared) == {"sotto_app", "sotto_refresh"}
    assert all("max-age=0" in v.lower() for v in cleared.values())
    assert client.get("/api/v1/bundle").status_code == 401


def test_cross_origin_cookie_post_is_refused(client: TestClient, sign_up: SignUp) -> None:
    sign_up()
    client.cookies.clear()
    assert login(client, COOKIE).status_code == 200
    r = client.post("/api/v1/auth/logout", json={}, headers={"origin": EVIL})
    assert r.status_code == 403
    assert r.json()["code"] == "origin"
    assert "access-control-allow-origin" not in r.headers
    # No Origin at all on a mutation is refused too; a Referer from the own origin is enough.
    assert client.post("/api/v1/auth/logout", json={}).status_code == 403
    assert client.get("/api/v1/bundle").status_code == 200  # the session survived


def test_cross_origin_login_with_cookie_transport_is_refused(
    client: TestClient, sign_up: SignUp
) -> None:
    sign_up()
    client.cookies.clear()
    r = login(client, {"x-sotto-transport": "cookie", "origin": EVIL})
    assert r.status_code == 403
    assert r.json()["code"] == "origin"
    assert "set-cookie" not in r.headers


def test_referer_fallback_when_origin_absent(client: TestClient, sign_up: SignUp) -> None:
    sign_up()
    client.cookies.clear()
    assert login(client, COOKIE).status_code == 200
    r = client.post("/api/v1/auth/logout", json={}, headers={"referer": f"{EVIL}/x"})
    assert r.status_code == 403
    r = client.post("/api/v1/auth/logout", json={}, headers={"referer": f"{ORIGIN}/app"})
    assert r.status_code == 200


def test_llm_stream_cookie_post_checks_origin(client: TestClient, sign_up: SignUp) -> None:
    sign_up()
    client.cookies.clear()
    assert login(client, COOKIE).status_code == 200
    r = client.post("/api/v1/llm/stream", json={}, headers={"origin": EVIL})
    assert r.status_code == 403
    assert r.json()["code"] == "origin"
    r = client.post("/api/v1/llm/stream", json={}, headers={"origin": ORIGIN})
    assert r.status_code != 403 or r.json()["code"] != "origin"


def test_bearer_clients_unchanged(client: TestClient, sign_up: SignUp) -> None:
    sign_up()
    client.cookies.clear()
    r = login(client)
    assert r.status_code == 200
    body = r.json()
    assert body["token"].startswith("sa_")
    assert body["refresh_token"].startswith("sr_")
    assert "set-cookie" not in r.headers
    # Bearer mutations need no Origin header and ignore a foreign one.
    auth = {"authorization": f"Bearer {body['token']}"}
    r = client.post("/api/v1/auth/logout", json={}, headers={**auth, "origin": EVIL})
    assert r.status_code == 200
    assert client.get("/api/v1/bundle", headers=auth).status_code == 401


def test_bearer_wins_over_cookie(client: TestClient, sign_up: SignUp) -> None:
    s = sign_up()
    client.cookies.clear()
    assert login(client, COOKIE).status_code == 200
    r = client.get("/api/v1/bundle", headers={"authorization": "Bearer sa_bogus"})
    assert r.status_code == 401
    assert client.get("/api/v1/bundle", headers=s["auth"]).status_code == 200


def test_cors_allowlist(client: TestClient) -> None:
    r = client.get("/api/v1/health", headers={"origin": EVIL})
    assert "access-control-allow-origin" not in r.headers
    r = client.get("/api/v1/health", headers={"origin": ORIGIN})
    assert r.headers["access-control-allow-origin"] == ORIGIN
    assert r.headers["access-control-allow-credentials"] == "true"
    assert "origin" in r.headers["vary"].lower()
    r = client.get("/api/v1/health")
    assert "access-control-allow-origin" not in r.headers


def test_preflight(client: TestClient) -> None:
    r = client.options("/api/v1/bundle", headers={"origin": EVIL})
    assert r.status_code == 403
    assert "access-control-allow-origin" not in r.headers
    r = client.options(
        "/api/v1/bundle",
        headers={"origin": ORIGIN, "access-control-request-method": "POST"},
    )
    assert r.status_code == 204
    assert r.headers["access-control-allow-origin"] == ORIGIN
    allowed = r.headers["access-control-allow-headers"].lower()
    assert "x-sotto-transport" in allowed
    assert "x-sotto-client" in allowed


def test_configured_origins_are_allowed(store: Any, seed: Any) -> None:
    from sotto_worker.cloud.app import CloudConfig, create_cloud_app

    config = CloudConfig(
        public_origin=ORIGIN,
        static_dir=None,
        allowed_origins=("app://sotto", "chrome-extension://abc"),
    )
    c = TestClient(create_cloud_app(config, store, seed), base_url=ORIGIN)
    for origin in ("app://sotto", "chrome-extension://abc"):
        r = c.get("/api/v1/health", headers={"origin": origin})
        assert r.headers["access-control-allow-origin"] == origin


def test_local_dev_defaults_to_local_origins_only(store: Any, seed: Any) -> None:
    from sotto_worker.cloud.app import CloudConfig, create_cloud_app

    c = TestClient(
        create_cloud_app(CloudConfig(public_origin=None, static_dir=None), store, seed),
        base_url="http://localhost:8788",
    )
    r = c.get("/api/v1/health", headers={"origin": "http://localhost:8788"})
    assert r.headers["access-control-allow-origin"] == "http://localhost:8788"
    assert (
        "access-control-allow-origin"
        not in c.get("/api/v1/health", headers={"origin": EVIL}).headers
    )


def test_csp_connect_src_is_tight() -> None:
    csp = cloud_app.APP_CSP
    connect = next(p for p in csp.split(";") if p.strip().startswith("connect-src"))
    sources = connect.split()
    assert "https:" not in sources
    assert "wss:" not in sources
    assert "*" not in sources
    assert "wss://streaming.assemblyai.com" in connect
    assert "wss://*.speechmatics.com" in connect
    assert "http://127.0.0.1:*" in connect
    assert "http://localhost:*" in connect


def test_csp_extra_is_appended(store: Any, seed: Any, tmp_path: Any) -> None:
    from sotto_worker.cloud.app import CloudConfig, create_cloud_app

    (tmp_path / "index.html").write_text("<html></html>")
    config = CloudConfig(
        public_origin=ORIGIN, static_dir=tmp_path, csp_connect_extra=("https://lan.example",)
    )
    c = TestClient(create_cloud_app(config, store, seed), base_url=ORIGIN)
    csp = c.get("/").headers["content-security-policy"]
    assert "connect-src 'self'" in csp
    assert "https://lan.example" in csp


def test_stt_token_ttl_is_60_seconds() -> None:
    assert cloud_app.STT_TOKEN_TTL_S == 60
