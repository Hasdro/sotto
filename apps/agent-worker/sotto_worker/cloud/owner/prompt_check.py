"""Prompt studio "Test" (R6, DD-2): a prompt version runs through the real call pipeline on the
recorded calls before it may be published.

Until the golden calls exist (P0.5) the recorded calls are the scripted demo calls and the models
are seeded fakes on a fake clock, so the numbers are SYNTHETIC: they prove the version renders on
every turn, keeps R4 (no card from the agent track) and the scripted card expectations, and they
estimate the latency effect of its length. Real-model numbers come from `pnpm replay:live`, which
spends money and is the owner's to start (D-060)."""

from __future__ import annotations

import random
import uuid
from collections.abc import AsyncIterator, Iterable
from dataclasses import dataclass, field
from typing import Any

from sotto_worker.adapters.factory import demo_fake_text
from sotto_worker.clock import Clock, FakeClock
from sotto_worker.contracts import LLMChunk, LLMRequest, ModelCapabilities, TranscriptEvent
from sotto_worker.pipeline.session import CallSession, Escalation
from sotto_worker.prompts import PromptRegistry, PromptVersion
from sotto_worker.prompts.registry import VARIABLE, PromptRenderError, render
from sotto_worker.protocol import CardMessage
from sotto_worker.router import ModelRouter, RoutingConfig, StageRoute
from sotto_worker.runtime import DEMO, build_demo_runtime
from sotto_worker.scenarios import load_all
from sotto_worker.telemetry import CardTimingRecord, summarise

R1_P95_MS = 1500
END_OF_TURN_MS = 350  # end-of-turn 250 + final STT 100 (ARCHITECTURE §4), as the replay
PRIMARY_P50_MS = 380
BACKUP_P50_MS = 420
SPREAD = 0.45
# Assumption for the length estimate: each 1,000 prompt tokens adds this much time to the first
# token (prefill). Shown with the result; real numbers come from the live replay.
PREFILL_MS_PER_1K_TOKENS = 40
LIVE_KEYS = ("suggest",)

# Variables populated dynamically by CallSession._request() in the live Python pipeline.
_SESSION_LIVE_VARIABLES = frozenset(
    {
        "company.name",
        "company.tone",
        "company.call_goal",
        "company.context",
        "company.dna",
        "company.override_prompt",
        "agent.tone",
        "tone.banned",
        "agent.style_memory",
        "call.game_plan",
        "call.context_brief",
        "call.vertical",
        "call.allowed_verdicts",
        "call.recent_cards",
        "call.state",
        "playbook.match",
        "transcript.last_60s",
        "turn.kind",
        "turn.text",
        "turn.regenerate",
        "card.language",
    }
)

# Full mock/allowlist catalog: every existing seed prompt variable + all Slice 4/5 variables.
MOCK_VARIABLES: dict[str, str] = {
    # Slice 4/5 live & context variables
    "company.dna": (
        "What we sell: Enterprise B2B SaaS platform.\n"
        "Target buyer & problems: Operations teams replacing manual workflows.\n"
        "Never promise: Never guarantee custom delivery timelines without sign-off."
    ),
    "company.override_prompt": "(none)",
    "agent.tone": "casual",
    "company.tone": "Direct, practical, zero corporate fluff.",
    "company.call_goal": "Qualify need and book the concrete next step.",
    "agent.style_memory": "- Keep replies crisp under 15 words.",
    "tone.banned": "Certainly, I understand, Great question, Thank you for sharing",
    "call.game_plan": "Open with discovery on current tooling, confirm timeline, propose pilot.",
    "call.context_brief": "Follow-up with operations lead; price-sensitive on annual tier.",
    "call.vertical": (
        "Vertical: Zoho\nAbout: Zoho CRM for growing sales teams.\n"
        "- Who buys: Head of sales\nHow to steer: Ask what CRM they use today."
    ),
    "turn.kind": "question",
    "card.language": "English",
    "call.allowed_verdicts": "SKIP, SAY, TIP, WARNING, NO_SAFE_ANSWER",
    "call.state": "- Goal: evaluate CRM integration\n- Objections: none yet",
    "playbook.match": (
        "Q: What is the onboarding timeline?\nA: Standard onboarding takes two weeks."
    ),
    "call.recent_cards": "(none yet)",
    "transcript.last_60s": (
        "Customer: Do you integrate with Zoho CRM?\nAgent: Yes, two-way sync is built in."
    ),
    "turn.text": "How long does onboarding take for a 20-seat team?",
    "turn.regenerate": "no",
    "company.context": "Enterprise B2B SaaS platform with two-week onboarding.",
    # Existing seed prompt variables across all stages
    "company.name": "Sample Co",
    "company.playbook": "Q: Pricing?\nA: Starts at 990 AED/month.",
    "call.state_previous": "(none yet)",
    "call.transcript": "Customer: How fast is setup?\nAgent: Two weeks.",
    "call.escalations": "(none)",
    "call.summary": "Customer wants 20 seats next month; concerned about onboarding speed.",
    "call.key_moment_quote": "Customer: We need this live before quarter end.",
    "call.score": "82",
    "call.packet": "Card 1 (thumbs_down): too_formal",
    "crm.brief": "Account: Sample Corp; Deal stage: Qualification.",
    "prep.notes": "Focus on security compliance and rollout timeline.",
    "prep.chat": "Agent: Any blockers before pilot?",
    "transcript.history": "Customer: Hi.\nAgent: Hi, how can I help?",
    "card.text": "Standard onboarding finishes in two weeks with guided setup.",
    "learning.current": "(none)",
    "learning.max_items": "10",
    "learning.instructions": "- Keep cards concise.",
    "memory.current": "(none)",
    "memory.max_rules": "12",
    "memory.max_words": "18",
    "memory.feedback": "too_formal: avoid stiff openers",
    "bootstrap.source": "website",
    "bootstrap.max_items": "10",
    "bootstrap.material": "Sample product overview and FAQ.",
    "suggestion.count": "4",
    "suggestion.days": "30",
    "digest.reader": "Manager",
    "digest.scope": "company",
    "digest.days": "7",
    "digest.calls": "24",
    "digest.not_helpful": "2",
    "digest.objections": "- price: 4",
    "digest.skills": "- discovery: 6.5",
    "digest.instructions": "- Keep cards under 15 words.",
    "digest.suggestions": "2",
    "digest.link": "https://cloud.example.com/coaching",
    "escalation.question": "Do you support custom SSO claims?",
    "escalation.transcript": "Customer: Do you support custom SAML claims?",
    "escalation.agent": "Alex Agent",
    "escalation.customer": "the customer",
    "escalation.crm_link": "(not connected)",
    "escalation.inbox_link": "https://cloud.example.com/inbox",
    "brief.meetings": "10:00 Discovery call with Sample Corp",
    "brief.pending_reviews": "1 call pending review",
    "brief.recent_tip_context": "Ask about decision timeline earlier.",
}

ALLOWED_PLATFORM_VARIABLES: frozenset[str] = frozenset(MOCK_VARIABLES.keys())


def allowed_variables_for(seed_variables: Iterable[str]) -> set[str]:
    """Return all permitted template variables (prompt-declared + platform mock catalog)."""
    return set(seed_variables) | ALLOWED_PLATFORM_VARIABLES


@dataclass
class _Tally:
    lines: int = 0
    met: int = 0
    agent_triggered: int = 0
    records: list[CardTimingRecord] = field(default_factory=list)


class _Jitter:
    """A seeded fake model: first token after a lognormal delay plus the prompt's prefill."""

    provider = "fake"

    def __init__(self, clock: Clock, rng: random.Random, p50_ms: int, prefill_ms: float) -> None:
        self.model = f"jitter-{p50_ms}"
        self.capabilities = ModelCapabilities(streaming=True)
        self._clock, self._rng, self._p50, self._prefill = clock, rng, p50_ms, prefill_ms

    async def warm(self) -> None:
        return None

    async def stream(self, req: LLMRequest) -> AsyncIterator[LLMChunk]:
        await self._clock.sleep(self._rng.lognormvariate(0, SPREAD) * self._p50 + self._prefill)
        for i, word in enumerate(demo_fake_text(req).split(" ")):
            if i:
                await self._clock.sleep(25)
            yield LLMChunk(text=word if i == 0 else f" {word}")


def _tokens(text: str) -> int:
    return max(1, len(text) // 4)


async def _run_live(key: str, body: str, variables: tuple[str, ...]) -> _Tally:
    tally = _Tally()
    prefill = _tokens(body) / 1000 * PREFILL_MS_PER_1K_TOKENS
    # Substitute Slice 4/5 allowlisted variables not yet emitted by CallSession._request().
    compat_body = VARIABLE.sub(
        lambda m: (
            m.group(0)
            if m.group(1) in _SESSION_LIVE_VARIABLES
            else MOCK_VARIABLES.get(m.group(1), m.group(0))
        ),
        body,
    )
    compat_vars = tuple(v for v in variables if v in _SESSION_LIVE_VARIABLES)
    for scenario in load_all(DEMO / "calls"):
        clock = FakeClock()
        rng = random.Random(f"prompt-test:{scenario.id}")  # noqa: S311 - latency simulation
        base = build_demo_runtime(clock, {}, force_fake=True)
        registry: PromptRegistry = base.prompts
        registry.add(
            PromptVersion(
                key=key,
                version=10**6,
                scope="platform",
                scope_id=None,
                stage="suggest",
                variables=compat_vars,
                body=compat_body,
            ),
            publish=True,
        )
        adapters = {
            "primary": _Jitter(clock, rng, PRIMARY_P50_MS, prefill),
            "backup": _Jitter(clock, rng, BACKUP_P50_MS, prefill),
        }
        config = RoutingConfig(
            stages={
                "suggest": StageRoute(provider="fake", model="primary", first_token_ms=700),
                "suggest_backup": StageRoute(provider="fake", model="backup", first_token_ms=700),
            }
        )

        def pick(route: StageRoute, a: dict[str, _Jitter] = adapters) -> _Jitter:
            return a[route.model]

        router = ModelRouter(config, pick, clock)
        cards: list[CardMessage] = []
        records: list[CardTimingRecord] = []

        async def on_card(card: CardMessage, sink: list[CardMessage] = cards) -> None:
            sink.append(card)

        async def on_escalation(_e: Escalation) -> None:
            return None

        session = CallSession(
            call_id=str(uuid.uuid5(uuid.NAMESPACE_URL, f"prompt-test:{scenario.id}")),
            company=base.company,
            router=router,
            prompts=registry,
            playbook=base.playbook,
            clock=clock,
            on_card=on_card,
            on_escalation=on_escalation,
            on_timing=records.append,
        )
        t = 0
        for line in scenario.lines:
            t += line.gap_ms + line.duration_ms
            await clock.advance(max(t + END_OF_TURN_MS - clock.now_ms(), 0))
            before = len([c for c in cards if c.seq == 0])
            await session.on_transcript(
                TranscriptEvent(
                    speaker=line.speaker,
                    text=line.text,
                    final=True,
                    start_ms=t - line.duration_ms,
                    end_ms=t,
                ),
                t0_ms=t,
            )
            await clock.advance(6000)
            t = clock.now_ms() - END_OF_TURN_MS
            new = [c for c in cards if c.seq == 0][before:]
            sources = {c.source for c in new}
            tally.lines += 1
            if line.speaker == "agent" and new:
                tally.agent_triggered += len(new)
            ok = (
                (line.expect == "no_card" and not new)
                or (line.expect == "playbook" and sources == {"playbook"})
                or (line.expect == "ai_or_holding" and bool(sources & {"ai", "backup", "holding"}))
                or line.expect == "any"
            )
            tally.met += int(ok)
        await session.close()
        tally.records += records
    return tally


async def check_prompt(
    key: str, body: str, variables: list[str], seed_prompt: dict[str, Any]
) -> dict[str, Any]:
    """The result shown in the studio and stored on the version (quality + latency)."""
    names = tuple(sorted(allowed_variables_for(seed_prompt["variables"])))
    sample = {name: MOCK_VARIABLES.get(name, f"[{name}]") for name in names}
    try:
        render(body, sample)
    except PromptRenderError as e:
        return {"passed": False, "synthetic": True, "detail": str(e), "quality": 0.0}
    result: dict[str, Any] = {
        "synthetic": True,
        "tokens": _tokens(body),
        "seed_tokens": _tokens(str(seed_prompt["body"])),
        "prefill_ms_per_1k_tokens": PREFILL_MS_PER_1K_TOKENS,
    }
    if key not in LIVE_KEYS:
        # After-call and drafting prompts are not on the live path: a render check is the test.
        result.update(
            {"passed": True, "quality": 1.0, "detail": "renders with every variable; not live"}
        )
        return result
    draft = await _run_live(key, body, names)
    baseline = await _run_live(key, str(seed_prompt["body"]), names)
    summary = summarise(draft.records)
    quality = draft.met / max(draft.lines, 1)
    floor = baseline.met / max(baseline.lines, 1)
    passed = draft.agent_triggered == 0 and summary.p95_ms <= R1_P95_MS and quality >= floor
    result.update(
        {
            "passed": passed,
            "quality": round(quality, 3),
            "baseline_quality": round(floor, 3),
            "agent_triggered": draft.agent_triggered,
            "cards": len(draft.records),
            "p50_ms": summary.p50_ms,
            "p95_ms": summary.p95_ms,
            "detail": (
                f"{draft.met} of {draft.lines} scripted turns as expected; p95 {summary.p95_ms} ms"
                + ("" if passed else " — fails (R1, R4 or below the seed version)")
            ),
        }
    )
    return result
