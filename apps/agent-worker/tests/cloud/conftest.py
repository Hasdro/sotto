"""Fixtures for the management server (D-022)."""

from __future__ import annotations

from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient

from sotto_worker.cloud.app import CloudConfig, create_cloud_app
from sotto_worker.cloud.bundle import Seed
from sotto_worker.cloud.coach import register_coach_store
from sotto_worker.cloud.memory import api as memory_api
from sotto_worker.cloud.store import CloudStore, now_ms
from sotto_worker.server.vault import Vault

SECRET = "c" * 40
PASSWORD = "-".join(["correct", "horse", "battery"])
ORIGIN = "https://cloud.example.com"
OWNER_EMAIL = "owner@example.com"
OWNER_PASSWORD = "-".join(["owner", "pass", "123456"])


@pytest.fixture(scope="session")
def seed() -> Seed:
    return Seed.load()


@pytest.fixture
def store(tmp_path: Path) -> Iterator[CloudStore]:
    s = CloudStore(tmp_path / "cloud.db", Vault(SECRET))
    try:
        yield s
    finally:
        memory_api.configure(None)
        register_coach_store(None)
        s.close()


minted: list[tuple[str, str]] = []


async def fake_minter(vendor: str, key: str) -> dict[str, Any]:
    minted.append((vendor, key))
    return {"token": f"tmp-{vendor}", "param": "token", "ttl_s": 60}


@pytest.fixture
def client(store: CloudStore, seed: Seed) -> TestClient:
    config = CloudConfig(
        public_origin=ORIGIN, static_dir=None, secure_cookies=False, stt_minter=fake_minter
    )
    return TestClient(create_cloud_app(config, store, seed), base_url=ORIGIN)


SignUp = Callable[..., dict[str, Any]]


@pytest.fixture
def sign_up(client: TestClient, store: CloudStore) -> SignUp:
    """Signs up a company; returns the session body plus an `auth` header dict."""

    def go(
        company: str = "Acme",
        email: str = "admin@acme.test",
        *,
        approved: bool = True,
        **device: Any,
    ) -> dict[str, Any]:
        r = client.post(
            "/api/v1/auth/signup",
            json={
                "company": company,
                "name": "Ada Admin",
                "email": email,
                "password": PASSWORD,
                "device": {"id": "dev-1", "platform": "web", "label": "Chrome", **device},
            },
        )
        assert r.status_code == 201, r.text
        body: dict[str, Any] = r.json()
        if approved:
            with store._tx() as db:
                db.execute(
                    "UPDATE signups SET approved_at = ? WHERE company_id = ?",
                    (now_ms(), body["company"]["id"]),
                )
        body["auth"] = {"authorization": f"Bearer {body['token']}"}
        return body

    return go


@pytest.fixture
def owner(client: TestClient, store: CloudStore) -> TestClient:
    store.create_owner(OWNER_EMAIL, "Owner", OWNER_PASSWORD)
    r = client.post(
        "/api/owner/login",
        json={"email": OWNER_EMAIL, "password": OWNER_PASSWORD},
        headers={"origin": ORIGIN},
    )
    assert r.status_code == 200, r.text
    # A new owner must choose their own password before the console opens.
    assert client.get("/api/owner/stats").status_code == 403
    r = client.post(
        "/api/owner/password",
        json={"current": OWNER_PASSWORD, "new": OWNER_PASSWORD + "-2"},
        headers={"origin": ORIGIN},
    )
    assert r.status_code == 200, r.text
    return client


@pytest.fixture(autouse=True)
def _no_vendor_calls(monkeypatch: pytest.MonkeyPatch) -> None:
    """Saving a provider key tests it (SS-207); tests that do not inject a tester must never
    reach a real vendor."""

    async def offline(
        _provider: str, _url: str, _key: str, *, http_client: object = None
    ) -> list[str]:
        return ["m1"]

    monkeypatch.setattr("sotto_worker.cloud.app.list_models", offline)
