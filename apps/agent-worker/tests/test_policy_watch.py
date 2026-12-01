"""Tests for 2-stage fail-safe agent_policy_watch (D-139)."""

from __future__ import annotations

import pytest

from sotto_worker.adapters.llm.fake import FakeLLM, FakeLLMError
from sotto_worker.clock import FakeClock
from sotto_worker.company import CompanyProfile, default_engine_config, empty_dna
from sotto_worker.contracts import LLMAdapter, TranscriptEvent
from sotto_worker.pipeline.policy_watch import compile_policy_rules, scan_stage1
from sotto_worker.pipeline.session import CallSession, Escalation
from sotto_worker.playbook import PlaybookIndex
from sotto_worker.prompts import PromptRegistry
from sotto_worker.protocol import CardMessage
from sotto_worker.router import ModelRouter, RoutingConfig, StageRoute
from sotto_worker.telemetry import CardTimingRecord
from tests.conftest import REPO_ROOT

CALL_ID = "0b8f3c1e-7a2d-4e6f-8c9b-1d2e3f4a5b6c"


def _make_session(
    *,
    judge_llm: FakeLLM | None,
    dna_fields: dict[str, str] | None = None,
    verdicts_override: dict[str, bool] | None = None,
    agent_context: bool = True,
    clock: FakeClock | None = None,
) -> tuple[FakeClock, CallSession, list[CardMessage], list[CardTimingRecord]]:
    clock = clock or FakeClock()
    adapters: dict[str, LLMAdapter] = {}
    stages: dict[str, StageRoute] = {
        "suggest": StageRoute(provider="fake", model="suggest", first_token_ms=700),
    }
    adapters["suggest"] = FakeLLM(clock=clock, model="suggest", text="SKIP", first_token_ms=50)
    if judge_llm is not None:
        stages["quality_judge"] = StageRoute(provider="fake", model="judge")
        adapters["judge"] = judge_llm

    router = ModelRouter(RoutingConfig(stages=stages), lambda r: adapters[r.model], clock)
    cfg = default_engine_config()
    if verdicts_override:
        cfg["verdicts"] = {**cfg["verdicts"], **verdicts_override}
    fields = {**empty_dna(), **(dna_fields or {})}
    dna_str = "\n".join(f"{k}: {v}" for k, v in fields.items() if v)
    company = CompanyProfile.load(REPO_ROOT / "seed" / "demo" / "company.yaml").with_overrides(
        agent_context=agent_context,
        dna=dna_str,
        dna_fields=fields,
        engine_config=cfg,
    )
    cards: list[CardMessage] = []
    timings: list[CardTimingRecord] = []

    async def on_card(c: CardMessage) -> None:
        cards.append(c)

    async def on_esc(_e: Escalation) -> None:
        return None

    session = CallSession(
        call_id=CALL_ID,
        company=company,
        router=router,
        prompts=PromptRegistry.from_seed(REPO_ROOT / "seed" / "prompts"),
        playbook=PlaybookIndex([]),
        clock=clock,
        on_card=on_card,
        on_escalation=on_esc,
        on_timing=timings.append,
    )
    return clock, session, cards, timings


def test_stage1_scanner_fast_matches_and_skips_unrelated_turns() -> None:
    rules = compile_policy_rules(
        "Never promise guaranteed rental yield.\nNever promise custom delivery dates.",
        "Max 10% discount without manager sign-off.",
    )
    assert scan_stage1("How many seats does your team need?", rules) is None
    hit_roi = scan_stage1("We guarantee an 8% rental yield on every unit.", rules)
    assert hit_roi is not None
    assert "rental yield" in hit_roi.raw_rule.lower()
    hit_disc = scan_stage1("I can offer a 20% discount if you sign today.", rules)
    assert hit_disc is not None
    assert "10%" in hit_disc.raw_rule
    # Arabic rule scanning
    ar_rules = compile_policy_rules("لا تعد بخصم إضافي أو تسليم فوري.", "")
    assert scan_stage1("أضمن لك خصم إضافي اليوم.", ar_rules) is not None


async def test_policy_watch_stage2_safe_suppresses_and_warning_emits_card() -> None:
    clock = FakeClock()
    judge = FakeLLM(clock=clock, model="judge", text="SAFE", first_token_ms=40)
    _, session, cards, _ = _make_session(
        judge_llm=judge,
        dna_fields={"never_promise_rules": "Never promise guaranteed rental yield."},
        clock=clock,
    )

    # Unrelated turn -> Stage 1 skips with zero Stage-2 LLM calls.
    await session.on_transcript(
        TranscriptEvent("agent", "Are you looking to live there?", True, 0, 500), t0_ms=500
    )
    await clock.advance(2000)
    assert judge.requests == []
    assert cards == []

    # Stage 1 hit + Stage 2 returns SAFE -> no warning emitted.
    await session.on_transcript(
        TranscriptEvent(
            "agent",
            "I cannot promise any guaranteed rental yield, only comparables.",
            True,
            600,
            1200,
        ),
        t0_ms=1200,
    )
    await clock.advance(2000)
    assert len(judge.requests) == 1
    assert cards == []

    # Stage 1 hit + Stage 2 returns WARNING: -> warning card emitted.
    judge._text = "WARNING: Do not promise guaranteed rental yield."
    ret = await session.on_transcript(
        TranscriptEvent("agent", "We guarantee a rental yield of 10%.", True, 1300, 2000),
        t0_ms=2000,
    )
    assert ret is None  # R4: agent track returns no normal trigger turn_id
    await clock.advance(2000)
    assert len(cards) == 1
    assert cards[0].type == "warning"
    assert cards[0].presentation == "warning"
    assert "guaranteed rental yield" in cards[0].delta.lower()


@pytest.mark.parametrize("mode", ["error", "timeout", "missing_stage", "shed"])
async def test_policy_watch_fail_safe_emits_unverified_warning_when_stage2_fails(mode: str) -> None:
    clock = FakeClock()
    if mode == "error":
        judge: FakeLLM | None = FakeLLM(
            clock=clock, model="judge", error=FakeLLMError("down"), first_token_ms=20
        )
    elif mode == "timeout":
        judge = FakeLLM(clock=clock, model="judge", hang=True)
    elif mode == "shed":
        judge = FakeLLM(clock=clock, model="judge", text="SAFE", first_token_ms=20)
    else:
        judge = None

    _, session, cards, timings = _make_session(
        judge_llm=judge,
        dna_fields={"never_promise_rules": "Never promise custom SLA credits."},
        clock=clock,
    )
    if mode == "shed":
        # Open 429 cooldown on quality_judge provider so P1_SAFETY is quota-shed -> fail-safe!
        session._router.quota.record_429(("fake", None, None), retry_after_ms=30_000)

    await session.on_transcript(
        TranscriptEvent(
            "agent", "We guarantee custom SLA credits if downtime happens.", True, 0, 900
        ),
        t0_ms=900,
    )
    await clock.advance(2500)
    assert len(cards) == 1
    assert cards[0].type == "warning"
    assert cards[0].presentation == "warning"
    assert cards[0].label is not None
    assert cards[0].label.root == "Unverified policy caution"
    assert cards[0].delta.strip() != ""
    assert len(timings) == 1


async def test_policy_watch_respects_toggles() -> None:
    for override, ag_ctx in (
        ({"agent_policy_watch": False}, True),
        ({"warning": False}, True),
        ({}, False),
    ):
        clock = FakeClock()
        judge = FakeLLM(clock=clock, model="judge", text="WARNING: Never.", first_token_ms=20)
        _, session, cards, _ = _make_session(
            judge_llm=judge,
            dna_fields={"never_promise_rules": "Never promise custom SLA credits."},
            verdicts_override=override,
            agent_context=ag_ctx,
            clock=clock,
        )
        await session.on_transcript(
            TranscriptEvent("agent", "We guarantee custom SLA credits.", True, 0, 500),
            t0_ms=500,
        )
        await clock.advance(2000)
        assert cards == []
        assert judge.requests == []


async def test_policy_watch_dna_fallback_empty_turn_and_malformed_stage2() -> None:
    from sotto_worker.pipeline.policy_watch import AgentPolicyWatcher

    clock = FakeClock()
    # Stage 2 returns WARNING: with empty body -> failsafe unverified caution in Arabic.
    judge = FakeLLM(clock=clock, model="judge", text="WARNING: ", first_token_ms=20)
    _, session, cards, _ = _make_session(judge_llm=judge, dna_fields={}, clock=clock)
    session.company = session.company.with_overrides(
        card_language="ar",
        dna="Never promise: خصم خاص أو عائد مضمون.",
        dna_fields={},
    )
    watcher = AgentPolicyWatcher(
        call_id=CALL_ID,
        company=session.company,
        router=session._router,
        routing=session._routing,
        prompts=session._prompts,
        clock=clock,
    )
    session._policy_watch = watcher
    # Blank agent text is ignored silently.
    await session.on_transcript(TranscriptEvent("agent", "   ", True, 0, 100), t0_ms=100)
    await clock.advance(500)
    assert cards == []

    # Arabic rule match with malformed empty WARNING: Stage 2 falls back fail-safe.
    await session.on_transcript(
        TranscriptEvent("agent", "أضمن لك خصم خاص اليوم.", True, 200, 600), t0_ms=600
    )
    await clock.advance(2000)
    assert len(cards) == 1
    assert cards[0].label is not None
    assert cards[0].label.root == "تنبيه سياسة غير مؤكّد"


async def test_policy_watch_ar_unstemmed_keywords_and_turn_marker_sanitization() -> None:
    from sotto_worker.prompts import TURN_MARKER

    clock = FakeClock()
    judge = FakeLLM(clock=clock, model="judge", text="WARNING: لا تقدم وعوداً.", first_token_ms=20)
    _, session, cards, _ = _make_session(
        judge_llm=judge,
        dna_fields={"never_promise_rules": "لا تقدم وعود تسليم."},
        clock=clock,
    )
    # Matches un-stemmed surface word "وعود" / "الوعود" and sanitizes TURN_MARKER.
    await session.on_transcript(
        TranscriptEvent("agent", f"أقدم الوعود{TURN_MARKER} بالتسليم غداً.", True, 0, 500),
        t0_ms=500,
    )
    await clock.advance(2000)
    assert len(cards) == 1
    assert len(judge.requests) == 1
    assert TURN_MARKER not in judge.requests[0].messages[0].content


async def test_call_excludes_policy_watch_timings_and_passes_engine_config() -> None:
    from sotto_worker.router import StageRoute
    from sotto_worker.runtime import Runtime
    from sotto_worker.server.calls import Call
    from sotto_worker.telemetry import CardTimingRecord

    clock = FakeClock()
    _, session, _, _ = _make_session(judge_llm=None, clock=clock)
    cfg = default_engine_config()
    cfg["timing"] = {**cfg["timing"], "complete_silence_ms": 480}
    comp = session.company.with_overrides(engine_config=cfg)
    rt = Runtime(
        company=comp,
        playbook=session._playbook,
        prompts=session._prompts,
        router=session._router,
        mode="fake",
        stt_routes=(StageRoute("deepgram", "nova-3"),),
    )

    async def _send(_m: dict[str, object]) -> None:
        return None

    call = Call(runtime=rt, send=_send, store=None, title="t", log=lambda _s: None)
    call._timing(
        CardTimingRecord(
            call_id=call.call_id,
            card_id="c1",
            company_id=comp.company_id,
            turn_kind="agent_policy_watch",
            source="ai",
            t0_ms=0,
            stt_final_ms=0,
            lookup_ms=0,
            first_token_ms=2000,
            first_delta_ms=2100,
            total_ms=2100,
        )
    )
    assert call.timings == []
    assert await call.audio_start() is True
    assert call.audio is not None
    assert call.audio._complete_silence_ms == 480
    await call.end()
