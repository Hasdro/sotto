"""Management data (D-022): one SQLite file. Every company-scoped row carries `company_id`, and
every company-scoped method takes the caller's company id and filters on it, so one company can
never read or change another's rows (tests/cloud/test_isolation.py checks every route).

Times are milliseconds since the epoch (UTC). Provider keys are AES-GCM encrypted (vault.py);
the vault name binds a ciphertext to its company and key slot."""

from __future__ import annotations

import sqlite3
import threading
from collections.abc import Mapping
from contextlib import AbstractContextManager
from pathlib import Path
from typing import TYPE_CHECKING, Any, Literal

from sotto_worker.cloud import features
from sotto_worker.cloud.db import (
    _UNSET,
    DAY_MS,
    EMAIL,
    CloudError,
    Database,
    Principal,
    _token_hash,
    now_ms,
)
from sotto_worker.cloud.migrations import apply_migrations
from sotto_worker.cloud.repositories import Repositories
from sotto_worker.cloud.repositories.auth import AuthRepository
from sotto_worker.cloud.repositories.bugs import GITHUB_REPO
from sotto_worker.cloud.repositories.companies import (
    _INTELLIGENCE_DEFAULTS,
    ADDENDUM_MAX_CHARS,
    PLANS,
    RETIRED_SETTINGS,
    ZOHO_NOTIFY_SCOPE,
    CompaniesRepository,
    plan_state,
)
from sotto_worker.cloud.repositories.keys import KEY_ENV
from sotto_worker.cloud.repositories.playbook import PlaybookRepository
from sotto_worker.cloud.repositories.usage import REVIEW_DIMENSIONS
from sotto_worker.cloud.repositories.zoho import ZohoRepository
from sotto_worker.server.vault import Vault

__all__ = [
    "ADDENDUM_MAX_CHARS",
    "DAY_MS",
    "EMAIL",
    "GITHUB_REPO",
    "KEY_ENV",
    "PLANS",
    "RETIRED_SETTINGS",
    "REVIEW_DIMENSIONS",
    "ZOHO_NOTIFY_SCOPE",
    "_INTELLIGENCE_DEFAULTS",
    "CloudError",
    "CloudStore",
    "Principal",
    "_token_hash",
    "now_ms",
    "plan_state",
]

if TYPE_CHECKING:
    from sotto_worker.router import RoutingConfig


SCHEMA = """
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS companies (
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
CREATE TABLE IF NOT EXISTS users (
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
CREATE INDEX IF NOT EXISTS users_company ON users(company_id);
CREATE TABLE IF NOT EXISTS devices (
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
CREATE INDEX IF NOT EXISTS devices_company ON devices(company_id);
CREATE TABLE IF NOT EXISTS sessions (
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
CREATE TABLE IF NOT EXISTS usage (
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
CREATE INDEX IF NOT EXISTS usage_company_time ON usage(company_id, started_at);
CREATE TABLE IF NOT EXISTS call_starts (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  started_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS stt_token_mints (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  call_id TEXT,
  minted_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS stt_token_mints_user ON stt_token_mints(company_id, user_id, minted_at);
CREATE TABLE IF NOT EXISTS company_keys (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  key_env TEXT NOT NULL,
  ciphertext BLOB NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (company_id, key_env)
);
CREATE TABLE IF NOT EXISTS company_settings (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (company_id, key)
);
CREATE TABLE IF NOT EXISTS company_routes (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  stage TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (company_id, stage)
);
CREATE TABLE IF NOT EXISTS playbook (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  details TEXT NOT NULL DEFAULT '',
  follow_up TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'faq',
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS playbook_company ON playbook(company_id);
CREATE TABLE IF NOT EXISTS company_dna (
  company_id TEXT PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  product_offer TEXT NOT NULL DEFAULT '',
  target_buyer_icp TEXT NOT NULL DEFAULT '',
  differentiators_proof TEXT NOT NULL DEFAULT '',
  pricing_terms_bounds TEXT NOT NULL DEFAULT '',
  never_promise_rules TEXT NOT NULL DEFAULT '',
  default_call_goal TEXT NOT NULL DEFAULT '',
  legacy_migrated_context TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS platform_engine_config (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS company_engine_overrides (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT,
  PRIMARY KEY (company_id, key)
);
CREATE TABLE IF NOT EXISTS escalations (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  question TEXT NOT NULL,
  asked_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  answer TEXT,
  updated_at INTEGER NOT NULL,
  transcript_excerpt TEXT,
  call_id TEXT
);
CREATE INDEX IF NOT EXISTS escalations_company ON escalations(company_id, status);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  company_id TEXT,
  actor_id TEXT,
  action TEXT NOT NULL,
  detail TEXT NOT NULL,
  ip TEXT NOT NULL DEFAULT '',
  setting_key TEXT,
  previous_value TEXT,
  new_value TEXT
);
CREATE INDEX IF NOT EXISTS audit_company ON audit(company_id, at);
CREATE TABLE IF NOT EXISTS spent_refresh (
  token_hash TEXT PRIMARY KEY,
  company_id TEXT REFERENCES companies(id) ON DELETE CASCADE,
  sid TEXT NOT NULL,
  spent_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS company_features (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  feature TEXT NOT NULL,
  enabled INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (company_id, feature)
);
CREATE TABLE IF NOT EXISTS company_entitlements (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  feature TEXT NOT NULL,
  entitled INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (company_id, feature)
);
-- Platform-wide, no company data: the owner's global kill switch (D-028).
CREATE TABLE IF NOT EXISTS feature_kill (
  feature TEXT PRIMARY KEY,
  killed_at INTEGER NOT NULL
);
-- Zoho (D-031). The platform OAuth client (owner; one row, no company data) and an optional
-- per-org client that overrides it. Both hold an AES-GCM blob of {client_id, client_secret}.
CREATE TABLE IF NOT EXISTS zoho_platform_client (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  ciphertext BLOB NOT NULL,
  dc TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS company_zoho_client (
  company_id TEXT PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  ciphertext BLOB NOT NULL,
  dc TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
-- Each person's own Zoho connection: the refresh token, encrypted, and where to use it.
CREATE TABLE IF NOT EXISTS zoho_connections (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ciphertext BLOB NOT NULL,
  accounts_server TEXT NOT NULL,
  api_domain TEXT NOT NULL,
  client_scope TEXT NOT NULL,
  connected_at INTEGER NOT NULL,
  PRIMARY KEY (company_id, user_id)
);
-- Zoho writes the agent approved (D-031): one row per idempotency key, so a retried request
-- returns the first result instead of writing twice.
CREATE TABLE IF NOT EXISTS zoho_writes (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  idem_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  zoho_id TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (company_id, user_id, idem_key)
);
-- The structured pre-call brief saved with a call (R10, T-056); company-scoped like usage.
CREATE TABLE IF NOT EXISTS call_briefs (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  call_id TEXT NOT NULL,
  brief_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (company_id, call_id)
);
-- One-time OAuth `state` values (hash only), bound to the person and device that asked.
CREATE TABLE IF NOT EXISTS zoho_states (
  state_hash TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id TEXT,
  redirect_uri TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  browser_hash TEXT
);
-- ZC-02 (draft D-046 (backlog)): the org's Zoho data centre, set by the first detected
-- connection; a default
-- for the connect page. Each person's own DC is on their connection row.
-- ZC-11 (draft D-044 (backlog) data part): the org's defaults an admin sets once; one row per
-- key, audited.
CREATE TABLE IF NOT EXISTS company_defaults (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT,
  PRIMARY KEY (company_id, key)
);
-- UX-39 (draft D-053 (backlog)): emailed password-reset tokens (hash only), single use, 30 minutes.
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY,
  company_id TEXT REFERENCES companies(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE TABLE IF NOT EXISTS zoho_org_dc (
  company_id TEXT PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  dc TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
-- Round 3 (D-087): emailed sign-in codes. Hash only, one live code per address+purpose,
-- 10 minutes, at most 5 guesses, single use — the password-reset shape, with digits.
CREATE TABLE IF NOT EXISTS otp_codes (
  email TEXT NOT NULL,
  purpose TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  used_at INTEGER,
  PRIMARY KEY (email, purpose)
);
-- Round 3 (D-085): the vendor's GitHub repo + token for issue reporting. One platform-wide row;
-- the token is an AES-GCM blob (vault name "platform:github"), the repo name is plain text.
CREATE TABLE IF NOT EXISTS platform_github (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  ciphertext BLOB NOT NULL,
  repo TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
-- Round 3 (D-086): in-app bug reports, reviewed by the vendor before they become GitHub issues.
CREATE TABLE IF NOT EXISTS bug_reports (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  page_url TEXT NOT NULL DEFAULT '',
  screenshot_url TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'new',
  github_issue_url TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bug_reports_created ON bug_reports(created_at);
-- Round 3 (D-085): screenshot attachments for issue reports. The bytes live beside the DB
-- (no filesystem path to configure); the public URL is an unguessable token, image only.
CREATE TABLE IF NOT EXISTS issue_attachments (
  token TEXT PRIMARY KEY,
  content_type TEXT NOT NULL,
  data BLOB NOT NULL,
  created_at INTEGER NOT NULL
);
-- ZC-10 (D-068): owner sign-up approval queue (initialized at core startup too so
-- CloudStore.signup works even if platform routes are not mounted).
CREATE TABLE IF NOT EXISTS signups (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
  company_name TEXT NOT NULL,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  invited_at INTEGER,
  approved_at INTEGER           -- security review H1: AGN's keys only after the owner approves
);
"""

# (table, column, type) added since the first release; see CloudStore._add_missing_columns.
ADDED_COLUMNS = (
    ("escalations", "transcript_excerpt", "TEXT"),  # T-034: the conversation around the question
    ("escalations", "call_id", "TEXT"),
    ("usage", "recording_bytes", "INTEGER"),  # owner, 22 Oct 2026: uploaded call recording
    ("usage", "source", "TEXT"),  # owner, 22 Oct 2026: zoom, teams, meet, 3cx, mic…
    ("usage", "review_json", "TEXT"),  # owner, 22 Oct 2026: the after-call review's numbers
    ("sessions", "sid", "TEXT"),  # D-029: stable id of a refresh-token session (NULL = 0.2.0)
    ("sessions", "refresh_hash", "TEXT"),  # D-029: hash of the current refresh token
    ("sessions", "access_until", "INTEGER"),  # D-029: when the current access token ends
    # D-029 amendment: the refresh token the current pair replaced, and whether that pair has
    # been used yet; until it is, the old one may renew again (a lost response is not theft).
    ("sessions", "prev_refresh_hash", "TEXT"),
    ("sessions", "pair_used", "INTEGER"),
    ("zoho_connections", "scopes", "TEXT"),  # zoho-actions: scopes granted (NULL = read-only era)
    ("sessions", "legacy_hash", "TEXT"),  # the 0.2.0 token a migrated pair replaced
    ("zoho_states", "dc", "TEXT"),  # ZC-02: the DC the person chose with "Change" (else NULL)
    ("zoho_connections", "dc", "TEXT"),  # ZC-02: the person's detected (or chosen) DC
    ("zoho_connections", "failed_at", "INTEGER"),  # ZC-14: last refresh Zoho refused
    ("companies", "billing_plan_code", "TEXT"),  # Round 3 (D-087): the Zoho Billing plan code
    ("usage", "exclude_p95_alarm", "INTEGER"),  # Round 4 (D-096): slow local model excluded
    ("usage", "contact_json", "TEXT"),  # Slice 3B (PROD-004/SAFE-001): per-call Zoho contact
    ("usage", "call_title", "TEXT"),  # Slice 3B: editable call title
    ("playbook", "details", "TEXT NOT NULL DEFAULT ''"),  # Slice 1 (D-138): playbook details
    ("playbook", "follow_up", "TEXT NOT NULL DEFAULT ''"),  # Slice 1 (D-138): follow-up prompt
    ("playbook", "kind", "TEXT NOT NULL DEFAULT 'faq'"),  # Slice 1 (D-138): faq|objection|product
    ("audit", "setting_key", "TEXT"),  # Slice 1 (D-140): structured audit target key
    ("audit", "previous_value", "TEXT"),  # Slice 1 (D-140): structured audit before value
    ("audit", "new_value", "TEXT"),  # Slice 1 (D-140): structured audit after value
)


class CloudStore:
    """Facade over the repositories: every public method delegates to its domain."""

    PLATFORM_ZOHO = ZohoRepository.PLATFORM_ZOHO
    CRM_SECRET_KEY = CompaniesRepository.CRM_SECRET_KEY

    def __init__(self, path: Path | str, vault: Vault) -> None:
        self.database = Database(path, vault)
        self.repos = Repositories(self.database, self)
        apply_migrations(self.database._db)
        self.repos.keys._ensure_byo_migrated()
        self.repos.companies.migrate_legacy_context()

    @property
    def _db(self) -> sqlite3.Connection:
        return self.database._db

    @property
    def _lock(self) -> threading.Lock:
        return self.database._lock

    @property
    def _vault(self) -> Vault:
        return self.database.vault

    @property
    def _read_path(self) -> str | None:
        return self.database._read_path

    def _tx(self) -> AbstractContextManager[sqlite3.Connection]:
        return self.database._tx()

    def _read_conn(self, read_path: str) -> sqlite3.Connection:
        return self.database._read_conn(read_path)

    def _q(self, sql: str, args: tuple[Any, ...] = ()) -> list[sqlite3.Row]:
        return self.database._q(sql, args)

    def close(self) -> None:
        return self.database.close()

    def backup(self, target: Path) -> None:
        return self.database.backup(target)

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
        return self.database.audit(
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

    @staticmethod
    def hash_new_password(password: str) -> str:
        return AuthRepository.hash_new_password(password)

    def prepare_signup(
        self, *, company: str, name: str, email: str, password: str, require_approval: bool = True
    ) -> None:
        return self.repos.companies.prepare_signup(
            company=company,
            name=name,
            email=email,
            password=password,
            require_approval=require_approval,
        )

    def signup(
        self,
        *,
        company: str,
        name: str,
        email: str,
        password: str,
        phone: str = "",
        ip: str = "",
        examples: list[dict[str, Any]] | None = None,
        require_approval: bool = True,
        pw_hash: str | None = None,
    ) -> tuple[str, str]:
        return self.repos.companies.signup(
            company=company,
            name=name,
            email=email,
            password=password,
            phone=phone,
            ip=ip,
            examples=examples,
            require_approval=require_approval,
            pw_hash=pw_hash,
        )

    def add_examples(self, company_id: str, examples: list[dict[str, Any]]) -> int:
        return self.repos.playbook.add_examples(company_id, examples)

    def upsert_seed(self, company_id: str, items: Any) -> dict[str, int]:
        return self.repos.playbook.upsert_seed(company_id, items)

    def company_by_name(self, name: str) -> str | None:
        return self.repos.companies.company_by_name(name)

    def create_owner(self, email: str, name: str, password: str) -> str:
        return self.repos.auth.create_owner(email, name, password)

    def owner_exists(self) -> bool:
        return self.repos.auth.owner_exists()

    def user_row(self, user_id: str) -> sqlite3.Row | None:
        return self.repos.auth.user_row(user_id)

    def lookup_login_user(self, email: str) -> sqlite3.Row | None:
        return self.repos.auth.lookup_login_user(email)

    @staticmethod
    def verify_login_user(user: sqlite3.Row | None, password: str) -> sqlite3.Row | None:
        return AuthRepository.verify_login_user(user, password)

    def check_login(self, email: str, password: str) -> sqlite3.Row | None:
        return self.repos.auth.check_login(email, password)

    def stored_password_hash(self, user_id: str) -> str | None:
        return self.repos.auth.stored_password_hash(user_id)

    @staticmethod
    def prepare_password_change(
        who: Principal, current: str, new: str, stored_hash: str | None
    ) -> str:
        return AuthRepository.prepare_password_change(who, current, new, stored_hash)

    def apply_password_change(self, who: Principal, new_hash: str) -> None:
        return self.repos.auth.apply_password_change(who, new_hash)

    def change_password(self, who: Principal, current: str, new: str) -> None:
        return self.repos.auth.change_password(who, current, new)

    def open_session(
        self, user: sqlite3.Row, *, kind: str, device: dict[str, Any] | None = None
    ) -> str:
        return self.repos.auth.open_session(user, kind=kind, device=device)

    def open_pair(self, user: sqlite3.Row, *, device: dict[str, Any]) -> dict[str, Any]:
        return self.repos.auth.open_pair(user, device=device)

    def refresh(self, refresh_token: str, *, ip: str = "") -> dict[str, Any] | str:
        return self.repos.auth.refresh(refresh_token, ip=ip)

    def migrate_token(self, token: str) -> dict[str, Any] | str:
        return self.repos.auth.migrate_token(token)

    def ended_reason(self, token: str | None) -> str:
        return self.repos.auth.ended_reason(token)

    def migrate(self, who: Principal) -> dict[str, Any]:
        return self.repos.auth.migrate(who)

    def principal(self, token: str | None, *, kind: str) -> Principal | None:
        return self.repos.auth.principal(token, kind=kind)

    def close_session(self, token: str) -> None:
        return self.repos.auth.close_session(token)

    def devices(self, who: Principal, *, all_users: bool = False) -> list[dict[str, Any]]:
        return self.repos.auth.devices(who, all_users=all_users)

    def revoke_device(self, who: Principal, device_id: str, *, ip: str = "") -> None:
        return self.repos.auth.revoke_device(who, device_id, ip=ip)

    def minutes_used(self, company_id: str, t: int | None = None) -> int:
        return self.repos.companies.minutes_used(company_id, t)

    def company_row(self, company_id: str) -> sqlite3.Row:
        return self.repos.companies.company_row(company_id)

    def me(self, who: Principal) -> dict[str, Any]:
        return self.repos.companies.me(who)

    def settings(self, company_id: str) -> dict[str, Any]:
        return self.repos.companies.settings(company_id)

    def set_settings(self, who: Principal, changes: dict[str, Any], *, ip: str = "") -> None:
        return self.repos.companies.set_settings(who, changes, ip=ip)

    def set_key(self, who: Principal, key_env: str, value: str, *, ip: str = "") -> None:
        return self.repos.keys.set_key(who, key_env, value, ip=ip)

    def delete_key(self, who: Principal, key_env: str, *, ip: str = "") -> None:
        return self.repos.keys.delete_key(who, key_env, ip=ip)

    def stored_key(self, who: Principal, key_env: str) -> str | None:
        return self.repos.keys.stored_key(who, key_env)

    def key_status(self, who: Principal) -> dict[str, int]:
        return self.repos.keys.key_status(who)

    def own_key_status(self, who: Principal) -> dict[str, int]:
        return self.repos.keys.own_key_status(who)

    def key_sources(self, who: Principal) -> dict[str, tuple[int, str]]:
        return self.repos.keys.key_sources(who)

    def effective_key(
        self, who: Principal, key_env: str, *, platform_withheld: bool = False
    ) -> str | None:
        return self.repos.keys.effective_key(who, key_env, platform_withheld=platform_withheld)

    def effective_key_source(
        self, who: Principal, key_env: str, *, platform_withheld: bool = False
    ) -> tuple[str, Literal["platform", "company"]] | None:
        return self.repos.keys.effective_key_source(
            who, key_env, platform_withheld=platform_withheld
        )

    def keys_for_call(
        self,
        who: Principal,
        needed: set[str] | None = None,
        *,
        ip: str = "",
        platform_withheld: bool = False,
    ) -> dict[str, str]:
        return self.repos.keys.keys_for_call(
            who, needed, ip=ip, platform_withheld=platform_withheld
        )

    def routes(self, company_id: str) -> dict[str, tuple[str, str]]:
        return self.repos.keys.routes(company_id)

    def set_route(
        self, who: Principal, stage: str, provider_id: str, model: str, *, ip: str = ""
    ) -> None:
        return self.repos.keys.set_route(who, stage, provider_id, model, ip=ip)

    def reset_route(self, who: Principal, stage: str, *, ip: str = "") -> None:
        return self.repos.keys.reset_route(who, stage, ip=ip)

    def playbook(self, company_id: str) -> list[dict[str, Any]]:
        return self.repos.playbook.playbook(company_id)

    @staticmethod
    def _entry(data: dict[str, Any]) -> tuple[str, str, list[str]]:
        return PlaybookRepository._entry(data)

    def _insert_playbook_entry(
        self,
        db: sqlite3.Connection,
        who: Principal,
        *,
        question: Any,
        answer: Any,
        ip: str = "",
        tags: Any = None,
        details: Any = None,
        follow_up: Any = None,
        kind: Any = None,
    ) -> str:
        return self.repos.playbook._insert_playbook_entry(
            db,
            who,
            question=question,
            answer=answer,
            ip=ip,
            tags=tags,
            details=details,
            follow_up=follow_up,
            kind=kind,
        )

    def add_entry(self, who: Principal, data: dict[str, Any], *, ip: str = "") -> str:
        return self.repos.playbook.add_entry(who, data, ip=ip)

    def update_entry(
        self, who: Principal, entry_id: str, data: dict[str, Any], *, ip: str = ""
    ) -> None:
        return self.repos.playbook.update_entry(who, entry_id, data, ip=ip)

    def delete_entry(self, who: Principal, entry_id: str, *, ip: str = "") -> None:
        return self.repos.playbook.delete_entry(who, entry_id, ip=ip)

    def add_escalation(
        self, who: Principal, question: str, excerpt: str = "", call_id: str = ""
    ) -> tuple[str, bool]:
        return self.repos.escalations.add_escalation(who, question, excerpt, call_id)

    def escalation_recipients(self, company_id: str) -> list[str]:
        return self.repos.escalations.escalation_recipients(company_id)

    def escalations(self, who: Principal) -> list[dict[str, Any]]:
        return self.repos.escalations.escalations(who)

    def answer_escalation(
        self, who: Principal, item_id: str, answer: str, *, add: bool, ip: str = ""
    ) -> None:
        return self.repos.escalations.answer_escalation(who, item_id, answer, add=add, ip=ip)

    def dismiss_escalation(self, who: Principal, item_id: str, *, ip: str = "") -> None:
        return self.repos.escalations.dismiss_escalation(who, item_id, ip=ip)

    def team(self, who: Principal) -> list[dict[str, Any]]:
        return self.repos.auth.team(who)

    def prepare_invite(self, who: Principal, email: str, name: str, role: str) -> str:
        return self.repos.auth.prepare_invite(who, email, name, role)

    def invite(
        self,
        who: Principal,
        email: str,
        name: str,
        role: str,
        *,
        ip: str = "",
        password: str | None = None,
        pw_hash: str | None = None,
    ) -> tuple[str, str]:
        return self.repos.auth.invite(
            who, email, name, role, ip=ip, password=password, pw_hash=pw_hash
        )

    def set_member(
        self, who: Principal, user_id: str, data: dict[str, Any], *, ip: str = ""
    ) -> None:
        return self.repos.auth.set_member(who, user_id, data, ip=ip)

    def start_call(self, who: Principal, call_id: str) -> None:
        return self.repos.usage.start_call(who, call_id)

    def call_started_by(self, who: Principal, call_id: str) -> bool:
        return self.repos.usage.call_started_by(who, call_id)

    def record_stt_mint(self, who: Principal, call_id: str | None = None) -> None:
        return self.repos.usage.record_stt_mint(who, call_id)

    def report_usage(self, who: Principal, data: dict[str, Any], platform: str) -> tuple[str, bool]:
        return self.repos.usage.report_usage(who, data, platform)

    def call_contact(self, who: Principal, call_id: str) -> dict[str, str] | None:
        return self.repos.usage.call_contact(who, call_id)

    def set_call_contact(
        self, who: Principal, call_id: str, data: dict[str, Any]
    ) -> dict[str, str] | None:
        return self.repos.usage.set_call_contact(who, call_id, data)

    def update_call_meta(
        self, who: Principal, call_id: str, data: dict[str, Any]
    ) -> dict[str, Any]:
        return self.repos.usage.update_call_meta(who, call_id, data)

    def require_own_call(self, who: Principal, call_id: str) -> None:
        return self.repos.usage.require_own_call(who, call_id)

    def recording_call(self, who: Principal, call_id: str, *, upload: bool) -> str:
        return self.repos.usage.recording_call(who, call_id, upload=upload)

    def set_review(self, who: Principal, call_id: str, data: dict[str, Any]) -> dict[str, Any]:
        return self.repos.usage.set_review(who, call_id, data)

    def set_recording(self, who: Principal, call_id: str, size: int | None) -> None:
        return self.repos.usage.set_recording(who, call_id, size)

    def company_usage(self, who: Principal, days: int = 30) -> list[dict[str, Any]]:
        return self.repos.usage.company_usage(who, days)

    def connections(self, company_id: str) -> frozenset[str]:
        return self.repos.companies.connections(company_id)

    def feature_layers(self, company_id: str) -> features.Layers:
        return self.repos.companies.feature_layers(company_id)

    def person_layers(self, who: Principal) -> features.Layers:
        return self.repos.companies.person_layers(who)

    def feature_state(self, who: Principal, feature: str) -> features.Effective:
        return self.repos.companies.feature_state(who, feature)

    def org_feature_on(self, company_id: str, feature: str) -> bool:
        return self.repos.companies.org_feature_on(company_id, feature)

    def require_feature(self, who: Principal, feature: str) -> None:
        return self.repos.companies.require_feature(who, feature)

    def features_for(self, who: Principal) -> dict[str, dict[str, Any]]:
        return self.repos.companies.features_for(who)

    def company_features(self, who: Principal) -> list[dict[str, Any]]:
        return self.repos.companies.company_features(who)

    def set_company_feature(
        self, who: Principal, feature: str, enabled: object, *, ip: str = ""
    ) -> None:
        return self.repos.companies.set_company_feature(who, feature, enabled, ip=ip)

    def owner_features(self) -> dict[str, Any]:
        return self.repos.companies.owner_features()

    def owner_set_entitlements(
        self, owner: Principal, company_id: str, changes: dict[str, Any], *, ip: str = ""
    ) -> None:
        return self.repos.companies.owner_set_entitlements(owner, company_id, changes, ip=ip)

    def owner_set_kill(
        self, owner: Principal, feature: str, killed: object, *, ip: str = ""
    ) -> None:
        return self.repos.companies.owner_set_kill(owner, feature, killed, ip=ip)

    def _p95_30d(self, since: int, company_id: str | None = None) -> tuple[int | None, int]:
        return self.repos.companies._p95_30d(since, company_id)

    def owner_speed_stats(self, window_days: int = 30) -> dict[str, Any]:
        return self.repos.companies.owner_speed_stats(window_days)

    def owner_stats(self) -> dict[str, Any]:
        return self.repos.companies.owner_stats()

    def owner_companies(self) -> list[dict[str, Any]]:
        return self.repos.companies.owner_companies()

    def owner_company(self, company_id: str) -> dict[str, Any]:
        return self.repos.companies.owner_company(company_id)

    def owner_create_company(
        self,
        owner: Principal,
        *,
        name: str,
        admin_email: str,
        admin_name: str,
        plan: str,
        ip: str = "",
    ) -> tuple[str, str]:
        return self.repos.companies.owner_create_company(
            owner, name=name, admin_email=admin_email, admin_name=admin_name, plan=plan, ip=ip
        )

    def create_company_from_crm(
        self,
        *,
        company: str,
        admin_name: str,
        admin_email: str,
        zoho_plan_code: str,
        trial: bool,
        ip: str = "",
    ) -> tuple[str, str] | None:
        return self.repos.companies.create_company_from_crm(
            company=company,
            admin_name=admin_name,
            admin_email=admin_email,
            zoho_plan_code=zoho_plan_code,
            trial=trial,
            ip=ip,
        )

    def owner_update_company(
        self, owner: Principal, company_id: str, data: dict[str, Any], *, ip: str = ""
    ) -> None:
        return self.repos.companies.owner_update_company(owner, company_id, data, ip=ip)

    def owner_reset_password(self, owner: Principal, user_id: str, *, ip: str = "") -> str:
        return self.repos.auth.owner_reset_password(owner, user_id, ip=ip)

    def owner_set_user_active(
        self, owner: Principal, user_id: str, active: bool, *, ip: str = ""
    ) -> None:
        return self.repos.auth.owner_set_user_active(owner, user_id, active, ip=ip)

    def owner_revoke_device(self, owner: Principal, device_id: str, *, ip: str = "") -> None:
        return self.repos.auth.owner_revoke_device(owner, device_id, ip=ip)

    def owner_delete_company(self, owner: Principal, company_id: str, *, ip: str = "") -> None:
        return self.repos.companies.owner_delete_company(owner, company_id, ip=ip)

    def company_audit(
        self, who: Principal, limit: int = 200, *, include_system: bool = False
    ) -> list[dict[str, Any]]:
        return self.repos.companies.company_audit(who, limit, include_system=include_system)

    AUDIT_NOISE_ACTIONS = CompaniesRepository.AUDIT_NOISE_ACTIONS

    def owner_audit_actions(self) -> list[str]:
        return self.repos.companies.owner_audit_actions()

    def owner_audit_hidden_count(
        self,
        *,
        company_id: str | None = None,
        q: str = "",
        action: str = "",
        exact: bool = False,
    ) -> int:
        return self.repos.companies.owner_audit_hidden_count(
            company_id=company_id, q=q, action=action, exact=exact
        )

    def owner_audit(
        self,
        company_id: str | None = None,
        limit: int = 200,
        *,
        offset: int = 0,
        q: str = "",
        action: str = "",
        exact: bool = False,
        hide_noise: bool = False,
    ) -> list[dict[str, Any]]:
        return self.repos.companies.owner_audit(
            company_id,
            limit,
            offset=offset,
            q=q,
            action=action,
            exact=exact,
            hide_noise=hide_noise,
        )

    def owner_audit_count(
        self,
        *,
        company_id: str | None = None,
        q: str = "",
        action: str = "",
        exact: bool = False,
        hide_noise: bool = False,
    ) -> int:
        return self.repos.companies.owner_audit_count(
            company_id=company_id, q=q, action=action, exact=exact, hide_noise=hide_noise
        )

    def _zoho_client_blob(self, client_id: str, client_secret: str) -> str:
        return self.repos.zoho._zoho_client_blob(client_id, client_secret)

    @staticmethod
    def _zoho_dc(dc: str) -> str:
        return ZohoRepository._zoho_dc(dc)

    def set_platform_zoho_client(
        self, owner: Principal, client_id: str, client_secret: str, dc: str, *, ip: str = ""
    ) -> None:
        return self.repos.zoho.set_platform_zoho_client(owner, client_id, client_secret, dc, ip=ip)

    def delete_platform_zoho_client(self, owner: Principal, *, ip: str = "") -> None:
        return self.repos.zoho.delete_platform_zoho_client(owner, ip=ip)

    def set_org_zoho_client(
        self, who: Principal, client_id: str, client_secret: str, dc: str, *, ip: str = ""
    ) -> None:
        return self.repos.zoho.set_org_zoho_client(who, client_id, client_secret, dc, ip=ip)

    def owner_set_org_zoho_client(
        self,
        owner: Principal,
        company_id: str,
        client_id: str,
        client_secret: str,
        dc: str,
        *,
        ip: str = "",
    ) -> None:
        return self.repos.zoho.owner_set_org_zoho_client(
            owner, company_id, client_id, client_secret, dc, ip=ip
        )

    def owner_delete_org_zoho_client(
        self, owner: Principal, company_id: str, *, ip: str = ""
    ) -> None:
        return self.repos.zoho.owner_delete_org_zoho_client(owner, company_id, ip=ip)

    def delete_org_zoho_client(self, who: Principal, *, ip: str = "") -> None:
        return self.repos.zoho.delete_org_zoho_client(who, ip=ip)

    def zoho_client_status(self, company_id: str | None) -> dict[str, Any]:
        return self.repos.zoho.zoho_client_status(company_id)

    def zoho_client_main(self) -> dict[str, Any] | None:
        return self.repos.zoho.zoho_client_main()

    def zoho_client(self, company_id: str, dc: str | None = None) -> dict[str, Any] | None:
        return self.repos.zoho.zoho_client(company_id, dc)

    def zoho_new_state(self, who: Principal, redirect_uri: str, *, ttl_ms: int = 10 * 60000) -> str:
        return self.repos.zoho.zoho_new_state(who, redirect_uri, ttl_ms=ttl_ms)

    def zoho_peek_state(self, state: str) -> sqlite3.Row | None:
        return self.repos.zoho.zoho_peek_state(state)

    def zoho_bind_browser(self, state: str, browser: str) -> bool:
        return self.repos.zoho.zoho_bind_browser(state, browser)

    def zoho_spend_state(self, state: str, browser: str) -> sqlite3.Row | None:
        return self.repos.zoho.zoho_spend_state(state, browser)

    def zoho_save_connection(
        self,
        company_id: str,
        user_id: str,
        *,
        refresh_token: str,
        accounts_server: str,
        api_domain: str,
        client_scope: str,
        scopes: str = "",
        dc: str | None = None,
        ip: str = "",
    ) -> None:
        return self.repos.zoho.zoho_save_connection(
            company_id,
            user_id,
            refresh_token=refresh_token,
            accounts_server=accounts_server,
            api_domain=api_domain,
            client_scope=client_scope,
            scopes=scopes,
            dc=dc,
            ip=ip,
        )

    def zoho_choose_dc(self, state: str, dc: str | None) -> None:
        return self.repos.zoho.zoho_choose_dc(state, dc)

    def zoho_known_dc(self, company_id: str, user_id: str) -> str | None:
        return self.repos.zoho.zoho_known_dc(company_id, user_id)

    def zoho_mark_refresh(self, who: Principal, *, ok: bool) -> None:
        return self.repos.zoho.zoho_mark_refresh(who, ok=ok)

    def zoho_connected(self, who: Principal) -> bool:
        return self.repos.zoho.zoho_connected(who)

    def zoho_scopes(self, who: Principal) -> set[str]:
        return self.repos.zoho.zoho_scopes(who)

    def zoho_connection(self, who: Principal) -> dict[str, Any] | None:
        return self.repos.zoho.zoho_connection(who)

    def zoho_connection_status(self, who: Principal) -> dict[str, Any]:
        return self.repos.zoho.zoho_connection_status(who)

    def zoho_delete_connection(self, who: Principal, *, ip: str = "") -> None:
        return self.repos.zoho.zoho_delete_connection(who, ip=ip)

    def zoho_audit(self, who: Principal, action: str, detail: str, *, ip: str = "") -> None:
        return self.repos.zoho.zoho_audit(who, action, detail, ip=ip)

    def zoho_write_begin(self, who: Principal, idem_key: str, kind: str) -> dict[str, Any] | None:
        return self.repos.zoho.zoho_write_begin(who, idem_key, kind)

    def zoho_write_done(
        self, who: Principal, idem_key: str, kind: str, zoho_id: str, detail: str, *, ip: str = ""
    ) -> None:
        return self.repos.zoho.zoho_write_done(who, idem_key, kind, zoho_id, detail, ip=ip)

    def zoho_write_failed(self, who: Principal, idem_key: str, kind: str, why: str) -> None:
        return self.repos.zoho.zoho_write_failed(who, idem_key, kind, why)

    def zoho_write_unknown(self, who: Principal, idem_key: str, kind: str, why: str) -> None:
        return self.repos.zoho.zoho_write_unknown(who, idem_key, kind, why)

    def save_call_brief(self, who: Principal, call_id: str, brief: dict[str, Any]) -> None:
        return self.repos.zoho.save_call_brief(who, call_id, brief)

    def call_brief(self, who: Principal, call_id: str) -> dict[str, Any] | None:
        return self.repos.zoho.call_brief(who, call_id)

    def _defaults_raw(self, company_id: str) -> dict[str, Any]:
        return self.repos.companies._defaults_raw(company_id)

    def text_defaults(self, company_id: str) -> dict[str, str]:
        return self.repos.companies.text_defaults(company_id)

    def manager_of(self, company_id: str) -> dict[str, Any]:
        return self.repos.companies.manager_of(company_id)

    def company_defaults(self, who: Principal) -> dict[str, Any]:
        return self.repos.companies.company_defaults(who)

    def set_company_defaults(
        self, who: Principal, changes: dict[str, Any], *, ip: str = ""
    ) -> dict[str, Any]:
        return self.repos.companies.set_company_defaults(who, changes, ip=ip)

    def config_health(self, who: Principal) -> dict[str, Any]:
        return self.repos.companies.config_health(who)

    def reset_request(self, email: str, *, ip: str = "") -> tuple[str, sqlite3.Row] | None:
        return self.repos.auth.reset_request(email, ip=ip)

    def reset_confirm(self, token: str, new: str, *, ip: str = "") -> None:
        return self.repos.auth.reset_confirm(token, new, ip=ip)

    def request_otp(self, email: str, purpose: str, *, ip: str = "") -> str | None:
        return self.repos.auth.request_otp(email, purpose, ip=ip)

    def verify_otp(self, email: str, code: str, purpose: str, *, ip: str = "") -> sqlite3.Row:
        return self.repos.auth.verify_otp(email, code, purpose, ip=ip)

    def rotate_crm_secret(self, owner: Principal, *, ip: str = "") -> str:
        return self.repos.companies.rotate_crm_secret(owner, ip=ip)

    def crm_secret_ok(self, given: str | None) -> bool:
        return self.repos.companies.crm_secret_ok(given)

    def github_status(self) -> dict[str, Any]:
        return self.repos.bugs.github_status()

    def github_save(
        self, owner: Principal, *, repo: str, token: str, ip: str = ""
    ) -> dict[str, Any]:
        return self.repos.bugs.github_save(owner, repo=repo, token=token, ip=ip)

    def github_delete(self, owner: Principal, *, ip: str = "") -> None:
        return self.repos.bugs.github_delete(owner, ip=ip)

    def github_token(self) -> tuple[str, str] | None:
        return self.repos.bugs.github_token()

    def save_issue_attachment(self, token: str, content_type: str, data: bytes) -> None:
        return self.repos.bugs.save_issue_attachment(token, content_type, data)

    def issue_attachment(self, token: str) -> tuple[str, bytes] | None:
        return self.repos.bugs.issue_attachment(token)

    def prune_orphan_issue_attachments(self, older_than_ms: int) -> int:
        return self.repos.bugs.prune_orphan_issue_attachments(older_than_ms)

    def create_bug_report(
        self,
        who: Principal,
        *,
        title: str,
        description: str,
        page_url: str = "",
        screenshot_url: str = "",
        ip: str = "",
    ) -> str:
        return self.repos.bugs.create_bug_report(
            who,
            title=title,
            description=description,
            page_url=page_url,
            screenshot_url=screenshot_url,
            ip=ip,
        )

    def bug_reports(self, status: str | None = None) -> list[dict[str, Any]]:
        return self.repos.bugs.bug_reports(status)

    def bug_report(self, report_id: str) -> dict[str, Any]:
        return self.repos.bugs.bug_report(report_id)

    def update_bug_report(
        self, owner: Principal, report_id: str, data: dict[str, Any], *, ip: str = ""
    ) -> dict[str, Any]:
        return self.repos.bugs.update_bug_report(owner, report_id, data, ip=ip)

    def mark_bug_report_submitted(self, report_id: str, issue_url: str) -> None:
        return self.repos.bugs.mark_bug_report_submitted(report_id, issue_url)

    def billing_info(self, who: Principal) -> dict[str, Any]:
        return self.repos.companies.billing_info(who)

    def migrate_legacy_context(self) -> int:
        return self.repos.companies.migrate_legacy_context()

    def dna_row(self, company_id: str) -> dict[str, str] | None:
        return self.repos.companies.dna_row(company_id)

    def dna(self, company_id: str) -> dict[str, str]:
        return self.repos.companies.dna(company_id)

    def set_dna(
        self,
        who: Principal,
        fields: Mapping[str, Any],
        *,
        company_id: str | None = None,
        ip: str = "",
    ) -> dict[str, str]:
        return self.repos.companies.set_dna(who, fields, company_id=company_id, ip=ip)

    @staticmethod
    def default_engine_value(key: str, *, routing: RoutingConfig | None = None) -> Any:
        return CompaniesRepository.default_engine_value(key, routing=routing)

    def platform_engine_config(self) -> dict[str, Any]:
        return self.repos.companies.platform_engine_config()

    def platform_engine_metadata(self) -> dict[str, int]:
        return self.repos.companies.platform_engine_metadata()

    def set_platform_engine_config(
        self, owner: Principal, changes: Mapping[str, Any], *, ip: str = ""
    ) -> dict[str, Any]:
        return self.repos.companies.set_platform_engine_config(owner, changes, ip=ip)

    def delete_platform_engine_config(self, owner: Principal, key: str, *, ip: str = "") -> None:
        return self.repos.companies.delete_platform_engine_config(owner, key, ip=ip)

    def company_engine_overrides(self, company_id: str) -> dict[str, Any]:
        return self.repos.companies.company_engine_overrides(company_id)

    def company_engine_override_metadata(self, company_id: str) -> dict[str, dict[str, Any]]:
        return self.repos.companies.company_engine_override_metadata(company_id)

    def set_company_engine_override(
        self, actor: Principal, company_id: str, changes: Mapping[str, Any], *, ip: str = ""
    ) -> dict[str, Any]:
        return self.repos.companies.set_company_engine_override(actor, company_id, changes, ip=ip)

    def delete_company_engine_override(
        self, actor: Principal, company_id: str, key: str, *, ip: str = ""
    ) -> None:
        return self.repos.companies.delete_company_engine_override(actor, company_id, key, ip=ip)

    @staticmethod
    def _apply_engine_layer(target: dict[str, Any], layer: Mapping[str, Any]) -> None:
        return CompaniesRepository._apply_engine_layer(target, layer)

    def effective_engine_config(
        self, company_id: str, *, routing: RoutingConfig | None = None
    ) -> dict[str, Any]:
        return self.repos.companies.effective_engine_config(company_id, routing=routing)

    def effective_company_addenda(self, company_id: str) -> dict[str, str]:
        return self.repos.companies.effective_company_addenda(company_id)

    def resolve_engine_key(
        self, company_id: str, key: str, *, routing: RoutingConfig | None = None
    ) -> dict[str, Any]:
        return self.repos.companies.resolve_engine_key(company_id, key, routing=routing)

    def is_context_source_enabled(self, company_id: str, kind: str) -> bool:
        return self.repos.companies.is_context_source_enabled(company_id, kind)
