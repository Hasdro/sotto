"""Live replay & multi-candidate bake-off (`pnpm replay:live`): real models, real clock.

1. Model-ID check: each openai_compatible route is looked up in its provider's `/models` list.
   Each platform key goes only to its own host (D-016).
2. Live replay: scripted calls run through the real pipeline and configured/candidate models on a
   real clock, reporting latency, C7 quality, SKIP accuracy, duplicate suppressions, turns 2..N
   prefix-cache hit ratio, CallState updates, agent_policy_watch warnings, and USD/call token cost.
3. Multi-candidate bake-off (`--bakeoff` / `--candidate`): compares 2-3 suggest routes side-by-side.
"""

from __future__ import annotations

import asyncio
import contextlib
import inspect
import uuid
from collections import deque
from collections.abc import AsyncIterator, Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit

import httpx

from replay.cost import estimate_per_call_token_cost
from replay.synthetic import (
    PolicyFailureProxy,
    RecentCardTracker,
    ReplayReport,
    apply_scenario_overrides,
    finalise_scenario_telemetry,
    flush_pending_check,
    populate_report_cost,
    record_evaluated_turn,
)
from sotto_worker.adapters.factory import (
    demo_fake_text,
    has_credentials,
    key_env,
    make_llm,
    platform_key,
    preload_adapters,
)
from sotto_worker.clock import Clock, RealClock
from sotto_worker.cloud.metering.prices import PriceTable
from sotto_worker.contracts import (
    LIVE_STAGES,
    LLMAdapter,
    LLMChunk,
    LLMRequest,
    LLMUsage,
    ModelCapabilities,
    Stage,
    TranscriptEvent,
)
from sotto_worker.pipeline.session import CallSession, Escalation
from sotto_worker.protocol import CardMessage
from sotto_worker.router import (
    CompanyRouting,
    ModelFailsR1,
    ModelRouter,
    QuotaGovernor,
    RoutingConfig,
    StageRoute,
)
from sotto_worker.router.router import FIRST_TOKEN_BUDGET_MS
from sotto_worker.runtime import SEED, build_demo_runtime
from sotto_worker.scenarios import Scenario, ScriptLine
from sotto_worker.server.catalog import Catalog
from sotto_worker.telemetry import CardTimingRecord

WARM_TIMEOUT_S = 2.0
GROQ_FREE_TPM_BUDGET = 7400
TPM_WINDOW_MS = 61_000


@dataclass(frozen=True)
class ModelCheck:
    stage: str
    model: str
    host: str
    status: str  # "ok", "missing", "no key", or "HTTP <code>" / an error name


@dataclass(frozen=True)
class CandidateSpec:
    """One suggest route candidate for multi-model bake-off comparison."""

    label: str
    route: StageRoute


@dataclass(frozen=True)
class CandidateResult:
    """Outcome for one candidate in a bake-off run."""

    candidate: CandidateSpec
    report: ReplayReport
    cost_per_call_usd: float | None
    skipped_reason: str | None = None


class _FakeLiveCacheLLM:
    """Offline fake adapter for real-clock tests simulating turns 2..N prefix-cache hits."""

    provider = "fake"

    def __init__(self, clock: Clock, model: str = "demo-fake") -> None:
        self.model = model
        self.capabilities = ModelCapabilities(streaming=True, prompt_caching=True)
        self._clock = clock
        self._seen_prefixes: set[str] = set()
        self.requests = 0
        self.in_chars = 0
        self.out_chars = 0

    async def warm(self) -> None:
        return None

    async def stream(self, req: LLMRequest) -> AsyncIterator[LLMChunk]:
        self.requests += 1
        msg_chars = sum(len(m.content) for m in req.messages)
        self.in_chars += len(req.system) + msg_chars
        await self._clock.sleep(25)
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
                await self._clock.sleep(5)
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


class _LiveTpmPacer:
    """Paces real-network replay requests below per-model vendor TPM caps between turns."""

    def __init__(self, clock: Clock, *, groq_tpm_budget: int = GROQ_FREE_TPM_BUDGET) -> None:
        self._clock = clock
        self._groq_tpm_budget = groq_tpm_budget
        self._events: dict[tuple[str, str, str | None, str | None], deque[tuple[int, int]]] = {}

    @staticmethod
    def _key(route: StageRoute) -> tuple[str, str, str | None, str | None]:
        return (route.provider, route.model, route.base_url, route.api_key_env)

    def _budget_for(self, route: StageRoute) -> int | None:
        host = urlsplit(route.base_url or "").hostname or ""
        if host == "api.groq.com" and self._groq_tpm_budget > 0:
            return self._groq_tpm_budget
        return None

    def _prune(
        self, key: tuple[str, str, str | None, str | None], now_ms: int
    ) -> deque[tuple[int, int]]:
        q = self._events.setdefault(key, deque())
        cutoff = now_ms - TPM_WINDOW_MS
        while q and q[0][0] <= cutoff:
            q.popleft()
        return q

    def record(self, route: StageRoute, tokens: int) -> None:
        if tokens <= 0 or self._budget_for(route) is None:
            return
        now = self._clock.now_ms()
        q = self._prune(self._key(route), now)
        q.append((now, tokens))

    async def wait_if_needed(self, route: StageRoute, est_tokens: int) -> None:
        budget = self._budget_for(route)
        if budget is None:
            return
        key = self._key(route)
        while True:
            now = self._clock.now_ms()
            q = self._prune(key, now)
            used = sum(tok for _, tok in q)
            if not q or used + est_tokens <= budget:
                return
            oldest_ts = q[0][0]
            wait_ms = max(oldest_ts + TPM_WINDOW_MS - now, 250)
            await self._clock.sleep(wait_ms)


class _UsageCountingAdapter:
    """Wraps an adapter to record request, char counts, and optional TPM pacer usage."""

    def __init__(
        self,
        inner: LLMAdapter,
        stage_bucket: list[int],
        *,
        route: StageRoute | None = None,
        pacer: _LiveTpmPacer | None = None,
    ) -> None:
        self._inner = inner
        self._bucket = stage_bucket
        self._route = route
        self._pacer = pacer
        self.provider = inner.provider
        self.model = inner.model
        self.capabilities = inner.capabilities

    async def warm(self) -> None:
        await self._inner.warm()

    async def stream(self, req: LLMRequest) -> AsyncIterator[LLMChunk]:
        self._bucket[0] += 1
        in_chars = len(req.system) + sum(len(m.content) for m in req.messages)
        self._bucket[1] += in_chars
        last_usage: LLMUsage | None = None
        out_chars = 0
        try:
            async for chunk in self._inner.stream(req):
                out_chars += len(chunk.text)
                self._bucket[2] += len(chunk.text)
                if chunk.usage is not None:
                    last_usage = chunk.usage
                yield chunk
        finally:
            if self._pacer is not None and self._route is not None:
                tokens = (
                    last_usage.prompt_tokens + last_usage.completion_tokens
                    if last_usage is not None
                    and (last_usage.prompt_tokens > 0 or last_usage.completion_tokens > 0)
                    else max(1, (in_chars + out_chars) // 4 + 40)
                )
                self._pacer.record(self._route, tokens)


class _StageAwareRouter(ModelRouter):
    """Separates per-stage instrumentation/failure wrappers from underlying adapter pooling."""

    def __init__(
        self,
        config: RoutingConfig,
        factory: Callable[[Stage, StageRoute], LLMAdapter],
        clock: Clock,
        quota: QuotaGovernor | None = None,
    ) -> None:
        super().__init__(config, lambda route: factory("suggest", route), clock, quota)
        self._stage_factory = factory
        self._stage_adapters: dict[tuple[Stage, str, str, str | None, str | None], LLMAdapter] = {}

    def adapter_for(self, stage: Stage, company: CompanyRouting) -> LLMAdapter:
        route = self.resolve(stage, company)
        key = (stage, route.provider, route.model, route.base_url, route.api_key_env)
        adapter = self._stage_adapters.get(key)
        if adapter is None:
            adapter = self._stage_adapters[key] = self._stage_factory(stage, route)
        benchmark = adapter.capabilities.benchmark_p95_ms.get(stage)
        budget = FIRST_TOKEN_BUDGET_MS.get(stage)
        if (
            stage in LIVE_STAGES
            and benchmark is not None
            and budget is not None
            and benchmark > budget
        ):
            name = f"{route.provider}/{route.model}"
            raise ModelFailsR1(f"{name}: benchmark p95 {benchmark} ms > {budget} ms for {stage}")
        return adapter


async def _close_pooled_adapters(
    pool: Mapping[tuple[str, str, str | None, str | None], LLMAdapter],
) -> None:
    """Close pooled vendor HTTP clients cleanly at the end of a live replay run."""
    for adapter in pool.values():
        inner_client = getattr(adapter, "_client", None)
        close_fn = getattr(inner_client, "close", None)
        if callable(close_fn):
            with contextlib.suppress(Exception):
                res = close_fn()
                if inspect.isawaitable(res):
                    await res


async def _list_ids(client: httpx.AsyncClient, base_url: str, key: str | None) -> set[str]:
    headers = {"Authorization": f"Bearer {key}"} if key else {}
    response = await client.get(base_url.rstrip("/") + "/models", headers=headers, timeout=15)
    response.raise_for_status()
    ids = {str(item.get("id", "")) for item in response.json().get("data", [])}
    return {i.removeprefix("models/") for i in ids}  # Strip provider namespace prefix


async def check_model_ids(
    config: RoutingConfig, env: Mapping[str, str], client: httpx.AsyncClient
) -> list[ModelCheck]:
    results: list[ModelCheck] = []
    listed: dict[str, set[str] | str] = {}  # base_url -> ids, or the error status
    for stage, route in config.stages.items():
        if route.provider != "openai_compatible" or not route.base_url:
            continue
        host = urlsplit(route.base_url).hostname or "?"
        if not has_credentials(route, env):
            results.append(ModelCheck(stage, route.model, host, "no key"))
            continue
        if route.base_url not in listed:
            try:
                listed[route.base_url] = await _list_ids(
                    client, route.base_url, platform_key(route, env)
                )
            except httpx.HTTPStatusError as e:
                listed[route.base_url] = f"HTTP {e.response.status_code}"
            except (httpx.HTTPError, ValueError) as e:  # ValueError: key/host mismatch, bad JSON
                listed[route.base_url] = type(e).__name__
        ids = listed[route.base_url]
        status = ids if isinstance(ids, str) else ("ok" if route.model in ids else "missing")
        results.append(ModelCheck(stage, route.model, host, status))
    return results


def format_checks(results: Sequence[ModelCheck]) -> str:
    lines = [f"{'stage':<16}{'model':<28}{'host':<36}status"]
    lines += [f"{r.stage:<16}{r.model:<28}{r.host:<36}{r.status}" for r in results]
    return "\n".join(lines)


def _coerce_setting(key: str, raw: str) -> Any:
    if key in ("max_tokens", "first_token_ms"):
        return int(raw)
    if key == "temperature":
        return float(raw)
    return raw


def parse_candidate(spec: str, catalog: Catalog, default_routing: RoutingConfig) -> CandidateSpec:
    """Parse `--candidate` spec: 'default', 'backup', or '<vendor>:<model>[:k=v...]'."""
    cleaned = spec.strip()
    if cleaned == "default":
        route = default_routing.stages["suggest"]
        return CandidateSpec(label=f"default/{route.model}", route=route)
    if cleaned == "backup":
        route = default_routing.stages["suggest_backup"]
        return CandidateSpec(label=f"backup/{route.model}", route=route)
    parts = cleaned.split(":")
    if len(parts) < 2 or not parts[0] or not parts[1]:
        raise ValueError(
            f"invalid candidate {spec!r}; expected 'default', 'backup', or 'vendor:model[:k=v]'"
        )
    vendor_id, model = parts[0], parts[1]
    if vendor_id == "fake":
        route = StageRoute(provider="fake", model=model)
        return CandidateSpec(label=f"fake/{model}", route=route)
    provider = catalog.providers.get(vendor_id)
    if provider is None or provider.kind != "llm":
        raise ValueError(f"unknown LLM vendor {vendor_id!r} in candidate {spec!r}")
    base_route = provider.route
    default_suggest = default_routing.stages.get("suggest")
    settings: dict[str, Any] = {}
    if default_suggest is not None:
        for k in ("max_tokens", "temperature"):
            if k in default_suggest.settings:
                settings[k] = default_suggest.settings[k]
    settings.update(base_route.get("settings") or {})
    first_token_ms = default_suggest.first_token_ms if default_suggest else None
    for kv in parts[2:]:
        if "=" not in kv:
            raise ValueError(f"invalid setting {kv!r} in candidate {spec!r}; expected key=value")
        k, v = kv.split("=", 1)
        if k == "first_token_ms":
            first_token_ms = int(v)
        else:
            settings[k] = _coerce_setting(k, v)
    route = StageRoute(
        provider=str(base_route["provider"]),
        model=model,
        base_url=base_route.get("base_url"),
        api_key_env=base_route.get("api_key_env"),
        first_token_ms=first_token_ms,
        settings=settings,
    )
    effort = settings.get("reasoning_effort")
    suffix = f" ({effort})" if effort is not None else ""
    return CandidateSpec(label=f"{vendor_id}/{model}{suffix}", route=route)


def default_bakeoff_candidates(
    seed_routing: RoutingConfig, catalog: Catalog
) -> list[CandidateSpec]:
    """Build 2-3 fast candidate suggest routes directly from seed YAML config & catalog."""
    candidates: list[CandidateSpec] = []
    seen: set[tuple[str, str, str | None, Any]] = set()

    def _add(label: str, route: StageRoute) -> None:
        key = (
            route.provider,
            route.model,
            route.base_url,
            route.settings.get("reasoning_effort"),
        )
        if key not in seen:
            seen.add(key)
            candidates.append(CandidateSpec(label=label, route=route))

    suggest = seed_routing.stages.get("suggest")
    inherited: dict[str, Any] = {}
    if suggest is not None:
        for k in ("max_tokens", "temperature"):
            if k in suggest.settings:
                inherited[k] = suggest.settings[k]
        eff = suggest.settings.get("reasoning_effort")
        _add(f"suggest/{suggest.model}" + (f" ({eff})" if eff else ""), suggest)
    backup = seed_routing.stages.get("suggest_backup")
    if backup is not None:
        eff = backup.settings.get("reasoning_effort")
        _add(f"backup/{backup.model}" + (f" ({eff})" if eff else ""), backup)

    for vendor_id in ("deepseek", "groq", "gemini"):
        entry = catalog.providers.get(vendor_id)
        if entry is None:
            continue
        base_settings = dict(entry.route.get("settings") or {})
        eff = base_settings.get("reasoning_effort")
        for model in entry.models:
            if len(candidates) >= 3:
                return candidates
            route = StageRoute(
                provider=str(entry.route["provider"]),
                model=model,
                base_url=entry.route.get("base_url"),
                api_key_env=entry.route.get("api_key_env"),
                first_token_ms=suggest.first_token_ms if suggest else None,
                settings={**inherited, **base_settings},
            )
            _add(f"{vendor_id}/{model}" + (f" ({eff})" if eff else ""), route)
    return candidates


def _build_fake_routing(base_cfg: RoutingConfig) -> RoutingConfig:
    stages = dict(base_cfg.stages)
    for stage_name in ("suggest", "call_state", "quality_judge", "context_merge"):
        orig = stages.get(stage_name)
        stages[stage_name] = StageRoute(
            provider="fake",
            model=f"demo-fake-{stage_name}",
            first_token_ms=orig.first_token_ms if orig else None,
            settings=dict(orig.settings) if orig else {},
        )
    stages.pop("suggest_backup", None)
    return RoutingConfig(stages=stages)


async def replay_live(
    scenarios: Sequence[Scenario],
    env: Mapping[str, str],
    *,
    final_after_t0_ms: int = 350,
    force_fake: bool = False,
    config: RoutingConfig | None = None,
    backup_disabled: Sequence[str] = (),
    adapter_factory: Callable[[StageRoute, Clock, Mapping[str, str]], LLMAdapter] | None = None,
    vertical: Mapping[str, Any] | None = None,
) -> ReplayReport:
    """Replay scripted calls through real or injected adapters on a real clock."""
    clock = RealClock()
    report = ReplayReport()
    seed_cfg = config or RoutingConfig.load(SEED / "models" / "default.yaml")
    effective_cfg = (
        _build_fake_routing(seed_cfg) if (force_fake and adapter_factory is None) else seed_cfg
    )

    if not force_fake and adapter_factory is None:
        preload_adapters(effective_cfg)

    client_pool: dict[tuple[str, str, str | None, str | None], LLMAdapter] = {}
    pacer = _LiveTpmPacer(clock) if (not force_fake and adapter_factory is None) else None
    warmed_pool_keys: set[tuple[str, str, str | None, str | None]] = set()

    def _get_or_create_inner(route: StageRoute) -> LLMAdapter:
        pool_key = (route.provider, route.model, route.base_url, route.api_key_env)
        adapter = client_pool.get(pool_key)
        if adapter is not None:
            return adapter
        if adapter_factory is not None:
            adapter = adapter_factory(route, clock, env)
        elif route.provider == "fake":
            adapter = _FakeLiveCacheLLM(clock, route.model)
        else:
            adapter = make_llm(route, clock=clock, env=env)
        client_pool[pool_key] = adapter
        return adapter

    try:
        for scenario in scenarios:
            base = build_demo_runtime(
                clock,
                env,
                force_fake=force_fake and adapter_factory is None,
                config=effective_cfg,
            )
            company, playbook = apply_scenario_overrides(
                base, scenario, backup_disabled=backup_disabled
            )
            pw_proxies: list[PolicyFailureProxy] = []

            def _tracked_factory(
                stage_name: Stage,
                route: StageRoute,
                *,
                _proxies: list[PolicyFailureProxy] = pw_proxies,
            ) -> LLMAdapter:
                inner = _get_or_create_inner(route)
                wrapped: LLMAdapter = inner
                if stage_name == "quality_judge":
                    proxy = PolicyFailureProxy(inner)
                    _proxies.append(proxy)
                    wrapped = proxy
                bucket = report.llm_usage.setdefault(stage_name, [0, 0, 0])
                return _UsageCountingAdapter(wrapped, bucket, route=route, pacer=pacer)

            router = _StageAwareRouter(effective_cfg, _tracked_factory, clock)
            cards: list[CardMessage] = []
            scenario_records: list[CardTimingRecord] = []
            scenario_pw_records: list[CardTimingRecord] = []
            escalations: list[Escalation] = []
            call_state_updates = 0

            async def on_card(card: CardMessage, sink: list[CardMessage] = cards) -> None:
                sink.append(card)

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

            session = CallSession(
                call_id=str(uuid.uuid5(uuid.NAMESPACE_URL, f"sotto-live:{scenario.id}")),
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
            )
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(session.warm(), WARM_TIMEOUT_S)
            if pacer is not None:
                for aux_stage in ("call_state", "quality_judge"):
                    aux_route = effective_cfg.stages.get(aux_stage)
                    if aux_route is not None and has_credentials(aux_route, env):
                        pk = (
                            aux_route.provider,
                            aux_route.model,
                            aux_route.base_url,
                            aux_route.api_key_env,
                        )
                        if pk not in warmed_pool_keys:
                            warmed_pool_keys.add(pk)
                            with contextlib.suppress(TimeoutError, Exception):
                                await asyncio.wait_for(
                                    router.warm(aux_stage, company.routing()), WARM_TIMEOUT_S
                                )
                # Pace between scenarios (not turns) so intra-call KV prefix caching stays hot.
                await pacer.wait_if_needed(router.resolve("suggest", company.routing()), 6400)
                cs_route = effective_cfg.stages.get("call_state")
                if cs_route is not None:
                    await pacer.wait_if_needed(cs_route, 4200)

            tracker = RecentCardTracker()
            llm_turn_records: list[CardTimingRecord] = []
            sim_ms = 0
            pending_check: tuple[int, ScriptLine, int, int, int, bool] | None = None
            started_at = clock.now_ms()

            for idx, line in enumerate(scenario.lines):
                sim_ms += line.gap_ms + line.duration_ms
                if pacer is not None and pending_check is None and line.speaker == "customer":
                    # Safety guard only if a long scenario (e.g. 14 turns) nears the 8k TPM cap.
                    await pacer.wait_if_needed(router.resolve("suggest", company.routing()), 1600)
                    cs_route = effective_cfg.stages.get("call_state")
                    if cs_route is not None:
                        await pacer.wait_if_needed(cs_route, 900)
                t0 = clock.now_ms()
                await clock.sleep(final_after_t0_ms)

                before_cards = len([c for c in cards if c.seq == 0])
                before_esc = len(escalations)
                before_recs = len(scenario_records)
                repeat_candidate = tracker.is_repeat_candidate(line, playbook)
                if line.simulate_policy_watch_failure:
                    # Ensure only the quality_judge adapter is armed to fail on this turn
                    qj_route = effective_cfg.stages.get("quality_judge")
                    if qj_route is not None and not pw_proxies:
                        router.adapter_for("quality_judge", company.routing())
                    for proxy in pw_proxies:
                        proxy.fail_next = True

                event = TranscriptEvent(
                    speaker=line.speaker,
                    text=line.text,
                    final=True,
                    start_ms=max(sim_ms - line.duration_ms, 0),
                    end_ms=sim_ms,
                )
                await session.on_transcript(event, t0_ms=t0)
                if line.overlap_next_ms is not None:
                    await clock.sleep(line.overlap_next_ms)
                    pending_check = (
                        idx,
                        line,
                        before_cards,
                        before_esc,
                        before_recs,
                        repeat_candidate,
                    )
                    continue

                await session.drain()
                await session._call_state.drain()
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
                        providers_down=False,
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
                )
                llm_turn_records.extend(
                    r for r in scenario_records[before_recs:] if r.source in ("ai", "backup")
                )

            if pending_check is not None:
                await session.drain()
                await session._call_state.drain()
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
                    providers_down=False,
                )
                pending_check = None

            await session.close()
            report.call_ms += max(sim_ms, clock.now_ms() - started_at)
            report.escalations += len(escalations)
            finalise_scenario_telemetry(
                report=report,
                scenario=scenario,
                session=session,
                scenario_records=scenario_records,
                scenario_pw_records=scenario_pw_records,
                llm_turn_records=llm_turn_records,
                call_state_updates=call_state_updates,
                providers_down=False,
            )
    finally:
        await _close_pooled_adapters(client_pool)

    cost_cfg = seed_cfg if (force_fake and adapter_factory is None) else effective_cfg
    populate_report_cost(report, cost_cfg, len(scenarios))
    return report


async def run_bakeoff(
    scenarios: Sequence[Scenario],
    env: Mapping[str, str],
    candidates: Sequence[CandidateSpec],
    *,
    base_config: RoutingConfig | None = None,
    final_after_t0_ms: int = 350,
    force_fake: bool = False,
    adapter_factory: Callable[[StageRoute, Clock, Mapping[str, str]], LLMAdapter] | None = None,
    vertical: Mapping[str, Any] | None = None,
) -> list[CandidateResult]:
    """Run all candidate suggest routes over the same scenarios and return comparison results."""
    base_cfg = base_config or RoutingConfig.load(SEED / "models" / "default.yaml")
    table = PriceTable.load()
    catalog = Catalog.load(SEED / "models" / "providers.yaml")
    results: list[CandidateResult] = []
    for candidate in candidates:
        if not force_fake and adapter_factory is None and not has_credentials(candidate.route, env):
            missing = key_env(candidate.route) or "credentials"
            results.append(
                CandidateResult(
                    candidate=candidate,
                    report=ReplayReport(),
                    cost_per_call_usd=None,
                    skipped_reason=f"missing {missing}",
                )
            )
            continue
        stages = {**base_cfg.stages, "suggest": candidate.route}
        if not force_fake and adapter_factory is None:
            for aux_stage in ("call_state", "quality_judge", "context_merge"):
                aux_route = stages.get(aux_stage)
                if aux_route is not None and not has_credentials(aux_route, env):
                    stages[aux_stage] = StageRoute(
                        provider=candidate.route.provider,
                        model=candidate.route.model,
                        base_url=candidate.route.base_url,
                        api_key_env=candidate.route.api_key_env,
                        settings=dict(aux_route.settings),
                    )
        cfg = RoutingConfig(stages=stages)
        rep = await replay_live(
            scenarios,
            env,
            final_after_t0_ms=final_after_t0_ms,
            force_fake=force_fake,
            config=cfg,
            backup_disabled=("suggest_backup",),
            adapter_factory=adapter_factory,
            vertical=vertical,
        )
        cost_usd = estimate_per_call_token_cost(
            rep,
            table,
            catalog,
            base_cfg if (force_fake and adapter_factory is None) else cfg,
            len(scenarios),
        )
        results.append(
            CandidateResult(
                candidate=candidate,
                report=rep,
                cost_per_call_usd=cost_usd,
            )
        )
    return results


def format_bakeoff_summary(results: Sequence[CandidateResult]) -> str:
    """Format a multi-candidate comparison table across all Slice 8 gate metrics."""
    lines = [
        "Bake-off comparison (each candidate tested standalone without suggest_backup):",
        "",
        f"{'candidate':<34}{'p50 ms':>8}{'p95 ms':>8}{'C7':>12}{'SKIP%':>8}"
        f"{'cache%':>8}{'USD/call':>12}  status",
    ]
    for item in results:
        if item.skipped_reason:
            lines.append(
                f"{item.candidate.label:<34}{'-':>8}{'-':>8}{'-':>12}{'-':>8}"
                f"{'-':>8}{'-':>12}  SKIPPED ({item.skipped_reason})"
            )
            continue
        r = item.report
        s = r.summary if r.records else None
        p50 = str(s.p50_ms) if s else "-"
        p95 = str(s.p95_ms) if s else "-"
        c7 = f"{r.quality.pass_rate * 100:.0f}%/{r.quality.mean_coherence:.1f}"
        skip = f"{r.skip_accuracy * 100:.0f}%"
        cache = f"{r.cache_hit_ratio_2_plus * 100:.0f}%"
        cost = f"${item.cost_per_call_usd:.5f}" if item.cost_per_call_usd is not None else "n/a"
        status = "PASS" if r.passed else "FAIL"
        lines.append(
            f"{item.candidate.label:<34}{p50:>8}{p95:>8}{c7:>12}{skip:>8}"
            f"{cache:>8}{cost:>12}  {status}"
        )
    return "\n".join(lines)
