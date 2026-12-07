"""All-or-nothing batch section saves (D-149) for owner engine defaults, company engine config,
company model routes, and Voice Coach company rows."""

from __future__ import annotations

import pytest
from starlette.testclient import TestClient

from sotto_worker.cloud.owner import platform
from sotto_worker.cloud.store import CloudStore
from tests.cloud.conftest import ORIGIN, SignUp

H = {"origin": ORIGIN}


def _passing(store: CloudStore, provider: str, model: str, stage: str) -> None:
    platform.record_benchmark(
        store,
        provider_id=provider,
        model=model,
        stage=stage,
        p50_ms=300,
        p95_ms=800,
        samples=40,
        source="replay-live",
    )


def test_patch_engine_defaults_is_all_or_nothing(owner: TestClient, store: CloudStore) -> None:
    r = owner.patch(
        "/api/owner/engine-defaults",
        json={"verdicts.skip": False, "not_a_real_key": 1},
        headers=H,
    )
    assert r.status_code == 400
    assert r.json()["code"] == "invalid"

    cur = owner.get("/api/owner/engine-defaults").json()
    assert cur["defaults"]["verdicts"]["skip"] is True
    assert [a for a in store.owner_audit() if a.get("action") == "owner.engine.platform.set"] == []


def test_patch_company_engine_config_is_all_or_nothing(
    owner: TestClient, store: CloudStore, sign_up: SignUp
) -> None:
    cid = sign_up("BatchCo", "admin@batchco.test")["company"]["id"]
    r = owner.patch(
        f"/api/owner/companies/{cid}/engine-config",
        json={"verdicts.skip": False, "timing.debounce_ms": "not-a-number"},
        headers=H,
    )
    assert r.status_code == 400
    assert r.json()["code"] == "invalid"

    rows = {
        item["key"]: item
        for item in owner.get(f"/api/owner/companies/{cid}/engine-config").json()["settings"]
    }
    assert rows["verdicts.skip"]["source"] == "platform"
    assert [
        a
        for a in store.owner_audit()
        if a.get("company_id") == cid and a.get("action") == "engine.override.set"
    ] == []


@pytest.mark.parametrize(
    "payload",
    [
        {"routes": "not-a-list"},
        {"routes": []},
        {
            "routes": [
                {"stage": "suggest", "provider": "groq", "model": "m"},
                {"stage": "suggest", "provider": "groq", "model": "m"},
            ]
        },
    ],
)
def test_put_company_routes_batch_rejects_bad_payload(
    owner: TestClient, sign_up: SignUp, payload: dict[str, object]
) -> None:
    cid = sign_up("BadRouteCo", "admin@badroute.test")["company"]["id"]
    r = owner.put(f"/api/owner/companies/{cid}/routes", json=payload, headers=H)
    assert r.status_code == 400
    assert r.json()["code"] == "invalid"


def test_put_company_routes_batch_is_all_or_nothing(
    owner: TestClient, store: CloudStore, sign_up: SignUp
) -> None:
    cid = sign_up("BatchRouteCo", "admin@batchroute.test")["company"]["id"]
    _passing(store, "groq", "openai/gpt-oss-20b", "suggest")

    # Second route has no passing benchmark -> first route must NOT persist either.
    r = owner.put(
        f"/api/owner/companies/{cid}/routes",
        json={
            "routes": [
                {"stage": "suggest", "provider": "groq", "model": "openai/gpt-oss-20b"},
                {"stage": "trigger", "provider": "groq", "model": "openai/gpt-oss-120b"},
            ]
        },
        headers=H,
    )
    assert r.status_code == 409
    assert r.json()["code"] == "benchmark_failed"

    routes = {s["id"]: s for s in owner.get(f"/api/owner/companies/{cid}/routes").json()["stages"]}
    assert routes["suggest"]["source"] == "default"
    assert [
        a
        for a in store.owner_audit()
        if a.get("company_id") == cid and a.get("action") == "owner.route.set"
    ] == []

    # Once both pass benchmarks, the batch saves both atomically.
    _passing(store, "groq", "openai/gpt-oss-120b", "trigger")
    ok = owner.put(
        f"/api/owner/companies/{cid}/routes",
        json={
            "routes": [
                {"stage": "suggest", "provider": "groq", "model": "openai/gpt-oss-20b"},
                {"stage": "trigger", "provider": "groq", "model": "openai/gpt-oss-120b"},
            ]
        },
        headers=H,
    )
    assert ok.status_code == 200, ok.text
    after = {s["id"]: s for s in ok.json()["stages"]}
    assert after["suggest"]["source"] == "company"
    assert after["suggest"]["model"] == "openai/gpt-oss-20b"
    assert after["trigger"]["source"] == "company"
    assert after["trigger"]["model"] == "openai/gpt-oss-120b"
    audits = [
        a
        for a in store.owner_audit()
        if a.get("company_id") == cid and a.get("action") == "owner.route.set"
    ]
    assert len(audits) == 2


def test_put_coach_companies_batch_is_all_or_nothing(
    owner: TestClient, store: CloudStore, sign_up: SignUp
) -> None:
    c1 = sign_up("CoachOne", "admin@coachone.test")["company"]["id"]
    c2 = sign_up("CoachTwo", "admin@coachtwo.test")["company"]["id"]

    # Second row fails validation (negative cap) -> first row must remain untouched.
    r = owner.put(
        "/api/owner/coach/companies",
        json={
            "companies": [
                {"id": c1, "enabled": True, "stages_configured": True, "cap_usd": 25.0},
                {"id": c2, "enabled": True, "stages_configured": True, "cap_usd": -5.0},
            ]
        },
        headers=H,
    )
    assert r.status_code == 400
    assert r.json()["code"] == "invalid"

    c1_state = owner.get(f"/api/owner/coach/companies/{c1}").json()
    assert c1_state["enabled"] is False
    assert c1_state["cap_usd"] is None
    assert [
        a for a in store.owner_audit() if a.get("action") == "owner.voice_coach.configure"
    ] == []

    # Second row references missing company -> 404, first row still untouched.
    r_missing = owner.put(
        "/api/owner/coach/companies",
        json={
            "companies": [
                {"id": c1, "enabled": True, "stages_configured": True, "cap_usd": 25.0},
                {"id": "nonexistent-co", "enabled": True},
            ]
        },
        headers=H,
    )
    assert r_missing.status_code == 404
    assert owner.get(f"/api/owner/coach/companies/{c1}").json()["enabled"] is False

    # Valid batch saves both companies and audits both.
    ok = owner.put(
        "/api/owner/coach/companies",
        json={
            "companies": [
                {"id": c1, "enabled": True, "stages_configured": True, "cap_usd": 25.0},
                {"id": c2, "enabled": False, "stages_configured": True, "cap_usd": None},
            ]
        },
        headers=H,
    )
    assert ok.status_code == 200, ok.text
    by_id = {c["company_id"]: c for c in ok.json()["companies"]}
    assert by_id[c1]["enabled"] is True
    assert by_id[c1]["cap_usd"] == 25.0
    assert by_id[c2]["stages_configured"] is True
    assert by_id[c2]["cap_usd"] is None
    assert (
        len([a for a in store.owner_audit() if a.get("action") == "owner.voice_coach.configure"])
        == 2
    )
