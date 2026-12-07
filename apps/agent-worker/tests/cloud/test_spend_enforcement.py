"""ZC-12 (D-061, T-083 hub lines 1-4): a company at 100 % of its monthly spend cap gets no AGN
platform keys and no STT token; its own BYO keys still work; reporting usage sends the owner one
alert per level; the scheduler carries the spend, routing, key-purge and CSV jobs."""

from __future__ import annotations

import asyncio
import time
from typing import Any

import pytest
from starlette.testclient import TestClient

from sotto_worker.cloud.app import CloudConfig, create_cloud_app
from sotto_worker.cloud.bundle import Seed
from sotto_worker.cloud.metering.store import Metering
from sotto_worker.cloud.store import CloudStore
from sotto_worker.outbox import EmailMessage
from tests.cloud.byo import allow_byo, own_key
from tests.cloud.conftest import ORIGIN, OWNER_EMAIL, SignUp, fake_minter
from tests.cloud.llm_mock import TINY_BODY, Upstream, proxy_client, stream_intake

H = {"origin": ORIGIN}
DEEPSEEK = "sk-ds-" + "p" * 30
AAI = "aai-" + "q" * 20


def _report(
    client: TestClient, s: dict[str, Any], call_id: str, *, duration_s: int = 600, ai_cards: int = 4
) -> None:
    r = client.post(
        "/api/v1/usage",
        json={
            "call_id": call_id,
            "started_at": int(time.time() * 1000) - duration_s * 1000,
            "duration_s": duration_s,
            "cards": ai_cards,
            "playbook_cards": 0,
            "ai_cards": ai_cards,
            "holding_lines": 0,
            "escalations": 0,
        },
        headers=s["auth"],
    )
    assert r.status_code == 200, r.text


def _cap(owner: TestClient, s: dict[str, Any], usd: float | None) -> None:
    cid = s["company"]["id"]
    r = owner.put(f"/api/owner/companies/{cid}/spend-cap", json={"cap_usd": usd}, headers=H)
    assert r.status_code == 200, r.text


@pytest.fixture
def upstream() -> Upstream:
    up = Upstream()
    up.body = TINY_BODY  # a request costs next to nothing, so it never moves a cap by itself
    return up


@pytest.fixture
def client(store: CloudStore, seed: Seed, upstream: Upstream) -> TestClient:
    return proxy_client(store, seed, upstream)


class _Key:
    """What the proxy does for a company right now: the vendor key it used, or None when the
    request was refused as over budget (SEC-01: the bundle never carries keys)."""

    def __init__(self, client: TestClient, upstream: Upstream) -> None:
        self.client, self.upstream = client, upstream

    def __call__(self, s: dict[str, Any]) -> str | None:
        assert self.client.get("/api/v1/bundle", headers=s["auth"]).json()["keys"] == {}
        r = stream_intake(self.client, s["auth"])
        if r.status_code == 402:
            assert r.json()["code"] == "plan_blocked"
            return None
        assert r.status_code == 200, r.text
        return self.upstream.last_auth().removeprefix("Bearer ")


def test_reaching_the_cap_withholds_platform_keys_and_stt_tokens(
    owner: TestClient, sign_up: SignUp, upstream: Upstream
) -> None:
    key = _Key(owner, upstream)
    s = sign_up()
    owner.put("/api/owner/keys/DEEPSEEK_API_KEY", json={"value": DEEPSEEK}, headers=H)
    owner.put("/api/owner/keys/ASSEMBLYAI_API_KEY", json={"value": AAI}, headers=H)
    _cap(owner, s, 1_000.0)
    assert key(s) == DEEPSEEK
    assert owner.post("/api/v1/stt-token/assemblyai", headers=s["auth"]).status_code == 200

    _report(owner, s, "c1")
    _cap(owner, s, 0.000001)  # already over: 100 %
    assert key(s) is None
    r = owner.post("/api/v1/stt-token/assemblyai", headers=s["auth"])
    assert r.status_code == 402
    assert r.json()["code"] == "plan_blocked"

    _cap(owner, s, None)  # no cap: nothing enforced again
    assert key(s) == DEEPSEEK


def test_byo_keys_keep_working_at_the_cap(
    owner: TestClient, sign_up: SignUp, store: CloudStore, upstream: Upstream
) -> None:
    key = _Key(owner, upstream)
    s = sign_up()
    allow_byo(store, s)
    owner.put("/api/owner/keys/ASSEMBLYAI_API_KEY", json={"value": AAI}, headers=H)
    own_deepseek = "sk-ds-" + "c" * 30
    own_aai = "aai-" + "c" * 20
    own_key(store, s, "DEEPSEEK_API_KEY", own_deepseek)
    _report(owner, s, "c1")
    _cap(owner, s, 0.000001)
    assert key(s) == own_deepseek
    # No own STT key: the platform one is withheld.
    assert owner.post("/api/v1/stt-token/assemblyai", headers=s["auth"]).status_code == 402
    own_key(store, s, "ASSEMBLYAI_API_KEY", own_aai)
    assert owner.post("/api/v1/stt-token/assemblyai", headers=s["auth"]).status_code == 200


def test_llm_ledger_enforces_cap_despite_zero_ai_cards_usage_report(
    owner: TestClient, sign_up: SignUp, store: CloudStore, seed: Seed, upstream: Upstream
) -> None:
    key = _Key(owner, upstream)
    s = sign_up()
    owner.put("/api/owner/keys/DEEPSEEK_API_KEY", json={"value": DEEPSEEK}, headers=H)
    owner.put("/api/owner/keys/ASSEMBLYAI_API_KEY", json={"value": AAI}, headers=H)
    _cap(owner, s, 0.01)

    m = Metering(store, seed)
    # Company (BYO) ledger rows must not consume the platform spend cap.
    m.record_llm_usage(
        s["company"]["id"],
        s["user"]["id"],
        "suggest",
        "deepseek",
        "deepseek-flash",
        "company",
        500_000,
        500_000,
    )
    assert key(s) == DEEPSEEK
    assert owner.post("/api/v1/stt-token/assemblyai", headers=s["auth"]).status_code == 200

    # Platform ledger spend crosses $0.01; spoofed usage with ai_cards=0 cannot clear it.
    m.record_llm_usage(
        s["company"]["id"],
        s["user"]["id"],
        "suggest",
        "deepseek",
        "deepseek-flash",
        "platform",
        100_000,
        50_000,
        call_id="c-llm",
    )
    _report(owner, s, "c-llm", duration_s=0, ai_cards=0)
    assert key(s) is None
    r = owner.post("/api/v1/stt-token/assemblyai", headers=s["auth"])
    assert r.status_code == 402
    assert r.json()["code"] == "plan_blocked"


class FakeMailer:
    provider = "fake"

    def __init__(self) -> None:
        self.sent: list[EmailMessage] = []

    async def send(self, message: EmailMessage, *, idempotency_key: str) -> None:
        self.sent.append(message)


def test_usage_sends_the_owner_one_alert_per_level(
    store: CloudStore, seed: Seed, sign_up: SignUp, owner: TestClient
) -> None:
    mailer = FakeMailer()
    config = CloudConfig(
        public_origin=ORIGIN,
        static_dir=None,
        secure_cookies=False,
        stt_minter=fake_minter,
        mailer=mailer,
    )
    mailed = TestClient(create_cloud_app(config, store, seed), base_url=ORIGIN)
    s = sign_up()
    _cap(owner, s, 0.000001)
    _report(mailed, s, "c1")
    _report(mailed, s, "c2")
    assert len(mailer.sent) == 1  # 80 % and 100 % crossed at once: one email, the 100 % one
    assert mailer.sent[0].to == OWNER_EMAIL
    assert "100 %" in mailer.sent[0].subject


def test_usage_without_a_mailbox_only_logs(owner: TestClient, sign_up: SignUp) -> None:
    s = sign_up()
    _cap(owner, s, 0.000001)
    _report(owner, s, "c1")  # no mailer configured: still 200, the alert row is kept


def test_scheduler_carries_the_wave_4_jobs(store: CloudStore, seed: Seed) -> None:
    app = create_cloud_app(CloudConfig(public_origin=ORIGIN, static_dir=None), store, seed)
    assert app.scheduler is not None
    names = set(app.scheduler.jobs)
    assert {
        "spend_cap_check",
        "routing_weekly",
        "key_rotation_purge",
        "zoho_csv_weekly",
        "coaching_weekly_digest",
        "zoho_watch_renewal",
    } <= names
    ran = asyncio.run(app.scheduler.tick())["jobs"]
    assert {"spend_cap_check", "routing_weekly", "key_rotation_purge", "zoho_csv_weekly"} <= set(
        ran
    )


def test_bootstrap_has_the_zoho_source(client: TestClient, sign_up: SignUp) -> None:
    s = sign_up()
    on = client.put(  # off by default (D-076)
        "/api/v1/company/features/playbook_bootstrap", json={"enabled": True}, headers=s["auth"]
    )
    assert on.status_code == 200, on.text
    r = client.get("/api/v1/playbook/bootstrap", headers=s["auth"])
    assert r.status_code == 200, r.text
    assert r.json()["zoho"] is False  # wired, but this person has no Zoho connection
