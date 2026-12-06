"""Zoho (D-031): OAuth clients, per-person connections, write ledger and call briefs."""

from __future__ import annotations

import json
import re
import secrets
import sqlite3
from typing import Any, cast

from sotto_worker.cloud import db as dbm
from sotto_worker.cloud.db import (
    DAY_MS,
    CloudError,
    Principal,
    Repository,
    _clean,
    _token_hash,
)
from sotto_worker.server.vault import VaultError


class ZohoRepository(Repository):
    # --- Zoho (D-031) --------------------------------------------------------------------------
    # Secrets are written here and read only by the server's own Zoho calls; no method that
    # answers an API request returns a client secret, a client ID or a token.
    PLATFORM_ZOHO = "zoho-client:platform"

    def _zoho_client_blob(self, client_id: str, client_secret: str) -> str:
        client_id, client_secret = client_id.strip(), client_secret.strip()
        for value, what in ((client_id, "client ID"), (client_secret, "client secret")):
            if not 8 <= len(value) <= 200 or any(c.isspace() for c in value):
                raise CloudError("invalid", f"that does not look like a Zoho {what}")
        return json.dumps({"client_id": client_id, "client_secret": client_secret})

    @staticmethod
    def _zoho_dc(dc: str) -> str:
        from sotto_worker.cloud.zoho.oauth import ACCOUNTS

        dc = (dc or "us").strip().lower()
        if dc not in ACCOUNTS:
            raise CloudError("invalid", "unknown Zoho data centre")
        return dc

    def set_platform_zoho_client(
        self, owner: Principal, client_id: str, client_secret: str, dc: str, *, ip: str = ""
    ) -> None:
        if not owner.is_owner:
            raise CloudError("forbidden", "only the platform owner can do this")
        blob = self._vault.encrypt(
            self.PLATFORM_ZOHO, self._zoho_client_blob(client_id, client_secret)
        )
        with self._tx() as db:
            db.execute(
                "INSERT INTO zoho_platform_client(id, ciphertext, dc, updated_at) VALUES (1,?,?,?)"
                " ON CONFLICT(id) DO UPDATE SET ciphertext = excluded.ciphertext,"
                " dc = excluded.dc, updated_at = excluded.updated_at",
                (blob, self._zoho_dc(dc), dbm.now_ms()),
            )
            self.audit(db, "owner.zoho_client.set", self._zoho_dc(dc), actor=owner, ip=ip)

    def delete_platform_zoho_client(self, owner: Principal, *, ip: str = "") -> None:
        if not owner.is_owner:
            raise CloudError("forbidden", "only the platform owner can do this")
        with self._tx() as db:
            db.execute("DELETE FROM zoho_platform_client")
            self.audit(db, "owner.zoho_client.deleted", "", actor=owner, ip=ip)

    def set_org_zoho_client(
        self, who: Principal, client_id: str, client_secret: str, dc: str, *, ip: str = ""
    ) -> None:
        who.require("admin")
        blob = self._vault.encrypt(
            f"zoho-client:{who.company}", self._zoho_client_blob(client_id, client_secret)
        )
        with self._tx() as db:
            db.execute(
                "INSERT INTO company_zoho_client(company_id, ciphertext, dc, updated_at)"
                " VALUES (?,?,?,?) ON CONFLICT(company_id) DO UPDATE SET"
                " ciphertext = excluded.ciphertext, dc = excluded.dc,"
                " updated_at = excluded.updated_at",
                (who.company, blob, self._zoho_dc(dc), dbm.now_ms()),
            )
            self.audit(
                db, "zoho_client.set", self._zoho_dc(dc), company_id=who.company, actor=who, ip=ip
            )

    def owner_set_org_zoho_client(
        self,
        owner: Principal,
        company_id: str,
        client_id: str,
        client_secret: str,
        dc: str,
        *,
        ip: str = "",
    ) -> None:
        """D-064: the per-org client is an owner-console override now."""
        if not owner.is_owner:
            raise CloudError("forbidden", "only the platform owner can do this")
        self._repos.companies.company_row(company_id)
        blob = self._vault.encrypt(
            f"zoho-client:{company_id}", self._zoho_client_blob(client_id, client_secret)
        )
        with self._tx() as db:
            db.execute(
                "INSERT INTO company_zoho_client(company_id, ciphertext, dc, updated_at)"
                " VALUES (?,?,?,?) ON CONFLICT(company_id) DO UPDATE SET"
                " ciphertext = excluded.ciphertext, dc = excluded.dc,"
                " updated_at = excluded.updated_at",
                (company_id, blob, self._zoho_dc(dc), dbm.now_ms()),
            )
            self.audit(
                db,
                "owner.zoho_client.override",
                self._zoho_dc(dc),
                company_id=company_id,
                actor=owner,
                ip=ip,
            )

    def owner_delete_org_zoho_client(
        self, owner: Principal, company_id: str, *, ip: str = ""
    ) -> None:
        if not owner.is_owner:
            raise CloudError("forbidden", "only the platform owner can do this")
        with self._tx() as db:
            db.execute("DELETE FROM company_zoho_client WHERE company_id = ?", (company_id,))
            self.audit(
                db,
                "owner.zoho_client.override_removed",
                "",
                company_id=company_id,
                actor=owner,
                ip=ip,
            )

    def delete_org_zoho_client(self, who: Principal, *, ip: str = "") -> None:
        who.require("admin")
        with self._tx() as db:
            db.execute("DELETE FROM company_zoho_client WHERE company_id = ?", (who.company,))
            self.audit(db, "zoho_client.deleted", "", company_id=who.company, actor=who, ip=ip)

    def zoho_client_status(self, company_id: str | None) -> dict[str, Any]:
        """What the screens may know: whether each client exists, its data centre and date."""
        out: dict[str, Any] = {}
        rows = self._q("SELECT dc, updated_at FROM zoho_platform_client") or self._q(
            "SELECT dc, updated_at FROM zoho_dc_clients ORDER BY dc = 'us' DESC, dc LIMIT 1"
        )  # ZC-01: per-DC platform clients count as the platform client too
        out["platform"] = (
            {"configured": True, "dc": rows[0]["dc"], "updated_at": int(rows[0]["updated_at"])}
            if rows
            else {"configured": False}
        )
        if company_id is not None:
            rows = self._q(
                "SELECT dc, updated_at FROM company_zoho_client WHERE company_id = ?",
                (company_id,),
            )
            out["org"] = (
                {"configured": True, "dc": rows[0]["dc"], "updated_at": int(rows[0]["updated_at"])}
                if rows
                else {"configured": False}
            )
            org = self._zoho_org_client(company_id) if rows else None
            if org is not None:  # the last 4 of the client ID only, never the secret (D-064)
                out["org"]["client_id_tail"] = str(org["client_id"])[-4:]
            out["active"] = (
                "org"
                if out["org"]["configured"]
                else "platform"
                if out["platform"]["configured"]
                else None
            )
        return out

    def zoho_client_main(self) -> dict[str, Any] | None:
        """The platform client (server-side), with its home DC and date."""
        rows = self._q("SELECT ciphertext, dc, updated_at FROM zoho_platform_client")
        if not rows:
            return None
        try:
            data = json.loads(self._vault.decrypt(self.PLATFORM_ZOHO, rows[0]["ciphertext"]))
        except VaultError:
            return None
        return {**data, "dc": str(rows[0]["dc"]), "updated_at": int(rows[0]["updated_at"])}

    def zoho_client(self, company_id: str, dc: str | None = None) -> dict[str, Any] | None:
        """The OAuth client this org's people use (ZC-01, D-064): the owner-set override for the
        org, else the platform client of the person's DC family, else the main platform client.
        `by_dc` carries the platform's per-DC credentials, so the code swap at another DC's
        accounts server uses that DC's secret (Zoho multi-DC: same client ID, a secret per DC).
        Server-side use only (`scope` says which, for the connection row)."""
        org = self._zoho_org_client(company_id)
        if org is not None:
            return {**org, "by_dc": {}}
        per_dc = self.dc_clients()
        main = self.zoho_client_main()
        by_dc = {
            k: {"client_id": v["client_id"], "client_secret": v["client_secret"]}
            for k, v in per_dc.items()
        }
        if dc is not None and dc in per_dc:
            return {**per_dc[dc], "dc": dc, "scope": "platform", "by_dc": by_dc}
        if main is not None:
            return {
                "client_id": main["client_id"],
                "client_secret": main["client_secret"],
                "dc": main["dc"],
                "scope": "platform",
                "by_dc": by_dc,
            }
        if per_dc:  # only per-DC clients: the US one first, else any
            first = "us" if "us" in per_dc else sorted(per_dc)[0]
            return {**per_dc[first], "dc": first, "scope": "platform", "by_dc": by_dc}
        return None

    def _zoho_org_client(self, company_id: str) -> dict[str, str] | None:
        rows = self._q(
            "SELECT ciphertext, dc FROM company_zoho_client WHERE company_id = ?", (company_id,)
        )
        if not rows:
            return None
        try:
            data = json.loads(
                self._vault.decrypt(f"zoho-client:{company_id}", rows[0]["ciphertext"])
            )
        except VaultError:
            return None
        return {**data, "dc": str(rows[0]["dc"]), "scope": "org"}

    def zoho_new_state(
        self, who: Principal, redirect_uri: str, *, ttl_ms: int = 10 * 60_000
    ) -> str:
        state = secrets.token_urlsafe(32)
        t = dbm.now_ms()
        with self._tx() as db:
            db.execute("DELETE FROM zoho_states WHERE expires_at < ?", (t - DAY_MS,))
            db.execute(
                "INSERT INTO zoho_states(state_hash, company_id, user_id, device_id,"
                " redirect_uri, expires_at) VALUES (?,?,?,?,?,?)",
                (
                    _token_hash(state),
                    who.company,
                    who.user_id,
                    who.device_id,
                    redirect_uri,
                    t + ttl_ms,
                ),
            )
        return state

    def zoho_peek_state(self, state: str) -> sqlite3.Row | None:
        """A live, unused state (for /auth/zoho/start); does not spend it."""
        if not state or len(state) > 100:
            return None
        rows = self._q(
            "SELECT s.*, u.email FROM zoho_states s JOIN users u ON u.id = s.user_id"
            " WHERE s.state_hash = ? AND s.used_at IS NULL AND s.expires_at >= ?",
            (_token_hash(state), dbm.now_ms()),
        )
        return rows[0] if rows else None

    def zoho_bind_browser(self, state: str, browser: str) -> bool:
        """/auth/zoho/start: the first browser that opens the link gets a cookie; only that
        browser may reopen it ("Change"), cancel or complete the flow. A leaked link opened
        later in another browser is refused (security review, T-074)."""
        with self._tx() as db:
            cur = db.execute(
                "UPDATE zoho_states SET browser_hash = ? WHERE state_hash = ? AND used_at IS NULL"
                " AND (browser_hash IS NULL OR browser_hash = ?)",
                (_token_hash(browser), _token_hash(state), _token_hash(browser)),
            )
            return cur.rowcount == 1

    def zoho_spend_state(self, state: str, browser: str) -> sqlite3.Row | None:
        """Spends a state once (the callback), from the browser bound at /start. A replay, an
        unknown or expired state, or another browser: None."""
        if not state or len(state) > 100 or not browser or len(browser) > 100:
            return None
        h, t = _token_hash(state), dbm.now_ms()
        with self._tx() as db:
            row = db.execute(
                "SELECT s.*, u.role, u.email FROM zoho_states s JOIN users u ON u.id = s.user_id"
                " WHERE s.state_hash = ? AND s.used_at IS NULL AND s.expires_at >= ?"
                " AND u.active = 1",
                (h, t),
            ).fetchone()
            if row is None or not secrets.compare_digest(
                str(row["browser_hash"] or ""), _token_hash(browser)
            ):
                return None
            db.execute("UPDATE zoho_states SET used_at = ? WHERE state_hash = ?", (t, h))
        return cast(sqlite3.Row, row)

    def zoho_save_connection(
        self,
        company_id: str,
        user_id: str,
        *,
        refresh_token: str,
        accounts_server: str,
        api_domain: str,
        client_scope: str,
        scopes: str = "",
        dc: str | None = None,
        ip: str = "",
    ) -> None:
        blob = self._vault.encrypt(f"zoho-refresh:{company_id}:{user_id}", refresh_token)
        with self._tx() as db:
            db.execute(
                "INSERT INTO zoho_connections(company_id, user_id, ciphertext, accounts_server,"
                " api_domain, client_scope, connected_at, scopes, dc, failed_at)"
                " VALUES (?,?,?,?,?,?,?,?,?,NULL)"
                " ON CONFLICT(company_id, user_id) DO UPDATE SET ciphertext = excluded.ciphertext,"
                " accounts_server = excluded.accounts_server, api_domain = excluded.api_domain,"
                " client_scope = excluded.client_scope, connected_at = excluded.connected_at,"
                " scopes = excluded.scopes, dc = excluded.dc, failed_at = NULL",
                (
                    company_id,
                    user_id,
                    blob,
                    accounts_server,
                    api_domain,
                    client_scope,
                    dbm.now_ms(),
                    scopes,
                    dc,
                ),
            )
            if dc:  # the first detected DC becomes the org's default (ZC-02)
                db.execute(
                    "INSERT OR IGNORE INTO zoho_org_dc(company_id, dc, updated_at) VALUES (?,?,?)",
                    (company_id, dc, dbm.now_ms()),
                )
            db.execute(
                "INSERT INTO audit(at, company_id, actor_id, action, detail, ip)"
                " VALUES (?,?,?,?,?,?)",
                (dbm.now_ms(), company_id, user_id, "zoho.connected", api_domain, ip),
            )

    def zoho_choose_dc(self, state: str, dc: str | None) -> None:
        """/auth/zoho/start?dc=…: the person's manual DC choice for this flow (None = detect)."""
        with self._tx() as db:
            db.execute(
                "UPDATE zoho_states SET dc = ? WHERE state_hash = ? AND used_at IS NULL",
                (dc, _token_hash(state)),
            )

    def zoho_known_dc(self, company_id: str, user_id: str) -> str | None:
        """The DC this person connected from before, else the org's default (ZC-02)."""
        rows = self._q(
            "SELECT dc FROM zoho_connections"
            " WHERE company_id = ? AND user_id = ? AND dc IS NOT NULL",
            (company_id, user_id),
        ) or self._q("SELECT dc FROM zoho_org_dc WHERE company_id = ?", (company_id,))
        return str(rows[0]["dc"]) if rows else None

    def zoho_mark_refresh(self, who: Principal, *, ok: bool) -> None:
        """ZC-14: remember that Zoho refused this person's refresh token (cleared on success)."""
        with self._tx() as db:
            db.execute(
                "UPDATE zoho_connections SET failed_at = ? WHERE company_id = ? AND user_id = ?",
                (None if ok else dbm.now_ms(), who.company, who.user_id),
            )

    def zoho_connected(self, who: Principal) -> bool:
        if who.company_id is None:
            return False
        return bool(
            self._q(
                "SELECT 1 FROM zoho_connections WHERE company_id = ? AND user_id = ?",
                (who.company_id, who.user_id),
            )
        )

    def zoho_scopes(self, who: Principal) -> set[str]:
        """The scopes this person's Zoho connection was granted (no token is decrypted)."""
        rows = self._q(
            "SELECT scopes FROM zoho_connections WHERE company_id = ? AND user_id = ?",
            (who.company, who.user_id),
        )
        return set(str(rows[0]["scopes"] or "").split(",")) if rows else set()

    def zoho_connection(self, who: Principal) -> dict[str, Any] | None:
        """This person's connection with the refresh token decrypted (server-side use only)."""
        rows = self._q(
            "SELECT * FROM zoho_connections WHERE company_id = ? AND user_id = ?",
            (who.company, who.user_id),
        )
        if not rows:
            return None
        r = rows[0]
        try:
            token = self._vault.decrypt(
                f"zoho-refresh:{r['company_id']}:{r['user_id']}", r["ciphertext"]
            )
        except VaultError:
            return None
        return {
            "refresh_token": token,
            "accounts_server": str(r["accounts_server"]),
            "api_domain": str(r["api_domain"]),
            "client_scope": str(r["client_scope"]),
            "connected_at": int(r["connected_at"]),
            "scopes": str(r["scopes"] or ""),
        }

    def zoho_connection_status(self, who: Principal) -> dict[str, Any]:
        rows = self._q(
            "SELECT api_domain, connected_at, scopes, dc, failed_at FROM zoho_connections"
            " WHERE company_id = ? AND user_id = ?",
            (who.company, who.user_id),
        )
        if not rows:
            return {"connected": False}
        from sotto_worker.cloud.zoho.oauth import missing_scopes

        return {
            "connected": True,
            "api_domain": str(rows[0]["api_domain"]),
            "connected_at": int(rows[0]["connected_at"]),
            # Connected before writes existed: reads work, saving to Zoho needs a reconnect.
            "needs_reconnect": bool(missing_scopes(rows[0]["scopes"]))
            or rows[0]["failed_at"] is not None,
            "dc": rows[0]["dc"],
        }

    def zoho_delete_connection(self, who: Principal, *, ip: str = "") -> None:
        with self._tx() as db:
            db.execute(
                "DELETE FROM zoho_connections WHERE company_id = ? AND user_id = ?",
                (who.company, who.user_id),
            )
            self.audit(db, "zoho.disconnected", "", company_id=who.company, actor=who, ip=ip)

    def zoho_audit(self, who: Principal, action: str, detail: str, *, ip: str = "") -> None:
        with self._tx() as db:
            self.audit(db, action, detail, company_id=who.company, actor=who, ip=ip)

    def zoho_write_begin(self, who: Principal, idem_key: str, kind: str) -> dict[str, Any] | None:
        """Claims an idempotency key. Returns the earlier result when this key already wrote
        (a retry), raises when the same key is still in flight, None when the caller may write."""
        if not re.fullmatch(r"[A-Za-z0-9_-]{8,64}", idem_key or ""):
            raise CloudError("invalid", "send an idempotency key")
        with self._tx() as db:
            row = db.execute(
                "SELECT kind, status, zoho_id FROM zoho_writes"
                " WHERE company_id = ? AND user_id = ? AND idem_key = ?",
                (who.company, who.user_id, idem_key),
            ).fetchone()
            if row is not None:
                if row["kind"] != kind:
                    raise CloudError("invalid", "that key was used for another action")
                if row["status"] == "done":
                    return {"id": row["zoho_id"], "repeat": True}
                if row["status"] == "unknown":
                    raise CloudError(
                        "zoho_unknown", "Zoho did not confirm; check Zoho before trying again"
                    )
                raise CloudError("in_flight", "this action is still being saved")
            db.execute(
                "INSERT INTO zoho_writes(company_id, user_id, idem_key, kind, status, created_at)"
                " VALUES (?,?,?,?, 'pending', ?)",
                (who.company, who.user_id, idem_key, kind, dbm.now_ms()),
            )
        return None

    def zoho_write_done(
        self, who: Principal, idem_key: str, kind: str, zoho_id: str, detail: str, *, ip: str = ""
    ) -> None:
        with self._tx() as db:
            db.execute(
                "UPDATE zoho_writes SET status = 'done', zoho_id = ?"
                " WHERE company_id = ? AND user_id = ? AND idem_key = ?",
                (zoho_id, who.company, who.user_id, idem_key),
            )
            self.audit(db, f"zoho.write.{kind}", detail, company_id=who.company, actor=who, ip=ip)

    def zoho_write_failed(self, who: Principal, idem_key: str, kind: str, why: str) -> None:
        """Nothing was written: free the key so the agent can try again (and log the try)."""
        with self._tx() as db:
            db.execute(
                "DELETE FROM zoho_writes WHERE company_id = ? AND user_id = ? AND idem_key = ?"
                " AND status = 'pending'",
                (who.company, who.user_id, idem_key),
            )
            self.audit(db, f"zoho.write.{kind}.failed", why[:60], company_id=who.company, actor=who)

    def zoho_write_unknown(self, who: Principal, idem_key: str, kind: str, why: str) -> None:
        """Zoho may have written it (timeout, 5xx): keep the key so a retry never doubles."""
        with self._tx() as db:
            db.execute(
                "UPDATE zoho_writes SET status = 'unknown'"
                " WHERE company_id = ? AND user_id = ? AND idem_key = ? AND status = 'pending'",
                (who.company, who.user_id, idem_key),
            )
            self.audit(
                db, f"zoho.write.{kind}.unknown", why[:60], company_id=who.company, actor=who
            )

    def save_call_brief(self, who: Principal, call_id: str, brief: dict[str, Any]) -> None:
        call_id = _clean(call_id, "call_id", 64)
        raw = json.dumps(brief, ensure_ascii=False)
        if len(raw) > 8000:
            raise CloudError("too_large", "the brief is too long")
        with self._tx() as db:
            owner = db.execute(
                "SELECT user_id FROM call_briefs WHERE company_id = ? AND call_id = ?",
                (who.company, call_id),
            ).fetchone()
            if owner is not None and owner["user_id"] != who.user_id:
                raise CloudError("taken", "that call belongs to someone else")
            db.execute(
                "INSERT INTO call_briefs(company_id, user_id, call_id, brief_json, updated_at)"
                " VALUES (?,?,?,?,?) ON CONFLICT(company_id, call_id) DO UPDATE SET"
                " brief_json = excluded.brief_json, updated_at = excluded.updated_at",
                (who.company, who.user_id, call_id, raw, dbm.now_ms()),
            )

    def call_brief(self, who: Principal, call_id: str) -> dict[str, Any] | None:
        """The caller's own brief; admins and managers see their company's."""
        sql = "SELECT brief_json FROM call_briefs WHERE company_id = ? AND call_id = ?"
        args: tuple[Any, ...] = (who.company, call_id)
        if who.role == "agent":
            sql += " AND user_id = ?"
            args = (*args, who.user_id)
        rows = self._q(sql, args)
        return cast(dict[str, Any], json.loads(rows[0]["brief_json"])) if rows else None

    def dc_clients(self) -> dict[str, dict[str, str]]:
        """{dc: {client_id, client_secret}}: server-side only."""
        out: dict[str, dict[str, str]] = {}
        for r in self._q("SELECT dc, ciphertext FROM zoho_dc_clients"):
            try:
                out[str(r["dc"])] = json.loads(
                    self._vault.decrypt(f"zoho-dc-client:{r['dc']}", r["ciphertext"])
                )
            except VaultError:
                continue
        return out
