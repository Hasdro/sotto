# Owner console — Phase 5 report (final QA and handoff)

Plan: `ADMIN_PANEL_IMPLEMENTATION_AGENT_PROMPT.md` §4 Phase 5. Branch: `int/adm`. Written by the orchestrator from the helper's report and the Mac gate. SS-501 was built by a Claude helper in its own local worktree (`orc/adm-p5-final`), reviewed and merged with `--no-ff`; it ran on the Mac because the walkthrough needs the Chromium harness.

## Results

| Task | Branch | What changed | Evidence | Status |
|---|---|---|---|---|
| SS-501 Regression pass, docs, remaining-debt list | `orc/adm-p5-final` | New `scripts/owner-console-checks/SS-501.mjs` (the walkthrough below). `docs/design/DESIGN-SYSTEM.md` §5.5 describes the shared console behaviour (one Save bar per section, one confirm dialog, searchable selector, `#v-*`/`#sec-*` addresses, skeleton with Retry, shared page shell and issue dialog). `docs/DECISIONS.md`: "Later" lines on D-091 (the admin tour now) and D-092 (tiles scroll to their section). New `docs/owner-console/remaining-debt.md`: every open item, each with its source. No product code changed. | `SS-501.mjs` alone 1/1; whole harness 36/36; final gate below | merged `04a81c4` |

## Regression walkthrough (SS-501.mjs, on the harness's scratch server and test company)

Each step is logged by the check and asserted; a failure stops the run.

| # | Step | Checked |
|---|---|---|
| 1 | Sign in through the form | the first-run tour opens; Skip closes it for good |
| 2 | Overview | the Companies tile matches the API; a reload restores `#v-overview` and the tour stays closed |
| 3 | Companies | the test company's row opens its page in the same tab |
| 4 | Company page: one change per Save-bar section (engine timing, After-call summary model, both mailbox From names, WhatsApp keys, number and templates, seats last) | each saved value read back through the API, then again after a page reload |
| 5 | Platform engine setting and voice coach cap | saved, read back, kept after a reload |
| 6 | Test sign-up (SS-102 flow) | created, approved, still approved after a reload |
| 7 | Bug report "Submit to GitHub" and "Report an issue" | both requests intercepted (no GitHub call), the dialog shows the stand-in issue link |
| 8 | Routing job | the shown state matches the API; a cap change moves it from "Off" to "Waiting for golden calls"; kept after a reload; the cap is put back |
| 9 | Guards | every request leaving the scratch server is aborted; vendor-calling routes are blocked or stubbed; page script errors = 0, outside requests = 0, other GitHub calls = 0 |

The test company was not deleted (it is the regression fixture); everything ran on the harness's temporary database.

## Found during SS-501 (reported, not fixed: each needs its own task)

- **Sign-up Approve reports an invite that was never sent.** `send_invite` (`cloud/app.py`) uses only the file mailer (`email.json`); with none it logs and returns, so Approve answers `invite: "sent"`. It also skips the database platform mailbox that D-089 makes the main sender (the password-reset email tries it first). Seen in both harness runs. Before relying on sign-up invites in production, check that `email.json` exists there.
- **The company page's issue address can name the wrong section.** `pageAddress()` (`owner/company.js`) uses the last summary tile clicked, which is never cleared, and section links never set it. The unused `#tileDialog` markup and handlers are left from D-092's dialogs. Found by reading the code.

## Spec vs code

- Spec step (1), "run the full worker suite + typecheck + lint": run by the orchestrator as the final gate below, not inside the task.
- "File a test bug report and submit it to GitHub": the queue's Submit is `POST /api/owner/bug-reports/{id}/submit`, where the server calls GitHub itself, so the walkthrough intercepts it in the browser and the report stays New; the change to Submitted is covered by `tests/cloud/test_signup_otp_github_bugs.py::test_bug_report_lifecycle`.
- "Save → reload → confirm persistence" for the WhatsApp number and templates: the server re-reads Gallabox on save, so the walkthrough checks what the page sends to a stand-in; saving is covered by `tests/cloud/test_gallabox_templates.py`.
- D-091 still described a "do not show again" box and D-092 a tile `<dialog>`; neither exists in the code. Both now have "Later" lines.
- The prompt's SS-103 Risks asked the phase report to note that the tour flag is per browser profile; `phase-1-report.md` did not. It is now in `remaining-debt.md` §6 and on D-091.
- The prompt studio has no Save bar, so the walkthrough's "one change per converted section" does not include it.

## Final gate

Mac, `int/adm` `04a81c4` (the SS-501 merge; this report is the only later commit), 7 Dec 2026, 09:18–09:29 GST. Green on the first run.

| Check | Result |
|---|---|
| `pnpm typecheck` (TS + mypy strict; mypy also as Python 3.12 and 3.13) | ok, no issues in 335 files |
| `pnpm lint` (biome + ruff) + `scripts/check-boundaries.sh` | ok |
| worker pytest + coverage | 1446 passed, 91% (floors ok) |
| app jest | 896 passed |
| ui / engine / shared / supabase fn | 130 + 195 / 242 / 36 / 12 passed |
| desktop `npm test` | 44/44 |
| `pnpm gen` | clean, whole tree |
| web export + bundle | 672 KB / 700 KB |
| `pnpm a11y` | 106 page checks, 0 serious or critical |
| replay (synthetic) | 28 cards, p50 717 / p95 1115 ms, R4 0, R2 drill PASS |
| `pnpm audit --prod --audit-level high` | no high or critical (1 low, 11 moderate); this branch changes no dependency or lockfile |
| `pip-audit --strict` (worker, locked) | no known vulnerabilities |
| gitleaks | no leaks (680 commits) |
| no added skips or suppressions | ok (4 `# noqa` lines moved by the security track's store split, none new) |
| `pnpm verify:owner` (all checks) | 36/36 PASS: SS-002, SS-101–SS-107, SS-108a, SS-108b, SS-201–SS-208, SS-301–SS-312, SS-401–SS-405, SS-501 |

## Handoff

- Open items, owner questions (Q1–Q3) and checks before deploying: `docs/owner-console/remaining-debt.md`.
- Nothing is deployed. The pull request `int/adm` → `main` carries every task, its status and the full gate output; merge the security track's PR first.
