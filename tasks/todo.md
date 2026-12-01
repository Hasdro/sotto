# Zero-Nonsense Intelligence — Execution Checklist & Resume State

## Resume Checkpoint
- **INTEGRATION_BRANCH:** `phase9/zero-nonsense-intelligence`
- **LAST_COMPLETED_SLICE:** `Wave 1 Complete (Wave 1A merged @ 6fda97d, Wave 1B merged @ ceafbe0, Wave 1C merged on phase9/zero-nonsense-intelligence)`
- **OPEN_WORKTREES:** `Launching Wave 2 (Shared Card Format, Live UI, Admin DNA & Company Intelligence UI)`
- **VERIFIED_CHECKS:** `pnpm gen` synced (`bundle.json`); `pnpm replay --all` PASS (`p50=649 ms`, `p95=1093 ms <= 1500 ms`); `@sotto/engine` 14/14 files, 173/173 passed in 850 ms (`95.58%` stmts, `85.23%` branches); `pnpm -r --if-present typecheck` PASS (all 5 TS pkgs); `apps/agent-worker` `1062 passed` (1 cross-stream check `test_the_app_reads_the_same_catalog_file` fixed by Wave 2 `catalog.ts`), `check_coverage.py` `90.40%` (`pipeline/ 95.85%`, `router/ 97.13%`, `adapters/ 92.24%`), `mypy` 288 files 0 errors, `ruff` + `check-boundaries.sh` ok; `supabase test db` local-only
- **NEXT_RESUME_ACTION:** Complete Wave 2 (`phase9/zni-wave2-ui`), review (`web-performance-auditor` + `code-reviewer` + `pnpm a11y` + `check_bundle_size.py`) & merge, then execute Wave 3 (`phase9/zni-wave3-bakeoff`, pausing before live paid `pnpm replay:live`).

---

## Wave 0 — Slice 1: Governance ADRs, Schemas, Migration & Shared Protocol
**Owner:** Child 0 (`phase9/zni-wave0-slice1`) | **Status:** `[x] merged @ 5b04588`
- [x] Record ADRs `D-138`, `D-139`, `D-140`, `D-141` in `docs/DECISIONS.md` and update `docs/ARCHITECTURE.md` §3 tenant/global table registry
- [x] Update `packages/shared/src/card.ts` (`CardMessage.presentation`) + `packages/shared/src/context.ts` (`ContextSource` + lowercase integration pattern) + regenerate (`pnpm gen` -> schema, `sotto_worker/protocol/card.py`, `packages/engine/src/__tests__/bundle.json`, zero drift)
- [x] Add SQLite (`cloud/store.py`) + Supabase (`supabase/migrations/20261130000000_company_dna_and_engine_config.sql` + `supabase/tests/rls_isolation.test.sql` 332 assertions, local-only until Docker/pgTAP) for `company_dna`, enriched `playbook` (`details`, `follow_up`, `kind`), `platform_engine_config`, `company_engine_overrides`, and structured `audit` diffs (`previous_value`, `new_value`, `setting_key`)
- [x] Implement idempotent `migrate_legacy_context()` (preserving `company_settings["context"]` & `text_defaults["call_goal"]`, non-resurrecting `dna_row()` semantics on cleared legacy context, + retiring `context` in `RETIRED_SETTINGS` with transitional read/write-through compatibility)
- [x] Update `bundle.py` (`CLIENT_STAGES` via `company.py` shared `base_stage_params`, `build_bundle()` DNA + `engine_config` + `company_addendum` defaulting unset `prompt_mode` to `inherit`, respecting `ai_knowledge`), `company.py`, `cloud/app.py` (`needed_keys`, `settings_put`), and `packages/engine/src/types.ts`
- [x] Specialist review fixes (`tenancy-guardian` + `code-reviewer`): `prompt_mode` `"inherit"` default, cleared `legacy_migrated_context` non-resurrection, `owner.dna.updated` audit split, `settings_put` feature gate, shared `stage_params` helper, Supabase `id`/`created_at`/`dna_read`/`app.audit()`/`btrim` fixes + 10 extra pgTAP/SQLite isolation tests
- [x] Tests: `test_isolation.py`, `test_dna_migration.py`, `test_company.py`, `test_card_protocol.py`, `@sotto/shared` (29), `@sotto/engine` (77), `apps/agent-worker` (971, 90% coverage floors ok), `scripts/tests/run.sh`, `pnpm typecheck`, `ruff` + scoped `biome` + `check-boundaries`, `pnpm gen` drift check
- [x] Merged into `phase9/zero-nonsense-intelligence` (`5b04588`) + checkpoint updated

---

## Wave 1 — Parallel Streams (Blocked until Wave 0 merged)

### Child A — Backend & Owner Control (Slice 2 + Slice 7 API)
**Branch:** `phase9/zni-wave1-backend` | **Status:** `[x] merged`
- [x] Decouple `set_company_route()` from BYO in `cloud/owner/platform.py`; update `seed/models/providers.yaml` stages (`call_state`, `context_merge`, `quality_judge`)
- [x] Owner APIs: `/api/owner/engine-defaults` (`GET`/`PATCH` with bounds validation), `/api/owner/companies/{id}/engine-config` (`GET`/`PATCH`/`DELETE` + unknown `integration:*` defaulting `True`, blocking `company_prompt_addendum.*` bypass), `/api/owner/companies/{id}/prompts/addendum` (`PUT`/`DELETE`), `/api/owner/prompts/preview` (`GET`/`POST`), prompt `owner.prompt.*` audit diffs
- [x] Owner Console UI (`index.html`, `platform.js`, `company.html`, `company.js`, `owner.css`): Prompt Studio active-version loading + Addendum/Override switch + Revert-to-inherited + Compiled System+Turn preview; "Live AI & Engine" platform & per-company inheritance UI + reset + `integration:*` toggle
- [x] Slice 3 backend: `GET`/`PUT /api/v1/company/dna` (admin-only, `ai_knowledge`-gated, audited, reflected in `/api/v1/bundle`)
- [x] Slice 7 API (`cloud/intelligence/`, `cloud/features.json`): `company_intelligence` feature flag, `intelligence_observations` & `intelligence_clusters` tables (SQLite + Supabase migration `20261130010000_company_intelligence.sql` + `rls_isolation.test.sql` `plan(384)`), Confidence + Min-Calls + Jaccard Clustering + Playbook linkage safeguards, extended EN+AR PII scrubbing, RateLimit + bounded scan, team-scoped manager enforcement, routes (`POST /signals`, `GET /intelligence`, `POST .../add-to-playbook`, `POST .../dismiss`)
- [x] Specialist Reviews passed: `tenancy-guardian` (`PASS WITH NOTES`), `security-auditor` (`PASS` — 0 C/H/M), `code-reviewer` (`APPROVE`); `docs/ARCHITECTURE.md` §3 updated & `pnpm gen` synced
- [x] Merged into `phase9/zero-nonsense-intelligence`

### Child B — Prompts & Python Pipeline Parity (Slice 4 + Slice 5 PY)
**Branch:** `phase9/zni-wave1-prompts-py` | **Status:** `[x] merged`
- [x] Remove silent appends (`crm_brief`, `learned_instructions`) in `sotto_worker/pipeline/session.py`; update `prompts/registry.py`, `contracts.py` (`context_merge`), `seed/models/default.yaml`, and `prompt_check.py` live allowlist
- [x] Upgrade `seed/prompts/`: `suggest.md` v6 (`---turn---` prefix-cache split + consultative discipline + EN/AR dialect/tech terms + 4 verdicts + untrusted boundaries), `call_state.md` v2, `policy_watch.md`, `context_merge.md`, `company_dna_draft.md`, `intelligence_extract.md`, `review.md`, `followup.md`
- [x] Python `verdict.py` (strict 4-verdict parser, malformed->`SKIP`, org `engine_config.verdicts`, `presentation` on `seq==0`), `<recent_cards>` window (`split_why` stripped)
- [x] Python `adapters/llm/` cache-hit & usage telemetry (`cached_tokens`, `cache_read_input_tokens`, cached `_supports_stream_options` fallback on `OpenAILLM`)
- [x] Python Slice 5 parity: `audio.py` + `calls.py` configurable bilingual VAD & ellipsis `mid_thought` + sticky `"auto"` language confidence, `playbook/index.py` AR search normalization + contextual bypass gate (`>= 0.72` + `faq` + non-objection + non-repeat + `"say"` allowed), concurrent pending turn abort (`writer is None and not holding_sent`), 2-stage fail-safe `policy_watch.py` (with AR surface keywords & `TURN_MARKER` strip), per-provider RPM/TPM quota governor (`router/quota.py` per-request handle reconciliation)
- [x] `pnpm replay --all` PASS (`p50=649 ms`, `p95=1093 ms`, `Expectations: PASS`, `R2 drill p95=1260 ms`) + `1062` pytest + `check_coverage.py` (`90.40%` overall, `pipeline/ 95.85%`, `router/ 97.13%`, `adapters/ 92.24%`) + `mypy` + `ruff`
- [x] Specialist Reviews passed: `latency-guardian` (`PASS WITH NOTES`), `code-reviewer` (`APPROVE`); `pnpm gen` (`bundle.json`) & `prompt_check`/`preview_prompt` cross-stream syncs applied
- [x] Merged into `phase9/zero-nonsense-intelligence`

### Child C — Client TS Engine (Slice 3 engine + Slice 4/5/7 TS Engine)
**Branch:** `phase9/zni-wave1-ts-engine` | **Status:** `[x] merged`
- [x] Slice 3 engine: `context.ts` (`ContextEnvelope`, org `context_sources` filter with auto-ON `integration:*`, sync compaction + `context_merge` LLM distillation yielding to `suggest`)
- [x] Slice 4 engine: remove hidden prompt appends in `session.ts`; port `CallStateUpdater` (`call_state.ts`) + wire in `call.ts` (`onCallState` + `mergeCtrl.abort()`); `<recent_cards>` window; strict `VerdictParser` (`turns.ts`) + enabled-verdict enforcement + `presentation`; LLM SSE `usage` / `cached_tokens` parsing (`adapters/llm.ts` w/ cached `supportsStreamOptions`)
- [x] Slice 5 engine: configurable bilingual VAD + sticky `"auto"` language confidence (`spoken.ts` w/ `Number.isFinite` guard); port `EchoGate` (`echo_gate.ts`) -> `call.ts`/`session.ts`; AR search normalization + contextual bypass gate (`playbook.ts`); consecutive turn abort (`writer === null && !holdingSent` + microtask guard in `session.ts`); 2-stage fail-safe `policy_watch.ts`; per-provider RPM/TPM quota governor (`quota.ts` + `router.ts` w/ 429 cooldown fallback isolation)
- [x] Slice 7 engine: remove `MIN_RATINGS = 3` block in `review.ts`, add `quality_judge` (`scoreCardQuality`/`scoreCallQuality`), `intelligence_extract` (`extractIntelligence`/`runPostCallAnalysis` gated by `P2_BACKGROUND`), and Unicode EN/AR PII scrubbing (`scrubIntelligenceText`)
- [x] `@sotto/engine` tests: 14/14 files, 173/173 passed in 850 ms (`95.58%` stmts, `85.23%` branches, deterministic fake timers) + `pnpm -r --if-present typecheck` + `biome` + `check-boundaries.sh`
- [x] Specialist Reviews passed: `latency-guardian` (`PASS WITH NOTES`), `test-engineer` (`PASS`), `code-reviewer` (`APPROVE`)
- [x] Merged into `phase9/zero-nonsense-intelligence`

---

## Wave 2 — Shared Format, Live UI, Admin DNA & Intelligence UI (Blocked until Wave 1 merged)
**Branch:** `phase9/zni-wave2-ui` | **Status:** `[ ] pending Wave 1`
- [ ] Slice 6 shared formatter: `packages/shared/src/cardFormat.ts` (`formatCardContent`), remove duplicate `splitCardWhy`
- [ ] Slice 6 live UI: `SuggestionCard.tsx` (`live`, `presentation`, suppress badges/Why/ratings while live), `CardStack.tsx`, `app/mini.tsx` (sanitized `copyText`), `app/history/*` & after-call `Why?`/ratings, `features/cards/reducer.ts` monotonic `turnSeq` ordering
- [ ] Slice 3 UI: `GET/PUT /api/v1/company/dna` wiring in `Knowledge.tsx` + `admin/settings.tsx` (structured fields + legacy migration banner + website/pitch auto-fill drawer, EN+AR), `features/crm/attached.ts` (`agent_note` quick context, opt-in `prior_calls` matcher, `crm:zoho` `ContextSource` bridge), `app/call.tsx` (`CallStatePanel` fed by `CallStateUpdater`)
- [ ] Slice 7 UI: add `"company_intelligence"` to `apps/app/features/flags/catalog.ts` (fixes `test_the_app_reads_the_same_catalog_file`), auto-trigger post-call quality + PII-scrubbed intelligence signal upload (`learning/learn.ts`, `coaching/signals.ts`), `features/intelligence/*` + `app/intelligence.tsx` (Objections, Missed Opportunities, Recurring Questions, Playbook Gaps + 1-click Add to Playbook / Dismiss), links in `coaching.tsx` / `reports.tsx` / `AppShell.tsx`, and sync `scripts/a11y.mjs` `OWNER_VIEWS` with `PLATFORM_VIEWS` (`"engine"`)
- [ ] Tests (Jest/Vitest EN+AR, Light/Dark, 390/1280) + `pnpm a11y` + `check_bundle_size.py` (`<= 700 KB`)
- [ ] Specialist Reviews before merge: `web-performance-auditor` + `code-reviewer`
- [ ] Merged into `phase9/zero-nonsense-intelligence`

---

## Wave 3 — Golden Suite & Live Benchmark Bake-Off (Blocked until Wave 2 merged)
**Branch:** `phase9/zni-wave3-bakeoff` | **Status:** `[ ] pending Wave 2`
- [ ] Add golden scripts `04-small-talk-skip.json`, `05-mid-thought-continuity.json`, `06-long-call-state-and-no-repeat.json`, `07-arabic-mixed-tech.json`, `08-policy-guard-and-no-safe-answer.json`
- [ ] Upgrade `apps/agent-worker/replay/` (`synthetic.py`, `live.py`, `quality.py`) for `WARNING:`, `CallStateUpdater`, `<recent_cards>`, `agent_policy_watch`, `SKIP` accuracy, `cached_tokens` ratio, and token cost
- [ ] Run `pnpm replay --all` + replay unit tests
- [ ] **OWNER GATE:** Confirm with owner before running `pnpm replay:live` with paid vendor credits
- [ ] Run `pnpm replay:live` bake-off, lock winning defaults in `seed/models/default.yaml` + tuned `seed/prompts/*`
- [ ] Specialist Reviews: `latency-guardian` + `test-engineer`
- [ ] Full monorepo gate: `pnpm gen && pnpm typecheck && pnpm lint && pnpm test && pnpm replay --all && pnpm a11y` + `check_bundle_size.py`
- [ ] Merged into `phase9/zero-nonsense-intelligence` + update `docs/TRACKER.md`
