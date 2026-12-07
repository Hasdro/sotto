"""PERF-04: one pooled outbound client per cloud app, closed in lifespan and safe without it."""

from __future__ import annotations

from typing import Any

import httpx
import httpx2
import pytest
from starlette.testclient import TestClient

from sotto_worker.cloud import github as github_mod
from sotto_worker.cloud.app import CloudConfig, create_cloud_app, list_models, mint_stt_token
from sotto_worker.cloud.bundle import Seed
from sotto_worker.cloud.owner import platform as platform_mod
from sotto_worker.cloud.store import CloudStore
from tests.cloud.conftest import ORIGIN, OWNER_EMAIL, OWNER_PASSWORD
from tests.cloud.llm_mock import TINY_BODY, stream_intake

H = {"origin": ORIGIN}


@pytest.fixture(autouse=True)
def _real_list_models(monkeypatch: pytest.MonkeyPatch) -> None:
    """conftest's _no_vendor_calls fakes list_models for every cloud test; these tests drive the
    real one through a mock transport, so no vendor is reached."""
    monkeypatch.setattr("sotto_worker.cloud.app.list_models", list_models)


def _sign_up_admin(client: TestClient, store: CloudStore, email: str = "admin@acme.test") -> str:
    r = client.post(
        "/api/v1/auth/signup",
        json={
            "company": "Acme",
            "name": "Ada Admin",
            "email": email,
            "password": "-".join(["correct", "horse", "battery"]),
            "device": {"id": "dev-1", "platform": "web", "label": "Chrome"},
        },
    )
    assert r.status_code == 201, r.text
    body = r.json()
    with store._tx() as db:
        db.execute(
            "UPDATE signups SET approved_at = 1 WHERE company_id = ?", (body["company"]["id"],)
        )
    return str(body["token"])


def _login_owner(client: TestClient, store: CloudStore) -> None:
    store.create_owner(OWNER_EMAIL, "Owner", OWNER_PASSWORD)
    r = client.post(
        "/api/owner/login",
        json={"email": OWNER_EMAIL, "password": OWNER_PASSWORD},
        headers=H,
    )
    assert r.status_code == 200, r.text
    r = client.post(
        "/api/owner/password",
        json={"current": OWNER_PASSWORD, "new": OWNER_PASSWORD + "-2"},
        headers=H,
    )
    assert r.status_code == 200, r.text


def _setup_keys_and_github(client: TestClient, store: CloudStore) -> tuple[dict[str, str], str]:
    _login_owner(client, store)
    tok = _sign_up_admin(client, store)
    auth = {"authorization": f"Bearer {tok}"}
    # Seeded in the store, not through PUT /api/owner/keys: saving a key there also tests it with
    # the vendor (SS-207), and these tests count every outbound request after setup.
    owner = _existing_owner(store)
    for env_name, val in (
        ("DEEPSEEK_API_KEY", "sk-ds-" + "p" * 30),
        ("GROQ_API_KEY", "gsk_" + "p" * 30),
        ("ASSEMBLYAI_API_KEY", "aai-" + "q" * 20),
        ("SPEECHMATICS_API_KEY", "sm_" + "r" * 20),
    ):
        platform_mod.set_key(store, owner, env_name, val, ip="")
    assert (
        client.put(
            "/api/owner/github",
            json={"repo": "agn-it/test-reports", "token": "gh_test_" + "x" * 20},
            headers=H,
        ).status_code
        == 200
    )
    cid = str(client.get("/api/v1/me", headers=auth).json()["company"]["id"])
    return auth, cid


def _spy_clients(
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[list[httpx2.AsyncClient], list[httpx.AsyncClient]]:
    seen_v2: list[httpx2.AsyncClient] = []
    seen_v1: list[httpx.AsyncClient] = []
    orig_v2 = httpx2.AsyncClient.__init__
    orig_v1 = httpx.AsyncClient.__init__

    def track_v2(self: httpx2.AsyncClient, *args: Any, **kwargs: Any) -> None:
        orig_v2(self, *args, **kwargs)
        seen_v2.append(self)

    def track_v1(self: httpx.AsyncClient, *args: Any, **kwargs: Any) -> None:
        orig_v1(self, *args, **kwargs)
        seen_v1.append(self)

    monkeypatch.setattr(httpx2.AsyncClient, "__init__", track_v2)
    monkeypatch.setattr(httpx.AsyncClient, "__init__", track_v1)
    return seen_v2, seen_v1


class _UnifiedUpstream:
    """One mock transport handler serving LLM proxy, STT mint, list_models, and GitHub."""

    def __init__(self) -> None:
        self.requests: list[httpx2.Request] = []
        self.aai_reply = "aai-live-1"
        self.sm_reply = "sm-live-1"

    def __call__(self, request: httpx2.Request) -> httpx2.Response:
        self.requests.append(request)
        host = request.url.host
        path = request.url.path
        if host == "streaming.assemblyai.com" and path == "/v3/token":
            return httpx2.Response(200, json={"token": self.aai_reply})
        if host == "mp.speechmatics.com" and path == "/v1/api_keys":
            return httpx2.Response(200, json={"key_value": self.sm_reply})
        if path.endswith("/models"):
            return httpx2.Response(200, json={"data": [{"id": "models/m-alpha"}, {"id": "m-beta"}]})
        if host == "api.github.com" and request.method == "GET" and path.startswith("/repos/"):
            return httpx2.Response(200, json={"full_name": path.removeprefix("/repos/")})
        if host == "api.github.com" and request.method == "POST" and path.endswith("/issues"):
            return httpx2.Response(
                201,
                json={"html_url": "https://github.com/agn-it/test-reports/issues/42", "number": 42},
            )
        if path.endswith("/chat/completions"):
            return httpx2.Response(
                200, headers={"content-type": "text/event-stream"}, content=TINY_BODY
            )
        return httpx2.Response(404, json={"error": f"unhandled {request.method} {request.url}"})


def test_one_shared_client_serves_all_outbound_paths_and_closes_on_lifespan_exit(
    store: CloudStore, seed: Seed, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen_v2, seen_v1 = _spy_clients(monkeypatch)
    upstream = _UnifiedUpstream()
    config = CloudConfig(
        public_origin=ORIGIN,
        static_dir=None,
        llm_transport=httpx2.MockTransport(upstream),
    )
    app = create_cloud_app(config, store, seed)
    assert seen_v2 == []
    assert seen_v1 == []
    assert app.http_client is None

    with TestClient(app, base_url=ORIGIN) as client:
        assert len(seen_v2) == 1
        assert seen_v1 == []
        pool_client = seen_v2[0]
        assert app.http_client is pool_client
        assert not pool_client.is_closed
        assert pool_client.timeout == httpx2.Timeout(10.0)

        auth, cid = _setup_keys_and_github(client, store)

        # 1. LLM proxy (/api/v1/llm/stream -> make_llm(..., http_client=...))
        r_llm = stream_intake(client, auth)
        assert r_llm.status_code == 200, r_llm.text
        assert "data: [DONE]" in r_llm.text

        # 2. STT mint (app route + owner key test)
        r_aai = client.post("/api/v1/stt-token/assemblyai", headers=auth)
        assert r_aai.status_code == 200, r_aai.text
        assert r_aai.json() == {"token": upstream.aai_reply, "param": "token", "ttl_s": 60}

        r_sm = client.post("/api/v1/stt-token/speechmatics", headers=auth)
        assert r_sm.status_code == 200, r_sm.text
        assert r_sm.json() == {"token": upstream.sm_reply, "param": "jwt", "ttl_s": 60}

        r_stt_test = client.post("/api/owner/keys/ASSEMBLYAI_API_KEY/test", json={}, headers=H)
        assert r_stt_test.status_code == 200, r_stt_test.text
        assert r_stt_test.json()["result"]["ok"] is True

        # 3. list_models (platform key test + custom provider test)
        r_models = client.post("/api/owner/keys/GROQ_API_KEY/test", json={}, headers=H)
        assert r_models.status_code == 200, r_models.text
        assert r_models.json()["result"] == {"ok": True, "detail": "2 models available"}

        cp = client.post(
            f"/api/owner/companies/{cid}/providers",
            json={
                "name": "Acme LLM",
                "base_url": "https://llm.acme.test/v1",
                "credential": "sk-acme-" + "k" * 20,
            },
            headers=H,
        )
        assert cp.status_code == 201, cp.text
        r_cp_test = client.post(
            f"/api/owner/companies/{cid}/providers/{cp.json()['id']}/test", json={}, headers=H
        )
        assert r_cp_test.status_code == 200, r_cp_test.text
        assert r_cp_test.json()["result"]["discovered_models"] == ["m-alpha", "m-beta"]

        # 4. GitHub (test_repo + create_issue + bug report submit, transport is None)
        r_gh_test = client.post("/api/owner/github/test", json={}, headers=H)
        assert r_gh_test.status_code == 200, r_gh_test.text
        assert r_gh_test.json()["ok"] is True

        r_gh_issue = client.post(
            "/api/owner/github/issues",
            json={"title": "Pool issue", "body": "Details", "page_url": "/owner"},
            headers=H,
        )
        assert r_gh_issue.status_code == 201, r_gh_issue.text
        assert r_gh_issue.json()["issue_number"] == 42

        r_bug = client.post(
            "/api/v1/bug-reports",
            json={"title": "Bug", "description": "Desc", "page_url": "/app"},
            headers=auth,
        )
        assert r_bug.status_code == 201, r_bug.text
        r_submit = client.post(
            f"/api/owner/bug-reports/{r_bug.json()['id']}/submit", json={}, headers=H
        )
        assert r_submit.status_code == 200, r_submit.text
        assert r_submit.json()["issue_number"] == 42

        # Exactly ONE client served all four callers without opening a second client.
        assert seen_v2 == [pool_client]
        assert seen_v1 == []
        assert not pool_client.is_closed
        hosts = {req.url.host for req in upstream.requests}
        assert {
            "streaming.assemblyai.com",
            "mp.speechmatics.com",
            "llm.acme.test",
            "api.github.com",
        } <= hosts

    # Lifespan exit closes the shared client.
    assert pool_client.is_closed


def test_default_client_uses_spec_timeout_and_limits(store: CloudStore, seed: Seed) -> None:
    app = create_cloud_app(CloudConfig(public_origin=ORIGIN, static_dir=None), store, seed)
    assert app.http_client is None
    with TestClient(app, base_url=ORIGIN):
        pool_client = app.http_client
        assert pool_client is not None
        assert not pool_client.is_closed
        assert pool_client.timeout == httpx2.Timeout(10.0)
        assert isinstance(pool_client._transport, httpx2.AsyncHTTPTransport)
        pool = pool_client._transport._pool
        assert pool._max_connections == 200
        assert pool._max_keepalive_connections == 50
        assert pool._keepalive_expiry == 120.0
    assert pool_client.is_closed


def test_testclient_without_with_does_not_leave_open_client(
    store: CloudStore, seed: Seed, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen_v2, seen_v1 = _spy_clients(monkeypatch)
    upstream = _UnifiedUpstream()
    config = CloudConfig(
        public_origin=ORIGIN,
        static_dir=None,
        llm_transport=httpx2.MockTransport(upstream),
    )
    app = create_cloud_app(config, store, seed)
    client = TestClient(app, base_url=ORIGIN)

    # Non-outbound calls without lifespan never even construct an outbound client.
    assert client.get("/healthz").status_code == 200
    auth, _cid = _setup_keys_and_github(client, store)
    assert seen_v2 == []
    assert seen_v1 == []
    assert app.http_client is None

    # Outbound calls without lifespan lazily scope a client and close it before returning.
    assert stream_intake(client, auth).status_code == 200
    assert client.post("/api/v1/stt-token/assemblyai", headers=auth).status_code == 200
    assert client.post("/api/owner/keys/GROQ_API_KEY/test", json={}, headers=H).status_code == 200
    assert client.post("/api/owner/github/test", json={}, headers=H).status_code == 200
    assert (
        client.post(
            "/api/owner/github/issues",
            json={"title": "No lifespan", "body": "Body", "page_url": "/owner"},
            headers=H,
        ).status_code
        == 201
    )

    assert app.http_client is None
    assert len(seen_v2) == 5
    assert seen_v1 == []
    assert all(c.is_closed for c in seen_v2)


def test_github_explicit_transport_uses_injected_transport_without_leaking(
    store: CloudStore, seed: Seed, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen_v2, seen_v1 = _spy_clients(monkeypatch)
    llm_upstream = _UnifiedUpstream()
    gh_seen: list[httpx.Request] = []

    def gh_handler(request: httpx.Request) -> httpx.Response:
        gh_seen.append(request)
        if request.method == "GET":
            return httpx.Response(200, json={"full_name": "agn-it/override"})
        return httpx.Response(
            201, json={"html_url": "https://github.com/agn-it/override/issues/9", "number": 9}
        )

    config = CloudConfig(
        public_origin=ORIGIN,
        static_dir=None,
        llm_transport=httpx2.MockTransport(llm_upstream),
        github_transport=httpx.MockTransport(gh_handler),
    )
    app = create_cloud_app(config, store, seed)
    with TestClient(app, base_url=ORIGIN) as client:
        _setup_keys_and_github(client, store)
        assert client.post("/api/owner/github/test", json={}, headers=H).json()["ok"] is True
        r = client.post(
            "/api/owner/github/issues",
            json={"title": "Override", "body": "Body", "page_url": "/owner"},
            headers=H,
        )
        assert r.status_code == 201
        assert r.json()["issue_number"] == 9
        assert len(gh_seen) == 2
        assert llm_upstream.requests == []
        assert len(seen_v2) == 1
        assert all(c.is_closed for c in seen_v1)


@pytest.mark.parametrize("mode", ["http_401", "connect_error"])
def test_shared_client_errors_translate_cleanly_for_stt_models_and_github(
    store: CloudStore, seed: Seed, mode: str
) -> None:
    hits: list[httpx2.Request] = []

    def failing_handler(request: httpx2.Request) -> httpx2.Response:
        hits.append(request)
        if mode == "http_401":
            return httpx2.Response(401, json={"error": "bad key"})
        raise httpx2.ConnectError("offline")

    config = CloudConfig(
        public_origin=ORIGIN,
        static_dir=None,
        llm_transport=httpx2.MockTransport(failing_handler),
    )
    with TestClient(create_cloud_app(config, store, seed), base_url=ORIGIN) as client:
        auth, _cid = _setup_keys_and_github(client, store)
        r_stt = client.post("/api/v1/stt-token/assemblyai", headers=auth)
        assert r_stt.status_code == 502
        assert r_stt.json()["code"] == "vendor"

        r_stt_test = client.post("/api/owner/keys/ASSEMBLYAI_API_KEY/test", json={}, headers=H)
        assert r_stt_test.status_code == 200
        assert r_stt_test.json()["result"]["ok"] is False
        if mode == "http_401":
            assert "401" in r_stt_test.json()["result"]["detail"]

        r_models = client.post("/api/owner/keys/GROQ_API_KEY/test", json={}, headers=H)
        assert r_models.status_code == 200
        assert r_models.json()["result"]["ok"] is False
        if mode == "http_401":
            assert "401" in r_models.json()["result"]["detail"]

        r_gh = client.post("/api/owner/github/test", json={}, headers=H)
        assert r_gh.status_code == 200
        assert r_gh.json()["ok"] is False

    assert len(hits) == 4


async def test_direct_module_helpers_accept_shared_client_without_closing_it(
    store: CloudStore,
) -> None:
    seen: list[str] = []
    expected_tok = "tok-direct-1"

    def handler(request: httpx2.Request) -> httpx2.Response:
        seen.append(f"{request.method} {request.url}")
        if request.url.host == "streaming.assemblyai.com":
            return httpx2.Response(200, json={"token": expected_tok})
        if request.url.path.endswith("/models"):
            return httpx2.Response(200, json={"data": [{"id": "m-1"}]})
        if request.method == "GET":
            return httpx2.Response(200, json={"full_name": "agn-it/repo"})
        return httpx2.Response(
            201, json={"html_url": "https://github.com/agn-it/repo/issues/1", "number": 1}
        )

    store.github_save(
        principal := _owner_principal(store),
        repo="agn-it/repo",
        token="gh_tok_" + "a" * 20,
        ip="127.0.0.1",
    )
    assert principal.role == "owner"

    async with httpx2.AsyncClient(transport=httpx2.MockTransport(handler), timeout=10.0) as shared:
        tok_out = await mint_stt_token("assemblyai", "k", http_client=shared)
        assert tok_out == {"token": expected_tok, "param": "token", "ttl_s": 60}
        models = await list_models(
            "groq", "https://api.groq.com/openai/v1/models", "k", http_client=shared
        )
        assert models == ["m-1"]
        tested = await github_mod.test_repo(store, transport=None, http_client=shared)
        assert tested["ok"] is True
        created = await github_mod.create_issue(
            store, title="Direct", body="Body", transport=None, http_client=shared
        )
        assert created["issue_number"] == 1
        assert not shared.is_closed

    assert shared.is_closed
    assert len(seen) == 4


def _owner_principal(store: CloudStore) -> Any:
    store.create_owner(OWNER_EMAIL, "Owner", OWNER_PASSWORD)
    return _existing_owner(store)


def _existing_owner(store: CloudStore) -> Any:
    from sotto_worker.cloud.store import Principal

    row = store._q("SELECT id, company_id, email, name, role FROM users WHERE role = 'owner'")[0]
    return Principal(
        user_id=str(row["id"]),
        company_id=str(row["company_id"]),
        role=str(row["role"]),
        device_id=None,
        email=str(row["email"]),
        name=str(row["name"]),
    )
