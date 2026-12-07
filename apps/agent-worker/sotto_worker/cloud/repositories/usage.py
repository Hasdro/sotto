"""Calls: registration, usage reports, contact, review and recordings."""

from __future__ import annotations

import json
import uuid
from typing import Any, cast

from sotto_worker.cloud import db as dbm
from sotto_worker.cloud.db import (
    DAY_MS,
    PLATFORMS,
    CloudError,
    Principal,
    Repository,
    _clean,
)

REVIEW_DIMENSIONS = ("opening", "discovery", "listening", "objections", "clarity", "next_step")

# Where a call came from (owner, 22 Oct 2026); anything else is stored as "computer".
CALL_SOURCES = frozenset(
    {
        *("zoom", "teams", "meet", "webex", "3cx", "yeastar", "whatsapp", "facetime"),
        *("slack", "telegram", "discord", "softphone", "browser", "computer", "mic", "practice"),
    }
)

STT_MINT_GRACE_MS = 120_000  # a token is minted a little before the call is registered


class UsageRepository(Repository):
    def start_call(self, who: Principal, call_id: str) -> None:
        """The server's own record of when a call began: reported minutes cannot exceed the real
        time since then (security review M4)."""
        call_id = _clean(call_id, "call_id", 64)
        with self._tx() as db:
            db.execute(
                "INSERT OR IGNORE INTO call_starts(id, company_id, user_id, started_at)"
                " VALUES (?,?,?,?)",
                (f"{who.company}:{call_id}", who.company, who.user_id, dbm.now_ms()),
            )

    def call_started_by(self, who: Principal, call_id: str) -> bool:
        """True when this person registered `call_id` through `start_call` (the proxy's gate for
        live stages: a foreign or unknown id is "no such call")."""
        rows = self._q(
            "SELECT 1 FROM call_starts WHERE id = ? AND company_id = ? AND user_id = ?",
            (f"{who.company}:{call_id}", who.company, who.user_id),
        )
        return bool(rows)

    def record_stt_mint(self, who: Principal, call_id: str | None = None) -> None:
        """A short-lived STT token was handed out: proof that audio was sent to the vendor."""
        with self._tx() as db:
            db.execute(
                "INSERT INTO stt_token_mints(company_id, user_id, call_id, minted_at)"
                " VALUES (?,?,?,?)",
                (who.company, who.user_id, call_id, dbm.now_ms()),
            )

    def _stt_minted_since(self, who: Principal, since_ms: int) -> bool:
        return bool(
            self._q(
                "SELECT 1 FROM stt_token_mints WHERE company_id = ? AND user_id = ?"
                " AND minted_at >= ? LIMIT 1",
                (who.company, who.user_id, since_ms),
            )
        )

    @staticmethod
    def _clean_contact(raw: object) -> dict[str, str] | None:
        if raw is None:
            return None
        if not isinstance(raw, dict):
            raise CloudError("invalid", "contact must be an object")
        allowed = {
            "name": 160,
            "email": 254,
            "phone": 60,
            "company": 160,
            "zoho_module": 40,
            "zoho_id": 80,
        }
        clean: dict[str, str] = {}
        for k, limit in allowed.items():
            val = _clean(raw.get(k), k, limit, required=False)
            if val:
                clean[k] = val
        return clean or None

    def report_usage(self, who: Principal, data: dict[str, Any], platform: str) -> tuple[str, bool]:
        """Returns (call_id, duplicate): duplicate is True when this call's usage row already
        existed, so a retried report must not repeat its follow-up work."""

        def num(key: str, hi: int, *, optional: bool = False) -> int | None:
            v = data.get(key)
            if v is None and optional:
                return None
            if not isinstance(v, int) or isinstance(v, bool) or not 0 <= v <= hi:
                raise CloudError("invalid", f"{key} must be a whole number 0 to {hi}")
            return v

        t = dbm.now_ms()
        started = num("started_at", t + DAY_MS) or t
        if started < t - 30 * DAY_MS:
            raise CloudError("invalid", "started_at is too old")
        call_id = _clean(data.get("call_id") or uuid.uuid4(), "call_id", 64)
        source = str(data.get("source") or "computer")
        usage_id = f"{who.company}:{call_id}"  # one company's ids can never shadow another's
        duration = num("duration_s", 6 * 3600) or 0
        began = self._q(
            "SELECT started_at FROM call_starts WHERE id = ? AND user_id = ?",
            (usage_id, who.user_id),
        )
        if began:
            started = int(began[0]["started_at"])
            observed = max(0, (t - started) // 1000)
            duration = min(duration, observed + 30)
            # Speech-to-text ran for this person since the call began: the minutes cannot fall
            # below the server's own span (a report of 0 must not erase the cost).
            if self._stt_minted_since(who, started - STT_MINT_GRACE_MS):
                duration = max(duration, min(observed, 6 * 3600))
            if source == "practice" and not call_id.startswith("practice-"):
                source = "computer"  # a live call the server registered is never practice
        contact = self._clean_contact(data.get("contact"))
        call_title = _clean(data.get("title"), "title", 200, required=False) or None
        clean_source = source if source in CALL_SOURCES else "computer"
        row = (
            usage_id,
            who.company,
            who.user_id,
            who.device_id,
            started,
            duration,
            num("cards", 10_000),
            num("playbook_cards", 10_000),
            num("ai_cards", 10_000),
            num("holding_lines", 10_000),
            num("escalations", 10_000),
            num("p50_ms", 600_000, optional=True),
            num("p95_ms", 600_000, optional=True),
            _clean(data.get("stt_vendor"), "stt_vendor", 40, required=False),
            _clean(data.get("llm_vendor"), "llm_vendor", 40, required=False),
            platform if platform in PLATFORMS else "unknown",
            t,
            clean_source,
            1 if data.get("exclude_p95_alarm") is True else 0,
            json.dumps(contact, ensure_ascii=False) if contact else None,
            call_title,
        )
        with self._tx() as db:
            cur = db.execute(
                "INSERT OR IGNORE INTO usage(id, company_id, user_id, device_id, started_at,"
                " duration_s, cards, playbook_cards, ai_cards, holding_lines, escalations, p50_ms,"
                " p95_ms, stt_vendor, llm_vendor, platform, reported_at, source, exclude_p95_alarm,"
                " contact_json, call_title)"
                " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                row,
            )
            duplicate = cur.rowcount == 0
            if not duplicate:
                from sotto_worker.cloud.metering.store import record_usage_spend

                record_usage_spend(
                    db,
                    company_id=who.company,
                    started_at=started,
                    duration_s=duration,
                    source=clean_source,
                    updated_at=t,
                )
        return call_id, duplicate

    def call_contact(self, who: Principal, call_id: str) -> dict[str, str] | None:
        """PROD-004 / SAFE-001: per-call Zoho contact; strictly company-scoped."""
        self.recording_call(who, call_id, upload=False)
        rows = self._q(
            "SELECT contact_json FROM usage WHERE id = ? AND company_id = ?",
            (f"{who.company}:{call_id}", who.company),
        )
        if not rows or not rows[0]["contact_json"]:
            return None
        return cast(dict[str, str], json.loads(rows[0]["contact_json"]))

    def set_call_contact(
        self, who: Principal, call_id: str, data: dict[str, Any]
    ) -> dict[str, str] | None:
        """PROD-004 / SAFE-001: attach or replace a single call's Zoho contact."""
        self.recording_call(who, call_id, upload=True)
        clean = self._clean_contact(data)
        with self._tx() as db:
            db.execute(
                "UPDATE usage SET contact_json = ? WHERE id = ? AND company_id = ?",
                (
                    json.dumps(clean, ensure_ascii=False) if clean else None,
                    f"{who.company}:{call_id}",
                    who.company,
                ),
            )
        return clean

    def update_call_meta(
        self, who: Principal, call_id: str, data: dict[str, Any]
    ) -> dict[str, Any]:
        """Update a call's title and/or contact metadata."""
        self.recording_call(who, call_id, upload=True)
        fields: dict[str, Any] = {}
        if "title" in data:
            fields["call_title"] = _clean(data.get("title"), "title", 200, required=False) or None
        if "contact" in data:
            clean = self._clean_contact(data.get("contact"))
            fields["contact_json"] = json.dumps(clean, ensure_ascii=False) if clean else None
        if not fields:
            raise CloudError("invalid", "nothing to change")
        sets = ", ".join(f"{k} = ?" for k in fields)
        with self._tx() as db:
            db.execute(
                f"UPDATE usage SET {sets} WHERE id = ? AND company_id = ?",  # noqa: S608
                (*fields.values(), f"{who.company}:{call_id}", who.company),
            )
        rows = self._q(
            "SELECT call_title, contact_json FROM usage WHERE id = ? AND company_id = ?",
            (f"{who.company}:{call_id}", who.company),
        )
        raw = rows[0]["contact_json"] if rows else None
        return {
            "call_id": call_id,
            "title": rows[0]["call_title"] if rows else None,
            "contact": json.loads(raw) if raw else None,
        }

    def require_own_call(self, who: Principal, call_id: str) -> None:
        """The call was started or reported by this person in this company; anything else is
        "no such call" (404), so a client-sent id cannot write on someone else's call."""
        key = f"{who.company}:{_clean(call_id, 'call_id', 64)}"
        rows = self._q(
            "SELECT 1 FROM call_starts WHERE id = ? AND company_id = ? AND user_id = ?"
            " UNION ALL SELECT 1 FROM usage WHERE id = ? AND company_id = ? AND user_id = ?",
            (key, who.company, who.user_id, key, who.company, who.user_id),
        )
        if not rows:
            raise CloudError("not_found", "no such call")

    def recording_call(self, who: Principal, call_id: str, *, upload: bool) -> str:
        """The call's own company-scoped id, if this person may upload (the agent who made the
        call) or play (that agent, or the company's admins and managers) its recording."""
        rows = self._q(
            "SELECT user_id FROM usage WHERE id = ? AND company_id = ?",
            (f"{who.company}:{call_id}", who.company),
        )
        if not rows:
            raise CloudError("not_found", "no such call")
        mine = rows[0]["user_id"] == who.user_id
        if not (mine or (not upload and who.role in ("admin", "manager"))):
            raise CloudError("not_found", "no such call")
        return call_id

    def set_review(self, who: Principal, call_id: str, data: dict[str, Any]) -> dict[str, Any]:
        """The after-call review's numbers for Reports (owner, 22 Oct 2026): six skill scores
        0-10, the chance to close 0-100 and the customer's mood. No words from the call."""
        self.recording_call(who, call_id, upload=True)  # the agent's own call, same company
        scores = data.get("scores")
        if not isinstance(scores, dict) or set(scores) != set(REVIEW_DIMENSIONS):
            raise CloudError("invalid", "scores must name the six skills")
        clean: dict[str, Any] = {"scores": {}}
        for k in REVIEW_DIMENSIONS:
            v = scores[k]
            if type(v) is not int or not 0 <= v <= 10:
                raise CloudError("invalid", f"{k} must be 0 to 10")
            clean["scores"][k] = v
        success, mood = data.get("success"), data.get("sentiment")
        if type(success) is not int or not 0 <= success <= 100:
            raise CloudError("invalid", "success must be 0 to 100")
        if mood not in ("positive", "neutral", "negative"):
            raise CloudError("invalid", "sentiment must be positive, neutral or negative")
        clean["success"], clean["sentiment"] = success, mood
        with self._tx() as db:
            db.execute(
                "UPDATE usage SET review_json = ? WHERE id = ? AND company_id = ?",
                (json.dumps(clean), f"{who.company}:{call_id}", who.company),
            )
        return clean

    def set_recording(self, who: Principal, call_id: str, size: int | None) -> None:
        with self._tx() as db:
            db.execute(
                "UPDATE usage SET recording_bytes = ? WHERE id = ? AND company_id = ?",
                (size, f"{who.company}:{call_id}", who.company),
            )

    def company_usage(self, who: Principal, days: int = 30) -> list[dict[str, Any]]:
        """Calls of the last `days` days: the whole company for admins and managers, an agent's
        own calls for an agent (Reports, owner 22 Oct 2026). Numbers only, never call words."""
        who.require("admin", "manager", "agent")
        since = dbm.now_ms() - days * DAY_MS
        only = who.user_id if who.role == "agent" else None
        rows = self._q(
            "SELECT u.*, us.email, us.name FROM usage u JOIN users us ON us.id = u.user_id"
            " WHERE u.company_id = ? AND u.started_at >= ? AND (? IS NULL OR u.user_id = ?)"
            " ORDER BY u.started_at DESC LIMIT 2000",
            (who.company, since, only, only),
        )
        out = []
        for r in rows:
            row = dict(r)
            raw = row.pop("review_json", None)
            row["review"] = json.loads(raw) if raw else None
            raw_contact = row.pop("contact_json", None)
            row["contact"] = json.loads(raw_contact) if raw_contact else None
            row["title"] = row.pop("call_title", None)
            out.append(row)
        return out
