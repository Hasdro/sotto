# Implementation Agent Prompt — AGN Sales Shield Owner Console

**Project:** AGN Sales Shield (Sotto) — vendor owner console
**Repo:** Hasdro/sotto, branch `main` (head `cb380271`, 4 Dec 2026 — re-verify the head before you start; if it has moved, read the new head's diff for the files you touch and report any conflict with this prompt)
**Companion documents (read all three before writing code):**
1. This prompt — the executable spec. It is standalone: every task states what to do, why, where, and how it will be judged.
2. `CODEBASE_ENGINEERING_AUDIT.md` — the senior-reviewed audit: corrections to the original report, confirmed findings with confidence labels, root causes, decisions D1–D9, and open questions U1–U6 / Q1–Q3.
3. `ADMIN_PANEL_UX_AUDIT.md` — the original audit report (4 Dec 2026): page-by-page live observations (§4A–4W), cross-page problems (§5), proposed IA (§6), design system (§7), component inventory (§8), roadmap (§9), risks (§10). Its §11 is superseded by this prompt. Where this prompt and the original report disagree, **this prompt wins** — the disagreements are listed as corrections C1–C9 in the engineering audit.

**Your job:** implement the tasks in §4, phase by phase, in order. You are the implementation agent. You write code; you do not re-audit the product, redesign the IA, or expand scope.

## 0. Project orientation (read this before touching code)

**What the product is:** Sotto is a real-time AI copilot for sales calls. The owner console is the vendor's admin panel for the whole platform: companies (tenants), provider keys, model routing, prompts, health, features, Zoho clients, billing-adjacent settings, bug reports, and audit logs. Live at `https://owner.104-168-48-116.sslip.io/owner`, signed in as the platform owner.

**Stack:** pnpm monorepo. Expo / React Native + TypeScript client app (`apps/app`) and Python 3.12 + Starlette + SQLite worker (`apps/agent-worker`, systemd behind Caddy). **This work covers the owner console only** — not the in-app Admin area (Expo/RN, `packages/ui`), not the client app, not landing pages.

**Owner console architecture (the part that matters):**
- Static HTML + vanilla JS. **No framework, no build step, no component system, no third-party UI library.** Strict CSP (`script-src 'self'`, no external hosts, no inline code). All rendering is per-view `load*`/`render*` functions rebuilding whole sections after every fetch, with a tiny `h()` helper.
- Base path on `main`: `apps/agent-worker/sotto_worker/cloud/owner/` — `index.html` (console SPA shell), `owner.js` (console views + tour + bug reports + audit log + account), `platform.js` (providers, routing, spend, prompts, engine, health, Zoho clients, sign-ups), `company.js` + `company.html` (company detail page), plus standalone pages `setup.html/.js/.py`, `logs.html/.js/.py`, `local-models.html/.js` + `local_models.py` (underscore), `memory.html/.js/.py` (served at `/owner/memory`), `coach.html/.js/.py`.
- Server side: `owner/routes.py` (owner APIs incl. `signup_hook`, `o_key_put`, `o_key_test`), `owner/platform.py` (routing gates, engine defaults, `signup_secret_ok`, `benchmark()`), `store.py` (`PLANS`, `owner_stats()`, `owner_companies()`, `_p95_30d`, `BUG_STATUSES`, audit), `app.py` (routes incl. company delete `?confirm=` enforcement), `metering/store.py` + `metering/prices.py` (spend), `routing/job.py` + `routing/store.py` (routing job), `seed/models/providers.yaml` (10 owner-settable stages), `seed/models/prices.yaml` (seed prices — "Seed data, not a quote").
- Styling: tokens live in `packages/ui/src/tokens.ts` ("Quiet Paper Glass": one blue `#005bbf`, 4-pt spacing grid, type scale 12–48 px, 44 pt touch targets). `tokens.css`/`components.css` are **generated copies** shared with Zoho pages and landing, with a staleness test — **do not hand-edit them**. Only `owner.css` is owner-specific and safe to edit directly.
- Auth: cookie auth; the console talks only to its own origin (`connect-src 'self'`). New pages need a file + an `owner_page` whitelist entry in `app.py`.
- **Live data (4 Dec 2026):** 1 company — AGN IT Services (trial, 43 days left, ends 16 Jan 2027), 3 users, 7 devices, 4/300 minutes this month, 32 calls in 30 days, speed p95 4,765 ms. Every list, filter, and count you see is a 1-company snapshot.

**How to verify state before you edit (do this first, §1 step 3):** the local R3 snapshot (`31cbd222`) in this workspace is **stale — do not use it**. Work from a fresh checkout of `main`. Before editing any file, open it on `main` and confirm the function/line this prompt cites still exists there; if it moved, note the new location in your phase report and proceed from the current code — do not blindly follow a stale line number.

**Tests:** do not invent test commands. Find the worker test command in the repo first (inspect `apps/agent-worker/package.json` and the repo-root scripts; the worker has jest suites). Run the relevant suite after each task and the full worker suite at each phase gate. If no test command exists for an area you changed, write the smallest test that covers the changed behaviour and say so in your report.

## 1. Agent execution protocol

1. Read this prompt completely, then the engineering audit, then the original report §4 for any task you are about to do.
2. Fresh checkout of `main`; record the head SHA in your first phase report. Re-verify the head before each phase.
3. Confirm the current codebase state before editing: open each file the task names, confirm the cited function/line exists, and note any drift. Do not repeat the original audit — use its findings as your starting point.
4. Complete SS-001 and SS-002 (Phase 0) before any other task. Do not skip them.
5. Work task by task, in phase order. Do not start a phase until the previous phase's acceptance criteria are met.
6. Run the specified tests after each logical change. If a test fails, fix it or report it — never weaken a test or a security control to make it pass.
7. Review your own diff after each task: no unrelated changes, no new dependencies, no secrets, no scope expansion. If you discover a major contradiction or a materially different implementation, stop and report it — do not silently re-decide.
8. Update task status and record evidence of completion per task (file + line, test output, screenshot or log where the task requires it).
9. Complete the phase acceptance criteria (§4, per phase) before proceeding to the next phase.
10. At the end of each phase, write a short phase report: tasks done, evidence, tests run + results, tasks blocked (with reason), decisions you had to make (there should be almost none — the decisions are made in §3), and anything you discovered that contradicts this prompt.

## 2. Guardrails

### Functional preservation
- Preserve existing business rules, user workflows, and API contracts (endpoint paths, request/response shapes, audit-log action names) unless a task explicitly requires a change.
- Preserve data compatibility: no migration that drops or renames stored data without an explicit task.
- Do not remove functionality because it appears unused without verifying its consumers (check callers first).
- Preserve the `?confirm=<exact name>` server enforcement for company delete (`app.py`).
- Preserve audit-log action names (`keys.delivered`, `zoho.read`, `zoho.fields.read`, `owner.zoho.fields.read`, …) — downstream filters and the Hide toggle depend on them.

### Scope control
- No unrelated refactoring. No new frameworks or dependencies without justification recorded in your phase report. No rewriting working modules. No changes to unrelated UI or behaviour. Keep each phase focused.
- Do not touch the in-app Admin area, the client app, landing pages, or Zoho customizations.
- Do not deploy, push, or publish anything without the owner's explicit go-ahead. Do not go live with placeholder Zoho hosted payment URLs (Round 3, Mac R-011).

### Security
- Never expose or copy secrets into source code, reports, or logs. Never commit a key, token, or password.
- Do not weaken security controls to make tests pass. Verify permissions on the backend; do not rely on frontend visibility restrictions.
- Do not run destructive security tests against production. All destructive testing is on the test company (SS-002).
- Handle migrations and sensitive data carefully; report any migration risk before running it.

### Code quality
- Follow existing project conventions where they are sound (vanilla JS, `h()` helper, native `<dialog>`, `ss-*` classes, `owner.css` for owner-only styles).
- Prefer existing shared services over creating duplicates. Keep abstractions justified and understandable.
- Add tests for new behaviour and corrected defects. Remove obsolete code only after verifying it is no longer required (check callers first).

### Change management
- Inspect the current state before modifying a file. Keep changes logically grouped (one task = one coherent diff). Explain unexpected discoveries in your phase report. Do not silently expand scope. Report blocked tasks rather than pretending they are complete.

## 3. Decisions already made (do not re-decide)

These are decided in the engineering audit §5 with rationale. They are repeated here because you must apply them without re-litigating them.

- **D1 — R1 gate: enforce, do not rewrite the subtitle.** A live stage requires a passing benchmark dated within the last 14 days; older or absent → blocked. Fix both guards together (`write_route` and `set_company_route`).
- **D2 — Speed p95: one statistic, `_p95_30d` (p95 of per-call p95s).** Remove the mean fallback and the `p95_avg` serialization. Every figure carries a labelled window.
- **D3 — Save pattern: one Save per section, dirty-state tracking, enabled only when something changed.** Per-row Save is forbidden. Immediate-save controls must state "Changes save automatically".
- **D4 — Destructive actions: one shared `confirmAction()` dialog.** Extract the duplicated helper to one file loaded by both pages; named target + stated blast radius; typed confirmation (`requireText`) for irreversible deletes.
- **D5 — Selectors: one shared vanilla searchable-selector component, no new dependency.** Native `<select>` only for short fixed lists (≤10 options).
- **D6 — Hash routing: read and write the existing `#v-*` scheme.** `show()` writes `#v-<view>`; `start()` reads it on load and restores the view; unknown hashes fall back to Overview. Company anchors stay `#sec-*`.
- **D7 — Data-centre list: one shared list, US first, then alphabetical.**
- **D8 — Shared components before page redesigns.** No page redesign starts before its shared component exists.
- **D9 — No new dependencies, no framework, no build step** unless explicitly justified and recorded.

**Do not decide:** Q1 (whether `team`/`custom` should be offered without a Zoho billing path — pricing decision for the owner; keep them visible, flag the gap), Q2 (freshness bound if 14 days is wrong — implement 14 days, note the assumption), Q3 (IP masking default — implement masked-by-default with a reveal; the owner can flip it).

## 4. Phases and tasks

**Priority key:** Critical = data corruption, safety, or a dead core path. High = trust, navigation, or consistency defects affecting daily use. Medium = polish and copy. Low = nice to have. **Parallel work:** tasks within a phase may run in parallel only if they touch different files; tasks sharing a file (especially `owner.js`, `platform.js`, `company.js`, `index.html`, `store.py`) are sequential unless the integration strategy is stated in the task. When in doubt, work sequentially.

### Phase 0 — Orientation and safety (do first, no exceptions)

**Objective:** establish a known-good baseline and a safe place to test. **Prerequisites:** none. **Expected outcome:** fresh `main` checkout recorded, test company exists, baseline tests pass (or their failure is recorded). **Gate to Phase 1:** SS-001 and SS-002 complete with written evidence.

#### SS-001 — Fresh checkout and state verification (Critical)
- **Objective:** confirm you are working from current `main` and that every file reference in this prompt is still accurate.
- **Required changes:** clone/checkout `main`; record the head SHA; open each file named in §0 and confirm the cited functions exist; list any drift (moved/renamed functions, changed line numbers) in your first phase report.
- **Files to inspect:** `apps/agent-worker/sotto_worker/cloud/owner/` (all), `store.py`, `app.py`, `metering/`, `routing/`, `seed/models/`.
- **Testing:** find the worker test command (inspect `package.json` scripts first — do not assume a command); run the full worker suite once and record pass/fail counts as the baseline.
- **Acceptance criteria:** head SHA recorded; drift list written (empty is fine); baseline test results recorded.
- **Risks:** a moved head can invalidate line numbers — that is expected; report it, do not silently follow stale references.

#### SS-002 — Create a test company (Critical)
- **Objective:** create a company that exists only for testing, so no destructive test ever touches AGN IT Services (production).
- **Required changes:** create a test company through the console's own New-company flow (trial plan, 1 seat, minimal minutes) or the equivalent API; name it unambiguously (e.g. "Test — do not use"); record its id. Verify it appears in Companies and its detail page opens.
- **Dependencies:** SS-001.
- **Preserve:** AGN IT Services must not be modified in any way during this task. Do not create the test company by copying AGN IT Services' data.
- **Testing:** open the test company's detail page; confirm all 9 sections render; confirm the console still shows AGN IT Services unchanged.
- **Acceptance criteria:** test company id recorded; its detail page renders; AGN IT Services untouched.
- **Risks:** creating test data in production — mitigate by using the trial plan with minimal limits and naming it clearly.

### Phase 1 — Critical correctness and safety

**Objective:** fix data corruption, dead core paths, and unguarded destructive actions; establish the shared Save and dialog patterns. **Prerequisites:** Phase 0 gate. **Expected outcome:** sign-ups can arrive, the R1 gate actually gates, the tour stops replaying, the three unguarded actions are guarded, per-row Save is gone from the two worst pages. **Gate to Phase 2:** all SS-101–SS-108 acceptance criteria met on the test company; worker suite green.

#### SS-101 — Enforce the R1 quality gate, with a freshness bound (Critical)
- **Objective:** a live stage must only take a model whose last benchmark passed *and* is fresh; unbenchmarked or stale models are blocked.
- **Evidence:** `owner/platform.py` L553–558 (`write_route`: blocks only if `bench is not None and not bench["ok"]`); same guard duplicated in `set_company_route` L755–760. `benchmark()` L441–456 returns the stored row with its `at` timestamp, which neither guard checks. Subtitle (Model routing): "A live stage only takes a model whose last benchmark met R1 (p95 ≤ 1500 ms)." All 10 stages show "Never benchmarked" live. `LIVE_STAGES = ("trigger", "suggest", "suggest_backup")` (L211).
- **Root cause:** the guard was written as a failure-blocker, not a pass-requirement; and it has no freshness check.
- **Required changes:** (1) In both guards, require `bench is not None and bench["ok"] and bench["at"] is within the last 14 days` for any stage in `LIVE_STAGES`; otherwise raise the existing `benchmark_failed` error. (2) Extract the check into one shared helper used by both guards — do not leave two copies of the logic. (3) Define the bound as one named constant (e.g. `BENCHMARK_MAX_AGE_DAYS = 14`) with a comment stating the assumption (two missed weekly runs; see engineering audit Q2). (4) Keep the error path and message identical to today for the failed-benchmark case; the new blocked cases (absent/stale) must return a distinct, human-readable error naming the stage and the reason ("no passing benchmark" / "benchmark is X days old").
- **Files to inspect / likely to change:** `owner/platform.py` (L441–456, L553–558, L755–760). **Do not change:** the benchmark storage format, the `LIVE_STAGES` tuple, or the R1 threshold (1,500 ms).
- **Dependencies:** SS-002 (test on the test company). **Preserve:** existing routes still serve traffic with their current models — this change only blocks *new* assignments that fail the gate; it must not retroactively un-route stages already using a model.
- **Avoid:** rewriting the subtitle instead of enforcing the gate; changing the benchmark job itself (out of scope — SS-405 covers verifying the job).
- **Testing:** unit tests for the shared helper: (a) no benchmark row → blocked; (b) failed benchmark → blocked; (c) passing benchmark 1 day old → allowed; (d) passing benchmark 15 days old → blocked; (e) non-live stage with no benchmark → allowed (gate applies to live stages only). Then, on the test company: attempt to assign an unbenchmarked model to a live stage via the UI and confirm it is refused with the new error; assign the same to a non-live stage and confirm it succeeds.
- **Acceptance criteria:** helper exists and is used by both guards; all five unit cases pass; UI refusal observed on the test company with a human-readable error; no existing stage route changed by the deploy.
- **Risks:** blocking legitimate re-assignments if existing benchmarks are all stale — check the current benchmark table first; if every stored benchmark is older than 14 days, report it in the phase report before enforcing (the gate would block all live-stage changes until the routing job runs).

#### SS-102 — Fix the sign-up webhook (Critical)
- **Objective:** Zoho Forms sign-ups can arrive, and approving one sends the invite.
- **Evidence:** `signup_hook` (`owner/routes.py` L820–832, route `/hooks/zoho-forms/signup` L1067) 401s every post when no secret is stored; `signup_secret_ok` (`owner/platform.py` L1984–1988) returns `False` when no rows exist. Live: queue empty, one `#hookState` line, "New secret" is a transparent ghost button, "Send test sign-up" looks enabled although it cannot succeed, Step 3 says "the secret generated below" but no secret area is visible. Approve stamps `approved_at` only and sends no invite (R3 `routes.py` — re-verify on `main` first).
- **Root cause:** no secret has ever been generated, and the setup flow hides that state instead of guiding the owner through it.
- **Required changes:** (1) Webhook setup becomes a visible health state, not one line: a banner on the Sign-up queue stating "No secret yet — the webhook refuses every sign-up" (already present as a warning; keep it) plus a secret area that appears after generation showing the secret **once**, with copy buttons for the POST URL and the header name/value. (2) "New secret" must read as a button (use the standard secondary button style, not ghost) and must confirm before rotating, because rotating kills the old secret. (3) "Send test sign-up" is disabled until a secret exists, with a tooltip stating why. (4) Approve must send the invite to the first admin (use the existing invite mechanism — find it; do not invent a new mail path) and record that in the row; if no invite mechanism exists, Approve must state that plainly instead of silently stamping `approved_at`. (5) Remove the unexplained "D-068" from the subtitle or link it to its definition.
- **Files to inspect / likely to change:** `owner/routes.py` (signup handlers), `owner/platform.py` (secret storage, approve), `owner/platform.js` (`loadSignups` render), `owner/index.html` (queue shell). Re-verify the Approve path on `main` before changing it.
- **Dependencies:** SS-002. **Preserve:** the webhook secret storage (hash-only, shown once) and the existing route path. **Avoid:** changing the Zoho Forms payload contract.
- **Testing:** on the test company: generate a secret (record that the old secret, if any, is invalidated only after confirmation); POST a test sign-up with the correct secret and confirm it appears in the queue; POST with a wrong secret and confirm 401 with the existing error body; approve the test sign-up and confirm the invite is sent (check the mail log / invite record, not just the `approved_at` stamp).
- **Acceptance criteria:** test sign-up arrives and is listed; wrong-secret POST still 401s; approve sends the invite (evidence: invite record or mail log entry); rotating requires confirmation.
- **Risks:** rotating a secret in production would break the live Zoho Forms integration — do all rotation testing on the test setup only; never rotate the production secret without the owner's explicit go-ahead.

#### SS-103 — Tour: persist dismissal and cancel the race (Critical)
- **Objective:** the tour plays once, on first run, and never yanks the owner back to Companies.
- **Evidence:** `owner.js` L70–85 (`start()` → `setTimeout(openTour, 600)` unless `localStorage.sotto.adminTourDone === "1"`); `closeTour()` L1439–1442 sets the flag only if the checkbox is checked; `openTour()` L1433–1438 resets the checkbox to unchecked every time; `renderTourStep()` L1422–1424 calls `show(step.view)` with step 0 = `companies` (L1394–1399). Observed live: tour re-appeared on every return from a standalone page (5/5) and after Done. M6: the 600 ms timer is not cancelled if the owner navigates first.
- **Root cause:** dismissal is persisted only via an unchecked-by-default checkbox, and the auto-play timer ignores navigation.
- **Required changes:** (1) `closeTour()` sets `sotto.adminTourDone = "1"` on **every** close path — Skip, Done, and the checkbox. The checkbox becomes redundant; remove it (do not keep a dead control). (2) Store the pending timer id and cancel it on the first manual view change (`show()` called by a user action) — if the owner navigates within 600 ms, the tour never opens. (3) Never auto-play the tour when arriving from a standalone page or the company page — only on first-ever console load in this browser profile. (4) Add a "×" close button that behaves exactly like Skip. (5) Keep the 5 steps and their copy as-is except step 1, which is already correct on `main` ("open its details page").
- **Files to inspect / likely to change:** `owner.js` (L70–85, L1394–1442). **Do not change:** the step contents, the tour's visual design, or the `localStorage` key name.
- **Dependencies:** SS-002. **Preserve:** the tour must still be launchable on demand via "Take the tour".
- **Testing:** in a clean browser profile: load the console, confirm the tour plays once; press Skip, reload, confirm it does not replay; repeat with Done. Then: load, click another view within 600 ms, confirm the tour never opens and the view stays where clicked. Then: go to a standalone page and return, confirm no tour.
- **Acceptance criteria:** all four scenarios pass; "Take the tour" still opens it on demand.
- **Risks:** the flag is per-browser-profile `localStorage` — a reset profile will replay the tour once. That is acceptable and must be noted in the phase report, not "fixed" by moving the flag server-side (out of scope).

#### SS-104 — Guard the three unguarded actions (Critical)
- **Objective:** Disable user, device Sign out, and Remove cap all require confirmation through the shared dialog.
- **Evidence:** Disable user (`company.js` L613–622, POST active toggle, toast "User disabled and signed out"); device Sign out (L647–653, DELETE); Remove cap (`platform.js` L1213, `btn("Remove cap", () => put(null))` — silently removes the only spend guardrail). Every other destructive action already uses `confirmAction()`.
- **Root cause:** these three call sites were written without the confirmation step the rest of the console uses.
- **Required changes:** route all three through `confirmAction()` (D4) with a named target and stated consequence: Disable user — "Disable <name> (<email>)? They will be signed out immediately."; device Sign out — "Sign out <device> (<user>)?"; Remove cap — "Remove the monthly spend cap for <company>? Calls will continue with no spend guardrail." Do not change the underlying POST/DELETE calls or their payloads.
- **Files to inspect / likely to change:** `company.js` (L613–622, L647–653), `platform.js` (L1213). **Depends on:** SS-105 defines the shared helper — do SS-105 first if you are extracting it, or guard with the existing local copies and let SS-105 unify them (state which order you chose in your phase report).
- **Dependencies:** SS-002. **Preserve:** the existing toast messages after the action completes.
- **Testing:** on the test company: click each action, confirm the dialog appears with the correct name/consequence, Cancel leaves state unchanged, Confirm performs the action and shows the existing toast.
- **Acceptance criteria:** all three show a confirmation dialog; Cancel is a no-op; Confirm works as before.
- **Risks:** low — confirmation only; no behaviour change after confirmation.

#### SS-105 — Deduplicate `confirmAction()` into one shared file (Critical)
- **Objective:** one definition of the destructive-confirmation dialog, loaded by both the console and the company page.
- **Evidence:** the helper is defined twice — `owner.js` L768 and `company.js` L120 (native `<dialog>`, title/body/blast/optional `requireText` type-to-confirm); `platform.js` relies on the `owner.js` copy. Any fix to the dialog must be made twice or it drifts.
- **Root cause:** the company page was built as a separate document with its own copy.
- **Required changes:** (1) Extract the helper to one shared file (e.g. `owner/confirm.js`) loaded by both `index.html` and `company.html` before their page scripts. (2) Delete both local copies. (3) Keep the exact same call signature and behaviour (title, body, blast text, `requireText` option) so all existing call sites work unchanged. (4) While extracting, add the missing "×" close button (behaves like Cancel) — the only behaviour change allowed in this task.
- **Files to inspect / likely to change:** `owner.js` L768, `company.js` L120, `index.html`, `company.html`, new shared file. Check the script-loading order and CSP implications before adding the file (it must be served from the same origin; add it to the page whitelist if the whitelist governs it).
- **Dependencies:** SS-104 (state your order in the phase report). **Preserve:** every existing call site's behaviour, including Delete company's `requireText: c.name` and the server `?confirm=` enforcement.
- **Avoid:** redesigning the dialog's appearance or adding a focus trap in this task (separate polish; do not expand scope).
- **Testing:** run the full worker suite; then on the test company trigger one confirmed action from each page (console kill switch, company-page Suspend) and confirm the dialog renders identically on both.
- **Acceptance criteria:** one definition exists; both local copies are gone; all existing call sites work unchanged; "×" closes as Cancel.
- **Risks:** a missed call site if a caller references the helper by a different name — grep for all callers before deleting.

#### SS-106 — Section Save bar replaces per-row Saves (Critical)
- **Objective:** one Save per section, enabled only when something changed; the 76 identical "Save" buttons disappear.
- **Evidence:** render sites verified in code: `company.js` L1790 (per stage row → 10) and L2010 (per engine setting → 66), plus 7 named saves = 83 save-like, 76 labelled exactly "Save"; `platform.js` L678 (44 per-row Saves on platform Live AI & Engine). Plan Save always enables and no-ops with a "Nothing changed" toast (R3 — re-verify on `main`); Models Save is the only one disabled when empty.
- **Root cause:** the per-row Save pattern was copied into every new section, including the 66-row engine section.
- **Required changes:** (1) Build one section Save bar component (D3): a bar at the foot of each section showing "Save changes" (disabled until dirty) + "Reset" (enabled only when dirty) + a "N changes" indicator. (2) Apply it to the company page sections (Plan, Integrations sub-sections, Models, Live AI & Engine) and to platform Live AI & Engine (44 rows). (3) Remove the per-row Save/Reset buttons in those sections. (4) Track dirtiness per section: compare current values to the loaded values; changing a value back to its original clears the dirty state. (5) Where a control saves immediately today (Features entitlements, Local models policy checkboxes — different tasks), do not touch it here; this task covers only the Save-button sections. (6) Keep every existing save endpoint and payload shape — only the UI that invokes them changes.
- **Files to inspect / likely to change:** `company.js` (L1790, L2010, named saves), `platform.js` (L678), `owner.css` (bar styling, owner-only — safe to edit), new shared component file.
- **Dependencies:** SS-002; SS-105 (dialog only if a dirty-section navigation guard is needed — do not add one in this task). **Preserve:** save endpoints, payloads, and success/error toasts. **Avoid:** autosave-everywhere (D3 rejected it); adding a navigation guard for unsaved changes (separate task, not in this phase).
- **Testing:** on the test company: change one engine setting, confirm the bar enables and shows "1 change", Save persists it (reload and confirm), Reset restores it; change a value and change it back, confirm the bar disables; confirm no per-row Save button remains in the converted sections.
- **Acceptance criteria:** zero per-row Save buttons in the converted sections; dirty tracking works (including change-back-to-original); saved values persist across reload; worker suite green.
- **Risks:** a missed per-row Save if a section renders rows from a second code path — grep for all "Save" render sites in both files before and after.

#### SS-107 — Disabled-until-valid on every primary action (Critical)
- **Objective:** no primary action looks submittable when its required fields are empty; each button's actual click behaviour is verified.
- **Evidence:** "Create", "Save", "Save client", "Save mailbox", "Change password", "Send to GitHub", "Save override" all render solid blue with required fields empty (live observation). Only Set cap is verified on click: it toasts "Enter a cap in US dollars" (`platform.js` L1207–1212) instead of submitting. The rest were never click-tested (U4).
- **Required changes:** (1) Click-test every primary action on the test company with empty required fields; record per button: toast vs submit vs no-op (this closes U4 — put the table in your phase report). (2) Convert every primary action to disabled-until-valid (D3 button standard): disabled while any required field is empty/invalid, with the missing field named inline. (3) Keep Set cap's toast as the fallback for any path that still reaches submit with an empty value (defence in depth — do not remove the guard).
- **Files to inspect / likely to change:** `owner.js`, `platform.js`, `company.js`, `index.html`, `company.html` (button render sites — find them per button; do not guess).
- **Dependencies:** SS-002, SS-106 (Save buttons in converted sections are already handled there — do not double-implement). **Preserve:** server-side validation (the client-side disabled state is an affordance, not a replacement). **Avoid:** changing validation rules — only when the button enables.
- **Testing:** per-button click test with empty fields (before: record behaviour; after: confirm disabled + inline message); then fill fields and confirm the button enables and submits.
- **Acceptance criteria:** the U4 table is complete; every primary action is disabled with empty required fields and names the missing field; valid input enables and submits.
- **Risks:** a button whose "required" fields are conditionally required (e.g. Custom header name, disabled until Auth mode is custom-header) — handle the conditional case explicitly; do not disable a button for a field that is not currently applicable.

#### SS-108 — Loading skeletons on every page and view (Critical)
- **Objective:** no page or view ever shows a blank white body while data loads.
- **Evidence:** all five standalone pages render content only after an async fetch into empty containers, with no SSR and no skeleton (Setup has no loading text at all); the console shows the same pattern on return. Only Style memory shows an explicit loading indicator.
- **Required changes:** (1) Add a skeleton state to every standalone page shell (static skeleton HTML in the page, replaced when the fetch resolves) and to every console view switch (skeleton shown by `show()` until the view's `load*` resolves). (2) Reuse one skeleton markup/CSS pattern (defined once in `owner.css`, used by all pages). (3) Keep Style memory's explicit "Loading…" text as the pattern's text variant. (4) Do not add SSR and do not change any fetch logic — this task is presentation only.
- **Files to inspect / likely to change:** `owner.js` (`show()`), the five standalone `.html` files + their `.js` files, `owner.css`.
- **Dependencies:** SS-002. **Preserve:** fetch logic, endpoints, and loaded content. **Avoid:** SSR; changing load order or adding caching.
- **Testing:** throttle the network (or add a temporary artificial delay in a test build — remove it after) and confirm every page shows its skeleton before content; confirm no page shows a blank white body at any point.
- **Acceptance criteria:** skeleton visible on all 5 standalone pages + console view switches under throttled network; no blank-white first paint observed.
- **Risks:** a skeleton that never clears if a fetch fails — the skeleton must be replaced by an error state on fetch failure, not left spinning. Implement that.

### Phase 2 — Shared foundations

**Objective:** one stats layer, real routing, one selector, one DC list, honest trust claims, one page shell. **Prerequisites:** Phase 1 gate. **Expected outcome:** the shared components from Phase 1 are joined by the shared data and navigation layers; page work in Phase 3 can build on them. **Gate to Phase 3:** all SS-201–SS-208 acceptance criteria met; worker suite green.

#### SS-201 — Stats cleanup: remove dead `p95_avg`, label every window (High)
- **Objective:** finish the F-01/F-06 fix: remove the dead mean computation and label every figure with its window.
- **Evidence:** `_p95_30d` (`store.py` L2353–2368) is already the single source of truth; `owner_stats` L2409 and `owner_companies` L2471 both call it. Dead code: `store.py` L2461–2462 computes `AVG(p95_ms)`, L2485 serializes `p95_avg_ms`; zero `p95_avg` references in `company.js`; `owner.js` L406 uses it only as a fallback for a key the API always returns. Live windows: "Calls this month" 1 (calendar month, UTC 1st) vs chart total 32 (rolling 30 days) vs company Recent calls 50 (42 days) — unlabeled.
- **Required changes:** (1) Delete the `AVG` subquery (L2461–2462) and the `p95_avg_ms` serialization (L2485). (2) In `owner.js` L405–408, remove the mean fallback — use `p95_ms_30d` directly. (3) Label every figure with its window in the UI: Overview "Calls this month" → "Calls · Dec 2026" (calendar month, UTC); rolling figures → "last 30 days"; company Recent calls → "last 42 days" (or the actual window the query uses — read it from the query, do not guess). (4) Add the p95 definition to a tooltip on the Speed card ("95th percentile of per-call p95 values, last 30 days").
- **Files to inspect / likely to change:** `store.py` (L2353–2368, L2409, L2461–2462, L2471, L2485), `owner.js` (L405–408, Overview render), `company.js` (Recent calls heading).
- **Dependencies:** SS-002. **Preserve:** the `_p95_30d` computation and every API response shape except the removed `p95_avg_ms` field (confirm no other consumer reads it — grep first). **Avoid:** changing any window definition — only labels.
- **Testing:** worker suite; then verify on the test company that Overview and Companies show the same Speed value and that every figure carries a window label.
- **Acceptance criteria:** no `p95_avg` reference remains in the codebase; both pages show identical Speed; all figures labelled.
- **Risks:** an external consumer of `p95_avg_ms` (e.g. the client app or a report) — grep the whole repo before deleting; if one exists, keep the field and document it instead.

#### SS-202 — Real hash routing on the `#v-*` scheme (High)
- **Objective:** reload lands on the same view; deep links work; Setup "Fix it" links can point at real routes.
- **Evidence:** no `location.hash` read in `owner.js`, `platform.js`, or `company.js`; `#v-account` is synthesized by `pageAddress()` (`owner.js` L1122–1127) and never read back. Reload → Overview. Setup `fix_href "/owner#providers"` (`owner/setup.py` L38) is dead.
- **Required changes:** (1) `show(view)` writes `#v-<view>` to the URL (use `history.replaceState`, not a navigation). (2) `start()` reads `location.hash` on load: if it matches `#v-<known view>`, open that view instead of Overview; unknown hashes fall back to Overview. (3) The tour must not override a hash-restored view — if a hash is present, the tour still plays only on first-ever load and must not switch the view away from the hash target (coordinate with SS-103's timer cancellation). (4) Keep company page anchors as `#sec-*` (separate scheme, separate page).
- **Files to inspect / likely to change:** `owner.js` (`show()`, `start()`, `pageAddress()`).
- **Dependencies:** SS-002, SS-103 (tour interaction). **Preserve:** the `#v-*` naming; the Report-an-issue dialog's Page field (it will now record a real, restorable URL). **Avoid:** a full client router; changing the company page's anchor scheme.
- **Testing:** load `/owner#v-spend`, confirm Spend opens; reload on each view, confirm it restores; load an unknown hash (`#v-nope`), confirm Overview; copy a view URL into a fresh tab, confirm it opens that view.
- **Acceptance criteria:** all four scenarios pass; no view switch breaks; tour does not fight hash restoration.
- **Risks:** the tour's `show(step.view)` calls will write hashes as the tour steps through views — that is correct behaviour (the URL reflects the tour's current view); confirm it does not create history spam (use `replaceState`, not `pushState`).

#### SS-203 — Shared searchable selector + shared per-user override (High)
- **Objective:** entities are picked, not typed; the per-user override exists once, not twice.
- **Evidence:** 26 native `<select>`s, zero searchable components; model picking is free text (typos fail server-side, 400 toast); Call logs and Local models each implement company select + free-text User ID + mode select independently, with raw IDs in lists and no delete control.
- **Required changes:** (1) Build one vanilla searchable-selector component (D5): an input that filters a list of `{value, label, description}`, keyboard navigable (arrow keys + Enter + Escape), with the selected item shown as its human label. No new dependency. (2) Use it for: model picking (Model routing + company stage rows), user picking (per-user overrides), template picking (company Templates — see SS-308), and company picking wherever a company list has more than one option. Keep native `<select>` for short fixed lists (port, auth mode, format, data centre — after SS-204). (3) Build one shared per-user-override component (company picker + user selector + mode select + delete control) and use it on both Call logs and Local models, deleting both local implementations. Overrides must list human names, not raw IDs. (4) Deleting an override means removing it (not re-submitting as "inherit" with no explanation) — the delete control must state what it does.
- **Files to inspect / likely to change:** new shared component file(s); `platform.js` (routing render), `company.js` (stage rows, templates), `logs.js`, `local-models.js`, `owner.css`.
- **Dependencies:** SS-002; SS-105 (shared-file loading pattern — reuse it). **Preserve:** the override API contract (company/user/mode values sent to the server must not change shape). **Avoid:** a library; changing the override semantics (inherit/on/off meanings stay identical).
- **Testing:** unit-test the selector's filtering and keyboard behaviour; on the test company, pick a model by typing a substring and confirm the correct value submits; create a per-user override by picking a user (not typing an ID) on each page and confirm it saves; delete it and confirm it is gone.
- **Acceptance criteria:** selector works for models and users; both pages use the one shared override component; no local copies remain; raw IDs no longer appear in override lists.
- **Risks:** accessibility regressions — the selector must be keyboard-operable and announce its state; test with keyboard only.

#### SS-204 — One data-centre list (High)
- **Objective:** the same 9 data centres, in the same order, with the same default, everywhere.
- **Evidence:** three hardcoded lists, all inline in `owner/index.html`: L248 `#dcDc` (eu first, US last, eu default), L259 `#ovrDc` (US first), L329–333 `#zohoDc` (US selected first). The secret form silently defaults to eu while the platform client is on us.
- **Required changes:** (1) Define the list once (D7: US first, then alphabetical: us, eu, in, au, jp, ca, cn, sa, uk — verify the full 9 against the existing lists; the order after US is alphabetical by code). (2) Render all three pickers from that one definition with US as the default everywhere. (3) Delete the three inline copies.
- **Files to inspect / likely to change:** `owner/index.html` (L248, L259, L329–333), and wherever the pickers are populated in JS (check whether JS also builds DC lists — grep first).
- **Dependencies:** SS-002. **Preserve:** the submitted values (DC codes sent to the server must be identical). **Avoid:** changing the set of DCs.
- **Testing:** open Zoho clients and Account; confirm all three pickers show the same order with US selected by default; save a per-DC secret on the test company and confirm the stored DC is US unless changed.
- **Acceptance criteria:** one definition; three identical pickers; US default everywhere.
- **Risks:** an existing per-DC secret stored under eu by the old default — check whether any per-DC secret exists before changing the default; if one does, report it (do not silently re-target it).

#### SS-205 — Bug reports: one status list, kept links, no duplicated "Reported from:" (High)
- **Objective:** filter and edit form share one status list with one casing; editing keeps context; created GitHub issues do not duplicate the source line.
- **Evidence:** C1 — the corruption bug is fixed on live main (`owner.js` L1359–1365 includes "submitted"). What remains: filter uses Title Case ("New", "Reviewed", "Submitted", "Closed") while the edit form uses lowercase; the edit form hides the "settings" location link and the GitHub link while editing. R3 code (re-verify on `main`): "Reported from:" is appended once by `bugreports.issue_body` and again by `github.issue_markdown`.
- **Required changes:** (1) One shared status list, sourced from the server enum (`store.py` L618), used by both the filter and the edit form, with one casing (Title Case for display; the submitted value stays the server's lowercase slug). (2) Keep the location link and the GitHub link visible in edit mode. (3) Verify the "Reported from:" duplication on `main`; if present, remove one of the two appends (keep the one in `issue_body`, remove the one in `issue_markdown` — or vice versa if the evidence points the other way; record which you removed and why). (4) Keep "Submitted" green-dot treatment as-is unless SS-402's palette work changes it — do not redesign status colours here.
- **Files to inspect / likely to change:** `owner.js` (bug render/edit), `store.py` (L618), the issue-body builders (find them; R3 names `bugreports.issue_body` and `github.issue_markdown` — re-verify on `main`).
- **Dependencies:** SS-002. **Preserve:** the server enum and the PATCH contract. **Avoid:** changing the triage workflow (New → Reviewed → Submitted → Closed stays as-is).
- **Testing:** on the test company: create a test bug report, edit it through every status, confirm the saved status matches the selection (especially Submitted); confirm the links stay visible in edit mode; submit a report to GitHub and confirm "Reported from:" appears exactly once.
- **Acceptance criteria:** one list, one casing; links visible in edit mode; no duplicated source line; status round-trips correctly for all four states.
- **Risks:** if the duplication is not present on `main`, close that sub-item as "not found" with evidence — do not force a change.

#### SS-206 — Audit log: honest toggle, both counts, real action filter, masked IPs (High)
- **Objective:** the log states what it hides, shows both counts, and lets the owner filter by real actions.
- **Evidence:** live: checked → "Showing 1–50 of 97"; unchecked → "Showing 1–50 of 316". The toggle hides `keys.delivered` and `zoho.read` but not `zoho.fields.read`. "Filter by action" is a free textbox with placeholder "Action prefix (e.g. owner)". Full IP addresses in every row. Detail values are raw internals (epoch timestamps, record IDs).
- **Required changes:** (1) Rename the toggle to exactly what it hides, e.g. "Hide key deliveries & Zoho reads (zoho.read)". (2) Show both counts: "97 shown · 219 hidden". (3) Replace the free-text action filter with a dropdown of the action names actually present in the log (populate from the API or a distinct-values query — do not hardcode). (4) Mask IP addresses by default (e.g. `104.29.203.xxx`) with a reveal control. (5) Render detail values humanely where the type is known: epoch-millisecond timestamps as dates; leave unknown detail strings as-is.
- **Files to inspect / likely to change:** `owner.js` (`loadAudit` render), the audit API (`store.owner_audit` / its `main` equivalent — re-verify), `owner.css`.
- **Dependencies:** SS-002. **Preserve:** audit-log action names and the underlying data (masking is display-only). **Avoid:** changing what is logged.
- **Testing:** toggle the checkbox and confirm both counts display; select an action from the dropdown and confirm the list filters to it; confirm IPs are masked by default and reveal on click.
- **Acceptance criteria:** toggle label matches its effect; both counts shown; action dropdown lists real actions; IPs masked by default; timestamps render as dates.
- **Risks:** the distinct-actions query could be expensive on a large log — if so, populate the dropdown from the currently loaded page plus a cached list, and record the limitation.

#### SS-207 — Provider "Works": state what was tested and when (High)
- **Objective:** every provider row says what "Works" actually verified and when, and saving a key tests it.
- **Evidence:** `o_key_put` (`owner/routes.py` L140–144) saves only; `o_key_test` L186–212: LLM → model-list fetch; AssemblyAI/Speechmatics → token mint; Deepgram/ElevenLabs → `ok=True` "saved (this vendor has no test address)". A stored "Works" never refreshes. Rotate's 20-minute retirement consequence is invisible in the UI.
- **Required changes:** (1) After a successful save, run the same test `o_key_test` performs and show its result on the row (do not leave a newly saved key showing a stale state). (2) Each row shows the test method in plain words ("Listed 11 models" / "Vendor issued a streaming token" / "This vendor has no test — key saved, not verified") plus the last-test date. (3) Rotate's dialog states the consequence ("The old key stops working in 20 minutes") via `confirmAction()` (D4). (4) "Bring your own" must state its actual default (the sub-line says "(default off)" while AGN IT Services' checkbox is checked — resolve which is true from the data and fix the copy or the default, not both blindly).
- **Files to inspect / likely to change:** `owner/routes.py` (L140–144, L186–212), `platform.js` (providers render), `owner.js` (if Rotate lives there — check).
- **Dependencies:** SS-002, SS-105 (Rotate dialog). **Preserve:** the test endpoints and their response shapes. **Avoid:** inventing a test for Deepgram/ElevenLabs — if the vendor has no test address, say so (do not fake a passing test).
- **Testing:** save a test key for a provider with a test and confirm the row shows the test result immediately; save for Deepgram and confirm the row says "not verified" rather than "Works"; rotate a test key and confirm the dialog states the 20-minute consequence.
- **Acceptance criteria:** every row states method + date; save triggers a test; Rotate warns; BYO default is truthful.
- **Risks:** running a live test on save adds latency and a failure mode — if the test fails, the key must still be saved (save and test are separate operations) and the row must show the test failure honestly.

#### SS-208 — Shared standalone-page shell + deduplicate Report-an-issue dialog (High)
- **Objective:** all five standalone pages share one shell; the Report-an-issue dialog exists once.
- **Evidence:** five standalone pages built as separate documents with separate serving patterns (whitelist vs `coach.py` routes vs Memory outside the whitelist); Style memory's back link is top-right "Back to Owner Console" while the other four are top-left "← Owner console"; Voice coach uses non-`ss-*` classes, no `fonts.css`/favicon. Report-an-issue dialog duplicated (R3: `index.html` L303–317 and `company.html` L64–78; logic in `owner.js` L725–826 and `company.js` L259–361 — re-verify on `main`).
- **Required changes:** (1) Build one shared page shell (back link top-left "← Owner console", page header, loading skeleton from SS-108) used by Setup, Call logs, Local models, Style memory, and Voice coach. (2) Unify the serving pattern: pick one mechanism (the whitelist — it is the majority pattern) and move the outliers to it; record which mechanism you chose and why. (3) Deduplicate the Report-an-issue dialog into one markup + one logic module loaded by both pages (reuse the shared-file pattern from SS-105). (4) Give Voice coach the shared classes/fonts/favicon (do not restyle it beyond adopting the shared shell).
- **Files to inspect / likely to change:** the five standalone `.html`/`.js` files, `app.py` (whitelist + serving), `index.html`, `company.html`, `owner.js`, `company.js`.
- **Dependencies:** SS-002, SS-105, SS-108. **Preserve:** every page's URL (do not rename routes); the dialog's POST contract (`/api/owner/github/issues`, `{title, body, page_url, screenshot_url?}`).
- **Avoid:** restyling pages beyond the shared shell; changing serving in a way that breaks auth (cookie auth must keep working on every page).
- **Testing:** open all five pages; confirm identical back link, header, and skeleton; open the Report-an-issue dialog from the console and from the company page and confirm identical behaviour; run the worker suite.
- **Acceptance criteria:** one shell on all five pages; one dialog definition; all URLs unchanged; no auth regression.
- **Risks:** the whitelist vs route overlap (Voice coach is served by two mechanisms) — remove the duplicate serving path only after confirming which one actually serves the page; check both before deleting either.

### Phase 3 — Page-by-page work

**Objective:** apply the shared components to each page's specific findings. **Prerequisites:** Phase 2 gate (and the per-task dependencies listed). **Expected outcome:** every §4 finding in the original report is either fixed or explicitly closed with evidence. **Gate to Phase 4:** all SS-301–SS-312 acceptance criteria met on the test company; worker suite green.

#### SS-301 — Overview: severity-ordered queue, consistent cards (High)
- **Objective:** the Needs-attention queue states severity and order; all stat cards behave the same way.
- **Evidence:** 5 queue items with no severity label or stated ordering; buttons 1–3 solid blue, 4–5 outline, unexplained; "1 company(s)" grammar; only the Speed card is clickable (red outline) among 7 identical cards; "Unanswered questions" (0) links nowhere; chart is image-only; "Snapshot updated 21:40" has no date.
- **Required changes:** (1) Severity labels (P0/P1/P2) + stated ordering (blocked revenue → quality breach → missing guardrail); one button style per severity. (2) Fix "1 company(s)". (3) Make all stat cards clickable with a visible affordance and a drill-down target — or make none clickable; do not leave one clickable card among dead lookalikes. (4) Link "Unanswered questions" to its list (find where such questions live; if no list exists, remove the card rather than linking nowhere). (5) Chart gets a data-table toggle; platform names in plain words ("Mac", "Web"); snapshot timestamp with date.
- **Dependencies:** SS-201 (window labels), SS-002. **Preserve:** the queue items' destinations. **Testing:** confirm ordering, severity labels, card behaviour, and the chart table on the test company.
- **Acceptance criteria:** severity + ordering visible; cards consistent; chart readable as a table; no dangling "Unanswered questions".

#### SS-302 — Companies: tab reuse, filter counts, distinct empty states (High)
- **Objective:** the list is navigable without tab proliferation and tells the owner what the filters contain.
- **Evidence:** every row click opens a fresh tab (3 AGN IT Services tabs observed); filter options have no counts; empty state "No company matches." is identical for a failed search and a failed filter, with no clear-filter action.
- **Required changes:** (1) Row click opens the company page in the same tab — or reuses an existing company tab if one is open (choose same-tab; it is the smaller change — record it). (2) Filter options show counts. (3) Two distinct empty states: "No company matches '<query>'" with a clear-search action, and "No companies with status <X>" with a clear-filter action.
- **Dependencies:** SS-002. **Preserve:** the row's deep link (`/owner/company.html?id=…`).
- **Acceptance criteria:** clicking a row twice does not open two tabs; counts visible; both empty states distinct with clear actions.

#### SS-303 — Spend: one cap concept, totals, scope labels (High)
- **Objective:** the owner can tell what the spend figure covers, what the cap is, and what happens at each threshold.
- **Evidence:** AGN IT Services $0.02 (estimate), no cap; the 80%/100% rule exists only in a banner; footnote says estimates come from the seed price file and BYO stages are not counted; two different caps (company spend cap vs routing-job budget cap) share the word "cap". Spend computation in `metering/` (`spend` L73, BYO excluded, practice excluded).
- **Required changes:** (1) Totals row. (2) Scope-label the figure ("Platform keys only — BYO stages not counted"). (3) The cap field states which cap it is ("Company monthly spend cap — separate from the routing-job budget cap"). (4) Surface the price file's staleness next to the figure, not only in the footnote ("Prices from seed table, checked 2026-11-14 — not a vendor bill"). (5) Keep Set cap's empty-click toast (C7) and add the disabled-until-valid state (SS-107 already covers the button; do not double-implement).
- **Dependencies:** SS-107, SS-201. **Preserve:** metering computation and cap semantics.
- **Acceptance criteria:** totals row present; scope and cap identity stated; price staleness visible.

#### SS-304 — Prompt studio: the publish/test workflow the subtitle promises (High)
- **Objective:** the owner can test a version and publish it from the page the subtitle describes.
- **Evidence:** subtitle promises "Test a version on the recorded calls, then publish", but there is no Publish button; the versions table has one row (v3, Default (seed), Live), Test column "—", Actions empty. Publish gating is real but silent (UI + server require a passing test before first publish; the seed row's Actions cell is hardcoded empty). Switching prompts discards unsaved drafts (`renderPrompt(true)` resets the editor, no dirty check). Validation: body 20–20,000 chars; variables must be a subset of the seed's. `prompt_check.py` is missing locally — re-verify on `main`.
- **Required changes:** (1) Show a Publish button (disabled until a passing test exists) with the reason stated when disabled ("Test this version first"). (2) Test column shows the last test result (quality · latency) instead of "—". (3) Dirty check on prompt switch: warn before discarding an unsaved draft (or keep the draft per prompt — choose warn-before-discard; it is the smaller change). (4) Keep the server gating as-is; this task is the UI that explains it.
- **Dependencies:** SS-106 (Save/dirty pattern — reuse it), SS-002. **Preserve:** publish/test endpoints and the server gating logic.
- **Acceptance criteria:** Publish appears after a passing test; Test column shows results; switching prompts with an unsaved draft warns first.

#### SS-305 — Features: one list, one order, stated autosave (High)
- **Objective:** kill switches and entitlements are one list, in one order, with the save behaviour stated.
- **Evidence:** the same 32 features listed twice (kill switches, then entitlements) in a different order and grouping; entitlements have checkboxes but no visible Save button or autosave statement (code: checkboxes PATCH immediately, revert + toast on error — R3, re-verify on `main`); 32 solid-red "Turn off for everyone" buttons with no warning before the click (kill does get a native `<dialog>` confirm with blast-radius text — R3; turning back on does not).
- **Required changes:** (1) One feature list, one order, one grouping — the entitlements table follows the kill-switch table's order. (2) State the autosave behaviour on the page ("Changes save automatically" next to the entitlements table) — or convert to the section Save bar (SS-106); choose the stated-autosave option here because the PATCH-on-change behaviour already exists and works. (3) Kill confirm keeps its dialog; turning a feature back on gets the same dialog (it is the same blast radius in reverse).
- **Dependencies:** SS-105 (dialog), SS-002. **Preserve:** the PATCH-on-change behaviour and the server feature enum.
- **Acceptance criteria:** one order; autosave stated; both directions of kill confirm.

#### SS-306 — Zoho clients: one register, actionable empty states (Medium)
- **Objective:** the page reads as one client register with next actions, not two forms and two empty lists.
- **Evidence:** "Per data centre" and "Overrides" are empty headings with good explanatory copy; Save buttons look enabled with empty required fields; "multi-DC", "D-064", "home us" unexplained; main-client summary ("Client ID ends YR1I · home us · saved 13 Nov 2026") matches Account's record.
- **Required changes:** (1) Each empty section gets its next action inline ("Save a per-DC secret above"). (2) Explain multi-DC in one line; drop or link "D-064" and "home us". (3) Disabled-until-valid on both Save buttons (SS-107 covers the button; the copy work is here).
- **Dependencies:** SS-107, SS-204 (DC list). **Acceptance criteria:** empty states actionable; jargon explained or removed.

#### SS-307 — Account: four named vaults (High)
- **Objective:** password, Zoho, email, and GitHub are four clearly separated sections, each stating what is saved and what removing it breaks.
- **Evidence:** three identical "Remove" buttons (plain-text, distinguished only by position); every save looks enabled with empty required fields; write-only fields (Username, Client ID/Secret, Token) look empty although values are saved; dates use DD/MM/YYYY + 24h while Zoho clients uses "13 Nov 2026"; two similar GitHub repos (Hasdro/sotto for issues vs Hasdro/sales-shield-logs for call logs) unexplained; subtitle omits GitHub.
- **Required changes:** (1) Name every Remove by its target ("Remove Zoho client", "Remove SMTP mailbox", "Remove GitHub connection") behind the shared dialog (SS-105). (2) Write-only fields show "Saved · <date>" chips instead of empty boxes. (3) Subtitle names all four sections. (4) Label each GitHub repo by purpose ("issues" vs "call logs"). (5) Dates follow SS-402's single format.
- **Dependencies:** SS-105, SS-107, SS-402. **Preserve:** the write-only storage semantics (never render a secret back into a field).
- **Acceptance criteria:** named Removes; saved chips; four sections named in the subtitle; repos distinguished.

#### SS-308 — Company detail: one navigation, explained Zoho fields, single plan source (High)
- **Objective:** the longest page in the console becomes navigable, its dangerous and confusing sections explained, and its plan lists single-sourced.
- **Evidence:** 83 save-like buttons (SS-106 covers the Save wall); two navigation systems (section links update the hash, summary cards do not; no active state); "Live AI & Engine" is the same label for two different settings sets (platform 44 vs company 66 — the extra 22 are Prompt Modes); templates note truncated ("These still need a source: …") with 1 of 20 selected, mostly lab/test templates; Zoho fields "4 of 4 missing on Deals" with a bare "Create 4 missing field(s)" button; company Audit is the unfiltered log (50 rows, keys.delivered 33×, no filters); Danger zone is one bare button (Delete uses `requireText` type-to-confirm + server `?confirm=` — confirmed on `main`, so the task is labelling, not adding confirmation); "Back to platform" disabled on all 10 stage rows with no explanation; plan order non-monotonic, hardcoded twice (M4).
- **Required changes:** (1) One navigation system: section links and summary cards both update the hash; scrolling updates the active link (coordinate with SS-202's hash work — the company page uses `#sec-*`, the console uses `#v-*`). (2) Rename the company section "Live AI & Engine (company overrides)" and show which of the 66 differ from platform. (3) Fix the truncated templates note (full text, no truncation) and surface template selection as a setup step. (4) Explain Zoho-field creation before the button (what it creates in the customer's CRM, that it is reversible by deleting the fields). (5) Give company Audit the platform log's filters (SS-206's components, reused). (6) Danger zone: label the button with its target and consequence ("Delete AGN IT Services and all its data — this cannot be undone") using the shared dialog (SS-105). (7) "Back to platform" gets a tooltip stating why it is disabled ("No custom stages — nothing to revert"). (8) Render both plan lists from one server-provided list sorted by seats (M4); keep team/custom visible (Q1 — flag the billing gap, do not hide them or invent prices). (9) Company page: explain the loading state ("Checking integrations…") so the transient 3-of-5 vs 4-of-5 discrepancy reads as progress, not a contradiction.
- **Dependencies:** SS-105, SS-106, SS-202, SS-206, SS-402. **Preserve:** the one-long-page form (do not revert to modals); the delete server enforcement.
- **Acceptance criteria:** one nav system with active state; overrides labelled; templates note complete; Zoho creation explained; company Audit filtered; Danger zone labelled; plan lists single-sourced and size-ordered.

#### SS-309 — Style memory: working filter, creation path (Medium)
- **Objective:** the page filters, and the owner can see how a first rule comes to exist.
- **Evidence:** filter "Filter companies or agents" + "mahsa" changed nothing (live observation); read-only by construction (no POST/PUT/DELETE in `memory.py`/`memory.js`); 4× "No rules yet." with no creation path; back link inconsistent (fixed by SS-208's shell); "Auto-apply" and "0 pending" unexplained.
- **Required changes:** (1) Fix or remove the filter: it must filter by agent name/email and company, with a result count. If the data model cannot support agent filtering, remove the box rather than leaving a dead control. (2) State where rules come from ("Rules are created from rated cards — see Learned instructions" with a link) or state plainly that rules are created elsewhere. (3) Explain "Auto-apply" and "pending" inline.
- **Dependencies:** SS-208, SS-002. **Preserve:** read-only semantics (do not add a write path in this task — the creation path lives elsewhere).
- **Acceptance criteria:** filter works or is gone; creation path stated; labels explained.

#### SS-310 — Voice coach: one save pattern, scope-labelled spend (Medium)
- **Objective:** the caps table uses the console's one save pattern and its spend figure states its scope.
- **Evidence:** "Month spend $0.00" vs Spend "$0.02" (different scopes, unstated); two checkboxes are status and control at once with an ambiguous plain-text Save; "1 companies loaded."; Status "ok" unexplained; subtitle uses raw keys `coach_stt, coach_llm, coach_tts`.
- **Required changes:** (1) Section Save bar (SS-106) — checkboxes become pure controls with dirty state. (2) Scope-label the spend ("Voice coach spend this month"). (3) Status values as a defined set with meaning ("ok — within cap"). (4) Human model names; fix the pluralisation.
- **Dependencies:** SS-106, SS-201. **Acceptance criteria:** one save pattern; spend scoped; status defined.

#### SS-311 — Setup guide: working Fix links, fixed layout (Medium)
- **Objective:** the guide's promises hold and its cards read correctly.
- **Evidence:** subtitle promises "Fix it links", none appear; providers step `fix_href "/owner#providers"` is dead (M5); companies step `"/owner"` lands on Overview (M5); card layout reads swapped (title/status top-right, description left); "Companies: 1 active" vs Companies "Trial"; "Test it" buttons never pressed in the audit (U5).
- **Required changes:** (1) Point Fix links at real routes (SS-202's hash routing): providers → the Providers view, companies → the Companies view. If a card has no failure state, the subtitle drops the "Fix it links" promise for that card — do not invent links. (2) Fix the card layout (title left, status right, description below). (3) One status word per company state ("Trial", not "active"). (4) Do not press "Test it" in production — SS-405 runs the checks.
- **Dependencies:** SS-202. **Acceptance criteria:** Fix links land on the named views; layout fixed; status wording consistent.

#### SS-312 — Call logs / Local models: use the shared override component (Medium)
- **Objective:** both pages use the one override component; their policy controls state how they save.
- **Evidence:** identical per-user override forms with typed User IDs (SS-203 covers the component); Local models' company-policy checkboxes have no Save button and no autosave statement; no column headers on the policy row; "D-095" unexplained on both pages.
- **Required changes:** (1) Replace both override forms with the shared component (SS-203). (2) Policy checkboxes: state "Changes save automatically" (they PATCH on change — verify on `main`) or convert to the section Save bar (SS-106) — choose based on what the code actually does; record the choice. (3) Column headers + one-line descriptions ("Text — local LLM endpoint", "Voice — local STT/voice endpoint"). (4) Drop or link "D-095".
- **Dependencies:** SS-203, SS-106. **Acceptance criteria:** shared component on both pages; save behaviour stated; headers present.

### Phase 4 — Copy, polish, verification

**Objective:** unify copy and formats, close the open questions with evidence, check responsive behaviour. **Prerequisites:** Phase 3 gate. **Expected outcome:** U1–U6 answered with evidence; copy verified from source; responsive behaviour checked. **Gate to Phase 5:** SS-401–SS-405 acceptance criteria met.

#### SS-401 — Human labels + glossary (Medium)
- **Objective:** no raw key, ID, or code is the visible label anywhere.
- **Evidence:** Live AI & Engine rows are raw setting keys (`verdicts.skip`); Prompt studio labels are raw prompt keys; Voice coach subtitle uses raw keys; Audit log details are epoch timestamps and record IDs; unexplained codes throughout (D-059, D-060, D-061, D-064, D-067, D-068, D-095, R1).
- **Required changes:** (1) Human label + one-line description for every setting, prompt, and model; raw key as 12 px grey subtext. (2) Build the naming registry server-side (the D-01 baseline item): the server returns `{id, name, description}` for features, prompts, and engine settings — do not leave the names in a JS map (only 13 of 32 feature names exist in a JS map on R3; live shows all 32, so complete the registry properly). (3) A glossary page (or inline explanations) for the D-codes and R1.
- **Dependencies:** SS-002. **Preserve:** the underlying keys/IDs (they stay as the stable identifiers; only the display changes).
- **Acceptance criteria:** no raw key is a row label; registry exists server-side; glossary covers every D-code used on a page.

#### SS-402 — One timestamp format (Medium)
- **Objective:** Asia/Dubai, absolute primary, everywhere.
- **Evidence:** three formats in use (Account DD/MM/YYYY + 24h; Zoho clients "13 Nov 2026"; Audit log "04 Dec 2026, 21:40 GST"); relative times mix with absolute ones with no rule.
- **Required changes:** one format function used by every page (absolute "04 Dec 2026, 21:40 GST" primary; relative "9 days ago" only as secondary text where the absolute date is also shown). Apply to Account, Zoho clients, Audit log, company Audit, Recent calls, Users "Last seen", Devices "Last seen".
- **Dependencies:** none (but coordinate with SS-307/SS-308, which touch the same pages — work sequentially on shared files).
- **Acceptance criteria:** every timestamp on every page uses the one format.

#### SS-403 — Grammar and pluralisation (Low)
- **Objective:** "1 companies", "1 company(s)", "3 live stage(s)" and similar errors are gone.
- **Required changes:** a pluralisation helper used wherever a count is rendered; fix all observed instances (Voice coach "1 companies loaded.", Overview "1 company(s)", Model routing "3 live stage(s)").
- **Acceptance criteria:** no known pluralisation error remains; helper exists for future counts.

#### SS-404 — Responsive check at ~768 px and ~390 px (Medium)
- **Objective:** establish whether the console works at tablet and phone widths, and fix what breaks.
- **Evidence:** never completed — the 27 Nov baseline's ~768 px check failed, and the 4 Dec audit did not complete it. Highest-value missing coverage.
- **Required changes:** (1) Check every console section + the company page at 768 px and 390 px in a real browser; record what breaks (horizontal scroll, clipped controls, unreadable tables) with screenshots. (2) Fix P0/P1 breakage (content unreachable or controls unusable); record P2 breakage as known issues with screenshots. Do not redesign the layout for mobile — make it usable.
- **Dependencies:** SS-002. **Acceptance criteria:** checklist of all sections at both widths with screenshots; P0/P1 breakage fixed.

#### SS-405 — Verification runs: close U2, U3, U5, U6 with evidence (High)
- **Objective:** answer the four open questions with observed evidence, not assertions.
- **Required changes:** (1) **U2:** test Report-an-issue Send with GitHub configured and unconfigured; record the button state before/after the config check returns. If it is submittable when empty, fix it under SS-107's rule (disabled-until-valid) and record the fix here. (2) **U3:** make a test call on the test company with STT main on AssemblyAI and no AssemblyAI key (or inspect call-failure logs); record whether the stage actually fails. If it fails, the "No key — will fail" copy stands; if it does not fail, correct the copy and record why. (3) **U5:** run all four Setup "Test it" checks on the test company; record pass/fail per card. A failing check is a new defect — file it with evidence, do not silently fix it in this task. (4) **U6:** verify every page subtitle from source (`index.html` / JS strings); correct any that differ from the source; investigate U1 (duplicate subtitle elements or a second render path) and record the cause if found.
- **Dependencies:** SS-002, SS-107. **Acceptance criteria:** a written verdict per question (U2/U3/U5/U6) with evidence (log, screenshot, or file + line).
- **Risks:** U3 requires a live call — use the test company only, and only the minimum call needed to observe the failure mode.

### Phase 5 — Final quality assurance and handoff

**Objective:** prove nothing regressed and hand over a clean record. **Prerequisites:** Phase 4 gate. **Expected outcome:** green suite, regression evidence, remaining-debt list. **Gate to done:** SS-501 acceptance criteria met.

#### SS-501 — Regression pass, docs, remaining-debt list (High)
- **Objective:** confirm the console works end to end after all phases, and record what is still open.
- **Required changes:** (1) Run the full worker suite + typecheck + lint (find the commands in the repo first). (2) Regression walkthrough on the test company: sign in → Overview → Companies → open test company → change one setting per converted section → save → reload → confirm persistence; create + approve a test sign-up (SS-102's flow); file a test bug report and submit it to GitHub; run one routing-job state check. (3) Update the docs that describe the console if any behaviour changed (tour, routing, save pattern). (4) Write the remaining-technical-debt list: everything known-open after your work (including Q1–Q3 if still unresolved, and any P2/P3 items you did not reach).
- **Dependencies:** all phases. **Preserve:** do not delete the test company until the owner says so — it is the regression fixture.
- **Acceptance criteria:** suite + typecheck + lint green (or failures listed with reasons); regression walkthrough recorded step by step; debt list written.
- **Risks:** a regression found late — report it and fix it in its own task; do not bundle a late fix into this task's diff.

## 5. Definition of done (whole project)

The project is done when **all** of the following hold:

1. Every task SS-001–SS-501 is complete with its acceptance criteria met, or explicitly closed with evidence ("not found on `main`", "blocked by <reason>", "deferred to the owner by <decision>").
2. The worker test suite, typecheck, and lint are green (or failures are listed with reasons).
3. No task's testing was performed on AGN IT Services; all destructive and state-changing tests used the test company.
4. No secrets appear in code, reports, or logs; no new dependencies were added without justification in a phase report.
5. A final handoff note exists listing: what changed (per phase), what is left (debt list from SS-501), and what the owner must check (Q1–Q3 and any blocked tasks).

**If you are blocked:** stop the blocked task, record the blocker with evidence, continue with independent tasks, and surface the blocker in your phase report. A blocked task is not a failed task — but a silently skipped one is.
