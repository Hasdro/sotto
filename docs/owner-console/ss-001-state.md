# SS-001 — Owner Console State & Drift Report (`int/adm`)

## 1. Head SHAs

- **Started from (`origin/int/adm`):** `3e15c5d65494cd03347a06bfa84cbf99ef7ce308` (`3e15c5d6`, `merge: SEC 0.4b owner issue-attachments route (agy/sec-p0-ownerattach, job #18)`, 11 commits ahead of `origin/main` `efa6e58d6cb1489a169cabd36b19808c296da68c`)
- **Plan cited head (`main`):** `cb380271` (`cb3802717ce8e9dfe8af2d624631318e0400c5f6`, 4 Dec 2026)
- **Branch created:** `agy/adm-p0-state2`

## 2. Drift Table (§0 and SS-101 – SS-501)

| Task | Cited reference | Found at (file:line on int/adm) | Status | Note |
| --- | --- | --- | --- | --- |
| §0 | `apps/agent-worker/sotto_worker/cloud/owner/index.html` (console SPA shell) | `apps/agent-worker/sotto_worker/cloud/owner/index.html:1-434` | ok | Present |
| §0 | `owner/owner.js` (console views, tour, bug reports, audit log, account) | `apps/agent-worker/sotto_worker/cloud/owner/owner.js:1-1462` | ok | Issue attachment upload URL updated to `/api/owner/issue-attachments` in SEC 0.4b (`L1185`) |
| §0 | `owner/platform.js` (providers, routing, spend, prompts, engine, health, Zoho, sign-ups) | `apps/agent-worker/sotto_worker/cloud/owner/platform.js:1-1230` | ok | Present |
| §0 | `owner/company.js` + `owner/company.html` (company detail page) | `apps/agent-worker/sotto_worker/cloud/owner/company.js:1-2149`, `apps/agent-worker/sotto_worker/cloud/owner/company.html:1-104` | ok | Issue attachment upload URL updated to `/api/owner/issue-attachments` in SEC 0.4b (`company.js:367`) |
| §0 | `owner/setup.html`, `setup.js`, `setup.py` | `apps/agent-worker/sotto_worker/cloud/owner/setup.html:1-27`, `apps/agent-worker/sotto_worker/cloud/owner/setup.js:1-60`, `apps/agent-worker/sotto_worker/cloud/owner/setup.py:1-82` | ok | Present |
| §0 | `owner/logs.html`, `logs.js`, `logs.py` | `apps/agent-worker/sotto_worker/cloud/owner/logs.html:1-60`, `apps/agent-worker/sotto_worker/cloud/owner/logs.js:1-131`, `apps/agent-worker/sotto_worker/cloud/owner/logs.py:1-70` | ok | Present |
| §0 | `owner/local-models.html`, `local-models.js`, `local_models.py` | `apps/agent-worker/sotto_worker/cloud/owner/local-models.html:1-54`, `apps/agent-worker/sotto_worker/cloud/owner/local-models.js:1-121`, `apps/agent-worker/sotto_worker/cloud/owner/local_models.py:1-71` | ok | Present |
| §0 | `owner/memory.html`, `memory.js`, `memory.py` (served at `/owner/memory`) | `apps/agent-worker/sotto_worker/cloud/owner/memory.html:1-34`, `apps/agent-worker/sotto_worker/cloud/owner/memory.js:1-91`, `apps/agent-worker/sotto_worker/cloud/owner/memory.py:60-61` | ok | Route `/owner/memory` at `memory.py:60`, `/owner/memory.js` at `L61` |
| §0 | `owner/coach.html`, `coach.js`, `coach.py` | `apps/agent-worker/sotto_worker/cloud/owner/coach.html:1-44`, `apps/agent-worker/sotto_worker/cloud/owner/coach.js:1-114`, `apps/agent-worker/sotto_worker/cloud/owner/coach.py:1-114` | ok | Present |
| §0 | `owner/routes.py` (`signup_hook`, `o_key_put`, `o_key_test`) | `apps/agent-worker/sotto_worker/cloud/owner/routes.py:820-855`, `apps/agent-worker/sotto_worker/cloud/owner/routes.py:140-144`, `apps/agent-worker/sotto_worker/cloud/owner/routes.py:186-212` | ok | All three handlers present at cited lines |
| §0 | `owner/platform.py` (routing gates, engine defaults, `signup_secret_ok`, `benchmark()`) | `apps/agent-worker/sotto_worker/cloud/owner/platform.py:538-586`, `apps/agent-worker/sotto_worker/cloud/owner/platform.py:737-784`, `apps/agent-worker/sotto_worker/cloud/owner/platform.py:2191-2275`, `apps/agent-worker/sotto_worker/cloud/owner/platform.py:1984-1988`, `apps/agent-worker/sotto_worker/cloud/owner/platform.py:441-456` | ok | `write_route`, `set_company_route`, `engine_defaults_out`/`resolved_company_engine_config`, `signup_secret_ok`, `benchmark` |
| §0 | `store.py` (`PLANS`, `owner_stats()`, `owner_companies()`, `_p95_30d`, `BUG_STATUSES`, `audit`) | `apps/agent-worker/sotto_worker/cloud/store.py:59-67`, `apps/agent-worker/sotto_worker/cloud/store.py:2416-2480`, `apps/agent-worker/sotto_worker/cloud/store.py:2482-2525`, `apps/agent-worker/sotto_worker/cloud/store.py:2389-2404`, `apps/agent-worker/sotto_worker/cloud/store.py:632`, `apps/agent-worker/sotto_worker/cloud/store.py:731-759` | moved | `BUG_STATUSES` shifted +14 lines (`L632`); `_p95_30d`/`owner_stats`/`owner_companies` shifted +36 lines; `owner_audit` is at `store.py:2819-2857` |
| §0 | `app.py` (routes incl. company delete `?confirm=` enforcement, `owner_page` whitelist) | `apps/agent-worker/sotto_worker/cloud/app.py:1840-1846`, `apps/agent-worker/sotto_worker/cloud/app.py:2136-2165`, `apps/agent-worker/sotto_worker/cloud/app.py:2320-2323`, `apps/agent-worker/sotto_worker/cloud/app.py:2506-2507` | ok | `o_company_delete` enforces `?confirm=` at `L1841-1844`; `owner_page` whitelist at `L2140-2159` |
| §0 | `metering/store.py` + `metering/prices.py` | `apps/agent-worker/sotto_worker/cloud/metering/store.py:1-219`, `apps/agent-worker/sotto_worker/cloud/metering/prices.py:1-134` | ok | Present |
| §0 | `routing/job.py` + `routing/store.py` | `apps/agent-worker/sotto_worker/cloud/routing/job.py:1-285`, `apps/agent-worker/sotto_worker/cloud/routing/store.py:1-165` | ok | Present |
| §0 | `seed/models/providers.yaml` (10 owner-settable stages) | `seed/models/providers.yaml:126-137` | differs | Contains **11** owner-settable stages (`context_intake` added at `L134` after `cb380271`) |
| §0 | `seed/models/prices.yaml` ("Seed data, not a quote") | `seed/models/prices.yaml:1-94` | ok | Seed disclaimer at `L1`; `checked: 2026-11-14` at `L6` |
| §0 | `packages/ui/src/tokens.ts`, `tokens.css`, `components.css`, `owner.css` | `packages/ui/src/tokens.ts:1-521`, `apps/agent-worker/sotto_worker/cloud/owner/tokens.css:1`, `apps/agent-worker/sotto_worker/cloud/owner/components.css:1`, `apps/agent-worker/sotto_worker/cloud/owner/owner.css:1-1264` | ok | Staleness test in `packages/ui/src/css.test.ts:8-30` |
| §0 | `apps/agent-worker/package.json` ("the worker has jest suites") | missing | missing | No `apps/agent-worker/package.json`; worker uses `apps/agent-worker/pyproject.toml:39-57` (pytest/ruff/mypy) and root `package.json:11-18` (`test:worker`) |
| SS-101 | `owner/platform.py` `L553–558` (`write_route`) | `apps/agent-worker/sotto_worker/cloud/owner/platform.py:553-558` | ok | Inside `write_route` (`L538-586`); blocks only `bench is not None and not bench["ok"]`, no freshness check |
| SS-101 | `owner/platform.py` `L755–760` (`set_company_route`) | `apps/agent-worker/sotto_worker/cloud/owner/platform.py:755-760` | ok | Inside `set_company_route` (`L737-784`); identical guard duplicated |
| SS-101 | `owner/platform.py` `L441–456` (`benchmark()`) | `apps/agent-worker/sotto_worker/cloud/owner/platform.py:441-456` | ok | Returns `at` timestamp (`L455`) |
| SS-101 | `owner/platform.py` `L211` (`LIVE_STAGES`) | `apps/agent-worker/sotto_worker/cloud/owner/platform.py:211` | ok | `LIVE_STAGES = ("trigger", "suggest", "suggest_backup")` |
| SS-101 | Model routing R1 subtitle | `apps/agent-worker/sotto_worker/cloud/owner/index.html:125` | ok | Exact subtitle present |
| SS-102 | `owner/routes.py` `L820–832` (`signup_hook`) | `apps/agent-worker/sotto_worker/cloud/owner/routes.py:820-832` | ok | Full function `L820-855`; returns 401 when `signup_secret_ok` is false (`L827-832`) |
| SS-102 | `owner/routes.py` `L1067` (`/hooks/zoho-forms/signup`) | `apps/agent-worker/sotto_worker/cloud/owner/routes.py:1067` | ok | POST route registered |
| SS-102 | `owner/platform.py` `L1984–1988` (`signup_secret_ok`) | `apps/agent-worker/sotto_worker/cloud/owner/platform.py:1984-1988` | ok | Returns `False` when no rows exist |
| SS-102 | `approve_signup` / `o_signup_approve` (Approve path) | `apps/agent-worker/sotto_worker/cloud/owner/platform.py:281-290`, `apps/agent-worker/sotto_worker/cloud/owner/routes.py:762-764` | ok | Only stamps `approved_at` + audits `owner.signup.approved`; does not send invite |
| SS-102 | `owner/platform.js` (`loadSignups`) | `apps/agent-worker/sotto_worker/cloud/owner/platform.js:943-1058` | ok | `#hookState` (`L946`), Approve btn (`L989-1001`), `#hookRotate` (`L1059`), `#hookTest` (`L1070`) |
| SS-102 | `owner/index.html` (`#v-signups` shell, `#hookState`, `#hookRotate`, `#hookTest`, D-068) | `apps/agent-worker/sotto_worker/cloud/owner/index.html:268-282` | differs | `#hookRotate` ("New secret") already has `class="primary"` (`L277`), not ghost; `#hookTest` ("Send test sign-up") has `class="ghost"` (`L277`) |
| SS-103 | `owner.js` `L70–85` (`start()` → `setTimeout(openTour, 600)`) | `apps/agent-worker/sotto_worker/cloud/owner/owner.js:70-89` | ok | `start()` spans `L70-89`; `setTimeout(openTour, 600)` at `L84` |
| SS-103 | `owner.js` `L1439–1442` (`closeTour()`) | `apps/agent-worker/sotto_worker/cloud/owner/owner.js:1439-1442` | ok | Plus `close` listener at `L1458-1460` |
| SS-103 | `owner.js` `L1433–1438` (`openTour()`) | `apps/agent-worker/sotto_worker/cloud/owner/owner.js:1433-1438` | ok | Resets `#tourNever.checked = false` at `L1435` |
| SS-103 | `owner.js` `L1422–1424` (`renderTourStep()` → `show(step.view)`) | `apps/agent-worker/sotto_worker/cloud/owner/owner.js:1422-1432` | ok | `show(step.view)` called at `L1424` |
| SS-103 | `owner.js` `L1394–1399` (`TOUR_STEPS` step 0) | `apps/agent-worker/sotto_worker/cloud/owner/owner.js:1394-1420` | ok | Step 0 (`L1395-1399`) is `companies` with `"Click a row to open its details page."` |
| SS-104 | `company.js` `L613–622` (Disable user) | `apps/agent-worker/sotto_worker/cloud/owner/company.js:613-622` | ok | Button block `L608-624`; no `confirmAction()` |
| SS-104 | `company.js` `L647–653` (device Sign out) | `apps/agent-worker/sotto_worker/cloud/owner/company.js:647-653` | ok | Button block `L642-655`; no `confirmAction()` |
| SS-104 | `platform.js` `L1213` (Remove cap) | `apps/agent-worker/sotto_worker/cloud/owner/platform.js:1213` | ok | `btn("Remove cap", () => put(null))` without `confirmAction()` |
| SS-105 | `owner.js` `L768` (`confirmAction()`) | `apps/agent-worker/sotto_worker/cloud/owner/owner.js:768-804` | ok | Exact start line |
| SS-105 | `company.js` `L120` (`confirmAction()`) | `apps/agent-worker/sotto_worker/cloud/owner/company.js:120-156` | ok | Exact start line |
| SS-105 | `index.html`, `company.html`, `platform.js` (`#confirmDialog` & callers) | `apps/agent-worker/sotto_worker/cloud/owner/index.html:383-394`, `apps/agent-worker/sotto_worker/cloud/owner/company.html:74-85`, `apps/agent-worker/sotto_worker/cloud/owner/platform.js:130` | ok | `platform.js` calls `confirmAction` at `L130`, `L805`, `L851`, `L888`, `L1008`, `L1033` |
| SS-106 | `company.js` `L1790` (per-stage Save → 10) | `apps/agent-worker/sotto_worker/cloud/owner/company.js:1790` | differs | `renderModels` (`L1691-1847`) renders `"Save"` at `L1790`, but `providers.yaml` now has **11** stages (not 10) |
| SS-106 | `company.js` `L2010` (per-engine-setting Save → 66) | `apps/agent-worker/sotto_worker/cloud/owner/company.js:2010` | differs | `renderEngineConfig` (`L1964-2149`) renders `"Save"` at `L2010`, but `resolved_company_engine_config` now yields **71** settings (not 66) after `context_intake` added 4 `stage_params` + 1 `prompt_mode` |
| SS-106 | `platform.js` `L678` (per-row Saves on platform Live AI & Engine → 44) | `apps/agent-worker/sotto_worker/cloud/owner/platform.js:678` | differs | `renderEngineDefaults` (`L667-743`) renders `"Save"` at `L678`, but `engine_defaults_out` now yields **48** settings (not 44) after `context_intake` added 4 `stage_params` |
| SS-106 | `company.js` Plan Save ("Nothing changed") & named saves | `apps/agent-worker/sotto_worker/cloud/owner/company.js:504-581`, `apps/agent-worker/sotto_worker/cloud/owner/company.js:786` | ok | Plan Save (`L578`) toasts `"Nothing changed"` (`L523`); other named saves at `L786`, `L1121`, `L1170`, `L1256`, `L1464`, `L1608`, `L2122` |
| SS-107 | `platform.js` `L1207–1212` (Set cap toast) | `apps/agent-worker/sotto_worker/cloud/owner/platform.js:1207-1212` | ok | Toasts `"Enter a cap in US dollars"` when empty |
| SS-107 | Primary actions across `owner.js`, `platform.js`, `company.js`, `index.html`, `company.html` | `apps/agent-worker/sotto_worker/cloud/owner/index.html:251`, `apps/agent-worker/sotto_worker/cloud/owner/company.html:99`, `apps/agent-worker/sotto_worker/cloud/owner/owner.js:463`, `apps/agent-worker/sotto_worker/cloud/owner/platform.js:911`, `apps/agent-worker/sotto_worker/cloud/owner/company.js:578` | ok | Primary buttons across all 5 files (`index.html:251,262,320,336,350,360,378,408`; `company.html:99`; `owner.js:463,921,950,1008,1078,1200,1369`; `platform.js:911,924,1144,1207`; `company.js:578,786,1121,1170,1256,1608,2122`) |
| SS-108 | `owner.js` (`show()`) & 5 standalone pages + `owner.css` | `apps/agent-worker/sotto_worker/cloud/owner/owner.js:112-140`, `apps/agent-worker/sotto_worker/cloud/owner/setup.html:1-27`, `apps/agent-worker/sotto_worker/cloud/owner/logs.html:1-60`, `apps/agent-worker/sotto_worker/cloud/owner/local-models.html:1-54`, `apps/agent-worker/sotto_worker/cloud/owner/memory.html:1-34`, `apps/agent-worker/sotto_worker/cloud/owner/coach.html:1-44`, `apps/agent-worker/sotto_worker/cloud/owner/owner.css:1-1264` | ok | `memory.html:29` (`Loading style memory…`) and `coach.html:24` (`Loading…`) have loading text; `setup.html`, `logs.html`, `local-models.html` start empty |
| SS-201 | `store.py` `L2353–2368` (`_p95_30d`) | `apps/agent-worker/sotto_worker/cloud/store.py:2389-2404` | moved | Shifted +36 lines |
| SS-201 | `store.py` `L2409` (`owner_stats` calls `_p95_30d`) | `apps/agent-worker/sotto_worker/cloud/store.py:2445` | moved | Inside `owner_stats` (`L2416-2480`), shifted +36 lines |
| SS-201 | `store.py` `L2471` (`owner_companies` calls `_p95_30d`) | `apps/agent-worker/sotto_worker/cloud/store.py:2507` | moved | Inside `owner_companies` (`L2482-2525`), shifted +36 lines |
| SS-201 | `store.py` `L2461–2462` (`AVG(p95_ms)` subquery) | `apps/agent-worker/sotto_worker/cloud/store.py:2497-2498` | moved | Shifted +36 lines |
| SS-201 | `store.py` `L2485` (`p95_avg_ms` serialization) | `apps/agent-worker/sotto_worker/cloud/store.py:2521` | moved | Shifted +36 lines |
| SS-201 | `owner.js` `L405–408` / `L406` (`p95_avg_ms` fallback in Overview/Companies) | `apps/agent-worker/sotto_worker/cloud/owner/owner.js:405-415` | ok | `renderCompanies` (`L406`) uses `p95_avg_ms` as fallback; Overview is at `L187-252` |
| SS-201 | `company.js` (0 `p95_avg` refs; Recent calls 50 / 42 days) | `apps/agent-worker/sotto_worker/cloud/owner/company.js:660-675`, `apps/agent-worker/sotto_worker/cloud/store.py:2541-2546` | differs | Zero `p95_avg` refs confirmed; `store.py:2541-2546` uses `ORDER BY u.started_at DESC LIMIT 50` with **no** 42-day WHERE filter |
| SS-202 | `owner.js` `L1122–1127` (`pageAddress()`) | `apps/agent-worker/sotto_worker/cloud/owner/owner.js:1122-1127` | ok | Synthesizes `#v-${view}` |
| SS-202 | `owner.js` (`show()`, `start()`) | `apps/agent-worker/sotto_worker/cloud/owner/owner.js:70-89`, `apps/agent-worker/sotto_worker/cloud/owner/owner.js:112-140` | ok | Neither reads `location.hash` |
| SS-202 | `location.hash` reads in `owner.js`, `platform.js`, `company.js` | missing | missing | Zero `location.hash` occurrences across `apps/agent-worker/sotto_worker/cloud/owner/` |
| SS-202 | `owner/setup.py` `L38` (`fix_href "/owner#providers"`) | `apps/agent-worker/sotto_worker/cloud/owner/setup.py:38` | ok | Exact line |
| SS-203 | `platform.js` (routing render) | `apps/agent-worker/sotto_worker/cloud/owner/platform.js:204-329` | ok | `renderRouting` uses free-text `<input>` for model (`L243-248`) |
| SS-203 | `company.js` (stage rows, templates) | `apps/agent-worker/sotto_worker/cloud/owner/company.js:1691-1847`, `apps/agent-worker/sotto_worker/cloud/owner/company.js:1175-1283` | ok | Stage rows + template parameter mappings |
| SS-203 | `logs.js`, `local-models.js` (per-user override forms) | `apps/agent-worker/sotto_worker/cloud/owner/logs.js:69-128`, `apps/agent-worker/sotto_worker/cloud/owner/local-models.js:74-118` | ok | Separate forms typing raw `user_id` and listing `${u.company_id} / ${u.user_id}` |
| SS-204 | `owner/index.html` `L248` (`#dcDc`) | `apps/agent-worker/sotto_worker/cloud/owner/index.html:248` | ok | `eu` first, `us` last, defaults to `eu` |
| SS-204 | `owner/index.html` `L259` (`#ovrDc`) | `apps/agent-worker/sotto_worker/cloud/owner/index.html:259` | ok | `us` first |
| SS-204 | `owner/index.html` `L329–333` (`#zohoDc`) | `apps/agent-worker/sotto_worker/cloud/owner/index.html:329-335` | differs | `<select id="zohoDc">` spans `L329-335` (options `L330-334`) |
| SS-205 | `owner.js` `L1359–1365` (`editBugRow` status select) | `apps/agent-worker/sotto_worker/cloud/owner/owner.js:1359-1365` | ok | Includes `"submitted"` (lowercase) |
| SS-205 | `owner.js` (`bugRow`, `editBugRow`) | `apps/agent-worker/sotto_worker/cloud/owner/owner.js:1262-1389` | ok | `editBugRow` (`L1366`) replaces `titleCell`, hiding location and screenshot links |
| SS-205 | `store.py` `L618` (`BUG_STATUSES`) | `apps/agent-worker/sotto_worker/cloud/store.py:632` | moved | Shifted +14 lines (`("new", "reviewed", "submitted", "closed")`) |
| SS-205 | `bugreports.issue_body` | `apps/agent-worker/sotto_worker/cloud/bugreports.py:16-22` | differs | Does **not** append `"Reported from:"` (only `"Reported by ..."`); guarded by `tests/cloud/test_owner_slice_2b1.py:41-52` |
| SS-205 | `github.issue_markdown` | `apps/agent-worker/sotto_worker/cloud/github.py:21-28` | ok | Appends `\nReported from: {page_url}` once at `L25` |
| SS-206 | `owner.js` (`loadAudit`) | `apps/agent-worker/sotto_worker/cloud/owner/owner.js:859-908` | ok | Plus `auditDetailCell` (`L843-858`), `#auditAction` text input (`index.html:305`), `#auditHideNoise` (`index.html:306`) |
| SS-206 | `store.owner_audit` | `apps/agent-worker/sotto_worker/cloud/store.py:2819-2857`, `apps/agent-worker/sotto_worker/cloud/store.py:2859-2892` | ok | `owner_audit` & `owner_audit_count`, called by `o_audit` (`app.py:1880-1913`); hides `keys.delivered`, `zoho.read`, `zoho.read.%` |
| SS-207 | `owner/routes.py` `L140–144` (`o_key_put`) | `apps/agent-worker/sotto_worker/cloud/owner/routes.py:140-144` | ok | Saves only via `platform.set_key`, does not run test |
| SS-207 | `owner/routes.py` `L186–212` (`o_key_test`) | `apps/agent-worker/sotto_worker/cloud/owner/routes.py:186-212` | ok | LLM model list / STT token mint / no-test-address fallback |
| SS-207 | `platform.js` (providers render, Rotate, BYO) & `owner.js` | `apps/agent-worker/sotto_worker/cloud/owner/platform.js:33-186` | ok | Rotate lives in `platform.js:92-112` (not `owner.js`), without `confirmAction()` |
| SS-208 | `owner/index.html` `L303–317` (Report-an-issue dialog) | `apps/agent-worker/sotto_worker/cloud/owner/index.html:396-410` | moved | Shifted +93 lines |
| SS-208 | `owner/company.html` `L64–78` (Report-an-issue dialog) | `apps/agent-worker/sotto_worker/cloud/owner/company.html:87-101` | moved | Shifted +23 lines |
| SS-208 | `owner.js` `L725–826` (Report-an-issue dialog logic) | `apps/agent-worker/sotto_worker/cloud/owner/owner.js:1120-1225` | moved | Shifted +395–399 lines |
| SS-208 | `company.js` `L259–361` (Report-an-issue dialog logic) | `apps/agent-worker/sotto_worker/cloud/owner/company.js:303-407` | moved | Shifted +44–46 lines |
| SS-208 | `app.py` (`owner_page` whitelist), `owner/coach.py`, `owner/memory.py`, 5 standalone HTMLs | `apps/agent-worker/sotto_worker/cloud/app.py:2136-2165`, `apps/agent-worker/sotto_worker/cloud/owner/coach.py:86-114`, `apps/agent-worker/sotto_worker/cloud/owner/memory.py:40-62` | ok | Mounted at `app.py:2395-2420` & `:2506-2507`; `coach.html`/`.js` in both `coach.py` and `owner_page` (`L2148-2149`); `memory` outside `owner_page` |
| SS-301 | Overview (`loadOverview`, `renderAttention`, `kpi`, `drawChart`, `o_attention`) | `apps/agent-worker/sotto_worker/cloud/owner/owner.js:149-352`, `apps/agent-worker/sotto_worker/cloud/owner/routes.py:858-989` | ok | `"company(s)"` at `routes.py:936`; only `speedTile` clickable (`owner.js:196-202`) |
| SS-302 | Companies (`loadCompanies`, `renderCompanies`, `openCompany`) | `apps/agent-worker/sotto_worker/cloud/owner/owner.js:355-439`, `apps/agent-worker/sotto_worker/cloud/owner/index.html:83-86` | ok | `openCompany` opens `_blank` (`L438`); `"No company matches."` at `L427` |
| SS-303 | `metering/` (`spend` `L73`, `prices.py`, `prices.yaml`) & `platform.js` (`loadSpend`) | `apps/agent-worker/sotto_worker/cloud/metering/store.py:73-102`, `apps/agent-worker/sotto_worker/cloud/metering/prices.py:1-134`, `seed/models/prices.yaml:1-94`, `apps/agent-worker/sotto_worker/cloud/owner/platform.js:1160-1218` | ok | `spend` excludes `practice` (`L89`) and BYO stages (`L79-83,99`); `o_spend` at `routes.py:163-175` |
| SS-304 | Prompt studio (`renderPrompt`, `create_version`, `publish_version`, `owner/prompt_check.py`) | `apps/agent-worker/sotto_worker/cloud/owner/platform.js:366-612`, `apps/agent-worker/sotto_worker/cloud/owner/platform.py:1635-1780`, `apps/agent-worker/sotto_worker/cloud/owner/prompt_check.py:1-325` | differs | `owner/prompt_check.py` **exists** (`L1-325`); `renderPrompt(true)` resets body (`platform.js:512`), seed row has `"—"`/`""` (`L576-577`) |
| SS-305 | Features (`loadFeatures`, `renderFeatures`, `setKill`, `setEntitled`) | `apps/agent-worker/sotto_worker/cloud/owner/owner.js:486-838`, `apps/agent-worker/sotto_worker/cloud/store.py:2312-2386` | ok | 32 features; `setEntitled` PATCHes on change (`L825-838`); `setKill` confirms only when killing (`L815`) |
| SS-306 | Zoho clients (`loadZohoClients`, `renderZohoClients`, `#v-zoho`) | `apps/agent-worker/sotto_worker/cloud/owner/platform.js:831-940`, `apps/agent-worker/sotto_worker/cloud/owner/index.html:242-266` | ok | `"D-064"` at `index.html:243`; `"home ..."` at `platform.js:837` |
| SS-307 | Account (`loadZoho`, `loadSmtp`, `loadGithub`, `#pwForm`, `#v-account`) | `apps/agent-worker/sotto_worker/cloud/owner/owner.js:921-1118`, `apps/agent-worker/sotto_worker/cloud/owner/index.html:314-365` | ok | Three `"Remove"` buttons (`index.html:337,352,362`); `toLocaleString()` dates (`owner.js:939,990,1065`) |
| SS-308 | Company detail (`company.js`, `company.html`, `store.py` `PLANS`, `app.py` `o_company_delete`) | `apps/agent-worker/sotto_worker/cloud/owner/company.html:27-56`, `apps/agent-worker/sotto_worker/cloud/owner/company.js:161-2149`, `apps/agent-worker/sotto_worker/cloud/store.py:59-67`, `apps/agent-worker/sotto_worker/cloud/app.py:1840-1846` | differs | 11 stages & 71 engine settings (not 10 & 66); hardcoded plan list twice (`company.js:508`, `index.html:376`); `renderPlan` `:504-581`, `renderAudit` `:677-692`, `renderDanger` `:694-722`, `renderAgn` `:939-1006`, templates `:1268-1277`, `renderModels` `:1691-1892`, `renderEngineConfig` `:1894-2149` |
| SS-309 | Style memory (`owner/memory.py`, `memory.js`, `memory.html`) | `apps/agent-worker/sotto_worker/cloud/owner/memory.py:1-62`, `apps/agent-worker/sotto_worker/cloud/owner/memory.js:1-91`, `apps/agent-worker/sotto_worker/cloud/owner/memory.html:1-34` | differs | Read-only confirmed; top-right back link (`memory.html:27`); `memory.js:36-42` **does** implement company/agent filter in JS |
| SS-310 | Voice coach (`owner/coach.py`, `coach.js`, `coach.html`) | `apps/agent-worker/sotto_worker/cloud/owner/coach.py:1-114`, `apps/agent-worker/sotto_worker/cloud/owner/coach.js:1-114`, `apps/agent-worker/sotto_worker/cloud/owner/coach.html:1-44` | ok | `"Month spend"` (`coach.html:33`), per-row Save (`coach.js:69`), `"1 companies loaded."` (`coach.js:107`) |
| SS-311 | Setup guide (`owner/setup.py`, `setup.js`, `setup.html`) | `apps/agent-worker/sotto_worker/cloud/owner/setup.py:1-82`, `apps/agent-worker/sotto_worker/cloud/owner/setup.js:1-60`, `apps/agent-worker/sotto_worker/cloud/owner/setup.html:1-27` | ok | `fix_href "/owner#providers"` (`L38`), `"/owner"` (`L75`), `"Companies: ... active ✓"` (`L71`) |
| SS-312 | Call logs & Local models (`logs.*`, `local-models.*`, `local_models.py`) | `apps/agent-worker/sotto_worker/cloud/owner/logs.py:1-70`, `apps/agent-worker/sotto_worker/cloud/owner/logs.js:1-131`, `apps/agent-worker/sotto_worker/cloud/owner/logs.html:1-60`, `apps/agent-worker/sotto_worker/cloud/owner/local_models.py:1-71`, `apps/agent-worker/sotto_worker/cloud/owner/local-models.js:1-121`, `apps/agent-worker/sotto_worker/cloud/owner/local-models.html:1-54` | differs | Company policy checkboxes send **`POST`** on change (`logs.js:52`, `local-models.js:42`), not `PATCH` |
| SS-401 | Naming registry / `FEATURE_META` / raw keys (`_engine_key_meta`, `auditDetailCell`) | `apps/agent-worker/sotto_worker/cloud/owner/owner.js:486-643`, `apps/agent-worker/sotto_worker/cloud/owner/platform.py:2118-2150`, `apps/agent-worker/sotto_worker/cloud/owner/platform.js:374`, `apps/agent-worker/sotto_worker/cloud/owner/company.js:2037` | differs | `FEATURE_META` (`owner.js:486-643`) now has **all 32 of 32** features (not 13 of 32), still client-side; raw keys also at `platform.js:701` and `owner.js:843-858` |
| SS-402 | Timestamp format functions & inline `toLocale*` calls | `apps/agent-worker/sotto_worker/cloud/owner/owner.js:20-39`, `apps/agent-worker/sotto_worker/cloud/owner/company.js:37-48`, `apps/agent-worker/sotto_worker/cloud/owner/platform.js:784` | ok | `fmtDateTime` (GST), `fmtDate`, `fmtWhen`; inline `toLocale*` also at `owner.js:224,939,990,1065` |
| SS-403 | Pluralisation strings (`"1 companies loaded."`, `"1 company(s)"`, `"3 live stage(s)"`) | `apps/agent-worker/sotto_worker/cloud/owner/coach.js:107`, `apps/agent-worker/sotto_worker/cloud/owner/routes.py:936`, `apps/agent-worker/sotto_worker/cloud/owner/platform.js:221` | ok | All three instances present |
| SS-404 | Responsive CSS (`owner/owner.css`) | `apps/agent-worker/sotto_worker/cloud/owner/owner.css:267` | ok | Media queries at `L267`, `L406`, `L677`, `L872`, `L1049` (`899px` and `520px`) |
| SS-405 | Subtitles & Report-an-issue GitHub config check (`openIssueDialog`, `setup.html`) | `apps/agent-worker/sotto_worker/cloud/owner/index.html:67-315`, `apps/agent-worker/sotto_worker/cloud/owner/owner.js:1158-1225`, `apps/agent-worker/sotto_worker/cloud/owner/company.js:340-407`, `apps/agent-worker/sotto_worker/cloud/owner/setup.html:21` | ok | View subtitles in `index.html:67,80,97,116,125,134,148,158,221,234,243,269,285,301,315`; `#issueSubmit` disables only on `!githubReady.configured` |
| SS-501 | Worker test/typecheck/lint commands (`package.json`, `pyproject.toml`) | `package.json:11-18`, `apps/agent-worker/pyproject.toml:39-57` | ok | `uv run --frozen pytest -q`, `mypy`, `ruff check`, `ruff format --check` |

## 3. Re-verify on main

1. **Does Approve (sign-ups) send an invite or only stamp `approved_at`?**
   - **Only stamps `approved_at`.**
   - `owner/routes.py:762-764` (`o_signup_approve`) calls `platform.approve_signup(store, who, r.path_params["id"], ip=ip_of(r))`.
   - `owner/platform.py:281-290` (`approve_signup`) executes `UPDATE signups SET approved_at = ? WHERE id = ?` (`L287`) and records audit `"owner.signup.approved"` (`L289`). It does **not** call `invite_token()` (`owner/platform.py:2057`) or `send_invite()` (`app.py:1920`).
   - Invite creation/sending currently runs only inside `signup_hook` (`owner/routes.py:848-854`) on webhook ingestion; `o_signup_test` (`owner/routes.py:770-794`) also creates a signup without calling `invite_token` or `send_invite`.

2. **Does Plan Save no-op with `"Nothing changed"`?**
   - **Yes.**
   - In `owner/company.js:504-581` (`renderPlan`), the `"Save plan"` button (`L578`) is always enabled (no dirty tracking). On click, `save()` (`L516-531`) builds `body` from changed inputs and returns early at `L523` with `if (!Object.keys(body).length) return toast("Nothing changed");`.
   - Server-side `store.owner_update_company` (`store.py:2703-2704`) also rejects empty updates with `CloudError("invalid", "nothing to change")`.

3. **Do feature entitlements `PATCH` on change?**
   - **Yes.**
   - In `owner/owner.js:754-760`, each entitlement checkbox binds `onchange: (e) => setEntitled(company, f.id, e.target)`.
   - `setEntitled` (`owner.js:825-838`) immediately sends `PATCH /api/owner/companies/${c.id}/features` (`L828-831`) and re-renders via `renderFeatures(...)`; on error it reverts `box.checked = !box.checked` (`L835`) and calls `toast(err.message)` (`L836`).
   - Server handler `o_entitlements` (`app.py:1871-1873`, route `L2269`) calls `store.owner_set_entitlements` (`store.py:2336-2363`). (There is no `"Changes save automatically"` label in `owner/index.html:106`; also `setKill` in `owner.js:814-824` still prompts `confirmKill` only when killing, not when restoring.)

4. **Does `owner/prompt_check.py` exist?**
   - **Yes.**
   - `apps/agent-worker/sotto_worker/cloud/owner/prompt_check.py` exists (`L1-325`).
   - Imported by `owner/routes.py:25` (`ALLOWED_PLATFORM_VARIABLES`, `check_prompt`) and `owner/platform.py:1649, 2297, 2388` (`allowed_variables_for`, `MOCK_VARIABLES`).

5. **Is `"Reported from:"` appended twice (`bugreports.issue_body` + `github.issue_markdown`)?**
   - **No — not duplicated on `int/adm`.**
   - `bugreports.issue_body` (`apps/agent-worker/sotto_worker/cloud/bugreports.py:16-22`) only appends `\nReported by {who} ({company})`; it does **not** append `"Reported from:"`.
   - `github.issue_markdown` (`apps/agent-worker/sotto_worker/cloud/github.py:21-28`) appends `f"\nReported from: {page_url}"` once at `L25`.
   - `o_bug_report_submit` (`app.py:2007-2023`) calls `create_issue(..., body=bugreports.issue_body(report), page_url=...)`, and `tests/cloud/test_owner_slice_2b1.py:41-52` explicitly asserts `assert "Reported from:" not in body`.

6. **Is Voice coach served by two mechanisms (whitelist and `coach.py` routes)?**
   - **Yes.**
   - `owner/coach.py:112-113` defines explicit `Route("/owner/coach.html", page)` and `Route("/owner/coach.js", script)`, mounted in `app.py:2413-2420` before the `/owner/{file}` catch-all (`app.py:2507`).
   - `app.py:2148-2149` (`owner_page`) **also** includes `"coach.html"` and `"coach.js"` in its static-file allowlist.

7. **Is Style memory served outside the `owner_page` whitelist?**
   - **Yes.**
   - `owner/memory.py:60-61` defines `Route("/owner/memory", page)` and `Route("/owner/memory.js", script)`, mounted in `app.py:2395-2400`.
   - Neither `"memory"` nor `"memory.html"` nor `"memory.js"` is present in `owner_page`'s allowlist (`app.py:2140-2159`).

8. **Does any code read `p95_avg_ms`?**
   - **Yes, one dead fallback in `owner.js` plus two Playwright mock-fixture scripts:**
   - `store.py:2497-2498` computes `AVG(p95_ms) AS p95_avg` and `store.py:2521` serializes `"p95_avg_ms"` in `owner_companies()`.
   - `owner/owner.js:406` reads `c.p95_avg_ms` only as a fallback when `c.p95_ms_30d === undefined` (`const p95 = c.p95_ms_30d !== undefined ? c.p95_ms_30d : c.p95_avg_ms;`). Against `store.owner_companies()`, `p95_ms_30d` is always present (`store.py:2520`), so the fallback is dead at runtime.
   - `owner/company.js` has zero `p95_avg` references.
   - **Mock fixture note:** `scripts/a11y.mjs:87` and `scripts/panels-shots.mjs:65,77` populate `p95_avg_ms` (without `p95_ms_30d`) in mocked `/api/owner/companies` payloads, so removing the fallback in `owner.js:406` requires updating those stub fixtures too.

9. **Current `BENCHMARK` age situation:**
   - **Not checkable here (no production DB in workspace).**
   - `model_benchmarks` rows and their `at` timestamps (`owner/platform.py:441-486`) only exist in the runtime SQLite DB; production/target DB must be checked before enforcing the 14-day bound in SS-101.

10. **Other code-state checks noted while verifying (`SS-206`, `SS-312`):**
    - `store.owner_audit` (`store.py:2819-2857`) exists and hides `keys.delivered`, `zoho.read`, and `zoho.read.%` (not `zoho.fields.read` / `owner.zoho.fields.read`).
    - `logs.js:52` and `local-models.js:42` submit company policy checkbox changes via **`POST`** (`/api/owner/logs/company` and `/api/owner/local-models/company`), not `PATCH`.

## 4. Baseline tests

Run by the orchestrator on the Mac
