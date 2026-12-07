"""Owner console routes for Voice Coach (V2): configure stages, enable per company, set USD cap."""

from __future__ import annotations

import math
from collections.abc import Awaitable, Callable
from typing import Any

from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from sotto_worker.cloud.coach.store import CoachStore
from sotto_worker.cloud.store import CloudError, CloudStore, Principal

Handler = Callable[[Request], Awaitable[Response]]
NO_STORE = {"Cache-Control": "no-store"}


def _opt_bool(data: dict[str, Any], key: str) -> bool | None:
    if key not in data or data[key] is None:
        return None
    val = data[key]
    if not isinstance(val, bool):
        raise CloudError("invalid", f"{key} must be a boolean")
    return val


def _opt_float(data: dict[str, Any], key: str) -> float | None:
    if key not in data or data[key] is None:
        return None
    val = data[key]
    if isinstance(val, bool) or not isinstance(val, int | float):
        raise CloudError("invalid", f"{key} must be a number")
    f = float(val)
    if not math.isfinite(f):
        raise CloudError("invalid", f"{key} must be finite")
    return f


def make_owner_coach_routes(
    *,
    store: CloudStore,
    coach: CoachStore,
    owner_route: Callable[..., Handler],
    body: Callable[[Request], Awaitable[dict[str, Any]]],
    ip_of: Callable[[Request], str],
) -> list[Route]:
    async def list_companies(_request: Request, _who: Principal) -> Response:
        rows = store._q("SELECT id, name FROM companies ORDER BY name")
        items = [
            {"id": str(r["id"]), "name": str(r["name"]), **coach.cap_status(str(r["id"]))}
            for r in rows
        ]
        return JSONResponse({"companies": items}, headers=NO_STORE)

    async def get_company(request: Request, _who: Principal) -> Response:
        cid = request.path_params["company_id"]
        store.company_row(cid)
        return JSONResponse(coach.cap_status(cid), headers=NO_STORE)

    async def update_company(request: Request, who: Principal) -> Response:
        cid = request.path_params["company_id"]
        data = await body(request)
        clear_cap = "cap_usd" in data and data["cap_usd"] is None
        out = coach.configure_company_coach(
            who,
            cid,
            cap_usd=None if clear_cap else _opt_float(data, "cap_usd"),
            cost_per_min_usd=_opt_float(data, "cost_per_min_usd"),
            enabled=_opt_bool(data, "enabled"),
            stages_configured=_opt_bool(data, "stages_configured"),
            clear_cap=clear_cap,
            ip=ip_of(request),
        )
        return JSONResponse(out, headers=NO_STORE)

    async def update_companies(request: Request, who: Principal) -> Response:
        data = await body(request)
        raw = data.get("companies")
        if not isinstance(raw, list) or not raw:
            raise CloudError("invalid", "companies must be a non-empty list")
        items: list[dict[str, Any]] = []
        for entry in raw:
            if not isinstance(entry, dict):
                raise CloudError("invalid", "each company entry must be an object")
            cid = entry.get("id")
            if not isinstance(cid, str) or not cid:
                raise CloudError("invalid", "each company entry needs an id string")
            clear_cap = "cap_usd" in entry and entry["cap_usd"] is None
            items.append(
                {
                    "company_id": cid,
                    "cap_usd": None if clear_cap else _opt_float(entry, "cap_usd"),
                    "cost_per_min_usd": _opt_float(entry, "cost_per_min_usd"),
                    "enabled": _opt_bool(entry, "enabled"),
                    "stages_configured": _opt_bool(entry, "stages_configured"),
                    "clear_cap": clear_cap,
                }
            )
        out = coach.configure_companies_coach(who, items, ip=ip_of(request))
        return JSONResponse({"companies": out}, headers=NO_STORE)

    return [
        Route("/api/owner/coach/companies", owner_route(list_companies), methods=["GET"]),
        Route(
            "/api/owner/coach/companies",
            owner_route(update_companies, mutating=True),
            methods=["PUT"],
        ),
        Route("/api/owner/coach/companies/{company_id}", owner_route(get_company), methods=["GET"]),
        Route(
            "/api/owner/coach/companies/{company_id}",
            owner_route(update_company, mutating=True),
            methods=["PUT"],
        ),
    ]
