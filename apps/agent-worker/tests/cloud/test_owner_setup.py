"""Setup guide (SS-311, D-146): the Fix links are real routes, each card's status is the real
state, and Test it claims only what it checked."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx
import pytest
from starlette.testclient import TestClient

from sotto_worker.cloud.app import CloudConfig, create_cloud_app
from sotto_worker.cloud.bundle import Seed
from sotto_worker.cloud.owner import setup as owner_setup
from sotto_worker.cloud.store import CloudStore, now_ms
from tests.cloud.conftest import ORIGIN, OWNER_EMAIL, OWNER_PASSWORD, SignUp

OWNER_DIR = Path(owner_setup.__file__).parent
STANDALONE_PAGES = {"/owner/logs.html", "/owner/local-models.html"}
H = {"origin": ORIGIN}
# The keys the four live stages use by default (seed/models/default.yaml).
LIVE_KEYS = {
    "GROQ_API_KEY": "groq",
    "GEMINI_API_KEY": "gemini",
    "ASSEMBLYAI_API_KEY": "assemblyai",
    "SPEECHMATICS_API_KEY": "speechmatics",
}


def _console_views() -> set[str]:
    html = (OWNER_DIR / "index.html").read_text(encoding="utf-8")
    return set(re.findall(r'<button type="button" data-view="([a-z]+)"', html))


def _steps(store: CloudStore, seed: Seed) -> dict[str, dict[str, Any]]:
    return {str(s["id"]): s for s in owner_setup.owner_setup_steps(store, seed)}


# --- Fix links and wording (SS-311) ------------------------------------------------------------
def test_every_fix_href_is_a_console_view_or_a_real_page(store: CloudStore, seed: Seed) -> None:
    views = _console_views()
    assert {"providers", "companies"} <= views
    for step in owner_setup.owner_setup_steps(store, seed):
        href = step.get("fix_href")
        if href is None:
            continue
        m = re.fullmatch(r"/owner#v-([a-z]+)", str(href))
        assert m is not None or href in STANDALONE_PAGES, f"{step['id']}: {href}"
        if m is not None:
            assert m.group(1) in views, f"{step['id']}: unknown view {href}"


def test_every_card_that_can_fail_has_a_fix_link(store: CloudStore, seed: Seed) -> None:
    steps = _steps(store, seed)
    assert steps["providers"]["fix_href"] == "/owner#v-providers"
    assert steps["companies"]["fix_href"] == "/owner#v-companies"
    assert steps["local_models"]["fix_href"] == "/owner/local-models.html"


def test_company_status_uses_the_plan_word_not_active(
    store: CloudStore, seed: Seed, sign_up: SignUp
) -> None:
    assert _steps(store, seed)["companies"]["status"] == "Companies: none yet"
    sign_up("Alpha Co", "admin@alpha.test")
    status = str(_steps(store, seed)["companies"]["status"])
    assert "Trial" in status
    assert "active" not in status.lower()


# --- Providers card: the check covers what its text names (defect 3) ---------------------------
def _save_key(store: CloudStore, env: str, *, tested: bool | None = True) -> None:
    """A platform key row as the Providers view leaves it; `tested` None = never tested."""
    with store._tx() as db:
        db.execute(
            "INSERT INTO platform_keys(key_env, ciphertext, updated_at, tested_at, test_ok,"
            " test_detail) VALUES (?,?,?,?,?,?)",
            (
                env,
                b"x",
                now_ms(),
                None if tested is None else now_ms(),
                None if tested is None else int(tested),
                "" if tested is None else ("2 models available" if tested else "answered 401"),
            ),
        )


def test_the_providers_text_names_the_four_stages_the_check_covers(
    store: CloudStore, seed: Seed
) -> None:
    card = _steps(store, seed)["providers"]
    assert owner_setup.PROVIDER_STAGES == ("suggest", "suggest_backup", "stt", "stt_backup")
    assert card["recommended_default"] == "Main + backup LLM and STT, each with a working AGN key"
    assert card["ok"] is False
    assert card["status"] == "Providers: not set up"
    assert [line.split(":")[0] for line in card["detail"]] == [
        "Live suggestion (main)",
        "Live suggestion (backup)",
        "Speech-to-text (main)",
        "Speech-to-text (backup)",
    ]


def test_one_unrelated_key_does_not_pass_the_providers_card(store: CloudStore, seed: Seed) -> None:
    _save_key(store, "OPENROUTER_API_KEY")
    card = _steps(store, seed)["providers"]
    assert card["ok"] is False
    assert card["status"] == "Providers: not set up"
    assert "✓" not in card["status"]


def test_the_providers_card_passes_only_when_all_four_stages_have_a_working_key(
    store: CloudStore, seed: Seed
) -> None:
    _save_key(store, "GROQ_API_KEY")
    card = _steps(store, seed)["providers"]
    assert card["ok"] is False
    assert card["status"] == "Providers: 1 of 4 stages ready"
    assert "Live suggestion (backup): no Google Gemini key" in card["detail"]
    for env in ("GEMINI_API_KEY", "ASSEMBLYAI_API_KEY", "SPEECHMATICS_API_KEY"):
        _save_key(store, env)
    card = _steps(store, seed)["providers"]
    assert card["ok"] is True
    assert card["status"] == "Providers: main + backup LLM and STT ready ✓"
    assert "Live suggestion (main): Groq key works" in card["detail"]


def test_a_failed_or_untested_key_is_not_ready(store: CloudStore, seed: Seed) -> None:
    _save_key(store, "GROQ_API_KEY")
    _save_key(store, "GEMINI_API_KEY", tested=False)
    _save_key(store, "ASSEMBLYAI_API_KEY", tested=None)
    _save_key(store, "SPEECHMATICS_API_KEY")
    card = _steps(store, seed)["providers"]
    assert card["ok"] is False
    assert card["status"] == "Providers: 2 of 4 stages ready"
    assert "Live suggestion (backup): Google Gemini key failed its last test" in card["detail"]
    assert "Speech-to-text (main): AssemblyAI key saved, not tested yet" in card["detail"]


def test_the_providers_card_follows_the_platform_route(store: CloudStore, seed: Seed) -> None:
    for env in LIVE_KEYS:
        _save_key(store, env)
    assert _steps(store, seed)["providers"]["ok"] is True
    # The owner moves the backup STT to Deepgram: its key is now the one that counts.
    with store._tx() as db:
        db.execute(
            "INSERT INTO platform_routes(stage, provider_id, model, updated_at) VALUES (?,?,?,?)",
            ("stt_backup", "deepgram", "nova-3", now_ms()),
        )
    card = _steps(store, seed)["providers"]
    assert card["ok"] is False
    assert "Speech-to-text (backup): no Deepgram key" in card["detail"]
    # Deepgram has no test address: a saved key is as far as anyone can check.
    _save_key(store, "DEEPGRAM_API_KEY", tested=None)
    card = _steps(store, seed)["providers"]
    assert card["ok"] is True
    assert "Speech-to-text (backup): Deepgram key saved (this vendor has no test)" in card["detail"]


# --- Local models card: the real policy state (defect 2) ---------------------------------------
def _policy(store: CloudStore, company_id: str, *, text: bool, backup: bool) -> None:
    with store._tx() as db:
        db.execute(
            "INSERT INTO local_model_company_policy(company_id, text_enabled, voice_enabled,"
            " allow_cloud_backup, updated_at) VALUES (?,?,?,?,?)",
            (company_id, int(text), 0, int(backup), now_ms()),
        )


def test_local_models_off_everywhere_is_the_recommended_default(
    store: CloudStore, seed: Seed, sign_up: SignUp
) -> None:
    sign_up("Alpha Co", "admin@alpha.test")
    card = _steps(store, seed)["local_models"]
    assert card["ok"] is True
    assert card["status"] == "Local models: off for every company ✓"


def test_local_models_on_with_cloud_backup_passes(
    store: CloudStore, seed: Seed, sign_up: SignUp
) -> None:
    cid = str(sign_up("Alpha Co", "admin@alpha.test")["company"]["id"])
    _policy(store, cid, text=True, backup=True)
    card = _steps(store, seed)["local_models"]
    assert card["ok"] is True
    assert card["status"] == "Local models: on for 1 company, cloud backup on ✓"


def test_local_models_on_without_cloud_backup_fails(
    store: CloudStore, seed: Seed, sign_up: SignUp
) -> None:
    cid = str(sign_up("Alpha Co", "admin@alpha.test")["company"]["id"])
    other = str(sign_up("Beta Co", "admin@beta.test")["company"]["id"])
    _policy(store, cid, text=True, backup=False)
    _policy(store, other, text=False, backup=False)  # backup off, but nothing local: fine
    card = _steps(store, seed)["local_models"]
    assert card["ok"] is False
    assert card["status"] == "Local models: cloud backup off for 1 company"
    assert card["detail"] == ["Alpha Co: local models on, cloud backup off"]


def test_a_user_override_counts_as_local_models_on(
    store: CloudStore, seed: Seed, sign_up: SignUp
) -> None:
    body = sign_up("Alpha Co", "admin@alpha.test")
    cid, uid = str(body["company"]["id"]), str(body["user"]["id"])
    _policy(store, cid, text=False, backup=False)
    with store._tx() as db:
        db.execute(
            "INSERT INTO obs_user_overrides(company_id, user_id, feature_id, enabled, updated_at)"
            " VALUES (?,?,?,?,?)",
            (cid, uid, "local_models_voice", 1, now_ms()),
        )
    card = _steps(store, seed)["local_models"]
    assert card["ok"] is False
    assert card["detail"] == ["Alpha Co: local models on, cloud backup off"]


# --- Test it: a real check that says what it did (defect 1) ------------------------------------
@dataclass
class Vendors:
    """Records every vendor call the server makes; `fail` names vendors that answer 401."""

    listed: list[str] = field(default_factory=list)
    minted: list[str] = field(default_factory=list)
    fail: set[str] = field(default_factory=set)

    def answer(self, vendor: str) -> None:
        if vendor in self.fail:
            req = httpx.Request("GET", f"https://{vendor}.invalid/")
            raise httpx.HTTPStatusError("401", request=req, response=httpx.Response(401))


@pytest.fixture
def vendors() -> Vendors:
    return Vendors()


@pytest.fixture
def console(store: CloudStore, seed: Seed, vendors: Vendors) -> TestClient:
    async def tester(provider_id: str, _url: str, _key: str) -> list[str]:
        vendors.listed.append(provider_id)
        vendors.answer(provider_id)
        return ["m1", "m2"]

    async def minter(vendor: str, _key: str) -> dict[str, Any]:
        vendors.minted.append(vendor)
        vendors.answer(vendor)
        return {"token": "tmp", "param": "token", "ttl_s": 60}

    config = CloudConfig(
        public_origin=ORIGIN,
        static_dir=None,
        secure_cookies=False,
        stt_minter=minter,
        key_tester=tester,
    )
    c = TestClient(create_cloud_app(config, store, seed), base_url=ORIGIN)
    store.create_owner(OWNER_EMAIL, "Owner", OWNER_PASSWORD)
    c.post("/api/owner/login", json={"email": OWNER_EMAIL, "password": OWNER_PASSWORD}, headers=H)
    r = c.post(
        "/api/owner/password",
        json={"current": OWNER_PASSWORD, "new": OWNER_PASSWORD + "-2"},
        headers=H,
    )
    assert r.status_code == 200, r.text
    return c


def _test_it(console: TestClient, step: str) -> dict[str, Any]:
    r = console.post(f"/api/owner/setup/{step}/test", json={}, headers=H)
    assert r.status_code == 200, r.text
    body: dict[str, Any] = r.json()
    assert "verified" not in str(body).lower()
    return body


def test_test_it_on_providers_tests_each_saved_key_with_its_vendor(
    console: TestClient, vendors: Vendors
) -> None:
    for env in LIVE_KEYS:
        r = console.put(
            f"/api/owner/keys/{env}", json={"value": f"test-{env.lower()}-0123456789"}, headers=H
        )
        assert r.status_code == 200, r.text
    vendors.listed.clear()
    vendors.minted.clear()
    vendors.fail.add("gemini")
    body = _test_it(console, "providers")
    assert sorted(vendors.listed) == ["gemini", "groq"]
    assert sorted(vendors.minted) == ["assemblyai", "speechmatics"]
    assert body["step"]["id"] == "providers"
    assert body["step"]["ok"] is False
    assert (
        "Live suggestion (backup): Google Gemini key failed its last test" in body["step"]["detail"]
    )
    assert body["test"]["ok"] is False
    assert isinstance(body["test"]["at"], int)
    assert body["test"]["summary"] == (
        "Tested 4 saved keys with their vendors: Groq, Google Gemini, AssemblyAI, Speechmatics."
    )
    vendors.fail.clear()
    body = _test_it(console, "providers")
    assert body["step"]["ok"] is True
    assert body["test"]["ok"] is True


def test_test_it_on_providers_with_no_key_calls_no_vendor(
    console: TestClient, vendors: Vendors
) -> None:
    body = _test_it(console, "providers")
    assert vendors.listed == []
    assert vendors.minted == []
    assert body["step"]["ok"] is False
    assert body["test"]["summary"] == "No key is saved for these stages, so no vendor was called."


def test_test_it_names_the_stages_it_could_not_test(console: TestClient, vendors: Vendors) -> None:
    r = console.put(
        "/api/owner/keys/GROQ_API_KEY", json={"value": "test-groq-key-0123456789"}, headers=H
    )
    assert r.status_code == 200, r.text
    vendors.listed.clear()
    body = _test_it(console, "providers")
    assert vendors.listed == ["groq"]
    assert body["test"]["summary"] == (
        "Tested 1 saved key with its vendor: Groq. No key to test for Live suggestion (backup),"
        " Speech-to-text (main), Speech-to-text (backup)."
    )


@pytest.mark.parametrize(
    ("step", "summary"),
    [
        ("call_logs", "Read the saved repo setting again. GitHub was not called."),
        ("local_models", "Read every company's local-model switches and cloud backup again."),
        ("companies", "Counted the companies by plan state again."),
    ],
)
def test_test_it_on_the_other_cards_says_it_only_read_the_settings(
    console: TestClient, vendors: Vendors, step: str, summary: str
) -> None:
    body = _test_it(console, step)
    assert body["step"]["id"] == step
    assert body["test"]["summary"] == summary
    assert body["test"]["ok"] is body["step"]["ok"]
    assert vendors.listed == []
    assert vendors.minted == []


def test_test_it_rejects_an_unknown_step_and_a_non_owner(
    console: TestClient, sign_up: SignUp
) -> None:
    r = console.post("/api/owner/setup/nope/test", json={}, headers=H)
    assert r.status_code == 404
    app_user = sign_up("Alpha Co", "admin@alpha.test")
    anon = TestClient(console.app, base_url=ORIGIN)
    r = anon.post("/api/owner/setup/providers/test", json={}, headers={**H, **app_user["auth"]})
    assert r.status_code in (401, 403)
