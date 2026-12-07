"""Owner console Setup Guide backend (L2): live status and Test it checks for owner steps."""

from __future__ import annotations

from typing import Any

from sotto_worker.cloud.obs import store as obs_store
from sotto_worker.cloud.store import CloudStore, Principal


def owner_setup_steps(store: CloudStore, owner: Principal | None = None) -> list[dict[str, Any]]:
    """Owner setup steps: live status, what it does, default, and a Fix it href if it can fail."""
    if owner is not None:
        obs_store._require_owner(owner)
    logs_cfg = obs_store.get_logs_repo(store)
    company_states = _company_states(store)
    company_count = sum(company_states.values())
    provider_keys = (
        int(store._q("SELECT COUNT(*) AS c FROM platform_keys")[0]["c"])
        if _has_table(store, "platform_keys")
        else 0
    )

    return [
        {
            "id": "providers",
            "title": "AI & speech provider keys",
            "what_it_does": "Configures shared platform LLM and STT vendors used across companies.",
            "recommended_default": "Primary + backup LLM and STT connected",
            "ok": provider_keys > 0,
            "status": (
                f"Providers: {provider_keys} {'key' if provider_keys == 1 else 'keys'} configured ✓"
                if provider_keys > 0
                else "Providers: not set up"
            ),
            "fix_href": "/owner#v-providers",
        },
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
            "ok": True,
            "status": "Local models: policy ready ✓",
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


def _has_table(store: CloudStore, name: str) -> bool:
    rows = store._q("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,))
    return bool(rows)
