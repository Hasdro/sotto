"""The persistent outbox (REL-01): mail and call logs are written to SQLite first and sent from
there, so a restart never loses one and a failed send retries on the outbox schedule.

`enqueue` is idempotent on its key. `drain` sends every due row once, under one lock per
process; a failure moves `next_attempt_at` forward (10 s, 30 s, 1, 5, 15 min) and a sixth failure
marks the row `failed`. Handlers make one attempt and raise on failure; they never sleep. A row
that is sent or failed keeps no payload."""

from __future__ import annotations

import asyncio
import json
import uuid
from collections.abc import Awaitable, Callable
from typing import Any

from sotto_worker.cloud.store import CloudStore, now_ms
from sotto_worker.outbox import RETRY_SCHEDULE_MS

SCHEMA = """
CREATE TABLE IF NOT EXISTS outbox (
  id TEXT PRIMARY KEY,
  company_id TEXT,
  kind TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | sent | failed
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  last_error TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  sent_at INTEGER
);
CREATE INDEX IF NOT EXISTS outbox_due ON outbox(status, next_attempt_at);
"""
BATCH = 25

Handler = Callable[[dict[str, Any], str], Awaitable[None]]


class CloudOutbox:
    def __init__(
        self,
        store: CloudStore,
        handlers: dict[str, Handler],
        *,
        log: Callable[[str], None] = lambda _line: None,
    ) -> None:
        self.store = store
        self.handlers = handlers
        self.log = log
        self._lock = asyncio.Lock()
        with store._tx() as db:
            for statement in SCHEMA.split(";"):
                if statement.strip():
                    db.execute(statement)

    def enqueue(
        self,
        kind: str,
        *,
        idempotency_key: str,
        payload: dict[str, Any],
        company_id: str | None = None,
        now: int | None = None,
    ) -> bool:
        """False when a row with this key already exists (one send per key, ever)."""
        t = now_ms() if now is None else now
        with self.store._tx() as db:
            cur = db.execute(
                "INSERT OR IGNORE INTO outbox(id, company_id, kind, idempotency_key,"
                " payload_json, status, attempts, next_attempt_at, created_at)"
                " VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?)",
                (
                    uuid.uuid4().hex,
                    company_id,
                    kind,
                    idempotency_key,
                    json.dumps(payload),
                    t,
                    t,
                ),
            )
            return cur.rowcount > 0

    async def drain(self, now: int) -> int:
        """Sends the due rows once each; returns how many were sent."""
        sent = 0
        async with self._lock:
            due = self.store._q(
                "SELECT id, kind, idempotency_key, payload_json, attempts FROM outbox"
                " WHERE status = 'pending' AND next_attempt_at <= ?"
                " ORDER BY next_attempt_at, created_at LIMIT ?",
                (now, BATCH),
            )
            for row in due:
                if await self._dispatch(row, now):
                    sent += 1
        return sent

    async def _dispatch(self, row: Any, now: int) -> bool:
        key = str(row["idempotency_key"])
        try:
            handler = self.handlers.get(str(row["kind"]))
            if handler is None:
                raise LookupError(str(row["kind"]))
            await handler(json.loads(str(row["payload_json"])), key)
        except Exception as err:
            self._failed(str(row["id"]), int(row["attempts"]) + 1, now, type(err).__name__)
            self.log(
                f"outbox {row['kind']} attempt {int(row['attempts']) + 1} failed: "
                f"{type(err).__name__}"
            )
            return False
        with self.store._tx() as db:
            db.execute(
                "UPDATE outbox SET status = 'sent', sent_at = ?, payload_json = '{}' WHERE id = ?",
                (now, row["id"]),
            )
        return True

    def _failed(self, row_id: str, attempts: int, now: int, error: str) -> None:
        with self.store._tx() as db:
            if attempts > len(RETRY_SCHEDULE_MS):
                db.execute(
                    "UPDATE outbox SET status = 'failed', attempts = ?, last_error = ?,"
                    " payload_json = '{}' WHERE id = ?",
                    (attempts, error, row_id),
                )
            else:
                db.execute(
                    "UPDATE outbox SET attempts = ?, last_error = ?, next_attempt_at = ?"
                    " WHERE id = ?",
                    (attempts, error, now + RETRY_SCHEDULE_MS[attempts - 1], row_id),
                )
