"""Task 3.2(3): scrypt hashing and verification run off the event loop via asyncio.to_thread."""

from __future__ import annotations

import asyncio
import hashlib
import threading
from pathlib import Path
from typing import Any

import httpx2
import pytest

from sotto_worker.cloud import passwords
from sotto_worker.cloud.app import CloudConfig, create_cloud_app
from sotto_worker.cloud.bundle import Seed
from sotto_worker.cloud.store import CloudStore, Principal
from tests.cloud.conftest import ORIGIN, OWNER_EMAIL, OWNER_PASSWORD, PASSWORD, SECRET

H = {"origin": ORIGIN}


def _make_app(store: CloudStore, seed: Seed) -> Any:
    config = CloudConfig(public_origin=ORIGIN, static_dir=None, secure_cookies=False)
    return create_cloud_app(config, store, seed)


async def _wait_for_gate(entered: threading.Event, task: asyncio.Task[httpx2.Response]) -> None:
    for _ in range(200):
        if entered.is_set() or task.done():
            return
        await asyncio.sleep(0.005)
    raise AssertionError("auth handler did not enter slow crypto stub")


def _install_slow_scrypt(
    monkeypatch: pytest.MonkeyPatch,
    entered: threading.Event,
    release: threading.Event,
    threads_seen: list[threading.Thread],
) -> None:
    real_scrypt = hashlib.scrypt

    def slow_scrypt(
        password: bytes, *, salt: bytes, n: int, r: int, p: int, dklen: int = 64
    ) -> bytes:
        threads_seen.append(threading.current_thread())
        entered.set()
        if not release.wait(timeout=0.6):
            raise TimeoutError("timed out waiting to release slow scrypt stub")
        return real_scrypt(password, salt=salt, n=n, r=r, p=p, dklen=dklen)

    monkeypatch.setattr(hashlib, "scrypt", slow_scrypt)


async def test_login_offloads_verify_keeps_healthz_responsive_and_writes_session_after_verify(
    store: CloudStore, seed: Seed, monkeypatch: pytest.MonkeyPatch
) -> None:
    store.signup(company="Acme", name="Ada", email="ada@acme.test", password=PASSWORD)
    app = _make_app(store, seed)

    entered = threading.Event()
    release = threading.Event()
    threads_seen: list[threading.Thread] = []
    _install_slow_scrypt(monkeypatch, entered, release, threads_seen)
    loop_thread = threading.current_thread()

    async with httpx2.AsyncClient(
        transport=httpx2.ASGITransport(app=app), base_url=ORIGIN
    ) as client:
        login_task = asyncio.create_task(
            client.post(
                "/api/v1/auth/login",
                json={"email": "ada@acme.test", "password": PASSWORD},
            )
        )
        try:
            await _wait_for_gate(entered, login_task)
            assert not login_task.done()
            assert not store._lock.locked()
            assert store._q("SELECT COUNT(*) FROM sessions")[0][0] == 0

            health = await client.get("/healthz")
            assert health.status_code == 200
        finally:
            release.set()

        resp = await login_task
        assert resp.status_code == 200, resp.text
        assert len(threads_seen) == 1
        assert threads_seen[0] is not loop_thread
        assert store._q("SELECT COUNT(*) FROM sessions")[0][0] == 1


async def test_login_wrong_password_and_unknown_email_offload_and_write_no_session(
    store: CloudStore, seed: Seed, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, uid = store.signup(company="Acme", name="Ada", email="ada@acme.test", password=PASSWORD)
    app = _make_app(store, seed)

    entered = threading.Event()
    release = threading.Event()
    threads_seen: list[threading.Thread] = []
    _install_slow_scrypt(monkeypatch, entered, release, threads_seen)
    loop_thread = threading.current_thread()

    async with httpx2.AsyncClient(
        transport=httpx2.ASGITransport(app=app), base_url=ORIGIN
    ) as client:
        wrong_pw = PASSWORD + "-nope"
        bad_task = asyncio.create_task(
            client.post(
                "/api/v1/auth/login",
                json={
                    "email": "ada@acme.test",
                    "password": wrong_pw,
                    "device": {"id": "d-bad", "platform": "web", "label": "Chrome"},
                },
            )
        )
        try:
            await _wait_for_gate(entered, bad_task)
            assert not bad_task.done()
            health = await client.get("/healthz")
            assert health.status_code == 200
        finally:
            release.set()

        bad_resp = await bad_task
        assert bad_resp.status_code == 401
        assert store._q("SELECT COUNT(*) FROM sessions")[0][0] == 0
        assert store._q("SELECT COUNT(*) FROM devices")[0][0] == 0
        assert store._q("SELECT last_seen_at FROM users WHERE id = ?", (uid,))[0][0] is None

        entered.clear()
        release.clear()
        unknown_task = asyncio.create_task(
            client.post(
                "/api/v1/auth/login",
                json={"email": "nobody@acme.test", "password": PASSWORD},
            )
        )
        try:
            await _wait_for_gate(entered, unknown_task)
            assert not unknown_task.done()
            health = await client.get("/healthz")
            assert health.status_code == 200
        finally:
            release.set()

        unknown_resp = await unknown_task
        assert unknown_resp.status_code == 401
        assert len(threads_seen) == 2
        assert all(t is not loop_thread for t in threads_seen)
        assert store._q("SELECT COUNT(*) FROM sessions")[0][0] == 0


async def test_owner_login_offloads_verify_and_writes_session_only_on_success(
    store: CloudStore, seed: Seed, monkeypatch: pytest.MonkeyPatch
) -> None:
    store.create_owner(OWNER_EMAIL, "Owner", OWNER_PASSWORD)
    app = _make_app(store, seed)

    entered = threading.Event()
    release = threading.Event()
    threads_seen: list[threading.Thread] = []
    _install_slow_scrypt(monkeypatch, entered, release, threads_seen)
    loop_thread = threading.current_thread()

    async with httpx2.AsyncClient(
        transport=httpx2.ASGITransport(app=app), base_url=ORIGIN
    ) as client:
        bad_task = asyncio.create_task(
            client.post(
                "/api/owner/login",
                json={"email": OWNER_EMAIL, "password": OWNER_PASSWORD + "-bad"},
                headers=H,
            )
        )
        try:
            await _wait_for_gate(entered, bad_task)
            assert not bad_task.done()
            assert (await client.get("/healthz")).status_code == 200
        finally:
            release.set()
        assert (await bad_task).status_code == 401
        assert store._q("SELECT COUNT(*) FROM sessions")[0][0] == 0

        entered.clear()
        release.clear()
        ok_task = asyncio.create_task(
            client.post(
                "/api/owner/login",
                json={"email": OWNER_EMAIL, "password": OWNER_PASSWORD},
                headers=H,
            )
        )
        try:
            await _wait_for_gate(entered, ok_task)
            assert not ok_task.done()
            assert not store._lock.locked()
            assert store._q("SELECT COUNT(*) FROM sessions")[0][0] == 0
            assert (await client.get("/healthz")).status_code == 200
        finally:
            release.set()

        ok_resp = await ok_task
        assert ok_resp.status_code == 200
        assert len(threads_seen) == 2
        assert all(t is not loop_thread for t in threads_seen)
        assert store._q("SELECT COUNT(*) FROM sessions WHERE kind = 'owner'")[0][0] == 1


async def test_signup_offloads_hash_and_keeps_event_loop_and_write_lock_free(
    store: CloudStore, seed: Seed, monkeypatch: pytest.MonkeyPatch
) -> None:
    app = _make_app(store, seed)

    entered = threading.Event()
    release = threading.Event()
    threads_seen: list[threading.Thread] = []
    _install_slow_scrypt(monkeypatch, entered, release, threads_seen)
    loop_thread = threading.current_thread()

    async with httpx2.AsyncClient(
        transport=httpx2.ASGITransport(app=app), base_url=ORIGIN
    ) as client:
        signup_task = asyncio.create_task(
            client.post(
                "/api/v1/auth/signup",
                json={
                    "company": "Acme",
                    "name": "Ada Admin",
                    "email": "ada@acme.test",
                    "password": PASSWORD,
                    "device": {"id": "dev-1", "platform": "web", "label": "Chrome"},
                },
            )
        )
        try:
            await _wait_for_gate(entered, signup_task)
            assert not signup_task.done()
            assert not store._lock.locked()
            assert store._q("SELECT COUNT(*) FROM companies")[0][0] == 0
            assert store._q("SELECT COUNT(*) FROM users")[0][0] == 0
            assert (await client.get("/healthz")).status_code == 200
        finally:
            release.set()

        resp = await signup_task
        assert resp.status_code == 201, resp.text
        assert len(threads_seen) >= 1
        assert all(t is not loop_thread for t in threads_seen)
        assert store._q("SELECT COUNT(*) FROM companies")[0][0] == 1
        assert store._q("SELECT COUNT(*) FROM sessions")[0][0] == 1


async def test_change_password_offloads_crypto_and_updates_only_after_verify(
    store: CloudStore, seed: Seed, monkeypatch: pytest.MonkeyPatch
) -> None:
    cid, uid = store.signup(company="Acme", name="Ada", email="ada@acme.test", password=PASSWORD)
    user = store._q("SELECT * FROM users WHERE id = ?", (uid,))[0]
    original_hash = str(user["pw_hash"])
    tok1 = store.open_session(user, kind="app")
    tok2 = store.open_session(user, kind="app")
    assert len(store._q("SELECT * FROM sessions WHERE revoked_at IS NULL")) == 2
    app = _make_app(store, seed)

    entered = threading.Event()
    release = threading.Event()
    threads_seen: list[threading.Thread] = []
    _install_slow_scrypt(monkeypatch, entered, release, threads_seen)
    loop_thread = threading.current_thread()

    async with httpx2.AsyncClient(
        transport=httpx2.ASGITransport(app=app), base_url=ORIGIN
    ) as client:
        bad_task = asyncio.create_task(
            client.post(
                "/api/v1/auth/password",
                json={"current": PASSWORD + "-wrong", "new": PASSWORD + "-next1"},
                headers={"authorization": f"Bearer {tok1}"},
            )
        )
        try:
            await _wait_for_gate(entered, bad_task)
            assert not bad_task.done()
            assert not store._lock.locked()
            assert (await client.get("/healthz")).status_code == 200
        finally:
            release.set()

        bad_resp = await bad_task
        assert bad_resp.status_code == 400
        assert store._q("SELECT pw_hash FROM users WHERE id = ?", (uid,))[0][0] == original_hash
        assert len(store._q("SELECT * FROM sessions WHERE revoked_at IS NULL")) == 2

        entered.clear()
        release.clear()
        new_pw = PASSWORD + "-next2"
        ok_task = asyncio.create_task(
            client.post(
                "/api/v1/auth/password",
                json={"current": PASSWORD, "new": new_pw},
                headers={"authorization": f"Bearer {tok1}"},
            )
        )
        try:
            await _wait_for_gate(entered, ok_task)
            assert not ok_task.done()
            assert not store._lock.locked()
            assert store._q("SELECT pw_hash FROM users WHERE id = ?", (uid,))[0][0] == original_hash
            assert (await client.get("/healthz")).status_code == 200
        finally:
            release.set()

        ok_resp = await ok_task
        assert ok_resp.status_code == 200, ok_resp.text
        assert all(t is not loop_thread for t in threads_seen)
        new_hash = str(store._q("SELECT pw_hash FROM users WHERE id = ?", (uid,))[0][0])
        assert new_hash != original_hash
        assert passwords.verify_password(new_pw, new_hash)
        assert len(store._q("SELECT * FROM sessions WHERE revoked_at IS NULL")) == 1
        principal = store.principal(tok1, kind="app")
        assert principal is not None
        assert principal.user_id == uid
        assert principal.company_id == cid
        assert store.principal(tok2, kind="app") is None


async def test_team_post_offloads_hash_and_keeps_event_loop_responsive(
    store: CloudStore, seed: Seed, monkeypatch: pytest.MonkeyPatch
) -> None:
    cid, uid = store.signup(company="Acme", name="Ada", email="ada@acme.test", password=PASSWORD)
    user = store._q("SELECT * FROM users WHERE id = ?", (uid,))[0]
    tok = store.open_session(user, kind="app")
    app = _make_app(store, seed)

    entered = threading.Event()
    release = threading.Event()
    threads_seen: list[threading.Thread] = []
    _install_slow_scrypt(monkeypatch, entered, release, threads_seen)
    loop_thread = threading.current_thread()

    async with httpx2.AsyncClient(
        transport=httpx2.ASGITransport(app=app), base_url=ORIGIN
    ) as client:
        invite_task = asyncio.create_task(
            client.post(
                "/api/v1/team",
                json={"email": "agent@acme.test", "name": "Agent One", "role": "agent"},
                headers={"authorization": f"Bearer {tok}"},
            )
        )
        try:
            await _wait_for_gate(entered, invite_task)
            assert not invite_task.done()
            assert not store._lock.locked()
            assert store._q("SELECT COUNT(*) FROM users WHERE company_id = ?", (cid,))[0][0] == 1
            assert (await client.get("/healthz")).status_code == 200
        finally:
            release.set()

        resp = await invite_task
        assert resp.status_code == 201, resp.text
        assert len(threads_seen) == 1
        assert threads_seen[0] is not loop_thread
        assert store._q("SELECT COUNT(*) FROM users WHERE company_id = ?", (cid,))[0][0] == 2


def test_public_store_auth_methods_keep_names_and_sync_behavior(tmp_path: Path) -> None:
    from sotto_worker.server.vault import Vault

    store = CloudStore(tmp_path / "cloud.db", Vault(SECRET))
    try:
        cid, uid = store.signup(
            company="Acme", name="Ada", email="ada@acme.test", password=PASSWORD
        )
        checked = store.check_login("ada@acme.test", PASSWORD)
        assert checked is not None
        assert checked["id"] == uid
        assert store.check_login("ada@acme.test", PASSWORD + "-wrong") is None

        who = Principal(uid, cid, "admin", None, "ada@acme.test", "Ada")
        next_pw = PASSWORD + "-new"
        store.change_password(who, PASSWORD, next_pw)
        assert store.check_login("ada@acme.test", PASSWORD) is None
        assert store.check_login("ada@acme.test", next_pw) is not None

        invited_id, temp_pw = store.invite(who, "agent@acme.test", "Agent", "agent")
        invited = store.check_login("agent@acme.test", temp_pw)
        assert invited is not None
        assert invited["id"] == invited_id
    finally:
        store.close()
