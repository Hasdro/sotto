# UX round 2 — gates and evidence (UX2-17)

Run on 4 Dec 2026, branch `ux/round2`, macOS (Apple chip), Node 26, in the worktree
`.claude/worktrees/ux-round2-a96399`.

## Gates

| Gate | Result |
|---|---|
| `pnpm lint` | Biome `check .` reports `Checked 0 files` and exits 1: the worktree path is under `.claude/`, which Biome ignores. Not a code failure; see the next line. |
| `pnpm exec biome check apps packages scripts seed` | `Checked 573 files in 571ms. No fixes applied. Found 11 warnings.` (0 errors, exit 0) |
| `pnpm run lint:worker` (ruff) | `All checks passed!` · `286 files already formatted` |
| `bash scripts/check-boundaries.sh` | `check-boundaries: ok` |
| `pnpm typecheck` | shared, ui, engine, app, supabase/functions `tsc --noEmit` Done · mypy `Success: no issues found in 288 source files` |
| `pnpm test` | ui vitest `195 passed (195)` · ui jest `130 passed, 130 total` · shared `36 passed (36)` · engine `194 passed (194)` · supabase/functions `12 passed (12)` · app jest `119 passed, 119 total` suites, `829 passed, 829 total` · worker `1086 passed, 20 warnings in 186.99s` · `coverage floors: ok` · `all boundary fixture tests passed` |
| `pnpm replay --all` | `ALL 28 cards, p50 717 ms, p95 1115 ms, max 1150 ms` · `R4 agent-triggered cards: 0 (PASS)` · `Expectations: PASS` · R2 drill all providers down `p95 1205 ms: PASS` · D-096 local stub drill `PASS` |
| `pnpm --filter @sotto/app export:web && pnpm a11y` | first run: `106 page checks, 8 serious/critical violation(s)`; after the fix below: `106 page checks, 0 serious/critical violation(s)` |
| `cd apps/desktop && npm ci && npm run web && npm run dist` | `AGN Sales Shield-0.7.1-arm64.dmg` and `AGN Sales Shield Setup 0.7.1.exe` built (exit 0); not published |
| `node apps/desktop/test/launch.mac.mjs` | `launch.mac: PASS — reached app://sotto/ (AGN Sales Shield)` (release build, and again from `/Applications` after install) |

Summary lines:

- replay --all: p50 717 ms, p95 1115 ms, R4 0
- a11y: 106 page checks, 0 serious
- node apps/desktop/test/launch.mac.mjs: PASS

The replay is the synthetic set (the R1 gate needs the recorded golden calls, P2.8).

## Fix made during this gate

`c621d25 fix(ui): tab and filter-chip names contain their visible text`. axe
`label-content-name-mismatch` (serious) on `/history`, `/playbook` and `/inbox`, light/dark and
Arabic: the Open questions tab was named "Open questions (2)" while it shows "Open questions 2",
and the History filter chips were named "Date"/"Source"/"Result" while they show
"Date: All time". Tabs are now named by their visible text; a chip whose label equals its prefix
is named by its visible text. Tests assert the new names (`round2.test.tsx`, `nav-ia.test.tsx`);
the ui and app suites were rerun after the fix: ui jest 130 passed, app jest 829 passed.

## Screenshots

`docs/design/screens/ux-round2/`, 20 PNGs, 1x scale. Taken with Playwright from the local demo
server (`pnpm demo --fake`, company "Palm Grove Realty (demo)", user "Hana Saleh", admin view).
Live calls are practice calls with typed customer lines. History has 14 fictional calls stubbed
on `/api/calls` so the pager shows (page size 10). The mini window is the `/mini` route at its
real size (520 x 260) with a card sent through a stubbed desktop bridge. No real customer data.

| Screen | Light 1280 | Dark 1280 | 390 | Arabic RTL 1280 |
|---|---|---|---|---|
| Home | `home-light-en-1280.png` | `home-dark-en-1280.png` | | |
| Call idle | `call-idle-light-en-1280.png` | `call-idle-dark-en-1280.png` | | |
| Call live, Context chat open | `call-live-context-light-en-1280.png` | `call-live-context-dark-en-1280.png` | `call-live-light-en-390.png` | `call-live-context-light-ar-1280.png` |
| Mini window with a card | `mini-card-light-en-520.png` | `mini-card-dark-en-520.png` | | |
| History, filters + pager | `history-light-en-1280.png` | `history-dark-en-1280.png` | `history-light-en-390.png` | `history-light-ar-1280.png` |
| Insights | `insights-light-en-1280.png` | `insights-dark-en-1280.png` | | |
| Playbook › Open questions | `playbook-open-questions-light-en-1280.png` | `playbook-open-questions-dark-en-1280.png` | | |
| Settings | `settings-light-en-1280.png` | `settings-dark-en-1280.png` | | |

Insights shows its empty state: the demo server has no report data for the period.

## Not done here

- The manual click-through of spec §7 (practice call, Context messages, card, mini window,
  end call, History filter and page) was covered by the scripted Playwright run above on the web
  build, not by hand in the installed app. The owner should do it once in the installed 0.7.1.
- Windows: the installer was built; the Windows launch test stays with the owner.
