# Child prompt — Call pace bar + Regenerate card (M-006, D-159)

Branch `phase9/call-pace`, own git worktree from `main`. Read `CLAUDE.md`, `docs/TRACKER.md` (Now), D-159 in `docs/DECISIONS.md`, R1 in `docs/REQUIREMENTS.md`, `CONSTRAINTS.md` first.

## Goal
During a call the agent adjusts a **pace bar** to the customer's speaking style (fast talker ↔ lots of pauses), and can **regenerate** the current card.

## Today
End of turn uses `engine_config.timing` (`complete_silence_ms` 350, `mid_thought_silence_ms` 650, `flush_after_ms` 1500) via `vadThresholdsFromEngineConfig` in `packages/engine/src/spoken.ts`; defaults also in `apps/agent-worker/sotto_worker/company.py` and `server/audio.py`. Cards render in `apps/app/features/call/components/CardStack.tsx`.

## Build (tests first, one slice per commit)
1. **Pace table as config** — `engine_config.pace` in the seed/company defaults: 5 steps, step 3 = today's timings exactly (default). Each step = multipliers for the three timings + `min_card_ms` (how long a card stays before a newer one replaces it). Starting values, tune with replay: multipliers 0.8 / 1 / 1.6 / 2.4 / 3.4; `min_card_ms` 0 / 2000 / 4000 / 6000 / 9000. Validate and clamp (never below `FRAME_MS`, max 3000 ms silence).
2. **Engine** — `setPace(step)` on the live session updates VAD thresholds for the next turn (no restart). Log per card `pace_step` and `pace_wait_ms` (chosen wait minus step-3 wait). R1 clock (D-159): total latency starts after the chosen pause window; `pace_wait_ms` is recorded separately. Card dwell: a newer card waits until `min_card_ms` passes, only the newest waiting card is shown; the holding line (R2) still appears at 1500 ms from the clock start.
3. **Regenerate** — `regenerate(cardId)` re-runs the suggest stage for the same customer turn with the current card added to `recent_cards` as already shown (no prompt text in code; if the prompt needs a note, bump `seed/prompts/suggest.md` and coordinate with `phase9/verticals`, which owns v8 — use v9 after rebasing). Agent track never triggers (R4). Regenerated cards: logged with `regenerated: true`, excluded from the p95 (D-159), go through quota gating, single-flight (button disabled while running), and count as an implicit "not useful" signal only if R11 already has such a hook — don't invent one.
4. **App** — pace bar in the live call (compact, in the call header or listen bar; keyboard + screen-reader accessible slider, 5 labelled steps, remembers the user's last step), Regenerate icon button on the current AI card (not on playbook answers or the holding line). R8 density: the live view still shows only card, call status and one collapsed rail toggle — the bar must fit inside existing chrome. `packages/ui` tokens only; light + dark, 390 + 1280 px, Arabic RTL; EN + AR strings. Desktop mini window (`app/mini.tsx`) gets the Regenerate button too if it shows cards.
5. Feature flag `call_pace` in `features.json` (R7).

## Allowed shared files (master's OK)
`packages/engine/src/session.ts`, `apps/app/features/call/local.ts`, `apps/app/features/call/strings.ts` are also touched by `phase9/verticals`. Keep your edits in new, separate blocks. Merge order: `phase9/verticals` first — rebase on `main` after it merges, then open your PR.

## Acceptance + evidence
- `pnpm typecheck && pnpm lint && pnpm test` and worker pytest green; `pnpm a11y` 0 serious.
- `pnpm replay --all` at step 3 (must match today: p95 ≤ 1500 ms) and at steps 1 and 5; report p50/p95 and `pace_wait_ms` per step. Run the `latency-guardian` reviewer.
- Tests: step change applies to the next turn; dwell queue shows only newest; holding line still at 1500 ms; regenerate returns a different card for the same turn, is single-flight, excluded from p95; agent speech never triggers.
- Screenshots (light/dark, 390/1280, RTL) in `docs/evidence/phase9/call-pace/`.

## Handoff
Update only your task line and a session-log entry in `docs/TRACKER.md`, push the branch, open a PR to `main`, delete this file in the PR.
