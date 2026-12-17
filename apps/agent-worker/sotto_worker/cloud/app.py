"""HTTP API of the management server (D-022).

/api/v1/*    the client apps: bearer token per device, CORS open (no cookies, so no CSRF).
/api/owner/* the owner dashboard: HttpOnly SameSite=Strict cookie, same origin only.
/owner       the dashboard page; everything else serves the web app (the same client, D-022).
"""

from __future__ import annotations

import asyncio
import contextlib
import contextvars
import dataclasses
import hashlib
import ipaddress
import json
import mimetypes
import re
import secrets
import time
from collections import OrderedDict, deque
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field
from http import HTTPStatus
from pathlib import Path
from typing import Any, Literal, NoReturn
from urllib.parse import urlsplit

import httpx
import httpx2
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import (
    FileResponse,
    JSONResponse,
    PlainTextResponse,
    Response,
    StreamingResponse,
)
from starlette.routing import Route
from starlette.types import ASGIApp, Receive, Scope, Send

from sotto_worker.adapters.email.smtp import Outgoing, send_mail
from sotto_worker.adapters.factory import ENDPOINT_KEY, make_coach_tts, make_llm
from sotto_worker.adapters.factory import key_env as route_key_env
from sotto_worker.clock import RealClock
from sotto_worker.cloud import bugreports
from sotto_worker.cloud import github as github_mod
from sotto_worker.cloud.auth import ACCESS_TTL_MS, REFRESH_TTL_MS
from sotto_worker.cloud.bundle import Seed, build_bundle
from sotto_worker.cloud.cards.routes import card_tone_routes
from sotto_worker.cloud.cards.store import CardToneStore
from sotto_worker.cloud.coach import CoachStore, register_coach_store
from sotto_worker.cloud.coach import routes as coach_routes
from sotto_worker.cloud.coach.morning_brief import morning_brief_job, send_review_reminders_job
from sotto_worker.cloud.coaching import routes as coaching_routes
from sotto_worker.cloud.coaching.store import CoachingStore
from sotto_worker.cloud.email import attachments as email_attachments
from sotto_worker.cloud.email import data as email_data
from sotto_worker.cloud.email import routes as email_routes
from sotto_worker.cloud.email.platform_mailer import PlatformMailer
from sotto_worker.cloud.export.routes import weekly_export_job
from sotto_worker.cloud.features import FeatureUnavailable
from sotto_worker.cloud.gallabox import routes as gallabox_routes
from sotto_worker.cloud.gallabox import webhook as gallabox_webhook
from sotto_worker.cloud.intelligence import IntelligenceStore
from sotto_worker.cloud.intelligence import routes as intelligence_routes
from sotto_worker.cloud.learning import routes as learning_routes
from sotto_worker.cloud.learning.store import LearningStore
from sotto_worker.cloud.mail import render_escalation
from sotto_worker.cloud.memory import api as memory_api
from sotto_worker.cloud.memory import routes as memory_routes
from sotto_worker.cloud.memory.merge import MergeRunner
from sotto_worker.cloud.memory.store import MemoryStore
from sotto_worker.cloud.metering.store import Metering
from sotto_worker.cloud.obs import call_logs as obs_call_logs
from sotto_worker.cloud.obs import store as obs_store
from sotto_worker.cloud.outbox import CloudOutbox, Handler
from sotto_worker.cloud.owner import coach as owner_coach
from sotto_worker.cloud.owner import local_models as owner_local_models
from sotto_worker.cloud.owner import logs as owner_logs
from sotto_worker.cloud.owner import memory as owner_memory
from sotto_worker.cloud.owner import platform
from sotto_worker.cloud.owner import routes as owner_routes
from sotto_worker.cloud.owner import setup as owner_setup
from sotto_worker.cloud.ratelimit import PersistentRateLimit
from sotto_worker.cloud.recordings import KINDS, Recordings
from sotto_worker.cloud.routing import local_models as lm_mod
from sotto_worker.cloud.routing.job import weekly as routing_weekly
from sotto_worker.cloud.scheduler import routes as followup_routes
from sotto_worker.cloud.scheduler.runner import DAY_MS, Scheduler
from sotto_worker.cloud.store import EMAIL as EMAIL_SHAPE
from sotto_worker.cloud.store import CloudError, CloudStore, Principal, now_ms, plan_state
from sotto_worker.cloud.verticals import VerticalsStore
from sotto_worker.cloud.verticals import routes as verticals_routes
from sotto_worker.cloud.zoho import lookup as zoho_lookup
from sotto_worker.cloud.zoho import routes as zoho_routes
from sotto_worker.cloud.zoho import webhooks as zoho_webhooks
from sotto_worker.company import empty_dna, format_company_dna
from sotto_worker.contracts import LLMAdapter, LLMRequest, LLMUsage, Message
from sotto_worker.outbox import EmailMessage, EmailSender
from sotto_worker.router import StageRoute
from sotto_worker.server.catalog import apply_overrides, endpoint_key_env

MAX_BODY = 16 * 1024
LARGE_BODY = 64 * 1024
OWNER_COOKIE = "sotto_owner"
OWNER_DIR = Path(__file__).parent / "owner"
FONT_DIR = OWNER_DIR / "fonts"
STT_TOKEN_TTL_S = 60
APP_ACCESS_COOKIE = "sotto_app"
APP_REFRESH_COOKIE = "sotto_refresh"
APP_ACCESS_PATH = "/api/v1"
APP_REFRESH_PATH = "/api/v1/auth/refresh"
MUTATING = ("POST", "PUT", "PATCH", "DELETE")
# SEC-10: the web app may connect to this server, the two speech vendors and local servers only;
# a self-hosted LAN server is added through SOTTO_CSP_CONNECT_EXTRA. The owner dashboard only
# talks to this server.
APP_CONNECT_SRC = (
    "'self' wss://streaming.assemblyai.com wss://*.speechmatics.com "
    "http://127.0.0.1:* http://localhost:*"
)
APP_CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    f"img-src 'self' data: blob:; font-src 'self' data:; connect-src {APP_CONNECT_SRC}; "
    "media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
)
LOCAL_ORIGINS = tuple(
    f"http://{host}:{port}" for host in ("localhost", "127.0.0.1") for port in (8788, 8081, 19006)
)
OWNER_CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
    "font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; "
    "frame-ancestors 'none'; form-action 'self'"
)
OWNER_PAGE_ALIASES = {"memory": "memory.html"}
COMMON_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
}
RECORDING_FIELDS = ("id", "started_at", "duration_s", "recording_bytes", "source", "email", "name")
AFTER_CALL = ("call_review", "follow_up")  # features that use the after-call (summary) model
MODEL_KEY = {"openai": "OPENAI_API_KEY", "anthropic": "ANTHROPIC_API_KEY"}
# SEC-01: the stages the LLM proxy serves, and what each needs besides a signed-in person.
LLM_STAGES = frozenset(
    {
        "suggest",
        "suggest_backup",
        "call_state",
        "context_merge",
        "context_intake",
        "summary",
        "quality_judge",
    }
)
LLM_OWN_CALL_STAGES = frozenset({"suggest", "suggest_backup"})  # need a call this person started
LLM_MINUTES_STAGES = LLM_OWN_CALL_STAGES | {"call_state"}  # blocked when calls are blocked
LLM_SUMMARY_FEATURES = (
    "call_review",
    "follow_up",
    "learned_instructions",
    "style_memory",
    "playbook_bootstrap",
    "ai_knowledge",
)
LLM_SETTINGS = ("thinking", "reasoning_effort")  # the only route settings a client may set
LLM_MAX_BODY = 256 * 1024
LLM_MAX_MESSAGES = 50
LLM_MAX_CHARS = 200_000
LLM_MAX_TOKENS = 4096
LLM_MAX_TEMPERATURE = 1.5
FIRST_PASSWORD_PATHS = {"/api/v1/me", "/api/v1/auth/password", "/api/v1/auth/logout"}
OWNER_FIRST_PASSWORD_PATHS = {"/api/owner/me", "/api/owner/password", "/api/owner/logout"}
CORS_HEADERS = {
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": (
        "Authorization, Content-Type, X-Sotto-Platform, X-Sotto-Transport, X-Sotto-Client"
    ),
    "Access-Control-Max-Age": "600",
}


class RateLimit:
    """Sliding-window counter per key, plus a global cap (address spraying)."""

    def __init__(self, per_key: int, total: int, window_s: float) -> None:
        self.per_key, self.total, self.window = per_key, total, window_s
        self._keys: OrderedDict[str, deque[float]] = OrderedDict()
        self._all: deque[float] = deque()

    def blocked(self, key: str, now: float | None = None) -> bool:
        """True when this key (or everyone together) is over the limit; counts nothing."""
        t = now if now is not None else time.monotonic()
        recent = self._keys.get(key)
        for q in (self._all, recent):
            while q and q[0] < t - self.window:
                q.popleft()
        return bool(recent and len(recent) >= self.per_key) or len(self._all) >= self.total

    def record(self, key: str, now: float | None = None) -> None:
        """Counts one failure for this key."""
        t = now if now is not None else time.monotonic()
        recent = self._keys.setdefault(key, deque())
        self._keys.move_to_end(key)
        while len(self._keys) > 10_000:
            self._keys.popitem(last=False)
        recent.append(t)
        self._all.append(t)

    def hit(self, key: str, now: float | None = None) -> bool:
        t = now if now is not None else time.monotonic()
        for q in (self._all, self._keys.get(key)):
            while q and q[0] < t - self.window:
                q.popleft()
        recent = self._keys.setdefault(key, deque())
        self._keys.move_to_end(key)
        while len(self._keys) > 10_000:
            self._keys.popitem(last=False)
        if len(recent) >= self.per_key or len(self._all) >= self.total:
            return False
        recent.append(t)
        self._all.append(t)
        return True


@dataclass
class CloudConfig:
    public_origin: str | None  # https://… in production; None = local (http://localhost)
    static_dir: Path | None
    owner_origin: str | None = None  # the owner console's own origin, e.g. https://owner.…
    secure_cookies: bool = False
    allowed_origins: tuple[str, ...] = ()  # SEC-10: CORS allowlist besides public_origin
    csp_connect_extra: tuple[str, ...] = ()  # SOTTO_CSP_CONNECT_EXTRA: self-hosted LAN server
    stt_minter: Callable[[str, str], Awaitable[dict[str, Any]]] | None = None
    key_tester: Callable[[str, str, str], Awaitable[list[str]]] | None = None
    log: Callable[[str], None] = field(default=lambda _line: None)
    recordings: Recordings | None = None  # None: recordings are not kept on this server
    mailer: EmailSender | None = None  # email.json; the DB platform mailbox goes first (D-147)
    zoho_transport: httpx.AsyncBaseTransport | None = None  # tests: a mocked Zoho
    smtp_sender: email_routes.Sender | None = None  # tests: a local fake SMTP server
    gallabox_transport: httpx.AsyncBaseTransport | None = None  # tests: a mocked Gallabox
    github_transport: httpx.AsyncBaseTransport | None = None  # tests: a mocked GitHub API
    llm_transport: httpx2.AsyncBaseTransport | None = None  # tests: the mocked LLM vendors
    merge_runner: MergeRunner | None = None  # tests: fake style-memory merger
    run_scheduler: bool = False  # T-081: `serve` starts the in-process runner; tests tick by hand
    clock: Callable[[], int] = field(default=now_ms)  # ms; tests inject a fake clock
    trusted_proxies: tuple[str, ...] = ("127.0.0.1", "::1")


def route_is_server_safe(route: StageRoute) -> bool:
    """A route the proxy may call with a vendor key: a real provider on a public https host. Fake,
    keyless OpenAI-compatible, local, private or link-local addresses are refused, so the proxy can
    never be pointed at the server's own network (SEC-01)."""
    if route.provider == "fake":
        return False
    if route.provider == "openai_compatible" and (not route.api_key_env or not route.base_url):
        return False
    if route.base_url is None:
        return True
    parts = urlsplit(route.base_url)
    host = (parts.hostname or "").lower()
    if parts.scheme != "https" or not host or parts.username is not None:
        return False
    try:
        addr = ipaddress.ip_address(host)
    except ValueError:
        addr = None
    if addr is not None:
        return addr.is_global
    local_suffixes = (".local", ".localhost", ".internal", ".lan", ".home.arpa")
    return not (host == "localhost" or "." not in host or host.endswith(local_suffixes))


def _raise_as_httpx_error(err: httpx2.HTTPError) -> NoReturn:
    """Translate httpx2 exceptions to httpx equivalents for callers catching httpx.HTTPError."""
    if isinstance(err, httpx2.HTTPStatusError):
        req = httpx.Request(err.request.method, str(err.request.url))
        resp = httpx.Response(err.response.status_code, request=req)
        raise httpx.HTTPStatusError(str(err), request=req, response=resp) from err
    if isinstance(err, httpx2.TimeoutException):
        raise httpx.TimeoutException(str(err)) from err
    if isinstance(err, httpx2.ConnectError):
        raise httpx.ConnectError(str(err)) from err
    raise httpx.HTTPError(str(err)) from err


@contextlib.asynccontextmanager
async def _outbound_session(
    http_client: httpx2.AsyncClient | httpx.AsyncClient | None,
) -> AsyncIterator[httpx2.AsyncClient | httpx.AsyncClient]:
    """Use the shared pooled client when supplied; otherwise open and close a one-off client."""
    if http_client is not None:
        try:
            yield http_client
        except httpx2.HTTPError as err:
            _raise_as_httpx_error(err)
    else:
        async with httpx.AsyncClient(timeout=10.0) as client:
            yield client


async def mint_stt_token(
    vendor: str,
    key: str,
    *,
    http_client: httpx2.AsyncClient | httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    """A short-lived streaming token, so the vendor key never has to reach the browser (D-022).
    AssemblyAI v3 and Speechmatics both accept these on the WebSocket URL."""
    if vendor not in ("assemblyai", "speechmatics"):
        raise CloudError("invalid", f"no short-lived tokens for {vendor}")
    async with _outbound_session(http_client) as client:
        if vendor == "assemblyai":
            r = await client.get(
                "https://streaming.assemblyai.com/v3/token",
                params={"expires_in_seconds": 60, "max_session_duration_seconds": 3 * 3600},
                headers={"Authorization": key},
            )
            r.raise_for_status()
            return {"token": r.json()["token"], "param": "token", "ttl_s": 60}
        r = await client.post(
            "https://mp.speechmatics.com/v1/api_keys",
            params={"type": "rt"},
            headers={"Authorization": f"Bearer {key}"},
            json={"ttl": STT_TOKEN_TTL_S},
        )
        r.raise_for_status()
        return {"token": r.json()["key_value"], "param": "jwt", "ttl_s": STT_TOKEN_TTL_S}


async def list_models(
    provider_id: str,
    url: str,
    key: str,
    *,
    http_client: httpx2.AsyncClient | httpx.AsyncClient | None = None,
) -> list[str]:
    """ "Test" for a model key, run here so devices never need keys they do not use. The URL is
    the vendor's own models endpoint from the seed catalogue, never from the request."""
    headers = (
        {"x-api-key": key, "anthropic-version": "2023-06-01"}
        if provider_id == "anthropic"
        else {"Authorization": f"Bearer {key}"}
    )
    async with _outbound_session(http_client) as client:
        r = await client.get(url, headers=headers)
        r.raise_for_status()
        data = r.json().get("data") or []
        return [str(m.get("id", "")).removeprefix("models/") for m in data][:80]


def create_cloud_app(config: CloudConfig, store: CloudStore, seed: Seed) -> Headers:
    # Only FAILED sign-ins count, so real users cannot be locked out by volume alone; the owner
    # has a limiter of its own, so a flood on the app login never locks the owner out.
    login_limit = PersistentRateLimit(store, "login", per_key=10, window_s=600, clock=config.clock)
    owner_limit = PersistentRateLimit(store, "owner", per_key=10, window_s=600, clock=config.clock)
    password_limit = PersistentRateLimit(
        store, "password", per_key=5, window_s=600, clock=config.clock
    )
    escalation_limit = RateLimit(per_key=60, total=5000, window_s=3600)
    signup_limit = PersistentRateLimit(
        store, "signup", per_key=5, window_s=3600, clock=config.clock
    )
    token_limit = RateLimit(per_key=60, total=2000, window_s=3600)
    refresh_limit = PersistentRateLimit(
        store, "refresh", per_key=30, window_s=600, clock=config.clock
    )  # failures only
    zoho_limit = RateLimit(per_key=60, total=6000, window_s=60)  # org's daily Zoho credits
    send_limit = RateLimit(per_key=10, total=600, window_s=60)  # email + WhatsApp sends
    coach_llm_limit = RateLimit(per_key=30, total=2000, window_s=600)
    llm_stream_limit = RateLimit(per_key=120, total=100_000, window_s=60)
    practice_llm_limit = RateLimit(per_key=20, total=5_000, window_s=600)
    intel_limit = RateLimit(per_key=35, total=2000, window_s=60)
    # UX-39 (draft D-053 (backlog)): reset requests, per address and per client (counted on every
    # request).
    # No small global cap: it would let anyone switch resets off for everyone (security review).
    reset_limit = PersistentRateLimit(
        store, "reset", per_key=5, window_s=3600, clock=config.clock
    )  # per address
    reset_client_limit = PersistentRateLimit(
        store, "reset_client", per_key=20, window_s=3600, clock=config.clock
    )  # per client
    reset_guess_limit = PersistentRateLimit(
        store, "reset_guess", per_key=5, window_s=3600, clock=config.clock
    )  # failed confirms
    # ZC-06: each person reports failures at most this often; ZC-10: Zoho Forms sign-ups per
    # client address and in total (abuse cap: the owner rotates the secret if it leaks).
    failure_report_limit = RateLimit(per_key=30, total=20_000, window_s=3600)
    hook_limit = RateLimit(per_key=10, total=200, window_s=3600)
    hook_secret_limit = PersistentRateLimit(
        store, "hook_secret", per_key=10, window_s=3600, clock=config.clock
    )  # failures only
    zoho_notify_limit = RateLimit(per_key=60, total=100_000, window_s=60)  # per Zoho channel
    # Round 3 (D-087): OTP requests and guesses, per address and per client (counted on every
    # request, like the reset flow); the CRM's new-company calls, per client address.
    otp_limit = PersistentRateLimit(
        store, "otp", per_key=5, window_s=3600, clock=config.clock
    )  # per address
    otp_client_limit = PersistentRateLimit(
        store, "otp_client", per_key=20, window_s=3600, clock=config.clock
    )  # per client
    otp_guess_limit = PersistentRateLimit(
        store, "otp_guess", per_key=5, window_s=3600, clock=config.clock
    )  # failed verifies
    crm_limit = RateLimit(per_key=10, total=200, window_s=3600)
    attachment_limit = RateLimit(per_key=10, total=2000, window_s=3600)  # screenshot uploads
    persistent_limits = (
        login_limit,
        owner_limit,
        password_limit,
        refresh_limit,
        signup_limit,
        reset_limit,
        reset_client_limit,
        reset_guess_limit,
        otp_limit,
        otp_client_limit,
        otp_guess_limit,
        hook_secret_limit,
    )
    # PERF-04: one pooled outbound client for the cloud app (closed in lifespan exit;
    # non-lifespan requests use a request-scoped client closed before the response finishes).
    lifespan_client: httpx2.AsyncClient | None = None
    req_http_client: contextvars.ContextVar[list[httpx2.AsyncClient] | None] = (
        contextvars.ContextVar("cloud_req_http_client", default=None)
    )

    def make_http_client() -> httpx2.AsyncClient:
        return httpx2.AsyncClient(
            transport=config.llm_transport,
            timeout=10.0,
            limits=httpx2.Limits(
                max_connections=200, max_keepalive_connections=50, keepalive_expiry=120.0
            ),
        )

    def get_http_client() -> httpx2.AsyncClient | None:
        if lifespan_client is not None and not lifespan_client.is_closed:
            return lifespan_client
        box = req_http_client.get()
        if box is None:
            return None
        if not box:
            box.append(make_http_client())
        return box[0]

    @contextlib.asynccontextmanager
    async def http_request_scope() -> AsyncIterator[None]:
        if lifespan_client is not None and not lifespan_client.is_closed:
            yield
            return
        box: list[httpx2.AsyncClient] = []
        token = req_http_client.set(box)
        try:
            yield
        finally:
            req_http_client.reset(token)
            if box:
                await box[0].aclose()

    async def default_minter(vendor: str, key: str) -> dict[str, Any]:
        return await mint_stt_token(vendor, key, http_client=get_http_client())

    async def default_tester(provider_id: str, url: str, key: str) -> list[str]:
        return await list_models(provider_id, url, key, http_client=get_http_client())

    minter = config.stt_minter or default_minter
    learning = LearningStore(store)
    tester = config.key_tester or default_tester
    stt_key_env = {"assemblyai": "ASSEMBLYAI_API_KEY", "speechmatics": "SPEECHMATICS_API_KEY"}
    static_root = config.static_dir.resolve() if config.static_dir else None
    # D-147: every platform email (invites, escalations, spend alerts, digests, reminders, codes)
    # goes through one sender: the DB platform mailbox first, then email.json, else not sent.
    platform_mailer = PlatformMailer(store, config.mailer, config.smtp_sender)
    # REL-01: mail and call logs wait in the SQLite outbox; the handlers are filled in below.
    outbox_handlers: dict[str, Handler] = {}
    outbox = CloudOutbox(store, outbox_handlers, log=config.log)
    outbox_inflight: set[asyncio.Task[int]] = set()

    def outbox_kick() -> None:
        """Sends what is due right now (the 1-minute escalation SLA, R2); the scheduler retries
        the rest. The task is tracked so shutdown waits for it."""

        async def run() -> int:
            try:
                return await outbox.drain(config.clock())
            except Exception as err:
                config.log(f"outbox drain failed: {type(err).__name__}")
                return 0

        task = asyncio.create_task(run())
        outbox_inflight.add(task)
        task.add_done_callback(outbox_inflight.discard)

    scheduler = Scheduler(store, clock=config.clock, log=config.log, outbox=outbox)
    coaching = CoachingStore(store)
    intel = IntelligenceStore(store)
    card_tone = CardToneStore(store)
    verticals = VerticalsStore(store)  # D-158
    memory = MemoryStore(store)
    memory_api.configure(memory)
    coach = CoachStore(store, clock=config.clock)
    register_coach_store(coach)

    async def default_merge_runner(stage: str, prompt_text: str) -> str:
        routing = apply_overrides(seed.routing, seed.catalog, platform.platform_routes(store))
        route = routing.stages.get(stage)
        if route is None:
            raise CloudError("unavailable", f"no model route for {stage}")
        req_key = route_key_env(route)
        env = dict(platform.platform_keys(store))
        if req_key and req_key not in env:
            raise CloudError("unavailable", "background merge model key is not configured")
        adapter = make_llm(route, clock=RealClock(), env=env)
        settings = dict(route.settings)
        req = LLMRequest(
            system="",
            messages=[Message(role="user", content=prompt_text)],
            max_tokens=int(settings.get("max_tokens", 500)),
            temperature=float(settings.get("temperature", 0.2)),
            settings=settings,
        )
        chunks = [chunk.text async for chunk in adapter.stream(req)]
        return "".join(chunks)

    async def memory_cleanup_job(now: int) -> None:
        memory.purge_expired_feedback(now)
        memory.expire_wizard_states(now)

    scheduler.register("memory_cleanup", DAY_MS, memory_cleanup_job)

    async def digest_job(now: int) -> None:
        await coaching_routes.weekly_digest_job(
            coaching,
            learning,
            prompts=seed.prompts,
            origin=config.public_origin or "http://localhost:8788",
            mailer=platform_mailer.resolve(),
            now=now,
        )

    # T-080's hook: safe to call more often than weekly, so once a day is enough.
    scheduler.register("coaching_weekly_digest", DAY_MS, digest_job)
    zoho_watch = zoho_webhooks.ZohoWatch(store, transport=config.zoho_transport, log=config.log)
    notify_url = (
        f"{(config.public_origin or 'http://localhost:8788').rstrip('/')}/api/hooks/zoho/notify"
    )

    async def zoho_watch_job(now: int) -> None:
        # INT-13: channels last at most a week; renew the ones that end within two days.
        await zoho_watch.renew_all(notify_url, now)

    scheduler.register("zoho_watch_renewal", 6 * 3600 * 1000, zoho_watch_job)
    # ZC-12 (T-083 hub lines 1-4): spend caps are enforced on key and STT-token delivery, and
    # the owner gets one email per company, month and level (80 %, 100 %).
    metering = Metering(store, seed)
    llm_tasks: set[asyncio.Task[Any]] = set()

    async def notify_owner(subject: str, text: str) -> None:
        if not platform_mailer.ready():
            config.log(f"spend alert (no platform mailbox): {subject}")
            return
        key = hashlib.sha256(subject.encode()).hexdigest()[:16]
        for r in store._q("SELECT email FROM users WHERE role = 'owner'"):
            outbox.enqueue(
                "platform_mail",
                idempotency_key=f"spend-{key}-{r['email']}",
                payload={"to": str(r["email"]), "subject": subject, "text": text},
                now=config.clock(),
            )
        outbox_kick()

    def cap_withheld(company_id: str) -> bool:
        return metering.cap_reached(company_id)

    async def spend_check_job(now: int) -> None:
        await metering.check_all(notify_owner, now)

    async def routing_job(_now: int) -> None:
        # ZC-05: off (a no-op) until the owner sets routing.monthly_cap_usd and golden calls exist.
        await asyncio.to_thread(routing_weekly, store, seed)

    async def purge_keys_job(now: int) -> None:
        platform.purge_retired(store, now)  # ZC-12: retired keys go after their 20 minutes

    async def csv_export_job(_now: int) -> None:
        await asyncio.to_thread(weekly_export_job, store)  # INT-12 (T-082); safe to run daily

    # T-083 hub line 5: the bootstrap's Zoho source uses the Zoho module's own per-person reader.
    zoho_exposed: dict[str, Any] = {}

    async def bootstrap_zoho_call(who: Principal, fn: Callable[[Any], Awaitable[Any]]) -> Any:
        return await zoho_exposed["zoho_call"](who, fn)

    scheduler.register("spend_cap_check", DAY_MS, spend_check_job)
    scheduler.register("routing_weekly", 7 * DAY_MS, routing_job)
    scheduler.register("key_rotation_purge", 3600 * 1000, purge_keys_job)
    scheduler.register("zoho_csv_weekly", 7 * DAY_MS, csv_export_job)

    async def rate_limits_prune_job(now: int) -> None:
        PersistentRateLimit.prune_all(store, persistent_limits, now)

    scheduler.register("rate_limits_prune", 3600 * 1000, rate_limits_prune_job)

    async def orphan_attachments_prune_job(now: int) -> None:
        store.prune_orphan_issue_attachments(now - DAY_MS)

    scheduler.register("orphan_attachments_prune", DAY_MS, orphan_attachments_prune_job)

    def _coach_llm_factory(company_id: str) -> LLMAdapter:
        routing = apply_overrides(
            seed.routing, seed.catalog, platform.effective_routes(store, company_id)
        )
        route = routing.stages.get("coach_llm")
        if route is None:
            raise CloudError("unavailable", "no model route for coach_llm")
        req_key = route_key_env(route)
        env = dict(platform.platform_keys(store))
        if req_key and req_key not in env:
            raise CloudError("unavailable", "coach model key is not configured")
        return make_llm(route, clock=RealClock(), env=env)

    def _coach_tts_factory(company_id: str) -> Any:
        routing = apply_overrides(
            seed.routing, seed.catalog, platform.effective_routes(store, company_id)
        )
        route = routing.stages.get("coach_tts")
        if route is None:
            return None
        return make_coach_tts(route, env=platform.platform_keys(store))

    async def _coach_fetch_meetings(
        company_id: str, user_id: str, _day_iso: str
    ) -> list[dict[str, Any]]:
        rows = store._q(
            "SELECT id, company_id, email, name, role FROM users"
            " WHERE id=? AND company_id=? AND active=1",
            (user_id, company_id),
        )
        if not rows or "zoho_call" not in zoho_exposed:
            return []
        u = rows[0]
        target = Principal(
            user_id=str(u["id"]),
            company_id=str(u["company_id"]),
            role=str(u["role"]),
            device_id=None,
            email=str(u["email"]),
            name=str(u["name"]),
        )
        if store.feature_state(target, "zoho").state != "available":
            return []

        async def _go(rd: Any) -> list[dict[str, Any]]:
            uid = await zoho_lookup.current_user_id(rd)
            res = await zoho_lookup.upcoming_meetings(rd, uid, page=1)
            return list(res.get("meetings") or [])

        try:
            res = await zoho_exposed["zoho_call"](target, _go)
            return list(res) if isinstance(res, list) else []
        except Exception as err:
            config.log(f"coach calendar fetch failed: {type(err).__name__}")
            return []

    async def _coach_send_email(to_addr: str, subject: str, body_text: str) -> None:
        """Coach cap alerts and review reminders (D-147). With no platform mailbox the send
        raises NoMailbox, so each caller logs its own "email failed" event, not a send."""
        if not platform_mailer.ready():
            config.log(f"coach email (no platform mailbox): {subject}")
        key = hashlib.sha256(f"{to_addr}:{subject}:{body_text}".encode()).hexdigest()[:16]
        await platform_mailer.send(
            EmailMessage(to=to_addr, subject=subject, text=body_text),
            idempotency_key=f"coach-{key}",
        )

    async def _coach_morning_brief_job(now: int) -> None:
        await morning_brief_job(
            coach,
            fetch_meetings=_coach_fetch_meetings,
            prompts=seed.prompts,
            now=now,
        )

    async def _coach_review_reminders_job(now: int) -> None:
        await send_review_reminders_job(coach, send_email=_coach_send_email, now=now)

    scheduler.register("coach_morning_brief", 3600 * 1000, _coach_morning_brief_job)
    scheduler.register("coach_review_reminders", 3600 * 1000, _coach_review_reminders_job)

    trusted_nets: tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...] = tuple(
        ipaddress.ip_network(entry.strip(), strict=False)
        for entry in config.trusted_proxies
        if entry.strip()
    )

    def _parse_ip(raw: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
        candidate = raw.strip()
        if not candidate:
            return None
        try:
            return ipaddress.ip_address(candidate)
        except ValueError:
            return None

    def _is_trusted(addr: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
        if any(addr in net for net in trusted_nets):
            return True
        if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped is not None:
            mapped = addr.ipv4_mapped
            return any(mapped in net for net in trusted_nets)
        return False

    def ip_of(request: Request) -> str:
        peer = request.client.host if request.client else ""
        peer_addr = _parse_ip(peer)
        if peer_addr is None or not _is_trusted(peer_addr):
            return peer or "?"
        real_ip = _parse_ip(request.headers.get("x-real-ip", ""))
        if real_ip is not None:
            return str(real_ip)
        for header_val in reversed(request.headers.getlist("x-forwarded-for")):
            for part in reversed(header_val.split(",")):
                addr = _parse_ip(part)
                if addr is not None and not _is_trusted(addr):
                    return str(addr)
        return peer or "?"

    def ip_key(request: Request) -> str:
        """Rate-limit key: the IPv4 address, or the /64 of an IPv6 address (one home or VM)."""
        ip = ip_of(request)
        addr = _parse_ip(ip)
        if addr is None:
            return ip
        if isinstance(addr, ipaddress.IPv6Address):
            if addr.ipv4_mapped is not None:
                return str(addr.ipv4_mapped)
            plain_v6 = ipaddress.IPv6Address(int(addr))
            net = ipaddress.IPv6Network(f"{plain_v6}/64", strict=False)
            return f"{net.network_address}/64"
        return str(addr)

    def fail(status: HTTPStatus, code: str, message: str) -> JSONResponse:
        return JSONResponse({"error": message, "code": code}, status_code=status)

    async def body(request: Request, *, max_bytes: int = MAX_BODY) -> dict[str, Any]:
        declared = request.headers.get("content-length")
        if declared is not None and (not declared.isdigit() or int(declared) > max_bytes):
            raise CloudError("too_large", "request too large")
        raw = b""
        async for chunk in request.stream():
            raw += chunk
            if len(raw) > max_bytes:
                raise CloudError("too_large", "request too large")
        try:
            data = json.loads(raw or b"{}")
        except json.JSONDecodeError:
            raise CloudError("invalid", "send a JSON object") from None
        if not isinstance(data, dict):
            raise CloudError("invalid", "send a JSON object")
        return data

    STATUS = {
        "forbidden": HTTPStatus.FORBIDDEN,
        "not_found": HTTPStatus.NOT_FOUND,
        "conflict": HTTPStatus.CONFLICT,
        "email_taken": HTTPStatus.CONFLICT,
        "too_large": HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
        "no_seats": HTTPStatus.CONFLICT,
        "plan_blocked": HTTPStatus.PAYMENT_REQUIRED,
        "storage_full": HTTPStatus.INSUFFICIENT_STORAGE,
        "zoho_no_client": HTTPStatus.CONFLICT,
        "zoho_not_connected": HTTPStatus.CONFLICT,
        "zoho_reconnect": HTTPStatus.CONFLICT,
        "zoho_unavailable": HTTPStatus.BAD_GATEWAY,
        "in_flight": HTTPStatus.CONFLICT,
        "zoho_unknown": HTTPStatus.CONFLICT,
        "taken": HTTPStatus.CONFLICT,
        "email_failed": HTTPStatus.BAD_GATEWAY,
        "in_progress": HTTPStatus.CONFLICT,
        "gallabox_no_credentials": HTTPStatus.CONFLICT,
        "gallabox_auth": HTTPStatus.BAD_GATEWAY,
        "gallabox_unavailable": HTTPStatus.BAD_GATEWAY,
        "whatsapp_blocked": HTTPStatus.BAD_GATEWAY,
        "freeform_disabled": HTTPStatus.FORBIDDEN,
        "rate_limited": HTTPStatus.TOO_MANY_REQUESTS,
        "too_few_ratings": HTTPStatus.CONFLICT,
        "not_rateable": HTTPStatus.UNPROCESSABLE_ENTITY,
        "benchmark_failed": HTTPStatus.CONFLICT,
        "untested": HTTPStatus.CONFLICT,
        "not_sent": HTTPStatus.CONFLICT,
        "otp_invalid": HTTPStatus.BAD_REQUEST,
        "otp_expired": HTTPStatus.BAD_REQUEST,
        "github_not_configured": HTTPStatus.CONFLICT,
        "github_auth": HTTPStatus.BAD_GATEWAY,
        "github_not_found": HTTPStatus.NOT_FOUND,
        "github_unavailable": HTTPStatus.BAD_GATEWAY,
        # ZC-04 bootstrap (T-083 hub line 6)
        "consent_required": HTTPStatus.CONFLICT,
        "off_domain": HTTPStatus.UNPROCESSABLE_ENTITY,
        "private_address": HTTPStatus.UNPROCESSABLE_ENTITY,
        "unavailable": HTTPStatus.SERVICE_UNAVAILABLE,
        "voice_coach_unavailable": HTTPStatus.FORBIDDEN,
    }

    def handle(
        fn: Callable[[Request], Awaitable[Response]],
    ) -> Callable[[Request], Awaitable[Response]]:
        async def wrapped(request: Request) -> Response:
            try:
                return await fn(request)
            except CloudError as e:
                return fail(STATUS.get(e.code, HTTPStatus.BAD_REQUEST), e.code, str(e))
            except FeatureUnavailable as e:
                return JSONResponse(
                    {
                        "error": "feature_unavailable",
                        "code": "feature_unavailable",
                        "feature": e.feature,
                        **e.effective.out(),
                    },
                    status_code=HTTPStatus.FORBIDDEN,
                )

        return wrapped

    # --- app auth --------------------------------------------------------------------------------
    def request_origin(request: Request) -> str | None:
        """The Origin header, else (non-GET only) the origin of the Referer."""
        origin = request.headers.get("origin")
        if origin is not None:
            return origin.rstrip("/")
        referer = request.headers.get("referer")
        if referer and request.method != "GET":
            parts = urlsplit(referer)
            if parts.scheme and parts.netloc:
                return f"{parts.scheme}://{parts.netloc}"
        return None

    def app_origin_ok(request: Request) -> bool:
        """SEC-03: a cookie-authenticated mutation must come from the web app's own origin."""
        origin = request_origin(request)
        if origin is None:
            return False
        expected = config.public_origin.rstrip("/") if config.public_origin else own_origin(request)
        return origin == expected

    def wants_cookie_auth(request: Request) -> bool:
        return request.headers.get("x-sotto-transport", "").lower() == "cookie"

    def session_token(request: Request) -> tuple[str | None, str]:
        """The app token of this request and how it came: a Bearer header wins over the cookie."""
        header = request.headers.get("authorization", "")
        if header.startswith("Bearer "):
            return header[7:].strip(), "bearer"
        return request.cookies.get(APP_ACCESS_COOKIE), "cookie"

    def session_of(request: Request) -> tuple[Principal | None, str]:
        token, via = session_token(request)
        return (store.principal(token, kind="app") if token else None), via

    def bearer(request: Request) -> Principal | None:
        return session_of(request)[0]

    def origin_refused() -> JSONResponse:
        return fail(HTTPStatus.FORBIDDEN, "origin", "request from an untrusted origin")

    def set_app_cookies(response: Response, tokens: dict[str, Any]) -> None:
        for key, value, path, ttl in (
            (APP_ACCESS_COOKIE, tokens["token"], APP_ACCESS_PATH, ACCESS_TTL_MS),
            (APP_REFRESH_COOKIE, tokens["refresh_token"], APP_REFRESH_PATH, REFRESH_TTL_MS),
        ):
            response.set_cookie(
                key,
                str(value),
                max_age=ttl // 1000,
                path=path,
                httponly=True,
                secure=config.secure_cookies,
                samesite="lax",
            )

    def clear_app_cookies(response: Response) -> None:
        for key, path in (
            (APP_ACCESS_COOKIE, APP_ACCESS_PATH),
            (APP_REFRESH_COOKIE, APP_REFRESH_PATH),
        ):
            response.delete_cookie(
                key,
                path=path,
                httponly=True,
                secure=config.secure_cookies,
                samesite="lax",
            )

    def tokens_response(
        out: dict[str, Any], *, cookie: bool, status_code: int = HTTPStatus.OK
    ) -> Response:
        """Bearer clients get the tokens in the body, as before. The web app (cookie transport)
        gets them only as HttpOnly cookies, never in the body (SEC-03)."""
        headers = {"Cache-Control": "no-store"}
        if not cookie:
            return JSONResponse(out, status_code=status_code, headers=headers)
        public = {k: v for k, v in out.items() if k not in ("token", "refresh_token")}
        response = JSONResponse(public, status_code=status_code, headers=headers)
        set_app_cookies(response, out)
        return response

    def app_route(
        fn: Callable[[Request, Principal], Awaitable[Response]],
    ) -> Callable[[Request], Awaitable[Response]]:
        @handle
        async def wrapped(request: Request) -> Response:
            who, via = session_of(request)
            if who is None:
                token, _ = session_token(request)
                return fail(HTTPStatus.UNAUTHORIZED, store.ended_reason(token), "sign in again")
            if via == "cookie" and request.method in MUTATING and not app_origin_ok(request):
                return origin_refused()
            if who.must_change and request.url.path not in FIRST_PASSWORD_PATHS:
                return fail(
                    HTTPStatus.FORBIDDEN, "change_password", "choose your own password first"
                )
            return await fn(request, who)

        return wrapped

    def platform_of(request: Request) -> str:
        return request.headers.get("x-sotto-platform", "unknown")[:20]

    def session_out(tokens: dict[str, Any]) -> dict[str, Any]:
        principal = store.principal(str(tokens["token"]), kind="app")
        if principal is None:
            raise CloudError("signed_out", "sign in again")
        return {**tokens, **store.me(principal)}

    def open_app_session(
        user: Any, data: dict[str, Any], *, cookie: bool = False
    ) -> dict[str, Any]:
        """0.3.0+ apps ask for a refresh-token pair (D-029); 0.2.0 apps, which send nothing,
        still get their one 30-day token so they keep working until they update."""
        device = data.get("device") if isinstance(data.get("device"), dict) else {}
        if data.get("session") == "pair" or cookie:
            return session_out(store.open_pair(user, device=device or {}))
        return session_out({"token": store.open_session(user, kind="app", device=device or {})})

    @handle
    async def refresh(request: Request) -> Response:
        if refresh_limit.blocked(ip_key(request)):
            return fail(HTTPStatus.TOO_MANY_REQUESTS, "rate_limited", "too many tries; wait")
        data = await body(request)
        token = str(data.get("refresh_token", ""))
        from_cookie = not token and APP_REFRESH_COOKIE in request.cookies
        if from_cookie:
            token = request.cookies[APP_REFRESH_COOKIE]
        cookie = from_cookie or wants_cookie_auth(request)
        if cookie and not app_origin_ok(request):
            return origin_refused()
        pair = store.refresh(token, ip=ip_of(request))
        if isinstance(pair, str):
            refresh_limit.record(ip_key(request))
            return fail(HTTPStatus.UNAUTHORIZED, pair, "sign in again")
        return tokens_response(pair, cookie=cookie)

    @handle
    async def migrate(request: Request) -> Response:
        # Not app_route: a repeat call comes with a 0.2.0 token whose session is a pair already.
        header = request.headers.get("authorization", "")
        token = header[7:].strip() if header.startswith("Bearer ") else ""
        if refresh_limit.blocked(ip_key(request)):
            return fail(HTTPStatus.TOO_MANY_REQUESTS, "rate_limited", "too many tries; wait")
        pair = store.migrate_token(token)
        if isinstance(pair, str):
            refresh_limit.record(ip_key(request))
            return fail(HTTPStatus.UNAUTHORIZED, pair, "sign in again")
        return JSONResponse(pair, headers={"Cache-Control": "no-store"})

    @app_route
    async def features_get(_request: Request, who: Principal) -> Response:
        return JSONResponse(
            # learned_version: a changed list makes the app reload the bundle between calls.
            # health: ZC-14 (draft D-057 (backlog)), one org status refreshed on the same cycle as
            # the features.
            {
                "features": store.features_for(who),
                "learned_version": learning.version_of(who),
                "health": store.config_health(who),
                # ZC-06: vendors demoted for everyone; a change makes the app reload the bundle.
                "demoted": platform.demotions(store),
            },
            headers={"Cache-Control": "no-store"},
        )

    @app_route
    async def call_brief_put(request: Request, who: Principal) -> Response:
        """The structured pre-call brief, saved with the call (R10, T-056)."""
        store.require_feature(who, "prep")
        data = await body(request)
        brief = data.get("brief")
        if not isinstance(brief, dict):
            raise CloudError("invalid", "send the brief")
        store.save_call_brief(who, request.path_params["call_id"], brief)
        return JSONResponse({"ok": True})

    @app_route
    async def call_brief_get(request: Request, who: Principal) -> Response:
        store.require_feature(who, "prep")
        return JSONResponse({"brief": store.call_brief(who, request.path_params["call_id"])})

    @app_route
    async def company_defaults_get(_request: Request, who: Principal) -> Response:
        return JSONResponse(store.company_defaults(who), headers={"Cache-Control": "no-store"})

    @app_route
    async def company_defaults_put(request: Request, who: Principal) -> Response:
        data = await body(request)
        return JSONResponse(store.set_company_defaults(who, data, ip=ip_of(request)))

    async def send_reset(user: Any, token: str, origin: str) -> None:
        """The reset email, from the org's mailbox, else the platform's (the existing path)."""
        link = f"{origin}/reset-password#token={token}"  # a fragment: never in server logs
        subject = "Reset your AGN Sales Shield password"
        text = (
            "Someone asked to reset the password for this AGN Sales Shield account.\n\n"
            f"Choose a new password here (the link works once, for 30 minutes):\n{link}\n\n"
            "If it was not you, ignore this email; your password stays the same."
        )
        scope = email_data.active_scope(store, str(user["company_id"]))
        account = email_data.account(store, scope) if scope else None
        if account is not None:
            await (config.smtp_sender or send_mail)(
                account,
                Outgoing(
                    to=(str(user["email"]),),
                    cc=(),
                    subject=subject,
                    text=text,
                    message_id_seed=f"reset-{token[:12]}",
                ),
            )
        elif config.mailer is not None:
            await config.mailer.send(
                EmailMessage(to=str(user["email"]), subject=subject, text=text),
                idempotency_key=f"reset-{token[:12]}",
            )
        else:
            config.log("password reset: no mailbox is set up")

    async def deliver_reset(payload: dict[str, Any], _key: str) -> None:
        """One attempt: look-up, a fresh token, the mail. The token is never stored in the
        outbox; a retry mints another (the earlier unused one stops working)."""
        found = await asyncio.to_thread(
            store.reset_request, str(payload["email"]), ip=str(payload["ip"])
        )
        if found is not None:
            # The link uses the configured public origin, never the request's Host header.
            await send_reset(found[1], found[0], config.public_origin or "http://localhost:8788")

    outbox_handlers["scoped_mail"] = deliver_reset

    # --- Round 3: platform mail (D-087/D-089) ----------------------------------------------------
    def mailbox_ready() -> bool:
        return platform_mailer.ready()

    async def deliver_platform_mail(payload: dict[str, Any], key: str) -> None:
        """One attempt, from the platform mailbox: the DB platform SMTP scope first (the
        canonical sender, D-089), else the legacy file-based mailer (D-147: manager and spend
        mail too; an older job's "via": "mailer" is ignored). Raises on failure, NoMailbox
        included, so the outbox retries."""
        await platform_mailer.send(
            EmailMessage(
                to=str(payload["to"]), subject=str(payload["subject"]), text=str(payload["text"])
            ),
            idempotency_key=key,
        )

    outbox_handlers["platform_mail"] = deliver_platform_mail

    def queue_platform_mail(
        to_email: str, subject: str, text: str, *, key: str, company_id: str | None = None
    ) -> None:
        """Queues one platform mail and sends it now; a missing mailbox never breaks a signup."""
        if not mailbox_ready():
            config.log(f"platform mail (no mailbox): {subject}")
            return
        outbox.enqueue(
            "platform_mail",
            idempotency_key=key,
            payload={"to": to_email, "subject": subject, "text": text},
            company_id=company_id,
            now=config.clock(),
        )
        outbox_kick()

    def queue_otp_email(email: str, code: str) -> None:
        """The 6-digit sign-in code, from the platform sender. The code is in the queued mail
        until it is sent or given up; it never appears in the key (so not in a Message-ID)."""
        queue_platform_mail(
            email,
            "Your AGN Sales Shield sign-in code",
            "Your AGN Sales Shield sign-in code is:\n\n"
            f"{code}\n\n"
            "It works once, for 10 minutes. Enter it in the app to sign in.\n\n"
            "If it was not you, ignore this email.",
            key=f"otp-{email}-{config.clock()}",
        )

    def welcome_subject(language: str) -> str:
        return "مرحباً بك في AGN Sales Shield" if language == "ar" else "Welcome to AGN Sales Shield"

    def welcome_text(name: str, company: str, *, otp_code: str | None, language: str) -> str:
        """The welcome email (D-087): what the product is, how to sign in the first time, where
        the apps are. The support contact is the sender address itself — reply to the email —
        so no address is hardcoded here. The AR version is used when the CRM says the
        customer reads Arabic."""
        origin = (config.public_origin or "http://localhost:8788").rstrip("/")
        if language == "ar":
            sign_in = (
                f"رمز تسجيل الدخول الأول الخاص بك هو {otp_code}. يعمل مرة واحدة ولمدة 10 دقائق. "
                "أدخله في التطبيق ثم اختر كلمة المرور الخاصة بك."
                if otp_code
                else "سجّل الدخول باستخدام البريد الإلكتروني وكلمة المرور اللذين اخترتهما."
            )
            return (
                f"مرحباً {name or 'بك'}،\n\n"
                f"مرحباً بك في AGN Sales Shield — مساعدك الذكي لمكالمات المبيعات جاهز الآن "
                f"لشركة {company}.\n\n"
                f"{sign_in}\n\n"
                f"لتنزيل التطبيقات: {origin}/downloads/\n\n"
                "إذا لم تكن أنت من سجّل، تجاهل هذه الرسالة.\n\n"
                "للأسئلة، ما عليك سوى الرد على هذه الرسالة.\n\n"
                "— فريق AGN Sales Shield"
            )
        sign_in = (
            f"Your first sign-in code is {otp_code}. It works once, for 10 minutes. "
            "Enter it in the app, then choose your own password."
            if otp_code
            else "Sign in with the email address and password you chose."
        )
        return (
            f"Hello {name or 'there'},\n\n"
            f"Welcome to AGN Sales Shield — your AI copilot for sales calls is ready "
            f"for {company}.\n\n"
            f"{sign_in}\n\n"
            f"Get the apps: {origin}/downloads/\n\n"
            "If you did not sign up, ignore this email.\n\n"
            "Questions? Just reply to this email.\n\n"
            "— AGN Sales Shield"
        )

    def welcome_later(
        email: str,
        name: str,
        company: str,
        *,
        company_id: str,
        otp_code: str | None,
        language: str,
    ) -> None:
        """Queues the welcome email; a missing mailbox never blocks signup."""
        queue_platform_mail(
            email,
            welcome_subject(language),
            welcome_text(name, company, otp_code=otp_code, language=language),
            key=f"welcome-{company_id}-{email}",
            company_id=company_id,
        )

    @handle
    async def reset_request(request: Request) -> Response:
        data = await body(request)
        email = str(data.get("email", "")).strip().lower()[:254]
        by_client = reset_client_limit.hit(ip_key(request))
        if not (reset_limit.hit("email:" + email) and by_client):
            return fail(HTTPStatus.TOO_MANY_REQUESTS, "rate_limited", "too many tries; wait")
        if EMAIL_SHAPE.match(email):
            # Look-up, token and mail all happen in the background, so a known address answers
            # exactly like an unknown one (no timing difference; security review).
            outbox.enqueue(
                "scoped_mail",
                idempotency_key=f"reset-{email}-{config.clock()}",
                payload={"email": email, "ip": ip_of(request)},
                now=config.clock(),
            )
            outbox_kick()
        return JSONResponse(
            {"ok": True, "message": "If that address has an account, we sent a reset link."},
            headers={"Cache-Control": "no-store"},
        )

    @handle
    async def reset_confirm(request: Request) -> Response:
        if reset_guess_limit.blocked(ip_key(request)):
            return fail(HTTPStatus.TOO_MANY_REQUESTS, "rate_limited", "too many tries; wait")
        data = await body(request)
        try:
            store.reset_confirm(
                str(data.get("token", "")), str(data.get("password", "")), ip=ip_of(request)
            )
        except CloudError as e:
            if e.code == "reset_invalid":
                reset_guess_limit.record(ip_key(request))  # guessing tokens costs the client
            raise
        return JSONResponse({"ok": True}, headers={"Cache-Control": "no-store"})

    @app_route
    async def company_features_get(_request: Request, who: Principal) -> Response:
        return JSONResponse({"features": store.company_features(who)})

    @app_route
    async def company_feature_put(request: Request, who: Principal) -> Response:
        data = await body(request)
        store.set_company_feature(
            who, request.path_params["id"], data.get("enabled"), ip=ip_of(request)
        )
        return JSONResponse({"features": store.company_features(who)})

    @handle
    async def signup(request: Request) -> Response:
        if not signup_limit.hit(ip_key(request)):
            return fail(HTTPStatus.TOO_MANY_REQUESTS, "rate_limited", "too many sign-ups; wait")
        cookie = wants_cookie_auth(request)
        if cookie and not app_origin_ok(request):
            return origin_refused()
        data = await body(request)
        company = str(data.get("company", ""))
        name = str(data.get("name", ""))
        email = str(data.get("email", ""))
        password = str(data.get("password", ""))
        store.prepare_signup(company=company, name=name, email=email, password=password)
        pw_hash = await asyncio.to_thread(store.hash_new_password, password)
        signed_up_company, signed_up_user = store.signup(
            company=company,
            name=name,
            email=email,
            password=password,
            pw_hash=pw_hash,
            ip=ip_of(request),
            examples=seed.examples,
        )
        user = store.user_row(signed_up_user)
        if user is None:
            raise CloudError("bad_login", "account created; sign in")
        # Round 3 (D-087): the welcome email, in the background; a missing mailbox never
        # blocks the signup. Self-signup already has a password, so no OTP is mentioned.
        welcome_later(
            email,
            name,
            company,
            company_id=signed_up_company,
            otp_code=None,
            language="ar" if str(data.get("language", "")) == "ar" else "en",
        )
        return tokens_response(
            open_app_session(user, data, cookie=cookie),
            cookie=cookie,
            status_code=HTTPStatus.CREATED,
        )

    # --- Round 3: the CRM's new-company API + OTP (D-087) ---------------------------------------
    @handle
    async def crm_create_company(request: Request) -> Response:
        """The CRM calls this after a Zoho Billing signup: one shared secret, then the company
        + first admin are created and the welcome email + OTP go out in the background."""
        if not crm_limit.hit(ip_key(request)):
            return fail(HTTPStatus.TOO_MANY_REQUESTS, "rate_limited", "too many tries; wait")
        if not store.crm_secret_ok(request.headers.get("x-agn-signup-secret")):
            return fail(HTTPStatus.UNAUTHORIZED, "bad_secret", "unknown caller")
        data = await body(request)
        email = str(data.get("admin_email", "")).strip().lower()
        language = "ar" if str(data.get("language", "")) == "ar" else "en"
        created = store.create_company_from_crm(
            company=str(data.get("company_name", "")),
            admin_name=str(data.get("admin_name", "")),
            admin_email=email,
            zoho_plan_code=str(data.get("zoho_plan_code", "")),
            trial=bool(data.get("trial", True)),
            ip=ip_of(request),
        )
        if created is None:
            # Duplicate address: no-op, like the Forms path (200, nothing new created).
            return JSONResponse(
                {
                    "company_id": None,
                    "admin_email": email,
                    "otp_sent": False,
                    "duplicate": True,
                }
            )
        company_id, _admin_id = created
        code = store.request_otp(email, "signup", ip=ip_of(request))
        sender_ready = platform_mailer.ready()
        if code is not None and sender_ready:
            welcome_later(
                email,
                str(data.get("admin_name", "")),
                str(data.get("company_name", "")),
                company_id=company_id,
                otp_code=code,
                language=language,
            )
            queue_otp_email(email, code)
        return JSONResponse(
            {
                "company_id": company_id,
                "admin_email": email,
                "otp_sent": bool(code) and sender_ready,
            },
            status_code=HTTPStatus.CREATED,
        )

    @handle
    async def otp_request(request: Request) -> Response:
        data = await body(request)
        email = str(data.get("email", "")).strip().lower()[:254]
        purpose = str(data.get("purpose", "login"))
        if purpose not in ("signup", "login"):
            purpose = "login"
        by_client = otp_client_limit.hit(ip_key(request))
        if not (otp_limit.hit("email:" + email) and by_client):
            return fail(HTTPStatus.TOO_MANY_REQUESTS, "rate_limited", "too many tries; wait")
        if EMAIL_SHAPE.match(email):
            # The code is minted here, synchronously — like the CRM handler mints its
            # signup code — and only the mail goes to the background. Minting through
            # asyncio.to_thread loses a race in the test harness: the per-request
            # portal closes once the response body is read, and a task still waiting
            # on its worker thread never resumes, so the mail is never sent. (In
            # production the loop lives forever and either form works; the sync mint
            # is the shape that works in both.)
            code = store.request_otp(email, purpose, ip=ip_of(request))
            if code is not None:
                queue_otp_email(email, code)
        return JSONResponse(
            {"ok": True, "message": "If that address has an account, we sent a code."},
            headers={"Cache-Control": "no-store"},
        )

    @handle
    async def otp_verify(request: Request) -> Response:
        cookie = wants_cookie_auth(request)
        if cookie and not app_origin_ok(request):
            return origin_refused()
        data = await body(request)
        email = str(data.get("email", "")).strip().lower()
        key = ip_key(request) + "|" + email
        if otp_guess_limit.blocked(key):
            return fail(HTTPStatus.TOO_MANY_REQUESTS, "rate_limited", "too many tries; wait")
        try:
            user = store.verify_otp(
                email,
                str(data.get("code", "")),
                str(data.get("purpose", "login")),
                ip=ip_of(request),
            )
        except CloudError as e:
            if e.code == "otp_invalid":
                otp_guess_limit.record(key)  # guessing codes costs the client
            raise
        out = open_app_session(user, data, cookie=cookie)
        out["must_change"] = bool(user["must_change_pw"])
        return tokens_response(out, cookie=cookie)

    @handle
    async def login(request: Request) -> Response:
        cookie = wants_cookie_auth(request)
        if cookie and not app_origin_ok(request):
            return origin_refused()
        data = await body(request)
        email = str(data.get("email", "")).strip().lower()
        keys = (ip_key(request), "email:" + email)
        if any(login_limit.blocked(k) for k in keys):
            return fail(HTTPStatus.TOO_MANY_REQUESTS, "rate_limited", "too many tries; wait 10 min")
        candidate = store.lookup_login_user(email)
        user = await asyncio.to_thread(
            store.verify_login_user, candidate, str(data.get("password", ""))
        )
        if user is None or user["role"] == "owner":
            for k in keys:
                login_limit.record(k)
            return fail(HTTPStatus.UNAUTHORIZED, "bad_login", "wrong email or password")
        return tokens_response(open_app_session(user, data, cookie=cookie), cookie=cookie)

    @app_route
    async def logout(request: Request, who: Principal) -> Response:
        token, _ = session_token(request)
        if token:
            store.close_session(token)
        response = JSONResponse({"ok": True})
        clear_app_cookies(response)
        return response

    @app_route
    async def me(_request: Request, who: Principal) -> Response:
        return JSONResponse(store.me(who))

    @app_route
    async def change_password(request: Request, who: Principal) -> Response:
        if password_limit.blocked(who.user_id):
            return fail(HTTPStatus.TOO_MANY_REQUESTS, "rate_limited", "too many tries; wait 10 min")
        data = await body(request)
        password_limit.record(who.user_id)
        current = str(data.get("current", ""))
        new = str(data.get("new", ""))
        stored_hash = store.stored_password_hash(who.user_id)
        new_hash = await asyncio.to_thread(
            store.prepare_password_change, who, current, new, stored_hash
        )
        store.apply_password_change(who, new_hash)
        return JSONResponse({"ok": True})

    # --- Round 3: client billing + bug reports (D-086/D-090) -------------------------------------
    @app_route
    async def billing_get(_request: Request, who: Principal) -> Response:
        return JSONResponse(store.billing_info(who), headers={"Cache-Control": "no-store"})

    @app_route
    async def bug_reports_get(_request: Request, _who: Principal) -> Response:
        raise CloudError("forbidden", "bug reports are reviewed in the owner console")

    @app_route
    async def bug_report_post(request: Request, who: Principal) -> Response:
        data = await body(request)
        # The upload answers with an absolute URL; the store keeps the relative
        # path only (external hosts are rejected there), so strip our own origin.
        shot = str(data.get("screenshot_url", ""))
        origin = (config.public_origin or "http://localhost:8788").rstrip("/")
        if shot.startswith(origin + "/api/v1/issue-attachments/"):
            shot = shot[len(origin) :]
        report_id = store.create_bug_report(
            who,
            title=str(data.get("title", "")),
            description=str(data.get("description", "")),
            page_url=str(data.get("page_url", "")),
            screenshot_url=shot,
            ip=ip_of(request),
        )
        return JSONResponse({"id": report_id}, status_code=HTTPStatus.CREATED)

    # Screenshot uploads take a raw image body (not multipart: python-multipart is not a
    # dependency of this server, and the recordings upload already streams raw bytes the
    # same way). The client sends the Blob with Content-Type image/png (or jpeg/webp/gif).
    ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024
    ATTACHMENT_TYPES = {"image/png", "image/jpeg", "image/webp", "image/gif"}

    def has_image_magic(content_type: str, head: bytes) -> bool:
        if content_type == "image/png":
            return head[:8] == b"\x89PNG\r\n\x1a\n"
        if content_type == "image/jpeg":
            return head[:3] == b"\xff\xd8\xff"
        if content_type == "image/gif":
            return head[:6] in (b"GIF87a", b"GIF89a")
        if content_type == "image/webp":
            return head[:4] == b"RIFF" and head[8:12] == b"WEBP"
        return False

    async def save_issue_attachment(
        request: Request, user_id: str, *, owner: bool = False
    ) -> Response:
        """Validate, store, and return the public URL JSON for one uploaded screenshot."""
        content_type = (request.headers.get("content-type") or "").split(";")[0].strip().lower()
        if content_type not in ATTACHMENT_TYPES:
            raise CloudError("invalid", "send a PNG, JPEG, WebP or GIF image")
        if not attachment_limit.hit(user_id):
            return fail(HTTPStatus.TOO_MANY_REQUESTS, "rate_limited", "too many uploads; wait")
        buf = bytearray()
        async for chunk in request.stream():
            buf += chunk
            if len(buf) > ATTACHMENT_MAX_BYTES:
                raise CloudError("too_large", "screenshot is too large (max 5 MB)")
        if not buf:
            raise CloudError("invalid", "send an image")
        if not has_image_magic(content_type, bytes(buf[:12])):
            raise CloudError("invalid", "send a valid PNG, JPEG, WebP or GIF image")
        data = bytes(buf)
        token = ("o-" if owner else "") + secrets.token_hex(16)
        store.save_issue_attachment(token, content_type, data)
        origin = (config.public_origin or "http://localhost:8788").rstrip("/")
        return JSONResponse(
            {"url": f"{origin}/api/v1/issue-attachments/{token}"},
            status_code=HTTPStatus.CREATED,
        )

    @handle
    async def attachment_upload(request: Request) -> Response:
        """A screenshot for an issue/bug report, from a signed-in app user or the owner. The
        answer is a public, unguessable URL — that is what goes into the GitHub issue."""
        who, via = session_of(request)
        if who is not None and via == "cookie" and not app_origin_ok(request):
            return origin_refused()
        if who is None:
            cookie = request.cookies.get(OWNER_COOKIE)
            owner = store.principal(cookie, kind="owner") if cookie else None
            if owner is None or not owner.is_owner:
                return fail(HTTPStatus.UNAUTHORIZED, "signed_out", "sign in again")
            who = owner
        return await save_issue_attachment(request, who.user_id)

    @handle
    async def attachment_get(request: Request) -> Response:
        """Serves one attachment, no sign-in: the 32-hex token is the whole secret, and there
        is no listing. Image bytes only, immutable."""
        token = request.path_params["token"]
        if not re.fullmatch(r"(o-)?[a-f0-9]{32}", token):
            return PlainTextResponse("not found\n", status_code=404)
        found = store.issue_attachment(token)
        if found is None:
            return PlainTextResponse("not found\n", status_code=404)
        content_type, blob = found
        return Response(
            content=blob,
            media_type=content_type,
            headers={
                "Cache-Control": "public, max-age=31536000, immutable",
                "Content-Security-Policy": "default-src 'none'; sandbox",
                "Content-Disposition": "inline",
            },
        )

    @app_route
    async def bundle(_request: Request, who: Principal) -> Response:
        company = store.company_row(who.company)
        state = plan_state(company, store.minutes_used(who.company), int(time.time() * 1000))
        settings = store.settings(who.company)
        ai_knowledge_on = store.org_feature_on(who.company, "ai_knowledge")
        if not ai_knowledge_on:
            settings.pop("context", None)  # D-036: the knowledge is withheld, not just hidden
        settings.update(store.text_defaults(who.company))  # ZC-11c tone and call goal
        local_dec = lm_mod.decide_live_route(store, who.company, who.user_id, kind="text")
        local_pol = lm_mod.get_company_policy(store, who.company)
        local_cfg = (
            {
                "mode": local_dec.mode,
                "base_url": local_dec.base_url,
                "holding_at_ms": local_dec.holding_at_ms,
                "badge": local_dec.badge,
                "exclude_p95_alarm": local_dec.exclude_p95_alarm,
                "allow_cloud_backup": local_pol["allow_cloud_backup"],
            }
            if local_dec.mode != "cloud"
            else None
        )
        cseed = platform.company_seed(store, seed, who.company)
        eff_routes = platform.effective_routes(store, who.company)
        eff_routing = apply_overrides(cseed.routing, cseed.catalog, eff_routes)
        out = build_bundle(
            cseed,
            company_name=str(company["name"]),
            settings=settings,
            routes=eff_routes,
            prompts=platform.effective_prompts(store, seed, who.company),
            demoted=platform.demotions(store),
            own_playbook=store.playbook(who.company),
            local_model=local_cfg,
            dna=store.dna_row(who.company) if ai_knowledge_on else None,
            engine_config=store.effective_engine_config(who.company, routing=eff_routing),
            company_addendum=store.effective_company_addenda(who.company),
            # D-158: the company's active selling verticals ([] when off or none).
            verticals=(
                verticals.active(who.company)
                if store.feature_state(who, "call_verticals").state == "available"
                else []
            ),
            keys={},  # SEC-01: no vendor key ever reaches a device; LLM calls use the proxy
            llm_proxy=True,
        )
        out["plan"] = state
        out["key_status"] = store.key_status(who)
        out["features"] = store.features_for(who)
        out["learned"] = learning.active_for_call(who)  # R11: applies from the next call
        out["style_memory"] = (
            memory_api.get_style_memory(who.company, who.user_id)
            if store.feature_state(who, "style_memory").state == "available"
            else None
        )
        if store.feature_state(who, "card_style_v2").state == "available":
            eff_tone = card_tone.resolve(who.company, who.user_id)
            out["card_tone"] = {
                "tone": eff_tone.tone,
                "how_we_talk": eff_tone.how_we_talk,
                "banned_en": list(eff_tone.banned_en),
                "banned_ar": list(eff_tone.banned_ar),
            }
        else:
            out["card_tone"] = None
        if store.feature_state(who, "call_state").state != "available":
            out["prompts"] = {k: v for k, v in dict(out["prompts"]).items() if k != "call_state"}
            out["stages"] = {k: v for k, v in dict(out["stages"]).items() if k != "call_state"}
            out["company_addendum"] = {
                k: v for k, v in dict(out["company_addendum"]).items() if k != "call_state"
            }
        return JSONResponse(out, headers={"Cache-Control": "no-store"})

    @app_route
    async def stt_token(request: Request, who: Principal) -> Response:
        vendor = request.path_params["vendor"]
        if vendor not in stt_key_env:
            raise CloudError("invalid", "this vendor does not use short-lived tokens")
        state = plan_state(
            store.company_row(who.company), store.minutes_used(who.company), int(time.time() * 1000)
        )
        if not state["can_call"]:
            raise CloudError("plan_blocked", state["blocked_reason"] or "calls are blocked")
        withheld = cap_withheld(who.company)
        if withheld and not platform.byo_on(store, who.company):
            raise CloudError("plan_blocked", "this month's AI budget is used up; AGN is notified")
        if not token_limit.hit(who.user_id):
            return fail(HTTPStatus.TOO_MANY_REQUESTS, "rate_limited", "too many calls started")
        key = store.effective_key(who, stt_key_env[vendor], platform_withheld=withheld)
        if not key:
            if withheld:
                raise CloudError("plan_blocked", "this month's AI budget is used up")
            raise CloudError("no_key", f"no {vendor} key is set up; ask AGN support")
        try:
            token = await minter(vendor, key)
            store.record_stt_mint(who)
            return JSONResponse(token, headers={"Cache-Control": "no-store"})
        except (httpx.HTTPError, httpx2.HTTPError) as e:
            config.log(f"stt token {vendor}: {type(e).__name__}")
            return fail(HTTPStatus.BAD_GATEWAY, "vendor", f"{vendor} refused the key; test it")

    @app_route
    async def call_start(request: Request, who: Principal) -> Response:
        state = plan_state(
            store.company_row(who.company), store.minutes_used(who.company), int(time.time() * 1000)
        )
        if not state["can_call"]:
            raise CloudError("plan_blocked", state["blocked_reason"] or "calls are blocked")
        call_id = (await body(request)).get("call_id")
        if call_id:
            store.start_call(who, str(call_id))
        return JSONResponse({"ok": True, "plan": state})

    def parse_llm_request(data: dict[str, Any]) -> dict[str, Any]:
        stage = data.get("stage")
        if not isinstance(stage, str) or stage not in LLM_STAGES:
            raise CloudError("invalid", "unknown stage")
        system = data.get("system", "")
        prefix = data.get("cacheable_prefix", "")
        if not isinstance(system, str) or not isinstance(prefix, str):
            raise CloudError("invalid", "system and cacheable_prefix must be text")
        raw_messages = data.get("messages")
        if (
            not isinstance(raw_messages, list)
            or not raw_messages
            or len(raw_messages) > LLM_MAX_MESSAGES
        ):
            raise CloudError("invalid", f"send 1 to {LLM_MAX_MESSAGES} messages")
        messages: list[Message] = []
        chars = len(system) + len(prefix)
        for m in raw_messages:
            if not isinstance(m, dict) or m.get("role") not in ("user", "assistant"):
                raise CloudError("invalid", "each message needs a role of user or assistant")
            content = m.get("content")
            if not isinstance(content, str):
                raise CloudError("invalid", "each message needs text content")
            chars += len(content)
            messages.append(Message(role=m["role"], content=content))
        if chars > LLM_MAX_CHARS:
            raise CloudError("invalid", "the prompt is too long")

        def number(key: str, default: float) -> float:
            v = data.get(key, default)
            if isinstance(v, bool) or not isinstance(v, int | float):
                raise CloudError("invalid", f"{key} must be a number")
            return float(v)

        max_tokens = min(max(int(number("max_tokens", 300)), 1), LLM_MAX_TOKENS)
        temperature = min(max(number("temperature", 0.2), 0.0), LLM_MAX_TEMPERATURE)
        raw_settings = data.get("settings", {})
        if raw_settings is None:
            raw_settings = {}
        if not isinstance(raw_settings, dict) or set(raw_settings) - set(LLM_SETTINGS):
            raise CloudError("invalid", f"settings may only carry {', '.join(LLM_SETTINGS)}")
        if len(json.dumps(raw_settings)) > 1000:
            raise CloudError("invalid", "settings are too large")
        call_id = data.get("call_id")
        if call_id is not None and (not isinstance(call_id, str) or not 0 < len(call_id) <= 64):
            raise CloudError("invalid", "call_id must be text of 1 to 64 characters")
        return {
            "stage": stage,
            "call_id": call_id,
            "settings": dict(raw_settings),
            "chars": chars,
            "request": LLMRequest(
                system=system,
                messages=messages,
                max_tokens=max_tokens,
                temperature=temperature,
                cacheable_prefix=prefix,
            ),
        }

    @app_route
    async def llm_stream(request: Request, who: Principal) -> Response:
        """SEC-01: every cloud LLM call. All checks run before the vendor is contacted; the vendor
        key never leaves this process; the server writes the spend ledger itself."""
        parsed = parse_llm_request(await body(request, max_bytes=LLM_MAX_BODY))
        stage: str = parsed["stage"]
        call_id: str | None = parsed["call_id"]
        if platform.pending_signup(store, who.company):
            raise CloudError("plan_blocked", "account pending approval")
        state = plan_state(
            store.company_row(who.company), store.minutes_used(who.company), int(time.time() * 1000)
        )
        if state["status"] == "suspended" or (
            stage in LLM_MINUTES_STAGES and not state["can_call"]
        ):
            raise CloudError("plan_blocked", state["blocked_reason"] or "calls are blocked")
        if stage == "call_state":
            store.require_feature(who, "call_state")
        elif stage == "quality_judge":
            store.require_feature(who, "call_review")
        elif stage == "summary":
            states = [store.feature_state(who, f) for f in LLM_SUMMARY_FEATURES]
            if not any(st.state == "available" for st in states):
                raise FeatureUnavailable(LLM_SUMMARY_FEATURES[0], states[0])
        if stage in LLM_OWN_CALL_STAGES:
            if call_id is None:
                raise CloudError("invalid", "a live stage needs the id of a real call")
            if call_id.startswith("practice-"):
                if len(call_id) <= len("practice-"):
                    raise CloudError("invalid", "a practice call id needs a suffix")
                if not practice_llm_limit.hit(who.user_id):
                    raise CloudError("rate_limited", "too many practice requests; wait a moment")
            elif not store.call_started_by(who, call_id):
                raise CloudError("not_found", "no such call")
        if not llm_stream_limit.hit(who.user_id):
            raise CloudError("rate_limited", "too many requests; wait a moment")

        cseed = platform.company_seed(store, seed, who.company)
        try:
            routing = apply_overrides(
                cseed.routing, cseed.catalog, platform.effective_routes(store, who.company)
            )
        except ValueError:  # a stored route names a provider this company does not have
            raise CloudError("invalid", f"no server-side model route for {stage}") from None
        route = routing.stages.get(stage)
        key_env = route_key_env(route) if route is not None else None
        if route is None or not route_is_server_safe(route) or key_env is None:
            raise CloudError("invalid", f"no server-side model route for {stage}")
        extra_env: dict[str, str] = {}
        if ENDPOINT_KEY.match(key_env):
            # D-081/D-084: a custom provider of THIS company; its key is bound to its own host.
            row = next(
                (
                    r
                    for r in store._q(
                        "SELECT id, base_url, format, auth_mode FROM custom_providers"
                        " WHERE company_id = ?",
                        (who.company,),
                    )
                    if endpoint_key_env(str(r["id"])) == key_env
                ),
                None,
            )
            if row is None or row["format"] != "chat-completions" or row["auth_mode"] != "bearer":
                raise CloudError("invalid", f"no server-side model route for {stage}")
            extra_env[f"{key_env}_HOST"] = urlsplit(str(row["base_url"])).hostname or ""
        withheld = cap_withheld(who.company)
        found = store.effective_key_source(who, key_env, platform_withheld=withheld)
        if found is None:
            if withheld:
                raise CloudError("plan_blocked", "this month's AI budget is used up")
            raise CloudError("no_key", "no key is set up for this model; ask AGN support")
        key, key_source = found
        try:
            adapter = make_llm(
                route,
                clock=RealClock(),
                env={key_env: key, **extra_env},
                http_client=get_http_client(),
            )
        except ValueError:
            raise CloudError("invalid", f"no server-side model route for {stage}") from None
        req: LLMRequest = parsed["request"]
        settings = {**route.settings, **parsed["settings"]}
        req = dataclasses.replace(req, settings=settings)

        def sse(payload: dict[str, Any]) -> str:
            return f"data: {json.dumps(payload)}\n\n"

        async def events() -> AsyncIterator[str]:
            usage: LLMUsage | None = None
            emitted = 0
            failed = False
            try:
                async for chunk in adapter.stream(req):
                    if chunk.usage is not None:
                        usage = chunk.usage
                    if chunk.text:
                        emitted += len(chunk.text)
                        yield sse({"text": chunk.text})
                if usage is not None:
                    yield sse(
                        {
                            "usage": {
                                "input_tokens": usage.prompt_tokens,
                                "output_tokens": usage.completion_tokens,
                            }
                        }
                    )
                yield "data: [DONE]\n\n"
            except Exception as err:  # the vendor failed; its message may quote the request
                failed = True
                config.log(f"llm stream {stage}: {type(err).__name__}")
                yield sse({"error": "upstream_failed"})
                yield "data: [DONE]\n\n"
            finally:
                settle(usage, emitted, failed)

        def settle(usage: LLMUsage | None, emitted: int, failed: bool) -> None:
            """Books what the vendor served, also when the client left mid-stream (a character
            estimate stands in for the vendor's count)."""
            if usage is not None and (usage.prompt_tokens or usage.completion_tokens):
                tokens_in, tokens_out = usage.prompt_tokens, usage.completion_tokens
            elif emitted or not failed:
                tokens_in = max(1, parsed["chars"] // 4)
                tokens_out = -(-emitted // 4)
            else:
                return  # the vendor served nothing
            try:
                metering.record_llm_usage(
                    who.company,
                    who.user_id,
                    stage,
                    route.provider,
                    route.model,
                    key_source,
                    tokens_in,
                    tokens_out,
                    call_id=call_id,
                )
            except Exception as err:
                config.log(f"llm ledger write failed: {type(err).__name__}")
                return
            task = asyncio.ensure_future(metering.check(who.company, notify_owner))
            llm_tasks.add(task)
            task.add_done_callback(llm_tasks.discard)

        return StreamingResponse(
            events(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
        )

    async def deliver_call_log(payload: dict[str, Any], _key: str) -> None:
        await obs_call_logs.publish_call_log(
            store,
            Principal(**payload["who"]),
            obs_call_logs.CallLogPayload(**payload["log"]),
            transport=config.github_transport,
        )

    outbox_handlers["obs_call_log"] = deliver_call_log

    def _spawn_call_log(who: Principal, payload: obs_call_logs.CallLogPayload) -> None:
        if not obs_store.call_logs_enabled_for(store, who.company, who.user_id):
            return
        if obs_store.get_logs_repo(store) is None:
            return
        outbox.enqueue(
            "obs_call_log",
            idempotency_key=f"calllog-{who.company}-{payload.call_id}",
            payload={
                "who": {
                    "user_id": who.user_id,
                    "company_id": who.company_id,
                    "role": who.role,
                    "device_id": who.device_id,
                    "email": who.email,
                    "name": who.name,
                },
                "log": dataclasses.asdict(payload),
            },
            company_id=who.company,
            now=config.clock(),
        )
        outbox_kick()

    @app_route
    async def usage(request: Request, who: Principal) -> Response:
        data = await body(request)
        call_id, duplicate = store.report_usage(who, data, platform_of(request))
        if duplicate:
            return JSONResponse({"ok": True, "id": call_id})
        dur = data.get("duration_s")
        if isinstance(dur, int) and not isinstance(dur, bool) and dur >= 30:
            try:
                coach.enqueue_review(who, call_id, dur)
            except Exception as exc:
                config.log(f"coach review enqueue skipped for {call_id}: {exc}")
        await metering.check(who.company, notify_owner)  # ZC-12: 80 % / 100 % alerts, once each
        p95 = data.get("p95_ms")
        p50 = data.get("p50_ms")
        timings: dict[str, int] = {}
        if isinstance(p50, int) and not isinstance(p50, bool):
            timings["p50_ms"] = p50
        if isinstance(p95, int) and not isinstance(p95, bool):
            timings["p95_ms"] = p95
        _spawn_call_log(
            who,
            obs_call_logs.CallLogPayload(
                company_id=who.company,
                user_id=who.user_id,
                call_id=call_id,
                platform=platform_of(request),
                os_version=str(data.get("os_version") or "unknown"),
                app_version=str(data.get("app_version") or "unknown"),
                device=str(who.device_id or "unknown"),
                timings=timings,
                connections={
                    "stt": str(data.get("stt_vendor") or "unknown"),
                    "models": str(data.get("llm_vendor") or "unknown"),
                },
                exclude_p95_alarm=bool(data.get("exclude_p95_alarm") is True),
            ),
        )
        return JSONResponse({"ok": True, "id": call_id})

    @app_route
    async def obs_call_log_post(request: Request, who: Principal) -> Response:
        data = await body(request)
        timings = data.get("timings")
        conns = data.get("connections")
        payload = obs_call_logs.CallLogPayload(
            company_id=who.company,
            user_id=who.user_id,
            call_id=str(data.get("call_id") or ""),
            platform=platform_of(request),
            os_version=str(data.get("os_version") or "unknown"),
            app_version=str(data.get("app_version") or "unknown"),
            device=str(data.get("device") or who.device_id or "unknown"),
            timings=timings if isinstance(timings, dict) else {},
            connections=conns if isinstance(conns, dict) else {},
            automations=list(data.get("automations") or [])
            if isinstance(data.get("automations"), list)
            else [],
            errors=list(data.get("errors") or []) if isinstance(data.get("errors"), list) else [],
            model_traces=list(data.get("model_traces") or [])
            if isinstance(data.get("model_traces"), list)
            else [],
            exclude_p95_alarm=bool(data.get("exclude_p95_alarm") is True),
        )
        out = await obs_call_logs.publish_call_log(
            store, who, payload, transport=config.github_transport
        )
        return JSONResponse(out, headers={"Cache-Control": "no-store"})

    @app_route
    async def local_models_get(_request: Request, who: Principal) -> Response:
        policy = lm_mod.get_company_policy(store, who.company, actor=who)
        endpoints = lm_mod.get_user_endpoints(store, who, who.company, who.user_id)
        return JSONResponse(
            {"policy": policy, "endpoints": endpoints}, headers={"Cache-Control": "no-store"}
        )

    @app_route
    async def local_models_test(request: Request, who: Principal) -> Response:
        data = await body(request)
        kind = lm_mod.require_kind(str(data.get("kind") or "text"))
        store.require_feature(who, "local_models_text" if kind == "text" else "local_models_voice")
        base_url = str(data.get("base_url") or "")
        live_opt_in = bool(data.get("live_opt_in") is True)
        bench = lm_mod.benchmark_from_payload(base_url, kind, data, default_reachable=False)
        saved = lm_mod.save_user_endpoint(
            store,
            who,
            company_id=who.company,
            user_id=who.user_id,
            kind=kind,
            base_url=base_url,
            bench=bench,
            live_opt_in=live_opt_in,
        )
        return JSONResponse(
            {
                "reachable": bench.reachable,
                "status_label": bench.status_label,
                "measured_ms": bench.measured_ms,
                "meets_r1": bench.meets_r1,
                "detail": bench.detail,
                "endpoint": saved,
            },
            headers={"Cache-Control": "no-store"},
        )

    @app_route
    async def local_models_put(request: Request, who: Principal) -> Response:
        data = await body(request)
        kind = lm_mod.require_kind(str(data.get("kind") or "text"))
        store.require_feature(who, "local_models_text" if kind == "text" else "local_models_voice")
        base_url = str(data.get("base_url") or "")
        live_opt_in = bool(data.get("live_opt_in") is True)
        if "reachable" in data:
            bench = lm_mod.benchmark_from_payload(base_url, kind, data)
        elif data.get("measured_ms") is not None:
            raise CloudError("invalid", "reachable is required when measured_ms is provided")
        else:
            existing = next(
                (
                    e
                    for e in lm_mod.get_user_endpoints(store, who, who.company, who.user_id)
                    if e["kind"] == kind
                ),
                None,
            )
            bench = lm_mod.BenchmarkResult(
                reachable=bool(existing and existing["status"] == "connected"),
                status_label="Local model: connected ✓"
                if existing and existing["status"] == "connected"
                else "Local model: untested",
                measured_ms=int(existing["measured_ms"])
                if existing and existing["measured_ms"] is not None
                else None,
                meets_r1=bool(existing and existing["meets_r1"]),
                detail="",
            )
        saved = lm_mod.save_user_endpoint(
            store,
            who,
            company_id=who.company,
            user_id=who.user_id,
            kind=kind,
            base_url=base_url,
            bench=bench,
            live_opt_in=live_opt_in,
        )
        return JSONResponse({"endpoint": saved}, headers={"Cache-Control": "no-store"})

    @app_route
    async def local_models_delete(request: Request, who: Principal) -> Response:
        kind = lm_mod.require_kind(request.path_params["kind"])
        deleted = lm_mod.delete_user_endpoint(
            store,
            who,
            who.company,
            who.user_id,
            kind,
        )
        return JSONResponse({"ok": deleted})

    def recordings_on() -> Recordings:
        if config.recordings is None:
            raise CloudError("not_found", "recordings are not kept on this server")
        return config.recordings

    @app_route
    async def review_post(request: Request, who: Principal) -> Response:
        store.require_feature(who, "call_review")
        review = store.set_review(who, request.path_params["call_id"], await body(request))
        return JSONResponse({"ok": True, "review": review})

    @app_route
    async def recording_put(request: Request, who: Principal) -> Response:
        store.require_feature(who, "recordings")
        rec = recordings_on()
        call_id = store.recording_call(who, request.path_params["call_id"], upload=True)
        size = await rec.save(who.company, call_id, request.stream())
        store.set_recording(who, call_id, size)
        rec.prune()
        return JSONResponse({"ok": True, "bytes": size})

    @app_route
    async def recording_get(request: Request, who: Principal) -> Response:
        store.require_feature(who, "recordings")
        rec = recordings_on()
        call_id = store.recording_call(who, request.path_params["call_id"], upload=False)
        path = rec.path(who.company, call_id)
        if not path.exists():
            raise CloudError("not_found", "no recording for this call")
        return FileResponse(
            path, media_type=KINDS[path.suffix], headers={"Cache-Control": "private"}
        )

    @app_route
    async def company_usage(request: Request, who: Principal) -> Response:
        # The same call list serves Reports and Admin → Recordings; each needs its own feature.
        purpose = "recordings" if request.query_params.get("for") == "recordings" else "reports"
        store.require_feature(who, purpose)
        days = request.query_params.get("days", "30")
        span = int(days) if days in ("7", "30", "90") else 30
        calls = store.company_usage(who, span)
        if purpose == "recordings":  # only what the recordings list needs (security review M1)
            keep: tuple[str, ...] = RECORDING_FIELDS
            if store.feature_state(who, "reports").state == "available":
                keep = (*RECORDING_FIELDS, "review")
            calls = [
                {k: c[k] for k in keep if k in c}
                for c in calls
                if (c.get("recording_bytes") or 0) > 0
            ]
        return JSONResponse({"calls": calls})

    def _company_dna_payload(
        who: Principal, fields: dict[str, str] | None = None
    ) -> dict[str, Any]:
        ai_state = store.feature_state(who, "ai_knowledge")
        ai_enabled = ai_state.state == "available"
        dna_fields = (
            (fields if fields is not None else store.dna(who.company))
            if ai_enabled
            else empty_dna()
        )
        return {
            **dna_fields,
            "dna_fields": dna_fields,
            "dna": format_company_dna(dna_fields) if ai_enabled else "",
            "ai_knowledge": ai_enabled,
            "ai_knowledge_state": ai_state.out(),
        }

    @app_route
    async def company_dna_get(_request: Request, who: Principal) -> Response:
        who.require("admin")
        return JSONResponse(_company_dna_payload(who), headers={"Cache-Control": "no-store"})

    @app_route
    async def company_dna_put(request: Request, who: Principal) -> Response:
        who.require("admin")
        store.require_feature(who, "ai_knowledge")
        merged = store.set_dna(who, await body(request, max_bytes=LARGE_BODY), ip=ip_of(request))
        return JSONResponse(
            _company_dna_payload(who, merged), headers={"Cache-Control": "no-store"}
        )

    @app_route
    async def settings_get(_request: Request, who: Principal) -> Response:
        who.require("admin")
        settings = store.settings(who.company)
        if not store.org_feature_on(who.company, "ai_knowledge"):
            settings.pop("context", None)  # withheld, not just hidden (D-036)
        return JSONResponse({"settings": settings})

    @app_route
    async def settings_put(request: Request, who: Principal) -> Response:
        data = await body(request)
        if "context" in data:
            store.require_feature(who, "ai_knowledge")
        store.set_settings(who, data, ip=ip_of(request))
        settings = store.settings(who.company)
        if not store.org_feature_on(who.company, "ai_knowledge"):
            settings.pop("context", None)  # withheld, not just hidden (D-036)
        return JSONResponse({"settings": settings})

    @app_route
    async def playbook_get(_request: Request, who: Principal) -> Response:
        return JSONResponse({"entries": store.playbook(who.company)})

    @app_route
    async def playbook_post(request: Request, who: Principal) -> Response:
        entry_id = store.add_entry(who, await body(request), ip=ip_of(request))
        return JSONResponse({"id": entry_id}, status_code=HTTPStatus.CREATED)

    @app_route
    async def playbook_put(request: Request, who: Principal) -> Response:
        store.update_entry(who, request.path_params["id"], await body(request), ip=ip_of(request))
        return JSONResponse({"ok": True})

    @app_route
    async def playbook_delete(request: Request, who: Principal) -> Response:
        store.delete_entry(who, request.path_params["id"], ip=ip_of(request))
        return JSONResponse({"ok": True})

    @app_route
    async def escalation_post(request: Request, who: Principal) -> Response:
        if not escalation_limit.hit(who.user_id):
            return fail(HTTPStatus.TOO_MANY_REQUESTS, "rate_limited", "too many questions sent")
        data = await body(request)
        excerpt = str(data.get("transcript_excerpt", ""))
        item, is_new = store.add_escalation(
            who, str(data.get("question", "")), excerpt, str(data.get("call_id", ""))
        )
        email = "duplicate"
        if is_new:
            email = email_managers(who, item, str(data.get("question", ""))[:500], excerpt[-2000:])
        return JSONResponse({"id": item, "email": email}, status_code=HTTPStatus.CREATED)

    def email_managers(who: Principal, item: str, question: str, excerpt: str) -> str:
        """One email per new question to the company's managers, in the background (R2). Says
        what happened: "queued", "no_mailbox" (nothing can be sent) or "no_recipients"."""
        if not platform_mailer.ready():
            config.log("escalation email (no platform mailbox)")
            return "no_mailbox"
        template = (seed.prompts.get("escalation_email") or {}).get("body", "")
        to = store.escalation_recipients(who.company)
        if not template or not to:
            return "no_recipients"
        origin = config.public_origin or "http://localhost:8788"
        message = render_escalation(
            str(template),
            {
                "company.name": str(store.company_row(who.company)["name"]),
                "escalation.question": question,
                "escalation.transcript": excerpt or "(not available)",
                "escalation.agent": who.name or who.email,
                "escalation.customer": "the customer",
                "escalation.crm_link": "(not connected)",
                "escalation.inbox_link": f"{origin}/inbox",
            },
        )
        for address in to:
            outbox.enqueue(
                "platform_mail",
                idempotency_key=f"esc-{item}-{address}",
                payload={"to": address, "subject": message.subject, "text": message.text},
                company_id=who.company,
                now=config.clock(),
            )
        outbox_kick()
        return "queued"

    @app_route
    async def escalations_get(_request: Request, who: Principal) -> Response:
        return JSONResponse({"items": store.escalations(who)})

    @app_route
    async def escalation_answer(request: Request, who: Principal) -> Response:
        data = await body(request)
        store.answer_escalation(
            who,
            request.path_params["id"],
            str(data.get("answer", "")),
            add=bool(data.get("add_to_playbook")),
            ip=ip_of(request),
        )
        return JSONResponse({"ok": True})

    @app_route
    async def escalation_dismiss(request: Request, who: Principal) -> Response:
        store.dismiss_escalation(who, request.path_params["id"], ip=ip_of(request))
        return JSONResponse({"ok": True})

    @app_route
    async def call_contact_get(request: Request, who: Principal) -> Response:
        return JSONResponse(
            {"contact": store.call_contact(who, request.path_params["call_id"])},
            headers={"Cache-Control": "no-store"},
        )

    @app_route
    async def call_contact_put(request: Request, who: Principal) -> Response:
        saved = store.set_call_contact(who, request.path_params["call_id"], await body(request))
        return JSONResponse({"ok": True, "contact": saved}, headers={"Cache-Control": "no-store"})

    @app_route
    async def call_meta_patch(request: Request, who: Principal) -> Response:
        out = store.update_call_meta(who, request.path_params["call_id"], await body(request))
        return JSONResponse(out, headers={"Cache-Control": "no-store"})

    @app_route
    async def team_get(_request: Request, who: Principal) -> Response:
        return JSONResponse({"users": store.team(who)})

    @app_route
    async def team_post(request: Request, who: Principal) -> Response:
        data = await body(request)
        email = str(data.get("email", ""))
        name = str(data.get("name", ""))
        role = str(data.get("role", ""))
        password = store.prepare_invite(who, email, name, role)
        pw_hash = await asyncio.to_thread(store.hash_new_password, password)
        user_id, password = store.invite(
            who,
            email,
            name,
            role,
            ip=ip_of(request),
            password=password,
            pw_hash=pw_hash,
        )
        return JSONResponse(
            {"id": user_id, "temporary_password": password}, status_code=HTTPStatus.CREATED
        )

    @app_route
    async def team_patch(request: Request, who: Principal) -> Response:
        store.set_member(who, request.path_params["id"], await body(request), ip=ip_of(request))
        return JSONResponse({"ok": True})

    @app_route
    async def devices_get(request: Request, who: Principal) -> Response:
        everyone = request.query_params.get("all") == "1"
        return JSONResponse({"devices": store.devices(who, all_users=everyone)})

    @app_route
    async def audit_get(request: Request, who: Principal) -> Response:
        include_system = request.query_params.get("include_system") == "1"
        return JSONResponse({"items": store.company_audit(who, include_system=include_system)})

    @app_route
    async def api_health(_request: Request, who: Principal) -> Response:
        """Tenant-scoped health & stage readiness check (FUNC-001-server)."""
        t = int(time.time() * 1000)
        state = plan_state(store.company_row(who.company), store.minutes_used(who.company), t)
        cseed = platform.company_seed(store, seed, who.company)
        routing = apply_overrides(
            cseed.routing, cseed.catalog, platform.effective_routes(store, who.company)
        )
        key_set = set(store.key_status(who))
        stages_out: dict[str, dict[str, Any]] = {}
        for sid in ("suggest", "stt", "summary"):
            route = routing.stages.get(sid)
            if route is None:
                stages_out[sid] = {"ready": False, "provider_id": None, "model": None}
                continue
            env_name = route_key_env(route)
            ready = True if not env_name else (env_name in key_set)
            stages_out[sid] = {
                "ready": ready,
                "provider_id": platform.vendor_of(cseed.catalog, route),
                "model": route.model,
            }
        p95_30d, calls_30d = store._p95_30d(t - 30 * 86_400_000, company_id=who.company)
        return JSONResponse(
            {
                "ok": True,
                "service": "sotto-cloud",
                "plan": {
                    "status": state["status"],
                    "can_call": state["can_call"],
                    "blocked_reason": state["blocked_reason"],
                },
                "stages": stages_out,
                "speed": {"p95_ms": p95_30d, "calls_30d": calls_30d},
                "config_health": store.config_health(who),
            },
            headers={"Cache-Control": "no-store"},
        )

    @app_route
    async def device_delete(request: Request, who: Principal) -> Response:
        store.revoke_device(who, request.path_params["id"], ip=ip_of(request))
        return JSONResponse({"ok": True})

    # --- owner -----------------------------------------------------------------------------------
    def own_origin(request: Request) -> str:
        return f"{request.url.scheme}://{request.url.netloc}"

    def public_origin_of(request: Request) -> str:
        """This request's origin, https when the server is public (behind Caddy). The Zoho
        callback answers on whichever host the app signed in to (sslip now, the domain later)."""
        origin = own_origin(request)
        if (config.public_origin or "").startswith("https://") and origin.startswith("http://"):
            origin = "https://" + origin[len("http://") :]
        return origin

    def hook_origin(request: Request) -> str:
        """Webhook URLs (Gallabox, Zoho) use the configured origin, never the Host header."""
        return config.public_origin or public_origin_of(request)

    def owner_host_ok(request: Request) -> bool:
        """The owner console lives on its own origin (security review M1), so a script on the
        app's origin can never use the owner's cookie."""
        if not config.owner_origin:
            return True
        return own_origin(request) == config.owner_origin.rstrip("/")

    def owner_origin_ok(request: Request) -> bool:
        origin = request.headers.get("origin")
        if origin is None:
            return True  # same-origin GETs and non-browser tools send none
        expected = (config.owner_origin or config.public_origin or own_origin(request)).rstrip("/")
        return origin.rstrip("/") == expected

    def owner_route(
        fn: Callable[[Request, Principal], Awaitable[Response]],
        *,
        mutating: bool = False,
        expect_json: bool = True,
    ) -> Callable[[Request], Awaitable[Response]]:
        @handle
        async def wrapped(request: Request) -> Response:
            if not owner_host_ok(request):
                return fail(HTTPStatus.NOT_FOUND, "not_found", "not found")
            who = store.principal(request.cookies.get(OWNER_COOKIE), kind="owner")
            if who is None or not who.is_owner:
                return fail(HTTPStatus.UNAUTHORIZED, "signed_out", "sign in as the owner")
            if who.must_change and request.url.path not in OWNER_FIRST_PASSWORD_PATHS:
                return fail(HTTPStatus.FORBIDDEN, "change_password", "change your password first")
            if mutating:
                if not owner_origin_ok(request):
                    return fail(HTTPStatus.FORBIDDEN, "origin", "origin not allowed")
                if (
                    expect_json
                    and request.method != "DELETE"
                    and not request.headers.get("content-type", "").startswith("application/json")
                ):
                    return fail(HTTPStatus.UNSUPPORTED_MEDIA_TYPE, "json", "send JSON")
            return await fn(request, who)

        return wrapped

    @handle
    async def owner_login(request: Request) -> Response:
        if not owner_host_ok(request):
            return fail(HTTPStatus.NOT_FOUND, "not_found", "not found")
        if not owner_origin_ok(request):
            return fail(HTTPStatus.FORBIDDEN, "origin", "origin not allowed")
        data = await body(request)
        email = str(data.get("email", "")).strip().lower()
        keys = (ip_key(request), email)
        if any(owner_limit.blocked(k) for k in keys):
            return fail(HTTPStatus.TOO_MANY_REQUESTS, "rate_limited", "too many tries; wait 10 min")
        candidate = store.lookup_login_user(email)
        user = await asyncio.to_thread(
            store.verify_login_user, candidate, str(data.get("password", ""))
        )
        if user is None or user["role"] != "owner":
            for k in keys:
                owner_limit.record(k)
            return fail(HTTPStatus.UNAUTHORIZED, "bad_login", "wrong email or password")
        token = store.open_session(user, kind="owner")
        response = JSONResponse({"ok": True})
        response.set_cookie(
            OWNER_COOKIE,
            token,
            max_age=12 * 3600,
            httponly=True,
            secure=config.secure_cookies,
            samesite="strict",
            path="/",
        )
        return response

    async def owner_logout(request: Request) -> Response:
        token = request.cookies.get(OWNER_COOKIE)
        if token:
            store.close_session(token)
        response = JSONResponse({"ok": True})
        response.delete_cookie(OWNER_COOKIE, path="/")
        return response

    async def o_me(_r: Request, who: Principal) -> Response:
        return JSONResponse({"email": who.email, "name": who.name, "must_change": who.must_change})

    async def o_stats(_r: Request, _who: Principal) -> Response:
        return JSONResponse(store.owner_stats(), headers={"Cache-Control": "no-store"})

    async def o_stats_speed(_r: Request, _who: Principal) -> Response:
        return JSONResponse(store.owner_speed_stats(), headers={"Cache-Control": "no-store"})

    async def o_companies(_r: Request, _who: Principal) -> Response:
        return JSONResponse({"companies": store.owner_companies()})

    async def o_company(r: Request, _who: Principal) -> Response:
        return JSONResponse(store.owner_company(r.path_params["id"]))

    async def o_company_create(r: Request, who: Principal) -> Response:
        data = await body(r)
        cap = data.get("monthly_spend_cap_usd")
        if (
            cap is not None
            and cap != ""
            and (
                not isinstance(cap, int | float)
                or isinstance(cap, bool)
                or not 0 < float(cap) <= 1_000_000.0
            )
        ):
            raise CloudError("invalid", "monthly_spend_cap_usd must be a positive number")
        company_id, password = store.owner_create_company(
            who,
            name=str(data.get("name", "")),
            admin_email=str(data.get("admin_email", "")),
            admin_name=str(data.get("admin_name", "")),
            plan=str(data.get("plan", "trial")),
            ip=ip_of(r),
        )
        if cap is not None and cap != "":
            metering.set_cap(who, company_id, float(cap), ip=ip_of(r))
        return JSONResponse(
            {
                "id": company_id,
                "temporary_password": password,
                "monthly_spend_cap_usd": float(cap) if cap is not None and cap != "" else None,
            },
            status_code=201,
        )

    async def o_company_patch(r: Request, who: Principal) -> Response:
        store.owner_update_company(who, r.path_params["id"], await body(r), ip=ip_of(r))
        return JSONResponse(store.owner_company(r.path_params["id"]))

    async def o_company_delete(r: Request, who: Principal) -> Response:
        data = r.query_params.get("confirm", "")
        company = store.company_row(r.path_params["id"])
        if data != company["name"]:
            raise CloudError("invalid", "type the company name to confirm deletion")
        store.owner_delete_company(who, r.path_params["id"], ip=ip_of(r))
        return JSONResponse({"ok": True})

    async def o_reset(r: Request, who: Principal) -> Response:
        return JSONResponse(
            {
                "temporary_password": store.owner_reset_password(
                    who, r.path_params["id"], ip=ip_of(r)
                )
            }
        )

    async def o_user_active(r: Request, who: Principal) -> Response:
        active = (await body(r)).get("active")
        if not isinstance(active, bool):
            raise CloudError("invalid", "active must be true or false")
        store.owner_set_user_active(who, r.path_params["id"], active, ip=ip_of(r))
        return JSONResponse({"ok": True})

    async def o_device_delete(r: Request, who: Principal) -> Response:
        store.owner_revoke_device(who, r.path_params["id"], ip=ip_of(r))
        return JSONResponse({"ok": True})

    async def o_features(_r: Request, _who: Principal) -> Response:
        return JSONResponse(store.owner_features())

    async def o_entitlements(r: Request, who: Principal) -> Response:
        store.owner_set_entitlements(who, r.path_params["id"], await body(r), ip=ip_of(r))
        return JSONResponse(store.owner_features())

    async def o_kill(r: Request, who: Principal) -> Response:
        killed = (await body(r)).get("killed")
        store.owner_set_kill(who, r.path_params["id"], killed, ip=ip_of(r))
        return JSONResponse(store.owner_features())

    async def o_audit(r: Request, _who: Principal) -> Response:
        qp = r.query_params
        company_id = qp.get("company_id") or None
        q = qp.get("q") or ""
        action = qp.get("action") or ""
        hide_noise = qp.get("hide_noise") == "1"
        exact = qp.get("exact") == "1"
        try:
            limit = max(1, min(int(qp.get("limit", "50")), 200))
            offset = max(0, int(qp.get("offset", "0")))
        except ValueError:
            limit, offset = 50, 0
        items = store.owner_audit(
            company_id=company_id,
            limit=limit,
            offset=offset,
            q=q,
            action=action,
            exact=exact,
            hide_noise=hide_noise,
        )
        total = store.owner_audit_count(
            company_id=company_id,
            q=q,
            action=action,
            exact=exact,
            hide_noise=hide_noise,
        )
        hidden = store.owner_audit_hidden_count(
            company_id=company_id, q=q, action=action, exact=exact
        )
        return JSONResponse(
            {
                "items": items,
                "total": total,
                "hidden": hidden,
                "total_all": total if not hide_noise else total + hidden,
                "actions": store.owner_audit_actions(),
                "hidden_actions": list(store.AUDIT_NOISE_ACTIONS),
                "limit": limit,
                "offset": offset,
                "has_more": offset + len(items) < total,
            }
        )

    async def o_password(r: Request, who: Principal) -> Response:
        data = await body(r)
        store.change_password(who, str(data.get("current", "")), str(data.get("new", "")))
        return JSONResponse({"ok": True})

    async def send_invite(email: str, name: str, token: str) -> Literal["sent", "no_mailbox"]:
        """ZC-10: the first admin's invite, from AGN's platform mailbox: the DB platform SMTP
        scope first, then email.json (D-089, D-147). "no_mailbox" when neither exists."""
        origin = config.public_origin or "http://localhost:8788"
        link = f"{origin}/reset-password#token={token}"  # a fragment: never in server logs
        text = (
            f"Hello {name or 'there'},\n\nYour AGN Sales Shield trial is ready (14 days).\n\n"
            f"Choose your password here (the link works once, for 7 days):\n{link}\n\n"
            "Then sign in with this email address. If you did not sign up, ignore this email."
        )
        if not platform_mailer.ready():
            config.log("signup invite: no platform mailbox is set up")
            return "no_mailbox"
        await platform_mailer.send(
            EmailMessage(to=email, subject="Your AGN Sales Shield trial", text=text),
            idempotency_key=f"invite-{token[:12]}",
        )
        return "sent"

    # --- Round 3 (owner): GitHub issues, CRM secret, sender, bug-report review ------------------
    async def o_github_get(_r: Request, _who: Principal) -> Response:
        return JSONResponse(store.github_status(), headers={"Cache-Control": "no-store"})

    async def o_github_put(r: Request, who: Principal) -> Response:
        data = await body(r)
        return JSONResponse(
            store.github_save(
                who,
                repo=str(data.get("repo", "")),
                token=str(data.get("token", "")),
                ip=ip_of(r),
            ),
            headers={"Cache-Control": "no-store"},
        )

    async def o_github_delete(r: Request, who: Principal) -> Response:
        store.github_delete(who, ip=ip_of(r))
        return JSONResponse({"ok": True})

    def github_http_client() -> httpx2.AsyncClient | None:
        return None if config.github_transport is not None else get_http_client()

    async def o_github_test(_r: Request, _who: Principal) -> Response:
        return JSONResponse(
            await github_mod.test_repo(
                store, transport=config.github_transport, http_client=github_http_client()
            ),
            headers={"Cache-Control": "no-store"},
        )

    async def o_github_issue(r: Request, _who: Principal) -> Response:
        data = await body(r)
        return JSONResponse(
            await github_mod.create_issue(
                store,
                title=str(data.get("title", "")),
                body=str(data.get("body", "")),
                page_url=str(data.get("page_url", "")),
                screenshot_url=str(data.get("screenshot_url") or "") or None,
                transport=config.github_transport,
                http_client=github_http_client(),
            ),
            status_code=HTTPStatus.CREATED,
        )

    async def o_attachment_upload(r: Request, who: Principal) -> Response:
        return await save_issue_attachment(r, who.user_id, owner=True)

    async def o_crm_secret(r: Request, who: Principal) -> Response:
        """Rotates the CRM's shared secret; the secret is shown once, only its hash is kept."""
        return JSONResponse(
            {"secret": store.rotate_crm_secret(who, ip=ip_of(r))},
            headers={"Cache-Control": "no-store"},
        )

    async def o_sender(_r: Request, _who: Principal) -> Response:
        """The platform sender integration (D-089): the DB platform SMTP scope, with its last
        test result. The legacy file-based mailbox is the fallback for sends, not the sender
        the console shows."""
        return JSONResponse(
            email_data.status(store, None)["platform"], headers={"Cache-Control": "no-store"}
        )

    async def o_bug_reports(r: Request, _who: Principal) -> Response:
        return JSONResponse(
            {"reports": store.bug_reports(r.query_params.get("status"))},
            headers={"Cache-Control": "no-store"},
        )

    async def o_bug_report_patch(r: Request, who: Principal) -> Response:
        return JSONResponse(
            store.update_bug_report(who, r.path_params["id"], await body(r), ip=ip_of(r)),
            headers={"Cache-Control": "no-store"},
        )

    async def o_bug_report_submit(r: Request, _who: Principal) -> Response:
        report = store.bug_report(r.path_params["id"])
        # The store keeps the relative attachment path; GitHub needs the full URL.
        shot = str(report.get("screenshot_url") or "")
        if shot.startswith("/api/v1/issue-attachments/"):
            origin = (config.public_origin or "http://localhost:8788").rstrip("/")
            shot = origin + shot
        created = await github_mod.create_issue(
            store,
            title=bugreports.issue_title(report),
            body=bugreports.issue_body(report),
            page_url=str(report.get("page_url") or ""),
            screenshot_url=shot or None,
            transport=config.github_transport,
            http_client=github_http_client(),
        )
        store.mark_bug_report_submitted(report["id"], str(created["issue_url"]))
        return JSONResponse(created, headers={"Cache-Control": "no-store"})

    # --- Round 4 (owner): Call logs to GitHub, local models policy, setup guide ----------------
    async def o_logs(_r: Request, who: Principal) -> Response:
        return JSONResponse(
            owner_logs.logs_overview(store, who), headers={"Cache-Control": "no-store"}
        )

    async def o_logs_repo(r: Request, who: Principal) -> Response:
        data = await body(r)
        return JSONResponse(
            owner_logs.save_repo(
                store, who, str(data.get("repo", "")), str(data.get("token", "")), ip=ip_of(r)
            ),
            headers={"Cache-Control": "no-store"},
        )

    async def o_logs_company(r: Request, who: Principal) -> Response:
        data = await body(r)
        if not isinstance(data.get("enabled"), bool):
            raise CloudError("invalid", "enabled must be true or false")
        return JSONResponse(
            owner_logs.toggle_company(
                store, who, str(data.get("company_id", "")), bool(data["enabled"]), ip=ip_of(r)
            ),
            headers={"Cache-Control": "no-store"},
        )

    async def o_logs_user(r: Request, who: Principal) -> Response:
        data = await body(r)
        enabled = data.get("enabled")
        if enabled is not None and not isinstance(enabled, bool):
            raise CloudError("invalid", "enabled must be true, false, or null")
        return JSONResponse(
            owner_logs.toggle_user(
                store,
                who,
                str(data.get("company_id", "")),
                str(data.get("user_id", "")),
                enabled,
                ip=ip_of(r),
            ),
            headers={"Cache-Control": "no-store"},
        )

    async def o_local_models(_r: Request, who: Principal) -> Response:
        return JSONResponse(
            owner_local_models.overview(store, who), headers={"Cache-Control": "no-store"}
        )

    async def o_local_models_company(r: Request, who: Principal) -> Response:
        data = await body(r)
        for field_name in ("text_enabled", "voice_enabled", "allow_cloud_backup"):
            if (
                field_name in data
                and data[field_name] is not None
                and not isinstance(data[field_name], bool)
            ):
                raise CloudError("invalid", f"{field_name} must be true or false")
        return JSONResponse(
            owner_local_models.update_company(
                store,
                who,
                str(data.get("company_id", "")),
                text_enabled=data.get("text_enabled"),
                voice_enabled=data.get("voice_enabled"),
                allow_cloud_backup=data.get("allow_cloud_backup"),
                ip=ip_of(r),
            ),
            headers={"Cache-Control": "no-store"},
        )

    async def o_local_models_user(r: Request, who: Principal) -> Response:
        data = await body(r)
        enabled = data.get("enabled")
        if enabled is not None and not isinstance(enabled, bool):
            raise CloudError("invalid", "enabled must be true, false, or null")
        return JSONResponse(
            owner_local_models.update_user_override(
                store,
                who,
                str(data.get("company_id", "")),
                str(data.get("user_id", "")),
                str(data.get("feature_id", "")),
                enabled,
                ip=ip_of(r),
            ),
            headers={"Cache-Control": "no-store"},
        )

    async def o_setup(_r: Request, who: Principal) -> Response:
        return JSONResponse(
            {"steps": owner_setup.owner_setup_steps(store, seed, who)},
            headers={"Cache-Control": "no-store"},
        )

    # --- pages -----------------------------------------------------------------------------------
    async def healthz(_r: Request) -> Response:
        return JSONResponse({"ok": True, "service": "sotto-cloud"})

    async def font_file(request: Request) -> Response:
        # Self-hosted OFL fonts (Inter, IBM Plex Sans Arabic) for the server-rendered pages. Public,
        # immutable, no host guard: the Zoho result pages load them too.
        name = request.path_params["file"]
        target = FONT_DIR / name
        if not re.fullmatch(r"[A-Za-z0-9_.-]+\.woff", name) or not target.is_file():
            return PlainTextResponse("not found\n", status_code=404)
        return FileResponse(
            target,
            media_type="font/woff",
            headers={"Cache-Control": "public, max-age=31536000, immutable"},
        )

    async def owner_page(request: Request) -> Response:
        if not owner_host_ok(request):
            return PlainTextResponse("not found\n", status_code=404)
        name = request.path_params.get("file") or "index.html"
        name = OWNER_PAGE_ALIASES.get(name, name)  # /owner/memory keeps its extensionless URL
        if name not in {
            "index.html",
            "company.html",
            "audit-view.js",
            "company.js",
            "plans.js",
            "confirm.js",
            "format.js",
            "datacentres.js",
            "selector.js",
            "override.js",
            "savebar.js",
            "validate.js",
            "logs.html",
            "logs.js",
            "local-models.html",
            "local-models.js",
            "coach.html",
            "coach.js",
            "memory.html",
            "memory.js",
            "setup.html",
            "setup.js",
            "glossary.html",
            "labels.js",
            "shell.js",
            "report-issue.js",
            "shared.js",
            "owner.js",
            "platform.js",
            "owner.css",
            "tokens.css",
            "components.css",
            "fonts.css",
            "favicon.svg",
        }:
            return PlainTextResponse("not found\n", status_code=404)
        return FileResponse(
            OWNER_DIR / name,
            media_type=mimetypes.guess_type(name)[0] or "text/plain",
            headers={"Content-Security-Policy": OWNER_CSP, "Cache-Control": "no-store"},
        )

    async def static(request: Request) -> Response:
        if config.owner_origin and owner_host_ok(request):
            return PlainTextResponse("not found\n", status_code=404)  # owner origin: console only
        if static_root is None or not (static_root / "index.html").exists():
            return PlainTextResponse("Sotto management server. The web app is not installed.\n")
        path = request.url.path
        if "%" in request.scope.get("raw_path", b"").decode("latin-1") or ".." in path:
            return PlainTextResponse("not found\n", status_code=404)
        target = (static_root / path.lstrip("/")).resolve()
        if not target.is_relative_to(static_root):
            return PlainTextResponse("not found\n", status_code=404)
        if target.is_dir():
            target = target / "index.html"
        if not target.is_file():
            if Path(path).suffix:
                return PlainTextResponse("not found\n", status_code=404)
            target = static_root / "index.html"
        hashed = "/_expo/static/" in path or "/assets/" in path
        return FileResponse(
            target,
            media_type=mimetypes.guess_type(target.name)[0] or "application/octet-stream",
            headers={
                "Content-Security-Policy": app_csp,
                "Cache-Control": "public, max-age=31536000, immutable" if hashed else "no-store",
            },
        )

    app_csp = APP_CSP
    if config.csp_connect_extra:
        extra_src = " ".join(config.csp_connect_extra)
        app_csp = APP_CSP.replace(
            f"connect-src {APP_CONNECT_SRC}", f"connect-src {APP_CONNECT_SRC} {extra_src}"
        )

    api = "/api/v1"
    routes = [
        Route("/healthz", healthz),
        Route(f"{api}/health", api_health),
        Route(f"{api}/auth/signup", signup, methods=["POST"]),
        Route(f"{api}/companies", crm_create_company, methods=["POST"]),
        Route(f"{api}/auth/otp/request", otp_request, methods=["POST"]),
        Route(f"{api}/auth/otp/verify", otp_verify, methods=["POST"]),
        Route(f"{api}/auth/login", login, methods=["POST"]),
        Route(f"{api}/auth/logout", logout, methods=["POST"]),
        Route(f"{api}/auth/refresh", refresh, methods=["POST"]),
        Route(f"{api}/auth/migrate", migrate, methods=["POST"]),
        Route(f"{api}/auth/reset/request", reset_request, methods=["POST"]),
        Route(f"{api}/auth/reset/confirm", reset_confirm, methods=["POST"]),
        Route(f"{api}/billing", billing_get),
        Route(f"{api}/bug-reports", bug_reports_get, methods=["GET"]),
        Route(f"{api}/bug-reports", bug_report_post, methods=["POST"]),
        Route(f"{api}/issue-attachments", attachment_upload, methods=["POST"]),
        Route(f"{api}/issue-attachments/{{token}}", attachment_get),
        Route(f"{api}/company/defaults", company_defaults_get),
        Route(f"{api}/company/defaults", company_defaults_put, methods=["PUT"]),
        Route(f"{api}/features", features_get),
        Route(f"{api}/company/features", company_features_get),
        Route(f"{api}/company/features/{{id}}", company_feature_put, methods=["PUT"]),
        Route(f"{api}/auth/password", change_password, methods=["POST"]),
        Route(f"{api}/me", me),
        Route(f"{api}/bundle", bundle),
        Route(f"{api}/stt-token/{{vendor}}", stt_token, methods=["POST"]),
        Route(f"{api}/calls/start", call_start, methods=["POST"]),
        Route(f"{api}/llm/stream", llm_stream, methods=["POST"]),
        Route(f"{api}/usage", usage, methods=["POST"]),
        Route(f"{api}/obs/call-logs", obs_call_log_post, methods=["POST"]),
        Route(f"{api}/local-models", local_models_get),
        Route(f"{api}/local-models", local_models_put, methods=["PUT"]),
        Route(f"{api}/local-models/test", local_models_test, methods=["POST"]),
        Route(f"{api}/local-models/{{kind}}", local_models_delete, methods=["DELETE"]),
        Route(f"{api}/company/usage", company_usage),
        Route(f"{api}/calls/{{call_id}}/review", review_post, methods=["POST"]),
        Route(f"{api}/calls/{{call_id}}/brief", call_brief_put, methods=["PUT"]),
        Route(f"{api}/calls/{{call_id}}/brief", call_brief_get),
        Route(f"{api}/recordings/{{call_id}}", recording_put, methods=["PUT"]),
        Route(f"{api}/recordings/{{call_id}}", recording_get),
        Route(f"{api}/company/dna", company_dna_get),
        Route(f"{api}/company/dna", company_dna_put, methods=["PUT"]),
        Route(f"{api}/company/settings", settings_get),
        Route(f"{api}/company/settings", settings_put, methods=["PUT"]),
        Route(f"{api}/playbook", playbook_get),
        Route(f"{api}/playbook", playbook_post, methods=["POST"]),
        Route(f"{api}/playbook/{{id}}", playbook_put, methods=["PUT"]),
        Route(f"{api}/playbook/{{id}}", playbook_delete, methods=["DELETE"]),
        Route(f"{api}/escalations", escalations_get),
        Route(f"{api}/escalations", escalation_post, methods=["POST"]),
        Route(f"{api}/escalations/{{id}}/answer", escalation_answer, methods=["POST"]),
        Route(f"{api}/escalations/{{id}}/dismiss", escalation_dismiss, methods=["POST"]),
        Route(f"{api}/calls/{{call_id}}/contact", call_contact_get),
        Route(f"{api}/calls/{{call_id}}/contact", call_contact_put, methods=["PUT"]),
        Route(f"{api}/calls/{{call_id}}", call_meta_patch, methods=["PATCH"]),
        Route(f"{api}/team", team_get),
        Route(f"{api}/team", team_post, methods=["POST"]),
        Route(f"{api}/team/{{id}}", team_patch, methods=["PATCH"]),
        Route(f"{api}/devices", devices_get),
        Route(f"{api}/audit", audit_get),
        Route(f"{api}/devices/{{id}}", device_delete, methods=["DELETE"]),
        Route("/api/owner/login", owner_login, methods=["POST"]),
        Route("/api/owner/logout", owner_logout, methods=["POST"]),
        Route("/api/owner/me", owner_route(o_me)),
        Route("/api/owner/stats", owner_route(o_stats)),
        Route("/api/owner/stats/speed", owner_route(o_stats_speed)),
        Route("/api/owner/audit", owner_route(o_audit)),
        Route("/api/owner/features", owner_route(o_features)),
        Route(
            "/api/owner/features/{id}/kill",
            owner_route(o_kill, mutating=True),
            methods=["PUT"],
        ),
        Route(
            "/api/owner/companies/{id}/features",
            owner_route(o_entitlements, mutating=True),
            methods=["PATCH"],
        ),
        Route("/api/owner/password", owner_route(o_password, mutating=True), methods=["POST"]),
        Route("/api/owner/github", owner_route(o_github_get)),
        Route("/api/owner/github", owner_route(o_github_put, mutating=True), methods=["PUT"]),
        Route("/api/owner/github", owner_route(o_github_delete, mutating=True), methods=["DELETE"]),
        Route(
            "/api/owner/github/test",
            owner_route(o_github_test, mutating=True),
            methods=["POST"],
        ),
        Route(
            "/api/owner/github/issues",
            owner_route(o_github_issue, mutating=True),
            methods=["POST"],
        ),
        Route(
            "/api/owner/issue-attachments",
            owner_route(o_attachment_upload, mutating=True, expect_json=False),
            methods=["POST"],
        ),
        Route(
            "/api/owner/crm-secret",
            owner_route(o_crm_secret, mutating=True),
            methods=["POST"],
        ),
        Route("/api/owner/sender", owner_route(o_sender)),
        Route("/api/owner/bug-reports", owner_route(o_bug_reports)),
        Route(
            "/api/owner/bug-reports/{id}",
            owner_route(o_bug_report_patch, mutating=True),
            methods=["PATCH"],
        ),
        Route(
            "/api/owner/bug-reports/{id}/submit",
            owner_route(o_bug_report_submit, mutating=True),
            methods=["POST"],
        ),
        Route("/api/owner/companies", owner_route(o_companies)),
        Route(
            "/api/owner/companies", owner_route(o_company_create, mutating=True), methods=["POST"]
        ),
        Route("/api/owner/companies/{id}", owner_route(o_company)),
        Route(
            "/api/owner/companies/{id}",
            owner_route(o_company_patch, mutating=True),
            methods=["PATCH"],
        ),
        Route(
            "/api/owner/companies/{id}",
            owner_route(o_company_delete, mutating=True),
            methods=["DELETE"],
        ),
        Route("/api/owner/users/{id}/reset", owner_route(o_reset, mutating=True), methods=["POST"]),
        Route(
            "/api/owner/users/{id}/active",
            owner_route(o_user_active, mutating=True),
            methods=["POST"],
        ),
        Route(
            "/api/owner/devices/{id}",
            owner_route(o_device_delete, mutating=True),
            methods=["DELETE"],
        ),
        Route("/api/owner/logs", owner_route(o_logs)),
        Route("/api/owner/logs/repo", owner_route(o_logs_repo, mutating=True), methods=["POST"]),
        Route(
            "/api/owner/logs/company",
            owner_route(o_logs_company, mutating=True),
            methods=["POST"],
        ),
        Route(
            "/api/owner/logs/user",
            owner_route(o_logs_user, mutating=True),
            methods=["POST"],
        ),
        Route("/api/owner/local-models", owner_route(o_local_models)),
        Route(
            "/api/owner/local-models/company",
            owner_route(o_local_models_company, mutating=True),
            methods=["POST"],
        ),
        Route(
            "/api/owner/local-models/user",
            owner_route(o_local_models_user, mutating=True),
            methods=["POST"],
        ),
        Route("/api/owner/setup", owner_route(o_setup)),
        *learning_routes.make_routes(
            learning=learning, app_route=app_route, body=body, ip_of=ip_of
        ),
        *coaching_routes.make_routes(
            coaching=coaching,
            learning=learning,
            prompts=seed.prompts,
            app_route=app_route,
            body=body,
            ip_of=ip_of,
            origin=config.public_origin or "http://localhost:8788",
            mailer=platform_mailer.resolve,
        ),
        *verticals_routes.make_routes(
            verticals=verticals, app_route=app_route, body=body, ip_of=ip_of
        ),
        *intelligence_routes.make_routes(
            intel=intel,
            app_route=app_route,
            body=body,
            ip_of=ip_of,
            signal_limit=lambda key: intel_limit.hit(key),
        ),
        *memory_routes.make_routes(
            memory=memory,
            app_route=app_route,
            body=body,
            ip_of=ip_of,
            merge_runner=config.merge_runner or default_merge_runner,
            clock=config.clock,
        ),
        *card_tone_routes(
            tone_store=card_tone,
            cloud_store=store,
            app_route=app_route,
            owner_route=owner_route,
            body=body,
            ip_of=ip_of,
        ),
        *owner_memory.make_routes(memory=memory, owner_route=owner_route),
        *coach_routes.make_routes(
            coach=coach,
            app_route=app_route,
            body=body,
            ip_of=ip_of,
            llm_factory=_coach_llm_factory,
            tts_factory=_coach_tts_factory,
            prompts=seed.prompts,
            fetch_meetings=_coach_fetch_meetings,
            send_email=_coach_send_email,
            llm_limit=coach_llm_limit.hit,
        ),
        *owner_coach.make_owner_coach_routes(
            store=store,
            coach=coach,
            owner_route=owner_route,
            body=body,
            ip_of=ip_of,
        ),
        *zoho_routes.make_routes(
            store=store,
            app_route=app_route,
            owner_route=owner_route,
            handle=handle,
            body=body,
            ip_of=ip_of,
            origin_of=public_origin_of,
            transport=config.zoho_transport,
            log=config.log,
            secure_cookies=config.secure_cookies,
            read_limit=lambda key: zoho_limit.hit(key),
            expose=zoho_exposed,
        ),
        *email_routes.make_routes(
            store=store,
            app_route=app_route,
            owner_route=owner_route,
            body=body,
            ip_of=ip_of,
            send_limit=lambda key: send_limit.hit(key),
            log=config.log,
            **({"sender": config.smtp_sender} if config.smtp_sender else {}),
        ),
        *gallabox_routes.make_routes(
            store=store,
            app_route=app_route,
            body=body,
            ip_of=ip_of,
            transport=config.gallabox_transport,
            send_limit=lambda key: send_limit.hit(key),
            log=config.log,
            owner_route=owner_route,
            origin_of=hook_origin,
        ),
        *owner_routes.make_routes(
            store=store,
            seed=seed,
            owner_route=owner_route,
            app_route=app_route,
            handle=handle,
            body=body,
            ip_of=ip_of,
            ip_key=ip_key,
            tester=tester,
            minter=minter,
            report_limit=lambda key: failure_report_limit.hit(key),
            signup_limit=lambda key: hook_limit.hit(key),
            bad_secret_limit=lambda key: hook_secret_limit.blocked(key),
            bad_secret_record=lambda key: hook_secret_limit.record(key),
            send_invite=send_invite,
            mailbox_ready=mailbox_ready,
            log=config.log,
            zoho_call=bootstrap_zoho_call,
        ),
        *gallabox_webhook.make_routes(
            store=store,
            app_route=app_route,
            handle=handle,
            ip_of=ip_of,
            bad_secret_limit=lambda key: hook_secret_limit.blocked(key),
            bad_secret_record=lambda key: hook_secret_limit.record(key),
            log=config.log,
        ),
        *zoho_webhooks.make_routes(
            watch=zoho_watch,
            app_route=app_route,
            handle=handle,
            origin_of=hook_origin,
            clock=config.clock,
            ip_of=ip_of,
            bad_token_limit=lambda key: hook_secret_limit.blocked(key),
            bad_token_record=lambda key: hook_secret_limit.record(key),
            channel_limit=lambda key: zoho_notify_limit.hit(key),
        ),
        *followup_routes.make_routes(
            store=store,
            plans=scheduler.plans,
            app_route=app_route,
            body=body,
            ip_of=ip_of,
            clock=config.clock,
            attachment_ids=lambda company: email_attachments.ids(store, company),
        ),
        Route("/assets/fonts/{file}", font_file),
        Route("/owner", owner_page),
        Route("/owner/{file}", owner_page),
        Route("/{path:path}", static),
    ]

    @contextlib.asynccontextmanager
    async def lifespan(_app: Starlette) -> AsyncIterator[None]:
        nonlocal lifespan_client
        http_client = make_http_client()
        lifespan_client = http_client
        web.state.http_client = http_client
        out.http_client = http_client
        stop = asyncio.Event()
        task = asyncio.create_task(scheduler.run(stop)) if config.run_scheduler else None
        try:
            yield
        finally:
            lifespan_client = None
            stop.set()
            if task is not None:
                await task
            await asyncio.gather(*outbox_inflight, return_exceptions=True)
            await http_client.aclose()

    allowed = {o.rstrip("/") for o in config.allowed_origins}
    if config.public_origin:
        allowed.add(config.public_origin.rstrip("/"))
    else:
        allowed.update(LOCAL_ORIGINS)
    web = Starlette(routes=routes, lifespan=lifespan)
    web.state.outbox = outbox
    web.state.scheduler = scheduler
    web.state.http_client = None
    out = Headers(web, frozenset(allowed), http_scope=http_request_scope)
    out.scheduler = scheduler
    out.outbox = outbox
    out.http_client = None
    return out


class Headers:
    """Security headers everywhere; CORS (and preflight) on the app API only."""

    scheduler: Scheduler | None = None  # T-081: the server's one runner (tests call tick)
    outbox: CloudOutbox | None = None  # REL-01: the persistent mail and call-log outbox
    http_client: httpx2.AsyncClient | None = None  # PERF-04: pooled outbound client

    def __init__(
        self,
        app: ASGIApp,
        allowed_origins: frozenset[str] = frozenset(),
        *,
        http_scope: Callable[[], contextlib.AbstractAsyncContextManager[None]] | None = None,
    ) -> None:
        self.app = app
        self.allowed_origins = allowed_origins
        self.http_scope = http_scope

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path: str = scope["path"]
        cors = path.startswith("/api/v1/")
        origin = ""
        for name, value in scope["headers"]:
            if name == b"origin":
                origin = value.decode("latin-1").rstrip("/")
        allowed = origin in self.allowed_origins
        cors_headers = {"Vary": "Origin"}
        if allowed:
            cors_headers.update(
                {
                    **CORS_HEADERS,
                    "Access-Control-Allow-Origin": origin,
                    "Access-Control-Allow-Credentials": "true",
                }
            )
        if cors and scope["method"] == "OPTIONS":
            if origin and not allowed:
                response = Response(status_code=403, headers=dict(COMMON_HEADERS))
            else:
                response = Response(status_code=204, headers=cors_headers)
            await response(scope, receive, send)
            return
        extra = dict(COMMON_HEADERS)
        if cors:
            extra.update(cors_headers)
        encoded = [(k.lower().encode(), v.encode()) for k, v in extra.items()]

        async def send_with(message: Any) -> None:
            if message["type"] == "http.response.start":
                present = {name.lower() for name, _ in message.get("headers", [])}
                message["headers"] = [
                    *message.get("headers", []),
                    *[(k, v) for k, v in encoded if k not in present],
                ]
            await send(message)

        if self.http_scope is not None:
            async with self.http_scope():
                await self.app(scope, receive, send_with)
        else:
            await self.app(scope, receive, send_with)
