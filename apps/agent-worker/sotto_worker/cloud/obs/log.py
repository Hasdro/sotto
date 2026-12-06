"""Structured metadata-only event logging with strict PII and secret redaction (S2, L3, L5).

Contract (§3.4):
    def log_event(stage: str, event: str, *, call_id: str | None = None,
                  level: Literal["info", "warn", "error"] = "info",
                  duration_ms: int | None = None, **meta: str | int | bool) -> None
"""

from __future__ import annotations

import contextlib
import json
import logging
import re
import time
from collections import deque
from collections.abc import Callable
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Literal

logger = logging.getLogger("sotto.obs")

Level = Literal["info", "warn", "error"]
MetaValue = str | int | bool

SPEC_PATH = Path(__file__).resolve().parents[1] / "redaction.json"
_SPEC: dict[str, Any] = json.loads(SPEC_PATH.read_text(encoding="utf-8"))

# Keys that must never be logged (transcripts, customer PII, credentials, raw model text).
_BLOCKED_KEYS: frozenset[str] = frozenset(_SPEC["blocked_keys"])
_BLOCKED_SUBSTRINGS: tuple[str, ...] = tuple(_SPEC["blocked_substrings"])


def _compile(name: str) -> re.Pattern[str]:
    pat = _SPEC["patterns"][name]
    return re.compile(pat["source"], re.IGNORECASE if "i" in pat["flags"] else 0)


def _template(replacement: str) -> str:
    """Spec replacements use JS `$1`; Python needs `\\g<1>` (spec tokens contain no backslash)."""
    return re.sub(r"\$(\d)", r"\\g<\1>", replacement)


_PATTERNS: dict[str, re.Pattern[str]] = {name: _compile(name) for name in _SPEC["patterns"]}


def apply_profile(value: str, profile: str) -> str:
    """Run the canonical redaction patterns of one spec profile (`log` or `pii`) over `value`."""
    prof = _SPEC["profiles"][profile]
    for name in prof["order"]:
        token = prof["replacements"].get(name, _SPEC["patterns"][name]["replacement"])
        value = _PATTERNS[name].sub(_template(token), value)
    return value


_MAX_STRING_LEN = 256
_MAX_BUFFER = 500


@dataclass(frozen=True)
class ObsEvent:
    ts_ms: int
    stage: str
    event: str
    level: Level
    call_id: str | None
    duration_ms: int | None
    meta: dict[str, MetaValue]


_buffer: deque[ObsEvent] = deque(maxlen=_MAX_BUFFER)
_sinks: list[Callable[[ObsEvent], None]] = []


def is_blocked_key(key: str) -> bool:
    """True when `key` may carry transcripts, PII, or credentials."""
    low = key.lower().strip()
    if low in _BLOCKED_KEYS:
        return True
    return any(sub in low for sub in _BLOCKED_SUBSTRINGS)


_is_blocked_key = is_blocked_key


def redact_text(value: str) -> str:
    """Scrub emails, phone numbers, URL tokens, and API keys/tokens from a metadata string."""
    cleaned = apply_profile(value, "log")
    if len(cleaned) > _MAX_STRING_LEN:
        cleaned = cleaned[:_MAX_STRING_LEN] + "…"
    return cleaned


def redact_meta(meta: dict[str, MetaValue]) -> dict[str, MetaValue]:
    """Return a metadata-only copy with sensitive keys dropped and string values scrubbed."""
    out: dict[str, MetaValue] = {}
    for k, v in meta.items():
        if _is_blocked_key(k):
            continue
        if isinstance(v, bool | int):
            out[k] = v
        elif isinstance(v, str):
            out[k] = redact_text(v)
    return out


def register_sink(sink: Callable[[ObsEvent], None]) -> Callable[[], None]:
    """Attach a listener invoked on every logged event; returns an unsubscribe callback."""
    _sinks.append(sink)

    def _remove() -> None:
        if sink in _sinks:
            _sinks.remove(sink)

    return _remove


def recent_events(limit: int = 100) -> list[ObsEvent]:
    """Return up to `limit` most recent buffered events."""
    if limit <= 0:
        return []
    return list(_buffer)[-limit:]


def events_for_call(call_id: str) -> list[ObsEvent]:
    """Return all buffered events matching `call_id`."""
    return [ev for ev in _buffer if ev.call_id == call_id]


def clear_events() -> None:
    """Clear the in-memory event buffer (used in tests)."""
    _buffer.clear()


def log_event(
    stage: str,
    event: str,
    *,
    call_id: str | None = None,
    level: Level = "info",
    duration_ms: int | None = None,
    **meta: MetaValue,
) -> None:
    """Emit a structured, metadata-only observability event."""
    safe_meta = redact_meta(meta)
    entry = ObsEvent(
        ts_ms=int(time.time() * 1000),
        stage=redact_text(stage),
        event=redact_text(event),
        level=level,
        call_id=redact_text(call_id) if call_id is not None else None,
        duration_ms=duration_ms,
        meta=safe_meta,
    )
    _buffer.append(entry)
    payload = json.dumps(asdict(entry), separators=(",", ":"), sort_keys=True)
    if level == "error":
        logger.error(payload)
    elif level == "warn":
        logger.warning(payload)
    else:
        logger.info(payload)
    for sink in list(_sinks):
        with contextlib.suppress(Exception):
            sink(entry)
