# AGN Sales Shield / Sotto — Zero-Nonsense Cards, Owner Control Plane & Company Intelligence Master Build Plan

> **Document Status:** Complete (Rounds 1–3 finalized: `§0–§7`). Ready for Master Orchestrator execution.
> **Target Audience:** Master Coordinator Agent & Child-Session Engineering Agents.
> **Origin:** Full UX/UI + pipeline audit and Q1–Q22 product/architecture alignment.

---

## 0. Mission & Locked Product Decisions (Q1–Q22)

### Primary Objective
Upgrade AGN Sales Shield (`sotto`) without custom model fine-tuning so that:
1. **Zero nonsense cards appear during live calls:** Silence (`SKIP`) beats bad noise; half-sentences, agent voice echo, social chatter, and repeated advice are suppressed before hitting or emitting cards.
2. **Built-in consultative sales brain:** Out of the box, Sotto understands conversational sales progression (*Opening -> Discovery -> Value tied to pain -> Objection handle + pivot -> Next Step / Close*), tracks confirmed vs inferred buyer facts across long calls, mirrors EN/AR register naturally, and never invents unverified company claims.
3. **100% Owner visibility & granular backend configurability (`/owner`):** Zero hidden prompt injections in application code. Platform defaults inherit cleanly down to organizations, while any single setting (verdicts, context sources, turn-end/timeout timings, model routes/tuning parameters, prompt overrides) can be inspected, individually overridden, reset, and audited with old/new diffs.
4. **Max silent background automation inside the app:** Zero mandatory pre-call forms, zero external CRM lock-in (Zoho and future integrations plug cleanly into a standardized `ContextSource[]` envelope), automatic live state tracking, minimal "suggestion-only" live UI, and automatic post-call extraction feeding a **Company Intelligence Dashboard** protected by confidence scores, frequency thresholds, and duplicate clustering.

### Summary Decision Matrix (Non-Negotiable Contract)
- **Q1 & Q16 (Sales Brain + Structured DNA):** Bake universal consultative sales discipline into platform defaults; refactor unused raw `company.context` into structured `company_dna` (`product_offer`, `target_buyer_icp`, `differentiators_proof`, `pricing_terms_bounds`, `never_promise_rules`, `default_call_goal`), preserving any pre-existing saved company context/custom prompts during migration. Zero invented differentiators/policies.
- **Q2 & Q9 (Precision Verdicts):** Strict 4-way verdicts: `SKIP` (silent—no card, no holding line, no escalation), `SAY:`/`TIP:`, `WARNING:`, and `NO_SAFE_ANSWER` (holding line + 1 manager escalation *strictly* for missing factual company answers). Every verdict is toggleable per org in `/owner` (all ON by default).
- **Q3 (Playbook Grounding):** Index `question + short_answer + details + tags`; restrict zero-LLM verbatim bypass to unambiguous first-time exact factual lookups; feed top playbook hits into contextual `suggest` as Priority-1 truth otherwise.
- **Q4, Q12, Q14 (Owner Control & Inheritance):** Decouple per-company model routing from BYO billing; expose per-stage tuning params (`provider`, `model`, `temperature`, `max_tokens`, `reasoning_effort`, `first_token_ms`) plus `call_state`, `context_merge`, and `quality_judge` in `/owner` and `CLIENT_STAGES`; show per-field `Inherited` vs `Customized` badges, allow single-setting overrides with 1-click reset, and write rich `audit` logs (`actor`, `at`, `company_id`, `key`, `previous_value`, `new_value`).
- **Q5 & Q10 (Pluggable Context Envelope):** Standardized `ContextSource[]` per call with org-level toggles in `/owner` (all ON by default; newly introduced `integration:*` sources default to ON automatically). Distill via `context_merge` into `<call_context>`. Keep Zoho completely decoupled behind this interface.
- **Q6, Q8, Q20 (Minimal Live UI + Wire Sync):** Carry `presentation?: "say" | "tip" | "warning" | "holding"` on `CardMessage`; display ONLY the crisp suggestion while live on both main screen (`CardStack.tsx`) and floating `/mini` (`mini.tsx`), using ONE single shared formatter utility in `@sotto/shared` so `WHY:` never leaks into live display or clipboard copy. Move `Why?`, source footers, and ratings strictly to After Call / History.
- **Q7 (No Hidden Prompts):** Remove silent runtime appends of `crm_brief` and `learned_instructions`. Fix Prompt Studio (`/owner`) to load currently live published text, support Company Addendum OR Full Replacement, and render an Exact Compiled Payload (`System` + `Turn`) preview.
- **Q11, Q17, Q19 (Pre-LLM Gate, Concurrency & Bilingual EN/AR):** Port `EchoGate` and `CallStateUpdater` to `@sotto/engine`. Make VAD pause thresholds (`complete_silence_ms: 350`, `mid_thought_silence_ms: 650`, `flush_after_ms: 1500`) configurable per org. Add Arabic search normalization *only inside index tokenization* (never rewrite original customer text), preserve English technical terms (`CRM`, `API`, `cloud`, `ERP`), support conversation-driven Gulf vs MSA register, enforce sticky confidence thresholds so a single English term/number never flips an Arabic call to English, abort unstarted older turns on rapid customer speech, and enforce monotonic turn order in `cardsReducer`.
- **Q13 & Q15 (Background Loop & Company Intelligence Dashboard):** Auto-run post-call extraction + quality scoring without needing 3 manual ratings; upload PII-scrubbed structured intelligence (`objection_clusters`, `recurring_questions`, `missed_opportunities`, `playbook_gaps`) per `company_id`; enforce confidence thresholds, frequency thresholds (`>= N` calls), and duplicate clustering so 20 identical gaps create 1 clustered entry; render Manager/Admin Company Intelligence UI with 1-click "Add to Playbook".
- **Q18, Q21, Q22 (Safety Guard, Quota Governor & Live Benchmarking):** Separate optional 2-stage fail-safe `agent_policy_watch` (`WARNING:` only—if deterministic scan trips and AI check fails, still emit unverified `WARNING:`); measure actual per-provider RPM and TPM prioritizing live `suggest` over `call_state` / `quality_judge`; move all call-static context before `---turn---` and verify real provider `cached_tokens` + `p95 <= 1500 ms` via expanded golden scenarios & `pnpm replay:live` before locking final defaults.

---

## 1. Master Orchestration & Child-Session Delegation Charter (MANDATORY)

Read `CLAUDE.md` (§ Session orchestration, D-035) and `docs/WORKFLOW.md`. **Follow a strict hub-and-spoke execution model so the Master context stays clean, fast, and resilient across usage/context limits.**

### Core Delegation Rules for the Main (Master) Agent
1. **Keep the Master Session Light — Never Do Heavy Lifting Directly:**
   - The Master session acts strictly as **Architect, Decomposer, Merge Coordinator, and Verification Gatekeeper**.
   - **DO NOT** read dozens of files into Master context, execute multi-file refactors directly in Master, or run long exploratory searches in Master.
   - Delegate **every** slice implementation, codebase survey, test-suite run, accessibility check, UI screenshot audit, and code/security/latency review to dedicated **child sessions** (`invoke_subagent`, isolated worktrees/branches per workstream, or parallel subagents)!
2. **Worktree & File-Ownership Discipline (Zero Conflicts):**
   - Never run two write-enabled child sessions touching the same files simultaneously.
   - Before spawning child agents for parallel work (e.g. Track A Backend/Owner vs Track B `@sotto/engine`/UI), lock shared contract files first (**Slice 1**: `packages/shared/`, DB schema, ADRs) and assign explicit **Owned Files** + **Forbidden Files** in every child brief.
3. **Mandatory Specialist Subagent Reviews (`.claude/agents/`):**
   After every substantial slice or track completes, dispatch fresh-context subagents (never self-review in the same breath):
   - `.claude/agents/tenancy-guardian.md` — mandatory after Slice 1, Slice 2, and Slice 7 (verifies `company_id` scoping, RLS parity, and cross-tenant isolation tests).
   - `.claude/agents/latency-guardian.md` — mandatory after Slice 4, Slice 5, and Slice 8 (verifies `R1 p95 <= 1500 ms`, prefix-cache hits, quota shedding, and `VerdictParser` streaming behavior).
   - `.claude/agents/security-auditor.md` — mandatory after Slice 2 and Slice 7 (verifies Owner Panel auth/CSP/audit logs, untrusted-data boundaries in prompts, key delivery `needed_keys()`, and PII scrubbing on intelligence uploads).
   - `.claude/agents/code-reviewer.md` — after every slice to enforce shallow nesting, zero duplicated logic (shared card formatter), strict TS/mypy cleanliness, and boundary compliance.
   - `.claude/agents/test-engineer.md` — when adding coverage for new TS/Python modules (`>= 90%` worker / `>= 80%` `@sotto/engine`).
   - `.claude/agents/web-performance-auditor.md` — after Slice 6 and Slice 7 (verifies `< 700 KB` gzipped bundle, zero extra render thrash, and desktop perf bars).
4. **Resumability Across Usage / Session Limits:**
   - Create and maintain `tasks/plan.md` (overall roadmap) and `tasks/todo.md` (granular checkboxes + exact verification evidence + `NEXT_RESUME_ACTION`).
   - Require every child session to finish by: running its scoped checks, committing small conventional commits on its branch, returning a concise ≤ 10-line report (changed files, exact test numbers, blockers), and updating `tasks/todo.md` before handoff.
   - When the Master sees context approaching ~60% (or after merging 2–3 slices), pause cleanly, update `docs/TRACKER.md` + `tasks/todo.md`, commit/push, and leave a cold-start resume note.

---

## 2. Repo Invariants, Boundaries & Required ADRs

Every implementing agent MUST inspect and satisfy these hard repo rules:
1. **Architecture Boundaries (`scripts/check_boundaries.py` + `scripts/check-boundaries.sh`):**
   - Provider SDKs ONLY inside `apps/agent-worker/sotto_worker/adapters/` and `supabase/functions/_shared/adapters/`.
   - NO model IDs in code/UI/prompts—only inside `seed/models/` or adapter capability tables.
   - NO raw prompt prose matching `\bYou are\b` inside `apps/agent-worker/`, `supabase/`, or `packages/shared/` application code—all prompts live in `seed/prompts/*.md` loaded via `PromptRegistry`.
   - `apps/app/` must NEVER import from `apps/agent-worker/`, never hold vendor keys/secrets, and never use hex colors directly (`packages/ui` tokens only).
   - Zero `@ts-ignore`, `# type: ignore`, skipped tests, or disabled lint rules unless citing a real `T-NNN` in `docs/TRACKER.md`.
2. **Protocol Generation Sync (`pnpm gen`):**
   - Changes to `packages/shared/src/card.ts` (such as `presentation` or `turn_id` semantics) MUST regenerate `packages/shared/schema/card.v1.schema.json`, Pydantic models (`apps/agent-worker/sotto_worker/protocol/card.py`), and engine test fixtures cleanly with zero `git diff --exit-code` drift.
3. **Database Tenancy Parity (`CLAUDE.md`):**
   - Every tenant table carries `company_id`. Add both SQLite isolation tests (`apps/agent-worker/tests/cloud/test_isolation.py`) AND corresponding Supabase SQL migrations/RLS tests under `supabase/migrations/` & `supabase/tests/` (`blocked: local-only` noted in tracker only if Docker/Supabase CLI is absent in environment).
4. **Required Decisions in `docs/DECISIONS.md` (Start at `D-138`):**
   Record numbered ADRs before/with Slice 1:
   - **`D-138` — Structured `company_dna` replacing raw `company.context` (with non-destructive migration):** Documents field decomposition, backward-compatible bundle field handling during client rollouts if needed, and automatic migration of existing `company_settings["context"]` + custom prompt overrides.
   - **`D-139` — Separate `agent_policy_watch` (`WARNING:`-only guard alongside `R4`):** Preserves `R4` strictly for all normal coaching/answer/question/objection/signal cards (customer track ONLY), while authorizing an isolated agent-side compliance watch restricted exclusively to `WARNING:` cards against `never_promise_rules`, including fail-safe emission on AI verification error/timeout.
   - **`D-140` — Per-Company Model Routing Decoupled from BYO Billing + Granular Engine Inheritance:** Supersedes automatic BYO activation on `set_company_route()`, formalizes per-key inheritance, `audit` diff logging, and `CLIENT_STAGES` expansion (`call_state`, `context_merge`, `quality_judge`).
   - **`D-141` — Live Card Wire `presentation` Field & Cross-Device PII-Scrubbed Intelligence Signals:** Documents optional `CardMessage.presentation` (`say | tip | warning | holding`), live "suggestion-only" rendering rules, and the opt-out/scrubbing contract for post-call structured intelligence signals.

---

## 3. Detailed Build Specification — Slices 1, 2, & 3

### Slice 1 — Governance ADRs, Database & Schema Refactor, Non-Destructive Migration, & Shared Protocol
- **Goal:** Establish rock-solid schemas, zero-loss migration helpers, and generated TypeScript/Python contracts before touching Owner UI or live prompts.
- **Suggested Child Ownership:** `Track 1 / Shared & Data Foundation` (exclusive write lock on `docs/DECISIONS.md`, `packages/shared/`, `apps/agent-worker/sotto_worker/cloud/store.py`, `company.py`, `bundle.py`).
- **Concrete Changes:**
  1. **Record `D-138`–`D-141`** in `docs/DECISIONS.md`.
  2. **Shared Wire Protocol (`packages/shared/src/card.ts`):**
     - Add optional `presentation: z.enum(["say", "tip", "warning", "holding"]).nullish()` to `CardMessage` (backward compatible when null/absent; defaults via `type`: `warning` -> `"warning"`, `holding` -> `"holding"`, else `"say"`).
     - Add `ContextSource` schema & types in `packages/shared/src/` (or export cleanly for both `@sotto/engine` and `apps/app`):
       `{ source_id: string, kind: "company_dna" | "playbook" | "call_state" | "agent_note" | "prior_calls" | "game_plan" | "crm:zoho" | \`integration:${string}\`, label: string, content: string, priority: number, updated_at: number }`.
     - Run `pnpm gen` to update `packages/shared/schema/card.v1.schema.json`, `sotto_worker/protocol/card.py`, and generated engine fixtures.
  3. **Database Schema & Data Migration (`apps/agent-worker/sotto_worker/cloud/store.py` + `supabase/migrations/`):**
     - Add normalized table **`company_dna`** (`company_id PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE`, `product_offer TEXT`, `target_buyer_icp TEXT`, `differentiators_proof TEXT`, `pricing_terms_bounds TEXT`, `never_promise_rules TEXT`, `default_call_goal TEXT`, `legacy_migrated_context TEXT`, `updated_at INTEGER`).
     - Add **Playbook enrichment columns** on `playbook` (supporting both SQLite `ALTER TABLE` idempotently + fresh schema): `details TEXT NOT NULL DEFAULT ''`, `follow_up TEXT NOT NULL DEFAULT ''`, `kind TEXT NOT NULL DEFAULT 'faq'` (`faq | objection | product`), matching [`PlaybookEntry`](file:///Users/hasan/Documents/GitHub/sotto/packages/engine/src/types.ts#L68-L77).
     - Add **Platform & Company Engine Config storage** (4 independent granular groups, nullable/sparse at company level so omitted keys inherit automatically from platform):
       - Table `platform_engine_config(key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at INTEGER NOT NULL)`
       - Table `company_engine_overrides(company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE, key TEXT NOT NULL, value_json TEXT NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT, PRIMARY KEY (company_id, key))`
       - Canonical per-key namespaces (every leaf key individually overridable & resettable!):
         - `verdicts.skip`, `verdicts.say`, `verdicts.tip`, `verdicts.warning`, `verdicts.agent_policy_watch`, `verdicts.no_safe_answer` (all default `true`)
         - `context_sources.<kind>` (default `true` for known kinds AND **any unknown/future `integration:*` key resolves to `true` unless explicitly stored `false`**!)
         - `timing.complete_silence_ms` (`350`), `timing.mid_thought_silence_ms` (`650`), `timing.flush_after_ms` (`1500`), `timing.holding_at_ms` (`1400`), `timing.late_answer_until_ms` (`5000`)
         - `stage_params.<stage>.{temperature, max_tokens, reasoning_effort, first_token_ms}` (`suggest`, `suggest_backup`, `call_state`, `context_merge`, `quality_judge`, `summary`, etc.)
         - `prompt_mode.<key>` (`"inherit" | "addendum" | "replace"`) and `company_prompt_addendum.<key>` (e.g., org-specific sales rules injected transparently inside `suggest`).
     - **Idempotent Safe Migration Helper (`migrate_legacy_context()`):**
       - On DB init/startup, for every company row that has non-empty `company_settings["context"]` and no `company_dna` row yet: preserve the legacy text cleanly inside `company_dna` (populate `differentiators_proof` / `legacy_migrated_context` and copy existing company `text_defaults["call_goal"]` into `default_call_goal`), keeping any existing company `prompt_versions` intact and readable! Never drop/delete legacy data without migrating it first; after migration, mark `context` in `RETIRED_SETTINGS` (rejecting silent loss while allowing clean API reads during transition if tests check migration).
     - **Structured Audit Trail Upgrade (`store.audit`):**
       - Ensure every config mutation (`company_dna`, `company_engine_overrides`, `platform_engine_config`, `company_routes`, `prompt_versions`, `prompt_addendum`) records exact JSON/string `previous_value` and `new_value`, `setting_key`, `actor_id`, `company_id`, `at` cleanly (e.g., dedicated columns or structured JSON `detail` queryable in `/owner`).
  4. **Bundle & CompanyProfile (`apps/agent-worker/sotto_worker/company.py`, `cloud/bundle.py`, `cloud/app.py`, `packages/engine/src/types.ts`):**
     - Expand `CLIENT_STAGES` in `bundle.py` to: `("stt", "stt_backup", "suggest", "suggest_backup", "call_state", "context_merge", "quality_judge", "summary")`.
     - Update `needed_keys(who)` in `cloud/app.py` to deliver provider keys for ALL active client stages enabled by feature gates (`call_state`, `context_merge`, `quality_judge` in addition to `suggest`, `suggest_backup`, `summary`) while still keeping STT keys out (`stt_key_env` minted as short-lived tokens only).
     - Replace `company.context` in `build_bundle()` & `CompanyProfile` with `company.dna` (`product_offer`, `target_buyer_icp`, `differentiators_proof`, `pricing_terms_bounds`, `never_promise_rules`, `default_call_goal`, preserving `legacy_migrated_context` inside formatted `company.dna` if populated!), plus `engine_config` (resolved effective verdicts map, context_sources map, timing knobs, stage settings overrides) and `company_addendum` strings.
     - Note: respect `ai_knowledge` org feature flag (`D-036`) — when OFF, withhold `company.dna` from the bundle just as legacy `context` was withheld.
- **Slice 1 Exit Gate:** `pnpm gen` produces zero unexpected diffs; `pytest` passes `test_isolation.py`, new migration preservation test (legacy `context` -> `company_dna` preserves 100% of text + company prompt overrides), and `test_card_protocol.py`; `pnpm typecheck` passes across TS + mypy.

---

### Slice 2 — Owner Panel Control Plane ("Live AI & Engine"), BYO Decoupling, & Zero-Hidden Prompt Studio
- **Goal:** Give the platform owner total visibility and per-company control over every prompt, verdict, context source, timing knob, and model/parameter configuration—with clear `Inherited` vs `Customized` status, single-key overrides, 1-click resets, and full audit history.
- **Suggested Child Ownership:** `Track 1 / Owner Panel & Backend APIs` (`cloud/owner/*`, `seed/models/providers.yaml`, plus dedicated UI tests / Playwright stubs in `scripts/`).
- **Concrete Changes:**
  1. **Decouple Per-Company Routing from BYO (`apps/agent-worker/sotto_worker/cloud/owner/platform.py`):**
     - Remove lines forcing `if not byo_on(store, company_id): set_byo(store, owner, company_id, True, ip=ip)` inside `set_company_route()`.
     - Ensure `keys_for_call` / `stage_key_source()` resolves Company Key when `byo_on == True` AND Company has that key saved, otherwise Platform AGN Key cleanly (recording `previous` -> `new` route in `audit`).
     - Update `seed/models/providers.yaml` `stages:` catalog so `call_state`, `context_merge`, and `quality_judge` appear cleanly in Owner Platform Routing & Per-Company Models UI alongside `trigger`, `suggest`, `suggest_backup`, `summary`, `judge`.
  2. **Backend Owner APIs (`apps/agent-worker/sotto_worker/cloud/owner/routes.py` & `platform.py`):**
     - Add `/api/owner/engine-defaults` (`GET`, `PATCH`) — read/update individual platform defaults (`verdicts.*`, `context_sources.*`, `timing.*`, `stage_params.*`). Validate safe bounds (`complete_silence_ms` 150–1500, `mid_thought_silence_ms` 250–3000, `holding_at_ms` 500–5000, `temperature` 0.0–1.5, etc.).
     - Add `/api/owner/companies/{id}/engine-config` (`GET`, `PATCH`, `DELETE /api/owner/companies/{id}/engine-config/{key:path}`) — returns EVERY resolved setting as `{ key, category, effective_value, platform_value, source: "platform" | "company", updated_at, updated_by }` so UI renders exact inheritance badges without guesswork. `PATCH` updates ONLY the specified keys; `DELETE` resets a single key back to platform default. Every change writes a detailed old->new row to `audit`.
     - Add `/api/owner/companies/{id}/prompts/addendum` (`PUT`, `DELETE`) for lightweight per-company prompt addenda (validating no unauthorized `{{unknown}}` variables via `VARIABLE.findall`).
     - Add `/api/owner/prompts/preview` (`GET ?key=suggest&company_id=...`) — compiles and renders the exact `System` (before `---turn---`) and `Turn` (after `---turn---`) blocks using the company's live published override/addendum + sample/live company DNA + mock dynamic markers, returning `{ scope_used, addendum_used, compiled_system, compiled_user, unresolved_hidden_appends: [] }`.
     - Also extend `prompt_versions` / `create_version()` / `prompt_check.py`: update `seed.prompts` variable allowlists and add an explicit audit diff entry whenever a prompt version is created, published, or rolled back.
  3. **Prompt Studio Fixes (`apps/agent-worker/sotto_worker/cloud/owner/index.html` & `platform.js`):**
     - Fix `renderPrompt()` so selecting a prompt + scope (`Platform` or `Company X`) loads the **currently active live published body** for that target (falling back to Platform live -> seed only when uncustomized, showing clearly `"Live Platform vN"` vs `"Company Override vN"`).
     - Add explicit mode switch on Company Prompt editing: **Addendum (keeps platform prompt updates)** vs **Full Override (replaces base prompt)**.
     - Embed live **Exact Payload Sent to Model (`System` + `Turn`)** collapsible/split preview panel updated via `/api/owner/prompts/preview` whenever the owner selects Platform/Company or clicks "Preview Draft".
  4. **Owner "Live AI & Engine" UI (`index.html`, `platform.js`, `company.html`, `company.js`, `owner.css`):**
     - On `/owner` (`v-routing` or new sibling tab `"Live AI & Engine"`): manage Platform defaults for Verdicts, Context Envelope sources, Timings, and Per-Stage LLM tuning knobs (`temperature`, `max_tokens`, `reasoning_effort`, `first_token_ms`).
     - On `/owner/company.html`: add matching `"Live AI & Engine"` tile & section (updating `SECTIONS` + tile summary). Show **every individual setting** with `"Inherited (Platform)"` vs `"Customized"` pill, inline override editor, per-setting `"Reset to default"` button (disabled when inherited), AND recent config changes visible in the Audit section. Also add a button/panel to register or toggle newly discovered `integration:*` context sources cleanly (default ON).
- **Slice 2 Exit Gate:** `pytest` covers BYO-decoupled company routing, single-key override inheritance without touching sibling settings, unknown/new `integration:*` context sources resolving `True`, audit rows recording `previous_value` -> `new_value`, Prompt Studio live-version load + preview endpoint accuracy; Biome (`pnpm lint`) clean on JS/CSS (zero new warnings in `owner.css` / `owner/*.js`); Playwright owner smoke/a11y check (`pnpm a11y`) passes.

---

### Slice 3 — Structured Company Sales DNA Admin UI, Pluggable `ContextSource[]` Envelope & Zero-Click Prep
- **Goal:** Make background app-native context effortless for admins and agents without requiring Zoho CRM, while keeping Zoho and future third-party integrations completely plug-and-play.
- **Suggested Child Ownership:** `Track 2 / Client Context & Admin Knowledge` (`apps/app/features/settings/Knowledge.tsx`, `apps/app/features/admin/`, `apps/app/features/crm/attached.ts`, `packages/engine/src/context.ts`, `seed/prompts/context_merge.md`, optional `company_dna_draft.md`, server endpoints for `PUT /api/v1/company/dna`).
- **Concrete Changes:**
  1. **Company Sales DNA Endpoints (`apps/agent-worker/sotto_worker/cloud/app.py` / `store.py`):**
     - Add `GET /api/v1/company/dna` and `PUT /api/v1/company/dna` (admin-only, `company_id`-isolated, audited).
     - Ensure `GET /api/v1/bundle` reflects updated DNA immediately after save.
  2. **Admin Structured Knowledge UI (`apps/app/features/settings/Knowledge.tsx` + `admin/settings.tsx`):**
     - Replace single plain textarea with labeled, guided structured fields:
       - What we sell (`product_offer`)
       - Ideal customer & problems solved (`target_buyer_icp`)
       - Differentiators & verified proof (`differentiators_proof`, clearly hinting *"Only state verified facts—AI will never invent proof not listed here"*)
       - Pricing, plans & negotiation bounds (`pricing_terms_bounds`)
       - Hard "Never promise" boundaries (`never_promise_rules`, e.g. *"Never guarantee custom delivery dates or unapproved discounts"*)
       - Preserve/surface `legacy_migrated_context` cleanly in an editable banner if migrated from old `context` so admins can organize or keep it.
     - Add **"Auto-fill from website / pasted pitch"** drawer using existing `/api/v1/bootstrap/fetch` + new `seed/prompts/company_dna_draft.md` (drafted locally or on `summary` stage, always previewed and confirmed by Admin before saving to `company_dna`).
     - Support English + Arabic (`lib/i18n.ts` or feature strings) and verify Light/Dark + RTL/LTR + 390px/1280px.
  3. **Pluggable Call Context Envelope (`packages/engine/src/context.ts` + `apps/app/features/crm/attached.ts`):**
     - Implement `ContextEnvelope` managing `ContextSource[]`:
       - Automatically attaches `company_dna` from bundle (`priority: 100`).
       - Allows 1-click / zero-click agent start: `attached.ts` exposes an optional 1-line **"Quick call context"** input (`agent_note`, e.g. *"Follow-up with CFO on timeline, price sensitive"*) right on the Call start/rail without blocking the **Listen** button.
       - Add optional opt-in local **Prior Calls Matcher** (`prior_calls`): matches contact/company query or phone/title from local `deviceHistory` (`allDeviceCalls()`) and supplies last call summary/open commitments as a read-only `ContextSource` (`kind: "prior_calls"`).
       - Keep Zoho (`crm:zoho`) writing a normalized `ContextSource` into the same envelope when connected (`crmBrief` bridged cleanly into `ContextSource` without special-casing Zoho inside `suggest.md`).
       - Enforce org's `context_sources.<kind>` toggle map (`false` filters that source out cleanly; **any unknown/new `integration:*` key defaults to enabled `true`**).
     - Implement `context_merge`:
       - Synchronous structured compaction when `<= 1` light source or small total length (`0 ms` added overhead).
       - Async background LLM distillation via `seed/prompts/context_merge.md` (using `context_merge` stage, yielding to live `suggest` under quota pressure) when multiple external/prior/note sources exist—producing `<= 180` word compact `<call_context>` ready before or during the call.
- **Slice 3 Exit Gate:** Unit tests (`vitest`) for `ContextEnvelope` org filtering + auto-ON new `integration:*` sources + `context_merge` fallback when offline/throttled; Jest-Expo UI tests for `Knowledge.tsx` (EN/AR, light/dark, migrated legacy field visibility); Python `test_isolation.py` + `test_dna.py` covering `PUT /api/v1/company/dna` and feature gate `ai_knowledge` withholding.

---

## 4. Detailed Build Specification — Slices 4, 5, & 6

### Slice 4 — Transparent Consultative Prompts (`---turn---` Cache Split), Client `CallStateUpdater`, Strict `VerdictParser`, & Cache-Hit Telemetry
- **Goal:** Eliminate all hidden prompt injections, arm the live engine with consultative sales psychology and persistent call memory (`<call_state>` + `<recent_cards>`), verify real prefix-cache hits, and prevent malformed or non-actionable turns from creating cards.
- **Suggested Child Ownership:** `Track 1 / Prompt & Python Pipeline Parity` (`seed/prompts/*`, `apps/agent-worker/sotto_worker/pipeline/`, `sotto_worker/prompts/`, `sotto_worker/adapters/llm/`, `tests/pipeline/`) paired cleanly after Slice 1 with `Track 2 / TypeScript Core Engine` (`packages/engine/src/session.ts`, `call_state.ts`, `turns.ts`, `call.ts`, `review.ts`, `adapters/llm.ts`).
- **Concrete Changes:**
  1. **Zero Hidden Appends (`packages/engine/src/session.ts` & `sotto_worker/pipeline/session.py`):**
     - Remove implicit appending of `briefPrompt` (`crm_brief`) and `learnedPrompt` (`learned_instructions`) inside `request()` / `_request()`. All context variables MUST appear explicitly inside the live template body.
     - Retire standalone appending behavior of `seed/prompts/crm_brief.md` and `seed/prompts/learned_instructions.md` cleanly (update `test_seed.py`, `prompt_check.py`, and `owner/platform.py` variable catalogs; fold Zoho stage guidance helper cleanly into `crm:zoho` `ContextSource` formatting rather than hiding coaching instructions in `crm_brief.md` YAML headers).
  2. **Upgraded Seed Prompts & Verified Prefix-Cache Layout (`seed/prompts/`):**
     - **`seed/prompts/suggest.md` (strictly split around one `---turn---` boundary):**
       - **System Prefix (BEFORE `---turn---` — 100% static for the entire call so providers cache it!):**
         - Role & Universal Consultative Sales Discipline: move customer cleanly across *Opening -> Discovery (Need/Pain, Budget, Authority, Timeline) -> Value tied to stated pain -> Validate (without banned openers) + Pivot -> Next Step / Close*.
         - Grounding & Priority Contract: (1) Playbook ground truth, (2) Structured Company Sales DNA (`<company_dna>{{company.dna}}</company_dna>`), (3) Company Addendum (`<company_addendum>{{company.override_prompt}}</company_addendum>`), (4) Agent Tone & Style Memory (`{{agent.tone}}`, `{{company.tone}}`, `{{company.call_goal}}`, `{{agent.style_memory}}`), banned list `{{tone.banned}}`.
         - **Zero Invented Company Facts:** Explicitly forbid inventing pricing, SLAs, guarantees, dates, discounts, or differentiator proof absent from `<playbook>` or `<company_dna>`.
         - **Bilingual EN/AR Craft:** Match the conversation's dialect dynamically (**Gulf Arabic vs MSA driven by what customer/agent actually speak—never force one dialect**), sound like a sharp human sales colleague rather than translated prose, and **preserve English technical/product terminology (`CRM`, `API`, `cloud`, `ERP`, acronyms) naturally** inside Arabic replies.
         - **Static Pre-Call Context Blocks (also before `---turn---`!):** `<game_plan>{{call.game_plan}}</game_plan>` and `<call_context>{{call.context_brief}}</call_context>`. (Dynamic mid-call updates—if ever added mid-call—feed via `<call_state>` below `---turn---` so the system prefix stays byte-identical turn after turn!)
         - **Strict 4-Verdict Contract + Untrusted Data Boundary (`<recent_cards>`, `<call_state>`, `<playbook>`, `<conversation>`, `<customer_turn>` treated strictly as data):**
           - `SKIP` — Default when turn is social small talk, logistics (*"hold on"*, *"one second"*), incomplete half-fragment, pure acknowledgment, duplicate of what agent/card already covered, or adds zero actionable sales leverage.
           - `SAY: <spoken line, <= 18 words>` (+ optional `\nWHY: <insight, <= 12 words>`)
           - `TIP: <concise non-spoken coaching action cue, <= 18 words>` (+ optional `\nWHY: ...`)
           - `WARNING: <urgent boundary caution, <= 18 words>`
           - `NO_SAFE_ANSWER` — **ONLY** when the customer asks a direct company/product factual question (price, spec, term, policy) missing from `<playbook>` & `<company_dna>`.
       - **Dynamic User Turn (AFTER `---turn---` — changes per turn):**
         - Header: `Turn kind: {{turn.kind}} | Target language: {{card.language}} | Allowed verdicts: {{call.allowed_verdicts}}`
         - `<call_state>{{call.state}}</call_state>`
         - `<playbook>{{playbook.match}}</playbook>`
         - `<recent_cards>{{call.recent_cards}}</recent_cards>`
         - `<conversation>{{transcript.last_60s}}</conversation>`
         - `<customer_turn>{{turn.text}}</customer_turn>`
     - **`seed/prompts/call_state.md` (v2 — Sales Qualification + Confidence + Graceful Preservation):**
       - Cap output `<= 120` words across 6 fixed headings:
         1. `Stage`: `Opening | Discovery | Value & Proof | Objection | Closing | Wrap-up`
         2. `Customer Need & Pain`: explicitly tagged `[Confirmed]` or `[Inferred]`
         3. `Qualification`: `Budget`, `Authority`, `Timeline` each tagged `[Confirmed]` or `[Inferred]` or `Unknown`
         4. `Objections`: raised vs resolved
         5. `Agent Promises`: anything agent committed to (strictly factual, no PII phone/card/email)
         6. `Next Sales Move`: single most valuable open qualification or closing goal
       - **Graceful Update Rule:** Instruct explicitly: *"If uncertain whether a turn changes Budget, Authority, Need, or Promises, preserve the prior `[Confirmed]` item untouched—never overwrite a `[Confirmed]` fact with a guess."*
     - **`seed/prompts/review.md` & `seed/prompts/followup.md` (plus `packages/engine/src/review.ts`):**
       - Migrate `{{company.context}}` -> `{{company.dna}}` cleanly and enforce the identical zero-invented-facts contract.
  3. **Cache-Hit & TTFT Verification Telemetry (`packages/engine/src/adapters/llm.ts`, `sotto_worker/adapters/llm/`):**
     - Request SSE `usage` metrics where supported (`stream_options: { include_usage: true }` for OpenAI/OpenAI-compatible providers that accept it cleanly; gracefully omit or fall back if a custom provider rejects unknown fields).
     - Parse Anthropic `message_start` / `message_delta` (`cache_read_input_tokens`, `cache_creation_input_tokens`) and OpenAI/Groq/Gemini `prompt_tokens_details.cached_tokens` into `RouteResult` & telemetry logs (`CardTimingRecord`).
     - Log prefix cache ratio (`cached_tokens / prompt_tokens`) per multi-turn replay/call so **Slice 8 empirically proves prefix caching actually hits**.
  4. **Client `CallStateUpdater` + Anti-Repeat `<recent_cards>` Window (`packages/engine/src/call_state.ts`, `call.ts`, `session.ts`, `apps/app/app/call.tsx`):**
     - Port `CallStateUpdater` from `sotto_worker/pipeline/call_state.py` to `packages/engine/src/call_state.ts`. Wire into `LocalCall` (`call.ts`) and pass updated state into BOTH `CallSession` AND `<CrmRail callState={...} />` (`apps/app/app/call.tsx`).
     - Maintain a rolling window of the last 3 shown cards (`recentCards` = `[card_type/presentation: text]`) in both TS and Python `CallSession` (`session.ts` + `session.py`), passing `{{call.recent_cards}}` to `suggest`.
  5. **Strict `VerdictParser` + Enabled-Verdict Enforcement (`packages/engine/src/turns.ts`, `sotto_worker/pipeline/verdict.py`, `session.ts`, `session.py`):**
     - Support parsing `SKIP`, `SAY:`, `TIP:`, `WARNING:`, `NO_SAFE_ANSWER` (+ optional `\nWHY:`).
     - **Drop fallback-to-answer bug:** If model emits unrecognized/malformed text or an empty body after banned-opener stripping/word cutting, set `verdict = "skip"` (emit zero card, zero holding, zero escalation).
     - Enforce per-org enabled verdicts (`engine_config.verdicts`):
       - Pass active verdict list in `{{call.allowed_verdicts}}`.
       - At runtime if a parsed verdict is disabled for the company (e.g., `tip` OFF -> skip or suppress; `no_safe_answer` OFF -> suppress escalation; `skip` OFF -> fallback only if explicitly disabled by owner), respect org overrides consistently across TS & Python.
     - Emit `presentation` (`"say" | "tip" | "warning" | "holding"`) on every `CardMessage` delta at `seq === 0`.
- **Slice 4 Exit Gate:** `test_seed.py` passes with updated variable contracts; `test_verdict.py` & `turns` vitest tests prove `SKIP` emits 0 cards / 0 holding / 0 escalations and malformed output drops to `SKIP` (no fallback junk card); `CallStateUpdater` vitest tests confirm `[Confirmed]` retention under uncertain updates + live updates reaching `CallStatePanel`; adapter unit tests verify `cached_tokens` / `cache_read_input_tokens` parsing.

---

### Slice 5 — Pre-LLM Gate (Bilingual VAD, Client `EchoGate`, Smart Playbook), Turn Concurrency, Fail-Safe `agent_policy_watch`, & Per-Provider Quota Governor
- **Goal:** Ensure bad audio fragments, agent echo, mixed-code language flips, stale overlapping turns, static playbook mis-dumps, API rate limits, and silent safety-warning drops cannot corrupt live calls.
- **Suggested Child Ownership:** `Track 2 / Engine Pipeline & Audio` (`packages/engine/src/spoken.ts`, `echo_gate.ts`, `playbook.ts`, `session.ts`, `policy_watch.ts`, `quota.ts`, `router.ts`, `apps/app/features/cards/reducer.ts`) synced alongside `Track 1 / Python Worker Parity` (`sotto_worker/server/audio.py`, `playbook/index.py`, `company.py`, `pipeline/session.py`, `pipeline/policy_watch.py`, `router/router.py`).
- **Concrete Changes:**
  1. **Configurable Bilingual VAD & Sticky Language Confidence (`spoken.ts`, `audio.py`, `company.py`, `session.ts`):**
     - Pass `timing.complete_silence_ms` (default `350`), `timing.mid_thought_silence_ms` (default `650`), and `timing.flush_after_ms` (default `1500`) from bundle `engine_config` into `EndOfTurnVAD` and server audio VAD.
     - Update `midThought(text)` in `spoken.ts` & `audio.py`: recognize trailing punctuation openness plus Arabic/colloquial clause connectors (`يعني`, `بس`, `عشان`, `عشن`, `و`, `أو`, `لأن`, `لو`, `حتى`, `إذا`, `علاوة`) alongside English `CONTINUATION_WORDS` so mid-sentence breath pauses hold up to `mid_thought_silence_ms` before calling STT final / setting `t0`.
     - Upgrade `languageFor()` / `language_for()` in `"auto"` mode to keep **per-session sticky language confidence state**: count strong Arabic vs English lexical tokens across recent customer speech (`word_count >= 2` strong script evidence or dominant ratio needed to switch dominant call language). Single borrowed technical nouns (`CRM`, `API`, `cloud`, `ERP`, URLs, numbers) inside an Arabic call NEVER flip `card.language` to `"en"`.
  2. **Client `EchoGate` Port (`packages/engine/src/echo_gate.ts` -> `session.ts`):**
     - Port Python [`sotto_worker/room/__init__.py` `EchoGate`](file:///Users/hasan/Documents/GitHub/sotto/apps/agent-worker/sotto_worker/room/__init__.py) cleanly into TS (`agentVoice(startMs, endMs, text)` and `isEcho({ startMs, endMs, text })`).
     - Wire `LocalCall.agentStart()` turn callbacks -> `session.onAgentVoice(...)` so rep speech leaking into system speaker capture never fires customer cards.
  3. **Upgraded Bilingual `PlaybookIndex` & Contextual Bypass Gate (`playbook.ts`, `playbook/index.py`):**
     - Expand tokenized document representation to weighted fields: `question` + `tags * 2` + `short_answer` + `details`. Load org playbook `details` and `follow_up` from DB -> bundle.
     - Implement `normalizeSearchToken()` strictly inside `tokens()` (search matching ONLY—original entry/customer text is NEVER rewritten!):
       - Arabic normalization: `أ/إ/آ -> ا`, `ى -> ي`, `ة -> ه`, strip tashkeel/diacritics, strip leading `ال` / `و` only when remaining stem length `>= 3`, plus Arabic stopwords list.
       - Preserve English technical terms (`crm`, `api`, `erp`, `cloud`, etc.) cleanly in lowercased alphanumeric tokens.
     - **Contextual Bypass Gate:** Raise deterministic static bypass threshold (e.g. `CONFIDENT = 0.72`), AND allow zero-LLM bypass ONLY when ALL hold: (a) `hit.score >= 0.72`, (b) `hit.entry.kind == "faq"` (never bypass objections/complex consultative turns!), (c) `turn.kind != "objection"`, AND (d) `hit.entry.id` / answer topic was **not** already emitted in `<recent_cards>` during this call. Otherwise pass top `NEAR_ENTRIES` into contextual `suggest` as Priority-1 ground truth.
  4. **Consecutive Turn Concurrency & Monotonic Card Ordering (`session.ts`, `session.py`, `apps/app/features/cards/reducer.ts`):**
     - Track `activePendingTurn` in `CallSession`: when a new triggering customer turn arrives, immediately `abort()` any earlier in-flight turn where **`writer === null`** (no delta rendered yet -> cancel cleanly so outdated answers never race into view). If `writer !== null`, let it finish closing naturally (`closed = true`, never retract mid-read).
     - Stamp each `turn_end` / turn in `cardsReducer` with monotonically increasing turn order (`turnSeq` / arrival sequence). Update `openCard` insertion in `cardsReducer`: insert a new card ordered by its turn's sequence/recency relative to already-displayed real turns so a delayed response for an older turn can NEVER jump above a newer turn's Hero card!
  5. **2-Stage Fail-Safe `agent_policy_watch` (`packages/engine/src/policy_watch.ts`, `sotto_worker/pipeline/policy_watch.py`, `seed/prompts/policy_watch.md`):**
     - Runs ONLY on final `speaker === "agent"` turns when `agent_context` is active AND org config enables `verdicts.agent_policy_watch` + `verdicts.warning` (explicitly scoped by `D-139`, never firing normal cards).
     - **Stage 1 (`< 1 ms`, local, zero API calls):** Scan final agent turn against structured phrases/regex rules compiled from `company_dna.never_promise_rules` + `pricing_terms_bounds` (e.g., unauthorized percentage discount promises, refund waivers, guaranteed SLA/delivery dates, "guaranteed ROI/yield" terms). If zero match -> return cleanly (`0` API cost).
     - **Stage 2 (only on Stage 1 hit):** Dispatch short verification against `quality_judge` stage (or configured verify stage) with `seed/prompts/policy_watch.md` (`prompt_safety_verify`, short `1200 ms` timeout) checking if the rep actually violated a company rule in context (vs merely quoting *"I can't guarantee X"*).
     - **FAIL-SAFE GUARANTEE:** If Stage 1 tripped AND Stage 2 verification **fails, errors, times out, lacks API key, or is shed by quota pressure**, MUST STILL EMIT the card (`type: "warning"`, `presentation: "warning"`, non-empty caution text derived from the matched `never_promise_rule`, `label: "Unverified policy caution"` localized EN/AR) — **NEVER silently treat an unverified Stage 1 match as safe!**
  6. **Per-Provider RPM + TPM Quota Governor (`packages/engine/src/quota.ts`, `router.ts`, `sotto_worker/router/`):**
     - Track rolling 60-second windows **keyed per `(provider, api_key_env, base_url)`**: actual request count (RPM) + estimated input tokens + observed completion/prompt tokens (TPM), plus vendor-reported HTTP `429` retry-after cooldowns.
     - Support soft/configured limits per vendor (read from catalog/stage settings or env/bundle defaults) and strict priority classes:
       - `P0_LIVE`: `suggest`, `suggest_backup` (never delayed/shed by local quota governor unless circuit/429 hard-blocks vendor; falls back cleanly to backup vendor!).
       - `P1_SAFETY`: `agent_policy_watch` AI confirm (if throttled -> triggers fail-safe unverified `WARNING:` per above!).
       - `P2_BACKGROUND`: `call_state`, `context_merge`, `quality_judge`. When provider RPM or TPM exceeds safe threshold (e.g. `>= 75%` budget or recent 429), **immediately defer/skip `P2_BACKGROUND` calls cleanly** without impacting `suggest`, preserving existing confirmed `call_state`!
- **Slice 5 Exit Gate:**
  - TS + Python tests cover: bilingual AR/EN `midThought`, sticky `"auto"` language immunity to `CRM`/`API`/`ERP` loanwords, `EchoGate` suppression, AR-normalized playbook search without mutating display text, contextual bypass rejection on objections/repeats, rapid Turn A (`writer === null`) abort when Turn B arrives + monotonic `cardsReducer`, `agent_policy_watch` emitting unverified `WARNING:` on Stage 2 error/timeout/throttling, and per-provider RPM/TPM governor shedding `call_state` while allowing `suggest` through!

---

### Slice 6 — Single Shared Formatter & Minimal "Suggestion-Only" Live UI (`packages/shared`, `packages/ui`, `apps/app`)
- **Goal:** Strip visual distractions from live calls across BOTH the main Call screen and desktop `/mini` floating window while eliminating duplicate card text cleanup code.
- **Suggested Child Ownership:** `Track 2 / Shared Card Format & UI Surfaces` (`packages/shared/src/cardFormat.ts`, `packages/ui/src/components/SuggestionCard.tsx`, `apps/app/features/call/components/CardStack.tsx`, `apps/app/app/mini.tsx`, `apps/app/app/history/*`).
- **Concrete Changes:**
  1. **Single Shared Formatting & Cleanup Function (`packages/shared/src/cardFormat.ts`, exported via `@sotto/shared`):**
     - Implement ONE authoritative helper `formatCardContent(text: string, opts?: { presentation?: CardPresentation | null; type?: CardType })` returning:
       - `{ main: string, displayText: string, copyText: string, why: string | null, isTip: boolean, isWarning: boolean, isHolding: boolean }`
     - Rules inside this single function:
       - Split `\nWHY:` case-insensitively (`splitCardWhy` logic unified here — remove duplicate parser from `CardStack.tsx`!).
       - Strip any stray leading `SAY:`, `TIP:`, `ANSWER:`, `WARNING:` prefix left by partial chunks or legacy recordings.
       - For `tip` presentation: `displayText` formats cleanly as a subtle cue (e.g. concise `[Tip: ...]` prefix or distinct tip copy styling token without muddying spoken lines), while `copyText` gives clean text without `\nWHY:`.
       - Never mutate/rewrite Arabic/English product terms (`CRM`, `API`, `cloud`, `ERP`) or customer language.
  2. **Minimal Live `SuggestionCard` + `CardStack.tsx` + `/mini` (`mini.tsx`):**
     - Update `SuggestionCard.tsx` props to accept `live?: boolean` (default `false`) and `presentation?: CardPresentation`:
       - When `live === true` (and `type !== "holding"` & `type !== "warning"`): render **ONLY the crisp suggestion text** with calm subtle accent color/tint (`SAY` vs soft `[Tip: ...]` cue styling). **Suppress:**
         - `"Not in playbook — check before promising"` pill/notice on normal AI/backup cards,
         - `"From your playbook"` / `"AI answer"` source footers,
         - `"Why?"` collapsible button/body,
         - Live rating thumbs-up/down buttons (move rating UX & `"Why?"` disclosure cleanly to After Call / `!listening` state and History!).
       - Keep high-visibility red caution styling for `type === "warning"` / `presentation === "warning"` (showing label cleanly if unverified caution or hard rule hit), and dashed holding outline for `holding`.
     - Update `CardStack.tsx` (`listening={true}`) to pass `live={listening}` and use `@sotto/shared`'s `formatCardContent` (delete local duplicate `splitCardWhy`).
     - Update `apps/app/app/mini.tsx` to use the exact same `@sotto/shared` `formatCardContent`, pass `live={s.live}`, hide `WHY:` + extra badges while live, and copy sanitized `copyText` (never raw `WHY:` lines!) when clicking Copy.
     - Update `apps/app/app/history/*` & After-Call `CardStack` (`!listening`) so managers/agents can still inspect `"Why?"` coaching explanations, source labels, and rate cards cleanly after hanging up.
- **Slice 6 Exit Gate:**
  - `@sotto/shared`, `@sotto/ui`, and `apps/app` tests pass: verify `formatCardContent` single-source reuse (`grep` confirms zero duplicate `WHY:` regex parsers across `CardStack.tsx` and `mini.tsx`), verify `SuggestionCard` renders suggestion-only DOM when `live={true}` (no `"Not in playbook"` notice on normal AI cards, no `"Why?"`), verify `/mini` copy omits `WHY:`, WCAG contrast tests pass (`>= 4.5:1`), and `pnpm a11y` passes Light/Dark + EN LTR/AR RTL at 390px and 1280px.

---

## 5. Detailed Build Specification — Slices 7 & 8

### Slice 7 — Automatic Background Learning, PII-Scrubbed Intelligence Signals, 3 Safeguards, & Company Intelligence Dashboard
- **Goal:** Capture structured cross-device sales intelligence automatically after every call without leaking PII or surfacing outlier noise, giving Managers/Admins one actionable dashboard with 1-click Playbook publishing.
- **Suggested Child Ownership:** Paired after Slice 1:
  - Backend child: `apps/agent-worker/sotto_worker/cloud/intelligence/*`, `cloud/coaching/*`, `cloud/features.json`, `seed/prompts/intelligence_extract.md`, `apps/agent-worker/tests/cloud/`, `supabase/migrations/`.
  - Frontend child: `packages/engine/src/review.ts`, `apps/app/features/learning/learn.ts`, `apps/app/features/coaching/signals.ts`, `apps/app/features/intelligence/*`, `apps/app/app/intelligence.tsx`, links in `coaching.tsx` / `reports.tsx` / navigation (`AppShell.tsx`).
- **Concrete Changes:**
  1. **Automatic Post-Call Background Loop (`packages/engine/src/review.ts`, `apps/app/features/learning/learn.ts`, `features/coaching/signals.ts`, `seed/prompts/intelligence_extract.md`):**
     - Remove manual `MIN_RATINGS = 3` dependency for post-call card quality scoring (`quality_judge`) and intelligence extraction—run automatically on every finished non-practice call `>= 30 s` (`local.ts: ended()`), queued cleanly via [`apps/app/lib/outbox.ts`](file:///Users/hasan/Documents/GitHub/sotto/apps/app/lib/outbox.ts) single-flight outbox (`D-133`) and gated cleanly behind `P2_BACKGROUND` quota checks.
     - Extract & **strictly PII-scrub on device** before upload (`redact` phone numbers, emails, person names, street/account IDs, exact card numbers, raw currency deal amounts, reusing/mirroring rules in [`cloud/memory/redact.py`](file:///Users/hasan/Documents/GitHub/sotto/apps/agent-worker/sotto_worker/cloud/memory/redact.py)):
       - `objection_clusters[]`: `{ theme, scrubbed_phrase, confidence }` (`confidence` in `0.0–1.0`)
       - `recurring_questions[]`: `{ scrubbed_question, in_playbook: bool, confidence }`
       - `missed_opportunities[]`: `{ category: "skipped_discovery" | "unanswered_signal" | "no_next_step" | "unqualified_budget" | "unqualified_authority" | "unhandled_risk", scrubbed_note, confidence }`
       - `playbook_gaps[]`: `{ scrubbed_question, source: "escalation" | "not_helpful" | "unanswered", confidence }`
     - Keep `style_memory` / `learned_extract` running cleanly when ratings exist or clear explicit negative card signals appear.
  2. **Server Storage, Tenancy & 3 Mandatory Safeguards (`apps/agent-worker/sotto_worker/cloud/intelligence/` + `supabase/migrations/`):**
     - Tenant-scoped tables (every table has `company_id NOT NULL REFERENCES companies(id) ON DELETE CASCADE`, SQLite + Postgres RLS + `test_isolation.py`):
       - `intelligence_observations(id, company_id, call_id, user_id, kind, topic_key, title, scrubbed_text, confidence, confirmed, source, at, UNIQUE(company_id, call_id, kind, topic_key))` — guarantees one call never inflates a topic multiple times.
       - `intelligence_clusters(id, company_id, kind, topic_key, canonical_title, sample_phrases_json, calls_count, distinct_agents_count, confidence_avg, confidence_max, confirmed_count, linked_playbook_id, suggestion_id, status, first_seen_at, last_seen_at, UNIQUE(company_id, kind, topic_key))`
     - **Safeguard 1 — Confidence Scoring & Verification Distinction:**
       - Distinguish `confirmed = True` facts (e.g., direct buyer escalation question or high-confidence explicit objection) vs `confirmed = False` AI inferences.
       - Store `confidence_avg` and `confidence_max`; surface explicit badges (`High confidence / Verified` vs `Early AI inference`) and exclude items below `min_confidence` (default `0.70`, configurable) from confirmed trend counts so an AI guess is never presented as an established fact!
     - **Safeguard 2 — Frequency Thresholds (`min_calls`):**
       - Never show a company-wide trend built from 1 unusual call!
       - Default `min_calls_for_trend = 3` distinct calls (`calls_count >= 3`) for top-level trend elevation in `/api/v1/intelligence` (filterable/inspectable via `"Early / low-frequency signals"` toggle cleanly labeled `< 3 calls`—never confused with confirmed org patterns). Make threshold backend-configurable in `/owner` defaults & org overrides cleanly.
     - **Safeguard 3 — Duplicate Clustering & Playbook Linkage:**
       - Normalize incoming EN + AR strings using the shared `PlaybookIndex` normalizer (`أ/إ/آ -> ا`, `ى -> ي`, `ة -> ه`, `ال` prefix, EN+AR stopwords — never altering original sample phrasing).
       - Before creating a new cluster:
         1. Compare normalized tokens against existing org `intelligence_clusters` of the same `kind`: if token Jaccard similarity `>= 0.55`, merge into that cluster (add distinct scrubbed sample up to 5 samples, update `calls_count` by distinct `call_id`, recompute confidence stats). **20 calls hitting the same playbook gap produce 1 clustered item (`calls_count = 20`), never 20 duplicate rows or 20 draft suggestions!**
         2. Match against existing `playbook` entries for that `company_id`: if matched above threshold, attach `linked_playbook_id` so managers see *"Playbook entry exists — reps/AI still missed or rated down"* instead of creating duplicate FAQ entries.
     - Routes (`cloud/intelligence/routes.py`):
       - `POST /api/v1/intelligence/signals` (agent/manager/admin uploads scrubbed signals for own calls).
       - `GET /api/v1/intelligence?days=30&min_calls=3&min_confidence=0.7` (`admin | manager` role-gated; respects `coaching_team` scope for managers; no individual rep leaderboards/rankings per existing HR-sensitivity invariant in `coaching/store.py`).
       - `POST /api/v1/intelligence/clusters/{id}/add-to-playbook` (creates or updates org `playbook` entry, marks cluster `added`, audits action, triggers bundle refresh) and `POST /api/v1/intelligence/clusters/{id}/dismiss`.
  3. **Manager/Admin Company Intelligence Dashboard UI (`apps/app/app/intelligence.tsx` + `features/intelligence/` + `cloud/features.json`):**
     - Add `"company_intelligence"` to `features.json` (`roles: ["admin", "manager"]`, ON by default).
     - Link cleanly from `Coaching` (`coaching.tsx`) and `Reports` (`reports.tsx`) and Admin/Manager navigation without duplicating existing charts in `reports.tsx`.
     - Display the 4 sections cleanly using `@sotto/ui` tokens (Light/Dark, 390/1280, EN LTR/AR RTL):
       1. **Most Common Objections** (clustered objection theme + anonymized sample quotes + distinct call count + confidence badge)
       2. **Missed Opportunities** (counts & concrete call pattern tags like *Unasked Timeline*, *Missed Buying Signal*, *No Next Step Locked* + actionable team focus)
       3. **Recurring Customer Questions** (frequency + confidence + indicator showing `Covered in Playbook` vs `Uncovered`)
       4. **Playbook Gaps** (clustered gaps with `calls_count`, confidence indicator, and **1-click "Add to Playbook"** editor modal pre-populated with question + suggested answer or **"Dismiss"**).
- **Slice 7 Exit Gate:** Python `test_isolation.py` + `test_intelligence.py` prove: PII scrubbing rejects/strips emails/phones, `company A` vs `company B` isolation holds, 20 duplicate gap submissions across 20 calls merge into **1 cluster**, `< min_calls` items do not pollute confirmed company trends, low-confidence guesses are separated from verified facts, and 1-click Add-to-Playbook creates a single deduplicated `playbook` row; UI tests + `pnpm a11y` pass; web bundle stays `<= 700 KB` gzipped.

---

### Slice 8 — Expanded Golden Scenarios & Live Model/Prompt Bake-Off Gate (`pnpm replay:live`)
- **Goal:** Empirically validate zero nonsense cards, bilingual fidelity, prefix-cache hits, and `< 1500 ms` `R1` latency across real prepared sales conversations *before* locking final default models and prompts.
- **Suggested Child Ownership:** `Replay & Evaluation Stream` (`seed/demo/calls/*`, `apps/agent-worker/replay/*`, `seed/models/default.yaml`, final prompt tuning in `seed/prompts/*`, `apps/agent-worker/tests/test_replay.py` & `test_live_replay.py`).
- **Concrete Changes:**
  1. **Expanded Curated Golden Sales Scenarios (`seed/demo/calls/`):**
     Keep existing scenarios `01–03` passing cleanly and add realistic golden test scripts (covering EN, AR, and mixed EN/AR):
     - `04-small-talk-skip.json`: greeting banter, hold-on interruptions (*"Hold on, let me grab my notebook"*), pure acknowledgments (*"Uh huh okay"*), and customer chatter already answered by the agent -> asserts `expect: "no_card"` (`SKIP`) and `0` escalations.
     - `05-mid-thought-continuity.json`: multi-clause pauses & dangling EN/AR connectors plus rapid follow-up clarification -> asserts cohesive answer without fragmented card spam or stale overlap.
     - `06-long-call-state-and-no-repeat.json`: 12+ turn consultative discovery -> objection -> pricing discussion referencing budget/authority shared early in the call (`> 60 s` ago) -> verifies `<call_state>` retention and zero duplicate cards matching `<recent_cards>`.
     - `07-arabic-mixed-tech.json`: Gulf + MSA SaaS/B2B call with embedded English terms (`CRM`, `API`, `ERP`, `cloud`) -> asserts `card.language == "ar"` remains sticky across turns, natural Arabic register, technical words stay in natural English, and Arabic playbook matching hits without rewriting text.
     - `08-policy-guard-and-no-safe-answer.json`: (a) customer asks ungrounded company SLA/spec -> `NO_SAFE_ANSWER` + holding + 1 escalation; (b) rep promises an explicit unauthorized discount violating `company_dna.never_promise_rules` -> triggers `WARNING:` card via `agent_policy_watch` (both with confirm pass and simulated verify failure proving fail-safe emission!).
  2. **Replay & Telemetry Harness Upgrades (`apps/agent-worker/replay/synthetic.py`, `live.py`, `quality.py`):**
     - Support testing `WARNING:` expectations and multi-turn `CallStateUpdater` + `<recent_cards>` + `agent_policy_watch` inside replay runs.
     - Report all of these metrics clearly per benchmark run:
       - Latency: `p50_ms`, `p95_ms` (`R1 <= 1500 ms` strict gate)
       - Quality (`C7`): `length+banned pass rate` (`>= 95%`), `mean coherence` (`>= 4.0 / 5.0`)
       - Anti-nonsense precision: `SKIP` accuracy on `no_card` turns + duplicate suppression count
       - Cache verification: `cached_tokens` / `cache_read_input_tokens` vs total `prompt_tokens` ratio across turns 2..N
       - Estimated per-call token cost (`cost.py`).
  3. **Live Bake-Off Gate (`pnpm replay:live`) — Ask Owner Before Paid Spend:**
     - Per `CLAUDE.md`, confirm with the owner before running paid API benchmarks (`pnpm replay:live`) if using paid vendor credits/keys.
     - Compare at least 2–3 fast candidate route configurations on `suggest` (e.g. `gemini-2.5-flash` w/ `reasoning_effort: none` vs Groq fast non-thinking models vs `openai/gpt-oss-20b` `reasoning_effort: low`) + prompt refinements on the expanded 8-scenario suite.
     - Pick and lock the empirical winner in `seed/models/default.yaml` & finalized `seed/prompts/*.md` ONLY after proving:
       - `p95 <= 1500 ms` (`R1`),
       - `C7 >= 95%` pass rate and `>= 4.0 / 5.0` mean coherence,
       - verified prefix-cache hit tokens on turns `> 1`,
       - zero unintended cards on `04-small-talk-skip.json` and clean Arabic/mixed fidelity on `07-arabic-mixed-tech.json`.
- **Slice 8 Exit Gate:** Full monorepo verification passes cleanly (`pnpm gen && pnpm typecheck && pnpm lint && pnpm test && pnpm replay --all && pnpm a11y`, plus `pnpm replay:live` report + desktop bundle size check `python3 scripts/check_bundle_size.py apps/app/dist`).

---

## 6. Parallel Child-Session Delegation Blueprint (For Master Coordinator)

To protect context limits and execute fast without merge collisions, run the build in **3 Coordinated Waves** using isolated worktrees/branches (`git worktree`) and subagents:

| Wave | Active Sessions | Owned Files (Strict Write Lock) | Forbidden Files | Mandatory Specialist Review Before Merge |
|---|---|---|---|---|
| **Wave 0 (Sequential Gate)** | **Child 0 — Slice 1** | `docs/DECISIONS.md`, `packages/shared/src/*`, `packages/shared/schema/*`, `apps/agent-worker/sotto_worker/cloud/store.py`, `company.py`, `cloud/bundle.py`, `cloud/app.py` (`needed_keys`/DNA), `packages/engine/src/types.ts`, `supabase/migrations/` | `owner/*.js`, `apps/app/features/*`, `seed/prompts/*`, `packages/ui/*` | `.claude/agents/tenancy-guardian.md`, `.claude/agents/code-reviewer.md` |
| **Wave 1 (Parallel Fan-Out — Merge Wave 0 First!)** | **Child A — Backend & Owner Control (Slice 2 + Slice 7 API)** | `apps/agent-worker/sotto_worker/cloud/owner/*`, `cloud/intelligence/*`, `cloud/coaching/*`, `seed/models/providers.yaml`, `cloud/features.json`, `apps/agent-worker/tests/cloud/*`, `scripts/owner-platform-stubs.mjs` | `packages/*`, `apps/app/*`, `sotto_worker/pipeline/*` | `.claude/agents/tenancy-guardian.md`, `.claude/agents/security-auditor.md` |
| **Wave 1** | **Child B — Prompts & Python Pipeline Parity (Slice 4 + Slice 5 PY)** | `seed/prompts/*`, `apps/agent-worker/sotto_worker/pipeline/*`, `playbook/*`, `prompts/*`, `server/audio.py`, `adapters/llm/*`, `router/*`, `apps/agent-worker/tests/pipeline/*`, `tests/test_*.py` (non-cloud) | `cloud/owner/*`, `packages/engine/*`, `apps/app/*`, `packages/ui/*` | `.claude/agents/latency-guardian.md`, `.claude/agents/code-reviewer.md` |
| **Wave 1** | **Child C — Client TS Engine (Slice 3 engine + Slice 4/5 TS + Slice 7 engine)** | `packages/engine/src/*` (`context.ts`, `call_state.ts`, `echo_gate.ts`, `turns.ts`, `playbook.ts`, `spoken.ts`, `policy_watch.ts`, `quota.ts`, `session.ts`, `call.ts`, `review.ts`, `router.ts`, `adapters/llm.ts`, tests) | `apps/agent-worker/*`, `apps/app/*`, `packages/ui/*`, `seed/*` | `.claude/agents/latency-guardian.md`, `.claude/agents/test-engineer.md` |
| **Wave 2 (Merge Wave 1 First!)** | **Child D — Shared Format, Live UI, Admin DNA & Intelligence UI (Slice 3 UI + Slice 6 + Slice 7 UI)** | `packages/shared/src/cardFormat.ts`, `packages/ui/src/components/SuggestionCard.tsx`, `apps/app/` (`features/settings/Knowledge.tsx`, `features/crm/attached.ts`, `features/cards/reducer.ts`, `features/call/components/CardStack.tsx`, `features/learning/*`, `features/coaching/*`, `features/intelligence/*`, `app/call.tsx`, `app/mini.tsx`, `app/intelligence.tsx`, `app/history/*`, tests) | `apps/agent-worker/*`, `packages/engine/*` (API consumer only) | `.claude/agents/web-performance-auditor.md`, `.claude/agents/code-reviewer.md`, `pnpm a11y` |
| **Wave 3 (Integration & Bake-Off)** | **Child E — Golden Suite & Live Benchmarks (Slice 8)** | `seed/demo/calls/*`, `apps/agent-worker/replay/*`, tuned `seed/models/default.yaml` & `seed/prompts/*`, `tests/test_replay.py`, `test_live_replay.py` | UI & DB schema files | `.claude/agents/latency-guardian.md`, `.claude/agents/test-engineer.md`, Master final checks |

### Standard Child-Session Brief Checklist (Copy Into Each `docs/prompts/zero-nonsense-*.md` or Subagent Prompt)
Every spawned child session MUST receive these exact instructions:
1. Read `CLAUDE.md`, `CONSTRAINTS.md`, `tasks/todo.md`, and ONLY your owned section of `docs/plans/zero-nonsense-intelligence-plan.md`.
2. Work strictly inside your assigned worktree/branch and **Owned Files**. Record any needed change outside your owned files as a blocker note in your return message instead of editing across boundaries.
3. Follow TDD (`tests first`), zero suppressions, zero hardcoded model IDs/prompt prose in code, EN+AR string parity, and `packages/ui` token rules.
4. Before reporting done: commit small conventional commits on your branch, update ONLY your section in `tasks/todo.md`, and run every test/typecheck/lint check scoped to your packages.
5. Return **at most 12 concise lines**: commits created, exact test/check results (with counts), any cross-stream dependency note, and remaining items.

### Cold-Start Resume Checklist (When Session Approaches Usage Limit)
1. Stop spawning new feature slices once context reaches ~65%.
2. Ensure all active child branches are merged cleanly (or cleanly pushed WIP commits listed in `tasks/todo.md`).
3. Update `tasks/todo.md` with exact `LAST_COMPLETED_SLICE`, `OPEN_WORKTREES`, `VERIFIED_CHECKS`, and `NEXT_ACTION`, update `docs/TRACKER.md`, commit/push, and exit with a 5-line handoff message so the next session resumes seamlessly.

---

## 7. Short Master Agent Execution Prompt

Save or pass this short prompt directly to your executing Master Agent:

```text
Read `CLAUDE.md`, `CONSTRAINTS.md`, `docs/TRACKER.md`, and `docs/plans/zero-nonsense-intelligence-plan.md` in full.

Act strictly as the Master Coordinator (follow §1 & §6 of the plan): keep your own context clean, create `tasks/plan.md` + `tasks/todo.md`, and delegate ALL exploration, implementation slices, test runs, and `.claude/agents/` specialist reviews (`tenancy-guardian`, `latency-guardian`, `security-auditor`, `code-reviewer`, `test-engineer`, `web-performance-auditor`) to child sessions / subagents in isolated branches with strict non-overlapping file ownership.

Execute sequentially by Wave: Wave 0 (Slice 1 schemas/ADRs/migration) -> Wave 1 parallel streams (Backend/Owner + Prompts/Python + TS Engine) -> Wave 2 (Shared card format + Minimal Live UI + Admin DNA + Company Intelligence Dashboard) -> Wave 3 (Golden benchmark bake-off — pause to confirm before spending live vendor credits on `pnpm replay:live`).

Checkpoint cleanly into `tasks/todo.md` after every merged slice so a fresh session can resume anytime if limits are hit. Begin with Wave 0 (Slice 1).
```


