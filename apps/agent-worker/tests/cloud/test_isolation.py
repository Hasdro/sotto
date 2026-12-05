"""Tenant isolation through every company-scoped route (D-022 replaces RLS on this server with
one data-access module + these tests): company B can never read or change company A's rows."""

from __future__ import annotations

from typing import Any

import pytest
from starlette.testclient import TestClient

from sotto_worker.cloud.store import CloudError, CloudStore, Principal
from tests.cloud.byo import allow_byo
from tests.cloud.conftest import SignUp


def _seed_company_a(client: TestClient, a: dict[str, Any], store: CloudStore) -> dict[str, str]:
    h = a["auth"]
    # Round 2 (D-078): the client can no longer set keys — the key is seeded directly, the way
    # the vendor's company profile would.
    me = client.get("/api/v1/me", headers=h).json()["user"]
    admin = Principal(
        user_id=me["id"],
        company_id=a["company"]["id"],
        role="admin",
        device_id=None,
        email=me["email"],
        name=me["name"],
    )
    store.set_key(admin, "GROQ_API_KEY", "gsk_" + "a" * 24)
    client.put("/api/v1/company/settings", json={"ai_answers_allowed": False}, headers=h)
    entry = client.post(
        "/api/v1/playbook", json={"question": "A secret?", "answer": "A only."}, headers=h
    ).json()["id"]
    esc = client.post("/api/v1/escalations", json={"question": "A question?"}, headers=h).json()[
        "id"
    ]
    member = client.post(
        "/api/v1/team", json={"email": "agent@a.test", "name": "Ag", "role": "agent"}, headers=h
    ).json()["id"]
    client.post(
        "/api/v1/usage",
        json={
            "call_id": "a-call",
            "started_at": 1,
            "duration_s": 60,
            "cards": 1,
            "playbook_cards": 1,
            "ai_cards": 0,
            "holding_lines": 0,
            "escalations": 0,
        },
        headers=h,
    )
    device = client.get("/api/v1/devices", headers=h).json()["devices"][0]["id"]
    return {"entry": entry, "escalation": esc, "member": member, "device": device}


def test_company_b_cannot_read_or_change_company_a(
    client: TestClient, sign_up: SignUp, store: CloudStore
) -> None:
    a = sign_up("Alpha", "admin@a.test")
    allow_byo(store, a)  # A brings its own key (D-059 BYO): it must still never reach B
    b = sign_up("Beta", "admin@b.test")
    ids = _seed_company_a(client, a, store)
    hb = b["auth"]

    bundle = client.get("/api/v1/bundle", headers=hb).json()
    assert bundle["keys"] == {}
    # Round 2 (D-079): the bundle never names models or key sources.
    assert bundle["overrides"] == []
    assert "key_source" not in bundle
    assert all("models" not in p for p in bundle["providers"].values())
    own = [e["question"] for e in bundle["playbook"] if not e["sample"]]
    assert "A secret?" not in own  # B sees only its own entries: the two examples it started with
    assert len(own) == 2
    assert bundle["company"]["ai_answers_allowed"] is True  # A's setting did not leak
    b_entries = client.get("/api/v1/playbook", headers=hb).json()["entries"]
    assert [e for e in b_entries if "example" not in e["tags"]] == []
    assert client.get("/api/v1/escalations", headers=hb).json()["items"] == []
    assert [u["email"] for u in client.get("/api/v1/team", headers=hb).json()["users"]] == [
        "admin@b.test"
    ]
    assert client.get("/api/v1/company/usage", headers=hb).json()["calls"] == []
    # INT-12 (T-082): company B's weekly CSV never holds company A's calls.
    assert "a-call" not in client.get("/api/v1/export/weekly.csv?week=1970-W01", headers=hb).text
    assert all(
        d["id"] != ids["device"]
        for d in client.get("/api/v1/devices?all=1", headers=hb).json()["devices"]
    )

    # Writes aimed at A's rows fail as "not found" and change nothing.
    assert (
        client.put(
            f"/api/v1/playbook/{ids['entry']}", json={"question": "x?", "answer": "y"}, headers=hb
        ).status_code
        == 404
    )
    assert client.delete(f"/api/v1/playbook/{ids['entry']}", headers=hb).status_code == 404
    assert (
        client.post(
            f"/api/v1/escalations/{ids['escalation']}/answer", json={"answer": "z"}, headers=hb
        ).status_code
        == 404
    )
    assert (
        client.patch(
            f"/api/v1/team/{ids['member']}", json={"active": False}, headers=hb
        ).status_code
        == 404
    )
    assert client.delete(f"/api/v1/devices/{ids['device']}", headers=hb).status_code == 404

    ha = a["auth"]
    assert (
        client.get("/api/v1/playbook", headers=ha).json()["entries"][0]["question"] == "A secret?"
    )
    assert client.get("/api/v1/escalations", headers=ha).json()["items"][0]["status"] == "open"
    assert client.get("/api/v1/me", headers=ha).status_code == 200  # A's device still signed in
    a_bundle = client.get("/api/v1/bundle", headers=ha)
    assert a_bundle.json()["keys"] == {}  # not even A's own key travels (SEC-01)
    assert "gsk_" + "a" * 24 not in a_bundle.text


def test_company_dna_and_engine_overrides_are_tenant_isolated(
    client: TestClient, sign_up: SignUp, store: CloudStore
) -> None:
    a = sign_up("Alpha", "admin@a.test")
    b = sign_up("Beta", "admin@b.test")
    me_a = client.get("/api/v1/me", headers=a["auth"]).json()["user"]
    me_b = client.get("/api/v1/me", headers=b["auth"]).json()["user"]
    admin_a = Principal(
        user_id=me_a["id"],
        company_id=a["company"]["id"],
        role="admin",
        device_id=None,
        email=me_a["email"],
        name=me_a["name"],
    )
    admin_b = Principal(
        user_id=me_b["id"],
        company_id=b["company"]["id"],
        role="admin",
        device_id=None,
        email=me_b["email"],
        name=me_b["name"],
    )

    store.set_dna(
        admin_a,
        {
            "product_offer": "Alpha Secret Solar Grid",
            "never_promise_rules": "Never promise 24h install for Alpha.",
        },
    )
    store.set_company_engine_override(
        admin_a,
        a["company"]["id"],
        {
            "verdicts.warning": False,
            "timing.complete_silence_ms": 480,
            "context_sources.integration:hubspot": False,
        },
    )

    # Company B cannot read or mutate Company A's DNA or engine overrides.
    assert store.dna(b["company"]["id"])["product_offer"] == ""
    assert store.company_engine_overrides(b["company"]["id"]) == {}
    b_bundle = client.get("/api/v1/bundle", headers=b["auth"]).json()
    assert "Alpha Secret Solar Grid" not in b_bundle["company"]["dna"]
    assert b_bundle["company"]["dna_fields"]["product_offer"] == ""
    assert b_bundle["engine_config"]["verdicts"]["warning"] is True
    assert b_bundle["engine_config"]["timing"]["complete_silence_ms"] == 350
    assert store.is_context_source_enabled(b["company"]["id"], "integration:hubspot") is True

    with pytest.raises(CloudError) as exc_dna:
        store.set_dna(admin_b, {"product_offer": "pwned"}, company_id=a["company"]["id"])
    assert exc_dna.value.code == "forbidden"
    assert store.dna(b["company"]["id"])["product_offer"] == ""

    with pytest.raises(CloudError) as exc_info:
        store.set_company_engine_override(admin_b, a["company"]["id"], {"verdicts.warning": True})
    assert exc_info.value.code == "forbidden"
    with pytest.raises(CloudError) as exc_del:
        store.delete_company_engine_override(admin_b, a["company"]["id"], "verdicts.warning")
    assert exc_del.value.code == "forbidden"

    # Intra-company non-admin roles (manager, agent) cannot mutate DNA or engine overrides.
    for role in ("manager", "agent"):
        member = Principal(
            user_id=f"{role}-a",
            company_id=a["company"]["id"],
            role=role,
            device_id=None,
            email=f"{role}@a.test",
            name=role.title(),
        )
        with pytest.raises(CloudError) as exc_r_dna:
            store.set_dna(member, {"product_offer": "unauthorized"})
        assert exc_r_dna.value.code == "forbidden"
        with pytest.raises(CloudError) as exc_r_set:
            store.set_company_engine_override(
                member, a["company"]["id"], {"verdicts.warning": True}
            )
        assert exc_r_set.value.code == "forbidden"
        with pytest.raises(CloudError) as exc_r_del:
            store.delete_company_engine_override(member, a["company"]["id"], "verdicts.warning")
        assert exc_r_del.value.code == "forbidden"

    # Company A keeps its DNA and overrides intact.
    a_bundle = client.get("/api/v1/bundle", headers=a["auth"]).json()
    assert "Alpha Secret Solar Grid" in a_bundle["company"]["dna"]
    assert a_bundle["company"]["dna_fields"]["never_promise_rules"] == (
        "Never promise 24h install for Alpha."
    )
    assert a_bundle["engine_config"]["verdicts"]["warning"] is False
    assert a_bundle["engine_config"]["timing"]["complete_silence_ms"] == 480
    assert store.is_context_source_enabled(a["company"]["id"], "integration:hubspot") is False


def test_company_dna_api_and_intelligence_are_tenant_isolated(
    client: TestClient, sign_up: SignUp, store: CloudStore
) -> None:
    a = sign_up("Alpha", "admin@a.test")
    b = sign_up("Beta", "admin@b.test")

    # Seed Company A DNA via API; Company B must never read it.
    assert (
        client.put(
            "/api/v1/company/dna",
            json={"product_offer": "Alpha Proprietary Drone", "never_promise_rules": "No free SLA"},
            headers=a["auth"],
        ).status_code
        == 200
    )
    b_dna = client.get("/api/v1/company/dna", headers=b["auth"]).json()
    assert b_dna["product_offer"] == ""
    assert "Alpha Proprietary Drone" not in b_dna["dna"]

    # Seed Company A intelligence across 3 calls; Company B cannot read or act on it.
    for i in range(3):
        cid = f"iso-a-{i}"
        client.post("/api/v1/calls/start", json={"call_id": cid}, headers=a["auth"])
        r = client.post(
            "/api/v1/intelligence/signals",
            json={
                "call_id": cid,
                "playbook_gaps": [
                    {
                        "scrubbed_question": "Alpha confidential roadmap?",
                        "confidence": 0.9,
                        "confirmed": True,
                    }
                ],
            },
            headers=a["auth"],
        )
        assert r.status_code == 200, r.text

    a_intel = client.get("/api/v1/intelligence", headers=a["auth"]).json()
    assert len(a_intel["playbook_gaps"]) == 1
    a_cluster_id = a_intel["playbook_gaps"][0]["id"]

    b_intel = client.get("/api/v1/intelligence", headers=b["auth"]).json()
    assert b_intel["playbook_gaps"] == []
    assert b_intel["summary"]["confirmed_trends_count"] == 0

    assert (
        client.post(
            f"/api/v1/intelligence/clusters/{a_cluster_id}/add-to-playbook",
            json={"question": "Hijack?", "answer": "No."},
            headers=b["auth"],
        ).status_code
        == 404
    )
    assert (
        client.post(
            f"/api/v1/intelligence/clusters/{a_cluster_id}/dismiss",
            json={},
            headers=b["auth"],
        ).status_code
        == 404
    )
    assert (
        client.post(
            "/api/v1/intelligence/signals",
            json={
                "call_id": "iso-a-0",
                "playbook_gaps": [{"scrubbed_question": "Cross tenant?", "confidence": 0.9}],
            },
            headers=b["auth"],
        ).status_code
        == 404
    )
