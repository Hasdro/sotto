"""HTTP routes for Company Intelligence (Slice 7)."""

from __future__ import annotations

import math
from collections.abc import Awaitable, Callable
from typing import Any

from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from sotto_worker.cloud.intelligence.store import IntelligenceStore
from sotto_worker.cloud.store import CloudError, Principal

Handler = Callable[[Request], Awaitable[Response]]
Inner = Callable[[Request, Principal], Awaitable[Response]]
NO_STORE = {"Cache-Control": "no-store"}


def _int_param(request: Request, name: str, *, lo: int, hi: int) -> int | None:
    raw = request.query_params.get(name)
    if raw is None or raw == "":
        return None
    try:
        val = int(raw)
    except ValueError as err:
        raise CloudError("invalid", f"{name} must be an integer") from err
    return max(lo, min(val, hi))


def _float_param(request: Request, name: str, *, lo: float, hi: float) -> float | None:
    raw = request.query_params.get(name)
    if raw is None or raw == "":
        return None
    try:
        val = float(raw)
    except ValueError as err:
        raise CloudError("invalid", f"{name} must be a number") from err
    if not math.isfinite(val):
        raise CloudError("invalid", f"{name} must be a finite number")
    return max(lo, min(val, hi))


def make_routes(
    *,
    intel: IntelligenceStore,
    app_route: Callable[[Inner], Handler],
    body: Callable[[Request], Awaitable[dict[str, Any]]],
    ip_of: Callable[[Request], str],
    signal_limit: Callable[[str], bool] | None = None,
) -> list[Route]:
    """Build `/api/v1/intelligence*` tenant-isolated routes."""
    api = "/api/v1/intelligence"

    @app_route
    async def signals_post(request: Request, who: Principal) -> Response:
        if signal_limit is not None and not signal_limit(f"{who.company}:{who.user_id}"):
            raise CloudError("rate_limited", "too many intelligence submissions; slow down")
        return JSONResponse(
            intel.ingest_signals(who, await body(request)),
            headers=NO_STORE,
        )

    @app_route
    async def intelligence_get(request: Request, who: Principal) -> Response:
        days = _int_param(request, "days", lo=1, hi=365) or 30
        min_calls = _int_param(request, "min_calls", lo=1, hi=50)
        min_confidence = _float_param(request, "min_confidence", lo=0.0, hi=1.0)
        include_early = request.query_params.get("include_early", "").lower() in (
            "1",
            "true",
            "yes",
        )
        return JSONResponse(
            intel.dashboard(
                who,
                days=days,
                min_calls=min_calls,
                min_confidence=min_confidence,
                include_early=include_early,
            ),
            headers=NO_STORE,
        )

    @app_route
    async def cluster_add_to_playbook(request: Request, who: Principal) -> Response:
        who.require("admin", "manager")
        intel.s.require_feature(who, "company_intelligence")
        payload = await body(request)
        return JSONResponse(
            intel.add_to_playbook(
                who,
                request.path_params["id"],
                payload,
                ip=ip_of(request),
            ),
            headers=NO_STORE,
        )

    @app_route
    async def cluster_dismiss(request: Request, who: Principal) -> Response:
        return JSONResponse(
            intel.dismiss_cluster(
                who,
                request.path_params["id"],
                ip=ip_of(request),
            ),
            headers=NO_STORE,
        )

    return [
        Route(f"{api}/signals", signals_post, methods=["POST"]),
        Route(api, intelligence_get),
        Route(f"{api}/clusters/{{id}}/add-to-playbook", cluster_add_to_playbook, methods=["POST"]),
        Route(f"{api}/clusters/{{id}}/dismiss", cluster_dismiss, methods=["POST"]),
    ]
