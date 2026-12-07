"""Tests for Task 6: Local models (L6, D-096), benchmark, fallback, and isolation."""

from __future__ import annotations

import ipaddress
import socket
from pathlib import Path

import httpx
import pytest
from starlette.testclient import TestClient

from sotto_worker.cloud.obs.log import clear_events, recent_events
from sotto_worker.cloud.owner import local_models as owner_lm
from sotto_worker.cloud.routing import local_models as lm
from sotto_worker.cloud.store import CloudError, CloudStore, Principal
from sotto_worker.server.vault import Vault
from tests.cloud.conftest import ORIGIN, SignUp


def _setup(tmp_path: Path) -> tuple[CloudStore, Principal, str, str]:
    store = CloudStore(tmp_path / "cloud.db", Vault("c" * 40))
    owner = Principal(
        user_id="owner-1",
        company_id=None,
        role="owner",
        device_id=None,
        email="owner@agn.test",
        name="Owner",
    )
    c1, _ = store.signup(
        company="Alpha",
        name="Ada",
        email="a@alpha.test",
        password="-".join(["correct", "horse", "battery"]),
        ip="127.0.0.1",
    )
    c2, _ = store.signup(
        company="Beta",
        name="Bob",
        email="b@beta.test",
        password="-".join(["correct", "horse", "battery"]),
        ip="127.0.0.1",
    )
    return store, owner, c1, c2


@pytest.mark.asyncio
async def test_local_model_benchmark_fast_slow_optin_and_unreachable(tmp_path: Path) -> None:
    store, owner, c1, _c2 = _setup(tmp_path)
    agent = Principal(
        user_id="u-1",
        company_id=c1,
        role="agent",
        device_id="d1",
        email="u1@alpha.test",
        name="Agent",
    )

    # Default OFF -> always cloud
    assert lm.is_local_enabled(store, c1, "u-1", "text") is False
    assert lm.decide_live_route(store, c1, "u-1").mode == "cloud"

    # Enable text for company (voice stays off)
    owner_lm.update_company(store, owner, c1, text_enabled=True, voice_enabled=False)
    assert lm.is_local_enabled(store, c1, "u-1", "text") is True
    assert lm.is_local_enabled(store, c1, "u-1", "stt") is False

    # 1. Fast local endpoint (420 ms <= 1500 ms) -> live cards allowed
    fast_bench = await lm.test_local_endpoint(
        "http://127.0.0.1:11434", "text", reachable=True, measured_ms=420
    )
    assert fast_bench.reachable is True
    assert fast_bench.status_label == "Local model: connected ✓"
    assert fast_bench.meets_r1 is True
    lm.save_user_endpoint(
        store,
        agent,
        company_id=c1,
        user_id="u-1",
        kind="text",
        base_url="http://127.0.0.1:11434",
        bench=fast_bench,
    )
    dec_fast = lm.decide_live_route(store, c1, "u-1")
    assert dec_fast.mode == "local_live"
    assert dec_fast.badge is None
    assert dec_fast.exclude_p95_alarm is False

    # 2. Slow local endpoint (2200 ms > 1500 ms) without opt-in -> slow jobs only
    slow_bench = await lm.test_local_endpoint(
        "http://127.0.0.1:11434", "text", reachable=True, measured_ms=2200
    )
    assert slow_bench.reachable is True
    assert slow_bench.meets_r1 is False
    lm.save_user_endpoint(
        store,
        agent,
        company_id=c1,
        user_id="u-1",
        kind="text",
        base_url="http://127.0.0.1:11434",
        bench=slow_bench,
        live_opt_in=False,
    )
    assert lm.decide_live_route(store, c1, "u-1").mode == "slow_jobs_only"

    # 3. Slow local endpoint WITH D-096 opt-in -> holding line + badge + excluded from alarm
    lm.save_user_endpoint(
        store,
        agent,
        company_id=c1,
        user_id="u-1",
        kind="text",
        base_url="http://127.0.0.1:11434",
        bench=slow_bench,
        live_opt_in=True,
    )
    dec_opt = lm.decide_live_route(store, c1, "u-1")
    assert dec_opt.mode == "local_live_slow_optin"
    assert dec_opt.holding_at_ms == 1500
    assert dec_opt.badge == "local model \u2013 slower"
    assert dec_opt.exclude_p95_alarm is True

    # 4. Unreachable endpoint -> status "Local model: unreachable", falls back to cloud
    down_bench = await lm.test_local_endpoint("http://127.0.0.1:11434", "text", reachable=False)
    assert down_bench.reachable is False
    assert down_bench.status_label == "Local model: unreachable"


def test_mid_call_failure_cloud_backup_vs_holding_line_logged(tmp_path: Path) -> None:
    clear_events()
    store, owner, c1, _c2 = _setup(tmp_path)

    # Default allow_cloud_backup is True -> cloud backup
    r1 = lm.resolve_mid_call_failure(store, c1, "u-1", call_id="call-10", reason="timeout")
    assert r1["action"] == "cloud_backup"
    assert r1["holding_line"] is False

    # Owner disables Allow cloud backup -> holding line
    owner_lm.update_company(store, owner, c1, allow_cloud_backup=False)
    r2 = lm.resolve_mid_call_failure(store, c1, "u-1", call_id="call-10", reason="timeout")
    assert r2["action"] == "holding_line"
    assert r2["holding_line"] is True

    evs = [e.event for e in recent_events(10)]
    assert "fallback_cloud_backup" in evs
    assert "fallback_holding_line" in evs


@pytest.mark.asyncio
async def test_local_models_tenant_isolation(tmp_path: Path) -> None:
    store, _owner, c1, c2 = _setup(tmp_path)
    admin_a = Principal(
        user_id="a1", company_id=c1, role="admin", device_id="d1", email="a@a", name="A"
    )
    admin_b = Principal(
        user_id="b1", company_id=c2, role="admin", device_id="d2", email="b@b", name="B"
    )
    bench = await lm.test_local_endpoint(
        "http://127.0.0.1:11434", "text", reachable=True, measured_ms=300
    )
    lm.save_user_endpoint(
        store,
        admin_b,
        company_id=c2,
        user_id="b1",
        kind="text",
        base_url="http://127.0.0.1:11434",
        bench=bench,
    )
    with pytest.raises(CloudError):
        lm.get_user_endpoints(store, admin_a, c2, "b1")
    with pytest.raises(CloudError):
        lm.save_user_endpoint(
            store,
            admin_a,
            company_id=c2,
            user_id="b1",
            kind="text",
            base_url="http://127.0.0.1:11434",
            bench=bench,
        )
    with pytest.raises(CloudError):
        lm.delete_user_endpoint(store, admin_a, c2, "b1", "text")
    assert len(lm.get_user_endpoints(store, admin_b, c2, "b1")) == 1
    assert lm.delete_user_endpoint(store, admin_b, c2, "b1", "text") is True


def test_validate_local_url_ssrf_and_path_hardening() -> None:
    assert lm._is_forbidden_ip(ipaddress.ip_address("169.254.169.254")) is True
    assert lm._is_forbidden_ip(ipaddress.ip_address("fe80::1")) is True
    assert lm._is_forbidden_ip(ipaddress.ip_address("127.0.0.1")) is False
    assert lm._is_forbidden_ip(ipaddress.ip_address("10.0.0.5")) is False

    bad_urls = [
        "http://0177.0.0.1/",
        "http://0177.1/",
        "http://0251.0376.0251.0376/",
        "http://0x7f000001/",
        "http://0x7f.0.0.1/",
        "http://2130706433/",
        "http://169.254.169.254/latest/meta-data",
        "http://[::ffff:169.254.169.254]/v1",
        "http://[fd00:ec2::254]/latest",
        "http://[fe80::1]/v1",
        "http://[0:0:0:0:0:0:0:1]/v1",
        "http://0.0.0.0:11434",
        "https://8.8.8.8/v1",
        "http://metadata.google.internal/computeMetadata/v1/",
        "http://metadata/latest",
        "http://127.0.0.1:11434/v1/../admin",
        "http://127.0.0.1:11434/v1/%2e%2e/admin",
        "http://127.0.0.1:11434/v1\\admin",
        "http://user:pass@127.0.0.1:11434/v1",
        "http://127.0.0.1:11434/v1?x=1",
        "http://127.0.0.1:11434/v1#frag",
        "ftp://127.0.0.1:11434",
        f"http://{'a' * 62}.{'b' * 62}.{'c' * 62}.{'d' * 62}.local:11434",
        "http://bad_host!.local:11434",
    ]
    for bad in bad_urls:
        with pytest.raises(CloudError):
            lm.validate_local_url(bad)

    assert lm.validate_local_url("http://127.0.0.1:2019/") == "http://127.0.0.1:2019"
    assert lm.validate_local_url("http://10.0.0.5:8080") == "http://10.0.0.5:8080"
    assert lm.validate_local_url("http://localhost:11434/v1") == "http://localhost:11434/v1"
    assert lm.validate_local_url("http://[::1]:11434/v1") == "http://[::1]:11434/v1"
    assert lm.validate_local_url("http://mac-studio.local:11434/v1") == (
        "http://mac-studio.local:11434/v1"
    )


@pytest.mark.asyncio
async def test_local_models_zero_outbound_network_ssrf_and_telemetry(
    client: TestClient,
    sign_up: SignUp,
    owner: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    acct = sign_up(company="SSRF Co", email="admin@ssrf.test")
    cid = acct["company"]["id"]
    assert (
        owner.post(
            "/api/owner/local-models/company",
            json={"company_id": cid, "text_enabled": True},
            headers={"origin": ORIGIN},
        ).status_code
        == 200
    )

    def _forbid_network(*_args: object, **_kwargs: object) -> object:
        raise AssertionError("unexpected outbound network")

    monkeypatch.setattr(httpx, "AsyncClient", _forbid_network)
    monkeypatch.setattr(socket, "create_connection", _forbid_network)
    monkeypatch.setattr(socket, "getaddrinfo", _forbid_network)

    # Probe helper itself makes zero network calls
    direct = await lm.probe_local_endpoint(
        "http://127.0.0.1:2019", "text", reachable=True, measured_ms=99_999
    )
    assert direct.reachable is True
    assert direct.measured_ms == 60_000
    assert direct.meets_r1 is False

    # Rejected SSRF URLs must return 400/422 with zero outbound connections
    for bad_url in (
        "http://0177.0.0.1/",
        "http://169.254.169.254/latest/meta-data",
    ):
        r_test = client.post(
            "/api/v1/local-models/test",
            json={
                "kind": "text",
                "base_url": bad_url,
                "live_opt_in": False,
                "reachable": True,
                "measured_ms": 120,
            },
            headers=acct["auth"],
        )
        assert r_test.status_code in (400, 422)

        r_put = client.put(
            "/api/v1/local-models",
            json={
                "kind": "text",
                "base_url": bad_url,
                "live_opt_in": False,
                "reachable": True,
                "measured_ms": 120,
            },
            headers=acct["auth"],
        )
        assert r_put.status_code in (400, 422)

    # Allowed local/LAN URLs must also make zero outbound connections from server
    for ok_url in ("http://127.0.0.1:2019", "http://10.0.0.5:8080"):
        r_test = client.post(
            "/api/v1/local-models/test",
            json={
                "kind": "text",
                "base_url": ok_url,
                "live_opt_in": False,
                "reachable": True,
                "measured_ms": 450,
                "detail": "client measured",
            },
            headers=acct["auth"],
        )
        assert r_test.status_code == 200
        body = r_test.json()
        assert body["reachable"] is True
        assert body["measured_ms"] == 450
        assert body["meets_r1"] is True
        assert body["detail"] == "client measured"

        r_put = client.put(
            "/api/v1/local-models",
            json={
                "kind": "text",
                "base_url": ok_url,
                "live_opt_in": True,
                "reachable": True,
                "measured_ms": 2200,
            },
            headers=acct["auth"],
        )
        assert r_put.status_code == 200
        ep = r_put.json()["endpoint"]
        assert ep["status"] == "connected"
        assert ep["measured_ms"] == 2200
        assert ep["meets_r1"] is False
        assert ep["live_opt_in"] is True

    # Clamping bounds: negative -> 0, >60000 -> 60000, invalid -> 400
    r_neg = client.post(
        "/api/v1/local-models/test",
        json={
            "kind": "text",
            "base_url": "http://127.0.0.1:2019",
            "live_opt_in": False,
            "reachable": True,
            "measured_ms": -50,
        },
        headers=acct["auth"],
    )
    assert r_neg.status_code == 200
    assert r_neg.json()["measured_ms"] == 0
    assert r_neg.json()["meets_r1"] is True

    r_high = client.put(
        "/api/v1/local-models",
        json={
            "kind": "text",
            "base_url": "http://127.0.0.1:2019",
            "live_opt_in": False,
            "reachable": True,
            "measured_ms": 999_999,
        },
        headers=acct["auth"],
    )
    assert r_high.status_code == 200
    assert r_high.json()["endpoint"]["measured_ms"] == 60_000
    assert r_high.json()["endpoint"]["meets_r1"] is False

    r_bad_ms = client.post(
        "/api/v1/local-models/test",
        json={
            "kind": "text",
            "base_url": "http://127.0.0.1:2019",
            "live_opt_in": False,
            "reachable": True,
            "measured_ms": True,
        },
        headers=acct["auth"],
    )
    assert r_bad_ms.status_code == 400

    # PUT without optional telemetry preserves existing connected status & measured_ms
    r_keep = client.put(
        "/api/v1/local-models",
        json={
            "kind": "text",
            "base_url": "http://127.0.0.1:2019",
            "live_opt_in": True,
        },
        headers=acct["auth"],
    )
    assert r_keep.status_code == 200
    kept = r_keep.json()["endpoint"]
    assert kept["status"] == "connected"
    assert kept["measured_ms"] == 60_000
    assert kept["live_opt_in"] is True
