"""Owner console screenshot upload (POST /api/owner/issue-attachments, QUAL-02)."""

from __future__ import annotations

from starlette.testclient import TestClient

from sotto_worker.cloud.app import CloudConfig, create_cloud_app
from sotto_worker.cloud.bundle import Seed
from sotto_worker.cloud.store import CloudStore
from tests.cloud.conftest import ORIGIN, OWNER_EMAIL, OWNER_PASSWORD, SignUp

OWNER_ORIGIN = "https://owner.cloud.example.com"
PNG_1PX = bytes.fromhex(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489"
    "0000000a49444154789c6360000000020001e221bc330000000049454e44ae426082"
)


JPEG_MIN = b"\xff\xd8\xff\xe0" + b"0" * 16


def _split_clients(store: CloudStore, seed: Seed) -> tuple[TestClient, TestClient]:
    """Build (app_client, signed_in_owner_client) with separate app and owner origins."""
    config = CloudConfig(
        public_origin=ORIGIN, owner_origin=OWNER_ORIGIN, static_dir=None, secure_cookies=False
    )
    app = create_cloud_app(config, store, seed)
    on_app = TestClient(app, base_url=ORIGIN)
    on_owner = TestClient(app, base_url=OWNER_ORIGIN)
    store.create_owner(OWNER_EMAIL, "Owner", OWNER_PASSWORD)
    login = on_owner.post(
        "/api/owner/login",
        json={"email": OWNER_EMAIL, "password": OWNER_PASSWORD},
        headers={"origin": OWNER_ORIGIN},
    )
    assert login.status_code == 200, login.text
    changed = on_owner.post(
        "/api/owner/password",
        json={"current": OWNER_PASSWORD, "new": OWNER_PASSWORD + "-2"},
        headers={"origin": OWNER_ORIGIN},
    )
    assert changed.status_code == 200, changed.text
    return on_app, on_owner


def test_owner_issue_attachment_upload_succeeds_and_serves_publicly(
    store: CloudStore, seed: Seed
) -> None:
    on_app, on_owner = _split_clients(store, seed)
    r = on_owner.post(
        "/api/owner/issue-attachments",
        content=PNG_1PX,
        headers={"origin": OWNER_ORIGIN, "content-type": "image/png"},
    )
    assert r.status_code == 201, r.text
    url: str = r.json()["url"]
    assert url.startswith(f"{ORIGIN}/api/v1/issue-attachments/")
    token = url.rsplit("/", 1)[1]
    assert token.startswith("o-")
    assert len(token) == 34
    assert store.issue_attachment(token) == ("image/png", PNG_1PX)

    got = on_app.get(f"/api/v1/issue-attachments/{token}")
    assert got.status_code == 200
    assert got.content == PNG_1PX
    assert got.headers["content-type"] == "image/png"


def test_owner_issue_attachment_rejects_mismatched_origin(store: CloudStore, seed: Seed) -> None:
    _on_app, on_owner = _split_clients(store, seed)
    for bad_origin in ("https://evil.test", ORIGIN):
        r = on_owner.post(
            "/api/owner/issue-attachments",
            content=PNG_1PX,
            headers={"origin": bad_origin, "content-type": "image/png"},
        )
        assert r.status_code == 403, r.text
        assert r.json()["code"] == "origin"


def test_owner_issue_attachment_requires_owner_cookie(
    store: CloudStore, seed: Seed, sign_up: SignUp
) -> None:
    config = CloudConfig(
        public_origin=ORIGIN, owner_origin=OWNER_ORIGIN, static_dir=None, secure_cookies=False
    )
    anon_owner = TestClient(create_cloud_app(config, store, seed), base_url=OWNER_ORIGIN)
    r = anon_owner.post(
        "/api/owner/issue-attachments",
        content=PNG_1PX,
        headers={"origin": OWNER_ORIGIN, "content-type": "image/png"},
    )
    assert r.status_code == 401
    assert r.json()["code"] == "signed_out"

    admin = sign_up()
    bearer_only = anon_owner.post(
        "/api/owner/issue-attachments",
        content=PNG_1PX,
        headers={**admin["auth"], "origin": OWNER_ORIGIN, "content-type": "image/png"},
    )
    assert bearer_only.status_code == 401


def test_owner_issue_attachment_rejects_non_owner_host(store: CloudStore, seed: Seed) -> None:
    on_app, on_owner = _split_clients(store, seed)
    r = on_app.post(
        "/api/owner/issue-attachments",
        content=PNG_1PX,
        headers={"origin": ORIGIN, "content-type": "image/png"},
    )
    assert r.status_code == 404

    for k, v in on_owner.cookies.items():
        on_app.cookies.set(k, v)
    with_cookie = on_app.post(
        "/api/owner/issue-attachments",
        content=PNG_1PX,
        headers={"origin": ORIGIN, "content-type": "image/png"},
    )
    assert with_cookie.status_code == 404


def test_owner_issue_attachment_validates_type_empty_and_size(owner: TestClient) -> None:
    ok = owner.post(
        "/api/owner/issue-attachments",
        content=JPEG_MIN,
        headers={"origin": ORIGIN, "content-type": "image/jpeg"},
    )
    assert ok.status_code == 201, ok.text
    assert ok.json()["url"].startswith(f"{ORIGIN}/api/v1/issue-attachments/")

    bad_type = owner.post(
        "/api/owner/issue-attachments",
        content=b"not an image",
        headers={"origin": ORIGIN, "content-type": "text/plain"},
    )
    assert bad_type.status_code == 400

    json_type = owner.post(
        "/api/owner/issue-attachments",
        content=b"{}",
        headers={"origin": ORIGIN, "content-type": "application/json"},
    )
    assert json_type.status_code == 400

    empty = owner.post(
        "/api/owner/issue-attachments",
        content=b"",
        headers={"origin": ORIGIN, "content-type": "image/png"},
    )
    assert empty.status_code == 400

    too_big = owner.post(
        "/api/owner/issue-attachments",
        content=b"x" * (5 * 1024 * 1024 + 1),
        headers={"origin": ORIGIN, "content-type": "image/png"},
    )
    assert too_big.status_code == 413


def test_other_mutating_owner_routes_still_require_json(owner: TestClient) -> None:
    r = owner.post(
        "/api/owner/companies",
        content=PNG_1PX,
        headers={"origin": ORIGIN, "content-type": "image/png"},
    )
    assert r.status_code == 415
    assert r.json()["code"] == "json"


def test_owner_console_uploaders_use_owner_issue_attachments(client: TestClient) -> None:
    # SS-208: both pages share one uploader, in report-issue.js.
    for path in ("/owner/report-issue.js",):
        js = client.get(path)
        assert js.status_code == 200
        shot_block = js.text[js.text.index("async function upload(") :].split(
            "async function submit("
        )[0]
        assert "attachIssueShot(file)" in shot_block
        assert "/api/v1/issue-attachments" not in shot_block
    shared = client.get("/owner/shared.js").text
    assert 'fetch("/api/owner/issue-attachments"' in shared
    assert "/api/v1/issue-attachments" not in shared
