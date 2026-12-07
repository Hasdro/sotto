"""Regression tests for startup SQLite migrations and zero request-path DDL (PERF-01, ARCH-05)."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

import httpx
from starlette.testclient import TestClient

from sotto_worker.cloud.app import CloudConfig, create_cloud_app
from sotto_worker.cloud.bootstrap.store import SCHEMA as BOOTSTRAP_SCHEMA
from sotto_worker.cloud.bundle import Seed
from sotto_worker.cloud.cards.store import SCHEMA as CARDS_SCHEMA
from sotto_worker.cloud.coach import register_coach_store
from sotto_worker.cloud.coach.store import SCHEMA as COACH_SCHEMA
from sotto_worker.cloud.coaching.store import SCHEMA as COACHING_SCHEMA
from sotto_worker.cloud.email.attachments import SCHEMA as EMAIL_ATTACHMENTS_SCHEMA
from sotto_worker.cloud.export.routes import SCHEMA as EXPORT_SCHEMA
from sotto_worker.cloud.gallabox.webhook import SCHEMA as GALLABOX_WEBHOOK_SCHEMA
from sotto_worker.cloud.intelligence.store import INTELLIGENCE_SCHEMA
from sotto_worker.cloud.learning.store import SCHEMA as LEARNING_SCHEMA
from sotto_worker.cloud.memory import api as memory_api
from sotto_worker.cloud.memory.store import SCHEMA as MEMORY_SCHEMA
from sotto_worker.cloud.metering.store import SCHEMA as METERING_SCHEMA
from sotto_worker.cloud.obs.store import SCHEMA as OBS_SCHEMA
from sotto_worker.cloud.outbox import SCHEMA as OUTBOX_SCHEMA
from sotto_worker.cloud.owner import local_models as owner_local_models
from sotto_worker.cloud.owner import logs as owner_logs
from sotto_worker.cloud.owner import setup as owner_setup
from sotto_worker.cloud.owner.platform import SCHEMA as PLATFORM_SCHEMA
from sotto_worker.cloud.ratelimit import SCHEMA as RATELIMIT_SCHEMA
from sotto_worker.cloud.routing.local_models import SCHEMA as LOCAL_MODELS_SCHEMA
from sotto_worker.cloud.routing.store import SCHEMA as ROUTING_SCHEMA
from sotto_worker.cloud.scheduler.plans import SCHEMA as PLANS_SCHEMA
from sotto_worker.cloud.scheduler.runner import SCHEMA as SCHEDULER_SCHEMA
from sotto_worker.cloud.store import CloudStore, Principal, now_ms
from sotto_worker.cloud.zoho.webhooks import SCHEMA as ZOHO_WEBHOOKS_SCHEMA
from sotto_worker.server.vault import Vault
from tests.cloud.conftest import ORIGIN, PASSWORD, SECRET, fake_minter

EXPECTED_TABLES: frozenset[str] = frozenset(
    {
        "schema_migrations",
        # core (store.py)
        "companies",
        "users",
        "devices",
        "sessions",
        "usage",
        "call_starts",
        "stt_token_mints",
        "company_keys",
        "company_settings",
        "company_routes",
        "playbook",
        "company_dna",
        "platform_engine_config",
        "company_engine_overrides",
        "escalations",
        "audit",
        "spent_refresh",
        "company_features",
        "company_entitlements",
        "feature_kill",
        "zoho_platform_client",
        "company_zoho_client",
        "zoho_connections",
        "zoho_writes",
        "call_briefs",
        "zoho_states",
        "company_defaults",
        "password_resets",
        "zoho_org_dc",
        "otp_codes",
        "platform_github",
        "bug_reports",
        "issue_attachments",
        "signups",
        # owner/platform.py
        "platform_keys",
        "platform_routes",
        "platform_route_history",
        "model_benchmarks",
        "provider_failures",
        "provider_demotions",
        "company_byo",
        "prompt_versions",
        "zoho_dc_clients",
        "platform_keys_retiring",
        "custom_providers",
        "platform_model_overrides",
        "platform_settings",
        # ratelimit.py & outbox.py
        "rate_limits",
        "outbox",
        # obs & routing
        "obs_logs_config",
        "obs_company_switches",
        "obs_user_overrides",
        "obs_call_issues",
        "routing_canaries",
        "routing_runs",
        "local_model_company_policy",
        "local_model_user_endpoints",
        # learning, coaching, memory, intelligence, metering
        "card_ratings",
        "learned_versions",
        "learning_state",
        "learning_seen",
        "coaching_signals",
        "coaching_objections",
        "playbook_suggestions",
        "coaching_team",
        "coaching_digest",
        "memory_feedback",
        "memory_versions",
        "memory_state",
        "memory_settings",
        "postcall_wizard_state",
        "intelligence_observations",
        "intelligence_clusters",
        "spend_caps",
        "spend_alerts",
        "llm_usage_ledger",
        # cards, coach
        "platform_tone_settings",
        "company_tone_settings",
        "agent_tone_settings",
        "coach_game_plans",
        "coach_prep_messages",
        "coach_caps",
        "coach_usage",
        "coach_cap_alerts",
        "coach_reviews",
        "coach_morning_brief_prefs",
        "coach_morning_briefs",
        # email, gallabox, bootstrap, export, scheduler, zoho
        "smtp_accounts",
        "smtp_user_accounts",
        "email_formats",
        "email_sends",
        "email_attachments",
        "company_gallabox",
        "gallabox_templates",
        "whatsapp_sends",
        "gallabox_hooks",
        "whatsapp_status",
        "bootstrap_drafts",
        "export_weeks",
        "followup_plans",
        "followup_steps",
        "scheduler_jobs",
        "zoho_watches",
        "zoho_changes",
    }
)

EXPECTED_INDEXES: frozenset[str] = frozenset(
    {
        "users_company",
        "devices_company",
        "sessions_refresh",
        "usage_company_time",
        "stt_token_mints_user",
        "playbook_company",
        "escalations_company",
        "audit_company",
        "bug_reports_created",
        "provider_failures_at",
        "custom_providers_company",
        "rate_limits_lookup",
        "outbox_due",
        "idx_obs_call_issues_company_fp",
        "card_ratings_call",
        "card_ratings_at",
        "coaching_signals_topic",
        "memory_feedback_company_user",
        "memory_feedback_created",
        "memory_versions_company",
        "postcall_wizard_expiry",
        "intelligence_obs_lookup",
        "intelligence_obs_window",
        "intelligence_clusters_lookup",
        "llm_usage_ledger_company_created",
        "agent_tone_company",
        "coach_prep_messages_call",
        "coach_usage_company_at",
        "coach_reviews_user_status",
        "email_attachments_company",
        "bootstrap_drafts_company",
        "followup_plans_owner",
        "followup_steps_due",
    }
)

# Pre-migration SQL representing tables created by an earlier server version
# before ADDED_COLUMNS / later module schemas existed.
LEGACY_CORE_SCHEMA = """
CREATE TABLE companies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  plan TEXT NOT NULL,
  suspended INTEGER NOT NULL DEFAULT 0,
  trial_ends_at INTEGER,
  paid_until INTEGER,
  seats INTEGER NOT NULL,
  minutes_month INTEGER NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  company_id TEXT REFERENCES companies(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  pw_hash TEXT NOT NULL,
  role TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  must_change_pw INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER
);
CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  company_id TEXT REFERENCES companies(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  label TEXT NOT NULL,
  app_version TEXT NOT NULL,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  company_id TEXT REFERENCES companies(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id TEXT REFERENCES devices(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE TABLE usage (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  device_id TEXT,
  started_at INTEGER NOT NULL,
  duration_s INTEGER NOT NULL,
  cards INTEGER NOT NULL,
  playbook_cards INTEGER NOT NULL,
  ai_cards INTEGER NOT NULL,
  holding_lines INTEGER NOT NULL,
  escalations INTEGER NOT NULL,
  p50_ms INTEGER,
  p95_ms INTEGER,
  stt_vendor TEXT NOT NULL DEFAULT '',
  llm_vendor TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL,
  reported_at INTEGER NOT NULL
);
CREATE TABLE company_keys (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  key_env TEXT NOT NULL,
  ciphertext BLOB NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (company_id, key_env)
);
CREATE TABLE company_routes (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  stage TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (company_id, stage)
);
CREATE TABLE playbook (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL
);
CREATE TABLE escalations (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  question TEXT NOT NULL,
  asked_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  answer TEXT,
  updated_at INTEGER NOT NULL
);
CREATE TABLE audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  company_id TEXT,
  actor_id TEXT,
  action TEXT NOT NULL,
  detail TEXT NOT NULL,
  ip TEXT NOT NULL DEFAULT ''
);
CREATE TABLE zoho_connections (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ciphertext BLOB NOT NULL,
  accounts_server TEXT NOT NULL,
  api_domain TEXT NOT NULL,
  client_scope TEXT NOT NULL,
  connected_at INTEGER NOT NULL,
  PRIMARY KEY (company_id, user_id)
);
CREATE TABLE zoho_states (
  state_hash TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id TEXT,
  redirect_uri TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  browser_hash TEXT
);
CREATE TABLE smtp_accounts (
  scope TEXT PRIMARY KEY,
  company_id TEXT REFERENCES companies(id) ON DELETE CASCADE,
  ciphertext BLOB NOT NULL,
  host TEXT NOT NULL,
  port INTEGER NOT NULL,
  from_name TEXT NOT NULL,
  from_address TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE smtp_user_accounts (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ciphertext BLOB NOT NULL,
  host TEXT NOT NULL,
  port INTEGER NOT NULL,
  from_name TEXT NOT NULL,
  from_address TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (company_id, user_id)
);
CREATE TABLE email_formats (
  company_id TEXT PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  formats TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE email_sends (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  idem TEXT NOT NULL,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (company_id, idem)
);
CREATE TABLE company_gallabox (
  company_id TEXT PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  ciphertext BLOB NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE gallabox_templates (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  language TEXT NOT NULL,
  category TEXT NOT NULL,
  body TEXT NOT NULL,
  params TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (company_id, name, language)
);
CREATE TABLE whatsapp_sends (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  idem TEXT NOT NULL,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (company_id, idem)
);
"""


def _strip_sql_leading_comments(sql: str) -> str:
    text = sql.lstrip()
    while text:
        if text.startswith("--"):
            nl = text.find("\n")
            if nl == -1:
                return ""
            text = text[nl + 1 :].lstrip()
        elif text.startswith("/*"):
            end = text.find("*/")
            if end == -1:
                return ""
            text = text[end + 2 :].lstrip()
        else:
            break
    return text


def _sql_verb(sql: str) -> str:
    cleaned = _strip_sql_leading_comments(sql)
    if not cleaned:
        return ""
    parts = cleaned.split(None, 2)
    return " ".join(p.upper() for p in parts[:2])


def _is_ddl(sql: str) -> bool:
    cleaned = _strip_sql_leading_comments(sql).upper()
    return cleaned.startswith(("CREATE ", "ALTER ", "DROP "))


def _is_begin_immediate(sql: str) -> bool:
    return _sql_verb(sql) == "BEGIN IMMEDIATE"


def _sqlite_objects(conn: sqlite3.Connection, obj_type: str) -> set[str]:
    rows = conn.execute(
        "SELECT name FROM sqlite_master WHERE type = ?",
        (obj_type,),
    ).fetchall()
    return {str(r[0]) for r in rows}


def test_fresh_db_has_all_tables_indexes_and_ledger(tmp_path: Path) -> None:
    from sotto_worker.cloud.migrations import apply_migrations

    db_path = tmp_path / "fresh.db"
    store = CloudStore(db_path, Vault(SECRET))
    try:
        tables = _sqlite_objects(store._db, "table")
        indexes = _sqlite_objects(store._db, "index")
        assert tables >= EXPECTED_TABLES
        assert indexes >= EXPECTED_INDEXES

        cols = [r["name"] for r in store._db.execute("PRAGMA table_info(schema_migrations)")]
        assert cols == ["version", "name", "applied_at"]

        rows = store._db.execute(
            "SELECT version, name, applied_at FROM schema_migrations ORDER BY version"
        ).fetchall()
        versions = [int(r["version"]) for r in rows]
        assert versions == sorted(set(versions))
        assert len(versions) >= 20
        assert all(str(r["name"]).strip() for r in rows)
        assert all(int(r["applied_at"]) > 0 for r in rows)
        assert store._db.execute("PRAGMA foreign_keys").fetchone()[0] == 1
    finally:
        store.close()

    # Verify apply_migrations also accepts extra_schemas directly on a standalone connection.
    raw = sqlite3.connect(tmp_path / "direct.db")
    try:
        apply_migrations(
            raw,
            extra_schemas=["CREATE TABLE IF NOT EXISTS custom_extra (id TEXT PRIMARY KEY);"],
        )
        assert "custom_extra" in _sqlite_objects(raw, "table")
        assert _sqlite_objects(raw, "table") >= EXPECTED_TABLES
    finally:
        raw.close()


def test_upgrade_pre_migration_db_preserves_data_and_records_versions_once(
    tmp_path: Path,
) -> None:
    path = tmp_path / "legacy.db"
    db = sqlite3.connect(path)
    try:
        db.executescript(LEGACY_CORE_SCHEMA)
        db.executescript(PLATFORM_SCHEMA)
        for stmt in RATELIMIT_SCHEMA:
            db.execute(stmt)
        for schema in (
            OUTBOX_SCHEMA,
            OBS_SCHEMA,
            ROUTING_SCHEMA,
            LOCAL_MODELS_SCHEMA,
            LEARNING_SCHEMA,
            COACHING_SCHEMA,
            MEMORY_SCHEMA,
            INTELLIGENCE_SCHEMA,
            METERING_SCHEMA,
            CARDS_SCHEMA,
            COACH_SCHEMA,
            EMAIL_ATTACHMENTS_SCHEMA,
            GALLABOX_WEBHOOK_SCHEMA,
            BOOTSTRAP_SCHEMA,
            EXPORT_SCHEMA,
            PLANS_SCHEMA,
            SCHEDULER_SCHEMA,
            ZOHO_WEBHOOKS_SCHEMA,
        ):
            db.executescript(schema)

        db.execute(
            "INSERT INTO companies(id, name, plan, seats, minutes_month, created_at, updated_at)"
            " VALUES ('co-1', 'Legacy Co', 'trial', 5, 500, 1000, 1000)"
        )
        db.execute(
            "INSERT INTO users(id, company_id, email, name, pw_hash, role, created_at)"
            " VALUES ('u-1', 'co-1', 'a@legacy.test', 'Ada', 'hash', 'admin', 1000)"
        )
        db.execute(
            "INSERT INTO company_keys(company_id, key_env, ciphertext, updated_at)"
            " VALUES ('co-1', 'GROQ_API_KEY', X'deadbeef', 1000)"
        )
        db.execute(
            "INSERT INTO playbook(id, company_id, question, answer, tags_json, updated_at)"
            " VALUES ('pb-1', 'co-1', 'Price?', 'Starts at 990.', '[\"price\"]', 1000)"
        )
        db.execute(
            "INSERT INTO escalations(id, company_id, user_id, question, asked_at, updated_at)"
            " VALUES ('esc-1', 'co-1', 'u-1', 'Discount?', 1000, 1000)"
        )
        db.execute(
            "INSERT INTO smtp_accounts(scope, company_id, ciphertext, host, port, from_name,"
            " from_address, updated_at)"
            " VALUES ('co-1', 'co-1', X'cafe', 'smtp.legacy.test', 587, 'Legacy',"
            " 'noreply@legacy.test', 1000)"
        )
        db.execute(
            "INSERT INTO whatsapp_sends(company_id, idem, user_id, status, at)"
            " VALUES ('co-1', 'idem-1', 'u-1', 'sent', 1000)"
        )
        db.execute("INSERT INTO rate_limits(limiter, key, ts_ms) VALUES ('login', '1.2.3.4', 1000)")
        db.execute(
            "INSERT INTO outbox(id, company_id, kind, idempotency_key, payload_json,"
            " next_attempt_at, created_at)"
            " VALUES ('ob-1', 'co-1', 'platform_mail', 'k-1', '{\"to\":\"a@b.test\"}', 1000, 1000)"
        )
        db.execute(
            "INSERT INTO llm_usage_ledger(id, company_id, user_id, stage, provider, model,"
            " key_source, input_tokens, output_tokens, cost_usd, created_at)"
            " VALUES ('lu-1', 'co-1', 'u-1', 'suggest', 'groq', 'm1', 'platform', 10, 5, 0.01,"
            " 1000)"
        )
        db.execute(
            "INSERT INTO obs_company_switches(company_id, call_logs_enabled, updated_at)"
            " VALUES ('co-1', 1, 1000)"
        )
        db.commit()
        assert "schema_migrations" not in _sqlite_objects(db, "table")
    finally:
        db.close()

    store = CloudStore(path, Vault(SECRET))
    try:
        assert _sqlite_objects(store._db, "table") >= EXPECTED_TABLES
        assert _sqlite_objects(store._db, "index") >= EXPECTED_INDEXES

        # Existing data preserved intact.
        assert store._q("SELECT name FROM companies WHERE id = 'co-1'")[0]["name"] == "Legacy Co"
        assert store._q("SELECT question FROM escalations WHERE id = 'esc-1'")[0]["question"] == (
            "Discount?"
        )
        assert store._q("SELECT answer FROM playbook WHERE id = 'pb-1'")[0]["answer"] == (
            "Starts at 990."
        )
        assert store._q("SELECT host FROM smtp_accounts WHERE scope = 'co-1'")[0]["host"] == (
            "smtp.legacy.test"
        )
        assert store._q("SELECT status FROM whatsapp_sends WHERE idem = 'idem-1'")[0]["status"] == (
            "sent"
        )
        assert store._q("SELECT COUNT(*) AS c FROM rate_limits")[0]["c"] == 1
        assert store._q("SELECT COUNT(*) AS c FROM outbox")[0]["c"] == 1
        assert store._q("SELECT COUNT(*) AS c FROM llm_usage_ledger")[0]["c"] == 1
        assert store._q("SELECT call_logs_enabled FROM obs_company_switches")[0][0] == 1

        # Guarded ADDED_COLUMNS added on legacy tables.
        esc_cols = {r["name"] for r in store._q("PRAGMA table_info(escalations)")}
        assert {"transcript_excerpt", "call_id"} <= esc_cols
        sess_cols = {r["name"] for r in store._q("PRAGMA table_info(sessions)")}
        assert {"sid", "refresh_hash", "access_until", "prev_refresh_hash", "pair_used"} <= (
            sess_cols
        )
        smtp_cols = {r["name"] for r in store._q("PRAGMA table_info(smtp_accounts)")}
        assert {"tested_at", "test_ok"} <= smtp_cols
        smtp_user_cols = {r["name"] for r in store._q("PRAGMA table_info(smtp_user_accounts)")}
        assert {"tested_at", "test_ok"} <= smtp_user_cols
        wa_cols = {r["name"] for r in store._q("PRAGMA table_info(whatsapp_sends)")}
        assert "message_id" in wa_cols

        # Every version recorded exactly once.
        mig_rows = store._q(
            "SELECT version, name, applied_at FROM schema_migrations ORDER BY version"
        )
        versions = [int(r["version"]) for r in mig_rows]
        assert len(versions) == len(set(versions))
        assert len(versions) >= 20
    finally:
        store.close()


def test_running_migrations_twice_is_noop(tmp_path: Path) -> None:
    from sotto_worker.cloud.migrations import apply_migrations

    path = tmp_path / "twice.db"
    first = CloudStore(path, Vault(SECRET))
    snapshot_before = [
        tuple(r)
        for r in first._db.execute(
            "SELECT version, name, applied_at FROM schema_migrations ORDER BY version"
        ).fetchall()
    ]
    first.close()

    second = CloudStore(path, Vault(SECRET))
    try:
        snapshot_after_reopen = [
            tuple(r)
            for r in second._db.execute(
                "SELECT version, name, applied_at FROM schema_migrations ORDER BY version"
            ).fetchall()
        ]
        assert snapshot_after_reopen == snapshot_before

        traced: list[str] = []
        second._db.set_trace_callback(traced.append)
        try:
            applied = apply_migrations(second._db)
        finally:
            second._db.set_trace_callback(None)

        assert applied == []
        assert [s for s in traced if _is_ddl(s)] == []
        assert [s for s in traced if _is_begin_immediate(s)] == []
        snapshot_after_direct = [
            tuple(r)
            for r in second._db.execute(
                "SELECT version, name, applied_at FROM schema_migrations ORDER BY version"
            ).fetchall()
        ]
        assert snapshot_after_direct == snapshot_before
    finally:
        second.close()


def _fake_github(requests_log: list[dict[str, Any]]) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8")) if request.content else {}
        requests_log.append({"method": request.method, "path": request.url.path, "body": body})
        if request.method == "POST" and request.url.path.endswith("/issues"):
            return httpx.Response(
                201,
                json={"number": 42, "html_url": "https://github.com/Hasdro/logs/issues/42"},
            )
        return httpx.Response(200, json={"ok": True})

    return httpx.MockTransport(handler)


def test_request_paths_execute_zero_ddl_and_gets_zero_begin_immediate(
    tmp_path: Path, seed: Seed
) -> None:
    gh_requests: list[dict[str, Any]] = []
    store = CloudStore(tmp_path / "trace.db", Vault(SECRET))
    try:
        config = CloudConfig(
            public_origin=ORIGIN,
            static_dir=None,
            secure_cookies=False,
            stt_minter=fake_minter,
            github_transport=_fake_github(gh_requests),
        )
        with TestClient(create_cloud_app(config, store, seed), base_url=ORIGIN) as client:
            r = client.post(
                "/api/v1/auth/signup",
                json={
                    "company": "Trace Corp",
                    "name": "Ada Admin",
                    "email": "ada@trace.test",
                    "password": PASSWORD,
                    "device": {"id": "dev-1", "platform": "web", "label": "Chrome"},
                },
            )
            assert r.status_code == 201, r.text
            signup_body = r.json()
            company_id = str(signup_body["company"]["id"])
            headers = {"authorization": f"Bearer {signup_body['token']}"}

            with store._tx() as db:
                db.execute(
                    "UPDATE signups SET approved_at = ? WHERE company_id = ?",
                    (now_ms(), company_id),
                )

            owner = Principal(
                user_id="owner-1",
                company_id=None,
                role="owner",
                device_id=None,
                email="owner@example.com",
                name="Owner",
            )
            owner_logs.save_repo(
                store, owner, "Hasdro/sales-shield-logs", "tok-" + "obs-test", ip="127.0.0.1"
            )
            owner_logs.toggle_company(store, owner, company_id, True, ip="127.0.0.1")

            def trace_call(fn: Any) -> tuple[Any, list[str], list[str]]:
                statements: list[str] = []
                store._db.set_trace_callback(statements.append)
                try:
                    resp = fn()
                finally:
                    store._db.set_trace_callback(None)
                ddl = [s for s in statements if _is_ddl(s)]
                begins = [s for s in statements if _is_begin_immediate(s)]
                return resp, ddl, begins

            _, logs_ddl, logs_begins = trace_call(lambda: owner_logs.logs_overview(store, owner))
            assert logs_ddl == []
            assert logs_begins == []

            _, lm_ov_ddl, lm_ov_begins = trace_call(
                lambda: owner_local_models.overview(store, owner)
            )
            assert lm_ov_ddl == []
            assert lm_ov_begins == []

            _, setup_ddl, setup_begins = trace_call(
                lambda: owner_setup.owner_setup_steps(store, seed, owner)
            )
            assert setup_ddl == []
            assert setup_begins == []

            bundle_resp, bundle_ddl, bundle_begins = trace_call(
                lambda: client.get("/api/v1/bundle", headers=headers)
            )
            assert bundle_resp.status_code == 200, bundle_resp.text
            assert bundle_ddl == []
            assert bundle_begins == []

            lm_resp, lm_ddl, lm_begins = trace_call(
                lambda: client.get("/api/v1/local-models", headers=headers)
            )
            assert lm_resp.status_code == 200, lm_resp.text
            assert lm_ddl == []
            assert lm_begins == []

            usage_resp, usage_ddl, usage_begins = trace_call(
                lambda: client.post(
                    "/api/v1/usage",
                    json={
                        "call_id": "call-trace-1",
                        "started_at": now_ms() - 60_000,
                        "duration_s": 60,
                        "cards": 1,
                        "playbook_cards": 0,
                        "ai_cards": 1,
                        "holding_lines": 0,
                        "escalations": 0,
                        "p50_ms": 200,
                        "p95_ms": 400,
                        "stt_vendor": "assemblyai",
                        "llm_vendor": "groq",
                    },
                    headers=headers,
                )
            )
            assert usage_resp.status_code == 200, usage_resp.text
            assert usage_ddl == []
            assert len(usage_begins) >= 1

            obs_resp, obs_ddl, obs_begins = trace_call(
                lambda: client.post(
                    "/api/v1/obs/call-logs",
                    json={
                        "call_id": "call-trace-2",
                        "os_version": "macOS 15",
                        "app_version": "0.7.0",
                        "timings": {"p95_ms": 350},
                        "connections": {"stt": "assemblyai", "models": "groq"},
                    },
                    headers=headers,
                )
            )
            assert obs_resp.status_code == 200, obs_resp.text
            assert obs_resp.json()["sent"] is True
            assert obs_ddl == []
            assert len(obs_begins) >= 1
    finally:
        memory_api.configure(None)
        register_coach_store(None)
        store.close()
