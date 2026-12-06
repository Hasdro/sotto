"""REL-01: mail and call logs wait in a SQLite outbox, so a restart never loses them and a
failed send retries on the outbox schedule (10 s, 30 s, 1, 5, 15 min)."""

from __future__ import annotations

import asyncio
import json
import re
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from starlette.testclient import TestClient

from sotto_worker.adapters.email.fake import FakeEmail, FakeEmailError
from sotto_worker.cloud.app import CloudConfig, create_cloud_app
from sotto_worker.cloud.bundle import Seed
from sotto_worker.cloud.coach import register_coach_store
from sotto_worker.cloud.memory import api as memory_api
from sotto_worker.cloud.outbox import CloudOutbox
from sotto_worker.cloud.store import CloudStore
from sotto_worker.outbox import RETRY_SCHEDULE_MS
from sotto_worker.server.vault import Vault
from tests.cloud.conftest import ORIGIN, PASSWORD, SECRET

APP_SOURCE = Path(__file__).parents[2] / "sotto_worker" / "cloud" / "app.py"


def rows(store: CloudStore, kind: str = "%", key: str = "%") -> list[dict[str, Any]]:
    found = store._q(
        "SELECT * FROM outbox WHERE kind LIKE ? AND idempotency_key LIKE ? ORDER BY created_at",
        (kind, key),
    )
    return [dict(r) for r in found]


def wait_for(cond: Callable[[], bool]) -> None:
    for _ in range(150):
        if cond():
            return
        time.sleep(0.02)
    raise AssertionError("timed out")


def signup(c: TestClient, email: str = "admin@a.test") -> dict[str, str]:
    r = c.post(
        "/api/v1/auth/signup",
        json={"company": "Alpha", "name": "Ada", "email": email, "password": PASSWORD},
    )
    assert r.status_code == 201, r.text
    return {"authorization": f"Bearer {r.json()['token']}"}


# --- the outbox on its own ----------------------------------------------------------------------


def test_duplicate_key_is_one_row(store: CloudStore) -> None:
    box = CloudOutbox(store, {})
    box.enqueue("platform_mail", idempotency_key="k1", payload={"a": 1}, now=1000)
    box.enqueue("platform_mail", idempotency_key="k1", payload={"a": 2}, now=2000)
    found = rows(store)
    assert len(found) == 1
    assert json.loads(found[0]["payload_json"]) == {"a": 1}
    assert found[0]["status"] == "pending"
    assert found[0]["next_attempt_at"] == 1000


def test_success_marks_sent_and_clears_the_payload(store: CloudStore) -> None:
    seen: list[tuple[dict[str, Any], str]] = []

    async def ok(payload: dict[str, Any], key: str) -> None:
        seen.append((payload, key))

    box = CloudOutbox(store, {"platform_mail": ok})
    box.enqueue("platform_mail", idempotency_key="k1", payload={"code": "123456"}, now=1000)
    asyncio.run(box.drain(1000))
    asyncio.run(box.drain(2000))  # a second drain never sends it again
    assert seen == [({"code": "123456"}, "k1")]
    (row,) = rows(store)
    assert (row["status"], row["sent_at"], row["payload_json"]) == ("sent", 1000, "{}")


def test_retries_follow_the_schedule_then_fail(store: CloudStore) -> None:
    calls: list[int] = []

    async def boom(_payload: dict[str, Any], _key: str) -> None:
        calls.append(1)
        raise RuntimeError("secret detail must not be stored")

    box = CloudOutbox(store, {"platform_mail": boom})
    box.enqueue("platform_mail", idempotency_key="k1", payload={"code": "654321"}, now=0)
    now = 0
    for attempt in range(1, len(RETRY_SCHEDULE_MS) + 1):
        asyncio.run(box.drain(now))
        (row,) = rows(store)
        assert (row["status"], row["attempts"]) == ("pending", attempt)
        assert row["next_attempt_at"] == now + RETRY_SCHEDULE_MS[attempt - 1]
        assert row["last_error"] == "RuntimeError"
        asyncio.run(box.drain(row["next_attempt_at"] - 1))  # not due yet: no new attempt
        assert len(calls) == attempt
        now = row["next_attempt_at"]
    asyncio.run(box.drain(now))  # the sixth failure
    (row,) = rows(store)
    assert (row["status"], row["attempts"], row["payload_json"]) == ("failed", 6, "{}")
    asyncio.run(box.drain(now + 10**9))
    assert len(calls) == 6


def test_two_drains_at_once_send_once(store: CloudStore) -> None:
    sent: list[str] = []

    async def slow(_payload: dict[str, Any], key: str) -> None:
        await asyncio.sleep(0.01)
        sent.append(key)

    box = CloudOutbox(store, {"platform_mail": slow})
    box.enqueue("platform_mail", idempotency_key="k1", payload={}, now=0)

    async def both() -> None:
        await asyncio.gather(box.drain(0), box.drain(0))

    asyncio.run(both())
    assert sent == ["k1"]
    assert rows(store)[0]["status"] == "sent"


def test_unknown_kind_fails_without_crashing(store: CloudStore) -> None:
    box = CloudOutbox(store, {})
    box.enqueue("nope", idempotency_key="k1", payload={}, now=0)
    asyncio.run(box.drain(0))
    (row,) = rows(store)
    assert (row["status"], row["attempts"]) == ("pending", 1)


# --- through the app ----------------------------------------------------------------------------


def test_escalation_mail_survives_a_restart(tmp_path: Path, seed: Seed) -> None:
    db = tmp_path / "restart.db"
    down = FakeEmail(error=RuntimeError("mailbox down"))
    store1 = CloudStore(db, Vault(SECRET))
    config1 = CloudConfig(public_origin=ORIGIN, static_dir=None, mailer=down)
    app1 = create_cloud_app(config1, store1, seed)
    try:
        with TestClient(app1, base_url=ORIGIN) as c:
            h = signup(c)
            r = c.post("/api/v1/escalations", json={"question": "Can I pay in bitcoin?"}, headers=h)
            assert r.status_code == 201
            where = "esc-%"
            wait_for(
                lambda: (
                    bool(rows(store1, key=where)) and rows(store1, key=where)[0]["attempts"] == 1
                )
            )
        (row,) = rows(store1, key=where)
        assert row["status"] == "pending"
        assert row["kind"] == "platform_mail"
        assert row["next_attempt_at"] > row["created_at"]
        key = row["idempotency_key"]
        due = row["next_attempt_at"]
    finally:
        memory_api.configure(None)
        register_coach_store(None)
        store1.close()

    store2 = CloudStore(db, Vault(SECRET))
    working = FakeEmail()
    config2 = CloudConfig(public_origin=ORIGIN, static_dir=None, mailer=working)
    app2 = create_cloud_app(config2, store2, seed)
    try:
        assert app2.scheduler is not None
        asyncio.run(app2.scheduler.tick(due + 1))
        asyncio.run(app2.scheduler.tick(due + 2))  # a second tick never sends it again
        mine = [(m, k) for m, k in working.sent if k == key]
        assert len(mine) == 1
        assert "Can I pay in bitcoin?" in mine[0][0].text
        (done,) = rows(store2, key=key)
        assert done["status"] == "sent"
    finally:
        memory_api.configure(None)
        register_coach_store(None)
        store2.close()


def test_reset_row_never_holds_a_token(store: CloudStore, seed: Seed) -> None:
    mail = FakeEmail(error=FakeEmailError("down"))
    config = CloudConfig(public_origin=ORIGIN, static_dir=None, mailer=mail)
    app = create_cloud_app(config, store, seed)
    where = "scoped_mail"
    with TestClient(app, base_url=ORIGIN) as c:
        signup(c)
        r = c.post("/api/v1/auth/reset/request", json={"email": "admin@a.test"})
        assert r.status_code == 200
        wait_for(
            lambda: bool(rows(store, kind=where)) and rows(store, kind=where)[0]["attempts"] >= 1
        )
    (row,) = rows(store, kind=where)
    assert row["status"] == "pending"
    assert json.loads(row["payload_json"]) == {"email": "admin@a.test", "ip": row_ip(row)}
    assert "token" not in json.dumps(row).lower()
    # The retry mints a fresh token and sends it; the sent row keeps nothing.
    mail.error = None
    assert app.scheduler is not None
    asyncio.run(app.scheduler.tick(row["next_attempt_at"] + 1))
    (done,) = rows(store, kind=where)
    assert (done["status"], done["payload_json"]) == ("sent", "{}")
    links = [m.text for m, _ in mail.sent if "reset-password" in m.text]
    assert len(links) == 1
    token = re.search(r"#token=([A-Za-z0-9_-]+)", links[0])
    assert token
    assert token.group(1) not in json.dumps(rows(store))


def row_ip(row: dict[str, Any]) -> str:
    return str(json.loads(row["payload_json"])["ip"])


def test_app_has_no_volatile_task_sets() -> None:
    source = APP_SOURCE.read_text()
    assert not re.search(r"\bpending_(mail|obs|welcome|resets)\b", source)
