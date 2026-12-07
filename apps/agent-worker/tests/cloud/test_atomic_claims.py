"""REL-02: atomic claim guards for playbook suggestion approval/rejection and escalation
answering."""

from __future__ import annotations

import threading
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import pytest
from starlette.testclient import TestClient

from sotto_worker.cloud.coaching.store import SUGGEST_AFTER, CoachingStore
from sotto_worker.cloud.store import CloudError, CloudStore, Principal
from tests.cloud.conftest import PASSWORD, SignUp


def _admin(store: CloudStore, email: str = "admin@a.test") -> Principal:
    cid, uid = store.signup(company="Alpha", name="Ada", email=email, password=PASSWORD)
    return Principal(uid, cid, "admin", None, email, "Ada")


def _make_ratings_suggestion(store: CloudStore, who: Principal, topic: str = "warranty") -> str:
    coaching = CoachingStore(store)
    for i in range(SUGGEST_AFTER):
        coaching.signals(
            who,
            {
                "call_id": f"call-{topic}-{i}",
                "not_helpful": [{"question": f"Do you offer {topic} coverage?"}],
                "objections": [],
            },
        )
    items = coaching.suggestions(who, lambda n: f"{n} calls")["items"]
    open_items = [item for item in items if item["status"] == "open" and topic in item["question"]]
    return str(open_items[0]["id"])


def test_concurrent_coaching_approve_inserts_one_playbook_row(store: CloudStore) -> None:
    who = _admin(store)
    coaching = CoachingStore(store)
    sid = _make_ratings_suggestion(store, who)
    barrier = threading.Barrier(2)

    def attempt() -> dict[str, Any] | CloudError:
        barrier.wait()
        try:
            return coaching.approve(who, sid, {"answer": "Yes, 25-year panel warranty."})
        except CloudError as exc:
            return exc

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = [f.result() for f in (pool.submit(attempt), pool.submit(attempt))]

    successes = [r for r in results if isinstance(r, dict)]
    errors = [r for r in results if isinstance(r, CloudError)]
    assert len(successes) == 1
    assert len(errors) == 1
    assert errors[0].code in ("not_found", "conflict")
    assert successes[0]["status"] == "approved"
    assert successes[0]["playbook_id"]

    entries = store.playbook(who.company)
    assert len(entries) == 1
    assert entries[0]["id"] == successes[0]["playbook_id"]

    row = store._q("SELECT status, playbook_id FROM playbook_suggestions WHERE id = ?", (sid,))[0]
    assert row["status"] == "approved"
    assert row["playbook_id"] == successes[0]["playbook_id"]


def test_concurrent_coaching_approve_toctou_window(
    store: CloudStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Pre-fix approve read status='open' via store._q outside _tx(); synchronize after that
    read to expose the TOCTOU window deterministically. Post-fix approve never calls _q."""
    who = _admin(store)
    coaching = CoachingStore(store)
    sid = _make_ratings_suggestion(store, who)
    orig_q = store._q
    read_barrier = threading.Barrier(2, timeout=0.5)

    def synced_q(sql: str, args: tuple[Any, ...] = ()) -> list[Any]:
        rows = orig_q(sql, args)
        if "FROM playbook_suggestions" in sql:
            read_barrier.wait()
        return rows

    monkeypatch.setattr(store, "_q", synced_q)
    start_barrier = threading.Barrier(2)

    def attempt() -> dict[str, Any] | CloudError:
        start_barrier.wait()
        try:
            return coaching.approve(who, sid, {"answer": "Yes, 25-year panel warranty."})
        except CloudError as exc:
            return exc

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = [f.result() for f in (pool.submit(attempt), pool.submit(attempt))]

    successes = [r for r in results if isinstance(r, dict)]
    errors = [r for r in results if isinstance(r, CloudError)]
    assert len(successes) == 1
    assert len(errors) == 1
    assert errors[0].code == "not_found"
    assert len(store.playbook(who.company)) == 1


def test_concurrent_coaching_approve_escalation_card_marks_added_once(store: CloudStore) -> None:
    who = _admin(store)
    coaching = CoachingStore(store)
    esc_id, created = store.add_escalation(who, "Do you ship to Oman?")
    assert created is True
    store.answer_escalation(who, esc_id, "Yes, within five days.", add=False)
    items = coaching.suggestions(who, lambda n: f"{n} calls")["items"]
    assert len(items) == 1
    sid = str(items[0]["id"])
    barrier = threading.Barrier(2)

    def attempt() -> dict[str, Any] | CloudError:
        barrier.wait()
        try:
            return coaching.approve(who, sid, {})
        except CloudError as exc:
            return exc

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = [f.result() for f in (pool.submit(attempt), pool.submit(attempt))]

    successes = [r for r in results if isinstance(r, dict)]
    errors = [r for r in results if isinstance(r, CloudError)]
    assert len(successes) == 1
    assert len(errors) == 1
    assert errors[0].code == "not_found"
    assert len(store.playbook(who.company)) == 1
    esc_row = store._q("SELECT status FROM escalations WHERE id = ?", (esc_id,))[0]
    assert esc_row["status"] == "added"


def test_coaching_approve_invalid_answer_rolls_back_claim(store: CloudStore) -> None:
    who = _admin(store)
    coaching = CoachingStore(store)
    sid = _make_ratings_suggestion(store, who)

    with pytest.raises(CloudError) as err:
        coaching.approve(who, sid, {"answer": "word " * 45})
    assert err.value.code == "invalid"

    row = store._q("SELECT status, playbook_id FROM playbook_suggestions WHERE id = ?", (sid,))[0]
    assert row["status"] == "open"
    assert row["playbook_id"] is None
    assert store.playbook(who.company) == []

    ok = coaching.approve(who, sid, {"answer": "Yes, 25-year panel warranty."})
    assert ok["status"] == "approved"
    assert len(store.playbook(who.company)) == 1


def test_coaching_reject_after_approve_and_concurrent_reject(store: CloudStore) -> None:
    who = _admin(store)
    coaching = CoachingStore(store)
    sid_a = _make_ratings_suggestion(store, who, topic="warranty")
    sid_b = _make_ratings_suggestion(store, who, topic="installation")
    assert sid_a != sid_b

    approved = coaching.approve(who, sid_a, {"answer": "Yes, covered."})
    assert approved["status"] == "approved"
    with pytest.raises(CloudError) as err:
        coaching.reject(who, sid_a)
    assert err.value.code == "not_found"

    barrier = threading.Barrier(2)

    def attempt_reject() -> dict[str, Any] | CloudError:
        barrier.wait()
        try:
            return coaching.reject(who, sid_b)
        except CloudError as exc:
            return exc

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = [f.result() for f in (pool.submit(attempt_reject), pool.submit(attempt_reject))]

    successes = [r for r in results if isinstance(r, dict)]
    errors = [r for r in results if isinstance(r, CloudError)]
    assert len(successes) == 1
    assert successes[0] == {"id": sid_b, "status": "rejected"}
    assert len(errors) == 1
    assert errors[0].code == "not_found"

    with pytest.raises(CloudError) as approve_err:
        coaching.approve(who, sid_b, {"answer": "Too late."})
    assert approve_err.value.code == "not_found"
    assert len(store.playbook(who.company)) == 1


def test_concurrent_answer_escalation_add_to_playbook_inserts_one_row(store: CloudStore) -> None:
    who = _admin(store)
    esc_id, created = store.add_escalation(who, "Do you allow pets?")
    assert created is True
    barrier = threading.Barrier(2)

    def attempt() -> str | CloudError:
        barrier.wait()
        try:
            store.answer_escalation(who, esc_id, "Yes, up to two pets.", add=True)
        except CloudError as exc:
            return exc
        return "ok"

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = [f.result() for f in (pool.submit(attempt), pool.submit(attempt))]

    oks = [r for r in results if r == "ok"]
    errors = [r for r in results if isinstance(r, CloudError)]
    assert len(oks) == 1
    assert len(errors) == 1
    assert errors[0].code == "conflict"

    entries = store.playbook(who.company)
    assert len(entries) == 1
    assert entries[0]["question"] == "Do you allow pets?"
    assert entries[0]["answer"] == "Yes, up to two pets."

    esc = store._q("SELECT status FROM escalations WHERE id = ?", (esc_id,))[0]
    assert esc["status"] == "added"
    audits = [
        r["action"]
        for r in store._q("SELECT action FROM audit WHERE company_id = ?", (who.company,))
    ]
    assert audits.count("playbook.add") == 1
    assert audits.count("escalation.added") == 1


def test_answer_escalation_missing_and_resolved_guards(store: CloudStore) -> None:
    who = _admin(store)
    with pytest.raises(CloudError) as missing_err:
        store.answer_escalation(who, "missing-id", "Yes.", add=True)
    assert missing_err.value.code == "not_found"

    esc_answered, _ = store.add_escalation(who, "Can we pay quarterly?")
    store.answer_escalation(who, esc_answered, "Yes, with 5% deposit.", add=False)
    with pytest.raises(CloudError) as answered_err:
        store.answer_escalation(who, esc_answered, "Yes, with 5% deposit.", add=True)
    assert answered_err.value.code == "conflict"

    esc_dismissed, _ = store.add_escalation(who, "Background noise?")
    store.dismiss_escalation(who, esc_dismissed)
    with pytest.raises(CloudError) as dismissed_err:
        store.answer_escalation(who, esc_dismissed, "Ignore.", add=True)
    assert dismissed_err.value.code == "conflict"
    assert store.playbook(who.company) == []


def test_http_concurrent_suggestion_approve_and_escalation_answer(
    client: TestClient, store: CloudStore, sign_up: SignUp
) -> None:
    signup = sign_up(company="Alpha", email="admin@alpha.test")
    auth = signup["auth"]
    company_id = signup["company"]["id"]
    before_count = len(client.get("/api/v1/playbook", headers=auth).json()["entries"])

    esc1 = client.post(
        "/api/v1/escalations", json={"question": "Do you allow pets?"}, headers=auth
    ).json()["id"]
    esc_barrier = threading.Barrier(2)

    def answer_twice() -> Any:
        esc_barrier.wait()
        return client.post(
            f"/api/v1/escalations/{esc1}/answer",
            json={"answer": "Yes, up to two pets.", "add_to_playbook": True},
            headers=auth,
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        esc_resps = [f.result() for f in (pool.submit(answer_twice), pool.submit(answer_twice))]

    assert sorted(r.status_code for r in esc_resps) == [200, 409]
    conflict_resp = next(r for r in esc_resps if r.status_code == 409)
    assert conflict_resp.json()["code"] == "conflict"

    esc2 = client.post(
        "/api/v1/escalations", json={"question": "Do you ship to Oman?"}, headers=auth
    ).json()["id"]
    ans2 = client.post(
        f"/api/v1/escalations/{esc2}/answer",
        json={"answer": "Yes, within five days.", "add_to_playbook": False},
        headers=auth,
    )
    assert ans2.status_code == 200
    assert (
        client.post(
            f"/api/v1/escalations/{esc2}/answer",
            json={"answer": "Yes, within five days.", "add_to_playbook": True},
            headers=auth,
        ).status_code
        == 409
    )

    suggestions = client.get("/api/v1/playbook/suggestions", headers=auth).json()["items"]
    assert len(suggestions) == 1
    sid = suggestions[0]["id"]
    sug_barrier = threading.Barrier(2)

    def approve_twice() -> Any:
        sug_barrier.wait()
        return client.post(f"/api/v1/playbook/suggestions/{sid}/approve", json={}, headers=auth)

    with ThreadPoolExecutor(max_workers=2) as pool:
        sug_resps = [f.result() for f in (pool.submit(approve_twice), pool.submit(approve_twice))]

    assert sorted(r.status_code for r in sug_resps) == [200, 404]
    reject_after = client.post(f"/api/v1/playbook/suggestions/{sid}/reject", headers=auth)
    assert reject_after.status_code == 404

    pb = client.get("/api/v1/playbook", headers=auth).json()["entries"]
    questions = [e["question"] for e in pb]
    assert questions.count("Do you allow pets?") == 1
    assert questions.count("Do you ship to Oman?") == 1
    assert len(pb) == before_count + 2
    assert len(store.playbook(company_id)) == before_count + 2


def test_add_entry_uses_shared_insert_path_and_preserves_enriched_fields(store: CloudStore) -> None:
    who = _admin(store)
    entry_id = store.add_entry(
        who,
        {
            "question": "How long is onboarding?",
            "answer": "Onboarding finishes within three business days.",
            "tags": ["onboarding", "timeline"],
            "details": "Includes CRM sync and team training.",
            "follow_up": "Share your preferred kickoff date.",
            "kind": "product",
        },
        ip="127.0.0.1",
    )
    entries = store.playbook(who.company)
    assert len(entries) == 1
    assert entries[0]["id"] == entry_id
    assert entries[0]["tags"] == ["onboarding", "timeline"]
    assert entries[0]["details"] == "Includes CRM sync and team training."
    assert entries[0]["follow_up"] == "Share your preferred kickoff date."
    assert entries[0]["kind"] == "product"
    audits = store._q("SELECT action, detail, ip FROM audit WHERE company_id = ?", (who.company,))
    assert any(
        a["action"] == "playbook.add"
        and a["detail"] == "How long is onboarding?"
        and a["ip"] == "127.0.0.1"
        for a in audits
    )
