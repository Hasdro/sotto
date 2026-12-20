"""The company playbook."""

from __future__ import annotations

import json
import sqlite3
import uuid
from collections.abc import Iterable, Mapping
from typing import Any

from sotto_worker.cloud import db as dbm
from sotto_worker.cloud.db import CloudError, Principal, Repository, _clean

PLAYBOOK_KINDS = ("faq", "objection", "product")

PLAYBOOK_DETAILS_MAX_CHARS = 2000

PLAYBOOK_FOLLOWUP_MAX_CHARS = 500


class PlaybookRepository(Repository):
    def add_examples(self, company_id: str, examples: list[dict[str, Any]]) -> int:
        """Adds the example answers this company does not have yet; returns how many."""
        have = {e["question"] for e in self.playbook(company_id)}
        added = 0
        with self._tx() as db:
            for e in examples:
                q, a, tags = self._entry(e)
                if q in have:
                    continue
                db.execute(
                    "INSERT INTO playbook(id, company_id, question, answer, tags_json, updated_at)"
                    " VALUES (?,?,?,?,?,?)",
                    (str(uuid.uuid4()), company_id, q, a, json.dumps(tags), dbm.now_ms()),
                )
                added += 1
            if added:
                self.audit(db, "playbook.examples", f"{added} added", company_id=company_id)
        return added

    def upsert_seed(self, company_id: str, items: Iterable[Mapping[str, Any]]) -> dict[str, int]:
        """Adds or updates seed playbook entries by question for one company; never deletes.
        Unchanged rows are left untouched; changed rows update in place keeping their id."""
        cleaned = [self._entry_enriched(dict(item)) for item in items]
        t = dbm.now_ms()
        added = updated = 0
        with self._tx() as db:
            for q, a, tags, details, follow_up, kind in cleaned:
                have = db.execute(
                    "SELECT id, answer, tags_json, details, follow_up, kind FROM playbook"
                    " WHERE company_id = ? AND question = ? ORDER BY rowid LIMIT 1",
                    (company_id, q),
                ).fetchone()
                if have is None:
                    db.execute(
                        "INSERT INTO playbook("
                        " id, company_id, question, answer, tags_json,"
                        " details, follow_up, kind, updated_at"
                        ") VALUES (?,?,?,?,?,?,?,?,?)",
                        (
                            str(uuid.uuid4()),
                            company_id,
                            q,
                            a,
                            json.dumps(tags),
                            details,
                            follow_up,
                            kind,
                            t,
                        ),
                    )
                    added += 1
                    continue
                if (
                    str(have["answer"]) == a
                    and json.loads(have["tags_json"]) == tags
                    and str(have["details"] or "") == details
                    and str(have["follow_up"] or "") == follow_up
                    and str(have["kind"] or "faq") == kind
                ):
                    continue
                db.execute(
                    "UPDATE playbook SET answer = ?, tags_json = ?, details = ?,"
                    " follow_up = ?, kind = ?, updated_at = ? WHERE id = ? AND company_id = ?",
                    (
                        a,
                        json.dumps(tags),
                        details,
                        follow_up,
                        kind,
                        t,
                        have["id"],
                        company_id,
                    ),
                )
                updated += 1
            if added or updated:
                self.audit(
                    db,
                    "playbook.seeded",
                    f"{added} added, {updated} updated",
                    company_id=company_id,
                )
        return {"added": added, "updated": updated}

    def playbook(self, company_id: str) -> list[dict[str, Any]]:
        rows = self._q(
            "SELECT * FROM playbook WHERE company_id = ? ORDER BY updated_at DESC", (company_id,)
        )
        return [
            {
                "id": r["id"],
                "question": r["question"],
                "answer": r["answer"],
                "tags": json.loads(r["tags_json"]),
                "details": str(r["details"] or ""),
                "follow_up": str(r["follow_up"] or ""),
                "kind": str(r["kind"] or "faq"),
                "updated_at": r["updated_at"],
            }
            for r in rows
        ]

    @staticmethod
    def _entry(data: dict[str, Any]) -> tuple[str, str, list[str]]:
        q = _clean(data.get("question"), "question", 300)
        a = _clean(data.get("answer"), "answer", 600)
        if len(a.split()) > 40:
            raise CloudError("invalid", "keep the answer to 40 words (what an agent can say)")
        tags_raw = data.get("tags") or []
        if not isinstance(tags_raw, list):
            raise CloudError("invalid", "tags must be a list")
        tags = [_clean(t, "tag", 40) for t in tags_raw][:10]
        return q, a, tags

    @classmethod
    def _entry_enriched(cls, data: dict[str, Any]) -> tuple[str, str, list[str], str, str, str]:
        q, a, tags = cls._entry(data)
        details = _clean(data.get("details"), "details", PLAYBOOK_DETAILS_MAX_CHARS, required=False)
        follow_up = _clean(
            data.get("follow_up"), "follow_up", PLAYBOOK_FOLLOWUP_MAX_CHARS, required=False
        )
        kind_raw = data.get("kind")
        kind = "faq" if kind_raw is None else str(kind_raw).strip()
        if kind not in PLAYBOOK_KINDS:
            raise CloudError("invalid", f"kind must be one of {', '.join(PLAYBOOK_KINDS)}")
        return q, a, tags, details, follow_up, kind

    def _insert_playbook_entry(
        self,
        db: sqlite3.Connection,
        who: Principal,
        *,
        question: Any,
        answer: Any,
        ip: str = "",
        tags: Any = None,
        details: Any = None,
        follow_up: Any = None,
        kind: Any = None,
    ) -> str:
        who.require("admin", "manager")
        q, a, clean_tags, clean_details, clean_follow_up, clean_kind = self._entry_enriched(
            {
                "question": question,
                "answer": answer,
                "tags": tags,
                "details": details,
                "follow_up": follow_up,
                "kind": kind,
            }
        )
        entry_id = str(uuid.uuid4())
        db.execute(
            "INSERT INTO playbook("
            " id, company_id, question, answer, tags_json, details, follow_up, kind, updated_at"
            ") VALUES (?,?,?,?,?,?,?,?,?)",
            (
                entry_id,
                who.company,
                q,
                a,
                json.dumps(clean_tags),
                clean_details,
                clean_follow_up,
                clean_kind,
                dbm.now_ms(),
            ),
        )
        self.audit(db, "playbook.add", q, company_id=who.company, actor=who, ip=ip)
        return entry_id

    def add_entry(self, who: Principal, data: dict[str, Any], *, ip: str = "") -> str:
        with self._tx() as db:
            return self._insert_playbook_entry(
                db,
                who,
                question=data.get("question"),
                answer=data.get("answer"),
                ip=ip,
                tags=data.get("tags"),
                details=data.get("details"),
                follow_up=data.get("follow_up"),
                kind=data.get("kind"),
            )

    def update_entry(
        self, who: Principal, entry_id: str, data: dict[str, Any], *, ip: str = ""
    ) -> None:
        who.require("admin", "manager")
        q, a, tags, details, follow_up, kind = self._entry_enriched(data)
        with self._tx() as db:
            cur = db.execute(
                "UPDATE playbook SET question = ?, answer = ?, tags_json = ?,"
                " details = ?, follow_up = ?, kind = ?, updated_at = ?"
                " WHERE id = ? AND company_id = ?",
                (
                    q,
                    a,
                    json.dumps(tags),
                    details,
                    follow_up,
                    kind,
                    dbm.now_ms(),
                    entry_id,
                    who.company,
                ),
            )
            if cur.rowcount == 0:
                raise CloudError("not_found", "entry not found")
            self.audit(db, "playbook.edit", q, company_id=who.company, actor=who, ip=ip)

    def delete_entry(self, who: Principal, entry_id: str, *, ip: str = "") -> None:
        who.require("admin", "manager")
        with self._tx() as db:
            cur = db.execute(
                "DELETE FROM playbook WHERE id = ? AND company_id = ?", (entry_id, who.company)
            )
            if cur.rowcount == 0:
                raise CloudError("not_found", "entry not found")
            self.audit(db, "playbook.delete", entry_id, company_id=who.company, actor=who, ip=ip)
