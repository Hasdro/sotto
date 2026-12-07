# Owner console — Phase 1 report (critical correctness and safety)

Plan: `ADMIN_PANEL_IMPLEMENTATION_AGENT_PROMPT.md` §4 Phase 1. Branch: `int/adm`. Written by the orchestrator from the helpers' reports and the Mac gate (O-06). The farm's agents were out of weekly quota or unreachable, so every Phase 1 task was built by a Claude helper in its own local worktree (`orc/<task>`), reviewed, and merged with `--no-ff` (O-15).

## Results

| Task | Branch | What changed | Evidence | Status |
|---|---|---|---|---|
| SS-101 R1 gate freshness | `orc/adm-p1-r1gate` | `BENCHMARK_MAX_AGE_DAYS = 14`; `require_fresh_benchmark()` guards live-stage assignment (platform and company) | `tests/cloud/test_r1_gate.py`; `SS-101.mjs` (the toast names the stage) | merged |
| SS-102 sign-up webhook | `orc/adm-p1-signup` | Approve sends the invite only when none was sent (`invite: sent / already_sent / failed`); secret shown once with copy buttons; rotation confirmed; test button gated | `test_signup_approve_invite.py`; `SS-102.mjs` | merged |
| SS-103 tour | `orc/adm-p1-tour` | tour timer cancelled by early navigation; every close path persists `sotto.adminTourDone`; × close | `SS-103.mjs` | merged |
| SS-104 guards | `orc/adm-p1-guards` | `confirmAction()` before Disable user, device Sign out, Remove cap | `SS-104.mjs` | merged |
| SS-105 one confirm dialog | `orc/adm-p1-confirm` | `owner/confirm.js` is the only `confirmAction()`; × closes like Cancel | `test_owner_confirm.py`; `SS-105.mjs` | merged |
| SS-106 section Save bar | `orc/adm-p1-savebar` | `owner/savebar.js`; Save sites: `company.js` 8 → 1, `platform.js` 2 → 1 (both left are single-field forms) | `tests/owner_js/savebar.test.cjs` (node:test); `SS-106.mjs` | merged |
| SS-107 disabled-until-valid | `orc/adm-p1-valid` | `owner/validate.js`; 18 primary actions bound, each with a hint naming what is missing | `validate.test.cjs`; `test_owner_validate.py`; `SS-107.mjs` | merged |
| SS-108a standalone skeletons | `orc/adm-p1-skelpages` | skeleton + error with Retry on coach, local models, logs, memory, setup | `SS-108a.mjs` | merged |
| SS-108b console skeletons | `orc/adm-p1-skelconsole` | every console view switch shows a skeleton; 14 views show an error with Retry | `SS-108b.mjs` | merged |

Gate fixes made by the orchestrator (O-16, no behaviour change): `fa1bf91` biome format of `SS-101.mjs`; `e080cc2` labelled `<section>` for the webhook secret area (biome a11y rule); `e1b47be` `now_ms` imported from its defining module in `test_r1_gate.py` (mypy strict).

## Gate

Mac, `int/adm` `e1b47be`, 5 Dec 2026. Round 1 (`a8cb03e`) failed on two items, fixed in round 2.

| Check | Result |
|---|---|
| `pnpm typecheck` (TS + mypy strict) | ok (round 1: one mypy error in `test_r1_gate.py` → `e1b47be`) |
| `pnpm lint` (biome + ruff + check-boundaries) | ok |
| worker pytest + coverage | 1130 passed, 91% (floors ok) |
| app jest | 836 passed (round 1: one jest worker crashed with SIGSEGV, the known Node 26 flake; clean on rerun) |
| ui / engine / shared / supabase fn | 130 + 195 / 210 / 36 / 12 passed |
| desktop `npm test` | 0 failed |
| `pnpm gen` | clean diff |
| web export + bundle | 670 KB / 700 KB |
| gitleaks | no leaks |
| no added skips or suppressions | ok |
| `pnpm verify:owner` (all checks) | 10/10 PASS: SS-002, SS-101–SS-107, SS-108a, SS-108b |

After the gate, `int/sec` (`895cc24`: LLM proxy, app wiring, web cookie client) was merged into `int/adm` (`ef6e1b2`, no conflicts): tests/cloud 685 passed; `pnpm verify:owner` 10/10 PASS after one test-only fix (`SS-107.mjs` now waits for the SS-108b skeleton to clear before clicking; it had been racing the view load).

## Notes for later phases and for the owner

- SS-101: live-stage assignments now need a passing benchmark at most 14 days old. Before deploying, check the age of the production benchmarks, or assignments will be refused.
- SS-103: "Take the tour" sits below the fold at 1280×900 → SS-404.
- SS-106: the per-row "Reset to default" (deletes an override) stays; it is the only way to drop an override. A save that covers several rows stops at the first failure and does not roll back the rows already saved. Plan's "Nothing changed" toast is now unreachable because the bar stays disabled until something changes.
- SS-107: Sign in is not bound, so browser autofill keeps working.
- SS-108b: Account has no error state; its three loaders already show their own errors in place.
