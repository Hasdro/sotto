"""HTTP routes for selling verticals (D-158). Every signed-in role reads; admin + manager write.

GET    /api/v1/verticals              {verticals: [...]} active ones; `?all=1` adds archived
                                      (admin + manager only)
POST   /api/v1/verticals              {name, description?, metadata?, prompt?} → the vertical
PATCH  /api/v1/verticals/{id}         any of those fields, or {archived: false} to restore
DELETE /api/v1/verticals/{id}         archives it (the row and its audit trail stay)

Every route needs the `call_verticals` feature (R7, on by default)."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from sotto_worker.cloud.store import Principal
from sotto_worker.cloud.verticals.store import EDITORS, VerticalsStore

Wrap = Callable[..., Callable[[Request], Awaitable[Response]]]
NO_STORE = {"Cache-Control": "no-store"}
FEATURE = "call_verticals"


def make_routes(
    *,
    verticals: VerticalsStore,
    app_route: Wrap,
    body: Callable[[Request], Awaitable[dict[str, Any]]],
    ip_of: Callable[[Request], str],
) -> list[Route]:
    api = "/api/v1/verticals"

    def gate_write(who: Principal) -> None:
        who.require(*EDITORS)  # role first: an agent gets `forbidden`, not the feature state
        verticals.s.require_feature(who, FEATURE)

    @app_route
    async def collection(request: Request, who: Principal) -> Response:
        if request.method == "POST":
            gate_write(who)
            out = verticals.create(who, await body(request), ip=ip_of(request))
            return JSONResponse(out, status_code=201)
        verticals.s.require_feature(who, FEATURE)
        include = request.query_params.get("all") in ("1", "true")
        return JSONResponse(
            {"verticals": verticals.list(who, include_archived=include)}, headers=NO_STORE
        )

    @app_route
    async def item(request: Request, who: Principal) -> Response:
        gate_write(who)
        vid = request.path_params["id"]
        if request.method == "DELETE":
            return JSONResponse(verticals.archive(who, vid, ip=ip_of(request)))
        return JSONResponse(verticals.update(who, vid, await body(request), ip=ip_of(request)))

    return [
        Route(api, collection, methods=["GET", "POST"]),
        Route(f"{api}/{{id}}", item, methods=["PATCH", "DELETE"]),
    ]
