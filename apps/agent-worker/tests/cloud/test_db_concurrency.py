"""PERF-02 / REL-03: SQLite busy_timeout, WAL thread-local read connections, and close cleanup."""

from __future__ import annotations

import sqlite3
import threading
from pathlib import Path
from typing import Any, cast

import pytest

from sotto_worker.cloud.store import CloudStore, now_ms
from sotto_worker.server.vault import Vault
from tests.cloud.conftest import PASSWORD, SECRET


def _spy_sqlite_connect(
    monkeypatch: pytest.MonkeyPatch, *, zero_default_timeout: bool = False
) -> list[sqlite3.Connection]:
    opened: list[sqlite3.Connection] = []
    real_connect = sqlite3.connect

    def tracked_connect(*args: Any, **kwargs: Any) -> sqlite3.Connection:
        if zero_default_timeout:
            kwargs.setdefault("timeout", 0.0)
        conn = cast(sqlite3.Connection, real_connect(*args, **kwargs))
        opened.append(conn)
        return conn

    monkeypatch.setattr(sqlite3, "connect", tracked_connect)
    return opened


def test_busy_timeout_set_on_write_and_read_connections(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    opened = _spy_sqlite_connect(monkeypatch, zero_default_timeout=True)
    store = CloudStore(tmp_path / "cloud.db", Vault(SECRET))
    try:
        assert store._db.execute("PRAGMA busy_timeout").fetchone()[0] == 5000

        main_rows = store._q("PRAGMA busy_timeout")
        assert main_rows[0][0] == 5000
        assert store._q("PRAGMA query_only")[0][0] == 1

        worker_results: list[tuple[int, int]] = []

        def read_pragmas() -> None:
            timeout = int(store._q("PRAGMA busy_timeout")[0][0])
            query_only = int(store._q("PRAGMA query_only")[0][0])
            worker_results.append((timeout, query_only))

        threads = [threading.Thread(target=read_pragmas) for _ in range(2)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()

        assert worker_results == [(5000, 1), (5000, 1)]
        read_conns = [c for c in opened if c is not store._db]
        assert len(read_conns) == 3
        for conn in read_conns:
            assert conn.execute("PRAGMA busy_timeout").fetchone()[0] == 5000
            assert conn.execute("PRAGMA query_only").fetchone()[0] == 1
            with pytest.raises(sqlite3.OperationalError):
                conn.execute(
                    "INSERT INTO platform_settings(key, value, updated_at) VALUES ('k', 'v', 1)"
                )
    finally:
        store.close()


def test_thread_local_read_connection_reused_per_thread(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    opened = _spy_sqlite_connect(monkeypatch)
    store = CloudStore(tmp_path / "cloud.db", Vault(SECRET))
    try:
        after_init = len(opened)
        assert after_init == 1

        for _ in range(5):
            assert store._q("SELECT 1")[0][0] == 1
        assert len(opened) == after_init + 1

        def read_many() -> None:
            for _ in range(5):
                assert store._q("SELECT 1")[0][0] == 1

        threads = [threading.Thread(target=read_many) for _ in range(2)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()

        assert len(opened) == after_init + 3
    finally:
        store.close()


def test_held_write_transaction_does_not_block_concurrent_reads(tmp_path: Path) -> None:
    store = CloudStore(tmp_path / "cloud.db", Vault(SECRET))
    try:
        store.signup(company="Acme", name="Ada", email="ada@acme.test", password=PASSWORD)
        assert len(store._q("SELECT id FROM companies")) == 1

        tx_started = threading.Event()
        release_tx = threading.Event()
        writer_errors: list[BaseException] = []

        def hold_write_tx() -> None:
            try:
                with store._tx() as db:
                    t = now_ms()
                    db.execute(
                        "INSERT INTO companies("
                        " id, name, plan, seats, minutes_month, created_at, updated_at"
                        ") VALUES (?,?,?,?,?,?,?)",
                        ("co-2", "Beta", "trial", 3, 300, t, t),
                    )
                    tx_started.set()
                    assert release_tx.wait(timeout=2.0)
            except BaseException as exc:
                writer_errors.append(exc)
                tx_started.set()

        writer = threading.Thread(target=hold_write_tx)
        writer.start()
        try:
            assert tx_started.wait(timeout=2.0)

            fresh_rows: list[int] = []

            def fresh_read() -> None:
                fresh_rows.append(len(store._q("SELECT id FROM companies")))

            reader = threading.Thread(target=fresh_read)
            reader.start()
            reader.join(timeout=0.5)
            assert not reader.is_alive(), "concurrent read blocked on open write transaction"

            # Read from this thread (warm connection) while _tx() is still open.
            warm_rows = store._q("SELECT id FROM companies")
        finally:
            release_tx.set()
            writer.join(timeout=2.0)

        assert not writer_errors
        assert len(warm_rows) == 1
        assert fresh_rows == [1]

        # Existing cached read connection sees the committed write immediately.
        committed = store._q("SELECT id FROM companies ORDER BY id")
        assert len(committed) == 2
    finally:
        store.close()


def test_read_connections_close_in_store_close(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    opened = _spy_sqlite_connect(monkeypatch)
    db_path = tmp_path / "cloud.db"
    store = CloudStore(db_path, Vault(SECRET))

    assert store._q("SELECT COUNT(*) FROM users")[0][0] == 0

    def read_once() -> None:
        assert store._q("SELECT COUNT(*) FROM users")[0][0] == 0

    threads = [threading.Thread(target=read_once) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert len(opened) == 4
    store.close()

    for conn in opened:
        with pytest.raises(sqlite3.ProgrammingError):
            conn.execute("SELECT 1")

    with pytest.raises(sqlite3.ProgrammingError):
        store._q("SELECT 1")

    fresh_errors: list[BaseException] = []

    def read_after_close() -> None:
        try:
            store._q("SELECT 1")
        except BaseException as exc:
            fresh_errors.append(exc)

    after_thread = threading.Thread(target=read_after_close)
    after_thread.start()
    after_thread.join()
    assert len(fresh_errors) == 1
    assert isinstance(fresh_errors[0], sqlite3.ProgrammingError)

    assert not (tmp_path / "cloud.db-wal").exists()
    assert not (tmp_path / "cloud.db-shm").exists()


def test_memory_database_falls_back_cleanly() -> None:
    store = CloudStore(":memory:", Vault(SECRET))
    try:
        assert store._db.execute("PRAGMA busy_timeout").fetchone()[0] == 5000
        assert store._q("PRAGMA busy_timeout")[0][0] == 5000

        company_id, _ = store.signup(
            company="MemCo", name="Mem", email="mem@memco.test", password=PASSWORD
        )
        assert store.company_by_name("MemCo") == company_id
        rows = store._q("SELECT name FROM companies WHERE id = ?", (company_id,))
        assert len(rows) == 1
        assert rows[0]["name"] == "MemCo"
    finally:
        store.close()

    with pytest.raises(sqlite3.ProgrammingError):
        store._q("SELECT 1")


def test_backup_works_with_wal_and_read_connections(tmp_path: Path) -> None:
    store = CloudStore(tmp_path / "cloud.db", Vault(SECRET))
    backup_path = tmp_path / "backup.db"
    try:
        cid, _ = store.signup(
            company="BackupCo", name="Bak", email="bak@backup.test", password=PASSWORD
        )
        assert store.company_by_name("BackupCo") == cid
        store.backup(backup_path)
    finally:
        store.close()

    copy_db = sqlite3.connect(str(backup_path))
    try:
        row = copy_db.execute("SELECT name FROM companies WHERE id = ?", (cid,)).fetchone()
        assert row is not None
        assert row[0] == "BackupCo"
    finally:
        copy_db.close()
