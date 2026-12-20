"""Pipeline + R2 chain + telemetry (P2.5 to P2.7) on a fake clock with fake models."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from typing import Any

import pytest

from sotto_worker.adapters.llm.fake import FakeLLM, FakeLLMError
from sotto_worker.clock import FakeClock
from sotto_worker.company import CompanyProfile
from sotto_worker.contracts import LLMAdapter, LLMRequest, Speaker, TranscriptEvent
from sotto_worker.pipeline.session import CallSession, Escalation
from sotto_worker.playbook import PlaybookIndex
from sotto_worker.prompts import PromptRegistry
from sotto_worker.protocol import CardMessage
from sotto_worker.router import ModelRouter, RoutingConfig, StageRoute
from sotto_worker.telemetry import CardTimingRecord
from tests.conftest import REPO_ROOT

DEMO = REPO_ROOT / "seed" / "demo"
CALL_ID = "0b8f3c1e-7a2d-4e6f-8c9b-1d2e3f4a5b6c"


@dataclass
class Harness:
    clock: FakeClock
    session: CallSession
    primary: FakeLLM
    backup: FakeLLM
    cards: list[CardMessage] = field(default_factory=list)
    escalations: list[Escalation] = field(default_factory=list)
    timings: list[CardTimingRecord] = field(default_factory=list)

    async def say(self, speaker: Speaker, text: str, at_ms: int, *, run_ms: int = 6000) -> None:
        """Speaker finishes `text` at `at_ms` (t0); the final transcript arrives 100 ms later."""
        await self.clock.advance(max(at_ms - self.clock.now_ms(), 0) + 100)
        event = TranscriptEvent(
            speaker=speaker, text=text, final=True, start_ms=at_ms - 1500, end_ms=at_ms
        )
        await self.session.on_transcript(event, t0_ms=at_ms)
        await self.clock.advance(run_ms)

    def texts(self) -> list[tuple[str, str, str]]:
        """(card_id, source, full text) per card, in arrival order."""
        order: list[str] = []
        texts: dict[str, list[str]] = {}
        source: dict[str, str] = {}
        for c in self.cards:
            if c.card_id not in texts:
                order.append(c.card_id)
                texts[c.card_id] = []
                source[c.card_id] = c.source
            texts[c.card_id].append(c.delta)
        return [(cid, source[cid], "".join(texts[cid])) for cid in order]

    def first_delta_ms(self, card_id: str) -> int:
        return next(t.first_delta_ms for t in self.timings if t.card_id == card_id)


def make(
    primary_text: str = "ANSWER: Happy to help with that.",
    primary_ms: int = 300,
    backup_text: str = "ANSWER: From the backup.",
    backup_ms: int = 300,
    primary_error: bool = False,
    primary_error_after: int | None = None,
    backup_error: bool = False,
    hang: bool = False,
    card_hold_enabled: bool = False,
    on_hold_state: Any = None,
    **company_overrides: object,
) -> Harness:
    clock = FakeClock()
    primary = FakeLLM(
        clock=clock, model="m1", text=primary_text, first_token_ms=primary_ms, hang=hang,
        error=FakeLLMError("down") if primary_error or primary_error_after else None,
        error_after_chunks=primary_error_after,
    )  # fmt: skip
    backup = FakeLLM(
        clock=clock, model="m2", text=backup_text, first_token_ms=backup_ms, hang=hang,
        error=FakeLLMError("down") if backup_error else None,
    )  # fmt: skip
    fakes: dict[str, LLMAdapter] = {"m1": primary, "m2": backup}
    config = RoutingConfig(
        stages={
            "suggest": StageRoute(provider="fake", model="m1", first_token_ms=700),
            "suggest_backup": StageRoute(provider="fake", model="m2", first_token_ms=700),
        }
    )
    router = ModelRouter(config, lambda route: fakes[route.model], clock)
    company = CompanyProfile.load(DEMO / "company.yaml").with_overrides(**company_overrides)
    cards: list[CardMessage] = []
    escalations: list[Escalation] = []
    timings: list[CardTimingRecord] = []

    async def on_card(card: CardMessage) -> None:
        cards.append(card)

    async def on_escalation(e: Escalation) -> None:
        escalations.append(e)

    session = CallSession(
        call_id=CALL_ID,
        company=company,
        router=router,
        prompts=PromptRegistry.from_seed(REPO_ROOT / "seed" / "prompts"),
        playbook=PlaybookIndex.from_directory(DEMO / "playbook"),
        clock=clock,
        on_card=on_card,
        on_escalation=on_escalation,
        on_timing=timings.append,
        card_hold_enabled=card_hold_enabled,
        on_hold_state=on_hold_state,
    )
    return Harness(clock, session, primary, backup, cards, escalations, timings)


async def test_playbook_hit_streams_the_short_answer_without_a_model() -> None:
    h = make()
    # Qualifying FAQ >= 0.72, non-objection, not yet in recent_cards -> bypasses LLM.
    await h.say("customer", "How much is a two-bedroom apartment?", at_ms=1000)
    [(card_id, source, text)] = h.texts()
    assert source == "playbook"
    assert text.startswith("Two-bedroom apartments start from 1.9 million dirhams")
    assert h.cards[0].type == "answer"
    assert h.cards[0].presentation == "say"
    assert h.cards[-1].done
    assert h.primary.requests == []
    assert h.first_delta_ms(card_id) <= 150


async def test_contextual_bypass_gate_blocks_objections_and_repeats() -> None:
    h = make(primary_text="SAY: Let's compare service charges line by line.")
    # Objections NEVER bypass statically to playbook even when text matches closely.
    await h.say("customer", "Another company quoted us 20% less.", at_ms=1000)
    [(_, source, text)] = h.texts()
    assert source == "ai"
    assert text == "Let's compare service charges line by line."
    assert "Another company quoted us less." in h.primary.requests[0].messages[0].content

    # First FAQ hit bypasses to playbook; second identical FAQ in <recent_cards> routes to suggest.
    await h.say("customer", "How much is a two-bedroom apartment?", at_ms=9000)
    assert h.texts()[-1][1] == "playbook"
    h.primary._text = "SAY: Starting from 1.9M AED depending on view."
    await h.say("customer", "How much is a two-bedroom apartment?", at_ms=17000)
    assert h.texts()[-1][1] == "ai"


async def test_no_playbook_match_gives_a_labelled_ai_card() -> None:
    h = make(primary_text="ANSWER: Pets are welcome in most units; let me confirm yours.")
    await h.say("customer", "Do you allow pets in the building?", at_ms=1000)
    [(card_id, source, text)] = h.texts()
    assert (source, text) == ("ai", "Pets are welcome in most units; let me confirm yours.")
    assert h.cards[0].model_dump()["label"] == "Not in playbook — check before promising"
    assert h.cards[0].type == "answer"
    # final transcript at t0+100, verdict token at +300, first visible word one chunk (15 ms) later
    assert h.first_delta_ms(card_id) == 415
    timing = h.cards[0].timing
    assert timing is not None
    assert timing.first_token_ms == 400


async def test_slow_primary_is_raced_by_the_backup() -> None:
    h = make(primary_ms=1500, backup_ms=300)
    await h.say("customer", "Do you allow pets in the building?", at_ms=1000)
    [(card_id, source, text)] = h.texts()
    assert (source, text) == ("backup", "From the backup.")
    assert h.first_delta_ms(card_id) == 1015  # backup starts at t0+700, verdict +300, word +15
    assert h.timings[0].fallback_reason == "timeout"


async def test_no_safe_answer_gives_holding_line_and_one_escalation() -> None:
    h = make(primary_text="NO_SAFE_ANSWER")
    await h.say("customer", "Is there a school nearby?", at_ms=1000)
    [(_, source, text)] = h.texts()
    assert (source, text) == (
        "holding",
        "I'm not sure. Let me check and tell you.",
    )
    assert h.cards[0].type == "holding"
    assert [e.question for e in h.escalations] == ["Is there a school nearby?"]


async def test_holding_line_by_t0_plus_1400_then_late_answer_replaces_it() -> None:
    h = make(primary_ms=2000, backup_ms=1300)  # backup starts at 700, first token at 2000
    await h.say("customer", "Do you allow pets in the building?", at_ms=1000)
    cards = h.texts()
    assert [source for _, source, _ in cards] == ["holding", "backup"]
    assert h.first_delta_ms(cards[0][0]) == 1400
    assert h.escalations == [], "a late answer within 5 s means no escalation"


async def test_nothing_by_five_seconds_escalates_exactly_once() -> None:
    h = make(hang=True)
    await h.say("customer", "Do you allow pets in the building?", at_ms=1000)
    assert [source for _, source, _ in h.texts()] == ["holding"]
    assert len(h.escalations) == 1
    await h.say("customer", "Do you allow pets in the building?", at_ms=9000)
    assert len(h.escalations) == 1, "same question, same call: one escalation"


async def test_both_providers_failing_falls_back_to_holding() -> None:
    h = make(primary_error=True, backup_error=True)
    await h.say("customer", "Do you allow pets in the building?", at_ms=1000)
    assert [source for _, source, _ in h.texts()] == ["holding"]
    assert len(h.escalations) == 1


async def test_ai_answers_disabled_goes_straight_to_holding_and_escalation() -> None:
    h = make(ai_answers_allowed=False)
    await h.say("customer", "Do you allow pets in the building?", at_ms=1000)
    [(card_id, source, _)] = h.texts()
    assert source == "holding"
    assert h.first_delta_ms(card_id) <= 150
    assert h.primary.requests == []
    assert len(h.escalations) == 1


async def test_agent_speech_never_triggers_a_card_r4() -> None:
    h = make()
    await h.say("agent", "What's the payment plan you'd prefer?", at_ms=1000)
    await h.say("agent", "Is it too expensive for you?", at_ms=3000)
    assert h.cards == []


async def test_agent_context_reaches_the_prompt_only_when_enabled() -> None:
    h = make()
    await h.say("agent", "We also have villas in Phase Two.", at_ms=1000)
    await h.say("customer", "Do you allow pets in the building?", at_ms=3000)
    assert "Agent: We also have villas in Phase Two." in h.primary.requests[0].messages[0].content

    h = make(agent_context=False)
    await h.say("agent", "We also have villas in Phase Two.", at_ms=1000)
    await h.say("customer", "Do you allow pets in the building?", at_ms=3000)
    assert "villas" not in h.primary.requests[0].messages[0].content


async def test_arabic_turn_gets_arabic_holding_line() -> None:
    h = make(primary_text="NO_SAFE_ANSWER")
    await h.say("customer", "هل توجد مدرسة قريبة؟", at_ms=1000)
    [(_, _, text)] = h.texts()
    assert text == "ما أنا متأكد. خلّني أتأكد وأرجع لك."


async def test_fillers_do_not_trigger() -> None:
    h = make()
    await h.say("customer", "Okay.", at_ms=1000)
    assert h.cards == []


async def test_a_statement_never_gets_a_holding_line_or_an_escalation() -> None:
    h = make()
    await h.say("customer", "My name is Sara.", at_ms=1000)
    assert all(c.type != "holding" for c in h.cards)
    assert h.escalations == []


async def test_every_card_has_one_telemetry_record_and_valid_sequence() -> None:
    h = make()
    await h.say("customer", "What's the payment plan?", at_ms=1000)
    await h.say("customer", "Do you allow pets in the building?", at_ms=9000)
    ids = [cid for cid, _, _ in h.texts()]
    assert sorted(t.card_id for t in h.timings) == sorted(ids)
    for cid in ids:
        seqs = [c.seq for c in h.cards if c.card_id == cid]
        assert seqs == list(range(len(seqs)))
        assert [c.done for c in h.cards if c.card_id == cid][-1]
    assert all(t.company_id == "demo" and t.total_ms >= t.first_delta_ms for t in h.timings)


@pytest.mark.parametrize("text", ["What's the payment plan?", "Do you allow pets in the building?"])
async def test_cards_serialise_to_the_shared_protocol(text: str) -> None:
    h = make()
    await h.say("customer", text, at_ms=1000)
    for card in h.cards:
        assert CardMessage.model_validate_json(card.to_wire()) == card


async def test_session_close_cancels_pending_work() -> None:
    h = make(hang=True)
    await h.clock.advance(100)
    event = TranscriptEvent(
        speaker="customer", text="Do you allow pets?", final=True, start_ms=0, end_ms=0
    )
    await h.session.on_transcript(event, t0_ms=0)
    await h.session.close()
    await h.clock.advance(10_000)
    assert h.escalations == []
    assert not asyncio.all_tasks() - {asyncio.current_task()}


async def test_mid_stream_failure_closes_the_card_and_escalates() -> None:
    h = make(
        primary_text="ANSWER: Sure we can arrange that today",
        primary_error_after=3,
        backup_error=True,
    )
    await h.say("customer", "Do you allow pets in the building?", at_ms=1000)
    [(card_id, source, text)] = h.texts()
    assert (source, text) == ("ai", "Sure we")
    assert h.cards[-1].done, "a card the agent is reading must be closed, never left open"
    assert any(t.card_id == card_id for t in h.timings)
    assert len(h.escalations) == 1


async def test_any_pipeline_error_still_gives_the_holding_line() -> None:
    h = make()
    h.session.prompts_key = "missing-prompt"  # render fails before any model call
    await h.say("customer", "Do you allow pets in the building?", at_ms=1000)
    [(card_id, source, _)] = h.texts()
    assert source == "holding"
    assert h.first_delta_ms(card_id) <= 1400
    assert len(h.escalations) == 1


async def test_t0_after_the_final_transcript_does_not_break_timing() -> None:
    h = make()
    await h.clock.advance(100)
    event = TranscriptEvent(
        speaker="customer", text="What's the payment plan?", final=True, start_ms=0, end_ms=0
    )
    await h.session.on_transcript(event, t0_ms=500)  # clock skew: t0 later than now
    await h.clock.advance(6000)
    assert h.cards[0].timing is not None
    assert h.cards[0].timing.stt_final_ms == 0


async def test_a_streaming_answer_is_closed_by_its_hard_deadline() -> None:
    h = make(primary_text="ANSWER: " + " ".join(["word"] * 2000), primary_ms=300)
    await h.say("customer", "Do you allow pets in the building?", at_ms=1000, run_ms=20_000)
    assert h.cards[-1].done
    [timing] = h.timings
    assert timing.total_ms <= 8000


async def test_prompt_is_split_into_a_cacheable_company_prefix_and_the_turn() -> None:
    h = make()
    await h.say("customer", "Can I keep my cat in the building?", at_ms=1000)
    await h.say("customer", "Is there a school nearby?", at_ms=9000)
    first, second = h.primary.requests[0], h.primary.requests[1]
    assert first.system == second.system == first.cacheable_prefix
    assert "Palm Grove Realty (demo)" in first.system
    assert "cat" not in first.system.split()
    assert "cat" in first.messages[0].content
    assert "school" in second.messages[0].content


async def test_echo_of_the_agent_on_the_customer_track_never_triggers_f18() -> None:
    h = make()
    await h.clock.advance(1000)
    h.session.on_agent_voice(start_ms=1000, end_ms=3000, text="what is the payment plan you prefer")
    echo = TranscriptEvent(
        speaker="customer",
        text="What is the payment plan you prefer?",
        final=True,
        start_ms=1200,
        end_ms=3100,
    )
    await h.session.on_transcript(echo, t0_ms=3100)
    await h.clock.advance(6000)
    assert h.cards == []


async def test_cards_carry_their_turn_id_so_a_late_answer_replaces_only_its_own_holding_line() -> (
    None
):
    h = make(primary_ms=2000, backup_ms=1300)
    await h.say("customer", "Do you allow pets in the building?", at_ms=1000)
    await h.say("customer", "What's the payment plan?", at_ms=9000)
    turns = [c.turn_id for c in h.cards if c.seq == 0]
    assert turns[0] == turns[1], "holding line and its late answer share the turn"
    assert turns[2] != turns[0], "the next turn gets a new id"
    assert all(t is not None for t in turns)


async def test_drain_returns_when_turns_finished_but_were_not_yet_removed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Regression: drain() spun forever when finished turn tasks had not left the task set yet
    (their done-callback never ran because awaiting finished tasks does not yield)."""
    real_gather = asyncio.gather
    calls = 0

    def counting_gather(*aws: Any, **kw: Any) -> Any:
        nonlocal calls
        calls += 1
        if calls > 100:  # the old loop never yields, so a timeout could not stop it
            raise AssertionError("drain() is spinning")
        return real_gather(*aws, **kw)

    monkeypatch.setattr(asyncio, "gather", counting_gather)
    h = make()
    await h.say("customer", "Can I pay part of it in Bitcoin?", at_ms=1000)
    finished = asyncio.ensure_future(asyncio.sleep(0))
    await finished
    h.session._tasks.add(finished)  # a finished turn whose done-callback has not run yet
    await asyncio.wait_for(h.session.drain(), 1)


async def test_skip_and_malformed_verdicts_emit_zero_cards_holding_or_escalations() -> None:
    for bad_text in ("SKIP", "Sure, I can answer without any verdict prefix."):
        h = make(primary_text=bad_text)
        await h.say("customer", "Do you allow pets in the building?", at_ms=1000)
        assert h.cards == []
        assert h.escalations == []
        assert h.timings == []


async def test_card_presentations_and_recent_cards_window() -> None:
    h = make(primary_text="TIP: Ask about their move-in date.")
    await h.say("customer", "Do you allow pets in the building?", at_ms=1000)
    assert h.cards[0].seq == 0
    assert h.cards[0].presentation == "tip"
    assert all(c.presentation is None for c in h.cards[1:])

    h.primary._text = "WARNING: Do not guarantee approval."
    await h.say("customer", "Is there a school nearby?", at_ms=9000)
    w_cards = [c for c in h.cards if c.type == "warning"]
    assert w_cards[0].presentation == "warning"

    h.primary._text = "SAY: Let me check on the metro distance."
    await h.say("customer", "How far is the metro?", at_ms=17000)
    h.primary._text = "SAY: Covered EV charging is included."
    await h.say("customer", "Do you support EV chargers?", at_ms=25000)
    h.primary._text = "SAY: Let me confirm rooftop rules."
    await h.say("customer", "Can I install solar panels?", at_ms=33000)

    # Fifth AI request sees only the rolling last 3 cards in <recent_cards>.
    turn_msg = h.primary.requests[-1].messages[0].content
    assert "Ask about their move-in date." not in turn_msg
    assert "Do not guarantee approval." in turn_msg
    assert "Let me check on the metro distance." in turn_msg
    assert "Covered EV charging is included." in turn_msg


async def test_disabled_verdicts_suppress_tip_and_no_safe_answer_and_no_hidden_appends() -> None:
    from sotto_worker.company import default_engine_config
    from sotto_worker.prompts import PromptVersion

    cfg = default_engine_config()
    cfg["verdicts"] = {**cfg["verdicts"], "tip": False, "no_safe_answer": False}
    cfg["prompt_mode"] = {"suggest": "addendum"}
    h = make(
        primary_text="TIP: Stay brief.",
        dna="What we sell: Solar roofs.\nNever promise: Zero grid fees.",
        engine_config=cfg,
        company_addendum={"suggest": "Prioritize annual contract."},
    )
    h.session._context_brief = "Follow-up with CFO."
    h.session._learned = ("Keep under 12 words.",)
    await h.say("customer", "Do you allow pets in the building?", at_ms=1000)
    assert h.cards == []
    assert h.escalations == []
    req = h.primary.requests[0]
    assert "Solar roofs." in req.system
    assert "Prioritize annual contract." in req.system
    assert "Follow-up with CFO." in req.system
    assert "Keep under 12 words." in req.system
    assert "TIP" not in req.messages[0].content.split("Allowed verdicts:")[1].splitlines()[0]

    # Custom prompt omitting agent.style_memory MUST NOT silently append learned_instructions.
    h2 = make(primary_text="SAY: Happy to check.")
    h2.session._learned = ("Secret silent append",)
    h2.session._prompts.add(
        PromptVersion(
            key="suggest",
            version=99,
            scope="company",
            scope_id=h2.session.company.company_id,
            stage="suggest",
            variables=("turn.text",),
            body="Static prefix\n---turn---\n{{turn.text}}",
        ),
        publish=True,
    )
    await h2.say("customer", "Do you allow pets in the building?", at_ms=1000)
    assert "Secret silent append" not in h2.primary.requests[0].system


async def test_card_timing_records_usage_and_cache_hit_ratio() -> None:
    from sotto_worker.contracts import LLMUsage

    h = make(primary_text="SAY: Confirmed for Thursday.")
    h.primary._usage = LLMUsage(
        prompt_tokens=400,
        completion_tokens=16,
        cached_tokens=300,
        cache_read_input_tokens=300,
        cache_creation_input_tokens=50,
    )
    await h.say("customer", "Do you allow pets in the building?", at_ms=1000)
    [rec] = h.timings
    assert rec.prompt_tokens == 400
    assert rec.completion_tokens == 16
    assert rec.cached_tokens == 300
    assert rec.cache_read_input_tokens == 300
    assert rec.cache_creation_input_tokens == 50
    assert rec.cache_hit_ratio == pytest.approx(0.75)


async def test_sticky_auto_language_ignores_english_tech_loanwords_in_arabic_call() -> None:
    h = make(primary_text="SAY: نعم ندعم التكامل.", card_language="auto")
    await h.say("customer", "مرحبا، نبحث عن نظام مبيعات لفريقنا.", at_ms=1000)
    assert "Target language: Arabic" in h.primary.requests[-1].messages[0].content

    # Mixed Arabic + English tech terms stays Arabic.
    await h.say("customer", "هل يدعم الربط مع CRM و API و cloud؟", at_ms=9000)
    assert "Target language: Arabic" in h.primary.requests[-1].messages[0].content

    # Isolated loanword-only turn inside an Arabic call NEVER flips to English.
    await h.say("customer", "CRM API cloud ERP?", at_ms=17000)
    assert "Target language: Arabic" in h.primary.requests[-1].messages[0].content


async def test_pending_turn_aborts_when_new_turn_arrives_before_first_delta() -> None:
    h = make(primary_text="SAY: Answer for turn B.", primary_ms=400)
    await h.clock.advance(1000)
    t1 = TranscriptEvent(
        speaker="customer",
        text="Do you allow pets in the building?",
        final=True,
        start_ms=0,
        end_ms=900,
    )
    t2 = TranscriptEvent(
        speaker="customer", text="Is there a school nearby?", final=True, start_ms=950, end_ms=1100
    )
    await h.session.on_transcript(t1, t0_ms=900)
    await h.clock.advance(200)  # Turn 1 still waiting on LLM (writer is None)
    await h.session.on_transcript(t2, t0_ms=1100)
    await h.clock.advance(6000)

    # Turn 1 was aborted cleanly before streaming; only Turn 2 produces a card.
    assert [text for _, _, text in h.texts()] == ["Answer for turn B."]
    assert h.escalations == []


async def test_already_streaming_turn_finishes_naturally_when_new_turn_arrives() -> None:
    h = make(primary_text="SAY: First streaming card words.", primary_ms=100)
    h.primary._chunk_ms = 80
    await h.clock.advance(1000)
    t1 = TranscriptEvent(
        speaker="customer",
        text="Do you allow pets in the building?",
        final=True,
        start_ms=0,
        end_ms=900,
    )
    await h.session.on_transcript(t1, t0_ms=900)
    await h.clock.advance(250)  # Turn 1 has already emitted deltas (writer is not None)
    assert any(c.seq == 0 for c in h.cards)

    h.primary._text = "SAY: Second card."
    t2 = TranscriptEvent(
        speaker="customer", text="Is there a school nearby?", final=True, start_ms=1000, end_ms=1250
    )
    await h.session.on_transcript(t2, t0_ms=1250)
    await h.clock.advance(6000)

    texts = [text for _, _, text in h.texts()]
    assert len(texts) == 2
    assert texts[0] == "First streaming card words."
    assert texts[1] == "Second card."


async def test_session_language_switching_tail_flush_and_memory_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from sotto_worker.cloud.memory import api as memory_api

    h = make(primary_text="SAY: Sure", card_language="auto")
    # Short unpunctuated streamed response flushes only on finish() (tail branch).
    h.primary._chunk_ms = 5
    await h.say("customer", "Is there a gym?", at_ms=1000)
    assert any(text == "Sure" for _, _, text in h.texts())

    # Sticky auto transitions when sustained opposite-script sentences outweigh prior score.
    assert h.session.language_for("...") == "en"
    assert h.session.language_for("مرحبا نبحث عن شقة مناسبة للاستثمار اليوم") == "ar"
    assert (
        h.session.language_for("We really want detailed contract options tomorrow please") == "en"
    )
    assert h.session.language_for("نريد تفاصيل خطة الدفع الكاملة اليوم من فضلك") == "ar"

    # Style-memory loader handles store lookup failure without crashing warm().
    monkeypatch.setattr(memory_api, "_default_store", object())

    def _boom(*_a: object, **_kw: object) -> list[str]:
        raise RuntimeError("db down")

    monkeypatch.setattr(memory_api, "get_style_memory", _boom)
    h2 = make(primary_text="SAY: Ok.")
    h2.session.user_id = "user-1"
    await h2.session.warm()
    assert h2.session._style_memory == []


async def test_turn_with_holding_sent_is_not_aborted_and_still_escalates() -> None:
    def _reply(req: LLMRequest) -> str:
        turn_part = req.messages[0].content.split("<customer_turn>")[-1]
        if "pets" in turn_part:
            return "NO_SAFE_ANSWER"
        return "SAY: Nearby schools available."

    h = make(primary_text="", backup_text="", primary_ms=4000, backup_ms=4000)
    h.primary._text = _reply
    h.backup._text = _reply
    await h.clock.advance(1000)
    t1 = TranscriptEvent(
        speaker="customer",
        text="Do you allow pets in the building?",
        final=True,
        start_ms=0,
        end_ms=900,
    )
    await h.session.on_transcript(t1, t0_ms=900)
    await h.clock.advance(1500)  # Holding card has been rendered (t0 + 1400ms)
    assert [c.type for c in h.cards if c.seq == 0] == ["holding"]

    h.primary._first_token_ms = 50
    h.backup._first_token_ms = 50
    t2 = TranscriptEvent(
        speaker="customer", text="Is there a school nearby?", final=True, start_ms=1600, end_ms=2400
    )
    await h.session.on_transcript(t2, t0_ms=2400)
    await h.clock.advance(6000)

    # Turn 1 had holding_sent=True so it was NOT aborted; it finished and escalated once!
    assert [e.question for e in h.escalations] == ["Do you allow pets in the building?"]
    assert any(text == "Nearby schools available." for _, _, text in h.texts())


async def test_fast_burst_aborts_unstarted_turn_and_verdict_say_off_skips_bypass() -> None:
    h = make(primary_text="SAY: Delayed answer.", primary_ms=200)
    t1 = TranscriptEvent("customer", "Do you allow pets?", final=True, start_ms=0, end_ms=500)
    t2 = TranscriptEvent("customer", "Is there a school?", final=True, start_ms=505, end_ms=505)
    await h.session.on_transcript(t1, t0_ms=500)
    await h.clock.advance(5)  # Even 5 ms apart: unstarted Turn 1 aborts cleanly with no orphan!
    await h.session.on_transcript(t2, t0_ms=505)
    await h.clock.advance(6000)
    assert [text for _, _, text in h.texts()] == ["Delayed answer."]

    # verdicts.say = False disables static playbook bypass while passing nearest to suggest.
    h2 = make(primary_text="TIP: Pivot to budget qualification.", primary_ms=50)
    cfg = dict(h2.session.company.engine_config)
    cfg["verdicts"] = {**cfg["verdicts"], "say": False}
    h2.session.company = h2.session.company.with_overrides(engine_config=cfg)
    await h2.say("customer", "What is the payment plan?", at_ms=1000)
    assert h2.primary.requests != []
    assert "Ten percent" in h2.primary.requests[0].messages[0].content
    assert [c.presentation for c in h2.cards if c.seq == 0] == ["tip"]


async def test_recent_cards_strips_why_context_sources_and_allcaps_language() -> None:
    h = make(
        primary_text="SAY: Ten percent down.\nWHY: Anchors the schedule.",
        card_language="auto",
    )
    h.session._game_plan = "Close the tour."
    # ALL-CAPS non-loanword English transcript stays English.
    assert h.session.language_for("CAN WE SEE THE FLOOR PLAN TODAY?") == "en"
    await h.say("customer", "Do you allow pets in the building?", at_ms=1000)
    await h.say("customer", "Is there a school nearby?", at_ms=8000)
    turn2_user = h.primary.requests[-1].messages[0].content
    assert "- [say] Ten percent down." in turn2_user
    assert "WHY:" not in turn2_user.split("<recent_cards>")[1].split("</recent_cards>")[0]

    # context_sources toggles hide company_dna, playbook, call_state, game_plan.
    cfg = dict(h.session.company.engine_config)
    cfg["context_sources"] = {
        "company_dna": False,
        "playbook": False,
        "call_state": False,
        "game_plan": False,
    }
    h3 = make(primary_text="TIP: Ask their timeline.")
    h3.session._game_plan = "Secret plan text."
    h3.session.company = h3.session.company.with_overrides(
        dna="Unique Secret DNA Fact", engine_config=cfg
    )
    await h3.say("customer", "What is the payment plan?", at_ms=1000)
    req = h3.primary.requests[-1]
    assert "Unique Secret DNA Fact" not in req.system
    assert "Secret plan text" not in req.system
    assert "Ten percent on booking" not in req.messages[0].content


async def test_lead_in_stitches_prompt_and_escalation_without_hurting_playbook() -> None:
    """RED-01 / D-148: playbook matches the sentence alone; prompt & escalation keep lead-in."""
    import re

    def turn_of(req: LLMRequest) -> str:
        body = "\n".join(m.content for m in req.messages)
        m = re.search(r"<customer_turn>\n(.*?)\n</customer_turn>", body, re.DOTALL)
        return m.group(1).strip() if m else ""

    h = make(primary_text="NO_SAFE_ANSWER")
    # 1. Short customer statement within 4000 ms before a playbook question -> playbook wins!
    await h.say("customer", "We are comparing three different buildings right now and", at_ms=2000)
    await h.say("customer", "What's the payment plan?", at_ms=4500)
    assert h.texts()[-1][1] == "playbook"
    assert "Ten percent on booking" in h.texts()[-1][2]

    # 2. Short statement within 4000 ms before a non-playbook question -> stitched in prompt & esc.
    h2 = make(primary_text="NO_SAFE_ANSWER")
    await h2.say("customer", "My wife worries about the noise from the main road.", at_ms=2000)
    await h2.say("customer", "What would you tell her?", at_ms=4500)
    assert turn_of(h2.primary.requests[-1]) == (
        "My wife worries about the noise from the main road. What would you tell her?"
    )
    assert h2.escalations[-1].question == (
        "My wife worries about the noise from the main road. What would you tell her?"
    )

    # 3. Gap > 4000 ms, > 300 chars, previous question, or intervening agent turn do NOT stitch.
    h3 = make(primary_text="SAY: Ask their timeline.")
    await h3.say("customer", "We saw your ad.", at_ms=2000)
    await h3.say("customer", "It was on Instagram.", at_ms=2000 + 1500 + 4001)  # gap = 4001 ms
    assert turn_of(h3.primary.requests[-1]) == "It was on Instagram."

    long_stmt = "We looked at several towers across the marina and the creek this month. " * 5
    assert len(long_stmt) > 300
    await h3.say("customer", long_stmt.strip(), at_ms=20_000)
    await h3.say("customer", "It was on Instagram.", at_ms=22_500)
    assert turn_of(h3.primary.requests[-1]) == "It was on Instagram."

    await h3.say("customer", "Do you allow pets?", at_ms=30_000)
    await h3.say("customer", "We have a small cat.", at_ms=32_500)
    assert turn_of(h3.primary.requests[-1]) == "We have a small cat."

    await h3.say("customer", "We saw your ad.", at_ms=40_000)
    await h3.say("agent", "Thanks for calling!", at_ms=42_000)
    await h3.say("customer", "It was on Instagram.", at_ms=44_000)
    assert turn_of(h3.primary.requests[-1]) == "It was on Instagram."


# --- D-165 / D-166: card hold/release, half-finished guard & rotating holding lines -----------


async def test_got_it_hold_queues_customer_turns_and_records_hold_wait_ms() -> None:
    hold_events: list[tuple[str, bool, bool]] = []

    async def on_hold(card_id: str, held: bool, customer_said_more: bool) -> None:
        hold_events.append((card_id, held, customer_said_more))

    h = make(
        primary_text="SAY: Fair point. Let's compare both quotes side by side.",
        primary_ms=250,
        card_hold_enabled=True,
        on_hold_state=on_hold,
    )
    assert await h.session.got_it() is False

    # Turn 1 -> Playbook card 1 is emitted and held.
    await h.say("customer", "What's the payment plan?", at_ms=1000, run_ms=500)
    card1_id = h.texts()[0][0]
    assert h.session.is_card_held
    assert h.session.held_card_id == card1_id
    assert hold_events == [(card1_id, True, False)]
    assert await h.session.got_it("00000000-0000-0000-0000-000000000000") is False

    # Customer says two turns while Card 1 is held -> queued, NO replacement card!
    await h.say(
        "customer",
        "Our budget cap is 1.5 million dirhams, and Nadia decides.",
        at_ms=4000,
        run_ms=500,
    )
    await h.say(
        "customer",
        "Another company quoted us 20% less.",
        at_ms=7000,
        run_ms=500,
    )
    assert len(h.texts()) == 1
    assert h.session.customer_said_more is True
    assert hold_events == [(card1_id, True, False), (card1_id, True, True)]

    # At t=11_000, agent ticks "Got it" -> Card 2 generates immediately from BOTH queued turns.
    await h.clock.advance(11_000 - h.clock.now_ms())
    assert await h.session.got_it(card1_id) is True
    await h.clock.advance(1500)

    assert len(h.texts()) == 2
    card2_id = h.texts()[1][0]
    assert hold_events[2] == (card1_id, False, False)
    assert hold_events[3] == (card2_id, True, False)

    user_msg = h.primary.requests[-1].messages[0].content
    assert "1.5 million dirhams" in user_msg
    assert "Another company quoted us 20% less." in user_msg
    assert "Turn kind: objection" in user_msg

    rec2 = next(t for t in h.timings if t.card_id == card2_id)
    assert rec2.stt_final_ms == 0
    assert rec2.hold_wait_ms == 11_000 - 4000
    assert rec2.first_delta_ms <= 500

    # Releasing with empty queue clears hold so next turn runs with hold_wait_ms == 0.
    assert await h.session.got_it(card2_id) is True
    assert not h.session.is_card_held
    await h.say("customer", "Do you allow pets in the building?", at_ms=20_000)
    assert h.timings[-1].hold_wait_ms == 0
    await h.session.close()


async def test_timeout_mode_auto_releases_and_manual_got_it_cancels_timer() -> None:
    hold_events: list[tuple[str, bool, bool]] = []

    async def on_hold(card_id: str, held: bool, said_more: bool) -> None:
        hold_events.append((card_id, held, said_more))

    # Values below 10 clamp to 10 seconds.
    h = make(
        primary_text="SAY: Pets are welcome in most units.",
        primary_ms=200,
        card_hold_enabled=True,
        on_hold_state=on_hold,
        card_release="timeout",
        card_release_seconds=5,
    )
    await h.say("customer", "What's the payment plan?", at_ms=1000, run_ms=500)
    card1_id = h.texts()[0][0]
    assert h.session.held_card_id == card1_id

    await h.say("customer", "Do you allow pets in the building?", at_ms=4000, run_ms=1000)
    assert len(h.texts()) == 1  # Still held before 10 s timeout

    # Advance past the 10 s timeout from card1 emission (at t=1100 -> releases at t=11_100).
    await h.clock.advance(10_000)
    assert len(h.texts()) == 2
    assert any(ev == (card1_id, False, False) for ev in hold_events)
    assert h.timings[-1].hold_wait_ms > 0

    # Manual got_it cancels the new card's timeout task, and close leaves zero dangling tasks.
    card2_id = h.texts()[1][0]
    assert await h.session.got_it(card2_id) is True
    await h.session.close()
    await h.clock.advance(20_000)
    assert not asyncio.all_tasks() - {asyncio.current_task()}


async def test_late_answer_replaces_holding_card_in_place_preserving_queue() -> None:
    hold_events: list[tuple[str, bool, bool]] = []

    async def on_hold(card_id: str, held: bool, said_more: bool) -> None:
        hold_events.append((card_id, held, said_more))

    h = make(
        primary_ms=2000,
        backup_ms=1300,
        backup_text="SAY: Late answer from backup.",
        card_hold_enabled=True,
        on_hold_state=on_hold,
        card_release="timeout",
        card_release_seconds=20,
    )
    await h.clock.advance(1100)
    await h.session.on_transcript(
        TranscriptEvent(
            speaker="customer",
            text="Do you allow pets in the building?",
            final=True,
            start_ms=0,
            end_ms=1000,
        ),
        t0_ms=1000,
    )
    await h.clock.advance(1400)  # t=2500: holding card emitted at t0+1400=2400
    holding_id = h.texts()[0][0]
    assert h.session.held_card_id == holding_id

    # Customer says more while holding card is up
    await h.session.on_transcript(
        TranscriptEvent(
            speaker="customer",
            text="What's the payment plan?",
            final=True,
            start_ms=2450,
            end_ms=2500,
        ),
        t0_ms=2500,
    )
    assert h.session.customer_said_more is True

    # Late backup answer arrives at t0+2015=3015 -> replaces holding card in place
    await h.clock.advance(2000)
    assert len(h.texts()) == 2
    late_id = h.texts()[1][0]
    assert h.session.held_card_id == late_id
    assert h.session.customer_said_more is True
    assert hold_events[-1] == (late_id, True, True)

    # Releasing the late card triggers the queued payment-plan turn immediately
    assert await h.session.got_it(late_id) is True
    await h.clock.advance(500)
    assert h.texts()[-1][1] == "playbook"
    await h.session.close()


async def test_got_it_on_a_pending_holding_line_drops_the_late_answer_and_escalates_once() -> None:
    # R2 step 4 with D-165: the agent ticks the holding line before the slow answer arrives.
    h = make(
        primary_ms=3000,
        backup_ms=3000,
        primary_text="SAY: Too late answer.",
        card_hold_enabled=True,
    )
    await h.clock.advance(1100)
    await h.session.on_transcript(
        TranscriptEvent(
            speaker="customer",
            text="Do you allow pets in the building?",
            final=True,
            start_ms=0,
            end_ms=1000,
        ),
        t0_ms=1000,
    )
    await h.clock.advance(1400)  # holding line at t0 + 1400
    holding_id = h.texts()[0][0]
    assert h.texts()[0][1] == "holding"
    assert h.session.held_card_id == holding_id
    assert h.escalations == []

    assert await h.session.got_it(holding_id) is True
    await h.clock.advance(8000)
    assert len(h.texts()) == 1, "the stale late answer must not replace the next card"
    assert [e.question for e in h.escalations] == ["Do you allow pets in the building?"]

    # The next end of turn triggers a card as before; the earlier question is not escalated again.
    await h.say("customer", "What's the payment plan?", at_ms=20_000)
    assert h.texts()[-1][1] == "playbook"
    assert len(h.escalations) == 1
    await h.session.close()


async def test_got_it_after_an_escalated_holding_line_does_not_escalate_twice() -> None:
    h = make(primary_text="NO_SAFE_ANSWER", primary_ms=100, card_hold_enabled=True)
    await h.say("customer", "Is there a school nearby?", at_ms=1000, run_ms=500)
    holding_id = h.texts()[0][0]
    assert h.texts()[0][1] == "holding"
    assert len(h.escalations) == 1
    assert await h.session.got_it(holding_id) is True
    await h.clock.advance(500)
    assert len(h.escalations) == 1
    await h.session.close()


async def test_hold_skips_pure_filler_and_buffers_half_finished_queued_turns() -> None:
    h = make(primary_text="SAY: Sure, I can send it.", primary_ms=100, card_hold_enabled=True)
    await h.say("customer", "What's the payment plan?", at_ms=1000, run_ms=500)
    card1_id = h.texts()[0][0]

    # Empty whitespace and pure filler queued during hold produce no card on release.
    await h.session.on_transcript(TranscriptEvent("customer", "   ", True, 1600, 1700), t0_ms=1700)
    await h.say("customer", "Okay.", at_ms=2000, run_ms=200)
    assert await h.session.got_it(card1_id) is True
    await h.clock.advance(1000)
    assert len(h.texts()) == 1

    # Half-finished queued turn moves to _pending_fragment on release and stitches to next turn.
    await h.say("customer", "Do you allow pets in the building?", at_ms=5000, run_ms=500)
    card2_id = h.texts()[1][0]
    await h.say("customer", "I was wondering if you could", at_ms=7000, run_ms=200)
    assert await h.session.got_it(card2_id) is True
    await h.clock.advance(500)
    assert len(h.texts()) == 2  # Buffered, no premature card

    await h.say("customer", "send the brochure?", at_ms=9000, run_ms=500)
    assert len(h.texts()) == 3
    assert "I was wondering if you could send the brochure?" in (
        h.primary.requests[-1].messages[0].content
    )

    # Short non-filler queued fragments combine and classify as a statement on release.
    card3_id = h.texts()[2][0]
    await h.say("customer", "Our budget", at_ms=12_000, run_ms=200)
    await h.say("customer", "is 1.5M.", at_ms=13_000, run_ms=200)
    assert await h.session.got_it(card3_id) is True
    await h.clock.advance(1000)
    assert len(h.texts()) == 4
    await h.session.close()


async def test_half_finished_sentences_en_and_ar_buffer_and_stitch() -> None:
    from sotto_worker.pipeline.trigger import is_half_finished_sentence

    for incomplete in (
        "We are comparing three buildings and",
        "I need to check so",
        "We want a discount because",
        "If you could...",
        "I was wondering if you could",
        "We can",
        "Well,",
        "Wait…",
        "Option:",
        "Next;",
        "First —",
        "Part -",
        "Wait...?",
        "وكمان كنا نبي نعرف بالنسبة للفيزا بس",
        "نريد نعرف التفاصيل و",
        "المشكلة عشان",
        "يعني،",
    ):
        assert is_half_finished_sentence(incomplete) is True, incomplete

    for complete in (
        "",
        "   ",
        "What's the payment plan?",
        "Can we?",
        "كم السعر؟",
        "Our budget is 1.5",
        "My name is Sara.",
        "Our business partner Nadia has final sign-off.",
        "Wait, let me also ask about the handover timeline",
        "...",
    ):
        if complete == "...":
            assert is_half_finished_sentence(complete) is True
        else:
            assert is_half_finished_sentence(complete) is False, complete

    h = make(primary_text="SAY: Happy to send the brochure.", primary_ms=100)
    # Half-finished EN fragments buffer with zero cards and zero escalations.
    assert (
        await h.session.on_transcript(
            TranscriptEvent("customer", "I was wondering if you could", True, 0, 1000), t0_ms=1000
        )
        is None
    )
    await h.clock.advance(2000)
    assert h.cards == []
    assert h.escalations == []

    # Pure filler does not drop the buffered fragment; short completion stitches cleanly.
    await h.say("customer", "Okay.", at_ms=3500, run_ms=500)
    assert h.cards == []
    await h.say("customer", "the brochure.", at_ms=4500, run_ms=1000)
    assert len(h.texts()) == 1
    assert "I was wondering if you could the brochure." in (
        h.primary.requests[-1].messages[0].content
    )

    # Half-finished Arabic fragment buffers and stitches onto next Arabic question.
    await h.say("customer", "وكمان كنا نبي نعرف بالنسبة للفيزا بس", at_ms=10_000, run_ms=500)
    assert len(h.texts()) == 1
    await h.say("customer", "هل توجد مدرسة قريبة؟", at_ms=11_500, run_ms=1000)
    assert len(h.texts()) == 2
    assert "بالنسبة للفيزا بس هل توجد مدرسة قريبة؟" in h.primary.requests[-1].messages[0].content


async def test_holding_lines_rotate_per_call_en_and_ar_and_custom_fallback() -> None:
    from sotto_worker.company import load_holding_lines

    expected = load_holding_lines()
    h = make(primary_text="NO_SAFE_ANSWER")
    questions = [
        "Is there a school nearby?",
        "Can I pay in Bitcoin?",
        "Do you allow rooftop solar?",
        "Can I sublease short term?",
        "Is there a helicopter pad?",
    ]
    for i, q in enumerate(questions):
        await h.say("customer", q, at_ms=(i + 1) * 8000)
    emitted = [text for _, src, text in h.texts() if src == "holding"]
    assert emitted[:4] == list(expected["en"])
    assert emitted[4] == expected["en"][0]  # wraps cleanly after 4 variants

    h_ar = make(primary_text="NO_SAFE_ANSWER", card_language="ar")
    ar_questions = ["هل توجد مدرسة قريبة؟", "هل يوجد شحن سيارات؟"]
    for i, q in enumerate(ar_questions):
        await h_ar.say("customer", q, at_ms=(i + 1) * 8000)
    ar_emitted = [text for _, src, text in h_ar.texts() if src == "holding"]
    assert ar_emitted == list(expected["ar"][:2])

    # Custom company with empty holding_lines falls back to company.holding_line.
    h_custom = make(
        primary_text="NO_SAFE_ANSWER",
        holding_lines={},
        holding_line={"en": "Custom holding fallback."},
    )
    await h_custom.say("customer", "Is there a school nearby?", at_ms=1000)
    assert h_custom.texts()[0][2] == "Custom holding fallback."


async def test_r4_agent_speech_never_queues_or_flips_customer_said_more_during_hold() -> None:
    hold_events: list[tuple[str, bool, bool]] = []

    async def on_hold(card_id: str, held: bool, said_more: bool) -> None:
        hold_events.append((card_id, held, said_more))

    h = make(
        primary_text="SAY: Never triggered by agent.",
        card_hold_enabled=True,
        on_hold_state=on_hold,
        dna_fields={
            "never_promise_rules": "Never promise unapproved discounts above 5%.",
            "pricing_terms_bounds": "Maximum 5% discount only with manager approval.",
        },
    )
    await h.say("customer", "What's the payment plan?", at_ms=1000, run_ms=500)
    card1_id = h.texts()[0][0]
    assert h.session.held_card_id == card1_id
    assert h.session.customer_said_more is False

    # Agent speaks normal questions, objections, AND a policy-watch violation while Card 1 is held.
    await h.say("agent", "Is the price too expensive for you?", at_ms=3000, run_ms=500)
    await h.say(
        "agent",
        "We can give you a 25% discount today without manager approval.",
        at_ms=5000,
        run_ms=2000,
    )
    # Policy watch warning may emit, but it NEVER overwrites Card 1's hold or flips said_more.
    assert h.session.held_card_id == card1_id
    assert h.session.customer_said_more is False
    assert hold_events == [(card1_id, True, False)]

    # Releasing Card 1 produces zero new cards (agent turns were never queued).
    before = len(h.texts())
    assert await h.session.got_it(card1_id) is True
    await h.clock.advance(1000)
    assert len(h.texts()) == before
    await h.session.close()
