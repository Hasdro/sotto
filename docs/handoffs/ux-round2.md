# Handoff — client UX round 2 (`ux/round2`)

Spec: `docs/prompts/client-ux-round2.md` (deleted in this PR; git keeps it) · Tracker: `docs/ux/UX-ROUND2-TRACKER.md` · Evidence: `docs/ux/evidence/round2/GATES.md`, `docs/design/screens/ux-round2/` (20 PNGs, demo company only).

## What changed

| Area | Now |
|---|---|
| Mini window | Off by default (one-time migration), switch in Settings › During a call; button, tray item and ⌃⌥M hidden when off. Shows only the card: bare routes skip crash recovery, and only the main window can take recovery state (D-142) |
| Context panel | Opens on the same side as its button; is a chat (Chat · Transcript tabs) that asks for the call context, evaluates each message (`context_intake` prompt + router stage, 3 s timeout, heuristic fallback, off the live-card path) and adds facts through `agent_note`, with Undo (D-143) |
| Navigation | Sidebar: Home, Call, History, Playbook, Insights, Admin; Settings/Account/Setup guide/shortcuts in the profile menu; `/coaching`, `/intelligence`, `/inbox` redirect to tabs (D-144) |
| Home | Header + Start, Next meeting, Needs you (names, never ids; Review + ⋯ menu), 5 recent calls |
| History | Date/Source/Result/Score filters in the URL, 10 per page, real row titles, badge only on practice calls |
| Other | Admin tour stays closed; Settings personal (company AI knowledge → Admin › AI › Knowledge), loading state; start screen has one primary button and all copy in i18n; agent-mic echo of the customer dropped from transcript and agent context |

## Gates

Verifier 17/17 · replay p50 717 ms / p95 1115 ms, R4 0 · a11y 106 checks, 0 serious · app jest 829, engine 194, worker 1086 · typecheck clean · `launch.mac.mjs` PASS (arm64 build installed in /Applications, older copies in Trash). `pnpm lint` reports "0 files" inside a `.claude/` worktree; `biome check apps packages scripts seed` = 0 errors (11 old warnings). CI on the PR is the real lint check.

## Left / owner must check

1. **Prep Coach / game plan has no entry point now.** The CRM rail held the Prep Coach panel, brief editor and call state; the chat replaced it (D-143). No stored game plan or call state exists for a finished call, so History detail cannot show them without new storage. Decide: bring a "Prepare" entry back (e.g. from Home › Next meeting) and save call state with the call, or accept the removal.
2. **Context chat is saved on this device only** (shown read-only in History detail); a server copy needs an API change.
3. **Knowledge page is admin-only**: the spec said admin/manager, but the Admin area is admin-only.
4. **Echo, not covered:** when the agent-mic echo arrives *before* the customer line, the older echo filter may drop the customer line. The "first bubble has no label" report could not be reproduced in code.
5. Click through once in the installed app (practice call → Context chat → mini window on → History filters); the run here was scripted on the web build. Windows launch test stays with the owner.
