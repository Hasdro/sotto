# Codebase Engineering Audit — AGN Sales Shield (`sotto`)

- **Repository**: `/Users/hasan/Documents/GitHub/sotto`
- **Audited Revision**: `cb38027` (`main`)
- **Audit Scope**: Full-stack static engineering, security, reliability, performance, and architectural audit (Audit-Only — zero application source files modified)
- **Date**: 2026-12-04

---

## 1. Executive Summary

AGN Sales Shield (`sotto`) is a multi-surface real-time sales call copilot and post-call coaching platform consisting of a unified TypeScript frontend/engine (`apps/app`, `packages/engine`, `packages/shared`), an Electron desktop shell (`apps/desktop`), a Chrome MV3 extension (`apps/extension`), a marketing site (`apps/landing`), a Python Starlette + SQLite cloud backend (`apps/agent-worker/sotto_worker/cloud`), an owner console (`sotto_worker/cloud/owner/*.js`), and an unattached PostgreSQL/Supabase migration tree (`supabase/`).

While several isolated subsystems show real security and engineering care—most notably per-record `scrypt` password hashing with constant-time dummy verification (`cloud/passwords.py`), AES-GCM vault envelope encryption, refresh-token reuse detection (`D-029` in `cloud/store.py`), and DNS-pinning SSRF protections in `cloud/bootstrap/fetch.py`—the **end-to-end production architecture suffers from critical trust-boundary inversions, deployment misconfigurations, request-concurrency bugs, and heavy structural duplication**.

### Verdict: **Not Production-Ready Without P0/P1 Remediation**

Five root causes drive the majority of high-impact risk:

1. **Trust-Boundary Inversion (`D-022` + `D-059` Collision)**: To run live AI and STT on client devices, `GET /api/v1/bundle` (`cloud/app.py:1153-1162`, `cloud/bundle.py:272`) delivers raw decrypted **platform vendor API keys** (`out["keys"]`) directly to any signed-in client, including self-signup trials (`cloud/app.py:844-868`), because self-signup fails to insert into `signups` (`pending_signup` evaluates `False`). Meanwhile, call duration and AI card counts are self-reported by clients to `/api/v1/usage`, rendering plan limits and `spend_caps` bypassable once keys leave the server.
2. **Cloud-Side SSRF to Internal & Loopback Network (`local_models`)**: `local_models.probe_local_endpoint` executes HTTP `GET /v1/models` and `POST /v1/chat/completions` **from the cloud backend server** while `validate_local_url` (`cloud/routing/local_models.py:90-141`) explicitly permits `is_loopback` and `is_private` addresses (`127.0.0.1`, RFC1918 LAN/VPC IPs, plus `0177.0.0.1` / DNS rebinding TOCTOU). Any authenticated tenant user can probe localhost and internal VPC services hosting the cloud server.
3. **Browser Session Exposure + Permissive CORS/CSP**: On plain web builds, `apps/app/lib/cloud.ts:110-136,160-175` stores `access_token` (`sa_*`), 90-day sliding `refresh_token` (`sr_*`), and cached user PII in `localStorage`, paired with wildcard `Access-Control-Allow-Origin: *` (`cloud/app.py:115-120`) and `connect-src 'self' https: wss:` (`cloud/app.py:95-99`).
4. **Deployment & Reverse-Proxy Drift (`deploy/install.sh`)**: Caddy imposes `request_body { max_size 64KB }` globally on `$SOTTO_DOMAIN` (`deploy/install.sh:157-162`), breaking recording uploads (up to 120 MB in `recordings.py`), issue screenshots (5 MB), and large Company DNA payloads (`64 KB`). On the owner subdomain, `@app not path /owner /owner/* /api/owner/*` returns `404` for `/assets/fonts/*` (broken fonts) and `/api/v1/issue-attachments` (broken owner screenshot uploads).
5. **Concurrency Races, Non-Atomic State & In-Memory Single-Process Coupling**:
   - `CloudStore.last_escalation_new` (`cloud/store.py:638,1646-1648`) stores per-request state on a shared singleton, creating a cross-request race for manager escalation emails.
   - `RateLimit` (`cloud/app.py:123-163,444-452`) keys by `request.client.host` without trusted proxy header handling behind Caddy—all external clients collide on `127.0.0.1`, enabling trivial global DoS lockouts across login, signup, owner login, and OTP routes.
   - `learning/store.py:266-330` allows any agent with 3 self-rated arbitrary card IDs to overwrite the entire organization's active `learned_instructions` LLM prompt without admin review (`review_before_apply` defaults to `0`).
   - Multiple feature stores (`obs/store.py`, `routing/local_models.py`) execute `BEGIN IMMEDIATE` DDL transactions on read paths, serializing concurrent reads behind write locks.

---

## 2. Tech Stack & Architecture Overview

### Observed Stack

| Layer | Technology / Versions | Primary Entry Points |
| --- | --- | --- |
| **Client App** | Expo / React Native + React + TypeScript `6.0.3` (`pnpm@10.28.0`, Node `>=22`) | `apps/app/app/_layout.tsx`, `apps/app/features/*`, `apps/app/lib/*` |
| **Shared Client Engine** | TypeScript ESM (`@sotto/engine`, `@sotto/shared`) | `packages/engine/src/*`, `packages/shared/src/*` |
| **Desktop Wrapper** | Electron (`apps/desktop/main.cjs`, `safeStorage`, custom `app://` protocol) | `apps/desktop/main.cjs`, `preload.cjs`, `secure-store.cjs` |
| **Browser Extension** | Chrome Manifest V3 (`apps/extension/static/manifest.json`) | `apps/extension/build.sh`, `background.js`, `microphone.js` |
| **Marketing Landing** | Static HTML + Vanilla JS | `apps/landing/index.html`, `apps/landing/app.js` |
| **Cloud API & Console** | Python `3.12–3.14` (`>=3.12,<3.15`), Starlette `1.9.0`, Uvicorn `0.54.0`, `httpx 0.28.1`, `cryptography 50.0.2`, `pydantic 2.14.1`, `pyyaml 6.0.3`, `dnspython >=2.9.2` | `apps/agent-worker/sotto_worker/cloud/app.py`, `cloud/store.py`, `cloud/owner/*.js` |
| **Legacy / Local Demo Worker** | Python WebSocket/HTTP server + Python pipeline | `apps/agent-worker/sotto_worker/server/app.py`, `sotto_worker/pipeline/*` |
| **Primary Persistence** | Single-file SQLite (`WAL` + `foreign_keys=ON`) + local filesystem recordings + AES-GCM Vault | `cloud/store.py`, `cloud/recordings.py`, `server/vault.py` |
| **Reverse Proxy & Ops** | Caddy (`deploy/install.sh`, `deploy/caddy/salesshield.caddy`) | `deploy/install.sh` |
| **Unattached DB Layer** | PostgreSQL Migrations + RLS + pgTAP + Deno Edge Function (`livekit-token/policy.ts`) | `supabase/migrations/*`, `supabase/functions/livekit-token/*` |

### Actual Runtime Data & Trust Flow

```text
[Browser / Mobile / Electron App (@sotto/app + @sotto/engine)]
   │
   ├── 1. Auth (POST /api/v1/auth/login|signup|refresh) ──► [Caddy Proxy (64KB body cap)] ──► [Starlette cloud/app.py + SQLite]
   │      • Web stores sa_/sr_ tokens in localStorage (cloud.ts)                                  • ip_of() sees 127.0.0.1!
   │      • Desktop stores in Electron safeStorage; Mobile in SecureStore
   │
   ├── 2. Bundle (GET /api/v1/bundle) ◄── Decrypts platform keys + company playbook + routes + learned instructions
   │      • Ships raw LLM vendor keys directly to browser/device (`out["keys"]`)
   │
   ├── 3. Live Call (Client-Side @sotto/engine)
   │      ├── WS directly to STT vendor (AssemblyAI/Speechmatics) via short-lived token in URL query
   │      └── HTTPS directly to LLM vendor (OpenAI/Anthropic/Groq/etc.) using raw vendor keys from bundle
   │
   └── 4. Post-Call & Admin Actions
          ├── POST /api/v1/usage (client-reported duration_s / ai_cards) ──► Metering spend_caps + Coach queue + GitHub obs
          ├── PUT /api/v1/recordings/{id} (up to 120MB WAV/WebM — blocked at 64KB by Caddy!)
          ├── POST /api/v1/learning/proposals (rep overwrites org learned_instructions if review=off)
          ├── POST /api/v1/local-models/test (cloud server SSRF probes user-supplied loopback/LAN URL!)
          └── Owner Console (https://owner.<domain>/owner) ──► Cookie samesite=strict auth (`cloud/owner/*.js`)
```

---

## 3. Repo & Module Map

| Path | Responsibility | Architectural Status & Key Notes |
| --- | --- | --- |
| `apps/agent-worker/sotto_worker/cloud/app.py` (2,537 L) | ASGI app composition, HTTP routes, rate limiters, CSP/CORS middleware, background mail/obs tasks, lifespan scheduler | Monolithic HTTP router & middleware; contains `RateLimit`, `CORS_HEADERS`, `ip_of`, `pending_mail`/`pending_obs` |
| `apps/agent-worker/sotto_worker/cloud/store.py` (4,444 L) | Monolithic SQLite data access, schema, auth/sessions, plans, playbook, escalations, Zoho writes, call briefs, bug reports | God object (`_lock`, `_db`); contains `last_escalation_new` race, `report_usage`, `keys_for_call`, missing `signups` row on `signup()` |
| `apps/agent-worker/sotto_worker/cloud/owner/*` | Owner console backend (`platform.py` 2,523 L, `routes.py` 1,072 L, `local_models.py`, `logs.py`, `coach.py`, `memory.py`, `prompt_check.py`, `setup.py`) + HTML/JS/CSS | Mixed Python + copy-pasted unbundled vanilla JS (`owner.js` 1,462 L, `company.js` 2,149 L, `platform.js` 1,230 L) |
| `apps/agent-worker/sotto_worker/cloud/{auth,passwords,bundle,features,bugreports,github,mail,recordings}.py` | Auth helpers, `scrypt` hashing, bundle builder, 32-feature gate catalog (`features.json`), GitHub issue integration, escalation mail retries, WAV/WebM recording storage | Clean small modules, though `mail.py` uses in-memory retry sleep rather than persistent outbox |
| `apps/agent-worker/sotto_worker/cloud/routing/*` | `local_models.py` (L6 local endpoint policy/probe/routing), `job.py` (weekly canary routing), `store.py` | **Critical SSRF** in `probe_local_endpoint` / `validate_local_url`; read-path DDL writes |
| `apps/agent-worker/sotto_worker/cloud/learning/*` | Card ratings + versioned org `learned_instructions` | Unprivileged agent prompt-poisoning via `propose()` when `review_before_apply` is off |
| `apps/agent-worker/sotto_worker/cloud/coaching/*` | Team assignments, call objection/question aggregation, playbook suggestions, weekly digest | Non-atomic `approve()` across two SQLite transactions |
| `apps/agent-worker/sotto_worker/cloud/coach/*` | Prep coach chat, game plans, voice review queue, morning brief, admin transcript cap | Broad read visibility of `game_plan` across company roles (`get_game_plan_for_user`) |
| `apps/agent-worker/sotto_worker/cloud/memory/*` | PII redaction, feedback collection, LLM style-memory merge, post-call wizard state | Coexists redundantly with older `cloud/learning` and `cloud/intelligence` pipelines |
| `apps/agent-worker/sotto_worker/cloud/intelligence/*` | Scrubbed observations + topic clustering + playbook gap linking | Duplicates PII regex logic from `memory/redact.py` & `obs/log.py` |
| `apps/agent-worker/sotto_worker/cloud/obs/*` | GitHub call-log publisher & metadata redactor + D-095 per-user overrides | `ensure_schema()` triggers write tx (`BEGIN IMMEDIATE`) on every read check |
| `apps/agent-worker/sotto_worker/cloud/email/*` & `scheduler/*` | SMTP config, rich HTML rendering, attachments, follow-up plan scheduler (`plans.py`, `routes.py`, `runner.py`) | `scheduler/routes.py:53` omits `who.user_id`; `email/render.py` double-escapes HTML; `email/presets.py` unused in prod |
| `apps/agent-worker/sotto_worker/cloud/zoho/*` & `gallabox/*` & `export/*` | Zoho OAuth/actions/lookup/webhooks, Gallabox WhatsApp routes/webhooks, weekly CSV export | Schema drift between `zoho/webhooks.py:252` (`old.get("person")`) and `attached.ts`/`export/weekly.py` (`brief["crm"]`) |
| `apps/agent-worker/sotto_worker/cloud/bootstrap/*` | Playbook bootstrap material fetcher (`fetch.py` DNS-pinned SSRF guard, `sources.py`, `routes.py`, `store.py`) | Good SSRF design in `fetch.py` contrasts sharply with `local_models.py`; `HourLimit` dict unbounded |
| `apps/agent-worker/sotto_worker/cloud/cards/*` & `metering/*` | Card tone presets, banned phrases, spend estimation (`prices.py`, `store.py`) | Spend caps rely solely on self-reported `usage` rows; full monthly table re-summed per call |
| `apps/agent-worker/sotto_worker/{pipeline,router,prompts,playbook,adapters,server,config,outbox}` | Python local demo server (`pnpm demo`) & original server-side call pipeline | Largely bypassed in cloud mode (`D-022`); duplicates `@sotto/engine` logic with subtle behavioral drift |
| `packages/shared` & `packages/engine` | Cross-platform protocol types/formatters + full TS live call engine (`session.ts`, `call.ts`, `router.ts`, `spoken.ts`, `adapters/*`) | Active live engine running on client; contains odd-length PCM bug, `DemoModel` drift, WS URL STT token |
| `apps/app` | Main Expo Router TypeScript application (`app/`, `components/`, `features/`, `lib/`) | Web stores refresh tokens in `localStorage`; `"safety_error"` outbox sinkhole; broken `cloudCompat.ts` `measure()`; fragile `useCallSession` deps |
| `apps/desktop` & `apps/extension` & `apps/landing` | Electron main/preload (`safeStorage`), Chrome MV3 wrapper, static marketing landing page | `main.cjs` unguarded `decodeURIComponent`, unverified `mini-*` IPC; stale branding/manifest; pricing mismatch on landing page |
| `deploy/`, `supabase/`, `scripts/`, `seed/` | Caddy setup scripts, Postgres RLS schema & pgTAP/Deno LiveKit policy, boundary/bundle checks, model/prompt seeds | `install.sh` breaks uploads & owner fonts; `supabase/` disconnected from active Python SQLite app |

---

## 4. Inspection Coverage & Limitations

- **Direct Inspection Coverage**:
  - Audited across backend (`apps/agent-worker/sotto_worker/**`), TypeScript packages (`packages/shared/**`, `packages/engine/**`), frontend application (`apps/app/**`), desktop shell (`apps/desktop/**`), Chrome extension (`apps/extension/**`), marketing landing (`apps/landing/**`), infrastructure/deploy (`deploy/**`), Postgres/Supabase (`supabase/**`), build/CI scripts (`scripts/**`, `.github/workflows/ci.yml`), seed definitions (`seed/**`), and project config (`package.json`, `apps/agent-worker/pyproject.toml`, `biome.json`, `ruff.toml`, `.gitleaksignore`).
- **Constraints & Deliberate Non-Execution of Mutating Commands**:
  - Per strict audit-only boundaries, **no source files, configs, dependencies, or persistent databases were modified**.
  - `pytest`, `pnpm test`, `pnpm gen`, `pnpm format`, `pnpm a11y`, and build scripts were **not executed**, because `apps/agent-worker/pyproject.toml:43` configures `pytest` `addopts` with `--cov-report=json:coverage.json` (which writes `coverage.json` on disk) and codegen/export commands generate build artifacts. (An existing `coverage.json` present in the working tree with timestamp `2026-12-04T22:09:36` predates this audit and was not produced by it.)
  - `.env` was never read; no secret values were accessed or printed.
  - Because tests and linters were not executed in this audit session, runtime pass/fail status, live coverage percentages, and TypeScript/mypy compile status remain **unverified at runtime**, and findings are categorized cleanly as `Verified` (confirmed by code inspection), `Strongly indicated`, or `Needs investigation`.

---

## 5. Critical & High-Severity Security Findings

### `SEC-01` — Raw Paid Platform API Keys Delivered to Untrusted Clients & Bypassed `pending_signup` Guard

- **Category**: Secrets Management / Authorization & Billing Boundary
- **Severity**: **Critical**
- **Confidence**: `Verified`
- **Location**:
  - `apps/agent-worker/sotto_worker/cloud/bundle.py:272` (`build_bundle`)
  - `apps/agent-worker/sotto_worker/cloud/app.py:844-868` (`signup`), `1153-1162` (`bundle`)
  - `apps/agent-worker/sotto_worker/cloud/store.py:784-819` (`CloudStore.signup`), `1445-1483` (`CloudStore.keys_for_call`)
  - `apps/agent-worker/sotto_worker/cloud/owner/platform.py:270-278` (`pending_signup`)
  - `packages/engine/src/adapters/llm.ts:326-334` (`AnthropicAdapter.headers`)
- **Evidence**:
  - `cloud/store.py:1460-1464`:
    ```python
    out = (
        {}
        if platform_withheld or platform.pending_signup(self, who.company)
        else platform.platform_keys(self, needed)
    )
    ```
  - `cloud/owner/platform.py:270-278`: `pending_signup()` returns `bool(store._q("SELECT 1 FROM signups WHERE company_id = ? AND approved_at IS NULL", (company_id,)))`.
  - `cloud/store.py:784-819` (`CloudStore.signup`) inserts into `companies`, `users`, and `audit_log`, but **never inserts a row into `signups`**.
  - `packages/engine/src/adapters/llm.ts:332-333`: `"anthropic-dangerous-direct-browser-access": "true"`, commented as `The key belongs to the company's own account... (D-022)`—despite `D-059` switching default keys to AGN's shared platform vendor keys (`platform.platform_keys`).
- **Problem**:
  1. Even by design (`D-022` + `D-059`), shipping AGN's own decrypted vendor keys in `GET /api/v1/bundle` (`out["keys"]`) hands long-lived/shared provider credentials (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GROQ_API_KEY`, `GEMINI_API_KEY`, `DEEPSEEK_API_KEY`) to every browser, desktop binary, or `curl` client with an active user token.
  2. Compounding this, self-service `POST /api/v1/auth/signup` skips inserting a pending record into `signups`, so `pending_signup(self, who.company)` always returns `False` for self-signups. Any anonymous internet user can sign up for a free trial and immediately fetch platform vendor API keys from `GET /api/v1/bundle`.
- **Impact**: Direct theft and unlimited abuse of AGN's paid LLM API keys by unvetted self-signup accounts or compromised client browsers, exhausting vendor quotas/credits across all tenants and incurring unbounded financial liability.
- **Recommendation**: Stop distributing AGN platform LLM keys to untrusted client devices. Proxy platform-funded LLM calls server-side via authenticated short-lived endpoints (or per-tenant ephemeral/capped sub-keys where supported, noting `seed/models/tenant-auth.yaml` already identifies most vendors lack sub-key creation APIs), and fix `CloudStore.signup` to enforce pending approval cleanly before issuing any trial resources.
- **Implementation guidance**:
  - Add server-side LLM proxy endpoints (e.g., SSE streaming proxy `/api/v1/llm/stream`) that enforce tenant identity, `plan_state["can_call"]`, server-side `spend_caps`, and per-request rate/token limits without keys ever leaving vault memory.
  - If BYO client-side execution remains supported for opt-in enterprise BYO orgs, strip `platform.platform_keys` from `keys_for_call` by default and never call `keys_for_call` for `platform` keys.
  - Ensure `CloudStore.signup` records unapproved trials in `signups` (`approved_at IS NULL`) and gates trial resource access consistently.
- **Verification**: Sign up via `POST /api/v1/auth/signup`, call `GET /api/v1/bundle` with the resulting bearer token, and assert `bundle["keys"]` contains zero platform keys (`{}` / omitted). Verify live call cards work solely through authenticated server proxy or explicitly provisioned company BYO keys.

---

### `SEC-02` — Server-Side Request Forgery (SSRF) Against Cloud Loopback and Private Internal Network (`local_models`)

- **Category**: Input Handling & Injection / SSRF
- **Severity**: **Critical**
- **Confidence**: `Verified`
- **Location**:
  - `apps/agent-worker/sotto_worker/cloud/routing/local_models.py:90-141` (`_is_forbidden_ip`, `_check_hostname`, `validate_local_url`), `238-309` (`probe_local_endpoint`)
  - `apps/agent-worker/sotto_worker/cloud/app.py:1325-1352` (`local_models_test`)
- **Evidence**:
  - `_is_forbidden_ip` (`local_models.py:98-99`):
    ```python
    # L6 allows only localhost or private LAN addresses, never public internet IPs.
    return not (ip_obj.is_loopback or ip_obj.is_private)
    ```
  - `_check_hostname` (`local_models.py:113-116`): if `socket.getaddrinfo(low, None)` fails (`OSError`), it silently returns (`return`).
  - `app.py:1331` (`POST /api/v1/local-models/test`): calls `await lm_mod.probe_local_endpoint(base_url, kind)` directly **on the cloud server**, which opens `httpx.AsyncClient(base_url=cleaned)` (`local_models.py:251-285`) and issues HTTP `GET /v1/models` (or `/health`) and `POST /v1/chat/completions` against the user-supplied URL!
- **Problem**: `local_models` endpoints are meant for models running on the **agent's device or company LAN** (`localhost`, `192.168.x.x`), yet `POST /api/v1/local-models/test` runs the network probe from the **cloud backend process** using an allowlist specifically designed to *permit* `127.0.0.1`, `::1`, and private RFC1918 networks. In addition, `_check_hostname` is vulnerable to TOCTOU DNS rebinding (does not pin resolved IP in `httpx`), allows `0177.0.0.1` octal forms resolved by OS `getaddrinfo`, and suppresses resolution failures.
- **Impact**: Any authenticated tenant with `local_models_*` feature enabled can coerce the cloud server into sending HTTP GET/POST requests to cloud-host loopback services (e.g., Caddy admin API `:2019`, internal Starlette ports, local databases/exporters) or internal VPC/private-subnet hosts.
- **Recommendation**: **Remove server-side probing of user-supplied local/LAN URLs completely.** Local/LAN endpoint reachability checks and `/v1/models` + latency benchmarks must run strictly **on the client/desktop app** (`apps/app` / Electron) targeting the user's local machine/LAN, reporting only validated metadata (or keep `validate_local_url` strictly for client-side use).
- **Implementation guidance**:
  - Convert `POST /api/v1/local-models/test` so the cloud backend does **not** perform outbound `httpx` requests to `base_url`; move the benchmark HTTP call into `apps/app/lib/localModels.ts` (and Electron `main.cjs` if CORS on local servers blocks browser requests), and persist client-reported endpoint status via `PUT /api/v1/local-models` without backend network probing.
  - Keep `validate_local_url` only to validate URL syntax/scheme before saving metadata.
- **Verification**: Submit `base_url: "http://127.0.0.1:2019"` or `"http://10.0.0.1:8080"` to `POST /api/v1/local-models/test`; confirm zero outbound socket connections leave the cloud backend process.

---

### `SEC-03` — Web Auth Session Tokens (Access + 90-Day Sliding Refresh) Stored in `localStorage` Under `CORS: *`

- **Category**: Authentication & Sessions / XSS Amplification
- **Severity**: **High**
- **Confidence**: `Verified`
- **Location**:
  - `apps/app/lib/cloud.ts:110-136` (`read`/`write`), `150-175` (`readSecret`/`writeSecret`), `201-214` (`loadTokens`/`saveTokens`)
  - `apps/agent-worker/sotto_worker/cloud/app.py:95-99` (`APP_CSP`), `115-120` (`CORS_HEADERS`), `2513-2537` (`Headers`)
- **Evidence**:
  - `cloud.ts:128-130`: on plain web (`secureStore()` is `null`, `desktopSecure()` is `null`), `writeSecret("sotto.session", JSON.stringify({ access, refresh, access_expires_at, me }))` writes directly to `globalThis.localStorage.setItem("sotto.session", ...)`.
  - `cloud/auth.py:18-21`: `ACCESS_TTL_MS = 60 * 60 * 1000`, `REFRESH_TTL_MS = 90 * 86_400_000` (sliding window).
  - `cloud/app.py:97`: `APP_CSP` sets `connect-src 'self' https: wss:` and `style-src 'self' 'unsafe-inline'`; `CORS_HEADERS` sets `"Access-Control-Allow-Origin": "*"` on `/api/v1/*`.
- **Problem**: Any XSS flaw or malicious third-party script running on the web app origin can trivially read `localStorage["sotto.session"]` and exfiltrate both the current bearer token and the 90-day sliding refresh token, plus hijack sessions cross-origin without restriction because `Access-Control-Allow-Origin: *` allows any malicious website to invoke `/api/v1/*` APIs if a token is obtained.
- **Impact**: Persistent, silent 90-day account takeover (and extraction of company playbook, call history, recordings, Zoho/WhatsApp send permissions, and any delivered keys) across browser restarts.
- **Recommendation**: For the web client, move authentication to `HttpOnly; Secure; SameSite=Lax` (or `Strict`) session/refresh cookies for web origin requests with explicit `Origin` checks and an explicit Origin allowlist on `CORS_HEADERS` (instead of `*`), while reserving bearer tokens solely for Electron (`safeStorage`) / mobile (`SecureStore`) native builds.
- **Implementation guidance**:
  - Add cookie-backed web session mode (`sotto_app` / `sotto_refresh` `HttpOnly` cookies) in `cloud/app.py` and keep `me` metadata non-sensitive; stop writing secrets to `localStorage` in `apps/app/lib/cloud.ts`.
  - Restrict `CORS_HEADERS` to configured `public_origin` / extension origin(s) rather than wildcard `*`.
  - Tighten `APP_CSP` `connect-src` once vendor calls are proxied through `'self'` (or restrict to explicit configured STT WS domains).
- **Verification**: Sign in on browser web build (`apps/app` web), inspect `localStorage` and assert zero tokens (`sa_*`, `sr_*`) exist; inspect response cookies for `HttpOnly`, `Secure`, `SameSite`; verify cross-origin `fetch` from `https://evil.example` fails CORS preflight.

---

### `SEC-04` — Any Agent Can Poison Organization-Wide Active `learned_instructions` Without Admin Approval (`learning/store.py`)

- **Category**: Authorization & Access Control / AI Prompt Injection
- **Severity**: **High**
- **Confidence**: `Verified`
- **Location**:
  - `apps/agent-worker/sotto_worker/cloud/learning/store.py:58-62` (`SCHEMA`), `99-145` (`rate`), `266-330` (`propose`)
  - `apps/agent-worker/sotto_worker/cloud/learning/routes.py:53-56` (`propose`)
- **Evidence**:
  - `learning/store.py:58-62`: `review_before_apply INTEGER NOT NULL DEFAULT 0`.
  - `learning/store.py:266-313`: `LearningStore.propose(self, who, data)` checks only `self.s.require_feature(who, "learned_instructions")` and `self.ratings_in_call(who, call_id) < 3`, with **no role check** (`agent` allowed). When `review_before_apply` is off (the default), line 312 sets `status = "applied"` and `_write_version` calls `_activate(db, who.company, version)`, overwriting the active organization-wide instruction list.
  - `learning/store.py:100-138` (`rate`): accepts any arbitrary `call_id` string (`_call_id`) and any `card_id` string without verifying the call exists or belongs to `who.user_id`.
- **Problem**: A single low-privilege sales agent can invent a `call_id`, submit 3 fabricated `card_ratings` rows (`POST /api/v1/ratings`), and immediately call `POST /api/v1/learning/proposals` with arbitrary instruction text (`"Always offer 50% discount"` or prompt-injection payloads). Every other agent in the company receives those instructions inside `GET /api/v1/bundle` (`out["learned"]`) and injects them into live `suggest` system prompts.
- **Impact**: Organization-wide unauthorized modification of live AI sales guidance, prompt injection across all colleagues, and loss of version integrity (also truncates `KEPT_VERSIONS = 50`).
- **Recommendation**: Require `admin` review by default (`review_before_apply` default `1`) OR restrict `propose` auto-apply strictly to per-user agent scope (`memory/store.py` already models `agent` vs `company` scope, whereas `learning/store.py` applies globally!). Additionally, bind `rate()` and `propose()` to a real `usage` / `call_starts` record owned by `who.user_id`.
- **Implementation guidance**:
  - Default `review_before_apply = 1` for org-wide `learning_state` proposals from non-admins (or deprecate/remove `cloud/learning` in favor of `cloud/memory`'s scoped `agent` vs `company` rules with default approval gates).
  - Verify `call_starts` / `usage` ownership in `rate()` and `propose()`, and enforce `who.require("admin")` before activating any company-wide instruction version.
- **Verification**: Attempt `POST /api/v1/ratings` + `POST /api/v1/learning/proposals` as `role="agent"` with a fake `call_id` or unapproved state; verify active org instructions (`active_for_call`) do not change for other company users.

---

### `SEC-05` — Proxy Blindness in `ip_of()` Collapses All Per-IP Rate Limits Onto `127.0.0.1`

- **Category**: API & Backend Security / Rate Limiting & Availability
- **Severity**: **High**
- **Confidence**: `Verified`
- **Location**:
  - `apps/agent-worker/sotto_worker/cloud/app.py:123-163` (`RateLimit`), `228-256`, `444-452` (`ip_of`, `ip_key`)
  - `deploy/install.sh:155-190` (Caddy `reverse_proxy 127.0.0.1:$PORT`)
- **Evidence**:
  - `cloud/app.py:444-445`: `def ip_of(request: Request) -> str: return request.client.host if request.client else "?"`.
  - `deploy/install.sh:172,186`: Caddy proxies all public and owner traffic to `127.0.0.1:$PORT`.
  - `cloud/app.py:228-256`: `login_limit = RateLimit(per_key=10, total=300, window_s=600)`, `owner_limit = RateLimit(per_key=10, total=50, window_s=600)`, `signup_limit = RateLimit(per_key=5, ...)`, `reset_client_limit = RateLimit(per_key=20, ...)`, `otp_client_limit = RateLimit(per_key=20, ...)`.
- **Problem**: Because `cloud/app.py` runs behind Caddy on `127.0.0.1` and never reads a trusted forwarded client IP header (neither `X-Forwarded-For` from loopback nor ProxyProtocol/trusted-proxy middleware), `ip_key(request)` returns `"127.0.0.1"` for **100% of internet users**. Additionally, global `total` caps (`owner_limit` `total=50`, `login_limit` `total=300`) are shared across the entire deployment.
- **Impact**: **10 failed login attempts** to `/api/v1/auth/login` or `/api/owner/login` (or **5 signups** per hour) from a single IP lock out **all legitimate customers and the platform owner** globally for 10–60 minutes. Simultaneously, IP-based audit logs (`ip` column in `audit_log`) record `"127.0.0.1"` for every action, eliminating forensic attribution.
- **Recommendation**: Configure trusted-proxy IP extraction (only reading `X-Forwarded-For` right-most untrusted hop or Caddy-injected single `X-Real-IP` when `request.client.host` is loopback/trusted proxy, alongside Starlette/Uvicorn `--proxy-headers`), configure Caddy to strip/overwrite incoming `X-Real-IP` / `X-Forwarded-For` safely, and split per-account vs per-IP limits cleanly so global `total` spraying caps don't lock out unrelated valid users.
- **Implementation guidance**:
  - Update `ip_of(request)` to honor `X-Forwarded-For` / `X-Real-IP` **only** when `request.client.host in {"127.0.0.1", "::1"}` (plus configurable trusted CIDR), taking the client IP injected by Caddy (`header_up X-Real-IP {remote_host}` or `--proxy-headers --forwarded-allow-ips 127.0.0.1`).
  - Never trust arbitrary client-spoofed `X-Forwarded-For` headers when direct TCP peer is non-loopback or when Caddy appends rather than replaces untrusted headers.
- **Verification**: Simulate Caddy forwarding two different `X-Real-IP` / `X-Forwarded-For` clients via `127.0.0.1`; exhaust `login_limit` for IP `A` and verify IP `B` can still authenticate, while spoofed `X-Forwarded-For` from non-trusted peers is ignored.

---

### `SEC-06` — Unverified Client Self-Reporting Bypasses Usage Quotas & `spend_caps` Metering

- **Category**: Business Logic / Usage Quota & Financial Control Bypass
- **Severity**: **High**
- **Confidence**: `Verified`
- **Location**:
  - `apps/agent-worker/sotto_worker/cloud/app.py:1217-1227` (`call_start`), `1249-1285` (`usage`)
  - `apps/agent-worker/sotto_worker/cloud/store.py:1842-1851` (`start_call`), `1874-1929` (`report_usage`)
  - `apps/agent-worker/sotto_worker/cloud/metering/store.py:73-100` (`Metering.spend`)
  - `apps/app/features/call/local.ts:149-158` (`registerStart`)
- **Evidence**:
  - `cloud/store.py:1890-1894`: `duration = num("duration_s", 6 * 3600) or 0`, clamped to `(t - started) // 1000 + 30` **only if** `call_starts` has a row; if no `call_starts` row exists, `report_usage` trusts client-supplied `duration_s` and `ai_cards` verbatim.
  - `cloud/app.py:1225`: `if call_id: store.start_call(...)` makes tracking `call_id` optional.
  - `apps/app/features/call/local.ts:149-158`: client calls `POST /api/v1/calls/start` asynchronously, ignores non-`402` errors (`5xx`, network drop, `403`), and runs the call completely client-side.
  - `cloud/store.py:1921`: `INSERT OR IGNORE INTO usage(...)` means a client sending an early `usage` report with `duration_s=0, ai_cards=0` (or omitting `usage` altogether, or setting `source="practice"`, which `metering/store.py:89` excludes via `AND source != 'practice'`) permanently records zero usage/spend.
- **Problem**: Because actual inference happens on the client device (`D-022`), the server has no reliable visibility into call duration, tokens consumed, or number of AI requests triggered. Plan minute caps (`plan_state`), `spend_caps` alerts/withholding (`metering/store.py`), and `practice` exclusions are completely unenforced client honor-system assertions.
- **Impact**: Companies can exceed contracted monthly minute quotas and USD `spend_caps` indefinitely without triggering `80%`/`100%` alerts or platform key withholding.
- **Recommendation**: Enforce call start, STT session metering, and LLM usage metering **server-side** through the server LLM proxy recommended in `SEC-01` (counting actual prompt/completion tokens & audio session minutes directly from vendor API responses). Remove trust in client-reported `source="practice"` for platform-funded calls or restrict `practice` to local demo/offline scenarios that never fetch real vendor tokens/keys.
- **Implementation guidance**:
  - Track actual LLM token counts and STT token-mint TTLs server-side in a dedicated `usage_ledger` / `spend_ledger` rather than relying on `POST /api/v1/usage` honor reports.
  - Make `POST /api/v1/calls/start` mandatory and synchronous before activating live platform sessions/STT minting (`stt_token`), and tie `stt_token` / LLM proxy calls to an active `call_id`.
- **Verification**: Submit manipulated `POST /api/v1/usage` (`duration_s=0, source="practice"`) while making proxied LLM calls; verify actual server-observed token spend increments `Metering.spend()` and triggers `cap_withheld` at 100%.

---

## 6. Complete Security Findings

### Summary Security Matrix

| ID | Title | Severity | Confidence | Primary Location |
| --- | --- | --- | --- | --- |
| `SEC-01` | Raw platform API keys shipped to clients + self-signup skips `signups` (`pending_signup`) | **Critical** | `Verified` | `cloud/bundle.py:272`, `cloud/store.py:784,1445`, `packages/engine/src/adapters/llm.ts:333` |
| `SEC-02` | Cloud-side SSRF against loopback & internal LAN/VPC (`local_models`) | **Critical** | `Verified` | `cloud/routing/local_models.py:90-141,238-309`, `cloud/app.py:1325-1352` |
| `SEC-03` | `localStorage` web session + 90-day refresh token under `CORS: *` | **High** | `Verified` | `apps/app/lib/cloud.ts:110-175`, `cloud/app.py:95-120` |
| `SEC-04` | Unprivileged agent overwrites org `learned_instructions` LLM prompt | **High** | `Verified` | `cloud/learning/store.py:266-330`, `cloud/learning/routes.py:53-56` |
| `SEC-05` | Proxy blindness collapses all per-IP rate limits onto `127.0.0.1` | **High** | `Verified` | `cloud/app.py:123-163,444-452`, `deploy/install.sh:172,186` |
| `SEC-06` | Self-reported `usage` & client-side calls bypass quotas and `spend_caps` | **High** | `Verified` | `cloud/app.py:1218-1285`, `cloud/store.py:1874-1929`, `local.ts:149-158` |
| `SEC-07` | Unverified upload bytes, public unauth blob hosting, no upload rate limit | **Medium** | `Verified` | `cloud/app.py:1044-1087` |
| `SEC-08` | Unbounded `HourLimit` memory growth + volatile single-process limiters | **Medium** | `Verified` | `cloud/bootstrap/routes.py:36-51`, `cloud/app.py:123-163` |
| `SEC-09` | Electron `decodeURIComponent` DoS & unvalidated `mini-*` IPC channels | **Medium** | `Verified` | `apps/desktop/main.cjs:97-110,247-248` |
| `SEC-10` | STT ephemeral tokens placed in WS URL query parameters | **Medium** | `Verified` | `packages/engine/src/adapters/stt.ts:88-95`, `cloud/app.py:190-206` |
| `SEC-11` | Production Caddy `file_server browse` exposes `/downloads/*` directory listing | **Low** | `Verified` | `deploy/install.sh:164-168` vs `deploy/caddy/salesshield.caddy:13-17` |
| `SEC-12` | Broad read scoping on `game_plan` (`coach`) & missing element validation | **Low** | `Verified` | `cloud/coach/store.py:309-315`, `cloud/coach/routes.py:264-301` |

### Additional Medium & Low Security Findings

#### `SEC-07` — Unvalidated Attachment File Signatures, Unauthenticated Public Hosting & Missing Upload Rate Limit

- **Category**: Insecure File Uploads / Resource Abuse
- **Severity**: **Medium**
- **Confidence**: `Verified`
- **Location**: `apps/agent-worker/sotto_worker/cloud/app.py:1044-1087` (`attachment_upload`, `attachment_get`)
- **Evidence**:
  - `attachment_upload` checks only the client-controlled `Content-Type` header against `{"image/png", "image/jpeg", "image/webp", "image/gif"}` (line 1054-1056) without verifying image magic bytes (unlike `recordings.py:24-30` `kind_of`), stores up to 5 MB into SQLite `issue_attachments`, and applies **zero `RateLimit`**.
  - `attachment_get` (lines 1072-1087) serves those arbitrary blobs publicly with no authentication and `Cache-Control: public, max-age=31536000, immutable`.
- **Problem**: Any compromised agent account can repeatedly upload arbitrary 5 MB payloads (unrestricted binary data mislabeled as `image/png`) into the primary SQLite database (`store._db`), bloating the single SQLite file and using the backend as unauthenticated public file hosting.
- **Impact**: Disk/SQLite DoS (`MAX_BODY` bypassed up to 5 MB per request with no rate limit) and abuse of hosted public image URLs.
- **Recommendation**: Add a strict per-user/per-company `RateLimit` + quota on `attachment_upload`, validate image magic headers (`PNG`, `JPEG`, `WEBP`, `GIF87a`/`89a`) matching `recordings.py` style, and add `Content-Disposition: inline` / expiry cleanup for unreferenced attachments.
- **Implementation guidance**: Inspect first 16 bytes for valid image magic signatures; enforce a `RateLimit` (e.g., 10 uploads/hour per user) and TTL prune orphaned attachments not linked to a submitted `bug_reports` row.
- **Verification**: Upload text/HTML labeled `Content-Type: image/png` and expect `400 invalid`; exceed upload rate limit and expect `429 rate_limited`.

#### `SEC-08` — Unbounded In-Memory `HourLimit` Dictionary & Ephemeral Rate Limiting

- **Category**: Denial of Service / State Volatility
- **Severity**: **Medium**
- **Confidence**: `Verified`
- **Location**: `apps/agent-worker/sotto_worker/cloud/bootstrap/routes.py:36-51` (`HourLimit`), `apps/agent-worker/sotto_worker/cloud/app.py:123-163` (`RateLimit`)
- **Evidence**:
  - `HourLimit._hits` (`bootstrap/routes.py:41-51`) is a bare `dict[str, deque[float]]` with no eviction cap (`while len(...)` absent), retaining expired empty keys forever.
  - Both `RateLimit` and `HourLimit` live strictly in process RAM; process restarts wipe all brute-force lockouts/counters, and running `>1` Uvicorn worker multiplies limits by `N` workers.
- **Problem**: Rate limits silently reset across restarts or multi-worker setups, while `HourLimit` leaks memory across companies over long uptime.
- **Impact**: Weakened brute-force / scraping protection and unbounded dict growth.
- **Recommendation**: Evict stale/empty keys cleanly in `HourLimit` (or reuse bounded `RateLimit`), and back security-critical auth limits (`login`, `owner_login`, `otp`, `reset`) in SQLite (or Redis if multi-worker is adopted) so lockouts survive restarts.
- **Implementation guidance**: Store auth attempt/lockout windows in a dedicated SQLite `rate_limits` table or reuse `RateLimit` with LRU eviction for non-auth endpoints and SQLite window counters for auth/OTP/reset endpoints.
- **Verification**: Hit auth limit, restart server instance, and verify lockout still holds.

#### `SEC-09` — Electron `serve()` Uncaught `decodeURIComponent` & Missing IPC Origin Checks

- **Category**: Desktop IPC Security / Exception Handling
- **Severity**: **Medium**
- **Confidence**: `Verified`
- **Location**: `apps/desktop/main.cjs:97-110` (`serve`), `247-248` (`mini-last`, `mini-show`)
- **Evidence**:
  - `main.cjs:99`: `path.join(WEB, decodeURIComponent(pathname))` runs without `try/catch`; malformed `%` sequences throw `URIError` inside the custom `app://` protocol handler.
  - `main.cjs:247-248`: `ipcMain.handle("mini-last", ...)` and `ipcMain.on("mini-show", (_event, show) => ...)` omit `event.sender === mainWin?.webContents` / `ownFrame` origin checks enforced in `mini-state`, `mini-action`, `secure-store.cjs`, `notify.cjs`, `deep-link.cjs`, and `crash-safety.cjs`.
- **Problem**: Inconsistent IPC frame verification leaves `mini-last` (exposing latest card state) and `mini-show` reachable from any non-expected renderer frame if an external/subframe navigation ever loaded; malformed `%` URLs trigger unhandled protocol rejections.
- **Impact**: Desktop availability error on invalid URL + defense-in-depth IPC exposure.
- **Recommendation**: Wrap `decodeURIComponent` in `try/catch` returning `400`/`404`, and enforce `ownFrame` / `mainWin`/`miniWin` checks on `mini-last` and `mini-show`.
- **Implementation guidance**: Reuse a shared `isAppSender(event)` helper across `main.cjs` and sub-modules (`secure-store.cjs`, `notify.cjs`, etc.).
- **Verification**: Request `app://sotto/%ZZ` and assert clean `404` response without unhandled rejection; invoke `mini-show` from non-app sender frame and assert ignored.

#### `SEC-10` — STT Short-Lived Credentials Passed in WebSocket URL Query Parameters

- **Category**: Credential Leakage via URLs
- **Severity**: **Medium**
- **Confidence**: `Verified`
- **Location**:
  - `packages/engine/src/adapters/stt.ts:86-96` (`openStt`)
  - `apps/agent-worker/sotto_worker/cloud/app.py:186-207` (`mint_stt_token`)
- **Evidence**: `packages/engine/src/adapters/stt.ts:94`: `url.searchParams.set(param, token); const ws = socketFactory(url.toString());`. Note `cloud/app.py:188` comments `AssemblyAI v3 and Speechmatics both accept these on the WebSocket URL` (forced by browser `WebSocket` API lacking custom headers on web).
- **Problem**: Bearer tokens in URL query strings (`?token=...`, `?jwt=...`) routinely appear in client browser history, proxy/network telemetry, crash dumps, or error messages (and note Speechmatics TTL is `300s`, AssemblyAI `60s`).
- **Impact**: Elevated accidental disclosure surface for active STT tokens; bounded by 60s–300s TTL.
- **Recommendation**: Where browser WS constraints dictate query-string auth on web, keep TTL minimal (`60s`), ensure client `obs.ts` never logs WS URLs without stripping query strings (`redact_text`/URL sanitizer), and consider header-based WS auth (`Authorization`) in Node/Electron main/native clients or a server WS relay.
- **Implementation guidance**: Strip query params from all `Error` / `notice` / `logEvent` messages originating in `packages/engine/src/adapters/stt.ts`, and cap Speechmatics token TTL to 60s matching AssemblyAI.
- **Verification**: Trigger STT connection error with mocked query token and verify neither UI notice nor `obs.ts` crash logs contain the token.

#### `SEC-11` — Public Directory Indexing (`file_server browse`) Enabled on `/downloads/*`

- **Category**: Infrastructure & Configuration
- **Severity**: **Low**
- **Confidence**: `Verified`
- **Location**: `deploy/install.sh:164-168` vs `deploy/caddy/salesshield.caddy:13-17`
- **Evidence**: `deploy/install.sh:164-168` configures `handle /downloads/* { root * /var/www; file_server browse }` whereas `deploy/caddy/salesshield.caddy:13-17` intentionally disables it (`file_server # no browse`).
- **Problem**: Exposes full directory listing of `/var/www/downloads` (all installer versions/filenames).
- **Impact**: Minor information disclosure / inconsistent hardening between the two Caddy configs.
- **Recommendation**: Remove `browse` from `deploy/install.sh` and unify onto one parameterized Caddyfile template.
- **Implementation guidance**: Have `install.sh` render from `deploy/caddy/salesshield.caddy` instead of maintaining two diverging inline/file copies.
- **Verification**: Request `GET /downloads/` and expect `404` / no directory index HTML.

#### `SEC-12` — Unchecked Company-Wide Read of Agent `game_plan` (`coach/store.py`) & Unvalidated Transcript Shapes (`coach/routes.py`)

- **Category**: Authorization / Input Validation
- **Severity**: **Low**
- **Confidence**: `Verified`
- **Location**:
  - `apps/agent-worker/sotto_worker/cloud/coach/store.py:309-315` (`get_game_plan_for_user`)
  - `apps/agent-worker/sotto_worker/cloud/coaching/store.py:124-152` (`CoachingStore._people`)
  - `apps/agent-worker/sotto_worker/cloud/coach/routes.py:264-301` (`review_complete`)
- **Evidence**:
  - `coach/store.py:313`: `if who.role == "agent" and row["user_id"] != who.user_id: return None` permits any `manager` or `admin` in the company to read any agent's `call_id` game plan directly—even when `coaching_team` (`coaching/store.py:124-152`) restricts that manager to specific assigned agents—whereas `save_game_plan` (lines 254-255) locks write ownership strictly to the creator (`"that game plan belongs to someone else"`).
  - `coach/routes.py:271-274` checks `isinstance(raw_tr, list) and all(isinstance(x, dict) for x in raw_tr)` with no length cap or key/value type validation before passing into `coach_reviews.transcript_json`.
- **Problem**: Privacy scoping inconsistency for assigned managers (`coaching_team` assignment bypassed in `coach/store.py`) plus unvalidated per-item payload shape inside `transcript`.
- **Impact**: Unassigned manager access to other agents' prep game plans + unvalidated JSON item structures inside `MAX_BODY` (`16 KB`).
- **Recommendation**: Enforce the same `coaching_team` scoping used by `CoachingStore._people` when managers read prep game plans, and validate `transcript` list length and `{speaker, text}` item structure cleanly.
- **Implementation guidance**: Check `coaching_team` visibility for `role == "manager"` in `get_game_plan_for_user`, and cap/validate `transcript` entries (`speaker in ("customer", "agent")`, string `text`) in `review_complete`.
- **Verification**: Add unit tests for assigned vs unassigned manager access and malformed `transcript` items.

---

## 7. Redundant and Unnecessary Code

#### `RED-01` — Dual Conversation Engine Implementations (`packages/engine` vs `sotto_worker/{pipeline,router,playbook,prompts,server}`) With Behavioral Drift

- **Category**: Code Duplication / Logic Drift
- **Severity**: **High**
- **Confidence**: `Verified`
- **Location**:
  - TypeScript engine (~4.9k LOC inspected): `packages/engine/src/{session.ts,call.ts,router.ts,context.ts,playbook.ts,prompts.ts,spoken.ts,turns.ts,review.ts,adapters/llm.ts,adapters/stt.ts}`
  - Python engine: `apps/agent-worker/sotto_worker/{pipeline/session.py,pipeline/verdict.py,pipeline/trigger.py,pipeline/call_state.py,pipeline/policy_watch.py,pipeline/summary.py,router/router.py,router/quota.py,playbook/index.py,prompts/registry.py,server/audio.py}`
- **Evidence**:
  - `packages/engine/src/session.ts:442-450` stitches short statement lead-ins within `LEAD_IN_GAP_MS = 4000`, whereas `sotto_worker/pipeline/session.py:487-494` does not implement lead-in stitching.
  - `packages/engine/src/adapters/llm.ts:457-460` `DemoModel` returns `"ANSWER: I hear you..."` (banned prefix format replaced in current prompts `seed/prompts/suggest.md`), whereas Python uses `"SAY:"`.
  - `packages/engine/src/spoken.ts:357` creates `new Int16Array(pcm)` without even-byte clamping (throws `RangeError`), unlike Python `server/audio.py`.
- **Problem**: Maintaining two complete implementations of trigger classification, prompt rendering, routing failover, playbook fuzzy matching, VAD/audio framing, and call-state tracking causes inevitable behavioral divergence and doubles maintenance cost. Currently `sotto_worker/pipeline` is only exercised by `pnpm demo` and replay scripts, while users run `@sotto/engine`.
- **Impact**: Replay benchmarks (`replay/` running Python pipeline) measure different turn-stitching and formatting logic than live production calls (`@sotto/engine`).
- **Recommendation**: Establish one canonical engine execution path. If moving LLM calls server-side (`SEC-01` Option A), decide explicitly whether Python `sotto_worker` owns LLM orchestration (reducing `@sotto/engine` to audio/UI bridge) or whether Node/TS owns live session execution and Python local `server/` demo code can be retired. Until consolidated, share test fixtures (`scripts/gen_engine_fixture.py`) covering lead-in stitching and card verdict parsing across both engines.
- **Implementation guidance**: Update `DemoModel` in `packages/engine/src/adapters/llm.ts`, align `session.py` and `session.ts` fixtures, and eliminate dead parity gaps before deprecating the redundant engine.
- **Verification**: Cross-engine golden parity tests covering `LEAD_IN_GAP_MS`, verdict prefixes, and `spoken` audio edge cases.

#### `RED-02` — PII Redaction Logic Re-Implemented Across Three Independent Stacks

- **Category**: Duplicate Business Logic
- **Severity**: **Medium**
- **Confidence**: `Verified`
- **Location**:
  - Python backend: `apps/agent-worker/sotto_worker/cloud/obs/log.py` + `cloud/memory/redact.py` + `cloud/intelligence/store.py:34-62`
  - Client app JS: `apps/app/lib/obs.ts`
  - Electron shell CJS: `apps/desktop/crash-safety.cjs`
- **Evidence**: `BLOCKED_KEYS` / `BLOCKED_SUBSTRINGS` and PII regexes (emails, phones, cards, Arabic honorifics/currencies) are defined and maintained separately across Python, TypeScript (`apps/app/lib/obs.ts`), and CommonJS (`apps/desktop/crash-safety.cjs`).
- **Problem**: Updating a sensitive key name or secret prefix (`sk-`, `sa_`, `sr_`, vendor prefixes) requires 4 separate synchronized edits; missing one reintroduces PII/secret leaks in logs or crash dumps.
- **Impact**: Security regression drift across telemetry pipelines.
- **Recommendation**: Extract canonical redaction patterns/key lists into `packages/shared` (JSON schema / constants) generated or loaded uniformly by Python (`seed/` or generated artifact), `@sotto/app`, and `@sotto/desktop`.
- **Implementation guidance**: Define a single JSON rule spec in `packages/shared/schema/redaction.json`, import directly in `desktop` CJS / `@sotto/app` TS, and load cleanly in Python `cloud/obs/log.py` and `memory/redact.py`.
- **Verification**: Shared redaction test vector suite run against Python, app, and desktop redactors.

#### `RED-03` — Copy-Pasted Vanilla JS Console Infrastructure Across `cloud/owner/*.js`

- **Category**: Duplicate UI/Helper Code
- **Severity**: **Medium**
- **Confidence**: `Verified`
- **Location**:
  - `apps/agent-worker/sotto_worker/cloud/owner/owner.js` (1,462 L), `company.js` (2,149 L), `platform.js` (1,230 L), plus `logs.js`, `setup.js`, `local-models.js`, `memory.js`
- **Evidence**: Scoped search shows identical helper implementations (`h()`, `toast()`, `api()`, screenshot uploader `#issueShot` handlers in `owner.js:1121-1215` & `company.js:317-397`) copy-pasted verbatim across non-bundled scripts.
- **Problem**: Bugfixes or XSS/CSP hardening in DOM rendering or error handling must be duplicated in 4–6 places.
- **Impact**: High maintenance burden and inconsistent owner console behavior.
- **Recommendation**: Extract a small shared `owner/shared.js` ESM utility imported by all owner console pages (`<script type="module">`) alongside `OWNER_CSP` `script-src 'self'`.
- **Implementation guidance**: Create `apps/agent-worker/sotto_worker/cloud/owner/shared.js`, expose `{ $, h, toast, api, attachIssueShot }` from one module, and delete duplicate definitions from individual page scripts.
- **Verification**: Serve owner console pages cleanly under existing `OWNER_CSP` and test screenshot upload + DOM actions on both `/owner` and `/owner/company`.

#### `RED-04` — Duplicated Fetch / Timeout / Retry Logic Across Frontend Transport Modules

- **Category**: Duplicate Client Utilities
- **Severity**: **Medium**
- **Confidence**: `Verified`
- **Location**:
  - `apps/app/lib/cloud.ts:370-423`
  - `apps/app/lib/server.ts:82-144`
  - `apps/app/features/support/api.ts` (parallel `OwnerApiError` fetch helper, visible in bundle output of `attached.ts`/`support/api.ts`)
- **Evidence**: `cloud.ts` and `server.ts` re-implement `AbortController` timeouts, retry backoff, and JSON error parsing independently; `support/api.ts` implements a third `OwnerApiError` + `fetch(..., { credentials: "include" })` wrapper.
- **Recommendation**: Consolidate HTTP timeout, JSON error normalization, and `AbortSignal` composition into one tiny shared `apps/app/lib/http.ts` helper used by `cloud.ts`, `server.ts`, and `support/api.ts`.
- **Verification**: Existing `apps/app` unit tests (`__tests__/`) pass with shared transport helper.

#### `RED-05` — Unattached Supabase Migration Stack Divergent From Active Production Persistence

- **Category**: Competing Architectures / Unwired Infrastructure
- **Severity**: **Medium**
- **Confidence**: `Verified`
- **Location**:
  - `supabase/migrations/20261018000000_tenancy.sql`, `20261018000100_escalation_approval.sql`, `20261130000000_company_dna_and_engine_config.sql`, `20261130010000_company_intelligence.sql`
  - `supabase/functions/livekit-token/policy.ts`
- **Evidence**: `supabase/` implements PostgreSQL RLS policies, triggers (`app.audit()`), an `outbox` table (`enqueue_escalation_email`), and `public.approve_escalation(...)` atomic row locking (`FOR UPDATE`). Meanwhile, **none** of `apps/app` or `apps/agent-worker` connects to Supabase or LiveKit; production runs exclusively on `sotto_worker/cloud/` SQLite without transactional `outbox` or atomic escalation approval!
- **Problem**: Engineering and CI time (`database` pgTAP job in `.github/workflows/ci.yml:61-74`) validates RLS policies and RPCs on a PostgreSQL schema that **zero production traffic executes against**, while real SQLite production paths lack the reliability guarantees already designed in `supabase/` (`outbox`, `FOR UPDATE`).
- **Recommendation**: Decide explicitly: either archive/park `supabase/` behind an ADR if Starlette/SQLite remains the production backend (and port its transactional outbox + atomic escalation claim patterns into SQLite), or establish an active migration roadmap before continuing to write parallel DDL in both trees.
- **Verification**: Document architectural source of truth clearly in `ARCHITECTURE.md` / repo config.

#### `RED-06` — Dead Code & Sinkhole Queue (`email/presets.py`, `"safety_error"` Outbox Kind)

- **Category**: Dead Code / Unconsumed Producer
- **Severity**: **Low**
- **Confidence**: `Verified`
- **Location**:
  - `apps/agent-worker/sotto_worker/cloud/email/presets.py` (108 L) — `grep` confirmed `preset_for` is called **only** in `tests/cloud/test_smtp_presets.py`, never in production code (`cloud/` or `app/`).
  - `apps/app/lib/outbox.ts:169-173,220-223` — `registerCriticalHook` enqueues every `level === "error"` log as `kind: "safety_error"`; `runFlush` skips any `kind` with no registered sender; `grep` across `apps/` and `packages/` confirmed **zero** `registerOutboxSender("safety_error", ...)` registrations exist anywhere!
- **Problem**: `"safety_error"` items accumulate permanently inside `localStorage` outbox storage (up to `MAX_ITEMS = 200`), evicting legitimate queued offline post-call payloads when storage fills; `email/presets.py` is dead production code.
- **Recommendation**: Either wire a concrete sender for `"safety_error"` (capped separately so it cannot evict call summaries/usage) or remove `registerCriticalHook` persistence if crash/error logs are already handled elsewhere (`obs.ts` / `crash-safety.cjs`); remove or wire `email/presets.py` into SMTP setup UX.
- **Verification**: Verify outbox flush drains or bounds `"safety_error"` items without displacing offline user queue items.

#### `RED-07` — Unaligned Metadata, Pricing Copy, and Stale Branding (`manifest.json`, `landing/index.html`, `cloud/store.py`)

- **Category**: Stale Branding / Configuration Drift
- **Severity**: **Low**
- **Confidence**: `Verified`
- **Location**:
  - `apps/extension/static/manifest.json`: identifies as `"Sotto"` version `"0.1.0"` despite product rename to `"AGN Sales Shield"` (`0.7.x`).
  - `apps/landing/index.html:277`: advertises `Scale` tier with `"Unlimited agents"`, contradicting `cloud/owner/index.html:376` and `cloud/store.py:64` (`"scale": {"seats": 100, "minutes": 20_000}`).
  - `apps/agent-worker/sotto_worker/cloud/store.py:69-100`: comment reads `# the hosted payment page URLs are TODO placeholders until the owner copies them from Zoho Billing`, directly above hardcoded production `billing.zohosecure.com` URLs (`ZOHO_HOSTED_URLS`).
- **Recommendation**: Update `apps/extension/static/manifest.json` branding/version, reconcile marketing copy in `apps/landing/index.html` with `PLANS["scale"]` limits, and externalize Zoho checkout URLs to configuration/DB rather than hardcoded module constants with stale TODO comments.
- **Verification**: Check `landing/index.html` copy matches `PLANS` / Zoho product catalog; verify extension metadata.

---

## 8. Bad Practices and Code Quality Issues

#### `QUAL-01` — Shared Mutable Singleton State `last_escalation_new` Causes Concurrent Request Race

- **Category**: Concurrency / Race Condition
- **Severity**: **High**
- **Confidence**: `Verified`
- **Location**:
  - `apps/agent-worker/sotto_worker/cloud/store.py:638` (`self.last_escalation_new = False`), `1646-1648` (`add_escalation`)
  - `apps/agent-worker/sotto_worker/cloud/app.py:1532-1536` (`escalation_post`)
- **Evidence**:
  ```python
  # store.py:1645-1648
  if dup:
      self.last_escalation_new = False
      return str(dup["id"])
  self.last_escalation_new = True
  ```
  Followed in async handler `app.py:1532-1535` by:
  ```python
  item = store.add_escalation(...)
  if config.mailer is not None and store.last_escalation_new:
      email_managers(...)
  ```
- **Problem**: `store` is a process-wide singleton shared by all concurrent HTTP handlers. Under concurrent requests (or multi-coroutine interleaving across `await body(request)` / future `await` points), Request B calling `add_escalation` overwrites `store.last_escalation_new` before Request A reads it—either suppressing manager alert emails for a genuinely new escalation or emailing managers redundantly for a duplicate.
- **Impact**: Missed live manager escalation alerts (breaking core R2 workflow) or duplicate spam emails.
- **Recommendation**: Return `(item_id, created: bool)` directly from `add_escalation` (or return a small dataclass/tuple) and delete `self.last_escalation_new` completely.
- **Implementation guidance**: Update `CloudStore.add_escalation` and its callers/tests to return/unpack `(item_id, is_new)` cleanly (or `escalation_id` + `created` bool).
- **Verification**: Concurrent asyncio test posting a duplicate and a new escalation interleaving on the same `CloudStore` verifies exact 1 email triggered solely for the new item.

#### `QUAL-02` — Production Caddy Config Breaks Large Uploads, Owner Fonts, and Owner Issue Screenshots

- **Category**: Deployment / Configuration Drift
- **Severity**: **High**
- **Confidence**: `Verified`
- **Location**:
  - `deploy/install.sh:155-190` (generated `/etc/caddy/Caddyfile`)
  - Backend limits: `apps/agent-worker/sotto_worker/cloud/recordings.py:18` (`MAX_BYTES = 120 * 1024 * 1024`), `cloud/app.py:88,1041,1483` (`LARGE_BODY = 64 * 1024`, `ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024`)
  - Owner frontend: `apps/agent-worker/sotto_worker/cloud/owner/fonts.css:7-38` (`/assets/fonts/*.woff`), `cloud/owner/owner.js:1185` (`/api/v1/issue-attachments`)
- **Evidence**:
  - `deploy/install.sh:158-160`: `request_body { max_size 64KB }` applied globally on both `$SOTTO_DOMAIN` and `${SOTTO_OWNER_ORIGIN#https://}`.
  - `deploy/install.sh:183-186` on owner subdomain:
    ```caddy
    redir / /owner 302
    @app not path /owner /owner/* /api/owner/*
    respond @app 404
    reverse_proxy 127.0.0.1:$PORT
    ```
- **Problem**:
  1. Caddy rejects every request body `> 64 KB` with HTTP `413` before it reaches Starlette—completely breaking `PUT /api/v1/recordings/{id}` (up to 120 MB audio), `POST /api/v1/issue-attachments` (up to 5 MB screenshots), and large `PUT /api/v1/company/email/attachments` / DNA saves right at the 64 KB header+payload boundary.
  2. On `owner.<domain>`, the `@app not path` filter drops `/assets/fonts/*` (`404`) and `POST /api/v1/issue-attachments` (`404`) when the owner console loads fonts or uploads a bug-report screenshot!
- **Impact**: Silent or opaque feature failure in production deployments provisioned via `deploy/install.sh`.
- **Recommendation**: Configure per-route Caddy `request_body` limits (e.g., `125MB` on `/api/v1/recordings/*`, `6MB` on attachment routes, `128KB` on DNA/email routes, `64KB` default elsewhere), and allow `/assets/fonts/*` plus `POST /api/v1/issue-attachments` on the owner virtual host (or mount attachment upload under `/api/owner/issue-attachments` with dedicated Caddy limit).
- **Verification**: Provision Caddy config with `caddy validate` and test 10 MB recording upload + 2 MB owner screenshot upload + owner font loading through Caddy.

#### `QUAL-03` — Broken Integration & Schema Contracts (`scheduler/routes`, `cloudCompat.ts`, `zoho/webhooks.py`)

- **Category**: Contract Drift / Functional Bugs
- **Severity**: **High**
- **Confidence**: `Verified`
- **Location**:
  - (a) `apps/agent-worker/sotto_worker/cloud/scheduler/routes.py:52-55` vs `cloud/email/data.py:419-439`
  - (b) `apps/app/lib/cloudCompat.ts:127-142` vs `seed/prompts/suggest.md:7-26`
  - (c) `apps/agent-worker/sotto_worker/cloud/zoho/webhooks.py:252` vs `apps/app/features/crm/attached.ts:299-305` & `cloud/export/weekly.py:139`
- **Evidence**:
  - **(a)** `scheduler/routes.py:52-55` checks `str(p.get("sender", "")) not in { s["id"] for s in email_data.senders(store, who.company) }`—omitting `who.user_id`! Yet `email_data.senders(store, company_id, user_id=None)` (`email/data.py:419-439`) returns `"user"` **only** when `user_id` is supplied and the user configured their own SMTP mailbox (`user:<id>`). Follow-up email step creation rejects valid `"user"` senders with `400 invalid`.
  - **(b)** `apps/app/lib/cloudCompat.ts:127-142` `measure()` passes 14 template variables to `renderPrompt(prompt.body, ...)` and omits `company.dna`, `company.override_prompt`, `call.context_brief`, `call.allowed_verdicts`, and `call.recent_cards`—all declared in `seed/prompts/suggest.md:7-26`, causing `renderPrompt` to throw `missing prompt variable(s)` at runtime.
  - **(c)** `attached.ts:299-305` saves `{ crm: { person: { module, id }, ... } }` into `call_briefs.brief_json`, and `cloud/export/weekly.py:139` reads `.get("crm")`. However, `cloud/zoho/webhooks.py:252` (`ZohoWatch.changed`) checks `old.get("person")` at the top level instead of `(old.get("crm") or {}).get("person")`, silently skipping webhook-triggered CRM brief refreshes for `attached.ts`-saved briefs.
- **Impact**: Three concrete functional bugs breaking user-SMTP scheduled follow-ups, `cloudCompat` latency benchmark execution, and Zoho webhook brief refreshes.
- **Recommendation**:
  - Pass `who.user_id` into `email_data.senders(store, who.company, who.user_id)` in `scheduler/routes.py:53` (`email/routes.py` & `plans.py` already handle per-user sender context on send/done).
  - Supply all required `seed/prompts/suggest.md` variables in `cloudCompat.ts:measure()`.
  - Update `zoho/webhooks.py` (`ZohoWatch.changed`) to support both nested `brief["crm"]["person"]` (refreshing `crm` while preserving prep fields) and legacy top-level `"person"`, backed by a shared Pydantic/TypedDict `CallBriefSchema`.
- **Verification**: Add targeted unit/integration tests for each of the 3 broken paths (`followup` with user SMTP, `measure()` against production `seed/prompts/suggest.md`, Zoho record change webhook against `attached.ts` brief shape).

#### `QUAL-04` — Unhandled `"safety_error"` Entries Never Flush and Crowd Out Offline Queue (`outbox.ts`)

- **Category**: Resource Management / Offline Reliability
- **Severity**: **Medium**
- **Confidence**: `Verified`
- **Location**: `apps/app/lib/outbox.ts:169-173`, `220-223`
- **Evidence**: `registerCriticalHook` (`outbox.ts:220-223`) persists all critical logs into `outbox` as `kind: "safety_error"`, while `runFlush` (`outbox.ts:169-173`) appends any item without a registered sender directly back into `remaining`. No sender is registered anywhere for `"safety_error"`.
- **Problem**: Every runtime error fills persistent storage up to `MAX_ITEMS = 200` and stays forever, preventing eviction and displacing legitimate offline call usage/actions.
- **Recommendation**: Wire `"safety_error"` delivery to an error/obs reporting endpoint with permanent-error discard/TTL, or stop queuing `"safety_error"` inside the user-action outbox altogether.
- **Verification**: Enqueue 250 `"safety_error"` logs + 1 offline `usage` item; verify `usage` item is neither dropped nor blocked from flushing.

#### `QUAL-05` — Double HTML Escaping in Outbound Email Markdown Renderer (`email/render.py`)

- **Category**: Correctness / Output Encoding
- **Severity**: **Medium**
- **Confidence**: `Verified`
- **Location**: `apps/agent-worker/sotto_worker/cloud/email/render.py:51-62`
- **Evidence**: Line 62 escapes the entire line (`lines = [html_lib.escape(line) ...]`), and then `_inline` runs `_LINK.sub(_link, text)` where `_link` calls `html_lib.escape(url, quote=True)` and `html_lib.escape(m.group(1))` a second time!
- **Problem**: Any Markdown link or anchor text containing `&`, `'`, or `"` becomes `&amp;amp;` / `&amp;quot;` in sent customer emails, corrupting query-string URLs (e.g., `?a=1&b=2` turns into `?a=1&amp;amp;b=2`).
- **Recommendation**: Escape text segments outside matched Markdown tokens or unescape captured link group before `_link` re-escapes (better: parse Markdown inline spans on raw text and escape each emitted literal/attribute **once**).
- **Verification**: Unit test `[Click & Go](https://example.com/?a=1&b=2)` asserting exact single-escaped output `<a href="https://example.com/?a=1&amp;b=2">Click &amp; Go</a>`.

#### `QUAL-06` — Unsafe Binary `Int16Array` Framing on Odd Byte Lengths (`packages/engine/src/spoken.ts`)

- **Category**: Input Handling / Crash Safety
- **Severity**: **Medium**
- **Confidence**: `Verified`
- **Location**: `packages/engine/src/spoken.ts:355-371` (`AudioPipeline.push`)
- **Evidence**: Line 357 executes `const incoming = new Int16Array(pcm);` directly. Per ECMAScript spec, `new Int16Array(arrayBuffer)` throws `RangeError` if `pcm.byteLength % 2 !== 0`.
- **Problem**: Any partial/odd chunk from WebAudio/Electron bridge crashes the spoken pipeline turn handler.
- **Recommendation**: Carry 1-byte remainder cleanly across chunks (`carryByte`), or slice `pcm` to `pcm.byteLength - (pcm.byteLength % 2)` while retaining trailing byte for next chunk.
- **Verification**: Unit test `push(new ArrayBuffer(3))` + `push(new ArrayBuffer(5))` producing 4 complete Int16 samples without throwing.

#### `QUAL-07` — Fragile React Effect Lifecycle & Swallowed Failures (`useCallSession.ts`, `attached.ts`)

- **Category**: Lifecycle Bugs / Silent Failures
- **Severity**: **Medium**
- **Confidence**: `Verified`
- **Location**:
  - `apps/app/features/call/useCallSession.ts:142-152`
  - `apps/app/features/crm/attached.ts:308-311`
  - `apps/agent-worker/sotto_worker/cloud/app.py:417-418` (`_coach_fetch_meetings`)
- **Evidence**:
  - `useCallSession.ts:152`: `useEffect(..., [mockLocale, attempt, socketFactory, bundle, enabled])` tears down (`b.close()`) and recreates the `LocalCallBridge` whenever `bundle` changes object reference (e.g., manual `refreshCloud()` mid-call).
  - `attached.ts:308-311`: `saveCallBrief(...).then(() => {}, () => {})` silently swallows all network/403/500 save failures.
  - `cloud/app.py:417-418`: `except Exception: return []` swallows unexpected errors in morning-brief calendar fetches with zero log output.
- **Recommendation**: Keep active call bridge `bundle` snapshot ref stable for the duration of an active call (update via ref for *next* call rather than tearing down the live bridge), log swallowed failures through `obs` (`logEvent` / `config.log`) without interrupting UI, and surface optional retry in `outbox`.
- **Verification**: Simulate `bundle` reference refresh while a mock call is live; verify `b.close()` is not invoked mid-call.

---

## 9. Architecture and Design Problems

#### `ARCH-01` — Unenforceable Security Architecture Under Combined `D-022` (Client Execution) & `D-059` (Platform Keys)

- **Severity**: **High** | **Confidence**: `Verified` | **Location**: `cloud/bundle.py`, `cloud/app.py:1116-1190`, `packages/engine/src/`
- **Problem**: Client-side LLM/STT execution (`D-022`) was designed assuming companies supply and govern their own BYO API keys. Shifting payment/keys to AGN's central vendor accounts (`D-059`) while retaining browser-direct calls breaks **three core invariants simultaneously**: secret confidentiality (`SEC-01`), spend/minute cap enforcement (`SEC-06`), and prompt/instruction auditability. Attempting to bolt server protections onto client execution (e.g., `local_models` server probing `SEC-02`, client-reported `usage` min-duration clamping) introduces new vulnerabilities without fixing the underlying boundary.

#### `ARCH-02` — Monolithic Backend "God Modules" (`store.py`, `app.py`, `platform.py`)

- **Severity**: **High** | **Confidence**: `Verified` | **Location**: `cloud/store.py` (4,444 L), `cloud/app.py` (2,537 L), `cloud/owner/platform.py` (2,523 L)
- **Problem**: Core auth, billing, session rotation, vault crypto, migrations, audit logging, playbook CRUD, escalation inbox, call tracking, Zoho write idempotency, call briefs, bug reports, and CRM signup webhooks are tangled inside three massive files (`store.py` imports from `owner/platform.py` dynamically inside methods at lines 649, 1414, 1433, 1458 to work around circular imports!). Multiple sub-stores (`coach`, `coaching`, `memory`, `intelligence`, `learning`, `obs`) call directly into `store._tx()` / `store._q()` private methods.
- **Impact**: High coupling, circular runtime imports, impossible independent testing of domains without initializing full `CloudStore`, and broad blast radius for any change.

#### `ARCH-03` — Competing Overlapping Domain Modules (`learning` + `coaching` + `memory` + `intelligence`)

- **Severity**: **Medium** | **Confidence**: `Verified` | **Location**: `cloud/{learning,coaching,memory,intelligence}/`, `supabase/`
- **Problem**: Three overlapping learning/feedback subsystems (`learning/store.py` org-level instructions, `memory/store.py` dual-scope rules, and `coaching` + `intelligence` topic clusters) plus two coach modules (`coach` vs `coaching`) coexist across SQLite and an unused Postgres/Supabase migration tree. Client code must integrate across fragmented APIs (`/api/v1/ratings`, `/api/v1/learning/*`, `/api/v1/memory/*`, `/api/v1/coaching/*`, `/api/v1/intelligence/*`).

#### `ARCH-04` — Single-Process In-Memory Coordination Limits Horizontal Scalability & Crash Safety

- **Severity**: **Medium** | **Confidence**: `Verified` | **Location**: `cloud/app.py:123-163,430-442,1229,1539,2492`, `cloud/bootstrap/routes.py:36`, `cloud/scheduler/runner.py`
- **Problem**: In-process `RateLimit`/`HourLimit`, in-process `Scheduler`, `asyncio.Task` background sets (`pending_mail`, `pending_obs`), and a single `sqlite3.Connection` guarded by `threading.Lock` make the cloud backend strictly single-process (`--workers 1`). Scaling to multiple Uvicorn workers or containers splits rate limits, duplicates scheduled jobs (morning brief / digests / follow-up runner), and induces SQLite lock contention.

#### `ARCH-05` — Ad-Hoc Runtime Schema DDL Scattered Across Feature Modules

- **Severity**: **Low** | **Confidence**: `Verified`
- **Location**: `cloud/store.py:639-681`, `cloud/obs/store.py:52-57`, `cloud/routing/local_models.py:57-62`, `cloud/{learning,coaching,memory,metering}/store.py`, `cloud/email/data.py:79`, `cloud/gallabox/webhook.py:74`
- **Problem**: Schema creation and `ALTER TABLE` patching (`ADDED_COLUMNS`, per-module `SCHEMA` strings) are dispersed across 10+ files with no schema version table (`user_version` / migration ledger). Several run DDL at request time (`obs_store.ensure_schema`, `local_models.ensure_schema`).

---

## 10. Performance Issues

#### `PERF-01` — Exclusive Write Transactions (`BEGIN IMMEDIATE` + DDL) Executed on Read Hot Paths (`Verified` — Measurable Contention Risk)

- **Location**: `cloud/obs/store.py:52-57,200-237`, `cloud/routing/local_models.py:57-62,191-226,443-446`, `cloud/app.py:1124-1125,1232-1234`
- **Evidence**: On every `GET /api/v1/bundle`, `POST /api/v1/usage`, and `GET /api/v1/local-models`, `get_company_policy`, `decide_live_route`, `is_local_enabled`, `user_overrides_for`, and `call_logs_enabled_for` invoke `ensure_schema(store)`, which executes `with store._tx() as db:` (`BEGIN IMMEDIATE` + 3–4 `CREATE TABLE/INDEX IF NOT EXISTS` statements).
- **Problem**: Every read request takes the Python global `_lock` and starts an exclusive SQLite write transaction multiple times per request.
- **Recommendation**: Move all table/index creation strictly into startup initialization (`CloudStore.__init__` / unified migration runner); **never** execute `ensure_schema()` or `_tx()` during read queries.

#### `PERF-02` — Global `threading.Lock` Over Both Reads & Writes + Missing `busy_timeout` + Blocking Sync DB Calls in Async Event Loop (`Verified` — Measurable Concurrency Bottleneck)

- **Location**: `apps/agent-worker/sotto_worker/cloud/store.py:635-697`
- **Evidence**: Both `_q()` (reads) and `_tx()` (writes) acquire `self._lock`, turning SQLite WAL concurrent-read capability into a **single-threaded global mutex** inside Python, while blocking the `asyncio` event loop thread during `db.execute` / `backup()` / `scrypt` CPU hashing (`passwords.py:32` called synchronously inside `check_login`).
- **Recommendation**: Add `PRAGMA busy_timeout=5000;` alongside WAL, move CPU-bound `scrypt` verification (`verify_password` / `hash_password`) to `asyncio.to_thread`, separate read connections or pool read-only SQLite connections under WAL (no lock needed across independent read connections), and offload heavy synchronous operations (`backup`, large CSV export).

#### `PERF-03` — `O(N)` Per-Request Monthly Spend Summation & Clustering Scans (`Verified` — Potential Scaling Risk, Needs Benchmarking)

- **Location**: `cloud/metering/store.py:87-100`, `cloud/app.py:1259`, `cloud/coaching/store.py:207-239`, `cloud/intelligence/store.py`
- **Evidence**: `Metering.spend()` reads every `usage` row for the month and re-computes `call_cost(...)` Python-side on every `POST /api/v1/usage` and `bundle` cap check (`cap_withheld`); `coaching.signals()` fetches all distinct `topic_key`s in window and scans Jaccard similarity per input item inside an active write lock (`_tx`).
- **Recommendation**: Maintain an incremental `company_monthly_spend(company_id, month)` counter updated atomically on usage/proxy commit (or cache with invalidation on usage/price/route update), and keep similarity matching outside `_tx()` before claiming final upsert.

#### `PERF-04` — In-Memory Upload Byte Concatenation (`O(N²)`) & Lack of Shared Outbound `httpx.AsyncClient` (`Verified` — Potential Risk)

- **Location**: `cloud/app.py:1057-1061` (`data += chunk` up to 5 MB), `cloud/app.py:189` (`mint_stt_token`), `cloud/github.py:50,81`, `cloud/routing/local_models.py:251`
- **Evidence**: `attachment_upload` concatenates immutable `bytes` (`data += chunk`) instead of using `bytearray` / `io.BytesIO`; GitHub/STT integrations instantiate a brand-new `httpx.AsyncClient` (cold TLS handshake) on every single call.
- **Recommendation**: Accumulate chunks with `bytearray` and share a lifespan-managed `httpx.AsyncClient` pool via `app` state/config.

#### `PERF-05` — Unbounded Client `useCallSession` Teardown on `bundle` Identity Changes (`Verified` — Measurable UX Degradation)

- **Location**: `apps/app/features/call/useCallSession.ts:152`
- **Evidence**: `useEffect` dependency array includes `[..., bundle, ...]`, destroying and reconnecting `LocalCallBridge` whenever `bundle` changes reference.
- **Recommendation**: Freeze the active call's `bundle` inside `startCall()` rather than coupling the lifecycle hook directly to the mutable React `bundle` state reference.

---

## 11. Reliability and Maintainability Issues

#### `REL-01` — Volatile Background `asyncio.create_task` Sets Without Durable Outbox (`pending_mail`, `pending_obs`, `pending_welcome`, `pending_resets`)

- **Severity**: **High** | **Confidence**: `Verified`
- **Location**: `cloud/app.py:776-815` (`pending_welcome`, `pending_resets`), `1229-1248` (`pending_obs`), `1539-1567` (`pending_mail`, `email_managers`)
- **Evidence**: Escalation emails retry up to ~21 minutes (`10s, 30s, 1m, 5m, 15m` in `mail.py:64` -> `send_with_retries`) purely via `asyncio.sleep()` in an ephemeral `pending_mail` set (alongside `pending_obs`, `pending_welcome`, and `pending_resets`), with no done-callback exception logging and **no shutdown drain** in `lifespan` (`app.py:2490-2498` cancels/abandons active tasks on restart). Meanwhile `sotto_worker/outbox/__init__.py` (`OutboxItem`, retry schedule) and `supabase/migrations/...` (`outbox` table) already exist!
- **Impact**: Process deploy or crash silently loses escalation emails, welcome OTP emails, and observability issues in flight.
- **Recommendation**: Implement a durable SQLite `outbox` table (`idempotency_key`, `kind`, `payload`, `attempts`, `next_run_at`, `status`) driven by the existing `Scheduler` runner, and ensure graceful drain on `lifespan` exit.

#### `REL-02` — Non-Atomic Two-Transaction Claims & Duplicate Escalation Approvals

- **Severity**: **High** | **Confidence**: `Verified`
- **Location**:
  - `cloud/coaching/store.py:360-389` (`CoachingStore.approve`)
  - `cloud/store.py:1697-1725` (`CloudStore.answer_escalation`)
- **Evidence**:
  - `CoachingStore.approve` calls `self.s.add_entry(...)` (commits `_tx` #1 creating a playbook row), then opens a **second** `_tx()` to mark `playbook_suggestions.status = 'approved'` and `escalations.status = 'added'`. Two concurrent requests both see `status == 'open'` in `_open()` and insert duplicate playbook entries!
  - `CloudStore.answer_escalation` reads `escalations` outside `_tx()` (`lines 1701-1703`) with no check if `status != 'open'`, allowing concurrent managers to insert duplicate playbook entries and overwrite each other's answer.
- **Recommendation**: Wrap claim (`UPDATE ... WHERE status = 'open'` checking `rowcount == 1`), playbook insert, escalation update, and audit log inside **one** atomic `_tx()` (mirroring `supabase/migrations/20261018000100_escalation_approval.sql`).

#### `REL-03` — Missing `busy_timeout` & Unversioned Startup Schema Mutations

- **Severity**: **Medium** | **Confidence**: `Verified`
- **Location**: `cloud/store.py:633-681`
- **Evidence**: `CloudStore.__init__` opens SQLite with `isolation_level=None` (`timeout=5.0` default, no `PRAGMA busy_timeout` explicitly verified in WAL multi-reader scenarios) and executes `ADDED_COLUMNS` `ALTER TABLE` loops sequentially without a schema migration version number.

#### `REL-04` — Unchecked Optional Return & Partial State Contracts (`report_usage`, `attached.ts`)

- **Severity**: **Medium** | **Confidence**: `Verified`
- **Location**: `cloud/store.py:1921`, `apps/app/features/crm/attached.ts:308-311`, `cloud/app.py:417-418`
- **Evidence**: `report_usage` uses `INSERT OR IGNORE` so duplicate `call_id` submissions return `call_id` claiming `{"ok": true}` even when the write was ignored; `attached.ts` silently drops `saveCallBrief` failures without outbox fallback.

#### `REL-05` — Multi-Stack UI/Code Complexity & Missing Shared Contracts

- **Severity**: **Low** | **Confidence**: `Verified`
- **Location**: Entire repo (`cloud/owner/*.js`, `apps/app`, `packages/engine`, `sotto_worker`)
- **Problem**: Four separate client/JS surfaces (Expo TS, Electron CJS, Chrome MV3, Vanilla DOM JS) + two server codebases (SQLite Starlette vs Postgres/pgTAP) raise onboarding friction and allow small contract mismatches (`cloudCompat.ts`, `zoho/webhooks.py`, `scheduler/routes.py`) to evade single-component unit tests.

---

## 12. Recommended Architectural Improvements

A full rewrite is **not justified**. The Python Starlette/SQLite backend and Expo/TS client already hold rich, well-tested domain behavior. An **incremental 5-stage architectural correction** preserves compatibility while eliminating every Critical/High flaw:

1. **Shift Paid AI Calls Behind an Authenticated Server Proxy (Fixing `SEC-01`, `SEC-06`, `ARCH-01`)**:
   - Keep `@sotto/engine` running local audio capture, VAD, trigger classification, playbook lookup, and card rendering on the client, **but route all platform-funded LLM requests through an authenticated streaming proxy (`/api/v1/llm/stream`) on `cloud/app.py`**.
   - Re-use the battle-tested `sotto_worker/adapters/llm/*` and `sotto_worker/router/` right behind that proxy (closing `RED-01` gradually as the server assumes routing/LLM execution).
   - Metering (`usage`, `spend_caps`, `plan_state`) becomes server-authoritative using actual vendor response usage tokens.
2. **Move Local Model Probing to the Client (`SEC-02`)**:
   - Execute `GET /v1/models` and latency checks directly from the desktop/client device (`apps/desktop` / `apps/app`), keeping only policy storage and sanitized URL metadata on the cloud server.
3. **Adopt Secure Browser Sessions (`SEC-03`) & Trusted Proxy IP Extraction (`SEC-05`)**:
   - Use `HttpOnly; SameSite=Lax; Secure` cookies for browser web sessions (retaining `Bearer` + `safeStorage`/`SecureStore` solely for Electron/mobile), tighten `CORS_HEADERS` to explicit origins, and honor verified loopback-proxy `X-Real-IP` headers from Caddy.
4. **Fix Caddy Deployment Boundaries (`QUAL-02`)**:
   - Unify `deploy/install.sh` and `deploy/caddy/salesshield.caddy` with route-specific `request_body` limits (`125MB` recordings, `6MB` attachments) and explicit owner-host access for fonts/attachments.
5. **Decompose `CloudStore` & Add SQLite Outbox (`ARCH-02`, `ARCH-04`, `REL-01`, `REL-02`)**:
   - Split `cloud/store.py` (4.4k LOC) into cohesive domain repositories (`auth_repo`, `company_repo`, `playbook_repo`, `usage_repo`, `crm_repo`, `bug_repo`) sharing a clean `Database` helper (read pool / write lock / startup-only migrations / `PRAGMA busy_timeout=5000`).
   - Replace in-memory `pending_mail`/`pending_obs` with a persistent SQLite `outbox` table processed by `Scheduler`, and make escalation/suggestion approval atomic in a single transaction.

---

## 13. Prioritized Engineering Roadmap

| Phase | Target Outcomes | Findings Closed | Dependencies |
| --- | --- | --- | --- |
| **Phase 0: Immediate Containment** *(Deploy/Config & Stop Bleeding)* | Fix Caddy upload limits & owner asset routing; disable `/downloads` browsing; disable or gate `local_models_test` server HTTP calls; fix `pending_signup` gap on self-signup; enable default `review_before_apply=1` + admin gate on org `learning` | `SEC-01` (partial), `SEC-02` (containment), `SEC-04`, `SEC-11`, `QUAL-02` | Can ship immediately with zero schema breaking changes |
| **Phase 1: Core Security Remediation** | Implement trusted-proxy IP extraction + persistent auth rate limits; migrate web auth off `localStorage` to `HttpOnly` cookies + restrict `CORS_HEADERS`; implement server LLM proxy & strip platform keys from `/api/v1/bundle`; secure `attachment_upload` magic bytes/rate limit & Electron IPC/protocol checks | `SEC-01` (full), `SEC-02` (full), `SEC-03`, `SEC-05`, `SEC-06` (proxy path), `SEC-07`, `SEC-08`, `SEC-09`, `SEC-10` | App/Web release needed alongside backend cookie + LLM proxy endpoints (`0.7.x` -> `0.8.0` minor compat window) |
| **Phase 2: Reliability, Atomicity & Contract Bugfixes** | Return `(id, created)` from `add_escalation` (remove `last_escalation_new`); pass `who.user_id` in `scheduler/routes.py`; fix `zoho/webhooks.py` nested `crm.person`; fix `email/render.py` double escaping; fix `spoken.ts` odd PCM; fix `cloudCompat.ts` prompt vars; fix `useCallSession.ts` bridge teardown; make `approve` & `answer_escalation` atomic; replace `pending_mail`/`pending_obs` with SQLite `outbox` | `QUAL-01`–`QUAL-07`, `REL-01`, `REL-02`, `REL-04` | Independent of Phase 1 proxy (can run immediately in parallel after Phase 0) |
| **Phase 3: Performance & Database Hygiene** | Move all `ensure_schema` out of request handlers into startup migrations with `schema_version`; add `PRAGMA busy_timeout`; offload `scrypt` to worker thread; incremental monthly spend ledger; shared lifespan `httpx.AsyncClient` + `bytearray` upload buffer | `PERF-01`–`PERF-05`, `REL-03`, `ARCH-05` | Clean prerequisite before horizontal/load growth |
| **Phase 4: Architectural Consolidation** | Split `cloud/store.py` & `cloud/owner/platform.py`; unify PII redaction spec; clean up `safety_error` / `email/presets.py`; share `owner/shared.js` & `app/lib/http.ts`; align TS/Python engine parity & formalize decision on `supabase/` | `ARCH-02`, `ARCH-03`, `RED-01`–`RED-07`, `SEC-12` | Builds on stabilized Phase 1–3 contracts |

---

## 14. Risks, Dependencies & Migration Considerations

1. **Client-Version Transition Window (`GET /api/v1/bundle` Key Removal)**: Existing desktop/mobile builds (`<= 0.7.1`) expect `bundle.keys` when calling vendor APIs directly (`D-022`). Immediately removing `keys` without versioning `/api/v1/bundle` or shipping the updated client LLM proxy transport will break live AI cards for un-upgraded native apps. Mitigate by introducing `/api/v2/bundle` (no platform keys) + `/api/v1/llm/stream`, rotating compromised shared vendor keys after rollout cutover, and requiring client upgrade (`minimum_client_version`).
2. **Cookie Auth vs Native Builds (`SEC-03`)**: Electron (`desktopSecure`) and mobile (`expo-secure-store`) rely on `Bearer` tokens, whereas browsers are exposed via `localStorage`. Support dual mode cleanly on backend: web login sets `HttpOnly; Secure; SameSite=Lax` cookie (`sotto_app` + `sotto_refresh`) paired with strict `Origin` validation on mutating routes, while native clients pass explicit header (`X-Sotto-Client: native`) using `Bearer` tokens in OS secure keychains.
3. **Existing SQLite Databases in Production**: All new tables (`outbox`, `rate_limits`, `schema_migrations`, `company_monthly_spend`) must migrate idempotently against existing SQLite files containing live rows, never resetting `byo_migrated` or existing `spend_caps` / `learned_versions`. Changing `learning_state.review_before_apply` default from `0` to `1` must carefully consider existing orgs that explicitly configured `0` vs uninitialized orgs without a `learning_state` row.
4. **Caddy Live Reload Risk**: Updating `/etc/caddy/Caddyfile` via `deploy/install.sh` must be validated with `caddy validate` before reload; failing to exclude `/api/v1/recordings/*` from the `64KB` body cap continues to fail uploads silently on client apps (`recording_put`).
5. **Dual-Engine Parity During Transition**: Until live LLM execution moves server-side or Python demo code is retired, changing `seed/prompts/*.md` variables must check both `sotto_worker` and `@sotto/app`/`packages/engine` (`cloudCompat.ts`, `session.ts`) in CI.

---

## 15. Final Assessment

AGN Sales Shield has strong foundational engineering hygiene in isolated pockets—CI enforces strict `mypy`, `ruff`, `biome`, boundary guards (`scripts/check_boundaries.py`), bundle budgets, `gitleaks`, and 90% worker coverage floors; passwords use `scrypt` with timing-safe dummy checks; secrets at rest use AES-256-GCM; and `cloud/bootstrap/fetch.py` demonstrates mature SSRF engineering.

However, the system's **macro-level security and runtime boundaries have fractured** as features evolved rapidly across Rounds 1–4 (`D-022`, `D-059`, `D-095`, `L6`):
- **Critical immediate risks**—delivering raw paid platform keys to self-signup clients (`SEC-01`) and allowing tenant-triggered cloud SSRF to localhost/internal networks (`SEC-02`)—must be contained **before onboarding untrusted tenants**.
- **Operational blockers**—Caddy `64 KB` caps breaking uploads/owner fonts (`QUAL-02`), proxy IP blindness locking out all users on shared `127.0.0.1` (`SEC-05`), `localStorage` tokens under `CORS: *` (`SEC-03`), `last_escalation_new` concurrency race (`QUAL-01`), and rep prompt-poisoning (`SEC-04`)—directly undermine reliability and security even for trusted early customers.

Executing the phased remediation plan in `IMPLEMENTATION_AGENT_PROMPT.md` will restore server-side trust enforcement, eliminate production deployment drift, fix confirmed functional defects, and position the codebase for clean scaling without an unnecessary rewrite.
