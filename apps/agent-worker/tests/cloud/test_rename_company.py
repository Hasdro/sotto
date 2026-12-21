"""Tests for rename-company CLI, idempotent seed upserts, and add-verticals companion playbooks."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import pytest
import yaml

from sotto_worker.cloud import __main__ as cli
from sotto_worker.cloud.db import CloudError, Principal, now_ms
from sotto_worker.cloud.store import CloudStore
from sotto_worker.cloud.verticals import VerticalsStore
from tests.cloud.conftest import PASSWORD


@pytest.fixture
def cli_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setenv("SOTTO_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("SOTTO_SECRET_KEY", "k" * 40)
    monkeypatch.delenv("SOTTO_PUBLIC_ORIGIN", raising=False)
    return tmp_path


def _admin_principal(company_id: str, user_id: str, email: str, name: str = "Admin") -> Principal:
    return Principal(
        user_id=user_id,
        company_id=company_id,
        role="admin",
        device_id=None,
        email=email,
        name=name,
    )


def _audit_actions(store: CloudStore, company_id: str, prefix: str) -> list[dict[str, Any]]:
    rows = store._q(
        "SELECT action, detail, setting_key, previous_value, new_value FROM audit"
        " WHERE company_id = ? AND action LIKE ? ORDER BY id",
        (company_id, f"{prefix}%"),
    )
    return [dict(r) for r in rows]


# --- rename-company ------------------------------------------------------------------------------


def test_rename_company_preserves_id_relations_and_other_companies(
    cli_env: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    store = cli.open_store(os.environ)
    try:
        old_cid, old_uid = store.signup(
            company="OldCo", name="Ada", email="ada@oldco.test", password=PASSWORD
        )
        other_cid, other_uid = store.signup(
            company="OtherCo", name="Ben", email="ben@otherco.test", password=PASSWORD
        )
        old_admin = _admin_principal(old_cid, old_uid, "ada@oldco.test", "Ada")
        other_admin = _admin_principal(other_cid, other_uid, "ben@otherco.test", "Ben")

        agent_id, _ = store.invite(old_admin, "rep@oldco.test", "Rep", "agent")
        v_store = VerticalsStore(store)
        old_v = v_store.create(
            old_admin,
            {
                "name": "Managed IT",
                "description": "Day-to-day IT support.",
                "metadata": [{"key": "Buyer", "value": "Operations lead"}],
                "prompt": "Ask about current ticket volume.",
            },
        )
        other_v = v_store.create(
            other_admin,
            {"name": "Other Vertical", "description": "Unrelated.", "metadata": [], "prompt": ""},
        )
        old_pb_id = store.add_entry(
            old_admin,
            {
                "question": "How fast is onboarding?",
                "answer": "Most teams go live within five business days.",
                "tags": ["onboarding"],
                "details": "Includes kickoff call and admin setup.",
                "follow_up": "When do you want your team live?",
                "kind": "faq",
            },
        )
        other_pb_id = store.add_entry(
            other_admin,
            {"question": "Other Q?", "answer": "Other A.", "tags": ["other"]},
        )
        call_id, _ = store.report_usage(
            old_admin,
            {
                "started_at": now_ms(),
                "duration_s": 120,
                "cards": 3,
                "playbook_cards": 1,
                "ai_cards": 2,
                "holding_lines": 0,
                "escalations": 0,
            },
            "web",
        )
    finally:
        store.close()

    code = cli.main(["rename-company", "--from", "OldCo", "--to", "AGN IT Services"])
    assert code == 0
    out = capsys.readouterr().out
    assert f"renamed 'OldCo' to 'AGN IT Services' ({old_cid})" in out

    check = cli.open_store(os.environ)
    try:
        assert check.company_by_name("AGN IT Services") == old_cid
        assert check.company_by_name("OldCo") is None
        assert str(check.company_row(old_cid)["name"]) == "AGN IT Services"
        assert str(check.company_row(other_cid)["name"]) == "OtherCo"

        user_ids = {
            str(r["id"]) for r in check._q("SELECT id FROM users WHERE company_id = ?", (old_cid,))
        }
        assert user_ids == {old_uid, agent_id}

        active_verticals = VerticalsStore(check).active(old_cid)
        assert [v["id"] for v in active_verticals] == [old_v["id"]]
        assert [v["id"] for v in VerticalsStore(check).active(other_cid)] == [other_v["id"]]

        assert [e["id"] for e in check.playbook(old_cid)] == [old_pb_id]
        assert [e["id"] for e in check.playbook(other_cid)] == [other_pb_id]

        usage_ids = [
            str(r["id"]) for r in check._q("SELECT id FROM usage WHERE company_id = ?", (old_cid,))
        ]
        assert usage_ids == [f"{old_cid}:{call_id}"]
    finally:
        check.close()


def test_rename_company_writes_structured_audit_visible_to_owner_and_company(
    cli_env: Path,
) -> None:
    store = cli.open_store(os.environ)
    try:
        cid, uid = store.signup(
            company="OldCo", name="Ada", email="ada@oldco.test", password=PASSWORD
        )
    finally:
        store.close()

    assert cli.main(["rename-company", "--from", "OldCo", "--to", "NewCo"]) == 0

    check = cli.open_store(os.environ)
    try:
        owner_rows = check.owner_audit(company_id=cid, action="company.renamed", exact=True)
        assert len(owner_rows) == 1
        row = owner_rows[0]
        assert row["action"] == "company.renamed"
        assert row["company_id"] == cid
        assert row["detail"] == "OldCo -> NewCo"
        assert row["setting_key"] == "name"
        assert row["previous_value"] == "OldCo"
        assert row["new_value"] == "NewCo"

        admin = _admin_principal(cid, uid, "ada@oldco.test", "Ada")
        company_rows = [r for r in check.company_audit(admin) if r["action"] == "company.renamed"]
        assert len(company_rows) == 1
        crow = company_rows[0]
        assert crow["detail"] == "OldCo -> NewCo"
        assert crow["setting_key"] == "name"
        assert crow["previous_value"] == "OldCo"
        assert crow["new_value"] == "NewCo"
    finally:
        check.close()


def test_rename_company_second_run_is_idempotent_noop(
    cli_env: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    store = cli.open_store(os.environ)
    try:
        cid, _ = store.signup(
            company="OldCo", name="Ada", email="ada@oldco.test", password=PASSWORD
        )
    finally:
        store.close()

    assert cli.main(["rename-company", "--from", "OldCo", "--to", "NewCo"]) == 0
    capsys.readouterr()

    store = cli.open_store(os.environ)
    try:
        with store._tx() as db:
            db.execute("UPDATE companies SET updated_at = 1000000 WHERE id = ?", (cid,))
    finally:
        store.close()

    assert cli.main(["rename-company", "--from", "OldCo", "--to", "NewCo"]) == 0
    out = capsys.readouterr().out
    assert f"no change: company is already named 'NewCo' ({cid})" in out

    # Case-insensitive re-run when source is gone is also a safe no-op.
    assert cli.main(["rename-company", "--from", "OldCo", "--to", "newco"]) == 0
    assert "no change" in capsys.readouterr().out

    check = cli.open_store(os.environ)
    try:
        row = check.company_row(cid)
        assert str(row["name"]) == "NewCo"
        assert int(row["updated_at"]) == 1_000_000
        assert len(_audit_actions(check, cid, "company.renamed")) == 1
    finally:
        check.close()


def test_rename_company_identical_name_and_case_only_change(
    cli_env: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    store = cli.open_store(os.environ)
    try:
        cid, _ = store.signup(
            company="oldco", name="Ada", email="ada@oldco.test", password=PASSWORD
        )
        with store._tx() as db:
            db.execute("UPDATE companies SET updated_at = 1000000 WHERE id = ?", (cid,))
    finally:
        store.close()

    # Exact match is an idempotent no-op with 0 DB writes and 0 audit rows.
    assert cli.main(["rename-company", "--from", "oldco", "--to", "oldco"]) == 0
    assert f"no change: company is already named 'oldco' ({cid})" in capsys.readouterr().out

    check = cli.open_store(os.environ)
    try:
        assert int(check.company_row(cid)["updated_at"]) == 1_000_000
        assert _audit_actions(check, cid, "company.renamed") == []
    finally:
        check.close()

    # Case-only change on the same company renames display casing and audits it.
    assert cli.main(["rename-company", "--from", "oldco", "--to", "OldCo"]) == 0
    assert f"renamed 'oldco' to 'OldCo' ({cid})" in capsys.readouterr().out

    check = cli.open_store(os.environ)
    try:
        row = check.company_row(cid)
        assert str(row["name"]) == "OldCo"
        assert int(row["updated_at"]) > 1_000_000
        audits = _audit_actions(check, cid, "company.renamed")
        assert len(audits) == 1
        assert audits[0]["previous_value"] == "oldco"
        assert audits[0]["new_value"] == "OldCo"
    finally:
        check.close()


def test_rename_company_refuses_collision_including_case_insensitive(
    cli_env: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    store = cli.open_store(os.environ)
    try:
        cid_a, _ = store.signup(
            company="OldCo", name="Ada", email="ada@oldco.test", password=PASSWORD
        )
        cid_b, _ = store.signup(
            company="NewCo", name="Ben", email="ben@newco.test", password=PASSWORD
        )
        with store._tx() as db:
            db.execute("UPDATE companies SET updated_at = 1000000")
    finally:
        store.close()

    for target in ("NewCo", "newco"):
        assert cli.main(["rename-company", "--from", "OldCo", "--to", target]) == 1
        err = capsys.readouterr().err
        assert "already exists" in err

    check = cli.open_store(os.environ)
    try:
        assert str(check.company_row(cid_a)["name"]) == "OldCo"
        assert str(check.company_row(cid_b)["name"]) == "NewCo"
        assert int(check.company_row(cid_a)["updated_at"]) == 1_000_000
        assert int(check.company_row(cid_b)["updated_at"]) == 1_000_000
        assert _audit_actions(check, cid_a, "company.renamed") == []
        assert _audit_actions(check, cid_b, "company.renamed") == []
    finally:
        check.close()


def test_rename_company_refuses_missing_invalid_and_ambiguous(
    cli_env: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    store = cli.open_store(os.environ)
    try:
        cid_1, _ = store.signup(company="DupCo", name="A", email="a@dup1.test", password=PASSWORD)
        cid_2, _ = store.signup(company="dupco", name="B", email="b@dup2.test", password=PASSWORD)
    finally:
        store.close()

    # Neither source nor target exists.
    assert cli.main(["rename-company", "--from", "GhostCo", "--to", "FreshCo"]) == 1
    assert "no single company named 'GhostCo'" in capsys.readouterr().err

    # Blank source or target, or target > 120 chars.
    assert cli.main(["rename-company", "--from", "   ", "--to", "FreshCo"]) == 1
    assert "required" in capsys.readouterr().err

    assert cli.main(["rename-company", "--from", "DupCo", "--to", "   "]) == 1
    assert "required" in capsys.readouterr().err

    assert cli.main(["rename-company", "--from", "DupCo", "--to", "x" * 121]) == 1
    assert "120" in capsys.readouterr().err

    # Ambiguous source (>1 matching rows).
    assert cli.main(["rename-company", "--from", "DupCo", "--to", "UniqueCo"]) == 1
    assert "multiple companies" in capsys.readouterr().err

    # Missing source with ambiguous target (>1 matching target rows).
    assert cli.main(["rename-company", "--from", "GhostCo", "--to", "DupCo"]) == 1
    assert "no single company named 'GhostCo'" in capsys.readouterr().err

    check = cli.open_store(os.environ)
    try:
        assert str(check.company_row(cid_1)["name"]) == "DupCo"
        assert str(check.company_row(cid_2)["name"]) == "dupco"
        assert _audit_actions(check, cid_1, "company.renamed") == []
        assert _audit_actions(check, cid_2, "company.renamed") == []
    finally:
        check.close()


# --- VerticalsStore.upsert_seed true idempotency -------------------------------------------------


def test_verticals_upsert_seed_is_truly_idempotent(store: CloudStore) -> None:
    cid_a, uid_a = store.signup(
        company="AlphaCo", name="A", email="a@alpha.test", password=PASSWORD
    )
    cid_b, uid_b = store.signup(company="BetaCo", name="B", email="b@beta.test", password=PASSWORD)
    admin_a = _admin_principal(cid_a, uid_a, "a@alpha.test", "A")
    admin_b = _admin_principal(cid_b, uid_b, "b@beta.test", "B")

    v = VerticalsStore(store)
    custom = v.create(admin_a, {"name": "Custom", "description": "Keep me."})
    other = v.create(admin_b, {"name": "Cloud", "description": "Beta only."})

    seed_items: list[dict[str, Any]] = [
        {
            "name": "Cloud",
            "description": "Managed cloud infrastructure.",
            "metadata": [{"key": "Buyer", "value": "IT Director"}],
            "prompt": "Ask about current workloads.",
        },
        {
            "name": "Security",
            "description": "Endpoint and email security.",
            "metadata": [{"key": "Buyer", "value": "CISO"}],
            "prompt": "Ask what security stack is deployed.",
        },
    ]

    assert v.upsert_seed(cid_a, seed_items) == {"added": 2, "updated": 0}
    assert len(_audit_actions(store, cid_a, "vertical.seeded")) == 1

    # Record ids, created_at, and backdate updated_at to verify no-op does not write.
    rows_before = {
        str(r["name"]): (str(r["id"]), int(r["created_at"]))
        for r in store._q(
            "SELECT id, name, created_at FROM verticals WHERE company_id = ?", (cid_a,)
        )
    }
    with store._tx() as db:
        db.execute("UPDATE verticals SET updated_at = 1000000 WHERE company_id = ?", (cid_a,))

    assert v.upsert_seed(cid_a, seed_items) == {"added": 0, "updated": 0}
    assert len(_audit_actions(store, cid_a, "vertical.seeded")) == 1
    for r in store._q("SELECT updated_at FROM verticals WHERE company_id = ?", (cid_a,)):
        assert int(r["updated_at"]) == 1_000_000

    # Edit one vertical: only that row updates in place, preserving id and created_at.
    edited = [{**seed_items[0], "prompt": "Ask about cloud regions first."}, seed_items[1]]
    assert v.upsert_seed(cid_a, edited) == {"added": 0, "updated": 1}
    assert len(_audit_actions(store, cid_a, "vertical.seeded")) == 2
    rows_after = {
        str(r["name"]): (str(r["id"]), int(r["created_at"]), int(r["updated_at"]))
        for r in store._q(
            "SELECT id, name, created_at, updated_at FROM verticals WHERE company_id = ?",
            (cid_a,),
        )
    }
    assert rows_after["Cloud"][:2] == rows_before["Cloud"]
    assert rows_after["Cloud"][2] > 1_000_000
    assert rows_after["Security"][2] == 1_000_000
    assert rows_after["Custom"][0] == custom["id"]
    assert rows_after["Custom"][2] == 1_000_000

    # Archiving one vertical and re-seeding restores only the archived row.
    v.archive(admin_a, rows_after["Security"][0])
    with store._tx() as db:
        db.execute(
            "UPDATE verticals SET updated_at = 1000000 WHERE company_id = ? AND name = 'Cloud'",
            (cid_a,),
        )
    assert v.upsert_seed(cid_a, edited) == {"added": 0, "updated": 1}
    assert {x["name"] for x in v.active(cid_a)} == {"Custom", "Cloud", "Security"}
    cloud_row = store._q(
        "SELECT updated_at FROM verticals WHERE company_id = ? AND name = 'Cloud'", (cid_a,)
    )[0]
    assert int(cloud_row["updated_at"]) == 1_000_000

    # Other company's vertical with the same name is untouched.
    beta_verticals = v.active(cid_b)
    assert len(beta_verticals) == 1
    assert beta_verticals[0]["id"] == other["id"]
    assert beta_verticals[0]["description"] == "Beta only."


# --- PlaybookRepository.upsert_seed --------------------------------------------------------------


def test_playbook_upsert_seed_idempotent_in_place_and_isolated(store: CloudStore) -> None:
    cid_a, uid_a = store.signup(
        company="AlphaCo", name="A", email="a@alpha.test", password=PASSWORD
    )
    cid_b, uid_b = store.signup(company="BetaCo", name="B", email="b@beta.test", password=PASSWORD)
    admin_a = _admin_principal(cid_a, uid_a, "a@alpha.test", "A")
    admin_b = _admin_principal(cid_b, uid_b, "b@beta.test", "B")

    # Pre-existing example and custom entries on AlphaCo, plus an entry on BetaCo.
    store.add_examples(
        cid_a,
        [{"question": "Example question?", "answer": "Example short answer.", "tags": ["ex"]}],
    )
    custom_id = store.add_entry(
        admin_a,
        {"question": "Custom question?", "answer": "Custom short answer.", "tags": ["custom"]},
    )
    beta_id = store.add_entry(
        admin_b,
        {"question": "Do you support migrations?", "answer": "Beta original.", "tags": ["beta"]},
    )

    seed_items: list[dict[str, Any]] = [
        {
            "question": "Do you support migrations?",
            "answer": "Yes, our engineers plan and run zero-downtime cutovers.",
            "tags": ["migration", "delivery"],
            "details": "Includes staged dry run and rollback plan.",
            "follow_up": "Which systems need to move first?",
            "kind": "product",
        },
        {
            "question": "We already have an IT vendor.",
            "answer": "We often start alongside an existing vendor on one focused project.",
            "tags": ["objection"],
            "kind": "objection",
        },
    ]

    assert store.repos.playbook.upsert_seed(cid_a, seed_items) == {"added": 2, "updated": 0}
    audits = _audit_actions(store, cid_a, "playbook.seeded")
    assert len(audits) == 1
    assert audits[0]["detail"] == "2 added, 0 updated"

    by_q = {e["question"]: e for e in store.playbook(cid_a)}
    assert set(by_q) == {
        "Example question?",
        "Custom question?",
        "Do you support migrations?",
        "We already have an IT vendor.",
    }
    mig_id = by_q["Do you support migrations?"]["id"]
    obj_id = by_q["We already have an IT vendor."]["id"]
    assert (
        by_q["Do you support migrations?"]["details"]
        == "Includes staged dry run and rollback plan."
    )
    assert by_q["Do you support migrations?"]["follow_up"] == "Which systems need to move first?"
    assert by_q["Do you support migrations?"]["kind"] == "product"
    assert by_q["We already have an IT vendor."]["details"] == ""
    assert by_q["We already have an IT vendor."]["follow_up"] == ""
    assert by_q["We already have an IT vendor."]["kind"] == "objection"

    # Backdate updated_at and re-run identical items: 0 added, 0 updated, 0 writes, 0 new audits.
    with store._tx() as db:
        db.execute("UPDATE playbook SET updated_at = 1000000 WHERE company_id = ?", (cid_a,))

    assert store.repos.playbook.upsert_seed(cid_a, seed_items) == {"added": 0, "updated": 0}
    assert len(_audit_actions(store, cid_a, "playbook.seeded")) == 1
    for entry in store.playbook(cid_a):
        assert entry["updated_at"] == 1_000_000

    # Empty seed list is also a no-op with no audit row.
    assert store.repos.playbook.upsert_seed(cid_a, []) == {"added": 0, "updated": 0}
    assert len(_audit_actions(store, cid_a, "playbook.seeded")) == 1

    # Edit one entry: updates in place preserving id; untouched rows keep updated_at.
    edited = [
        {**seed_items[0], "answer": "Yes, we run full migrations with zero planned downtime."},
        seed_items[1],
    ]
    assert store.repos.playbook.upsert_seed(cid_a, edited) == {"added": 0, "updated": 1}
    assert len(_audit_actions(store, cid_a, "playbook.seeded")) == 2

    by_q_after = {e["question"]: e for e in store.playbook(cid_a)}
    assert by_q_after["Do you support migrations?"]["id"] == mig_id
    assert (
        by_q_after["Do you support migrations?"]["answer"]
        == "Yes, we run full migrations with zero planned downtime."
    )
    assert by_q_after["Do you support migrations?"]["updated_at"] > 1_000_000
    assert by_q_after["We already have an IT vendor."]["id"] == obj_id
    assert by_q_after["We already have an IT vendor."]["updated_at"] == 1_000_000
    assert by_q_after["Custom question?"]["id"] == custom_id
    assert by_q_after["Custom question?"]["updated_at"] == 1_000_000
    assert by_q_after["Example question?"]["updated_at"] == 1_000_000

    # Other company is completely untouched.
    beta_entries = store.playbook(cid_b)
    assert len(beta_entries) == 1
    assert beta_entries[0]["id"] == beta_id
    assert beta_entries[0]["answer"] == "Beta original."

    # Up-front validation rejects bad entries before touching the database.
    with pytest.raises(CloudError, match="kind must be one of"):
        store.repos.playbook.upsert_seed(
            cid_a,
            [
                {"question": "Valid new Q?", "answer": "Short ok."},
                {"question": "Bad kind Q?", "answer": "Short.", "kind": "invalid"},
            ],
        )
    assert "Valid new Q?" not in {e["question"] for e in store.playbook(cid_a)}


# --- add-verticals with companion playbook -------------------------------------------------------


def test_add_verticals_with_companion_playbook_and_idempotency(
    cli_env: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    seed_dir = cli_env / "seed-verticals"
    seed_dir.mkdir()
    verticals_file = seed_dir / "agn-it-services.yaml"
    playbook_file = seed_dir / "agn-it-services-playbook.yaml"
    solo_file = seed_dir / "soloco.yaml"

    verticals_data: list[dict[str, Any]] = [
        {
            "name": "Zoho",
            "description": "CRM and business apps rollout.",
            "metadata": [{"key": "Buyer", "value": "Sales Director"}],
            "prompt": "Ask what tools they use today.",
        },
        {
            "name": "Managed IT",
            "description": "Proactive IT operations and helpdesk.",
            "metadata": [{"key": "Buyer", "value": "COO"}],
            "prompt": "Ask about downtime pain points.",
        },
    ]
    playbook_data: list[dict[str, Any]] = [
        {
            "question": "How long does Zoho rollout take?",
            "answer": "Standard CRM rollout completes in two to four weeks.",
            "tags": ["zoho", "timeline"],
            "details": "Depends on data cleanup and custom integrations.",
            "follow_up": "How many users are moving onto Zoho?",
            "kind": "product",
        },
        {
            "question": "Do you handle local support?",
            "answer": "Yes, our engineers cover remote and onsite support.",
            "tags": ["support"],
            "kind": "faq",
        },
    ]
    verticals_file.write_text(yaml.safe_dump(verticals_data), encoding="utf-8")
    playbook_file.write_text(yaml.safe_dump(playbook_data), encoding="utf-8")
    solo_file.write_text(yaml.safe_dump([verticals_data[0]]), encoding="utf-8")

    store = cli.open_store(os.environ)
    try:
        agn_cid, _ = store.signup(
            company="AGN IT Services", name="Admin", email="admin@agn.test", password=PASSWORD
        )
        other_cid, _ = store.signup(
            company="OtherCo", name="Other", email="other@other.test", password=PASSWORD
        )
        solo_cid, _ = store.signup(
            company="SoloCo", name="Solo", email="solo@solo.test", password=PASSWORD
        )
    finally:
        store.close()

    # First run: adds both verticals and companion playbook entries.
    assert cli.add_verticals_cmd(os.environ, "AGN IT Services", seed_dir=seed_dir) == 0
    out = capsys.readouterr().out
    assert (
        "2 verticals added, 0 updated; 2 playbook entries added, 0 updated for AGN IT Services"
        in out
    )

    store = cli.open_store(os.environ)
    try:
        v_ids_before = {v["name"]: v["id"] for v in VerticalsStore(store).active(agn_cid)}
        pb_ids_before = {e["question"]: e["id"] for e in store.playbook(agn_cid)}
        assert set(v_ids_before) == {"Zoho", "Managed IT"}
        assert set(pb_ids_before) == {
            "How long does Zoho rollout take?",
            "Do you handle local support?",
        }
        assert VerticalsStore(store).active(other_cid) == []
        assert store.playbook(other_cid) == []
        with store._tx() as db:
            db.execute("UPDATE verticals SET updated_at = 1000000 WHERE company_id = ?", (agn_cid,))
            db.execute("UPDATE playbook SET updated_at = 1000000 WHERE company_id = ?", (agn_cid,))
    finally:
        store.close()

    # Second run (identical files): 0 added, 0 updated for both, no updated_at bump.
    assert cli.add_verticals_cmd(os.environ, "AGN IT Services", seed_dir=seed_dir) == 0
    out = capsys.readouterr().out
    assert (
        "0 verticals added, 0 updated; 0 playbook entries added, 0 updated for AGN IT Services"
        in out
    )

    store = cli.open_store(os.environ)
    try:
        for v in VerticalsStore(store).active(agn_cid):
            assert v["updated_at"] == 1_000_000
        for e in store.playbook(agn_cid):
            assert e["updated_at"] == 1_000_000
    finally:
        store.close()

    # Third run after editing one vertical and one playbook entry: updates only those in place.
    verticals_data[0]["description"] = "End-to-end Zoho CRM and Zoho One implementation."
    playbook_data[1]["answer"] = "Yes, our engineers provide both remote and onsite support."
    verticals_file.write_text(yaml.safe_dump(verticals_data), encoding="utf-8")
    playbook_file.write_text(yaml.safe_dump(playbook_data), encoding="utf-8")

    assert cli.add_verticals_cmd(os.environ, "AGN IT Services", seed_dir=seed_dir) == 0
    out = capsys.readouterr().out
    assert (
        "0 verticals added, 1 updated; 0 playbook entries added, 1 updated for AGN IT Services"
        in out
    )

    store = cli.open_store(os.environ)
    try:
        v_after = {v["name"]: v for v in VerticalsStore(store).active(agn_cid)}
        pb_after = {e["question"]: e for e in store.playbook(agn_cid)}
        assert v_after["Zoho"]["id"] == v_ids_before["Zoho"]
        assert v_after["Zoho"]["updated_at"] > 1_000_000
        assert v_after["Managed IT"]["updated_at"] == 1_000_000

        assert (
            pb_after["Do you handle local support?"]["id"]
            == pb_ids_before["Do you handle local support?"]
        )
        assert pb_after["Do you handle local support?"]["updated_at"] > 1_000_000
        assert pb_after["How long does Zoho rollout take?"]["updated_at"] == 1_000_000

        assert VerticalsStore(store).active(other_cid) == []
        assert store.playbook(other_cid) == []
    finally:
        store.close()

    # Company with only <slug>.yaml (no companion playbook): prints the short message.
    assert cli.add_verticals_cmd(os.environ, "SoloCo", seed_dir=seed_dir) == 0
    solo_out = capsys.readouterr().out
    assert "1 verticals added, 0 updated for SoloCo" in solo_out
    assert "playbook" not in solo_out

    store = cli.open_store(os.environ)
    try:
        assert [v["name"] for v in VerticalsStore(store).active(solo_cid)] == ["Zoho"]
        assert store.playbook(solo_cid) == []
    finally:
        store.close()


def test_add_verticals_cmd_rejects_unknown_company_bad_slug_and_missing_seed(
    cli_env: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    seed_dir = cli_env / "seed-verticals"
    seed_dir.mkdir()
    (seed_dir / "multi-space-co.yaml").write_text(
        yaml.safe_dump([{"name": "IT", "description": "Support."}]), encoding="utf-8"
    )

    store = cli.open_store(os.environ)
    try:
        store.signup(company="../escape", name="E", email="e@esc.test", password=PASSWORD)
        store.signup(company="NoSeedCo", name="N", email="n@noseed.test", password=PASSWORD)
        ms_cid, _ = store.signup(
            company="Multi   Space\tCo", name="M", email="m@multi.test", password=PASSWORD
        )
    finally:
        store.close()

    assert cli.add_verticals_cmd(os.environ, "MissingCo", seed_dir=seed_dir) == 1
    assert "no single company" in capsys.readouterr().err

    assert cli.add_verticals_cmd(os.environ, "../escape", seed_dir=seed_dir) == 1
    assert "no seed verticals" in capsys.readouterr().err

    assert cli.add_verticals_cmd(os.environ, "NoSeedCo", seed_dir=seed_dir) == 1
    assert "noseedco.yaml" in capsys.readouterr().err

    # Multiple whitespace characters collapse into single hyphens in the seed slug.
    assert cli.add_verticals_cmd(os.environ, "Multi   Space\tCo", seed_dir=seed_dir) == 0
    assert "1 verticals added, 0 updated for Multi   Space\tCo" in capsys.readouterr().out

    check = cli.open_store(os.environ)
    try:
        assert [v["name"] for v in VerticalsStore(check).active(ms_cid)] == ["IT"]
    finally:
        check.close()
