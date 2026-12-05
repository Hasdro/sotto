"""SS-102: approving a sign-up sends the first admin's invite when none went out yet (the owner's
"Send test sign-up" creates one without an invite); an invite already sent is not repeated; a
failed send still approves and says so."""

from __future__ import annotations

import pytest
from starlette.testclient import TestClient

from sotto_worker.cloud.app import CloudConfig, create_cloud_app
from sotto_worker.cloud.bundle import Seed
from sotto_worker.cloud.store import CloudStore
from sotto_worker.outbox import EmailMessage
from tests.cloud.conftest import ORIGIN, OWNER_EMAIL, OWNER_PASSWORD

H = {"origin": ORIGIN}
HOOK = "/hooks/zoho-forms/signup"


class Mailer:
    provider = "test"

    def __init__(self) -> None:
        self.sent: list[EmailMessage] = []
        self.fail = False

    async def send(self, message: EmailMessage, *, idempotency_key: str) -> None:
        if self.fail:
            raise RuntimeError("smtp down")
        self.sent.append(message)


@pytest.fixture
def mailer() -> Mailer:
    return Mailer()


@pytest.fixture
def app(store: CloudStore, seed: Seed, mailer: Mailer) -> TestClient:
    config = CloudConfig(public_origin=ORIGIN, static_dir=None, mailer=mailer)
    c = TestClient(create_cloud_app(config, store, seed), base_url=ORIGIN)
    store.create_owner(OWNER_EMAIL, "Owner", OWNER_PASSWORD)
    c.post("/api/owner/login", json={"email": OWNER_EMAIL, "password": OWNER_PASSWORD}, headers=H)
    c.post(
        "/api/owner/password",
        json={"current": OWNER_PASSWORD, "new": OWNER_PASSWORD + "-2"},
        headers=H,
    )
    return c


def _test_signup(app: TestClient) -> dict[str, object]:
    r = app.post("/api/owner/signups/test", json={}, headers=H)
    assert r.status_code == 201
    return dict(r.json()["signups"][0])


def test_approving_a_signup_with_no_invite_sends_exactly_one(
    app: TestClient, mailer: Mailer
) -> None:
    item = _test_signup(app)
    assert item["invited_at"] is None
    assert mailer.sent == []
    r = app.post(f"/api/owner/signups/{item['id']}/approve", json={}, headers=H)
    assert r.status_code == 200
    body = r.json()
    assert body["invite"] == "sent"
    row = body["signups"][0]
    assert row["approved_at"] is not None
    assert row["invited_at"] is not None
    assert len(mailer.sent) == 1
    assert mailer.sent[0].to == item["email"]
    assert "/reset-password#token=" in mailer.sent[0].text
    # Approving again does not send a second invite.
    r = app.post(f"/api/owner/signups/{item['id']}/approve", json={}, headers=H)
    assert r.json()["invite"] == "already_sent"
    assert len(mailer.sent) == 1


def test_approving_a_signup_that_was_already_invited_sends_none(
    app: TestClient, mailer: Mailer
) -> None:
    secret = app.post("/api/owner/signups/secret", json={}, headers=H).json()["secret"]
    form = {"company": "Lead Co", "name": "Lee", "email": "new@lead.test"}
    assert app.post(HOOK, json=form, headers={"X-AGN-Signup-Secret": secret}).status_code == 201
    assert len(mailer.sent) == 1
    item = app.get("/api/owner/signups").json()["signups"][0]
    assert item["invited_at"] is not None
    r = app.post(f"/api/owner/signups/{item['id']}/approve", json={}, headers=H)
    assert r.status_code == 200
    assert r.json()["invite"] == "already_sent"
    assert r.json()["signups"][0]["approved_at"] is not None
    assert len(mailer.sent) == 1


def test_a_failed_send_still_approves_and_reports_it(
    app: TestClient, store: CloudStore, mailer: Mailer
) -> None:
    item = _test_signup(app)
    mailer.fail = True
    r = app.post(f"/api/owner/signups/{item['id']}/approve", json={}, headers=H)
    assert r.status_code == 200
    body = r.json()
    assert body["invite"] == "failed"
    assert body["signups"][0]["approved_at"] is not None
    assert mailer.sent == []
