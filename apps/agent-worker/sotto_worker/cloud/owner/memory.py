"""Owner console read-only routes for style memory across all companies (Round 4, A4).

Mounted by cloud/app.py:
  GET /api/owner/memory   read-only JSON of all companies' company-wide + per-agent style rules

The read-only page (/owner/memory) and its script are served by the owner_page allowlist in app.py.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable

from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from sotto_worker.cloud.memory.store import MemoryStore
from sotto_worker.cloud.store import Principal

Handler = Callable[[Request], Awaitable[Response]]
NO_STORE = {"Cache-Control": "no-store"}


def make_routes(
    *,
    memory: MemoryStore,
    owner_route: Callable[..., Handler],
) -> list[Route]:
    async def o_memory(_r: Request, _who: Principal) -> Response:
        return JSONResponse(memory.owner_overview(), headers=NO_STORE)

    return [
        Route("/api/owner/memory", owner_route(o_memory), methods=["GET"]),
    ]
