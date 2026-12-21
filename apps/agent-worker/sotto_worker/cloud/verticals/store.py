"""Selling verticals (D-158, M-005).

A company keeps a list of verticals: what the agent is selling on this call. Each one is a name,
a short description, an ordered key/value metadata list and a prompt for the live copilot. Admins
and sales managers add, edit and archive them (R3, like the playbook); every role reads the active
list, which ships in the call bundle. Every row carries `company_id`, and every query filters on
the caller's company, so company A can never read or change company B's verticals (R3). Every
write is audited. Archiving keeps the row (history and the audit log still name it).

The limits match the shared zod schema (`packages/shared/src/context.ts`, `VERTICAL_LIMITS`)."""

from __future__ import annotations

import json
import uuid
from collections.abc import Iterable, Mapping
from typing import Any

from sotto_worker.cloud.store import CloudError, CloudStore, Principal, now_ms

MAX_NAME = 60
MAX_DESCRIPTION = 200
MAX_PAIRS = 12
MAX_KEY = 40
MAX_VALUE = 200
MAX_PROMPT = 1200
MAX_PER_COMPANY = 50
EDITORS = ("admin", "manager")

SCHEMA = """
CREATE TABLE IF NOT EXISTS verticals (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  metadata_json TEXT NOT NULL DEFAULT '[]',
  prompt TEXT NOT NULL DEFAULT '',
  archived INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT
);
CREATE INDEX IF NOT EXISTS verticals_company ON verticals(company_id, archived)
"""


def _text(value: object, name: str, limit: int, *, required: bool) -> str:
    if value is None and not required:
        return ""
    if not isinstance(value, str):
        raise CloudError("invalid", f"{name} must be text")
    out = value.strip()
    if required and not out:
        raise CloudError("invalid", f"{name} cannot be empty")
    if len(out) > limit:
        raise CloudError("invalid", f"keep {name} to {limit} characters")
    return out


def _metadata(value: object) -> list[dict[str, str]]:
    if value is None:
        return []
    if not isinstance(value, list):
        raise CloudError("invalid", "metadata must be a list of {key, value}")
    if len(value) > MAX_PAIRS:
        raise CloudError("invalid", f"keep metadata to {MAX_PAIRS} lines")
    out: list[dict[str, str]] = []
    for pair in value:
        if not isinstance(pair, dict):
            raise CloudError("invalid", "metadata must be a list of {key, value}")
        out.append(
            {
                "key": _text(pair.get("key"), "metadata key", MAX_KEY, required=True),
                "value": _text(pair.get("value"), "metadata value", MAX_VALUE, required=True),
            }
        )
    return out


def clean_vertical(data: Mapping[str, Any], *, partial: bool = False) -> dict[str, Any]:
    """The validated fields of a create (all) or an edit (only those sent)."""
    out: dict[str, Any] = {}
    if not partial or "name" in data:
        out["name"] = _text(data.get("name"), "name", MAX_NAME, required=True)
    if not partial or "description" in data:
        out["description"] = _text(
            data.get("description"), "description", MAX_DESCRIPTION, required=False
        )
    if not partial or "metadata" in data:
        out["metadata"] = _metadata(data.get("metadata"))
    if not partial or "prompt" in data:
        out["prompt"] = _text(data.get("prompt"), "prompt", MAX_PROMPT, required=False)
    return out


def _row(r: Any) -> dict[str, Any]:
    return {
        "id": str(r["id"]),
        "name": str(r["name"]),
        "description": str(r["description"]),
        "metadata": json.loads(r["metadata_json"]),
        "prompt": str(r["prompt"]),
        "archived": bool(r["archived"]),
        "updated_at": int(r["updated_at"]),
    }


class VerticalsStore:
    def __init__(self, store: CloudStore) -> None:
        self.s = store

    # --- reads -----------------------------------------------------------------------------------
    def active(self, company_id: str) -> list[dict[str, Any]]:
        """The company's live verticals, as the bundle ships them (oldest first, a stable order)."""
        rows = self.s._q(
            "SELECT * FROM verticals WHERE company_id = ? AND archived = 0"
            " ORDER BY created_at, rowid",
            (company_id,),
        )
        return [_row(r) for r in rows]

    def list(self, who: Principal, *, include_archived: bool = False) -> list[dict[str, Any]]:
        if include_archived:
            who.require(*EDITORS)
            rows = self.s._q(
                "SELECT * FROM verticals WHERE company_id = ? ORDER BY archived, created_at, rowid",
                (who.company,),
            )
            return [_row(r) for r in rows]
        return self.active(who.company)

    def _one(self, who: Principal, vertical_id: str) -> Any:
        rows = self.s._q(
            "SELECT * FROM verticals WHERE id = ? AND company_id = ?", (vertical_id, who.company)
        )
        if not rows:
            raise CloudError("not_found", "no such vertical")
        return rows[0]

    @staticmethod
    def _require_room(db: Any, company_id: str) -> None:
        """At most MAX_PER_COMPANY active verticals (create, restore and seed all check)."""
        (count,) = db.execute(
            "SELECT COUNT(*) FROM verticals WHERE company_id = ? AND archived = 0", (company_id,)
        ).fetchone()
        if count >= MAX_PER_COMPANY:
            raise CloudError("too_many", f"archive one first (at most {MAX_PER_COMPANY})")

    # --- writes (admin + manager, audited) -------------------------------------------------------
    def create(self, who: Principal, data: Mapping[str, Any], *, ip: str = "") -> dict[str, Any]:
        who.require(*EDITORS)
        fields = clean_vertical(data)
        t = now_ms()
        vid = str(uuid.uuid4())
        with self.s._tx() as db:
            self._require_room(db, who.company)
            db.execute(
                "INSERT INTO verticals(id, company_id, name, description, metadata_json, prompt,"
                " created_at, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?,?)",
                (
                    vid,
                    who.company,
                    fields["name"],
                    fields["description"],
                    json.dumps(fields["metadata"]),
                    fields["prompt"],
                    t,
                    t,
                    who.user_id,
                ),
            )
            self.s.audit(
                db, "vertical.created", fields["name"], company_id=who.company, actor=who, ip=ip
            )
        return _row(self._one(who, vid))

    def update(
        self, who: Principal, vertical_id: str, data: Mapping[str, Any], *, ip: str = ""
    ) -> dict[str, Any]:
        who.require(*EDITORS)
        current = _row(self._one(who, vertical_id))
        fields = clean_vertical(data, partial=True)
        restore = data.get("archived") is False
        if not fields and not restore:
            raise CloudError("invalid", "send at least one field to change")
        merged = {**current, **fields}
        with self.s._tx() as db:
            if restore and current["archived"]:
                self._require_room(db, who.company)
            db.execute(
                "UPDATE verticals SET name = ?, description = ?, metadata_json = ?, prompt = ?,"
                " archived = ?, updated_at = ?, updated_by = ? WHERE id = ? AND company_id = ?",
                (
                    merged["name"],
                    merged["description"],
                    json.dumps(merged["metadata"]),
                    merged["prompt"],
                    0 if restore else int(current["archived"]),
                    now_ms(),
                    who.user_id,
                    vertical_id,
                    who.company,
                ),
            )
            changed = ", ".join(sorted([*fields, *(["archived"] if restore else [])]))
            self.s.audit(
                db,
                "vertical.restored" if restore and not fields else "vertical.updated",
                f"{merged['name']}: {changed}",
                company_id=who.company,
                actor=who,
                ip=ip,
            )
        return _row(self._one(who, vertical_id))

    def archive(self, who: Principal, vertical_id: str, *, ip: str = "") -> dict[str, Any]:
        who.require(*EDITORS)
        row = self._one(who, vertical_id)
        with self.s._tx() as db:
            db.execute(
                "UPDATE verticals SET archived = 1, updated_at = ?, updated_by = ?"
                " WHERE id = ? AND company_id = ?",
                (now_ms(), who.user_id, vertical_id, who.company),
            )
            self.s.audit(
                db, "vertical.archived", str(row["name"]), company_id=who.company, actor=who, ip=ip
            )
        return _row(self._one(who, vertical_id))

    # --- seed (CLI, D-158: data only, never for a company that did not ask) -----------------------
    def upsert_seed(self, company_id: str, items: Iterable[Mapping[str, Any]]) -> dict[str, int]:
        """Adds or updates the seed verticals by name for one company; never duplicates.
        Unchanged active rows are left untouched; changed or archived rows update in place."""
        cleaned = [clean_vertical(i) for i in items]
        t = now_ms()
        added = updated = 0
        with self.s._tx() as db:
            for f in cleaned:
                have = db.execute(
                    "SELECT id, description, metadata_json, prompt, archived"
                    " FROM verticals WHERE company_id = ? AND name = ?"
                    " ORDER BY created_at, rowid LIMIT 1",
                    (company_id, f["name"]),
                ).fetchone()
                if have is None:
                    self._require_room(db, company_id)
                    db.execute(
                        "INSERT INTO verticals(id, company_id, name, description, metadata_json,"
                        " prompt, created_at, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?,?)",
                        (
                            str(uuid.uuid4()),
                            company_id,
                            f["name"],
                            f["description"],
                            json.dumps(f["metadata"]),
                            f["prompt"],
                            t,
                            t,
                            "seed",
                        ),
                    )
                    added += 1
                    continue
                if (
                    int(have["archived"]) == 0
                    and str(have["description"]) == f["description"]
                    and json.loads(have["metadata_json"]) == f["metadata"]
                    and str(have["prompt"]) == f["prompt"]
                ):
                    continue
                if have["archived"]:
                    self._require_room(db, company_id)
                db.execute(
                    "UPDATE verticals SET description = ?, metadata_json = ?, prompt = ?,"
                    " archived = 0, updated_at = ?, updated_by = 'seed'"
                    " WHERE id = ? AND company_id = ?",
                    (
                        f["description"],
                        json.dumps(f["metadata"]),
                        f["prompt"],
                        t,
                        have["id"],
                        company_id,
                    ),
                )
                updated += 1
            if added or updated:
                self.s.audit(
                    db,
                    "vertical.seeded",
                    f"{added} added, {updated} updated",
                    company_id=company_id,
                )
        return {"added": added, "updated": updated}
