"""QUAL-01 / REL-04: escalation freshness comes back from `add_escalation` itself (no shared
flag), duplicate usage reports are told apart, and calendar failures are logged by type."""

from __future__ import annotations

import asyncio
import threading
import time
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient

from sotto_worker.adapters.email.fake import FakeEmail
from sotto_worker.cloud.app import CloudConfig, create_cloud_app
from sotto_worker.cloud.bundle import Seed
from sotto_worker.cloud.coach import CoachStore
from sotto_worker.cloud.metering.store import Metering
from sotto_worker.cloud.obs import call_logs as obs_call_logs
from sotto_worker.cloud.obs import store as obs_store
from sotto_worker.cloud.store import CloudStore, Principal, now_ms
from tests.cloud.conftest import ORIGIN, PASSWORD


def _principal(store: CloudStore) -> Principal:
    cid, uid = store.signup(company="Alpha", name="Ada", email="admin@a.test", password=PASSWORD)
    return Principal(uid, cid, "admin", None, "admin@a.test", "Ada")


def test_add_escalation_returns_created_flag_under_threads(store: CloudStore) -> None:
    who = _principal(store)
    first_id, first_new = store.add_escalation(who, "Do you ship to Oman?")
    assert first_new is True
    results: dict[str, tuple[str, bool]] = {}
    barrier = threading.Barrier(2)

    def dup() -> None:
        barrier.wait()
        results["dup"] = store.add_escalation(who, "Do you ship to Oman?")

    def fresh() -> None:
        barrier.wait()
        results["fresh"] = store.add_escalation(who, "Any discount?")

    threads = [threading.Thread(target=dup), threading.Thread(target=fresh)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert results["dup"] == (first_id, False)
    fresh_id, fresh_new = results["fresh"]
    assert fresh_new is True
    assert fresh_id != first_id
    assert not hasattr(store, "last_escalation_new")


def test_concurrent_duplicate_and_new_escalation_queue_one_email(
    store: CloudStore, seed: Seed
) -> None:
    mail = FakeEmail()
    config = CloudConfig(public_origin=ORIGIN, static_dir=None, mailer=mail)
    with TestClient(create_cloud_app(config, store, seed), base_url=ORIGIN) as c:
        r = c.post(
            "/api/v1/auth/signup",
            json={"company": "Alpha", "name": "Ada", "email": "admin@a.test", "password": PASSWORD},
        )
        h = {"authorization": f"Bearer {r.json()['token']}"}
        for _ in range(50):
            if mail.sent:
                break
            time.sleep(0.02)
        time.sleep(0.1)
        mail.sent.clear()
        assert (
            c.post("/api/v1/escalations", json={"question": "Q one"}, headers=h).status_code == 201
        )
        for _ in range(50):
            if mail.sent:
                break
            time.sleep(0.02)
        time.sleep(0.1)
        mail.sent.clear()

        out: list[Any] = []

        def post(q: str) -> None:
            out.append(c.post("/api/v1/escalations", json={"question": q}, headers=h))

        threads = [threading.Thread(target=post, args=(q,)) for q in ("Q one", "Q two")]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        for _ in range(50):
            if mail.sent:
                break
            time.sleep(0.02)
        time.sleep(0.2)
        assert [x.status_code for x in out] == [201, 201]
        assert len(mail.sent) == 1
        assert "Q two" in mail.sent[0][0].text


def test_duplicate_usage_report_runs_side_effects_once(
    store: CloudStore, seed: Seed, monkeypatch: pytest.MonkeyPatch
) -> None:
    reviews: list[str] = []
    checks: list[str] = []
    logs: list[str] = []
    real_enqueue = CoachStore.enqueue_review

    def enqueue(self: CoachStore, who: Principal, call_id: str, dur: int, **kw: Any) -> Any:
        reviews.append(call_id)
        return real_enqueue(self, who, call_id, dur, **kw)

    async def check(self: Metering, company_id: str, send: Any, t: int | None = None) -> list[int]:
        checks.append(company_id)
        return []

    async def publish(store_: Any, who: Principal, payload: Any, **kw: Any) -> None:
        logs.append(payload.call_id)

    monkeypatch.setattr(CoachStore, "enqueue_review", enqueue)
    monkeypatch.setattr(Metering, "check", check)
    monkeypatch.setattr(obs_store, "call_logs_enabled_for", lambda *_a, **_k: True)
    monkeypatch.setattr(obs_store, "get_logs_repo", lambda _s: ("org/repo", "tok"))
    monkeypatch.setattr(obs_call_logs, "publish_call_log", publish)

    config = CloudConfig(public_origin=ORIGIN, static_dir=None)
    with TestClient(create_cloud_app(config, store, seed), base_url=ORIGIN) as c:
        r = c.post(
            "/api/v1/auth/signup",
            json={"company": "Alpha", "name": "Ada", "email": "admin@a.test", "password": PASSWORD},
        )
        h = {"authorization": f"Bearer {r.json()['token']}"}
        body = {
            "call_id": "call-dup-1",
            "started_at": now_ms() - 60_000,
            "duration_s": 120,
            "cards": 1,
            "playbook_cards": 1,
            "ai_cards": 0,
            "holding_lines": 0,
            "escalations": 0,
        }
        for _ in range(2):
            resp = c.post("/api/v1/usage", json=body, headers=h)
            assert resp.status_code == 200
            assert resp.json() == {"ok": True, "id": "call-dup-1"}
        for _ in range(50):
            if logs:
                break
            time.sleep(0.02)
        time.sleep(0.1)
    assert reviews == ["call-dup-1"]
    assert checks == [checks[0]]
    assert logs == ["call-dup-1"]


def test_report_usage_flags_the_duplicate(store: CloudStore) -> None:
    who = _principal(store)
    data = {
        "call_id": "c-1",
        "started_at": now_ms(),
        "duration_s": 5,
        "cards": 0,
        "playbook_cards": 0,
        "ai_cards": 0,
        "holding_lines": 0,
        "escalations": 0,
    }
    assert store.report_usage(who, data, "web") == ("c-1", False)
    assert store.report_usage(who, data, "web") == ("c-1", True)


def test_calendar_fetch_failure_is_logged_by_type_and_returns_nothing(
    tmp_path: Path, seed: Seed, monkeypatch: pytest.MonkeyPatch
) -> None:
    from sotto_worker.server.vault import Vault

    store = CloudStore(tmp_path / "cal.db", Vault("c" * 40))
    lines: list[str] = []
    seen: list[list[dict[str, Any]]] = []
    try:
        who = _principal(store)
        from sotto_worker.cloud.coach import morning_brief as mb

        real = mb.morning_brief_job

        async def spy(coach: Any, *, fetch_meetings: Any, **kw: Any) -> int:
            async def wrapped(cid: str, uid: str, day: str) -> list[dict[str, Any]]:
                res: list[dict[str, Any]] = await fetch_meetings(cid, uid, day)
                seen.append(res)
                return res

            return await real(coach, fetch_meetings=wrapped, **kw)

        import sotto_worker.cloud.app as app_mod

        monkeypatch.setattr(app_mod, "morning_brief_job", spy)
        config = CloudConfig(public_origin=ORIGIN, static_dir=None, log=lines.append)
        app = create_cloud_app(config, store, seed)
        store.zoho_save_connection(
            who.company,
            who.user_id,
            refresh_token="r" * 20,
            accounts_server="https://accounts.zoho.com",
            api_domain="https://www.zohoapis.com",
            client_scope="org",
        )
        store.set_company_feature(who, "morning_brief", True)
        coach = CoachStore(store)
        coach.set_morning_brief_prefs(who, enabled=True, timezone_offset_min=0)
        assert app.scheduler is not None
        t = now_ms()
        t = t - (t % 86_400_000) + 12 * 3_600_000
        job = app.scheduler.jobs["coach_morning_brief"]

        async def run_job() -> None:
            await job.run(t)

        asyncio.run(run_job())
    finally:
        store.close()
    assert seen == [[]]
    failed = [ln for ln in lines if ln.startswith("coach calendar fetch failed")]
    assert failed == ["coach calendar fetch failed: CloudError"]
