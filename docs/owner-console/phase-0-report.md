# Owner console — Phase 0 report (orientation and safety)

Plan: `ADMIN_PANEL_IMPLEMENTATION_AGENT_PROMPT.md` §4 Phase 0. Branch: `int/adm`, created from `int/sec` at `3e15c5d` (main `efa6e58` + security Phase 0). Written by the orchestrator from the agent reports and the Mac gate.

## Results

| Task | Done by | Evidence | Status |
|---|---|---|---|
| SS-001 state + drift | agy agent 2, job #28 (`agy/adm-p0-state2`; job #23 on agent 4 hit its quota) | `docs/owner-console/ss-001-state.md`: head SHAs, 100-row drift table for §0 and SS-101…SS-501, re-verify answers | done |
| SS-002 test company | orchestrator (Claude subagent), after agy jobs #19 (agent 1) and #25 (agent 8) both hit their weekly quota | `scripts/verify-owner-console.mjs` + `scripts/owner-console-checks/SS-002.mjs`; `pnpm verify:owner -- --only SS-002` → `PASS SS-002 Test company is listed and its detail page renders every section` | done |

## SS-002: where the test company lives

The test company is created fresh on every run, on a local management server with a scratch database (`SOTTO_DATA_DIR` = temp dir; `SOTTO_SECRET_KEY`, `SOTTO_PUBLIC_ORIGIN` and `SOTTO_OWNER_ORIGIN` are removed from its environment). Production and Zylker are never contacted: nothing from this project is deployed, so a production test company could not exercise the new code. Each run prints the new company id (example run: `381513e9-1f21-465f-80a2-78de72c10e8f`). The run signs in as a scratch owner, creates "Test — do not use" on the trial plan, then sets seats = 1 and minutes = 1 (the create API takes no seats/minutes; a trial otherwise starts at 3 seats / 300 minutes). All 9 company-page sections render (Plan, Users, Integrations, Models, Live AI & Engine, Devices, Recent calls, Audit, Danger zone). One expected console error is ignored: `GET /api/owner/companies/<id>/zoho/agn-fields` answers 409 when the company has no Zoho connection.

Every later task adds `scripts/owner-console-checks/<task-id>.mjs`; the orchestrator runs them on the Mac (`pnpm verify:owner -- --only <ids>`).

## Baseline tests

Mac gate on `int/adm` `cde9b5d` (5 Dec 2026, 22:13 GST). The worker test command is `pnpm test:worker` (= `uv run pytest` with coverage) inside `pnpm test`.

| Check | Result |
|---|---|
| `pnpm typecheck` (TS + mypy strict) | ok |
| `pnpm lint` (biome + ruff + check-boundaries) | ok |
| worker pytest | 1102 passed, coverage 91% (floors ok) |
| app jest | 836 passed |
| ui / engine / shared / supabase fn | 130 + 195 / 194 / 36 / 12 passed |
| desktop `npm test` | 36 passed |
| `pnpm gen` | clean diff |
| web export + bundle | 669 KB / 700 KB |
| no added skips or suppressions | ok |

## Re-verify answers that change later tasks (from SS-001)

- Sign-up Approve only stamps `approved_at`; the webhook already sends the invite at sign-up (sets `invited_at`); the owner's "Send test sign-up" sends none → SS-102 decision: Approve sends the invite only when `invited_at` is empty, through the existing `send_invite` path.
- Plan Save is always enabled and toasts "Nothing changed" → SS-106 covers it.
- Feature entitlements PATCH on change → stays immediate (SS-106 point 5, SS-305).
- `owner/prompt_check.py` exists.
- "Reported from:" is appended once on `int/adm` (not twice) → SS-205 has less to do; recorded as drift.

## Mismatches with the plan

- The companion files `ADMIN_PANEL_UX_AUDIT.md` and the admin-panel engineering audit are not in the repo; the repo's `CODEBASE_ENGINEERING_AUDIT.md` is the security-track audit. The plan says it is standalone, so work proceeds from it.
- The worker has no jest suites (pytest only). Owner-console JS is tested with `node:test` files under `apps/agent-worker/tests/owner_js/` (run through pytest) plus the browser checks above.

## Open risk for later phases

- SS-101 (R1 gate freshness): whether every stored production benchmark is older than 14 days cannot be checked here (no production database). The owner should check this before deploying SS-101.
