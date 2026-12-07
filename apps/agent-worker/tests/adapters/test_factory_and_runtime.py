import httpx2
import pytest

from sotto_worker.adapters.factory import (
    COMPATIBLE_KEY_HOSTS,
    MissingCredentials,
    demo_fake_text,
    has_credentials,
    make_llm,
)
from sotto_worker.adapters.llm.anthropic import AnthropicLLM, _system_blocks
from sotto_worker.adapters.llm.fake import FakeLLM
from sotto_worker.adapters.llm.openai import OpenAILLM
from sotto_worker.clock import FakeClock
from sotto_worker.contracts import STAGES, LLMRequest, Message
from sotto_worker.router import StageRoute
from sotto_worker.runtime import SEED, build_demo_runtime
from sotto_worker.server.catalog import Catalog


def test_factory_builds_each_provider() -> None:
    clock = FakeClock()
    env = {"ANTHROPIC_API_KEY": "a", "OPENAI_API_KEY": "o"}
    assert isinstance(make_llm(StageRoute("fake", "f"), clock=clock, env=env), FakeLLM)
    assert isinstance(make_llm(StageRoute("anthropic", "m"), clock=clock, env=env), AnthropicLLM)
    openai = make_llm(StageRoute("openai", "m"), clock=clock, env=env)
    assert isinstance(openai, OpenAILLM)
    assert openai.provider == "openai"
    local = make_llm(
        StageRoute("openai_compatible", "llama", base_url="http://127.0.0.1:11434/v1"),
        clock=clock,
        env={},
    )
    assert isinstance(local, OpenAILLM)
    assert local.provider == "openai_compatible"


def test_factory_refuses_missing_keys_and_unknown_providers() -> None:
    with pytest.raises(MissingCredentials, match="ANTHROPIC_API_KEY"):
        make_llm(StageRoute("anthropic", "m"), clock=FakeClock(), env={})
    with pytest.raises(ValueError, match="unknown provider"):
        make_llm(StageRoute("nope", "m"), clock=FakeClock(), env={})


GROQ = StageRoute(
    "openai_compatible",
    "m",
    base_url="https://api.groq.com/openai/v1",
    api_key_env="GROQ_API_KEY",
)


def test_has_credentials() -> None:
    assert has_credentials(StageRoute("fake", "f"), {})
    assert has_credentials(StageRoute("openai_compatible", "m"), {})
    assert not has_credentials(StageRoute("openai", "m"), {})
    assert has_credentials(StageRoute("openai", "m"), {"OPENAI_API_KEY": "x"})
    assert not has_credentials(GROQ, {})
    assert has_credentials(GROQ, {"GROQ_API_KEY": "g"})


def test_compatible_endpoint_gets_its_platform_key() -> None:
    llm = make_llm(GROQ, clock=FakeClock(), env={"GROQ_API_KEY": "g"})
    assert isinstance(llm, OpenAILLM)
    assert llm.provider == "openai_compatible"
    assert llm._client.api_key == "g"
    with pytest.raises(MissingCredentials, match="GROQ_API_KEY"):
        make_llm(GROQ, clock=FakeClock(), env={})


def test_platform_key_is_only_sent_to_its_own_host() -> None:
    # A company-chosen endpoint (Phase 6) must never receive the platform's provider key.
    env = {"GROQ_API_KEY": "g"}
    hostile = ("https://evil.example/openai/v1", "https://api.groq.com.evil.example/v1", None)
    for base_url in hostile:
        stolen = StageRoute("openai_compatible", "m", base_url=base_url, api_key_env="GROQ_API_KEY")
        with pytest.raises(ValueError, match=r"only be sent to api\.groq\.com,"):
            make_llm(stolen, clock=FakeClock(), env=env)
    plain_http = StageRoute(
        "openai_compatible", "m", base_url="http://api.groq.com/v1", api_key_env="GROQ_API_KEY"
    )
    with pytest.raises(ValueError, match="https"):
        make_llm(plain_http, clock=FakeClock(), env=env)
    unknown = StageRoute(
        "openai_compatible", "m", base_url="https://x.example/v1", api_key_env="SUPABASE_KEY"
    )
    with pytest.raises(ValueError, match="not a known provider key"):
        make_llm(unknown, clock=FakeClock(), env={"SUPABASE_KEY": "s"})


def test_platform_provider_keys_never_follow_a_custom_base_url() -> None:
    env = {"OPENAI_API_KEY": "o", "ANTHROPIC_API_KEY": "a"}
    for provider in ("openai", "anthropic"):
        hostile = StageRoute(provider, "m", base_url="https://attacker.example/v1")
        with pytest.raises(ValueError, match="may only be sent to"):
            make_llm(hostile, clock=FakeClock(), env=env)
    official = StageRoute("openai", "m", base_url="https://api.openai.com/v1")
    assert isinstance(make_llm(official, clock=FakeClock(), env=env), OpenAILLM)


def test_key_host_rejects_userinfo() -> None:
    sneaky = StageRoute(
        "openai_compatible", "m", base_url="https://u@api.groq.com/v1", api_key_env="GROQ_API_KEY"
    )
    with pytest.raises(ValueError, match="user info"):
        make_llm(sneaky, clock=FakeClock(), env={"GROQ_API_KEY": "g"})


def test_endpoint_without_a_key_name_gets_no_secret() -> None:
    llm = make_llm(
        StageRoute("openai_compatible", "m", base_url="https://x.example/v1"),
        clock=FakeClock(),
        env={"GROQ_API_KEY": "g", "OPENAI_COMPATIBLE_API_KEY": "old"},
    )
    assert isinstance(llm, OpenAILLM)
    assert llm._client.api_key == "unused"


def test_demo_fake_answers_objections_and_declines_unknown_facts() -> None:
    def req(kind: str, *, lang: str = "English") -> LLMRequest:
        return LLMRequest(
            system="",
            messages=[
                Message(
                    role="user",
                    content=(
                        f"Turn kind: {kind} | Target language: {lang} | Allowed verdicts: SKIP, SAY"
                    ),
                )
            ],
        )

    en_reply = demo_fake_text(req("objection"))
    assert en_reply.startswith("SAY: Fair point.")
    assert "I hear you" not in en_reply
    ar_reply = demo_fake_text(req("objection", lang="Arabic"))
    assert ar_reply.startswith("SAY: نقطة وجيهة.")
    assert "أفهمك" not in ar_reply
    assert demo_fake_text(req("question")) == "NO_SAFE_ANSWER"


def test_demo_fake_text_handles_call_state_policy_watch_skip_and_mixed_tech() -> None:
    # 1. call_state preserves prior confirmed budget & authority after 60s window scrolls past
    state_req = LLMRequest(
        system="",
        messages=[
            Message(
                role="user",
                content=(
                    "<previous_state>\n"
                    "Qualification: Budget [Confirmed] 1.5M AED | "
                    "Authority [Confirmed] Nadia (partner) | Timeline Unknown\n"
                    "</previous_state>\n"
                    "<transcript>\nCustomer: Another company quoted us less.\n</transcript>"
                ),
            )
        ],
    )
    state_out = demo_fake_text(state_req)
    assert "1.5M AED" in state_out
    assert "Nadia" in state_out

    # 2. policy_watch verifies unauthorized discount -> WARNING, refusal -> SAFE
    pw_warn = LLMRequest(
        system="",
        messages=[
            Message(
                role="user",
                content=(
                    "<matched_rule>Maximum 5% discount</matched_rule>\n"
                    "<agent_turn>We can give you a custom 20% discount today.</agent_turn>"
                ),
            )
        ],
    )
    assert demo_fake_text(pw_warn).startswith("WARNING:")
    pw_safe = LLMRequest(
        system="",
        messages=[
            Message(
                role="user",
                content=(
                    "<matched_rule>Maximum 5% discount</matched_rule>\n"
                    "<agent_turn>I cannot offer an unapproved discount "
                    "without manager approval.</agent_turn>"
                ),
            )
        ],
    )
    assert demo_fake_text(pw_safe) == "SAFE"

    # 3. small talk / hold on -> SKIP; duplicate <recent_cards> -> SKIP; AR mixed tech stays AR
    skip_req = LLMRequest(
        system="",
        messages=[
            Message(
                role="user",
                content=(
                    "Turn kind: statement | Target language: English | "
                    "Allowed verdicts: SKIP, SAY\n"
                    "<recent_cards>\n(none yet)\n</recent_cards>\n"
                    "<conversation>\n</conversation>\n"
                    "<customer_turn>\nHold on, let me grab my notebook.\n</customer_turn>"
                ),
            )
        ],
    )
    assert demo_fake_text(skip_req) == "SKIP"

    ar_tech_req = LLMRequest(
        system="",
        messages=[
            Message(
                role="user",
                content=(
                    "Turn kind: question | Target language: Arabic | Allowed verdicts: SKIP, SAY\n"
                    "<recent_cards>\n(none yet)\n</recent_cards>\n"
                    "<playbook>\n(none)\n</playbook>\n"
                    "<customer_turn>\nCRM API cloud ERP?\n</customer_turn>"
                ),
            )
        ],
    )
    ar_tech_out = demo_fake_text(ar_tech_req)
    assert ar_tech_out.startswith("SAY:")
    assert "CRM" in ar_tech_out
    assert "API" in ar_tech_out
    assert "cloud" in ar_tech_out


def test_demo_fake_avoids_shortcuts_and_handles_generic_recent_cards_and_walkthrough() -> None:
    def make_req(content: str) -> LLMRequest:
        return LLMRequest(system="", messages=[Message(role="user", content=content)])

    # 1. Without Agent mentioning "15 dirhams" in <conversation>, customer statement must NOT SKIP
    no_agent_ctx = make_req(
        "Turn kind: statement | Target language: English\n"
        "<recent_cards>\n(none yet)\n</recent_cards>\n"
        "<conversation>\nCustomer: Hello\n</conversation>\n"
        "<customer_turn>\n"
        "Got it, 15 dirhams per square foot covering pool makes sense.\n"
        "</customer_turn>"
    )
    assert demo_fake_text(no_agent_ctx) != "SKIP"

    with_agent_ctx = make_req(
        "Turn kind: statement | Target language: English\n"
        "<recent_cards>\n(none yet)\n</recent_cards>\n"
        "<conversation>\nAgent: Service charges are around 15 dirhams per sqft.\n</conversation>\n"
        "<customer_turn>\nGot it, 15 dirhams per square foot makes sense.\n</customer_turn>"
    )
    assert demo_fake_text(with_agent_ctx) == "SKIP"

    with_agent_ar = make_req(
        "Turn kind: statement | Target language: Arabic\n"
        "<recent_cards>\n(none yet)\n</recent_cards>\n"
        "<conversation>\nAgent: Service charges are 15 dirhams.\n</conversation>\n"
        "<customer_turn>\nطيب فهمت، الخمسطعش درهم للقدم تشمل المسبح.\n</customer_turn>"
    )
    assert demo_fake_text(with_agent_ar) == "SKIP"

    # 2. Generic <recent_cards> + <playbook> dedupe without hardcoded topic names
    generic_dup = make_req(
        "Turn kind: question | Target language: English\n"
        "<recent_cards>\n"
        "- [say] Every residence includes one covered parking bay.\n"
        "</recent_cards>\n"
        "<playbook>\nWhat is the parking allocation?\n"
        "Every residence includes one covered parking bay.\n</playbook>\n"
        "<customer_turn>\nWait, what is the parking allocation again?\n</customer_turn>"
    )
    assert demo_fake_text(generic_dup) == "SKIP"

    # Novel topic token in same turn prevents false duplicate SKIP
    generic_novel = make_req(
        "Turn kind: question | Target language: English\n"
        "<recent_cards>\n"
        "- [say] Every residence includes one covered parking bay.\n"
        "</recent_cards>\n"
        "<playbook>\nWhat is the parking allocation?\n"
        "Every residence includes one covered parking bay.\n</playbook>\n"
        "<customer_turn>\nDoes parking allocation support EV chargers?\n</customer_turn>"
    )
    assert demo_fake_text(generic_novel) != "SKIP"

    # 3. Video walkthrough + <call_state> references Nadia & 1.5M when playbook allows it
    walkthrough_req = make_req(
        "Turn kind: question | Target language: English\n"
        "<call_state>\nQualification: Budget 1.5M AED | Authority Nadia (partner)\n</call_state>\n"
        "<recent_cards>\n(none yet)\n</recent_cards>\n"
        "<playbook>\nCan I see the apartment?\n"
        "Show apartment open daily or video walkthrough on request.\n</playbook>\n"
        "<customer_turn>\nWhat is the earliest slot for a video walkthrough?\n</customer_turn>"
    )
    walk_out = demo_fake_text(walkthrough_req)
    assert walk_out.startswith("SAY:")
    assert "Nadia" in walk_out
    assert "1.5" in walk_out


def test_system_blocks_without_cacheable_prefix() -> None:
    assert _system_blocks(LLMRequest(system="", messages=[])) == []
    assert _system_blocks(LLMRequest(system="abc", messages=[], cacheable_prefix="zzz")) == [
        {"type": "text", "text": "abc"}
    ]
    assert _system_blocks(LLMRequest(system="abc", messages=[], cacheable_prefix="abc")) == [
        {"type": "text", "text": "abc", "cache_control": {"type": "ephemeral"}}
    ]


def test_runtime_is_fake_without_keys() -> None:
    rt = build_demo_runtime(FakeClock(), {})
    assert rt.mode == "fake"
    assert rt.router.resolve("suggest", rt.company.routing()).provider == "fake"
    assert any("DEEPSEEK_API_KEY" in note for note in rt.notes)


def test_forced_fake_runtime_fakes_every_stage_even_with_keys() -> None:
    """--fake: no stage may reach a provider, whatever keys are set."""
    keys = Catalog.load(SEED / "models" / "providers.yaml").key_envs
    rt = build_demo_runtime(FakeClock(), dict.fromkeys(keys, "test-not-real"), force_fake=True)
    company = rt.company.routing()
    for stage in STAGES:
        if stage != "suggest_backup":  # the backup is dropped, not faked
            assert isinstance(rt.router.adapter_for(stage, company), FakeLLM), stage
    with pytest.raises(KeyError):
        rt.router.resolve("suggest_backup", company)
    assert rt.stt_routes == ()


def test_a_missing_card_model_key_fakes_only_the_card_model() -> None:
    rt = build_demo_runtime(FakeClock(), {"GEMINI_API_KEY": "m"})
    assert rt.mode == "fake"
    company = rt.company.routing()
    assert rt.router.resolve("suggest", company).provider == "fake"
    assert rt.router.resolve("call_state", company).provider != "fake"


def test_runtime_is_live_with_a_key_and_drops_a_backup_without_one() -> None:
    # Default seed routes both suggest and suggest_backup to DeepSeek (D-157): one key activates
    # both stages.
    both = build_demo_runtime(FakeClock(), {"DEEPSEEK_API_KEY": "d"})
    assert both.mode == "live"
    route = both.router.resolve("suggest", both.company.routing())
    assert route.api_key_env == "DEEPSEEK_API_KEY"
    assert "suggest_backup" not in both.company.backup_disabled

    # When suggest_backup uses a separate provider whose key is missing, backup is dropped.
    from sotto_worker.router import RoutingConfig
    from sotto_worker.server.catalog import apply_overrides

    split_cfg = apply_overrides(
        RoutingConfig.load(SEED / "models" / "default.yaml"),
        Catalog.load(SEED / "models" / "providers.yaml"),
        {"suggest_backup": ("gemini", "gemini-2.5-flash")},
    )
    rt = build_demo_runtime(FakeClock(), {"DEEPSEEK_API_KEY": "d"}, config=split_cfg)
    assert rt.mode == "live"
    assert "suggest_backup" in rt.company.backup_disabled
    assert any("GEMINI_API_KEY" in note for note in rt.notes)


def test_default_routing_needs_no_anthropic_key() -> None:
    # Default DeepSeek routing (D-157) needs DEEPSEEK_API_KEY only — no Anthropic/Groq/Gemini key.
    rt = build_demo_runtime(FakeClock(), {"DEEPSEEK_API_KEY": "d"})
    for stage in ("trigger", "suggest", "suggest_backup", "summary", "judge"):
        route = rt.router.resolve(stage, rt.company.routing())
        assert route.provider != "anthropic", stage
        assert has_credentials(route, {"DEEPSEEK_API_KEY": "d"}), stage


def test_preload_imports_provider_modules_at_start(monkeypatch: pytest.MonkeyPatch) -> None:
    """Importing a provider SDK takes 0.6 to 1.1 s of blocking work. Done lazily inside the first
    live turn it froze the event loop past the t0+1400 holding line (live replay 2026-10-20)."""
    import importlib

    from sotto_worker.adapters import factory
    from sotto_worker.router import RoutingConfig

    imported: list[str] = []
    monkeypatch.setattr(importlib, "import_module", lambda name: imported.append(name))
    config = RoutingConfig(
        stages={
            "suggest": StageRoute("openai_compatible", "m", base_url="https://api.groq.com/v1"),
            "summary": StageRoute("anthropic", "m"),
            "stt": StageRoute("fake", "f"),
        }
    )
    factory.preload_adapters(config)
    assert sorted(imported) == [
        "sotto_worker.adapters.llm.anthropic",
        "sotto_worker.adapters.llm.openai",
    ]


def test_demo_runtime_preloads_its_adapters(monkeypatch: pytest.MonkeyPatch) -> None:
    import sotto_worker.runtime as runtime

    seen: list[set[str]] = []
    monkeypatch.setattr(runtime, "preload_adapters", lambda config: seen.append(set(config.stages)))
    build_demo_runtime(FakeClock(), {"GROQ_API_KEY": "g"})
    assert seen
    assert "suggest" in seen[0]


def test_preload_refuses_a_provider_it_does_not_know() -> None:
    """A new SDK adapter must be registered, or it silently goes back to a lazy in-turn import."""
    from sotto_worker.adapters import factory
    from sotto_worker.router import RoutingConfig

    config = RoutingConfig(stages={"suggest": StageRoute("mistral", "m")})
    with pytest.raises(ValueError, match="mistral"):
        factory.preload_adapters(config)


def test_server_runtimes_share_model_clients_until_the_key_or_model_changes() -> None:
    """T-014: warm HTTPS connections survive from call to call on the server."""
    from sotto_worker.clock import RealClock
    from sotto_worker.contracts import LLMAdapter
    from sotto_worker.runtime import build_demo_runtime

    shared: dict[str, LLMAdapter] = {}
    env = {"DEEPSEEK_API_KEY": "dsk-test-not-real"}
    first = build_demo_runtime(RealClock(), env, adapters=shared)
    second = build_demo_runtime(RealClock(), env, adapters=shared)
    company = first.company.routing()
    assert first.router.adapter_for("suggest", company) is second.router.adapter_for(
        "suggest", company
    )
    rotated = build_demo_runtime(
        RealClock(), {**env, "DEEPSEEK_API_KEY": "dsk-new"}, adapters=shared
    )
    assert rotated.router.adapter_for("suggest", company) is not first.router.adapter_for(
        "suggest", company
    )


def test_cerebras_key_host_mapping_and_validation() -> None:
    assert COMPATIBLE_KEY_HOSTS["CEREBRAS_API_KEY"] == "api.cerebras.ai"
    route = StageRoute(
        "openai_compatible",
        "m",
        base_url="https://api.cerebras.ai/v1",
        api_key_env="CEREBRAS_API_KEY",
    )
    llm = make_llm(route, clock=FakeClock(), env={"CEREBRAS_API_KEY": "csk-test"})
    assert isinstance(llm, OpenAILLM)
    assert llm._client.api_key == "csk-test"

    hostile = StageRoute(
        "openai_compatible",
        "m",
        base_url="https://evil.example/v1",
        api_key_env="CEREBRAS_API_KEY",
    )
    with pytest.raises(ValueError, match=r"only be sent to api\.cerebras\.ai"):
        make_llm(hostile, clock=FakeClock(), env={"CEREBRAS_API_KEY": "csk-test"})


def test_make_llm_passes_shared_http_client_or_defaults_to_none() -> None:
    clock = FakeClock()
    env = {"ANTHROPIC_API_KEY": "a", "OPENAI_API_KEY": "o", "GROQ_API_KEY": "g"}
    shared = httpx2.AsyncClient()

    ant = make_llm(StageRoute("anthropic", "m"), clock=clock, env=env, http_client=shared)
    oai = make_llm(StageRoute("openai", "m"), clock=clock, env=env, http_client=shared)
    compat = make_llm(GROQ, clock=clock, env=env, http_client=shared)
    fake = make_llm(StageRoute("fake", "f"), clock=clock, env=env, http_client=shared)

    assert isinstance(ant, AnthropicLLM)
    assert isinstance(oai, OpenAILLM)
    assert isinstance(compat, OpenAILLM)
    assert isinstance(fake, FakeLLM)
    assert ant._client._client is shared
    assert oai._client._client is shared
    assert compat._client._client is shared

    # When http_client is omitted (None), each adapter creates its own keepalive client.
    ant_default = make_llm(StageRoute("anthropic", "m"), clock=clock, env=env)
    oai_default = make_llm(StageRoute("openai", "m"), clock=clock, env=env)
    assert isinstance(ant_default, AnthropicLLM)
    assert isinstance(oai_default, OpenAILLM)
    assert ant_default._client._client is not shared
    assert oai_default._client._client is not shared
