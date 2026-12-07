"""ARCH-02: the repositories behind the CloudStore facade."""

from __future__ import annotations

import inspect
from pathlib import Path
from typing import Any

import pytest

from sotto_worker.cloud import db
from sotto_worker.cloud import store as store_module
from sotto_worker.cloud.repositories import Repositories
from sotto_worker.cloud.repositories.auth import AuthRepository
from sotto_worker.cloud.repositories.bugs import BugsRepository
from sotto_worker.cloud.repositories.companies import CompaniesRepository
from sotto_worker.cloud.repositories.escalations import EscalationsRepository
from sotto_worker.cloud.repositories.keys import KeysRepository
from sotto_worker.cloud.repositories.playbook import PlaybookRepository
from sotto_worker.cloud.repositories.usage import UsageRepository
from sotto_worker.cloud.repositories.zoho import ZohoRepository
from sotto_worker.cloud.store import CloudStore

REPOSITORIES = {
    "auth": AuthRepository,
    "companies": CompaniesRepository,
    "keys": KeysRepository,
    "playbook": PlaybookRepository,
    "escalations": EscalationsRepository,
    "usage": UsageRepository,
    "zoho": ZohoRepository,
    "bugs": BugsRepository,
}

# Lookups that moved out of owner/platform.py; callers reach them through the platform module.
PLATFORM_LOOKUPS = {
    "byo_on",
    "byo_state",
    "pending_signup",
    "purge_retired",
    "platform_key",
    "platform_keys",
    "platform_key_status",
    "dc_clients",
}


def _public(cls: type) -> set[str]:
    return {n for n, _ in inspect.getmembers(cls, callable) if not n.startswith("_")} - {"bind"}


def test_every_repository_is_wired_and_shares_one_database(store: CloudStore) -> None:
    assert isinstance(store.repos, Repositories)
    assert isinstance(store.database, db.Database)
    for name, cls in REPOSITORIES.items():
        repo = getattr(store.repos, name)
        assert isinstance(repo, cls)
        assert issubclass(cls, db.Repository)
        assert repo._d is store.database


def test_the_facade_keeps_every_public_repository_method() -> None:
    for name, cls in REPOSITORIES.items():
        missing = _public(cls) - _public(CloudStore) - PLATFORM_LOOKUPS
        assert not missing, f"CloudStore lost {sorted(missing)} of {name}"


@pytest.mark.parametrize(
    ("repo", "method", "args"),
    [
        ("companies", "company_row", ("c1",)),
        ("auth", "user_row", ("u1",)),
        ("keys", "key_status", ("c1",)),
        ("playbook", "playbook", ("c1",)),
        ("escalations", "escalations", ("c1",)),
        ("usage", "call_started_by", ("who", "call")),
        ("zoho", "zoho_connected", ("u1",)),
        ("bugs", "bug_report", ("b1",)),
    ],
)
def test_the_facade_delegates_to_its_repository(
    store: CloudStore,
    monkeypatch: pytest.MonkeyPatch,
    repo: str,
    method: str,
    args: tuple[Any, ...],
) -> None:
    sentinel = object()
    seen: list[tuple[Any, ...]] = []

    def fake(*a: Any, **_k: Any) -> object:
        seen.append(a)
        return sentinel

    monkeypatch.setattr(getattr(store.repos, repo), method, fake)
    assert getattr(store, method)(*args) is sentinel
    assert seen == [args]


def test_a_repository_calls_another_domain_through_its_repository(
    store: CloudStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(store.repos.keys, "byo_on", lambda _company_id: True)
    assert store.repos.keys.byo_on("any") is True
    monkeypatch.setattr(store.repos.companies, "company_row", lambda _c: {"id": "x"})
    assert store.company_row("anything") == {"id": "x"}


def test_the_platform_lookups_run_in_the_keys_and_zoho_repositories(store: CloudStore) -> None:
    from sotto_worker.cloud.owner import platform

    assert platform.byo_on(store, "nobody") is False
    assert store.repos.keys.byo_on("nobody") is False
    assert platform.pending_signup(store, "nobody") is False
    assert platform.platform_keys(store) == {}
    assert platform.dc_clients(store) == store.repos.zoho.dc_clients() == {}


def test_store_has_no_import_of_the_owner_platform_module() -> None:
    text = Path(store_module.__file__).read_text()
    assert "owner import platform" not in text
    assert "owner.platform" not in text


def test_the_names_other_modules_import_from_store_are_still_there() -> None:
    for name in (
        "CloudError",
        "Principal",
        "now_ms",
        "plan_state",
        "DAY_MS",
        "EMAIL",
        "KEY_ENV",
        "REVIEW_DIMENSIONS",
        "GITHUB_REPO",
        "ZOHO_NOTIFY_SCOPE",
        "ADDENDUM_MAX_CHARS",
        "_INTELLIGENCE_DEFAULTS",
        "_token_hash",
    ):
        assert hasattr(store_module, name), name
