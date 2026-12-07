"""D-147: every platform email tries the DB platform mailbox (the owner console's Account view)
first, then email.json; with neither, nothing is sent and the path says so. One pair of tests per
path: only the DB mailbox (a fake SMTP send) → the email goes out; no mailbox → nothing is sent.
The sign-up invite has its own pair in test_signup_approve_invite.py."""

from __future__ import annotations

import asyncio
import time
from collections.abc import Callable, Iterator

import pytest
from starlette.testclient import TestClient

from sotto_worker.adapters.email.smtp import Outgoing, SmtpAccount
from sotto_worker.cloud.app import CloudConfig, create_cloud_app
from sotto_worker.cloud.bundle import Seed
from sotto_worker.cloud.coach import CoachStore
from sotto_worker.cloud.coach.store import HOUR_MS
from sotto_worker.cloud.outbox import CloudOutbox
from sotto_worker.cloud.store import CloudStore, Principal, now_ms
from tests.cloud.conftest import ORIGIN, OWNER_EMAIL, OWNER_PASSWORD, PASSWORD, fake_minter

H = {"origin": ORIGIN}
Sent = list[tuple[SmtpAccount, Outgoing]]


class Mail:
    """The app under test with no email.json: a fake SMTP send records what the DB platform
    mailbox would send; `logs` holds the server's log lines."""

    def __init__(self, store: CloudStore, seed: Seed) -> None:
        self.sent: Sent = []
        self.logs: list[str] = []

        async def to_fake(account: SmtpAccount, mail: Outgoing) -> None:
            self.sent.append((account, mail))

        config = CloudConfig(
            public_origin=ORIGIN,
            static_dir=None,
            smtp_sender=to_fake,
            stt_minter=fake_minter,
            log=self.logs.append,
        )
        self.app = create_cloud_app(config, store, seed)
        self.store = store

    def to(self, subject: str) -> list[tuple[str, ...]]:
        return [m.to for _, m in self.sent if m.subject.startswith(subject)]


@pytest.fixture
def mail(store: CloudStore, seed: Seed) -> Mail:
    return Mail(store, seed)


@pytest.fixture
def client(mail: Mail) -> Iterator[TestClient]:
    # The lifespan keeps one event loop, so the outbox's background send can finish.
    with TestClient(mail.app, base_url=ORIGIN) as c:
        yield c


def owner_signed_in(c: TestClient, store: CloudStore) -> None:
    store.create_owner(OWNER_EMAIL, "Owner", OWNER_PASSWORD)
    c.post("/api/owner/login", json={"email": OWNER_EMAIL, "password": OWNER_PASSWORD}, headers=H)
    r = c.post(
        "/api/owner/password",
        json={"current": OWNER_PASSWORD, "new": OWNER_PASSWORD + "-2"},
        headers=H,
    )
    assert r.status_code == 200, r.text


def save_platform_mailbox(c: TestClient) -> None:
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


def signup(c: TestClient, company: str, email: str) -> tuple[dict[str, str], str]:
    """A company and its admin; returns the admin's auth header and the company id."""
    r = c.post(
        "/api/v1/auth/signup",
        json={"company": company, "name": "Ada", "email": email, "password": PASSWORD},
    )
    assert r.status_code in (200, 201), r.text
    return {"authorization": f"Bearer {r.json()['token']}"}, str(r.json()["company"]["id"])


def outbox(mail: Mail) -> CloudOutbox:
    assert mail.app.outbox is not None
    return mail.app.outbox


def run_job(mail: Mail, name: str, now: int) -> None:
    """Runs one scheduler job once, at `now`. `Job.run` returns an Awaitable, and asyncio.run
    takes a coroutine on Python 3.12 and 3.13, so it is awaited inside one (as in 5e4a9c2)."""
    assert mail.app.scheduler is not None
    job = mail.app.scheduler.jobs[name]

    async def once() -> None:
        await job.run(now)

    asyncio.run(once())


def wait_for(cond: Callable[[], bool]) -> None:
    deadline = time.monotonic() + 5
    while not cond() and time.monotonic() < deadline:
        time.sleep(0.02)


def outbox_keys(store: CloudStore, prefix: str) -> list[str]:
    rows = store._q("SELECT idempotency_key FROM outbox WHERE idempotency_key LIKE ?", (prefix,))
    return [str(r["idempotency_key"]) for r in rows]


# --- R2 manager email (escalations) ---------------------------------------------------------------
QUESTION = {"question": "Can I pay in bitcoin?", "transcript_excerpt": "Customer: hi"}


def test_escalation_email_goes_from_the_db_mailbox(client: TestClient, mail: Mail) -> None:
    owner_signed_in(client, mail.store)
    save_platform_mailbox(client)
    h, _company = signup(client, "Alpha", "admin@a.test")
    first = client.post("/api/v1/escalations", json=QUESTION, headers=h)
    assert first.status_code == 201
    assert first.json()["email"] == "queued"
    again = client.post("/api/v1/escalations", json=QUESTION, headers=h)
    assert again.json()["email"] == "duplicate"
    wait_for(lambda: bool(mail.to("Unanswered question")))
    time.sleep(0.1)
    # R2: exactly one manager email, from the DB platform mailbox.
    assert mail.to("Unanswered question") == [("admin@a.test",)]
    account = next(a for a, m in mail.sent if m.subject.startswith("Unanswered question"))
    assert account.from_address == "sales-shield@agn.test"


def test_escalation_with_no_mailbox_sends_nothing_and_says_so(
    client: TestClient, mail: Mail
) -> None:
    h, _company = signup(client, "Alpha", "admin@a.test")
    r = client.post("/api/v1/escalations", json=QUESTION, headers=h)
    assert r.status_code == 201
    assert r.json()["email"] == "no_mailbox"
    assert "escalation email (no platform mailbox)" in mail.logs
    assert outbox_keys(mail.store, "esc-%") == []
    assert mail.sent == []
    # The question still reaches the Inbox (R2 step 5).
    assert len(client.get("/api/v1/escalations", headers=h).json()["items"]) == 1


# --- outbox jobs queued before D-147 ------------------------------------------------------------
def test_an_older_via_mailer_job_goes_from_the_db_mailbox(mail: Mail) -> None:
    c = TestClient(mail.app, base_url=ORIGIN)
    owner_signed_in(c, mail.store)
    save_platform_mailbox(c)
    payload = {"to": "m@a.test", "subject": "Spend alert", "text": "t", "via": "mailer"}
    outbox(mail).enqueue("platform_mail", idempotency_key="spend-old-1", payload=payload, now=1)
    assert asyncio.run(outbox(mail).drain(now_ms())) == 1
    assert mail.to("Spend alert") == [("m@a.test",)]


def test_an_older_job_with_no_mailbox_waits_for_a_retry(mail: Mail) -> None:
    payload = {"to": "m@a.test", "subject": "Spend alert", "text": "t", "via": "mailer"}
    outbox(mail).enqueue("platform_mail", idempotency_key="spend-old-2", payload=payload, now=1)
    assert asyncio.run(outbox(mail).drain(now_ms())) == 0
    row = mail.store._q(
        "SELECT status, last_error FROM outbox WHERE idempotency_key = ?", ("spend-old-2",)
    )
    assert (row[0]["status"], row[0]["last_error"]) == ("pending", "NoMailbox")
    assert mail.sent == []


# --- spend alerts to the owner (ZC-12) ----------------------------------------------------------
def _over_cap(c: TestClient) -> None:
    """A company whose usage crosses a tiny spend cap: the owner gets the 100 % alert."""
    h, company = signup(c, "Alpha", "admin@a.test")
    r = c.put(f"/api/owner/companies/{company}/spend-cap", json={"cap_usd": 0.000001}, headers=H)
    assert r.status_code == 200, r.text
    r = c.post(
        "/api/v1/usage",
        json={
            "call_id": "c1",
            "started_at": now_ms() - 600_000,
            "duration_s": 600,
            "cards": 4,
            "playbook_cards": 0,
            "ai_cards": 4,
            "holding_lines": 0,
            "escalations": 0,
        },
        headers=h,
    )
    assert r.status_code == 200, r.text


def test_spend_alert_goes_from_the_db_mailbox(client: TestClient, mail: Mail) -> None:
    owner_signed_in(client, mail.store)
    save_platform_mailbox(client)
    _over_cap(client)
    wait_for(lambda: any("100 %" in m.subject for _, m in mail.sent))
    alerts = [m for _, m in mail.sent if "100 %" in m.subject]
    assert [m.to for m in alerts] == [(OWNER_EMAIL,)]


def test_spend_alert_with_no_mailbox_is_only_logged(client: TestClient, mail: Mail) -> None:
    owner_signed_in(client, mail.store)
    _over_cap(client)
    assert any(line.startswith("spend alert (no platform mailbox)") for line in mail.logs)
    assert outbox_keys(mail.store, "spend-%") == []
    assert mail.sent == []


# --- coach review reminders (V3) ----------------------------------------------------------------
def _due_reminder(store: CloudStore) -> int:
    t = now_ms()
    company_id, admin_id = store.signup(
        company="Alpha", name="Ada", email="admin@a.test", password=PASSWORD
    )
    who = Principal(admin_id, company_id, "admin", None, "admin@a.test", "Ada")
    CoachStore(store, clock=lambda: t).enqueue_review(who, "call-rem", 120, now=t)
    return t + 25 * HOUR_MS


def test_coach_reminder_goes_from_the_db_mailbox(mail: Mail) -> None:
    c = TestClient(mail.app, base_url=ORIGIN)
    owner_signed_in(c, mail.store)
    save_platform_mailbox(c)
    due = _due_reminder(mail.store)
    run_job(mail, "coach_review_reminders", due)
    assert mail.to("Pending post-call coach review") == [("admin@a.test",)]


def test_coach_reminder_with_no_mailbox_sends_nothing(mail: Mail) -> None:
    due = _due_reminder(mail.store)
    run_job(mail, "coach_review_reminders", due)
    assert "coach email (no platform mailbox): Pending post-call coach review" in mail.logs
    assert mail.sent == []


# --- coaching digest (T-081): the preview and the weekly job ------------------------------------
def test_coaching_digest_goes_from_the_db_mailbox(client: TestClient, mail: Mail) -> None:
    owner_signed_in(client, mail.store)
    save_platform_mailbox(client)
    h, _company = signup(client, "Alpha", "admin@a.test")
    r = client.post("/api/v1/coaching/digest/preview", headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["sent"] is True
    weekly = client.put("/api/v1/coaching/digest", json={"weekly": True}, headers=h)
    assert weekly.status_code == 200, weekly.text
    run_job(mail, "coaching_weekly_digest", now_ms() + 8 * 24 * HOUR_MS)
    digests = [m for _, m in mail.sent if m.to == ("admin@a.test",) and "coaching" in m.subject]
    assert len(digests) == 2  # the preview, then the weekly email


def test_coaching_digest_with_no_mailbox_says_not_sent(client: TestClient, mail: Mail) -> None:
    h, _company = signup(client, "Alpha", "admin@a.test")
    r = client.post("/api/v1/coaching/digest/preview", headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["sent"] is False
    weekly = client.put("/api/v1/coaching/digest", json={"weekly": True}, headers=h)
    assert weekly.status_code == 200, weekly.text
    run_job(mail, "coaching_weekly_digest", now_ms() + 8 * 24 * HOUR_MS)
    assert mail.sent == []
