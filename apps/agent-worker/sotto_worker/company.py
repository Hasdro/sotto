"""Per-company settings the live path reads at call start (BRIEF; DB `companies` in Phase 5)."""

from __future__ import annotations

import dataclasses
import functools
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, cast

import yaml

from sotto_worker.router import CompanyRouting

# What a company admin may change on top of the company file (D-020). The agent-track context is
# not among them (D-062); backups are switched with `backup_allowed` (R2).
COMPANY_SETTINGS = ("ai_answers_allowed", "card_language")
PLATFORM_DEFAULTS = {"agent_context": True}

DNA_FIELDS = (
    "product_offer",
    "target_buyer_icp",
    "differentiators_proof",
    "pricing_terms_bounds",
    "never_promise_rules",
    "default_call_goal",
    "legacy_migrated_context",
)

_DNA_SECTIONS: tuple[tuple[str, str], ...] = (
    ("product_offer", "What we sell"),
    ("target_buyer_icp", "Target buyer & problems"),
    ("differentiators_proof", "Differentiators & verified proof"),
    ("pricing_terms_bounds", "Pricing, plans & bounds"),
    ("never_promise_rules", "Never promise"),
    ("default_call_goal", "Default call goal"),
)

DEFAULT_VERDICTS: dict[str, bool] = {
    "skip": True,
    "say": True,
    "tip": True,
    "warning": True,
    "agent_policy_watch": True,
    "no_safe_answer": True,
}

DEFAULT_CONTEXT_SOURCES: dict[str, bool] = {
    "company_dna": True,
    "playbook": True,
    "call_state": True,
    "agent_note": True,
    "prior_calls": True,
    "game_plan": True,
    "crm:zoho": True,
    "vertical": True,
}

DEFAULT_TIMING_MS: dict[str, int] = {
    "complete_silence_ms": 350,
    "mid_thought_silence_ms": 650,
    "flush_after_ms": 1500,
    "holding_at_ms": 1400,
    "late_answer_until_ms": 5000,
}

# D-159: the in-call pace bar. Five steps from "fast talker" to "lots of pauses"; each scales the
# three end-of-turn waits above and sets how long a card stays before a newer one replaces it.
# Step 3 is today's timings exactly (multiplier 1, no dwell), so the R1 replay does not move.
# The client engine keeps a fallback copy (packages/engine/src/pace.ts); a test keeps both equal.
DEFAULT_PACE: dict[str, Any] = {
    "default_step": 3,
    "steps": [
        {"multiplier": 0.8, "min_card_ms": 0},
        {"multiplier": 0.9, "min_card_ms": 0},
        {"multiplier": 1.0, "min_card_ms": 0},
        {"multiplier": 2.0, "min_card_ms": 6000},
        {"multiplier": 3.4, "min_card_ms": 9000},
    ],
}


def default_pace() -> dict[str, Any]:
    """A fresh copy of the pace table (D-159)."""
    return {
        "default_step": DEFAULT_PACE["default_step"],
        "steps": [dict(s) for s in DEFAULT_PACE["steps"]],
    }


PROMPT_MODES = ("inherit", "addendum", "replace")
STAGE_PARAM_KEYS = ("temperature", "max_tokens", "reasoning_effort", "first_token_ms")

CLIENT_STAGES = (
    "stt",
    "stt_backup",
    "suggest",
    "suggest_backup",
    "call_state",
    "context_merge",
    "context_intake",
    "quality_judge",
    "summary",
)
CLIENT_LLM_STAGES = tuple(s for s in CLIENT_STAGES if s not in ("stt", "stt_backup"))


def stage_params_from_route(route: Any) -> dict[str, Any]:
    """Extract tunable stage_params from a StageRoute (`first_token_ms` + LLM settings)."""
    params: dict[str, Any] = {}
    first_token_ms = getattr(route, "first_token_ms", None)
    if first_token_ms is not None:
        params["first_token_ms"] = int(first_token_ms)
    settings = getattr(route, "settings", None) or {}
    for key in ("temperature", "max_tokens", "reasoning_effort"):
        if key in settings and settings[key] is not None:
            params[key] = settings[key]
    return params


def base_stage_params(routing: Any) -> dict[str, dict[str, Any]]:
    """Extract default stage_params for every active client LLM stage in `routing`."""
    if routing is None:
        return {}
    out: dict[str, dict[str, Any]] = {}
    for stage in CLIENT_LLM_STAGES:
        route = routing.stages.get(stage)
        if route is not None and (params := stage_params_from_route(route)):
            out[stage] = params
    return out


def empty_dna() -> dict[str, str]:
    """Return an empty structured Company DNA mapping."""
    return dict.fromkeys(DNA_FIELDS, "")


def normalize_dna(raw: Mapping[str, Any] | None) -> dict[str, str]:
    """Coerce an arbitrary mapping into clean string DNA fields."""
    out = empty_dna()
    if not raw:
        return out
    for key in DNA_FIELDS:
        val = raw.get(key)
        out[key] = str(val).strip() if val is not None else ""
    return out


def format_company_dna(dna: Mapping[str, Any] | None) -> str:
    """Format structured company DNA concisely, preserving legacy text without duplication."""
    fields = normalize_dna(dna)
    lines = [f"{label}: {fields[key]}" for key, label in _DNA_SECTIONS if fields[key]]
    legacy = fields["legacy_migrated_context"]
    if legacy and legacy != fields["differentiators_proof"]:
        lines.append(f"Legacy context: {legacy}")
    return "\n".join(lines)


def default_engine_config() -> dict[str, Any]:
    """Canonical platform defaults for the live AI & engine configuration (D-140)."""
    return {
        "verdicts": dict(DEFAULT_VERDICTS),
        "context_sources": dict(DEFAULT_CONTEXT_SOURCES),
        "timing": dict(DEFAULT_TIMING_MS),
        "stage_params": {},
        "prompt_mode": {},
        "pace": default_pace(),
    }


DEFAULT_HOLDING_LINES: dict[str, tuple[str, ...]] = {
    "en": ("I'm not sure. Let me check and tell you.",),
    "ar": ("ما أنا متأكد. خلّني أتأكد وأرجع لك.",),
}

_LEGACY_DEFAULT_HOLDING_LINE: dict[str, str] = {
    "en": "Good question. Let me confirm that and send it to you today.",
    "ar": "سؤال ممتاز. خلّيني أتأكد وأرسل لك الجواب اليوم.",
}


@functools.lru_cache(maxsize=8)
def _load_holding_lines_cached(path: Path) -> tuple[tuple[str, tuple[str, ...]], ...]:
    if not path.is_file():
        return tuple(DEFAULT_HOLDING_LINES.items())
    raw = yaml.safe_load(path.read_text(encoding="utf-8"))
    variants = raw.get("variants") if isinstance(raw, Mapping) else None
    if not isinstance(variants, Mapping):
        return tuple(DEFAULT_HOLDING_LINES.items())
    out: dict[str, tuple[str, ...]] = {}
    for lang, items in variants.items():
        if isinstance(items, list):
            cleaned = tuple(str(item).strip() for item in items if str(item).strip())
            if cleaned:
                out[str(lang)] = cleaned
    for lang, fallback in DEFAULT_HOLDING_LINES.items():
        out.setdefault(lang, fallback)
    return tuple(out.items())


def load_holding_lines(seed_root: Path | None = None) -> dict[str, tuple[str, ...]]:
    """Load natural rotating holding lines from `seed/cards/holding_lines.yaml` (D-166)."""
    root = seed_root if seed_root is not None else Path(__file__).resolve().parents[3] / "seed"
    return dict(_load_holding_lines_cached((root / "cards" / "holding_lines.yaml").resolve()))


@dataclass(frozen=True)
class CompanyProfile:
    company_id: str
    name: str
    tone: str
    call_goal: str
    holding_line: dict[str, str]
    escalation_label: dict[str, str]
    # "en", "ar", or anything else (e.g. "auto") for "same language as the customer".
    # Platform default is English (D-018); a company can still choose otherwise.
    card_language: str = "en"
    ai_answers_allowed: bool = True
    # The agent track as context (never as a trigger, R4) is a platform default that AGN sets in
    # the seed config, not a company setting (D-062): COMPANY_SETTINGS leaves it out.
    agent_context: bool = True
    backup_disabled: tuple[str, ...] = ()
    # Transitional alias for legacy callers until Wave 1/2 switches to dna (D-138).
    context: str = ""
    dna: str = ""
    dna_fields: dict[str, str] = field(default_factory=empty_dna)
    engine_config: dict[str, Any] = field(default_factory=default_engine_config)
    company_addendum: dict[str, str] = field(default_factory=dict)
    # D-165: hold shown card until the agent taps "Got it" (default) or after N seconds.
    card_release: str = "got_it"
    card_release_seconds: int = 30
    # D-166: rotating plain-language holding lines per language.
    holding_lines: dict[str, tuple[str, ...]] = field(default_factory=dict)
    extra: dict[str, Any] = field(default_factory=dict)

    @classmethod
    def load(cls, path: Path) -> CompanyProfile:
        raw = cast(dict[str, Any], yaml.safe_load(path.read_text(encoding="utf-8")))
        known = {f.name for f in dataclasses.fields(cls)}
        data = {k: v for k, v in raw.items() if k in known}
        data["backup_disabled"] = tuple(raw.get("backup_disabled") or ())
        if "dna_fields" in data:
            data["dna_fields"] = normalize_dna(data["dna_fields"])
        if "holding_lines" in data and isinstance(data["holding_lines"], Mapping):
            data["holding_lines"] = {
                str(lang): tuple(str(item).strip() for item in items if str(item).strip())
                for lang, items in data["holding_lines"].items()
                if isinstance(items, (list, tuple))
            }
        elif "holding_lines" not in data:
            loaded = load_holding_lines()
            hl = data.get("holding_line")
            if not isinstance(hl, Mapping) or not hl:
                data["holding_lines"] = loaded
            else:
                is_default = all(
                    str(val).strip() == _LEGACY_DEFAULT_HOLDING_LINE.get(str(lang))
                    or str(val).strip() in loaded.get(str(lang), ())
                    for lang, val in hl.items()
                )
                if is_default:
                    data["holding_lines"] = loaded
        data["extra"] = {k: v for k, v in raw.items() if k not in known}
        return cls(**data)

    def with_overrides(self, **changes: Any) -> CompanyProfile:
        return dataclasses.replace(self, **changes)

    def routing(self) -> CompanyRouting:
        return CompanyRouting(company_id=self.company_id, backup_disabled=set(self.backup_disabled))

    def language_for(self, customer_text: str) -> str:
        if self.card_language in ("en", "ar"):
            return self.card_language
        return "ar" if any("؀" <= ch <= "ۿ" for ch in customer_text) else "en"
