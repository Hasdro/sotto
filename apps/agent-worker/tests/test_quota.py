"""Tests for per-provider RPM/TPM QuotaGovernor and priority shedding."""

from __future__ import annotations

import asyncio

import pytest

from sotto_worker.adapters.llm.fake import FakeLLM
from sotto_worker.clock import FakeClock
from sotto_worker.contracts import LLMAdapter, LLMRequest, LLMUsage, Message
from sotto_worker.router import (
    CompanyRouting,
    ModelRouter,
    QuotaGovernor,
    QuotaLimits,
    QuotaShedError,
    RoutingConfig,
    StageRoute,
)

REQ = LLMRequest(system="s", messages=[Message(role="user", content="hello")], max_tokens=100)


class _RateLimitError(RuntimeError):
    def __init__(
        self, retry_after: str | None = None, *, retry_after_ms: int | None = None
    ) -> None:
        super().__init__("rate limited")
        self.status_code = 429
        self.retry_after_ms = retry_after_ms

        class _Resp:
            headers = {"retry-after": retry_after} if retry_after is not None else {}

        self.response = _Resp()


def test_quota_governor_keys_by_provider_api_key_and_base_url_with_60s_window() -> None:
    clock = FakeClock()
    gov = QuotaGovernor(clock, default_limits=QuotaLimits(rpm=4, tpm=1000))
    k1 = ("openai_compatible", "GROQ_API_KEY", "https://api.groq.com/openai/v1")
    k2 = (
        "openai_compatible",
        "GEMINI_API_KEY",
        "https://generativelanguage.googleapis.com/v1beta/openai/",
    )

    # Reserve 3 requests on k1 -> 75% of RPM (4); P2_BACKGROUND sheds, P0_LIVE stays allowed.
    for _ in range(3):
        assert gov.allow(k1, priority="P0_LIVE", est_tokens=10).allowed
        gov.record_request(k1, est_tokens=10)

    d_bg = gov.allow(k1, priority="P2_BACKGROUND", est_tokens=10)
    assert d_bg.allowed is False
    assert gov.allow(k1, priority="P0_LIVE", est_tokens=10).allowed is True
    # Separate provider/key/base_url is completely unaffected.
    assert gov.allow(k2, priority="P2_BACKGROUND", est_tokens=10).allowed is True

    # After 60 s rolling window expires, P2_BACKGROUND is allowed again.
    asyncio.run(clock.advance(60_001))
    assert gov.allow(k1, priority="P2_BACKGROUND", est_tokens=10).allowed is True


def test_quota_governor_tpm_sheds_p2_and_tracks_actual_usage() -> None:
    clock = FakeClock()
    gov = QuotaGovernor(clock, default_limits=QuotaLimits(rpm=100, tpm=1000))
    k = ("fake", None, None)
    gov.record_request(k, est_tokens=200)
    gov.record_actual_usage(k, estimated_tokens=200, actual_tokens=800)
    assert gov.current_usage(k) == (1, 800)
    # 800 / 1000 = 80% >= 75% -> P2_BACKGROUND sheds, P0_LIVE & P1_SAFETY proceed.
    assert gov.allow(k, priority="P2_BACKGROUND", est_tokens=50).allowed is False
    assert gov.allow(k, priority="P1_SAFETY", est_tokens=50).allowed is True
    assert gov.allow(k, priority="P0_LIVE", est_tokens=50).allowed is True


async def test_router_sheds_call_state_under_quota_pressure_without_hurting_suggest() -> None:
    clock = FakeClock()
    m_suggest = FakeLLM(
        clock=clock,
        model="m-suggest",
        text="SAY: Book Thursday.",
        first_token_ms=50,
        usage=LLMUsage(prompt_tokens=100, completion_tokens=10),
    )
    m_state = FakeLLM(clock=clock, model="m-state", text="Stage: Discovery", first_token_ms=50)
    adapters: dict[str, LLMAdapter] = {"m-suggest": m_suggest, "m-state": m_state}
    config = RoutingConfig(
        stages={
            "suggest": StageRoute(
                provider="openai_compatible",
                model="m-suggest",
                api_key_env="GROQ_API_KEY",
                base_url="https://api.groq.com/openai/v1",
                first_token_ms=700,
            ),
            "call_state": StageRoute(
                provider="openai_compatible",
                model="m-state",
                api_key_env="GROQ_API_KEY",
                base_url="https://api.groq.com/openai/v1",
            ),
        }
    )
    gov = QuotaGovernor(clock, default_limits=QuotaLimits(rpm=4, tpm=50_000))
    router = ModelRouter(config, lambda r: adapters[r.model], clock, quota=gov)
    co = CompanyRouting("c1")

    # 3 live suggest calls push RPM to 3/4 (75%).
    for _ in range(3):
        task = asyncio.create_task(
            router.stream("suggest", REQ, company=co, t0_ms=clock.now_ms()).__anext__()
        )
        await clock.advance(200)
        await task

    # P2_BACKGROUND call_state MUST shed immediately without touching m_state.
    with pytest.raises(QuotaShedError):
        async for _ in router.stream("call_state", REQ, company=co, t0_ms=clock.now_ms()):
            pass
    assert m_state.requests == []

    # P0_LIVE suggest STILL runs cleanly!
    task = asyncio.create_task(
        router.stream("suggest", REQ, company=co, t0_ms=clock.now_ms()).__anext__()
    )
    await clock.advance(200)
    chunk = await task
    assert chunk.text == "SAY:"


async def test_router_records_429_retry_after_and_routes_live_to_backup() -> None:
    clock = FakeClock()
    m1 = FakeLLM(
        clock=clock,
        model="m1",
        first_token_ms=10,
        error=_RateLimitError(retry_after="10"),
    )
    m2 = FakeLLM(clock=clock, model="m2", text="SAY: Backup ok.", first_token_ms=20)
    adapters: dict[str, LLMAdapter] = {"m1": m1, "m2": m2}
    config = RoutingConfig(
        stages={
            "suggest": StageRoute(
                provider="openai_compatible",
                model="m1",
                api_key_env="GROQ_API_KEY",
                base_url="https://api.groq.com/openai/v1",
                first_token_ms=700,
            ),
            "suggest_backup": StageRoute(
                provider="openai_compatible",
                model="m2",
                api_key_env="GEMINI_API_KEY",
                base_url="https://generativelanguage.googleapis.com/v1beta/openai/",
                first_token_ms=700,
            ),
        }
    )
    router = ModelRouter(config, lambda r: adapters[r.model], clock)
    co = CompanyRouting("c1")

    async def consume() -> str:
        return "".join([c.text async for c in router.stream("suggest", REQ, company=co, t0_ms=0)])

    t1 = asyncio.create_task(consume())
    await clock.advance(200)
    assert await t1 == "SAY: Backup ok."
    assert len(m1.requests) == 1

    # Second call during 10s Retry-After cooldown skips m1 immediately and goes straight to backup!
    t2 = asyncio.create_task(consume())
    await clock.advance(200)
    assert await t2 == "SAY: Backup ok."
    assert len(m1.requests) == 1


def test_quota_helpers_and_safety_hard_limit_branches() -> None:
    from sotto_worker.router.quota import extract_retry_after_ms, is_rate_limit_error

    err_ms = _RateLimitError(retry_after_ms=2500)
    assert is_rate_limit_error(err_ms) is True
    assert is_rate_limit_error(RuntimeError("x")) is False
    assert extract_retry_after_ms(err_ms) == 2500
    assert extract_retry_after_ms(_RateLimitError(retry_after=None)) is None
    assert extract_retry_after_ms(_RateLimitError(retry_after="not-a-num")) is None

    clock = FakeClock()
    key = ("fake", None, None)
    gov = QuotaGovernor(clock, default_limits=QuotaLimits(rpm=2, tpm=100))
    assert gov.in_cooldown(key) is False
    # Empty window record_actual_usage initializes entry cleanly.
    gov.record_actual_usage(key, estimated_tokens=0, actual_tokens=60)
    gov.record_request(key, est_tokens=40)
    # TPM == 100 >= hard limit -> P1_SAFETY denies!
    assert gov.allow(key, priority="P1_SAFETY", est_tokens=1).allowed is False
    gov.record_429(key, retry_after_ms=1000)
    assert gov.in_cooldown(key) is True


async def test_router_quota_sheds_live_when_both_primary_and_backup_cooldown() -> None:
    clock = FakeClock()
    m1 = FakeLLM(clock=clock, model="m1", text="SAY: 1")
    m2 = FakeLLM(clock=clock, model="m2", text="SAY: 2")
    config = RoutingConfig(
        stages={
            "suggest": StageRoute(provider="fake", model="m1", first_token_ms=700),
            "suggest_backup": StageRoute(
                provider="openai_compatible",
                model="m2",
                api_key_env="GEMINI_API_KEY",
                first_token_ms=700,
            ),
        }
    )
    router = ModelRouter(config, lambda r: {"m1": m1, "m2": m2}[r.model], clock)
    co = CompanyRouting("c1")
    router.quota.record_429(("fake", None, None), retry_after_ms=30_000)
    router.quota.record_429(("openai_compatible", "GEMINI_API_KEY", None), retry_after_ms=30_000)
    with pytest.raises(QuotaShedError):
        async for _ in router.stream("suggest", REQ, company=co, t0_ms=0):
            pass

    # Disabled backup also raises QuotaShedError cleanly on P0_LIVE cooldown.
    with pytest.raises(QuotaShedError):
        async for _ in router.stream(
            "suggest",
            REQ,
            company=CompanyRouting("c1", backup_disabled={"suggest_backup"}),
            t0_ms=0,
        ):
            pass


def test_quota_concurrent_requests_reconcile_only_their_own_entry() -> None:
    clock = FakeClock()
    key = ("fake", None, None)
    gov = QuotaGovernor(clock, default_limits=QuotaLimits(rpm=10, tpm=5000))
    h1 = gov.record_request(key, est_tokens=100)
    h2 = gov.record_request(key, est_tokens=500)
    assert gov.current_usage(key) == (2, 600)

    # Reconciling h1 updates only h1 (not the later h2 entry), and repeats are idempotent.
    gov.record_actual_usage(key, estimated_tokens=100, actual_tokens=140, entry=h1)
    gov.record_actual_usage(key, estimated_tokens=100, actual_tokens=999, entry=h1)
    assert h1.tokens == 140
    assert h2.tokens == 500
    assert gov.current_usage(key) == (2, 640)
