# Owner console — remaining technical debt (SS-501)

What is still open after the owner-console round (phases 0–4 and SS-501, base `int/adm`
`2231dbc`). Every item names where it is recorded. "Prompt" means
`ADMIN_PANEL_IMPLEMENTATION_AGENT_PROMPT.md`; report files are in `docs/owner-console/`.
Nothing here was fixed by SS-501: each item needs its own task or an owner answer. The debt fix
round (branch `fix/owner-console-debt`, 7 Dec 2026) fixed the rows whose Status says **fixed**,
each with its commit; everything else is still open.

## 1. Owner decisions (Q1–Q3, decided D-151)

| Item | Where recorded | Status |
|---|---|---|
| **Q1** — the `team` and `custom` plans are offered but have no Zoho billing path and no price. They stay visible and nothing was invented. | Prompt §3 "Do not decide"; `phase-3-report.md` › Notes (SS-308); `owner/plans.js` comment | **decided (D-151):** keep listed as owner-assigned / invoice-billed plans; no invented self-serve Zoho price |
| **Q2** — a live stage needs a passing benchmark at most **14 days** old. The number is an assumption (two missed weekly routing-job runs). | Prompt §3; `owner/platform.py` `BENCHMARK_MAX_AGE_DAYS`; `phase-1-report.md` › Notes (SS-101) | **decided (D-151):** keep **14 days** (`BENCHMARK_MAX_AGE_DAYS = 14`) |
| **Q3** — audit-log IP addresses are masked by default, with a reveal per row. The owner may want the opposite default. | Prompt §3; `phase-2-report.md` › Results (SS-206 row); `owner/audit-view.js` `maskIp` | **decided (D-151):** keep masked by default with per-row reveal |

## 2. Checks before deploying (need production data)

| Item | Where recorded |
|---|---|
| SS-101: check the age of the production benchmarks. Without a passing benchmark from the last 14 days, a live-stage assignment is now refused. | `phase-0-report.md` › Open risk for later phases; `phase-1-report.md` › Notes; `ss-001-state.md` › 3, item 9 |
| SS-204: the data-centre list now defaults to US (was EU). Check Zoho clients › Per data centre for a secret saved under `eu` by the old default; do not move it silently. | `phase-2-report.md` › Notes (SS-204) |

## 3. Defects filed

| Item | Where recorded | Status |
|---|---|---|
| Setup "Test it" tests nothing: it re-reads `GET /api/owner/setup` and adds "(verified)", even to a failing card (now `owner/setup.js:41`, `:47`). | `verification-u2-u3-u5-u6.md` › U5, defect 1; `phase-4-report.md` › Notes (SS-405) | **fixed** `a439e64` (D-146): `POST /api/owner/setup/{id}/test` runs the card's real check and says what it checked; never "verified". Tests: `test_owner_setup.py`, TD-1, SS-405 |
| Setup's Local models card can never fail: `"ok": True` (`owner/setup.py:58`). | same, defect 2 | **fixed** `a439e64` (D-146): fails when a company has local models on and cloud backup off. Tests: `test_owner_setup.py`, TD-1 |
| Setup's Providers card passes on any one key (`owner/setup.py:30`) while its text says "Primary + backup LLM and STT connected". | same, defect 3 | **fixed** `a439e64` (D-146): checks the four stages its text names, each with a working AGN key, and lists them. Tests: `test_owner_setup.py`, TD-1 |
| Prompt studio: Test and Publish reload the editor, so text not yet saved as a draft is lost. | `phase-3-report.md` › Notes (SS-304) | **fixed** (`owner/platform.js`): `loadPrompts({ preserveDraft: true })` preserves unsaved body, addendum, and company mode on Test, Publish, Roll back, and Back to default. Test: `TD-6` |
| A section save that covers several rows stops at the first failure and does not roll back the rows already saved. | `phase-1-report.md` › Notes (SS-106) | **fixed** (D-149): single-request transactional batch saves for engine defaults, company engine config, company model routes (`PUT /routes`), and Voice Coach (`PUT /coach/companies`). Tests: `test_owner_batch_save.py`, `TD-7` |

## 4. P2 layout items not reached (SS-404)

| Item | Where recorded | Status |
|---|---|---|
| Features matrix at 390 px: the feature name runs into its description. Needs an HTML change (a block element or line break before `span.meta`). | `responsive-checklist.md` › Known issues and › Needs HTML; `phase-4-report.md` › Notes | **fixed** (`owner/owner.js`, `owner.css`): wrapped row labels in `.label-stack` flex column and un-cramped `#matrix` so name/description/key stack cleanly. Test: `TD-8` |
| Local models page title wraps to three lines at 768 px. | `responsive-checklist.md` › Known issues | **fixed** (`owner/shell.js`): wrapped title + lead inside `.page-head-text` matching console/company headers. Test: `TD-8` |
| The section strip and footer strip scroll sideways at 899 px and below with no overflow cue. | same | **fixed** (`owner/shared.js`, `owner.css`): `scrollbar-width: thin` plus RTL-aware `data-overflow` inset shadow cues on `.tabs`, `.who`, and `.table-wrap`. Test: `TD-8` |
| Wide tables (Companies, Features, Audit, Health, Spend, company devices and calls) scroll inside their own box at 390 px. | same | **fixed** (`owner/owner.css`, `shared.js`): tightened small-screen cell padding, `overscroll-behavior-x: contain`, and `data-overflow` scroll cues (`#matrix` fits cleanly without scroll). Test: `TD-8` |
| Long button labels that wrap at 390 px stay pill-shaped. | same | **fixed** (`owner/owner.css`): `.ss-main button:not(.ss-icon-btn)` switches to `var(--ss-radius-lg)` at `<= 520px`. Test: `TD-8` |

## 5. Labels and formats not covered

| Item | Where recorded | Status |
|---|---|---|
| Route and routing-job audit details still start with the raw stage id (stages are not in the label registry). | `phase-4-report.md` › Notes (SS-401) | **fixed** (`seed/registry.json`, `owner/routes.py`, `owner/labels.js`): added all 11 stages + `stageEntry` for `owner.route.*`, `routing_job.*`, and `owner.stage.*` audit rows. Tests: `test_owner_registry.py`, `labels.test.cjs`, `TD-9` |
| Decision and requirement codes inside toasts are not links. | same | **fixed** (`owner/shared.js`, `owner.css`): `toast()` renders glossary links via `Labels.codeSpan` and pauses auto-hide on hover/focus. Test: `TD-9` |
| Models keep their catalogue names (R6 keeps model names in `seed/models`). Kept on purpose. | same | kept on purpose |
| Chart day labels, the seed price date ("checked 2026-11-14") and schedule text ("Daily 08:00") keep their own formats; they are not timestamps. Kept on purpose. | `phase-4-report.md` › Notes (SS-402) | kept on purpose |

## 6. Known limits kept on purpose (recorded so nobody files them again)

| Item | Where recorded |
|---|---|
| The tour's "done" flag is per browser profile (`localStorage`); a reset profile plays the tour once more. The prompt asked for this note in the phase report; it was missing there. | Prompt SS-103 › Risks; `docs/DECISIONS.md` D-091 › Later |
| Engine rows keep a per-row "Reset to default": it is the only way to drop one override. | `phase-1-report.md` › Notes (SS-106) |
| The Sign in button is not bound to form validation, so browser autofill keeps working. | `phase-1-report.md` › Notes (SS-107) |
| The Account view has no view-level error state; its three loaders show their own errors. | `phase-1-report.md` › Notes (SS-108b) |
| Saving a provider key calls the vendor once (the key test). Deepgram and ElevenLabs have no test address and show "Not verified". | `phase-2-report.md` › Notes (SS-207) |
| Recent calls shows the latest 50 calls. `CALLS_SHOWN` in `owner/company.js` must change with the `LIMIT 50` query (now `cloud/repositories/companies.py:881`). | `phase-2-report.md` › Notes (SS-201) |
| The audit Hide toggle does not hide `zoho.fields.read`; its label says exactly what it hides. | `phase-2-report.md` › Notes (SS-206) |
| The five standalone pages answer 200 without the owner cookie; the data APIs they call enforce it. | `phase-2-report.md` › Notes (SS-208) |
| The server sends only red/amber for the attention queue; the P0/P1/P2 mapping is client-side in `owner.js`. | `phase-3-report.md` › Notes (SS-301) |
| There is no Learned-instructions owner page, so Memory names its creation path in plain text, not as a link. | `phase-3-report.md` › Notes (SS-309) |
| The Setup call-logs card's Fix link opens the standalone `/owner/logs.html`, not a console view. | `phase-3-report.md` › Notes (SS-311) |
| Zoho clients: the multi-DC note and empty states only explain; per-DC secrets and overrides save exactly as before. | `phase-3-report.md` › Notes (SS-306) |

## 7. Open verification items

| Item | Where recorded |
|---|---|
| U3: the app's fallback from the main speech-to-text stage to `stt_backup` was not exercised (client code, out of scope). | `verification-u2-u3-u5-u6.md` › U3, Caveat |
| U1: duplicate subtitles could not be reproduced. If seen again, capture a screenshot with the viewport width. | `verification-u2-u3-u5-u6.md` › U1 |

## 8. Found during SS-501 and the debt fix round

The mail rows after the first two were found while fixing the sign-up invite and added with the
owner's approval ("Yes, add them", 7 Dec 2026); D-147 records the rule. Production has the DB
`platform` mailbox and no `/var/lib/sotto/email.json`, so each of these paths sent nothing there.

| Item | Where recorded | Status |
|---|---|---|
| **Sign-up Approve reports an invite that was never sent.** `send_invite` (`cloud/app.py:2574-2589`) uses only the file mailer (`config.mailer`, `email.json`). With none it logs and returns, so Approve answers `invite: "sent"` and the queue shows "Invite sent". It also skips the database platform mailbox that D-089 makes the main sender; the password-reset email (`app.py:1010-1038`) tries that mailbox first. Seen in the SS-501 run (scratch server, no mailer: "invite: sent"). Before relying on sign-up invites in production, check that `email.json` exists there. | this file; SS-501 run log | **fixed** `ad34fc6` (D-147): DB mailbox first, then `email.json`; with neither Approve answers `invite: "no_mailbox"` (or `"failed"`) and keeps no `invited_at`; the queue shows the reason and a Send invite button; the webhook keeps no invite it did not send. Tests: `test_signup_approve_invite.py`, TD-4, SS-102, SS-501 |
| **Company page issue address can be wrong.** `pageAddress()` (`owner/company.js:288-291`) adds the `#sec-*` of the last summary tile clicked (`currentTile`). Tiles stopped opening `#tileDialog`, so `currentTile` is never cleared, and section links never set it: the address can lack the section or name one the owner already left. The unused `#tileDialog` markup (`company.html:79-82`), its handlers (`company.js:279-284`) and the comments at `company.js:18` and `:76` are left from D-092's dialogs. Found by reading the code; not run in a browser. | this file | **fixed** `2e45770`: the address keeps the `#sec-*` of the current address (`ReportIssue.addressWithSection`); `#tileDialog`, its handlers, `currentTile` and its CSS are gone. Tests: `tests/owner_js/report-issue.test.cjs`, TD-5 |
| **R2 manager emails used only `email.json`.** `escalation_post` sent through `email_managers` only when `config.mailer` was set, and the outbox job carried `"via": "mailer"`; with no file mailer a new question emailed nobody and the answer did not say so. | D-147; SEC 2.3 rule in `deliver_platform_mail` (`0e65b06`) | **fixed** `ad34fc6`: DB mailbox first; `POST /api/v1/escalations` answers `email: "queued" \| "no_mailbox" \| "no_recipients" \| "duplicate"`; one email per new question kept (`esc-<item>-<address>`). Tests: `test_platform_mail_paths.py` (escalation pair) |
| **Spend alerts used only `email.json`.** `notify_owner` skipped the DB mailbox (`"via": "mailer"`). | D-147 | **fixed** `ad34fc6`: DB mailbox first; with none it logs `spend alert (no platform mailbox)` and queues nothing. Tests: `test_platform_mail_paths.py` (spend pair) |
| **Outbox `platform_mail` jobs with `"via": "mailer"` skipped the DB mailbox** (the SEC 2.3 rule), so jobs already queued would never use it. | D-147; `0e65b06` | **fixed** `ad34fc6`: the handler ignores `"via"`; with no mailbox the job raises `NoMailbox` and waits for its retry. Tests: `test_platform_mail_paths.py` (outbox pair) |
| **Coach cap alerts and review reminders used only `email.json`**, and with none `_coach_send_email` returned as if it had sent. | D-147 | **fixed** `ad34fc6`: DB mailbox first; with none it raises `NoMailbox`, which the callers log as an email failure. Tests: `test_platform_mail_paths.py` (coach reminder pair) |
| **The coaching digest used only `email.json`** (the weekly job and the preview route got `config.mailer`). | D-147 | **fixed** `ad34fc6`: DB mailbox first, asked on each use; with none the preview answers `sent: false` and the weekly job sends nothing. Tests: `test_platform_mail_paths.py` (digest pair) |

## 9. What the SS-501 walkthrough cannot prove

| Item | Where recorded |
|---|---|
| WhatsApp number and templates: on save the server re-reads Gallabox (`cloud/gallabox/routes.py` `o_channel`, `o_allow`), so the walkthrough uses a stand-in and checks only what the page sends. Saving is covered by `tests/cloud/test_gallabox_templates.py::test_two_numbers_are_picked_by_ref` and `::test_allow_list_saves_the_admins_mapping`. | `scripts/owner-console-checks/SS-501.mjs` |
| Bug report "Submit to GitHub": the server files the issue itself, so the browser call is intercepted and the report stays New in the walkthrough. The change to Submitted is covered by `tests/cloud/test_signup_otp_github_bugs.py::test_bug_report_lifecycle`. | same |
| Spec step (1), the full worker suite, typecheck and lint, is run by the orchestrator at the phase gate, not by this task. | Prompt SS-501 › Required changes (1); this task's brief |
