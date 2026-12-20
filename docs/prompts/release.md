# Stream `release`: integrate, CI, build 0.9.0, deploy, publish, install

You are the last worker of an overnight round (D-160). The owner is asleep: ask no questions, decide, record decisions, keep going. The orchestrator reads only your report.
For this round only, the owner pre-authorized: merging to `main`, deploying to `us3`, and publishing the installers and the GitHub Release. Nothing beyond that: no new paid accounts and no deleting data. Back up the database before any data change. Old installers are removed only as `deploy/downloads-cleanup.txt` says.

## Where you work
- Worktree `/Users/hasan/Documents/GitHub/sotto-wt/release`, branch `release/0.9.0` (based on `origin/main`). Use only ports 8840–8849. Always run Electron with `--user-data-dir=/Users/hasan/Documents/GitHub/sotto-wt/_profiles/release`, except for the final start check of the installed app in step 11.
- Setup: `pnpm install && (cd apps/agent-worker && uv sync)`.
- Read first: `CLAUDE.md`, `CONSTRAINTS.md`, `deploy/README.md`, the latest file in `docs/handoffs/`, the 0.8.1 release commit `845ee35`, and the session-log entry "2026-12-17 · Mac · release/0.8.1" in `docs/TRACKER.md` (repeat those steps). Then read the three stream reports: `git show origin/phase9/content:docs/prompts/reports/content.md`, and the same for `ui` and `cards`.

## Use your swarm
Run independent steps in parallel (for example the checks, or the Mac and Windows builds); you sequence the rest.

## Steps
1. Merge `origin/phase9/content`, `origin/phase9/ui` and `origin/phase9/cards` into `release/0.9.0` with merge commits. Resolve conflicts keeping both sides' intent: in `docs/DECISIONS.md` keep all entries in number order; in `apps/app/app/admin/settings.tsx` keep the ui restructuring and mount the cards' release-setting control inside the matching collapsible section.
2. Finish the rename: `grep -rIi zylker` must find nothing in user-facing strings, code, tests, scripts or current docs. Rename the leftovers in `apps/**`, `packages/**` and `scripts/**` to "AGN IT Services". The history files named in the content report may keep the old name. R8 still holds: no user-facing "Sotto".
3. Delete the stream briefs `docs/prompts/content.md`, `docs/prompts/ui.md` and `docs/prompts/cards.md` (git history keeps them). Leave the other files in `docs/prompts/` to the orchestrator.
4. Run `pnpm typecheck`, `pnpm lint`, `pnpm test`, `cd apps/agent-worker && uv run pytest`, `bash scripts/check-boundaries.sh`, `pnpm a11y` and `pnpm replay --all`. Fix real failures. Never skip tests, loosen thresholds or add `@ts-ignore` / `# type: ignore`. The replay p95 must be ≤ 1500 ms. A Node 26 V8 "SIGSEGV" crash in jest is a known flake: rerun it once.
5. Bump the version to 0.9.0 everywhere 0.8.1 was set (see `845ee35`: `apps/app/lib/cloud.ts`, `apps/desktop/package.json`, `apps/extension/static/manifest.json`, `apps/landing/downloads.json`, plus anything else that carries the version), and commit `release: 0.9.0 (Claude Lab playbook, calmer cards, collapsible UI, AGN IT Services)`.
6. Push and open the PR `release/0.9.0` → `main` with `gh pr create`. Title: "release: 0.9.0: Claude Lab playbook, calmer cards, collapsible UI, AGN IT Services". Body: a summary, the evidence, the replay p50/p95, and as its last line "🤖 Generated with [Claude Code](https://claude.com/claude-code)". Wait for CI (`gh pr checks --watch`), fix failures until it is green, then merge with a merge commit (`gh pr merge --merge`). If branch protection requires an approver, stop at this step and report it. Never bypass protections.
7. From the merged tree (`git fetch && git checkout --detach origin/main` in your worktree), build the Apple-chip macOS DMG (`arm64`) and the Windows installer (`win-x64`), both at version 0.9.0 (`cd apps/desktop && npm ci && npm run web && npm run dist`; no Intel build, D-097). Run `launch.mac.mjs`, which must PASS.
8. Deploy to us3 as `deploy/README.md` describes. First back up the server database (for example `/var/lib/sotto/cloud.db.pre-2026-12-21-0.9.0`) and check its integrity. Then run `deploy/push.sh root@104.168.48.116 <domain from deploy/README.md>`. Then run the data steps from the content report: rename Zylker → "AGN IT Services" (ids kept), and add or update the Claude Lab vertical and its playbook entries. Run each data step twice and show that the second run changes nothing. Then run `deploy/publish-apps.sh root@104.168.48.116`.
9. Publish the GitHub Release `v0.9.0` with both installers and release notes. Make sure the landing downloads show 0.9.0, and remove older installers as `deploy/downloads-cleanup.txt` lists.
10. Install the new app on this Mac: quit the running app, replace `/Applications/AGN Sales Shield.app` with 0.9.0, then move older `.app` copies and older installers in the build folders (`apps/desktop/release/` and the main checkout's build folders) to the Trash. Owner's rule: keep only the latest app.
11. Verify: `/healthz`, `/owner` and the web app on the us3 domain answer 200; the downloads page lists 0.9.0; the installed app starts and reports 0.9.0 (start it once to check, and change none of its settings); in the owner console, the "AGN IT Services" company shows the updated Claude Lab vertical.

## Rules
- Never read, print or commit `.env*` files. Never paste secrets or tokens into logs, the PR or the report.
- If a step is blocked (SSH, signing, CI), do every step that does not depend on it, and write the exact blocker and the next command in the report.
- Commit small conventional commits. Do not edit `docs/TRACKER.md`: the orchestrator does. Add a decision (D-168) only if you have to make a real choice.

## Finish
Commit small conventional commits, push, and write a 10-line report to `docs/prompts/reports/release.md` in your worktree; commit it on `release/0.9.0` and push. Its 10 lines:
1 Status (done / partial / blocked) · 2 PR URL + merge sha · 3 CI result · 4 Local check summary lines (typecheck, lint, test, pytest, boundaries, a11y) · 5 Replay p50/p95 · 6 Installer file names + sha256 + `launch.mac.mjs` result · 7 us3: backup path, deploy result, data-step output (first and second run), health checks · 8 GitHub Release URL + version shown on the downloads page · 9 Mac install: path, version, old copies removed · 10 Blockers / next action.
