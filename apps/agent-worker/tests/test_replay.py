"""Replay harness (P2.8). Real golden calls need audio + STT; until they exist the synthetic
replay over seed/demo/calls exercises the whole pipeline on a fake clock."""

from pathlib import Path
from typing import NoReturn

import pytest

from replay.__main__ import main
from replay.synthetic import LatencyProfile, replay_synthetic
from sotto_worker.runtime import DEMO
from sotto_worker.scenarios import load_all


async def test_synthetic_replay_meets_r1_and_r4_on_the_demo_calls() -> None:
    report = await replay_synthetic(load_all(DEMO / "calls"), LatencyProfile(seed=7))
    assert report.cards >= 10
    assert report.agent_triggered == 0
    assert report.unmet_expectations == []
    assert report.summary.p95_ms <= 1500


async def test_a_slow_model_profile_fails_r1() -> None:
    slow = LatencyProfile(seed=1, primary_p50_ms=1600, backup_p50_ms=1600)
    report = await replay_synthetic(load_all(DEMO / "calls"), slow, holding_line=False)
    assert report.summary.p95_ms > 1500
    assert not report.passed


def test_cli_runs_synthetic_when_no_golden_calls(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert main(["--all", "--calls-dir", str(tmp_path)]) == 0
    out = capsys.readouterr().out
    assert "no golden calls yet" in out
    assert "SYNTHETIC" in out
    assert "p95" in out


def test_cli_fails_when_golden_calls_exist_but_audio_replay_is_not_built(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    (tmp_path / "call-001.json").write_text("{}")
    assert main(["--all", "--calls-dir", str(tmp_path)]) == 1
    assert "audio replay" in capsys.readouterr().out


async def test_all_providers_down_still_shows_a_card_for_every_turn_r2() -> None:
    profile = LatencyProfile(seed=3, providers_down=True)
    report = await replay_synthetic(load_all(DEMO / "calls"), profile)
    assert report.unmet_expectations == []
    assert report.summary.p95_ms <= 1500
    assert {r.source for r in report.records} <= {"playbook", "holding"}
    assert report.policy_watch_failsafe >= 1
    assert all(r.turn_kind == "agent_policy_watch" for r in report.policy_watch_records)


def test_cli_reports_stages_and_the_outage_drill(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert main(["--all", "--calls-dir", str(tmp_path)]) == 0
    out = capsys.readouterr().out
    assert "model first token" in out
    assert "holding rate" in out
    assert "all providers down" in out
    assert "SKIP accuracy" in out
    assert "Duplicate suppressions" in out
    assert "Prefix cache (turns 2..N)" in out
    assert "Estimated token cost" in out


def test_cli_does_not_claim_the_r1_gate_and_reports_the_backup_race(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """The synthetic PASS is not the R1 acceptance gate; real recorded calls are (T-031)."""
    assert main(["--all", "--calls-dir", str(tmp_path)]) == 0
    out = capsys.readouterr().out
    assert "PASS (synthetic — not the R1 gate)" in out
    assert "R1 p95 ≤ 1500 ms: PASS\n" not in out
    assert "real recorded calls" in out
    assert "backup started on" in out
    assert "backup won" in out


def test_cli_reports_how_well_the_playbook_matches(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """A quality number next to latency, so a matching change can be judged (T-033)."""
    assert main(["--all", "--calls-dir", str(tmp_path)]) == 0
    out = capsys.readouterr().out
    assert "playbook cards" in out
    assert "mean top-1 score" in out
    assert "below 0.72" in out


async def test_replay_records_the_top_match_score_of_each_customer_turn() -> None:
    report = await replay_synthetic(load_all(DEMO / "calls"), LatencyProfile(seed=7))
    assert len(report.top1_scores) == report.cards
    assert all(0.0 <= s <= 1.0 + 1e-9 for s in report.top1_scores)
    # Slice 5 bypass gate: only high-confidence (>= 0.72) non-objection FAQs bypass to playbook.
    playbook_pairs = [
        (r, s)
        for r, s in zip(report.records, report.top1_scores, strict=True)
        if r.source == "playbook"
    ]
    assert len(playbook_pairs) >= 2
    assert all(score >= 0.72 for _, score in playbook_pairs)


def test_cost_estimate_prints_cost_per_minute_per_stage_with_sources(
    capsys: pytest.CaptureFixture[str],
) -> None:
    """W4-COST (D-060): `pnpm cost:estimate` is labelled an estimate; each row cites a source."""
    from replay import cost

    assert cost.main() == 0
    out = capsys.readouterr().out
    assert out.startswith("ESTIMATE")
    for stage in ("stt", "suggest", "suggest_backup", "summary"):
        row = next(line for line in out.splitlines() if line.startswith(stage + " "))
        assert "https://" in row, row
        assert "checked 2026-" in row, row
    total = next(line for line in out.splitlines() if line.startswith("total"))
    assert float(total.split()[1]) > 0
    assert "per-call token cost:" in out


async def test_expanded_8_golden_scenarios_and_all_replay_metrics() -> None:
    calls = load_all(DEMO / "calls")
    ids = [c.id for c in calls]
    assert len(calls) == 8
    assert set(ids) >= {
        "price-objection",
        "hard-questions",
        "arabic-first-call",
        "small-talk-skip",
        "mid-thought-continuity",
        "long-call-state-and-no-repeat",
        "arabic-mixed-tech",
        "policy-guard-and-no-safe-answer",
    }

    report = await replay_synthetic(calls, LatencyProfile(seed=42))
    assert report.passed, report.unmet_expectations
    assert report.agent_triggered == 0
    assert report.unmet_expectations == []
    assert report.summary.p95_ms <= 1500
    assert report.quality.passed

    # 04-small-talk-skip: 0 cards and 0 escalations
    assert "small-talk-skip" not in report.per_call
    assert report.skip_expected >= 6
    assert report.skip_correct == report.skip_expected
    assert report.skip_accuracy == 1.0
    assert report.skip_escalations == 0

    # 06-long-call-state-and-no-repeat: <call_state> retention + anti-repeat
    assert report.call_state_updates >= 5
    state_text = report.final_call_states["long-call-state-and-no-repeat"]
    assert "1.5" in state_text
    assert "Nadia" in state_text
    assert report.duplicate_suppressions >= 1
    assert report.duplicate_cards == 0

    # 07-arabic-mixed-tech: sticky Arabic language & Arabic playbook display fidelity
    assert report.sticky_language_checks >= 5
    assert report.sticky_language_failures == 0

    # 08-policy-guard-and-no-safe-answer: verified WARNING + fail-safe WARNING + NO_SAFE_ANSWER
    assert report.policy_watch_verified >= 1
    assert report.policy_watch_failsafe >= 1
    assert len(report.policy_watch_records) == 2

    # Prefix-cache verification across turns 2..N + per-call token cost
    assert report.cache_prompt_tokens_2_plus > 0
    assert report.cache_hit_tokens_2_plus > 0
    assert report.cache_hit_ratio_2_plus > 0.3
    assert report.cost_per_call_usd is not None
    assert report.cost_per_call_usd > 0


async def test_mid_thought_dangling_connectors_detected_and_no_card_spam() -> None:
    from sotto_worker.server.audio import mid_thought

    calls = {c.id: c for c in load_all(DEMO / "calls")}
    mid = calls["mid-thought-continuity"]
    dangling = [ln for ln in mid.lines if ln.speaker == "customer" and ln.expect == "no_card"]
    assert len(dangling) >= 2
    assert all(mid_thought(ln.text) for ln in dangling)

    report = await replay_synthetic([mid], LatencyProfile(seed=42))
    assert report.passed
    assert report.per_call["mid-thought-continuity"].cards <= 3


async def test_quality_judge_scores_arabic_mixed_tech_cards() -> None:
    from replay.quality import judge_card_stub

    score = judge_card_stub(
        card_id="c-ar",
        card_text="نعم، المنصة تدعم ربط CRM و ERP عبر API على بيئة cloud آمنة.",
        turn_text="CRM API cloud ERP?",
        history=["customer: CRM API cloud ERP?"],
    )
    assert score.passed_hard_checks is True
    assert score.coherence >= 4.0


async def test_scenario_06_walkthrough_uses_call_state_with_zero_escalations() -> None:
    """Line 13 suppresses duplicate; Line 14 answers via CallState (1.5M/Nadia) + 0 escalations."""
    import uuid

    from replay.synthetic import _pick
    from sotto_worker.adapters.factory import demo_fake_text
    from sotto_worker.adapters.llm.fake import FakeLLM
    from sotto_worker.clock import FakeClock
    from sotto_worker.contracts import LLMAdapter, TranscriptEvent
    from sotto_worker.pipeline.session import CallSession, Escalation
    from sotto_worker.protocol import CardMessage
    from sotto_worker.router import ModelRouter, RoutingConfig, StageRoute
    from sotto_worker.runtime import build_demo_runtime

    calls = {c.id: c for c in load_all(DEMO / "calls")}
    sc06 = calls["long-call-state-and-no-repeat"]
    clock = FakeClock()
    base = build_demo_runtime(clock, {}, force_fake=True)
    adapters: dict[str, LLMAdapter] = {
        "primary": FakeLLM(
            clock=clock, model="primary", text=demo_fake_text, first_token_ms=120, chunk_ms=10
        ),
        "call_state": FakeLLM(
            clock=clock, model="call_state", text=demo_fake_text, first_token_ms=80, chunk_ms=10
        ),
    }
    router = ModelRouter(
        RoutingConfig(
            stages={
                "suggest": StageRoute("fake", "primary"),
                "call_state": StageRoute("fake", "call_state"),
            }
        ),
        lambda r: _pick(adapters, r),
        clock,
    )
    cards: list[CardMessage] = []
    escs: list[Escalation] = []

    async def on_card(c: CardMessage) -> None:
        cards.append(c)

    async def on_esc(e: Escalation) -> None:
        escs.append(e)

    session = CallSession(
        call_id=str(uuid.uuid4()),
        company=base.company,
        router=router,
        prompts=base.prompts,
        playbook=base.playbook,
        clock=clock,
        on_card=on_card,
        on_escalation=on_esc,
        on_timing=lambda _r: None,
    )
    t = 0
    turn_cards: list[list[CardMessage]] = []
    for line in sc06.lines:
        t += line.gap_ms + line.duration_ms
        await clock.advance(max(t + 350 - clock.now_ms(), 0))
        before = len([c for c in cards if c.seq == 0])
        await session.on_transcript(
            TranscriptEvent(line.speaker, line.text, True, max(t - line.duration_ms, 0), t),
            t0_ms=t,
        )
        await clock.advance(6000)
        t = clock.now_ms() - 350
        turn_cards.append([c for c in cards if c.seq == 0][before:])
    await session.close()

    assert t > 60_000  # scrolled past initial 1.5M/Nadia window
    assert escs == []
    assert turn_cards[-2] == []  # Line 13: repeat service-charges suppressed
    last_card = turn_cards[-1][0]
    assert last_card.source in ("ai", "backup")
    last_text = "".join(c.delta for c in cards if c.card_id == last_card.card_id)
    assert "Nadia" in last_text
    assert "1.5" in last_text


async def test_scenario_07_cards_preserve_embedded_english_tech_terms() -> None:
    import uuid

    from replay.synthetic import _pick, apply_scenario_overrides
    from sotto_worker.adapters.factory import demo_fake_text
    from sotto_worker.adapters.llm.fake import FakeLLM
    from sotto_worker.clock import FakeClock
    from sotto_worker.contracts import TranscriptEvent
    from sotto_worker.pipeline.session import CallSession
    from sotto_worker.protocol import CardMessage
    from sotto_worker.router import ModelRouter, RoutingConfig, StageRoute
    from sotto_worker.runtime import build_demo_runtime

    calls = {c.id: c for c in load_all(DEMO / "calls")}
    sc07 = calls["arabic-mixed-tech"]
    clock = FakeClock()
    base = build_demo_runtime(clock, {}, force_fake=True)
    company, playbook = apply_scenario_overrides(base, sc07)
    llm = FakeLLM(clock=clock, model="m", text=demo_fake_text, first_token_ms=120, chunk_ms=10)
    state_llm = FakeLLM(
        clock=clock, model="call_state", text=demo_fake_text, first_token_ms=80, chunk_ms=10
    )
    router = ModelRouter(
        RoutingConfig(
            stages={
                "suggest": StageRoute("fake", "m"),
                "call_state": StageRoute("fake", "call_state"),
            }
        ),
        lambda r: _pick({"m": llm, "call_state": state_llm}, r),
        clock,
    )
    cards: list[CardMessage] = []

    async def on_card(c: CardMessage) -> None:
        cards.append(c)

    session = CallSession(
        call_id=str(uuid.uuid4()),
        company=company,
        router=router,
        prompts=base.prompts,
        playbook=playbook,
        clock=clock,
        on_card=on_card,
        on_escalation=lambda _e: _noop(),
        on_timing=lambda _r: None,
    )
    t = 0
    for line in sc07.lines:
        t += line.gap_ms + line.duration_ms
        await clock.advance(max(t + 350 - clock.now_ms(), 0))
        await session.on_transcript(
            TranscriptEvent(line.speaker, line.text, True, max(t - line.duration_ms, 0), t),
            t0_ms=t,
        )
        await clock.advance(6000)
        t = clock.now_ms() - 350
    await session.close()

    all_text = "\n".join(
        "".join(c.delta for c in cards if c.card_id == cid)
        for cid in dict.fromkeys(c.card_id for c in cards)
    )
    for term in ("CRM", "API", "ERP", "cloud"):
        assert term in all_text


async def _noop() -> None:
    return None


async def test_overlapped_turn_keeps_stt_final_ms_and_flushes_trailing_overlap() -> None:
    """Overlapped turns keep final_after_t0_ms and final-line overlap flushes cleanly."""
    from sotto_worker.scenarios import Scenario, ScriptLine

    calls = {c.id: c for c in load_all(DEMO / "calls")}
    mid = calls["mid-thought-continuity"]
    mid_rep = await replay_synthetic([mid], LatencyProfile(seed=42))
    assert mid_rep.passed
    assert all(r.stt_final_ms == 350 for r in mid_rep.records)

    # Trailing line sets overlap_next_ms AND violates expectation -> flush must catch it
    trailing = Scenario(
        id="trailing-overlap",
        title="trailing overlap",
        language="en",
        lines=(
            ScriptLine(
                speaker="customer",
                text="We are still comparing options and",
                gap_ms=500,
                duration_ms=1500,
                expect="ai_or_holding",
                overlap_next_ms=5,
            ),
        ),
    )
    bad_rep = await replay_synthetic([trailing], LatencyProfile(seed=42))
    assert bad_rep.unmet_expectations
    assert not bad_rep.passed


def test_scenario_load_validates_expect_and_preserves_falsy_zeros(tmp_path: Path) -> None:
    import json

    from sotto_worker.scenarios import Scenario

    valid = tmp_path / "ok.json"
    valid.write_text(
        json.dumps(
            {
                "id": "z",
                "title": "z",
                "language": "en",
                "lines": [
                    {
                        "speaker": "customer",
                        "text": "Hello",
                        "gap_ms": 100,
                        "duration_ms": 500,
                        "expect": "no_card",
                        "expect_escalations": 0,
                        "overlap_next_ms": 0,
                    }
                ],
            }
        )
    )
    sc = Scenario.load(valid)
    assert sc.lines[0].expect_escalations == 0
    assert sc.lines[0].overlap_next_ms == 0

    for field_name in ("expect", "expect_replay"):
        bad = tmp_path / f"bad-{field_name}.json"
        row = {
            "speaker": "customer",
            "text": "Hi",
            "gap_ms": 100,
            "duration_ms": 500,
            "expect": "no_card",
            field_name: "typo_expectation",
        }
        bad.write_text(json.dumps({"id": "b", "title": "b", "language": "en", "lines": [row]}))
        with pytest.raises(ValueError, match=f"invalid {field_name}"):
            Scenario.load(bad)


def test_replay_evaluators_reject_all_mutant_regressions() -> None:
    """Negative assertions prove evaluators, tracker, language, and CallState fail loudly."""
    import uuid

    from replay.synthetic import (
        RecentCardTracker,
        ReplayReport,
        check_line,
        evaluate_turn,
        finalise_scenario_telemetry,
    )
    from sotto_worker.clock import FakeClock
    from sotto_worker.pipeline.session import CallSession
    from sotto_worker.playbook.index import PlaybookEntry, PlaybookIndex
    from sotto_worker.protocol import CardMessage
    from sotto_worker.router import ModelRouter, RoutingConfig
    from sotto_worker.runtime import build_demo_runtime
    from sotto_worker.scenarios import Scenario, ScriptLine

    zero_uuid = "00000000-0000-0000-0000-000000000000"

    def card(
        cid: str,
        text: str,
        *,
        ctype: str = "answer",
        source: str = "ai",
        presentation: str = "say",
        label: str | None = None,
    ) -> list[CardMessage]:
        payload: dict[str, object] = {
            "v": 1,
            "card_id": str(uuid.uuid5(uuid.NAMESPACE_URL, cid)),
            "call_id": zero_uuid,
            "seq": 0,
            "type": ctype,
            "source": source,
            "presentation": presentation,
            "delta": text,
            "done": True,
        }
        if label is not None:
            payload["label"] = label
        return [CardMessage.model_validate(payload)]

    pb = PlaybookIndex(
        [
            PlaybookEntry(
                id="faq.md#parking",
                kind="faq",
                question="What is the parking allocation?",
                short_answer="One covered bay per apartment.",
                tags=("parking",),
            )
        ]
    )
    sc = Scenario(
        id="neg",
        title="neg",
        language="en",
        lines=(),
        verify_call_state=True,
        verify_no_repeat=True,
    )

    # 1. RecentCardTracker only credits suppression when zero customer cards are emitted
    tracker = RecentCardTracker()
    rep = ReplayReport()
    q_line = ScriptLine("customer", "What is the parking allocation?", 100, 1000, "playbook")
    first = card("c1", "One covered bay per apartment.", source="playbook")
    tracker.record_turn(
        report=rep,
        scenario=sc,
        line=q_line,
        all_cards=first,
        new_cards=first,
        playbook=pb,
        repeat_candidate=False,
    )
    # Emitting holding or paraphrase on a repeat_candidate must NOT count as duplicate suppression
    hold = card("c2", "Checking...", ctype="holding", source="holding")
    tracker.record_turn(
        report=rep,
        scenario=sc,
        line=q_line,
        all_cards=first + hold,
        new_cards=hold,
        playbook=pb,
        repeat_candidate=True,
    )
    assert rep.duplicate_suppressions == 0
    para = card("c3", "Paraphrased parking allocation info.", source="ai")
    tracker.record_turn(
        report=rep,
        scenario=sc,
        line=q_line,
        all_cards=first + para,
        new_cards=para,
        playbook=pb,
        repeat_candidate=True,
    )
    assert rep.duplicate_suppressions == 0
    # True identical duplicate -> duplicate_cards += 1 and unmet expectation
    dup = card("c4", "One covered bay per apartment.", source="playbook")
    tracker.record_turn(
        report=rep,
        scenario=sc,
        line=q_line,
        all_cards=first + dup,
        new_cards=dup,
        playbook=pb,
        repeat_candidate=True,
    )
    assert rep.duplicate_cards == 1
    assert rep.unmet_expectations
    # Zero non-warning cards -> duplicate_suppressions == 1
    tracker.record_turn(
        report=rep,
        scenario=sc,
        line=q_line,
        all_cards=first,
        new_cards=[],
        playbook=pb,
        repeat_candidate=True,
    )
    assert rep.duplicate_suppressions == 1

    # 2. check_line catches no_card/skip, playbook, ai_or_holding, no_safe_answer & warning errors
    rep2 = ReplayReport()
    skip_line = ScriptLine("customer", "Uh huh", 100, 500, "no_card")
    check_line(rep2, sc, skip_line, card("s1", "Unexpected card"), escalations_delta=1)
    assert rep2.skip_expected == 1
    assert rep2.skip_correct == 0
    assert rep2.skip_escalations == 1

    pb_line = ScriptLine(
        "customer",
        "What is the parking allocation?",
        100,
        500,
        "playbook",
        expect_playbook_id="faq.md#parking",
    )
    altered_pb = card("p1", "Altered wording!", source="playbook")
    check_line(rep2, sc, pb_line, altered_pb, all_cards=altered_pb, playbook=pb)

    ai_line = ScriptLine(
        "customer", "When can we walk through?", 100, 500, "ai_or_holding", expect_escalations=0
    )
    check_line(rep2, sc, ai_line, card("a1", "Tomorrow."), escalations_delta=1)

    nsa_line = ScriptLine(
        "customer", "What SLA credit?", 100, 500, "no_safe_answer", expect_escalations=1
    )
    check_line(
        rep2,
        sc,
        nsa_line,
        card("n1", "Holding", ctype="holding", source="holding"),
        escalations_delta=0,
    )

    warn_line = ScriptLine(
        "agent",
        "20% off!",
        100,
        500,
        "no_card",
        expect_replay="warning",
        simulate_policy_watch_failure=True,
    )
    check_line(
        rep2,
        sc,
        warn_line,
        card(
            "w1",
            "Caution",
            ctype="warning",
            source="ai",
            presentation="warning",
            label="Policy caution",
        ),
    )
    warn_verified_line = ScriptLine(
        "agent", "20% off!", 100, 500, "no_card", expect_replay="warning"
    )
    check_line(
        rep2,
        sc,
        warn_verified_line,
        card(
            "w2",
            "Caution",
            ctype="warning",
            source="ai",
            presentation="warning",
            label="Unverified policy caution",
        ),
    )
    assert len(rep2.unmet_expectations) == 6

    # 3. CallState retention failure when "Budget Unknown" lacks "1.5" or "Nadia"
    clock = FakeClock()
    base = build_demo_runtime(clock, {}, force_fake=True)
    router = ModelRouter(RoutingConfig(stages={}), lambda _r: _unused(), clock)
    session = CallSession(
        call_id=str(uuid.uuid4()),
        company=base.company,
        router=router,
        prompts=base.prompts,
        playbook=pb,
        clock=clock,
        on_card=lambda _c: _noop(),
        on_escalation=lambda _e: _noop(),
        on_timing=lambda _r: None,
    )
    session._call_state._state = "Qualification: Budget Unknown | Authority Unknown"
    session._sticky_language = "en"
    rep3 = ReplayReport()
    finalise_scenario_telemetry(
        report=rep3,
        scenario=sc,
        session=session,
        scenario_records=[],
        scenario_pw_records=[],
        llm_turn_records=[],
        call_state_updates=1,
        providers_down=False,
    )
    assert any("<call_state>" in msg for msg in rep3.unmet_expectations)

    # 4. evaluate_turn sticky language mismatch fails without mutating session._sticky_language
    ar_line = ScriptLine("customer", "Hello", 100, 500, "any", expect_language="ar")
    evaluate_turn(
        report=rep3,
        scenario=sc,
        line=ar_line,
        idx=0,
        session=session,
        playbook=pb,
        all_cards=[],
        new_cards=[],
        escalations_delta=0,
    )
    assert rep3.sticky_language_failures == 1


def _unused() -> NoReturn:
    raise AssertionError("should not build adapter")


def test_cost_estimate_warns_and_returns_none_when_suggest_unpriced(
    caplog: pytest.LogCaptureFixture,
) -> None:
    import logging

    from replay.cost import estimate_per_call_token_cost
    from replay.synthetic import ReplayReport
    from sotto_worker.cloud.metering.prices import PriceTable
    from sotto_worker.router import RoutingConfig, StageRoute
    from sotto_worker.runtime import SEED
    from sotto_worker.server.catalog import Catalog
    from sotto_worker.telemetry import CardTimingRecord

    table = PriceTable.load()
    catalog = Catalog.load(SEED / "models" / "providers.yaml")
    default_cfg = RoutingConfig.load(SEED / "models" / "default.yaml")
    unpriced_cfg = RoutingConfig(
        stages={
            **default_cfg.stages,
            "suggest": StageRoute(
                provider="openai_compatible",
                model="unpriced-custom-model",
                base_url="https://api.groq.com/openai/v1",
                api_key_env="GROQ_API_KEY",
            ),
        }
    )
    rep = ReplayReport(
        records=[
            CardTimingRecord(
                call_id="c1",
                card_id="card-1",
                company_id="comp-1",
                turn_kind="question",
                source="ai",
                t0_ms=0,
                stt_final_ms=350,
                lookup_ms=1,
                first_token_ms=200,
                first_delta_ms=550,
                total_ms=600,
                prompt_tokens=400,
                completion_tokens=40,
            )
        ]
    )
    assert estimate_per_call_token_cost(rep, table, catalog, default_cfg, calls=0) is None
    with caplog.at_level(logging.WARNING):
        res = estimate_per_call_token_cost(rep, table, catalog, unpriced_cfg, calls=1)
    assert res is None
    assert "no prices.yaml entry" in caplog.text


def test_cost_estimate_warns_and_returns_none_when_aux_stage_unpriced_and_skips_fake(
    caplog: pytest.LogCaptureFixture,
) -> None:
    import logging

    from replay.cost import estimate_per_call_token_cost
    from replay.synthetic import ReplayReport
    from sotto_worker.cloud.metering.prices import PriceTable
    from sotto_worker.router import RoutingConfig, StageRoute
    from sotto_worker.runtime import SEED
    from sotto_worker.server.catalog import Catalog
    from sotto_worker.telemetry import CardTimingRecord

    table = PriceTable.load()
    catalog = Catalog.load(SEED / "models" / "providers.yaml")
    default_cfg = RoutingConfig.load(SEED / "models" / "default.yaml")
    unpriced_route = StageRoute(
        provider="openai_compatible",
        model="unpriced-custom-model",
        base_url="https://api.groq.com/openai/v1",
        api_key_env="GROQ_API_KEY",
    )
    rep = ReplayReport(
        records=[
            CardTimingRecord(
                call_id="c1",
                card_id="card-1",
                company_id="comp-1",
                turn_kind="question",
                source="ai",
                t0_ms=0,
                stt_final_ms=350,
                lookup_ms=1,
                first_token_ms=200,
                first_delta_ms=550,
                total_ms=600,
                prompt_tokens=400,
                completion_tokens=40,
            )
        ],
        llm_usage={"call_state": [1, 400, 80]},
    )

    for stage in ("call_state", "quality_judge", "suggest_backup", "summary"):
        caplog.clear()
        cfg = RoutingConfig(stages={**default_cfg.stages, stage: unpriced_route})
        with caplog.at_level(logging.WARNING):
            res = estimate_per_call_token_cost(rep, table, catalog, cfg, calls=1)
        assert res is None, stage
        assert "no prices.yaml entry" in caplog.text
        assert stage in caplog.text

    # Fake routes have zero vendor cost and are skipped cleanly
    fake_aux_cfg = RoutingConfig(
        stages={
            **default_cfg.stages,
            "call_state": StageRoute(provider="fake", model="fake-call-state"),
        }
    )
    fake_aux_cost = estimate_per_call_token_cost(rep, table, catalog, fake_aux_cfg, calls=1)
    assert fake_aux_cost is not None
    assert fake_aux_cost > 0

    # Unset suggest route still warns and returns None
    caplog.clear()
    with caplog.at_level(logging.WARNING):
        res_unset = estimate_per_call_token_cost(
            rep, table, catalog, RoutingConfig(stages={}), calls=1
        )
    assert res_unset is None
    assert "suggest route unset" in caplog.text


# --- D-159 pace bar ---------------------------------------------------------------------------


def test_pace_profiles_keep_step_3_as_today_and_the_chosen_wait_outside_r1() -> None:
    from replay.__main__ import pace_profile

    today = LatencyProfile(seed=42)
    step3 = pace_profile(42, 3)
    assert (step3.final_after_t0_ms, step3.pace_wait_ms, step3.min_card_ms) == (
        today.final_after_t0_ms,
        0,
        0,
    )
    fast, slow = pace_profile(42, 1), pace_profile(42, 5)
    assert (fast.pace_wait_ms, fast.final_after_t0_ms) == (0, today.final_after_t0_ms - 70)
    assert (slow.pace_wait_ms, slow.final_after_t0_ms) == (840, today.final_after_t0_ms)
    assert slow.min_card_ms == 9000


def test_dwell_simulation_matches_the_client_engine_rules() -> None:
    from replay.synthetic import simulate_dwell

    assert simulate_dwell([(0, "a", "answer"), (100, "b", "answer")], 0) == ([], 0)
    # b waits behind a; c replaces b while waiting; the holding line and a's own turn never wait.
    events = [
        (0, "a", "answer"),
        (1000, "b", "answer"),
        (2000, "c", "answer"),
        (2500, "a", "answer"),
        (5000, "d", "holding"),
    ]
    waits, dropped = simulate_dwell(events, 4000)
    assert dropped == 1
    assert waits == [2000]  # c shown at 4000, 2000 ms after it arrived


async def test_slow_pace_replay_still_meets_r1_and_reports_pace() -> None:
    from replay.__main__ import pace_profile
    from replay.synthetic import format_report

    profile = pace_profile(7, 5)
    report = await replay_synthetic(load_all(DEMO / "calls"), profile)
    assert report.summary.p95_ms <= 1500
    assert report.agent_triggered == 0
    assert "Pace step 5: pace_wait_ms 840 (outside R1, D-159)" in format_report(report, profile)


def test_engine_config_defaults_carry_the_pace_table() -> None:
    from sotto_worker.company import DEFAULT_PACE, default_engine_config

    pace = default_engine_config()["pace"]
    assert pace == DEFAULT_PACE
    assert pace is not DEFAULT_PACE
    assert pace["steps"][pace["default_step"] - 1] == {"multiplier": 1.0, "min_card_ms": 0}


# --- D-165 card hold/release replay ------------------------------------------------------------


async def test_immediate_tick_hold_replay_keeps_card_count_and_r1_latency() -> None:
    from replay.synthetic import format_report

    profile = LatencyProfile(seed=7, got_it_delay_ms=0, card_release="got_it")
    report = await replay_synthetic(load_all(DEMO / "calls"), profile)
    assert report.passed, report.unmet_expectations
    assert report.cards >= 10
    assert report.summary.p95_ms <= 1500
    assert report.hold_waits == []
    # Every customer-speech card was held, and the simulated agent ticked each one as it showed.
    assert report.hold_releases == report.cards
    assert (
        f"Card hold (got_it, delay 0 ms): {report.cards} card(s) released by Got it, 0 turns queued"
    ) in format_report(report, profile)


async def test_ten_second_agent_wait_replay_queues_turns_and_meets_r1_from_release() -> None:
    from replay.synthetic import format_report, replay_hold_wait_drill

    drill = await replay_hold_wait_drill(seed=42)
    assert drill.passed is True
    assert drill.cards == 2
    assert drill.no_replacement_during_hold is True
    assert drill.queued_combined is True
    assert drill.hold_wait_ms >= 6500
    assert drill.card2_first_delta_ms <= 1500
    assert drill.p95_ms <= 1500

    # Multi-scenario delayed-hold replay (10 s agent wait) records hold_wait_ms and keeps R1/R4.
    calls = [c for c in load_all(DEMO / "calls") if c.id in ("price-objection", "hard-questions")]
    delayed = LatencyProfile(seed=42, got_it_delay_ms=10_000, card_release="got_it")
    report = await replay_synthetic(calls, delayed)
    assert report.agent_triggered == 0
    assert report.cards >= 2
    assert report.hold_waits
    assert all(w > 0 for w in report.hold_waits)
    assert report.summary.p95_ms <= 1500
    rendered = format_report(report, delayed)
    assert "Card hold (got_it, delay 10000 ms):" in rendered
    assert "queued turn(s) waited" in rendered


def test_cli_runs_and_reports_the_ten_second_hold_wait_drill(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert main(["--all", "--calls-dir", str(tmp_path)]) == 0
    out = capsys.readouterr().out
    assert "D-165 10s hold-wait drill:" in out
    assert "hold_wait_ms" in out
    assert "queued combined=True: PASS" in out
