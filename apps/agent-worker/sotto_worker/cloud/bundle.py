"""The call bundle (D-022): everything a client app needs to run calls on its own device — company
profile and settings, the stage routes (seed + the admin's choices), the prompts, the company's
own playbook; no provider keys since the LLM proxy (SEC-01): `keys` is empty. Real accounts never
get the demo company's sample playbook or scripted calls (D-024); only the demo fixture asks
for them.

Built from the same seed files the Python worker uses, so both engines share one source."""

from __future__ import annotations

import dataclasses
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import yaml

from sotto_worker.company import (
    CLIENT_STAGES as CLIENT_STAGES,
)
from sotto_worker.company import (
    CompanyProfile,
    base_stage_params,
    default_engine_config,
    empty_dna,
    format_company_dna,
    load_holding_lines,
    normalize_dna,
)
from sotto_worker.playbook import PlaybookIndex
from sotto_worker.router import RoutingConfig
from sotto_worker.runtime import SEED
from sotto_worker.scenarios import Scenario, load_all
from sotto_worker.server.catalog import Catalog, apply_overrides

BUNDLE_VERSION = 1


@dataclass(frozen=True)
class Seed:
    routing: RoutingConfig
    catalog: Catalog
    company: CompanyProfile
    demo_company: CompanyProfile
    prompts: dict[str, dict[str, Any]]
    playbook: list[dict[str, Any]]
    scenarios: list[dict[str, Any]]
    # Example answers every new company starts with (seed/company/examples.yaml).
    examples: list[dict[str, Any]] = field(default_factory=list)
    # The neutral practice script every account can run (seed/practice, D-073).
    practice: dict[str, Any] | None = None
    # D-166: rotating holding lines from seed/cards/holding_lines.yaml.
    holding_lines: dict[str, tuple[str, ...]] = field(default_factory=dict)

    @classmethod
    def load(cls, root: Path = SEED) -> Seed:
        prompts: dict[str, dict[str, Any]] = {}
        for path in sorted((root / "prompts").glob("*.md")):
            if path.name == "README.md":
                continue
            _, front, body = path.read_text(encoding="utf-8").split("---\n", 2)
            meta = yaml.safe_load(front)
            prompts[str(meta["key"])] = {
                "key": meta["key"],
                "version": int(meta["version"]),
                "stage": meta["stage"],
                "variables": list(meta["variables"]),
                "body": body.strip() + "\n",
            }
        index = PlaybookIndex.from_directory(root / "demo" / "playbook")
        playbook = [
            {
                "id": e.id,
                "kind": e.kind,
                "question": e.question,
                "short_answer": e.short_answer,
                "details": e.details,
                "follow_up": e.follow_up,
                "tags": list(e.tags),
                "sample": True,
            }
            for e in index.entries
        ]
        scenarios = [_scenario(s) for s in load_all(root / "demo" / "calls")]
        practice_file = root / "practice" / "practice.json"
        practice = _scenario(Scenario.load(practice_file)) if practice_file.exists() else None
        return cls(
            routing=RoutingConfig.load(root / "models" / "default.yaml"),
            catalog=Catalog.load(root / "models" / "providers.yaml"),
            company=CompanyProfile.load(root / "company" / "default.yaml"),
            demo_company=CompanyProfile.load(root / "demo" / "company.yaml"),
            prompts=prompts,
            playbook=playbook,
            scenarios=scenarios,
            examples=list(yaml.safe_load((root / "company" / "examples.yaml").read_text()) or []),
            practice=practice,
            holding_lines=load_holding_lines(root),
        )


def _scenario(s: Scenario) -> dict[str, Any]:
    """A scripted call as the app plays it (the replay's `expect` stays on the server)."""
    return {
        "id": s.id,
        "title": s.title,
        "lines": [
            {
                "speaker": ln.speaker,
                "text": ln.text,
                "gap_ms": ln.gap_ms,
                "duration_ms": ln.duration_ms,
            }
            for ln in s.lines
        ],
    }


def build_bundle(
    seed: Seed,
    *,
    company_name: str,
    settings: dict[str, Any],
    routes: dict[str, tuple[str, str]],
    own_playbook: list[dict[str, Any]],
    keys: dict[str, str] | None,
    samples: bool = False,
    prompts: dict[str, dict[str, Any]] | None = None,
    demoted: dict[str, int] | None = None,
    local_model: dict[str, Any] | None = None,
    dna: Mapping[str, Any] | None = None,
    engine_config: Mapping[str, Any] | None = None,
    company_addendum: Mapping[str, str] | None = None,
    llm_proxy: bool = False,
    verticals: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """`routes` are the effective choices (AGN's platform routes, plus the company's own under
    BYO). `prompts`: the effective prompt versions (DD-2); `demoted`: vendors demoted for
    everyone {vendor: until ms} (ZC-06), which the app's router skips to the backup while they
    last. Round 2 (D-079): the bundle no longer names the provider catalogue or any model —
    `overrides` is always empty and `providers` carries no model list, so the client cannot show
    which models are used. The stages still carry the provider+model the call needs (D-038)."""
    from sotto_worker.cloud.owner.platform import vendor_of

    routing = apply_overrides(seed.routing, seed.catalog, routes)
    profile = seed.demo_company if samples else seed.company
    card_language = settings.get("card_language", "en")

    resolved_engine = (
        {
            "verdicts": dict(engine_config.get("verdicts") or {}),
            "context_sources": dict(engine_config.get("context_sources") or {}),
            "timing": dict(engine_config.get("timing") or {}),
            "stage_params": {
                k: dict(v) for k, v in (engine_config.get("stage_params") or {}).items()
            },
            "prompt_mode": dict(engine_config.get("prompt_mode") or {}),
        }
        if engine_config is not None
        else default_engine_config()
    )
    stage_overrides: dict[str, dict[str, Any]] = resolved_engine["stage_params"]
    if engine_config is None:
        stage_overrides.update(base_stage_params(routing))

    stages: dict[str, dict[str, Any]] = {}
    for name, route in routing.stages.items():
        if name not in CLIENT_STAGES:
            continue
        entry = {k: v for k, v in dataclasses.asdict(route).items() if v not in (None, {})}
        override = stage_overrides.get(name) or {}
        if override.get("first_token_ms") is not None:
            entry["first_token_ms"] = int(override["first_token_ms"])
        merged_settings = dict(entry.get("settings") or {})
        for k in ("temperature", "max_tokens", "reasoning_effort"):
            if override.get(k) is not None:
                merged_settings[k] = override[k]
        if merged_settings:
            entry["settings"] = merged_settings
        vendor = vendor_of(seed.catalog, route)
        if vendor is not None:
            entry["vendor"] = vendor
            if demoted and vendor in demoted:
                entry["demoted_until"] = demoted[vendor]
        stages[name] = entry
    backup_off: list[str] = []
    if settings.get("backup_allowed") is False:
        backup_off = ["suggest_backup", "stt_backup"]
    providers = {
        pid: {
            "name": p.name,
            "kind": p.kind,
            "key_env": p.key_env,
            "key_page": p.key_page,
            "free": p.free,
            "steps": p.steps,
            "base_url": p.route.get("base_url") or p.test_url,
            "client": p.client,
        }
        for pid, p in seed.catalog.providers.items()
    }
    own = [
        {
            "id": e["id"],
            "kind": str(e.get("kind") or "faq"),
            "question": e["question"],
            "short_answer": e["answer"],
            "details": str(e.get("details") or ""),
            "follow_up": str(e.get("follow_up") or ""),
            "tags": e["tags"],
            "sample": False,
        }
        for e in own_playbook
    ]

    legacy_setting_ctx = str(settings.get("context") or "").strip()
    if dna is None:
        dna_fields = empty_dna()
        if legacy_setting_ctx:
            dna_fields["differentiators_proof"] = legacy_setting_ctx
            dna_fields["legacy_migrated_context"] = legacy_setting_ctx
    else:
        dna_fields = normalize_dna(dna)

    formatted_dna = format_company_dna(dna_fields)
    structured_non_legacy = any(
        dna_fields[k]
        for k in (
            "product_offer",
            "target_buyer_icp",
            "pricing_terms_bounds",
            "never_promise_rules",
        )
    ) or (
        bool(dna_fields["differentiators_proof"])
        and dna_fields["differentiators_proof"] != dna_fields["legacy_migrated_context"]
    )
    if dna is None:
        transitional_context = legacy_setting_ctx
    elif not structured_non_legacy and dna_fields["legacy_migrated_context"]:
        transitional_context = dna_fields["legacy_migrated_context"]
    else:
        transitional_context = formatted_dna

    return {
        "v": BUNDLE_VERSION,
        "company": {
            "name": company_name,
            # The company's own tone and goal (Company defaults, ZC-11c), else the seed's.
            "tone": settings.get("tone") or profile.tone,
            "call_goal": settings.get("call_goal")
            or dna_fields["default_call_goal"]
            or profile.call_goal,
            "holding_line": profile.holding_line,
            "holding_lines": {
                k: list(v) for k, v in (seed.holding_lines or load_holding_lines()).items()
            },
            "card_release": (
                settings.get("card_release")
                if settings.get("card_release") in ("got_it", "timeout")
                else "got_it"
            ),
            "card_release_seconds": (
                int(settings["card_release_seconds"])
                if settings.get("card_release_seconds") is not None
                else 30
            ),
            "escalation_label": profile.escalation_label,
            "card_language": card_language if card_language in ("en", "ar") else "auto",
            "ai_answers_allowed": settings.get("ai_answers_allowed", profile.ai_answers_allowed),
            # D-062: a platform default from the seed, not a company setting.
            "agent_context": profile.agent_context,
            "backup_disabled": backup_off,
            "dna": formatted_dna,
            "dna_fields": dna_fields,
            # Transitional alias until Wave 1/2 updates all prompt consumers to company.dna (D-138).
            "context": transitional_context,
        },
        "stages": stages,
        # D-079: always empty — the client no longer shows model configuration.
        "overrides": [],
        "providers": providers,
        "stage_slots": {
            s.id: {"kind": s.kind, "label": s.label} for s in seed.catalog.stages.values()
        },
        "prompts": seed.prompts if prompts is None else prompts,
        "engine_config": resolved_engine,
        "company_addendum": dict(company_addendum) if company_addendum else {},
        "playbook": own + (seed.playbook if samples else []),
        # D-158: the company's active selling verticals; a fresh company has none.
        "verticals": list(verticals or []),
        "scenarios": seed.scenarios if samples else [],
        "practice": seed.practice,
        "keys": keys,
        **({"llm_proxy": True} if llm_proxy else {}),
        **({"local_model": local_model} if local_model is not None else {}),
    }
