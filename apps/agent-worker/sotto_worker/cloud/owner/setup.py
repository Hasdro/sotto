"""Owner console Setup Guide backend (L2, D-146): the live status of each owner step, and what
its Test it checked."""

from __future__ import annotations

from typing import Any

from sotto_worker.cloud.bundle import Seed
from sotto_worker.cloud.obs import store as obs_store
from sotto_worker.cloud.owner import platform
from sotto_worker.cloud.store import CloudStore, Principal

# The stages the Providers card covers: exactly the ones its recommended default names.
PROVIDER_STAGES = ("suggest", "suggest_backup", "stt", "stt_backup")
# Key states that count as ready: the last vendor test passed, or the vendor has no test.
READY = ("works", "no_test")
STEP_IDS = ("providers", "call_logs", "local_models", "companies")
# What Test it does on the cards that have nothing outside AGN to call.
READ_AGAIN = {
    "call_logs": "Read the saved repo setting again. GitHub was not called.",
    "local_models": "Read every company's local-model switches and cloud backup again.",
    "companies": "Counted the companies by plan state again.",
}


def owner_setup_steps(
    store: CloudStore, seed: Seed, owner: Principal | None = None
) -> list[dict[str, Any]]:
    """Owner setup steps: live status, what it does, default, and a Fix it href if it can fail."""
    if owner is not None:
        obs_store._require_owner(owner)
    logs_cfg = obs_store.get_logs_repo(store)
    company_states = _company_states(store)
    company_count = sum(company_states.values())
    local_ok, local_status, local_detail = _local_models(store)

    return [
        _providers_step(provider_stages(store, seed)),
        {
            "id": "call_logs",
            "title": "Private call-logs GitHub repo",
            "what_it_does": (
                "Receives automatic redacted call diagnostics when enabled per company or user."
            ),
            "recommended_default": (
                "Dedicated private repo (e.g. Hasdro/sales-shield-logs), off by default"
            ),
            "ok": logs_cfg is not None,
            "status": f"Logs repo: {logs_cfg[0]} ✓" if logs_cfg else "Logs repo: not set up",
            "fix_href": "/owner/logs.html",
        },
        {
            "id": "local_models",
            "title": "Local / offline model policy",
            "what_it_does": (
                "Controls which companies or users may connect local text or voice servers."
            ),
            "recommended_default": "Off by default; Allow cloud backup on",
            "ok": local_ok,
            "status": local_status,
            "detail": local_detail,
            "fix_href": "/owner/local-models.html",
        },
        {
            "id": "companies",
            "title": "Companies & seats",
            "what_it_does": "Creates tenant organisations, plans, and initial admin invites.",
            "recommended_default": "14-day trial with seat & minute limits",
            "ok": company_count > 0,
            "status": (
                f"Companies: {_states_text(company_states)} ✓"
                if company_count > 0
                else "Companies: none yet"
            ),
            "fix_href": "/owner#v-companies",
        },
    ]


def step(store: CloudStore, seed: Seed, step_id: str) -> dict[str, Any] | None:
    return next((s for s in owner_setup_steps(store, seed) if s["id"] == step_id), None)


# --- Providers ----------------------------------------------------------------------------------
def provider_stages(store: CloudStore, seed: Seed) -> list[dict[str, Any]]:
    """Each stage the Providers card covers: the vendor its platform route uses and the state
    of AGN's key for it. Reads only what the Providers view stores (no vendor call)."""
    routes = platform.platform_routes(store)
    keys = {
        str(r["key_env"]): r
        for r in store._q("SELECT key_env, tested_at, test_ok FROM platform_keys")
    }
    out = []
    for stage in PROVIDER_STAGES:
        default = seed.routing.stages.get(stage)
        chosen = routes.get(stage)
        pid = (
            chosen[0]
            if chosen
            else (platform.vendor_of(seed.catalog, default) if default else None)
        )
        provider = seed.catalog.providers.get(pid) if pid else None
        env = provider.key_env if provider is not None else ""
        row = keys.get(env) if env else None
        if row is None:
            state = "missing"
        elif provider is not None and not platform.key_has_test(provider):
            state = "no_test"
        elif row["tested_at"] is None:
            state = "untested"
        else:
            state = "works" if row["test_ok"] else "failed"
        out.append(
            {
                "stage": stage,
                "label": seed.catalog.stages[stage].label,
                "vendor": provider.name if provider is not None else (pid or "no vendor"),
                "key_env": env,
                "state": state,
            }
        )
    return out


_KEY_WORDS = {
    "missing": "no {vendor} key",
    "untested": "{vendor} key saved, not tested yet",
    "failed": "{vendor} key failed its last test",
    "works": "{vendor} key works",
    "no_test": "{vendor} key saved (this vendor has no test)",
}


def _providers_step(stages: list[dict[str, Any]]) -> dict[str, Any]:
    ready = sum(1 for s in stages if s["state"] in READY)
    if ready == len(stages):
        status = "Providers: main + backup LLM and STT ready ✓"
    elif all(s["state"] == "missing" for s in stages):
        status = "Providers: not set up"
    else:
        status = f"Providers: {ready} of {len(stages)} stages ready"
    return {
        "id": "providers",
        "title": "AI & speech provider keys",
        "what_it_does": "Configures shared platform LLM and STT vendors used across companies.",
        "recommended_default": "Main + backup LLM and STT, each with a working AGN key",
        "ok": ready == len(stages),
        "status": status,
        "detail": [
            f"{s['label']}: {_KEY_WORDS[s['state']].format(vendor=s['vendor'])}" for s in stages
        ],
        "fix_href": "/owner#v-providers",
    }


def providers_test_summary(tested: list[str], no_test: list[str], missing: list[str]) -> str:
    """What Test it did on the Providers card, in plain words: the vendors it called, the
    vendors that have no test, and the stages with no key to test."""
    if not tested and not no_test:
        return "No key is saved for these stages, so no vendor was called."
    if len(tested) == 1:
        parts = [f"Tested 1 saved key with its vendor: {tested[0]}."]
    elif tested:
        parts = [f"Tested {len(tested)} saved keys with their vendors: {', '.join(tested)}."]
    else:
        parts = ["No vendor was called."]
    if len(no_test) == 1:
        parts.append(f"{no_test[0]} has no test, so its key was not checked.")
    elif no_test:
        parts.append(f"{', '.join(no_test)} have no test, so their keys were not checked.")
    if missing:
        parts.append(f"No key to test for {', '.join(missing)}.")
    return " ".join(parts)


# --- Local models -------------------------------------------------------------------------------
def _local_models(store: CloudStore) -> tuple[bool, str, list[str]]:
    """Local models are on for a company when its policy or one of its users' overrides turns
    them on. With cloud backup off there, a local server that fails mid-call has no fallback,
    against the recommended default, so the card needs attention."""
    policies = {
        str(r["company_id"]): r
        for r in store._q(
            "SELECT company_id, text_enabled, voice_enabled, allow_cloud_backup"
            " FROM local_model_company_policy"
        )
    }
    user_on = {
        str(r["company_id"])
        for r in store._q(
            "SELECT DISTINCT company_id FROM obs_user_overrides"
            " WHERE feature_id IN ('local_models_text', 'local_models_voice') AND enabled = 1"
        )
    }
    on: list[str] = []
    no_backup: list[str] = []
    for c in store._q("SELECT id, name FROM companies ORDER BY name"):
        cid = str(c["id"])
        pol = policies.get(cid)
        policy_on = pol is not None and bool(pol["text_enabled"] or pol["voice_enabled"])
        if not (policy_on or cid in user_on):
            continue
        on.append(str(c["name"]))
        if pol is not None and not pol["allow_cloud_backup"]:
            no_backup.append(str(c["name"]))
    if no_backup:
        n = len(no_backup)
        return (
            False,
            f"Local models: cloud backup off for {n} {_companies(n)}",
            [f"{name}: local models on, cloud backup off" for name in no_backup],
        )
    if on:
        n = len(on)
        return True, f"Local models: on for {n} {_companies(n)}, cloud backup on ✓", []
    return True, "Local models: off for every company ✓", []


def _companies(n: int) -> str:
    return "company" if n == 1 else "companies"


# --- Companies ----------------------------------------------------------------------------------
_STATE_WORDS = (
    ("trial", "Trial"),
    ("active", "Active"),
    ("expired", "Expired"),
    ("suspended", "Suspended"),
)


def _company_states(store: CloudStore) -> dict[str, int]:
    """Companies per plan state (the same words as the Companies view)."""
    counts: dict[str, int] = {}
    for c in store.owner_companies():
        counts[str(c["status"])] = counts.get(str(c["status"]), 0) + 1
    return counts


def _states_text(counts: dict[str, int]) -> str:
    return ", ".join(f"{counts[k]} {word}" for k, word in _STATE_WORDS if counts.get(k))
