"""Slice 1 tests: non-destructive DNA migration, playbook enrichment, engine_config
inheritance, CLIENT_STAGES, needed_keys, ai_knowledge withholding, and structured audit diffs."""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest
from starlette.testclient import TestClient

from sotto_worker.cloud.app import CloudConfig, create_cloud_app
from sotto_worker.cloud.bundle import CLIENT_STAGES, Seed, build_bundle
from sotto_worker.cloud.owner import platform
from sotto_worker.cloud.store import (
    RETIRED_SETTINGS,
    CloudError,
    CloudStore,
    Principal,
)
from sotto_worker.server.vault import Vault
from tests.cloud.byo import allow_byo, own_key
from tests.cloud.conftest import SignUp, fake_minter

SECRET = "0" * 32
OWNER = Principal(
    user_id="owner-1",
    company_id=None,
    role="owner",
    device_id=None,
    email="owner@sotto.test",
    name="Owner",
)


def _legacy_db(path: Path) -> None:
    """Create a pre-Slice-1 SQLite DB with legacy context, call_goal, and prompt override."""
    db = sqlite3.connect(path)
    db.executescript(
        """
        CREATE TABLE companies (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, plan TEXT NOT NULL,
          suspended INTEGER NOT NULL DEFAULT 0, trial_ends_at INTEGER, paid_until INTEGER,
          seats INTEGER NOT NULL, minutes_month INTEGER NOT NULL, notes TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
        );
        CREATE TABLE users (
          id TEXT PRIMARY KEY, company_id TEXT, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
          name TEXT NOT NULL, pw_hash TEXT NOT NULL, role TEXT NOT NULL,
          active INTEGER NOT NULL DEFAULT 1, must_change_pw INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL, last_seen_at INTEGER
        );
        CREATE TABLE company_settings (
          company_id TEXT NOT NULL, key TEXT NOT NULL, value_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL, PRIMARY KEY (company_id, key)
        );
        CREATE TABLE company_defaults (
          company_id TEXT NOT NULL, key TEXT NOT NULL, value_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL, updated_by TEXT, PRIMARY KEY (company_id, key)
        );
        CREATE TABLE playbook (
          id TEXT PRIMARY KEY, company_id TEXT NOT NULL, question TEXT NOT NULL,
          answer TEXT NOT NULL, tags_json TEXT NOT NULL DEFAULT '[]', updated_at INTEGER NOT NULL
        );
        CREATE TABLE audit (
          id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, company_id TEXT,
          actor_id TEXT, action TEXT NOT NULL, detail TEXT NOT NULL, ip TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE prompt_versions (
          id TEXT PRIMARY KEY, key TEXT NOT NULL, scope TEXT NOT NULL,
          scope_id TEXT NOT NULL DEFAULT '', company_id TEXT,
          version INTEGER NOT NULL, body TEXT NOT NULL, variables TEXT NOT NULL,
          note TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, created_at INTEGER NOT NULL,
          created_by TEXT, published_at INTEGER, test_json TEXT,
          UNIQUE (key, scope, scope_id, company_id, version)
        );
        INSERT INTO companies(id, name, plan, seats, minutes_month, created_at, updated_at)
        VALUES ('co-legacy', 'Legacy Corp', 'trial', 5, 500, 1000, 1000),
               ('co-empty', 'Empty Corp', 'trial', 5, 500, 1000, 1000);
        INSERT INTO users(id, company_id, email, name, pw_hash, role, created_at)
        VALUES ('u-owner', NULL, 'owner@sotto.test', 'Owner', 'hash', 'owner', 1000);
        INSERT INTO company_settings(company_id, key, value_json, updated_at)
        VALUES ('co-legacy', 'context', '"We install Tier-1 solar panels in Dubai."', 1000),
               ('co-empty', 'context', '"   "', 1000);
        INSERT INTO company_defaults(company_id, key, value_json, updated_at)
        VALUES ('co-legacy', 'call_goal', '"Book an on-site roof survey."', 1000);
        INSERT INTO playbook(id, company_id, question, answer, tags_json, updated_at)
        VALUES ('pb-1', 'co-legacy', 'Warranty?', '25-year panel warranty.', '["warranty"]', 1000);
        INSERT INTO prompt_versions(
          id, key, scope, scope_id, company_id, version, body, variables, status,
          created_at, created_by, published_at
        )
        VALUES (
          'pv-1', 'suggest', 'company', 'co-legacy', 'co-legacy', 2,
          'Custom legacy prompt for {{company.name}}.', '["company.name"]',
          'published', 1000, 'u-owner', 1000
        );
        """
    )
    db.close()


def test_migrate_legacy_context_preserves_data_and_is_idempotent(
    tmp_path: Path, seed: Seed
) -> None:
    path = tmp_path / "legacy.db"
    _legacy_db(path)

    store = CloudStore(path, Vault(SECRET))
    try:
        assert "context" in RETIRED_SETTINGS

        dna = store.dna("co-legacy")
        assert dna["legacy_migrated_context"] == "We install Tier-1 solar panels in Dubai."
        assert dna["differentiators_proof"] == "We install Tier-1 solar panels in Dubai."
        assert dna["default_call_goal"] == "Book an on-site roof survey."

        # Empty/whitespace legacy context creates no spurious DNA row.
        assert store._q("SELECT 1 FROM company_dna WHERE company_id = ?", ("co-empty",)) == []

        # Legacy company_settings row is preserved (no silent delete) and prompt_versions stay.
        assert store.settings("co-legacy")["context"] == "We install Tier-1 solar panels in Dubai."
        prompts = platform.effective_prompts(store, seed, "co-legacy")
        assert prompts["suggest"]["body"] == "Custom legacy prompt for {{company.name}}."

        # Playbook gained enrichment columns with defaults and existing entry intact.
        pb = store.playbook("co-legacy")
        assert len(pb) == 1
        assert pb[0]["question"] == "Warranty?"
        assert pb[0]["kind"] == "faq"
        assert pb[0]["details"] == ""
        assert pb[0]["follow_up"] == ""

        # Calling migrate_legacy_context() again is a no-op and never overwrites admin edits.
        admin = Principal(
            user_id="u-admin",
            company_id="co-legacy",
            role="admin",
            device_id=None,
            email="admin@legacy.test",
            name="Admin",
        )
        store.set_dna(admin, {"differentiators_proof": "Updated Tier-1 + DEWA approved."})
        assert store.migrate_legacy_context() == 0
        after = store.dna("co-legacy")
        assert after["differentiators_proof"] == "Updated Tier-1 + DEWA approved."
        assert after["legacy_migrated_context"] == "We install Tier-1 solar panels in Dubai."
    finally:
        store.close()


def test_playbook_enrichment_roundtrip_into_bundle(
    client: TestClient, sign_up: SignUp, store: CloudStore
) -> None:
    s = sign_up("Solar Co", "admin@solar.test")
    r = client.post(
        "/api/v1/playbook",
        json={
            "question": "Too expensive!",
            "answer": "Our 10-year ROI pays for itself in 3 years.",
            "kind": "objection",
            "details": "Show DEWA tariff offset sheet.",
            "follow_up": "Would a 3-year payback fit your budget?",
            "tags": ["price"],
        },
        headers=s["auth"],
    )
    assert r.status_code == 201, r.text
    bundle = client.get("/api/v1/bundle", headers=s["auth"]).json()
    item = next(e for e in bundle["playbook"] if e["question"] == "Too expensive!")
    assert item["kind"] == "objection"
    assert item["details"] == "Show DEWA tariff offset sheet."
    assert item["follow_up"] == "Would a 3-year payback fit your budget?"


def test_engine_config_inheritance_unknown_integrations_and_stage_params(
    store: CloudStore, seed: Seed, sign_up: SignUp
) -> None:
    s = sign_up("Config Co", "admin@cfg.test")
    cid = s["company"]["id"]
    admin = Principal(
        user_id="u-cfg",
        company_id=cid,
        role="admin",
        device_id=None,
        email="admin@cfg.test",
        name="Admin",
    )

    # Platform defaults for verdicts, timing, known sources, and arbitrary integration:* sources.
    eff0 = store.effective_engine_config(cid, routing=seed.routing)
    assert eff0["verdicts"] == {
        "skip": True,
        "say": True,
        "tip": True,
        "warning": True,
        "agent_policy_watch": True,
        "no_safe_answer": True,
    }
    assert eff0["timing"] == {
        "complete_silence_ms": 350,
        "mid_thought_silence_ms": 650,
        "flush_after_ms": 1500,
        "holding_at_ms": 1400,
        "late_answer_until_ms": 5000,
    }
    assert eff0["context_sources"]["crm:zoho"] is True
    assert store.is_context_source_enabled(cid, "integration:future_crm") is True
    resolved_future = store.resolve_engine_key(cid, "context_sources.integration:future_crm")
    assert resolved_future["effective_value"] is True

    # Platform overrides apply unless company overrides them; single-key updates keep siblings.
    store.set_platform_engine_config(
        OWNER,
        {
            "timing.complete_silence_ms": 420,
            "verdicts.tip": False,
            "stage_params.suggest.temperature": 0.35,
            "context_sources.integration:hubspot": False,
        },
    )
    store.set_company_engine_override(
        OWNER,
        cid,
        {
            "verdicts.tip": True,
            "stage_params.suggest.first_token_ms": 950,
            "prompt_mode.suggest": "addendum",
            "company_prompt_addendum.suggest": "Always mention 5-year warranty.",
        },
    )

    eff = store.effective_engine_config(cid, routing=seed.routing)
    assert eff["timing"]["complete_silence_ms"] == 420  # inherited from platform
    assert eff["timing"]["mid_thought_silence_ms"] == 650  # inherited from canonical default
    assert eff["verdicts"]["tip"] is True  # company override beats platform False
    assert eff["context_sources"]["integration:hubspot"] is False  # platform False
    assert store.is_context_source_enabled(cid, "integration:hubspot") is False
    assert store.is_context_source_enabled(cid, "integration:pipedrive") is True
    assert eff["stage_params"]["suggest"]["temperature"] == 0.35
    assert eff["stage_params"]["suggest"]["first_token_ms"] == 950

    addenda = store.effective_company_addenda(cid)
    assert addenda == {"suggest": "Always mention 5-year warranty."}

    bundle = build_bundle(
        seed,
        company_name="Config Co",
        settings={},
        routes={},
        own_playbook=[],
        keys=None,
        dna=store.dna(cid),
        engine_config=eff,
        company_addendum=addenda,
    )
    assert bundle["stages"]["suggest"]["first_token_ms"] == 950
    assert bundle["stages"]["suggest"]["settings"]["temperature"] == 0.35
    assert bundle["company_addendum"] == {"suggest": "Always mention 5-year warranty."}

    # Resetting one company override restores platform value while keeping sibling overrides.
    store.delete_company_engine_override(admin, cid, "verdicts.tip")
    eff_after = store.effective_engine_config(cid, routing=seed.routing)
    assert eff_after["verdicts"]["tip"] is False  # back to platform
    assert eff_after["stage_params"]["suggest"]["first_token_ms"] == 950  # sibling untouched

    # Switching prompt_mode.suggest to 'replace' suppresses addendum injection.
    store.set_company_engine_override(OWNER, cid, {"prompt_mode.suggest": "replace"})
    assert store.effective_company_addenda(cid) == {}


def test_client_stages_needed_keys_and_ai_knowledge_withholding(
    owner: TestClient, store: CloudStore, seed: Seed, sign_up: SignUp
) -> None:
    assert CLIENT_STAGES == (
        "stt",
        "stt_backup",
        "suggest",
        "suggest_backup",
        "call_state",
        "context_merge",
        "context_intake",
        "quality_judge",
        "summary",
    )

    s = sign_up("Stages Co", "admin@stages.test")
    cid = s["company"]["id"]
    allow_byo(store, s)
    groq = "gsk_" + "a" * 24
    gemini = "gm_" + "b" * 24
    aai = "aai-" + "c" * 20
    own_key(store, s, "GROQ_API_KEY", groq)
    own_key(store, s, "GEMINI_API_KEY", gemini)
    own_key(store, s, "ASSEMBLYAI_API_KEY", aai)

    # Set DNA and verify bundle exposes dna, dna_fields, engine_config, and active stage keys.
    admin = Principal(
        user_id="u-st",
        company_id=cid,
        role="admin",
        device_id=None,
        email="admin@stages.test",
        name="Admin",
    )
    store.set_dna(
        admin,
        {
            "product_offer": "Enterprise solar batteries",
            "never_promise_rules": "Never promise same-day permits",
        },
    )
    b = owner.get("/api/v1/bundle", headers=s["auth"]).json()
    assert set(b["stages"]) >= {
        "suggest",
        "suggest_backup",
        "call_state",
        "quality_judge",
        "summary",
    }
    assert set(b["keys"]) == {"GROQ_API_KEY", "GEMINI_API_KEY"}
    assert "ASSEMBLYAI_API_KEY" not in b["keys"]
    assert "Enterprise solar batteries" in b["company"]["dna"]
    assert b["company"]["dna_fields"]["never_promise_rules"] == "Never promise same-day permits"

    # Disabling ai_knowledge withholds dna, dna_fields, and transitional context (D-036).
    owner.put("/api/v1/company/features/ai_knowledge", json={"enabled": False}, headers=s["auth"])
    b_off = owner.get("/api/v1/bundle", headers=s["auth"]).json()
    assert b_off["company"]["dna"] == ""
    assert b_off["company"]["context"] == ""
    assert all(v == "" for v in b_off["company"]["dna_fields"].values())

    # Route call_state -> openai, quality_judge -> anthropic, context_merge -> deepseek.
    with store._tx() as db:
        for stage, prov, model in (
            ("call_state", "openai", "gpt-5-mini"),
            ("quality_judge", "anthropic", "claude-haiku-4-5"),
            ("context_merge", "deepseek", "deepseek-chat"),
        ):
            db.execute(
                "INSERT OR REPLACE INTO company_routes("
                " company_id, stage, provider_id, model, updated_at"
                ") VALUES (?,?,?,?,1000)",
                (cid, stage, prov, model),
            )
    # Use a seed-aware catalog where call_state/quality_judge/context_merge slots exist.
    from dataclasses import replace

    from sotto_worker.server.catalog import StageSlot

    extended_catalog = replace(
        seed.catalog,
        stages={
            **seed.catalog.stages,
            "call_state": StageSlot(id="call_state", kind="llm", label="Call state"),
            "quality_judge": StageSlot(id="quality_judge", kind="llm", label="Quality judge"),
            "context_merge": StageSlot(id="context_merge", kind="llm", label="Context merge"),
        },
    )
    app_with_slots = create_cloud_app(
        CloudConfig(public_origin=None, static_dir=None, stt_minter=fake_minter),
        store,
        replace(seed, catalog=extended_catalog),
    )
    c2 = TestClient(app_with_slots)
    own_key(store, s, "OPENAI_API_KEY", "sk-" + "o" * 24)
    own_key(store, s, "ANTHROPIC_API_KEY", "sk-ant-" + "a" * 24)
    own_key(store, s, "DEEPSEEK_API_KEY", "sk-ds-" + "d" * 24)

    b_all = c2.get("/api/v1/bundle", headers=s["auth"]).json()
    assert {
        "GROQ_API_KEY",
        "GEMINI_API_KEY",
        "OPENAI_API_KEY",
        "ANTHROPIC_API_KEY",
        "DEEPSEEK_API_KEY",
    } <= set(b_all["keys"])
    assert "context_merge" in b_all["stages"]

    # Disabling call_state removes OPENAI_API_KEY; disabling call_review removes ANTHROPIC_API_KEY.
    c2.put("/api/v1/company/features/call_state", json={"enabled": False}, headers=s["auth"])
    c2.put("/api/v1/company/features/call_review", json={"enabled": False}, headers=s["auth"])
    b_gated = c2.get("/api/v1/bundle", headers=s["auth"]).json()
    assert "OPENAI_API_KEY" not in b_gated["keys"]
    assert "ANTHROPIC_API_KEY" not in b_gated["keys"]
    assert "DEEPSEEK_API_KEY" in b_gated["keys"]
    assert "call_state" not in b_gated["stages"]


def test_structured_audit_records_previous_and_new_values(
    store: CloudStore, sign_up: SignUp
) -> None:
    s = sign_up("Audit Co", "admin@audit.test")
    cid = s["company"]["id"]
    admin = Principal(
        user_id="u-aud",
        company_id=cid,
        role="admin",
        device_id=None,
        email="admin@audit.test",
        name="Admin",
    )

    store.set_company_engine_override(OWNER, cid, {"timing.holding_at_ms": 1200})
    store.set_company_engine_override(OWNER, cid, {"timing.holding_at_ms": 1350})
    store.delete_company_engine_override(OWNER, cid, "timing.holding_at_ms")

    rows = [r for r in store.owner_audit(cid) if r.get("setting_key") == "timing.holding_at_ms"]
    assert len(rows) == 3
    # owner_audit returns newest first (ORDER BY id DESC)
    assert rows[0]["action"] == "owner.engine.company.reset"
    assert rows[0]["previous_value"] == "1350"
    assert rows[0]["new_value"] is None
    assert rows[1]["previous_value"] == "1200"
    assert rows[1]["new_value"] == "1350"
    assert rows[2]["previous_value"] is None
    assert rows[2]["new_value"] == "1200"

    # Backward-compatible 2-arg audit() call still works cleanly.
    with store._tx() as db:
        store.audit(db, "legacy.event", "still works", company_id=cid, actor=admin)
    assert any(r["action"] == "legacy.event" for r in store.owner_audit(cid))

    # set_route / reset_route also record structured setting_key, previous_value, new_value.
    store.set_route(admin, "suggest", "groq", "openai/gpt-oss-20b")
    store.reset_route(admin, "suggest")
    route_audits = [
        r for r in store.company_audit(admin) if r.get("setting_key") == "route.suggest"
    ]
    assert len(route_audits) == 2
    assert route_audits[0]["action"] == "route.reset"
    assert route_audits[0]["previous_value"] == "groq/openai/gpt-oss-20b"
    assert route_audits[0]["new_value"] is None


def test_dna_and_engine_config_validation_and_permission_guards(
    store: CloudStore, sign_up: SignUp
) -> None:
    s = sign_up("Guard Co", "admin@guard.test")
    cid = s["company"]["id"]
    admin = Principal(
        user_id="u-g",
        company_id=cid,
        role="admin",
        device_id=None,
        email="admin@guard.test",
        name="Admin",
    )

    # Admin cannot write platform_engine_config; invalid keys/values rejected cleanly.
    with pytest.raises(CloudError) as e_forb:
        store.set_platform_engine_config(admin, {"verdicts.skip": False})
    assert e_forb.value.code == "forbidden"
    with pytest.raises(CloudError):
        store.delete_platform_engine_config(admin, "verdicts.skip")

    for bad_key, bad_val in (
        ("verdicts.unknown", True),
        ("verdicts.skip", "yes"),
        ("context_sources.unknown", True),
        ("context_sources.integration:ok", "true"),
        ("timing.complete_silence_ms", True),
        ("timing.complete_silence_ms", 10),
        ("stage_params.suggest.temperature", 3.5),
        ("stage_params.suggest.max_tokens", 0),
        ("stage_params.suggest.first_token_ms", 5),
        ("stage_params.suggest.reasoning_effort", "ultra"),
        ("stage_params.suggest.unknown", 1),
        ("prompt_mode.suggest", "invalid_mode"),
        ("company_prompt_addendum.suggest", "platform cannot set company addendum"),
        ("unknown.key", 1),
    ):
        with pytest.raises(CloudError):
            store.set_platform_engine_config(OWNER, {bad_key: bad_val})

    # Company addendum with prompt_mode 'inherit' is inactive; delete_platform_engine_config works.
    store.set_platform_engine_config(OWNER, {"timing.flush_after_ms": 1800})
    store.delete_platform_engine_config(OWNER, "timing.flush_after_ms")
    assert store.effective_engine_config(cid)["timing"]["flush_after_ms"] == 1500

    store.set_company_engine_override(
        OWNER,
        cid,
        {
            "company_prompt_addendum.suggest": "Check SKU stock first.",
            "prompt_mode.suggest": "inherit",
        },
    )
    assert store.effective_company_addenda(cid) == {}
    store.set_company_engine_override(OWNER, cid, {"prompt_mode.suggest": "addendum"})
    assert store.effective_company_addenda(cid) == {"suggest": "Check SKU stock first."}

    # DNA validation guards.
    with pytest.raises(CloudError):
        store.set_dna(admin, {"unknown_field": "x"})
    with pytest.raises(CloudError):
        store.set_dna(admin, {"product_offer": 123})
    with pytest.raises(CloudError):
        store.set_dna(admin, {"default_call_goal": "x" * 501})
    with pytest.raises(CloudError):
        store.set_dna(admin, {"product_offer": "x" * 8001})
    with pytest.raises(CloudError):
        store.set_dna(OWNER, {"product_offer": "missing target"})


def test_unset_prompt_mode_does_not_leak_addendum_and_cleared_legacy_dna_stays_cleared(
    client: TestClient, store: CloudStore, sign_up: SignUp
) -> None:
    s = sign_up("Regression Co", "admin@reg.test")
    cid = s["company"]["id"]
    admin = Principal(
        user_id="u-reg",
        company_id=cid,
        role="admin",
        device_id=None,
        email="admin@reg.test",
        name="Admin",
    )

    # 1) Setting addendum without prompt_mode.<key> defaults to 'inherit' (no addendum leaked).
    store.set_company_engine_override(
        OWNER, cid, {"company_prompt_addendum.suggest": "Inactive draft addendum."}
    )
    assert store.effective_company_addenda(cid) == {}
    store.set_company_engine_override(OWNER, cid, {"prompt_mode.suggest": "addendum"})
    assert store.effective_company_addenda(cid) == {"suggest": "Inactive draft addendum."}
    store.delete_company_engine_override(OWNER, cid, "prompt_mode.suggest")
    assert store.effective_company_addenda(cid) == {}

    # 2) Intentionally clearing migrated DNA fields via set_dna() stays cleared in bundle
    # even though legacy company_settings['context'] remains preserved non-destructively.
    r = client.put(
        "/api/v1/company/settings", json={"context": "Old legacy pitch"}, headers=s["auth"]
    )
    assert r.status_code == 200
    assert client.get("/api/v1/bundle", headers=s["auth"]).json()["company"]["context"] == (
        "Old legacy pitch"
    )
    store.set_dna(
        admin,
        {"differentiators_proof": "", "legacy_migrated_context": ""},
    )
    b_cleared = client.get("/api/v1/bundle", headers=s["auth"]).json()
    assert b_cleared["company"]["dna"] == ""
    assert b_cleared["company"]["context"] == ""
    assert b_cleared["company"]["dna_fields"]["legacy_migrated_context"] == ""
    assert store._q(
        "SELECT value_json FROM company_settings WHERE company_id = ? AND key = 'context'",
        (cid,),
    )  # legacy row retained non-destructively

    # 3) Owner DNA updates audit under 'owner.dna.updated' (excluded from company_audit).
    store.set_dna(OWNER, {"product_offer": "Owner-assisted DNA"}, company_id=cid)
    assert any(r["action"] == "owner.dna.updated" for r in store.owner_audit(cid))
    assert not any(r["action"] == "owner.dna.updated" for r in store.company_audit(admin))
    assert any(r["action"] == "dna.updated" for r in store.company_audit(admin))
