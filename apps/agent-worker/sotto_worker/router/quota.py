"""Per-provider RPM + TPM Quota Governor with rolling 60 s window and priority shedding."""

from __future__ import annotations

from collections import deque
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Literal

from sotto_worker.clock import Clock
from sotto_worker.contracts import LLMRequest, Stage
from sotto_worker.router.config import StageRoute

PriorityClass = Literal["P0_LIVE", "P1_SAFETY", "P2_BACKGROUND"]
ProviderKey = tuple[str, str | None, str | None]

WINDOW_MS = 60_000
DEFAULT_429_COOLDOWN_MS = 15_000
DEFAULT_RPM = 30
DEFAULT_TPM = 30_000
DEFAULT_SHED_RATIO = 0.75

_LIVE_STAGES: frozenset[str] = frozenset({"suggest", "suggest_backup", "trigger", "coach_llm"})


class QuotaShedError(RuntimeError):
    """Raised when a non-live stage is shed or cooled down by the quota governor."""


@dataclass(frozen=True)
class QuotaLimits:
    rpm: int = DEFAULT_RPM
    tpm: int = DEFAULT_TPM
    background_shed_ratio: float = DEFAULT_SHED_RATIO


@dataclass(frozen=True)
class QuotaDecision:
    allowed: bool
    reason: str | None = None
    cooldown: bool = False


def provider_key_for(route: StageRoute) -> ProviderKey:
    """Identity key for rate-limit accounting: `(provider, api_key_env, base_url)`."""
    return (route.provider, route.api_key_env, route.base_url)


def default_priority_for_stage(stage: Stage) -> PriorityClass:
    return "P0_LIVE" if stage in _LIVE_STAGES else "P2_BACKGROUND"


def estimate_request_tokens(req: LLMRequest, *, max_tokens: int | None = None) -> int:
    """Rough input+output token estimate used before completion usage arrives."""
    chars = len(req.system) + sum(len(m.content) for m in req.messages)
    out_budget = req.max_tokens if max_tokens is None else max_tokens
    return max(1, chars // 4 + max(0, out_budget))


def is_rate_limit_error(err: BaseException) -> bool:
    return getattr(err, "status_code", None) == 429


def extract_retry_after_ms(err: BaseException) -> int | None:
    direct = getattr(err, "retry_after_ms", None)
    if isinstance(direct, int | float) and direct > 0:
        return int(direct)
    resp: Any = getattr(err, "response", None)
    headers: Mapping[str, str] | None = getattr(resp, "headers", None)
    if not headers:
        return None
    raw = headers.get("retry-after") or headers.get("Retry-After")
    if raw is None:
        return None
    try:
        seconds = float(str(raw).strip())
    except ValueError:
        return None
    return max(1000, int(seconds * 1000)) if seconds > 0 else None


@dataclass
class _WindowEntry:
    at_ms: int
    tokens: int
    reconciled: bool = False


class QuotaGovernor:
    """Rolling 60-second RPM/TPM + HTTP 429 cooldown governor per provider key."""

    def __init__(
        self,
        clock: Clock,
        *,
        default_limits: QuotaLimits | None = None,
        limits_by_key: Mapping[ProviderKey, QuotaLimits] | None = None,
    ) -> None:
        self._clock = clock
        self._default_limits = default_limits or QuotaLimits()
        self._limits_by_key = dict(limits_by_key or {})
        self._events: dict[ProviderKey, deque[_WindowEntry]] = {}
        self._cooldown_until: dict[ProviderKey, int] = {}

    def limits_for(self, key: ProviderKey) -> QuotaLimits:
        return self._limits_by_key.get(key, self._default_limits)

    def _prune(self, key: ProviderKey, now_ms: int) -> deque[_WindowEntry]:
        q = self._events.setdefault(key, deque())
        cutoff = now_ms - WINDOW_MS
        while q and q[0].at_ms <= cutoff:
            q.popleft()
        return q

    def current_usage(self, key: ProviderKey) -> tuple[int, int]:
        q = self._prune(key, self._clock.now_ms())
        return len(q), sum(e.tokens for e in q)

    def in_cooldown(self, key: ProviderKey) -> bool:
        return self._clock.now_ms() < self._cooldown_until.get(key, -1)

    def allow(
        self,
        key: ProviderKey,
        *,
        priority: PriorityClass,
        est_tokens: int = 0,
    ) -> QuotaDecision:
        now = self._clock.now_ms()
        if now < self._cooldown_until.get(key, -1):
            return QuotaDecision(allowed=False, reason="http_429_cooldown", cooldown=True)
        if priority == "P0_LIVE":
            return QuotaDecision(allowed=True)
        limits = self.limits_for(key)
        q = self._prune(key, now)
        rpm_used = len(q)
        tpm_used = sum(e.tokens for e in q)
        if priority == "P1_SAFETY":
            if rpm_used >= limits.rpm or tpm_used >= limits.tpm:
                return QuotaDecision(allowed=False, reason="safety_hard_limit")
            return QuotaDecision(allowed=True)
        shed_rpm = limits.rpm * limits.background_shed_ratio
        shed_tpm = limits.tpm * limits.background_shed_ratio
        if rpm_used >= shed_rpm or (tpm_used + est_tokens) > shed_tpm or tpm_used >= shed_tpm:
            return QuotaDecision(allowed=False, reason="background_shed_threshold")
        return QuotaDecision(allowed=True)

    def record_request(self, key: ProviderKey, *, est_tokens: int) -> _WindowEntry:
        now = self._clock.now_ms()
        q = self._prune(key, now)
        entry = _WindowEntry(at_ms=now, tokens=max(0, est_tokens))
        q.append(entry)
        return entry

    def record_actual_usage(
        self,
        key: ProviderKey,
        *,
        estimated_tokens: int,
        actual_tokens: int,
        entry: _WindowEntry | None = None,
    ) -> None:
        now = self._clock.now_ms()
        q = self._prune(key, now)
        if entry is not None:
            if not entry.reconciled:
                entry.tokens = max(0, actual_tokens)
                entry.reconciled = True
            return
        delta = actual_tokens - estimated_tokens
        if q and delta != 0:
            q[-1].tokens = max(0, q[-1].tokens + delta)
        elif not q and actual_tokens > 0:
            q.append(_WindowEntry(at_ms=now, tokens=actual_tokens, reconciled=True))

    def record_429(self, key: ProviderKey, *, retry_after_ms: int | None = None) -> None:
        now = self._clock.now_ms()
        wait = retry_after_ms if retry_after_ms and retry_after_ms > 0 else DEFAULT_429_COOLDOWN_MS
        self._cooldown_until[key] = max(self._cooldown_until.get(key, -1), now + wait)
