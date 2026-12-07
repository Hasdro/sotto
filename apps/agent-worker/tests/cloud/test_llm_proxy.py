"""SEC-01 / SEC-06 / ARCH-01: every cloud LLM call goes through POST /api/v1/llm/stream. The bundle
carries no vendor key; each authorization, entitlement, spend and call-ownership check runs
before any upstream request starts; the server writes the spend ledger itself."""

from __future__ import annotations

import dataclasses
import json
import time
from typing import Any

import httpx2
import pytest
from starlette.testclient import TestClient

from sotto_worker.cloud.app import CloudConfig, create_cloud_app, route_is_server_safe
from sotto_worker.cloud.bundle import Seed
from sotto_worker.cloud.store import CloudStore
from sotto_worker.router import RoutingConfig, StageRoute
from tests.cloud.byo import allow_byo, own_key
from tests.cloud.conftest import ORIGIN, SignUp
from tests.cloud.llm_mock import (
    NO_USAGE_BODY,
    Upstream,
    proxy_client,
)

H = {"origin": ORIGIN}
DEEPSEEK = "sk-ds-" + "p" * 30
GROQ = "gsk_" + "p" * 30
GEMINI = "gem_" + "g" * 30
AAI = "aai-" + "q" * 20
OWN_DEEPSEEK = "sk-ds-" + "o" * 30
URL = "/api/v1/llm/stream"


@pytest.fixture
def upstream() -> Upstream:
    return Upstream()


@pytest.fixture
def client(store: CloudStore, seed: Seed, upstream: Upstream) -> TestClient:
    return proxy_client(store, seed, upstream)


def _platform_keys(owner: TestClient) -> None:
    for env, value in (
        ("DEEPSEEK_API_KEY", DEEPSEEK),
        ("GROQ_API_KEY", GROQ),
        ("GEMINI_API_KEY", GEMINI),
        ("ASSEMBLYAI_API_KEY", AAI),
    ):
        assert (
            owner.put(f"/api/owner/keys/{env}", json={"value": value}, headers=H).status_code == 200
        )


def _start(client: TestClient, s: dict[str, Any], call_id: str = "call-1") -> str:
    r = client.post("/api/v1/calls/start", json={"call_id": call_id}, headers=s["auth"])
    assert r.status_code == 200, r.text
    return call_id


def _payload(stage: str = "context_intake", **extra: Any) -> dict[str, Any]:
    return {
        "stage": stage,
        "system": "sys",
        "messages": [{"role": "user", "content": "hello"}],
        "max_tokens": 100,
        "temperature": 0.2,
        **extra,
    }


def _events(text: str) -> list[str]:
    return [ln[6:] for ln in text.split("\n\n") if ln.startswith("data: ")]


def _ledger(store: CloudStore, company_id: str) -> list[Any]:
    return store._q(
        "SELECT * FROM llm_usage_ledger WHERE company_id = ? ORDER BY created_at", (company_id,)
    )


def _report(
    client: TestClient, s: dict[str, Any], call_id: str, *, duration_s: int = 0, ai_cards: int = 0
) -> None:
    r = client.post(
        "/api/v1/usage",
        json={
            "call_id": call_id,
            "started_at": int(time.time() * 1000) - duration_s * 1000,
            "duration_s": duration_s,
            "cards": ai_cards,
            "playbook_cards": 0,
            "ai_cards": ai_cards,
            "holding_lines": 0,
            "escalations": 0,
        },
        headers=s["auth"],
    )
    assert r.status_code == 200, r.text


# --- the bundle carries no key
def test_bundle_has_no_keys_and_says_it_uses_the_proxy(
    owner: TestClient, sign_up: SignUp, store: CloudStore
) -> None:
    s = sign_up()
    _platform_keys(owner)
    allow_byo(store, s)
    own_key(store, s, "DEEPSEEK_API_KEY", OWN_DEEPSEEK)
    raw = owner.get("/api/v1/bundle", headers=s["auth"])
    b = raw.json()
    assert b["keys"] == {}
    assert b["llm_proxy"] is True
    assert b["v"] == 1
    assert "DEEPSEEK_API_KEY" in b["key_status"]  # names and times only
    for secret in (DEEPSEEK, GROQ, GEMINI, AAI, OWN_DEEPSEEK):
        assert secret not in raw.text


def test_blocked_plan_bundle_has_no_keys_either(
    owner: TestClient, sign_up: SignUp, store: CloudStore
) -> None:
    s = sign_up()
    with store._tx() as db:
        db.execute("UPDATE companies SET suspended = 1 WHERE id = ?", (s["company"]["id"],))
    b = owner.get("/api/v1/bundle", headers=s["auth"]).json()
    assert b["keys"] == {}


# --- the stream itself
def test_stream_follows_the_wire_contract(
    owner: TestClient, sign_up: SignUp, upstream: Upstream
) -> None:
    s = sign_up()
    _platform_keys(owner)
    r = owner.post(URL, json=_payload(), headers=s["auth"])
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/event-stream")
    assert r.headers["cache-control"] == "no-store"
    assert r.headers["x-accel-buffering"] == "no"
    ev = _events(r.text)
    assert [json.loads(e) for e in ev[:-1]] == [
        {"text": "Hel"},
        {"text": "lo"},
        {"usage": {"input_tokens": 100000, "output_tokens": 50000}},
    ]
    assert ev[-1] == "[DONE]"
    assert upstream.last_auth() == f"Bearer {DEEPSEEK}"
    assert DEEPSEEK not in r.text


def test_stream_without_vendor_usage_sends_no_usage_event(
    owner: TestClient, sign_up: SignUp, upstream: Upstream, store: CloudStore
) -> None:
    s = sign_up()
    _platform_keys(owner)
    upstream.body = NO_USAGE_BODY
    ev = _events(owner.post(URL, json=_payload(), headers=s["auth"]).text)
    assert [json.loads(e) for e in ev[:-1]] == [{"text": "Hello there"}]
    rows = _ledger(store, s["company"]["id"])
    assert len(rows) == 1  # estimated from characters when the vendor sent no usage
    assert rows[0]["output_tokens"] >= 1


def test_upstream_failing_midway_ends_with_an_error_event_and_still_books_the_spend(
    owner: TestClient, sign_up: SignUp, upstream: Upstream, store: CloudStore
) -> None:
    s = sign_up()
    _platform_keys(owner)
    upstream.dies = True
    r = owner.post(URL, json=_payload(), headers=s["auth"])
    assert r.status_code == 200
    ev = [json.loads(e) if e != "[DONE]" else e for e in _events(r.text)]
    assert ev == [{"text": "Partial text"}, {"error": "upstream_failed"}, "[DONE]"]
    assert len(_ledger(store, s["company"]["id"])) == 1


def test_request_is_clamped_and_settings_are_filtered(
    owner: TestClient, sign_up: SignUp, upstream: Upstream
) -> None:
    s = sign_up()
    _platform_keys(owner)
    p = _payload(max_tokens=999_999, temperature=9, settings={"reasoning_effort": "high"})
    assert owner.post(URL, json=p, headers=s["auth"]).status_code == 200
    sent = upstream.last_json()
    assert sent["max_tokens"] == 4096
    assert sent["temperature"] == 1.5
    assert sent["reasoning_effort"] == "high"
    p = _payload(max_tokens=-5, temperature=-3)
    assert owner.post(URL, json=p, headers=s["auth"]).status_code == 200
    sent = upstream.last_json()
    assert sent["max_tokens"] == 1
    assert sent["temperature"] == 0.0


@pytest.mark.parametrize("bad", ["model", "base_url", "api_key", "url", "headers"])
def test_settings_allowlist_rejects_everything_else(
    owner: TestClient, sign_up: SignUp, upstream: Upstream, bad: str
) -> None:
    s = sign_up()
    _platform_keys(owner)
    r = owner.post(URL, json=_payload(settings={bad: "x"}), headers=s["auth"])
    assert r.status_code == 400
    assert r.json()["code"] == "invalid"
    assert upstream.requests == []


@pytest.mark.parametrize(
    "patch",
    [
        {"stage": "trigger"},
        {"stage": "nope"},
        {"stage": None},
        {"messages": []},
        {"messages": "hi"},
        {"messages": [{"role": "system", "content": "x"}]},
        {"messages": [{"role": "user", "content": 5}]},
        {"messages": [{"role": "user", "content": "x"}] * 51},
        {"messages": [{"role": "user", "content": "x" * 300_000}]},
        {"system": 5},
        {"max_tokens": "many"},
        {"temperature": True},
        {"settings": "high"},
        {"settings": {"thinking": "x" * 3000}},
    ],
)
def test_malformed_requests_are_refused_before_any_upstream_call(
    owner: TestClient, sign_up: SignUp, upstream: Upstream, patch: dict[str, Any]
) -> None:
    s = sign_up()
    _platform_keys(owner)
    r = owner.post(URL, json={**_payload(), **patch}, headers=s["auth"])
    assert r.status_code in (400, 413), r.text
    assert upstream.requests == []


def test_oversized_body_is_refused(owner: TestClient, sign_up: SignUp, upstream: Upstream) -> None:
    s = sign_up()
    _platform_keys(owner)
    big = _payload(system="x" * (300 * 1024))
    assert owner.post(URL, json=big, headers=s["auth"]).status_code == 413
    assert upstream.requests == []


# --- authorization and entitlement, all before the upstream call
def test_needs_a_session(client: TestClient, upstream: Upstream) -> None:
    assert client.post(URL, json=_payload()).status_code == 401
    assert upstream.requests == []


def test_unapproved_signup_is_refused(
    owner: TestClient, sign_up: SignUp, upstream: Upstream
) -> None:
    s = sign_up(approved=False)
    _platform_keys(owner)
    r = owner.post(URL, json=_payload(), headers=s["auth"])
    assert r.status_code == 402
    assert r.json()["code"] == "plan_blocked"
    assert upstream.requests == []


def test_suspended_company_is_refused_for_every_stage(
    owner: TestClient, sign_up: SignUp, store: CloudStore, upstream: Upstream
) -> None:
    s = sign_up()
    _platform_keys(owner)
    call = _start(owner, s)
    with store._tx() as db:
        db.execute("UPDATE companies SET suspended = 1 WHERE id = ?", (s["company"]["id"],))
    for stage in ("suggest", "context_intake", "summary"):
        r = owner.post(URL, json=_payload(stage, call_id=call), headers=s["auth"])
        assert r.status_code == 402, stage
        assert r.json()["code"] == "plan_blocked"
    assert upstream.requests == []


def test_live_stages_need_minutes_left_but_admin_utilities_do_not(
    owner: TestClient, sign_up: SignUp, store: CloudStore, upstream: Upstream
) -> None:
    s = sign_up()
    _platform_keys(owner)
    call = _start(owner, s)
    with store._tx() as db:
        db.execute("UPDATE companies SET minutes_month = 0 WHERE id = ?", (s["company"]["id"],))
    r = owner.post(URL, json=_payload("suggest", call_id=call), headers=s["auth"])
    assert r.status_code == 402
    assert upstream.requests == []
    assert owner.post(URL, json=_payload("context_intake"), headers=s["auth"]).status_code == 200


def test_feature_gates(owner: TestClient, sign_up: SignUp, upstream: Upstream) -> None:
    s = sign_up()
    _platform_keys(owner)

    def off(feature: str) -> None:
        r = owner.put(
            f"/api/v1/company/features/{feature}", json={"enabled": False}, headers=s["auth"]
        )
        assert r.status_code == 200, r.text

    off("call_state")
    r = owner.post(URL, json=_payload("call_state"), headers=s["auth"])
    assert r.status_code == 403
    assert r.json()["code"] == "feature_unavailable"
    assert r.json()["feature"] == "call_state"

    off("call_review")
    r = owner.post(URL, json=_payload("quality_judge"), headers=s["auth"])
    assert r.status_code == 403
    assert r.json()["feature"] == "call_review"

    # summary needs at least one of the after-call features
    for f in ("follow_up", "learned_instructions", "style_memory", "ai_knowledge"):
        off(f)
    owner.put(
        "/api/v1/company/features/playbook_bootstrap", json={"enabled": False}, headers=s["auth"]
    )
    r = owner.post(URL, json=_payload("summary"), headers=s["auth"])
    assert r.status_code == 403
    assert r.json()["code"] == "feature_unavailable"
    assert upstream.requests == []


def test_summary_is_allowed_with_a_single_after_call_feature(
    owner: TestClient, sign_up: SignUp, upstream: Upstream
) -> None:
    s = sign_up()
    _platform_keys(owner)
    for f in ("call_review", "learned_instructions", "style_memory", "ai_knowledge"):
        owner.put(f"/api/v1/company/features/{f}", json={"enabled": False}, headers=s["auth"])
    owner.put(
        "/api/v1/company/features/playbook_bootstrap", json={"enabled": False}, headers=s["auth"]
    )
    assert (
        owner.post(URL, json=_payload("summary"), headers=s["auth"]).status_code == 200
    )  # follow_up
    assert len(upstream.requests) == 1


# --- call ownership
@pytest.mark.parametrize("stage", ["suggest", "suggest_backup"])
def test_live_stages_need_an_own_registered_call(
    owner: TestClient, sign_up: SignUp, store: CloudStore, upstream: Upstream, stage: str
) -> None:
    a = sign_up("Alpha", "admin@a.test")
    b = sign_up("Beta", "admin@b.test")
    _platform_keys(owner)
    mine = _start(owner, a, "call-a")
    owner.post("/api/v1/calls/start", json={"call_id": "call-b"}, headers=b["auth"])

    def post(who: dict[str, Any], call_id: str | None) -> Any:
        extra = {} if call_id is None else {"call_id": call_id}
        return owner.post(URL, json=_payload(stage, **extra), headers=who["auth"])

    assert post(a, None).status_code == 400  # no call id
    assert post(a, "ghost").status_code == 404  # never registered
    assert post(b, mine).status_code == 404  # another company's call
    assert post(a, "call-b").status_code == 404  # same id space, other company's call
    assert upstream.requests == []
    assert post(a, mine).status_code == 200
    assert len(upstream.requests) == 1


def test_a_colleagues_call_is_not_yours(
    owner: TestClient, sign_up: SignUp, store: CloudStore, upstream: Upstream
) -> None:
    a = sign_up("Alpha", "admin@a.test")
    _platform_keys(owner)
    owner.post(
        "/api/v1/team",
        json={"email": "agent@a.test", "name": "Ag", "role": "agent"},
        headers=a["auth"],
    )
    row = store._q("SELECT id FROM users WHERE email = ?", ("agent@a.test",))[0]
    with store._tx() as db:
        db.execute(
            "INSERT INTO call_starts(id, company_id, user_id, started_at) VALUES (?,?,?,?)",
            (
                f"{a['company']['id']}:theirs",
                a["company"]["id"],
                row["id"],
                int(time.time() * 1000),
            ),
        )
    r = owner.post(URL, json=_payload("suggest", call_id="theirs"), headers=a["auth"])
    assert r.status_code == 404
    assert upstream.requests == []


def test_practice_ids_allowed_on_live_stage_metered_and_rate_limited(
    owner: TestClient, sign_up: SignUp, store: CloudStore, upstream: Upstream
) -> None:
    s = sign_up("PracticeCo", "admin@practiceco.test")
    cid = s["company"]["id"]
    _platform_keys(owner)

    # Missing or bare "practice-" id still rejected without touching upstream.
    for bad in (None, "practice-"):
        body = _payload("suggest") if bad is None else _payload("suggest", call_id=bad)
        r = owner.post(URL, json=body, headers=s["auth"])
        assert r.status_code == 400
        assert r.json()["code"] == "invalid"
    assert upstream.requests == []

    # Unregistered non-practice call id still requires calls/start.
    r_unknown = owner.post(URL, json=_payload("suggest", call_id="real-unknown"), headers=s["auth"])
    assert r_unknown.status_code == 404
    assert upstream.requests == []

    # Valid practice-<id> runs without /api/v1/calls/start and meters LLM usage.
    r_ok = owner.post(URL, json=_payload("suggest", call_id="practice-1"), headers=s["auth"])
    assert r_ok.status_code == 200, r_ok.text
    assert len(upstream.requests) == 1
    rows = store._q(
        "SELECT call_id, stage, input_tokens, output_tokens FROM llm_usage_ledger"
        " WHERE company_id = ?",
        (cid,),
    )
    assert len(rows) == 1
    assert rows[0]["call_id"] == "practice-1"
    assert rows[0]["stage"] == "suggest"

    # Practice rate limit: 20/user pass, 21st gets 429, while real started calls still pass.
    for i in range(2, 21):
        res = owner.post(URL, json=_payload("suggest", call_id=f"practice-{i}"), headers=s["auth"])
        assert res.status_code == 200, (i, res.text)
    r_limited = owner.post(URL, json=_payload("suggest", call_id="practice-21"), headers=s["auth"])
    assert r_limited.status_code == 429
    assert r_limited.json()["code"] == "rate_limited"

    _start(owner, s, "real-after-limit")
    r_real = owner.post(
        URL, json=_payload("suggest", call_id="real-after-limit"), headers=s["auth"]
    )
    assert r_real.status_code == 200, r_real.text


def test_practice_ids_respect_company_suspension(
    owner: TestClient, sign_up: SignUp, store: CloudStore, upstream: Upstream
) -> None:
    s = sign_up("SuspendedPractice", "admin@susppractice.test")
    _platform_keys(owner)
    assert (
        owner.patch(
            f"/api/owner/companies/{s['company']['id']}",
            json={"suspended": True},
            headers=H,
        ).status_code
        == 200
    )
    r = owner.post(URL, json=_payload("suggest", call_id="practice-1"), headers=s["auth"])
    assert r.status_code == 402
    assert upstream.requests == []


# --- rate limit
def test_per_user_rate_limit(owner: TestClient, sign_up: SignUp, upstream: Upstream) -> None:
    s = sign_up()
    _platform_keys(owner)
    codes = [owner.post(URL, json=_payload(), headers=s["auth"]).status_code for _ in range(121)]
    assert codes[:120] == [200] * 120
    assert codes[120] == 429
    assert len(upstream.requests) == 120


# --- keys: BYO isolation and the spend cap
def test_a_byo_key_serves_only_its_own_company(
    owner: TestClient, sign_up: SignUp, store: CloudStore, upstream: Upstream
) -> None:
    a = sign_up("Alpha", "admin@a.test")
    b = sign_up("Beta", "admin@b.test")
    allow_byo(store, a)
    own_key(store, a, "DEEPSEEK_API_KEY", OWN_DEEPSEEK)

    # No platform key at all: B has nothing; A has its own.
    r = owner.post(URL, json=_payload(), headers=b["auth"])
    assert r.status_code == 400
    assert r.json()["code"] == "no_key"
    assert owner.post(URL, json=_payload(), headers=a["auth"]).status_code == 200
    assert upstream.last_auth() == f"Bearer {OWN_DEEPSEEK}"

    _platform_keys(owner)
    assert owner.post(URL, json=_payload(), headers=b["auth"]).status_code == 200
    assert upstream.last_auth() == f"Bearer {DEEPSEEK}"  # B never sees A's key
    assert owner.post(URL, json=_payload(), headers=a["auth"]).status_code == 200
    assert upstream.last_auth() == f"Bearer {OWN_DEEPSEEK}"

    # A BYO key does not work without the BYO entitlement.
    with store._tx() as db:
        db.execute("DELETE FROM company_byo WHERE company_id = ?", (a["company"]["id"],))
    assert owner.post(URL, json=_payload(), headers=a["auth"]).status_code == 200
    assert upstream.last_auth() == f"Bearer {DEEPSEEK}"


def _cap(owner: TestClient, s: dict[str, Any], usd: float | None) -> None:
    cid = s["company"]["id"]
    r = owner.put(f"/api/owner/companies/{cid}/spend-cap", json={"cap_usd": usd}, headers=H)
    assert r.status_code == 200, r.text


def test_cap_withholds_platform_keys_but_not_byo(
    owner: TestClient, sign_up: SignUp, store: CloudStore, upstream: Upstream
) -> None:
    a = sign_up("Alpha", "admin@a.test")
    b = sign_up("Beta", "admin@b.test")
    _platform_keys(owner)
    allow_byo(store, b)
    own_key(store, b, "DEEPSEEK_API_KEY", OWN_DEEPSEEK)
    for s in (a, b):
        # an earlier platform request already used the whole (tiny) budget
        owner.post(URL, json=_payload(), headers=s["auth"])
        _cap(owner, s, 0.000001)
    upstream.requests.clear()

    r = owner.post(URL, json=_payload(), headers=a["auth"])
    assert r.status_code == 402
    assert r.json()["code"] == "plan_blocked"
    assert upstream.requests == []

    assert owner.post(URL, json=_payload(), headers=b["auth"]).status_code == 200
    assert upstream.last_auth() == f"Bearer {OWN_DEEPSEEK}"


def test_ledger_enforces_the_cap_even_when_usage_reports_zero_cards(
    owner: TestClient, sign_up: SignUp, store: CloudStore
) -> None:
    s = sign_up()
    _platform_keys(owner)
    _cap(owner, s, 0.01)
    call = _start(owner, s)
    r = owner.post(URL, json=_payload("suggest", call_id=call), headers=s["auth"])
    assert r.status_code == 200
    rows = _ledger(store, s["company"]["id"])
    assert len(rows) == 1
    row = rows[0]
    assert (row["stage"], row["call_id"], row["key_source"]) == ("suggest", call, "platform")
    assert (row["input_tokens"], row["output_tokens"]) == (100000, 50000)
    assert row["cost_usd"] > 0.01
    _report(owner, s, call, duration_s=0, ai_cards=0)  # a spoofed report cannot erase the cost
    again = owner.post(URL, json=_payload("suggest", call_id=call), headers=s["auth"])
    assert again.status_code == 402
    assert owner.post("/api/v1/stt-token/assemblyai", headers=s["auth"]).status_code == 402


def test_byo_requests_are_booked_at_zero_cost(
    owner: TestClient, sign_up: SignUp, store: CloudStore
) -> None:
    s = sign_up()
    allow_byo(store, s)
    own_key(store, s, "DEEPSEEK_API_KEY", OWN_DEEPSEEK)
    assert owner.post(URL, json=_payload(), headers=s["auth"]).status_code == 200
    row = _ledger(store, s["company"]["id"])[0]
    assert (row["key_source"], row["cost_usd"]) == ("company", 0.0)


# --- route guard
def test_route_guard() -> None:
    ok = StageRoute(
        provider="openai_compatible",
        model="m",
        base_url="https://api.groq.com/openai/v1",
        api_key_env="GROQ_API_KEY",
    )
    assert route_is_server_safe(ok)
    assert route_is_server_safe(StageRoute(provider="anthropic", model="m"))
    assert not route_is_server_safe(StageRoute(provider="fake", model="m"))
    for url in (
        "http://127.0.0.1:11434/v1",
        "https://localhost/v1",
        "https://10.0.0.5/v1",
        "https://192.168.1.2/v1",
        "https://169.254.169.254/v1",
        "https://[::1]/v1",
        "https://box.local/v1",
        "https://intranet/v1",
        "http://api.groq.com/v1",
    ):
        assert not route_is_server_safe(dataclasses.replace(ok, base_url=url)), url
    assert not route_is_server_safe(dataclasses.replace(ok, api_key_env=None))


@pytest.mark.parametrize(
    "route",
    [
        StageRoute(provider="fake", model="m"),
        StageRoute(
            provider="openai_compatible",
            model="m",
            base_url="http://127.0.0.1:11434/v1",
            api_key_env="GROQ_API_KEY",
        ),
    ],
)
def test_fake_and_local_routes_are_not_served(
    store: CloudStore, seed: Seed, upstream: Upstream, route: StageRoute
) -> None:
    stages = dict(seed.routing.stages)
    stages["context_intake"] = route
    local_seed = dataclasses.replace(seed, routing=RoutingConfig(stages=stages))
    config = CloudConfig(
        public_origin=ORIGIN,
        static_dir=None,
        secure_cookies=False,
        llm_transport=httpx2.MockTransport(upstream),
    )
    c = TestClient(create_cloud_app(config, store, local_seed), base_url=ORIGIN)
    r = c.post(
        "/api/v1/auth/signup",
        json={
            "company": "Acme",
            "name": "Ada",
            "email": "admin@acme.test",
            "password": "-".join(["correct", "horse", "battery"]),
            "device": {"id": "d", "platform": "web"},
        },
    )
    token = r.json()["token"]
    with store._tx() as db:
        db.execute("UPDATE signups SET approved_at = 1")
    out = c.post(URL, json=_payload(), headers={"authorization": f"Bearer {token}"})
    assert out.status_code == 400
    assert out.json()["code"] == "invalid"
    assert upstream.requests == []


# --- minutes and practice (the other half of the metering fix)
def test_usage_cannot_claim_practice_on_a_live_call(
    owner: TestClient, sign_up: SignUp, store: CloudStore
) -> None:
    s = sign_up()
    call = _start(owner, s, "live-1")
    r = owner.post(
        "/api/v1/usage",
        json={
            "call_id": call,
            "started_at": int(time.time() * 1000),
            "duration_s": 0,
            "cards": 0,
            "playbook_cards": 0,
            "ai_cards": 0,
            "holding_lines": 0,
            "escalations": 0,
            "source": "practice",
        },
        headers=s["auth"],
    )
    assert r.status_code == 200
    row = store._q("SELECT source FROM usage WHERE id = ?", (f"{s['company']['id']}:{call}",))[0]
    assert row["source"] != "practice"


def test_minted_stt_token_sets_a_floor_under_the_reported_minutes(
    owner: TestClient, sign_up: SignUp, store: CloudStore
) -> None:
    s = sign_up()
    _platform_keys(owner)
    call = _start(owner, s, "live-2")
    uid = s["company"]["id"]
    with store._tx() as db:  # the call began ten minutes ago
        db.execute(
            "UPDATE call_starts SET started_at = ? WHERE id = ?",
            (int(time.time() * 1000) - 600_000, f"{uid}:{call}"),
        )
    assert owner.post("/api/v1/stt-token/assemblyai", headers=s["auth"]).status_code == 200
    mints = store._q("SELECT * FROM stt_token_mints WHERE company_id = ?", (uid,))
    assert len(mints) == 1
    _report(owner, s, call, duration_s=0)
    got = store._q("SELECT duration_s FROM usage WHERE id = ?", (f"{uid}:{call}",))[0]
    assert 595 <= got["duration_s"] <= 640


def test_no_floor_without_a_minted_token(
    owner: TestClient, sign_up: SignUp, store: CloudStore
) -> None:
    s = sign_up()
    call = _start(owner, s, "live-3")
    uid = s["company"]["id"]
    with store._tx() as db:
        db.execute(
            "UPDATE call_starts SET started_at = ? WHERE id = ?",
            (int(time.time() * 1000) - 600_000, f"{uid}:{call}"),
        )
    _report(owner, s, call, duration_s=0)
    got = store._q("SELECT duration_s FROM usage WHERE id = ?", (f"{uid}:{call}",))[0]
    assert got["duration_s"] == 0


# --- per-company custom providers (D-081, D-084) ----------------------------------------------
CUSTOM_KEY = "custom-key-" + "k" * 20


def _custom_route(
    owner: TestClient, store: CloudStore, s: dict[str, Any], base_url: str, **kw: Any
) -> str:
    """A custom provider with one model, routed for context_intake; BYO on so its key applies."""
    cid = s["company"]["id"]
    allow_byo(store, s)
    body = {"name": "Acme LLM", "base_url": base_url, "credential": CUSTOM_KEY, **kw}
    r = owner.post(f"/api/owner/companies/{cid}/providers", json=body, headers=H)
    assert r.status_code == 201, r.text
    pid = str(r.json()["id"])
    r = owner.post(
        f"/api/owner/companies/{cid}/providers/{pid}/models", json={"id": "acme-large"}, headers=H
    )
    assert r.status_code in (200, 201), r.text
    r = owner.put(
        f"/api/owner/companies/{cid}/routes/context_intake",
        json={"provider": pid, "model": "acme-large"},
        headers=H,
    )
    assert r.status_code == 200, r.text
    return pid


def test_a_custom_provider_streams_with_its_own_key_to_its_own_host(
    owner: TestClient, sign_up: SignUp, store: CloudStore, upstream: Upstream
) -> None:
    a = sign_up("Alpha", "admin@a.test")
    _custom_route(owner, store, a, "https://llm.acme.test/v1")
    r = owner.post(URL, json=_payload(), headers=a["auth"])
    assert r.status_code == 200, r.text
    assert upstream.requests[-1].url.host == "llm.acme.test"
    assert upstream.last_auth() == f"Bearer {CUSTOM_KEY}"
    assert CUSTOM_KEY not in r.text
    row = _ledger(store, a["company"]["id"])[0]
    assert (row["key_source"], row["cost_usd"]) == ("company", 0.0)


def test_another_company_cannot_use_a_custom_providers_key_or_host(
    owner: TestClient, sign_up: SignUp, store: CloudStore, upstream: Upstream
) -> None:
    a = sign_up("Alpha", "admin@a.test")
    b = sign_up("Beta", "admin@b.test")
    pid = _custom_route(owner, store, a, "https://llm.acme.test/v1")
    # B is pointed at A's provider id (its route row, as a hostile or mistaken setting).
    allow_byo(store, b)
    with store._tx() as db:
        db.execute(
            "INSERT INTO company_routes(company_id, stage, provider_id, model, updated_at)"
            " VALUES (?,?,?,?,?)",
            (b["company"]["id"], "context_intake", pid, "acme-large", 1),
        )
    r = owner.post(URL, json=_payload(), headers=b["auth"])
    assert r.status_code == 400
    assert r.json()["code"] in ("invalid", "no_key")
    assert upstream.requests == []


@pytest.mark.parametrize(
    "url", ["https://localhost/v1", "https://10.0.0.5/v1", "https://192.168.1.2/v1"]
)
def test_a_custom_provider_on_a_private_address_is_refused(
    owner: TestClient, sign_up: SignUp, store: CloudStore, upstream: Upstream, url: str
) -> None:
    a = sign_up("Alpha", "admin@a.test")
    _custom_route(owner, store, a, url)
    r = owner.post(URL, json=_payload(), headers=a["auth"])
    assert r.status_code == 400
    assert r.json()["code"] == "invalid"
    assert upstream.requests == []
    assert _ledger(store, a["company"]["id"]) == []


def test_a_custom_provider_without_a_key_of_its_own_company_is_refused(
    owner: TestClient, sign_up: SignUp, store: CloudStore, upstream: Upstream
) -> None:
    a = sign_up("Alpha", "admin@a.test")
    _custom_route(owner, store, a, "https://llm.acme.test/v1")
    with store._tx() as db:  # BYO switched off again: the company key no longer applies
        db.execute("DELETE FROM company_byo WHERE company_id = ?", (a["company"]["id"],))
    r = owner.post(URL, json=_payload(), headers=a["auth"])
    assert r.status_code == 400
    assert r.json()["code"] == "no_key"
    assert upstream.requests == []
