# Owner console — Phase 3 report (page-by-page work)

Plan: `ADMIN_PANEL_IMPLEMENTATION_AGENT_PROMPT.md` §4 Phase 3. Branch: `int/adm`. Written by the orchestrator from the helpers' reports and the Mac gate (O-06). Every task was built by a Claude helper in its own local worktree (`orc/<task>`), reviewed and merged with `--no-ff` (O-18: these tasks need the Chromium harness on the Mac). Waves were set by shared files: `index.html` and `owner.css` take one task per wave (O-21). Before the SS-311 change to `setup.py`, which SEC Task 3.1 also changed, `int/adm` first took `int/sec`'s head (O-25: `e590886`, `e15c356`).

## Results

| Task | Branch | What changed | Evidence | Status |
|---|---|---|---|---|
| SS-301 Overview | `orc/adm-p3-console-a` | Needs-attention queue shows P0/P1/P2 labels and states its order (blocked revenue → quality breach → missing guardrail), with one button style per severity. "1 company(s)" is fixed on the server. No stat card is clickable: only Companies has a drill-down view, and the spec allows "make none clickable". The "Unanswered questions" card is removed because no owner view lists those questions (the spec says remove it). The chart has a data-table toggle, platform names are in words, and the snapshot time carries its date. | `test_owner_stats_attention.py`; `SS-301.mjs` | merged |
| SS-302 Companies | `orc/adm-p3-console-a` | A row opens the company in the same tab (recorded as the choice), and the name is a real link. Filter options show counts within the current search. Two distinct empty states, each with its clear action. | `SS-302.mjs` | merged |
| SS-303 Spend | `orc/adm-p3-console-b` | A totals row gives the spend sum, the cap sum and "k of n have a cap". The figure is scope-labelled "Platform keys only — BYO stages not counted". The cap states which cap it is, "Company monthly spend cap — separate from the routing-job budget cap", and shows the routing-job cap. Price staleness ("Prices from seed table, checked <date> — not a vendor bill") sits above the table and in the totals row. Set cap stays disabled until valid (SS-107). | `SS-303.mjs` (totals = `/api/owner/spend`) | merged |
| SS-304 Prompt studio | `orc/adm-p3-console-b` | Publish shows for every version that is not live. It is disabled with its reason ("Test this version first", or "Test failed — fix the prompt, then test again") and enables after a passing test. The Test column shows the stored result (pass/fail, quality, p50/p95). Switching prompt, level or company with an unsaved draft asks first (the shared dialog), and Cancel restores the selection. `#promptCompany` is the shared SearchSelect. Server gating is unchanged. | `SS-304.mjs` | merged |
| SS-305 Features | `orc/adm-p3-console-a` | The kill-switch and entitlements tables share one order and grouping. "Changes save automatically" is stated. Turning a feature back on uses the same typed confirm as turning it off (review fix). | `SS-305.mjs` | merged |
| SS-306 Zoho clients | `orc/adm-p3-console-b` | Multi-DC is explained in one line, and "D-064" and "home us" are gone. Each empty list states its next action and has a "Go to the form" button that focuses the field. `#ovrCompany` is the shared SearchSelect. This also fixed a latent error: the Zoho view called an undefined `table()` once a list had rows. | `SS-306.mjs` (saves a real override, asserts the exact company id) | merged |
| SS-307 Account | `orc/adm-p3-console-a` | The subtitle names all four sections. Every Remove is named by its target behind the shared dialog. Write-only fields show "Saved · <date>" chips. The GitHub repo is labelled "Issues repository", with call logs pointed to their own page. | `SS-307.mjs` (secrets seeded and asserted never rendered) | merged |
| SS-308 Company detail | `orc/adm-p3-company` | One navigation system: links and summary cards both set `#sec-*`, the active link follows clicks and scrolling, and hash changes and page loads are handled. The company section is "Live AI & Engine (company overrides)", with "N of M settings differ from platform" and a per-row marker. The templates note is a full list, and template selection is a setup step. Zoho-field creation is explained before its button: what it creates, that stage and amount are never written, and how to undo it. Company Audit has the platform log's filters, through the shared `audit-view.js`, which the console's Audit view now uses too (its copies deleted). The Danger zone button names its target and consequence. "Back to platform" says why it is disabled. Both plan lists (company page and new-company dialog) come from one `plans.js`, in size order, with team and custom kept. | `test_owner_company_page.py` (parity with `store.PLANS`, order, no hardcoded options, script order); `audit-view.test.cjs`; `SS-308.mjs` | merged |
| SS-309 Memory | `orc/adm-p3-memory` | The filter narrows agents as well as companies, with a count line. The creation path is stated in plain text. The page stays read-only. | `SS-309.mjs` | merged |
| SS-310 Voice coach | `orc/adm-p3-coach` | One Save bar, with one PUT per changed company. "Voice coach spend this month" label, a status legend, and stage names in words. | `SS-310.mjs` | merged |
| SS-311 Setup guide | `orc/adm-p3-setup` | Fix links land on real views (`/owner#v-providers`, `/owner#v-companies`). A card with no failure state (local models) has no Fix link, and the page lead promises a Fix link only for a step that needs attention. The layout is title left, status right, description below. Company states use the Companies view's words ("1 Trial"). | `test_owner_setup.py`; `SS-311.mjs` (forces a failure via interception; never presses Test it) | merged |
| SS-312 Call logs + Local models | `orc/adm-p3-logslm` | The shared override component was already in place (SS-203). Autosave is stated on the page. A column header strip was added. D-095 is removed from the headings. | `SS-312.mjs` | merged |

## Gate

Mac, `int/adm` `040d532` → `540cb14`, 6 Dec 2026. Round 1 failed on one item, fixed in round 2.

| Check | Result |
|---|---|
| `pnpm typecheck` (TS + mypy strict) | ok |
| `pnpm lint` (biome + ruff + check-boundaries) | ok |
| worker pytest + coverage | 1320 passed, 91% (floors ok) |
| app jest | 860 passed |
| ui / engine / shared / supabase fn | 130 + 195 / 214 / 36 / 12 passed |
| desktop `npm test` | 41/41 |
| `pnpm gen` | clean diff |
| web export + bundle | 671 KB / 700 KB |
| replay (`int/sec` live-path changes are merged here) | 28 cards, p50 717 / p95 1115 ms, R4 0 |
| `pnpm a11y` | round 1: 4 critical (`aria-required-parent`: the SS-312 header strips on Call logs and Local models used `role=row` outside a table, light and dark) → `540cb14` → round 2: 106 page checks, 0 serious |
| gitleaks | no leaks |
| no added skips or suppressions | ok |
| `pnpm verify:owner` (all checks) | 30/30 PASS: SS-002, SS-101–SS-107, SS-108a, SS-108b, SS-201–SS-208, SS-301–SS-312 |

Gate fix made by the orchestrator (O-16, no behaviour change): `540cb14`. The header strips stay as visible text headers without ARIA table roles, and `SS-312.mjs` finds them by class.

## Notes for later phases and for the owner

- SS-301: the server still sends only red/amber; the P0/P1/P2 mapping per queue item is client-side (`owner.js`). P0 = sign-ups waiting and a live stage without a key; P1 = speed, bug reports, unanswered questions, spend-cap alert; P2 = routing job, missing spend cap.
- SS-301: `SS-201.mjs` lost its one "Unanswered tile carries the month" assertion, because the tile no longer exists.
- SS-307 / SS-308: dates keep today's format until SS-402 (Phase 4).
- SS-309: no Learned-instructions owner page exists, so the creation path is plain text, not a link.
- SS-310: the plan's "$0.02 vs $0.00" evidence was not found in the code; the label fix stands on its own.
- SS-312: the column header strip is not grid-aligned with the rows, because `owner.css` was out of that wave's scope. This moves to SS-404 (Phase 4, responsive pass).
- SS-303: the totals row reuses existing classes; `owner.css` was not changed in that wave.
- SS-304: Test and Publish still reload the editor, so text left unsaved when you press them is lost. This is outside the spec and left as is.
- SS-306: the multi-DC note and empty states only explain; per-DC secrets and overrides save exactly as before.
- SS-308: plan labels are built from the plan figures ("Growth · 10 seats · 5,000 min"). team and custom still have no Zoho price (Q1, billing gap flagged, nothing invented).
- SS-311: the call-logs card's Fix link goes to the standalone `/owner/logs.html` page (a real page, not a console view). "Test it" was never pressed; SS-405 runs those checks.
- Cross-track: merging `int/sec` into `int/adm` (`e590886`) broke 58 cloud tests, because SS-207's test fake did not take PERF-04's `http_client` argument. The orchestrator's merge fix `39ac5e3` touched tests only and changed no assertion.
