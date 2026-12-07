"""P2.3 live smoke test: model-ID check against each provider's /models list, and the live replay
(real clock) — exercised here with mocked HTTP and fake models, so no keys or network."""

from __future__ import annotations

import time
from collections.abc import AsyncIterator, Mapping

import httpx
import pytest

from replay.live import (
    CandidateResult,
    CandidateSpec,
    ModelCheck,
    check_model_ids,
    default_bakeoff_candidates,
    format_bakeoff_summary,
    parse_candidate,
    replay_live,
    run_bakeoff,
)
from sotto_worker.adapters.factory import demo_fake_text, platform_key
from sotto_worker.clock import Clock
from sotto_worker.contracts import LLMAdapter, LLMChunk, LLMRequest, LLMUsage, ModelCapabilities
from sotto_worker.router import RoutingConfig, StageRoute
from sotto_worker.runtime import DEMO, SEED
from sotto_worker.scenarios import Scenario, ScriptLine, load_all
from sotto_worker.server.catalog import Catalog

GROQ = "https://api.groq.com/openai/v1"
GEMINI = "https://generativelanguage.googleapis.com/v1beta/openai/"


def _route(model: str, base_url: str, key: str | None) -> StageRoute:
    return StageRoute(provider="openai_compatible", model=model, base_url=base_url, api_key_env=key)


CONFIG = RoutingConfig(
    stages={
        "stt": StageRoute(provider="fake", model="fake-stt"),
        "suggest": _route("openai/gpt-oss-20b", GROQ, "GROQ_API_KEY"),
        "summary": _route("openai/gpt-oss-120b", GROQ, "GROQ_API_KEY"),
        "suggest_backup": _route("gemini-2.5-flash", GEMINI, "GEMINI_API_KEY"),
        "judge": _route("gemini-9-ultra", GEMINI, "GEMINI_API_KEY"),
    }
)


class ModelsServer:
    """Serves GET {base}/models like Groq (plain ids) and Gemini ("models/…" ids)."""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if request.url.host == "api.groq.com":
            ids = ["openai/gpt-oss-20b", "openai/gpt-oss-120b"]
        else:
            ids = ["models/gemini-2.5-flash", "models/gemini-2.5-pro"]
        return httpx.Response(200, json={"object": "list", "data": [{"id": i} for i in ids]})


def test_platform_key_is_bound_to_its_host() -> None:
    env = {"GROQ_API_KEY": "gk"}
    assert platform_key(_route("m", GROQ, "GROQ_API_KEY"), env) == "gk"
    assert platform_key(_route("m", "http://localhost:11434/v1", None), env) is None
    with pytest.raises(ValueError, match=r"may only be sent to api\.groq\.com"):
        platform_key(_route("m", "https://evil.example/v1", "GROQ_API_KEY"), env)


async def test_model_check_reports_ok_missing_and_no_key() -> None:
    server = ModelsServer()
    async with httpx.AsyncClient(transport=httpx.MockTransport(server)) as client:
        results = await check_model_ids(
            CONFIG, {"GROQ_API_KEY": "gk", "GEMINI_API_KEY": "mk"}, client
        )
    by_stage = {r.stage: r for r in results}
    assert "stt" not in by_stage  # only openai_compatible routes are listed
    assert by_stage["suggest"].status == "ok"
    assert by_stage["summary"].status == "ok"
    assert by_stage["suggest_backup"].status == "ok"  # "models/" prefix is ignored
    assert by_stage["judge"].status == "missing"
    # one request per provider, each with its own key, each only to its own host
    assert len(server.requests) == 2
    auth = {r.url.host: r.headers["authorization"] for r in server.requests}
    assert auth == {"api.groq.com": "Bearer gk", "generativelanguage.googleapis.com": "Bearer mk"}


async def test_model_check_without_key_sends_nothing() -> None:
    server = ModelsServer()
    async with httpx.AsyncClient(transport=httpx.MockTransport(server)) as client:
        results = await check_model_ids(CONFIG, {"GROQ_API_KEY": "gk"}, client)
    assert {r.stage: r.status for r in results}["suggest_backup"] == "no key"
    assert all(r.url.host == "api.groq.com" for r in server.requests)


async def test_model_check_reports_http_errors() -> None:
    def deny(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"error": {"message": "bad key"}})

    async with httpx.AsyncClient(transport=httpx.MockTransport(deny)) as client:
        results = await check_model_ids(CONFIG, {"GROQ_API_KEY": "gk"}, client)
    suggest = next(r for r in results if r.stage == "suggest")
    assert suggest == ModelCheck(
        stage="suggest", model="openai/gpt-oss-20b", host="api.groq.com", status="HTTP 401"
    )


async def test_live_replay_runs_the_real_pipeline_on_a_real_clock() -> None:
    scenario = Scenario(
        id="mini",
        title="mini",
        language="en",
        lines=(
            ScriptLine(
                "customer", "And can I see the show apartment this weekend?", 0, 0, "playbook"
            ),
            ScriptLine("agent", "Sure, Saturday works.", 0, 0, "no_card"),
        ),
    )
    started = time.monotonic()
    report = await replay_live([scenario], env={}, final_after_t0_ms=50, force_fake=True)
    assert time.monotonic() - started < 5
    assert report.cards == 1
    assert report.agent_triggered == 0
    assert report.unmet_expectations == []
    assert report.summary.p95_ms < 1500


def test_live_cli_refuses_without_the_primary_key(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    from replay.__main__ import main

    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    assert main(["--live"]) == 1
    assert "DEEPSEEK_API_KEY is not set" in capsys.readouterr().out


async def test_model_check_reports_a_key_bound_to_another_host() -> None:
    server = ModelsServer()
    config = RoutingConfig(
        stages={"suggest": _route("m", "https://evil.example/v1", "GROQ_API_KEY")}
    )
    async with httpx.AsyncClient(transport=httpx.MockTransport(server)) as client:
        results = await check_model_ids(config, {"GROQ_API_KEY": "gk"}, client)
    assert results[0].status == "ValueError"
    assert server.requests == []


class _MockCandidateLLM:
    """In-memory mock adapter simulating latency and prefix-cache tokens per candidate."""

    def __init__(self, route: StageRoute, clock: Clock, delay_ms: int) -> None:
        self.provider = route.provider
        self.model = route.model
        self.capabilities = ModelCapabilities(streaming=True, prompt_caching=True)
        self._clock = clock
        self._delay_ms = delay_ms
        self._seen_prefixes: set[str] = set()

    async def warm(self) -> None:
        return None

    async def stream(self, req: LLMRequest) -> AsyncIterator[LLMChunk]:
        await self._clock.sleep(self._delay_ms)
        text = demo_fake_text(req)
        prefix = req.cacheable_prefix or req.system
        sys_tok = max(1, len(prefix) // 4)
        usr_tok = max(1, sum(len(m.content) for m in req.messages) // 4)
        total_prompt = sys_tok + usr_tok
        cached = sys_tok if prefix in self._seen_prefixes else 0
        self._seen_prefixes.add(prefix)
        words = text.split(" ")
        for i, word in enumerate(words):
            if i:
                await self._clock.sleep(1)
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


async def test_live_replay_runs_expanded_8_scenarios_on_fake_mode() -> None:
    calls = load_all(DEMO / "calls")
    assert len(calls) == 8
    report = await replay_live(calls, env={}, final_after_t0_ms=5, force_fake=True)
    assert report.passed, report.unmet_expectations
    assert report.agent_triggered == 0
    assert report.skip_expected >= 6
    assert report.skip_accuracy == 1.0
    assert report.duplicate_suppressions >= 1
    assert report.duplicate_cards == 0
    assert report.policy_watch_verified >= 1
    assert report.policy_watch_failsafe >= 1
    assert report.cache_hit_ratio_2_plus > 0.3
    assert report.cost_per_call_usd is not None
    assert report.cost_per_call_usd > 0


def test_parse_candidate_and_default_bakeoff_matrix() -> None:
    seed_cfg = RoutingConfig.load(SEED / "models" / "default.yaml")
    catalog = Catalog.load(SEED / "models" / "providers.yaml")
    candidates = default_bakeoff_candidates(seed_cfg, catalog)
    assert len(candidates) == 3
    labels = [c.label for c in candidates]
    assert any("deepseek-flash" in lb for lb in labels)
    assert any("deepseek-v4-pro" in lb for lb in labels)
    assert any("gpt-oss-20b" in lb for lb in labels)
    cpro = next(c for c in candidates if "deepseek-v4-pro" in c.label)
    assert cpro.route.first_token_ms == seed_cfg.stages["suggest"].first_token_ms
    assert cpro.route.settings.get("max_tokens") == seed_cfg.stages["suggest"].settings.get(
        "max_tokens"
    )
    assert cpro.route.settings.get("temperature") == seed_cfg.stages["suggest"].settings.get(
        "temperature"
    )

    parsed = parse_candidate("gemini:gemini-2.5-flash:reasoning_effort=none", catalog, seed_cfg)
    assert parsed.route.model == "gemini-2.5-flash"
    assert parsed.route.settings["reasoning_effort"] == "none"
    assert parsed.route.first_token_ms == seed_cfg.stages["suggest"].first_token_ms

    parsed_default = parse_candidate("default", catalog, seed_cfg)
    assert parsed_default.route == seed_cfg.stages["suggest"]
    parsed_backup = parse_candidate("backup", catalog, seed_cfg)
    assert parsed_backup.route == seed_cfg.stages["suggest_backup"]

    for bad, msg in (
        ("badformat", "invalid candidate"),
        ("unknown_vendor:model", "unknown LLM vendor"),
        ("groq:model:missing_eq", "invalid setting"),
    ):
        with pytest.raises(ValueError, match=msg):
            parse_candidate(bad, catalog, seed_cfg)


async def test_live_bakeoff_compares_multiple_candidates_with_mock_adapters() -> None:
    calls = load_all(DEMO / "calls")
    assert len(calls) == 8
    seed_cfg = RoutingConfig.load(SEED / "models" / "default.yaml")
    catalog = Catalog.load(SEED / "models" / "providers.yaml")
    candidates = default_bakeoff_candidates(seed_cfg, catalog)
    delays = {"deepseek-flash": 5, "deepseek-v4-pro": 20, "openai/gpt-oss-20b": 45}

    def factory(route: StageRoute, clock: Clock, _env: Mapping[str, str]) -> LLMAdapter:
        return _MockCandidateLLM(route, clock, delays.get(route.model, 10))

    results = await run_bakeoff(
        calls,
        env={"DEEPSEEK_API_KEY": "dk", "GROQ_API_KEY": "gk"},
        candidates=candidates,
        base_config=seed_cfg,
        final_after_t0_ms=5,
        adapter_factory=factory,
    )
    assert len(results) == 3
    assert all(r.skipped_reason is None for r in results)
    assert all(r.report.passed for r in results)
    assert results[0].report.summary.p50_ms <= results[2].report.summary.p50_ms

    table = format_bakeoff_summary(results)
    assert "p50 ms" in table
    assert "p95 ms" in table
    assert "C7" in table
    assert "SKIP%" in table
    assert "cache%" in table
    assert "USD/call" in table
    assert "deepseek-flash" in table
    assert "deepseek-v4-pro" in table
    assert "gpt-oss-20b" in table

    # Missing credentials without adapter_factory skips cleanly without network calls
    skipped = await run_bakeoff(calls[:1], env={}, candidates=candidates[:1], base_config=seed_cfg)
    assert len(skipped) == 1
    assert skipped[0].skipped_reason is not None
    skipped_summary = format_bakeoff_summary(
        [
            *skipped,
            CandidateResult(
                candidate=candidates[1],
                report=results[1].report,
                cost_per_call_usd=None,
            ),
        ]
    )
    assert "SKIPPED (" in skipped_summary
    assert "n/a" in skipped_summary


async def test_live_cli_bakeoff_mode_uses_mocked_checks_without_network(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    from replay import __main__ as replay_main
    from replay import live as live_mod

    async def fake_checks(
        _cfg: RoutingConfig, _env: Mapping[str, str], _client: object
    ) -> list[ModelCheck]:
        return [ModelCheck("suggest", "openai/gpt-oss-20b", "api.groq.com", "ok")]

    async def fake_bakeoff(
        scenarios: list[Scenario],
        env: Mapping[str, str],
        candidates: list[CandidateSpec],
        **_kw: object,
    ) -> list[CandidateResult]:
        return await run_bakeoff(
            scenarios[:1],
            env,
            candidates[:1],
            final_after_t0_ms=20,
            force_fake=True,
        )

    monkeypatch.setattr(replay_main, "check_model_ids", fake_checks)
    monkeypatch.setattr(live_mod, "run_bakeoff", fake_bakeoff)
    monkeypatch.setattr(replay_main, "run_bakeoff", fake_bakeoff)
    code = await replay_main.run_live(
        {"GROQ_API_KEY": "gk", "GEMINI_API_KEY": "mk"},
        candidates=["groq:openai/gpt-oss-20b:reasoning_effort=low"],
        bakeoff=True,
    )
    assert code == 0
    out = capsys.readouterr().out
    assert "Bake-off comparison" in out
    assert "USD/call" in out


async def test_live_replay_isolates_shared_stage_models_and_closes_pooled_clients() -> None:
    """Shared model IDs across suggest/call_state and backup/quality_judge must not collide."""
    shared_suggest = StageRoute(
        provider="openai_compatible",
        model="openai/gpt-oss-20b",
        base_url=GROQ,
        api_key_env="GROQ_API_KEY",
        first_token_ms=25,
    )
    shared_call_state = StageRoute(
        provider="openai_compatible",
        model="openai/gpt-oss-20b",
        base_url=GROQ,
        api_key_env="GROQ_API_KEY",
    )
    shared_backup = StageRoute(
        provider="openai_compatible",
        model="gemini-2.5-flash",
        base_url=GEMINI,
        api_key_env="GEMINI_API_KEY",
        first_token_ms=100,
    )
    shared_judge = StageRoute(
        provider="openai_compatible",
        model="gemini-2.5-flash",
        base_url=GEMINI,
        api_key_env="GEMINI_API_KEY",
    )
    cfg = RoutingConfig(
        stages={
            "suggest": shared_suggest,
            "suggest_backup": shared_backup,
            "call_state": shared_call_state,
            "quality_judge": shared_judge,
        }
    )

    class _CloseTracker:
        def __init__(self) -> None:
            self.closed = False

        async def close(self) -> None:
            self.closed = True

    class _PooledFakeAdapter(_MockCandidateLLM):
        def __init__(self, route: StageRoute, clock: Clock, delay_ms: int) -> None:
            super().__init__(route, clock, delay_ms)
            self._client = _CloseTracker()

    created: list[_PooledFakeAdapter] = []

    def factory(route: StageRoute, clock: Clock, _env: Mapping[str, str]) -> LLMAdapter:
        # Make suggest slower than 25ms first_token_ms so suggest_backup also races & runs
        delay = 80 if route.model == "openai/gpt-oss-20b" else 5
        adapter = _PooledFakeAdapter(route, clock, delay)
        created.append(adapter)
        return adapter

    calls = {c.id: c for c in load_all(DEMO / "calls")}
    selected = [calls["price-objection"], calls["policy-guard-and-no-safe-answer"]]
    report = await replay_live(
        selected,
        env={"GROQ_API_KEY": "gk", "GEMINI_API_KEY": "mk"},
        final_after_t0_ms=5,
        config=cfg,
        adapter_factory=factory,
    )
    assert report.passed, report.unmet_expectations
    # Pooled across both stages & both scenarios: only 2 underlying adapters created & closed!
    assert len(created) == 2
    assert all(a._client.closed for a in created)
    # Per-stage usage buckets remained isolated despite shared model IDs
    assert report.llm_usage["suggest"][0] >= 1
    assert report.llm_usage["call_state"][0] >= 1
    assert report.llm_usage["suggest_backup"][0] >= 1
    assert report.llm_usage["quality_judge"][0] == 3
    assert report.policy_watch_verified >= 1
    assert report.policy_watch_failsafe >= 1


async def test_live_replay_overlapped_and_trailing_overlap_preserve_stt_final_ms() -> None:
    calls = {c.id: c for c in load_all(DEMO / "calls")}
    mid = calls["mid-thought-continuity"]
    report = await replay_live([mid], env={}, final_after_t0_ms=25, force_fake=True)
    assert report.passed
    assert all(r.stt_final_ms >= 25 for r in report.records)

    trailing = Scenario(
        id="trailing-live-overlap",
        title="trailing live overlap",
        language="en",
        lines=(
            ScriptLine(
                speaker="customer",
                text="Still thinking aloud and",
                gap_ms=400,
                duration_ms=1000,
                expect="ai_or_holding",
                overlap_next_ms=5,
            ),
        ),
    )
    bad = await replay_live([trailing], env={}, final_after_t0_ms=10, force_fake=True)
    assert bad.unmet_expectations
    assert not bad.passed


async def test_live_cli_validates_selected_candidate_keys_and_checks_candidate_models(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    from replay import __main__ as replay_main
    from replay.synthetic import ReplayReport

    checked_models: list[tuple[str, str]] = []

    async def fake_checks(
        cfg: RoutingConfig, _env: Mapping[str, str], _client: object
    ) -> list[ModelCheck]:
        checked_models.clear()
        for stage, route in cfg.stages.items():
            checked_models.append((stage, route.model))
        return [
            ModelCheck(stage, route.model, "generativelanguage.googleapis.com", "ok")
            for stage, route in cfg.stages.items()
        ]

    async def fake_run_bakeoff(
        scenarios: list[Scenario],
        env: Mapping[str, str],
        candidates: list[CandidateSpec],
        **_kw: object,
    ) -> list[CandidateResult]:
        return await run_bakeoff(
            scenarios[:1],
            env,
            candidates,
            final_after_t0_ms=5,
            force_fake=True,
        )

    # 1. --candidate gemini:... succeeds with ONLY GEMINI_API_KEY (no GROQ_API_KEY needed!)
    monkeypatch.setattr(replay_main, "check_model_ids", fake_checks)
    monkeypatch.setattr(replay_main, "run_bakeoff", fake_run_bakeoff)
    code = await replay_main.run_live(
        {"GEMINI_API_KEY": "mk"},
        candidates=["gemini:gemini-2.5-flash:reasoning_effort=none"],
        bakeoff=True,
    )
    assert code == 0
    assert ("suggest", "gemini-2.5-flash") in checked_models
    capsys.readouterr()

    # 2. Missing selected candidate key fails cleanly
    code_no_key = await replay_main.run_live(
        {"GROQ_API_KEY": "gk"},
        candidates=["gemini:gemini-2.5-flash"],
    )
    assert code_no_key == 1
    assert "GEMINI_API_KEY" in capsys.readouterr().out

    # 3. --bakeoff with no keys at all fails cleanly
    assert await replay_main.run_live({}, bakeoff=True) == 1
    assert "none of the bake-off keys" in capsys.readouterr().out

    # 4. Model ID check failure exits 1 before calling replay
    async def missing_checks(
        _cfg: RoutingConfig, _env: Mapping[str, str], _client: object
    ) -> list[ModelCheck]:
        return [ModelCheck("suggest", "deepseek-flash", "api.deepseek.com", "missing")]

    monkeypatch.setattr(replay_main, "check_model_ids", missing_checks)
    assert await replay_main.run_live({"DEEPSEEK_API_KEY": "dk"}) == 1
    assert "fix the model IDs above" in capsys.readouterr().out

    # 5. Non-bakeoff run_live path prints LIVE replay summary
    async def ok_checks(
        _cfg: RoutingConfig, _env: Mapping[str, str], _client: object
    ) -> list[ModelCheck]:
        return [ModelCheck("suggest", "deepseek-flash", "api.deepseek.com", "ok")]

    async def fake_replay_live(*_args: object, **_kw: object) -> ReplayReport:
        return ReplayReport()

    monkeypatch.setattr(replay_main, "check_model_ids", ok_checks)
    monkeypatch.setattr(replay_main, "replay_live", fake_replay_live)
    assert await replay_main.run_live({"DEEPSEEK_API_KEY": "dk"}) == 0
    assert "LIVE replay" in capsys.readouterr().out


async def test_live_tpm_pacer_paces_groq_and_skips_non_groq() -> None:
    import asyncio

    from replay.live import TPM_WINDOW_MS, _LiveTpmPacer
    from sotto_worker.clock import FakeClock

    clock = FakeClock()
    pacer = _LiveTpmPacer(clock, groq_tpm_budget=3000)
    groq_route = _route("openai/gpt-oss-20b", GROQ, "GROQ_API_KEY")
    gemini_route = _route("gemini-2.5-flash", GEMINI, "GEMINI_API_KEY")

    # Non-Groq routes are never throttled
    pacer.record(gemini_route, 9999)
    await pacer.wait_if_needed(gemini_route, 5000)
    assert clock.now_ms() == 0

    # Groq routes pace only once rolling 60s window + est_tokens > budget
    pacer.record(groq_route, 2000)
    await pacer.wait_if_needed(groq_route, 1000)
    assert clock.now_ms() == 0

    waiter = asyncio.create_task(pacer.wait_if_needed(groq_route, 1500))
    await clock.advance(1000)
    assert not waiter.done()
    await clock.advance(TPM_WINDOW_MS)
    assert waiter.done()
    await waiter
