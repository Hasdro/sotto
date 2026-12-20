"""Selling verticals (D-158, M-005): roles (R3), tenant isolation (R3), audit, bundle, flag (R7)."""

from __future__ import annotations

from typing import Any

import pytest
from starlette.testclient import TestClient

from sotto_worker.cloud.store import CloudStore
from sotto_worker.cloud.verticals import VerticalsStore
from tests.cloud.conftest import PASSWORD, SignUp

API = "/api/v1/verticals"
ZOHO: dict[str, Any] = {
    "name": "Zoho",
    "description": "Zoho One and Zoho CRM for growing sales teams.",
    "metadata": [{"key": "Who buys", "value": "Head of sales"}],
    "prompt": "Ask what CRM they use today before any feature talk.",
}


def _member(client: TestClient, s: dict[str, Any], role: str) -> dict[str, str]:
    domain = s["user"]["email"].split("@")[1]
    email = f"{role}@{domain}"
    r = client.post(
        "/api/v1/team", json={"email": email, "name": role, "role": role}, headers=s["auth"]
    )
    temp = r.json()["temporary_password"]
    token = client.post("/api/v1/auth/login", json={"email": email, "password": temp}).json()[
        "token"
    ]
    auth = {"authorization": f"Bearer {token}"}
    client.post(
        "/api/v1/auth/password", json={"current": temp, "new": PASSWORD + role}, headers=auth
    )
    return auth


def _audit(store: CloudStore, company_id: str) -> list[str]:
    rows = store._q(
        "SELECT action FROM audit WHERE company_id = ? AND action LIKE 'vertical.%' ORDER BY rowid",
        (company_id,),
    )
    return [str(r["action"]) for r in rows]


def test_a_fresh_company_has_no_verticals_and_its_bundle_ships_an_empty_list(
    client: TestClient, sign_up: SignUp
) -> None:
    s = sign_up()
    assert client.get(API, headers=s["auth"]).json() == {"verticals": []}
    assert client.get("/api/v1/bundle", headers=s["auth"]).json()["verticals"] == []


def test_admin_and_manager_write_agent_only_reads(
    client: TestClient, sign_up: SignUp, store: CloudStore
) -> None:
    s = sign_up()
    manager = _member(client, s, "manager")
    agent = _member(client, s, "agent")

    r = client.post(API, json=ZOHO, headers=manager)
    assert r.status_code == 201, r.text
    v = r.json()
    assert v["name"] == "Zoho"
    assert v["archived"] is False
    assert v["metadata"] == ZOHO["metadata"]
    r = client.post(API, json={**ZOHO, "name": "Gallabox"}, headers=s["auth"])
    assert r.status_code == 201, r.text

    # The agent reads the active list and nothing else.
    listed = client.get(API, headers=agent).json()["verticals"]
    assert [x["name"] for x in listed] == ["Zoho", "Gallabox"]
    refused = [
        client.post(API, json={**ZOHO, "name": "Mine"}, headers=agent),
        client.patch(f"{API}/{v['id']}", json={"prompt": "x"}, headers=agent),
        client.delete(f"{API}/{v['id']}", headers=agent),
        client.get(f"{API}?all=1", headers=agent),
    ]
    for r in refused:
        assert r.status_code == 403, r.text
        assert r.json()["code"] == "forbidden"
    assert [x["name"] for x in client.get(API, headers=agent).json()["verticals"]] == [
        "Zoho",
        "Gallabox",
    ]
    assert client.get(API, headers=agent).json()["verticals"][0]["prompt"] == ZOHO["prompt"]

    # Edit, archive, restore: each is audited.
    r = client.patch(f"{API}/{v['id']}", json={"prompt": "New steer."}, headers=manager)
    assert r.status_code == 200
    assert r.json()["prompt"] == "New steer."
    r = client.delete(f"{API}/{v['id']}", headers=manager)
    assert r.status_code == 200
    assert r.json()["archived"] is True
    assert [x["name"] for x in client.get(API, headers=agent).json()["verticals"]] == ["Gallabox"]
    every = client.get(f"{API}?all=1", headers=manager).json()["verticals"]
    assert [(x["name"], x["archived"]) for x in every] == [("Gallabox", False), ("Zoho", True)]
    bundle = client.get("/api/v1/bundle", headers=agent).json()
    assert [x["name"] for x in bundle["verticals"]] == ["Gallabox"]
    r = client.patch(f"{API}/{v['id']}", json={"archived": False}, headers=s["auth"])
    assert r.status_code == 200
    assert r.json()["archived"] is False
    assert _audit(store, s["company"]["id"]) == [
        "vertical.created",
        "vertical.created",
        "vertical.updated",
        "vertical.archived",
        "vertical.restored",
    ]


def test_limits_are_enforced_on_the_server(client: TestClient, sign_up: SignUp) -> None:
    s = sign_up()
    h = s["auth"]
    bad: list[dict[str, Any]] = [
        {**ZOHO, "name": ""},
        {**ZOHO, "name": "n" * 61},
        {**ZOHO, "description": "d" * 201},
        {**ZOHO, "prompt": "p" * 1201},
        {**ZOHO, "metadata": [{"key": "k", "value": "v"}] * 13},
        {**ZOHO, "metadata": [{"key": "", "value": "v"}]},
        {**ZOHO, "metadata": "not a list"},
    ]
    for body in bad:
        r = client.post(API, json=body, headers=h)
        assert r.status_code == 400, body
        assert r.json()["code"] == "invalid"
    ok = {**ZOHO, "name": "n" * 60, "prompt": "p" * 1200}
    ok["metadata"] = [{"key": f"k{i}", "value": "v"} for i in range(12)]
    assert client.post(API, json=ok, headers=h).status_code == 201
    vid = client.get(API, headers=h).json()["verticals"][0]["id"]
    assert client.patch(f"{API}/{vid}", json={}, headers=h).status_code == 400


def test_company_b_cannot_read_insert_update_or_archive_company_a_verticals(
    client: TestClient, sign_up: SignUp, store: CloudStore
) -> None:
    a = sign_up("Alpha", "admin@a.test")
    b = sign_up("Beta", "admin@b.test")
    va = client.post(API, json=ZOHO, headers=a["auth"]).json()
    hb = b["auth"]

    # Read: neither the list, the archived list nor the bundle shows A's row.
    assert client.get(API, headers=hb).json()["verticals"] == []
    assert client.get(f"{API}?all=1", headers=hb).json()["verticals"] == []
    assert client.get("/api/v1/bundle", headers=hb).json()["verticals"] == []
    # Update / archive A's row by id: not found, and A's row is unchanged.
    r = client.patch(f"{API}/{va['id']}", json={"prompt": "hijack"}, headers=hb)
    assert r.status_code == 404
    assert r.json()["code"] == "not_found"
    r = client.delete(f"{API}/{va['id']}", headers=hb)
    assert r.status_code == 404
    mine = client.get(API, headers=a["auth"]).json()["verticals"]
    assert [(x["prompt"], x["archived"]) for x in mine] == [(ZOHO["prompt"], False)]
    # Insert: a company_id in the body is ignored; the row lands in B only.
    r = client.post(API, json={**ZOHO, "name": "B's", "company_id": a["company"]["id"]}, headers=hb)
    assert r.status_code == 201
    assert [x["name"] for x in client.get(API, headers=a["auth"]).json()["verticals"]] == ["Zoho"]
    assert [x["name"] for x in client.get(API, headers=hb).json()["verticals"]] == ["B's"]
    # The store itself refuses a cross-company id too.
    rows = store._q("SELECT company_id FROM verticals WHERE id = ?", (va["id"],))
    assert rows[0]["company_id"] == a["company"]["id"]
    assert _audit(store, b["company"]["id"]) == ["vertical.created"]


def test_off_by_org_hides_verticals_and_refuses_routes(client: TestClient, sign_up: SignUp) -> None:
    s = sign_up()
    h = s["auth"]
    assert client.post(API, json=ZOHO, headers=h).status_code == 201
    r = client.put("/api/v1/company/features/call_verticals", json={"enabled": False}, headers=h)
    assert r.status_code == 200, r.text
    assert client.get("/api/v1/bundle", headers=h).json()["verticals"] == []
    r = client.get(API, headers=h)
    assert r.json()["code"] == "feature_unavailable"
    assert r.json()["state"] == "off_by_org"
    assert client.post(API, json=ZOHO, headers=h).json()["code"] == "feature_unavailable"


def test_seed_upsert_is_idempotent_and_restores_archived(store: CloudStore) -> None:
    company_id, _ = store.signup(
        company="AGN IT Services", name="Admin", email="admin@agnitservices.test", password=PASSWORD
    )
    v = VerticalsStore(store)
    items = [ZOHO, {**ZOHO, "name": "Gallabox"}]
    assert v.upsert_seed(company_id, items) == {"added": 2, "updated": 0}
    assert v.upsert_seed(company_id, items) == {"added": 0, "updated": 0}
    assert v.upsert_seed(company_id, [{**ZOHO, "prompt": "v2"}]) == {"added": 0, "updated": 1}
    with store._tx() as db:
        db.execute("UPDATE verticals SET archived = 1 WHERE name = 'Gallabox'")
    assert v.upsert_seed(company_id, items) == {"added": 0, "updated": 2}
    assert v.upsert_seed(company_id, items) == {"added": 0, "updated": 0}
    active = v.active(company_id)
    assert [x["name"] for x in active] == ["Zoho", "Gallabox"]
    assert active[0]["prompt"] == ZOHO["prompt"]


# --- seed + CLI (D-158, D-161, D-162) -----------------------------------------------------------
def test_agn_it_services_seed_has_three_verticals_within_limits_and_no_prices() -> None:
    import re

    import yaml

    from sotto_worker.cloud.verticals.store import clean_vertical
    from sotto_worker.runtime import SEED

    path = SEED / "verticals" / "agn-it-services.yaml"
    raw = path.read_text(encoding="utf-8")
    assert "AGN IT Services" in raw
    assert ("zyl" + "ker") not in raw.lower()
    items = yaml.safe_load(raw)
    assert [i["name"] for i in items] == ["Zoho", "Gallabox", "Claude Lab"]
    forbidden = re.compile(
        r"[$€£₹]|\bAED\b|\d+\s*%|\bSLA\b|\b20\d\d\b|\bper (month|user|seat)\b"
        r"|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)(?:uary|ruary|ch|il|e|y|ust|tember|ober|ember)?\b"
        r"|\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:day|sday|nesday|rsday|urday)?\b",
        re.IGNORECASE,
    )
    for item in items:
        clean_vertical(item)  # raises on any over-limit field
        text = " ".join([item["description"], item["prompt"], str(item["metadata"])])
        # No prices, discounts, SLAs or dates (suggest.md: only the playbook states those).
        assert not forbidden.search(text), item["name"]

    claude_lab = items[2]
    claude_text = " ".join(
        [claude_lab["description"], claude_lab["prompt"], str(claude_lab["metadata"])]
    )
    assert not re.search(r"\d", claude_text)
    keys = {m["key"] for m in claude_lab["metadata"]}
    assert {
        "Who buys",
        "Goal",
        "Must not sell",
        "Contact order",
        "CLOSER call steps",
        "Top objections",
        "WhatsApp opener",
        "WhatsApp follow-ups",
        "After-they-pay checklist",
        "Bring-a-Friend script",
        "Existing-prospect invite",
    } <= keys
    assert "Saeeda covers that at the end of the Lab" in claude_text


def test_agn_it_services_playbook_seed_is_valid_plain_english_and_complete() -> None:
    import re

    import yaml

    from sotto_worker.cloud.repositories.playbook import PlaybookRepository
    from sotto_worker.runtime import SEED

    path = SEED / "verticals" / "agn-it-services-playbook.yaml"
    raw = path.read_text(encoding="utf-8")
    assert "AGN IT Services" in raw
    assert ("zyl" + "ker") not in raw.lower()
    entries = yaml.safe_load(raw)
    assert isinstance(entries, list)
    assert len(entries) >= 20

    banned = (
        "as an ai",
        "good question",
        "great question",
        "certainly",
        "kindly",
        "i appreciate",
        "i hope this helps",
        "let me confirm that and send it to you today",
        "happy to",
    )
    questions: set[str] = set()
    for entry in entries:
        q, a, tags, _details, _follow_up, _kind = PlaybookRepository._entry_enriched(dict(entry))
        assert q not in questions, f"duplicate question: {q}"
        questions.add(q)
        assert "claude lab" in tags
        words = a.split()
        assert len(words) <= 25, f"answer too long ({len(words)} words): {a}"
        sentences = [s for s in re.split(r"[.!?]+", a.strip()) if s.strip()]
        assert len(sentences) <= 2, f"more than 2 sentences: {a}"
        low = a.lower()
        for phrase in banned:
            assert phrase not in low, f"banned phrase {phrase!r} in: {a}"

    joined = "\n".join(f"{e['question']}\n{e['answer']}\n{e.get('details', '')}" for e in entries)
    for fact in (
        "AED 99",
        "15 paid seats",
        "Tuesday 24 November",
        "DIFC AI Campus",
        "AED 1,499",
        "Saeeda covers that at the end of the Lab",
        "100 personal WhatsApp messages",
        "CLOSER",
        "Bring-a-Friend",
        "Lab Paid",
    ):
        assert fact in joined, f"missing expected playbook fact: {fact}"


def test_cli_adds_agn_it_services_verticals_and_playbook_once_and_nobody_else(
    tmp_path: Any, monkeypatch: Any, capsys: Any
) -> None:
    import os

    from sotto_worker.cloud import __main__ as cli

    monkeypatch.setenv("SOTTO_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("SOTTO_SECRET_KEY", "k" * 40)
    store = cli.open_store(os.environ)
    agn, _ = store.signup(
        company="AGN IT Services", name="Admin", email="admin@agnitservices.test", password=PASSWORD
    )
    other, _ = store.signup(company="Acme", name="A", email="a@acme.test", password=PASSWORD)
    store.add_examples(
        agn, [{"question": "Starter Q?", "answer": "Starter short answer.", "tags": ["example"]}]
    )
    store.close()

    assert cli.main(["add-verticals", "--company", "AGN IT Services"]) == 0
    first_out = capsys.readouterr().out
    assert "3 verticals added, 0 updated; 26 playbook entries added, 0 updated" in first_out

    assert cli.main(["add-verticals", "--company", "agn it services"]) == 0
    second_out = capsys.readouterr().out
    assert "0 verticals added, 0 updated; 0 playbook entries added, 0 updated" in second_out

    check = cli.open_store(os.environ)
    try:
        v = VerticalsStore(check)
        assert [x["name"] for x in v.active(agn)] == ["Zoho", "Gallabox", "Claude Lab"]
        assert v.active(other) == []
        agn_pb = check.playbook(agn)
        assert len(agn_pb) == 27  # 1 starter example preserved + 26 seeded Claude Lab entries
        assert any(e["question"] == "Starter Q?" for e in agn_pb)
        assert check.playbook(other) == []
        assert cli.main(["add-verticals", "--company", "Acme"]) == 1  # no seed file: nothing added
        assert cli.main(["add-verticals", "--company", "Nobody"]) == 1
        assert v.active(other) == []
        assert check.playbook(other) == []
    finally:
        check.close()


def test_restore_and_seed_respect_the_active_cap(store: CloudStore) -> None:
    from sotto_worker.cloud.store import CloudError, Principal
    from sotto_worker.cloud.verticals.store import MAX_PER_COMPANY

    company_id, user_id = store.signup(
        company="Capco", name="C", email="c@capco.test", password=PASSWORD
    )
    who = Principal(
        user_id=user_id,
        company_id=company_id,
        role="admin",
        device_id=None,
        email="c@capco.test",
        name="C",
    )
    v = VerticalsStore(store)
    first = v.create(who, {**ZOHO, "name": "v0"})
    for i in range(1, MAX_PER_COMPANY):
        v.create(who, {**ZOHO, "name": f"v{i}"})
    v.archive(who, first["id"])
    v.create(who, {**ZOHO, "name": "replacement"})  # back at the cap
    with pytest.raises(CloudError, match="archive one first"):
        v.update(who, first["id"], {"archived": False})
    with pytest.raises(CloudError, match="archive one first"):
        v.upsert_seed(company_id, [{**ZOHO, "name": "v0"}])
    with pytest.raises(CloudError, match="archive one first"):
        v.create(who, {**ZOHO, "name": "one more"})
    assert len(v.active(company_id)) == MAX_PER_COMPANY


def test_cli_refuses_a_company_name_that_is_not_a_plain_slug(
    tmp_path: Any, monkeypatch: Any
) -> None:
    import os

    from sotto_worker.cloud import __main__ as cli

    monkeypatch.setenv("SOTTO_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("SOTTO_SECRET_KEY", "k" * 40)
    store = cli.open_store(os.environ)
    store.signup(
        company="../verticals/agn-it-services", name="X", email="x@x.test", password=PASSWORD
    )
    assert cli.main(["add-verticals", "--company", "../verticals/agn-it-services"]) == 1
    assert store._q("SELECT COUNT(*) AS n FROM verticals")[0]["n"] == 0
