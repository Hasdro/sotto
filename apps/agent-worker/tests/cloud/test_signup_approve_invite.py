"""SS-102: approving a sign-up sends the first admin's invite when none went out yet (the owner's
"Send test sign-up" creates one without an invite); an invite already sent is not repeated; a
failed send still approves and says so.

D-147: the invite goes from the DB platform mailbox first, then email.json; with neither, nothing
is sent, the answer says "no_mailbox" and no invite stays on record, so the queue can offer
"Send invite" once a mailbox exists."""

from __future__ import annotations

import pytest
from starlette.testclient import TestClient

from sotto_worker.adapters.email.smtp import Outgoing, SmtpAccount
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


def _signed_in(c: TestClient, store: CloudStore) -> TestClient:
    store.create_owner(OWNER_EMAIL, "Owner", OWNER_PASSWORD)
    c.post("/api/owner/login", json={"email": OWNER_EMAIL, "password": OWNER_PASSWORD}, headers=H)
    c.post(
        "/api/owner/password",
        json={"current": OWNER_PASSWORD, "new": OWNER_PASSWORD + "-2"},
        headers=H,
    )
    return c


@pytest.fixture
def smtp_sent() -> list[tuple[SmtpAccount, Outgoing]]:
    return []


@pytest.fixture
def smtp_app(
    store: CloudStore, seed: Seed, smtp_sent: list[tuple[SmtpAccount, Outgoing]]
) -> TestClient:
    """No email.json; a fake SMTP send stands in for the DB platform mailbox once one is saved."""

    async def to_fake(account: SmtpAccount, mail: Outgoing) -> None:
        smtp_sent.append((account, mail))

    config = CloudConfig(public_origin=ORIGIN, static_dir=None, smtp_sender=to_fake)
    return _signed_in(TestClient(create_cloud_app(config, store, seed), base_url=ORIGIN), store)


def _save_platform_mailbox(c: TestClient) -> None:
    r = c.put(
        "/api/owner/smtp",
        json={
            "host": "smtp.example.test",
            "port": 465,
            "username": "platform-login",
            "password": "platform-pass",
            "from_name": "AGN Sales Shield",
            "from_address": "sales-shield@agn.test",
        },
        headers=H,
    )
    assert r.status_code == 200, r.text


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


def test_the_invite_goes_from_the_db_platform_mailbox(
    smtp_app: TestClient, smtp_sent: list[tuple[SmtpAccount, Outgoing]]
) -> None:
    _save_platform_mailbox(smtp_app)
    assert smtp_app.get("/api/owner/signups").json()["mailbox"] is True
    item = _test_signup(smtp_app)
    r = smtp_app.post(f"/api/owner/signups/{item['id']}/approve", json={}, headers=H)
    assert r.status_code == 200
    body = r.json()
    assert body["invite"] == "sent"
    assert body["signups"][0]["invited_at"] is not None
    assert len(smtp_sent) == 1
    account, mail = smtp_sent[0]
    assert account.from_address == "sales-shield@agn.test"
    assert mail.to == (item["email"],)
    assert "/reset-password#token=" in mail.text


def test_with_no_mailbox_approve_sends_nothing_and_says_so(
    smtp_app: TestClient, store: CloudStore, smtp_sent: list[tuple[SmtpAccount, Outgoing]]
) -> None:
    assert smtp_app.get("/api/owner/signups").json()["mailbox"] is False
    item = _test_signup(smtp_app)
    r = smtp_app.post(f"/api/owner/signups/{item['id']}/approve", json={}, headers=H)
    assert r.status_code == 200
    body = r.json()
    assert body["invite"] == "no_mailbox"
    row = body["signups"][0]
    assert row["approved_at"] is not None
    assert row["invited_at"] is None
    assert smtp_sent == []
    # No set-password link was minted and no invite is on record in the audit log.
    assert store._q("SELECT COUNT(*) AS n FROM password_resets")[0]["n"] == 0
    assert not store._q("SELECT 1 FROM audit WHERE action = 'signup.invited'")


def test_send_invite_after_a_mailbox_is_added_keeps_the_first_approval(
    smtp_app: TestClient, store: CloudStore, smtp_sent: list[tuple[SmtpAccount, Outgoing]]
) -> None:
    item = _test_signup(smtp_app)
    first = smtp_app.post(f"/api/owner/signups/{item['id']}/approve", json={}, headers=H).json()
    assert first["invite"] == "no_mailbox"
    approved_at = first["signups"][0]["approved_at"]
    _save_platform_mailbox(smtp_app)
    again = smtp_app.post(f"/api/owner/signups/{item['id']}/approve", json={}, headers=H).json()
    assert again["invite"] == "sent"
    assert again["signups"][0]["approved_at"] == approved_at
    assert len(smtp_sent) == 1
    approvals = store._q("SELECT 1 FROM audit WHERE action = 'owner.signup.approved'")
    assert len(approvals) == 1


def test_a_webhook_signup_with_no_mailbox_leaves_no_invite_on_record(
    smtp_app: TestClient, smtp_sent: list[tuple[SmtpAccount, Outgoing]]
) -> None:
    secret = smtp_app.post("/api/owner/signups/secret", json={}, headers=H).json()["secret"]
    form = {"company": "Lead Co", "name": "Lee", "email": "new@lead.test"}
    hook = smtp_app.post(HOOK, json=form, headers={"X-AGN-Signup-Secret": secret})
    assert hook.status_code == 201
    item = smtp_app.get("/api/owner/signups").json()["signups"][0]
    assert item["invited_at"] is None
    assert smtp_sent == []
    _save_platform_mailbox(smtp_app)
    r = smtp_app.post(f"/api/owner/signups/{item['id']}/approve", json={}, headers=H)
    assert r.json()["invite"] == "sent"
    assert len(smtp_sent) == 1


def test_a_webhook_invite_that_fails_is_tried_again_on_approve(
    app: TestClient, mailer: Mailer
) -> None:
    secret = app.post("/api/owner/signups/secret", json={}, headers=H).json()["secret"]
    mailer.fail = True
    form = {"company": "Lead Co", "name": "Lee", "email": "new@lead.test"}
    assert app.post(HOOK, json=form, headers={"X-AGN-Signup-Secret": secret}).status_code == 201
    item = app.get("/api/owner/signups").json()["signups"][0]
    assert item["invited_at"] is None
    mailer.fail = False
    r = app.post(f"/api/owner/signups/{item['id']}/approve", json={}, headers=H)
    assert r.json()["invite"] == "sent"
    assert len(mailer.sent) == 1
