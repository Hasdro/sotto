"""Replay harness (P2.8). Real golden calls need audio + STT; until they exist the synthetic
replay over seed/demo/calls exercises the whole pipeline on a fake clock."""

from pathlib import Path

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
    assert "1.5" in state_text or "budget" in state_text.lower()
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
