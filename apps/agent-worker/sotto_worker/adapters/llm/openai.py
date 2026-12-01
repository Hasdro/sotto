"""OpenAI Chat Completions adapter, also used for any OpenAI-compatible endpoint (Ollama,
vLLM, LM Studio, Groq, OpenRouter, …) via `base_url` (R6).

Docs: https://platform.openai.com/docs/api-reference/chat/create (stream=true) and
https://github.com/ollama/ollama/blob/main/docs/openai.md. Checked against openai 3.35.1.
OpenAI models take `max_completion_tokens`; compatible servers get the classic `max_tokens`.
`reasoning_effort` is passed when the route sets it (Groq gpt-oss, Gemini's OpenAI endpoint).
Reasoning streamed in `delta.reasoning` is dropped: only `content` reaches the card.
"""

from __future__ import annotations

import contextlib
from collections.abc import AsyncIterator, Mapping
from typing import Any

import httpx2
from openai import APIStatusError, AsyncOpenAI, DefaultAsyncHttpxClient

from sotto_worker.contracts import LLMChunk, LLMRequest, LLMUsage, ModelCapabilities

# T-005: keep idle HTTPS connections for 2 minutes (the SDK default is 5 s), so the first
# question after a pause in the conversation does not pay a new TLS handshake.
KEEPALIVE_S = 120.0


def keepalive_client() -> httpx2.AsyncClient:
    limits = httpx2.Limits(
        max_connections=1000, max_keepalive_connections=100, keepalive_expiry=KEEPALIVE_S
    )
    return DefaultAsyncHttpxClient(limits=limits)


class OpenAILLM:
    def __init__(
        self,
        *,
        model: str,
        api_key: str,
        base_url: str | None = None,
        provider: str = "openai",
        timeout_s: float = 10.0,
        http_client: httpx2.AsyncClient | None = None,
        capabilities: ModelCapabilities | None = None,
    ) -> None:
        self.provider = provider
        self.model = model
        self.capabilities = capabilities or ModelCapabilities(streaming=True)
        self._supports_stream_options = True
        self._client = AsyncOpenAI(
            api_key=api_key,
            base_url=base_url,
            timeout=timeout_s,
            max_retries=0,
            http_client=http_client or keepalive_client(),
        )

    async def warm(self) -> None:
        with contextlib.suppress(Exception):
            await self._client.models.retrieve(self.model)

    async def stream(self, req: LLMRequest) -> AsyncIterator[LLMChunk]:
        messages: list[dict[str, str]] = []
        if req.system:
            messages.append({"role": "system", "content": req.system})
        messages += [{"role": m.role, "content": m.content} for m in req.messages]
        kwargs: dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "stream": True,
        }
        if self._supports_stream_options:
            kwargs["stream_options"] = {"include_usage": True}
        if self.provider == "openai":
            kwargs["max_completion_tokens"] = req.max_tokens
        else:
            kwargs["max_tokens"] = req.max_tokens
            kwargs["temperature"] = req.temperature
        if "reasoning_effort" in req.settings:
            kwargs["reasoning_effort"] = req.settings["reasoning_effort"]
        try:
            stream = await self._client.chat.completions.create(**kwargs)
        except APIStatusError as exc:
            if (
                "stream_options" in kwargs
                and exc.status_code in (400, 422)
                and _rejects_stream_options(exc)
            ):
                self._supports_stream_options = False
                kwargs.pop("stream_options", None)
                stream = await self._client.chat.completions.create(**kwargs)
            else:
                raise
        async for chunk in stream:
            delta_text = chunk.choices[0].delta.content if chunk.choices else None
            usage = _extract_openai_usage(getattr(chunk, "usage", None))
            if delta_text:
                yield LLMChunk(text=delta_text, usage=usage)
            elif usage is not None:
                yield LLMChunk(text="", usage=usage)


def _rejects_stream_options(exc: APIStatusError) -> bool:
    msg = f"{exc} {getattr(exc, 'body', '')}".lower()
    return "stream_options" in msg or any(
        hint in msg
        for hint in ("unknown field", "unrecognized", "extra inputs", "additional properties")
    )


def _extract_openai_usage(usage: Any) -> LLMUsage | None:
    if usage is None:
        return None
    if isinstance(usage, Mapping):
        prompt_tokens = int(usage.get("prompt_tokens") or 0)
        completion_tokens = int(usage.get("completion_tokens") or 0)
        details = usage.get("prompt_tokens_details")
        cached = int(usage.get("cached_tokens") or 0)
    else:
        prompt_tokens = int(getattr(usage, "prompt_tokens", 0) or 0)
        completion_tokens = int(getattr(usage, "completion_tokens", 0) or 0)
        details = getattr(usage, "prompt_tokens_details", None)
        cached = int(getattr(usage, "cached_tokens", 0) or 0)
    if isinstance(details, Mapping):
        cached = int(details.get("cached_tokens") or cached)
    elif details is not None:
        cached = int(getattr(details, "cached_tokens", 0) or cached)
    return LLMUsage(
        prompt_tokens=prompt_tokens,
        completion_tokens=completion_tokens,
        cached_tokens=cached,
    )
