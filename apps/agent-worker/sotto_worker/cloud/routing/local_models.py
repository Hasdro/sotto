"""Local / offline model endpoints, benchmarking, D-096 slow opt-in, and mid-call fallback (L6).

- Owner enables per company and per user (text and voice separately, default off).
- Company owner setting `allow_cloud_backup` (default on) controls mid-call failure fallback.
- User enters a URL (localhost or company LAN), runs Test (reachability + short benchmark).
- Meets R1 (<= 1500 ms) -> may drive live cards; else slow jobs only unless opted in (D-096:
  holding line at 1.5 s, local card replaces it with "local model \u2013 slower" badge, measured but
  excluded from the p95 alarm).
- Every fallback is logged via cloud/obs/log.py (metadata only).
"""

from __future__ import annotations

import ipaddress
import math
import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Literal
from urllib.parse import unquote, urlparse

from sotto_worker.cloud.obs import store as obs_store
from sotto_worker.cloud.obs.log import log_event
from sotto_worker.cloud.store import CloudError, CloudStore, Principal, now_ms

EndpointKind = Literal["text", "stt", "tts"]
VALID_KINDS: tuple[str, ...] = ("text", "stt", "tts")
R1_LIMIT_MS = 1500
MAX_MEASURED_MS = 60_000
SLOW_BADGE = "local model \u2013 slower"
HOLDING_LINE_MS = 1500
_BLOCKED_METADATA_HOSTS = frozenset({"metadata.google.internal", "metadata"})
_RFC1123_LABEL_RE = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
_HEX_INT_RE = re.compile(r"0x[0-9a-f]+")
_NUMERIC_LABEL_RE = re.compile(r"(?:0x[0-9a-f]+|[0-9]+)")

SCHEMA = """
CREATE TABLE IF NOT EXISTS local_model_company_policy (
  company_id TEXT PRIMARY KEY NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  text_enabled INTEGER NOT NULL DEFAULT 0,
  voice_enabled INTEGER NOT NULL DEFAULT 0,
  allow_cloud_backup INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS local_model_user_endpoints (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  base_url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'untested',
  measured_ms INTEGER,
  meets_r1 INTEGER NOT NULL DEFAULT 0,
  live_opt_in INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (company_id, user_id, kind)
);
"""


def ensure_schema(store: CloudStore) -> None:
    obs_store.ensure_schema(store)
    with store._tx() as db:
        for stmt in SCHEMA.split(";"):
            if stmt.strip():
                db.execute(stmt)


def _require_owner(actor: Principal) -> None:
    if actor.role != "owner":
        raise CloudError("forbidden", "only the platform owner may change local-model policy")


def _require_tenant(actor: Principal, company_id: str) -> None:
    if actor.role == "owner":
        return
    if actor.company_id != company_id:
        raise CloudError("forbidden", "cannot access another company's local-model settings")


def require_kind(kind: str) -> EndpointKind:
    if kind == "text":
        return "text"
    if kind == "stt":
        return "stt"
    if kind == "tts":
        return "tts"
    raise CloudError("invalid", f"kind must be one of {VALID_KINDS}")


_require_kind = require_kind


def _is_forbidden_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped is not None:
        return _is_forbidden_ip(ip_obj.ipv4_mapped)
    if ip_obj.is_unspecified or ip_obj.is_link_local or ip_obj.is_multicast:
        return True
    # Block AWS/cloud IPv6 metadata ULA fd00:ec2::254
    if str(ip_obj).lower() == "fd00:ec2::254":
        return True
    # L6 allows only localhost or private LAN addresses, never link-local or public internet IPs.
    return ip_obj.is_link_local or not (ip_obj.is_loopback or ip_obj.is_private)


def _parse_ip(host: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    try:
        return ipaddress.ip_address(host)
    except ValueError:
        return None


def _check_hostname(host: str) -> None:
    low = host.strip().rstrip(".").strip("[]").lower()
    if not low or low in _BLOCKED_METADATA_HOSTS or low.startswith("169.254."):
        raise CloudError("invalid", "cloud metadata and unspecified endpoints are not allowed")
    if len(low) > 253:
        raise CloudError("invalid", "endpoint hostname is too long")
    ip_obj = _parse_ip(low)
    if ip_obj is None:
        if ":" in low:
            raise CloudError("invalid", "enter a standard hostname or dotted IP address")
        if low == "localhost":
            return
        labels = low.split(".")
        if any(not _RFC1123_LABEL_RE.fullmatch(lbl) for lbl in labels):
            raise CloudError("invalid", "enter a standard hostname or dotted IP address")
        # Reject alternate octal/hex/integer IP encodings (e.g. 0177.0.0.1, 0x7f000001, 2130706433)
        if (
            labels[-1].isdigit()
            or _HEX_INT_RE.fullmatch(labels[-1]) is not None
            or all(_NUMERIC_LABEL_RE.fullmatch(lbl) is not None for lbl in labels)
        ):
            raise CloudError("invalid", "enter a standard hostname or dotted IP address")
        return
    if str(ip_obj) != low:
        raise CloudError("invalid", "enter a canonical IP address")
    if _is_forbidden_ip(ip_obj):
        raise CloudError("invalid", "endpoint address is not allowed for local models")


def validate_local_url(url: str) -> str:
    cleaned = url.strip().rstrip("/")
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https") or not parsed.netloc or not parsed.hostname:
        raise CloudError("invalid", "enter a valid http:// or https:// endpoint URL")
    try:
        _ = parsed.port
    except ValueError as exc:
        raise CloudError("invalid", "invalid port in endpoint URL") from exc
    if parsed.username is not None or parsed.password is not None:
        raise CloudError("invalid", "credentials are not allowed inside the endpoint URL")
    if parsed.query or parsed.fragment:
        raise CloudError(
            "invalid", "query parameters and fragments are not allowed in endpoint URL"
        )
    raw_path = parsed.path or ""
    decoded_path = unquote(raw_path)
    twice_decoded = unquote(decoded_path)
    if (
        parsed.params
        or "\\" in raw_path
        or "\\" in decoded_path
        or "\\" in twice_decoded
        or any(
            seg in (".", "..")
            for path_variant in (raw_path, decoded_path, twice_decoded)
            for seg in path_variant.split("/")
        )
    ):
        raise CloudError("invalid", "path traversal is not allowed in endpoint URL")
    _check_hostname(parsed.hostname)
    return cleaned


def set_company_policy(
    store: CloudStore,
    owner: Principal,
    company_id: str,
    *,
    text_enabled: bool | None = None,
    voice_enabled: bool | None = None,
    allow_cloud_backup: bool | None = None,
    ip: str = "127.0.0.1",
) -> dict[str, Any]:
    """Owner sets per-company local model switches and Allow cloud backup (default on)."""
    _require_owner(owner)
    ensure_schema(store)
    store.company_row(company_id)
    cur = get_company_policy(store, company_id)
    next_text = cur["text_enabled"] if text_enabled is None else text_enabled
    next_voice = cur["voice_enabled"] if voice_enabled is None else voice_enabled
    next_backup = cur["allow_cloud_backup"] if allow_cloud_backup is None else allow_cloud_backup
    t = now_ms()
    with store._tx() as db:
        db.execute(
            "INSERT INTO local_model_company_policy"
            "(company_id, text_enabled, voice_enabled, allow_cloud_backup, updated_at)"
            " VALUES (?,?,?,?,?)"
            " ON CONFLICT(company_id) DO UPDATE SET"
            " text_enabled = excluded.text_enabled,"
            " voice_enabled = excluded.voice_enabled,"
            " allow_cloud_backup = excluded.allow_cloud_backup,"
            " updated_at = excluded.updated_at",
            (company_id, int(next_text), int(next_voice), int(next_backup), t),
        )
        store.audit(
            db,
            "owner.local_models.policy_set",
            f"company={company_id} text={next_text} voice={next_voice} backup={next_backup}",
            company_id=company_id,
            actor=owner,
            ip=ip,
        )
    return {
        "company_id": company_id,
        "text_enabled": next_text,
        "voice_enabled": next_voice,
        "allow_cloud_backup": next_backup,
    }


def get_company_policy(
    store: CloudStore, company_id: str, *, actor: Principal | None = None
) -> dict[str, Any]:
    if actor is not None:
        _require_tenant(actor, company_id)
    ensure_schema(store)
    rows = store._q(
        "SELECT text_enabled, voice_enabled, allow_cloud_backup"
        " FROM local_model_company_policy WHERE company_id = ?",
        (company_id,),
    )
    if not rows:
        return {
            "company_id": company_id,
            "text_enabled": False,
            "voice_enabled": False,
            "allow_cloud_backup": True,
        }
    r = rows[0]
    return {
        "company_id": company_id,
        "text_enabled": bool(r["text_enabled"]),
        "voice_enabled": bool(r["voice_enabled"]),
        "allow_cloud_backup": bool(r["allow_cloud_backup"]),
    }


def is_local_enabled(store: CloudStore, company_id: str, user_id: str, kind: EndpointKind) -> bool:
    """Effective L6 switch: user override (D-095) wins, else company policy (default off)."""
    ensure_schema(store)
    feature_id = "local_models_text" if kind == "text" else "local_models_voice"
    overrides = obs_store.user_overrides_for(store, company_id, user_id)
    if feature_id in overrides:
        return overrides[feature_id]
    policy = get_company_policy(store, company_id)
    return bool(policy["text_enabled"] if kind == "text" else policy["voice_enabled"])


@dataclass(frozen=True)
class BenchmarkResult:
    reachable: bool
    status_label: str
    measured_ms: int | None
    meets_r1: bool
    detail: str


def clamp_measured_ms(raw_ms: Any) -> int | None:
    if raw_ms is None:
        return None
    if isinstance(raw_ms, bool) or not isinstance(raw_ms, (int, float)):
        raise CloudError("invalid", "measured_ms must be an integer or null")
    if not math.isfinite(raw_ms):
        raise CloudError("invalid", "measured_ms must be finite")
    return max(0, min(MAX_MEASURED_MS, int(raw_ms)))


def benchmark_from_telemetry(
    base_url: str,
    kind: EndpointKind,
    *,
    reachable: bool = False,
    measured_ms: int | float | None = None,
    detail: str = "",
) -> BenchmarkResult:
    """Validate URL and normalize client-measured probe telemetry (zero server I/O)."""
    _require_kind(kind)
    validate_local_url(base_url)
    if not isinstance(reachable, bool):
        raise CloudError("invalid", "reachable must be a boolean")
    if not isinstance(detail, str):
        raise CloudError("invalid", "detail must be a string")
    clamped_ms = clamp_measured_ms(measured_ms) if reachable else None
    clean_detail = detail.strip()[:240]
    if not reachable:
        return BenchmarkResult(
            reachable=False,
            status_label="Local model: unreachable",
            measured_ms=None,
            meets_r1=False,
            detail=clean_detail or "could not connect to local endpoint",
        )
    meets = clamped_ms is not None and clamped_ms <= R1_LIMIT_MS
    default_detail = (
        f"connected ✓ ({clamped_ms} ms — meets 1.5 s live budget)"
        if meets and clamped_ms is not None
        else (
            f"connected ✓ ({clamped_ms} ms — slower than 1.5 s; slow jobs only unless opted in)"
            if clamped_ms is not None
            else "connected ✓"
        )
    )
    return BenchmarkResult(
        reachable=True,
        status_label="Local model: connected ✓",
        measured_ms=clamped_ms,
        meets_r1=meets,
        detail=clean_detail or default_detail,
    )


def benchmark_from_payload(
    base_url: str,
    kind: EndpointKind,
    data: Mapping[str, Any],
    *,
    default_reachable: bool = False,
) -> BenchmarkResult:
    """Parse and validate client probe telemetry from an API request payload."""
    raw_reachable = data.get("reachable", default_reachable)
    if not isinstance(raw_reachable, bool):
        raise CloudError("invalid", "reachable must be a boolean")
    raw_ms = data.get("measured_ms")
    if raw_ms is not None:
        clamp_measured_ms(raw_ms)
    raw_detail = data.get("detail")
    if raw_detail is None:
        detail = ""
    elif isinstance(raw_detail, str):
        detail = raw_detail
    else:
        raise CloudError("invalid", "detail must be a string")
    return benchmark_from_telemetry(
        base_url,
        kind,
        reachable=raw_reachable,
        measured_ms=raw_ms,
        detail=detail,
    )


async def probe_local_endpoint(
    base_url: str,
    kind: EndpointKind,
    *,
    reachable: bool = False,
    measured_ms: int | float | None = None,
    detail: str = "",
) -> BenchmarkResult:
    """Validate URL and normalize client-reported probe telemetry (zero server network I/O)."""
    return benchmark_from_telemetry(
        base_url,
        kind,
        reachable=reachable,
        measured_ms=measured_ms,
        detail=detail,
    )


def save_user_endpoint(
    store: CloudStore,
    actor: Principal,
    *,
    company_id: str,
    user_id: str,
    kind: EndpointKind,
    base_url: str,
    bench: BenchmarkResult,
    live_opt_in: bool = False,
) -> dict[str, Any]:
    _require_kind(kind)
    obs_store._require_tenant_user(actor, company_id, user_id)
    obs_store._assert_user_belongs_to_company(store, company_id, user_id)
    ensure_schema(store)
    cleaned = validate_local_url(base_url)
    status = "connected" if bench.reachable else "unreachable"
    t = now_ms()
    with store._tx() as db:
        db.execute(
            "INSERT INTO local_model_user_endpoints"
            "(company_id, user_id, kind, base_url, status, measured_ms,"
            " meets_r1, live_opt_in, updated_at)"
            " VALUES (?,?,?,?,?,?,?,?,?)"
            " ON CONFLICT(company_id, user_id, kind) DO UPDATE SET"
            " base_url = excluded.base_url, status = excluded.status,"
            " measured_ms = excluded.measured_ms, meets_r1 = excluded.meets_r1,"
            " live_opt_in = excluded.live_opt_in, updated_at = excluded.updated_at",
            (
                company_id,
                user_id,
                kind,
                cleaned,
                status,
                bench.measured_ms,
                int(bench.meets_r1),
                int(live_opt_in),
                t,
            ),
        )
        store.audit(
            db,
            "local_models.endpoint_saved",
            f"user={user_id} kind={kind} status={status} opt_in={live_opt_in}",
            company_id=company_id,
            actor=actor,
            ip="127.0.0.1",
        )
    return {
        "company_id": company_id,
        "user_id": user_id,
        "kind": kind,
        "base_url": cleaned,
        "status": status,
        "status_label": bench.status_label,
        "measured_ms": bench.measured_ms,
        "meets_r1": bench.meets_r1,
        "live_opt_in": live_opt_in,
    }


def get_user_endpoints(
    store: CloudStore, actor: Principal, company_id: str, user_id: str
) -> list[dict[str, Any]]:
    obs_store._require_tenant_user(actor, company_id, user_id)
    ensure_schema(store)
    rows = store._q(
        "SELECT * FROM local_model_user_endpoints"
        " WHERE company_id = ? AND user_id = ? ORDER BY kind",
        (company_id, user_id),
    )
    return [dict(r) for r in rows]


def delete_user_endpoint(
    store: CloudStore, actor: Principal, company_id: str, user_id: str, kind: EndpointKind
) -> bool:
    _require_kind(kind)
    obs_store._require_tenant_user(actor, company_id, user_id)
    ensure_schema(store)
    with store._tx() as db:
        cur = db.execute(
            "DELETE FROM local_model_user_endpoints"
            " WHERE company_id = ? AND user_id = ? AND kind = ?",
            (company_id, user_id, kind),
        )
        if cur.rowcount > 0:
            store.audit(
                db,
                "local_models.endpoint_deleted",
                f"user={user_id} kind={kind}",
                company_id=company_id,
                actor=actor,
                ip="127.0.0.1",
            )
        return cur.rowcount > 0


@dataclass(frozen=True)
class LocalRouteDecision:
    mode: Literal["cloud", "local_live", "slow_jobs_only", "local_live_slow_optin"]
    base_url: str | None
    holding_at_ms: int | None
    badge: str | None
    exclude_p95_alarm: bool
    measured_ms: int | None


def decide_live_route(
    store: CloudStore,
    company_id: str,
    user_id: str,
    *,
    kind: EndpointKind = "text",
    actor: Principal | None = None,
) -> LocalRouteDecision:
    """Decide whether live cards use local endpoint, slow-jobs-only, or D-096 slow opt-in."""
    if actor is not None:
        obs_store._require_tenant_user(actor, company_id, user_id)
    if not is_local_enabled(store, company_id, user_id, kind):
        return LocalRouteDecision("cloud", None, None, None, False, None)
    ensure_schema(store)
    rows = store._q(
        "SELECT base_url, status, measured_ms, meets_r1, live_opt_in"
        " FROM local_model_user_endpoints WHERE company_id = ? AND user_id = ? AND kind = ?",
        (company_id, user_id, kind),
    )
    if not rows or str(rows[0]["status"]) != "connected":
        return LocalRouteDecision("cloud", None, None, None, False, None)
    row = rows[0]
    url = str(row["base_url"])
    ms = int(row["measured_ms"]) if row["measured_ms"] is not None else None
    if bool(row["meets_r1"]):
        return LocalRouteDecision("local_live", url, None, None, False, ms)
    if bool(row["live_opt_in"]):
        # D-096: holding line at 1.5 s, local card replaces it, badge shown, excluded from p95 alarm
        return LocalRouteDecision(
            "local_live_slow_optin",
            url,
            HOLDING_LINE_MS,
            SLOW_BADGE,
            True,
            ms,
        )
    return LocalRouteDecision("slow_jobs_only", url, None, None, False, ms)


def resolve_mid_call_failure(
    store: CloudStore,
    company_id: str,
    user_id: str,
    *,
    call_id: str,
    kind: EndpointKind = "text",
    reason: str = "endpoint_error",
    actor: Principal | None = None,
) -> dict[str, Any]:
    """Handle mid-call local failure: cloud backup if allowed, else holding line."""
    if actor is not None:
        obs_store._require_tenant_user(actor, company_id, user_id)
    policy = get_company_policy(store, company_id)
    allow_backup = bool(policy["allow_cloud_backup"])
    if allow_backup:
        log_event(
            "router.local",
            "fallback_cloud_backup",
            call_id=call_id,
            level="warn",
            kind=kind,
            reason=reason,
            allow_cloud_backup=True,
        )
        return {"action": "cloud_backup", "holding_line": False, "logged": True}
    log_event(
        "router.local",
        "fallback_holding_line",
        call_id=call_id,
        level="warn",
        kind=kind,
        reason=reason,
        allow_cloud_backup=False,
    )
    return {"action": "holding_line", "holding_line": True, "logged": True}


test_local_endpoint = probe_local_endpoint
