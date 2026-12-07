"""A mocked LLM vendor behind the proxy (SEC-01): the app's one shared client talks to this
transport, so no test reaches the network and every vendor request can be inspected."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from typing import Any

import httpx2
from starlette.testclient import TestClient

from sotto_worker.cloud.app import CloudConfig, create_cloud_app
from sotto_worker.cloud.bundle import Seed
from sotto_worker.cloud.store import CloudStore
from tests.cloud.conftest import ORIGIN, fake_minter

CHUNK = (
    '{"id":"c","object":"chat.completion.chunk","created":1,"model":"m",'
    '"choices":[{"index":0,"delta":{"content":%s},"finish_reason":null}]}'
)
USAGE = (
    '{"id":"c","object":"chat.completion.chunk","created":1,"model":"m","choices":[],'
    '"usage":{"prompt_tokens":100000,"completion_tokens":50000,"total_tokens":150000}}'
)
OK_BODY = "".join(
    f"data: {line}\n\n"
    for line in (CHUNK % json.dumps("Hel"), CHUNK % json.dumps("lo"), USAGE, "[DONE]")
).encode()
TINY_BODY = "".join(
    f"data: {line}\n\n"
    for line in (
        CHUNK % json.dumps("ok"),
        USAGE.replace("100000", "1").replace("50000", "1").replace("150000", "2"),
        "[DONE]",
    )
).encode()
NO_USAGE_BODY = "".join(
    f"data: {line}\n\n" for line in (CHUNK % json.dumps("Hello there"), "[DONE]")
).encode()


class _Dies(httpx2.AsyncByteStream):
    """One good chunk, then the connection drops."""

    async def __aiter__(self) -> AsyncIterator[bytes]:
        yield f"data: {CHUNK % json.dumps('Partial text')}\n\n".encode()
        raise httpx2.ReadError("connection dropped")


class Upstream:
    """The mocked vendor: records every request it receives."""

    def __init__(self) -> None:
        self.requests: list[httpx2.Request] = []
        self.body = OK_BODY
        self.dies = False

    def __call__(self, request: httpx2.Request) -> httpx2.Response:
        self.requests.append(request)
        headers = {"content-type": "text/event-stream"}
        if self.dies:
            return httpx2.Response(200, headers=headers, stream=_Dies())
        return httpx2.Response(200, headers=headers, content=self.body)

    def last_json(self) -> dict[str, Any]:
        out: dict[str, Any] = json.loads(self.requests[-1].content)
        return out

    def last_auth(self) -> str:
        return self.requests[-1].headers["authorization"]


def proxy_client(store: CloudStore, seed: Seed, upstream: Upstream) -> TestClient:
    config = CloudConfig(
        public_origin=ORIGIN,
        static_dir=None,
        secure_cookies=False,
        stt_minter=fake_minter,
        llm_transport=httpx2.MockTransport(upstream),
    )
    return TestClient(create_cloud_app(config, store, seed), base_url=ORIGIN)


def stream_stage(
    client: TestClient, auth: dict[str, str], stage: str = "context_intake", **extra: Any
) -> Any:
    return client.post(
        "/api/v1/llm/stream",
        json={
            "stage": stage,
            "system": "s",
            "messages": [{"role": "user", "content": "hi"}],
            "max_tokens": 50,
            "temperature": 0.1,
            **extra,
        },
        headers=auth,
    )


def stream_intake(client: TestClient, auth: dict[str, str]) -> Any:
    """One request through the proxy for a stage that needs no call."""
    return stream_stage(client, auth)
