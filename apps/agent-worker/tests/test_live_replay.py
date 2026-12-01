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

    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    assert main(["--live"]) == 1
    assert "GROQ_API_KEY is not set" in capsys.readouterr().out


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
    assert len(candidates) >= 2
    labels = [c.label for c in candidates]
    assert any("gpt-oss-20b" in lb for lb in labels)
    assert any("gemini-2.5-flash" in lb for lb in labels)

    parsed = parse_candidate("gemini:gemini-2.5-flash:reasoning_effort=none", catalog, seed_cfg)
    assert parsed.route.model == "gemini-2.5-flash"
    assert parsed.route.settings["reasoning_effort"] == "none"

    parsed_default = parse_candidate("default", catalog, seed_cfg)
    assert parsed_default.route == seed_cfg.stages["suggest"]


async def test_live_bakeoff_compares_multiple_candidates_with_mock_adapters() -> None:
    selected_ids = {
        "price-objection",
        "small-talk-skip",
        "arabic-mixed-tech",
        "policy-guard-and-no-safe-answer",
    }
    calls = [c for c in load_all(DEMO / "calls") if c.id in selected_ids]
    seed_cfg = RoutingConfig.load(SEED / "models" / "default.yaml")
    candidates = [
        CandidateSpec(
            label="groq/openai/gpt-oss-20b (low)",
            route=StageRoute(
                provider="openai_compatible",
                model="openai/gpt-oss-20b",
                base_url=GROQ,
                api_key_env="GROQ_API_KEY",
                settings={"reasoning_effort": "low"},
            ),
        ),
        CandidateSpec(
            label="gemini/gemini-2.5-flash (none)",
            route=StageRoute(
                provider="openai_compatible",
                model="gemini-2.5-flash",
                base_url=GEMINI,
                api_key_env="GEMINI_API_KEY",
                settings={"reasoning_effort": "none"},
            ),
        ),
        CandidateSpec(
            label="groq/openai/gpt-oss-120b (low)",
            route=StageRoute(
                provider="openai_compatible",
                model="openai/gpt-oss-120b",
                base_url=GROQ,
                api_key_env="GROQ_API_KEY",
                settings={"reasoning_effort": "low"},
            ),
        ),
    ]
    delays = {"openai/gpt-oss-20b": 5, "gemini-2.5-flash": 20, "openai/gpt-oss-120b": 45}

    def factory(route: StageRoute, clock: Clock, _env: Mapping[str, str]) -> LLMAdapter:
        return _MockCandidateLLM(route, clock, delays.get(route.model, 10))

    results = await run_bakeoff(
        calls,
        env={"GROQ_API_KEY": "gk", "GEMINI_API_KEY": "mk"},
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
    assert "groq/openai/gpt-oss-20b" in table
    assert "gemini/gemini-2.5-flash" in table

    # Missing credentials without adapter_factory skips cleanly without network calls
    skipped = await run_bakeoff(calls[:1], env={}, candidates=candidates[:1], base_config=seed_cfg)
    assert len(skipped) == 1
    assert skipped[0].skipped_reason is not None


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
