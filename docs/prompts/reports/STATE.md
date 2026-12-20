# Round state: 0.9.0 AGN IT Services round (D-160), started 2026-12-21 00:45 +04

Cold restart: read this file, then each report in `docs/prompts/reports/` (or in the worktree), then `agy conversations`. Resume a stopped worker with `cd <worktree> && agy -p "Continue: finish docs/prompts/<stream>.md and write the report" --conversation <id> --model <model> --effort xhigh --dangerously-skip-permissions --output-format json --add-dir <worktree> --print-timeout 0 >> <log> 2>&1`.
Paths: worktrees `/Users/hasan/Documents/GitHub/sotto-wt/<stream>`, logs `/Users/hasan/Documents/GitHub/sotto-wt/_logs/<stream>.log`, input `/Users/hasan/Documents/GitHub/sotto-wt/_inputs/claude-lab/playbook.md` (extracted from the owner's docx; never in git).

| Stream | Status | Branch | agy conversation | Model | Next action |
|---|---|---|---|---|---|
| content (A+D) | Gemini quota stop 01:08, WIP `0d4474f`; resumed on Opus 01:10 | `phase9/content` | 14609dc8-9bc1-4226-8e17-4c0dde9eb9e8 | claude-opus-5-5-high | wait for `reports/content.md` |
| ui (B) | Gemini quota stop 01:07, WIP `c8df7ce`; resumed on Opus 01:10 | `phase9/ui` | f0a1dd26-2359-4c2a-8789-f1d422f04b6f | claude-opus-5-5-high | wait for `reports/ui.md` |
| cards (C) | Gemini quota stop 01:07, WIP `7189919`; resumed on Opus 01:10 | `phase9/cards` | 030d2953-a379-4d6b-8fd2-e4974d431378 | claude-opus-5-5-high | wait for `reports/cards.md`; replay p95 ≤ 1500 ms before merge |
| release (E) | not started | `release/0.9.0` | – | gemini-4-neon-xhigh | start when content, ui and cards reports say done |
Gemini 5-hour quota is empty until 05:43 +04 (weekly 74% left). If Opus also runs out: continue from the last pushed commit of each branch.
