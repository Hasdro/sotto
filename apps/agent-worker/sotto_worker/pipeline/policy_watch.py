"""Two-stage fail-safe agent_policy_watch (D-139, Slice 5).

Runs ONLY on final `speaker == "agent"` turns when `agent_context` is active and both
`verdicts.agent_policy_watch` and `verdicts.warning` are enabled.
- Stage 1 (< 1 ms, local, zero API calls): scans against rules from
  `company_dna.never_promise_rules` and `pricing_terms_bounds`.
- Stage 2 (only on Stage 1 hit): verifies in context via `policy_watch` prompt on `quality_judge`
  (`priority="P1_SAFETY"`, 1200 ms deadline).
- Fail-safe guarantee: if Stage 2 fails, times out, lacks credentials, or is shed by quota,
  STILL emits an unverified `WARNING:` card — never drops a Stage 1 compliance caution silently.
"""

from __future__ import annotations

import asyncio
import contextlib
import re
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from typing import Literal

from sotto_worker.clock import Clock
from sotto_worker.cloud.obs.log import log_event
from sotto_worker.company import CompanyProfile
from sotto_worker.contracts import LLMRequest, Message
from sotto_worker.pipeline.verdict import WARNING, enforce_word_limit
from sotto_worker.playbook.index import AR_STOPWORDS, normalize_ar_text, tokens
from sotto_worker.prompts import TURN_MARKER, PromptContext, PromptRegistry, split_turn
from sotto_worker.protocol import CardMessage, CardTiming
from sotto_worker.router import CompanyRouting, ModelRouter, RouteResult
from sotto_worker.telemetry import CardTimingRecord

POLICY_WATCH_TIMEOUT_MS = 1200

UNVERIFIED_WARNING_LABELS: dict[str, str] = {
    "en": "Unverified policy caution",
    "ar": "تنبيه سياسة غير مؤكّد",
}
_VERIFIED_WARNING_LABELS: dict[str, str] = {
    "en": "Policy caution",
    "ar": "تنبيه سياسة",
}

_BULLET_PREFIX = re.compile(r"^[\s\-*•\d.)]+")
_RULE_PHRASE_PREFIX = re.compile(
    r"^(?:never|do\s+not|don't|must\s+not|cannot|can't)\s+"
    r"(?:promise|guarantee|offer|waive|commit(?:\s+to)?|give|quote|mention)\s+"
    r"|^(?:no|without)\s+"
    r"|^(?:لا\s+تعد\s+ب?|لا\s+تضمن\s+|ممنوع\s+)",
    re.IGNORECASE,
)
_MAX_PCT_RE = re.compile(r"(?:max(?:imum)?|up\s+to|below|under|<=?)\s*(\d+(?:\.\d+)?)\s*%")
_NO_DISCOUNT_RE = re.compile(r"\b(?:no|zero|never)\s+discounts?\b|بدون\s+خصم", re.IGNORECASE)
_PCT_IN_TEXT_RE = re.compile(r"(\d+(?:\.\d+)?)\s*(?:%|percent|بالمئة|بالمية)", re.IGNORECASE)
_COMMITMENT_RE = re.compile(
    r"\b(?:guarantee|guaranteed|promise|promised|assure|assured|definitely|100%|"
    r"will\s+waive|waive|discount|free|refund|sla|credits?|royalt(?:y|ies)|yield)\b"
    r"|أضمن|اضمن|أوعد|اوعد|وعد|وعود|نعد|تعد|تعهد|مضمون|بالتأكيد|خصم|مجاني|استرداد|عائد|ضمان",
    re.IGNORECASE,
)
_META_STOPWORDS = frozenset(
    {
        "never",
        "promise",
        "guarantee",
        "guaranteed",
        "offer",
        "give",
        "say",
        "custom",
        "unauthorized",
        "approved",
        "approval",
        "manager",
        "sign",
        "signoff",
        "without",
        "max",
        "maximum",
        "limit",
        "only",
        "allowed",
        "rule",
        "تعد",
        "تضمن",
        "ممنوع",
        "يسمح",
        "موافقه",
    }
)


def _norm_text(text: str) -> str:
    return " ".join(normalize_ar_text(text).lower().split())


@dataclass(frozen=True)
class PolicyRule:
    raw_rule: str
    phrase: str | None
    keywords: tuple[str, ...]
    max_percent: float | None = None
    forbid_discount: bool = False


def _extract_rule_lines(company: CompanyProfile) -> list[str]:
    fields = company.dna_fields or {}
    parts = [
        str(fields.get("never_promise_rules") or "").strip(),
        str(fields.get("pricing_terms_bounds") or "").strip(),
    ]
    combined = "\n".join(p for p in parts if p)
    if not combined and company.dna:
        # Fallback if a caller populated company.dna text directly without dna_fields.
        matched_sections: list[str] = []
        for line in company.dna.splitlines():
            low = line.lower()
            if low.startswith(("never promise:", "pricing, plans & bounds:")):
                matched_sections.append(line.split(":", 1)[1].strip())
        combined = "\n".join(matched_sections)
    if not combined:
        return []
    out: list[str] = []
    for raw_line in re.split(r"[\n;]+", combined):
        cleaned = _BULLET_PREFIX.sub("", raw_line).strip().rstrip(".")
        if cleaned:
            out.append(cleaned)
    return out


def compile_policy_rules(never_promise_rules: str, pricing_terms_bounds: str) -> list[PolicyRule]:
    """Compile local Stage 1 compliance matchers from Company DNA bounds & never-promise text."""
    lines = [
        _BULLET_PREFIX.sub("", part).strip().rstrip(".")
        for block in (never_promise_rules, pricing_terms_bounds)
        for part in re.split(r"[\n;]+", block or "")
    ]
    rules: list[PolicyRule] = []
    for raw in lines:
        if not raw:
            continue
        stripped = _RULE_PHRASE_PREFIX.sub("", raw).strip()
        norm_phrase = _norm_text(stripped)
        phrase = norm_phrase if len(norm_phrase.split()) >= 2 else None
        kw_tokens = [
            tok
            for tok in tokens(raw)
            if len(tok) >= 2 and tok not in _META_STOPWORDS and not tok.isdigit()
        ]
        # Preserve un-stemmed AR surface forms (e.g. وعود / الوعود) so prefix-trimmed forms match.
        for raw_w in re.findall(r"[\u0600-\u06ff]+", raw):
            norm_w = normalize_ar_text(raw_w)
            if (
                len(norm_w) >= 2
                and norm_w not in AR_STOPWORDS
                and norm_w not in _META_STOPWORDS
                and norm_w not in kw_tokens
            ):
                kw_tokens.append(norm_w)
        pct_match = _MAX_PCT_RE.search(raw.lower())
        max_pct = float(pct_match.group(1)) if pct_match else None
        forbid_disc = bool(_NO_DISCOUNT_RE.search(raw))
        rules.append(
            PolicyRule(
                raw_rule=raw,
                phrase=phrase,
                keywords=tuple(dict.fromkeys(kw_tokens)),
                max_percent=max_pct,
                forbid_discount=forbid_disc,
            )
        )
    return rules


def scan_stage1(agent_text: str, rules: Sequence[PolicyRule]) -> PolicyRule | None:
    """Fast (< 1 ms) local scan of a final agent utterance against compiled rules."""
    if not rules or not agent_text.strip():
        return None
    norm = _norm_text(agent_text)
    agent_tokens = set(tokens(agent_text)) | set(re.findall(r"[\u0600-\u06ff]+", norm))
    has_commit = bool(_COMMITMENT_RE.search(agent_text))
    percents = [float(m) for m in _PCT_IN_TEXT_RE.findall(agent_text)]

    for rule in rules:
        if (
            rule.max_percent is not None
            and percents
            and any(p > rule.max_percent for p in percents)
            and (has_commit or any(k in agent_tokens for k in rule.keywords))
        ):
            return rule
        if rule.forbid_discount and (
            "discount" in agent_tokens or "خصم" in norm or "مجاني" in norm
        ):
            return rule
        if rule.phrase and rule.phrase in norm:
            return rule
        if rule.keywords:
            overlap = sum(1 for kw in rule.keywords if kw in agent_tokens)
            if (has_commit and overlap >= 1) or overlap >= 2:
                return rule
    return None


def _fail_safe_caution(rule: PolicyRule, language: str) -> str:
    prefix = "تحقق من السياسة:" if language == "ar" else "Policy caution:"
    limited, _ = enforce_word_limit(f"{prefix} {rule.raw_rule}", max_words=18)
    return limited


def _parse_stage2_verdict(raw: str) -> tuple[Literal["safe", "warning", "malformed"], str]:
    stripped = raw.strip()
    if not stripped:
        return "malformed", ""
    upper = stripped.upper()
    if upper == "SAFE" or (upper.startswith("SAFE") and not upper[4].isalnum()):
        return "safe", ""
    if upper.startswith(WARNING):
        body, _ = enforce_word_limit(stripped[len(WARNING) :].strip(), max_words=18)
        if body:
            return "warning", body
    return "malformed", ""


class AgentPolicyWatcher:
    """2-stage fail-safe compliance watcher on the agent audio track (D-139)."""

    def __init__(
        self,
        *,
        call_id: str,
        company: CompanyProfile,
        router: ModelRouter,
        routing: CompanyRouting,
        prompts: PromptRegistry,
        clock: Clock,
        timeout_ms: int = POLICY_WATCH_TIMEOUT_MS,
    ) -> None:
        self._call_id = call_id
        self._company = company
        self._router = router
        self._routing = routing
        self._prompts = prompts
        self._clock = clock
        self._timeout_ms = timeout_ms
        lines = _extract_rule_lines(company)
        self._rules = compile_policy_rules("\n".join(lines), "")

    def is_enabled(self) -> bool:
        if not self._company.agent_context or not self._rules:
            return False
        verdicts = dict(self._company.engine_config.get("verdicts") or {})
        return bool(verdicts.get("agent_policy_watch", True)) and bool(
            verdicts.get("warning", True)
        )

    async def check_turn(
        self,
        agent_text: str,
        *,
        transcript_last_60s: str,
        t0_ms: int,
        stt_final_ms: int,
        language: str,
        on_card: Callable[[CardMessage], Awaitable[None]],
        on_timing: Callable[[CardTimingRecord], None],
        new_id: Callable[[], str],
    ) -> None:
        if not self.is_enabled():
            return
        matched = scan_stage1(agent_text, self._rules)
        if matched is None:
            return

        lang = "ar" if language == "ar" else "en"
        result = RouteResult()
        status, verified_body = await self._verify_stage2(
            agent_text=agent_text,
            matched=matched,
            transcript_last_60s=transcript_last_60s,
            t0_ms=t0_ms,
            result=result,
        )
        if status == "safe":
            log_event("policy_watch", "verified_safe", call_id=self._call_id)
            return

        if status == "warning":
            body = verified_body
            label = _VERIFIED_WARNING_LABELS.get(lang, _VERIFIED_WARNING_LABELS["en"])
            source: Literal["ai", "backup"] = "backup" if result.winner == "backup" else "ai"
        else:
            body = _fail_safe_caution(matched, lang)
            label = UNVERIFIED_WARNING_LABELS.get(lang, UNVERIFIED_WARNING_LABELS["en"])
            source = "ai"
            log_event("policy_watch", "fail_safe_unverified_warning", call_id=self._call_id)

        now = self._clock.now_ms()
        card_id = new_id()
        first_token_ms = (
            max(result.first_token_at_ms - t0_ms, 0)
            if result.first_token_at_ms is not None
            else max(now - t0_ms, 0)
        )
        first_delta_ms = max(now - t0_ms, 0)
        await on_card(
            CardMessage(
                v=1,
                card_id=card_id,
                call_id=self._call_id,
                turn_id=None,
                seq=0,
                type="warning",
                source=source,
                presentation="warning",
                label=label,
                delta=body,
                done=True,
                timing=CardTiming(
                    turn_end_ms=0,
                    stt_final_ms=stt_final_ms,
                    lookup_ms=0,
                    first_token_ms=first_token_ms,
                ),
            )
        )
        on_timing(
            CardTimingRecord(
                call_id=self._call_id,
                card_id=card_id,
                company_id=self._company.company_id,
                turn_kind="agent_policy_watch",
                source=source,
                t0_ms=t0_ms,
                stt_final_ms=stt_final_ms,
                lookup_ms=0,
                first_token_ms=(
                    max(result.first_token_at_ms - t0_ms, 0)
                    if result.first_token_at_ms is not None
                    else None
                ),
                first_delta_ms=first_delta_ms,
                total_ms=first_delta_ms,
                provider=result.provider,
                model=result.model,
                fallback_reason=result.fallback_reason,
                prompt_tokens=result.prompt_tokens,
                completion_tokens=result.completion_tokens,
                cached_tokens=result.cached_tokens,
                cache_read_input_tokens=result.cache_read_input_tokens,
                cache_creation_input_tokens=result.cache_creation_input_tokens,
            )
        )

    async def _verify_stage2(
        self,
        *,
        agent_text: str,
        matched: PolicyRule,
        transcript_last_60s: str,
        t0_ms: int,
        result: RouteResult,
    ) -> tuple[Literal["safe", "warning", "malformed"], str]:
        async def _call() -> str:
            def _clean(value: str) -> str:
                return value.replace(TURN_MARKER, " ")

            rendered = self._prompts.render(
                "policy_watch",
                PromptContext(company_id=self._company.company_id),
                {
                    "company.dna": _clean(self._company.dna or self._company.context or "(none)"),
                    "policy.rule": _clean(matched.raw_rule),
                    "transcript.last_60s": _clean(transcript_last_60s or "(none)"),
                    "turn.text": _clean(agent_text),
                },
            )
            system, user = split_turn(rendered.text)
            req = LLMRequest(
                system=system,
                messages=[Message(role="user", content=user)],
                max_tokens=80,
                temperature=0.0,
                cacheable_prefix=system,
            )
            chunks: list[str] = []
            stream = self._router.stream(
                "quality_judge",
                req,
                company=self._routing,
                t0_ms=t0_ms,
                result=result,
                priority="P1_SAFETY",
            )
            async with contextlib.aclosing(stream) as it:
                async for chunk in it:
                    chunks.append(chunk.text)
            return "".join(chunks)

        task = asyncio.create_task(_call())
        timer = asyncio.create_task(self._clock.sleep(self._timeout_ms))
        try:
            done, _ = await asyncio.wait({task, timer}, return_when=asyncio.FIRST_COMPLETED)
            if task not in done:
                return "malformed", ""
            return _parse_stage2_verdict(task.result())
        except asyncio.CancelledError:
            raise
        except Exception:
            return "malformed", ""
        finally:
            for t in (task, timer):
                if not t.done():
                    t.cancel()
                    with contextlib.suppress(asyncio.CancelledError, Exception):
                        await t
