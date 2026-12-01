"""Slice 3 API tests: GET / PUT /api/v1/company/dna, role & ai_knowledge gates, audit, bundle."""

from __future__ import annotations

from starlette.testclient import TestClient

from sotto_worker.cloud.store import CloudStore
from tests.cloud.conftest import PASSWORD, SignUp


def test_company_dna_crud_audit_and_immediate_bundle_reflection(
    client: TestClient, sign_up: SignUp, store: CloudStore
) -> None:
    s = sign_up("SolarCo", "admin@solarco.test")
    h = s["auth"]
    cid = s["company"]["id"]

    # Initial state: empty structured fields + ai_knowledge True
    g0 = client.get("/api/v1/company/dna", headers=h)
    assert g0.status_code == 200, g0.text
    b0 = g0.json()
    assert b0["ai_knowledge"] is True
    assert b0["product_offer"] == ""
    assert b0["legacy_migrated_context"] == ""

    # Admin updates structured DNA
    p1 = client.put(
        "/api/v1/company/dna",
        json={
            "product_offer": "Commercial rooftop solar + storage",
            "target_buyer_icp": "UAE warehouse operators",
            "differentiators_proof": "DEWA Tier-1 certified; 420+ installations",
            "pricing_terms_bounds": "Starting AED 120k; max 8% partner discount",
            "never_promise_rules": "Never promise same-week grid approval.",
            "default_call_goal": "Book technical site survey",
        },
        headers=h,
    )
    assert p1.status_code == 200, p1.text
    pj = p1.json()
    assert pj["product_offer"] == "Commercial rooftop solar + storage"
    assert pj["dna_fields"]["never_promise_rules"] == "Never promise same-week grid approval."
    assert "DEWA Tier-1 certified" in pj["dna"]

    # Immediately reflected on GET /api/v1/bundle
    bundle = client.get("/api/v1/bundle", headers=h).json()
    assert "Commercial rooftop solar + storage" in bundle["company"]["dna"]
    assert bundle["company"]["dna_fields"]["pricing_terms_bounds"] == (
        "Starting AED 120k; max 8% partner discount"
    )
    assert bundle["company"]["call_goal"] == "Book technical site survey"

    # Audited with structured previous_value -> new_value
    audits = [a for a in store.owner_audit(cid) if a.get("setting_key") == "company_dna"]
    assert len(audits) == 1
    assert audits[0]["action"] == "dna.updated"
    assert audits[0]["previous_value"] is not None
    assert "Commercial rooftop solar + storage" in str(audits[0]["new_value"])


def test_company_dna_respects_ai_knowledge_flag_and_admin_only_role(
    client: TestClient, sign_up: SignUp
) -> None:
    s = sign_up("GateCo", "admin@gateco.test")
    h = s["auth"]

    client.put(
        "/api/v1/company/dna",
        json={"product_offer": "Proprietary FinOps suite", "legacy_migrated_context": "Old pitch"},
        headers=h,
    )

    # Non-admin roles (manager, agent) cannot read or write /api/v1/company/dna
    for role in ("manager", "agent"):
        pw = client.post(
            "/api/v1/team",
            json={"email": f"{role}@gateco.test", "name": role.title(), "role": role},
            headers=h,
        ).json()["temporary_password"]
        tok = client.post(
            "/api/v1/auth/login", json={"email": f"{role}@gateco.test", "password": pw}
        ).json()["token"]
        rh = {"authorization": f"Bearer {tok}"}
        client.post("/api/v1/auth/password", json={"current": pw, "new": PASSWORD}, headers=rh)
        assert client.get("/api/v1/company/dna", headers=rh).status_code == 403
        assert (
            client.put(
                "/api/v1/company/dna", json={"product_offer": "hack"}, headers=rh
            ).status_code
            == 403
        )

    # Disabling ai_knowledge withholds DNA fields on GET and blocks PUT (403 feature_unavailable)
    assert (
        client.put(
            "/api/v1/company/features/ai_knowledge", json={"enabled": False}, headers=h
        ).status_code
        == 200
    )
    g_off = client.get("/api/v1/company/dna", headers=h)
    assert g_off.status_code == 200
    body_off = g_off.json()
    assert body_off["ai_knowledge"] is False
    assert body_off["ai_knowledge_state"]["state"] == "off_by_org"
    assert body_off["product_offer"] == ""
    assert body_off["legacy_migrated_context"] == ""
    assert body_off["dna"] == ""

    p_off = client.put("/api/v1/company/dna", json={"product_offer": "Blocked"}, headers=h)
    assert p_off.status_code == 403
    assert p_off.json()["code"] == "feature_unavailable"
    assert p_off.json()["feature"] == "ai_knowledge"
