# Round state: 0.9.0 AGN IT Services round (D-160), started 2026-12-21 00:45 +04

Cold restart: read this file, then each report in `docs/prompts/reports/` (or in the worktree), then `agy conversations`. Resume a stopped worker with `cd <worktree> && agy -p "Continue: finish docs/prompts/<stream>.md and write the report" --conversation <id> --model <model> --effort xhigh --dangerously-skip-permissions --output-format json --add-dir <worktree> --print-timeout 0 >> <log> 2>&1`.
Paths: worktrees `/Users/hasan/Documents/GitHub/sotto-wt/<stream>`, logs `/Users/hasan/Documents/GitHub/sotto-wt/_logs/<stream>.log`, input `/Users/hasan/Documents/GitHub/sotto-wt/_inputs/claude-lab/playbook.md` (extracted from the owner's docx; never in git).

| Stream | Status | Branch | agy conversation | Model | Next action |
|---|---|---|---|---|---|
| content (A+D) | launching | `phase9/content` | – | gemini-4-neon-xhigh | wait for `reports/content.md` |
| ui (B) | launching | `phase9/ui` | – | gemini-4-neon-xhigh | wait for `reports/ui.md` |
| cards (C) | launching | `phase9/cards` | – | gemini-4-neon-xhigh | wait for `reports/cards.md`; replay p95 ≤ 1500 ms before merge |
| release (E) | not started | `release/0.9.0` | – | gemini-4-neon-xhigh | start when content, ui and cards reports say done |
