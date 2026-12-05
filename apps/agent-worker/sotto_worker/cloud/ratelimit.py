"""SQLite-backed sliding-window rate limiter for security-critical auth routes (SEC-05, SEC-08)."""

from __future__ import annotations

import sqlite3
from collections.abc import Callable, Iterable

from sotto_worker.cloud.store import CloudStore, now_ms

SCHEMA = (
    """
    CREATE TABLE IF NOT EXISTS rate_limits (
      limiter TEXT NOT NULL,
      key TEXT NOT NULL,
      ts_ms INTEGER NOT NULL
    )
    """,
    "CREATE INDEX IF NOT EXISTS rate_limits_lookup ON rate_limits(limiter, key, ts_ms)",
)


class PersistentRateLimit:
    """Sliding-window per-key rate limiter backed by the `rate_limits` SQLite table."""

    def __init__(
        self,
        store: CloudStore,
        name: str,
        *,
        per_key: int,
        window_s: float,
        clock: Callable[[], int] = now_ms,
    ) -> None:
        self._store = store
        self.name = name
        self.per_key = per_key
        self.window_ms = round(window_s * 1000)
        self._clock = clock
        with store._tx() as db:
            for stmt in SCHEMA:
                db.execute(stmt)

    def _now(self, now: int | None) -> int:
        return self._clock() if now is None else now

    def _prune_key(self, db: sqlite3.Connection, key: str, cutoff_ms: int) -> None:
        db.execute(
            "DELETE FROM rate_limits WHERE limiter = ? AND key = ? AND ts_ms < ?",
            (self.name, key, cutoff_ms),
        )

    def _count_key(self, db: sqlite3.Connection, key: str) -> int:
        row = db.execute(
            "SELECT COUNT(*) FROM rate_limits WHERE limiter = ? AND key = ?",
            (self.name, key),
        ).fetchone()
        return int(row[0]) if row is not None else 0

    def blocked(self, key: str, now: int | None = None) -> bool:
        """Return True when `key` has reached `per_key` within the window; counts nothing."""
        t = self._now(now)
        with self._store._tx() as db:
            self._prune_key(db, key, t - self.window_ms)
            return self._count_key(db, key) >= self.per_key

    def record(self, key: str, now: int | None = None) -> None:
        """Record one event for `key` after pruning expired timestamps."""
        t = self._now(now)
        with self._store._tx() as db:
            self._prune_key(db, key, t - self.window_ms)
            db.execute(
                "INSERT INTO rate_limits(limiter, key, ts_ms) VALUES (?, ?, ?)",
                (self.name, key, t),
            )

    def hit(self, key: str, now: int | None = None) -> bool:
        """Atomically check and record one event for `key`; return False if already at limit."""
        t = self._now(now)
        with self._store._tx() as db:
            self._prune_key(db, key, t - self.window_ms)
            if self._count_key(db, key) >= self.per_key:
                return False
            db.execute(
                "INSERT INTO rate_limits(limiter, key, ts_ms) VALUES (?, ?, ?)",
                (self.name, key, t),
            )
            return True

    def prune(self, now: int | None = None) -> int:
        """Delete expired rows for this limiter."""
        t = self._now(now)
        with self._store._tx() as db:
            cur = db.execute(
                "DELETE FROM rate_limits WHERE limiter = ? AND ts_ms < ?",
                (self.name, t - self.window_ms),
            )
            return cur.rowcount

    @staticmethod
    def prune_all(store: CloudStore, limiters: Iterable[PersistentRateLimit], now: int) -> int:
        """Delete expired rows for all registered limiters inside one transaction."""
        deleted = 0
        with store._tx() as db:
            for limiter in limiters:
                cur = db.execute(
                    "DELETE FROM rate_limits WHERE limiter = ? AND ts_ms < ?",
                    (limiter.name, now - limiter.window_ms),
                )
                deleted += cur.rowcount
        return deleted
