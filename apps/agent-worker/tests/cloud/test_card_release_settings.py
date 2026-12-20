"""Company card-release settings (D-165) and rotating holding lines in the bundle (D-166)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient

from sotto_worker.cloud.repositories.companies import (
    CARD_RELEASE_MODES,
    DEFAULT_CARD_RELEASE,
    DEFAULT_CARD_RELEASE_SECONDS,
    MAX_CARD_RELEASE_SECONDS,
    MIN_CARD_RELEASE_SECONDS,
)
from sotto_worker.cloud.store import CloudStore
from sotto_worker.company import CompanyProfile, load_holding_lines
from tests.cloud.conftest import PASSWORD, SignUp


def _member_headers(
    client: TestClient, admin_headers: dict[str, str], email: str, role: str
) -> dict[str, str]:
    pw = client.post(
        "/api/v1/team",
        json={"email": email, "name": role.title(), "role": role},
        headers=admin_headers,
    ).json()["temporary_password"]
    tok = client.post("/api/v1/auth/login", json={"email": email, "password": pw}).json()["token"]
    headers = {"authorization": f"Bearer {tok}"}
    client.post("/api/v1/auth/password", json={"current": pw, "new": PASSWORD}, headers=headers)
    return headers


def test_admin_can_get_and_put_card_release_settings_and_audit_log_records_changes(
    client: TestClient, sign_up: SignUp, store: CloudStore
) -> None:
    s = sign_up("ReleaseCo", "admin@release.test")
    h = s["auth"]
    cid = s["company"]["id"]

    # Defaults in bundle before any setting is stored
    bundle0 = client.get("/api/v1/bundle", headers=h).json()
    assert bundle0["company"]["card_release"] == DEFAULT_CARD_RELEASE == "got_it"
    assert bundle0["company"]["card_release_seconds"] == DEFAULT_CARD_RELEASE_SECONDS == 30
    expected_lines = load_holding_lines()
    assert bundle0["company"]["holding_lines"] == {k: list(v) for k, v in expected_lines.items()}
    assert len(bundle0["company"]["holding_lines"]["en"]) >= 4
    assert len(bundle0["company"]["holding_lines"]["ar"]) >= 4

    # Admin sets timeout mode and boundary seconds (10, 30, 120)
    for seconds in (MIN_CARD_RELEASE_SECONDS, 30, MAX_CARD_RELEASE_SECONDS):
        r = client.put(
            "/api/v1/company/settings",
            json={"card_release": "timeout", "card_release_seconds": seconds},
            headers=h,
        )
        assert r.status_code == 200, r.text
        got = client.get("/api/v1/company/settings", headers=h).json()["settings"]
        assert got["card_release"] == "timeout"
        assert got["card_release_seconds"] == seconds

    # Switch back to got_it and confirm bundle reflects stored values
    r2 = client.put(
        "/api/v1/company/settings",
        json={"card_release": "got_it", "card_release_seconds": 45},
        headers=h,
    )
    assert r2.status_code == 200
    bundle1 = client.get("/api/v1/bundle", headers=h).json()
    assert bundle1["company"]["card_release"] == "got_it"
    assert bundle1["company"]["card_release_seconds"] == 45
    assert set(CARD_RELEASE_MODES) == {"got_it", "timeout"}

    # Audit log records setting_key, previous_value, and new_value
    audits = [
        a
        for a in store.owner_audit(cid)
        if a.get("action") == "settings" and "card_release" in str(a.get("setting_key") or "")
    ]
    assert len(audits) == 4
    latest = audits[0]
    assert latest["setting_key"] == "card_release,card_release_seconds"
    assert '"card_release": "timeout"' in str(latest["previous_value"])
    assert '"card_release_seconds": 120' in str(latest["previous_value"])
    assert '"card_release": "got_it"' in str(latest["new_value"])
    assert '"card_release_seconds": 45' in str(latest["new_value"])


@pytest.mark.parametrize(
    "payload",
    [
        {"card_release": "auto"},
        {"card_release": ""},
        {"card_release": 1},
        {"card_release": True},
        {"card_release_seconds": 9},
        {"card_release_seconds": 121},
        {"card_release_seconds": 0},
        {"card_release_seconds": -5},
        {"card_release_seconds": True},
        {"card_release_seconds": False},
        {"card_release_seconds": "30"},
        {"card_release_seconds": 30.5},
    ],
)
def test_invalid_card_release_values_are_rejected(
    client: TestClient, sign_up: SignUp, payload: dict[str, Any]
) -> None:
    h = sign_up("BadValCo", "admin@badval.test")["auth"]
    r = client.put("/api/v1/company/settings", json=payload, headers=h)
    assert r.status_code == 400


@pytest.mark.parametrize("role", ["agent", "manager"])
def test_non_admin_cannot_read_or_update_card_release_settings(
    client: TestClient, sign_up: SignUp, role: str
) -> None:
    admin_h = sign_up("RoleCo", "admin@role.test")["auth"]
    member_h = _member_headers(client, admin_h, f"{role}@role.test", role)
    assert client.get("/api/v1/company/settings", headers=member_h).status_code == 403
    assert (
        client.put(
            "/api/v1/company/settings",
            json={"card_release": "timeout", "card_release_seconds": 20},
            headers=member_h,
        ).status_code
        == 403
    )


def test_card_release_settings_are_tenant_isolated(client: TestClient, sign_up: SignUp) -> None:
    ha = sign_up("AlphaCo", "admin@alphaco.test")["auth"]
    hb = sign_up("BetaCo", "admin@betaco.test")["auth"]

    assert (
        client.put(
            "/api/v1/company/settings",
            json={"card_release": "timeout", "card_release_seconds": 75},
            headers=ha,
        ).status_code
        == 200
    )

    b_settings = client.get("/api/v1/company/settings", headers=hb).json()["settings"]
    assert "card_release" not in b_settings
    assert "card_release_seconds" not in b_settings

    b_bundle = client.get("/api/v1/bundle", headers=hb).json()
    assert b_bundle["company"]["card_release"] == "got_it"
    assert b_bundle["company"]["card_release_seconds"] == 30

    a_bundle = client.get("/api/v1/bundle", headers=ha).json()
    assert a_bundle["company"]["card_release"] == "timeout"
    assert a_bundle["company"]["card_release_seconds"] == 75


def test_load_holding_lines_fallbacks_and_custom_profile_yaml(tmp_path: Path) -> None:
    # Missing YAML falls back to built-in plain EN/AR defaults.
    missing = load_holding_lines(tmp_path / "empty-seed")
    assert missing["en"] == ("I'm not sure. Let me check and tell you.",)
    assert missing["ar"] == ("ما أنا متأكد. خلّني أتأكد وأرجع لك.",)

    # Malformed YAML (non-mapping variants) falls back cleanly.
    bad_dir = tmp_path / "bad-seed" / "cards"
    bad_dir.mkdir(parents=True)
    (bad_dir / "holding_lines.yaml").write_text(
        "version: 1\nvariants: not-a-map\n", encoding="utf-8"
    )
    malformed = load_holding_lines(tmp_path / "bad-seed")
    assert malformed == missing

    # Custom holding_line in YAML is honored without overriding with seed variants.
    custom_path = tmp_path / "custom.yaml"
    custom_path.write_text(
        "company_id: c1\nname: Custom\ntone: brief\ncall_goal: close\n"
        "holding_line: {en: Let me confirm.}\nescalation_label: {en: Check}\n",
        encoding="utf-8",
    )
    custom_profile = CompanyProfile.load(custom_path)
    assert custom_profile.holding_lines == {}
    assert custom_profile.holding_line == {"en": "Let me confirm."}

    # Explicit holding_lines in YAML are normalized into tuples.
    explicit_path = tmp_path / "explicit.yaml"
    explicit_path.write_text(
        "company_id: c2\nname: Explicit\ntone: brief\ncall_goal: close\n"
        "holding_line: {en: Fallback.}\n"
        "holding_lines:\n  en: [Line one., Line two.]\n"
        "escalation_label: {en: Check}\n",
        encoding="utf-8",
    )
    explicit_profile = CompanyProfile.load(explicit_path)
    assert explicit_profile.holding_lines == {"en": ("Line one.", "Line two.")}
