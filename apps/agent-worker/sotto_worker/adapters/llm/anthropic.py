"""Anthropic Messages API adapter (streaming, prompt caching).

Docs: https://docs.claude.com/en/docs/build-with-claude/streaming and
https://docs.claude.com/en/docs/build-with-claude/prompt-caching. Checked against the installed
SDK (anthropic 1.15.0): `messages.stream(...)` → `text_stream`; `thinking={"type": "disabled"}`
keeps live stages from delaying the first visible token (ARCHITECTURE §2).
"""

from __future__ import annotations

import contextlib
from collections.abc import AsyncIterator
from typing import Any

import httpx2
from anthropic import AsyncAnthropic, DefaultAsyncHttpxClient

from sotto_worker.contracts import LLMChunk, LLMRequest, LLMUsage, ModelCapabilities

KEEPALIVE_S = 120.0  # T-005: see adapters/llm/openai.py


def keepalive_client() -> httpx2.AsyncClient:
    limits = httpx2.Limits(
        max_connections=1000, max_keepalive_connections=100, keepalive_expiry=KEEPALIVE_S
    )
    return DefaultAsyncHttpxClient(limits=limits)


class AnthropicLLM:
    provider = "anthropic"

    def __init__(
        self,
        *,
        model: str,
        api_key: str,
        timeout_s: float = 10.0,
        http_client: httpx2.AsyncClient | None = None,
        capabilities: ModelCapabilities | None = None,
    ) -> None:
        self.model = model
        self.capabilities = capabilities or ModelCapabilities(streaming=True, prompt_caching=True)
        # max_retries=0: the router owns retries and the backup race (R2).
        self._client = AsyncAnthropic(
            api_key=api_key,
            timeout=timeout_s,
            max_retries=0,
            http_client=http_client or keepalive_client(),
        )

    async def warm(self) -> None:
        """Open the HTTPS connection before the first turn (no tokens spent)."""
        with contextlib.suppress(Exception):
            await self._client.models.retrieve(self.model)

    async def stream(self, req: LLMRequest) -> AsyncIterator[LLMChunk]:
        kwargs: dict[str, Any] = {
            "model": self.model,
            "max_tokens": req.max_tokens,
            "messages": [{"role": m.role, "content": m.content} for m in req.messages],
        }
        system = _system_blocks(req)
        if system:
            kwargs["system"] = system
        if "thinking" in req.settings:
            kwargs["thinking"] = req.settings["thinking"]
        async with self._client.messages.stream(**kwargs) as stream:
            emitted_text = False
            async for text in stream.text_stream:
                if text:
                    emitted_text = True
                    yield LLMChunk(text=text)
            if emitted_text:
                final = await stream.get_final_message()
                usage = _extract_anthropic_usage(getattr(final, "usage", None))
                if usage is not None:
                    yield LLMChunk(text="", usage=usage)


def _extract_anthropic_usage(usage: Any) -> LLMUsage | None:
    if usage is None:
        return None
    raw_input = int(getattr(usage, "input_tokens", 0) or 0)
    cache_read = int(getattr(usage, "cache_read_input_tokens", 0) or 0)
    cache_creation = int(getattr(usage, "cache_creation_input_tokens", 0) or 0)
    completion = int(getattr(usage, "output_tokens", 0) or 0)
    return LLMUsage(
        prompt_tokens=raw_input + cache_read + cache_creation,
        completion_tokens=completion,
        cached_tokens=cache_read,
        cache_read_input_tokens=cache_read,
        cache_creation_input_tokens=cache_creation,
    )


def _system_blocks(req: LLMRequest) -> list[dict[str, Any]]:
    if not req.system:
        return []
    prefix = req.cacheable_prefix
    if prefix and req.system.startswith(prefix):
        blocks: list[dict[str, Any]] = [
            {"type": "text", "text": prefix, "cache_control": {"type": "ephemeral"}}
        ]
        rest = req.system[len(prefix) :]
        if rest:
            blocks.append({"type": "text", "text": rest})
        return blocks
    return [{"type": "text", "text": req.system}]
