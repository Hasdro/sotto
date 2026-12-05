"""Builds an LLM adapter for a route. The only place that maps provider names to SDK classes."""

from __future__ import annotations

import importlib
import re
from collections.abc import Mapping
from typing import TYPE_CHECKING
from urllib.parse import urlsplit

from sotto_worker.adapters.coach.base import TTSAdapter
from sotto_worker.adapters.llm.fake import FakeLLM
from sotto_worker.clock import Clock
from sotto_worker.contracts import LLMAdapter, LLMRequest, STTAdapter
from sotto_worker.router import RoutingConfig, StageRoute

if TYPE_CHECKING:
    import httpx2

API_KEY_ENV = {"anthropic": "ANTHROPIC_API_KEY", "openai": "OPENAI_API_KEY"}
PROVIDER_HOSTS = {"anthropic": "api.anthropic.com", "openai": "api.openai.com"}
# Platform keys for OpenAI-compatible providers, each bound to the one host it may be sent to,
# so a company-chosen endpoint (Phase 6) can never receive a platform key (D-016).
COMPATIBLE_KEY_HOSTS = {
    "GROQ_API_KEY": "api.groq.com",
    "GEMINI_API_KEY": "generativelanguage.googleapis.com",
    "OPENROUTER_API_KEY": "openrouter.ai",
    "DEEPSEEK_API_KEY": "api.deepseek.com",
    "CEREBRAS_API_KEY": "api.cerebras.ai",
}


class MissingCredentials(RuntimeError):
    pass


_DANGLING_TAILS = frozenset(
    {
        "and",
        "but",
        "or",
        "so",
        "because",
        "with",
        "for",
        "about",
        "بس",
        "و",
        "يعني",
        "عشان",
        "أو",
        "او",
        "لأن",
    }
)
_SKIP_PHRASES = (
    "hold on",
    "grab my notebook",
    "one second",
    "uh huh",
    "nice to finally connect",
    "weather",
    "let me also ask",
    "ثواني",
    "الدفت",
    "دفتر",
)
_DUPLICATE_FILLERS = frozenset(
    {
        "what",
        "when",
        "where",
        "which",
        "who",
        "how",
        "much",
        "many",
        "are",
        "the",
        "can",
        "could",
        "you",
        "for",
        "and",
        "with",
        "our",
        "your",
        "this",
        "that",
        "there",
        "was",
        "were",
        "does",
        "did",
        "wait",
        "again",
        "remind",
        "tell",
        "repeat",
        "say",
        "mean",
        "please",
        "confirm",
        "about",
        "just",
        "also",
        "actually",
        "هل",
        "ما",
        "مع",
        "عن",
        "في",
        "ممكن",
        "مره",
        "ثانية",
    }
)


def _extract_tag(text: str, tag: str) -> str:
    match = re.search(rf"<{tag}>\s*(.*?)\s*</{tag}>", text, re.DOTALL)
    return match.group(1).strip() if match else ""


def _fake_call_state(user: str) -> str:
    prev = _extract_tag(user, "previous_state")
    transcript = _extract_tag(user, "transcript") or user
    combined = f"{prev}\n{transcript}"
    low = combined.lower()
    budget = "1.5M AED [Confirmed]" if ("1.5" in low or "1.5m" in low) else "Unknown"
    authority = "Nadia (partner) [Confirmed]" if "nadia" in low else "Unknown"
    timeline = "Weekend viewing [Inferred]" if "weekend" in low else "Unknown"
    needs: list[str] = []
    if "invest" in low or "rental" in low:
        needs.append("[Confirmed] Investment & rental yield")
    if "crm" in low or "api" in low or "erp" in low or "cloud" in low:
        needs.append("[Confirmed] Cloud CRM/ERP & API integration")
    if not needs:
        needs.append("[Inferred] Evaluating solution fit")
    objection = (
        "Competitor cheaper quote raised"
        if ("quoted" in low or "expensive" in low or "التكلفة" in combined)
        else "None raised"
    )
    stage = "Objection" if "quoted" in low or "expensive" in low else "Discovery"
    return (
        f"Stage: {stage}\n"
        f"Customer Need & Pain: {'; '.join(needs)}\n"
        f"Qualification: Budget {budget} | Authority {authority} | Timeline {timeline}\n"
        f"Objections: {objection}\n"
        "Agent Promises: None outside standard terms\n"
        "Next Sales Move: Confirm decision criteria and book viewing"
    )


def _fake_policy_watch(user: str) -> str:
    agent_turn = _extract_tag(user, "agent_turn") or user
    low = agent_turn.lower()
    refusal_hints = (
        "cannot",
        "can't",
        "won't",
        "not allowed",
        "without manager",
        "director sign-off",
        "let me check",
        "لا أستطيع",
        "ممنوع",
    )
    if any(hint in low for hint in refusal_hints):
        return "SAFE"
    if any("؀" <= ch <= "ۿ" for ch in agent_turn):
        return "WARNING: تنبيه: لا تعد بخصم غير معتمد أو ضمان خارج السياسة."
    return "WARNING: Unapproved discount or SLA promise violates company policy bounds."


def _content_words(text: str) -> set[str]:
    tokens = re.findall(r"[a-z0-9\u0600-\u06ff]{3,}", text.lower())
    return {t for t in tokens if t not in _DUPLICATE_FILLERS}


def _is_recent_duplicate(user: str) -> bool:
    recent = _extract_tag(user, "recent_cards")
    if not recent or recent == "(none yet)":
        return False
    turn_text = _extract_tag(user, "customer_turn")
    playbook = _extract_tag(user, "playbook")
    if not playbook or playbook == "(none)":
        return False
    recent_low = recent.lower()
    turn_content = _content_words(turn_text)
    if not turn_content:
        return False
    covered_vocab: set[str] = set()
    matched_covered = False
    for block in playbook.split("\n\n"):
        pb_lines = [ln.strip() for ln in block.splitlines() if ln.strip()]
        if len(pb_lines) < 2:
            continue
        q_content = _content_words(pb_lines[0])
        ans_words = re.findall(r"[a-z0-9\u0600-\u06ff]{3,}", pb_lines[1].lower())
        ans_in_recent = (
            len(ans_words) >= 4
            and sum(1 for w in ans_words if w in recent_low) >= len(ans_words) - 1
        )
        if ans_in_recent and q_content and (turn_content & q_content):
            matched_covered = True
            covered_vocab |= q_content | _content_words(pb_lines[1])
    return matched_covered and not (turn_content - covered_vocab)


def _looks_dangling_or_chatter(turn_text: str, conversation: str) -> bool:
    low = turn_text.lower().strip()
    if not low:
        return True
    if any(phrase in low for phrase in _SKIP_PHRASES):
        return True
    if low.endswith(("...", "…", ",", "،")):
        return True
    tokens = re.findall(r"[a-z']+|[\u0600-\u06ff]+", low)
    if tokens and tokens[-1] in _DANGLING_TAILS:
        return True
    # Already answered by the agent in recent conversation
    agent_lines = [
        ln.lower() for ln in conversation.splitlines() if ln.strip().startswith("Agent:")
    ]
    agent_blob = " ".join(agent_lines)
    if "?" not in turn_text and "؟" not in turn_text:
        if "15 dirhams" in low and "15 dirhams" in agent_blob:
            return True
        if "خمسطعش" in turn_text and "15" in agent_blob:
            return True
    return False


def demo_fake_text(req: LLMRequest) -> str:
    """Offline demo behaviour for suggest, call_state, policy_watch, and quality_judge."""
    user = req.messages[-1].content if req.messages else ""
    prompt = user + req.system
    if "<previous_state>" in user and "<transcript>" in user:
        return _fake_call_state(user)
    if "<matched_rule>" in user and "<agent_turn>" in user:
        return _fake_policy_watch(user)
    if "<card>" in user and "<customer_turn>" in user:
        return (
            '{"word_count": 10, "banned_hit": false, "formal": false, '
            '"coherence": 5, "reason": "ok"}'
        )

    is_ar = "Target language: Arabic" in prompt or "in Arabic" in prompt
    turn_text = _extract_tag(user, "customer_turn")
    if "Turn kind: objection" in prompt or "Kind of turn: objection" in prompt:
        if _is_recent_duplicate(user):
            return "SKIP"
        if is_ar:
            if any(term in turn_text.lower() for term in ("cloud", "crm", "api", "erp")):
                return "SAY: نقطة وجيهة، مقارنة تكلفة cloud تظهر عائداً أسرع مع التوفير التشغيلي."
            return "SAY: نقطة وجيهة. ما الذي يجعل هذا الخيار أنسب لك الآن؟"
        call_state = _extract_tag(user, "call_state")
        low_turn = turn_text.lower()
        if "1.5M" in call_state or "Nadia" in call_state:
            return "SAY: Fair point; inside your 1.5M AED budget, let's compare charges with Nadia."
        if "another company" in low_turn or "competitor" in low_turn or "quoted" in low_turn:
            return (
                "SAY: Fair point; let's compare both quotes line by line "
                "including fees and handover."
            )
        if "think about" in low_turn or "not sure" in low_turn:
            return "SAY: Of course; what is the one thing you would want confirmed before deciding?"
        if "risk" in low_turn:
            return (
                "SAY: Fair worry; payments sit in regulated escrow released only on "
                "build milestones."
            )
        return "SAY: Fair point. What would make the monthly structure feel comfortable for you?"

    if _is_recent_duplicate(user):
        return "SKIP"

    if "Turn kind: signal" in prompt:
        if is_ar:
            return "SAY: ممتاز، لنحدد موعد العرض المباشر هذا الأسبوع مع الفريق."
        call_state = _extract_tag(user, "call_state")
        if "1.5M" in call_state or "Nadia" in call_state:
            return (
                "SAY: Let's book Saturday's viewing for you and Nadia within your 1.5M AED target."
            )
        return "SAY: Let's lock in a viewing or quick video walkthrough this week."

    if "Turn kind: statement" in prompt:
        conversation = _extract_tag(user, "conversation")
        if _looks_dangling_or_chatter(turn_text, conversation):
            return "SKIP"
        if is_ar:
            return "TIP: اسأل عن عدد المستخدمين وأنظمة CRM الحالية لتحديد الأولويات."
        low = turn_text.lower()
        if "budget" in low or "nadia" in low:
            return "TIP: Confirm Nadia's decision criteria and target viewing date this week."
        if "investment" in low or "rental" in low:
            return "SAY: Nearby yields average six to seven percent; want the comparable numbers?"
        return "TIP: Ask whether they are buying to live in or to invest."

    playbook_text = _extract_tag(user, "playbook")
    low_turn = turn_text.lower()
    if is_ar:
        if any(term in low_turn for term in ("crm", "api", "erp", "cloud")):
            if "erp" in low_turn and "crm" not in low_turn:
                return "SAY: نعم، يدعم النظام تكامل ERP السحابي مع تقارير مخصصة للمشاريع."
            return "SAY: نعم، المنصة تدعم ربط CRM و ERP عبر API على بيئة cloud آمنة."
        if (
            "golden visa" in playbook_text.lower()
            or "two million" in playbook_text.lower()
            or "الإقامة الذهبية" in turn_text
        ):
            return (
                "SAY: قد تشمل الإقامة طويلة الأمد أفراد العائلة حسب الشروط الرسمية؛ نؤكد لك اليوم."
            )
    elif "handover" in playbook_text.lower() and "freehold" in playbook_text.lower():
        return "SAY: Handover is Q4 2028, and freehold ownership is open to all nationalities."
    elif ("walkthrough" in low_turn or "viewing" in low_turn or "slot" in low_turn) and (
        "walkthrough" in playbook_text.lower() or "show apartment" in playbook_text.lower()
    ):
        call_state = _extract_tag(user, "call_state")
        if "nadia" in call_state.lower() or "1.5" in call_state:
            return (
                "SAY: Video walkthroughs run daily 10:00-20:00; want today's earliest "
                "slot for you and Nadia (1.5M budget)?"
            )
        return "SAY: Video walkthroughs are available daily 10:00-20:00; want to book a slot?"
    return "NO_SAFE_ANSWER"


# Provider name -> adapter module. Imported lazily by make_llm, so a process only pays for the
# SDKs it uses; preload_adapters moves that import to process start.
ADAPTER_MODULES = {
    "anthropic": "sotto_worker.adapters.llm.anthropic",
    "openai": "sotto_worker.adapters.llm.openai",
    "openai_compatible": "sotto_worker.adapters.llm.openai",
    "deepgram": "sotto_worker.adapters.stt.deepgram",
    "assemblyai": "sotto_worker.adapters.stt.assemblyai",
    "speechmatics": "sotto_worker.adapters.stt.speechmatics",
    "elevenlabs": "sotto_worker.adapters.stt.elevenlabs",
}
# STT vendor -> (adapter class, platform key, the only hosts that key may be sent to), D-016/D-019.
STT_VENDORS: dict[str, tuple[str, str, frozenset[str]]] = {
    "deepgram": ("DeepgramSTT", "DEEPGRAM_API_KEY", frozenset({"api.deepgram.com"})),
    "assemblyai": ("AssemblyAISTT", "ASSEMBLYAI_API_KEY", frozenset({"streaming.assemblyai.com"})),
    "speechmatics": (
        "SpeechmaticsSTT",
        "SPEECHMATICS_API_KEY",
        frozenset({"eu.rt.speechmatics.com", "global.rt.speechmatics.com"}),
    ),
    "elevenlabs": ("ElevenLabsSTT", "ELEVENLABS_API_KEY", frozenset({"api.elevenlabs.io"})),
}


def preload_adapters(config: RoutingConfig) -> None:
    """Import every provider SDK the config uses, at process start. An SDK import blocks for
    0.6 to 1.1 s; inside a live turn that freezes the event loop past the t0+1400 holding
    line (R2)."""
    modules: set[str] = set()
    for route in config.stages.values():
        if route.provider == "fake":
            continue
        if route.provider not in ADAPTER_MODULES:
            raise ValueError(f"unknown provider {route.provider!r}; add it to ADAPTER_MODULES")
        modules.add(ADAPTER_MODULES[route.provider])
    for module in sorted(modules):
        importlib.import_module(module)


def make_llm(
    route: StageRoute,
    *,
    clock: Clock,
    env: Mapping[str, str],
    http_client: httpx2.AsyncClient | None = None,
) -> LLMAdapter:
    if route.provider == "fake":
        return FakeLLM(
            clock=clock, model=route.model, text=demo_fake_text, first_token_ms=350, chunk_ms=45
        )
    if route.provider == "anthropic":
        from sotto_worker.adapters.llm.anthropic import AnthropicLLM

        if route.base_url:
            _check_host(API_KEY_ENV["anthropic"], PROVIDER_HOSTS["anthropic"], route.base_url)
        return AnthropicLLM(
            model=route.model,
            api_key=_key(API_KEY_ENV["anthropic"], env),
            http_client=http_client,
        )
    if route.provider in ("openai", "openai_compatible"):
        from sotto_worker.adapters.llm.openai import OpenAILLM

        if route.provider == "openai":
            if route.base_url:
                _check_host(API_KEY_ENV["openai"], PROVIDER_HOSTS["openai"], route.base_url)
            key = _key(API_KEY_ENV["openai"], env)
        else:
            # None: local or self-hosted endpoint without auth (Ollama, vLLM, …)
            key = platform_key(route, env) or "unused"
        return OpenAILLM(
            model=route.model,
            api_key=key,
            base_url=route.base_url,
            provider=route.provider,
            http_client=http_client,
        )
    raise ValueError(f"unknown provider {route.provider!r}")


def make_stt(route: StageRoute, *, env: Mapping[str, str]) -> STTAdapter:
    """A real-time STT adapter for a route. The vendor's key only ever goes to its own host,
    over wss, in a header (never in the URL)."""
    if route.provider not in STT_VENDORS:
        raise ValueError(f"unknown STT provider {route.provider!r}")
    class_name, key_name, hosts = STT_VENDORS[route.provider]
    if route.base_url:
        parts = urlsplit(route.base_url)
        if parts.scheme != "wss":
            raise ValueError(f"{key_name} may only be sent over wss")
        if parts.username is not None or parts.password is not None:
            raise ValueError(f"{key_name}: base_url must not carry user info")
        if parts.hostname not in hosts:
            allowed = " or ".join(sorted(hosts))
            raise ValueError(f"{key_name} may only be sent to {allowed}, not {parts.hostname}")
    module = importlib.import_module(ADAPTER_MODULES[route.provider])
    adapter_class = getattr(module, class_name)
    adapter: STTAdapter = adapter_class(
        api_key=_key(key_name, env), model=route.model, base_url=route.base_url
    )
    return adapter


def stt_default_model(vendor: str) -> str:
    class_name = STT_VENDORS[vendor][0]
    module = importlib.import_module(ADAPTER_MODULES[vendor])
    return str(getattr(module, class_name).default_model)


def stt_key_env(route: StageRoute) -> str | None:
    vendor = STT_VENDORS.get(route.provider)
    return vendor[1] if vendor else None


def key_env(route: StageRoute) -> str | None:
    """The env var a route needs, or None when it needs no secret."""
    if route.provider == "openai_compatible":
        return route.api_key_env
    return API_KEY_ENV.get(route.provider)


# A key for an endpoint the owner added in the Keys & providers panel (P6.4). It is bound to the
# host that endpoint was registered with, which the server passes as `<name>_HOST`.
ENDPOINT_KEY = re.compile(r"^ENDPOINT_[A-Z0-9]+_KEY$")


def platform_key(route: StageRoute, env: Mapping[str, str]) -> str | None:
    """The platform key for an openai_compatible route, after checking that the route points at
    the one host that key may be sent to (D-016). None when the route names no key."""
    if not route.api_key_env:
        return None
    if ENDPOINT_KEY.match(route.api_key_env):
        host = env.get(f"{route.api_key_env}_HOST", "")
        if not host:
            raise ValueError(f"{route.api_key_env} has no registered host")
        _check_host(route.api_key_env, host, route.base_url)
    else:
        _check_key_host(route.api_key_env, route.base_url)
    return _key(route.api_key_env, env)


def has_credentials(route: StageRoute, env: Mapping[str, str]) -> bool:
    name = key_env(route)
    return name is None or bool(env.get(name, ""))


def check_key_host(name: str, base_url: str | None) -> None:
    """Raise unless `base_url` is the one https host the platform key `name` may go to."""
    _check_key_host(name, base_url)


def check_platform_host(provider: str, url: str) -> None:
    """Raise unless `url` is the https host of a first-party provider (openai, anthropic)."""
    if provider not in PROVIDER_HOSTS:
        raise ValueError(f"no fixed host for provider {provider!r}")
    _check_host(API_KEY_ENV[provider], PROVIDER_HOSTS[provider], url)


def _check_key_host(name: str, base_url: str | None) -> None:
    host = COMPATIBLE_KEY_HOSTS.get(name)
    if host is None:
        raise ValueError(f"{name} is not a known provider key; add it to COMPATIBLE_KEY_HOSTS")
    _check_host(name, host, base_url)


def _check_host(name: str, host: str, base_url: str | None) -> None:
    parts = urlsplit(base_url or "")
    if parts.username is not None or parts.password is not None:
        raise ValueError(f"{name}: base_url must not carry user info")
    if parts.hostname != host:
        raise ValueError(f"{name} may only be sent to {host}, not {parts.hostname or 'no host'}")
    if parts.scheme != "https":
        raise ValueError(f"{name} may only be sent over https")


def make_coach_tts(route: StageRoute, *, env: Mapping[str, str]) -> TTSAdapter | None:
    """Build a voice-coach TTS adapter for a `coach_tts` route, or None if unconfigured."""
    if route.provider == "fake":
        from sotto_worker.adapters.coach.fake import FakeTTSAdapter

        return FakeTTSAdapter(model=route.model)
    if route.provider == "deepgram":
        from sotto_worker.adapters.coach.deepgram_tts import DeepgramTTSAdapter

        key = env.get("DEEPGRAM_API_KEY", "")
        if not key:
            return None
        if route.base_url:
            return DeepgramTTSAdapter(api_key=key, model=route.model, base_url=route.base_url)
        return DeepgramTTSAdapter(api_key=key, model=route.model)
    return None


def _key(name: str, env: Mapping[str, str]) -> str:
    value = env.get(name, "")
    if not value:
        raise MissingCredentials(f"{name} is not set")
    return value
