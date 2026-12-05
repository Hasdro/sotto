# Implementation Agent Execution Brief — AGN Sales Shield (`sotto`) Remediation Plan

You are the **Implementation Engineer** executing the audit remediation documented in `CODEBASE_ENGINEERING_AUDIT.md` in `/Users/hasan/Documents/GitHub/sotto`.

**Operating Principle — Zero Open Decisions**: Every architectural choice, table DDL, route path, wire schema, boundary constraint, and existing-test adjustment is pre-decided below. Execute **Phase 0 -> Phase 4** sequentially in small, test-first slices without inventing alternative designs or weakening any repository guardrail.

---

## 1. Repository Context, Contracts & Non-Negotiable Constraints

### Active Architecture Summary
- **Backend**: Starlette (`1.9.0`) + Uvicorn (`0.54.0`, `proxy_headers=True`, `forwarded_allow_ips=env.get("SOTTO_TRUSTED_PROXY", "127.0.0.1")` in `cloud/__main__.py:211-218`) + single-file SQLite (`WAL`, `foreign_keys=ON`) in `apps/agent-worker/sotto_worker/cloud/`.
- **Error Envelope (`cloud/app.py:454-535`)**: Exceptions raise `CloudError(code, message)` mapped via `STATUS` to `JSONResponse({"error": message, "code": code}, status_code=...)`.
  - Unknown codes default to `400 BAD_REQUEST`. Currently mapped keys: `forbidden` (403), `not_found` (404), `email_taken` (409), `too_large` (413), `no_seats` (409), `plan_blocked` (402), `taken` (409), `in_flight`/`in_progress` (409), `rate_limited` (429), `too_few_ratings` (409), `not_rateable` (422), `unavailable` (503). Add `"conflict": HTTPStatus.CONFLICT` if raising `"conflict"`.
- **Frontend & Engine**: Expo / React Native + TypeScript (`6.0.3`, `strict` + `noUncheckedIndexedAccess`) in `apps/app/`, backed by client call engine `packages/engine/src/` and shared schemas `packages/shared/`.
- **Desktop & Extension**: Electron (`apps/desktop/main.cjs`, `preload.cjs`, `secure-store.cjs`, `crash-safety.cjs`) and Chrome MV3 (`apps/extension/static/`).
- **Proxy / Deploy**: `deploy/install.sh` (systemd + Caddy) and `deploy/caddy/salesshield.caddy`.
- **Unattached `supabase/`**: PostgreSQL migrations + pgTAP (`supabase/`) are NOT wired to runtime traffic. Keep `supabase/` + `scripts/db-test.sh` passing cleanly and formalize status via ADR in Task 4.3.

### Hard Constraints (Verified Against `scripts/check_boundaries.py` & `CONSTRAINTS.md`)
1. **Strict Multi-Tenant Isolation**: Every company-scoped table MUST scope by `company_id` (`who.company`), enforce role server-side (`who.require(...)`), and never trust `company_id`, `user_id`, or `role` from client request JSON.
2. **Confidentiality of Platform Credentials**: Vendor keys (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GROQ_API_KEY`, `GEMINI_API_KEY`, `DEEPSEEK_API_KEY`, `OPENROUTER_API_KEY`, `ASSEMBLYAI_API_KEY`, `SPEECHMATICS_API_KEY`, GitHub/Zoho/SMTP/Vault secrets) must NEVER be logged, returned in responses, or sent to browser/untrusted clients after Phase 1.2. Never read/modify `.env*` files; document new env vars only in `.env.example` with empty values.
3. **Boundary Script Rules (`scripts/check_boundaries.py`) — Violations Fail CI**:
   - **No SDK imports outside adapters**: Python `openai`, `anthropic`, `groq`, `assemblyai`, `speechmatics`, `deepgram`, `resend`, `google.genai`, `litellm`, etc. may ONLY be imported inside `apps/agent-worker/sotto_worker/adapters/` (or `supabase/functions/_shared/adapters/`). Cloud routes MUST go through `sotto_worker/adapters/factory.py` (`make_llm`, etc.), NEVER importing vendor SDKs in `cloud/app.py`.
   - **No hardcoded model names** outside `seed/models/`, `adapters/`, lockfiles, and tests.
   - **No `"You are ..."` prompt strings** inside code under `apps/agent-worker/`, `packages/shared/`, or `supabase/` (keep prompts in `seed/prompts/`).
   - **No raw `#hex` color literals** in non-test files under `apps/app/` (use `@sotto/ui` tokens).
   - **`apps/app` never imports `sotto_worker`** and never holds provider key env names in code/config.
   - **Zero untracked suppressions or skipped tests**: `# type: ignore`, `@ts-ignore`, `@ts-expect-error`, `# pragma: no cover`, `biome-ignore`, `eslint-disable`, `.skip`, `.only`, `pytest.mark.skip*` are REJECTED by `check_boundaries.py` unless the line cites a valid `T-NNN` ID in `docs/TRACKER.md`. Furthermore, `apps/agent-worker/tests/conftest.py:13-23` fails the entire pytest run if **any** test is skipped or xfailed.
4. **Electron Packaging Rule (`apps/desktop/test/packaged-files.test.cjs`)**:
   - Every local file loaded via `require("./...")` in `main.cjs`, `preload.cjs`, or `crash-safety.cjs` (and any JSON asset loaded at runtime like `redaction.json`) MUST be declared in `apps/desktop/package.json` `build.files`.
5. **Coverage & Bundle Floors (`CONSTRAINTS.md`, `apps/agent-worker/pyproject.toml`)**:
   - `pytest` + `scripts/check_coverage.py`: **>= 90%** combined statement+branch coverage overall AND **>= 90%** in `sotto_worker/pipeline/`, `router/`, `adapters/`.
   - `packages/engine`: maintain coverage thresholds in `packages/engine/vitest.config.ts`.
   - `scripts/check_bundle_size.py apps/app/dist`: web export total gzipped JS **<= 700 KB** (`T-044`). Do NOT add heavy npm runtime dependencies to `apps/app` or `packages/engine`.
6. **Database Backward Compatibility**: All SQLite migrations MUST be idempotent (`CREATE TABLE IF NOT EXISTS`, `ALTER TABLE` guarded cleanly) against populated production DBs—never drop user tables or reset `company_byo`, `spend_caps`, `platform_keys`, or `learned_versions`.

---

## 2. Phased Remediation Plan

### Phase 0 — Immediate Containment (Stop Critical Exposure & Broken Prod Config)

#### Task 0.1 — Eliminate Cloud-Side SSRF in `local_models` (`SEC-02`)
- **Pre-Decided Design**: **The browser/desktop client probes localhost/LAN endpoints directly; the cloud backend NEVER performs outbound HTTP requests to `base_url`.**
- **Exact Files**:
  - `apps/agent-worker/sotto_worker/cloud/routing/local_models.py` (`_is_forbidden_ip`, `_check_hostname`, `validate_local_url`, remove server HTTP I/O from `probe_local_endpoint`, `save_user_endpoint`)
  - `apps/agent-worker/sotto_worker/cloud/app.py` (`local_models_test`, `local_models_put`)
  - `apps/app/lib/localModels.ts` (`testLocalEndpoint`, `saveLocalEndpoint`)
  - `apps/app/app/settings.tsx` (`LocalModelsPanel`)
  - Tests: `apps/agent-worker/tests/cloud/test_local_models.py`, `apps/agent-worker/tests/cloud/test_platform_fixes.py:415-422`
- **Concrete Implementation**:
  1. **Remove Server HTTP Probing**: Delete `httpx.AsyncClient` network calls from `probe_local_endpoint` in `cloud/routing/local_models.py`. Update `POST /api/v1/local-models/test` (`app.py:1325-1352`) to return `HTTPStatus.GONE` (`{"code": "client_probe_required", "error": "probe local models directly from the client device"}`) OR (preferred to preserve client/server contract symmetry without breaking REST flow) accept client-measured probe telemetry `{ kind, base_url, live_opt_in, reachable: bool, measured_ms: int | None, detail?: str }` and perform **zero outbound network requests** from Python!
     - **Important**: In **both** cases, delete all `httpx.AsyncClient` / socket probing from `local_models.py` (`probe_local_endpoint` must make zero connections), update `test_local_models.py` + `test_platform_fixes.py:416-422` accordingly, and clamp server-stored `measured_ms` to `0 <= int(ms) <= 60_000`.
  2. **Harden `validate_local_url` & `_check_hostname` (`local_models.py:90-141`)**:
     - Allow only `http` or `https` scheme, reject `username`/`password`/query/fragment/path traversal, require explicit hostname.
     - If hostname looks numeric/IP-like or isn't `localhost`, validate via `ipaddress.ip_address(host)` ONLY when `str(ip_obj) == host` (rejects octal `0177.0.0.1`, hex `0x7f000001`, integer `2130706433`).
     - If hostname is a LAN DNS name (`!= "localhost"` and not an IP literal), require strict RFC1123 label format (`<= 253` chars), and inside `_check_hostname`: NEVER silently swallow `socket.gaierror`/`OSError` without handling — wait: since server no longer connects to `base_url`, restrict DNS resolution failure suppression only where valid hostnames are saved for remote LAN machines, OR validate strictly against link-local (`169.254.0.0/16`, `fe80::/10`), multicast, and public IPs on literal IPs while keeping `"localhost"` and LAN `.local` / RFC1918 IPs allowed. Specifically block `ip_obj.is_link_local` (`169.254.169.254` IMDS!) in `_is_forbidden_ip`: update line 99 to `return ip_obj.is_link_local or not (ip_obj.is_loopback or ip_obj.is_private)`. (Note: in Python `ipaddress`, `169.254.169.254.is_private` is `True`! Checking `ip_obj.is_link_local` BEFORE `is_private` is CRITICAL because `is_private` alone allows cloud IMDS `169.254.169.254`!).
  3. **Client-Side Probe (`apps/app/lib/localModels.ts`)**:
     - Update `testLocalEndpoint(kind, baseUrl, liveOptIn)`: validate scheme `http://` or `https://` + loopback/LAN host on client; measure latency using `fetch` + `AbortController` (5000 ms timeout):
       - First `GET ${cleanBase}/models` (`kind === "text"`) or `GET ${cleanBase}/health` (`kind === "stt" | "tts"`).
       - For `kind === "text"`, follow with minimal timed `POST ${cleanBase}/chat/completions` (`model` from `/models` or `"default"`, `max_tokens: 8`, `temperature: 0`, minimal message `"Reply with OK"`), recording `measuredMs = Math.round(performance.now() - t0)` and `meetsR1 = reachable && measuredMs <= 1500`.
     - Persist the result via `PUT /api/v1/local-models` (`{ kind, base_url, live_opt_in, reachable, measured_ms }`).
     - Update `app.py:1355-1390` (`local_models_put`) to accept optional validated client telemetry `{ reachable: bool, measured_ms: int | None }` and persist `BenchmarkResult` directly (`meets_r1 = reachable and measured_ms is not None and measured_ms <= 1500`). Note Electron `apps/desktop/main.cjs:62` already allows `connect-src ... http://127.0.0.1:* http://localhost:*`.
- **Acceptance & Regression Tests**:
  - New `tests/cloud/test_local_models_ssrf.py` (or inside `test_local_models.py`): monkeypatch `httpx.AsyncClient` / `socket.create_connection` to raise `AssertionError("unexpected outbound network")` and hit `POST /api/v1/local-models/test` & `PUT /api/v1/local-models` with `http://127.0.0.1:2019`, `http://0177.0.0.1/`, `http://169.254.169.254/latest/meta-data`, `http://10.0.0.5:8080` — assert zero network attempts leave the server and `169.254.169.254` + `0177.0.0.1` return `422`/`400`.
  - Add Jest unit test in `apps/app/lib/` for client `testLocalEndpoint` (reachable <= 1500 ms, slow > 1500 ms, unreachable network error).

#### Task 0.2 — Fix Self-Signup `pending_signup` Bypass (`SEC-01` Containment)
- **Pre-Decided Design**: Self-signups (`POST /api/v1/auth/signup`) MUST enter the owner approval queue (`signups` with `approved_at IS NULL`) just like Zoho Forms signups (`test_signup.py`), blocking access to platform keys (`bundle`) and platform STT tokens until approved via `POST /api/owner/signups/{id}/approve`. Zoho Billing CRM (`create_company_from_crm`) stays immediately approved since billing/webhook secret verified the customer.
- **Exact Files**:
  - `apps/agent-worker/sotto_worker/cloud/store.py` (`CloudStore.signup`)
  - `apps/agent-worker/sotto_worker/cloud/owner/platform.py` (`signup` at lines 2015-2067, `pending_signup`, `approve_signup`)
  - Tests: `apps/agent-worker/tests/cloud/conftest.py`, `apps/agent-worker/tests/cloud/test_signup.py`
- **Concrete Implementation**:
  1. Ensure `signups` table exists cleanly in startup schema (`store.py` / Task 3.1 migrations — currently `signups` DDL lives in `owner/platform.py:147`!). Make sure `store.py` initializes `signups` before `CloudStore.signup` can run even if `platform` routes aren't mounted.
  2. Update `CloudStore.signup(..., phone: str = "", require_approval: bool = True)` (`store.py:784-819`): when `require_approval=True`, inside the **same `with self._tx() as db:` transaction**, insert into `signups(id, email, company_id, company_name, name, phone, ip, created_at, approved_at)` with `approved_at = NULL`.
  3. Update `platform.signup` (`owner/platform.py:2040-2067`) so it passes `phone=phone[:40]` into `store.signup(..., require_approval=True)` cleanly (removing the redundant second `with store._tx()` insert on line 2052!).
  4. Verify `CloudStore.effective_key`, `CloudStore.key_sources`, and `CloudStore.keys_for_call` return `{}` / `None` for any `company_id` where `platform.pending_signup(self, company_id)` is `True` (keeping `POST /api/v1/stt-token/*` returning `400 no_key` as asserted by existing `test_signup.py:171`, and `GET /api/v1/bundle` returning `keys == {}` and `key_status == {}` as asserted by `test_signup.py:168-169`).
  5. **Test Fixture Coordination (`apps/agent-worker/tests/cloud/conftest.py:61-81`)**: Update `sign_up` fixture signature to `def go(company="Acme", email="admin@acme.test", *, approved: bool = True, **device)`: when `approved=True`, set `approved_at = now_ms()` on the `signups` row inside the fixture (simulating an owner-approved org so the ~60 existing test modules testing post-approval isolation/billing/learning keep passing without false noise), while setting `approved=False` allows explicit pending-signup tests!
- **Acceptance & Regression Tests**:
  - Add `test_self_signup_withholds_platform_keys_and_stt_until_owner_approves` in `tests/cloud/test_signup.py`: call `POST /api/v1/auth/signup` directly, confirm row appears in `GET /api/owner/signups` with `approved_at is None`, confirm `GET /api/v1/bundle` returns `keys == {}` and `key_status == {}`, confirm `POST /api/v1/stt-token/assemblyai` returns `400` without calling minter, then `POST /api/owner/signups/{id}/approve`, and confirm approval unblocks STT token minting.

#### Task 0.3 — Fix `learning` Organization Prompt Poisoning (`SEC-04`)
- **Pre-Decided Design**: `learning_state.review_before_apply` defaults to `1` (`True`) for all newly initialized organizations; **non-admin** calls to `POST /api/v1/learning/proposals` NEVER activate company-wide instructions regardless of toggle (`status` forced to `"pending"`); both `rate()` and `propose()` validate that `call_id` exists and belongs to `(who.company, who.user_id)`.
- **Exact Files**:
  - `apps/agent-worker/sotto_worker/cloud/learning/store.py` (`SCHEMA` line 61, `rate` lines 99-138, `propose` lines 266-330, `state` helper reading `review_before_apply`)
  - Tests: `apps/agent-worker/tests/cloud/test_learning.py`, `apps/app/features/learning/instructions.test.tsx`, `apps/app/__tests__/platform-fixes.test.ts` (verify defaults if tested)
- **Concrete Implementation**:
  1. In `learning/store.py:61`: change `review_before_apply INTEGER NOT NULL DEFAULT 1`, and in the state reader (where missing `learning_state` row defaults behavior), return `True` when no `learning_state` row exists for `company_id`. (Do NOT overwrite existing rows where an admin explicitly saved `review_before_apply = 0`, though non-admins still cannot auto-apply—see rule 2.)
  2. Add helper `_require_own_call(db, who, call_id)` inside `LearningStore`: verify `SELECT 1 FROM call_starts WHERE company_id=? AND user_id=? AND call_id=? UNION SELECT 1 FROM usage WHERE company_id=? AND user_id=? AND call_id=?`. If missing, raise `CloudError("not_found", "unknown call")`. Call `_require_own_call` inside `rate()` (for non-delete updates as well as deletes) AND inside `propose()`.
  3. Inside `LearningStore.propose`: set `status = "pending" if (who.role != "admin" or review_on) else "applied"`. Thus ONLY an `admin` (either when `review_before_apply=False` or via explicit `POST /api/v1/learning/versions/{v}/approve`) can activate org-wide instructions. Keep per-agent style rules inside `cloud/memory` (`agent` scope).
  4. **Test Updates**: Update `apps/agent-worker/tests/cloud/test_learning.py` so helper `_rate` / call tests register a real call (`POST /api/v1/calls/start` or `usage`) before rating, and update `test_instructions_need_three_ratings_and_obey_the_caps` / `test_edit_reorder_disable_delete_and_revert` to test explicit admin approval before verifying `bundle["learned"]` updates (while keeping assertion that `agent` proposal lands in `"pending"` even if `review_before_apply` is toggled off!). Also update `apps/app/app/admin/instructions.tsx:200` fallback `data?.review_before_apply ?? true` and `instructions.test.tsx` default fixture to `true`.
- **Acceptance & Regression Tests**:
  - `agent` rating/proposing with a fake `call_id` returns `404 not_found`.
  - `agent` with 3 real ratings on their own call calling `POST /api/v1/learning/proposals` gets `201` with `status == "pending"` EVEN IF an admin set `review_before_apply=False`, and `GET /api/v1/bundle` for colleagues does NOT contain the unapproved instructions until an `admin` calls `/approve`.

#### Task 0.4 — Fix Caddy Production Deployment Configuration (`QUAL-02`, `SEC-11`)
- **Pre-Decided Design**: Parameterize Caddy from one canonical template (`deploy/caddy/salesshield.caddy` / template in `deploy/caddy/`) sourced by `deploy/install.sh`, fix route body size limits, unblock owner fonts & issue screenshots on owner origin, disable `/downloads/*` directory indexing, and inject trusted `X-Real-IP`.
- **Exact Files**:
  - `deploy/install.sh` (lines 152-197)
  - `deploy/caddy/salesshield.caddy` (ensure aligned headers/no-browse behavior)
  - `apps/agent-worker/sotto_worker/cloud/app.py` (allow owner origin to use screenshot upload cleanly — see step 3 below)
- **Concrete Implementation**:
  1. On `$SOTTO_DOMAIN` block in Caddyfile: **remove** server-wide `request_body { max_size 64KB }`; replace with ordered `handle` blocks:
     - `handle /downloads/* { root * /var/www; header Content-Disposition attachment; file_server }` (**no `browse`**).
     - `handle /api/v1/recordings/* { request_body { max_size 125MB }; reverse_proxy 127.0.0.1:$PORT { header_up X-Real-IP {remote_host} } }`
     - `handle /api/v1/issue-attachments { request_body { max_size 6MB }; reverse_proxy 127.0.0.1:$PORT { header_up X-Real-IP {remote_host} } }`
     - `handle /api/v1/company/email/attachments* { request_body { max_size 6MB }; reverse_proxy 127.0.0.1:$PORT { header_up X-Real-IP {remote_host} } }`
     - `handle /api/v1/company/dna* { request_body { max_size 128KB }; reverse_proxy 127.0.0.1:$PORT { header_up X-Real-IP {remote_host} } }`
     - `handle /api/v1/llm/stream { request_body { max_size 256KB }; reverse_proxy 127.0.0.1:$PORT { flush_interval -1; header_up X-Real-IP {remote_host} } }` (**Note `flush_interval -1`** so Caddy streams SSE chunks immediately without buffering!)
     - `handle { request_body { max_size 64KB }; reverse_proxy 127.0.0.1:$PORT { header_up X-Real-IP {remote_host} } }`
  2. On `${SOTTO_OWNER_ORIGIN#https://}` block in Caddyfile:
     - Change `@app not path /owner /owner/* /api/owner/* /assets/fonts/* /api/owner/issue-attachments` (`respond @app 404`), and add:
       - `handle /api/owner/issue-attachments { request_body { max_size 6MB }; reverse_proxy 127.0.0.1:$PORT { header_up X-Real-IP {remote_host} } }`
       - `handle { request_body { max_size 64KB }; reverse_proxy 127.0.0.1:$PORT { header_up X-Real-IP {remote_host} } }`
  3. **Backend Pitfall Check (`cloud/app.py:1715-1735`, `owner.js:1185`, `company.js:350`)**:
     - Look at `owner_route(fn, *, mutating=False)` at `cloud/app.py:1730`: when `mutating=True`, it currently rejects non-`application/json` content types!
     - Mount `Route("/api/owner/issue-attachments", owner_attachment_upload, methods=["POST"])` reusing `attachment_upload` with `owner_host_ok`, `OWNER_COOKIE` owner check, and `owner_origin_ok` CSRF check **WITHOUT** the `"application/json"` check (allow binary image `Content-Type`), OR add `expect_json: bool = True` parameter on `owner_route(..., mutating=True, expect_json=False)`. Update `cloud/owner/owner.js` and `cloud/owner/company.js` (`#issueShot` uploader) to POST to `/api/owner/issue-attachments`! (Notice `attachment_get` URL returned by `attachment_upload` still points to `${config.public_origin}/api/v1/issue-attachments/{token}` so GitHub issues resolve publicly!).
- **Acceptance & Regression Tests**:
  - Update/add shell/Python config test rendering the Caddyfile from `deploy/install.sh` and validating route matchers (`/assets/fonts/`, `/api/v1/recordings/`, `/api/owner/issue-attachments`, `flush_interval -1`, absence of `file_server browse`); run `caddy validate` when `caddy` binary is available.
  - Add Python cloud test verifying `POST /api/owner/issue-attachments` on `owner_origin` succeeds with `image/png` + valid `origin` header, and rejects mismatched `origin` with `403`.

---

### Phase 1 — Core Security & Proxy Architecture

#### Task 1.1 — Trusted Proxy IP Extraction & Persistent Auth Rate Limiting (`SEC-05`, `SEC-08`)
- **Pre-Decided Design**: Reuse existing `SOTTO_TRUSTED_PROXY` env var (`cloud/__main__.py:217`, default `"127.0.0.1"`, also trust `"::1"` or comma-separated CIDRs), persist security-critical rate limiters in SQLite `rate_limits`, eliminate low shared `total` caps that enable global DoS, and bound `HourLimit`.
- **Exact Files**:
  - `apps/agent-worker/sotto_worker/cloud/app.py` (`CloudConfig`, `ip_of`, `ip_key`, `RateLimit`, limiter instances lines 228-256)
  - `apps/agent-worker/sotto_worker/cloud/store.py` (or `cloud/ratelimit.py` imported by `app.py` — keep `store.py` smaller!)
  - `apps/agent-worker/sotto_worker/cloud/bootstrap/routes.py` (`HourLimit`)
  - `apps/agent-worker/sotto_worker/cloud/__main__.py` (pass `trusted_proxies` into `CloudConfig`)
- **Concrete Implementation**:
  1. Add `trusted_proxies: tuple[str, ...] = ("127.0.0.1", "::1")` on `CloudConfig` (populated in `__main__.py` from `env.get("SOTTO_TRUSTED_PROXY", "127.0.0.1,::1")`). Parse networks via `ipaddress.ip_network(entry, strict=False)`.
  2. Update `ip_of(request)` (`cloud/app.py:444-445`):
     - Read `peer = request.client.host if request.client else ""`.
     - Check whether `peer` matches any trusted proxy network. If NOT trusted: ignore all `X-Real-IP` / `X-Forwarded-For` headers and return `peer or "?"`.
     - If trusted: check `X-Real-IP` first (single IP set by Caddy `{remote_host}`); if invalid/absent, scan `X-Forwarded-For` from right to left skipping trusted proxy IPs and return the first valid `ipaddress.ip_address(...)` string, falling back to `peer`.
     - Also update `ip_key(request)` (`app.py:447-452`) to normalize IPv6 via `ipaddress.IPv6Network(f"{ip}/64", strict=False).network_address` cleanly instead of naive string splitting on `":"`.
  3. Create `apps/agent-worker/sotto_worker/cloud/ratelimit.py` with `PersistentRateLimit(store, name, *, per_key: int, window_s: float)` backed by SQLite table:
     ```sql
     CREATE TABLE IF NOT EXISTS rate_limits (
       limiter TEXT NOT NULL,
       key TEXT NOT NULL,
       ts_ms INTEGER NOT NULL
     );
     CREATE INDEX IF NOT EXISTS rate_limits_lookup ON rate_limits(limiter, key, ts_ms);
     ```
     Prune `ts_ms < now - window_ms` inside atomic `_tx()`, expose `.blocked(key)`, `.record(key)`, `.hit(key)` APIs compatible with existing `RateLimit`, plus periodic cleanup of expired rows in `Scheduler`.
  4. Use `PersistentRateLimit` for: `login_limit`, `owner_limit`, `password_limit`, `refresh_limit`, `signup_limit`, `reset_limit`, `reset_client_limit`, `reset_guess_limit`, `otp_limit`, `otp_client_limit`, `otp_guess_limit`, `hook_secret_limit`.
  5. Remove global DoS lockouts on per-IP keys: do **not** fail requests across unrelated IPs due to low `total=50`/`300` caps on `login_limit`, `owner_limit`, `signup_limit`, `refresh_limit` (set deployment safety ceiling like `total=1_000_000` in in-memory limiters and per-key only in `PersistentRateLimit`).
  6. Update `HourLimit` in `bootstrap/routes.py:36-52` to evict empty deques + enforce `OrderedDict` LRU max `10_000` keys matching `RateLimit`.
- **Acceptance & Regression Tests**:
  - New `tests/cloud/test_rate_limits.py`:
    - Proxied requests from `127.0.0.1` with `X-Real-IP: 203.0.113.1` exhaust `login_limit` / `owner_limit`; request from `X-Real-IP: 203.0.113.2` still succeeds (`200`).
    - Untrusted direct client (`client=("198.51.100.5", 1234)` or custom `trusted_proxies=()`) sending spoofed `X-Real-IP` / `X-Forwarded-For` cannot spoof limit bucket.
    - Recreate `create_cloud_app(..., store, seed)` pointing at the same SQLite DB after hitting auth lockout and verify lockout persists.

#### Task 1.2 — Server-Side LLM Proxy & Removal of Raw Platform Keys From Client Bundles (`SEC-01`, `SEC-06`, `ARCH-01`)
- **Pre-Decided Design**: **ALL cloud-hosted / vendor API LLM calls run exclusively through `POST /api/v1/llm/stream` on the Starlette backend.** `GET /api/v1/bundle` NEVER delivers platform or BYO API secret strings (`out["keys"]` is `{}` for updated clients — zero secrets in browser/device payloads!). Only user-configured **local LAN/loopback models** (`bundle.local_model.mode in ("local_live", "local_live_slow_optin")`) invoke OpenAI-compatible HTTP directly from the client device (`key = null`).
- **Exact Files**:
  - **Backend**:
    - `apps/agent-worker/sotto_worker/cloud/app.py` (new route `POST /api/v1/llm/stream`, remove platform keys from `bundle`, shared `httpx.AsyncClient`, update `call_start`/`usage`/`metering`)
    - `apps/agent-worker/sotto_worker/cloud/bundle.py` (`BUNDLE_VERSION = 2` or keep `v: 1` with `keys: {}` — keep `v: 1` and `keys: {}` so `packages/engine/src/__tests__/bundle.json` / `CallBundle` types remain backwards-clean while adding optional `llm_proxy: True` flag!)
    - `apps/agent-worker/sotto_worker/cloud/store.py` (track `usage` + STT minute floor if `usage` missed)
    - `apps/agent-worker/sotto_worker/cloud/metering/store.py` (authoritative `llm_usage_ledger` SQLite table + `record_llm_usage` + incorporate actual LLM + STT cost in `Metering.spend()`)
    - `apps/agent-worker/sotto_worker/adapters/factory.py` (accept optional `http_client` passed into `OpenAILLM` / `AnthropicLLM` / custom OpenAI-compatible adapter; add `"CEREBRAS_API_KEY": "api.cerebras.ai"` to `COMPATIBLE_KEY_HOSTS` so server proxy parity matches `packages/engine/src/adapters/llm.ts:19`!)
  - **TypeScript Engine & App (All 9 Client LLM Call Sites!)**:
    - `packages/engine/src/adapters/llm.ts`: add `ProxyLLMAdapter`, update `hasCredentials(route, keys, keyStatus?, proxyEnabled?)` so stages backed by server `key_status` + proxy mode are treated as `"live"` instead of falling back to `DemoModel`, remove `"anthropic-dangerous-direct-browser-access"` default reliance!
    - `packages/engine/src/types.ts`: add `llm_proxy?: boolean` & `key_status?: Record<string, number>` onto `CallBundle` type cleanly.
    - `packages/engine/src/call.ts` (`buildRuntime`): accept `proxyFactory?: (stage: string, route: StageRoute) => LLMAdapter`; use `proxyFactory` whenever `route.provider !== "fake"` and NOT local endpoint and no explicit `bundle.keys[keyEnv]` override (unit tests with inline `bundle.keys` still work cleanly via `makeLLM` without needing HTTP mocks!).
    - `packages/engine/src/context_intake.ts` (`contextIntakeRouter`): accept same optional `proxyFactory` + `key_status` check!
    - `apps/app/features/call/local.ts`: pass proxy factory bound to current call `call_id` (updated synchronously when `call_started` sets `callId`) and make `registerStart` synchronous/awaited **before** starting `LocalCall` STT/LLM stages (abort on `402` OR `403`, never silently swallow non-`402` server refusals for non-practice live calls!).
    - **Wire `proxyFactory` in the remaining client callers**:
      - `apps/app/features/call/components/ContextChat.tsx` (`contextIntakeRouter`)
      - `apps/app/features/review/FollowUp.tsx:115` (`buildRuntime`)
      - `apps/app/features/settings/dna.ts:321` (`buildRuntime`)
      - `apps/app/features/bootstrap/BootstrapPanel.tsx:87` (`buildRuntime`)
      - `apps/app/lib/cloudCompat.ts:124` (`measure(stage)` — replace `makeLLM(route, b.keys ?? {}, realClock)` with proxy adapter calling `POST /api/v1/llm/stream`!).
- **Exact Server Proxy Contract (`POST /api/v1/llm/stream`, `@app_route`)**:
  1. **Request JSON** (`max_bytes = 256 * 1024`):
     ```json
     {
       "stage": "suggest | suggest_backup | call_state | context_merge | context_intake | summary | quality_judge",
       "call_id": "optional-uuid-required-for-live-call-stages",
       "system": "...",
       "messages": [{"role": "user" | "assistant", "content": "..."}],
       "max_tokens": 300,
       "temperature": 0.2,
       "cacheable_prefix": "optional prefix",
       "settings": {}
     }
     ```
     Validate: `stage` in allowed stage set; `messages` non-empty list (`<= 50` turns, total text bounded); `max_tokens` clamped `1..4096`; `temperature` clamped `0.0..1.5`; `settings` allowlisted keys ONLY (`thinking`, `reasoning_effort`, NEVER allow client to inject `model`, `base_url`, `api_key`, or URLs!).
  2. **Authorization, Entitlement & Spend Gate (Pre-Upstream)**:
     - Reject unapproved self-signups: `if platform.pending_signup(store, who.company): raise CloudError("plan_blocked", "account pending approval")`.
     - Check plan active (`plan_state["can_call"]` for live stages; allow non-call admin utilities like `dna`/`bootstrap` only if `not suspended`).
     - Enforce `require_feature`: `"call_state"` -> `"call_state"`; `"quality_judge"` -> `"call_review"`; `"summary"` -> check caller has at least one of `"call_review"`, `"follow_up"`, `"learned_instructions"`, `"style_memory"`, `"playbook_bootstrap"`, `"ai_knowledge"` (raise `FeatureUnavailable` otherwise); live `"suggest"`/`"suggest_backup"` require an existing `call_starts` row `(who.company, who.user_id, call_id)` and verify `call_id` does not start with `"practice-"`!
     - Enforce per-user rate limit `llm_stream_limit = RateLimit(per_key=120, total=100_000, window_s=60)`.
     - Resolve route cleanly via `effective_routes(store, who.company)` -> reject if `route.provider == "fake"` or local/private `base_url`.
     - Look up key via `store.effective_key(who, key_env, platform_withheld=cap_withheld(who.company))`; distinguish `"company"` BYO key vs `"platform"` key (`key_source`) for spend ledger accounting! If `None` and `cap_withheld`: raise `CloudError("plan_blocked", ...)` (`402`), else `CloudError("no_key", ...)`.
  3. **Streaming SSE Response**:
     - Use Starlette `StreamingResponse(..., media_type="text/event-stream", headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})`.
     - Stream from `make_llm(route, ...).stream(LLMRequest(...))`:
       - Emit `f"data: {json.dumps({'text': chunk.text})}\n\n"` when `chunk.text` is non-empty.
       - Capture `last_usage = chunk.usage` if `chunk.usage is not None`.
     - After stream completion (in `finally` / cleanup using fallback character-based estimate if client aborts mid-stream without final vendor usage event!), emit final `usage` SSE event if completed, `data: [DONE]\n\n`, write `llm_usage_ledger` row + increment `company_monthly_spend` (`cost_usd` calculated via `PriceTable.token_cost` when `key_source == "platform"`, `0.0` when `"company"`), and enqueue spend alert check!
  4. **Eliminate Keys From Bundle & Enforce Real Metering**:
     - In `app.py:1153`: stop calling `store.keys_for_call` -> pass `keys={}` and `llm_proxy=True` into `build_bundle` (`out["keys"] = {}`, `out["llm_proxy"] = True`). Keep `out["key_status"]` intact (contains timestamps/key names, NEVER secret values!).
     - In `Metering.spend()`: compute monthly spend directly from `llm_usage_ledger` (plus STT audio cost from `usage` / `stt_sessions`) so spoofed `POST /api/v1/usage` (`ai_cards=0, duration_s=0`) NEVER erases LLM token costs! Also record `stt_token` mint timestamps per `(company_id, user_id)` so `report_usage` minutes clamp upwards to observed server call span (`call_starts.started_at` -> `now` when active) and cannot report `source="practice"` on a live non-practice `call_id` stored in `call_starts`.
- **Test Updates & New Verification**:
  - Update `test_isolation.py:119`, `test_security.py:30`, `test_spend_enforcement.py:49-89`: assert `bundle["keys"] == {}` (keys NEVER appear in bundle responses!), while verifying `POST /api/v1/llm/stream` enforces BYO tenant isolation (`A`'s BYO key usable only by `A`, `B` gets `no_key` / platform key), respects `cap_withheld` (`402` for platform keys, `200` for BYO keys), and records `llm_usage_ledger` cost even when `POST /api/v1/usage` reports `ai_cards=0`.
  - Add JS/TS tests in `packages/engine/src/adapters.test.ts` and `call.test.ts` covering `ProxyLLMAdapter` SSE parsing (`delta`, `usage`, `[DONE]`) and `buildRuntime` with `{ keys: {}, key_status: { GROQ_API_KEY: 1 }, llm_proxy: true }` producing `"live"` mode via `proxyFactory`!

#### Task 1.3 — Eliminate `localStorage` Token Storage on Web & Harden CORS / CSP (`SEC-03`, `SEC-10`)
- **Pre-Decided Design**:
  - Plain browser web origin (`Platform.OS === "web" && !desktopSecure() && !secureStore() && devicePlatform() === "web"`) authenticates strictly via `HttpOnly; SameSite=Lax; Secure` cookies (`sotto_app`, `sotto_refresh`), storing **ZERO** access/refresh tokens in `localStorage`.
  - Native mobile (`expo-secure-store`), Electron (`desktopSecure` -> OS `safeStorage`), and Chrome extension (`devicePlatform() === "extension"`) continue using `Bearer` tokens (`credentials: "omit"`).
  - CORS uses an explicit origin allowlist (never `*`).
- **Exact Files**:
  - `apps/agent-worker/sotto_worker/cloud/app.py` (`APP_CSP`, `CORS_HEADERS`, `Headers`, `bearer`, `app_route`, `login`, `signup`, `otp_verify`, `refresh`, `logout`, `STT_TOKEN_TTL_S`)
  - `apps/app/lib/cloud.ts` (`readSecret`, `writeSecret`, `request`, `renewNow`, `cloudBlob`, `signIn`, `signUp`, `startCloud`)
  - `packages/engine/src/adapters/stt.ts` (error URL sanitization)
- **Concrete Implementation**:
  1. **Backend Dual Auth & Cookie Support (`cloud/app.py`)**:
     - Define `APP_ACCESS_COOKIE = "sotto_app"` (`Path=/api/v1`, `max_age=ACCESS_TTL_MS // 1000`, `httponly=True`, `secure=config.secure_cookies`, `samesite="lax"`) and `APP_REFRESH_COOKIE = "sotto_refresh"` (`Path=/api/v1/auth/refresh`, `max_age=REFRESH_TTL_MS // 1000`, `httponly=True`, `secure=config.secure_cookies`, `samesite="lax"`).
     - Helper `wants_cookie_auth(request)`: returns `True` when `request.headers.get("x-sotto-transport", "").lower() == "cookie"`.
     - Helper `app_origin_ok(request)`: checks `Origin` header (or `Referer` origin fallback if `Origin` absent on non-GET) equals `config.public_origin.rstrip("/")` (or `own_origin(request)` in local dev when `public_origin` is `None`); reject missing or untrusted `Origin` on **cookie-authenticated mutating requests** (`POST`, `PUT`, `PATCH`, `DELETE`, including `/api/v1/auth/refresh` and `/api/v1/auth/logout`) with `403 origin`.
     - In `app_auth` / `bearer(request)`: if `Authorization: Bearer ...` header is present, return `(principal, via="bearer")`; else read `request.cookies.get(APP_ACCESS_COOKIE)` and return `(principal, via="cookie")` (on failure check `store.ended_reason(token)` consistently). When `via == "cookie"` and `request.method in ("POST", "PUT", "PATCH", "DELETE")`, enforce `app_origin_ok(request)`.
     - In `login`, `signup`, `otp_verify`: when `wants_cookie_auth(request)` is true (check `app_origin_ok(request)` first), strip `"token"` and `"refresh_token"` from the JSON response body (`return {"access_expires_at": ..., "user": ..., "company": ..., "features": ..., "must_change": ...}`) and attach `Set-Cookie` for `APP_ACCESS_COOKIE` & `APP_REFRESH_COOKIE`! In `/api/v1/auth/refresh`: read refresh token from JSON body OR `request.cookies.get(APP_REFRESH_COOKIE)` (if cookie present, require `app_origin_ok`); when `wants_cookie_auth(request)`, rotate cookies on response and omit raw tokens from JSON! In `/api/v1/auth/logout`: revoke bearer or cookie token cleanly AND call `delete_cookie(APP_ACCESS_COOKIE, path="/api/v1")` + `delete_cookie(APP_REFRESH_COOKIE, path="/api/v1/auth/refresh")`.
  2. **Backend Strict CORS Allowlist & CSP (`cloud/app.py:95-120,2505-2537`)**:
     - Add `allowed_origins: tuple[str, ...]` on `CloudConfig` populated from `config.public_origin`, `SOTTO_CORS_ORIGINS` (comma-separated, e.g. Chrome extension origin or Expo dev origin), and `"app://sotto"`. (Default to explicit local origins only when `public_origin is None` in dev.)
     - Remove static `"Access-Control-Allow-Origin": "*"`! Update `Headers` middleware:
       - Only emit `Access-Control-Allow-Origin: <origin>`, `Vary: Origin`, and `Access-Control-Allow-Credentials: true` when `request.headers["origin"]` matches `allowed_origins` (include `"X-Sotto-Transport"` and `"X-Sotto-Client"` in `Access-Control-Allow-Headers`!). Omit `Access-Control-Allow-Origin` for unknown origins, and reject `OPTIONS` from disallowed origins on `/api/v1/*` with `403` (or empty headers).
     - Update `APP_CSP` (`cloud/app.py:95-99`): change `connect-src` from `'self' https: wss:` to:
       `'self' wss://streaming.assemblyai.com wss://*.speechmatics.com http://127.0.0.1:* http://localhost:*` (plus configured `SOTTO_CSP_CONNECT_EXTRA` only if deployment uses self-hosted HTTPS local LAN server).
     - Set `STT_TOKEN_TTL_S = 60` (`cloud/app.py:92`).
  3. **Client Auth Transport (`apps/app/lib/cloud.ts`)**:
     - Define `isWebCookieSession()`: `Platform.OS === "web" && desktopSecure() === null && secureStore() === null && devicePlatform() === "web"`.
     - When `isWebCookieSession()` is true:
       - Refuse writing `SESSION_KEY` to `localStorage` (`writeSecret` returns `false`, `readSecret` returns `null` for `SESSION_KEY`). Keep non-secret `me` + `access_expires_at` under `WEB_HINT_KEY = "sotto.session_hint"` (`{ me, access_expires_at }`) so offline/boot display still works cleanly without any tokens!
       - Always send `"x-sotto-transport": "cookie"` and `credentials: "include"` in `request()`, `cloudBlob()`, `renewNow()`, and `ProxyLLMAdapter`.
       - In `startCloud()`: attempt `loadSession()` when `isWebCookieSession()` (browser sends existing `sotto_app` cookie; if `401`, trigger single-flight `renew()` via `sotto_refresh` cookie!), falling back to `{ status: "signed_out" }` only on server `401` (preserving offline `me` hint behavior per `D-029`).
     - Keep Jest test mocks (`expo-secure-store` mocked in `persistent-login.test.ts` / `cloud-storage.test.ts`, and `sottoDesktop` mock) hitting `secureStore()` / `desktopSecure()` (`isWebCookieSession() === false`) so native & Electron pair tests remain intact, AND add new tests specifically exercising web-browser cookie mode (`localStorage` stays free of `sa_`/`sr_`)!
  4. **STT Query-Param Sanitization (`packages/engine/src/adapters/stt.ts`)**:
     - Before throwing or passing WS errors/notices to handlers or `logEvent`, strip `?query` / `#hash` via `url.origin + url.pathname`.
- **Acceptance & Regression Tests**:
  - `tests/cloud/test_cookie_auth.py`: verify `x-sotto-transport: cookie` login sets `HttpOnly`/`SameSite=Lax` cookies with ZERO `token`/`refresh_token` in JSON body; `/api/v1/bundle` succeeds via cookie; `/api/v1/auth/refresh` rotates cookie; cross-origin `POST` from `https://evil.example` fails `403 origin` and omits `Access-Control-Allow-Origin`.
  - Frontend Jest test (`apps/app/__tests__/web-cookie-auth.test.ts`): sign in under web browser conditions (`secureStore() === null && desktopSecure() === null`), assert `localStorage` contains ZERO `sa_` / `sr_` strings and passes `credentials: "include"` + `x-sotto-transport: cookie`.
  - `packages/engine/src/stt.test.ts`: assert failed STT socket errors redact `token=`/`jwt=` query strings.

#### Task 1.4 — Upload Magic-Byte Validation & Desktop IPC/Protocol Hardening (`SEC-07`, `SEC-09`)
- **Exact Files**:
  - `apps/agent-worker/sotto_worker/cloud/app.py` (`attachment_upload`, `attachment_get`, scheduler prune job)
  - `apps/agent-worker/sotto_worker/cloud/store.py` (`prune_issue_attachments`)
  - `apps/desktop/main.cjs` (`serve`, `mini-last`, `mini-show`, `call-state`)
- **Concrete Implementation**:
  1. **Attachment Hardening (`cloud/app.py:1041-1087`)**:
     - Add `attachment_limit = RateLimit(per_key=10, total=2000, window_s=3600)` checked per `(user_id or owner.user_id)`.
     - Accumulate streamed request chunks into `buf = bytearray()`, checking `len(buf) > ATTACHMENT_MAX_BYTES`.
     - Inspect magic header bytes matching `content_type` strictly:
       - `image/png`: `buf[:8] == b"\x89PNG\r\n\x1a\n"`
       - `image/jpeg`: `buf[:3] == b"\xff\xd8\xff"`
       - `image/gif`: `buf[:6] in (b"GIF87a", b"GIF89a")`
       - `image/webp`: `buf[:4] == b"RIFF" and buf[8:12] == b"WEBP"`
       Reject mismatches with `raise CloudError("invalid", "send a valid PNG, JPEG, WebP or GIF image")`.
     - In `attachment_get`: add `"Content-Security-Policy": "default-src 'none'; sandbox"` and `"Content-Disposition": "inline"`.
     - Register scheduler job `orphan_attachments_prune` (`every_ms = DAY_MS`) calling `store.prune_orphan_issue_attachments(now - DAY_MS)` (`DELETE FROM issue_attachments WHERE created_at < ? AND token NOT IN (...)` where bug report screenshots aren't referencing `/api/v1/issue-attachments/{token}`).
  2. **Electron Protocol & IPC Hardening (`apps/desktop/main.cjs:97-110,251-274,448`)**:
     - In `serve(request)`: wrap `decodeURIComponent(pathname)` in `try { decoded = decodeURIComponent(pathname); } catch { return new Response("not found", { status: 404 }); }`.
     - Add helper `isOwnAppSender(event)` checking `event.sender === mainWin?.webContents || event.sender === miniWin?.webContents` AND `(event.senderFrame?.url ?? "").startsWith(ORIGIN + "/")`.
     - Guard `mini-last` (`if (!isOwnAppSender(event)) return null;`), `mini-show` (`if (event.sender !== mainWin?.webContents && event.sender !== miniWin?.webContents) return;`), and `call-state` (`if (!isOwnAppSender(event)) return { app: null };`).
- **Acceptance & Regression Tests**:
  - `tests/cloud/test_signup_otp_github_bugs.py` or `test_attachments.py`: uploading text/HTML with `Content-Type: image/png` returns `400`; >10 uploads/hr returns `429`; GET returns `Content-Security-Policy: default-src 'none'; sandbox`.
  - `apps/desktop/test/main-ipc.test.cjs` (or unit check): malformed `app://sotto/%ZZ` returns `404` without unhandled rejection; spoofed non-app `sender` cannot invoke `mini-show` or read `mini-last`.

---

### Phase 2 — Concurrency, Reliability & Functional Bugfixes

#### Task 2.1 — Eliminate `CloudStore.last_escalation_new` Shared Mutable State Race (`QUAL-01`)
- **Exact Files**:
  - `apps/agent-worker/sotto_worker/cloud/store.py` (`__init__` line 638, `add_escalation` line 1630-1675)
  - `apps/agent-worker/sotto_worker/cloud/app.py` (`escalation_post` lines 1532-1536)
  - Check all direct callers via `grep -rn "add_escalation\|last_escalation_new" apps/agent-worker/` and update unpack sites cleanly.
- **Concrete Implementation**:
  1. Delete `self.last_escalation_new = False` from `CloudStore.__init__` and `add_escalation`.
  2. Change `CloudStore.add_escalation(...) -> tuple[str, bool]` returning `(item_id, created)` directly from the `_tx()` block (`return str(dup["id"]), False` vs `return esc_id, True`).
  3. Update `escalation_post` (`app.py:1532-1536`): `item, is_new = store.add_escalation(...)` -> trigger manager notification ONLY when `is_new` is `True`. Update all Python test callers that call `store.add_escalation(...)` directly.
- **Acceptance**: Async concurrency test interleaving a duplicate escalation and a new escalation on shared `CloudStore` verifies deterministic `(id, False)` / `(id, True)` and exact single notification queued.

#### Task 2.2 — Atomic Playbook Escalation & Suggestion Claims (`REL-02`)
- **Exact Files**:
  - `apps/agent-worker/sotto_worker/cloud/coaching/store.py` (`CoachingStore.approve` lines 360-389, `CoachingStore.reject` lines 391-408)
  - `apps/agent-worker/sotto_worker/cloud/store.py` (`CloudStore.answer_escalation` lines 1697-1725)
  - `apps/agent-worker/sotto_worker/cloud/app.py` (ensure `"conflict": HTTPStatus.CONFLICT` in `STATUS` if raising `"conflict"`)
- **Concrete Implementation**:
  1. **Add internal helper `CloudStore._insert_playbook_entry(db, who, *, question, answer, ip)`** that executes inside an existing caller `db` transaction (`_tx()`) so other stores (`CoachingStore`, `CloudStore.answer_escalation`) do NOT open a nested `_tx()`! (Python `CloudStore._tx()` opens/commits per call—splitting insert logic out of `add_entry` lets `CoachingStore.approve` run completely inside **one** `_tx()`!).
  2. Refactor `CoachingStore.approve`: inside ONE `with self.s._tx() as db:`, execute:
     ```sql
     UPDATE playbook_suggestions
        SET status='approved', decided_at=?, decided_by=?
      WHERE id=? AND company_id=? AND status='open'
     ```
     Check `if cur.rowcount == 0: raise CloudError("not_found", "no such open suggestion")` FIRST. Then read claimed row (`question`, `answer`, `escalation_id`), call `self.s._insert_playbook_entry(db, who, ...)`, update `playbook_id` + `answer` on `playbook_suggestions`, update `escalations SET status='added' WHERE id=? AND company_id=? AND status='open'`, and write audit log—all in the **same atomic `_tx()`**. Apply the same atomic `WHERE status='open'` `rowcount` guard inside `CoachingStore.reject`.
  3. Refactor `CloudStore.answer_escalation`: move initial escalation `SELECT` **inside** `with self._tx() as db:`. Guard `status`: raise `CloudError("not_found", ...)` if missing; if `add` is True, claim atomically (`WHERE id=? AND company_id=? AND status='open'` -> if `rowcount == 0`, raise `CloudError("conflict", "escalation already resolved")`), insert playbook entry using `self._insert_playbook_entry(db, ...)`, and audit cleanly inside the single transaction.
- **Acceptance**: Concurrent `ThreadPoolExecutor` / `asyncio.gather` test calling `CoachingStore.approve` (and `answer_escalation`) twice on the same ID produces one success (`200`), one `404`/`409`, and **strictly 1** `playbook` row inserted.

#### Task 2.3 — Replace Volatile `asyncio.create_task` Sets With Persistent SQLite Outbox (`REL-01`)
- **Pre-Decided Design**: Replace ALL 4 in-memory task sets (`pending_mail`, `pending_obs`, `pending_welcome`, `pending_resets` in `cloud/app.py`) with a persistent SQLite `outbox` table processed on enqueue (best-effort immediate kick for <1s escalation SLA `R2`) AND retried durably by `Scheduler.tick` using `sotto_worker.outbox.RETRY_SCHEDULE_MS` (`[10_000, 30_000, 60_000, 300_000, 900_000]`), drained gracefully during `lifespan` exit!
- **Exact Files**:
  - New module `apps/agent-worker/sotto_worker/cloud/outbox.py` (`CloudOutbox`)
  - `apps/agent-worker/sotto_worker/cloud/scheduler/runner.py` (`Scheduler.tick`)
  - `apps/agent-worker/sotto_worker/cloud/app.py` (wire handlers, immediate kick + `lifespan` await, remove raw `pending_*` task sets)
- **Concrete Implementation**:
  1. **SQLite Schema (registered in startup migrations Task 3.1 + initialized on `CloudStore`)**:
     ```sql
     CREATE TABLE IF NOT EXISTS outbox (
       id TEXT PRIMARY KEY,
       company_id TEXT,
       kind TEXT NOT NULL,
       idempotency_key TEXT NOT NULL UNIQUE,
       payload_json TEXT NOT NULL,
       status TEXT NOT NULL DEFAULT 'pending', -- pending | sent | failed
       attempts INTEGER NOT NULL DEFAULT 0,
       next_attempt_at INTEGER NOT NULL,
       last_error TEXT NOT NULL DEFAULT '',
       created_at INTEGER NOT NULL,
       sent_at INTEGER
     );
     CREATE INDEX IF NOT EXISTS outbox_due ON outbox(status, next_attempt_at);
     ```
  2. **`CloudOutbox` Operations**:
     - `enqueue(kind, *, idempotency_key, payload, company_id=None, now=...)` using `INSERT OR IGNORE` inside `_tx()` (or caller's `db`).
     - `claim_due(now, limit=25)`: atomically claims pending rows with `next_attempt_at <= now` (or marks `in_flight_until = now + 60_000` / processes sequentially per process via asyncio Lock so rapid double ticks cannot duplicate sends!).
     - Dispatch kinds: `"platform_mail"` (escalation, welcome, OTP, spend alerts), `"scoped_mail"` (`reset` / org scope mailbox), `"obs_call_log"` (`obs_call_logs.publish_call_log`), handling `RETRY_SCHEDULE_MS[attempts]` exponential backoff and marking `status='failed'` once `attempts > len(RETRY_SCHEDULE_MS)`.
  3. **Low-Latency Escalation Timing (`R2`)**:
     - Keep `Scheduler.tick(now)` draining due outbox rows at the start of every tick (`period_s` in `runner.py` can remain `15.0`–`30.0`), **AND** after committing an `enqueue(...)` inside `escalation_post` / `signup` / `reset_request` / `otp_request` / `usage` (`_spawn_call_log`), schedule `app.outbox_kick()` (a tracked asyncio Task set that IS cleanly `await asyncio.gather(*inflight, return_exceptions=True)` inside `lifespan` `finally:` shutdown!). Note: NO `asyncio.sleep()` retries inside memory tasks—on send failure, `CloudOutbox` updates `next_attempt_at = now + RETRY_SCHEDULE_MS[attempt]` in SQLite and returns immediately so restarts never lose retries!
     - Log unhandled errors cleanly instead of silent discard.
- **Acceptance**: Enqueue an escalation email while `mailer` raises transient `RuntimeError` -> inspect SQLite `outbox` confirming `status='pending', attempts=1, next_attempt_at > now` -> recreate `create_cloud_app` on same SQLite DB with working `mailer`, call `scheduler.tick(next_attempt_at + 1)` -> email delivers ONCE with original `idempotency_key` and row becomes `status='sent'`.

#### Task 2.4 — Fix Confirmed Functional & Contract Bugs (`QUAL-03`, `QUAL-04`, `QUAL-05`, `QUAL-06`, `QUAL-07`, `SEC-12`, `REL-04`)
Execute every exact fix below:
1. **`QUAL-03a` (Scheduled Follow-Up User Sender)**:
   - File: `apps/agent-worker/sotto_worker/cloud/scheduler/routes.py:52-55`.
   - Change `email_data.senders(store, who.company)` -> `email_data.senders(store, who.company, who.user_id)`.
   - Add test in `tests/cloud/test_followup_plan.py`: configure per-user SMTP mailbox (`user:<id>`), post `/api/v1/followup/plans` with `prepared.sender = "user"`, assert `201` (currently `400`).
2. **`QUAL-03b` (`cloudCompat.ts` Missing Prompt Variables)**:
   - File: `apps/app/lib/cloudCompat.ts:127-142`.
   - Supply all 18 variables required by `seed/prompts/suggest.md:7-26`: add `"company.dna": b.company.dna?.trim() || "(none)"`, `"company.override_prompt": b.company_addendum?.suggest?.trim() || "(none)"`, `"call.context_brief": "(none)"`, `"call.allowed_verdicts": "SKIP, SAY, TIP, WARNING"`, `"call.recent_cards": "(none)"`.
   - Add test in `apps/app/__tests__/` loading the actual `packages/engine/src/__tests__/bundle.json` `prompts.suggest` and executing `measure()` cleanly without `missing prompt variable(s)`.
3. **`QUAL-03c` (`zoho/webhooks.py` Brief Schema Alignment)**:
   - File: `apps/agent-worker/sotto_worker/cloud/zoho/webhooks.py:250-266` (`ZohoWatch.changed`).
   - Support BOTH production `attached.ts` shape (`{ ..., "crm": { "text": ..., "meeting_id": ..., "deal_id": ..., "person": {"module": ..., "id": ...} } }`) AND legacy top-level shape (`{ "person": {...}, "deals": [...], "meeting": ... }`):
     - Extract `crm_block = old.get("crm") if isinstance(old.get("crm"), dict) else None`.
     - If `crm_block` contains valid `person = crm_block.get("person")`: fetch `fresh = await lookup.build_brief(reader, module, id)`, rebuild `new_crm = {**crm_block, "text": fresh["text"], "deal_id": (fresh.get("deals") or [{}])[0].get("id") or crm_block.get("deal_id")}`, and save `{**old, "crm": new_crm, "refreshed_at": now, "changed": {"module": module}}`.
     - Else fall back to top-level `old.get("person")` merge `{**kept, **fresh, "refreshed_at": now, "changed": {"module": module}}`.
   - Add test in `tests/cloud/test_zoho_watch.py` verifying webhook notification refreshes a `crm.person` brief stored in the `attached.ts` shape while keeping prep fields intact!
4. **`QUAL-05` (`email/render.py` Double Escaping)**:
   - File: `apps/agent-worker/sotto_worker/cloud/email/render.py:45-70`.
   - Refactor `_inline(text)` so Markdown `[label](url)` links (and bold/italic spans if any) are tokenized/matched **before** HTML escaping raw literal text segments—escaping plain text segments ONCE, link `label` ONCE, and safe `url` attribute ONCE!
   - Add unit test in `tests/cloud/test_email.py`: `[Click & Go](https://example.com/?a=1&b=2 "x")` renders `<a href="https://example.com/?a=1&amp;b=2">Click &amp; Go</a>` (never `&amp;amp;`).
5. **`QUAL-06` (`spoken.ts` Odd-Byte PCM Framing)**:
   - File: `packages/engine/src/spoken.ts:355-371` (`AudioPipeline.push`).
   - Add `private carryByte: number | null = null;` (reset in `reset()`/`clear()`). Prepend carried byte if present, slice `evenLen = bytes.byteLength - (bytes.byteLength % 2)`, copy aligned bytes into `Int16Array`, save trailing byte in `this.carryByte` if `bytes.byteLength % 2 === 1`.
   - Add unit test in `packages/engine/src/spoken.test.ts`: `push(new ArrayBuffer(3))` followed by `push(new ArrayBuffer(5))` yields 4 Int16 samples with zero `RangeError`.
6. **`QUAL-04` (`outbox.ts` `"safety_error"` Sinkhole)**:
   - **Pre-Decided Design**: Remove `"safety_error"` auto-enqueueing from `apps/app/lib/outbox.ts` (`lines 220-223`, `registerCriticalHook`) because `apps/app/lib/obs.ts:160-188` (`persistCriticalLocal`) ALREADY persists critical error logs cleanly into capped local storage (`SAFETY_STORAGE_KEY`, `5 MB` / `7 days` / `SAFETY_MAX_ITEMS`) + Electron disk log! Remove dead import if `registerCriticalHook` has no other caller, check `__tests__/` for any `"safety_error"` test expectations and update to assert `outbox` reserves its 200 slots strictly for queued user actions (`usage`, `intelligence_signals`, `call_brief`).
7. **`QUAL-07`, `PERF-05`, `REL-04` (Lifecycle, Logging & Brief Retry)**:
   - `apps/app/features/call/useCallSession.ts:142-152`: hold latest `bundle` in a `useRef` used inside `connectLocal` / call start rather than putting mutable `bundle` in the `useEffect` teardown dependency array so mid-call cloud refreshes NEVER invoke `b.close()`. (Still respect initial availability/sign-out/enabled transitions cleanly.) Add regression test in `apps/app/features/call/useCallSession.test.tsx`.
   - `apps/app/features/crm/attached.ts:308-312` & `apps/app/lib/outbox.ts`: replace `.then(() => {}, () => {})` on `saveCallBrief` with `.catch(() => { logEvent("crm.brief", "save_failed", { level: "warn", callId }); enqueue("call_brief", { callId, brief }, { dedupeKey: `brief:${callId}` }); })` and register `"call_brief"` outbox sender calling `saveCallBrief`.
   - `apps/agent-worker/sotto_worker/cloud/app.py:417-418` (`_coach_fetch_meetings`): log `except Exception as err: config.log(f"coach calendar fetch failed: {type(err).__name__}")` before returning `[]`.
   - `apps/agent-worker/sotto_worker/cloud/store.py:1921` (`report_usage`): track/expose `duplicate: bool` internally and ensure idempotent retries don't double-enqueue coach review or alerts.
8. **`SEC-12` (`coach` Manager Scoping & Transcript Validation)**:
   - `apps/agent-worker/sotto_worker/cloud/coach/store.py:309-315` (`get_game_plan_for_user`): enforce `coaching_team` scope when `who.role == "manager"`—if rows exist in `coaching_team` for `(who.company, who.user_id)`, only return the game plan when `row["user_id"] == who.user_id` OR `row["user_id"]` is in the manager's assigned agents (`admin` sees all in company; unassigned manager sees agents/self per `CoachingStore._people`).
   - `apps/agent-worker/sotto_worker/cloud/coach/routes.py:268-274` (`review_complete`): validate `len(raw_tr) <= 1000`, each item has `isinstance(x.get("speaker"), str) and x["speaker"] in ("customer", "agent")`, and `isinstance(x.get("text"), str) and len(x["text"]) <= 4000`, raising `CloudError("invalid", ...)` on violation.
   - Add tests in `tests/cloud/test_coach.py`.

---

### Phase 3 — Performance & Database Hygiene

#### Task 3.1 — Remove `ensure_schema()` DDL From Request Paths (`PERF-01`, `ARCH-05`)
- **Exact Files**:
  - New `apps/agent-worker/sotto_worker/cloud/migrations.py` (`apply_migrations(db, extra_schemas)`)
  - `apps/agent-worker/sotto_worker/cloud/store.py` (`CloudStore.__init__`)
  - `apps/agent-worker/sotto_worker/cloud/obs/store.py`, `cloud/routing/local_models.py`, `cloud/{learning,coaching,memory,intelligence,metering,cards,coach,email,gallabox,bootstrap,export}/`
- **Concrete Implementation**:
  1. Create SQLite migration ledger table `schema_migrations(version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)` inside `cloud/migrations.py`.
  2. Consolidate ALL table/index creation (`store.py`, `signups`, `rate_limits`, `outbox`, `llm_usage_ledger`, `company_monthly_spend`, plus `obs`, `routing`, `learning`, `coaching`, `memory`, `intelligence`, `metering`, `cards`, `coach`, `email`, `gallabox`, `bootstrap`, `export`, `scheduler`) into ordered idempotent startup migrations executed **ONCE** during `CloudStore.__init__` (using idempotent `CREATE TABLE IF NOT EXISTS` + guarded `ADDED_COLUMNS` checks so existing DBs upgrade seamlessly without resetting data).
  3. **Delete** every `ensure_schema(store)` call inside HTTP read/write query helpers (`obs/store.py`, `routing/local_models.py:57,191,443`, `export/routes.py:29,38`, `gallabox/webhook.py:74`).
- **Acceptance**: Profiling/SQLite trace test asserting **0** `BEGIN IMMEDIATE` / `CREATE TABLE` statements execute during `GET /api/v1/bundle`, `GET /api/v1/local-models`, `POST /api/v1/usage`, or `POST /api/v1/obs/call-logs`.

#### Task 3.2 — DB Locking, `busy_timeout`, Thread Offloading, Shared HTTP Pool & Incremental Spend (`PERF-02`, `PERF-03`, `PERF-04`, `REL-03`)
- **Exact Files**:
  - `apps/agent-worker/sotto_worker/cloud/store.py` (`__init__`, `_q`, `_tx`, `close`)
  - `apps/agent-worker/sotto_worker/cloud/app.py` (`login`, `owner_login`, `signup`, `change_password`, `mint_stt_token`, `list_models`, `attachment_upload`, `lifespan`)
  - `apps/agent-worker/sotto_worker/cloud/metering/store.py` (`Metering.spend`, `record_llm_usage`)
  - `apps/agent-worker/sotto_worker/cloud/coaching/store.py` (`signals`)
  - `apps/agent-worker/sotto_worker/cloud/github.py` (`test_repo`, `create_issue`)
- **Concrete Implementation**:
  1. Add `db.execute("PRAGMA busy_timeout=5000;")` inside `CloudStore.__init__` AND on any read-only connection opened against SQLite.
  2. **Separate Read Connections (`_q`) From Write Lock (`_tx`)**: Under WAL mode, track a thread-local read connection (`PRAGMA query_only=ON; PRAGMA busy_timeout=5000;`, closed cleanly in `CloudStore.close()`) for pure `SELECT` queries (`_q`), reserving `self._lock` + `BEGIN IMMEDIATE` strictly for write transactions (`_tx`)! Note: ensure in-memory `:memory:` test DBs (if any) fall back cleanly when URI sharing isn't active (`tmp_path / "cloud.db"` file DBs in `conftest.py` work seamlessly with WAL!).
  3. **Offload Blocking CPU Crypto (`scrypt`)**: Convert `store.check_login` / `store.change_password` / `signup` password hashing & verification inside async Starlette handlers (`login`, `owner_login`, `signup`, `change_password`, `team_post`) to `await asyncio.to_thread(...)`. Ensure SQLite reads/writes inside threaded crypto never race (verify password on hash string read from DB BEFORE writing session row cleanly!).
  4. **Incremental `company_monthly_spend` (`PERF-03`)**:
     ```sql
     CREATE TABLE IF NOT EXISTS company_monthly_spend (
       company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
       month TEXT NOT NULL,
       usd_total REAL NOT NULL DEFAULT 0.0,
       updated_at INTEGER NOT NULL,
       PRIMARY KEY (company_id, month)
     );
     ```
     Update incrementally inside `_tx()` when `llm_usage_ledger` or `usage` commits (plus helper `recompute_month(company_id, month)` triggered lazily or on startup if row absent so pre-existing historical rows initialize accurately without missing prior spend!). Also move `CoachingStore.signals()` Jaccard matching scan (`coaching/store.py:207-239`) outside any write transaction BEFORE acquiring `_tx()` for upserts.
  5. **Shared Outbound `httpx.AsyncClient` (`PERF-04`)**: Create ONE pooled `httpx.AsyncClient(timeout=10.0, limits=httpx.Limits(max_connections=200, max_keepalive_connections=50, keepalive_expiry=120.0))` in `create_cloud_app`, share it with `mint_stt_token`, `list_models`, `github.py` (when `transport is None`), and `make_llm(..., http_client=...)`, and close it cleanly inside `lifespan` exit! (In `tests/` where no `lifespan` runs for unit `TestClient` calls without `with TestClient(app):`, lazily initialize or enter client safely without leaking).

---

### Phase 4 — Architectural Consolidation & Codebase Cleanup

#### Task 4.1 — Decompose `cloud/store.py` & `cloud/owner/platform.py` (`ARCH-02`)
- **Pre-Decided Design**: Extract pure repository modules sharing a thin `Database` class while preserving backwards-compatible thin facade delegation on `CloudStore` during transition so zero existing tests break.
- **Exact Files**:
  - New `apps/agent-worker/sotto_worker/cloud/db.py` (`Database`, `Pool`/`_q`/`_tx`, `CloudError`, `Principal`, `now_ms`)
  - New `apps/agent-worker/sotto_worker/cloud/repositories/{auth.py, companies.py, playbook.py, escalations.py, usage.py, zoho.py, bugs.py}`
  - Refactor `apps/agent-worker/sotto_worker/cloud/store.py` & `cloud/owner/platform.py`
- **Concrete Implementation**:
  1. Extract DB connection/lock/audit primitives into `cloud/db.py`.
  2. Move domain SQL methods into `cloud/repositories/*.py` (moving BYO/pending-signup lookup cleanly into a shared `repositories/companies.py` / `repositories/keys.py` module so `store.py` **ZERO longer** contains inline `from sotto_worker.cloud.owner import platform` circular imports at lines 649, 1414, 1433, 1458!).
  3. Keep `CloudStore` exposing matching delegating method names (referencing repository instances) so all existing test suites pass untouched while new code imports repositories directly.

#### Task 4.2 — Unify Redaction Specs, HTTP Wrappers & Owner Console JS (`RED-02`, `RED-03`, `RED-04`)
- **Exact Files & Design**:
  1. **Canonical Redaction Spec (`RED-02`)**:
     - Create `packages/shared/schema/redaction.json` containing canonical `blocked_keys`, `blocked_substrings`, `patterns` (`email`, `phone`, `key`, `url_secret`, plus PII regexes `url`, `price`, `card`, `emirates_id`, `ssn`, `account_id`, `street_address`, `honorific_name`, `labeled_name`, `ar_honorific` with replacement tokens).
     - **Critical Electron Packaging Step**: Update `pnpm gen` (`scripts/gen_card_model.py` or `scripts/gen_redaction.py`) to copy/sync `packages/shared/schema/redaction.json` -> `apps/desktop/redaction.json` AND `apps/agent-worker/sotto_worker/cloud/redaction.json` (plus add `"redaction.json"` to `apps/desktop/package.json` `build.files`!), verified by `pnpm gen` git-cleanliness check in CI!
     - Consume in:
       - Python: `cloud/obs/log.py`, `cloud/memory/redact.py`, `cloud/intelligence/store.py`
       - TS: `apps/app/lib/obs.ts`, `packages/engine/src/review.ts` (`scrubIntelligenceText`)
       - Desktop CJS: `apps/desktop/crash-safety.cjs` (`require("./redaction.json")`)
     - Add cross-stack parity test feeding identical sample strings (emails, keys `sk-*`/`sa_*`/`sr_*`, phones, URL query secrets, Arabic honorifics) through Python + TS + Desktop CJS redactors!
  2. **Shared Frontend HTTP Helper (`RED-04`)**:
     - Create `apps/app/lib/http.ts` encapsulating `AbortController` timeout, retryable status (`429, 502, 503, 504`) backoff delays, idempotency check, JSON error extraction, and typed response parsing; wire `apps/app/lib/cloud.ts`, `apps/app/lib/server.ts`, and `apps/app/features/support/api.ts` (`ownerFetch`) onto `http.ts`.
  3. **Shared Owner Console ESM Module (`RED-03`)**:
     - Create `apps/agent-worker/sotto_worker/cloud/owner/shared.js` exporting `{ $, h, toast, api, attachIssueShot }` (uploading screenshots to `/api/owner/issue-attachments` per Task 0.4!).
     - **Required Allowlist Update**: Add `"shared.js"` to the static allowlist inside `owner_page` (`apps/agent-worker/sotto_worker/cloud/app.py:2123-2142`)!
     - Load `<script type="module" src="/owner/shared.js"></script>` (or ES module imports inside `owner.js`, `company.js`, `platform.js`, `logs.js`, `local-models.js`, `setup.js`, `coach.js`, memory script — compatible with `OWNER_CSP` `script-src 'self'`), and delete duplicate helper copies across those scripts.

#### Task 4.3 — Resolve Dead Code, Stale Metadata, Learning Consolidation & Engine Parity (`RED-01`, `RED-05`, `RED-06`, `RED-07`, `ARCH-03`)
- **Concrete Pre-Decided Actions (Zero Choices Left Open)**:
  1. **Fix Engine Drift (`RED-01`)**:
     - Update `DemoModel` in `packages/engine/src/adapters/llm.ts:457-460` from `"ANSWER: ..."` to `"SAY: ..."` matching `seed/prompts/suggest.md` (and update any exact string assertion in `packages/engine/src/engine.test.ts` / `adapters.test.ts` / `verdict.test.ts` expecting `"ANSWER:"`).
     - Update `apps/agent-worker/sotto_worker/pipeline/session.py:487-494` to implement `LEAD_IN_GAP_MS = 4000` short-statement lead-in stitching matching `packages/engine/src/session.ts:442-450`.
     - Add golden cross-engine parity fixtures (`scripts/gen_engine_fixture.py` / `tests/cloud/test_engine_fixture.py` + `packages/engine/src/engine.test.ts`) verifying identical lead-in stitching and `SAY:`/`SKIP` card verdict handling across Python and TS!
  2. **Wire `cloud/email/presets.py` (`RED-06`)**:
     - Instead of deleting tested logic (`CONSTRAINTS.md`), mount `GET /api/owner/smtp/preset?email=...` in `cloud/email/routes.py` calling `presets.preset_for(email)` so the Owner Console's company/user SMTP setup form (`company.js` / `platform.js`) auto-fills `{ id, label, host, port }` when an admin/owner enters a mailbox email! Zero dead production code, existing `tests/cloud/test_smtp_presets.py` remains active, and add an owner route test in `test_email.py`.
  3. **Fix Stale Metadata & Externalize Zoho URLs (`RED-07`)**:
     - Update `apps/extension/static/manifest.json`: `"name": "AGN Sales Shield"`, `"action": { "default_title": "Open AGN Sales Shield" }`, `"version": "0.7.2"` (matching `APP_VERSION` in `apps/app/lib/cloud.ts:268`).
     - Update `apps/landing/index.html:277`: change `"Unlimited agents"` on the `Scale` card to `"Up to 100 agents"` matching `PLANS["scale"]["seats"] == 100` (`cloud/store.py:64`, `cloud/owner/index.html:376`).
     - Remove the stale placeholder comment above `ZOHO_HOSTED_URLS` (`cloud/store.py:69-100`) and allow overriding via `SOTTO_ZOHO_HOSTED_URLS_JSON` env var (documented empty in `.env.example`) / owner platform settings table, keeping clean validated HTTPS fallback defaults.
  4. **Architecture & Domain Consolidation (`RED-05`, `ARCH-03`)**:
     - Append a clear ADR entry in `docs/DECISIONS.md` designating `apps/agent-worker/sotto_worker/cloud/` (Starlette + SQLite) as the canonical production backend and recording `supabase/` as an archived/reference Postgres RLS specification (kept intact solely so `.github/workflows/ci.yml`'s `database` pgTAP check continues passing unless explicitly retired later).
     - Consolidate org rule learning (`ARCH-03`): unify storage or bridge `cloud/learning` (`POST /api/v1/learning/*`) cleanly onto `cloud/memory`'s scoped (`agent` vs `company`) instruction model so `/api/v1/bundle`'s `learned` / `style_memory` no longer maintain two divergent version histories for the same org instructions, while preserving API compatibility for `/api/v1/ratings` and `/api/v1/learning/*`.

---

## 3. Mandatory Verification & Exit Gate Protocol

Run every applicable suite after **each phase**, and run the **entire** gate sequence after Phase 4 before declaring completion. **Never report a check as passing unless executed after your final edit with zero failures or skipped assertions.**

### Standard Full CI Verification Suite
```bash
# 1. Type safety & Lint & Architectural Boundaries
pnpm typecheck
pnpm lint
bash scripts/check-boundaries.sh

# 2. Codegen / Fixture / Redaction Schema Sync (must leave clean diff after gen)
pnpm gen
git diff --exit-code -- packages/shared/schema apps/agent-worker/sotto_worker/protocol packages/engine/src/__tests__/bundle.json apps/desktop/redaction.json apps/agent-worker/sotto_worker/cloud/redaction.json

# 3. Automated Tests + Worker Coverage Floor (>= 90% overall & pipeline/router/adapters)
pnpm test
cd apps/desktop && npm test && cd ../..

# 4. Web Build Export + Bundle Budget (<= 700 KB gzipped JS) + Accessibility
CI=1 EXPO_OFFLINE=1 pnpm --filter @sotto/app export:web
python3 scripts/check_bundle_size.py apps/app/dist
pnpm a11y

# 5. Latency Replay Check (must report p95 <= 1500 ms if pipeline/prompts/adapters touched)
pnpm replay --all

# 6. Dependency & Secret Scans
pnpm audit --prod --audit-level high
cd apps/agent-worker && uv export --frozen --no-dev --no-emit-project --format requirements-txt > /tmp/sotto-reqs.txt && uvx pip-audit@2.10.1 --strict --requirement /tmp/sotto-reqs.txt && cd ../..
rm -f /tmp/sotto-reqs.txt
gitleaks git --redact --no-banner .

# 7. Deployment & Postgres Checks (run where toolchain/Docker installed)
caddy validate --config /tmp/rendered-caddyfile --adapter caddyfile
bash scripts/db-test.sh
```

### Mandatory New/Updated Test Coverage Checklist
Verify explicit tests exist and pass for every remediated finding:
- [ ] `SEC-02` (`test_local_models.py`): `local-models/test` & `PUT /local-models` trigger **zero** outbound connections from server; `169.254.169.254`, `0177.0.0.1`, integer/hex IPs rejected; JS test verifies client-side probe.
- [ ] `SEC-01` containment (`test_signup.py`): unapproved `POST /api/v1/auth/signup` yields `bundle["keys"] == {}`, `key_status == {}`, `stt-token` `400 no_key`; owner approve unblocks.
- [ ] `SEC-04` (`test_learning.py`): `review_before_apply` defaults `True`; `agent` cannot auto-apply company rules (`status=="pending"`); fake `call_id` rejected `404`.
- [ ] `QUAL-02` & `SEC-11`: rendered Caddy config allows 125 MB `/api/v1/recordings/*`, 6 MB attachments, 256 KB streaming `/api/v1/llm/stream`, `/assets/fonts/*`, `/api/owner/issue-attachments`, disables `/downloads/*` `browse`, injects `header_up X-Real-IP {remote_host}`; test `POST /api/owner/issue-attachments` passes with CSRF `origin` and rejects wrong `origin`.
- [ ] `SEC-05` & `SEC-08` (`test_rate_limits.py`): trusted `X-Real-IP` isolates IP `A` from `B`; untrusted spoofed headers ignored; auth lockout persists across app/store restart; `HourLimit` bounded.
- [ ] `SEC-01` & `SEC-06` full proxy (`test_isolation.py`, `test_security.py`, `test_spend_enforcement.py`, `test_llm_proxy.py`): `bundle["keys"] == {}`; `/api/v1/llm/stream` enforces `can_call`, `pending_signup`, `cap_withheld`, call ownership, and records server-observed token cost in `llm_usage_ledger` even when client spoofs `/api/v1/usage`; JS `ProxyLLMAdapter` + `buildRuntime` + all 9 client callers tested.
- [ ] `SEC-03` & `SEC-10` (`test_cookie_auth.py`, `web-cookie-auth.test.ts`, `stt.test.ts`): web login sets `HttpOnly`/`SameSite=Lax` cookies with 0 tokens in `localStorage`; cookie mutations require allowlisted `Origin`; wildcard `*` CORS removed; STT errors strip `?token`/`?jwt`.
- [ ] `SEC-07` & `SEC-09`: magic-byte spoof upload rejected (`400`); attachment limit (`429`); attachment CSP sandbox headers; Electron `%ZZ` returns `404` safely; unverified IPC sender blocked (`apps/desktop/test/`).
- [ ] `QUAL-01`, `REL-01`, `REL-02`: concurrent `add_escalation`, concurrent `CoachingStore.approve` + `answer_escalation` atomic claims, and persistent SQLite `outbox` delivery across restart + retry failure tests.
- [ ] `QUAL-03`–`QUAL-07` & `SEC-12`: per-user `"user"` SMTP follow-up step (`test_followup_plan.py`), `cloudCompat` `measure()` against production `suggest.md`, Zoho webhook `crm.person` refresh (`test_zoho_watch.py`), `email/render.py` single HTML escape, `spoken.ts` odd PCM framing, `useCallSession` bundle reload stability, `outbox` free of `"safety_error"` sinkhole, and `coaching_team` `game_plan` + `transcript` validation (`test_coach.py`).
- [ ] `PERF-01`–`PERF-04`, `RED-01`–`RED-07`: zero DDL write transactions on read hot paths, incremental `company_monthly_spend`, cross-stack `redaction.json` parity test, `DemoModel` `"SAY:"` + Python `LEAD_IN_GAP_MS` parity test, `/api/owner/smtp/preset` route test, extension manifest & landing copy checks.

### Done Criteria
The remediation is complete only when:
1. All tasks across Phases 0–4 are implemented and verified with automated tests.
2. Zero tracked files hold untracked suppressions (`check-boundaries.sh` clean), worker coverage stays >= 90%, web bundle size stays <= 700 KB gz, and all CI + security/concurrency suites pass after the final edit.
3. No temporary scripts, stray `.db` / backup files, or secret edits exist in `git status`.
