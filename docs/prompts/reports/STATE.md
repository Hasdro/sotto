# Round state: 0.9.0 AGN IT Services round (D-160), started 2026-12-21 00:45 +04

Cold restart: read this file, then each report in `docs/prompts/reports/` (or in the worktree), then `agy conversations`. Resume a stopped worker with `cd <worktree> && agy -p "Continue: finish docs/prompts/<stream>.md and write the report" --conversation <id> --model <model> --effort xhigh --dangerously-skip-permissions --output-format json --add-dir <worktree> --print-timeout 0 >> <log> 2>&1`.
Paths: worktrees `/Users/hasan/Documents/GitHub/sotto-wt/<stream>`, logs `/Users/hasan/Documents/GitHub/sotto-wt/_logs/<stream>.log`, input `/Users/hasan/Documents/GitHub/sotto-wt/_inputs/claude-lab/playbook.md` (extracted from the owner's docx; never in git).

| Stream | Status | Branch | agy conversation | Model | Next action |
|---|---|---|---|---|---|
| content (A+D) | subagent (Claude Code, sonnet) since 01:20, from WIP `0d4474f` | `phase9/content` | agy 14609dc8-9bc1-4226-8e17-4c0dde9eb9e8 (stopped) | Claude Code subagent | wait for `reports/content.md` in the worktree |
| ui (B) | subagent (Claude Code, opus) since 01:20, from WIP `c8df7ce` | `phase9/ui` | agy f0a1dd26-2359-4c2a-8789-f1d422f04b6f (stopped) | Claude Code subagent | wait for `reports/ui.md` in the worktree |
| cards (C) | subagent (Claude Code, opus) since 01:20, from WIP `7189919` | `phase9/cards` | agy 030d2953-a379-4d6b-8fd2-e4974d431378 (stopped) | Claude Code subagent | wait for `reports/cards.md`; replay p95 ≤ 1500 ms before merge |
| release (E) | not started | `release/0.9.0` | – | gemini-4-neon-xhigh | start when content, ui and cards reports say done |
Gemini 5-hour quota is empty until 05:43 +04 (weekly 74% left). If Opus also runs out: continue from the last pushed commit of each branch.
agy quotas (01:14): Gemini 5-hour empty until 05:43 +04, Claude 5-hour empty until 06:09 +04 (resuming big Gemini conversations on Opus burned it at once: do not resume across model families again). Streams marked subagent run inside the orchestrator session: never start agy on them while the subagent may be running.
