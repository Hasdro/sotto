"""Trusted-proxy IP extraction, persistent rate limits, and bounded HourLimit (SEC-05, SEC-08)."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient

from sotto_worker.cloud import __main__ as cli
from sotto_worker.cloud.app import CloudConfig, create_cloud_app
from sotto_worker.cloud.bootstrap.routes import HourLimit
from sotto_worker.cloud.bundle import Seed
from sotto_worker.cloud.store import CloudStore, now_ms
from sotto_worker.server.vault import Vault
from tests.cloud.conftest import ORIGIN, OWNER_EMAIL, OWNER_PASSWORD, PASSWORD, SECRET

SAME_ORIGIN = {"origin": ORIGIN}


def _signup(
    client: TestClient,
    company: str,
    email: str,
    *,
    headers: dict[str, str] | None = None,
) -> dict[str, Any]:
    r = client.post(
        "/api/v1/auth/signup",
        json={
            "company": company,
            "name": "Ada Admin",
            "email": email,
            "password": PASSWORD,
            "device": {"id": "dev-1", "platform": "web", "label": "Chrome"},
        },
        headers=headers or {},
    )
    assert r.status_code == 201, r.text
    body: dict[str, Any] = r.json()
    return body


def _login(
    client: TestClient,
    email: str,
    password: str = PASSWORD,
    *,
    headers: dict[str, str] | None = None,
) -> Any:
    return client.post(
        "/api/v1/auth/login",
        json={"email": email, "password": password, "device": {"id": "d", "platform": "web"}},
        headers=headers or {},
    )


def test_trusted_proxy_isolates_ip_a_from_ip_b_for_login_and_owner(
    store: CloudStore, seed: Seed
) -> None:
    app = create_cloud_app(CloudConfig(public_origin=ORIGIN, static_dir=None), store, seed)
    proxied = TestClient(app, base_url=ORIGIN, client=("127.0.0.1", 50000))
    _signup(proxied, "Acme", "admin@acme.test", headers={"X-Real-IP": "203.0.113.10"})
    assert store._q("SELECT ip FROM signups")[0]["ip"] == "203.0.113.10"
    store.create_owner(OWNER_EMAIL, "Owner", OWNER_PASSWORD)

    ip_a = {"X-Real-IP": "203.0.113.1"}
    ip_b = {"X-Real-IP": "203.0.113.2"}

    # Exhaust login_limit for IP A on unknown emails so email:admin@acme.test stays free.
    for i in range(10):
        res = _login(proxied, f"bad{i}@acme.test", PASSWORD + "-wrong", headers=ip_a)
        assert res.status_code == 401
    assert _login(proxied, "admin@acme.test", PASSWORD, headers=ip_a).status_code == 429

    # IP B through the same 127.0.0.1 proxy still authenticates with 200.
    ok = _login(proxied, "admin@acme.test", PASSWORD, headers=ip_b)
    assert ok.status_code == 200, ok.text

    # Exhaust owner_limit for IP A; IP B still succeeds on /api/owner/login.
    for i in range(10):
        res = proxied.post(
            "/api/owner/login",
            json={"email": f"wrong{i}@example.com", "password": OWNER_PASSWORD + "-wrong"},
            headers={**SAME_ORIGIN, **ip_a},
        )
        assert res.status_code == 401
    blocked_owner = proxied.post(
        "/api/owner/login",
        json={"email": OWNER_EMAIL, "password": OWNER_PASSWORD},
        headers={**SAME_ORIGIN, **ip_a},
    )
    assert blocked_owner.status_code == 429

    ok_owner = proxied.post(
        "/api/owner/login",
        json={"email": OWNER_EMAIL, "password": OWNER_PASSWORD},
        headers={**SAME_ORIGIN, **ip_b},
    )
    assert ok_owner.status_code == 200, ok_owner.text


def test_no_global_total_lockout_across_unrelated_ips(store: CloudStore, seed: Seed) -> None:
    app = create_cloud_app(CloudConfig(public_origin=ORIGIN, static_dir=None), store, seed)
    proxied = TestClient(app, base_url=ORIGIN, client=("127.0.0.1", 50000))
    store.create_owner(OWNER_EMAIL, "Owner", OWNER_PASSWORD)

    # Exceed the old global owner_limit total=50 across 6 separate client IPs (60 failures).
    for ip_idx in range(1, 7):
        hdrs = {**SAME_ORIGIN, "X-Real-IP": f"203.0.113.{ip_idx}"}
        for attempt in range(10):
            res = proxied.post(
                "/api/owner/login",
                json={
                    "email": f"u{ip_idx}-{attempt}@example.com",
                    "password": OWNER_PASSWORD + "-x",
                },
                headers=hdrs,
            )
            assert res.status_code == 401

    # A 7th unrelated IP is NOT locked out.
    ok = proxied.post(
        "/api/owner/login",
        json={"email": OWNER_EMAIL, "password": OWNER_PASSWORD},
        headers={**SAME_ORIGIN, "X-Real-IP": "203.0.113.7"},
    )
    assert ok.status_code == 200, ok.text


def test_untrusted_peer_cannot_spoof_real_ip_or_forwarded_for(
    store: CloudStore, seed: Seed
) -> None:
    app = create_cloud_app(CloudConfig(public_origin=ORIGIN, static_dir=None), store, seed)
    direct = TestClient(app, base_url=ORIGIN, client=("198.51.100.5", 1234))
    _signup(direct, "Acme", "admin@acme.test")

    for i in range(10):
        res = _login(
            direct,
            f"spray{i}@acme.test",
            PASSWORD + "-wrong",
            headers={
                "X-Real-IP": f"192.0.2.{i + 1}",
                "X-Forwarded-For": f"192.0.2.{i + 100}",
            },
        )
        assert res.status_code == 401

    # Spoofing yet another IP still hits the 198.51.100.5 bucket and gets 429.
    blocked = _login(
        direct,
        "admin@acme.test",
        PASSWORD,
        headers={"X-Real-IP": "203.0.113.250", "X-Forwarded-For": "203.0.113.251"},
    )
    assert blocked.status_code == 429

    # Even from 127.0.0.1, when trusted_proxies=() is configured, proxy headers are ignored.
    untrusted_proxy_app = create_cloud_app(
        CloudConfig(public_origin=ORIGIN, static_dir=None, trusted_proxies=()),
        store,
        seed,
    )
    loopback_direct = TestClient(untrusted_proxy_app, base_url=ORIGIN, client=("127.0.0.1", 50000))
    for i in range(10):
        res = _login(
            loopback_direct,
            f"direct{i}@acme.test",
            PASSWORD + "-wrong",
            headers={"X-Real-IP": f"198.51.100.{i + 10}"},
        )
        assert res.status_code == 401
    assert (
        _login(
            loopback_direct,
            "admin@acme.test",
            PASSWORD,
            headers={"X-Real-IP": "198.51.100.99"},
        ).status_code
        == 429
    )


def test_xff_right_to_left_and_ipv6_prefix_normalization(store: CloudStore, seed: Seed) -> None:
    app = create_cloud_app(
        CloudConfig(
            public_origin=ORIGIN,
            static_dir=None,
            trusted_proxies=("127.0.0.1", "::1", "10.0.0.0/8"),
        ),
        store,
        seed,
    )
    proxy = TestClient(app, base_url=ORIGIN, client=("10.1.2.3", 40000))
    _signup(proxy, "Acme", "admin@acme.test", headers={"X-Forwarded-For": "198.51.100.1, 10.0.0.5"})

    # Left-most entry is spoofed; right-most untrusted hop before trusted proxies is 203.0.113.42.
    for i in range(10):
        res = _login(
            proxy,
            f"xff{i}@acme.test",
            PASSWORD + "-wrong",
            headers={"X-Forwarded-For": f"192.0.2.{i + 1}, 203.0.113.42, 10.9.9.9, 127.0.0.1"},
        )
        assert res.status_code == 401
    assert (
        _login(
            proxy,
            "admin@acme.test",
            PASSWORD,
            headers={"X-Forwarded-For": "203.0.113.42, 127.0.0.1"},
        ).status_code
        == 429
    )
    # Different real client IP still succeeds.
    assert (
        _login(
            proxy,
            "admin@acme.test",
            PASSWORD,
            headers={"X-Forwarded-For": "203.0.113.43, 127.0.0.1"},
        ).status_code
        == 200
    )

    # IPv6 addresses in the same /64 share one bucket even in compressed forms.
    for i in range(10):
        res = _login(
            proxy,
            f"v6_{i}@acme.test",
            PASSWORD + "-wrong",
            headers={"X-Real-IP": f"2001:db8:0:1::{i + 1}"},
        )
        assert res.status_code == 401
    assert (
        _login(
            proxy,
            "admin@acme.test",
            PASSWORD,
            headers={"X-Real-IP": "2001:0db8:0000:0001:abcd::99"},
        ).status_code
        == 429
    )
    # Different /64 succeeds.
    assert (
        _login(
            proxy,
            "admin@acme.test",
            PASSWORD,
            headers={"X-Real-IP": "2001:db8:0:2::1"},
        ).status_code
        == 200
    )


def test_lockout_persists_across_app_and_store_restart(tmp_path: Path, seed: Seed) -> None:
    db_path = tmp_path / "cloud.db"
    clock_ms = [now_ms()]

    store1 = CloudStore(db_path, Vault(SECRET))
    app1 = create_cloud_app(
        CloudConfig(public_origin=ORIGIN, static_dir=None, clock=lambda: clock_ms[0]),
        store1,
        seed,
    )
    client1 = TestClient(app1, base_url=ORIGIN, client=("127.0.0.1", 50000))
    _signup(client1, "Acme", "admin@acme.test", headers={"X-Real-IP": "203.0.113.5"})
    store1.create_owner(OWNER_EMAIL, "Owner", OWNER_PASSWORD)

    for i in range(10):
        res = _login(
            client1,
            f"bad{i}@acme.test",
            PASSWORD + "-wrong",
            headers={"X-Real-IP": "203.0.113.5"},
        )
        assert res.status_code == 401
    blocked1 = _login(client1, "admin@acme.test", PASSWORD, headers={"X-Real-IP": "203.0.113.5"})
    assert blocked1.status_code == 429
    for i in range(10):
        res = client1.post(
            "/api/owner/login",
            json={"email": f"obad{i}@example.com", "password": OWNER_PASSWORD + "-wrong"},
            headers={**SAME_ORIGIN, "X-Real-IP": "203.0.113.6"},
        )
        assert res.status_code == 401
    store1.close()

    # Recreate store and app pointing at the same SQLite DB.
    store2 = CloudStore(db_path, Vault(SECRET))
    app2 = create_cloud_app(
        CloudConfig(public_origin=ORIGIN, static_dir=None, clock=lambda: clock_ms[0]),
        store2,
        seed,
    )
    client2 = TestClient(app2, base_url=ORIGIN, client=("127.0.0.1", 50000))
    blocked2 = _login(client2, "admin@acme.test", PASSWORD, headers={"X-Real-IP": "203.0.113.5"})
    assert blocked2.status_code == 429
    blocked_owner2 = client2.post(
        "/api/owner/login",
        json={"email": OWNER_EMAIL, "password": OWNER_PASSWORD},
        headers={**SAME_ORIGIN, "X-Real-IP": "203.0.113.6"},
    )
    assert blocked_owner2.status_code == 429

    # After window expires and scheduler prunes, expired rows are removed and login succeeds.
    clock_ms[0] += 601_000
    assert app2.scheduler is not None
    result = asyncio.run(app2.scheduler.tick(clock_ms[0]))
    assert "rate_limits_prune" in result["jobs"]
    rows = store2._q("SELECT COUNT(*) AS n FROM rate_limits WHERE limiter IN ('login', 'owner')")
    assert rows[0]["n"] == 0
    ok2 = _login(client2, "admin@acme.test", PASSWORD, headers={"X-Real-IP": "203.0.113.5"})
    assert ok2.status_code == 200
    ok_owner2 = client2.post(
        "/api/owner/login",
        json={"email": OWNER_EMAIL, "password": OWNER_PASSWORD},
        headers={**SAME_ORIGIN, "X-Real-IP": "203.0.113.6"},
    )
    assert ok_owner2.status_code == 200
    store2.close()


def test_persistent_rate_limit_unit_api(store: CloudStore) -> None:
    from sotto_worker.cloud.ratelimit import PersistentRateLimit

    clock_ms = [1_000_000]
    lim = PersistentRateLimit(
        store, "unit_test", per_key=3, window_s=10.0, clock=lambda: clock_ms[0]
    )
    assert lim.blocked("k1") is False
    assert lim.hit("k1") is True
    assert lim.hit("k1") is True
    assert lim.hit("k1") is True
    assert lim.hit("k1") is False
    assert lim.blocked("k1") is True

    # Different key is independent.
    assert lim.blocked("k2") is False
    lim.record("k2")
    assert lim.blocked("k2") is False

    # Window expiry prunes old entries.
    clock_ms[0] += 10_001
    assert lim.blocked("k1") is False
    assert lim.hit("k1") is True


def test_hour_limit_evicts_empty_deques_and_caps_lru_at_10000(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    t = [1_000.0]
    monkeypatch.setattr("sotto_worker.cloud.bootstrap.routes.time.monotonic", lambda: t[0])

    limit = HourLimit(per_key=2)
    assert limit.hit("c1") is True
    assert limit.hit("c1") is True
    assert limit.hit("c1") is False

    # Advance past 1 hour; new hit on another key evicts stale c1 rather than keeping it forever.
    t[0] += 3601.0
    assert limit.hit("c2") is True
    assert "c1" not in limit._hits

    # Flood > 10,000 keys within the hour; size is bounded at 10,000 and LRU key is evicted.
    for i in range(10_050):
        t[0] += 0.001
        assert limit.hit(f"co-{i}") is True
    assert len(limit._hits) == 10_000
    assert "c2" not in limit._hits
    assert "co-0" not in limit._hits
    assert "co-10049" in limit._hits

    # per_key=0 never stores empty deques.
    zero = HourLimit(per_key=0)
    assert zero.hit("empty") is False
    assert len(zero._hits) == 0


def test_cli_serve_populates_trusted_proxies_from_env(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured: dict[str, Any] = {}
    import uvicorn

    def fake_run(app: Any, **kwargs: Any) -> None:
        captured["app"] = app
        captured["kwargs"] = kwargs

    monkeypatch.setattr(uvicorn, "run", fake_run)
    monkeypatch.setenv("SOTTO_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("SOTTO_SECRET_KEY", "k" * 40)
    monkeypatch.setenv("SOTTO_TRUSTED_PROXY", "127.0.0.1, 10.20.0.0/16")

    assert cli.main(["serve"]) == 0
    assert captured["kwargs"]["forwarded_allow_ips"] == "127.0.0.1, 10.20.0.0/16"

    # Verify the created app trusts 10.20.1.2 as a proxy and ignores X-Real-IP from outside.
    client_trusted = TestClient(captured["app"], base_url=ORIGIN, client=("10.20.1.2", 50000))
    for i in range(20):
        r = client_trusted.post(
            "/api/v1/auth/reset/request",
            json={"email": f"u{i}@example.test"},
            headers={"X-Real-IP": "198.51.100.1"},
        )
        assert r.status_code == 200
    assert (
        client_trusted.post(
            "/api/v1/auth/reset/request",
            json={"email": "u20@example.test"},
            headers={"X-Real-IP": "198.51.100.1"},
        ).status_code
        == 429
    )
    assert (
        client_trusted.post(
            "/api/v1/auth/reset/request",
            json={"email": "u21@example.test"},
            headers={"X-Real-IP": "198.51.100.2"},
        ).status_code
        == 200
    )

    client_untrusted = TestClient(captured["app"], base_url=ORIGIN, client=("192.0.2.5", 50000))
    for i in range(20):
        assert (
            client_untrusted.post(
                "/api/v1/auth/reset/request",
                json={"email": f"other{i}@example.test"},
                headers={"X-Real-IP": f"198.51.100.{i + 50}"},
            ).status_code
            == 200
        )
    # 21st request from untrusted peer gets 429 despite spoofed X-Real-IP.
    assert (
        client_untrusted.post(
            "/api/v1/auth/reset/request",
            json={"email": "other20@example.test"},
            headers={"X-Real-IP": "198.51.100.200"},
        ).status_code
        == 429
    )


def test_cli_serve_defaults_trusted_proxies_to_loopback_v4_and_v6(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured: dict[str, Any] = {}
    import uvicorn

    def fake_run(app: Any, **kwargs: Any) -> None:
        captured["app"] = app
        captured["kwargs"] = kwargs

    monkeypatch.setattr(uvicorn, "run", fake_run)
    monkeypatch.setenv("SOTTO_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("SOTTO_SECRET_KEY", "k" * 40)
    monkeypatch.delenv("SOTTO_TRUSTED_PROXY", raising=False)

    assert cli.main(["serve"]) == 0
    assert captured["kwargs"]["forwarded_allow_ips"] == "127.0.0.1,::1"

    v6_proxy = TestClient(captured["app"], base_url=ORIGIN, client=("::1", 50000))
    for i in range(20):
        assert (
            v6_proxy.post(
                "/api/v1/auth/reset/request",
                json={"email": f"v6-{i}@example.test"},
                headers={"X-Real-IP": "203.0.113.77"},
            ).status_code
            == 200
        )
    assert (
        v6_proxy.post(
            "/api/v1/auth/reset/request",
            json={"email": "v6-20@example.test"},
            headers={"X-Real-IP": "203.0.113.77"},
        ).status_code
        == 429
    )
    assert (
        v6_proxy.post(
            "/api/v1/auth/reset/request",
            json={"email": "v6-21@example.test"},
            headers={"X-Real-IP": "203.0.113.78"},
        ).status_code
        == 200
    )
