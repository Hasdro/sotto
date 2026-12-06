"""Bug reports, issue attachments and the GitHub link."""

from __future__ import annotations

import re
import uuid
from typing import Any

from sotto_worker.cloud import db as dbm
from sotto_worker.cloud.db import CloudError, Principal, Repository, _clean
from sotto_worker.server.vault import VaultError

BUG_STATUSES = ("new", "reviewed", "submitted", "closed")

GITHUB_VAULT = "platform:github"  # the vault name binds the token to this one slot

GITHUB_REPO = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")  # owner/repo, nothing else


class BugsRepository(Repository):
    def github_status(self) -> dict[str, Any]:
        """What the console may know: the repo and when the token was saved. Never the token."""
        rows = self._q("SELECT repo, updated_at FROM platform_github WHERE id = 1")
        if not rows:
            return {"configured": False, "repo": None, "updated_at": None}
        return {
            "configured": True,
            "repo": str(rows[0]["repo"]),
            "updated_at": int(rows[0]["updated_at"]),
        }

    def github_save(
        self, owner: Principal, *, repo: str, token: str, ip: str = ""
    ) -> dict[str, Any]:
        """Saves the vendor's repo + token. An empty token keeps the saved one (it is never
        shown, so never retyped) — the repo alone may change."""
        owner.require("owner")
        repo = _clean(repo, "repo", 200)
        if not GITHUB_REPO.match(repo):
            raise CloudError("invalid", "repo must look like owner/repo")
        old = self._q("SELECT ciphertext FROM platform_github WHERE id = 1")
        if token:
            if len(token) > 500 or "\n" in token:
                raise CloudError("invalid", "that does not look like a token")
            blob = self._vault.encrypt(GITHUB_VAULT, token)
        elif old:
            blob = bytes(old[0]["ciphertext"])
        else:
            raise CloudError("invalid", "a token is required")
        with self._tx() as db:
            db.execute(
                "INSERT OR REPLACE INTO platform_github(id, ciphertext, repo, updated_at)"
                " VALUES (1,?,?,?)",
                (blob, repo, dbm.now_ms()),
            )
            self.audit(db, "owner.github.saved", repo, actor=owner, ip=ip)
        return self.github_status()

    def github_delete(self, owner: Principal, *, ip: str = "") -> None:
        owner.require("owner")
        with self._tx() as db:
            db.execute("DELETE FROM platform_github WHERE id = 1")
            self.audit(db, "owner.github.removed", "", actor=owner, ip=ip)

    def github_token(self) -> tuple[str, str] | None:
        """Server-side only: (repo, token), or None when nothing is saved or the vault refuses."""
        rows = self._q("SELECT ciphertext, repo FROM platform_github WHERE id = 1")
        if not rows:
            return None
        try:
            token = self._vault.decrypt(GITHUB_VAULT, bytes(rows[0]["ciphertext"]))
        except VaultError:
            return None
        return str(rows[0]["repo"]), token

    def save_issue_attachment(self, token: str, content_type: str, data: bytes) -> None:
        with self._tx() as db:
            db.execute(
                "INSERT INTO issue_attachments(token, content_type, data, created_at)"
                " VALUES (?,?,?,?)",
                (token, content_type, data, dbm.now_ms()),
            )

    def issue_attachment(self, token: str) -> tuple[str, bytes] | None:
        rows = self._q("SELECT content_type, data FROM issue_attachments WHERE token = ?", (token,))
        if not rows:
            return None
        return str(rows[0]["content_type"]), bytes(rows[0]["data"])

    def prune_orphan_issue_attachments(self, older_than_ms: int) -> int:
        """Deletes attachments made before the cutoff that no bug report links to. Owner-route
        tokens (prefix "o-") are kept: GitHub issues embed those URLs and the database cannot
        see that reference."""
        with self._tx() as db:
            cur = db.execute(
                "DELETE FROM issue_attachments WHERE created_at < ? AND token NOT LIKE 'o-%'"
                " AND NOT EXISTS ("
                " SELECT 1 FROM bug_reports b WHERE b.screenshot_url ="
                " '/api/v1/issue-attachments/' || issue_attachments.token)",
                (older_than_ms,),
            )
            return cur.rowcount

    def create_bug_report(
        self,
        who: Principal,
        *,
        title: str,
        description: str,
        page_url: str = "",
        screenshot_url: str = "",
        ip: str = "",
    ) -> str:
        title = _clean(title, "title", 200)
        description = _clean(description, "description", 4000)
        page_url = _clean(page_url, "page address", 1000, required=False)
        screenshot_url = _clean(screenshot_url, "screenshot", 1000, required=False)
        if screenshot_url and not screenshot_url.startswith("/api/v1/issue-attachments/"):
            raise CloudError("invalid", "screenshot must be an uploaded attachment link")
        report_id = str(uuid.uuid4())
        t = dbm.now_ms()
        with self._tx() as db:
            db.execute(
                "INSERT INTO bug_reports(id, company_id, user_id, title, description, page_url,"
                " screenshot_url, status, created_at, updated_at)"
                " VALUES (?,?,?,?,?,?,?, 'new',?,?)",
                (
                    report_id,
                    who.company,
                    who.user_id,
                    title,
                    description,
                    page_url,
                    screenshot_url,
                    t,
                    t,
                ),
            )
            self.audit(db, "bug.reported", title, company_id=who.company, actor=who, ip=ip)
        return report_id

    def bug_reports(self, status: str | None = None) -> list[dict[str, Any]]:
        """Every company's reports, newest first, with who reported them. Owner only."""
        sql = (
            "SELECT b.*, c.name AS company_name, u.email AS user_email FROM bug_reports b"
            " JOIN companies c ON c.id = b.company_id JOIN users u ON u.id = b.user_id"
        )
        args: tuple[Any, ...] = ()
        if status is not None:
            if status not in BUG_STATUSES:
                raise CloudError("invalid", "unknown bug status")
            sql += " WHERE b.status = ?"
            args = (status,)
        sql += " ORDER BY b.created_at DESC"
        return [dict(r) for r in self._q(sql, args)]

    def bug_report(self, report_id: str) -> dict[str, Any]:
        rows = self._q(
            "SELECT b.*, c.name AS company_name, u.email AS user_email FROM bug_reports b"
            " JOIN companies c ON c.id = b.company_id JOIN users u ON u.id = b.user_id"
            " WHERE b.id = ?",
            (report_id,),
        )
        if not rows:
            raise CloudError("not_found", "bug report not found")
        return dict(rows[0])

    def update_bug_report(
        self, owner: Principal, report_id: str, data: dict[str, Any], *, ip: str = ""
    ) -> dict[str, Any]:
        owner.require("owner")
        self.bug_report(report_id)  # 404 when missing
        fields: dict[str, Any] = {}
        if "title" in data:
            fields["title"] = _clean(data["title"], "title", 200)
        if "description" in data:
            fields["description"] = _clean(data["description"], "description", 4000)
        if "status" in data:
            if data["status"] not in BUG_STATUSES:
                raise CloudError("invalid", "unknown bug status")
            fields["status"] = data["status"]
        if not fields:
            raise CloudError("invalid", "nothing to change")
        fields["updated_at"] = dbm.now_ms()
        sets = ", ".join(f"{k} = ?" for k in fields)
        with self._tx() as db:
            db.execute(f"UPDATE bug_reports SET {sets} WHERE id = ?", (*fields.values(), report_id))  # noqa: S608 — keys are from the fixed list above
            self.audit(db, "bug.reviewed", report_id, actor=owner, ip=ip)
        return self.bug_report(report_id)

    def mark_bug_report_submitted(self, report_id: str, issue_url: str) -> None:
        with self._tx() as db:
            db.execute(
                "UPDATE bug_reports SET status = 'submitted', github_issue_url = ?,"
                " updated_at = ? WHERE id = ?",
                (issue_url, dbm.now_ms(), report_id),
            )
