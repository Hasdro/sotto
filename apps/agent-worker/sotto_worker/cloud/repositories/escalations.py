"""Escalated questions that the manager answers."""

from __future__ import annotations

import uuid
from typing import Any

from sotto_worker.cloud import db as dbm
from sotto_worker.cloud.db import CloudError, Principal, Repository, _clean

EXCERPT_MAX_CHARS = 2000


class EscalationsRepository(Repository):
    def add_escalation(
        self, who: Principal, question: str, excerpt: str = "", call_id: str = ""
    ) -> tuple[str, bool]:
        """Returns (id, created). The asking agent is the signed-in user; the excerpt keeps its
        last 2000 characters (the lines nearest the question). An open duplicate is not created
        again: (existing id, False)."""
        q = _clean(question, "question", 500)
        context = str(excerpt or "").strip()[-EXCERPT_MAX_CHARS:] or None
        call = str(call_id or "").strip()[:64] or None
        with self._tx() as db:
            dup = db.execute(
                "SELECT id FROM escalations WHERE company_id = ? AND question = ? AND status ="
                " 'open'",
                (who.company, q),
            ).fetchone()
            if dup:
                return str(dup["id"]), False
            item_id = str(uuid.uuid4())
            t = dbm.now_ms()
            db.execute(
                "INSERT INTO escalations(id, company_id, user_id, question, asked_at, updated_at,"
                " transcript_excerpt, call_id) VALUES (?,?,?,?,?,?,?,?)",
                (item_id, who.company, who.user_id, q, t, t, context, call),
            )
        return item_id, True

    def escalation_recipients(self, company_id: str) -> list[str]:
        """Who gets the manager email (R2 step 4): the company's manager address if an admin set
        one, else every active manager, else every active admin."""
        settings = self._repos.companies.settings(company_id)
        chosen = str(settings.get("manager_email") or "").strip()
        if chosen:
            return [chosen]
        for role in ("manager", "admin"):
            rows = self._q(
                "SELECT email FROM users WHERE company_id = ? AND role = ? AND active = 1",
                (company_id, role),
            )
            if rows:
                return [str(r["email"]) for r in rows]
        return []

    def escalations(self, who: Principal) -> list[dict[str, Any]]:
        who.require("admin", "manager")
        rows = self._q(
            "SELECT e.*, u.name AS agent_name FROM escalations e"
            " LEFT JOIN users u ON u.id = e.user_id AND u.company_id = e.company_id"
            " WHERE e.company_id = ? ORDER BY e.asked_at DESC LIMIT 200",
            (who.company,),
        )
        return [
            {
                "id": r["id"],
                "question": r["question"],
                "asked_at": r["asked_at"],
                "status": r["status"],
                "answer": r["answer"],
                "transcript_excerpt": r["transcript_excerpt"],
                "call_id": r["call_id"],
                "agent_id": r["user_id"],
                "agent_name": r["agent_name"],
            }
            for r in rows
        ]

    def answer_escalation(
        self, who: Principal, item_id: str, answer: str, *, add: bool, ip: str = ""
    ) -> None:
        who.require("admin", "manager")
        with self._tx() as db:
            row = db.execute(
                "SELECT * FROM escalations WHERE id = ? AND company_id = ?",
                (item_id, who.company),
            ).fetchone()
            if row is None:
                raise CloudError("not_found", "question not found")
            q, a, _ = self._repos.playbook._entry({"question": row["question"], "answer": answer})
            if add:
                cur = db.execute(
                    "UPDATE escalations SET answer = ?, status = 'added', updated_at = ?"
                    " WHERE id = ? AND company_id = ? AND status = 'open'",
                    (a, dbm.now_ms(), item_id, who.company),
                )
                if cur.rowcount == 0:
                    raise CloudError("conflict", "escalation already resolved")
                self._repos.playbook._insert_playbook_entry(db, who, question=q, answer=a, ip=ip)
            else:
                db.execute(
                    "UPDATE escalations SET answer = ?, status = 'answered', updated_at = ?"
                    " WHERE id = ? AND company_id = ?",
                    (a, dbm.now_ms(), item_id, who.company),
                )
            self.audit(
                db,
                "escalation." + ("added" if add else "answered"),
                q,
                company_id=who.company,
                actor=who,
                ip=ip,
            )

    def dismiss_escalation(self, who: Principal, item_id: str, *, ip: str = "") -> None:
        """UX-012-server: dismiss noise or irrelevant questions without adding to the playbook."""
        who.require("admin", "manager")
        rows = self._q(
            "SELECT * FROM escalations WHERE id = ? AND company_id = ?", (item_id, who.company)
        )
        if not rows:
            raise CloudError("not_found", "question not found")
        with self._tx() as db:
            db.execute(
                "UPDATE escalations SET status = 'dismissed', updated_at = ?"
                " WHERE id = ? AND company_id = ?",
                (dbm.now_ms(), item_id, who.company),
            )
            self.audit(
                db,
                "escalation.dismissed",
                str(rows[0]["question"]),
                company_id=who.company,
                actor=who,
                ip=ip,
            )
