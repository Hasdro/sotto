"""Ordered, idempotent SQLite startup migrations for CloudStore (PERF-01, ARCH-05)."""

from __future__ import annotations

import re
import sqlite3
import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass

LEDGER_DDL = """
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at INTEGER NOT NULL
)
"""

_IDENT_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


@dataclass(frozen=True)
class Migration:
    version: int
    name: str
    run: Callable[[sqlite3.Connection], None]
    pragmas: tuple[str, ...] = ()


def _now_ms() -> int:
    return int(time.time() * 1000)


def _strip_comments_and_space(sql: str) -> str:
    out: list[str] = []
    i = 0
    n = len(sql)
    while i < n:
        ch = sql[i]
        if ch == "-" and i + 1 < n and sql[i + 1] == "-":
            nl = sql.find("\n", i + 2)
            i = n if nl == -1 else nl + 1
        elif ch == "/" and i + 1 < n and sql[i + 1] == "*":
            end = sql.find("*/", i + 2)
            i = n if end == -1 else end + 2
        else:
            out.append(ch)
            i += 1
    return "".join(out).strip()


def _split_sql(sql: str) -> list[str]:
    """Split a multi-statement SQL script respecting quotes, brackets, and comments."""
    statements: list[str] = []
    start = 0
    i = 0
    n = len(sql)
    while i < n:
        ch = sql[i]
        if ch in ("'", '"', "`"):
            quote = ch
            i += 1
            while i < n:
                if sql[i] == quote:
                    if i + 1 < n and sql[i + 1] == quote:
                        i += 2
                        continue
                    i += 1
                    break
                i += 1
        elif ch == "[":
            end = sql.find("]", i + 1)
            i = n if end == -1 else end + 1
        elif ch == "-" and i + 1 < n and sql[i + 1] == "-":
            nl = sql.find("\n", i + 2)
            i = n if nl == -1 else nl + 1
        elif ch == "/" and i + 1 < n and sql[i + 1] == "*":
            end = sql.find("*/", i + 2)
            i = n if end == -1 else end + 2
        elif ch == ";":
            chunk = sql[start:i].strip()
            if _strip_comments_and_space(chunk):
                statements.append(chunk)
            i += 1
            start = i
        else:
            i += 1
    tail = sql[start:].strip()
    if _strip_comments_and_space(tail):
        statements.append(tail)
    return statements


def _is_pragma(stmt: str) -> bool:
    return _strip_comments_and_space(stmt).upper().startswith("PRAGMA ")


def _exec_statements(db: sqlite3.Connection, statements: Iterable[str]) -> None:
    for stmt in statements:
        db.execute(stmt)


def _split_pragmas_and_ddl(schemas: Iterable[str]) -> tuple[tuple[str, ...], tuple[str, ...]]:
    pragmas: list[str] = []
    ddl: list[str] = []
    for block in schemas:
        for stmt in _split_sql(block):
            if _is_pragma(stmt):
                pragmas.append(stmt)
            else:
                ddl.append(stmt)
    return tuple(pragmas), tuple(ddl)


def _add_missing_columns(
    db: sqlite3.Connection,
    columns: Iterable[tuple[str, str, str]],
) -> None:
    have_by_table: dict[str, set[str]] = {}
    for table, column, kind in columns:
        if not _IDENT_RE.fullmatch(table) or not _IDENT_RE.fullmatch(column):
            raise ValueError(f"invalid identifier in migration: {table}.{column}")
        have = have_by_table.get(table)
        if have is None:
            have = {str(r[1]) for r in db.execute(f"PRAGMA table_info({table})").fetchall()}
            have_by_table[table] = have
        if column not in have:
            db.execute(f"ALTER TABLE {table} ADD COLUMN {column} {kind}")
            have.add(column)


def _ddl_migration(version: int, name: str, schemas: Iterable[str]) -> Migration:
    pragmas, ddl = _split_pragmas_and_ddl(schemas)

    def run(db: sqlite3.Connection) -> None:
        _exec_statements(db, ddl)

    return Migration(version=version, name=name, run=run, pragmas=pragmas)


def _build_migrations() -> tuple[Migration, ...]:
    # Lazy imports avoid circular import cycles with cloud.store and cloud.owner.platform.
    from sotto_worker.cloud import outbox, ratelimit, store
    from sotto_worker.cloud.bootstrap import store as bootstrap_store
    from sotto_worker.cloud.cards import store as cards_store
    from sotto_worker.cloud.coach import store as coach_store
    from sotto_worker.cloud.coaching import store as coaching_store
    from sotto_worker.cloud.email import attachments as email_attachments
    from sotto_worker.cloud.email import data as email_data
    from sotto_worker.cloud.export import routes as export_routes
    from sotto_worker.cloud.gallabox import data as gallabox_data
    from sotto_worker.cloud.gallabox import webhook as gallabox_webhook
    from sotto_worker.cloud.intelligence import store as intelligence_store
    from sotto_worker.cloud.learning import store as learning_store
    from sotto_worker.cloud.memory import store as memory_store
    from sotto_worker.cloud.metering import store as metering_store
    from sotto_worker.cloud.obs import store as obs_store
    from sotto_worker.cloud.owner import platform as owner_platform
    from sotto_worker.cloud.routing import local_models as routing_local_models
    from sotto_worker.cloud.routing import store as routing_store
    from sotto_worker.cloud.scheduler import plans as scheduler_plans
    from sotto_worker.cloud.scheduler import runner as scheduler_runner
    from sotto_worker.cloud.verticals import store as verticals_store
    from sotto_worker.cloud.zoho import webhooks as zoho_webhooks

    def apply_core_added_columns(db: sqlite3.Connection) -> None:
        _add_missing_columns(db, store.ADDED_COLUMNS)
        db.execute("CREATE UNIQUE INDEX IF NOT EXISTS sessions_refresh ON sessions(refresh_hash)")

    def apply_email_added_columns(db: sqlite3.Connection) -> None:
        _add_missing_columns(db, email_data.ADDED_COLUMNS)

    def apply_gallabox_added_columns(db: sqlite3.Connection) -> None:
        _add_missing_columns(db, gallabox_webhook.ADDED_COLUMNS)

    return (
        _ddl_migration(1, "core", (store.SCHEMA,)),
        Migration(2, "core_added_columns", apply_core_added_columns),
        _ddl_migration(3, "platform", (owner_platform.SCHEMA,)),
        _ddl_migration(4, "ratelimit", ratelimit.SCHEMA),
        _ddl_migration(5, "outbox", (outbox.SCHEMA,)),
        _ddl_migration(6, "obs", (obs_store.SCHEMA,)),
        _ddl_migration(7, "routing", (routing_store.SCHEMA,)),
        _ddl_migration(8, "local_models", (routing_local_models.SCHEMA,)),
        _ddl_migration(9, "learning", (learning_store.SCHEMA,)),
        _ddl_migration(10, "coaching", (coaching_store.SCHEMA,)),
        _ddl_migration(11, "memory", (memory_store.SCHEMA,)),
        _ddl_migration(12, "intelligence", (intelligence_store.INTELLIGENCE_SCHEMA,)),
        _ddl_migration(13, "metering", (metering_store.SCHEMA,)),
        _ddl_migration(14, "cards", (cards_store.SCHEMA,)),
        _ddl_migration(15, "coach", (coach_store.SCHEMA,)),
        _ddl_migration(16, "email", (email_data.SCHEMA,)),
        Migration(17, "email_added_columns", apply_email_added_columns),
        _ddl_migration(18, "email_attachments", (email_attachments.SCHEMA,)),
        _ddl_migration(19, "gallabox", (gallabox_data.SCHEMA,)),
        _ddl_migration(20, "gallabox_webhook", (gallabox_webhook.SCHEMA,)),
        Migration(21, "gallabox_added_columns", apply_gallabox_added_columns),
        _ddl_migration(22, "bootstrap", (bootstrap_store.SCHEMA,)),
        _ddl_migration(23, "export", (export_routes.SCHEMA,)),
        _ddl_migration(24, "scheduler_plans", (scheduler_plans.SCHEMA,)),
        _ddl_migration(25, "scheduler_runner", (scheduler_runner.SCHEMA,)),
        _ddl_migration(26, "zoho_webhooks", (zoho_webhooks.SCHEMA,)),
        _ddl_migration(27, "company_monthly_spend", (metering_store.MONTHLY_SPEND_SCHEMA,)),
        _ddl_migration(28, "verticals", (verticals_store.SCHEMA,)),
    )


def _run_in_tx(db: sqlite3.Connection, fn: Callable[[], None]) -> None:
    if db.in_transaction:
        fn()
        return
    db.execute("BEGIN IMMEDIATE")
    try:
        fn()
    except BaseException:
        db.execute("ROLLBACK")
        raise
    db.execute("COMMIT")


def apply_migrations(
    db: sqlite3.Connection,
    extra_schemas: Iterable[str] | None = None,
) -> list[int]:
    """Apply all pending cloud schema migrations once and record them in schema_migrations."""
    has_ledger = db.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'"
    ).fetchone()
    if has_ledger is None:
        db.execute(LEDGER_DDL)
        done: set[int] = set()
    else:
        done = {
            int(row[0]) for row in db.execute("SELECT version FROM schema_migrations").fetchall()
        }
    applied_now: list[int] = []

    for migration in _build_migrations():
        if migration.version in done:
            continue
        if migration.pragmas and not db.in_transaction:
            _exec_statements(db, migration.pragmas)

        def apply_one(m: Migration = migration) -> None:
            m.run(db)
            db.execute(
                "INSERT INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)",
                (m.version, m.name, _now_ms()),
            )

        _run_in_tx(db, apply_one)
        done.add(migration.version)
        applied_now.append(migration.version)

    if extra_schemas:
        extra_pragmas, extra_ddl = _split_pragmas_and_ddl(extra_schemas)
        if extra_pragmas and not db.in_transaction:
            _exec_statements(db, extra_pragmas)
        if extra_ddl:
            _run_in_tx(db, lambda: _exec_statements(db, extra_ddl))

    return applied_now
