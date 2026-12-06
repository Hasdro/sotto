"""The repositories behind the CloudStore facade, sharing one Database."""

from __future__ import annotations

from typing import TYPE_CHECKING

from sotto_worker.cloud.repositories.auth import AuthRepository
from sotto_worker.cloud.repositories.bugs import BugsRepository
from sotto_worker.cloud.repositories.companies import CompaniesRepository
from sotto_worker.cloud.repositories.escalations import EscalationsRepository
from sotto_worker.cloud.repositories.keys import KeysRepository
from sotto_worker.cloud.repositories.playbook import PlaybookRepository
from sotto_worker.cloud.repositories.usage import UsageRepository
from sotto_worker.cloud.repositories.zoho import ZohoRepository

if TYPE_CHECKING:
    from sotto_worker.cloud.db import Database
    from sotto_worker.cloud.store import CloudStore


class Repositories:
    """One instance of every repository; a method that needs another domain calls it here."""

    def __init__(self, database: Database, store: CloudStore) -> None:
        self.auth = AuthRepository(database)
        self.companies = CompaniesRepository(database)
        self.keys = KeysRepository(database)
        self.playbook = PlaybookRepository(database)
        self.escalations = EscalationsRepository(database)
        self.usage = UsageRepository(database)
        self.zoho = ZohoRepository(database)
        self.bugs = BugsRepository(database)
        for repo in (
            self.auth,
            self.companies,
            self.keys,
            self.playbook,
            self.escalations,
            self.usage,
            self.zoho,
            self.bugs,
        ):
            repo.bind(self, store)
