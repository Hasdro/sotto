"""Admin-curated email attachments (INT-14b): allow-listed types and size only, agents cannot
upload, company isolation, and the follow-up email carries the chosen file (preview lists it)."""

from __future__ import annotations

import asyncio
from typing import Any

import pytest
from starlette.testclient import TestClient

from sotto_worker.cloud.app import CloudConfig, create_cloud_app
from sotto_worker.cloud.bundle import Seed
from sotto_worker.cloud.scheduler.runner import DAY_MS
from sotto_worker.cloud.store import CloudStore
from tests.cloud.conftest import ORIGIN, SignUp
from tests.cloud.fake_smtp import FakeSmtp
from tests.cloud.test_email import (  # noqa: F401 (fixtures)
    agent,
    draft,
    mclient,
    owner_login,
    sent_via,
    set_org_smtp,
    signup,
    smtp,
)

PDF = b"%PDF-1.7\n" + b"0" * 2000
URL = "/api/v1/company/email/attachments"


def upload(
    c: TestClient, h: dict[str, str], name: str, blob: bytes, kind: str = "application/pdf"
) -> Any:
    return c.put(f"{URL}?name={name}", content=blob, headers={**h, "content-type": kind})


def test_only_allow_listed_types_and_sizes(mclient: TestClient) -> None:  # noqa: F811 - the email app fixtures
    h = signup(mclient, "Acme", "admin@acme.test")
    r = upload(mclient, h, "Brochure 2026.pdf", PDF)
    assert r.status_code == 201, r.text
    assert [a["name"] for a in r.json()["attachments"]] == ["Brochure 2026.pdf"]
    assert (
        upload(mclient, h, "run.exe", b"MZ" + b"0" * 10, "application/octet-stream").status_code
        == 400
    )
    assert upload(mclient, h, "fake.pdf", b"MZ not a pdf").status_code == 400  # bytes lie
    assert upload(mclient, h, "photo.png", PDF, "image/png").status_code == 400
    assert upload(mclient, h, "page.html", b"<html>", "text/html").status_code == 400
    assert upload(mclient, h, "big.pdf", b"%PDF-" + b"0" * (5 * 1024 * 1024)).status_code == 413
    assert upload(mclient, h, "empty.pdf", b"").status_code == 400
    deck = b"PK\x03\x04" + b"0" * 100
    pptx = "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    assert upload(mclient, h, "Deck.pptx", deck, pptx).status_code == 201


def test_agents_cannot_upload_or_delete(mclient: TestClient, store: CloudStore) -> None:  # noqa: F811 - the email app fixtures
    h = signup(mclient, "Acme", "admin@acme.test")
    owner_login(mclient, store)
    set_org_smtp(mclient, h)
    ag = agent(mclient, h)
    assert upload(mclient, ag, "mine.pdf", PDF).status_code == 403
    fid = upload(mclient, h, "Price list.pdf", PDF).json()["attachments"][0]["id"]
    assert mclient.delete(f"{URL}/{fid}", headers=ag).status_code == 403
    assert mclient.get(URL, headers=ag).status_code == 403
    picked = mclient.get("/api/v1/email/attachments", headers=ag).json()["attachments"]
    assert picked == [
        {"id": fid, "name": "Price list.pdf", "mime": "application/pdf", "size": len(PDF)}
    ]


def test_company_isolation(mclient: TestClient, store: CloudStore, smtp: FakeSmtp) -> None:  # noqa: F811 - the email app fixtures
    a = signup(mclient, "Acme", "admin@acme.test")
    b = signup(mclient, "Beta", "admin@beta.test")
    owner_login(mclient, store)
    set_org_smtp(mclient, b)
    fid = upload(mclient, a, "Acme secret.pdf", PDF).json()["attachments"][0]["id"]
    assert mclient.get(URL, headers=b).json()["attachments"] == []
    assert mclient.get("/api/v1/email/attachments", headers=b).json()["attachments"] == []
    assert mclient.delete(f"{URL}/{fid}", headers=b).status_code == 404
    r = mclient.post(
        "/api/v1/email/send",
        json={**draft(), "attachments": [fid], "confirm": True, "idempotency_key": "beta-steal-1"},
        headers=b,
    )
    assert r.status_code == 400
    assert not smtp.inbox
    assert len(store._q("SELECT id FROM email_attachments WHERE company_id IS NOT NULL")) == 1


def test_the_email_carries_the_chosen_attachment(
    mclient: TestClient,  # noqa: F811 - the email app fixtures
    smtp: FakeSmtp,  # noqa: F811
    store: CloudStore,
) -> None:
    h = signup(mclient, "Acme", "admin@acme.test")
    owner_login(mclient, store)
    set_org_smtp(mclient, h)
    fid = upload(mclient, h, "Proposal.pdf", PDF).json()["attachments"][0]["id"]
    ag = agent(mclient, h)
    p = mclient.post("/api/v1/email/preview", json={**draft(), "attachments": [fid]}, headers=ag)
    assert p.status_code == 200, p.text
    assert p.json()["attachments"] == [{"name": "Proposal.pdf", "size": len(PDF)}]
    r = mclient.post(
        "/api/v1/email/send",
        json={**draft(), "attachments": [fid], "confirm": True, "idempotency_key": "call-9-email"},
        headers=ag,
    )
    assert r.status_code == 200, r.text
    got = smtp.inbox[-1].message
    files = [(part.get_filename(), part.get_content()) for part in got.iter_attachments()]
    assert files == [("Proposal.pdf", PDF)]
    audit = store._q("SELECT detail FROM audit WHERE action = 'email.sent'")
    assert "1 attached" in audit[-1]["detail"]
    # The admin can turn attachments off for the org: then a send with one is refused.
    mclient.put("/api/v1/company/features/email_attachments", json={"enabled": False}, headers=h)
    r = mclient.post("/api/v1/email/preview", json={**draft(), "attachments": [fid]}, headers=ag)
    assert r.status_code == 403


# --- issue screenshot uploads: magic bytes, rate limit, serving headers, orphan prune (SEC-07) ---

ISSUES = "/api/v1/issue-attachments"
PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 64
MAGIC = {
    "image/png": PNG,
    "image/jpeg": b"\xff\xd8\xff\xe0" + b"0" * 64,
    "image/gif": b"GIF89a" + b"0" * 64,
    "image/webp": b"RIFF\x10\x00\x00\x00WEBPVP8 " + b"0" * 64,
}


def test_issue_upload_accepts_each_image_magic(client: TestClient, sign_up: SignUp) -> None:
    auth = sign_up()["auth"]
    for kind, blob in MAGIC.items():
        r = client.post(ISSUES, content=blob, headers={**auth, "content-type": kind})
        assert r.status_code == 201, (kind, r.text)
    gif87 = client.post(
        ISSUES, content=b"GIF87a" + b"0" * 8, headers={**auth, "content-type": "image/gif"}
    )
    assert gif87.status_code == 201


@pytest.mark.parametrize(
    "blob", [b"<html><script>alert(1)</script></html>", b"plain text", b"\x89PNG"]
)
def test_issue_upload_rejects_non_image_bytes(
    client: TestClient, sign_up: SignUp, blob: bytes
) -> None:
    auth = sign_up()["auth"]
    r = client.post(ISSUES, content=blob, headers={**auth, "content-type": "image/png"})
    assert r.status_code == 400
    assert r.json()["code"] == "invalid"
    assert r.json()["error"] == "send a valid PNG, JPEG, WebP or GIF image"


def test_issue_upload_rejects_magic_of_another_type(client: TestClient, sign_up: SignUp) -> None:
    auth = sign_up()["auth"]
    for kind in MAGIC:
        other = next(b for k, b in MAGIC.items() if k != kind)
        r = client.post(ISSUES, content=other, headers={**auth, "content-type": kind})
        assert r.status_code == 400, kind
    riff_not_webp = b"RIFF\x10\x00\x00\x00WAVEfmt " + b"0" * 16
    r = client.post(ISSUES, content=riff_not_webp, headers={**auth, "content-type": "image/webp"})
    assert r.status_code == 400


def test_issue_upload_is_limited_per_user(client: TestClient, sign_up: SignUp) -> None:
    a = sign_up("Acme", "admin@acme.test")["auth"]
    b = sign_up("Beta", "admin@beta.test")["auth"]
    for _ in range(10):
        r = client.post(ISSUES, content=PNG, headers={**a, "content-type": "image/png"})
        assert r.status_code == 201, r.text
    r = client.post(ISSUES, content=PNG, headers={**a, "content-type": "image/png"})
    assert r.status_code == 429
    assert r.json()["code"] == "rate_limited"
    ok = client.post(ISSUES, content=PNG, headers={**b, "content-type": "image/png"})
    assert ok.status_code == 201


def test_owner_upload_checks_magic_and_is_limited(owner: TestClient) -> None:
    path = "/api/owner/issue-attachments"
    head = {"origin": ORIGIN, "content-type": "image/png"}
    bad = owner.post(path, content=b"<html>", headers=head)
    assert bad.status_code == 400
    assert bad.json()["code"] == "invalid"
    for _ in range(9):  # the rejected upload above used one slot of the ten
        assert owner.post(path, content=PNG, headers=head).status_code == 201
    assert owner.post(path, content=PNG, headers=head).status_code == 429


def test_issue_get_is_sandboxed_and_inline(client: TestClient, sign_up: SignUp) -> None:
    auth = sign_up()["auth"]
    url = client.post(ISSUES, content=PNG, headers={**auth, "content-type": "image/png"}).json()[
        "url"
    ]
    got = client.get(f"{ISSUES}/{url.rsplit('/', 1)[1]}")
    assert got.status_code == 200
    assert got.headers["content-security-policy"] == "default-src 'none'; sandbox"
    assert got.headers["content-disposition"] == "inline"
    assert got.headers["content-type"] == "image/png"


def test_prune_deletes_only_old_unreferenced_attachments(
    client: TestClient, sign_up: SignUp, store: CloudStore
) -> None:
    auth = sign_up()["auth"]
    day = 24 * 3600 * 1000
    now = 10 * day
    tokens = {n: f"{i:032x}" for i, n in enumerate(["old_orphan", "old_used", "new_orphan"], 1)}
    for name, t in tokens.items():
        store.save_issue_attachment(t, "image/png", PNG)
        age = now - 2 * day if name.startswith("old") else now - 1000
        with store._tx() as db:
            db.execute("UPDATE issue_attachments SET created_at = ? WHERE token = ?", (age, t))
    r = client.post(
        "/api/v1/bug-reports",
        json={
            "title": "Broken",
            "description": "x",
            "screenshot_url": f"{ORIGIN}{ISSUES}/{tokens['old_used']}",
        },
        headers={**auth, "origin": ORIGIN},
    )
    assert r.status_code == 201, r.text
    assert store.prune_orphan_issue_attachments(now - day) == 1
    assert store.issue_attachment(tokens["old_orphan"]) is None
    assert store.issue_attachment(tokens["old_used"]) is not None
    assert store.issue_attachment(tokens["new_orphan"]) is not None


def test_prune_job_runs_daily_through_the_scheduler(store: CloudStore, seed: Seed) -> None:
    app = create_cloud_app(CloudConfig(public_origin=ORIGIN, static_dir=None), store, seed)
    assert app.scheduler is not None
    job = app.scheduler.jobs["orphan_attachments_prune"]
    assert job.every_ms == DAY_MS
    now = 10 * DAY_MS
    store.save_issue_attachment("a" * 32, "image/png", PNG)
    with store._tx() as db:
        db.execute("UPDATE issue_attachments SET created_at = ?", (now - 2 * DAY_MS,))
    assert "orphan_attachments_prune" in asyncio.run(app.scheduler.tick(now))["jobs"]
    assert store.issue_attachment("a" * 32) is None


def test_prune_keeps_owner_route_attachments(
    client: TestClient, sign_up: SignUp, owner: TestClient, store: CloudStore
) -> None:
    auth = sign_up()["auth"]
    app_url = client.post(
        ISSUES, content=PNG, headers={**auth, "content-type": "image/png"}
    ).json()["url"]
    owner_url = owner.post(
        "/api/owner/issue-attachments",
        content=PNG,
        headers={"origin": ORIGIN, "content-type": "image/png"},
    ).json()["url"]
    app_token, owner_token = (u.rsplit("/", 1)[1] for u in (app_url, owner_url))
    assert not app_token.startswith("o-")
    assert owner_token.startswith("o-")
    day = 24 * 3600 * 1000
    with store._tx() as db:
        db.execute("UPDATE issue_attachments SET created_at = 1")
    got = client.get(f"{ISSUES}/{owner_token}")
    assert got.status_code == 200
    assert got.headers["content-security-policy"] == "default-src 'none'; sandbox"
    assert got.headers["content-disposition"] == "inline"
    assert store.prune_orphan_issue_attachments(day) == 1
    assert store.issue_attachment(app_token) is None
    assert store.issue_attachment(owner_token) is not None


def test_app_route_never_makes_owner_prefixed_tokens(client: TestClient, sign_up: SignUp) -> None:
    auth = sign_up()["auth"]
    for _ in range(8):
        r = client.post(ISSUES, content=PNG, headers={**auth, "content-type": "image/png"})
        assert not r.json()["url"].rsplit("/", 1)[1].startswith("o-")
