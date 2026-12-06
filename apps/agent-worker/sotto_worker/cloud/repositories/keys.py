"""Provider keys, the BYO entitlement, AGN's platform keys and per-company model routes."""

from __future__ import annotations

import re
from collections.abc import Iterable
from typing import Any, Literal

from sotto_worker.cloud import db as dbm
from sotto_worker.cloud import features
from sotto_worker.cloud.db import CloudError, Principal, Repository
from sotto_worker.server.vault import VaultError

KEY_ENV = re.compile(r"^[A-Z][A-Z0-9_]{2,63}$")

BYO = "byo_providers"  # the entitlement's id in 403 bodies and the feature map (not a catalog id)


def key_vault(key_env: str) -> str:
    return f"platform-key:{key_env}"


class KeysRepository(Repository):
    def _ensure_byo_migrated(self) -> None:
        """T-079 BYO data migration: on the first start after the upgrade, every company that
        already has its own keys or model routes keeps them working: BYO is switched on for it
        (D-059 BYO, so nothing a company set up stops working; the owner may switch it off)."""
        done = self._db.execute(
            "SELECT 1 FROM platform_settings WHERE key = 'byo_migrated'"
        ).fetchone()
        if done is None:
            t = dbm.now_ms()
            self._db.execute("BEGIN IMMEDIATE")
            try:
                self._db.execute(
                    "INSERT OR IGNORE INTO company_byo(company_id, enabled_at)"
                    " SELECT company_id, ? FROM company_keys UNION"
                    " SELECT company_id, ? FROM company_routes",
                    (t, t),
                )
                self._db.execute(
                    "INSERT INTO platform_settings(key, value, updated_at)"
                    " VALUES ('byo_migrated', '1', ?)",
                    (t,),
                )
            except BaseException:
                self._db.execute("ROLLBACK")
                raise
            self._db.execute("COMMIT")

    def _vault_name(self, company_id: str, key_env: str) -> str:
        return f"{company_id}:{key_env}"

    def set_key(self, who: Principal, key_env: str, value: str, *, ip: str = "") -> None:
        who.require("admin")
        if not KEY_ENV.match(key_env):
            raise CloudError("invalid", "unknown key name")
        value = value.strip()
        if not 8 <= len(value) <= 400 or any(c.isspace() for c in value):
            raise CloudError("invalid", "that does not look like a key")
        blob = self._vault.encrypt(self._vault_name(who.company, key_env), value)
        with self._tx() as db:
            db.execute(
                "INSERT INTO company_keys(company_id, key_env, ciphertext, updated_at)"
                " VALUES (?,?,?,?) ON CONFLICT(company_id, key_env) DO UPDATE SET"
                " ciphertext = excluded.ciphertext, updated_at = excluded.updated_at",
                (who.company, key_env, blob, dbm.now_ms()),
            )
            self.audit(db, "key.set", key_env, company_id=who.company, actor=who, ip=ip)

    def delete_key(self, who: Principal, key_env: str, *, ip: str = "") -> None:
        who.require("admin")
        with self._tx() as db:
            db.execute(
                "DELETE FROM company_keys WHERE company_id = ? AND key_env = ?",
                (who.company, key_env),
            )
            self.audit(db, "key.deleted", key_env, company_id=who.company, actor=who, ip=ip)

    def stored_key(self, who: Principal, key_env: str) -> str | None:
        """One key for a server-side use (minting a short-lived STT token); never sent out."""
        rows = self._q(
            "SELECT ciphertext FROM company_keys WHERE company_id = ? AND key_env = ?",
            (who.company, key_env),
        )
        if not rows:
            return None
        try:
            return self._vault.decrypt(
                self._vault_name(who.company, key_env), rows[0]["ciphertext"]
            )
        except VaultError:
            return None

    def key_status(self, who: Principal) -> dict[str, int]:
        """The keys a call of this company can use (D-059): AGN's platform keys, and the
        company's own while BYO is on (its own key wins). Times only, never a key."""
        return {env: at for env, (at, _source) in self.key_sources(who).items()}

    def own_key_status(self, who: Principal) -> dict[str, int]:
        rows = self._q(
            "SELECT key_env, updated_at FROM company_keys WHERE company_id = ?", (who.company,)
        )
        return {r["key_env"]: int(r["updated_at"]) for r in rows}

    def key_sources(self, who: Principal) -> dict[str, tuple[int, str]]:
        """{key name: (updated_at, "platform" | "company")}."""
        out = (
            {}
            if who.company_id is not None and self.pending_signup(who.company)
            else {
                env: (int(s["updated_at"]), "platform")
                for env, s in self.platform_key_status().items()
            }
        )
        if who.company_id is not None and self.byo_on(who.company):
            out.update({env: (at, "company") for env, at in self.own_key_status(who).items()})
        return out

    def effective_key(
        self, who: Principal, key_env: str, *, platform_withheld: bool = False
    ) -> str | None:
        """The key a server-side use (a short-lived STT token) takes for this company.
        `platform_withheld` (ZC-12 spend cap reached) leaves only the company's own BYO key."""
        found = self.effective_key_source(who, key_env, platform_withheld=platform_withheld)
        return None if found is None else found[0]

    def effective_key_source(
        self, who: Principal, key_env: str, *, platform_withheld: bool = False
    ) -> tuple[str, Literal["platform", "company"]] | None:
        """`effective_key` plus whose key it is, for the spend ledger (BYO is the company's own
        spend, AGN's platform key is AGN's)."""
        if who.company_id is not None and self.byo_on(who.company):
            own = self.stored_key(who, key_env)
            if own:
                return own, "company"
        if platform_withheld:
            return None
        if who.company_id is not None and self.pending_signup(who.company):
            return None
        shared = self.platform_key(key_env)
        return None if not shared else (shared, "platform")

    def keys_for_call(
        self,
        who: Principal,
        needed: set[str] | None = None,
        *,
        ip: str = "",
        platform_withheld: bool = False,
    ) -> dict[str, str]:
        """Decrypted keys for a signed-in user of this company whose plan allows calls (D-022):
        only the ones in `needed` (the keys the company's current model routes use), never a key
        that has a short-lived token path. Each delivery is in the audit log. `platform_withheld`
        (ZC-12: the company reached its monthly spend cap) drops AGN's platform keys; BYO keys
        are the company's own spend and still go out (D-059)."""
        out = (
            {}
            if platform_withheld or self.pending_signup(who.company)
            else self.platform_keys(needed)
        )
        if self.byo_on(who.company):  # D-059: the company's own keys only with BYO
            rows = self._q(
                "SELECT key_env, ciphertext FROM company_keys WHERE company_id = ?",
                (who.company,),
            )
            for r in rows:
                if needed is not None and r["key_env"] not in needed:
                    continue
                try:
                    out[r["key_env"]] = self._vault.decrypt(
                        self._vault_name(who.company, r["key_env"]), r["ciphertext"]
                    )
                except VaultError:
                    continue
        if needed is not None and out:
            with self._tx() as db:
                names = ",".join(sorted(out))
                self.audit(db, "keys.delivered", names, company_id=who.company, actor=who, ip=ip)
        return out

    def routes(self, company_id: str) -> dict[str, tuple[str, str]]:
        rows = self._q(
            "SELECT stage, provider_id, model FROM company_routes WHERE company_id = ?",
            (company_id,),
        )
        return {r["stage"]: (r["provider_id"], r["model"]) for r in rows}

    def set_route(
        self, who: Principal, stage: str, provider_id: str, model: str, *, ip: str = ""
    ) -> None:
        who.require("admin")
        with self._tx() as db:
            prev_row = db.execute(
                "SELECT provider_id, model FROM company_routes WHERE company_id = ? AND stage = ?",
                (who.company, stage),
            ).fetchone()
            prev = f"{prev_row['provider_id']}/{prev_row['model']}" if prev_row else None
            db.execute(
                "INSERT INTO company_routes(company_id, stage, provider_id, model, updated_at)"
                " VALUES (?,?,?,?,?) ON CONFLICT(company_id, stage) DO UPDATE SET"
                " provider_id = excluded.provider_id, model = excluded.model,"
                " updated_at = excluded.updated_at",
                (who.company, stage, provider_id, model, dbm.now_ms()),
            )
            self.audit(
                db,
                "route.set",
                f"{stage}={provider_id}/{model}",
                company_id=who.company,
                actor=who,
                ip=ip,
                setting_key=f"route.{stage}",
                previous_value=prev,
                new_value=f"{provider_id}/{model}",
            )

    def reset_route(self, who: Principal, stage: str, *, ip: str = "") -> None:
        who.require("admin")
        with self._tx() as db:
            prev_row = db.execute(
                "SELECT provider_id, model FROM company_routes WHERE company_id = ? AND stage = ?",
                (who.company, stage),
            ).fetchone()
            prev = f"{prev_row['provider_id']}/{prev_row['model']}" if prev_row else None
            db.execute(
                "DELETE FROM company_routes WHERE company_id = ? AND stage = ?",
                (who.company, stage),
            )
            self.audit(
                db,
                "route.reset",
                stage,
                company_id=who.company,
                actor=who,
                ip=ip,
                setting_key=f"route.{stage}",
                previous_value=prev,
                new_value=None,
            )

    def byo_on(self, company_id: str) -> bool:
        return bool(self._q("SELECT 1 FROM company_byo WHERE company_id = ?", (company_id,)))

    def byo_state(self, company_id: str | None) -> features.Effective:
        if company_id is not None and self.byo_on(company_id):
            return features.Effective("available")
        return features.Effective("off_by_platform")

    def pending_signup(self, company_id: str) -> bool:
        """A self-signup company the owner has not approved yet: it can sign in and look around,
        but gets none of AGN's paid keys (security review H1: a throwaway sign-up must not be a way
        to read AGN's vendor keys off a device). Per-tenant sub-keys replace this in ZC-12."""
        return bool(
            self._q(
                "SELECT 1 FROM signups WHERE company_id = ? AND approved_at IS NULL", (company_id,)
            )
        )

    def purge_retired(self, t: int | None = None) -> list[str]:
        """Deletes retiring keys past their window; the names, for the log."""
        t = dbm.now_ms() if t is None else t
        rows = self._q("SELECT key_env FROM platform_keys_retiring WHERE retire_at <= ?", (t,))
        if rows:
            with self._tx() as db:
                db.execute("DELETE FROM platform_keys_retiring WHERE retire_at <= ?", (t,))
                for r in rows:
                    self.audit(db, "owner.key.retired", str(r["key_env"]))
        return [str(r["key_env"]) for r in rows]

    def platform_key(self, key_env: str) -> str | None:
        """One platform key, for server-side use (a test, a short-lived STT token) or a bundle."""
        rows = self._q("SELECT ciphertext FROM platform_keys WHERE key_env = ?", (key_env,))
        if not rows:
            return None
        try:
            return self._vault.decrypt(key_vault(key_env), rows[0]["ciphertext"])
        except VaultError:
            return None

    def platform_keys(self, names: Iterable[str] | None = None) -> dict[str, str]:
        wanted = None if names is None else set(names)
        out: dict[str, str] = {}
        for r in self._q("SELECT key_env FROM platform_keys"):
            env = str(r["key_env"])
            if wanted is not None and env not in wanted:
                continue
            value = self.platform_key(env)
            if value:
                out[env] = value
        return out

    def platform_key_status(self) -> dict[str, dict[str, Any]]:
        """Status only (set, when, last test, rotation window): never a key, not even a part."""
        self.purge_retired()
        retiring = {
            str(r["key_env"]): {
                "rotated_at": int(r["rotated_at"]),
                "retire_at": int(r["retire_at"]),
            }
            for r in self._q("SELECT key_env, rotated_at, retire_at FROM platform_keys_retiring")
        }
        return {
            str(r["key_env"]): {
                "updated_at": int(r["updated_at"]),
                "test": None
                if r["tested_at"] is None
                else {
                    "ok": bool(r["test_ok"]),
                    "at": int(r["tested_at"]),
                    "detail": str(r["test_detail"] or ""),
                },
                "retiring": retiring.get(str(r["key_env"])),
            }
            for r in self._q("SELECT * FROM platform_keys")
        }
