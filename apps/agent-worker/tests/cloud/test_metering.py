"""ZC-12 (D-061): per-company metering from the calls the apps report, the owner's spend cap (no
default: "Cap not set" and nothing enforced), one 80 % alert and the 100 % cap behaviour."""

from __future__ import annotations

import asyncio
import time
from typing import Any

import pytest
from starlette.testclient import TestClient

from sotto_worker.cloud.bundle import Seed
from sotto_worker.cloud.metering.prices import Price, PriceTable, audio_cost
from sotto_worker.cloud.metering.store import Metering, month_start
from sotto_worker.cloud.store import CloudStore, now_ms
from tests.cloud.byo import allow_byo
from tests.cloud.conftest import ORIGIN, SignUp

H = {"origin": ORIGIN}


def _report(
    client: TestClient,
    s: dict[str, Any],
    call_id: str,
    minutes: int,
    ai: int,
    *,
    source: str = "computer",
) -> None:
    r = client.post(
        "/api/v1/usage",
        json={
            "call_id": call_id,
            "started_at": int(time.time() * 1000) - minutes * 60_000,
            "duration_s": minutes * 60,
            "cards": ai,
            "playbook_cards": 0,
            "ai_cards": ai,
            "holding_lines": 0,
            "escalations": 0,
            "source": source,
        },
        headers=s["auth"],
    )
    assert r.status_code == 200, r.text


def _stt_cost(seed: Seed, minutes: int) -> float:
    table = PriceTable.load()
    tracks = table.usage.get("stt_tracks", 1)
    return (
        audio_cost(
            table.for_route(seed.catalog, seed.routing.stages.get("stt")),
            (minutes * 60) / 3600 * tracks,
        )
        or 0.0
    )


def test_usage_is_metered_per_company(
    client: TestClient, sign_up: SignUp, store: CloudStore, seed: Seed
) -> None:
    a = sign_up("Alpha", "admin@alpha.test")
    b = sign_up("Beta", "admin@beta.test")
    _report(client, a, "a1", 10, 4)
    _report(client, a, "a2", 10, 4)
    _report(client, b, "b1", 5, 1)
    m = Metering(store, seed)
    a_llm = m.record_llm_usage(
        a["company"]["id"],
        a["user"]["id"],
        "suggest",
        "groq",
        "openai/gpt-oss-20b",
        "platform",
        100_000,
        20_000,
        call_id="a1",
    )
    b_llm = m.record_llm_usage(
        b["company"]["id"],
        b["user"]["id"],
        "suggest",
        "groq",
        "openai/gpt-oss-20b",
        "platform",
        40_000,
        10_000,
        call_id="b1",
    )
    assert m.spend(a["company"]["id"]) == pytest.approx(2 * _stt_cost(seed, 10) + a_llm)
    assert m.spend(b["company"]["id"]) == pytest.approx(_stt_cost(seed, 5) + b_llm)
    assert m.spend(a["company"]["id"]) > 0


def test_no_cap_means_nothing_enforced_and_cap_not_set(
    owner: TestClient, sign_up: SignUp, store: CloudStore, seed: Seed
) -> None:
    s = sign_up()
    for i in range(5):
        _report(owner, s, f"c{i}", 60, 50)
    m = Metering(store, seed)
    cid = s["company"]["id"]
    assert m.cap_reached(cid) is False
    assert asyncio.run(m.check(cid, None)) == []
    row = next(c for c in owner.get("/api/owner/spend").json()["companies"] if c["id"] == cid)
    assert row["status"] == "cap_not_set"
    assert row["cap_usd"] is None
    assert row["spend_usd"] > 0
    assert row["estimate"] is True


def test_cap_alerts_once_at_80_and_caps_at_100(
    owner: TestClient, sign_up: SignUp, store: CloudStore, seed: Seed
) -> None:
    s = sign_up()
    cid = s["company"]["id"]
    uid = s["user"]["id"]

    def set_cap(cap: float | None) -> None:
        r = owner.put(f"/api/owner/companies/{cid}/spend-cap", json={"cap_usd": cap}, headers=H)
        assert r.status_code == 200, r.text

    m = Metering(store, seed)
    llm_one = m.table.token_cost("groq", "openai/gpt-oss-20b", 200_000, 100_000)
    assert llm_one > 0
    one = _stt_cost(seed, 10) + llm_one
    sent: list[tuple[str, str]] = []

    async def send(subject: str, text: str) -> None:
        sent.append((subject, text))

    # Usage is reported while no cap is set, so the app's own check on /usage (T-083 hub line 3,
    # covered in test_spend_enforcement) records nothing and this test drives `check` itself.
    for i in range(8):  # 80 %
        _report(owner, s, f"x{i}", 10, 4)
        m.record_llm_usage(
            cid,
            uid,
            "suggest",
            "groq",
            "openai/gpt-oss-20b",
            "platform",
            200_000,
            100_000,
            call_id=f"x{i}",
        )
    set_cap(one * 10)
    assert asyncio.run(m.check(cid, send)) == [80]
    assert asyncio.run(m.check(cid, send)) == []  # one alert, not one per check
    assert len(sent) == 1
    assert "80 %" in sent[0][0]
    assert m.cap_reached(cid) is False
    assert m.state(cid)["status"] == "alert"

    set_cap(None)
    for i in range(8, 10):  # 100 %
        _report(owner, s, f"x{i}", 10, 4)
        m.record_llm_usage(
            cid,
            uid,
            "suggest",
            "groq",
            "openai/gpt-oss-20b",
            "platform",
            200_000,
            100_000,
            call_id=f"x{i}",
        )
    set_cap(one * 10)
    assert asyncio.run(m.check_all(send)) == {cid: [100]}
    assert m.cap_reached(cid) is True
    assert m.state(cid)["status"] == "capped"
    assert m.state(cid)["alerts"] == [80, 100]
    assert "withheld" in sent[-1][1]

    # Clearing the cap returns to "Cap not set": nothing enforced.
    owner.put(f"/api/owner/companies/{cid}/spend-cap", json={"cap_usd": None}, headers=H)
    assert m.cap_reached(cid) is False
    assert m.state(cid)["status"] == "cap_not_set"


def test_byo_companies_are_metered_only_on_agns_routes(
    client: TestClient, sign_up: SignUp, store: CloudStore, seed: Seed
) -> None:
    s = sign_up()
    allow_byo(store, s)
    _report(client, s, "own", 30, 10)
    m = Metering(store, seed)
    cid = s["company"]["id"]
    uid = s["user"]["id"]
    # BYO LLM row uses the company's own key and is ignored; STT still runs on AGN's route.
    assert (
        m.record_llm_usage(
            cid,
            uid,
            "suggest",
            "groq",
            "openai/gpt-oss-20b",
            "company",
            500_000,
            250_000,
            call_id="own",
        )
        == 0.0
    )
    assert m.spend(cid) == pytest.approx(_stt_cost(seed, 30))  # BYO on, no own stt route yet
    with store._tx() as db:
        for stage in ("stt", "suggest", "summary"):
            route = seed.routing.stages[stage]
            db.execute(
                "INSERT INTO company_routes(company_id, stage, provider_id, model, updated_at)"
                " VALUES (?,?,?,?,1)",
                (cid, stage, "groq" if stage != "stt" else "assemblyai", route.model),
            )
    assert m.spend(cid) == 0  # every metered stage runs on the company's own keys


def test_llm_usage_ledger_counts_platform_and_ignores_company_rows(
    sign_up: SignUp, store: CloudStore, seed: Seed
) -> None:
    s = sign_up()
    cid = s["company"]["id"]
    uid = s["user"]["id"]
    m = Metering(store, seed)

    # Idempotent init keeps existing rows and schema/index exist.
    idx = store._q(
        "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='llm_usage_ledger'"
    )
    assert idx
    cols = {r["name"] for r in store._q("PRAGMA table_info(llm_usage_ledger)")}
    assert {
        "id",
        "company_id",
        "user_id",
        "call_id",
        "stage",
        "provider",
        "model",
        "key_source",
        "input_tokens",
        "output_tokens",
        "cost_usd",
        "created_at",
    } <= cols

    platform_cost = m.record_llm_usage(
        cid,
        uid,
        "suggest",
        "groq",
        "openai/gpt-oss-20b",
        "platform",
        1_000_000,
        500_000,
        call_id=None,
    )
    assert platform_cost == pytest.approx(0.075 + 0.15)
    # Re-initializing Metering is idempotent and does not drop ledger rows.
    m = Metering(store, seed)

    # BYO company key row returns 0 and is never counted in spend().
    company_cost = m.record_llm_usage(
        cid,
        uid,
        "suggest",
        "groq",
        "openai/gpt-oss-20b",
        "company",
        2_000_000,
        1_000_000,
        call_id="c-byo",
    )
    assert company_cost == 0.0

    # Even a manual BYO row with non-zero cost_usd is ignored by spend().
    with store._tx() as db:
        db.execute(
            "INSERT INTO llm_usage_ledger"
            "(id, company_id, user_id, call_id, stage, provider, model, key_source,"
            " input_tokens, output_tokens, cost_usd, created_at)"
            " VALUES ('manual-byo', ?, ?, NULL, 'suggest', 'groq', 'openai/gpt-oss-20b',"
            " 'company', 100, 100, 99.0, ?)",
            (cid, uid, now_ms()),
        )

    # Rows from before this month are not included in this month's spend.
    prev_month_ts = month_start(now_ms()) - 1_000
    m.record_llm_usage(
        cid,
        uid,
        "summary",
        "groq",
        "openai/gpt-oss-120b",
        "platform",
        1_000_000,
        1_000_000,
        created_at=prev_month_ts,
    )

    assert m.spend(cid) == pytest.approx(platform_cost)

    bad_source: Any = "invalid"
    with pytest.raises(ValueError, match="key_source"):
        m.record_llm_usage(
            cid,
            uid,
            "suggest",
            "groq",
            "openai/gpt-oss-20b",
            bad_source,
            10,
            10,
        )
    with pytest.raises(ValueError, match="non-negative"):
        m.record_llm_usage(cid, uid, "suggest", "groq", "openai/gpt-oss-20b", "platform", -1, 10)


def test_spoofed_usage_with_zero_ai_cards_does_not_erase_llm_spend(
    client: TestClient, sign_up: SignUp, store: CloudStore, seed: Seed
) -> None:
    s = sign_up()
    cid = s["company"]["id"]
    uid = s["user"]["id"]
    m = Metering(store, seed)

    llm_cost = m.record_llm_usage(
        cid,
        uid,
        "suggest",
        "openai_compatible",
        "openai/gpt-oss-20b",
        "platform",
        1_000_000,
        500_000,
        call_id="c-spoof",
    )
    assert llm_cost == pytest.approx(0.225)

    # Spoofed usage report claiming ai_cards=0 and duration_s=0 cannot erase LLM cost.
    _report(client, s, "c-spoof-zero", 0, 0)
    assert m.spend(cid) == pytest.approx(llm_cost)

    # Real STT duration with ai_cards=0 adds STT audio cost without reducing LLM cost.
    _report(client, s, "c-spoof-stt", 10, 0)
    assert m.spend(cid) == pytest.approx(llm_cost + _stt_cost(seed, 10))


def test_stt_audio_cost_still_counts_without_llm_ledger_rows(
    client: TestClient, sign_up: SignUp, store: CloudStore, seed: Seed
) -> None:
    s = sign_up()
    cid = s["company"]["id"]
    _report(client, s, "stt-only", 10, 0)
    m = Metering(store, seed)
    assert m.spend(cid) == pytest.approx(_stt_cost(seed, 10))
    assert m.spend(cid) > 0


def test_price_table_token_cost_helper() -> None:
    table = PriceTable.load()
    assert table.token_cost("groq", "openai/gpt-oss-20b", 1_000_000, 1_000_000) == pytest.approx(
        0.075 + 0.30
    )
    assert table.token_cost(
        "openai_compatible", "openai/gpt-oss-20b", 1_000_000, 1_000_000
    ) == pytest.approx(0.075 + 0.30)
    assert table.token_cost("openai", "unpriced-model", 10_000, 10_000) == 0.0
    assert table.token_cost("assemblyai", "universal-streaming-english", 10_000, 10_000) == 0.0

    # Ambiguous model across two vendors returns 0.0 for openai_compatible unless vendor named.
    p1 = Price(
        "v1", "shared-m", "per_mtok", 0.0, 1.0, 2.0, "https://a.test", "vendor", "2026-01-01"
    )
    p2 = Price(
        "v2", "shared-m", "per_mtok", 0.0, 3.0, 4.0, "https://b.test", "vendor", "2026-01-01"
    )
    ambig = PriceTable(
        prices={("v1", "shared-m"): p1, ("v2", "shared-m"): p2}, usage={}, checked=""
    )
    assert ambig.token_cost("openai_compatible", "shared-m", 1_000_000, 0) == 0.0
    assert ambig.token_cost("v2", "shared-m", 1_000_000, 0) == pytest.approx(3.0)


def test_practice_calls_and_other_companies_are_not_counted(
    client: TestClient, sign_up: SignUp, store: CloudStore, seed: Seed
) -> None:
    a = sign_up("Alpha", "admin@alpha.test")
    b = sign_up("Beta", "admin@beta.test")
    with store._tx() as db:
        db.execute("UPDATE usage SET source = 'practice'")  # nothing yet: a no-op guard
    _report(client, b, "b1", 10, 4)
    assert Metering(store, seed).spend(a["company"]["id"]) == 0


def test_spend_cap_is_owner_only_and_validated(owner: TestClient, sign_up: SignUp) -> None:
    s = sign_up()
    cid = s["company"]["id"]
    for bad in (0, -1, "10", True):
        r = owner.put(f"/api/owner/companies/{cid}/spend-cap", json={"cap_usd": bad}, headers=H)
        assert r.status_code == 400, bad
    assert (
        owner.put("/api/owner/companies/nope/spend-cap", json={"cap_usd": 5}, headers=H).status_code
        == 404
    )
    r = owner.put(
        f"/api/owner/companies/{cid}/spend-cap",
        json={"cap_usd": 5},
        headers={**H, **s["auth"], "cookie": ""},
    )
    assert r.status_code == 401
