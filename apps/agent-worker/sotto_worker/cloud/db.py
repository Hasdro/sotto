"""The shared database, the repository base class and the names every repository needs.

`CloudError`, `Principal` and `now_ms` live here too."""

from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import threading
import time
from collections.abc import Iterator
from contextlib import AbstractContextManager, contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any

from sotto_worker.cloud import passwords as _passwords
from sotto_worker.cloud.passwords import hash_password
from sotto_worker.server.vault import Vault

if TYPE_CHECKING:
    from sotto_worker.cloud.repositories import Repositories
    from sotto_worker.cloud.store import CloudStore


DAY_MS = 86_400_000

PLATFORMS = ("ios", "android", "web", "windows", "mac", "linux", "extension", "unknown")

EMAIL = re.compile(r"^[^@\s]{1,64}@[^@\s]{1,190}\.[^@\s]{2,24}$")

_UNSET = object()


class CloudError(ValueError):
    """A request the caller can fix; `code` is stable for the apps, the message is plain English."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class Principal:
    """Who is calling: resolved from a session token, never from anything the client claims."""

    user_id: str
    company_id: str | None  # None for the platform owner
    role: str  # owner | admin | manager | agent
    device_id: str | None
    email: str
    name: str
    must_change: bool = False
    session: str | None = None  # hash of the token this request came with

    @property
    def is_owner(self) -> bool:
        return self.role == "owner"

    def require(self, *roles: str) -> None:
        if self.role not in roles:
            raise CloudError("forbidden", "your role cannot do this")

    @property
    def company(self) -> str:
        if self.company_id is None:
            raise CloudError("forbidden", "this needs a company account")
        return self.company_id


def now_ms() -> int:
    return int(time.time() * 1000)


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _clean(text: object, field: str, limit: int, *, required: bool = True) -> str:
    value = str(text or "").strip()
    if required and not value:
        raise CloudError("invalid", f"{field} is required")
    if len(value) > limit:
        raise CloudError("invalid", f"{field} is too long (max {limit})")
    return value


_ORIG_HASH_PASSWORD = hash_password


def _hash_pw(password: str) -> str:
    if hash_password is not _ORIG_HASH_PASSWORD:
        return hash_password(password)
    return _passwords.hash_password(password)


class Database:
    """The shared SQLite connection: one write lock, per-thread read connections, the audit row."""

    def __init__(self, path: Path | str, vault: Vault) -> None:
        self.vault = vault
        self._lock = threading.Lock()
        self._local = threading.local()
        self._read_conns_lock = threading.Lock()
        self._read_conns: list[sqlite3.Connection] = []
        self._closed = False
        self._db = sqlite3.connect(str(path), check_same_thread=False, isolation_level=None)
        self._db.row_factory = sqlite3.Row
        self._db.execute("PRAGMA busy_timeout=5000")
        wal_row = self._db.execute("PRAGMA journal_mode=WAL").fetchone()
        self._db.execute("PRAGMA foreign_keys=ON")
        db_file = ""
        for row in self._db.execute("PRAGMA database_list").fetchall():
            if str(row["name"]) == "main":
                db_file = str(row["file"] or "")
                break
        wal_on = wal_row is not None and str(wal_row[0]).lower() == "wal"
        raw_path = str(path)
        self._read_path: str | None = (
            db_file
            if wal_on
            and db_file
            and raw_path != ":memory:"
            and not raw_path.startswith("file::memory:")
            else None
        )

    @contextmanager
    def _tx(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            self._db.execute("BEGIN IMMEDIATE")
            try:
                yield self._db
            except BaseException:
                self._db.execute("ROLLBACK")
                raise
            self._db.execute("COMMIT")

    def _read_conn(self, read_path: str) -> sqlite3.Connection:
        conn: sqlite3.Connection | None = getattr(self._local, "conn", None)
        if conn is not None:
            return conn
        with self._read_conns_lock:
            if self._closed:
                raise sqlite3.ProgrammingError("Cannot operate on a closed database.")
            conn = sqlite3.connect(read_path, check_same_thread=False, isolation_level=None)
            try:
                conn.row_factory = sqlite3.Row
                conn.execute("PRAGMA busy_timeout=5000")
                conn.execute("PRAGMA query_only=ON")
            except BaseException:
                conn.close()
                raise
            self._read_conns.append(conn)
            self._local.conn = conn
            return conn

    def _q(self, sql: str, args: tuple[Any, ...] = ()) -> list[sqlite3.Row]:
        read_path = self._read_path
        if read_path is None:
            with self._lock:
                return list(self._db.execute(sql, args).fetchall())
        conn = self._read_conn(read_path)
        return list(conn.execute(sql, args).fetchall())

    def close(self) -> None:
        with self._read_conns_lock:
            self._closed = True
            conns = list(self._read_conns)
            self._read_conns.clear()
        for conn in conns:
            conn.close()
        self._db.close()

    def backup(self, target: Path) -> None:
        with self._lock:
            dest = sqlite3.connect(str(target))
            try:
                dest.execute("PRAGMA busy_timeout=5000")
                self._db.backup(dest)
            finally:
                dest.close()

    @staticmethod
    def _audit_value(val: object) -> str | None:
        if val is _UNSET or val is None:
            return None
        if isinstance(val, str):
            return val[:4000]
        return json.dumps(val, ensure_ascii=False, sort_keys=True)[:4000]

    def audit(
        self,
        db: sqlite3.Connection,
        action: str,
        detail: str,
        *,
        company_id: str | None = None,
        actor: Principal | None = None,
        ip: str = "",
        setting_key: str | None = None,
        previous_value: object = _UNSET,
        new_value: object = _UNSET,
    ) -> None:
        db.execute(
            "INSERT INTO audit("
            " at, company_id, actor_id, action, detail, ip, setting_key, previous_value, new_value"
            ") VALUES (?,?,?,?,?,?,?,?,?)",
            (
                now_ms(),
                company_id,
                actor.user_id if actor else None,
                action,
                detail[:500],
                ip,
                setting_key,
                self._audit_value(previous_value),
                self._audit_value(new_value),
            ),
        )


class Repository:
    """Base of every repository: the shared Database, the sibling repositories and the facade."""

    _repos: Repositories
    _store: CloudStore

    def __init__(self, database: Database) -> None:
        self._d = database

    def bind(self, repos: Repositories, store: CloudStore) -> None:
        self._repos = repos
        self._store = store

    @property
    def _db(self) -> sqlite3.Connection:
        return self._d._db

    @property
    def _lock(self) -> threading.Lock:
        return self._d._lock

    @property
    def _vault(self) -> Vault:
        return self._d.vault

    def _tx(self) -> AbstractContextManager[sqlite3.Connection]:
        return self._d._tx()

    def _q(self, sql: str, args: tuple[Any, ...] = ()) -> list[sqlite3.Row]:
        return self._d._q(sql, args)

    def audit(
        self,
        db: sqlite3.Connection,
        action: str,
        detail: str,
        *,
        company_id: str | None = None,
        actor: Principal | None = None,
        ip: str = "",
        setting_key: str | None = None,
        previous_value: object = _UNSET,
        new_value: object = _UNSET,
    ) -> None:
        self._d.audit(
            db,
            action,
            detail,
            company_id=company_id,
            actor=actor,
            ip=ip,
            setting_key=setting_key,
            previous_value=previous_value,
            new_value=new_value,
        )
