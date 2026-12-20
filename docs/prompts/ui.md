# Stream `ui`: collapsible sections + Call page fixes

You are one worker in an overnight round (D-160). The owner is asleep: ask no questions, decide, record decisions, keep going. The orchestrator reads only your report.

## Where you work
- Worktree `/Users/hasan/Documents/GitHub/sotto-wt/ui`, branch `phase9/ui` (based on `origin/main`). Work only here. Push to `origin phase9/ui`. Do not open a PR and do not merge.
- Setup: `pnpm install && (cd apps/agent-worker && uv sync)`.
- Read first: `CLAUDE.md` (Hard rules), `CONSTRAINTS.md`, `docs/DESIGN.md`, `docs/ENGINEERING.md`, R5a, R7 and R8 in `docs/REQUIREMENTS.md`, D-155 and D-156 in `docs/DECISIONS.md`. Use `packages/ui` tokens and components only.
- Two other workers run at the same time on this Mac in other worktrees. Use only ports 8820–8829. Never kill a process you did not start. Never touch `/Applications/AGN Sales Shield.app`. Always run Electron with `--user-data-dir=/Users/hasan/Documents/GitHub/sotto-wt/_profiles/ui`: the default profile belongs to the owner's installed app.

## Use your swarm
Split the stream into independent sub-tasks (suggested: 1. the shared Collapsible in `packages/ui` plus its owner-console twin, 2. owner-console pages, 3. app screens, 4. Call page fixes, 5. screenshots and a11y), run sub-agents in parallel where they do not share files, then merge and check their work yourself.

## Task 1: collapsible sections and windows
The owner web console (`apps/agent-worker/sotto_worker/cloud/owner/`, static HTML/JS/CSS) and the app screens dump all their information in one place.
- Add ONE shared Collapsible to `packages/ui`. `packages/ui/src/components/Disclosure.tsx` already exists: build on it or replace it, and migrate its current uses, so that no two components do the same job. It needs: a clear header, a one-line summary while closed, a sensible default open state per section, open/closed state remembered per user (the storage key includes the user id and the section id; this is not sensitive data and never holds tokens), keyboard support (Enter or Space on the header button), `aria-expanded` and `aria-controls`, a visible focus ring, reduced motion respected, and a chevron mirrored in RTL.
- For the owner console, make one shared script and stylesheet (for example `owner/collapsible.js`, with the styles in `owner/components.css`) on the console's `tokens.css`. Remember state in localStorage per signed-in owner and page.
- Do the busiest pages first: the vertical/playbook editor, company detail, keys and providers, call settings, Admin. In the app that means `apps/app/features/verticals/VerticalsAdmin.tsx`, `apps/app/app/admin/settings.tsx`, the other `apps/app/app/admin/*.tsx` screens and the keys screens. In the console: the company page, keys/providers and the verticals editor.
- Also delete the stray first line `"use strict";` of `owner/datacentres.js`: no other console script has it.

## Task 2: Call page (desktop, before a call)
The owner reported these bugs:
- The "Listening to" dropdown opens over the "Who is this call with?" row and over the Practice call / Test audio / Context links, and the overlapping text is unreadable. It must open as a proper popover layered above everything else, with a solid background and a width that fits its options. No label may be truncated: "The call app's sound is the ..." and "One microphone near t..." are cut today. Focus moves into the menu, arrow keys move between options, and Escape closes the menu and returns focus to the trigger.
- The row of links (Practice call, Test audio, Context) is misaligned with the rest of the card.
- The empty space under the "Start listening" card and the spacing between cards feel unbalanced.
Fix these at the root (in the shared Dropdown/Popover in `packages/ui` if the bug is there), then look for similar bugs on the whole page: overlaps, clipped text, focus and hover states. Likely files: `apps/app/features/call/components/{ListenBar,ListenStart,IdleWorkspace,PracticeStart,AudioCheck,ScenarioPicker,CallHeader}.tsx`, `apps/app/features/call/components/strings.ts`, `apps/app/features/call/strings.ts`, `apps/app/app/call.tsx`, `packages/ui/src/components/{Dropdown,Popover}.tsx`.

## Verify
- Run the desktop app (`apps/desktop`, Electron) with your `--user-data-dir`, against a local server on your ports. Take screenshots of the Call page (dropdown open and closed) and of each page you made collapsible, at 390 px and 1280 px, light and dark, LTR and Arabic RTL. Save small PNGs to `docs/evidence/phase9/agn-round/ui/` (under 8 MB in total).
- `pnpm a11y` must report 0 serious issues; add the new states to `scripts/a11y.mjs` if needed. Write unit tests for the Collapsible (aria attributes, keyboard, remembered state, RTL) and for the dropdown (layering, focus, full labels in the DOM).
- Put new UI strings in the feature-local strings files of the screens you touch (EN + AR), not in `apps/app/lib/i18n.ts` unless you have to.

## Not yours (other workers own these; do not edit them)
`packages/ui/src/components/SuggestionCard.tsx` and its test, `apps/app/features/call/components/{CardStack,PaceBar,TranscriptPane}.tsx`, `apps/app/features/cards/**`, `apps/app/features/call/{useCallSession,session}.ts`, `packages/engine/**`, `seed/**`, and everything in `apps/agent-worker/**` except `sotto_worker/cloud/owner/**` and its tests. Another worker adds a "card release" setting control to `apps/app/app/admin/settings.tsx` with one mount line: keep your changes there structural (wrapping sections in the Collapsible) so the merge stays simple. Leave any "Zylker" strings alone; the release worker renames them.

## Rules
- Never read, print or commit `.env*` files. Never paste secrets. No access to us3 or any production system. No new paid accounts. Do not delete data.
- Tests first. Never skip or delete tests, never add `@ts-ignore` or `# type: ignore`, never loosen a threshold (a11y, bundle budget D-137, coverage).
- Before your last push, run `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm a11y`, `bash scripts/check-boundaries.sh` and `cd apps/agent-worker && uv run pytest`. A Node 26 V8 "SIGSEGV" crash in jest is a known flake: rerun it once.
- Decisions: append D-163 (the shared Collapsible and its remembered state) and, if you need it, D-164 (popover and dropdown rules) at the end of `docs/DECISIONS.md`, in the same format as D-159. Do not edit `docs/TRACKER.md`.

## Finish
Commit small conventional commits (`feat(ui): …`, `fix(call): …`, `test(ui): …`), push, and write a 10-line report to `docs/prompts/reports/ui.md`. Commit and push the report last. Its 10 lines:
1 Status (done / partial / blocked) · 2 Branch @ head sha · 3 What changed (pages now collapsible) · 4 Test summary lines (typecheck, lint, pnpm test, pytest, boundaries) · 5 a11y result + screenshot paths · 6 Decisions written · 7 Not verified · 8 Files touched outside the owned list (should be none) · 9 Merge hotspots for the release worker · 10 Next action / blockers.
