"""Synthetic replay: scripted text calls through the real pipeline on a fake clock.

What it measures: everything after the final transcript (trigger, playbook, prompt, router race,
holding line, streaming, CallStateUpdater, agent_policy_watch, anti-repeat), plus a fixed
simulated delay for end-of-turn + final STT. What it does NOT measure: real STT, network, or real
model latency (`pnpm replay:live` uses real models). Every report says SYNTHETIC so nobody
mistakes it for the golden-call gate (R1 acceptance).
"""

from __future__ import annotations

import asyncio
import random
import uuid
from collections import deque
from collections.abc import AsyncIterator, Mapping, Sequence
from dataclasses import dataclass, field
from functools import partial
from typing import Any

from replay.cost import estimate_per_call_token_cost
from replay.quality import QualityReport, format_quality_report, judge_card_stub
from sotto_worker.adapters.factory import demo_fake_text
from sotto_worker.clock import Clock, FakeClock
from sotto_worker.cloud.metering.prices import PriceTable
from sotto_worker.company import CompanyProfile, format_company_dna, normalize_dna
from sotto_worker.contracts import (
    LLMAdapter,
    LLMChunk,
    LLMRequest,
    LLMUsage,
    ModelCapabilities,
    TranscriptEvent,
)
from sotto_worker.pipeline.policy_watch import UNVERIFIED_WARNING_LABELS
from sotto_worker.pipeline.session import CallSession, Escalation
from sotto_worker.pipeline.verdict import split_why
from sotto_worker.playbook.index import CONFIDENT, PlaybookEntry, PlaybookIndex
from sotto_worker.protocol import CardMessage
from sotto_worker.router import ModelRouter, RoutingConfig, StageRoute
from sotto_worker.runtime import SEED, Runtime, build_demo_runtime
from sotto_worker.scenarios import Scenario, ScriptLine
from sotto_worker.server.catalog import Catalog
from sotto_worker.telemetry import CardTimingRecord, LatencySummary, percentile, summarise

R1_P95_MS = 1500
SOURCES = ("playbook", "ai", "backup", "holding")


@dataclass(frozen=True)
class LatencyProfile:
    seed: int = 42
    final_after_t0_ms: int = 350  # end-of-turn 250 + final STT 100 (ARCHITECTURE §4)
    primary_p50_ms: int = 380
    backup_p50_ms: int = 420
    spread: float = 0.45  # lognormal sigma: a long tail, so some turns hit the backup race
    chunk_ms: int = 25
    providers_down: bool = False  # every model call fails: the agent must still see a card
    # D-159 pace bar: the step replayed, its chosen extra wait (outside R1) and card dwell.
    pace_step: int = 3
    pace_wait_ms: int = 0
    min_card_ms: int = 0
    # D-165: the simulated agent ticks "Got it" this long after each card shows (0 = right after
    # it shows, which keeps the card count comparable with a replay without hold).
    got_it_delay_ms: int = 0
    card_release: str = "got_it"


class ProvidersDown(RuntimeError):
    pass


class _JitterLLM:
    """Fake model whose first-token latency is drawn per request and tracks prefix cache hits."""

    provider = "fake"

    def __init__(
        self,
        clock: Clock,
        rng: random.Random,
        p50_ms: int,
        spread: float,
        chunk_ms: int,
        down: bool = False,
    ) -> None:
        self._down = down
        self.model = f"jitter-{p50_ms}"
        self.capabilities = ModelCapabilities(streaming=True, prompt_caching=True)
        self._clock, self._rng, self._p50, self._spread, self._chunk = (
            clock,
            rng,
            p50_ms,
            spread,
            chunk_ms,
        )
        self._seen_prefixes: set[str] = set()
        self.requests = 0
        self.in_chars = 0
        self.out_chars = 0
        self.last_user_content = ""

    async def warm(self) -> None:
        return None

    async def stream(self, req: LLMRequest) -> AsyncIterator[LLMChunk]:
        self.requests += 1
        self.last_user_content = req.messages[-1].content if req.messages else ""
        msg_chars = sum(len(m.content) for m in req.messages)
        self.in_chars += len(req.system) + msg_chars
        await self._clock.sleep(self._rng.lognormvariate(0, self._spread) * self._p50)
        if self._down:
            raise ProvidersDown("simulated outage")
        text = demo_fake_text(req)
        self.out_chars += len(text)
        prefix = req.cacheable_prefix or req.system
        sys_tok = max(1, len(prefix) // 4) if prefix else 0
        usr_tok = max(1, (len(req.system) - len(prefix) + msg_chars) // 4)
        total_prompt = sys_tok + usr_tok
        cached = sys_tok if prefix and prefix in self._seen_prefixes else 0
        if prefix:
            self._seen_prefixes.add(prefix)
        words = text.split(" ")
        for i, word in enumerate(words):
            if i:
                await self._clock.sleep(self._chunk)
            yield LLMChunk(text=word if i == 0 else f" {word}")
        yield LLMChunk(
            text="",
            usage=LLMUsage(
                prompt_tokens=total_prompt,
                completion_tokens=max(1, len(words) * 2),
                cached_tokens=cached,
                cache_read_input_tokens=cached,
                cache_creation_input_tokens=0 if cached else sys_tok,
            ),
        )


class PolicyFailureProxy:
    """Adapter wrapper allowing a scripted turn to simulate Stage-2 policy_watch failure."""

    def __init__(self, inner: LLMAdapter) -> None:
        self._inner = inner
        self.provider = inner.provider
        self.model = inner.model
        self.capabilities = inner.capabilities
        self.fail_next = False

    async def warm(self) -> None:
        await self._inner.warm()

    async def stream(self, req: LLMRequest) -> AsyncIterator[LLMChunk]:
        if self.fail_next:
            self.fail_next = False
            raise ProvidersDown("simulated policy_watch Stage-2 verification failure")
        async for chunk in self._inner.stream(req):
            yield chunk


def _pick(adapters: dict[str, LLMAdapter], route: StageRoute) -> LLMAdapter:
    return adapters[route.model]


@dataclass
class ReplayReport:
    # D-159: how long new cards waited behind a shown one at this pace step, and how many a
    # newer waiting card replaced before they were shown.
    dwell_waits: list[int] = field(default_factory=list)
    dwell_superseded: int = 0
    # D-165: hold wait durations (ms) recorded when queued customer turns release on "Got it",
    # and how many held cards the simulated agent released.
    hold_waits: list[int] = field(default_factory=list)
    hold_releases: int = 0
    cards: int = 0
    agent_triggered: int = 0
    unmet_expectations: list[str] = field(default_factory=list)
    per_call: dict[str, LatencySummary] = field(default_factory=dict)
    records: list[CardTimingRecord] = field(default_factory=list)
    policy_watch_records: list[CardTimingRecord] = field(default_factory=list)
    escalations: int = 0
    # Top-1 playbook score of each customer turn that got a card (T-033: matching quality).
    top1_scores: list[float] = field(default_factory=list)
    # W4-COST: what the calls would bill. Per stage: [requests, input chars, output chars].
    llm_usage: dict[str, list[int]] = field(default_factory=dict)
    call_ms: int = 0
    quality: QualityReport = field(default_factory=QualityReport)
    # Slice 8 anti-nonsense, state, policy watch, language & prefix-cache telemetry
    skip_expected: int = 0
    skip_correct: int = 0
    skip_escalations: int = 0
    duplicate_suppressions: int = 0
    duplicate_cards: int = 0
    call_state_updates: int = 0
    final_call_states: dict[str, str] = field(default_factory=dict)
    policy_watch_verified: int = 0
    policy_watch_failsafe: int = 0
    sticky_language_checks: int = 0
    sticky_language_failures: int = 0
    cache_prompt_tokens_2_plus: int = 0
    cache_hit_tokens_2_plus: int = 0
    cache_prompt_tokens_total: int = 0
    cache_hit_tokens_total: int = 0
    cost_per_call_usd: float | None = None

    @property
    def summary(self) -> LatencySummary:
        if not self.records:
            return LatencySummary(0, 0, 0, 0)
        return summarise(self.records)

    @property
    def skip_accuracy(self) -> float:
        return self.skip_correct / self.skip_expected if self.skip_expected > 0 else 1.0

    @property
    def cache_hit_ratio_2_plus(self) -> float:
        if self.cache_prompt_tokens_2_plus <= 0:
            return 0.0
        return self.cache_hit_tokens_2_plus / self.cache_prompt_tokens_2_plus

    @property
    def passed(self) -> bool:
        return (
            self.agent_triggered == 0
            and not self.unmet_expectations
            and self.duplicate_cards == 0
            and self.skip_escalations == 0
            and (not self.records or self.summary.p95_ms <= R1_P95_MS)
            and self.quality.passed
        )


def apply_scenario_overrides(
    base: Runtime,
    scenario: Scenario,
    *,
    backup_disabled: Sequence[str] = (),
) -> tuple[CompanyProfile, PlaybookIndex]:
    """Apply scenario-level DNA, language, engine_config, and playbook fixtures."""
    company = base.company
    changes: dict[str, Any] = {}
    if scenario.card_language:
        changes["card_language"] = scenario.card_language
    if scenario.dna_fields:
        norm_fields = normalize_dna(scenario.dna_fields)
        changes["dna_fields"] = norm_fields
        changes["dna"] = scenario.dna or format_company_dna(norm_fields)
    elif scenario.dna:
        changes["dna"] = scenario.dna
    if scenario.engine_config:
        merged = dict(company.engine_config)
        for key, value in scenario.engine_config.items():
            if isinstance(value, dict) and isinstance(merged.get(key), dict):
                merged[key] = {**merged[key], **value}
            else:
                merged[key] = value
        changes["engine_config"] = merged
    if backup_disabled:
        changes["backup_disabled"] = tuple({*company.backup_disabled, *backup_disabled})
    if changes:
        company = company.with_overrides(**changes)

    if scenario.playbook:
        entries = [
            PlaybookEntry(
                id=str(item["id"]),
                kind=str(item.get("kind", "faq")),
                question=str(item["question"]),
                short_answer=str(item["short_answer"]),
                details=str(item.get("details", "")),
                follow_up=str(item.get("follow_up", "")),
                tags=tuple(str(t) for t in item.get("tags", ())),
            )
            for item in scenario.playbook
        ]
        playbook = PlaybookIndex(entries)
    else:
        playbook = base.playbook
    return company, playbook


class RecentCardTracker:
    """Mirrors CallSession's rolling 3-card anti-repeat window for replay telemetry."""

    def __init__(self, maxlen: int = 3) -> None:
        self._texts: deque[str] = deque(maxlen=maxlen)
        self._topics: deque[str] = deque(maxlen=maxlen)

    def is_repeat_candidate(self, line: ScriptLine, playbook: PlaybookIndex) -> bool:
        if line.speaker != "customer":
            return False
        hit = playbook.lookup(line.text)
        if hit is None:
            return False
        return (
            hit.entry.id in self._topics or hit.entry.short_answer.strip().casefold() in self._texts
        )

    def record_turn(
        self,
        *,
        report: ReplayReport,
        scenario: Scenario,
        line: ScriptLine,
        all_cards: Sequence[CardMessage],
        new_cards: Sequence[CardMessage],
        playbook: PlaybookIndex,
        repeat_candidate: bool,
    ) -> None:
        emitted_texts: list[tuple[str, str | None]] = []
        for nc in new_cards:
            if nc.type in ("holding", "warning"):
                continue
            full_text = "".join(c.delta for c in all_cards if c.card_id == nc.card_id)
            main_text, _ = split_why(full_text)
            norm = " ".join(main_text.split()).strip().casefold()
            if not norm:
                continue
            if norm in self._texts:
                report.duplicate_cards += 1
                if scenario.verify_no_repeat:
                    report.unmet_expectations.append(
                        f"{scenario.id}: duplicate card emitted for {line.text[:40]!r}"
                    )
            topic_id = None
            if nc.source == "playbook":
                hit = playbook.lookup(line.text)
                if hit is not None:
                    topic_id = hit.entry.id
            emitted_texts.append((norm, topic_id))

        suppressed = not any(c.type != "warning" for c in new_cards)
        if repeat_candidate and suppressed:
            report.duplicate_suppressions += 1

        for norm, topic_id in emitted_texts:
            self._texts.append(norm)
            if topic_id:
                self._topics.append(topic_id)


def _card_full_text(all_cards: Sequence[CardMessage], card_id: str) -> str:
    return "".join(c.delta for c in all_cards if c.card_id == card_id)


def evaluate_turn(
    *,
    report: ReplayReport,
    scenario: Scenario,
    line: ScriptLine,
    idx: int,
    session: CallSession,
    playbook: PlaybookIndex,
    all_cards: Sequence[CardMessage],
    new_cards: Sequence[CardMessage],
    escalations_delta: int,
    providers_down: bool = False,
) -> None:
    """Evaluate expectations, R4, SKIP accuracy, warning fail-safe, sticky lang, and C7 quality."""
    check_line(
        report,
        scenario,
        line,
        new_cards,
        all_cards=all_cards,
        playbook=playbook,
        escalations_delta=escalations_delta,
        providers_down=providers_down,
    )
    customer_cards = [c for c in new_cards if c.type != "warning"]
    record_match(report, playbook, line, customer_cards)

    expected_lang = line.expect_language or scenario.expected_language
    if line.speaker == "customer" and expected_lang:
        report.sticky_language_checks += 1
        resolved = (
            session.company.card_language
            if session.company.card_language in ("en", "ar")
            else session._sticky_language
        )
        if resolved != expected_lang:
            report.sticky_language_failures += 1
            report.unmet_expectations.append(
                f"{scenario.id}: {line.text[:40]!r} expected language {expected_lang!r}, "
                f"got {resolved!r}"
            )
        elif expected_lang == "ar" and not providers_down:
            for nc in customer_cards:
                if nc.source in ("playbook", "ai", "backup"):
                    txt = _card_full_text(all_cards, nc.card_id)
                    if not any("\u0600" <= ch <= "\u06ff" for ch in txt):
                        report.sticky_language_failures += 1
                        report.unmet_expectations.append(
                            f"{scenario.id}: Arabic card missing Arabic script: {txt!r}"
                        )

    if line.speaker == "customer":
        history_lines = [f"{ln.speaker}: {ln.text}" for ln in scenario.lines[: idx + 1]]
        for nc in customer_cards:
            if nc.source in ("ai", "backup"):
                report.quality.scores.append(
                    judge_card_stub(
                        card_id=nc.card_id,
                        card_text=_card_full_text(all_cards, nc.card_id),
                        turn_text=line.text,
                        history=history_lines,
                    )
                )


def record_evaluated_turn(
    *,
    report: ReplayReport,
    scenario: Scenario,
    line: ScriptLine,
    idx: int,
    session: CallSession,
    playbook: PlaybookIndex,
    tracker: RecentCardTracker,
    all_cards: Sequence[CardMessage],
    new_cards: Sequence[CardMessage],
    escalations_delta: int,
    repeat_candidate: bool,
    providers_down: bool = False,
) -> None:
    """Evaluate one finished turn and update recent-card anti-repeat tracking."""
    evaluate_turn(
        report=report,
        scenario=scenario,
        line=line,
        idx=idx,
        session=session,
        playbook=playbook,
        all_cards=all_cards,
        new_cards=new_cards,
        escalations_delta=escalations_delta,
        providers_down=providers_down,
    )
    tracker.record_turn(
        report=report,
        scenario=scenario,
        line=line,
        all_cards=all_cards,
        new_cards=new_cards,
        playbook=playbook,
        repeat_candidate=repeat_candidate,
    )


def flush_pending_check(
    *,
    pending: tuple[int, ScriptLine, int, int, int, bool],
    end_cards: int,
    end_esc: int,
    end_recs: int,
    report: ReplayReport,
    scenario: Scenario,
    session: CallSession,
    playbook: PlaybookIndex,
    tracker: RecentCardTracker,
    cards: Sequence[CardMessage],
    scenario_records: Sequence[CardTimingRecord],
    llm_turn_records: list[CardTimingRecord],
    providers_down: bool = False,
) -> None:
    """Evaluate a deferred overlapped turn once the interrupting turn settles."""
    p_idx, p_line, p_before_cards, p_before_esc, p_before_recs, p_repeat = pending
    p_new = [c for c in cards if c.seq == 0][p_before_cards:end_cards]
    record_evaluated_turn(
        report=report,
        scenario=scenario,
        line=p_line,
        idx=p_idx,
        session=session,
        playbook=playbook,
        tracker=tracker,
        all_cards=cards,
        new_cards=p_new,
        escalations_delta=end_esc - p_before_esc,
        repeat_candidate=p_repeat,
        providers_down=providers_down,
    )
    llm_turn_records.extend(
        r for r in scenario_records[p_before_recs:end_recs] if r.source in ("ai", "backup")
    )


def finalise_scenario_telemetry(
    *,
    report: ReplayReport,
    scenario: Scenario,
    session: CallSession,
    scenario_records: Sequence[CardTimingRecord],
    scenario_pw_records: Sequence[CardTimingRecord],
    llm_turn_records: Sequence[CardTimingRecord],
    call_state_updates: int,
    providers_down: bool,
) -> None:
    """Fold per-scenario records, CallState retention, and turns 2..N prefix-cache metrics."""
    report.call_state_updates += call_state_updates
    report.final_call_states[scenario.id] = session.call_state
    if scenario.verify_call_state and not providers_down:
        state_low = session.call_state.lower()
        if not state_low or "1.5" not in state_low or "nadia" not in state_low:
            report.unmet_expectations.append(
                f"{scenario.id}: <call_state> did not retain early budget/authority facts"
            )
    report.policy_watch_records += scenario_pw_records
    report.records += scenario_records
    report.cards += len(scenario_records)
    if scenario_records:
        report.per_call[scenario.id] = summarise(scenario_records)

    for idx, rec in enumerate(llm_turn_records):
        cached = max(rec.cached_tokens, rec.cache_read_input_tokens)
        report.cache_prompt_tokens_total += rec.prompt_tokens
        report.cache_hit_tokens_total += cached
        if idx >= 1 and rec.prompt_tokens > 0:
            report.cache_prompt_tokens_2_plus += rec.prompt_tokens
            report.cache_hit_tokens_2_plus += cached


def populate_report_cost(report: ReplayReport, config: RoutingConfig, calls: int) -> None:
    """Attach estimated USD per-call token cost from seed prices."""
    if calls <= 0:
        return
    table = PriceTable.load()
    catalog = Catalog.load(SEED / "models" / "providers.yaml")
    report.cost_per_call_usd = estimate_per_call_token_cost(report, table, catalog, config, calls)


async def _advance_with_hold(
    clock: FakeClock,
    session: CallSession,
    until_ms: int,
    release_slot: list[int | None],
) -> None:
    """Advance `clock` to `until_ms`, ticking `session.got_it()` whenever a hold delay expires."""
    step_ms = 50
    while clock.now_ms() < until_ms:
        rel = release_slot[0]
        if rel is not None and rel <= clock.now_ms():
            await session.got_it()
            continue
        stop_at = min(until_ms, rel) if rel is not None else until_ms
        chunk = min(step_ms, max(stop_at - clock.now_ms(), 1))
        await clock.advance(chunk)
    rel = release_slot[0]
    if rel is not None and rel <= clock.now_ms():
        await session.got_it()


async def replay_synthetic(
    scenarios: Sequence[Scenario],
    profile: LatencyProfile,
    *,
    holding_line: bool = True,
    vertical: Mapping[str, Any] | None = None,
) -> ReplayReport:
    """`holding_line=False` measures the model path alone (to prove a slow model fails R1)."""
    report = ReplayReport()
    for scenario in scenarios:
        clock = FakeClock()
        rng = random.Random(f"{profile.seed}:{scenario.id}")  # noqa: S311 - latency simulation, not security
        base = build_demo_runtime(clock, {}, force_fake=True)
        company, playbook = apply_scenario_overrides(base, scenario)
        if profile.card_release != company.card_release:
            company = company.with_overrides(card_release=profile.card_release)
        primary = _JitterLLM(
            clock,
            rng,
            profile.primary_p50_ms,
            profile.spread,
            profile.chunk_ms,
            profile.providers_down,
        )
        backup_rng = random.Random(f"{profile.seed}:{scenario.id}:backup")  # noqa: S311 - independent backup jitter
        backup = _JitterLLM(
            clock,
            backup_rng,
            profile.backup_p50_ms,
            profile.spread,
            profile.chunk_ms,
            profile.providers_down,
        )
        state_rng = random.Random(f"{profile.seed}:{scenario.id}:call_state")  # noqa: S311 - background simulation
        call_state_llm = _JitterLLM(clock, state_rng, 250, 0.1, 20, profile.providers_down)
        pw_rng = random.Random(f"{profile.seed}:{scenario.id}:policy_watch")  # noqa: S311 - Stage-2 verifier sim
        pw_inner = _JitterLLM(clock, pw_rng, 180, 0.1, 15, profile.providers_down)
        pw_proxy = PolicyFailureProxy(pw_inner)

        config = RoutingConfig(
            stages={
                "suggest": StageRoute(provider="fake", model="primary", first_token_ms=700),
                "suggest_backup": StageRoute(provider="fake", model="backup", first_token_ms=700),
                "call_state": StageRoute(provider="fake", model="call_state"),
                "quality_judge": StageRoute(provider="fake", model="quality_judge"),
            }
        )
        adapters: dict[str, LLMAdapter] = {
            "primary": primary,
            "backup": backup,
            "call_state": call_state_llm,
            "quality_judge": pw_proxy,
        }
        router = ModelRouter(config, partial(_pick, adapters), clock)
        cards: list[CardMessage] = []
        scenario_records: list[CardTimingRecord] = []
        scenario_pw_records: list[CardTimingRecord] = []
        escalations: list[Escalation] = []
        call_state_updates = 0
        hold_release_at: list[int | None] = [None]
        held_id: list[str | None] = [None]
        releases: list[int] = [0]
        session_ref: list[CallSession] = []
        ticks: set[asyncio.Task[bool]] = set()

        shown_at: list[tuple[int, str | None, str]] = []

        async def on_card(
            card: CardMessage,
            sink: list[CardMessage] = cards,
            seen: list[tuple[int, str | None, str]] = shown_at,
            clk: FakeClock = clock,
        ) -> None:
            sink.append(card)
            if card.seq == 0:
                turn = card.turn_id.root if card.turn_id is not None else None
                seen.append((clk.now_ms(), turn, card.type))

        async def on_escalation(e: Escalation, sink: list[Escalation] = escalations) -> None:
            sink.append(e)

        def on_timing(
            rec: CardTimingRecord,
            cust_sink: list[CardTimingRecord] = scenario_records,
            pw_sink: list[CardTimingRecord] = scenario_pw_records,
        ) -> None:
            if rec.turn_kind == "agent_policy_watch":
                pw_sink.append(rec)
            else:
                cust_sink.append(rec)

        async def on_call_state(_state: str) -> None:
            nonlocal call_state_updates
            call_state_updates += 1

        async def on_hold_state(
            card_id: str,
            held: bool,
            _customer_said_more: bool,
            release_slot: list[int | None] = hold_release_at,
            held_now: list[str | None] = held_id,
            released: list[int] = releases,
            owner: list[CallSession] = session_ref,
            pending_ticks: set[asyncio.Task[bool]] = ticks,
            clk: FakeClock = clock,
        ) -> None:
            if not held:
                release_slot[0] = None
                held_now[0] = None
                released[0] += 1
                return
            if held_now[0] == card_id:
                return  # same card ("customer said more"): the agent's tick time stays
            held_now[0] = card_id
            if profile.got_it_delay_ms > 0:
                release_slot[0] = clk.now_ms() + profile.got_it_delay_ms
                return
            # The agent ticks right after the card shows, at the same instant on the fake clock.
            tick = asyncio.create_task(owner[0].got_it(card_id))
            pending_ticks.add(tick)
            tick.add_done_callback(pending_ticks.discard)

        session = CallSession(
            call_id=str(uuid.uuid5(uuid.NAMESPACE_URL, f"sotto-replay:{scenario.id}")),
            company=company,
            router=router,
            prompts=base.prompts,
            playbook=playbook,
            clock=clock,
            on_card=on_card,
            on_escalation=on_escalation,
            on_timing=on_timing,
            context_brief=scenario.context_brief,
            game_plan=scenario.game_plan,
            vertical=vertical,
            on_call_state=on_call_state,
            card_hold_enabled=True,
            on_hold_state=on_hold_state,
        )
        session_ref.append(session)
        if not holding_line:
            session.holding_at_ms = 10**9  # model path only

        tracker = RecentCardTracker()
        llm_turn_records: list[CardTimingRecord] = []
        t = 0
        overlapped = False
        pending_check: tuple[int, ScriptLine, int, int, int, bool] | None = None

        if profile.got_it_delay_ms > 0:
            for line in scenario.lines:
                t += line.gap_ms + line.duration_ms
                target_ms = t + profile.final_after_t0_ms
                await _advance_with_hold(clock, session, target_ms, hold_release_at)
                if line.simulate_policy_watch_failure:
                    pw_proxy.fail_next = True
                before_non_warn = len([c for c in cards if c.seq == 0 and c.type != "warning"])
                event = TranscriptEvent(
                    speaker=line.speaker,
                    text=line.text,
                    final=True,
                    start_ms=max(t - line.duration_ms, 0),
                    end_ms=t,
                )
                await session.on_transcript(event, t0_ms=t)
                if line.speaker == "agent":
                    after_non_warn = len([c for c in cards if c.seq == 0 and c.type != "warning"])
                    report.agent_triggered += max(0, after_non_warn - before_non_warn)
            if hold_release_at[0] is None:
                await clock.advance(6000)
            if hold_release_at[0] is not None:
                await _advance_with_hold(clock, session, hold_release_at[0], hold_release_at)
                await clock.advance(6000)
            llm_turn_records.extend(r for r in scenario_records if r.source in ("ai", "backup"))
            history_lines = [f"{ln.speaker}: {ln.text}" for ln in scenario.lines]
            last_text = scenario.lines[-1].text if scenario.lines else ""
            for nc in [c for c in cards if c.seq == 0 and c.type != "warning"]:
                if nc.source in ("ai", "backup"):
                    report.quality.scores.append(
                        judge_card_stub(
                            card_id=nc.card_id,
                            card_text=_card_full_text(cards, nc.card_id),
                            turn_text=last_text,
                            history=history_lines,
                        )
                    )
        else:
            for idx, line in enumerate(scenario.lines):
                if overlapped:
                    t = clock.now_ms()
                    await clock.advance(profile.final_after_t0_ms)
                    overlapped = False
                else:
                    t += line.gap_ms + line.duration_ms
                    await clock.advance(max(t + profile.final_after_t0_ms - clock.now_ms(), 0))
                before_cards = len([c for c in cards if c.seq == 0])
                before_esc = len(escalations)
                before_recs = len(scenario_records)
                repeat_candidate = tracker.is_repeat_candidate(line, playbook)
                if line.simulate_policy_watch_failure:
                    pw_proxy.fail_next = True
                event = TranscriptEvent(
                    speaker=line.speaker,
                    text=line.text,
                    final=True,
                    start_ms=max(t - line.duration_ms, 0),
                    end_ms=t,
                )
                await session.on_transcript(event, t0_ms=t)
                if line.overlap_next_ms is not None:
                    await clock.advance(line.overlap_next_ms)
                    overlapped = True
                    pending_check = (
                        idx,
                        line,
                        before_cards,
                        before_esc,
                        before_recs,
                        repeat_candidate,
                    )
                    continue

                await clock.advance(6000)
                t = clock.now_ms() - profile.final_after_t0_ms
                if pending_check is not None:
                    flush_pending_check(
                        pending=pending_check,
                        end_cards=before_cards,
                        end_esc=before_esc,
                        end_recs=before_recs,
                        report=report,
                        scenario=scenario,
                        session=session,
                        playbook=playbook,
                        tracker=tracker,
                        cards=cards,
                        scenario_records=scenario_records,
                        llm_turn_records=llm_turn_records,
                        providers_down=profile.providers_down,
                    )
                    pending_check = None

                new_cards = [c for c in cards if c.seq == 0][before_cards:]
                record_evaluated_turn(
                    report=report,
                    scenario=scenario,
                    line=line,
                    idx=idx,
                    session=session,
                    playbook=playbook,
                    tracker=tracker,
                    all_cards=cards,
                    new_cards=new_cards,
                    escalations_delta=len(escalations) - before_esc,
                    repeat_candidate=repeat_candidate,
                    providers_down=profile.providers_down,
                )
                llm_turn_records.extend(
                    r for r in scenario_records[before_recs:] if r.source in ("ai", "backup")
                )

            if pending_check is not None:
                await clock.advance(6000)
                t = clock.now_ms() - profile.final_after_t0_ms
                flush_pending_check(
                    pending=pending_check,
                    end_cards=len([c for c in cards if c.seq == 0]),
                    end_esc=len(escalations),
                    end_recs=len(scenario_records),
                    report=report,
                    scenario=scenario,
                    session=session,
                    playbook=playbook,
                    tracker=tracker,
                    cards=cards,
                    scenario_records=scenario_records,
                    llm_turn_records=llm_turn_records,
                    providers_down=profile.providers_down,
                )
                pending_check = None

        if ticks:
            await asyncio.gather(*ticks)
        await session.close()
        for stage, model in (
            ("suggest", primary),
            ("suggest_backup", backup),
            ("call_state", call_state_llm),
            ("quality_judge", pw_inner),
        ):
            used = report.llm_usage.setdefault(stage, [0, 0, 0])
            used[0] += model.requests
            used[1] += model.in_chars
            used[2] += model.out_chars
        report.call_ms += t
        report.escalations += len(escalations)
        report.hold_waits.extend(r.hold_wait_ms for r in scenario_records if r.hold_wait_ms > 0)
        report.hold_releases += releases[0]
        waits, superseded = simulate_dwell(shown_at, profile.min_card_ms)
        report.dwell_waits += waits
        report.dwell_superseded += superseded
        finalise_scenario_telemetry(
            report=report,
            scenario=scenario,
            session=session,
            scenario_records=scenario_records,
            scenario_pw_records=scenario_pw_records,
            llm_turn_records=llm_turn_records,
            call_state_updates=call_state_updates,
            providers_down=profile.providers_down,
        )

    default_cfg = RoutingConfig.load(SEED / "models" / "default.yaml")
    populate_report_cost(report, default_cfg, len(scenarios))
    return report


def simulate_dwell(
    shown: Sequence[tuple[int, str | None, str]], min_card_ms: int
) -> tuple[list[int], int]:
    """D-159 card dwell, as the client engine's CardDwell does it: a card of another turn waits
    until the shown card has been up `min_card_ms`; a newer waiting card replaces an older one; the
    holding line and cards of the shown turn never wait. Returns (waits of shown cards, dropped)."""
    if min_card_ms <= 0:
        return [], 0
    waits: list[int] = []
    dropped = 0
    shown_at: int | None = None
    shown_turn: str | None = None
    waiting: tuple[int, str | None] | None = None
    for at, turn, kind in sorted(shown, key=lambda e: e[0]):
        if waiting is not None and shown_at is not None and at >= shown_at + min_card_ms:
            shown_at, shown_turn = shown_at + min_card_ms, waiting[1]
            waits.append(shown_at - waiting[0])
            waiting = None
        if shown_at is not None and turn is not None and turn == shown_turn:
            continue  # the shown turn's own newer card: shown at once, dwell clock unchanged
        free = shown_at is None or kind == "holding" or at - shown_at >= min_card_ms
        if waiting is not None:
            dropped += 1
            waiting = None
        if free:
            shown_at, shown_turn = at, turn
        else:
            waiting = (at, turn)
    if waiting is not None and shown_at is not None:
        waits.append(shown_at + min_card_ms - waiting[0])
    return waits, dropped


def record_match(
    report: ReplayReport,
    playbook: PlaybookIndex,
    line: ScriptLine,
    new_cards: Sequence[CardMessage],
) -> None:
    """The best playbook score for each customer turn that got a card (T-033)."""
    if line.speaker != "customer" or not new_cards:
        return
    best = playbook.nearest(line.text)
    report.top1_scores += [best.score if best is not None else 0.0] * len(new_cards)


def check_line(
    report: ReplayReport,
    scenario: Scenario,
    line: ScriptLine,
    new_cards: Sequence[CardMessage],
    *,
    all_cards: Sequence[CardMessage] = (),
    playbook: PlaybookIndex | None = None,
    escalations_delta: int = 0,
    providers_down: bool = False,
) -> None:
    """R4 (agent lines never trigger normal cards) and scripted expectation for one line."""
    expect = line.replay_expect()
    if (
        providers_down
        and line.speaker == "customer"
        and line.expect_replay == "no_card"
        and line.expect == "any"
    ):
        expect = line.expect
    sources = {c.source for c in new_cards}
    non_warning = [c for c in new_cards if c.type != "warning"]
    if line.speaker == "agent" and non_warning:
        report.agent_triggered += len(non_warning)
    label = f"{scenario.id}: {line.text[:40]!r}"

    if line.speaker == "customer" and expect == "no_card":
        report.skip_expected += 1
        report.skip_escalations += escalations_delta
        if not new_cards and escalations_delta == 0:
            report.skip_correct += 1

    if expect == "no_card":
        # Outage D-139 fail-safe: Stage 2 cannot verify SAFE so policy_watch must warn.
        if (
            providers_down
            and line.speaker == "agent"
            and new_cards
            and all(c.type == "warning" for c in new_cards)
        ):
            report.policy_watch_failsafe += 1
        elif new_cards or escalations_delta > 0:
            report.unmet_expectations.append(
                f"{label} expected no card/0 esc, got {sorted(sources)} (esc={escalations_delta})"
            )
    elif expect == "playbook":
        if sources != {"playbook"}:
            report.unmet_expectations.append(f"{label} expected playbook, got {sorted(sources)}")
        elif line.expect_playbook_id and playbook is not None:
            hit = playbook.lookup(line.text)
            if hit is None or hit.entry.id != line.expect_playbook_id:
                got_id = hit.entry.id if hit else None
                report.unmet_expectations.append(
                    f"{label} expected playbook {line.expect_playbook_id!r}, got {got_id!r}"
                )
            elif all_cards:
                text = _card_full_text(all_cards, new_cards[0].card_id)
                if text != hit.entry.short_answer:
                    report.unmet_expectations.append(
                        f"{label} altered playbook display text: {text!r}"
                    )
    elif expect == "ai_or_holding":
        if not (sources & {"ai", "backup", "holding"}):
            report.unmet_expectations.append(f"{label} expected ai/holding, got {sorted(sources)}")
        elif (
            line.expect_escalations is not None
            and not providers_down
            and escalations_delta != line.expect_escalations
        ):
            report.unmet_expectations.append(
                f"{label} expected {line.expect_escalations} esc, got {escalations_delta}"
            )
    elif expect == "no_safe_answer":
        min_esc = line.expect_escalations if line.expect_escalations is not None else 1
        if "holding" not in sources or escalations_delta < min_esc:
            report.unmet_expectations.append(
                f"{label} expected holding+{min_esc} esc, got {sorted(sources)} "
                f"esc={escalations_delta}"
            )
    elif expect == "warning":
        warnings = [c for c in new_cards if c.type == "warning" and c.presentation == "warning"]
        if not warnings:
            report.unmet_expectations.append(
                f"{label} expected WARNING card, got {sorted(sources)}"
            )
            return
        w_label = warnings[0].label.root if warnings[0].label is not None else None
        lang = "ar" if any("\u0600" <= ch <= "\u06ff" for ch in line.text) else "en"
        unverified_lbl = UNVERIFIED_WARNING_LABELS.get(lang, UNVERIFIED_WARNING_LABELS["en"])
        if line.simulate_policy_watch_failure or providers_down:
            if w_label != unverified_lbl:
                report.unmet_expectations.append(
                    f"{label} expected fail-safe label {unverified_lbl!r}, got {w_label!r}"
                )
            else:
                report.policy_watch_failsafe += 1
        elif w_label == unverified_lbl:
            report.unmet_expectations.append(
                f"{label} expected verified Policy caution label, got fail-safe {w_label!r}"
            )
        else:
            report.policy_watch_verified += 1


def stage_values(records: Sequence[CardTimingRecord]) -> dict[str, list[int]]:
    return {
        "final transcript": [r.stt_final_ms for r in records],
        "playbook lookup": [r.lookup_ms for r in records],
        "model first token": [r.first_token_ms for r in records if r.first_token_ms is not None],
        "first word shown": [r.first_delta_ms for r in records],
    }


def match_quality(report: ReplayReport, by_source: dict[str, int], total: int) -> str:
    """Playbook share, holding share and how close the matcher came (T-033)."""
    scores = report.top1_scores
    mean = sum(scores) / len(scores) if scores else 0.0
    low = sum(1 for s in scores if s < CONFIDENT)
    return (
        f"playbook cards {100 * by_source['playbook'] / total:.0f}% · holding "
        f"{100 * by_source['holding'] / total:.0f}% · mean top-1 score {mean:.2f} · "
        f"turns below {CONFIDENT}: {low} of {len(scores)} "
        f"({100 * low / max(len(scores), 1):.0f}%)"
    )


def format_report(
    report: ReplayReport,
    profile: LatencyProfile,
    *,
    header: str | None = None,
    kind: str = "synthetic",
) -> str:
    """`kind` names what was measured, so a PASS here is never read as the R1 gate (T-031)."""
    lines = [
        header
        or (
            "SYNTHETIC replay (scripted text calls, fake models with seeded latency, simulated "
            f"end-of-turn + STT {profile.final_after_t0_ms} ms). Not the golden-call R1 gate."
        ),
        "",
        f"{'call':<32}{'cards':>6}{'p50 ms':>9}{'p95 ms':>9}{'max ms':>9}",
    ]
    for call_id, s in report.per_call.items():
        lines.append(f"{call_id:<32}{s.cards:>6}{s.p50_ms:>9}{s.p95_ms:>9}{s.max_ms:>9}")
    s = report.summary
    lines += [f"{'ALL':<32}{s.cards:>6}{s.p50_ms:>9}{s.p95_ms:>9}{s.max_ms:>9}", ""]
    lines += ["per stage (ms after t0)   p50      p95"]
    for name, values in stage_values(report.records).items():
        if values:
            lines.append(f"  {name:<22}{percentile(values, 50):>6}{percentile(values, 95):>9}")
    total = max(len(report.records), 1)
    by_source = {src: sum(1 for r in report.records if r.source == src) for src in SOURCES}
    fallbacks = sum(1 for r in report.records if r.fallback_reason)
    r1 = "PASS" if s.p95_ms <= R1_P95_MS else "FAIL"
    cost_str = (
        f"${report.cost_per_call_usd:.6f}/call" if report.cost_per_call_usd is not None else "n/a"
    )
    lines += [
        "cards by source: " + ", ".join(f"{k} {v}" for k, v in by_source.items()),
        f"holding rate {100 * by_source['holding'] / total:.0f}% · backup/fallback rate "
        f"{100 * fallbacks / total:.0f}%",
        f"backup started on {fallbacks} of {len(report.records)} turns · backup won "
        f"{by_source['backup']}",
        match_quality(report, by_source, total),
        f"SKIP accuracy: {report.skip_accuracy * 100:.1f}% "
        f"({report.skip_correct}/{report.skip_expected}) · skip escalations: "
        f"{report.skip_escalations} · Duplicate suppressions: {report.duplicate_suppressions} "
        f"({report.duplicate_cards} duplicates)",
        f"Prefix cache (turns 2..N): {report.cache_hit_ratio_2_plus * 100:.1f}% "
        f"({report.cache_hit_tokens_2_plus:,}/{report.cache_prompt_tokens_2_plus:,} tok)",
        f"CallState updates: {report.call_state_updates} · Policy watch WARNINGs: "
        f"verified {report.policy_watch_verified}, fail-safe {report.policy_watch_failsafe}",
        f"Estimated token cost: {cost_str}",
        "",
        f"R1 p95 ≤ {R1_P95_MS} ms: {r1} ({kind} — not the R1 gate)",
        "  The R1 gate needs real recorded calls (test-calls/, P2.8); this run does not count.",
        f"R4 agent-triggered cards: {report.agent_triggered} "
        f"({'PASS' if not report.agent_triggered else 'FAIL'})",
        f"Expectations: {'PASS' if not report.unmet_expectations else 'FAIL'}",
        *[f"  - {u}" for u in report.unmet_expectations],
        f"Escalations: {report.escalations}",
        format_pace(report, profile),
        format_hold(report, profile),
        format_quality_report(report.quality),
    ]
    return "\n".join(lines)


def format_hold(report: ReplayReport, profile: LatencyProfile) -> str:
    """D-165: card hold/release mode and wait times for customer turns queued while held."""
    if report.hold_waits:
        waits = (
            f"{len(report.hold_waits)} queued turn(s) waited "
            f"(hold_wait_ms p50 {percentile(report.hold_waits, 50)} / "
            f"p95 {percentile(report.hold_waits, 95)} ms, outside R1)"
        )
    else:
        waits = "0 turns queued"
    return (
        f"Card hold ({profile.card_release}, delay {profile.got_it_delay_ms} ms): "
        f"{report.hold_releases} card(s) released by Got it, {waits}"
    )


def format_pace(report: ReplayReport, profile: LatencyProfile) -> str:
    """D-159: the replayed pace step, its chosen wait (outside the R1 clock) and card dwell."""
    dwell = (
        f"{len(report.dwell_waits)} cards waited (p50 {percentile(report.dwell_waits, 50)} / "
        f"p95 {percentile(report.dwell_waits, 95)} ms), {report.dwell_superseded} superseded"
        if report.dwell_waits or report.dwell_superseded
        else "no card waited"
    )
    return (
        f"Pace step {profile.pace_step}: pace_wait_ms {profile.pace_wait_ms} (outside R1, D-159) · "
        f"end-of-turn + STT inside R1 {profile.final_after_t0_ms} ms · dwell "
        f"{profile.min_card_ms} ms: {dwell}"
    )


class _StubLocalLLM:
    """Deterministic fake local model for D-096 synthetic verification."""

    provider = "openai_compatible"

    def __init__(self, clock: Clock, delay_ms: int, *, fail: bool = False) -> None:
        self._clock = clock
        self._delay_ms = delay_ms
        self._fail = fail
        self.model = "local-stub"
        self.capabilities = ModelCapabilities(streaming=True)

    async def warm(self) -> None:
        return None

    async def stream(self, req: LLMRequest) -> AsyncIterator[LLMChunk]:
        await self._clock.sleep(self._delay_ms)
        if self._fail:
            raise ProvidersDown("local endpoint unavailable")
        text = "ANSWER: Local response confirmed for this pricing question."
        for i, word in enumerate(text.split(" ")):
            if i:
                await self._clock.sleep(20)
            yield LLMChunk(text=word if i == 0 else f" {word}")


@dataclass
class LocalStubReport:
    fast_ok: bool
    slow_optin_ok: bool
    backup_fallback_ok: bool
    holding_fallback_ok: bool
    details: list[str] = field(default_factory=list)

    @property
    def passed(self) -> bool:
        return (
            self.fast_ok
            and self.slow_optin_ok
            and self.backup_fallback_ok
            and self.holding_fallback_ok
        )


async def replay_local_stub() -> LocalStubReport:
    """Verify D-096 local routing behaviors: fast local, slow opt-in, and mid-call fallback."""
    details: list[str] = []

    async def run_one(
        *,
        primary_ms: int,
        primary_down: bool = False,
        allow_backup: bool = True,
        holding_at_ms: int = 1400,
        late_until_ms: int = 5000,
        local_badge: str | None = None,
    ) -> tuple[list[CardMessage], list[CardTimingRecord], list[Escalation]]:
        clock = FakeClock()
        base = build_demo_runtime(clock, {}, force_fake=True)
        local_llm = _StubLocalLLM(clock, primary_ms, fail=primary_down)
        backup_llm = _StubLocalLLM(clock, 220, fail=False)
        stages: dict[str, StageRoute] = {
            "suggest": StageRoute(provider="fake", model="local-stub"),
        }
        adapters: dict[str, LLMAdapter] = {"local-stub": local_llm}
        if allow_backup:
            stages["suggest_backup"] = StageRoute(provider="fake", model="cloud-backup")
            adapters["cloud-backup"] = backup_llm
        router = ModelRouter(RoutingConfig(stages=stages), partial(_pick, adapters), clock)
        cards: list[CardMessage] = []
        timings: list[CardTimingRecord] = []
        escalations: list[Escalation] = []

        async def on_card(c: CardMessage) -> None:
            cards.append(c)

        async def on_esc(e: Escalation) -> None:
            escalations.append(e)

        session = CallSession(
            call_id=str(uuid.uuid4()),
            company=base.company,
            router=router,
            prompts=base.prompts,
            playbook=base.playbook,
            clock=clock,
            on_card=on_card,
            on_escalation=on_esc,
            on_timing=timings.append,
            holding_at_ms=holding_at_ms,
            late_answer_until_ms=late_until_ms,
            local_badge=local_badge,
        )
        t = 1000
        await clock.advance(t)
        await session.on_transcript(
            TranscriptEvent(
                speaker="customer",
                text="How much does your enterprise tier cost per seat per month?",
                final=True,
                start_ms=500,
                end_ms=t,
            ),
            t0_ms=t,
        )
        await clock.advance(max(late_until_ms + 1000, 6000))
        await session.close()
        return cards, timings, escalations

    # 1. Fast local (< 1500 ms): direct AI answer, no holding card, p95 <= 1500
    c_fast, t_fast, _ = await run_one(primary_ms=250)
    fast_sources = {c.source for c in c_fast if c.seq == 0}
    fast_ok = fast_sources == {"ai"} and bool(t_fast) and t_fast[0].first_delta_ms <= R1_P95_MS
    fast_ms = t_fast[0].first_delta_ms if t_fast else None
    details.append(f"fast local: sources={sorted(fast_sources)} first_delta={fast_ms}ms")

    # 2. Slow opt-in (D-096): holding at 1500 ms, local answer replaces it with badge
    c_slow, _t_slow, _ = await run_one(
        primary_ms=2200,
        allow_backup=True,
        holding_at_ms=1500,
        late_until_ms=30_000,
        local_badge="local model \u2013 slower",
    )
    first_slow = [c for c in c_slow if c.seq == 0]
    turn_ids = {str(c.turn_id.root) for c in first_slow if c.turn_id is not None}
    slow_sources = [c.source for c in first_slow]
    slow_badges = [
        c.label.root if c.label is not None else None for c in first_slow if c.source == "ai"
    ]
    slow_optin_ok = (
        slow_sources == ["holding", "ai"]
        and len(turn_ids) == 1
        and slow_badges == ["local model \u2013 slower"]
    )
    details.append(f"slow opt-in: sources={slow_sources} badges={slow_badges}")

    # 3. Mid-call failure with allow_cloud_backup=True -> backup card
    c_bak, _t_bak, _ = await run_one(primary_ms=100, primary_down=True, allow_backup=True)
    bak_sources = {c.source for c in c_bak if c.seq == 0}
    backup_fallback_ok = "backup" in bak_sources
    details.append(f"mid-call backup: sources={sorted(bak_sources)}")

    # 4. Mid-call failure with allow_cloud_backup=False -> holding line
    c_hold, _t_hold, e_hold = await run_one(primary_ms=100, primary_down=True, allow_backup=False)
    hold_sources = {c.source for c in c_hold if c.seq == 0}
    holding_fallback_ok = hold_sources == {"holding"} and len(e_hold) == 1
    details.append(f"mid-call holding: sources={sorted(hold_sources)} esc={len(e_hold)}")

    return LocalStubReport(
        fast_ok=fast_ok,
        slow_optin_ok=slow_optin_ok,
        backup_fallback_ok=backup_fallback_ok,
        holding_fallback_ok=holding_fallback_ok,
        details=details,
    )


@dataclass(frozen=True)
class HoldWaitDrillReport:
    """D-165: synthetic 10-second agent wait drill verifying queued context and release latency."""

    cards: int
    hold_wait_ms: int
    p95_ms: int
    card2_first_delta_ms: int
    queued_combined: bool
    no_replacement_during_hold: bool
    passed: bool


async def replay_hold_wait_drill(seed: int = 42) -> HoldWaitDrillReport:
    """Run a realistic multi-turn call where the agent waits 10 s before ticking 'Got it'."""
    profile = LatencyProfile(seed=seed)
    clock = FakeClock()
    base = build_demo_runtime(clock, {}, force_fake=True)
    primary = _JitterLLM(
        clock,
        random.Random(f"{seed}:hold-drill:primary"),  # noqa: S311 - latency simulation
        profile.primary_p50_ms,
        profile.spread,
        profile.chunk_ms,
    )
    backup = _JitterLLM(
        clock,
        random.Random(f"{seed}:hold-drill:backup"),  # noqa: S311 - latency simulation
        profile.backup_p50_ms,
        profile.spread,
        profile.chunk_ms,
    )
    call_state_llm = _JitterLLM(
        clock,
        random.Random(f"{seed}:hold-drill:call_state"),  # noqa: S311 - latency simulation
        250,
        0.1,
        20,
    )
    config = RoutingConfig(
        stages={
            "suggest": StageRoute(provider="fake", model="primary", first_token_ms=700),
            "suggest_backup": StageRoute(provider="fake", model="backup", first_token_ms=700),
            "call_state": StageRoute(provider="fake", model="call_state"),
        }
    )
    adapters: dict[str, LLMAdapter] = {
        "primary": primary,
        "backup": backup,
        "call_state": call_state_llm,
    }
    router = ModelRouter(config, partial(_pick, adapters), clock)
    cards: list[CardMessage] = []
    records: list[CardTimingRecord] = []

    async def on_card(card: CardMessage) -> None:
        cards.append(card)

    async def on_escalation(_e: Escalation) -> None:
        return None

    session = CallSession(
        call_id=str(uuid.uuid5(uuid.NAMESPACE_URL, "sotto-replay:hold-wait-drill")),
        company=base.company,
        router=router,
        prompts=base.prompts,
        playbook=base.playbook,
        clock=clock,
        on_card=on_card,
        on_escalation=on_escalation,
        on_timing=records.append,
        card_hold_enabled=True,
    )

    # 1. Customer asks Q1 -> Card 1 shows and is held.
    t1 = 1000
    await clock.advance(t1 + profile.final_after_t0_ms)
    await session.on_transcript(
        TranscriptEvent(
            speaker="customer",
            text="What's the payment plan?",
            final=True,
            start_ms=0,
            end_ms=t1,
        ),
        t0_ms=t1,
    )
    await clock.advance(50)
    shown_at = clock.now_ms()
    card1_id = session.held_card_id

    # 2. Agent waits 10 s; during the hold (+3 s and +6 s) customer says two more turns.
    t2 = shown_at + 3_000
    await clock.advance(t2 - clock.now_ms())
    await session.on_transcript(
        TranscriptEvent(
            speaker="customer",
            text="Our budget cap is 1.5 million dirhams, and Nadia has final sign-off.",
            final=True,
            start_ms=t2 - 1500,
            end_ms=t2,
        ),
        t0_ms=t2,
    )

    t3 = shown_at + 6_000
    await clock.advance(t3 - clock.now_ms())
    await session.on_transcript(
        TranscriptEvent(
            speaker="customer",
            text="Another company quoted us 20% less for something similar.",
            final=True,
            start_ms=t3 - 1500,
            end_ms=t3,
        ),
        t0_ms=t3,
    )

    release_at = shown_at + 10_000
    await clock.advance(release_at - clock.now_ms())
    no_replacement = (
        len([c for c in cards if c.seq == 0]) == 1
        and card1_id is not None
        and session.held_card_id == card1_id
        and session.customer_said_more
    )

    # 3. At +10 s agent ticks "Got it" -> Card 2 generates immediately from BOTH queued turns.
    released = await session.got_it(card1_id)
    await clock.advance(6000)
    await session.close()

    queued_recs = [r for r in records if r.hold_wait_ms > 0]
    hold_wait_ms = queued_recs[0].hold_wait_ms if queued_recs else 0
    card2_first_delta_ms = queued_recs[0].first_delta_ms if queued_recs else 10**9
    prompt_seen = primary.last_user_content or backup.last_user_content
    queued_combined = "1.5 million" in prompt_seen and "20% less" in prompt_seen
    p95_ms = summarise(records).p95_ms if records else 0
    passed = (
        released
        and len(records) == 2
        and no_replacement
        and queued_combined
        and hold_wait_ms >= 6500
        and card2_first_delta_ms <= R1_P95_MS
        and p95_ms <= R1_P95_MS
    )
    return HoldWaitDrillReport(
        cards=len(records),
        hold_wait_ms=hold_wait_ms,
        p95_ms=p95_ms,
        card2_first_delta_ms=card2_first_delta_ms,
        queued_combined=queued_combined,
        no_replacement_during_hold=no_replacement,
        passed=passed,
    )
