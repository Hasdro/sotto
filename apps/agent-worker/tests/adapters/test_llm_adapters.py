"""Real LLM adapters against mocked HTTP (no keys, no network). The SSE bodies follow each
provider's documented streaming format; P2.3's live smoke test (with keys) runs separately."""

import json
from pathlib import Path
from typing import Any

import httpx2
import pytest

from sotto_worker.adapters.llm.anthropic import AnthropicLLM
from sotto_worker.adapters.llm.openai import OpenAILLM
from sotto_worker.contracts import LLMRequest, Message

REQ = LLMRequest(
    system="You whisper to an agent.",
    messages=[Message(role="user", content="Customer asked about parking.")],
    max_tokens=80,
    cacheable_prefix="You whisper",
    settings={"thinking": {"type": "disabled"}},
)


FIXTURES = Path(__file__).parent / "fixtures"
# Streaming bodies in each provider's documented SSE format.
ANTHROPIC_BODY = (FIXTURES / "anthropic_text.sse").read_bytes()
OPENAI_BODY = (FIXTURES / "openai_chat.sse").read_bytes()


class Recorder:
    def __init__(self, body: bytes, status: int = 200) -> None:
        self.body = body
        self.status = status
        self.requests: list[httpx2.Request] = []

    def __call__(self, request: httpx2.Request) -> httpx2.Response:
        self.requests.append(request)
        if self.status != 200:
            return httpx2.Response(
                self.status, json={"error": {"type": "overloaded_error", "message": "busy"}}
            )
        return httpx2.Response(
            200, headers={"content-type": "text/event-stream"}, content=self.body
        )

    def json(self) -> dict[str, Any]:
        body: dict[str, Any] = json.loads(self.requests[-1].content)
        return body


async def test_anthropic_streams_text_and_sends_cache_and_thinking_settings() -> None:
    rec = Recorder(ANTHROPIC_BODY)
    llm = AnthropicLLM(
        model="claude-test",
        api_key="k",
        http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(rec)),
    )
    text = "".join([c.text async for c in llm.stream(REQ)])
    assert text == "ANSWER: One space per unit."
    body = rec.json()
    assert body["model"] == "claude-test"
    assert body["max_tokens"] == 80
    assert body["thinking"] == {"type": "disabled"}
    assert body["system"][0] == {
        "type": "text",
        "text": "You whisper",
        "cache_control": {"type": "ephemeral"},
    }
    assert body["system"][1]["text"] == " to an agent."
    assert body["messages"] == [{"role": "user", "content": "Customer asked about parking."}]


async def test_anthropic_error_surfaces_without_retry() -> None:
    rec = Recorder(b"", status=529)
    llm = AnthropicLLM(
        model="m", api_key="k", http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(rec))
    )
    with pytest.raises(Exception, match=r"busy|529|overloaded"):
        [c async for c in llm.stream(REQ)]
    assert len(rec.requests) == 1, "the router owns retries/fallback; the SDK must not retry"


async def test_openai_streams_and_uses_completion_token_limit() -> None:
    rec = Recorder(OPENAI_BODY)
    llm = OpenAILLM(
        model="gpt-test",
        api_key="k",
        http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(rec)),
    )
    text = "".join([c.text async for c in llm.stream(REQ)])
    assert text == "ANSWER: Yes."
    body = rec.json()
    assert body["stream"] is True
    assert body["max_completion_tokens"] == 80
    assert body["messages"][0] == {"role": "system", "content": "You whisper to an agent."}
    assert "thinking" not in body


async def test_openai_compatible_endpoint_uses_base_url_and_max_tokens() -> None:
    rec = Recorder(OPENAI_BODY)
    llm = OpenAILLM(
        model="local-model",
        api_key="unused",
        base_url="http://127.0.0.1:11434/v1",
        provider="openai_compatible",
        http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(rec)),
    )
    assert "".join([c.text async for c in llm.stream(REQ)]) == "ANSWER: Yes."
    assert str(rec.requests[0].url) == "http://127.0.0.1:11434/v1/chat/completions"
    body = rec.json()
    assert body["max_tokens"] == 80
    assert "max_completion_tokens" not in body
    assert llm.provider == "openai_compatible"


GROQ_REASONING_BODY = (
    b'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"m","choices":'
    b'[{"index":0,"delta":{"reasoning":"Price objection."},"finish_reason":null}]}\n\n'
    b'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"m","choices":'
    b'[{"index":0,"delta":{"content":"ANSWER: Fair."},"finish_reason":null}]}\n\n'
    b"data: [DONE]\n\n"
)


async def test_openai_compatible_passes_reasoning_effort_and_drops_reasoning_text() -> None:
    # Groq streams gpt-oss reasoning in `delta.reasoning`; only `content` may reach the card.
    rec = Recorder(GROQ_REASONING_BODY)
    llm = OpenAILLM(
        model="m",
        api_key="g",
        base_url="https://api.groq.com/openai/v1",
        provider="openai_compatible",
        http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(rec)),
    )
    req = LLMRequest(
        system="s",
        messages=[Message(role="user", content="u")],
        max_tokens=300,
        settings={"reasoning_effort": "low"},
    )
    assert "".join([c.text async for c in llm.stream(req)]) == "ANSWER: Fair."
    body = rec.json()
    assert body["reasoning_effort"] == "low"
    assert body["max_tokens"] == 300
    assert rec.requests[0].headers["authorization"] == "Bearer g"


async def test_openai_compatible_omits_reasoning_effort_when_unset() -> None:
    rec = Recorder(OPENAI_BODY)
    llm = OpenAILLM(
        model="m",
        api_key="unused",
        base_url="http://127.0.0.1:11434/v1",
        provider="openai_compatible",
        http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(rec)),
    )
    "".join([c.text async for c in llm.stream(REQ)])
    assert "reasoning_effort" not in rec.json()


def test_llm_clients_keep_idle_connections_through_conversation_pauses() -> None:
    """T-005: the SDK default keeps idle HTTPS connections 5 s; a pause in a call then costs a
    new TLS handshake on the next question. Both adapters keep them for KEEPALIVE_S."""
    from sotto_worker.adapters.llm import anthropic as anthropic_adapter
    from sotto_worker.adapters.llm import openai as openai_adapter

    for module in (openai_adapter, anthropic_adapter):
        pool = module.keepalive_client()._transport._pool
        assert pool._keepalive_expiry == module.KEEPALIVE_S >= 60


async def test_openai_requests_include_usage_and_parses_cached_tokens() -> None:
    sse = (
        b'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"m","choices":'
        b'[{"index":0,"delta":{"content":"SAY: Ten percent."},"finish_reason":null}]}\n\n'
        b'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"m","choices":[],'
        b'"usage":{"prompt_tokens":200,"completion_tokens":12,"prompt_tokens_details":{"cached_tokens":150}}}\n\n'
        b"data: [DONE]\n\n"
    )
    rec = Recorder(sse)
    llm = OpenAILLM(
        model="m",
        api_key="g",
        base_url="https://api.groq.com/openai/v1",
        provider="openai_compatible",
        http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(rec)),
    )
    chunks = [c async for c in llm.stream(REQ)]
    assert "".join(c.text for c in chunks) == "SAY: Ten percent."
    assert rec.json()["stream_options"] == {"include_usage": True}
    usages = [c.usage for c in chunks if c.usage is not None]
    assert len(usages) == 1
    assert usages[0].prompt_tokens == 200
    assert usages[0].completion_tokens == 12
    assert usages[0].cached_tokens == 150
    assert usages[0].cache_hit_ratio == pytest.approx(0.75)


async def test_openai_compatible_falls_back_when_stream_options_rejected() -> None:
    seen: list[dict[str, Any]] = []

    def handler(request: httpx2.Request) -> httpx2.Response:
        body: dict[str, Any] = json.loads(request.content)
        seen.append(body)
        if "stream_options" in body:
            err = {"message": "Unknown field: stream_options", "type": "invalid_request_error"}
            return httpx2.Response(400, json={"error": err})
        return httpx2.Response(
            200, headers={"content-type": "text/event-stream"}, content=OPENAI_BODY
        )

    llm = OpenAILLM(
        model="local-model",
        api_key="unused",
        base_url="http://127.0.0.1:11434/v1",
        provider="openai_compatible",
        http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
    )
    text = "".join([c.text async for c in llm.stream(REQ)])
    assert text == "ANSWER: Yes."
    assert len(seen) == 2
    assert "stream_options" in seen[0]
    assert "stream_options" not in seen[1]


async def test_openai_re_raises_unrelated_400_without_retry() -> None:
    calls = 0

    def handler(_request: httpx2.Request) -> httpx2.Response:
        nonlocal calls
        calls += 1
        return httpx2.Response(
            400, json={"error": {"message": "bad model name", "type": "invalid_request_error"}}
        )

    llm = OpenAILLM(
        model="bad",
        api_key="unused",
        base_url="http://127.0.0.1:11434/v1",
        provider="openai_compatible",
        http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
    )
    with pytest.raises(Exception, match="bad model name"):
        [c async for c in llm.stream(REQ)]
    assert calls == 1


def test_extract_openai_usage_supports_mapping_payloads() -> None:
    from sotto_worker.adapters.llm.openai import _extract_openai_usage

    assert _extract_openai_usage(None) is None
    u = _extract_openai_usage(
        {
            "prompt_tokens": 50,
            "completion_tokens": 10,
            "prompt_tokens_details": {"cached_tokens": 25},
        }
    )
    assert u is not None
    assert (u.prompt_tokens, u.completion_tokens, u.cached_tokens) == (50, 10, 25)
    assert u.cache_hit_ratio == pytest.approx(0.5)


async def test_anthropic_parses_cache_read_and_creation_tokens() -> None:
    msg_start = json.dumps(
        {
            "type": "message_start",
            "message": {
                "id": "msg_1",
                "type": "message",
                "role": "assistant",
                "model": "m",
                "content": [],
                "stop_reason": None,
                "stop_sequence": None,
                "usage": {
                    "input_tokens": 50,
                    "cache_creation_input_tokens": 50,
                    "cache_read_input_tokens": 300,
                    "output_tokens": 1,
                },
            },
        }
    ).encode()
    block_start = json.dumps(
        {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}
    ).encode()
    block_delta = json.dumps(
        {
            "type": "content_block_delta",
            "index": 0,
            "delta": {"type": "text_delta", "text": "SAY: Paid upfront."},
        }
    ).encode()
    msg_delta = json.dumps(
        {
            "type": "message_delta",
            "delta": {"stop_reason": "end_turn", "stop_sequence": None},
            "usage": {"output_tokens": 15},
        }
    ).encode()
    sse = (
        b"event: message_start\ndata: "
        + msg_start
        + b"\n\nevent: content_block_start\ndata: "
        + block_start
        + b"\n\nevent: content_block_delta\ndata: "
        + block_delta
        + b'\n\nevent: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n'
        + b"event: message_delta\ndata: "
        + msg_delta
        + b'\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n'
    )
    rec = Recorder(sse)
    llm = AnthropicLLM(
        model="claude-test",
        api_key="k",
        http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(rec)),
    )
    chunks = [c async for c in llm.stream(REQ)]
    assert "".join(c.text for c in chunks) == "SAY: Paid upfront."
    usages = [c.usage for c in chunks if c.usage is not None]
    assert len(usages) == 1
    assert usages[0].prompt_tokens == 400
    assert usages[0].completion_tokens == 15
    assert usages[0].cached_tokens == 300
    assert usages[0].cache_read_input_tokens == 300
    assert usages[0].cache_creation_input_tokens == 50
    assert usages[0].cache_hit_ratio == pytest.approx(0.75)


async def test_openai_caches_stream_options_fallback_and_handles_422() -> None:
    seen: list[dict[str, Any]] = []

    def handler(request: httpx2.Request) -> httpx2.Response:
        body: dict[str, Any] = json.loads(request.content)
        seen.append(body)
        if "stream_options" in body:
            err = {"message": "Extra inputs are not permitted", "type": "validation_error"}
            return httpx2.Response(422, json={"error": err})
        return httpx2.Response(
            200, headers={"content-type": "text/event-stream"}, content=OPENAI_BODY
        )

    llm = OpenAILLM(
        model="local-model",
        api_key="unused",
        base_url="http://127.0.0.1:11434/v1",
        provider="openai_compatible",
        http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
    )
    assert "".join([c.text async for c in llm.stream(REQ)]) == "ANSWER: Yes."
    assert len(seen) == 2
    assert "stream_options" in seen[0]
    assert "stream_options" not in seen[1]

    # Second call reuses cached _supports_stream_options=False with zero extra RTT.
    assert "".join([c.text async for c in llm.stream(REQ)]) == "ANSWER: Yes."
    assert len(seen) == 3
    assert "stream_options" not in seen[2]


async def test_shared_http_client_used_across_openai_compatible_and_anthropic() -> None:
    urls: list[str] = []

    def handler(request: httpx2.Request) -> httpx2.Response:
        urls.append(str(request.url))
        body = ANTHROPIC_BODY if "anthropic.com" in str(request.url) else OPENAI_BODY
        return httpx2.Response(200, headers={"content-type": "text/event-stream"}, content=body)

    shared = httpx2.AsyncClient(transport=httpx2.MockTransport(handler))
    openai_llm = OpenAILLM(model="gpt-test", api_key="k1", http_client=shared)
    compat_llm = OpenAILLM(
        model="m",
        api_key="k2",
        base_url="https://api.cerebras.ai/v1",
        provider="openai_compatible",
        http_client=shared,
    )
    anthropic_llm = AnthropicLLM(model="claude-test", api_key="k3", http_client=shared)

    assert "".join([c.text async for c in openai_llm.stream(REQ)]) == "ANSWER: Yes."
    assert "".join([c.text async for c in compat_llm.stream(REQ)]) == "ANSWER: Yes."
    ant_text = "".join([c.text async for c in anthropic_llm.stream(REQ)])
    assert ant_text == "ANSWER: One space per unit."
    assert urls == [
        "https://api.openai.com/v1/chat/completions",
        "https://api.cerebras.ai/v1/chat/completions",
        "https://api.anthropic.com/v1/messages",
    ]


def test_adapters_create_keepalive_client_when_http_client_is_none() -> None:
    from sotto_worker.adapters.llm import anthropic as anthropic_adapter
    from sotto_worker.adapters.llm import openai as openai_adapter

    o1 = OpenAILLM(model="gpt-test", api_key="k")
    o2 = OpenAILLM(model="gpt-test", api_key="k", http_client=None)
    a1 = AnthropicLLM(model="claude-test", api_key="k")
    a2 = AnthropicLLM(model="claude-test", api_key="k", http_client=None)

    assert o1._client._client is not o2._client._client
    assert a1._client._client is not a2._client._client
    assert isinstance(o1._client._client._transport, httpx2.AsyncHTTPTransport)
    assert isinstance(a1._client._client._transport, httpx2.AsyncHTTPTransport)
    assert o1._client._client._transport._pool._keepalive_expiry == openai_adapter.KEEPALIVE_S
    assert a1._client._client._transport._pool._keepalive_expiry == anthropic_adapter.KEEPALIVE_S


async def test_deepseek_drops_reasoning_content_and_parses_prompt_cache_hit_tokens() -> None:
    sse = (
        b'data: {"id":"d1","object":"chat.completion.chunk","created":1,"model":"deepseek-flash",'
        b'"choices":[{"index":0,"delta":{"reasoning_content":"Hidden chain of thought."},'
        b'"finish_reason":null}]}\n\n'
        b'data: {"id":"d1","object":"chat.completion.chunk","created":1,"model":"deepseek-flash",'
        b'"choices":[{"index":0,"delta":{"content":"SAY: Ten percent down."},'
        b'"finish_reason":null}]}\n\n'
        b'data: {"id":"d1","object":"chat.completion.chunk","created":1,"model":"deepseek-flash",'
        b'"choices":[],"usage":{"prompt_tokens":200,"completion_tokens":8,'
        b'"prompt_cache_hit_tokens":160,"prompt_cache_miss_tokens":40}}\n\n'
        b"data: [DONE]\n\n"
    )
    rec = Recorder(sse)
    llm = OpenAILLM(
        model="deepseek-flash",
        api_key="ds-key",
        base_url="https://api.deepseek.com/v1",
        provider="openai_compatible",
        http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(rec)),
    )
    req = LLMRequest(
        system="s",
        messages=[Message(role="user", content="u")],
        max_tokens=300,
        temperature=0.2,
        settings={"reasoning_effort": "none"},
    )
    chunks = [c async for c in llm.stream(req)]
    assert "".join(c.text for c in chunks) == "SAY: Ten percent down."
    assert str(rec.requests[0].url) == "https://api.deepseek.com/v1/chat/completions"
    body = rec.json()
    assert body["model"] == "deepseek-flash"
    assert body["reasoning_effort"] == "none"
    assert body["max_tokens"] == 300
    assert body["temperature"] == 0.2
    assert body["stream_options"] == {"include_usage": True}
    usages = [c.usage for c in chunks if c.usage is not None]
    assert len(usages) == 1
    assert usages[0].prompt_tokens == 200
    assert usages[0].completion_tokens == 8
    assert usages[0].cached_tokens == 160
    assert usages[0].cache_hit_ratio == pytest.approx(0.8)


async def test_openai_compatible_caches_reasoning_effort_fallback_on_400_and_422() -> None:
    seen: list[dict[str, Any]] = []

    def handler(request: httpx2.Request) -> httpx2.Response:
        body: dict[str, Any] = json.loads(request.content)
        seen.append(body)
        if "reasoning_effort" in body:
            err = {"message": "Unknown field: reasoning_effort", "type": "invalid_request_error"}
            return httpx2.Response(400, json={"error": err})
        if "stream_options" in body:
            err = {"message": "Extra inputs are not permitted", "type": "validation_error"}
            return httpx2.Response(422, json={"error": err})
        return httpx2.Response(
            200, headers={"content-type": "text/event-stream"}, content=OPENAI_BODY
        )

    llm = OpenAILLM(
        model="local-model",
        api_key="unused",
        base_url="http://127.0.0.1:11434/v1",
        provider="openai_compatible",
        http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
    )
    req = LLMRequest(
        system="s",
        messages=[Message(role="user", content="u")],
        max_tokens=100,
        settings={"reasoning_effort": "none"},
    )
    assert "".join([c.text async for c in llm.stream(req)]) == "ANSWER: Yes."
    assert len(seen) == 3
    assert "reasoning_effort" in seen[0]
    assert "stream_options" in seen[0]
    assert "reasoning_effort" not in seen[1]
    assert "stream_options" in seen[1]
    assert "reasoning_effort" not in seen[2]
    assert "stream_options" not in seen[2]

    # Next call skips both rejected fields with 0 extra RTT.
    assert "".join([c.text async for c in llm.stream(req)]) == "ANSWER: Yes."
    assert len(seen) == 4
    assert "reasoning_effort" not in seen[3]
    assert "stream_options" not in seen[3]

    # Generic unknown-field error after stream_options is stripped falls back on reasoning_effort.
    seen2: list[dict[str, Any]] = []

    def generic_handler(request: httpx2.Request) -> httpx2.Response:
        body: dict[str, Any] = json.loads(request.content)
        seen2.append(body)
        if "stream_options" in body or "reasoning_effort" in body:
            err = {"message": "Additional properties are not allowed", "type": "validation_error"}
            return httpx2.Response(422, json={"error": err})
        return httpx2.Response(
            200, headers={"content-type": "text/event-stream"}, content=OPENAI_BODY
        )

    llm2 = OpenAILLM(
        model="local-model",
        api_key="unused",
        base_url="http://127.0.0.1:11434/v1",
        provider="openai_compatible",
        http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(generic_handler)),
    )
    assert "".join([c.text async for c in llm2.stream(req)]) == "ANSWER: Yes."
    assert len(seen2) == 3
    assert "reasoning_effort" not in seen2[2]
    assert "stream_options" not in seen2[2]
