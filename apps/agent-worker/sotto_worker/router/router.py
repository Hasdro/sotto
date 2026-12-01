"""The router resolves a stage for a company and streams from it.

For a stage with a backup (suggest → suggest_backup), `stream` races them (R2, ARCHITECTURE §2):
the backup starts when the primary errors, when its circuit is open, or when the absolute
deadline t0 + first_token_ms passes without a first chunk; the first chunk from either wins and
the loser is cancelled.
"""

from __future__ import annotations

import asyncio
import contextlib
from collections import deque
from collections.abc import AsyncGenerator, Callable
from dataclasses import dataclass, replace
from typing import Any, Literal

from sotto_worker.clock import Clock
from sotto_worker.contracts import LIVE_STAGES, LLMAdapter, LLMChunk, LLMRequest, Stage
from sotto_worker.router.config import BACKUP_STAGE, CompanyRouting, RoutingConfig, StageRoute
from sotto_worker.router.quota import (
    PriorityClass,
    QuotaGovernor,
    QuotaShedError,
    default_priority_for_stage,
    estimate_request_tokens,
    extract_retry_after_ms,
    is_rate_limit_error,
    provider_key_for,
)

# First-token budget per live stage (ARCHITECTURE §4). A model whose last golden-set benchmark
# is slower may not serve the stage (R6).
FIRST_TOKEN_BUDGET_MS: dict[str, int] = {"trigger": 150, "suggest": 450, "suggest_backup": 450}
CIRCUIT_FAILURES = 3
CIRCUIT_WINDOW_MS = 30_000
CIRCUIT_OPEN_MS = 60_000

AdapterFactory = Callable[[StageRoute], LLMAdapter]
Source = Literal["primary", "backup"]


class AllProvidersFailed(RuntimeError):
    pass


class ModelFailsR1(ValueError):
    pass


@dataclass
class RouteResult:
    """Filled in while streaming; the pipeline copies it into card_timings (P2.7)."""

    winner: Source | None = None
    provider: str | None = None
    model: str | None = None
    first_token_at_ms: int | None = None
    fallback_reason: Literal["timeout", "error", "circuit_open"] | None = None
    prompt_tokens: int = 0
    completion_tokens: int = 0
    cached_tokens: int = 0
    cache_read_input_tokens: int = 0
    cache_creation_input_tokens: int = 0

    @property
    def cache_hit_ratio(self) -> float:
        return self.cached_tokens / self.prompt_tokens if self.prompt_tokens > 0 else 0.0


class _Circuit:
    def __init__(self, clock: Clock) -> None:
        self._clock = clock
        self._failures: deque[int] = deque()
        self._open_until = -1

    def is_open(self) -> bool:
        return self._clock.now_ms() < self._open_until

    def record_failure(self) -> None:
        now = self._clock.now_ms()
        self._failures.append(now)
        while self._failures and now - self._failures[0] > CIRCUIT_WINDOW_MS:
            self._failures.popleft()
        if len(self._failures) >= CIRCUIT_FAILURES:
            self._open_until = now + CIRCUIT_OPEN_MS
            self._failures.clear()

    def record_success(self) -> None:
        self._failures.clear()


class ModelRouter:
    def __init__(
        self,
        config: RoutingConfig,
        factory: AdapterFactory,
        clock: Clock,
        quota: QuotaGovernor | None = None,
    ) -> None:
        self._config = config
        self._factory = factory
        self._clock = clock
        self.quota = quota or QuotaGovernor(clock)
        self._adapters: dict[tuple[str, str, str | None, str | None], LLMAdapter] = {}
        self._circuits: dict[tuple[str, str, str, str | None, str | None], _Circuit] = {}

    def resolve(self, stage: Stage, company: CompanyRouting) -> StageRoute:
        route = company.overrides.get(stage) or self._config.stages.get(stage)
        if route is None:
            raise KeyError(f"no route for stage {stage!r}")
        return route

    def adapter_for(self, stage: Stage, company: CompanyRouting) -> LLMAdapter:
        route = self.resolve(stage, company)
        # api_key_env is part of the identity: same endpoint, different key = different adapter.
        key = (route.provider, route.model, route.base_url, route.api_key_env)
        adapter = self._adapters.get(key)
        if adapter is None:
            adapter = self._adapters[key] = self._factory(route)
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

    def _backup_stage(self, stage: Stage, company: CompanyRouting) -> Stage | None:
        backup = BACKUP_STAGE.get(stage)
        if backup is None or backup in company.backup_disabled:
            return None
        if backup not in company.overrides and backup not in self._config.stages:
            return None
        return backup

    def _circuit(self, company: CompanyRouting, route: StageRoute) -> _Circuit:
        key = (company.company_id, route.provider, route.model, route.base_url, route.api_key_env)
        circuit = self._circuits.get(key)
        if circuit is None:
            circuit = self._circuits[key] = _Circuit(self._clock)
        return circuit

    async def warm(self, stage: Stage, company: CompanyRouting) -> None:
        """Open connections and prime caches for the stage and its backup at call start."""
        stages = [stage]
        backup = self._backup_stage(stage, company)
        if backup is not None:
            stages.append(backup)
        await asyncio.gather(*(self.adapter_for(s, company).warm() for s in stages))

    async def stream(
        self,
        stage: Stage,
        req: LLMRequest,
        *,
        company: CompanyRouting,
        t0_ms: int,
        result: RouteResult | None = None,
        priority: PriorityClass | None = None,
    ) -> AsyncGenerator[LLMChunk, None]:
        result = result if result is not None else RouteResult()
        eff_priority: PriorityClass = priority or default_priority_for_stage(stage)
        primary_route = self.resolve(stage, company)
        backup_stage = self._backup_stage(stage, company)
        primary_circuit = self._circuit(company, primary_route)
        queue: asyncio.Queue[tuple[Source, LLMChunk | BaseException | None]] = asyncio.Queue()
        tasks: dict[Source, asyncio.Task[None]] = {}
        failed: set[Source] = set()
        estimated_by_source: dict[Source, int] = {}
        entry_by_source: dict[Source, Any] = {}
        route_by_source: dict[Source, StageRoute] = {}

        def request_for(which: Stage) -> LLMRequest:
            # Each model runs with its own route's settings, not the primary's (T-019).
            settings = self.resolve(which, company).settings
            if not settings:
                return req
            return replace(
                req,
                max_tokens=int(settings.get("max_tokens", req.max_tokens)),
                temperature=float(settings.get("temperature", req.temperature)),
                settings=dict(settings),
            )

        async def pump(source: Source, adapter: LLMAdapter, which: Stage) -> None:
            route_used = self.resolve(which, company)
            q_key = provider_key_for(route_used)
            est = estimate_request_tokens(
                req, max_tokens=int(route_used.settings.get("max_tokens", req.max_tokens))
            )
            estimated_by_source[source] = est
            route_by_source[source] = route_used
            entry_by_source[source] = self.quota.record_request(q_key, est_tokens=est)
            try:
                async for chunk in adapter.stream(request_for(which)):
                    await queue.put((source, chunk))
                await queue.put((source, None))
            except asyncio.CancelledError:
                raise
            except Exception as err:  # reported through the queue; the race decides what to do
                if is_rate_limit_error(err):
                    self.quota.record_429(q_key, retry_after_ms=extract_retry_after_ms(err))
                await queue.put((source, err))

        def start(source: Source, which: Stage) -> None:
            tasks[source] = asyncio.create_task(
                pump(source, self.adapter_for(which, company), which)
            )

        def start_backup(reason: Literal["timeout", "error", "circuit_open"]) -> None:
            if backup_stage is None or "backup" in tasks:
                return
            b_route = self.resolve(backup_stage, company)
            b_est = estimate_request_tokens(
                req, max_tokens=int(b_route.settings.get("max_tokens", req.max_tokens))
            )
            b_decision = self.quota.allow(
                provider_key_for(b_route), priority=eff_priority, est_tokens=b_est
            )
            if not b_decision.allowed:
                return
            try:
                adapter = self.adapter_for(backup_stage, company)
            except ModelFailsR1:
                return  # a backup that cannot meet R1 is no backup (R6); race on without it
            result.fallback_reason = result.fallback_reason or reason
            tasks["backup"] = asyncio.create_task(pump("backup", adapter, backup_stage))

        p_est = estimate_request_tokens(
            req, max_tokens=int(primary_route.settings.get("max_tokens", req.max_tokens))
        )
        p_decision = self.quota.allow(
            provider_key_for(primary_route), priority=eff_priority, est_tokens=p_est
        )
        if not p_decision.allowed:
            if eff_priority == "P0_LIVE" and backup_stage is not None:
                start_backup("circuit_open")
                if "backup" not in tasks:
                    raise QuotaShedError(f"{stage}: {p_decision.reason}")
            else:
                raise QuotaShedError(f"{stage}: {p_decision.reason}")
        elif primary_circuit.is_open() and backup_stage is not None:
            start_backup("circuit_open")
        else:
            start("primary", stage)

        deadline_task: asyncio.Task[None] | None = None
        if primary_route.first_token_ms is not None and "primary" in tasks:
            wait = t0_ms + primary_route.first_token_ms - self._clock.now_ms()
            deadline_task = asyncio.create_task(self._clock.sleep(wait))

        winner: Source | None = None
        getter: asyncio.Task[tuple[Source, LLMChunk | BaseException | None]] | None = None
        try:
            while True:
                getter = asyncio.create_task(queue.get())
                waiting: set[asyncio.Future[Any]] = {getter}
                if winner is None and deadline_task is not None and not deadline_task.done():
                    waiting.add(deadline_task)
                done, _ = await asyncio.wait(waiting, return_when=asyncio.FIRST_COMPLETED)
                if getter not in done:
                    getter.cancel()
                    start_backup("timeout")
                    continue
                source, item = getter.result()
                if winner is not None and source != winner:
                    continue
                if isinstance(item, BaseException):
                    failed.add(source)
                    if source == "primary":
                        primary_circuit.record_failure()
                    if winner is not None:
                        raise item
                    start_backup("error")
                    if failed >= set(tasks):
                        raise AllProvidersFailed(f"{stage}: every provider failed") from item
                    continue
                if item is None:
                    if winner is None:  # finished without a single chunk: treat as a failure
                        failed.add(source)
                        if source == "primary":
                            primary_circuit.record_failure()
                            start_backup("error")
                        if failed >= set(tasks):
                            raise AllProvidersFailed(f"{stage}: empty response")
                        continue
                    return
                if winner is None:
                    if not item.text and item.usage is not None:
                        continue
                    winner = source
                    route = (
                        primary_route
                        if source == "primary"
                        else self.resolve(backup_stage or stage, company)
                    )
                    result.winner, result.provider, result.model = (
                        source,
                        route.provider,
                        route.model,
                    )
                    result.first_token_at_ms = self._clock.now_ms()
                    if source == "primary":
                        primary_circuit.record_success()
                    loser: Source = "backup" if source == "primary" else "primary"
                    if loser in tasks:
                        tasks[loser].cancel()
                if item.usage is not None:
                    result.prompt_tokens = item.usage.prompt_tokens
                    result.completion_tokens = item.usage.completion_tokens
                    result.cached_tokens = item.usage.cached_tokens
                    result.cache_read_input_tokens = item.usage.cache_read_input_tokens
                    result.cache_creation_input_tokens = item.usage.cache_creation_input_tokens
                    if source in route_by_source:
                        self.quota.record_actual_usage(
                            provider_key_for(route_by_source[source]),
                            estimated_tokens=estimated_by_source.get(source, 0),
                            actual_tokens=item.usage.prompt_tokens + item.usage.completion_tokens,
                            entry=entry_by_source.get(source),
                        )
                yield item
        finally:
            if getter is not None:
                getter.cancel()
            for task in [*tasks.values(), *([deadline_task] if deadline_task else [])]:
                task.cancel()
            for task in tasks.values():
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await task
