"""Companies: sign-up, settings, features, owner views, defaults, DNA and engine config."""

from __future__ import annotations

import calendar
import dataclasses
import functools
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import sqlite3
import time
import uuid
from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, cast

from sotto_worker.cloud import db as dbm
from sotto_worker.cloud import features
from sotto_worker.cloud.db import (
    _UNSET,
    DAY_MS,
    EMAIL,
    CloudError,
    Principal,
    Repository,
    _clean,
    _hash_pw,
)
from sotto_worker.cloud.passwords import new_temporary_password, password_problem
from sotto_worker.cloud.repositories.keys import BYO
from sotto_worker.company import (
    CLIENT_LLM_STAGES,
    DEFAULT_CONTEXT_SOURCES,
    DEFAULT_TIMING_MS,
    DEFAULT_VERDICTS,
    DNA_FIELDS,
    PROMPT_MODES,
    base_stage_params,
    default_pace,
    empty_dna,
)

if TYPE_CHECKING:
    from sotto_worker.router import RoutingConfig


# Plan presets: seats and monthly call minutes. The owner can override both per company.
PLANS: dict[str, dict[str, int]] = {
    "trial": {"seats": 3, "minutes": 300, "days": 14},
    # Round 3 (D-088): starter is 3 seats, to match the Zoho Billing Starter product (3 agents).
    "starter": {"seats": 3, "minutes": 2_000},
    "growth": {"seats": 10, "minutes": 5_000},
    "scale": {"seats": 100, "minutes": 20_000},
    "team": {"seats": 20, "minutes": 10_000},
    "custom": {"seats": 50, "minutes": 50_000},
}

# Round 3 (D-087/D-090): the Zoho Billing plan codes the CRM sends, and what the client billing
# section shows. Prices are the Zoho Billing prices (AED/month).
ZOHO_PLAN_MAP = {
    "SHIELD-STARTER": "starter",
    "SHIELD-GROWTH": "growth",
    "SHIELD-SCALE": "scale",
}

# internal plan -> (display name, monthly price in AED, Zoho code, next plan up). `team`/`custom`
# predate the Zoho ladder and have no Zoho price or upgrade page.
BILLING_PLANS: dict[str, dict[str, Any]] = {
    "trial": {"name": "Trial", "price_aed": 0, "zoho_code": None, "upgrade_to": "starter"},
    "starter": {
        "name": "Starter",
        "price_aed": 990,
        "zoho_code": "SHIELD-STARTER",
        "upgrade_to": "growth",
    },
    "growth": {
        "name": "Growth",
        "price_aed": 2490,
        "zoho_code": "SHIELD-GROWTH",
        "upgrade_to": "scale",
    },
    "scale": {"name": "Scale", "price_aed": 4990, "zoho_code": "SHIELD-SCALE", "upgrade_to": None},
    "team": {"name": "Team", "price_aed": None, "zoho_code": None, "upgrade_to": None},
    "custom": {"name": "Custom", "price_aed": None, "zoho_code": None, "upgrade_to": None},
}

DEFAULT_ZOHO_HOSTED_URLS: dict[str, str] = {
    "SHIELD-STARTER": "https://billing.zohosecure.com/subscribe/395005657ac33fead73baa455ab040b3b9de07abf9a0975fad482bf477cf719e/SHIELD-STARTER",
    "SHIELD-GROWTH": "https://billing.zohosecure.com/subscribe/395005657ac33fead73baa455ab040b3b9de07abf9a0975fad482bf477cf719e/SHIELD-GROWTH",
    "SHIELD-SCALE": "https://billing.zohosecure.com/subscribe/395005657ac33fead73baa455ab040b3b9de07abf9a0975fad482bf477cf719e/SHIELD-SCALE",
}

_log = logging.getLogger(__name__)


def load_zoho_hosted_urls(raw: str | None) -> dict[str, str]:
    """Defaults, with valid https entries of `raw` (JSON {plan code: url}) laid over them."""
    urls = dict(DEFAULT_ZOHO_HOSTED_URLS)
    if not raw or not raw.strip():
        return urls
    try:
        data = json.loads(raw)
    except ValueError:
        data = None
    if not isinstance(data, dict):
        _log.warning("SOTTO_ZOHO_HOSTED_URLS_JSON ignored: not a JSON object")
        return urls
    rejected = 0
    for code, url in data.items():
        if code in urls and isinstance(url, str) and url.startswith("https://"):
            urls[code] = url
        else:
            rejected += 1
    if rejected:
        _log.warning(
            "SOTTO_ZOHO_HOSTED_URLS_JSON: %d entries ignored (unknown code or not https)", rejected
        )
    return urls


ZOHO_HOSTED_URLS = load_zoho_hosted_urls(os.environ.get("SOTTO_ZOHO_HOSTED_URLS_JSON"))

CARD_RELEASE_MODES = ("got_it", "timeout")
DEFAULT_CARD_RELEASE = "got_it"
DEFAULT_CARD_RELEASE_SECONDS = 30
MIN_CARD_RELEASE_SECONDS = 10
MAX_CARD_RELEASE_SECONDS = 120

SETTINGS: dict[str, tuple[type, tuple[object, ...]]] = {
    "ai_answers_allowed": (bool, ()),
    "backup_allowed": (bool, ()),
    "card_language": (str, ("auto", "en", "ar")),
    "audio_retention_days": (int, (0, 7, 30, 90, 365)),
    # Where unanswered questions are emailed (R2 step 4); empty = the managers (owner, 22 Oct).
    "manager_email": (str, ()),
    # D-165: how a shown card is released ("got_it" default, or "timeout" after N seconds).
    "card_release": (str, CARD_RELEASE_MODES),
    "card_release_seconds": (int, ()),
}

CONTEXT_MAX_CHARS = 8000

DNA_GOAL_MAX_CHARS = 500

ADDENDUM_MAX_CHARS = 4000

# D-062: `agent_context` is a platform default; D-138: `context` is retired in favor of
# `company_dna` (set_settings keeps transitional validation + sync until Wave 2 switches UI).
RETIRED_SETTINGS = frozenset({"agent_context", "context"})

_ENGINE_STAGE_RE = re.compile(r"^[a-z][a-z0-9_]{0,39}$")

_ENGINE_DELETE_KEY_RE = re.compile(r"^[a-z][a-z0-9_.:-]{1,119}$")

_ADDENDUM_FORBIDDEN_RE = re.compile(r"</?company_instructions>|---turn---", re.IGNORECASE)

# Lowercase [a-z0-9][a-z0-9_.:-]{0,63} after `integration:`, matching
# INTEGRATION_SOURCE_SUFFIX_PATTERN in packages/shared/src/context.ts.
_INTEGRATION_SOURCE_RE = re.compile(r"^integration:[a-z0-9][a-z0-9_.:-]{0,63}$")

_REASONING_EFFORTS = frozenset({"none", "minimal", "low", "medium", "high"})


@functools.lru_cache(maxsize=1)
def _known_prompt_keys() -> frozenset[str]:
    from sotto_worker.runtime import SEED

    return frozenset(p.stem for p in (SEED / "prompts").glob("*.md") if p.name != "README.md")


_TIMING_BOUNDS: dict[str, tuple[int, int]] = {
    "complete_silence_ms": (150, 1500),
    "mid_thought_silence_ms": (250, 3000),
    "flush_after_ms": (500, 5000),
    "holding_at_ms": (500, 5000),
    "late_answer_until_ms": (1000, 15000),
}

_INTELLIGENCE_DEFAULTS: dict[str, int | float] = {
    "min_calls": 3,
    "min_confidence": 0.7,
}

# ZC-11c: tone and call goal in the company defaults (the bundle uses them over the seed's).
TEXT_DEFAULTS = {"tone": 300, "call_goal": 300}

# ZC-11: company defaults (data only; the legal text is the owner's, DD-4).
RECORD_CALLS = ("agent_choice", "on", "off")  # A4: the org policy; agent_choice = as before

CONSENT_CHOICES = ("all", "primary_only")

VENDOR_ID = re.compile(r"^[a-z0-9][a-z0-9_.-]{0,39}$")

MAX_VENDORS = 30

# ZC-14 (draft D-057 (backlog)): where each health reason is fixed in the apps.
HEALTH_FIX = {
    "zoho_token_expired": "/settings#zoho",
    "zoho_scopes_outdated": "/settings#zoho",  # T-082 (D-069): reconnect once for the bundle
    "smtp_failing": "/admin/integrations#email",
    "minutes_low": "/account#plan",
    "trial_ending": "/account#plan",
}

MINUTES_LOW_SHARE = 0.8

TRIAL_ENDING_DAYS = 3

ZOHO_NOTIFY_SCOPE = "ZohoCRM.notifications.ALL"


def _month_start(t: int) -> int:
    tm = time.gmtime(t / 1000)
    return calendar.timegm((tm.tm_year, tm.tm_mon, 1, 0, 0, 0)) * 1000


def plan_state(row: sqlite3.Row | dict[str, Any], used_minutes: int, t: int) -> dict[str, Any]:
    """What the apps and the dashboard show: status, days left, and whether calls are allowed."""
    plan = str(row["plan"])
    if row["suspended"]:
        status = "suspended"
    elif plan == "trial":
        status = "trial" if (row["trial_ends_at"] or 0) > t else "expired"
    elif row["paid_until"] and int(row["paid_until"]) < t:
        status = "expired"
    else:
        status = "active"
    ends = row["trial_ends_at"] if plan == "trial" else row["paid_until"]
    days_left = None if not ends else max(0, -(-(int(ends) - t) // DAY_MS))
    minutes = int(row["minutes_month"])
    can_call = status in ("trial", "active") and used_minutes < minutes
    reason = None
    if status in ("suspended", "expired"):
        reason = f"plan {status}"
    elif not can_call:
        reason = "monthly minutes used up"
    return {
        "plan": plan,
        "status": status,
        "days_left": days_left,
        "ends_at": ends,
        "seats": int(row["seats"]),
        "minutes_month": minutes,
        "minutes_used": used_minutes,
        "can_call": can_call,
        "blocked_reason": reason,
    }


class CompaniesRepository(Repository):
    # --- Round 3: the CRM's shared secret (D-087) ------------------------------------------------
    # The Forms webhook's secret lives in owner/platform.py; the CRM gets its own second secret
    # in the same table, checked with the same HMAC pattern. The owner rotates it from the
    # console; only the hash is kept.
    CRM_SECRET_KEY = "crm_signup_secret_sha256"  # noqa: S105 - a settings key name, not a secret

    def prepare_signup(
        self,
        *,
        company: str,
        name: str,
        email: str,
        password: str,
        require_approval: bool = True,
    ) -> None:
        _clean(company, "company name", 120)
        clean_email = _clean(email, "email", 254).lower()
        if not EMAIL.match(clean_email):
            raise CloudError("invalid", "enter a valid email address")
        problem = password_problem(password)
        if problem:
            raise CloudError("weak_password", problem)
        if self._q("SELECT 1 FROM users WHERE email = ?", (clean_email,)):
            raise CloudError("email_taken", "an account with this email already exists")
        _clean(name, "name", 120)
        if require_approval and self._q("SELECT 1 FROM signups WHERE email = ?", (clean_email,)):
            raise CloudError("email_taken", "an account with this email already exists")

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
        """A new company on a trial, with the signer as its admin. Returns (company_id, user_id)."""
        if pw_hash is None:
            self.prepare_signup(
                company=company,
                name=name,
                email=email,
                password=password,
                require_approval=require_approval,
            )
            pw_hash = _hash_pw(password)
        t = dbm.now_ms()
        trial = PLANS["trial"]
        company_id = str(uuid.uuid4())
        with self._tx() as db:
            company_name = _clean(company, "company name", 120)
            db.execute(
                "INSERT INTO companies(id, name, plan, trial_ends_at, seats, minutes_month,"
                " created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
                (
                    company_id,
                    company_name,
                    "trial",
                    t + trial["days"] * DAY_MS,
                    trial["seats"],
                    trial["minutes"],
                    t,
                    t,
                ),
            )
            user_id = self._repos.auth._new_user(
                db,
                company_id=company_id,
                email=email,
                name=name,
                password=password,
                pw_hash=pw_hash,
                role="admin",
            )
            if require_approval:
                clean_email = _clean(email, "email", 254).lower()
                if db.execute("SELECT 1 FROM signups WHERE email = ?", (clean_email,)).fetchone():
                    raise CloudError("email_taken", "an account with this email already exists")
                db.execute(
                    "INSERT INTO signups(id, email, company_id, company_name, name, phone, ip,"
                    " created_at, approved_at) VALUES (?,?,?,?,?,?,?,?,?)",
                    (
                        str(uuid.uuid4()),
                        clean_email,
                        company_id,
                        company_name,
                        _clean(name, "name", 120),
                        phone[:40],
                        ip,
                        t,
                        None,
                    ),
                )
            self.audit(db, "company.signup", f"{company} ({email})", company_id=company_id, ip=ip)
        if examples:
            self._repos.playbook.add_examples(company_id, examples)
        return company_id, user_id

    def company_by_name(self, name: str) -> str | None:
        rows = self._q("SELECT id FROM companies WHERE lower(name) = lower(?)", (name.strip(),))
        return str(rows[0]["id"]) if len(rows) == 1 else None

    def minutes_used(self, company_id: str, t: int | None = None) -> int:
        t = t or dbm.now_ms()
        rows = self._q(
            "SELECT COALESCE(SUM(duration_s), 0) AS s FROM usage"
            " WHERE company_id = ? AND started_at >= ?",
            (company_id, _month_start(t)),
        )
        return -(-int(rows[0]["s"]) // 60)

    def company_row(self, company_id: str) -> sqlite3.Row:
        rows = self._q("SELECT * FROM companies WHERE id = ?", (company_id,))
        if not rows:
            raise CloudError("not_found", "company not found")
        return rows[0]

    def me(self, who: Principal) -> dict[str, Any]:
        user = self._q("SELECT must_change_pw FROM users WHERE id = ?", (who.user_id,))[0]
        out: dict[str, Any] = {
            "user": {
                "id": who.user_id,
                "email": who.email,
                "name": who.name,
                "role": who.role,
                "must_change_password": bool(user["must_change_pw"]),
            },
            "company": None,
        }
        if who.company_id:
            c = self.company_row(who.company_id)
            seats_used = self._q(
                "SELECT COUNT(*) AS n FROM users WHERE company_id = ? AND active = 1",
                (who.company_id,),
            )[0]["n"]
            state = plan_state(c, self.minutes_used(who.company_id), dbm.now_ms())
            out["company"] = {"id": c["id"], "name": c["name"], "seats_used": seats_used, **state}
        out["features"] = self.features_for(who)
        return out

    def settings(self, company_id: str) -> dict[str, Any]:
        rows = self._q(
            "SELECT key, value_json FROM company_settings WHERE company_id = ?", (company_id,)
        )
        out = {r["key"]: json.loads(r["value_json"]) for r in rows}
        if "context" not in out:
            legacy = self.dna(company_id).get("legacy_migrated_context", "")
            if legacy:
                out["context"] = legacy
        return out

    def set_settings(self, who: Principal, changes: dict[str, Any], *, ip: str = "") -> None:
        who.require("admin")
        clean: dict[str, Any] = {}
        for key, value in changes.items():
            if key == "context":
                # D-138: retired in favor of company_dna; retain transitional validation & sync
                # into company_dna until Wave 2 migrates Admin Knowledge UI to /company/dna.
                if type(value) is not str:
                    raise CloudError("invalid", "bad value for context")
                value = value.strip()
                if len(value) > CONTEXT_MAX_CHARS:
                    raise CloudError("too_large", f"keep it under {CONTEXT_MAX_CHARS} characters")
                clean[key] = value
                continue
            if key in RETIRED_SETTINGS:
                continue
            if key not in SETTINGS:
                raise CloudError("invalid", f"unknown setting {key!r}")
            kind, allowed = SETTINGS[key]
            if type(value) is not kind or (allowed and value not in allowed):
                raise CloudError("invalid", f"bad value for {key}")
            if key == "manager_email" and isinstance(value, str):
                value = value.strip()
                if value and not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", value):
                    raise CloudError("invalid", "that is not an email address")
            if key == "card_release_seconds" and not (
                MIN_CARD_RELEASE_SECONDS <= value <= MAX_CARD_RELEASE_SECONDS
            ):
                raise CloudError(
                    "invalid",
                    f"card_release_seconds must be between {MIN_CARD_RELEASE_SECONDS} and "
                    f"{MAX_CARD_RELEASE_SECONDS}",
                )
            clean[key] = value
        t = dbm.now_ms()
        prev = self.settings(who.company)
        with self._tx() as db:
            for key, value in clean.items():
                db.execute(
                    "INSERT INTO company_settings(company_id, key, value_json, updated_at)"
                    " VALUES (?,?,?,?) ON CONFLICT(company_id, key) DO UPDATE SET"
                    " value_json = excluded.value_json, updated_at = excluded.updated_at",
                    (who.company, key, json.dumps(value), t),
                )
                if key == "context":
                    self._sync_legacy_context_to_dna(db, who.company, str(value), t)
            self.audit(
                db,
                "settings",
                json.dumps(clean),
                company_id=who.company,
                actor=who,
                ip=ip,
                setting_key=",".join(sorted(clean)) if clean else None,
                previous_value={k: prev.get(k) for k in clean} if clean else _UNSET,
                new_value=clean if clean else _UNSET,
            )

    def connections(self, company_id: str) -> frozenset[str]:
        """Connections this organisation has. None exist before 0.4.0 (Zoho) and 0.6.0 (Gallabox,
        approved email senders); their modules add themselves here."""
        from sotto_worker.cloud.email.data import has_sender
        from sotto_worker.cloud.gallabox.data import configured as gallabox_configured

        found = set()
        if has_sender(self._store, company_id):
            found.add("email_sender")
        if gallabox_configured(self._store, company_id):
            found.add("gallabox")
        return frozenset(found)

    def feature_layers(self, company_id: str) -> features.Layers:
        killed = {r["feature"] for r in self._q("SELECT feature FROM feature_kill")}
        not_entitled = {
            r["feature"]
            for r in self._q(
                "SELECT feature FROM company_entitlements WHERE company_id = ? AND entitled = 0",
                (company_id,),
            )
        }
        chosen = {
            str(r["feature"]): bool(r["enabled"])
            for r in self._q(
                "SELECT feature, enabled FROM company_features WHERE company_id = ?",
                (company_id,),
            )
        }
        # D-070, D-071: a default-off feature stays off until the admin turns it on.
        org_off = {f for f, on in chosen.items() if not on} | {
            f for f in features.DEFAULT_OFF if not chosen.get(f, False)
        }
        # L4 / L6 / D-095: owner-only features stay off_by_platform until enabled by the owner.
        if self._table_exists("obs_company_switches"):
            sw = self._q(
                "SELECT call_logs_enabled FROM obs_company_switches WHERE company_id = ?",
                (company_id,),
            )
            logs_on = bool(sw[0]["call_logs_enabled"]) if sw else False
        else:
            logs_on = False
        if not logs_on:
            not_entitled.add("call_logs_github")
        else:
            org_off.discard("call_logs_github")

        if self._table_exists("local_model_company_policy"):
            pol = self._q(
                "SELECT text_enabled, voice_enabled FROM local_model_company_policy"
                " WHERE company_id = ?",
                (company_id,),
            )
            text_on = bool(pol[0]["text_enabled"]) if pol else False
            voice_on = bool(pol[0]["voice_enabled"]) if pol else False
        else:
            text_on = False
            voice_on = False
        if not text_on:
            not_entitled.add("local_models_text")
        else:
            org_off.discard("local_models_text")
        if not voice_on:
            not_entitled.add("local_models_voice")
        else:
            org_off.discard("local_models_voice")

        if self._table_exists("coach_caps"):
            cap_rows = self._q(
                "SELECT cap_usd, enabled, stages_configured FROM coach_caps WHERE company_id = ?",
                (company_id,),
            )
            cr = cap_rows[0] if cap_rows else None
            vc_on = bool(
                cr
                and cr["stages_configured"]
                and cr["enabled"]
                and cr["cap_usd"] is not None
                and float(cr["cap_usd"]) > 0
            )
        else:
            vc_on = False
        if not vc_on:
            not_entitled.add("voice_coach")
        elif chosen.get("voice_coach") is not False:
            org_off.discard("voice_coach")

        return features.Layers(
            killed=frozenset(killed),
            not_entitled=frozenset(not_entitled),
            org_off=frozenset(org_off),
            connections=self.connections(company_id),
        )

    def _table_exists(self, table: str) -> bool:
        rows = self._q("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,))
        return bool(rows)

    def person_layers(self, who: Principal) -> features.Layers:
        """The org's layers plus the person's connections (Zoho) and D-095 owner overrides."""
        layers = self.feature_layers(who.company)
        user_overrides: dict[str, bool] = {}
        if self._table_exists("obs_user_overrides"):
            rows = self._q(
                "SELECT feature_id, enabled FROM obs_user_overrides"
                " WHERE company_id = ? AND user_id = ?",
                (who.company, who.user_id),
            )
            user_overrides = {
                str(r["feature_id"]): bool(r["enabled"])
                for r in rows
                if str(r["feature_id"]) in features.PER_USER_OVERRIDE_IDS
            }
        connections = layers.connections
        if self._repos.zoho.zoho_connected(who):
            mine = {"zoho"}
            # INT-13: the watch needs the Notifications scope on this person's connection
            # (added to the one scope bundle by D-069); until they reconnect, needs_connection.
            if ZOHO_NOTIFY_SCOPE in self._repos.zoho.zoho_scopes(who):
                mine.add("zoho_notifications")
            connections = connections | mine
        return dataclasses.replace(layers, connections=connections, user_overrides=user_overrides)

    def feature_state(self, who: Principal, feature: str) -> features.Effective:
        return features.evaluate(feature, who.role, self.person_layers(who))

    def org_feature_on(self, company_id: str, feature: str) -> bool:
        """On for the organisation as a whole, whoever manages it: e.g. the company knowledge
        every agent's calls read, which only admins edit."""
        layers = self.feature_layers(company_id)
        return features.evaluate(feature, None, layers).state == "available"

    def require_feature(self, who: Principal, feature: str) -> None:
        """Every route that serves a capability calls this first (D-036)."""
        state = self.feature_state(who, feature)
        if state.state != "available":
            raise features.FeatureUnavailable(feature, state)

    def features_for(self, who: Principal) -> dict[str, dict[str, Any]]:
        """The person's effective map: what the session config carries."""
        if who.company_id is None:
            return {}
        out = features.effective_map(who.role, self.person_layers(who))
        # D-059: not a catalog feature (no Admin → Features toggle); AGN's entitlement only.
        byo = self._repos.keys.byo_state(who.company)
        out[BYO] = (
            byo
            if byo.state != "available" or who.role == "admin"
            else features.Effective("no_permission")
        ).out()
        return out

    def company_features(self, who: Principal) -> list[dict[str, Any]]:
        """Admin → Features: only the features AGN entitled this organisation to, each with the
        org toggle and the state an admin gets (D-028)."""
        who.require("admin")
        layers = self.feature_layers(who.company)
        out = []
        for fid, f in features.CATALOG.items():
            if fid in layers.not_entitled:
                continue
            out.append(
                {
                    "id": fid,
                    "enabled": fid not in layers.org_off,
                    "roles": list(f.roles),
                    "depends": list(f.depends),
                    "requires": list(f.requires),
                    **features.evaluate(fid, "admin", layers).out(),
                }
            )
        return out

    def set_company_feature(
        self, who: Principal, feature: str, enabled: object, *, ip: str = ""
    ) -> None:
        who.require("admin")
        if not isinstance(enabled, bool):
            raise CloudError("invalid", "enabled must be true or false")
        if feature in features.PER_USER_OVERRIDE_IDS:
            raise CloudError("forbidden", "only the platform owner can change this setting")
        if (
            feature not in features.CATALOG
            or feature in self.feature_layers(who.company).not_entitled
        ):
            raise CloudError("not_found", "unknown feature")
        with self._tx() as db:
            db.execute(
                "INSERT INTO company_features(company_id, feature, enabled, updated_at)"
                " VALUES (?,?,?,?) ON CONFLICT(company_id, feature) DO UPDATE SET"
                " enabled = excluded.enabled, updated_at = excluded.updated_at",
                (who.company, feature, int(enabled), dbm.now_ms()),
            )
            self.audit(
                db,
                "features.toggle",
                f"{feature} {'on' if enabled else 'off'}",
                company_id=who.company,
                actor=who,
                ip=ip,
            )

    def owner_features(self) -> dict[str, Any]:
        """The owner's matrix: every organisation by every feature, plus the kill switch."""
        killed = {r["feature"]: r["killed_at"] for r in self._q("SELECT * FROM feature_kill")}
        off: dict[str, list[str]] = {}
        for r in self._q("SELECT company_id, feature FROM company_entitlements WHERE entitled = 0"):
            off.setdefault(str(r["company_id"]), []).append(str(r["feature"]))
        companies = self._q("SELECT id, name FROM companies ORDER BY name COLLATE NOCASE")
        return {
            "features": [
                {"id": fid, "built": f.built, "killed_at": killed.get(fid)}
                for fid, f in features.CATALOG.items()
            ],
            "companies": [
                {
                    "id": c["id"],
                    "name": c["name"],
                    "entitled": {
                        fid: fid not in off.get(str(c["id"]), []) for fid in features.CATALOG
                    },
                }
                for c in companies
            ],
        }

    def owner_set_entitlements(
        self, owner: Principal, company_id: str, changes: dict[str, Any], *, ip: str = ""
    ) -> None:
        self.company_row(company_id)
        if not changes:
            raise CloudError("invalid", "nothing to change")
        for fid, value in changes.items():
            if fid not in features.CATALOG:
                raise CloudError("invalid", f"unknown feature {fid!r}")
            if not isinstance(value, bool):
                raise CloudError("invalid", f"{fid} must be true or false")
        t = dbm.now_ms()
        with self._tx() as db:
            for fid, value in changes.items():
                db.execute(
                    "INSERT INTO company_entitlements(company_id, feature, entitled, updated_at)"
                    " VALUES (?,?,?,?) ON CONFLICT(company_id, feature) DO UPDATE SET"
                    " entitled = excluded.entitled, updated_at = excluded.updated_at",
                    (company_id, fid, int(value), t),
                )
            self.audit(
                db,
                "owner.features.entitlement",
                json.dumps(changes, sort_keys=True),
                company_id=company_id,
                actor=owner,
                ip=ip,
            )

    def owner_set_kill(
        self, owner: Principal, feature: str, killed: object, *, ip: str = ""
    ) -> None:
        if feature not in features.CATALOG:
            raise CloudError("not_found", "unknown feature")
        if not isinstance(killed, bool):
            raise CloudError("invalid", "killed must be true or false")
        with self._tx() as db:
            if killed:
                db.execute(
                    "INSERT OR IGNORE INTO feature_kill(feature, killed_at) VALUES (?,?)",
                    (feature, dbm.now_ms()),
                )
            else:
                db.execute("DELETE FROM feature_kill WHERE feature = ?", (feature,))
            self.audit(
                db,
                "owner.features.kill",
                f"{feature} {'killed for every organisation' if killed else 'restored'}",
                actor=owner,
                ip=ip,
            )

    def _p95_30d(self, since: int, company_id: str | None = None) -> tuple[int | None, int]:
        """Single source of truth for 30-day speed p95 across Overview, Companies, and /stats/speed
        (F-01, F-06). Excludes slow local-model calls flagged exclude_p95_alarm=1."""
        sql = (
            "SELECT p95_ms FROM usage WHERE started_at >= ? AND p95_ms IS NOT NULL"
            " AND COALESCE(exclude_p95_alarm, 0) = 0"
        )
        args: tuple[Any, ...] = (since,)
        if company_id is not None:
            sql += " AND company_id = ?"
            args = (*args, company_id)
        p95s = sorted(int(r["p95_ms"]) for r in self._q(sql, args))
        if not p95s:
            return None, 0
        idx = min(len(p95s) - 1, int(len(p95s) * 0.95))
        return p95s[idx], len(p95s)

    def owner_speed_stats(self, window_days: int = 30) -> dict[str, Any]:
        t = dbm.now_ms()
        p95_ms, calls_count = self._p95_30d(t - window_days * DAY_MS)
        return {
            "p95_ms": p95_ms,
            "window_days": window_days,
            "computed_at": t,
            "calls_count": calls_count,
        }

    def owner_stats(self) -> dict[str, Any]:
        t = dbm.now_ms()
        companies = self.owner_companies()
        by_status: dict[str, int] = {}
        for c in companies:
            by_status[c["status"]] = by_status.get(c["status"], 0) + 1
        day0 = t - 30 * DAY_MS
        daily = self._q(
            "SELECT (started_at / 86400000) AS day, COUNT(*) AS calls,"
            " SUM(duration_s) AS seconds, SUM(cards) AS cards FROM usage"
            " WHERE started_at >= ? GROUP BY day ORDER BY day",
            (day0,),
        )
        active_today = self._q(
            "SELECT COUNT(*) AS n FROM users WHERE last_seen_at >= ? AND role != 'owner'",
            (t - DAY_MS,),
        )[0]["n"]
        users = self._q("SELECT COUNT(*) AS n FROM users WHERE role != 'owner'")[0]["n"]
        devices = self._q("SELECT COUNT(*) AS n FROM devices WHERE revoked_at IS NULL")[0]["n"]
        platforms = self._q(
            "SELECT platform, COUNT(*) AS n FROM devices WHERE revoked_at IS NULL"
            " GROUP BY platform ORDER BY n DESC"
        )
        month = self._q(
            "SELECT COUNT(*) AS calls, COALESCE(SUM(duration_s), 0) AS seconds,"
            " COALESCE(SUM(cards), 0) AS cards, COALESCE(SUM(holding_lines), 0) AS holds,"
            " COALESCE(SUM(escalations), 0) AS escalations FROM usage WHERE started_at >= ?",
            (_month_start(t),),
        )[0]
        p95_ms_30d, p95_calls_30d = self._p95_30d(day0)
        return {
            "now": t,
            "computed_at": t,
            "companies": len(companies),
            "by_status": by_status,
            "users": users,
            "active_today": active_today,
            "devices": devices,
            "platforms": {r["platform"]: r["n"] for r in platforms},
            "month": {
                "calls": month["calls"],
                "minutes": -(-int(month["seconds"]) // 60),
                "cards": month["cards"],
                "holding_lines": month["holds"],
                "escalations": month["escalations"],
            },
            "calls_30d": sum(int(r["calls"]) for r in daily),
            "p95_ms_30d": p95_ms_30d,
            "p95_window_days": 30,
            "p95_calls_30d": p95_calls_30d,
            "daily": [
                {
                    "day": int(r["day"]) * DAY_MS,
                    "calls": r["calls"],
                    "minutes": -(-int(r["seconds"] or 0) // 60),
                    "cards": r["cards"] or 0,
                }
                for r in daily
            ],
            "trials_ending": [
                c
                for c in companies
                if c["status"] == "trial" and c["days_left"] is not None and c["days_left"] <= 3
            ],
        }

    def owner_companies(self) -> list[dict[str, Any]]:
        t = dbm.now_ms()
        month0 = _month_start(t)
        day0 = t - 30 * DAY_MS
        rows = self._q(
            "SELECT c.*,"
            " (SELECT COUNT(*) FROM users u WHERE u.company_id = c.id AND u.active = 1)"
            "   AS seats_used,"
            " (SELECT COUNT(*) FROM devices d WHERE d.company_id = c.id AND d.revoked_at IS NULL)"
            "   AS devices,"
            " (SELECT MAX(last_seen_at) FROM users u WHERE u.company_id = c.id) AS last_active,"
            " (SELECT COALESCE(SUM(duration_s), 0) FROM usage g WHERE g.company_id = c.id"
            "   AND g.started_at >= ?) AS month_seconds,"
            " (SELECT COUNT(*) FROM usage g WHERE g.company_id = c.id AND g.started_at >= ?)"
            "   AS calls_30d,"
            " (SELECT email FROM users u WHERE u.company_id = c.id AND u.role = 'admin'"
            "   ORDER BY created_at LIMIT 1) AS admin_email"
            " FROM companies c ORDER BY c.created_at DESC",
            (month0, day0),
        )
        out = []
        for r in rows:
            used = -(-int(r["month_seconds"]) // 60)
            p95_30d, _ = self._p95_30d(day0, company_id=str(r["id"]))
            out.append(
                {
                    "id": r["id"],
                    "name": r["name"],
                    "admin_email": r["admin_email"],
                    "created_at": r["created_at"],
                    "notes": r["notes"],
                    "suspended": bool(r["suspended"]),
                    "seats_used": r["seats_used"],
                    "devices": r["devices"],
                    "last_active": r["last_active"],
                    "calls_30d": r["calls_30d"],
                    "p95_ms_30d": p95_30d,
                    **plan_state(r, used, t),
                }
            )
        return out

    def owner_company(self, company_id: str) -> dict[str, Any]:
        found = [c for c in self.owner_companies() if c["id"] == company_id]
        if not found:
            raise CloudError("not_found", "company not found")
        users = self._q(
            "SELECT id, email, name, role, active, created_at, last_seen_at FROM users"
            " WHERE company_id = ? ORDER BY created_at",
            (company_id,),
        )
        devices = self._q(
            "SELECT d.*, u.email, u.name FROM devices d JOIN users u ON u.id = d.user_id"
            " WHERE d.company_id = ? ORDER BY d.last_seen DESC",
            (company_id,),
        )
        calls = self._q(
            "SELECT u.started_at, u.duration_s, u.cards, u.holding_lines, u.escalations,"
            " u.p95_ms, u.platform, us.email FROM usage u JOIN users us ON us.id = u.user_id"
            " WHERE u.company_id = ? ORDER BY u.started_at DESC LIMIT 50",
            (company_id,),
        )
        return {
            **found[0],
            "users": [dict(r) | {"active": bool(r["active"])} for r in users],
            "devices": [self._repos.auth._device_out(r) for r in devices],
            "calls": [dict(r) for r in calls],
            "audit": self.owner_audit(company_id, 50),
        }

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
        if plan not in PLANS:
            raise CloudError("invalid", "unknown plan")
        password = new_temporary_password()
        t = dbm.now_ms()
        preset = PLANS[plan]
        company_id = str(uuid.uuid4())
        with self._tx() as db:
            db.execute(
                "INSERT INTO companies(id, name, plan, trial_ends_at, seats, minutes_month,"
                " created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
                (
                    company_id,
                    _clean(name, "company name", 120),
                    plan,
                    t + PLANS["trial"]["days"] * DAY_MS if plan == "trial" else None,
                    preset["seats"],
                    preset["minutes"],
                    t,
                    t,
                ),
            )
            self._repos.auth._new_user(
                db,
                company_id=company_id,
                email=admin_email,
                name=admin_name,
                password=password,
                role="admin",
                must_change=True,
            )
            self.audit(
                db,
                "owner.company.created",
                f"{name} ({plan})",
                company_id=company_id,
                actor=owner,
                ip=ip,
            )
        return company_id, password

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
        """Round 3 (D-087): a company created by the CRM after a Zoho Billing signup. The first
        admin gets a random password nobody knows (they sign in with the emailed OTP and then
        choose their own). Returns (company_id, admin_id), or None when this address already
        has an account — the CRM answers 200 either way, like the Forms path."""
        email = _clean(admin_email, "admin email", 254).lower()
        if not EMAIL.match(email):
            raise CloudError("invalid", "enter a valid email address")
        code = _clean(zoho_plan_code, "Zoho plan code", 40)
        if code not in ZOHO_PLAN_MAP:
            raise CloudError("invalid", "unknown Zoho plan code")
        plan = "trial" if trial else ZOHO_PLAN_MAP[code]
        preset = PLANS[plan]
        if self._q("SELECT 1 FROM users WHERE email = ?", (email,)):
            return None
        password = new_temporary_password()
        t = dbm.now_ms()
        company_id = str(uuid.uuid4())
        with self._tx() as db:
            db.execute(
                "INSERT INTO companies(id, name, plan, trial_ends_at, paid_until, seats,"
                " minutes_month, billing_plan_code, created_at, updated_at)"
                " VALUES (?,?,?,?,?,?,?,?,?,?)",
                (
                    company_id,
                    _clean(company, "company name", 120),
                    plan,
                    t + PLANS["trial"]["days"] * DAY_MS if plan == "trial" else None,
                    None if plan == "trial" else t + 30 * DAY_MS,
                    preset["seats"],
                    preset["minutes"],
                    code,
                    t,
                    t,
                ),
            )
            user_id = self._repos.auth._new_user(
                db,
                company_id=company_id,
                email=email,
                name=admin_name,
                password=password,
                role="admin",
                must_change=True,
            )
            self.audit(
                db,
                "company.crm.created",
                f"{company} ({plan}, {code})",
                company_id=company_id,
                ip=ip,
            )
        return company_id, user_id

    def owner_update_company(
        self, owner: Principal, company_id: str, data: dict[str, Any], *, ip: str = ""
    ) -> None:
        c = self.company_row(company_id)
        fields: dict[str, Any] = {}
        if "name" in data:
            fields["name"] = _clean(data["name"], "company name", 120)
        if "plan" in data:
            if data["plan"] not in PLANS:
                raise CloudError("invalid", "unknown plan")
            fields["plan"] = data["plan"]
            if data["plan"] != c["plan"] and "seats" not in data:
                fields["seats"] = PLANS[data["plan"]]["seats"]
            if data["plan"] != c["plan"] and "minutes_month" not in data:
                fields["minutes_month"] = PLANS[data["plan"]]["minutes"]
        for key, hi in (("seats", 10_000), ("minutes_month", 10_000_000)):
            if key in data:
                v = data[key]
                if not isinstance(v, int) or isinstance(v, bool) or not 1 <= v <= hi:
                    raise CloudError("invalid", f"{key} must be 1 to {hi}")
                fields[key] = v
        if "suspended" in data:
            if not isinstance(data["suspended"], bool):
                raise CloudError("invalid", "suspended must be true or false")
            fields["suspended"] = int(data["suspended"])
        if "extend_days" in data:
            days = data["extend_days"]
            if not isinstance(days, int) or isinstance(days, bool) or not 1 <= days <= 366:
                raise CloudError("invalid", "extend_days must be 1 to 366")
            plan = fields.get("plan", c["plan"])
            col = "trial_ends_at" if plan == "trial" else "paid_until"
            base = max(int(c[col] or 0), dbm.now_ms())
            fields[col] = base + days * DAY_MS
        if "notes" in data:
            fields["notes"] = _clean(data["notes"], "notes", 2000, required=False)
        if not fields:
            raise CloudError("invalid", "nothing to change")
        fields["updated_at"] = dbm.now_ms()
        sets = ", ".join(f"{k} = ?" for k in fields)
        with self._tx() as db:
            db.execute(f"UPDATE companies SET {sets} WHERE id = ?", (*fields.values(), company_id))  # noqa: S608 — keys are from the fixed list above
            shown = {k: v for k, v in fields.items() if k != "updated_at"}
            self.audit(
                db,
                "owner.company.changed",
                json.dumps(shown),
                company_id=company_id,
                actor=owner,
                ip=ip,
            )

    def owner_delete_company(self, owner: Principal, company_id: str, *, ip: str = "") -> None:
        c = self.company_row(company_id)
        with self._tx() as db:
            # ZC-10: the sign-up's personal data (email, phone, IP) goes with the company.
            db.execute("DELETE FROM signups WHERE company_id = ?", (company_id,))
            db.execute("DELETE FROM companies WHERE id = ?", (company_id,))
            self.audit(db, "owner.company.deleted", str(c["name"]), actor=owner, ip=ip)

    def company_audit(
        self, who: Principal, limit: int = 200, *, include_system: bool = False
    ) -> list[dict[str, Any]]:
        """The company's own activity log for its admins (owner, 22 Oct 2026): who changed
        roles, keys (names only), settings, routes and the playbook, and when. Noisy
        background telemetry (`keys.delivered`, `zoho.read*`) is filtered out by default
        (UX-017) unless `include_system=True`."""
        who.require("admin")
        if include_system:
            sql = (
                "SELECT a.id, a.at, a.action, a.detail, a.setting_key, a.previous_value,"
                " a.new_value, u.email AS actor, u.name AS actor_name"
                " FROM audit a"
                " LEFT JOIN users u ON u.id = a.actor_id"
                " WHERE a.company_id = ? AND a.action NOT LIKE 'owner.%'"
                " ORDER BY a.id DESC LIMIT ?"
            )
        else:
            sql = (
                "SELECT a.id, a.at, a.action, a.detail, a.setting_key, a.previous_value,"
                " a.new_value, u.email AS actor, u.name AS actor_name"
                " FROM audit a"
                " LEFT JOIN users u ON u.id = a.actor_id"
                " WHERE a.company_id = ? AND a.action NOT LIKE 'owner.%'"
                " AND a.action NOT IN ('keys.delivered', 'zoho.read')"
                " AND a.action NOT LIKE 'zoho.read.%'"
                " ORDER BY a.id DESC LIMIT ?"
            )
        rows = self._q(sql, (who.company, limit))
        return [dict(r) for r in rows]

    # The one list the "hide noise" filter, its toggle label and the tests share. Keep it in step
    # with the SQL in owner_audit / owner_audit_count / owner_audit_hidden_count.
    AUDIT_NOISE_ACTIONS = ("keys.delivered", "zoho.read", "zoho.read.*")

    def owner_audit_actions(self) -> list[str]:
        rows = self._q("SELECT DISTINCT action FROM audit ORDER BY action")
        return [str(r["action"]) for r in rows]

    def owner_audit_hidden_count(
        self,
        *,
        company_id: str | None = None,
        q: str = "",
        action: str = "",
        exact: bool = False,
    ) -> int:
        """Rows the noise filter hides, given the other filters."""
        act_pat = (action.strip() + ("" if exact else "%")) if action.strip() else None
        q_pat = f"%{q.strip()}%" if q.strip() else None
        rows = self._q(
            "SELECT COUNT(*) AS n FROM audit a"
            " LEFT JOIN users u ON u.id = a.actor_id"
            " LEFT JOIN companies c ON c.id = a.company_id"
            " WHERE (? IS NULL OR a.company_id = ?)"
            " AND (? IS NULL OR a.action LIKE ?)"
            " AND (a.action IN ('keys.delivered', 'zoho.read')"
            "   OR a.action LIKE 'zoho.read.%')"
            " AND (? IS NULL OR a.action LIKE ? OR a.detail LIKE ?"
            "   OR COALESCE(u.email, '') LIKE ? OR COALESCE(c.name, '') LIKE ?)",
            (company_id, company_id, act_pat, act_pat, q_pat, q_pat, q_pat, q_pat, q_pat),
        )
        return int(rows[0]["n"])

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
        act_pat = (action.strip() + ("" if exact else "%")) if action.strip() else None
        q_pat = f"%{q.strip()}%" if q.strip() else None
        rows = self._q(
            "SELECT a.*, u.email AS actor, c.name AS company FROM audit a"
            " LEFT JOIN users u ON u.id = a.actor_id"
            " LEFT JOIN companies c ON c.id = a.company_id"
            " WHERE (? IS NULL OR a.company_id = ?)"
            " AND (? IS NULL OR a.action LIKE ?)"
            " AND (? = 0 OR (a.action NOT IN ('keys.delivered', 'zoho.read')"
            "   AND a.action NOT LIKE 'zoho.read.%'))"
            " AND (? IS NULL OR a.action LIKE ? OR a.detail LIKE ?"
            "   OR COALESCE(u.email, '') LIKE ? OR COALESCE(c.name, '') LIKE ?)"
            " ORDER BY a.id DESC LIMIT ? OFFSET ?",
            (
                company_id,
                company_id,
                act_pat,
                act_pat,
                1 if hide_noise else 0,
                q_pat,
                q_pat,
                q_pat,
                q_pat,
                q_pat,
                max(1, min(limit, 500)),
                max(0, offset),
            ),
        )
        return [dict(r) for r in rows]

    def owner_audit_count(
        self,
        *,
        company_id: str | None = None,
        q: str = "",
        action: str = "",
        exact: bool = False,
        hide_noise: bool = False,
    ) -> int:
        act_pat = (action.strip() + ("" if exact else "%")) if action.strip() else None
        q_pat = f"%{q.strip()}%" if q.strip() else None
        rows = self._q(
            "SELECT COUNT(*) AS n FROM audit a"
            " LEFT JOIN users u ON u.id = a.actor_id"
            " LEFT JOIN companies c ON c.id = a.company_id"
            " WHERE (? IS NULL OR a.company_id = ?)"
            " AND (? IS NULL OR a.action LIKE ?)"
            " AND (? = 0 OR (a.action NOT IN ('keys.delivered', 'zoho.read')"
            "   AND a.action NOT LIKE 'zoho.read.%'))"
            " AND (? IS NULL OR a.action LIKE ? OR a.detail LIKE ?"
            "   OR COALESCE(u.email, '') LIKE ? OR COALESCE(c.name, '') LIKE ?)",
            (
                company_id,
                company_id,
                act_pat,
                act_pat,
                1 if hide_noise else 0,
                q_pat,
                q_pat,
                q_pat,
                q_pat,
                q_pat,
            ),
        )
        return int(rows[0]["n"])

    def _defaults_raw(self, company_id: str) -> dict[str, Any]:
        rows = self._q(
            "SELECT key, value_json FROM company_defaults WHERE company_id = ?", (company_id,)
        )
        return {r["key"]: json.loads(r["value_json"]) for r in rows}

    def text_defaults(self, company_id: str) -> dict[str, str]:
        """The tone and call goal an admin set (ZC-11c); the bundle uses them over the seed's."""
        raw = self._defaults_raw(company_id)
        return {k: raw[k] for k in TEXT_DEFAULTS if isinstance(raw.get(k), str) and raw[k]}

    def manager_of(self, company_id: str) -> dict[str, Any]:
        """B9: the address an admin set, else the active managers, else the active admins."""
        chosen = str(self.settings(company_id).get("manager_email") or "").strip()
        if chosen:
            return {"emails": [chosen], "source": "setting"}
        for role, source in (("manager", "managers"), ("admin", "admins")):
            rows = self._q(
                "SELECT email FROM users WHERE company_id = ? AND role = ? AND active = 1"
                " ORDER BY created_at",
                (company_id, role),
            )
            if rows:
                return {"emails": [str(r["email"]) for r in rows], "source": source}
        return {"emails": [], "source": "none"}

    def company_defaults(self, who: Principal) -> dict[str, Any]:
        """Admins see all; everyone else only the org's recording policy (A4)."""
        raw = self._defaults_raw(who.company)
        record = raw.get("record_calls", "agent_choice")
        if who.role != "admin":
            return {"record_calls": record}
        out = {
            "record_calls": record,
            "consent": raw.get("consent"),
            "vendor_allow_list": raw.get("vendor_allow_list", []),
            "manager": self.manager_of(who.company),
        }
        out.update(self.text_defaults(who.company))
        return out

    def set_company_defaults(
        self, who: Principal, changes: dict[str, Any], *, ip: str = ""
    ) -> dict[str, Any]:
        who.require("admin")
        clean: dict[str, tuple[Any, str]] = {}  # key → (value, audit detail)
        for key, value in changes.items():
            if key == "record_calls":
                if value not in RECORD_CALLS:
                    raise CloudError("invalid", "record_calls must be agent_choice, on or off")
                clean[key] = (value, str(value))
            elif key == "consent":
                if not isinstance(value, dict) or set(value) - {"choice", "text_version"}:
                    raise CloudError("invalid", "send consent as {choice, text_version}")
                choice, version = value.get("choice"), value.get("text_version")
                if choice not in CONSENT_CHOICES:
                    raise CloudError("invalid", "consent choice must be all or primary_only")
                if not isinstance(version, str) or not re.fullmatch(r"[\w.-]{1,40}", version):
                    raise CloudError("invalid", "text_version is required")
                record = {
                    "choice": choice,
                    "accepted_by": who.user_id,
                    "accepted_at": dbm.now_ms(),
                    "text_version": version,
                }
                clean[key] = (record, f"{choice} v{version}")
            elif key == "vendor_allow_list":
                if not isinstance(value, list) or len(value) > MAX_VENDORS:
                    raise CloudError("invalid", f"send up to {MAX_VENDORS} vendor ids")
                if not all(isinstance(v, str) and VENDOR_ID.match(v) for v in value):
                    raise CloudError("invalid", "vendor ids are short lowercase names")
                vendors = sorted(set(value))
                clean[key] = (vendors, ",".join(vendors) or "(all approved)")
            elif key in TEXT_DEFAULTS:
                if not isinstance(value, str) or len(value.strip()) > TEXT_DEFAULTS[key]:
                    raise CloudError("invalid", f"{key} is text up to {TEXT_DEFAULTS[key]} chars")
                clean[key] = (value.strip(), value.strip()[:60])
            else:
                raise CloudError("invalid", f"unknown default {key!r}")
        t = dbm.now_ms()
        prev_raw = self._defaults_raw(who.company)
        with self._tx() as db:
            for key, (value, detail) in clean.items():
                db.execute(
                    "INSERT INTO company_defaults(company_id, key, value_json, updated_at,"
                    " updated_by) VALUES (?,?,?,?,?) ON CONFLICT(company_id, key) DO UPDATE SET"
                    " value_json = excluded.value_json, updated_at = excluded.updated_at,"
                    " updated_by = excluded.updated_by",
                    (who.company, key, json.dumps(value), t, who.user_id),
                )
                if key == "call_goal":
                    db.execute(
                        "UPDATE company_dna SET default_call_goal = ?, updated_at = ?"
                        " WHERE company_id = ?",
                        (str(value), t, who.company),
                    )
                self.audit(
                    db,
                    f"defaults.{key}",
                    detail,
                    company_id=who.company,
                    actor=who,
                    ip=ip,
                    setting_key=f"defaults.{key}",
                    previous_value=prev_raw.get(key),
                    new_value=value,
                )
        return self.company_defaults(who)

    def config_health(self, who: Principal) -> dict[str, Any]:
        """One status per org (draft D-057 (backlog)), shipped with the feature map. Reasons are
        machine codes
        with the app route that fixes them; nothing secret. A Zoho token counts for the person
        asking (admins: anyone in the org), since each person connects their own."""
        company = who.company
        t = dbm.now_ms()
        reasons: list[str] = []
        sql = "SELECT 1 FROM zoho_connections WHERE company_id = ? AND failed_at IS NOT NULL"
        args: tuple[Any, ...] = (company,)
        if who.role != "admin":
            sql += " AND user_id = ?"
            args = (*args, who.user_id)
        if self._q(sql + " LIMIT 1", args):
            reasons.append("zoho_token_expired")
        # T-082 (D-069): a connection made before the scope bundle needs one reconnect.
        from sotto_worker.cloud.zoho.oauth import scopes_outdated

        scope_sql = "SELECT scopes FROM zoho_connections WHERE company_id = ?"
        if who.role != "admin":
            scope_sql += " AND user_id = ?"
        if any(scopes_outdated(r["scopes"]) for r in self._q(scope_sql, args)):
            reasons.append("zoho_scopes_outdated")
        try:
            last = self._q(
                "SELECT status FROM email_sends WHERE company_id = ? AND status IN"
                " ('sent', 'failed') AND at > ? ORDER BY at DESC LIMIT 1",
                (company, t - DAY_MS),
            )
        except sqlite3.OperationalError:  # the email module never ran on this server
            last = []
        if last and last[0]["status"] == "failed":
            reasons.append("smtp_failing")
        plan = plan_state(self.company_row(company), self.minutes_used(company, t), t)
        if plan["minutes_month"] and plan["minutes_used"] >= (
            plan["minutes_month"] * MINUTES_LOW_SHARE
        ):
            reasons.append("minutes_low")
        if plan["status"] == "trial" and (plan["days_left"] or 0) <= TRIAL_ENDING_DAYS:
            reasons.append("trial_ending")
        return {
            "status": "needs_attention" if reasons else "ok",
            "reasons": [{"code": r, "fix": HEALTH_FIX[r]} for r in reasons],
        }

    def rotate_crm_secret(self, owner: Principal, *, ip: str = "") -> str:
        """A new CRM secret, shown once; only its hash is kept."""
        owner.require("owner")
        secret = secrets.token_urlsafe(32)
        with self._tx() as db:
            db.execute(
                "INSERT OR REPLACE INTO platform_settings(key, value, updated_at) VALUES (?,?,?)",
                (self.CRM_SECRET_KEY, hashlib.sha256(secret.encode()).hexdigest(), dbm.now_ms()),
            )
            self.audit(db, "owner.crm_secret.rotated", "", actor=owner, ip=ip)
        return secret

    def crm_secret_ok(self, given: str | None) -> bool:
        rows = self._q("SELECT value FROM platform_settings WHERE key = ?", (self.CRM_SECRET_KEY,))
        if not rows or not given or len(given) > 200:
            return False
        return hmac.compare_digest(
            hashlib.sha256(given.encode()).hexdigest(), str(rows[0]["value"])
        )

    def billing_info(self, who: Principal) -> dict[str, Any]:
        """What the client billing section shows: the plan, its monthly price, and the upgrade
        page. There is no payment history in the repo (the Zoho Billing payment side is the
        owner's); 'what they paid' is the current plan's monthly price plus paid_until."""
        company = self.company_row(who.company)
        state = plan_state(company, self.minutes_used(who.company), dbm.now_ms())
        plan = state["plan"]
        info = BILLING_PLANS.get(plan, BILLING_PLANS["custom"])
        upgrade_url = None
        if info["upgrade_to"] is not None:
            code = BILLING_PLANS[info["upgrade_to"]]["zoho_code"]
            upgrade_url = ZOHO_HOSTED_URLS.get(code) if code else None
        seats_used = self._q(
            "SELECT COUNT(*) AS n FROM users WHERE company_id = ? AND active = 1",
            (who.company,),
        )[0]["n"]
        return {
            **state,
            "seats_used": seats_used,
            "plan_name": info["name"],
            "price_aed": info["price_aed"],
            "currency": "AED",
            "billing_period": "monthly",
            "zoho_plan_code": info["zoho_code"],
            # plan_state exposes this as ends_at (trial_ends_at for trials); the billing
            # section wants the paid-through date under its own name (D-090).
            "paid_until": company["paid_until"],
            "upgrade_url": upgrade_url,
        }

    @staticmethod
    def _sync_legacy_context_to_dna(
        db: sqlite3.Connection, company_id: str, value: str, t: int
    ) -> None:
        existing = db.execute(
            "SELECT differentiators_proof, legacy_migrated_context FROM company_dna"
            " WHERE company_id = ?",
            (company_id,),
        ).fetchone()
        if existing is None:
            goal_row = db.execute(
                "SELECT value_json FROM company_defaults"
                " WHERE company_id = ? AND key = 'call_goal'",
                (company_id,),
            ).fetchone()
            goal = ""
            if goal_row is not None:
                with_goal = json.loads(goal_row["value_json"])
                if isinstance(with_goal, str):
                    goal = with_goal.strip()
            db.execute(
                "INSERT INTO company_dna("
                " company_id, product_offer, target_buyer_icp, differentiators_proof,"
                " pricing_terms_bounds, never_promise_rules, default_call_goal,"
                " legacy_migrated_context, updated_at"
                ") VALUES (?,?,?,?,?,?,?,?,?)",
                (company_id, "", "", value, "", "", goal, value, t),
            )
            return
        prev_diff = str(existing["differentiators_proof"] or "")
        prev_legacy = str(existing["legacy_migrated_context"] or "")
        next_diff = value if (not prev_diff or prev_diff == prev_legacy) else prev_diff
        db.execute(
            "UPDATE company_dna SET differentiators_proof = ?, legacy_migrated_context = ?,"
            " updated_at = ? WHERE company_id = ?",
            (next_diff, value, t, company_id),
        )

    def migrate_legacy_context(self) -> int:
        """Idempotently migrate non-empty legacy `company_settings['context']` and
        `text_defaults['call_goal']` into `company_dna` without deleting legacy rows or
        modifying `prompt_versions` (D-138)."""
        migrated = 0
        t = dbm.now_ms()
        with self._tx() as db:
            rows = db.execute(
                "SELECT cs.company_id, cs.value_json"
                " FROM company_settings cs"
                " WHERE cs.key = 'context'"
                " AND NOT EXISTS ("
                "   SELECT 1 FROM company_dna cd WHERE cd.company_id = cs.company_id"
                " )"
            ).fetchall()
            for r in rows:
                try:
                    raw_ctx = json.loads(r["value_json"])
                except json.JSONDecodeError:
                    continue
                if not isinstance(raw_ctx, str):
                    continue
                ctx = raw_ctx.strip()
                if not ctx:
                    continue
                cid = str(r["company_id"])
                goal = ""
                goal_row = db.execute(
                    "SELECT value_json FROM company_defaults"
                    " WHERE company_id = ? AND key = 'call_goal'",
                    (cid,),
                ).fetchone()
                if goal_row is not None:
                    try:
                        raw_goal = json.loads(goal_row["value_json"])
                        if isinstance(raw_goal, str):
                            goal = raw_goal.strip()
                    except json.JSONDecodeError:
                        pass
                db.execute(
                    "INSERT INTO company_dna("
                    " company_id, product_offer, target_buyer_icp, differentiators_proof,"
                    " pricing_terms_bounds, never_promise_rules, default_call_goal,"
                    " legacy_migrated_context, updated_at"
                    ") VALUES (?,?,?,?,?,?,?,?,?)",
                    (cid, "", "", ctx, "", "", goal, ctx, t),
                )
                self.audit(
                    db,
                    "dna.migrated",
                    "legacy context migrated to company_dna",
                    company_id=cid,
                    setting_key="company_dna",
                    previous_value=ctx,
                    new_value={
                        "differentiators_proof": ctx,
                        "default_call_goal": goal,
                        "legacy_migrated_context": ctx,
                    },
                )
                migrated += 1
        return migrated

    def dna_row(self, company_id: str) -> dict[str, str] | None:
        """Return structured company DNA fields if a `company_dna` row exists, else None."""
        rows = self._q("SELECT * FROM company_dna WHERE company_id = ?", (company_id,))
        if not rows:
            return None
        row = rows[0]
        return {k: str(row[k] or "") for k in DNA_FIELDS}

    def dna(self, company_id: str) -> dict[str, str]:
        """Return structured company DNA fields for one tenant (empty dict shape when unset)."""
        return self.dna_row(company_id) or empty_dna()

    def set_dna(
        self,
        who: Principal,
        fields: Mapping[str, Any],
        *,
        company_id: str | None = None,
        ip: str = "",
    ) -> dict[str, str]:
        """Validate and upsert structured `company_dna` fields with structured audit diff."""
        if who.is_owner:
            if company_id is None:
                raise CloudError("forbidden", "specify company_id")
            target_cid = company_id
        else:
            who.require("admin")
            if company_id is not None and company_id != who.company:
                raise CloudError("forbidden", "cannot modify another company's DNA")
            target_cid = who.company
        self.company_row(target_cid)
        clean: dict[str, str] = {}
        for key, raw_val in fields.items():
            if key not in DNA_FIELDS:
                raise CloudError("invalid", f"unknown DNA field {key!r}")
            if raw_val is not None and not isinstance(raw_val, str):
                raise CloudError("invalid", f"{key} must be text")
            val = (raw_val or "").strip()
            limit = DNA_GOAL_MAX_CHARS if key == "default_call_goal" else CONTEXT_MAX_CHARS
            if len(val) > limit:
                raise CloudError("too_large", f"keep {key} under {limit} characters")
            clean[key] = val
        prev = self.dna(target_cid)
        merged = {**prev, **clean}
        t = dbm.now_ms()
        action = "owner.dna.updated" if who.is_owner else "dna.updated"
        with self._tx() as db:
            db.execute(
                "INSERT INTO company_dna("
                " company_id, product_offer, target_buyer_icp, differentiators_proof,"
                " pricing_terms_bounds, never_promise_rules, default_call_goal,"
                " legacy_migrated_context, updated_at"
                ") VALUES (?,?,?,?,?,?,?,?,?)"
                " ON CONFLICT(company_id) DO UPDATE SET"
                " product_offer = excluded.product_offer,"
                " target_buyer_icp = excluded.target_buyer_icp,"
                " differentiators_proof = excluded.differentiators_proof,"
                " pricing_terms_bounds = excluded.pricing_terms_bounds,"
                " never_promise_rules = excluded.never_promise_rules,"
                " default_call_goal = excluded.default_call_goal,"
                " legacy_migrated_context = excluded.legacy_migrated_context,"
                " updated_at = excluded.updated_at",
                (
                    target_cid,
                    merged["product_offer"],
                    merged["target_buyer_icp"],
                    merged["differentiators_proof"],
                    merged["pricing_terms_bounds"],
                    merged["never_promise_rules"],
                    merged["default_call_goal"],
                    merged["legacy_migrated_context"],
                    t,
                ),
            )
            self.audit(
                db,
                action,
                ",".join(sorted(clean)) or "noop",
                company_id=target_cid,
                actor=who,
                ip=ip,
                setting_key="company_dna",
                previous_value=prev,
                new_value=merged,
            )
        return merged

    @staticmethod
    def _validate_engine_kv(key: str, value: Any, *, company_only: bool) -> Any:
        if key.startswith("verdicts."):
            name = key.removeprefix("verdicts.")
            if name not in DEFAULT_VERDICTS or type(value) is not bool:
                raise CloudError("invalid", f"bad verdict config for {key!r}")
            return value
        if key.startswith("context_sources."):
            kind = key.removeprefix("context_sources.")
            if (
                kind not in DEFAULT_CONTEXT_SOURCES and not _INTEGRATION_SOURCE_RE.fullmatch(kind)
            ) or type(value) is not bool:
                raise CloudError("invalid", f"bad context source config for {key!r}")
            return value
        if key.startswith("timing."):
            name = key.removeprefix("timing.")
            bounds = _TIMING_BOUNDS.get(name)
            if bounds is None or type(value) is not int or not bounds[0] <= value <= bounds[1]:
                lo, hi = bounds or (150, 15000)
                raise CloudError("invalid", f"{key} must be an integer between {lo} and {hi}")
            return value
        if key.startswith("stage_params."):
            parts = key.split(".")
            if len(parts) != 3 or parts[1] not in CLIENT_LLM_STAGES:
                raise CloudError("invalid", f"bad stage_params key {key!r}")
            param = parts[2]
            if param == "temperature":
                if (
                    not isinstance(value, (int, float))
                    or isinstance(value, bool)
                    or not 0.0 <= float(value) <= 1.5
                ):
                    raise CloudError("invalid", "temperature must be between 0.0 and 1.5")
                return float(value)
            if param == "max_tokens":
                if type(value) is not int or not 16 <= value <= 4096:
                    raise CloudError("invalid", "max_tokens must be between 16 and 4096")
                return value
            if param == "first_token_ms":
                if type(value) is not int or not 200 <= value <= 5000:
                    raise CloudError("invalid", "first_token_ms must be between 200 and 5000")
                return value
            if param == "reasoning_effort":
                if not isinstance(value, str) or value not in _REASONING_EFFORTS:
                    raise CloudError("invalid", "bad reasoning_effort value")
                return value
            raise CloudError("invalid", f"unknown stage parameter {param!r}")
        if key.startswith("prompt_mode."):
            pkey = key.removeprefix("prompt_mode.")
            if pkey not in _known_prompt_keys() or value not in PROMPT_MODES:
                raise CloudError("invalid", f"bad prompt_mode for {key!r}")
            return str(value)
        if key == "intelligence.min_calls":
            if type(value) is not int or not 1 <= value <= 50:
                raise CloudError("invalid", "intelligence.min_calls must be between 1 and 50")
            return value
        if key == "intelligence.min_confidence":
            if (
                not isinstance(value, (int, float))
                or isinstance(value, bool)
                or not 0.0 <= float(value) <= 1.0
            ):
                raise CloudError(
                    "invalid", "intelligence.min_confidence must be between 0.0 and 1.0"
                )
            return float(value)
        if company_only and key.startswith("company_prompt_addendum."):
            pkey = key.removeprefix("company_prompt_addendum.")
            if pkey not in _known_prompt_keys() or not isinstance(value, str):
                raise CloudError("invalid", f"bad prompt addendum for {key!r}")
            trimmed = value.strip()
            if len(trimmed) > ADDENDUM_MAX_CHARS:
                raise CloudError("too_large", f"keep addendum under {ADDENDUM_MAX_CHARS} chars")
            if _ADDENDUM_FORBIDDEN_RE.search(trimmed):
                raise CloudError("invalid", "addendum cannot contain delimiter tags")
            return trimmed
        raise CloudError("invalid", f"unknown engine config key {key!r}")

    @staticmethod
    def _validate_delete_engine_key(key: str) -> str:
        if not isinstance(key, str) or not _ENGINE_DELETE_KEY_RE.fullmatch(key):
            raise CloudError("invalid", f"bad engine config key {key!r}")
        return key

    @staticmethod
    def default_engine_value(key: str, *, routing: RoutingConfig | None = None) -> Any:
        """Canonical seed/default value for one leaf engine config key."""
        if key.startswith("verdicts."):
            return DEFAULT_VERDICTS.get(key.removeprefix("verdicts."))
        if key.startswith("context_sources."):
            kind = key.removeprefix("context_sources.")
            return DEFAULT_CONTEXT_SOURCES.get(
                kind, True if _INTEGRATION_SOURCE_RE.fullmatch(kind) else None
            )
        if key.startswith("timing."):
            return DEFAULT_TIMING_MS.get(key.removeprefix("timing."))
        if key.startswith("stage_params."):
            parts = key.split(".")
            if len(parts) == 3:
                return base_stage_params(routing).get(parts[1], {}).get(parts[2])
        if key.startswith("prompt_mode."):
            return "inherit"
        if key.startswith("intelligence."):
            return _INTELLIGENCE_DEFAULTS.get(key.removeprefix("intelligence."))
        return None

    def platform_engine_config(self) -> dict[str, Any]:
        """Return raw stored platform engine config overrides keyed by canonical leaf key."""
        rows = self._q("SELECT key, value_json FROM platform_engine_config ORDER BY key")
        return {str(r["key"]): json.loads(r["value_json"]) for r in rows}

    def platform_engine_metadata(self) -> dict[str, int]:
        """Return updated_at timestamps per stored platform engine config key."""
        rows = self._q("SELECT key, updated_at FROM platform_engine_config ORDER BY key")
        return {str(r["key"]): int(r["updated_at"]) for r in rows}

    def set_platform_engine_config(
        self, owner: Principal, changes: Mapping[str, Any], *, ip: str = ""
    ) -> dict[str, Any]:
        if not owner.is_owner:
            raise CloudError("forbidden", "only the platform owner can do this")
        if not changes:
            raise CloudError("invalid", "provide at least one setting to update")
        clean = {k: self._validate_engine_kv(k, v, company_only=False) for k, v in changes.items()}
        prev = self.platform_engine_config()
        t = dbm.now_ms()
        with self._tx() as db:
            for key, val in clean.items():
                db.execute(
                    "INSERT INTO platform_engine_config(key, value_json, updated_at)"
                    " VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET"
                    " value_json = excluded.value_json, updated_at = excluded.updated_at",
                    (key, json.dumps(val), t),
                )
                self.audit(
                    db,
                    "owner.engine.platform.set",
                    f"{key}={json.dumps(val)}",
                    actor=owner,
                    ip=ip,
                    setting_key=key,
                    previous_value=prev.get(key),
                    new_value=val,
                )
        return self.platform_engine_config()

    def delete_platform_engine_config(self, owner: Principal, key: str, *, ip: str = "") -> None:
        if not owner.is_owner:
            raise CloudError("forbidden", "only the platform owner can do this")
        key = self._validate_delete_engine_key(key)
        prev = self.platform_engine_config()
        with self._tx() as db:
            cur = db.execute("DELETE FROM platform_engine_config WHERE key = ?", (key,))
            if cur.rowcount > 0:
                self.audit(
                    db,
                    "owner.engine.platform.reset",
                    key,
                    actor=owner,
                    ip=ip,
                    setting_key=key,
                    previous_value=prev.get(key),
                    new_value=None,
                )

    def company_engine_overrides(self, company_id: str) -> dict[str, Any]:
        """Return sparse company-level engine overrides keyed by canonical leaf key."""
        rows = self._q(
            "SELECT key, value_json FROM company_engine_overrides"
            " WHERE company_id = ? ORDER BY key",
            (company_id,),
        )
        return {str(r["key"]): json.loads(r["value_json"]) for r in rows}

    def company_engine_override_metadata(self, company_id: str) -> dict[str, dict[str, Any]]:
        """Return updated_at and actor email/id per sparse company engine override."""
        rows = self._q(
            "SELECT o.key, o.updated_at, COALESCE(u.email, o.updated_by) AS updated_by"
            " FROM company_engine_overrides o"
            " LEFT JOIN users u ON u.id = o.updated_by"
            " WHERE o.company_id = ? ORDER BY o.key",
            (company_id,),
        )
        return {
            str(r["key"]): {
                "updated_at": int(r["updated_at"]),
                "updated_by": str(r["updated_by"]) if r["updated_by"] is not None else None,
            }
            for r in rows
        }

    def _require_company_engine_actor(self, actor: Principal, company_id: str) -> None:
        if actor.is_owner:
            return
        if actor.role == "admin" and actor.company_id == company_id:
            return
        raise CloudError("forbidden", "your role cannot change this company's engine config")

    def set_company_engine_override(
        self,
        actor: Principal,
        company_id: str,
        changes: Mapping[str, Any],
        *,
        ip: str = "",
    ) -> dict[str, Any]:
        self._require_company_engine_actor(actor, company_id)
        self.company_row(company_id)
        if not changes:
            raise CloudError("invalid", "provide at least one setting to update")
        clean = {k: self._validate_engine_kv(k, v, company_only=True) for k, v in changes.items()}
        prev = self.company_engine_overrides(company_id)
        t = dbm.now_ms()
        action = "owner.engine.company.set" if actor.is_owner else "engine.override.set"
        with self._tx() as db:
            for key, val in clean.items():
                db.execute(
                    "INSERT INTO company_engine_overrides("
                    " company_id, key, value_json, updated_at, updated_by"
                    ") VALUES (?,?,?,?,?) ON CONFLICT(company_id, key) DO UPDATE SET"
                    " value_json = excluded.value_json, updated_at = excluded.updated_at,"
                    " updated_by = excluded.updated_by",
                    (company_id, key, json.dumps(val), t, actor.user_id),
                )
                self.audit(
                    db,
                    action,
                    f"{key}={json.dumps(val)}",
                    company_id=company_id,
                    actor=actor,
                    ip=ip,
                    setting_key=key,
                    previous_value=prev.get(key),
                    new_value=val,
                )
        return self.company_engine_overrides(company_id)

    def delete_company_engine_override(
        self, actor: Principal, company_id: str, key: str, *, ip: str = ""
    ) -> None:
        self._require_company_engine_actor(actor, company_id)
        self.company_row(company_id)
        key = self._validate_delete_engine_key(key)
        prev = self.company_engine_overrides(company_id)
        action = "owner.engine.company.reset" if actor.is_owner else "engine.override.reset"
        with self._tx() as db:
            cur = db.execute(
                "DELETE FROM company_engine_overrides WHERE company_id = ? AND key = ?",
                (company_id, key),
            )
            if cur.rowcount > 0:
                self.audit(
                    db,
                    action,
                    key,
                    company_id=company_id,
                    actor=actor,
                    ip=ip,
                    setting_key=key,
                    previous_value=prev.get(key),
                    new_value=None,
                )

    @staticmethod
    def _apply_engine_layer(target: dict[str, Any], layer: Mapping[str, Any]) -> None:
        for key, val in layer.items():
            if key.startswith("verdicts."):
                target["verdicts"][key.removeprefix("verdicts.")] = bool(val)
            elif key.startswith("context_sources."):
                target["context_sources"][key.removeprefix("context_sources.")] = bool(val)
            elif key.startswith("timing."):
                target["timing"][key.removeprefix("timing.")] = int(val)
            elif key.startswith("stage_params."):
                parts = key.split(".")
                if len(parts) == 3:
                    stage_dict = cast(
                        dict[str, Any], target["stage_params"].setdefault(parts[1], {})
                    )
                    stage_dict[parts[2]] = val
            elif key.startswith("prompt_mode."):
                target["prompt_mode"][key.removeprefix("prompt_mode.")] = str(val)

    def effective_engine_config(
        self, company_id: str, *, routing: RoutingConfig | None = None
    ) -> dict[str, Any]:
        """Resolve effective engine config: canonical defaults -> platform -> company overrides."""
        out: dict[str, Any] = {
            "verdicts": dict(DEFAULT_VERDICTS),
            "context_sources": dict(DEFAULT_CONTEXT_SOURCES),
            "timing": dict(DEFAULT_TIMING_MS),
            "stage_params": base_stage_params(routing),
            "prompt_mode": {},
            "pace": default_pace(),
        }
        self._apply_engine_layer(out, self.platform_engine_config())
        self._apply_engine_layer(out, self.company_engine_overrides(company_id))
        return out

    def effective_company_addenda(self, company_id: str) -> dict[str, str]:
        """Return active per-company prompt addenda (only when prompt_mode is `addendum`)."""
        plat = self.platform_engine_config()
        comp = self.company_engine_overrides(company_id)
        modes: dict[str, str] = {}
        for layer in (plat, comp):
            for k, v in layer.items():
                if k.startswith("prompt_mode."):
                    modes[k.removeprefix("prompt_mode.")] = str(v)
        out: dict[str, str] = {}
        for k, v in comp.items():
            if not k.startswith("company_prompt_addendum."):
                continue
            pkey = k.removeprefix("company_prompt_addendum.")
            text = str(v or "").strip()
            if not text:
                continue
            mode = modes.get(pkey, "inherit")
            if mode == "addendum":
                out[pkey] = text
        return out

    def resolve_engine_key(
        self, company_id: str, key: str, *, routing: RoutingConfig | None = None
    ) -> dict[str, Any]:
        """Resolve one setting key with provenance (`company` | `platform` | `default`)."""
        plat = self.platform_engine_config()
        comp = self.company_engine_overrides(company_id)
        default_val = self.default_engine_value(key, routing=routing)

        plat_val = plat.get(key, default_val)
        if key in comp:
            return {
                "key": key,
                "effective_value": comp[key],
                "platform_value": plat_val,
                "source": "company",
            }
        if key in plat:
            return {
                "key": key,
                "effective_value": plat[key],
                "platform_value": plat_val,
                "source": "platform",
            }
        return {
            "key": key,
            "effective_value": default_val,
            "platform_value": plat_val,
            "source": "default",
        }

    def is_context_source_enabled(self, company_id: str, kind: str) -> bool:
        """Return whether a context source is enabled; unknown `integration:*` keys default True."""
        val = self.resolve_engine_key(company_id, f"context_sources.{kind}")["effective_value"]
        if val is None and kind.startswith("integration:"):
            return True
        return bool(val) if val is not None else True
