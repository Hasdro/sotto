"""PERF-03: incremental company_monthly_spend cache, recompute_month, and signals scan order."""

from __future__ import annotations

import threading
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest

from sotto_worker.cloud.bundle import Seed
from sotto_worker.cloud.coaching import store as coaching_store
from sotto_worker.cloud.coaching.store import CoachingStore
from sotto_worker.cloud.metering import store as metering_store
from sotto_worker.cloud.metering.prices import PriceTable, audio_cost
from sotto_worker.cloud.metering.store import Metering, month_of
from sotto_worker.cloud.owner import platform
from sotto_worker.cloud.store import CloudStore, Principal
from sotto_worker.server.catalog import apply_overrides
from sotto_worker.server.vault import Vault
from tests.cloud.byo import allow_byo
from tests.cloud.conftest import PASSWORD, SECRET, SignUp


def _utc_ms(year: int, month: int, day: int, hour: int = 0, minute: int = 0, sec: int = 0) -> int:
    return int(datetime(year, month, day, hour, minute, sec, tzinfo=UTC).timestamp() * 1000)


def _full_recompute_reference(store: CloudStore, seed: Seed, company_id: str, month: str) -> float:
    """Reference spend matching Metering.spend semantics for [month_start, next_month_start)."""
    year_s, mon_s = month.split("-")
    year, mon = int(year_s), int(mon_s)
    start_ms = _utc_ms(year, mon, 1)
    next_y, next_m = (year + 1, 1) if mon == 12 else (year, mon + 1)
    end_ms = _utc_ms(next_y, next_m, 1)

    llm_rows = store._q(
        "SELECT COALESCE(SUM(cost_usd), 0.0) AS total FROM llm_usage_ledger"
        " WHERE company_id = ? AND key_source = 'platform'"
        " AND created_at >= ? AND created_at < ?",
        (company_id, start_ms, end_ms),
    )
    llm_usd = float(llm_rows[0]["total"])

    own = frozenset(store.routes(company_id)) if platform.byo_on(store, company_id) else frozenset()
    if "stt" in own:
        return llm_usd

    table = PriceTable.load()
    routing = apply_overrides(
        seed.routing, seed.catalog, platform.effective_routes(store, company_id)
    )
    stt_price = table.for_route(seed.catalog, routing.stages.get("stt"))
    tracks = table.usage.get("stt_tracks", 1)
    rows = store._q(
        "SELECT duration_s FROM usage WHERE company_id = ? AND started_at >= ? AND started_at < ?"
        " AND source != 'practice'",
        (company_id, start_ms, end_ms),
    )
    stt_usd = sum(audio_cost(stt_price, int(r["duration_s"]) / 3600 * tracks) or 0.0 for r in rows)
    return llm_usd + stt_usd


def _admin_principal(store: CloudStore, session: dict[str, Any]) -> Principal:
    cid = str(session["company"]["id"])
    uid = str(session["user"]["id"])
    return Principal(
        user_id=uid,
        company_id=cid,
        role="admin",
        device_id=str(session.get("device_id") or "dev-1"),
        email=str(session["user"]["email"]),
        name=str(session["user"]["name"]),
    )


def _stt_cost(seed: Seed, duration_s: int) -> float:
    table = PriceTable.load()
    tracks = table.usage.get("stt_tracks", 1)
    return (
        audio_cost(
            table.for_route(seed.catalog, seed.routing.stages.get("stt")),
            duration_s / 3600 * tracks,
        )
        or 0.0
    )


def test_company_monthly_spend_migration_schema_and_cascade(
    store: CloudStore, sign_up: SignUp
) -> None:
    cols = {r["name"]: r["type"] for r in store._q("PRAGMA table_info(company_monthly_spend)")}
    assert cols == {
        "company_id": "TEXT",
        "month": "TEXT",
        "usd_total": "REAL",
        "updated_at": "INTEGER",
    }
    pk_cols = [
        r["name"]
        for r in sorted(
            (r for r in store._q("PRAGMA table_info(company_monthly_spend)") if r["pk"] > 0),
            key=lambda r: int(r["pk"]),
        )
    ]
    assert pk_cols == ["company_id", "month"]

    migs = store._q("SELECT version, name FROM schema_migrations ORDER BY version")
    assert any(r["name"] == "company_monthly_spend" and int(r["version"]) >= 27 for r in migs)

    s = sign_up("Cascade Co", "admin@cascade.test")
    cid = str(s["company"]["id"])
    with store._tx() as db:
        db.execute(
            "INSERT INTO company_monthly_spend(company_id, month, usd_total, updated_at)"
            " VALUES (?, '2026-12', 1.25, 1000)",
            (cid,),
        )
    assert len(store._q("SELECT * FROM company_monthly_spend WHERE company_id = ?", (cid,))) == 1
    with store._tx() as db:
        db.execute("DELETE FROM companies WHERE id = ?", (cid,))
    assert store._q("SELECT * FROM company_monthly_spend WHERE company_id = ?", (cid,)) == []


def test_upgraded_db_lazily_initializes_from_historical_rows(tmp_path: Path, seed: Seed) -> None:
    db_path = tmp_path / "upgrade.db"
    first = CloudStore(db_path, Vault(SECRET))
    cid, uid = first.signup(
        company="Legacy", name="Ada", email="ada@legacy.test", password=PASSWORD
    )
    ts = _utc_ms(2026, 11, 15, 10, 0)
    with first._tx() as db:
        db.execute(
            "INSERT INTO llm_usage_ledger"
            "(id, company_id, user_id, call_id, stage, provider, model, key_source,"
            " input_tokens, output_tokens, cost_usd, created_at)"
            " VALUES ('l1', ?, ?, 'c1', 'suggest', 'groq', 'openai/gpt-oss-20b',"
            " 'platform', 1000, 500, 1.5, ?)",
            (cid, uid, ts),
        )
        db.execute(
            "INSERT INTO llm_usage_ledger"
            "(id, company_id, user_id, call_id, stage, provider, model, key_source,"
            " input_tokens, output_tokens, cost_usd, created_at)"
            " VALUES ('l2', ?, ?, 'c2', 'suggest', 'groq', 'openai/gpt-oss-20b',"
            " 'company', 1000, 500, 99.0, ?)",
            (cid, uid, ts),
        )
        db.execute(
            "INSERT INTO usage(id, company_id, user_id, device_id, started_at, duration_s,"
            " cards, playbook_cards, ai_cards, holding_lines, escalations, platform,"
            " reported_at, source)"
            " VALUES (?, ?, ?, 'd1', ?, 600, 1, 0, 1, 0, 0, 'web', ?, 'computer')",
            (f"{cid}:c1", cid, uid, ts, ts),
        )
        # Simulate an older pre-migration-27 database where company_monthly_spend did not exist yet.
        db.execute("DROP TABLE IF EXISTS company_monthly_spend")
        db.execute("DELETE FROM schema_migrations WHERE name = 'company_monthly_spend'")
    first.close()

    reopened = CloudStore(db_path, Vault(SECRET))
    try:
        cols = {r["name"] for r in reopened._q("PRAGMA table_info(company_monthly_spend)")}
        assert {"company_id", "month", "usd_total", "updated_at"} <= cols
        assert reopened._q("SELECT * FROM company_monthly_spend WHERE company_id = ?", (cid,)) == []
        m = Metering(reopened, seed)
        expected = 1.5 + _stt_cost(seed, 600)
        assert m.spend(cid, ts) == pytest.approx(expected)
        cached = reopened._q(
            "SELECT usd_total FROM company_monthly_spend WHERE company_id = ? AND month = ?",
            (cid, "2026-11"),
        )
        assert len(cached) == 1
        assert float(cached[0]["usd_total"]) == pytest.approx(expected)
    finally:
        reopened.close()


def test_record_llm_usage_and_report_usage_update_spend_in_same_tx(
    store: CloudStore, seed: Seed, sign_up: SignUp, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = sign_up("Tx Co", "admin@tx.test")
    cid = str(s["company"]["id"])
    uid = str(s["user"]["id"])
    who = _admin_principal(store, s)
    m = Metering(store, seed)
    t_now = _utc_ms(2026, 12, 10, 12, 0)
    monkeypatch.setattr("sotto_worker.cloud.db.now_ms", lambda: t_now)
    monkeypatch.setattr(metering_store, "now_ms", lambda: t_now)

    tx_count = 0
    orig_tx = store.database._tx

    def counting_tx() -> Any:
        nonlocal tx_count
        tx_count += 1
        return orig_tx()

    monkeypatch.setattr(store.database, "_tx", counting_tx)

    llm_cost = m.record_llm_usage(
        cid,
        uid,
        "suggest",
        "groq",
        "openai/gpt-oss-20b",
        "platform",
        100_000,
        50_000,
        call_id="c1",
    )
    assert tx_count == 1
    assert llm_cost > 0

    call_id, dup = store.report_usage(
        who,
        {
            "call_id": "c1",
            "started_at": t_now - 600_000,
            "duration_s": 600,
            "cards": 2,
            "playbook_cards": 0,
            "ai_cards": 2,
            "holding_lines": 0,
            "escalations": 0,
        },
        "web",
    )
    assert (call_id, dup) == ("c1", False)
    assert tx_count == 2

    # Retried duplicate report must not double-increment spend.
    _, dup_retry = store.report_usage(
        who,
        {
            "call_id": "c1",
            "started_at": t_now - 600_000,
            "duration_s": 600,
            "cards": 2,
            "playbook_cards": 0,
            "ai_cards": 2,
            "holding_lines": 0,
            "escalations": 0,
        },
        "web",
    )
    assert dup_retry is True

    expected = llm_cost + _stt_cost(seed, 600)
    row = store._q(
        "SELECT usd_total FROM company_monthly_spend WHERE company_id = ? AND month = '2026-12'",
        (cid,),
    )
    assert len(row) == 1
    assert float(row[0]["usd_total"]) == pytest.approx(expected)

    # Atomicity: a failure updating company_monthly_spend rolls back the ledger/usage row too.
    def boom(*_args: Any, **_kwargs: Any) -> None:
        raise RuntimeError("spend update failed")

    monkeypatch.setattr(metering_store, "_increment_or_init_month_tx", boom)
    with pytest.raises(RuntimeError, match="spend update failed"):
        m.record_llm_usage(
            cid,
            uid,
            "suggest",
            "groq",
            "openai/gpt-oss-20b",
            "platform",
            10_000,
            5_000,
            call_id="c2",
        )
    with pytest.raises(RuntimeError, match="spend update failed"):
        store.report_usage(
            who,
            {
                "call_id": "c2",
                "started_at": t_now - 120_000,
                "duration_s": 120,
                "cards": 1,
                "playbook_cards": 0,
                "ai_cards": 1,
                "holding_lines": 0,
                "escalations": 0,
            },
            "web",
        )
    assert store._q("SELECT COUNT(*) FROM llm_usage_ledger WHERE company_id = ?", (cid,))[0][0] == 1
    assert store._q("SELECT COUNT(*) FROM usage WHERE company_id = ?", (cid,))[0][0] == 1
    assert float(
        store._q(
            "SELECT usd_total FROM company_monthly_spend"
            " WHERE company_id = ? AND month = '2026-12'",
            (cid,),
        )[0]["usd_total"]
    ) == pytest.approx(expected)


def test_incremental_spend_matches_full_recompute_mixed_sequence_byo_and_month_boundary(
    store: CloudStore, seed: Seed, sign_up: SignUp, monkeypatch: pytest.MonkeyPatch
) -> None:
    alpha = sign_up("Alpha", "admin@alpha.test")
    beta = sign_up("Beta", "admin@beta.test")
    a_cid, a_uid = str(alpha["company"]["id"]), str(alpha["user"]["id"])
    b_cid, b_uid = str(beta["company"]["id"]), str(beta["user"]["id"])
    a_who = _admin_principal(store, alpha)
    b_who = _admin_principal(store, beta)

    allow_byo(store, beta)
    with store._tx() as db:
        stt_route = seed.routing.stages["stt"]
        db.execute(
            "INSERT INTO company_routes(company_id, stage, provider_id, model, updated_at)"
            " VALUES (?, 'stt', 'assemblyai', ?, 1)",
            (b_cid, stt_route.model),
        )

    m1_end = _utc_ms(2026, 11, 30, 23, 59, 59)  # 2026-11
    m2_start = _utc_ms(2026, 12, 1, 0, 0, 0)  # 2026-12
    m2_mid = _utc_ms(2026, 12, 5, 14, 30, 0)
    clock = m2_mid
    monkeypatch.setattr("sotto_worker.cloud.db.now_ms", lambda: clock)
    monkeypatch.setattr(metering_store, "now_ms", lambda: clock)

    m = Metering(store, seed)

    def assert_all_match() -> None:
        for cid in (a_cid, b_cid):
            for ts in (m1_end, m2_start):
                mo = month_of(ts)
                ref = _full_recompute_reference(store, seed, cid, mo)
                assert m.spend(cid, ts) == pytest.approx(ref)

    # 1. Month 1 platform LLM + live usage
    m.record_llm_usage(
        a_cid,
        a_uid,
        "suggest",
        "groq",
        "openai/gpt-oss-20b",
        "platform",
        250_000,
        50_000,
        call_id="a-m1-1",
        created_at=m1_end,
    )
    assert_all_match()

    # 2. Month 1 usage whose started_at is in 2026-11 while reported_at is 2026-12
    store.report_usage(
        a_who,
        {
            "call_id": "a-m1-1",
            "started_at": m1_end - 300_000,
            "duration_s": 300,
            "cards": 3,
            "playbook_cards": 1,
            "ai_cards": 2,
            "holding_lines": 0,
            "escalations": 0,
        },
        "web",
    )
    assert_all_match()

    # 3. Month boundary crossing into 2026-12
    m.record_llm_usage(
        a_cid,
        a_uid,
        "summary",
        "groq",
        "openai/gpt-oss-120b",
        "platform",
        120_000,
        80_000,
        call_id="a-m2-1",
        created_at=m2_start,
    )
    assert_all_match()

    # 4. Practice call & duplicate retry in month 2 (neither adds spend)
    store.report_usage(
        a_who,
        {
            "call_id": "practice-1",
            "started_at": m2_start + 10_000,
            "duration_s": 900,
            "cards": 0,
            "playbook_cards": 0,
            "ai_cards": 0,
            "holding_lines": 0,
            "escalations": 0,
            "source": "practice",
        },
        "web",
    )
    store.report_usage(
        a_who,
        {
            "call_id": "a-m2-2",
            "started_at": m2_start + 60_000,
            "duration_s": 420,
            "cards": 1,
            "playbook_cards": 0,
            "ai_cards": 1,
            "holding_lines": 0,
            "escalations": 0,
        },
        "web",
    )
    store.report_usage(
        a_who,
        {
            "call_id": "a-m2-2",
            "started_at": m2_start + 60_000,
            "duration_s": 420,
            "cards": 1,
            "playbook_cards": 0,
            "ai_cards": 1,
            "holding_lines": 0,
            "escalations": 0,
        },
        "web",
    )
    assert_all_match()

    # 5. BYO company rows + BYO STT usage + platform LLM row on hybrid company beta
    m.record_llm_usage(
        b_cid,
        b_uid,
        "suggest",
        "groq",
        "openai/gpt-oss-20b",
        "company",
        1_000_000,
        500_000,
        call_id="b-m2-byo",
        created_at=m2_mid,
    )
    store.report_usage(
        b_who,
        {
            "call_id": "b-m2-byo",
            "started_at": m2_mid - 1_200_000,
            "duration_s": 1200,
            "cards": 5,
            "playbook_cards": 0,
            "ai_cards": 5,
            "holding_lines": 0,
            "escalations": 0,
        },
        "web",
    )
    m.record_llm_usage(
        b_cid,
        b_uid,
        "summary",
        "groq",
        "openai/gpt-oss-20b",
        "platform",
        80_000,
        40_000,
        call_id="b-m2-plat",
        created_at=m2_mid + 5_000,
    )
    assert_all_match()

    # 6. call_starts + STT mint clamping on alpha in month 2
    clock = m2_mid - 200_000
    store.start_call(a_who, "a-m2-clamped")
    clock = m2_mid - 190_000
    store.record_stt_mint(a_who, call_id="a-m2-clamped")
    clock = m2_mid
    store.report_usage(
        a_who,
        {
            "call_id": "a-m2-clamped",
            "started_at": m2_mid - 200_000,
            "duration_s": 0,
            "cards": 0,
            "playbook_cards": 0,
            "ai_cards": 0,
            "holding_lines": 0,
            "escalations": 0,
        },
        "web",
    )
    assert_all_match()

    # 7. Reading spend when the row is cached must not scan llm_usage_ledger or usage.
    traced: list[str] = []
    conn = store._read_conn(store._read_path) if store._read_path else store._db
    conn.set_trace_callback(traced.append)
    try:
        cached_val = m.spend(a_cid, m2_start)
    finally:
        conn.set_trace_callback(None)
    assert cached_val == pytest.approx(_full_recompute_reference(store, seed, a_cid, "2026-12"))
    assert any("company_monthly_spend" in sql for sql in traced)
    assert not any("llm_usage_ledger" in sql or "FROM usage" in sql for sql in traced)
    assert not any("BEGIN IMMEDIATE" in sql.upper() for sql in traced)


def test_deleting_cache_row_and_recompute_month_restores_it(
    store: CloudStore, seed: Seed, sign_up: SignUp, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = sign_up("Cache Co", "admin@cache.test")
    cid = str(s["company"]["id"])
    uid = str(s["user"]["id"])
    who = _admin_principal(store, s)
    ts = _utc_ms(2026, 12, 8, 9, 0)
    monkeypatch.setattr("sotto_worker.cloud.db.now_ms", lambda: ts)
    monkeypatch.setattr(metering_store, "now_ms", lambda: ts)

    m = Metering(store, seed)
    llm_cost = m.record_llm_usage(
        cid, uid, "suggest", "groq", "openai/gpt-oss-20b", "platform", 50_000, 25_000, call_id="c1"
    )
    store.report_usage(
        who,
        {
            "call_id": "c1",
            "started_at": ts - 300_000,
            "duration_s": 300,
            "cards": 1,
            "playbook_cards": 0,
            "ai_cards": 1,
            "holding_lines": 0,
            "escalations": 0,
        },
        "web",
    )
    expected = llm_cost + _stt_cost(seed, 300)
    assert m.spend(cid, ts) == pytest.approx(expected)

    # Delete the cached row and prove recompute_month restores it cleanly.
    with store._tx() as db:
        db.execute(
            "DELETE FROM company_monthly_spend WHERE company_id = ? AND month = '2026-12'",
            (cid,),
        )
    assert (
        store._q(
            "SELECT * FROM company_monthly_spend WHERE company_id = ? AND month = '2026-12'",
            (cid,),
        )
        == []
    )
    restored = m.recompute_month(cid, "2026-12")
    assert restored == pytest.approx(expected)
    rows = store._q(
        "SELECT usd_total, updated_at FROM company_monthly_spend"
        " WHERE company_id = ? AND month = '2026-12'",
        (cid,),
    )
    assert len(rows) == 1
    assert float(rows[0]["usd_total"]) == pytest.approx(expected)
    assert int(rows[0]["updated_at"]) == ts

    # Also verify spend() returns 0.0 without creating a write transaction for a month with no data.
    traced: list[str] = []
    store._db.set_trace_callback(traced.append)
    try:
        assert m.spend(cid, _utc_ms(2026, 10, 1, 0, 0)) == 0.0
        assert m.spend("missing-company-id", ts) == 0.0
    finally:
        store._db.set_trace_callback(None)
    assert not any("BEGIN IMMEDIATE" in sql.upper() for sql in traced)


def test_coaching_signals_runs_jaccard_scan_outside_and_before_write_tx(
    store: CloudStore, sign_up: SignUp, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = sign_up("Coach Co", "admin@coach.test")
    who = _admin_principal(store, s)
    coaching = CoachingStore(store)

    # Seed one existing topic so subsequent calls run _jaccard against known topics.
    coaching.signals(
        who,
        {
            "call_id": "seed-call",
            "objections": [],
            "not_helpful": [{"question": "Do you offer warranty on solar panels?"}],
        },
    )

    events: list[str] = []
    lock_states_during_scan: list[bool] = []
    tx_states_during_scan: list[bool] = []
    scan_entered = threading.Event()
    release_scan = threading.Event()
    jaccard_calls = 0

    real_topic_words = coaching_store.topic_words
    real_jaccard = coaching_store._jaccard
    real_tx = store._tx

    def tracked_topic_words(text: str) -> frozenset[str]:
        events.append("topic_words")
        lock_states_during_scan.append(store._lock.locked())
        tx_states_during_scan.append(store._db.in_transaction)
        return real_topic_words(text)

    def tracked_jaccard(a: frozenset[str], b: frozenset[str]) -> float:
        nonlocal jaccard_calls
        jaccard_calls += 1
        events.append("jaccard")
        lock_states_during_scan.append(store._lock.locked())
        tx_states_during_scan.append(store._db.in_transaction)
        if jaccard_calls == 1:
            scan_entered.set()
            assert release_scan.wait(timeout=5.0), "timed out waiting for concurrent write test"
        return real_jaccard(a, b)

    def tracked_tx() -> Any:
        events.append("tx_enter")
        return real_tx()

    monkeypatch.setattr(coaching_store, "topic_words", tracked_topic_words)
    monkeypatch.setattr(coaching_store, "_jaccard", tracked_jaccard)
    monkeypatch.setattr(store, "_tx", tracked_tx)

    result_box: list[dict[str, Any]] = []
    err_box: list[BaseException] = []

    def run_signals() -> None:
        try:
            result_box.append(
                coaching.signals(
                    who,
                    {
                        "call_id": "new-call",
                        "objections": ["price"],
                        "not_helpful": [{"question": "What warranty covers the solar panels?"}],
                    },
                )
            )
        except BaseException as exc:
            err_box.append(exc)

    worker = threading.Thread(target=run_signals)
    worker.start()
    try:
        assert scan_entered.wait(timeout=2.0)
        # While Jaccard scan is in progress, another writer can acquire _tx() without blocking.
        concurrent_done = threading.Event()
        writer_errors: list[BaseException] = []

        def concurrent_write() -> None:
            try:
                with real_tx() as db:
                    db.execute(
                        "INSERT INTO platform_settings(key, value, updated_at) VALUES ('k', 'v', 1)"
                        " ON CONFLICT(key) DO UPDATE SET value = excluded.value"
                    )
                concurrent_done.set()
            except BaseException as exc:
                writer_errors.append(exc)

        writer = threading.Thread(target=concurrent_write)
        writer.start()
        writer.join(timeout=2.0)
        assert not writer_errors
        assert concurrent_done.is_set(), "write transaction was blocked by signals Jaccard scan"
    finally:
        release_scan.set()
        worker.join(timeout=5.0)

    assert not err_box
    assert result_box == [{"ok": True, "suggestions": []}]
    assert jaccard_calls >= 1
    assert "tx_enter" in events
    tx_idx = events.index("tx_enter")
    assert all(i < tx_idx for i, ev in enumerate(events) if ev in ("topic_words", "jaccard"))
    assert lock_states_during_scan
    assert not any(lock_states_during_scan)
    assert tx_states_during_scan
    assert not any(tx_states_during_scan)

    # Confirm the signal was persisted and matched the seeded topic key.
    rows = store._q(
        "SELECT topic_key FROM coaching_signals WHERE company_id = ? ORDER BY at",
        (who.company,),
    )
    assert len(rows) == 2
    assert rows[0]["topic_key"] == rows[1]["topic_key"]
