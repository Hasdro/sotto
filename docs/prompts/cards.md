# Stream `cards`: calmer cards with "Got it", in plain short language

You are one worker in an overnight round (D-160). The owner is asleep: ask no questions, decide, record decisions, keep going. The orchestrator reads only your report. This stream changes the live path, so the replay gate applies.

## Where you work
- Worktree `/Users/hasan/Documents/GitHub/sotto-wt/cards`, branch `phase9/cards` (based on `origin/main`). Work only here. Push to `origin phase9/cards`. Do not open a PR and do not merge.
- Setup: `pnpm install && (cd apps/agent-worker && uv sync)`.
- Read first: `CLAUDE.md` (Hard rules: only the customer track triggers cards; run the replay after any live-path change; no model names or prompt text in code; prompts are versioned seed records), `CONSTRAINTS.md`, R1, R2, R4, R6, R7 and R11 in `docs/REQUIREMENTS.md`, D-022, D-025, D-158 and D-159 in `docs/DECISIONS.md`, and `docs/ARCHITECTURE.md`.
- Two other workers run at the same time on this Mac in other worktrees. Use only ports 8830–8839. Never kill a process you did not start. Never touch `/Applications/AGN Sales Shield.app`. If you run Electron, pass `--user-data-dir=/Users/hasan/Documents/GitHub/sotto-wt/_profiles/cards`.

## Use your swarm
Split the stream into independent sub-tasks (suggested: 1. hold/release logic in the engine and card reducer, with tests, 2. the "Got it" UI and the company setting, 3. the prompt rewrite, the holding lines and the language checks, 4. replay and evidence), run sub-agents in parallel, then integrate and check their work yourself.

## Task 1: cards stay until the agent is done
Problem: cards arrive and vanish too fast. The customer pauses, says more, and the next card replaces the one the agent is still reading.
The orchestrator already decided the following; record it as D-165:
- Every suggestion card produced from the customer's speech (playbook answer, AI answer, holding line) shows a "Got it" checkbox (Arabic: "فهمت"). R11 rating controls stay as they are.
- New company setting `card_release`, with two values. `got_it` (the default): the next card is generated only after the agent ticks the current card. `timeout`: the card is released automatically after `card_release_seconds` (default 30, allowed 10–120). The setting is stored with the other company settings on the management server, sent to the client, and audit-logged like other admin changes; the R7 flag rules apply if the settings there are flags. The company admin edits it in the app: build the control as a self-contained component in `apps/app/features/cards/` and mount it with one line in `apps/app/app/admin/settings.tsx` (another worker is restructuring that page).
- While a card is held, no new card replaces it. Customer turns that end in the meantime are kept as context only, and all of them go into the next card's context: nothing the customer said is lost. The held card shows a quiet hint once the customer has said more, for example "Customer said more. Tick Got it for a new card."
- On release (tick or timeout): if customer turns are waiting, the next card is generated at once from them. Its R1 clock starts at the release, and the wait is logged per card as `hold_wait_ms`, like `pace_wait_ms` (D-159); the card counts in the p95, measured from the release. If nothing is waiting, the next customer end-of-turn triggers a card as it does today. Regenerate ("Another card", D-159) still works and stays out of the p95. Fit all of this with the pace bar's minimum card dwell (D-159) and write down how the two combine.
- Cards follow the conversation better: the prompt gets the customer turns since the last card, the last 60 s of transcript, the call's vertical and its playbook match, and the pre-call brief. A card never answers a half-finished sentence (a turn ending in "and", "so", "because", "if you could…"): it waits for the real end of turn. Add tests with such sentences.
- Only the customer track triggers cards; the agent track is context at most (R4). Make this a prompt-registry and pipeline change: no hard-coded prompt text and no model names in code.
- Add `hold_wait_ms` to R1's exception list in `docs/REQUIREMENTS.md` through D-165, never silently.

## Task 2: plain, short, human card language
Most users are not native English speakers.
- Write new versions of the seed meta prompts in `seed/prompts/` (for example `suggest.md` v10, plus any other prompt that produces card text) so that cards are at most 2 short sentences (about 20 words in total), in plain everyday English, with no business jargon or advanced words, no filler, no "As an AI" and no stiff polite phrases ("I hope this helps", "Certainly", "Great question", "Kindly", "I appreciate…"). A card should sound like a helpful colleague whispering. The same rules apply to Arabic output.
- Remove the stock line "Good question. Let me confirm that and send it to you today." and every similar canned holding line from the seeds, code strings, tests and current docs; history in the DECISIONS and TRACKER logs stays. Replace the R2 step 3 holding line with a few short natural variants (EN + AR), for example "I'm not sure. Let me check and tell you.", stored as seed data and rotated. Update R2's wording in `docs/REQUIREMENTS.md` through D-166.
- Add a banned-word and banned-phrase list as seed data, and a check against it in the prompt tests. Add an automated reading-level check (short sentences, common words; no new major dependency) over the card examples in the seed prompts, the holding lines and a sample of generated cards (replay outputs or fixtures). Record the thresholds in D-166.

## Evidence required
- Unit tests for hold and release: `got_it` and `timeout` modes, queued turns kept, immediate generation on release, Regenerate, the pace-dwell interplay, the half-finished-sentence guard, and customer-only triggering.
- `pnpm replay --all` p50/p95 before and after your change. The p95 must be ≤ 1500 ms: a higher p95 is a failure to fix, not a note. The replay must simulate the agent ticking "Got it" right after each card shows, so the card count stays comparable; report card counts before and after. Add a replay case where the agent waits 10 s before ticking.
- The `pace_wait_ms` exception (D-159) still holds: existing tests pass, plus one new test that combines pace and hold.
- A short log or screenshot of the checkbox flow (web, or desktop with your `--user-data-dir`) in `docs/evidence/phase9/agn-round/cards/`.

## Owned files
`packages/engine/**`; `apps/app/features/cards/**` (put your new UI strings in a new `apps/app/features/cards/strings.ts`, EN + AR); `apps/app/features/call/{useCallSession,session,paceText}.ts`, `apps/app/features/call/CallSessionProvider.tsx` and their tests; `apps/app/features/call/components/{CardStack,PaceBar,TranscriptPane}.tsx` and `live-cards-v2.test.tsx`; `packages/ui/src/components/SuggestionCard.tsx` and its test (build the checkbox from existing primitives and add no new exports to `packages/ui`: another worker owns the rest of it); `seed/prompts/**`, `seed/cards/**`, `seed/models/**` only if needed; the company-settings code on the management server (`apps/agent-worker/sotto_worker/cloud/**` except `owner/**` and `verticals/**`); `apps/agent-worker/replay/**`; the tests for these under `apps/agent-worker/tests/`; `docs/REQUIREMENTS.md` (R1 and R2 only); one mount line in `apps/app/app/admin/settings.tsx`. If a schema migration is needed, add it as a new numbered migration and flag it in the report as a merge hotspot.
Not yours: `seed/verticals/**`, `apps/agent-worker/sotto_worker/cloud/owner/**`, `apps/agent-worker/sotto_worker/cloud/verticals/**`, `apps/agent-worker/sotto_worker/cloud/__main__.py`, all of `packages/ui` except SuggestionCard, and the call-start components (ListenBar, ListenStart, IdleWorkspace, PracticeStart, AudioCheck, ScenarioPicker, CallHeader). Leave "Zylker" strings alone.

## Rules
- Never read, print or commit `.env*` files. Never paste secrets. No access to us3 or any production system. No new paid accounts, and no paid live-model runs (`pnpm replay:live` costs money: skip it). Do not delete data.
- Tests first. Never skip or delete tests, never add `@ts-ignore` or `# type: ignore`, never loosen a threshold.
- Before your last push, run `pnpm typecheck`, `pnpm lint`, `pnpm test`, `cd apps/agent-worker && uv run pytest`, `bash scripts/check-boundaries.sh` and `pnpm replay --all`. A Node 26 V8 "SIGSEGV" crash in jest is a known flake: rerun it once.
- Review your own diff against R1 (latency, holding line by 1500 ms) and R4 (customer-only triggers) before you finish.
- Decisions: append D-165 (card hold and release) and D-166 (plain language, holding lines, checks) at the end of `docs/DECISIONS.md`, in the same format as D-159; D-167 is spare if you need one. Do not edit `docs/TRACKER.md`.

## Finish
Commit small conventional commits (`feat(engine): …`, `feat(cards): …`, `feat(prompts): …`, `test: …`), push, and write a 10-line report to `docs/prompts/reports/cards.md`. Commit and push the report last. Its 10 lines:
1 Status (done / partial / blocked) · 2 Branch @ head sha · 3 What changed · 4 Test summary lines (typecheck, lint, pnpm test, pytest, boundaries) · 5 Replay p50/p95 before → after, with card counts · 6 Decisions written · 7 Evidence paths · 8 Not verified · 9 Files touched outside the owned list (should be none) and merge hotspots · 10 Next action / blockers.
