"""SQLite persistence, PII scrubbing defense-in-depth, safeguards 1-3, and team scoping
for Company Intelligence (Slice 7)."""

from __future__ import annotations

import json
import re
import sqlite3
import uuid
from collections import defaultdict
from collections.abc import Mapping
from typing import Any

from sotto_worker.cloud import features
from sotto_worker.cloud.intelligence.clustering import (
    make_topic_key,
    match_cluster,
    match_playbook_entry,
    topic_tokens,
)
from sotto_worker.cloud.memory.redact import strip_personal_data
from sotto_worker.cloud.store import DAY_MS, CloudError, CloudStore, Principal, now_ms

VALID_KINDS = ("objection", "recurring_question", "playbook_gap", "missed_opportunity")
DEFAULT_MIN_CALLS = 3
DEFAULT_MIN_CONFIDENCE = 0.70
MAX_SIGNALS_PER_KIND = 20
MAX_TOTAL_SIGNALS = 40
MAX_CLUSTER_CANDIDATES = 500
MAX_PHRASE_CHARS = 300
MAX_CLUSTER_SAMPLES = 5

# Defense-in-depth PII scrubbers layered on top of cloud/memory/redact.py.
_CARD_RE = re.compile(
    r"(?<!\d)(?:\d{4}[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{1,7}|\d{4}[\s-]?\d{6}[\s-]?\d{4,5})(?!\d)"
)
_SSN_RE = re.compile(r"\b\d{3}[-\s]\d{2}[-\s]\d{4}\b")
_EMIRATES_ID_RE = re.compile(r"\b784[-\s]?\d{4}[-\s]?\d{7}[-\s]?\d\b")
_ACCOUNT_ID_RE = re.compile(r"\b(?:[A-Z]{2}\d{2}[A-Z0-9]{10,28}|acct_[A-Za-z0-9]{6,})\b")
_AR_CURRENCY_TERMS = (
    r"\u062f\u0631\u0647\u0645|\u062f\u0631\u0627\u0647\u0645"
    r"|\u0631\u064a\u0627\u0644|\u0631\u064a\u0627\u0644\u0627\u062a"
    r"|\u062f\u0648\u0644\u0627\u0631|\u062f\u0648\u0644\u0627\u0631\u0627\u062a"
    r"|\u062f\u064a\u0646\u0627\u0631|\u062f\u0646\u0627\u0646\u064a\u0631"
    r"|\u062f\.\u0625|\u0631\.\u0633"
)
_EXTRA_PRICE_RE = re.compile(
    rf"(?:\b(?:USD|AED|EUR|GBP|SAR|QAR|KWD|BHD|OMR)(?=\d)|{_AR_CURRENCY_TERMS})\s*\d[\d,]*(?:\.\d+)?[kKmM]?"
    rf"|\b\d[\d,]*(?:\.\d+)?[kKmM]?\s*(?:USD|AED|EUR|GBP|SAR|QAR|KWD|BHD|OMR|{_AR_CURRENCY_TERMS})(?!\w)",
    re.IGNORECASE,
)
_AR_HONORIFIC_RE = re.compile(
    r"(?:\u0627\u0644\u0633\u064a\u062f[\u0629\u0647]?"
    r"|\u0627\u0644[\u0623\u0627]\u0633\u062a\u0627\u0630[\u0629\u0647]?"
    r"|\u0627\u0644\u0645\u0647\u0646\u062f\u0633[\u0629\u0647]?"
    r"|\u0627\u0644\u062f\u0643\u062a\u0648\u0631[\u0629\u0647]?"
    r"|\u0627\u0644\u0634\u064a\u062e"
    r"|\u0627\u0644\u0639\u0645\u064a\u0644[\u0629\u0647]?"
    r"|\u0627\u0644\u0632\u0628\u0648\u0646[\u0629\u0647]?)"
    r"\s+[\u0621-\u064a]+(?:\s+[\u0621-\u064a]+)?"
)
_SOURCE_RE = re.compile(r"^[a-z][a-z0-9_.:-]{0,47}$")

INTELLIGENCE_SCHEMA = """
CREATE TABLE IF NOT EXISTS intelligence_observations (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  call_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  topic_key TEXT NOT NULL,
  title TEXT NOT NULL,
  scrubbed_text TEXT NOT NULL DEFAULT '',
  confidence REAL NOT NULL DEFAULT 0.7,
  confirmed INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL,
  UNIQUE (company_id, call_id, kind, topic_key)
);
CREATE INDEX IF NOT EXISTS intelligence_obs_lookup
  ON intelligence_observations(company_id, kind, topic_key, at);
CREATE INDEX IF NOT EXISTS intelligence_obs_window
  ON intelligence_observations(company_id, at);

CREATE TABLE IF NOT EXISTS intelligence_clusters (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  topic_key TEXT NOT NULL,
  canonical_title TEXT NOT NULL,
  sample_phrases_json TEXT NOT NULL DEFAULT '[]',
  calls_count INTEGER NOT NULL DEFAULT 0,
  distinct_agents_count INTEGER NOT NULL DEFAULT 0,
  confidence_avg REAL NOT NULL DEFAULT 0.0,
  confidence_max REAL NOT NULL DEFAULT 0.0,
  confirmed_count INTEGER NOT NULL DEFAULT 0,
  linked_playbook_id TEXT,
  suggestion_id TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  UNIQUE (company_id, kind, topic_key)
);
CREATE INDEX IF NOT EXISTS intelligence_clusters_lookup
  ON intelligence_clusters(company_id, kind, status, last_seen_at);
"""


def scrub_intelligence_text(
    text: object,
    *,
    known_names: tuple[str, ...] = (),
    max_chars: int = MAX_PHRASE_CHARS,
) -> str:
    """Defense-in-depth PII redaction preserving non-PII topical language."""
    if not isinstance(text, str):
        return ""
    collapsed = " ".join(text.split())
    if not collapsed:
        return ""
    pre = _EMIRATES_ID_RE.sub("[redacted-id]", collapsed)
    pre = _CARD_RE.sub("[redacted-card]", pre)
    pre = _SSN_RE.sub("[redacted-ssn]", pre)
    pre = _ACCOUNT_ID_RE.sub("[redacted-id]", pre)
    pre = _EXTRA_PRICE_RE.sub("[redacted-price]", pre)
    pre = _AR_HONORIFIC_RE.sub("[redacted-name]", pre)
    cleaned = strip_personal_data(pre, known_names=known_names) or ""
    return cleaned[:max_chars].strip()


def _parse_confidence(raw: object) -> float:
    if raw is None:
        return 0.7
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        raise CloudError("invalid", "confidence must be a number between 0.0 and 1.0")
    val = float(raw)
    if not 0.0 <= val <= 1.0:
        raise CloudError("invalid", "confidence must be between 0.0 and 1.0")
    return val


def _clean_source(raw: object, default: str) -> str:
    if not isinstance(raw, str) or not raw.strip():
        return default
    candidate = raw.strip().lower()
    return candidate if _SOURCE_RE.fullmatch(candidate) else default


def _extract_signals(
    data: Mapping[str, Any], *, known_names: tuple[str, ...] = ()
) -> list[dict[str, Any]]:
    """Normalize category arrays + unified signals into scrubbed observation dicts."""
    items: list[dict[str, Any]] = []

    def _add_bucket(
        field: str,
        kind: str,
        title_keys: tuple[str, ...],
        text_keys: tuple[str, ...],
        default_source: str,
    ) -> None:
        raw_list = data.get(field) or []
        if not isinstance(raw_list, list):
            raise CloudError("invalid", f"{field} must be a list")
        if len(raw_list) > MAX_SIGNALS_PER_KIND:
            raise CloudError("invalid", f"too many entries in {field}")
        for entry in raw_list:
            if not isinstance(entry, Mapping):
                raise CloudError("invalid", f"entries in {field} must be objects")
            raw_title = next((entry.get(k) for k in title_keys if entry.get(k)), "")
            raw_text = next((entry.get(k) for k in text_keys if entry.get(k)), raw_title)
            title = scrub_intelligence_text(raw_title, known_names=known_names)
            text = scrub_intelligence_text(raw_text, known_names=known_names) or title
            if not title and text:
                title = text
            if not title:
                continue
            items.append(
                {
                    "kind": kind,
                    "title": title,
                    "scrubbed_text": text,
                    "confidence": _parse_confidence(entry.get("confidence")),
                    "confirmed": bool(entry.get("confirmed") is True),
                    "source": _clean_source(entry.get("source"), default_source),
                }
            )

    _add_bucket(
        "objection_clusters",
        "objection",
        ("theme", "title"),
        ("scrubbed_phrase", "phrase", "scrubbed_text"),
        "objection",
    )
    _add_bucket(
        "recurring_questions",
        "recurring_question",
        ("scrubbed_question", "question", "title"),
        ("scrubbed_text", "scrubbed_question", "question"),
        "question",
    )
    _add_bucket(
        "playbook_gaps",
        "playbook_gap",
        ("scrubbed_question", "question", "title"),
        ("scrubbed_text", "scrubbed_question", "question"),
        "escalation",
    )
    _add_bucket(
        "missed_opportunities",
        "missed_opportunity",
        ("category", "title"),
        ("scrubbed_note", "note", "scrubbed_text"),
        "review",
    )

    raw_unified = data.get("signals") or []
    if not isinstance(raw_unified, list):
        raise CloudError("invalid", "signals must be a list")
    if len(raw_unified) > MAX_TOTAL_SIGNALS:
        raise CloudError("invalid", f"at most {MAX_TOTAL_SIGNALS} signals per call")
    for entry in raw_unified:
        if not isinstance(entry, Mapping):
            raise CloudError("invalid", "signals entries must be objects")
        kind = str(entry.get("kind") or "")
        if kind not in VALID_KINDS:
            raise CloudError("invalid", f"unknown intelligence signal kind {kind!r}")
        title = scrub_intelligence_text(
            entry.get("title") or entry.get("scrubbed_text"), known_names=known_names
        )
        text = (
            scrub_intelligence_text(entry.get("scrubbed_text") or title, known_names=known_names)
            or title
        )
        if not title:
            continue
        items.append(
            {
                "kind": kind,
                "title": title,
                "scrubbed_text": text,
                "confidence": _parse_confidence(entry.get("confidence")),
                "confirmed": bool(entry.get("confirmed") is True),
                "source": _clean_source(entry.get("source"), "signal"),
            }
        )
    if len(items) > MAX_TOTAL_SIGNALS:
        raise CloudError("invalid", f"at most {MAX_TOTAL_SIGNALS} signals per call")
    return items


class IntelligenceStore:
    """Tenant-isolated Company Intelligence service backed by CloudStore SQLite."""

    def __init__(self, store: CloudStore) -> None:
        self.s = store
        with self.s._lock:
            self.s._db.executescript(INTELLIGENCE_SCHEMA)

    def _require_org_enabled(self, who: Principal) -> None:
        if not self.s.org_feature_on(who.company, "company_intelligence"):
            eff = features.evaluate(
                "company_intelligence", None, self.s.feature_layers(who.company)
            )
            raise features.FeatureUnavailable("company_intelligence", eff)

    def _manager_team_ids(self, who: Principal) -> set[str] | None:
        if who.role != "manager":
            return None
        assigned = self.s._q(
            "SELECT agent_id FROM coaching_team WHERE company_id = ? AND manager_id = ?",
            (who.company, who.user_id),
        )
        if assigned:
            return {str(r["agent_id"]) for r in assigned} | {who.user_id}
        any_team = self.s._q(
            "SELECT 1 FROM coaching_team WHERE company_id = ? LIMIT 1",
            (who.company,),
        )
        if any_team:
            return {who.user_id}
        agent_rows = self.s._q(
            "SELECT id FROM users WHERE company_id = ? AND active = 1 AND role = 'agent'",
            (who.company,),
        )
        return {str(r["id"]) for r in agent_rows} | {who.user_id}

    def _call_contact_names(self, company_id: str, call_id: str) -> tuple[str, ...]:
        rows = self.s._q(
            "SELECT contact_json FROM usage WHERE id = ? AND company_id = ?",
            (f"{company_id}:{call_id}", company_id),
        )
        if not rows or not rows[0]["contact_json"]:
            return ()
        try:
            contact = json.loads(str(rows[0]["contact_json"]))
        except json.JSONDecodeError:
            return ()
        if not isinstance(contact, Mapping):
            return ()
        names = [
            str(contact[k]).strip()
            for k in ("name", "first_name", "last_name")
            if isinstance(contact.get(k), str) and str(contact[k]).strip()
        ]
        return tuple(names)

    @staticmethod
    def _resolve_target_cluster(
        sig: Mapping[str, Any], candidates: list[dict[str, Any]], now: int
    ) -> tuple[dict[str, Any] | None, str, str, str, list[str], str, str | None, str | None, int]:
        title = str(sig["title"])
        text = str(sig["scrubbed_text"])
        tokens = topic_tokens(title) or topic_tokens(text)
        matched = match_cluster(tokens, candidates) if tokens else None
        if matched is None:
            fallback_key = make_topic_key(title or text)
            matched = next((r for r in candidates if str(r["topic_key"]) == fallback_key), None)
        if matched is not None:
            return (
                matched,
                str(matched["id"]),
                str(matched["topic_key"]),
                str(matched["canonical_title"]),
                list(matched["sample_phrases"]),
                str(matched["status"]),
                matched.get("linked_playbook_id"),
                matched.get("suggestion_id"),
                int(matched["first_seen_at"]),
            )
        return (
            None,
            str(uuid.uuid4()),
            make_topic_key(title or text),
            title,
            [],
            "open",
            None,
            None,
            now,
        )

    def _ingest_one_signal(
        self,
        db: sqlite3.Connection,
        who: Principal,
        call_id: str,
        sig: Mapping[str, Any],
        by_kind_rows: dict[str, list[dict[str, Any]]],
        pb_entries: list[dict[str, Any]],
        t: int,
    ) -> str:
        kind = str(sig["kind"])
        title = str(sig["title"])
        text = str(sig["scrubbed_text"])
        sample_candidate = text or title
        (
            matched,
            cluster_id,
            topic_key,
            canonical_title,
            samples,
            status,
            linked_pb,
            suggestion_id,
            first_seen,
        ) = self._resolve_target_cluster(sig, by_kind_rows[kind], t)

        if (
            sample_candidate
            and sample_candidate not in samples
            and len(samples) < MAX_CLUSTER_SAMPLES
        ):
            samples.append(sample_candidate)
        if not samples and title:
            samples.append(title)

        db.execute(
            "INSERT INTO intelligence_observations("
            " id, company_id, call_id, user_id, kind, topic_key, title, scrubbed_text,"
            " confidence, confirmed, source, at"
            ") VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
            " ON CONFLICT(company_id, call_id, kind, topic_key) DO UPDATE SET"
            " title = excluded.title, scrubbed_text = excluded.scrubbed_text,"
            " confidence = excluded.confidence, confirmed = excluded.confirmed,"
            " source = excluded.source, at = excluded.at",
            (
                str(uuid.uuid4()),
                who.company,
                call_id,
                who.user_id,
                kind,
                topic_key,
                title,
                text,
                sig["confidence"],
                1 if sig["confirmed"] else 0,
                sig["source"],
                t,
            ),
        )
        agg = db.execute(
            "SELECT COUNT(DISTINCT call_id) AS calls_count,"
            " COUNT(DISTINCT user_id) AS agents_count,"
            " AVG(confidence) AS conf_avg,"
            " MAX(confidence) AS conf_max,"
            " SUM(confirmed) AS conf_sum,"
            " MIN(at) AS first_at,"
            " MAX(at) AS last_at"
            " FROM intelligence_observations"
            " WHERE company_id = ? AND kind = ? AND topic_key = ?",
            (who.company, kind, topic_key),
        ).fetchone()
        if linked_pb is None:
            linked_pb = match_playbook_entry(pb_entries, canonical_title, *samples)

        calls_count = int(agg["calls_count"] or 0)
        agents_count = int(agg["agents_count"] or 0)
        conf_avg = round(float(agg["conf_avg"] or 0.0), 4)
        conf_max = round(float(agg["conf_max"] or 0.0), 4)
        conf_count = int(agg["conf_sum"] or 0)
        first_at = int(agg["first_at"] or first_seen)
        last_at = int(agg["last_at"] or t)

        db.execute(
            "INSERT INTO intelligence_clusters("
            " id, company_id, kind, topic_key, canonical_title, sample_phrases_json,"
            " calls_count, distinct_agents_count, confidence_avg, confidence_max,"
            " confirmed_count, linked_playbook_id, suggestion_id, status,"
            " first_seen_at, last_seen_at"
            ") VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
            " ON CONFLICT(company_id, kind, topic_key) DO UPDATE SET"
            " sample_phrases_json = excluded.sample_phrases_json,"
            " calls_count = excluded.calls_count,"
            " distinct_agents_count = excluded.distinct_agents_count,"
            " confidence_avg = excluded.confidence_avg,"
            " confidence_max = excluded.confidence_max,"
            " confirmed_count = excluded.confirmed_count,"
            " linked_playbook_id = COALESCE("
            "intelligence_clusters.linked_playbook_id, excluded.linked_playbook_id),"
            " first_seen_at = MIN("
            "intelligence_clusters.first_seen_at, excluded.first_seen_at),"
            " last_seen_at = MAX("
            "intelligence_clusters.last_seen_at, excluded.last_seen_at)",
            (
                cluster_id,
                who.company,
                kind,
                topic_key,
                canonical_title,
                json.dumps(samples),
                calls_count,
                agents_count,
                conf_avg,
                conf_max,
                conf_count,
                linked_pb,
                suggestion_id,
                status,
                first_at,
                last_at,
            ),
        )
        if matched is None:
            by_kind_rows[kind].append(
                {
                    "id": cluster_id,
                    "company_id": who.company,
                    "kind": kind,
                    "topic_key": topic_key,
                    "canonical_title": canonical_title,
                    "sample_phrases": list(samples),
                    "status": status,
                    "linked_playbook_id": linked_pb,
                    "suggestion_id": suggestion_id,
                    "first_seen_at": first_at,
                    "last_seen_at": last_at,
                }
            )
        else:
            matched["sample_phrases"] = list(samples)
            matched["linked_playbook_id"] = linked_pb
        return cluster_id

    def ingest_signals(self, who: Principal, data: Mapping[str, Any]) -> dict[str, Any]:
        """Validate caller's own call, defense-in-depth scrub PII, cluster EN/AR variants."""
        self._require_org_enabled(who)
        call_id = data.get("call_id")
        if not isinstance(call_id, str) or not 0 < len(call_id.strip()) <= 64:
            raise CloudError("invalid", "call_id is required")
        call_id = call_id.strip()
        self.s.require_own_call(who, call_id)

        known_names = self._call_contact_names(who.company, call_id)
        signals = _extract_signals(data, known_names=known_names)
        if not signals:
            return {"accepted": 0, "clusters_touched": []}

        pb_entries = self.s.playbook(who.company)
        t = now_ms()
        touched_ids: list[str] = []

        with self.s._tx() as db:
            by_kind_rows: dict[str, list[dict[str, Any]]] = defaultdict(list)
            for row in db.execute(
                "SELECT * FROM intelligence_clusters WHERE company_id = ?"
                " ORDER BY last_seen_at DESC LIMIT ?",
                (who.company, MAX_CLUSTER_CANDIDATES),
            ).fetchall():
                d = dict(row)
                d["sample_phrases"] = json.loads(str(d.get("sample_phrases_json") or "[]"))
                by_kind_rows[str(d["kind"])].append(d)

            for sig in signals:
                cid = self._ingest_one_signal(db, who, call_id, sig, by_kind_rows, pb_entries, t)
                if cid not in touched_ids:
                    touched_ids.append(cid)

        return {"accepted": len(signals), "clusters_touched": touched_ids}

    @staticmethod
    def _build_dashboard_item(
        cluster: Mapping[str, Any],
        obs_list: list[dict[str, Any]],
        *,
        min_calls: int,
        min_confidence: float,
        pb_entries: list[dict[str, Any]],
        pb_ids: set[str],
        team_scoped: bool,
    ) -> tuple[dict[str, Any], bool]:
        distinct_calls = {str(o["call_id"]) for o in obs_list}
        distinct_agents = {str(o["user_id"]) for o in obs_list}
        calls_count = len(distinct_calls)
        conf_avg = round(sum(float(o["confidence"]) for o in obs_list) / len(obs_list), 3)
        conf_max = round(max(float(o["confidence"]) for o in obs_list), 3)
        confirmed_count = sum(1 for o in obs_list if int(o["confirmed"]) > 0)
        verified = confirmed_count > 0

        samples: list[str] = []
        for o in obs_list:
            txt = str(o.get("scrubbed_text") or o.get("title") or "").strip()
            if txt and txt not in samples and len(samples) < MAX_CLUSTER_SAMPLES:
                samples.append(txt)
        canonical_title = (
            str(obs_list[0].get("title") or cluster["canonical_title"])
            if team_scoped
            else str(cluster["canonical_title"])
        )

        linked_pb = cluster.get("linked_playbook_id")
        if linked_pb not in pb_ids:
            linked_pb = match_playbook_entry(pb_entries, canonical_title, *samples)

        is_confirmed_trend = calls_count >= min_calls and conf_avg >= min_confidence
        item = {
            "id": str(cluster["id"]),
            "kind": str(cluster["kind"]),
            "topic_key": str(cluster["topic_key"]),
            "canonical_title": canonical_title,
            "sample_phrases": samples,
            "calls_count": calls_count,
            "distinct_agents_count": len(distinct_agents),
            "confidence_avg": conf_avg,
            "confidence_max": conf_max,
            "confirmed_count": confirmed_count,
            "verified": verified,
            "signal_type": "verified" if verified else "inference",
            "linked_playbook_id": linked_pb,
            "covered_in_playbook": bool(linked_pb),
            "status": str(cluster["status"]),
            "is_early_signal": not is_confirmed_trend,
            "first_seen_at": min(int(o["at"]) for o in obs_list),
            "last_seen_at": max(int(o["at"]) for o in obs_list),
        }
        return item, is_confirmed_trend

    def dashboard(
        self,
        who: Principal,
        *,
        days: int = 30,
        min_calls: int | None = None,
        min_confidence: float | None = None,
        include_early: bool = False,
    ) -> dict[str, Any]:
        """Return confirmed team/org intelligence clusters (with optional early signals)."""
        who.require("admin", "manager")
        self.s.require_feature(who, "company_intelligence")

        if min_calls is None:
            resolved_calls = self.s.resolve_engine_key(who.company, "intelligence.min_calls")
            min_calls = int(resolved_calls["effective_value"] or DEFAULT_MIN_CALLS)
        if min_confidence is None:
            resolved_conf = self.s.resolve_engine_key(who.company, "intelligence.min_confidence")
            min_confidence = float(resolved_conf["effective_value"] or DEFAULT_MIN_CONFIDENCE)

        days = max(1, min(int(days), 365))
        min_calls = max(1, min(int(min_calls), 50))
        min_confidence = max(0.0, min(float(min_confidence), 1.0))

        cutoff = now_ms() - days * DAY_MS
        team_ids = self._manager_team_ids(who)
        pb_entries = self.s.playbook(who.company)
        pb_ids = {str(e["id"]) for e in pb_entries}

        clusters_by_key = {
            (str(row["kind"]), str(row["topic_key"])): dict(row)
            for row in self.s._q(
                "SELECT * FROM intelligence_clusters WHERE company_id = ?",
                (who.company,),
            )
        }
        obs_rows = self.s._q(
            "SELECT call_id, user_id, kind, topic_key, title, scrubbed_text,"
            " confidence, confirmed, at"
            " FROM intelligence_observations WHERE company_id = ? AND at >= ?",
            (who.company, cutoff),
        )
        grouped: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
        window_calls: set[str] = set()
        for r in obs_rows:
            if team_ids is not None and str(r["user_id"]) not in team_ids:
                continue
            window_calls.add(str(r["call_id"]))
            grouped[(str(r["kind"]), str(r["topic_key"]))].append(dict(r))

        objections: list[dict[str, Any]] = []
        recurring_questions: list[dict[str, Any]] = []
        playbook_gaps: list[dict[str, Any]] = []
        missed_opportunities: list[dict[str, Any]] = []
        early_signals: list[dict[str, Any]] = []
        bucket_map = {
            "objection": objections,
            "recurring_question": recurring_questions,
            "playbook_gap": playbook_gaps,
            "missed_opportunity": missed_opportunities,
        }

        for key_pair, obs_list in grouped.items():
            cluster = clusters_by_key.get(key_pair)
            if cluster is None or str(cluster["status"]) == "dismissed":
                continue
            item, is_confirmed_trend = self._build_dashboard_item(
                cluster,
                obs_list,
                min_calls=min_calls,
                min_confidence=min_confidence,
                pb_entries=pb_entries,
                pb_ids=pb_ids,
                team_scoped=team_ids is not None,
            )
            if is_confirmed_trend:
                bucket_map[key_pair[0]].append(item)
            else:
                early_signals.append(item)

        def _sort_key(entry: dict[str, Any]) -> tuple[int, float, int]:
            return (
                -int(entry["calls_count"]),
                -float(entry["confidence_avg"]),
                -int(entry["last_seen_at"]),
            )

        for bucket in (
            objections,
            recurring_questions,
            playbook_gaps,
            missed_opportunities,
            early_signals,
        ):
            bucket.sort(key=_sort_key)

        confirmed_total = (
            len(objections)
            + len(recurring_questions)
            + len(playbook_gaps)
            + len(missed_opportunities)
        )
        return {
            "days": days,
            "min_calls": min_calls,
            "min_confidence": min_confidence,
            "include_early": include_early,
            "ranking": False,
            "summary": {
                "confirmed_trends_count": confirmed_total,
                "early_signals_count": len(early_signals),
                "objections_count": len(objections),
                "recurring_questions_count": len(recurring_questions),
                "playbook_gaps_count": len(playbook_gaps),
                "missed_opportunities_count": len(missed_opportunities),
                "calls_analyzed": len(window_calls),
            },
            "objections": objections,
            "recurring_questions": recurring_questions,
            "playbook_gaps": playbook_gaps,
            "missed_opportunities": missed_opportunities,
            "early_signals": early_signals if include_early else [],
        }

    def _cluster_row(self, company_id: str, cluster_id: str) -> dict[str, Any]:
        rows = self.s._q(
            "SELECT * FROM intelligence_clusters WHERE id = ? AND company_id = ?",
            (cluster_id, company_id),
        )
        if not rows:
            raise CloudError("not_found", "no such intelligence cluster")
        return dict(rows[0])

    def _require_cluster_in_scope(
        self,
        who: Principal,
        cluster: Mapping[str, Any],
        *,
        require_exclusive: bool = False,
    ) -> None:
        team_ids = self._manager_team_ids(who)
        if team_ids is None:
            return
        rows = self.s._q(
            "SELECT DISTINCT user_id FROM intelligence_observations"
            " WHERE company_id = ? AND kind = ? AND topic_key = ?",
            (who.company, str(cluster["kind"]), str(cluster["topic_key"])),
        )
        obs_users = {str(r["user_id"]) for r in rows}
        if not (obs_users & team_ids):
            raise CloudError("not_found", "no such intelligence cluster")
        if require_exclusive and (obs_users - team_ids):
            raise CloudError(
                "forbidden",
                "cannot globally dismiss a multi-team trend containing other teams' calls",
            )

    def add_to_playbook(
        self,
        who: Principal,
        cluster_id: str,
        payload: Mapping[str, Any],
        *,
        ip: str = "",
    ) -> dict[str, Any]:
        """Create or deduplicate an org playbook entry from a cluster, marking it `added`."""
        who.require("admin", "manager")
        self.s.require_feature(who, "company_intelligence")
        cluster = self._cluster_row(who.company, cluster_id)
        self._require_cluster_in_scope(who, cluster, require_exclusive=False)
        pb_entries = self.s.playbook(who.company)
        pb_by_id = {str(e["id"]): e for e in pb_entries}

        question = str(payload.get("question") or cluster["canonical_title"]).strip()
        answer = str(payload.get("answer") or payload.get("short_answer") or "").strip()
        if not question:
            raise CloudError("invalid", "question is required")

        linked_id = (
            str(cluster["linked_playbook_id"]) if cluster.get("linked_playbook_id") else None
        )
        matched_id = (
            linked_id
            if linked_id and linked_id in pb_by_id
            else match_playbook_entry(pb_entries, question, str(cluster["canonical_title"]))
        )

        if matched_id is not None:
            playbook_id = matched_id
            deduplicated = True
        else:
            if not answer:
                raise CloudError("invalid", "answer is required when creating a playbook entry")
            kind = "objection" if cluster["kind"] == "objection" else "faq"
            entry_payload: dict[str, Any] = {
                "kind": str(payload.get("kind") or kind),
                "question": question,
                "answer": answer,
                "details": str(payload.get("details") or ""),
                "follow_up": str(payload.get("follow_up") or ""),
                "tags": list(payload.get("tags") or [])
                if isinstance(payload.get("tags"), list)
                else [],
            }
            playbook_id = self.s.add_entry(who, entry_payload, ip=ip)
            deduplicated = False

        prev_status = str(cluster["status"])
        with self.s._tx() as db:
            db.execute(
                "UPDATE intelligence_clusters SET status = 'added', linked_playbook_id = ?"
                " WHERE id = ? AND company_id = ?",
                (playbook_id, cluster_id, who.company),
            )
            self.s.audit(
                db,
                "intelligence.cluster.add_to_playbook",
                f"{cluster_id} -> {playbook_id}",
                company_id=who.company,
                actor=who,
                ip=ip,
                setting_key=f"intelligence.cluster.{cluster_id}",
                previous_value=prev_status,
                new_value=f"added:{playbook_id}",
            )
        return {
            "cluster_id": cluster_id,
            "playbook_id": playbook_id,
            "status": "added",
            "deduplicated": deduplicated,
        }

    def dismiss_cluster(self, who: Principal, cluster_id: str, *, ip: str = "") -> dict[str, Any]:
        """Dismiss an intelligence cluster from active trends with structured audit log."""
        who.require("admin", "manager")
        self.s.require_feature(who, "company_intelligence")
        cluster = self._cluster_row(who.company, cluster_id)
        self._require_cluster_in_scope(who, cluster, require_exclusive=True)
        prev_status = str(cluster["status"])
        with self.s._tx() as db:
            db.execute(
                "UPDATE intelligence_clusters SET status = 'dismissed'"
                " WHERE id = ? AND company_id = ?",
                (cluster_id, who.company),
            )
            self.s.audit(
                db,
                "intelligence.cluster.dismiss",
                cluster_id,
                company_id=who.company,
                actor=who,
                ip=ip,
                setting_key=f"intelligence.cluster.{cluster_id}",
                previous_value=prev_status,
                new_value="dismissed",
            )
        return {"cluster_id": cluster_id, "status": "dismissed"}
