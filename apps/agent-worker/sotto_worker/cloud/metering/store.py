"""Per-company metering, spend caps and the owner alert (ZC-12, D-061).

Spend is an ESTIMATE from what the apps already report per call (`usage`: minutes, AI cards) and
the seed price table on the company's effective routes; no new client field is needed. The owner
sets a monthly cap per company; there is no default (D-061): with no cap nothing is enforced and
the console shows "Cap not set". With a cap:

- at 80 % of the month's cap the owner gets one alert (one per company, month and level);
- at 100 % the owner gets a second alert and `cap_reached` is true: the server then withholds
  AGN's platform keys and short-lived STT tokens for that company until the owner raises the cap
  or the month ends (calls blocked like an exhausted plan; sign-in, history and data stay). BYO
  keys (D-059) are the company's own spend and are never withheld.

The withholding and the scheduled `check_all` are wired by the master at merge (cloud/store.py
`keys_for_call`, cloud/app.py `stt_token` and `usage`, T-081's scheduler; D-058 hub lines)."""

from __future__ import annotations

import sqlite3
import time
import uuid
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from functools import lru_cache
from typing import TYPE_CHECKING, Any, Literal

from sotto_worker.cloud.metering.prices import Price, PriceTable, audio_cost
from sotto_worker.cloud.store import CloudError, CloudStore, Principal, now_ms
from sotto_worker.router import RoutingConfig
from sotto_worker.runtime import SEED
from sotto_worker.server.catalog import Catalog

if TYPE_CHECKING:
    from sotto_worker.cloud.bundle import Seed

ALERT_LEVELS = (80, 100)
MAX_CAP_USD = 1_000_000.0

SCHEMA = """
CREATE TABLE IF NOT EXISTS spend_caps (
  company_id TEXT PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  cap_usd REAL NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS spend_alerts (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  level INTEGER NOT NULL,
  spend_usd REAL NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (company_id, month, level)
);
CREATE TABLE IF NOT EXISTS llm_usage_ledger (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  call_id TEXT,
  stage TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  key_source TEXT NOT NULL CHECK (key_source IN ('platform', 'company')),
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cost_usd REAL NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS llm_usage_ledger_company_created
  ON llm_usage_ledger(company_id, created_at)
"""

MONTHLY_SPEND_SCHEMA = """
CREATE TABLE IF NOT EXISTS company_monthly_spend (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  usd_total REAL NOT NULL DEFAULT 0.0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (company_id, month)
);
"""

Send = Callable[[str, str], Awaitable[None]]  # (subject, text) to the owner


def month_of(t_ms: int) -> str:
    return datetime.fromtimestamp(t_ms / 1000, UTC).strftime("%Y-%m")


def month_start(t_ms: int) -> int:
    d = datetime.fromtimestamp(t_ms / 1000, UTC)
    return int(datetime(d.year, d.month, 1, tzinfo=UTC).timestamp() * 1000)


def _month_bounds(month: str) -> tuple[int, int]:
    parts = month.split("-")
    if len(parts) != 2 or len(parts[0]) != 4 or len(parts[1]) != 2:
        raise ValueError(f"invalid month {month!r}; expected YYYY-MM")
    year = int(parts[0])
    mon = int(parts[1])
    if not 1 <= mon <= 12:
        raise ValueError(f"invalid month {month!r}; expected YYYY-MM")
    start = datetime(year, mon, 1, tzinfo=UTC)
    next_year, next_mon = (year + 1, 1) if mon == 12 else (year, mon + 1)
    end = datetime(next_year, next_mon, 1, tzinfo=UTC)
    return int(start.timestamp() * 1000), int(end.timestamp() * 1000)


@lru_cache(maxsize=1)
def _default_pricing() -> tuple[RoutingConfig, Catalog, PriceTable]:
    return (
        RoutingConfig.load(SEED / "models" / "default.yaml"),
        Catalog.load(SEED / "models" / "providers.yaml"),
        PriceTable.load(),
    )


def _stt_price_for_company_tx(
    db: sqlite3.Connection,
    company_id: str,
    *,
    seed_routing: RoutingConfig,
    catalog: Catalog,
    table: PriceTable,
) -> Price | None:
    """Resolve the active AGN STT price for `company_id` inside `db`, or None if BYO STT."""
    byo = (
        db.execute("SELECT 1 FROM company_byo WHERE company_id = ?", (company_id,)).fetchone()
        is not None
    )
    crow = db.execute(
        "SELECT provider_id, model FROM company_routes WHERE company_id = ? AND stage = 'stt'",
        (company_id,),
    ).fetchone()
    if byo and crow is not None:
        return None

    override: tuple[str, str] | None = None
    if crow is not None:
        override = (str(crow["provider_id"]), str(crow["model"]))
    else:
        canary = db.execute(
            "SELECT c.provider_id, c.model FROM routing_canaries c"
            " JOIN model_benchmarks b"
            "   ON b.provider_id = c.provider_id AND b.model = c.model AND b.stage = c.stage"
            " WHERE c.stage = 'stt' AND c.company_id = ? AND b.ok != 0",
            (company_id,),
        ).fetchone()
        if canary is not None:
            override = (str(canary["provider_id"]), str(canary["model"]))
        else:
            prow = db.execute(
                "SELECT provider_id, model FROM platform_routes WHERE stage = 'stt'"
            ).fetchone()
            if prow is not None:
                override = (str(prow["provider_id"]), str(prow["model"]))

    stt_route = (
        catalog.route_for("stt", override[0], override[1], seed_routing.stages.get("stt"))
        if override is not None
        else seed_routing.stages.get("stt")
    )
    return table.for_route(catalog, stt_route)


def _compute_month_spend_tx(
    db: sqlite3.Connection,
    company_id: str,
    month: str,
    *,
    seed_routing: RoutingConfig,
    catalog: Catalog,
    table: PriceTable,
) -> float:
    start_ms, end_ms = _month_bounds(month)
    llm_row = db.execute(
        "SELECT COALESCE(SUM(cost_usd), 0.0) AS total FROM llm_usage_ledger"
        " WHERE company_id = ? AND key_source = 'platform'"
        " AND created_at >= ? AND created_at < ?",
        (company_id, start_ms, end_ms),
    ).fetchone()
    llm_usd = float(llm_row["total"]) if llm_row is not None else 0.0

    stt_price = _stt_price_for_company_tx(
        db, company_id, seed_routing=seed_routing, catalog=catalog, table=table
    )
    if stt_price is None:
        return llm_usd

    tracks = table.usage.get("stt_tracks", 1)
    rows = db.execute(
        "SELECT duration_s FROM usage WHERE company_id = ? AND started_at >= ? AND started_at < ?"
        " AND source != 'practice'",
        (company_id, start_ms, end_ms),
    ).fetchall()
    stt_usd = sum(audio_cost(stt_price, int(r["duration_s"]) / 3600 * tracks) or 0.0 for r in rows)
    return llm_usd + stt_usd


def _recompute_month_tx(
    db: sqlite3.Connection,
    company_id: str,
    month: str,
    *,
    updated_at: int,
    seed_routing: RoutingConfig,
    catalog: Catalog,
    table: PriceTable,
) -> float:
    total = _compute_month_spend_tx(
        db, company_id, month, seed_routing=seed_routing, catalog=catalog, table=table
    )
    if db.execute("SELECT 1 FROM companies WHERE id = ?", (company_id,)).fetchone() is None:
        return total
    db.execute(
        "INSERT INTO company_monthly_spend(company_id, month, usd_total, updated_at)"
        " VALUES (?,?,?,?)"
        " ON CONFLICT(company_id, month) DO UPDATE SET"
        " usd_total = excluded.usd_total, updated_at = excluded.updated_at",
        (company_id, month, total, updated_at),
    )
    return total


def _increment_or_init_month_tx(
    db: sqlite3.Connection,
    *,
    company_id: str,
    month: str,
    delta: float,
    updated_at: int,
    seed_routing: RoutingConfig,
    catalog: Catalog,
    table: PriceTable,
) -> None:
    cur = db.execute(
        "UPDATE company_monthly_spend SET usd_total = usd_total + ?, updated_at = ?"
        " WHERE company_id = ? AND month = ?",
        (delta, updated_at, company_id, month),
    )
    if cur.rowcount == 0:
        _recompute_month_tx(
            db,
            company_id,
            month,
            updated_at=updated_at,
            seed_routing=seed_routing,
            catalog=catalog,
            table=table,
        )


def record_usage_spend(
    db: sqlite3.Connection,
    *,
    company_id: str,
    started_at: int,
    duration_s: int,
    source: str,
    updated_at: int,
) -> None:
    """Increment `company_monthly_spend` inside the caller's `_tx()` for a new `usage` row."""
    seed_routing, catalog, table = _default_pricing()
    if source == "practice":
        delta = 0.0
    else:
        stt_price = _stt_price_for_company_tx(
            db, company_id, seed_routing=seed_routing, catalog=catalog, table=table
        )
        if stt_price is None:
            delta = 0.0
        else:
            tracks = table.usage.get("stt_tracks", 1)
            delta = audio_cost(stt_price, int(duration_s) / 3600 * tracks) or 0.0
    _increment_or_init_month_tx(
        db,
        company_id=company_id,
        month=month_of(started_at),
        delta=delta,
        updated_at=updated_at,
        seed_routing=seed_routing,
        catalog=catalog,
        table=table,
    )


class Metering:
    def __init__(self, store: CloudStore, seed: Seed, table: PriceTable | None = None) -> None:
        self.s = store
        self.seed = seed
        self.table = table or PriceTable.load()

    # --- spend -----------------------------------------------------------------------------------
    def record_llm_usage(
        self,
        company_id: str,
        user_id: str,
        stage: str,
        provider: str,
        model: str,
        key_source: Literal["platform", "company"],
        input_tokens: int,
        output_tokens: int,
        *,
        call_id: str | None = None,
        created_at: int | None = None,
    ) -> float:
        """Record one server-observed LLM request in `llm_usage_ledger`; returns USD cost."""
        if key_source not in ("platform", "company"):
            raise ValueError(f"invalid key_source {key_source!r}")
        if (
            isinstance(input_tokens, bool)
            or isinstance(output_tokens, bool)
            or input_tokens < 0
            or output_tokens < 0
        ):
            raise ValueError("token counts must be non-negative integers")
        in_tok = int(input_tokens)
        out_tok = int(output_tokens)
        cost_usd = (
            self.table.token_cost(provider, model, in_tok, out_tok)
            if key_source == "platform"
            else 0.0
        )
        ts = now_ms() if created_at is None else int(created_at)
        updated = now_ms()
        row_id = str(uuid.uuid4())
        with self.s._tx() as db:
            db.execute(
                "INSERT INTO llm_usage_ledger"
                "(id, company_id, user_id, call_id, stage, provider, model, key_source,"
                " input_tokens, output_tokens, cost_usd, created_at)"
                " VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    row_id,
                    company_id,
                    user_id,
                    call_id,
                    stage,
                    provider,
                    model,
                    key_source,
                    in_tok,
                    out_tok,
                    cost_usd,
                    ts,
                ),
            )
            _increment_or_init_month_tx(
                db,
                company_id=company_id,
                month=month_of(ts),
                delta=cost_usd,
                updated_at=updated,
                seed_routing=self.seed.routing,
                catalog=self.seed.catalog,
                table=self.table,
            )
        return cost_usd

    def recompute_month(self, company_id: str, month: str) -> float:
        """Recompute and persist `(company_id, month)` in `company_monthly_spend` from raw rows."""
        with self.s._tx() as db:
            return _recompute_month_tx(
                db,
                company_id,
                month,
                updated_at=now_ms(),
                seed_routing=self.seed.routing,
                catalog=self.seed.catalog,
                table=self.table,
            )

    def spend(self, company_id: str, t: int | None = None) -> float:
        """This month's spend on AGN's keys: read from `company_monthly_spend` (lazily
        initialized from `llm_usage_ledger` and `usage` when absent)."""
        from sotto_worker.cloud.owner import platform

        t = now_ms() if t is None else t
        month = month_of(t)
        rows = self.s._q(
            "SELECT usd_total FROM company_monthly_spend WHERE company_id = ? AND month = ?",
            (company_id, month),
        )
        if not rows:
            start_ms, end_ms = _month_bounds(month)
            has_history = self.s._q(
                "SELECT 1 WHERE EXISTS ("
                "  SELECT 1 FROM llm_usage_ledger"
                "  WHERE company_id = ? AND key_source = 'platform'"
                "    AND created_at >= ? AND created_at < ?"
                ") OR EXISTS ("
                "  SELECT 1 FROM usage"
                "  WHERE company_id = ? AND started_at >= ? AND started_at < ?"
                "    AND source != 'practice'"
                ")",
                (company_id, start_ms, end_ms, company_id, start_ms, end_ms),
            )
            if not has_history:
                return 0.0
            return self.recompute_month(company_id, month)

        usd_total = float(rows[0]["usd_total"])
        if (
            usd_total > 0.0
            and platform.byo_on(self.s, company_id)
            and "stt" in self.s.routes(company_id)
        ):
            start_ms, end_ms = _month_bounds(month)
            has_usage = self.s._q(
                "SELECT 1 FROM usage WHERE company_id = ? AND started_at >= ? AND started_at < ?"
                " AND source != 'practice' AND duration_s > 0 LIMIT 1",
                (company_id, start_ms, end_ms),
            )
            if has_usage:
                llm_rows = self.s._q(
                    "SELECT COALESCE(SUM(cost_usd), 0.0) AS total FROM llm_usage_ledger"
                    " WHERE company_id = ? AND key_source = 'platform'"
                    " AND created_at >= ? AND created_at < ?",
                    (company_id, start_ms, end_ms),
                )
                llm_usd = float(llm_rows[0]["total"])
                if abs(llm_usd - usd_total) > 1e-12:
                    return self.recompute_month(company_id, month)
        return usd_total

    def cap(self, company_id: str) -> float | None:
        rows = self.s._q("SELECT cap_usd FROM spend_caps WHERE company_id = ?", (company_id,))
        return float(rows[0]["cap_usd"]) if rows else None

    def set_cap(self, owner: Principal, company_id: str, cap: object, *, ip: str = "") -> None:
        """`cap` in USD per month, or None to remove it (back to "Cap not set")."""
        if owner.role != "owner":
            raise CloudError("forbidden", "only the platform owner sets spend caps")
        self.s.company_row(company_id)  # not_found for an unknown company
        with self.s._tx() as db:
            if cap is None:
                db.execute("DELETE FROM spend_caps WHERE company_id = ?", (company_id,))
                self.s.audit(
                    db, "owner.spend_cap.cleared", "", company_id=company_id, actor=owner, ip=ip
                )
                return
            if (
                not isinstance(cap, int | float)
                or isinstance(cap, bool)
                or not 0 < cap <= MAX_CAP_USD
            ):
                raise CloudError("invalid", "the cap is a number of US dollars per month above 0")
            db.execute(
                "INSERT INTO spend_caps(company_id, cap_usd, updated_at) VALUES (?,?,?)"
                " ON CONFLICT(company_id) DO UPDATE SET cap_usd = excluded.cap_usd,"
                " updated_at = excluded.updated_at",
                (company_id, float(cap), now_ms()),
            )
            self.s.audit(
                db,
                "owner.spend_cap.set",
                f"{float(cap):.2f} USD/month",
                company_id=company_id,
                actor=owner,
                ip=ip,
            )

    def state(self, company_id: str, t: int | None = None) -> dict[str, Any]:
        t = now_ms() if t is None else t
        spend = self.spend(company_id, t)
        cap = self.cap(company_id)
        if cap is None:
            status, ratio = "cap_not_set", None
        else:
            ratio = spend / cap
            status = "capped" if ratio >= 1 else "alert" if ratio >= 0.8 else "ok"
        alerts = [
            int(r["level"])
            for r in self.s._q(
                "SELECT level FROM spend_alerts WHERE company_id = ? AND month = ? ORDER BY level",
                (company_id, month_of(t)),
            )
        ]
        return {
            "month": month_of(t),
            "spend_usd": round(spend, 4),
            "cap_usd": cap,
            "ratio": None if ratio is None else round(ratio, 4),
            "status": status,
            "alerts": alerts,
            "estimate": True,
        }

    def cap_reached(self, company_id: str, t: int | None = None) -> bool:
        """True only with a cap set and this month's spend at or above it (see the module doc)."""
        cap = self.cap(company_id)
        return cap is not None and self.spend(company_id, t) >= cap

    async def check(self, company_id: str, send: Send | None, t: int | None = None) -> list[int]:
        """Records and sends each alert level crossed this month, once. Returns the new levels."""
        t = now_ms() if t is None else t
        cap = self.cap(company_id)
        if cap is None:
            return []
        spend = self.spend(company_id, t)
        month = month_of(t)
        new: list[int] = []
        for level in ALERT_LEVELS:
            if spend < cap * level / 100:
                continue
            with self.s._tx() as db:
                cur = db.execute(
                    "INSERT OR IGNORE INTO spend_alerts(company_id, month, level, spend_usd, at)"
                    " VALUES (?,?,?,?,?)",
                    (company_id, month, level, spend, t),
                )
                if cur.rowcount:
                    self.s.audit(db, "spend.alert", f"{level}% of {cap:.2f}", company_id=company_id)
                    new.append(level)
        if new and send is not None:
            name = str(self.s.company_row(company_id)["name"])
            level = new[-1]
            what = (
                "AGN keys are now withheld for this company until you raise the cap"
                if level >= 100
                else "nothing is blocked yet"
            )
            await send(
                f"{name}: {level} % of its AI spend cap",
                f"{name} has used an estimated {spend:.2f} USD of its {cap:.2f} USD cap for "
                f"{month} ({level} %); {what}. Owner console > Spend.",
            )
        return new

    async def check_all(self, send: Send | None, t: int | None = None) -> dict[str, list[int]]:
        out: dict[str, list[int]] = {}
        for r in self.s._q("SELECT company_id FROM spend_caps"):
            levels = await self.check(str(r["company_id"]), send, t)
            if levels:
                out[str(r["company_id"])] = levels
        return out

    def overview(self, t: int | None = None) -> list[dict[str, Any]]:
        t = int(time.time() * 1000) if t is None else t
        rows = self.s._q("SELECT id, name FROM companies ORDER BY name COLLATE NOCASE")
        return [{"id": r["id"], "name": r["name"], **self.state(str(r["id"]), t)} for r in rows]
