# Client UX round 2 — tracker

Spec: `docs/prompts/client-ux-round2.md` · Evidence and reasons: `docs/ux/DESKTOP_APP_UX_AUDIT.md` · Proof: `node scripts/verify-ux-round2.mjs --run-tests`

**Rules**
- Status is one of: `Open`, `In progress`, `Done`, `Blocked`.
- An item is `Done` only when `node scripts/verify-ux-round2.mjs --only <ID> --run-tests` prints PASS for it. The verifier fails if this table says `Done` and the checks fail, or if the checks pass and this table does not say `Done`.
- Change a row in the same commit as the code that changes it. Put the commit hash in the last column.
- Source: **Owner** = the owner's own request (4 Dec 2026). **Audit** = found in the audit; the evidence is in the audit report under the same ID.

| ID | Item | Source | Status | Priority | Commit / note |
|---|---|---|---|---|---|
| UX2-01 | Mini window off by default, opt-in in Settings (above Advanced), button/tray/shortcut hidden when off | Owner | Done | P0 | this commit |
| UX2-02 | Mini window shows the live card instead of the full app (crash-recovery bug) | Owner | Done | P0 | this commit |
| UX2-03 | Context button and Context panel on the same (start) side | Owner | Done | P0 | this commit |
| UX2-04 | Context panel = chat; first message asks for the call context | Owner | Done | P0 | this commit |
| UX2-05 | Chat input is evaluated (prompt `context_intake` + router stage + heuristic fallback) before it updates the call context | Owner | Done | P0 | this commit |
| UX2-06 | History filters and 10 calls per page | Owner | Done | P0 | this commit |
| UX2-07 | Sidebar ≤ 6 items; Settings and Account in the profile menu; old routes redirect | Owner | Done | P0 | this commit |
| UX2-08 | Insights page = Reports + Coaching + Company Intelligence as tabs | Owner + Audit A-05/A-06 | Done | P1 | this commit |
| UX2-09 | Playbook page = Answers + Open questions (old Inbox) as tabs; badge on Playbook | Owner + Audit | Done | P1 | this commit |
| UX2-10 | Quiet Home (≤ 4 blocks, no raw call ids, ≤ 5 recent calls) | Owner + Audit A-01 | Done | P0 | this commit |
| UX2-11 | Admin tour stays closed across admin tabs | Audit A-08 | Done | P0 | this commit |
| UX2-12 | Settings personal only; company AI knowledge in Admin › AI; no blank first paint | Audit A-09/A-10 | Done | P1 | this commit |
| UX2-13 | Shared components first: Popover, Tabs, Pagination, FilterBar, ChatThread; Dropdown = popover on wide windows | Audit A-14 | Done | P0 (do first) | this commit |
| UX2-14 | Call start screen: one primary action; all copy in i18n | Audit A-11/A-12 | Done | P1 | this commit |
| UX2-15 | Transcript does not show the customer's words twice (speaker echo) | Audit A-13 | Done | P1 | this commit |
| UX2-16 | History rows: real titles; badge only on practice calls | Audit A-07 | Done | P2 | this commit |
| UX2-17 | Evidence: gates, replay p95, a11y, macOS launch test, 16+ screenshots | Process | Done | P0 (last) | this commit |

## Session log

- 2026-12-04 — Audit and spec written (Mac session). Baseline: `node scripts/verify-ux-round2.mjs` → 0/17 pass (expected: nothing built yet).
