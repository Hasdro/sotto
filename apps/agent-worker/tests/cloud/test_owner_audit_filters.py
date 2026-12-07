"""SS-206: audit log reports both counts, its hidden actions and the distinct action names."""

from __future__ import annotations

from starlette.testclient import TestClient

from sotto_worker.cloud.store import CloudStore


def _seed(store: CloudStore) -> None:
    for action in (
        "owner.login",
        "owner.login",
        "keys.delivered",
        "zoho.read",
        "zoho.read.contact",
        "zoho.fields.read",
    ):
        store.audit(store._db, action, "x", ip="104.29.203.7")


def test_distinct_actions_lists_what_is_in_the_log(store: CloudStore) -> None:
    _seed(store)
    assert store.owner_audit_actions() == [
        "keys.delivered",
        "owner.login",
        "zoho.fields.read",
        "zoho.read",
        "zoho.read.contact",
    ]


def test_audit_api_returns_both_counts_actions_and_hidden_list(
    owner: TestClient, store: CloudStore
) -> None:
    _seed(store)
    shown = owner.get("/api/owner/audit?hide_noise=1").json()
    everything = owner.get("/api/owner/audit").json()
    assert everything["total"] - shown["total"] == 3
    assert shown["hidden"] == 3
    assert shown["total_all"] == everything["total"]
    assert "zoho.fields.read" in shown["actions"]
    assert "keys.delivered" in shown["actions"]
    assert set(shown["hidden_actions"]) >= {"keys.delivered", "zoho.read"}
    assert "zoho.fields.read" not in shown["hidden_actions"]
    assert all(a["ip"] == "104.29.203.7" for a in shown["items"] if a["action"] == "owner.login")


def test_hidden_count_follows_the_other_filters(owner: TestClient, store: CloudStore) -> None:
    _seed(store)
    r = owner.get("/api/owner/audit?hide_noise=1&action=zoho.read").json()
    assert r["total"] == 0
    assert r["hidden"] == 2


def test_exact_action_filter_matches_only_that_action(owner: TestClient, store: CloudStore) -> None:
    _seed(store)
    prefix = owner.get("/api/owner/audit?action=zoho.read").json()
    exact = owner.get("/api/owner/audit?action=zoho.read&exact=1").json()
    assert {a["action"] for a in prefix["items"]} == {"zoho.read", "zoho.read.contact"}
    assert {a["action"] for a in exact["items"]} == {"zoho.read"}
    assert exact["total"] == 1
