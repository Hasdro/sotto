"""Routes for the owner platform (T-079): providers and keys, model routing, health board,
prompt studio, BYO, Zoho clients, the sign-up queue and its Zoho Forms webhook, the naming
registry (SS-401); plus the app's failure report (ZC-06) and the company prompt routes (BYO
only)."""

from __future__ import annotations

import json
import re
import secrets
import time
from collections.abc import Awaitable, Callable
from http import HTTPStatus
from pathlib import Path
from typing import Any, Protocol
from urllib.parse import parse_qs

import httpx
from starlette.requests import Request
from starlette.responses import FileResponse, JSONResponse, PlainTextResponse, Response
from starlette.routing import Route

from sotto_worker.cloud.bootstrap import routes as bootstrap_routes
from sotto_worker.cloud.bootstrap.store import BootstrapStore
from sotto_worker.cloud.bundle import Seed
from sotto_worker.cloud.metering.store import Metering
from sotto_worker.cloud.owner import platform
from sotto_worker.cloud.owner import setup as owner_setup
from sotto_worker.cloud.owner.prompt_check import ALLOWED_PLATFORM_VARIABLES, check_prompt
from sotto_worker.cloud.routing import job as routing_job
from sotto_worker.cloud.routing import store as routing_store
from sotto_worker.cloud.store import CloudError, CloudStore, Principal, now_ms
from sotto_worker.company import CLIENT_LLM_STAGES
from sotto_worker.runtime import SEED

Handler = Callable[[Request], Awaitable[Response]]
Inner = Callable[[Request, Principal], Awaitable[Response]]
NO_STORE = {"Cache-Control": "no-store"}
OWNER_STATIC_CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
    "font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; "
    "frame-ancestors 'none'; form-action 'self'"
)
STT_TOKEN_VENDORS = platform.STT_TOKEN_VENDORS
SIGNUP_HEADER = "x-agn-signup-secret"
MAX_HOOK_BODY = 8 * 1024
PROMPT_BODY_MAX = 64 * 1024
REGISTRY_FILE = SEED / "registry.json"


def load_registry(seed: Seed, path: Path = REGISTRY_FILE) -> dict[str, Any]:
    """The naming registry (SS-401): `{id, name, description}` for every feature, prompt and
    engine setting, from seed/registry.json. The ids stay the stable keys; only the owner
    console's display uses the names. A stage parameter is named after its stage's catalogue
    label, a per-prompt company setting after its prompt; a company's own integration source
    (open-ended) matches an `engine_patterns` prefix."""
    raw = json.loads(path.read_text(encoding="utf-8"))
    prompt_names = {str(p["id"]): str(p["name"]) for p in raw["prompts"]}
    engine: list[dict[str, Any]] = [dict(e) for e in raw["engine_settings"]]
    for stage in CLIENT_LLM_STAGES:
        slot = seed.catalog.stages.get(stage)
        for param in raw["stage_params"]:
            engine.append(
                {
                    "id": f"stage_params.{stage}.{param['id']}",
                    "name": f"{slot.label if slot else stage}: {param['name']}",
                    "description": param["description"],
                }
            )
    for key in sorted(seed.prompts):
        for setting in raw["prompt_settings"]:
            engine.append(
                {
                    "id": f"{setting['id']}.{key}",
                    "name": f"{prompt_names.get(key, key)}: {setting['name']}",
                    "description": setting["description"],
                }
            )
    out: dict[str, Any] = {
        "feature_groups": [str(g) for g in raw["feature_groups"]],
        "features": [dict(f) for f in raw["features"]],
        "prompts": [dict(p) for p in raw["prompts"]],
        "stages": [dict(s) for s in raw["stages"]],
        "engine_settings": engine,
        "engine_patterns": [dict(p) for p in raw["engine_patterns"]],
    }
    for kind in ("features", "prompts", "stages", "engine_settings", "engine_patterns"):
        seen: set[str] = set()
        for e in out[kind]:
            ident = str(e.get("id") or e.get("prefix") or "")
            named = str(e.get("name", "")).strip() and str(e.get("description", "")).strip()
            if not (ident and named):
                raise ValueError(f"registry: {kind} {ident or '?'} needs a name and a description")
            if ident in seen:
                raise ValueError(f"registry: {kind} {ident} is listed twice")
            seen.add(ident)
    return out


class BodyReader(Protocol):
    def __call__(self, request: Request, *, max_bytes: int = ...) -> Awaitable[dict[str, Any]]: ...


def make_routes(
    *,
    store: CloudStore,
    seed: Seed,
    owner_route: Callable[..., Handler],
    app_route: Callable[[Inner], Handler],
    handle: Callable[[Handler], Handler],
    body: BodyReader,
    ip_of: Callable[[Request], str],
    ip_key: Callable[[Request], str],
    tester: Callable[[str, str, str], Awaitable[list[str]]],
    minter: Callable[[str, str], Awaitable[dict[str, Any]]],
    report_limit: Callable[[str], bool],
    signup_limit: Callable[[str], bool],
    bad_secret_limit: Callable[[str], bool],
    bad_secret_record: Callable[[str], None],
    send_invite: Callable[[str, str, str], Awaitable[str]],
    mailbox_ready: Callable[[], bool],
    log: Callable[[str], None],
    zoho_call: bootstrap_routes.ZohoCall | None = None,
) -> list[Route]:
    catalog = seed.catalog
    metering = Metering(store, seed)
    bootstrap = BootstrapStore(store)
    vendor_ids = tuple(p.id for p in catalog.providers.values() if p.kind == "llm")
    registry = load_registry(seed)

    # --- naming registry (SS-401) ----------------------------------------------------------------
    async def o_registry(_r: Request, _who: Principal) -> Response:
        return JSONResponse(registry, headers=NO_STORE)

    # --- providers and keys ----------------------------------------------------------------------
    def key_test_view(provider: Any, test: dict[str, Any] | None) -> dict[str, Any] | None:
        """The stored test plus what it verified, in plain words (SS-207). No stored data is
        added: the method comes from the vendor kind and the stored detail."""
        if test is None:
            return None
        has_test = provider.kind != "stt" or provider.id in STT_TOKEN_VENDORS
        method: str | None = None
        if not has_test:
            method = "This vendor has no test \u2014 key saved, not verified"
        elif test["ok"] and provider.kind == "stt":
            method = "Vendor issued a streaming token"
        elif test["ok"]:
            n = re.match(r"(\d+) models", test["detail"])
            method = f"Listed {n.group(1)} models" if n else None
        return {**test, "method": method, "verified": has_test and test["ok"]}

    def providers_out(company_id: str | None = None) -> dict[str, Any]:
        """Built-ins from the seed catalogue (with the owner's per-model overrides
        applied), plus one company's custom providers when the company is named
        (D-084) — the company page passes ?company_id=<id> (?company= also works).
        Models carry their enablement state (OpenCode §2/§7):
        {id, display_name, enabled}."""
        keys = platform.platform_key_status(store)
        routes = platform.platform_routes(store)
        pcat = platform.platform_catalog(store, seed)
        providers = [
            {
                "id": p.id,
                "name": p.name,
                "kind": p.kind,
                "key_env": p.key_env,
                "key_page": p.key_page,
                "steps": p.steps,
                "free": p.free,
                "models": [
                    {"id": m.id, "display_name": m.display_name, "enabled": m.enabled}
                    for m in p.models_detailed
                ],
                "client": p.client,
                "key_set": p.key_env in keys,
                "updated_at": keys.get(p.key_env, {}).get("updated_at"),
                "test": key_test_view(p, keys.get(p.key_env, {}).get("test")),
                "retiring": keys.get(p.key_env, {}).get("retiring"),
                "custom": False,
            }
            for p in pcat.providers.values()
            if not p.custom
        ]
        if company_id:
            providers += platform.custom_providers_out(store, company_id)["providers"]
        stages = []
        for slot in catalog.stages.values():
            default = seed.routing.stages.get(slot.id)
            chosen = routes.get(slot.id)
            provider_id = (
                chosen[0] if chosen else (platform.vendor_of(catalog, default) if default else None)
            )
            model = chosen[1] if chosen else (default.model if default else None)
            stages.append(
                {
                    "id": slot.id,
                    "label": slot.label,
                    "kind": slot.kind,
                    "provider_id": provider_id,
                    "model": model,
                    "source": "platform" if chosen else "default",
                    "key_source": platform.stage_key_source(store, pcat, provider_id, company_id),
                    "live": slot.id in platform.LIVE_STAGES,
                    "deadline_ms": default.first_token_ms if default else None,
                    "benchmark": platform.benchmark(store, provider_id, model, slot.id)
                    if provider_id and model
                    else None,
                    "history": platform.route_history(store, slot.id, limit=5),
                }
            )
        return {
            "providers": providers,
            "stages": stages,
            "rotate_window_min": platform.ROTATE_WINDOW_MS // 60_000,
        }

    def provider_by_env(env: str) -> Any:
        found = next((p for p in catalog.providers.values() if p.key_env == env), None)
        if found is None:
            raise CloudError("not_found", "unknown key")
        return found

    async def o_providers(r: Request, _who: Principal) -> Response:
        company = r.query_params.get("company_id") or r.query_params.get("company") or None
        return JSONResponse(providers_out(company), headers=NO_STORE)

    async def o_key_put(r: Request, who: Principal) -> Response:
        env = r.path_params["env"]
        provider_by_env(env)
        platform.set_key(store, who, env, str((await body(r)).get("value", "")), ip=ip_of(r))
        try:  # save and test are separate: the key stays saved whatever the test says
            result = await run_key_test(env)
        except CloudError as e:
            result = {"ok": False, "detail": str(e)}
        return JSONResponse({**providers_out(), "result": result}, headers=NO_STORE)

    async def o_key_rotate(r: Request, who: Principal) -> Response:
        """ZC-12: the next key; apps switch on their next config refresh. Status only back."""
        env = r.path_params["env"]
        provider_by_env(env)
        out = platform.rotate_key(
            store, who, env, str((await body(r)).get("value", "")), ip=ip_of(r)
        )
        return JSONResponse({"rotation": out, **providers_out()}, headers=NO_STORE)

    # --- routing job (ZC-05) and spend (ZC-12) ----------------------------------------------------
    async def o_routing_job(_r: Request, _who: Principal) -> Response:
        return JSONResponse(routing_job.state(store), headers=NO_STORE)

    async def o_routing_job_put(r: Request, who: Principal) -> Response:
        routing_store.set_settings(store, who, await body(r), ip=ip_of(r))
        return JSONResponse(routing_job.state(store), headers=NO_STORE)

    async def o_spend(_r: Request, _who: Principal) -> Response:
        return JSONResponse(
            {
                "companies": metering.overview(),
                "checked": metering.table.checked,
                "routing_job_cap_usd": routing_store.cap_usd(store),
                "at_cap_behaviour": (
                    "At 80% an alert is sent (calls continue). At 100% AGN platform keys are "
                    "withheld until you raise the cap or the month ends (BYO keys are unaffected)."
                ),
            },
            headers=NO_STORE,
        )

    async def o_spend_cap(r: Request, who: Principal) -> Response:
        cid = r.path_params["id"]
        metering.set_cap(who, cid, (await body(r)).get("cap_usd"), ip=ip_of(r))
        return JSONResponse(metering.state(cid), headers=NO_STORE)

    async def o_key_delete(r: Request, who: Principal) -> Response:
        platform.delete_key(store, who, r.path_params["env"], ip=ip_of(r))
        return JSONResponse(providers_out(), headers=NO_STORE)

    async def run_key_test(env: str) -> dict[str, Any]:
        """The vendor test behind both "Test" and the test after a save; stores the result."""
        provider = provider_by_env(env)
        key = platform.platform_key(store, env)
        if not key:
            raise CloudError("no_key", "save the key first")
        ok, detail = True, ""
        try:
            if provider.kind == "stt":
                if provider.id in STT_TOKEN_VENDORS:
                    await minter(provider.id, key)
                    detail = "the vendor issued a streaming token"
                else:
                    detail = "saved (this vendor has no test address)"
            else:
                url = provider.models_url()
                if not url:
                    raise CloudError("invalid", "this vendor has no test address")
                detail = f"{len(await tester(provider.id, url, key))} models available"
        except httpx.HTTPStatusError as e:
            ok, detail = False, f"{provider.name} answered {e.response.status_code}"
        except httpx.HTTPError as e:
            ok, detail = False, f"{provider.name} unreachable ({type(e).__name__})"
        platform.record_key_test(store, env, ok, detail)
        return {"ok": ok, "detail": detail}

    async def o_key_test(r: Request, _who: Principal) -> Response:
        result = await run_key_test(r.path_params["env"])
        return JSONResponse({**providers_out(), "result": result}, headers=NO_STORE)

    # --- setup guide: Test it (D-146) ------------------------------------------------------------
    async def o_setup_test(r: Request, _who: Principal) -> Response:
        """Test it on one Setup card. Providers: the vendor test of each saved key its stages
        use, stored the way the Providers view's Test stores it. The other cards have nothing
        outside AGN to call: their settings are read again, and the summary says exactly that."""
        step_id = r.path_params["id"]
        if step_id not in owner_setup.STEP_IDS:
            raise CloudError("not_found", "no such setup step")
        if step_id == "providers":
            tested: list[str] = []
            no_test: list[str] = []
            missing: list[str] = []
            seen: set[str] = set()
            for s in owner_setup.provider_stages(store, seed):
                if s["state"] == "missing":
                    missing.append(s["label"])
                elif s["key_env"] not in seen:
                    seen.add(s["key_env"])
                    if s["state"] == "no_test":
                        no_test.append(s["vendor"])
                    else:
                        await run_key_test(s["key_env"])
                        tested.append(s["vendor"])
            summary = owner_setup.providers_test_summary(tested, no_test, missing)
        else:
            summary = owner_setup.READ_AGAIN[step_id]
        fresh = owner_setup.step(store, seed, step_id)
        ok = bool(fresh and fresh["ok"])
        return JSONResponse(
            {"step": fresh, "test": {"ok": ok, "at": now_ms(), "summary": summary}},
            headers=NO_STORE,
        )

    # --- model routing ---------------------------------------------------------------------------
    async def o_route_put(r: Request, who: Principal) -> Response:
        data = await body(r)
        platform.set_route(
            store,
            seed,
            who,
            r.path_params["stage"],
            str(data.get("provider", "")),
            str(data.get("model", "")),
            ip=ip_of(r),
        )
        return JSONResponse(providers_out(), headers=NO_STORE)

    async def o_route_delete(r: Request, who: Principal) -> Response:
        platform.reset_route(store, who, r.path_params["stage"], ip=ip_of(r))
        return JSONResponse(providers_out(), headers=NO_STORE)

    async def o_route_rollback(r: Request, who: Principal) -> Response:
        platform.rollback_route(store, seed, who, r.path_params["stage"], ip=ip_of(r))
        return JSONResponse(providers_out(), headers=NO_STORE)

    async def o_route_test(r: Request, who: Principal) -> Response:
        """Test one live/configured stage end-to-end with its resolved platform key (F-05)."""
        stage_id = r.path_params["stage"]
        prov = providers_out()
        st = next((s for s in prov["stages"] if s["id"] == stage_id), None)
        if st is None:
            raise CloudError("not_found", "unknown stage")
        pid = st["provider_id"]
        provider = catalog.providers.get(pid) if pid else None
        if provider is None:
            raise CloudError("not_found", "unknown provider for stage")
        key = platform.platform_key(store, provider.key_env)
        t0 = time.monotonic()
        ok, detail = False, "No key saved for this stage's provider"
        if key:
            try:
                if provider.kind == "stt":
                    if provider.id in STT_TOKEN_VENDORS:
                        await minter(provider.id, key)
                        ok, detail = True, "streaming token issued"
                    else:
                        ok, detail = True, "key saved (no token test endpoint)"
                else:
                    url = provider.models_url()
                    if not url:
                        ok, detail = False, "provider has no test endpoint"
                    else:
                        models = await tester(provider.id, url, key)
                        ok, detail = True, f"{len(models)} models available"
            except httpx.HTTPStatusError as e:
                detail = f"{provider.name} answered {e.response.status_code}"
            except httpx.HTTPError as e:
                detail = f"{provider.name} unreachable ({type(e).__name__})"
        latency_ms = int((time.monotonic() - t0) * 1000)
        with store._tx() as db:
            store.audit(
                db,
                "owner.stage.tested",
                f"{stage_id} ({pid}/{st['model']}): {'ok' if ok else 'fail'} ({latency_ms} ms)",
                actor=who,
                ip=ip_of(r),
            )
        return JSONResponse(
            {
                "ok": ok,
                "stage": stage_id,
                "provider_id": pid,
                "model": st["model"],
                "latency_ms": latency_ms,
                "detail": detail,
            },
            headers=NO_STORE,
        )

    # --- per-company model routes (round 2, D-078/D-079) -----------------------------------------
    async def o_company_routes(r: Request, _who: Principal) -> Response:
        return JSONResponse(
            platform.company_routes_out(store, seed, r.path_params["id"]), headers=NO_STORE
        )

    async def o_company_route_put(r: Request, who: Principal) -> Response:
        data = await body(r)
        platform.set_company_route(
            store,
            seed,
            who,
            r.path_params["id"],
            r.path_params["stage"],
            str(data.get("provider", "")),
            str(data.get("model", "")),
            ip=ip_of(r),
        )
        return JSONResponse(
            platform.company_routes_out(store, seed, r.path_params["id"]), headers=NO_STORE
        )

    async def o_company_routes_put(r: Request, who: Principal) -> Response:
        data = await body(r)
        raw = data.get("routes")
        if not isinstance(raw, list) or not raw:
            raise CloudError("invalid", "routes must be a non-empty list")
        items: list[tuple[str, str, str]] = []
        for entry in raw:
            if not isinstance(entry, dict):
                raise CloudError("invalid", "each route must be an object")
            stage = entry.get("stage")
            provider = entry.get("provider")
            model = entry.get("model")
            if not (
                isinstance(stage, str) and isinstance(provider, str) and isinstance(model, str)
            ):
                raise CloudError("invalid", "each route needs stage, provider, and model strings")
            items.append((stage, provider, model))
        platform.set_company_routes(store, seed, who, r.path_params["id"], items, ip=ip_of(r))
        return JSONResponse(
            platform.company_routes_out(store, seed, r.path_params["id"]), headers=NO_STORE
        )

    async def o_company_route_delete(r: Request, who: Principal) -> Response:
        platform.reset_company_route(
            store, who, r.path_params["id"], r.path_params["stage"], ip=ip_of(r)
        )
        return JSONResponse(
            platform.company_routes_out(store, seed, r.path_params["id"]), headers=NO_STORE
        )

    # --- per-company custom providers (round 3, D-081/D-084, OpenCode §4/§5) --------------------
    async def o_company_providers(r: Request, _who: Principal) -> Response:
        return JSONResponse(
            platform.custom_providers_out(store, r.path_params["id"]), headers=NO_STORE
        )

    async def o_company_provider_post(r: Request, who: Principal) -> Response:
        data = await body(r)
        out = platform.create_custom_provider(
            store,
            who,
            r.path_params["id"],
            name=data.get("name"),
            kind=data.get("kind", "llm"),
            base_url=data.get("base_url"),
            format=data.get("format", "chat-completions"),
            auth_mode=data.get("auth_mode", "bearer"),
            auth_header=data.get("auth_header"),
            credential=data.get("credential"),
            ip=ip_of(r),
        )
        return JSONResponse(out, status_code=HTTPStatus.CREATED, headers=NO_STORE)

    async def o_company_provider_patch(r: Request, who: Principal) -> Response:
        data = await body(r)
        out = platform.update_custom_provider(
            store,
            who,
            r.path_params["id"],
            r.path_params["pid"],
            name=data.get("name"),
            base_url=data.get("base_url"),
            format=data.get("format"),
            auth_mode=data.get("auth_mode"),
            auth_header=data.get("auth_header"),
            credential=data.get("credential"),
            ip=ip_of(r),
        )
        return JSONResponse(out, headers=NO_STORE)

    async def o_company_provider_delete(r: Request, who: Principal) -> Response:
        platform.delete_custom_provider(
            store, who, r.path_params["id"], r.path_params["pid"], ip=ip_of(r)
        )
        return JSONResponse(
            platform.custom_providers_out(store, r.path_params["id"]), headers=NO_STORE
        )

    async def o_company_provider_model_post(r: Request, who: Principal) -> Response:
        data = await body(r)
        out = platform.add_custom_model(
            store,
            who,
            r.path_params["id"],
            r.path_params["pid"],
            model_id=data.get("id"),
            display_name=data.get("display_name"),
            ip=ip_of(r),
        )
        return JSONResponse(out, status_code=HTTPStatus.CREATED, headers=NO_STORE)

    async def o_company_provider_model_patch(r: Request, who: Principal) -> Response:
        data = await body(r)
        out = platform.update_custom_model(
            store,
            who,
            r.path_params["id"],
            r.path_params["pid"],
            r.path_params["mid"],
            enabled=data.get("enabled"),
            display_name=data.get("display_name"),
            ip=ip_of(r),
        )
        return JSONResponse(out, headers=NO_STORE)

    async def o_company_provider_model_delete(r: Request, who: Principal) -> Response:
        out = platform.delete_custom_model(
            store, who, r.path_params["id"], r.path_params["pid"], r.path_params["mid"], ip=ip_of(r)
        )
        return JSONResponse(out, headers=NO_STORE)

    async def o_provider_model_patch(r: Request, who: Principal) -> Response:
        """A per-model Enabled toggle for a seed provider (OpenCode §5, D-081):
        immediate, no Save. Returns the full providers list with the updated flag.
        A model id may contain a slash (e.g. openai/gpt-oss-20b), hence {mid:path}."""
        data = await body(r)
        enabled = data.get("enabled")
        if not isinstance(enabled, bool):
            raise CloudError("invalid", "enabled must be true or false")
        platform.set_model_override(
            store,
            seed,
            who,
            r.path_params["pid"],
            r.path_params["mid"],
            enabled,
            ip=ip_of(r),
        )
        return JSONResponse(providers_out(), headers=NO_STORE)

    async def o_company_provider_test(r: Request, _who: Principal) -> Response:
        """A real connection test (OpenCode §8: it must run against the entered key/URL and
        report success/failure — never pretend). The key only goes to the endpoint's own
        host; discovered models join the provider's list as enabled models."""
        from urllib.parse import urlsplit

        cid, pid = r.path_params["id"], r.path_params["pid"]
        row = platform.custom_provider(store, cid, pid)
        key = platform.custom_provider_key(store, cid, pid)
        if not key:
            raise CloudError("no_key", "save a key first")
        base = urlsplit(row["base_url"])
        models_url = f"{row['base_url'].rstrip('/')}/models"
        if urlsplit(models_url).hostname != base.hostname or base.scheme != "https":
            raise CloudError("invalid", "the test address does not match the endpoint")
        ok, detail, discovered = True, "", []
        try:
            discovered = await tester(pid, models_url, key)
            detail = f"key works; {len(discovered)} models available"
        except httpx.HTTPStatusError as e:
            ok, detail = False, f"{row['name']} answered {e.response.status_code}"
        except httpx.HTTPError as e:
            ok, detail = False, f"{row['name']} unreachable ({type(e).__name__})"
        platform.record_custom_test(store, cid, pid, ok, detail)
        out = platform.custom_provider(store, cid, pid)
        if ok and discovered:
            out = platform.record_custom_models(store, cid, pid, discovered)
        return JSONResponse(
            {**out, "result": {"ok": ok, "detail": detail, "discovered_models": discovered}},
            headers=NO_STORE,
        )

    # --- health board (ZC-06) --------------------------------------------------------------------
    async def o_health(_r: Request, _who: Principal) -> Response:
        return JSONResponse(platform.health(store, catalog), headers=NO_STORE)

    async def o_demote(r: Request, who: Principal) -> Response:
        minutes = (await body(r)).get("minutes", 30)
        platform.demote(store, who, r.path_params["id"], minutes, vendor_ids, ip=ip_of(r))
        return JSONResponse(platform.health(store, catalog), headers=NO_STORE)

    async def o_restore(r: Request, who: Principal) -> Response:
        platform.restore(store, who, r.path_params["id"], ip=ip_of(r))
        return JSONResponse(platform.health(store, catalog), headers=NO_STORE)

    @app_route
    async def failures_post(r: Request, who: Principal) -> Response:
        if not report_limit(who.user_id):
            raise CloudError("rate_limited", "too many reports; wait")
        demoted = platform.report_failures(store, who, (await body(r)).get("failures"), vendor_ids)
        return JSONResponse({"ok": True, "demoted": demoted}, headers=NO_STORE)

    # --- prompt studio ---------------------------------------------------------------------------
    def prompts_out(who: Principal, company_id: str | None = None) -> dict[str, Any]:
        versions = platform.prompt_versions(
            store, company_id=company_id if not who.is_owner else None, owner=who.is_owner
        )
        out: dict[str, Any] = {
            "platform_variables": sorted(ALLOWED_PLATFORM_VARIABLES),
            "prompts": [
                {
                    "key": key,
                    "stage": p["stage"],
                    "variables": list(p["variables"]),
                    "seed": {"version": int(p["version"]), "body": p["body"]},
                    "versions": [v for v in versions if v["key"] == key],
                }
                for key, p in sorted(seed.prompts.items())
            ],
        }
        if company_id and who.is_owner:
            overrides = store.company_engine_overrides(company_id)
            out["company_modes"] = {
                k.removeprefix("prompt_mode."): str(v)
                for k, v in overrides.items()
                if k.startswith("prompt_mode.")
            }
            out["company_addenda"] = {
                k.removeprefix("company_prompt_addendum."): str(v)
                for k, v in overrides.items()
                if k.startswith("company_prompt_addendum.")
            }
        return out

    async def o_prompts(r: Request, who: Principal) -> Response:
        cid = r.query_params.get("company_id") or None
        return JSONResponse(prompts_out(who, cid), headers=NO_STORE)

    async def create(r: Request, who: Principal) -> dict[str, Any]:
        data = await body(r, max_bytes=PROMPT_BODY_MAX)
        return platform.create_version(
            store,
            seed,
            who,
            key=str(data.get("key", "")),
            body=data.get("body"),
            scope=str(data.get("scope", "platform" if who.is_owner else "company")),
            scope_id=str(data["scope_id"]) if data.get("scope_id") else None,
            company_id=str(data["company_id"]) if data.get("company_id") else None,
            note=data.get("note", ""),
            ip=ip_of(r),
        )

    async def run_test(who: Principal, version_id: str) -> dict[str, Any]:
        v = platform.get_version(store, who, version_id)
        result = await check_prompt(v["key"], v["body"], v["variables"], seed.prompts[v["key"]])
        platform.save_test(store, who, version_id, result)
        return platform.get_version(store, who, version_id)

    async def o_prompt_post(r: Request, who: Principal) -> Response:
        return JSONResponse(await create(r, who), status_code=HTTPStatus.CREATED)

    async def o_prompt_test(r: Request, who: Principal) -> Response:
        return JSONResponse(await run_test(who, r.path_params["id"]), headers=NO_STORE)

    async def o_prompt_publish(r: Request, who: Principal) -> Response:
        return JSONResponse(platform.publish_version(store, who, r.path_params["id"], ip=ip_of(r)))

    async def o_prompt_unpublish(r: Request, who: Principal) -> Response:
        return JSONResponse(platform.unpublish_slot(store, who, r.path_params["id"], ip=ip_of(r)))

    async def o_company_prompt_addendum_put(r: Request, who: Principal) -> Response:
        data = await body(r, max_bytes=PROMPT_BODY_MAX)
        return JSONResponse(
            platform.set_company_prompt_addendum(
                store,
                seed,
                who,
                r.path_params["id"],
                key=str(data.get("key") or ""),
                addendum=data.get("addendum", ""),
                mode=data.get("mode"),
                ip=ip_of(r),
            ),
            headers=NO_STORE,
        )

    async def o_company_prompt_addendum_delete(r: Request, who: Principal) -> Response:
        key = str(r.query_params.get("key") or "")
        if not key:
            data = await body(r)
            key = str(data.get("key") or "")
        return JSONResponse(
            platform.delete_company_prompt_addendum(
                store, seed, who, r.path_params["id"], key=key, ip=ip_of(r)
            ),
            headers=NO_STORE,
        )

    async def o_prompt_preview(r: Request, _who: Principal) -> Response:
        qp = r.query_params
        return JSONResponse(
            platform.preview_prompt(
                store,
                seed,
                key=str(qp.get("key") or "suggest"),
                company_id=qp.get("company_id") or None,
                scope=qp.get("scope") or None,
                mode_override=qp.get("mode") or None,
            ),
            headers=NO_STORE,
        )

    async def o_prompt_preview_post(r: Request, _who: Principal) -> Response:
        data = await body(r, max_bytes=PROMPT_BODY_MAX)
        return JSONResponse(
            platform.preview_prompt(
                store,
                seed,
                key=str(data.get("key") or "suggest"),
                company_id=str(data["company_id"]) if data.get("company_id") else None,
                scope=str(data["scope"]) if data.get("scope") else None,
                body_override=str(data["body"]) if data.get("body") is not None else None,
                addendum_override=str(data["addendum"])
                if data.get("addendum") is not None
                else None,
                mode_override=str(data["mode"]) if data.get("mode") else None,
            ),
            headers=NO_STORE,
        )

    # --- Slice 2: owner platform engine defaults & per-company engine config ----------------------
    def _engine_changes(data: dict[str, Any]) -> dict[str, Any]:
        nested = data.get("changes")
        return dict(nested) if isinstance(nested, dict) else dict(data)

    async def o_engine_defaults(_r: Request, _who: Principal) -> Response:
        return JSONResponse(platform.engine_defaults_out(store, seed), headers=NO_STORE)

    async def o_engine_defaults_patch(r: Request, who: Principal) -> Response:
        changes = _engine_changes(await body(r))
        store.set_platform_engine_config(who, changes, ip=ip_of(r))
        return JSONResponse(platform.engine_defaults_out(store, seed), headers=NO_STORE)

    async def o_engine_defaults_delete(r: Request, who: Principal) -> Response:
        store.delete_platform_engine_config(who, r.path_params["key"], ip=ip_of(r))
        return JSONResponse(platform.engine_defaults_out(store, seed), headers=NO_STORE)

    def _extra_engine_keys(r: Request) -> list[str]:
        extra = list(r.query_params.getlist("key"))
        for integ in r.query_params.getlist("integration"):
            name = integ.strip()
            if name:
                extra.append(
                    name
                    if name.startswith("context_sources.")
                    else f"context_sources.integration:{name}"
                )
        return extra

    async def o_company_engine_get(r: Request, _who: Principal) -> Response:
        return JSONResponse(
            platform.resolved_company_engine_config(
                store, seed, r.path_params["id"], extra_keys=_extra_engine_keys(r)
            ),
            headers=NO_STORE,
        )

    async def o_company_engine_patch(r: Request, who: Principal) -> Response:
        cid = r.path_params["id"]
        changes = _engine_changes(await body(r))
        if any(k.startswith("company_prompt_addendum.") for k in changes):
            raise CloudError(
                "invalid",
                "use PUT /api/owner/companies/{id}/prompts/addendum to update prompt addenda",
            )
        store.set_company_engine_override(who, cid, changes, ip=ip_of(r))
        return JSONResponse(
            platform.resolved_company_engine_config(
                store, seed, cid, extra_keys=list(changes.keys())
            ),
            headers=NO_STORE,
        )

    async def o_company_engine_delete(r: Request, who: Principal) -> Response:
        cid = r.path_params["id"]
        key = r.path_params["key"]
        store.delete_company_engine_override(who, cid, key, ip=ip_of(r))
        return JSONResponse(
            platform.resolved_company_engine_config(store, seed, cid),
            headers=NO_STORE,
        )

    def byo_admin(who: Principal) -> None:
        who.require("admin")
        platform.require_byo(store, who)

    @app_route
    async def c_prompts(_r: Request, who: Principal) -> Response:
        byo_admin(who)
        return JSONResponse(prompts_out(who, who.company), headers=NO_STORE)

    @app_route
    async def c_prompt_post(r: Request, who: Principal) -> Response:
        byo_admin(who)
        return JSONResponse(await create(r, who), status_code=HTTPStatus.CREATED)

    @app_route
    async def c_prompt_test(r: Request, who: Principal) -> Response:
        byo_admin(who)
        return JSONResponse(await run_test(who, r.path_params["id"]), headers=NO_STORE)

    @app_route
    async def c_prompt_publish(r: Request, who: Principal) -> Response:
        byo_admin(who)
        return JSONResponse(platform.publish_version(store, who, r.path_params["id"], ip=ip_of(r)))

    @app_route
    async def c_prompt_unpublish(r: Request, who: Principal) -> Response:
        byo_admin(who)
        return JSONResponse(platform.unpublish_slot(store, who, r.path_params["id"], ip=ip_of(r)))

    # --- BYO entitlement -------------------------------------------------------------------------
    async def o_byo(r: Request, who: Principal) -> Response:
        cid = r.path_params["id"]
        platform.set_byo(store, who, cid, (await body(r)).get("enabled"), ip=ip_of(r))
        return JSONResponse({"enabled": platform.byo_on(store, cid)})

    async def o_byo_list(_r: Request, _who: Principal) -> Response:
        rows = store._q(
            "SELECT c.id, c.name, b.enabled_at FROM companies c"
            " LEFT JOIN company_byo b ON b.company_id = c.id ORDER BY c.name COLLATE NOCASE"
        )
        return JSONResponse(
            {
                "companies": [
                    {"id": r["id"], "name": r["name"], "byo": r["enabled_at"] is not None}
                    for r in rows
                ]
            },
            headers=NO_STORE,
        )

    # --- Zoho clients (ZC-01) --------------------------------------------------------------------
    async def o_zoho(_r: Request, _who: Principal) -> Response:
        return JSONResponse(platform.zoho_status(store), headers=NO_STORE)

    async def o_zoho_dc_put(r: Request, who: Principal) -> Response:
        data = await body(r)
        platform.set_dc_client(
            store,
            who,
            r.path_params["dc"],
            str(data.get("client_id", "")),
            str(data.get("client_secret", "")),
            ip=ip_of(r),
        )
        return JSONResponse(platform.zoho_status(store), headers=NO_STORE)

    async def o_zoho_dc_delete(r: Request, who: Principal) -> Response:
        platform.delete_dc_client(store, who, r.path_params["dc"], ip=ip_of(r))
        return JSONResponse(platform.zoho_status(store), headers=NO_STORE)

    async def o_zoho_override_put(r: Request, who: Principal) -> Response:
        data = await body(r)
        store.owner_set_org_zoho_client(
            who,
            r.path_params["id"],
            str(data.get("client_id", "")),
            str(data.get("client_secret", "")),
            str(data.get("dc", "us")),
            ip=ip_of(r),
        )
        return JSONResponse(platform.zoho_status(store), headers=NO_STORE)

    async def o_zoho_override_delete(r: Request, who: Principal) -> Response:
        store.owner_delete_org_zoho_client(who, r.path_params["id"], ip=ip_of(r))
        return JSONResponse(platform.zoho_status(store), headers=NO_STORE)

    # --- sign-up queue and webhook (ZC-10) -------------------------------------------------------
    async def o_signups(_r: Request, _who: Principal) -> Response:
        refused_count, refused_last_at = platform.signup_refused_stats(store)
        return JSONResponse(
            {
                "signups": platform.signups(store),
                "secret_set_at": platform.signup_secret_set(store),
                "refused_count": refused_count,
                "refused_last_at": refused_last_at,
                "mailbox": mailbox_ready(),
            },
            headers=NO_STORE,
        )

    async def invite_first_admin(company_id: str, user_id: str, email: str, name: str) -> str:
        """Send the first admin's set-password invite. Says what happened: "sent", "no_mailbox"
        (no platform mailbox, so nothing was tried) or "failed". Only a sent invite stays on
        record, so the queue offers "Send invite" again for the others (D-147)."""
        if not mailbox_ready():
            log("signup invite: no platform mailbox is set up")
            return "no_mailbox"
        token = platform.invite_token(store, company_id, user_id)
        try:
            result = await send_invite(email, name, token)
        except Exception as err:
            log(f"signup invite email failed: {type(err).__name__}")
            result = "failed"
        if result != "sent":
            platform.clear_signup_invite(store, company_id)
        return result

    async def o_signup_approve(r: Request, who: Principal) -> Response:
        """Approve (the first press keeps its time) and send the invite when none went out yet;
        the queue's "Send invite" calls this again once a mailbox exists."""
        pending = platform.approve_signup(store, who, r.path_params["id"], ip=ip_of(r))
        invite = "already_sent"
        if pending is not None:
            invite = await invite_first_admin(*pending)
        return JSONResponse(
            {"signups": platform.signups(store), "invite": invite}, headers=NO_STORE
        )

    async def o_signup_secret(r: Request, who: Principal) -> Response:
        secret = platform.rotate_signup_secret(store, who, ip=ip_of(r))
        return JSONResponse({"secret": secret, "header": "X-AGN-Signup-Secret"}, headers=NO_STORE)

    async def o_signup_test(r: Request, who: Principal) -> Response:
        """Create a distinctive test sign-up so the owner can verify the queue end-to-end (F-03)."""
        email = f"test+{secrets.token_hex(4)}@example.test"
        made = platform.signup(
            store,
            seed,
            company="Test — delete me",
            name="Test Sign-up",
            email=email,
            phone="",
            ip=ip_of(r),
        )
        company_id = made[0] if made else None
        refused_count, refused_last_at = platform.signup_refused_stats(store)
        return JSONResponse(
            {
                "ok": True,
                "company_id": company_id,
                "signups": platform.signups(store),
                "refused_count": refused_count,
                "refused_last_at": refused_last_at,
            },
            status_code=HTTPStatus.CREATED,
            headers=NO_STORE,
        )

    async def hook_fields(r: Request) -> dict[str, str]:
        declared = r.headers.get("content-length")
        if declared is not None and (not declared.isdigit() or int(declared) > MAX_HOOK_BODY):
            raise CloudError("too_large", "request too large")
        raw = b""
        async for chunk in r.stream():
            raw += chunk
            if len(raw) > MAX_HOOK_BODY:
                raise CloudError("too_large", "request too large")
        kind = r.headers.get("content-type", "")
        if kind.startswith("application/json"):
            try:
                data = json.loads(raw or b"{}")
            except json.JSONDecodeError:
                raise CloudError("invalid", "send a JSON object") from None
            if not isinstance(data, dict):
                raise CloudError("invalid", "send a JSON object")
            return {str(k).lower(): str(v) for k, v in data.items() if isinstance(v, str | int)}
        if kind.startswith("application/x-www-form-urlencoded"):
            parsed = parse_qs(raw.decode("utf-8", "replace"), max_num_fields=30)
            return {k.lower(): v[0] for k, v in parsed.items() if v}
        raise CloudError("invalid", "send JSON or a form")

    @handle
    async def signup_hook(r: Request) -> Response:
        """Zoho Forms → webhook (POST, a custom header with the shared secret). Answers 200 for a
        duplicate address too, so Zoho does not mark the entry failed; nothing new is created."""
        # The secret first: requests without it must not use up the budget real sign-ups need
        # (security review L); wrong secrets are limited per client on their own.
        if bad_secret_limit(ip_key(r)):
            raise CloudError("rate_limited", "too many tries; wait")
        if not platform.signup_secret_ok(store, r.headers.get(SIGNUP_HEADER)):
            bad_secret_record(ip_key(r))
            platform.record_signup_refused(store)
            return JSONResponse(
                {"error": "wrong secret", "code": "signed_out"}, status_code=HTTPStatus.UNAUTHORIZED
            )
        if not signup_limit(ip_key(r)):
            raise CloudError("rate_limited", "too many sign-ups; wait")
        fields = await hook_fields(r)
        made = platform.signup(
            store,
            seed,
            company=fields.get("company", ""),
            name=fields.get("name", ""),
            email=fields.get("email", ""),
            phone=fields.get("phone", ""),
            ip=ip_of(r),
        )
        if made is None:
            return JSONResponse({"ok": True, "created": False})
        company_id, user_id = made
        # Not sent (no mailbox, or the send failed): the queue offers "Send invite" (D-147).
        await invite_first_admin(
            company_id, user_id, fields.get("email", "").strip().lower(), fields.get("name", "")
        )
        return JSONResponse({"ok": True, "created": True}, status_code=HTTPStatus.CREATED)

    # --- Overview attention queue (F-07 / R-02) --------------------------------------------------
    async def o_attention(_r: Request, _who: Principal) -> Response:
        items: list[dict[str, Any]] = []
        speed = store.owner_speed_stats()
        stats = store.owner_stats()
        if platform.signup_secret_set(store) is None:
            items.append(
                {
                    "id": "signup_webhook_missing",
                    "severity": "red",
                    "title": "Sign-ups are being refused",
                    "detail": (
                        "No webhook secret is set yet; Zoho Forms sign-ups are rejected until you "
                        "create one."
                    ),
                    "view": "signups",
                    "href": "#v-signups",
                    "cta_label": "Create webhook secret",
                }
            )
        p95 = speed["p95_ms"]
        if p95 is not None and p95 > platform.R1_P95_MS:
            items.append(
                {
                    "id": "speed_over_limit",
                    "severity": "red" if p95 > 2500 else "amber",
                    "title": f"Speed (p95) is {p95:,} ms vs 1,500 ms limit",
                    "detail": (
                        f"30-day p95 across {speed['calls_count']} "
                        f"{'call' if speed['calls_count'] == 1 else 'calls'} exceeds the R1 target."
                    ),
                    "view": "routing",
                    "href": "#v-routing",
                    "cta_label": "Check model routing",
                }
            )
        prov = providers_out()
        key_set_by_id = {p["id"]: bool(p["key_set"]) for p in prov["providers"]}
        missing_key_stages = [
            st["label"]
            for st in prov["stages"]
            if (st["live"] or st["id"] == "stt")
            and st["provider_id"]
            and not key_set_by_id.get(st["provider_id"], False)
        ]
        if missing_key_stages:
            items.append(
                {
                    "id": "live_stage_no_key",
                    "severity": "red",
                    "title": "Live stage missing an AGN provider key",
                    "detail": f"No platform key saved for: {', '.join(missing_key_stages)}.",
                    "view": "providers",
                    "href": "#v-providers",
                    "cta_label": "Add provider keys",
                }
            )
        rjob = routing_job.state(store)
        if rjob["monthly_cap_usd"] is None:
            items.append(
                {
                    "id": "routing_job_off",
                    "severity": "amber",
                    "title": "Weekly R1 benchmarking is off",
                    "detail": (
                        "Set a monthly cap so candidate models are benchmarked against the "
                        "1,500 ms R1 limit."
                    ),
                    "view": "routingjob",
                    "href": "#v-routingjob",
                    "cta_label": "Enable routing job",
                }
            )
        spend_rows = metering.overview()
        uncapped = [c["name"] for c in spend_rows if c["cap_usd"] is None]
        if uncapped:
            items.append(
                {
                    "id": "spend_cap_missing",
                    "severity": "amber",
                    "title": (
                        f"{len(uncapped)} {'company' if len(uncapped) == 1 else 'companies'}"
                        " without a monthly spend cap"
                    ),
                    "detail": f"No guardrail set for: {', '.join(uncapped[:4])}.",
                    "view": "spend",
                    "href": "#v-spend",
                    "cta_label": "Set spend caps",
                }
            )
        alerted = [c for c in spend_rows if c["status"] in ("alert", "capped")]
        if alerted:
            capped = any(c["status"] == "capped" for c in alerted)
            items.append(
                {
                    "id": "spend_cap_alert",
                    "severity": "red" if capped else "amber",
                    "title": "Monthly spend cap reached" if capped else "Spend cap over 80%",
                    "detail": ", ".join(
                        f"{c['name']} (${c['spend_usd']:.2f} / ${c['cap_usd']:.2f})"
                        for c in alerted[:4]
                    ),
                    "view": "spend",
                    "href": "#v-spend",
                    "cta_label": "Review spend",
                }
            )
        new_bugs = store.bug_reports("new")
        if new_bugs:
            items.append(
                {
                    "id": "bug_reports_new",
                    "severity": "amber",
                    "title": (
                        f"{len(new_bugs)} bug "
                        f"{'report' if len(new_bugs) == 1 else 'reports'} awaiting triage"
                    ),
                    "detail": "Review incoming reports before submitting them to GitHub.",
                    "view": "bugs",
                    "href": "#v-bugs",
                    "cta_label": "Review bug reports",
                }
            )
        esc = int(stats["month"]["escalations"])
        if esc > 0:
            items.append(
                {
                    "id": "unanswered_questions",
                    "severity": "amber",
                    "title": (
                        f"{esc} unanswered {'question' if esc == 1 else 'questions'} this month"
                    ),
                    "detail": "Agents hit questions outside their playbook this month.",
                    "view": "companies",
                    "href": "#v-companies",
                    "cta_label": "View companies",
                }
            )
        return JSONResponse(
            {"computed_at": speed["computed_at"], "items": items},
            headers=NO_STORE,
        )

    async def _host_ok(_r: Request, _who: Principal) -> Response:
        return Response(status_code=200)

    host_probe = owner_route(_host_ok)

    async def owner_collapsible_js(request: Request) -> Response:
        probe = await host_probe(request)
        if probe.status_code == HTTPStatus.NOT_FOUND:
            return PlainTextResponse("not found\n", status_code=404)
        return FileResponse(
            Path(__file__).parent / "collapsible.js",
            media_type="text/javascript",
            headers={"Content-Security-Policy": OWNER_STATIC_CSP, "Cache-Control": "no-store"},
        )

    def o(path: str, fn: Inner, method: str = "GET") -> Route:
        return Route(
            f"/api/owner/{path}", owner_route(fn, mutating=method != "GET"), methods=[method]
        )

    api = "/api/v1"
    return [
        Route("/owner/collapsible.js", owner_collapsible_js, methods=["GET"]),
        o("registry", o_registry),
        o("attention", o_attention),
        o("providers", o_providers),
        o("providers/{pid}/models/{mid:path}", o_provider_model_patch, "PATCH"),
        o("keys/{env}", o_key_put, "PUT"),
        o("keys/{env}", o_key_delete, "DELETE"),
        o("keys/{env}/test", o_key_test, "POST"),
        o("setup/{id}/test", o_setup_test, "POST"),
        o("keys/{env}/rotate", o_key_rotate, "POST"),
        o("routing-job", o_routing_job),
        o("routing-job", o_routing_job_put, "PUT"),
        o("spend", o_spend),
        o("companies/{id}/spend-cap", o_spend_cap, "PUT"),
        o("routes/{stage}", o_route_put, "PUT"),
        o("routes/{stage}", o_route_delete, "DELETE"),
        o("routes/{stage}/rollback", o_route_rollback, "POST"),
        o("routes/{stage}/test", o_route_test, "POST"),
        o("companies/{id}/routes", o_company_routes),
        o("companies/{id}/routes", o_company_routes_put, "PUT"),
        o("companies/{id}/routes/{stage}", o_company_route_put, "PUT"),
        o("companies/{id}/routes/{stage}", o_company_route_delete, "DELETE"),
        o("companies/{id}/providers", o_company_providers),
        o("companies/{id}/providers", o_company_provider_post, "POST"),
        o("companies/{id}/providers/{pid}", o_company_provider_patch, "PATCH"),
        o("companies/{id}/providers/{pid}", o_company_provider_delete, "DELETE"),
        o("companies/{id}/providers/{pid}/models", o_company_provider_model_post, "POST"),
        o(
            "companies/{id}/providers/{pid}/models/{mid:path}",
            o_company_provider_model_patch,
            "PATCH",
        ),
        o(
            "companies/{id}/providers/{pid}/models/{mid:path}",
            o_company_provider_model_delete,
            "DELETE",
        ),
        o("companies/{id}/providers/{pid}/test", o_company_provider_test, "POST"),
        o("health", o_health),
        o("health/{id}/demote", o_demote, "POST"),
        o("health/{id}/demote", o_restore, "DELETE"),
        o("prompts", o_prompts),
        o("prompts", o_prompt_post, "POST"),
        o("prompts/preview", o_prompt_preview),
        o("prompts/preview", o_prompt_preview_post, "POST"),
        o("prompts/{id}/test", o_prompt_test, "POST"),
        o("prompts/{id}/publish", o_prompt_publish, "POST"),
        o("prompts/{id}/unpublish", o_prompt_unpublish, "POST"),
        o("companies/{id}/prompts/addendum", o_company_prompt_addendum_put, "PUT"),
        o("companies/{id}/prompts/addendum", o_company_prompt_addendum_delete, "DELETE"),
        o("engine-defaults", o_engine_defaults),
        o("engine-defaults", o_engine_defaults_patch, "PATCH"),
        o("engine-defaults/{key:path}", o_engine_defaults_delete, "DELETE"),
        o("companies/{id}/engine-config", o_company_engine_get),
        o("companies/{id}/engine-config", o_company_engine_patch, "PATCH"),
        o("companies/{id}/engine-config/{key:path}", o_company_engine_delete, "DELETE"),
        o("byo", o_byo_list),
        o("companies/{id}/byo", o_byo, "PUT"),
        o("zoho/clients", o_zoho),
        o("zoho/clients/{dc}", o_zoho_dc_put, "PUT"),
        o("zoho/clients/{dc}", o_zoho_dc_delete, "DELETE"),
        o("companies/{id}/zoho-client", o_zoho_override_put, "PUT"),
        o("companies/{id}/zoho-client", o_zoho_override_delete, "DELETE"),
        o("signups", o_signups),
        o("signups/secret", o_signup_secret, "POST"),
        o("signups/test", o_signup_test, "POST"),
        o("signups/{id}/approve", o_signup_approve, "POST"),
        Route(f"{api}/provider-health", failures_post, methods=["POST"]),
        Route(f"{api}/company/prompts", c_prompts),
        Route(f"{api}/company/prompts", c_prompt_post, methods=["POST"]),
        Route(f"{api}/company/prompts/{{id}}/test", c_prompt_test, methods=["POST"]),
        Route(f"{api}/company/prompts/{{id}}/publish", c_prompt_publish, methods=["POST"]),
        Route(f"{api}/company/prompts/{{id}}/unpublish", c_prompt_unpublish, methods=["POST"]),
        Route("/hooks/zoho-forms/signup", signup_hook, methods=["POST"]),
        # ZC-04: the Zoho source reads through cloud/zoho/routes.py `zoho_call` (app.py passes it).
        *bootstrap_routes.make_routes(
            bootstrap=bootstrap, app_route=app_route, body=body, ip_of=ip_of, zoho_call=zoho_call
        ),
    ]
