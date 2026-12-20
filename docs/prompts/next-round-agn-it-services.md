# Next round: Claude Lab playbook, calmer cards, UI polish, AGN IT Services (version 0.8.2 or 0.9.0, your call)

The owner is asleep and will not answer questions. Decide, record decisions in `docs/DECISIONS.md`, keep going. The owner pre-authorizes, for this round only: merge to `main`, deploy to `us3`, publish installers and the GitHub Release. All other "ask the owner" rules in CLAUDE.md still hold (no new paid accounts, no deleting data).

## 0. Your role: orchestrator only

You plan, delegate, check results by short reports, and keep `docs/TRACKER.md` true. You do NOT read big diffs, run full test suites or write large code yourself. Heavy work goes to Antigravity (`agy`, on PATH at `~/.local/bin/agy`, already signed in).

### How to use agy
- Heavy worker: `gemini-4-neon-xhigh`. Fallback when it hits its usage limit: `claude-opus-5-5-high`. When that also hits the limit: do the rest yourself, continuing from the worker's last committed state.
- Run each job headless, in its own git worktree and branch (`phase9/<stream>`), in the background, with a log file:
  `agy -p "<brief>" --model gemini-4-neon-xhigh --effort xhigh --dangerously-skip-permissions --output-format json --add-dir <worktree> --print-timeout 0 > <log> 2>&1`
  Run `agy --help` and `agy agents` first and use what they show.
- Antigravity has its own swarm (sub-agents and parallel sessions). Tell each brief to use it: split the stream into independent sub-tasks, run sub-agents in parallel, and merge their work itself. Use `agy conversations` / `--conversation <id>` to resume a worker that stopped.
- Each brief must be self-contained, state owned files, acceptance criteria, the evidence required (test output, replay p50/p95, screenshots), and end with: "commit small conventional commits, push, and write a 10-line report to `docs/prompts/reports/<stream>.md`". You read only that report.
- No two workers touch the same files. Max 3 workers at once.
- Never paste secrets. Never read `.env*`. Tell the workers the same.

### The job split (create the briefs in `docs/prompts/`, delete them after merge)
| Stream | Worker | Scope |
|---|---|---|
| A. Playbook content | agy neon-xhigh | section 1 |
| B. Collapsible UI + call page | agy neon-xhigh | sections 2 and 5 |
| C. Cards: calm, short, simple | agy neon-xhigh | sections 3 and 4 (touches the live path: replay required) |
| D. Rename Zylker | agy neon-xhigh (small) | section 6 |
| E. Integrate, CI, build, publish | agy neon-xhigh | section 7, after A–D are on their branches |

You may merge A, B, D in any order; C needs `pnpm replay --all` p95 at or under 1500 ms before merge (CLAUDE.md hard rule). After each worker finishes, check its report, then spot-check with one cheap command (for example `git log --oneline` on its branch and the test summary line). Do not re-do its work.

### Usage limits
If you hit your own usage limit, resume when it is back: schedule a wake-up (ScheduleWakeup or CronCreate), then check workers with `agy conversations` and the report files, and wake any stopped worker by resuming its conversation. Keep a `docs/prompts/reports/STATE.md` file with one line per stream (status, branch, conversation id, next action) so a cold restart can continue.

## 1. Claude Lab vertical (inside the test company)

Source: `/Users/hasan/Downloads/Mahsa's Playbook_ Selling the AED 99 Claude Lab Seats.docx` (extract text with `python3 -I`, zip + XML; keep the file out of git).
Update the existing selling vertical "Claude Lab" with the facts from this document: goal (fill 15 paid seats), event name/date/place/price, who it is for, what the agent must NOT sell (the AED 1,499 roadmap; say "Saeeda covers that at the end of the Lab"), the funnel numbers, the CLOSER 10-minute call script and its steps, objections and answers, the WhatsApp messages 1–3, the after-they-pay checklist, and the contact order. Follow how verticals are stored (D-158, `seed/verticals/zylker.yaml`, `apps/agent-worker/tests/cloud/test_verticals.py`). Make the update repeatable (seed file plus an idempotent migration or seed command), apply it on the running `us3` server as a deploy step, and verify in the owner console and in the app that the vertical shows the new content. Keep playbook answers short and in plain English (section 4). Do not invent facts that are not in the document; list gaps in the report.

## 2. Collapsible menus and windows (owner web console and the app)

Both the owner web dashboard (`apps/agent-worker/sotto_worker/cloud/owner/`) and the in-app screens: stop dumping all information in one place. Use collapsible sections and windows (accordion or disclosure with a clear header, one-line summary when closed, sensible default open state, state remembered per user, keyboard and screen-reader correct via `aria-expanded`). Priority: the busiest pages first (vertical/playbook editor, company detail, keys and providers, call settings, Admin). Use `packages/ui` tokens and components only; add one shared Collapsible component rather than ad hoc code. Check light and dark, 390 px and 1280 px, LTR and Arabic RTL, and run `pnpm a11y`.

## 3. Cards: slower, calmer, can be acknowledged

Problem: cards arrive and vanish too fast. The customer pauses, says more, and the next card replaces the one the agent is still reading.
- Add a checkbox ("Got it") on each AI advice card. A new card is generated only after the agent ticks the current card, or after a generous timeout (choose one, make it a company setting, record it as a decision). Until then the current card stays on screen and new customer sentences are kept as context only.
- While a card is unticked, no new card replaces it. Do not lose what the customer said meanwhile: include it in the next card's context.
- Cards must follow the conversation context better: use the last customer turns, the vertical's playbook and the pre-call brief, and do not answer a half-finished sentence.
- Make this a prompt-registry and pipeline change, not hard-coded text or model names (CLAUDE.md hard rules). Only the customer track triggers cards.
- Required evidence: unit tests for the tick/lock behavior, `pnpm replay --all` p50/p95 (p95 at or under 1500 ms), the `pace_wait_ms` exception (D-159) still correct, and a short log or screenshot of the checkbox flow.

## 4. Card language: plain, short, human

Most users are not native English speakers. Change the meta prompts (seed prompts in `seed/`) so cards are: at most 2 short sentences (about 20 words total), plain everyday English, no advanced or business-jargon words, no filler, no "As an AI", no stiff polite phrases, sounding like a helpful colleague whispering. Add a banned-word and banned-phrase check to the prompt tests. Remove the stock line "Good question. Let me confirm that and send it to you today." and every similar canned holding line. Replace the holding line (R2 step 3) with short natural alternatives, for example "I'm not sure. Let me check and tell you." Update R2's wording in `docs/REQUIREMENTS.md` through a new decision (D-xxx), not silently. Add an automated reading-level check (short sentences, common words) over the seed prompts and a sample of generated cards in tests.

## 5. Call page UI

The attached owner screenshot (Call page, desktop) shows these bugs; fix them and look for similar ones on the whole page:
- The "Listening to" dropdown opens over the "Who is this call with?" row and the Practice call / Test audio / Context links; the text overlaps and is unreadable. The menu must open as a proper popover layered above, with a solid background, correct width, no truncated labels ("The call app's sound is the ..." and "One microphone near t..." are cut), and focus handling.
- The row of links (Practice call, Test audio, Context) is misaligned with the rest of the card.
- The empty space under the "Start listening" card and the card spacing feel unbalanced.
Verify by running the desktop app in a separate Electron profile (use `--user-data-dir`; the default profile is the owner's installed app) and take screenshots at 390 px and 1280 px, light and dark, LTR and Arabic RTL. The UI must be flawless: no overlaps, no clipped text, correct hover/focus states, `pnpm a11y` with 0 serious.

## 6. Rename the test company

Rename "Zylker" to "AGN IT Services" everywhere: `seed/verticals/zylker.yaml` (rename the file and fix references), seed scripts, tests, docs, screenshots scripts, and the data on `us3` (company display name only; keep ids; no data deleted). Technical ids may keep `zylker` only if a rename would break stored data; if so, record why. Grep must show no "Zylker" left in user-facing strings. The brand rule R8 (no "Sotto" in user-facing strings) still holds.

## 7. Integrate, CI, build, publish (assigned to agy neon-xhigh)

Give this to the final worker with these steps, and have it report back in `docs/prompts/reports/release.md`:
1. Merge streams A–D into a release branch, resolve conflicts, run `pnpm typecheck`, `pnpm lint`, `pnpm test`, `bash scripts/check-boundaries.sh`, `pnpm a11y`, `pnpm replay --all`. Fix real failures; never skip tests, loosen thresholds or add `@ts-ignore`.
2. Open the PR, wait for CI, fix failures until green, merge to `main`. (If branch protection needs an approver, note it and report it; do not bypass protections.)
3. Bump the version (0.8.2 or 0.9.0, your call), build the Apple-chip macOS DMG and the Windows installer with the same version (R5a, D-097), run `launch.mac.mjs`, deploy to `us3` (`deploy/push.sh`, `deploy/publish-apps.sh`; follow `deploy/README.md`; apply the section 1 and section 6 data updates on `us3`), publish the GitHub Release and the landing downloads, and remove older installers (`deploy/downloads-cleanup.txt`).
4. Install the newest app on this Mac, delete older `.app` copies and installers from build folders (owner's rule: keep only the latest app).
5. Verify the deployed server answers, and the installed app starts.

You (the orchestrator) then check the release report, confirm the GitHub Release and the `us3` downloads page show the new version, and verify with one smoke check. If anything is blocked (SSH, signing, CI), keep every unblocked part moving, write the exact blocker and next command in the tracker, and retry after the wake-up.

## 8. Finish

Update `docs/TRACKER.md` (Now, task board, session log), add the decisions, run `/handoff`. Write the owner's morning summary as at most 5 bullets: what changed, what is left, what the owner must check; plus the version and download link. Add `docs/muse/` notes if the Muse protocol needs them. Never end with uncommitted work.
