# Stream `content`: Claude Lab playbook + rename Zylker → "AGN IT Services"

You are one worker in an overnight round (D-160). The owner is asleep: ask no questions, decide, record decisions, keep going. The orchestrator reads only your report.

## Where you work
- Worktree `/Users/hasan/Documents/GitHub/sotto-wt/content`, branch `phase9/content` (based on `origin/main`). Work only here. Push to `origin phase9/content`. Do not open a PR and do not merge.
- Setup: `pnpm install && (cd apps/agent-worker && uv sync)`.
- Read first: `CLAUDE.md` (Hard rules), `CONSTRAINTS.md`, `docs/ENGINEERING.md`, R2 and R6 in `docs/REQUIREMENTS.md`, D-158 in `docs/DECISIONS.md`.
- Two other workers run at the same time on this Mac in other worktrees. Use only ports 8810–8819. Never kill a process you did not start. Never touch `/Applications/AGN Sales Shield.app` or the default Electron profile; if you run Electron, pass `--user-data-dir=/Users/hasan/Documents/GitHub/sotto-wt/_profiles/content`.

## Use your swarm
Split the stream into independent sub-tasks (suggested: 1. Claude Lab content, 2. the repeatable update command and its tests, 3. the rename and its data command), run sub-agents in parallel inside the owned files, then merge and check their work yourself.

## Task 1: Claude Lab vertical
Source: `/Users/hasan/Documents/GitHub/sotto-wt/_inputs/claude-lab/playbook.md`, text extracted from the owner's document "Mahsa's Playbook: Selling the AED 99 Claude Lab Seats". Never commit this file or the original docx, and do not copy long passages: put the facts into the seed in short words of your own.

Update the existing selling vertical "Claude Lab" of the test company with these facts from the document: the goal (fill 15 paid seats), the event name, date, place and price, who it is for, what the agent must NOT sell (the AED 1,499 roadmap; the agent says "Saeeda covers that at the end of the Lab"), the funnel numbers, the CLOSER 10-minute call script and its steps, objections and answers, WhatsApp messages 1–3, the after-they-pay checklist, and the contact order. The document also has a Bring-a-Friend script (new buyers) and an Invite script (existing prospects): include them if the vertical model has a place for them.
- Follow how verticals are stored: D-158, `seed/verticals/zylker.yaml`, `apps/agent-worker/sotto_worker/cloud/verticals/`, `apps/agent-worker/tests/cloud/test_verticals.py`. The seed header rule says vertical text holds no prices, discounts, SLAs or dates, because those come only from the playbook. Keep that rule. Put prices, dates, the place and the funnel numbers into the company's playbook answers (stored and seeded the way playbook entries already are). Put the rest (who it is for, call steps, objections, what not to sell, messages, checklist, contact order) into the vertical. If the current model cannot hold a needed piece, extend it minimally, with tests. Do not change the app or owner-console UI: another worker owns it.
- Playbook answers and any text a card may show: plain everyday English, at most 2 short sentences (about 20 words), no jargon, no filler, no "As an AI", no stiff polite phrases. WhatsApp messages and the call script may be longer, but in plain words too.
- Do not invent facts that are not in the document. List every gap (a missing date, an unclear number, and so on) in your report.
- Make it repeatable: one idempotent command adds or updates the vertical and its playbook entries for a named company. A second run changes nothing, no rows are deleted, and other companies are untouched. Reuse `python -m sotto_worker.cloud add-verticals` if it can already update in place; otherwise extend it. Tests: the first run adds, the second reports 0 changes, an edited seed updates in place, and other companies are untouched. Avoid schema migrations. If one is unavoidable, add it as a new numbered migration and flag it in the report as a merge hotspot.
- Verify locally: start the management server from this worktree (`cd apps/agent-worker && uv run python -m sotto_worker.cloud serve`) on a port in your range with a throwaway database path, never the real one. Load the seed, then check that the owner console and the app's verticals screen show the new content. Save page text or a screenshot to `docs/evidence/phase9/agn-round/content/`.

## Task 2: rename the test company Zylker → "AGN IT Services"
- Rename `seed/verticals/zylker.yaml` to `seed/verticals/agn-it-services.yaml` and fix every reference. Rename the company in seed scripts, the worker CLI help text, worker tests, current docs and `ADMIN_PANEL_IMPLEMENTATION_AGENT_PROMPT.md`.
- Keep history as history: past entries in `docs/DECISIONS.md`, `docs/TRACKER.md`, `docs/evidence/**` and `tasks/archive/**` keep "Zylker". Do not edit `docs/TRACKER.md` at all.
- Do NOT edit files under `apps/app/**`, `packages/**`, `apps/desktop/**`, `apps/agent-worker/sotto_worker/cloud/owner/**`, `scripts/*.mjs`, `seed/prompts/**` or `seed/cards/**`. Other workers own them, and the release worker renames the leftovers there after the merge.
- Data on us3: add an idempotent command that changes a company's display name only and keeps its id and all its rows, for example `python -m sotto_worker.cloud rename-company --from "Zylker" --to "AGN IT Services"`. It is a no-op when the company is already renamed, refuses when another company already has the target name, and writes the audit log like other admin actions. Test all of these. You do NOT run anything on us3: write the exact commands for the release worker in your report.
- Technical ids may keep `zylker` only if a rename would break stored data. If so, record why in D-162.

## Owned files
`seed/verticals/**`, the playbook seed for the test company, `apps/agent-worker/sotto_worker/cloud/verticals/**`, `apps/agent-worker/sotto_worker/cloud/__main__.py` (new or changed commands only), the playbook store code only if the update needs it, the tests you add or rename under `apps/agent-worker/tests/cloud/`, the docs listed above, `docs/evidence/phase9/agn-round/content/**` and `docs/prompts/reports/content.md`. Decisions: append D-161 (Claude Lab content and the repeatable update) and D-162 (rename policy, what keeps "Zylker" and why) at the end of `docs/DECISIONS.md`, in the same format as D-159.

## Rules
- Never read, print or commit `.env*` files. Never paste secrets, and never put keys in git. No access to us3 or any production system. No new paid accounts. Do not delete data.
- Tests first. Never skip or delete tests, never add `@ts-ignore` or `# type: ignore`, never loosen a threshold.
- No model names or prompt text in application code. Provider SDKs only inside `adapters/`.
- Before your last push, run `pnpm typecheck`, `pnpm lint`, `cd apps/agent-worker && uv run pytest`, `bash scripts/check-boundaries.sh` and `pnpm test`. A Node 26 V8 "SIGSEGV" crash in jest is a known flake: rerun it once.
- Grep check at the end: `grep -rIi zylker` over the files you own finds nothing outside the history files.

## Finish
Commit small conventional commits (`feat(verticals): …`, `test(cloud): …`, `docs: …`), push, and write a 10-line report to `docs/prompts/reports/content.md`. Commit and push the report last. Its 10 lines:
1 Status (done / partial / blocked) · 2 Branch @ head sha · 3 What changed · 4 Test summary lines (typecheck, lint, pytest, pnpm test, boundaries) · 5 Evidence paths · 6 Decisions written · 7 Gaps in the source document · 8 Exact us3 commands for the release worker · 9 Files touched outside the owned list (should be none) · 10 Next action / blockers.
