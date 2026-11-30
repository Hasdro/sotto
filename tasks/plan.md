# Zero-Nonsense Cards, Owner Control Plane & Company Intelligence — Master Plan

**Specification:** [docs/plans/zero-nonsense-intelligence-plan.md](../docs/plans/zero-nonsense-intelligence-plan.md) (§0–§7)
**Integration Branch:** `phase9/zero-nonsense-intelligence` (branched from `main` @ `373828e`; `main` untouched until owner merge)
**Previous Plan Archived:** [tasks/archive/round1-mac/plan.md](archive/round1-mac/plan.md)

## Orchestration Rules (§1 & §6)
1. **Master Coordinator:** Plans, delegates, verifies, orchestrates specialist reviews, merges child branches sequentially, and checkpoints `tasks/todo.md` + `docs/TRACKER.md`. Does NOT execute multi-file feature implementation directly.
2. **Isolation & File Ownership:** Every child works in its own branch (`phase9/zni-*`) inside an isolated worktree, strictly within its Owned Files. Cross-boundary needs are reported back to Master rather than edited across boundaries.
3. **Contract Lock First:** Wave 0 (Slice 1) merges before Wave 1 fan-out. Wave 1 merges before Wave 2. Wave 2 merges before Wave 3.
4. **Specialist Reviews (`.claude/agents/`):** Fresh-context subagent reviews run BEFORE every merge:
   - Slice 1: `tenancy-guardian`, `code-reviewer`
   - Slice 2 + 7 API (Child A): `tenancy-guardian`, `security-auditor`, `code-reviewer`
   - Slice 4 + 5 PY (Child B): `latency-guardian`, `code-reviewer`
   - Slice 3/4/5/7 TS Engine (Child C): `latency-guardian`, `test-engineer`, `code-reviewer`
   - Slice 3/6/7 UI (Child D): `web-performance-auditor`, `code-reviewer` (+ `pnpm a11y` & `check_bundle_size.py`)
   - Slice 8 (Child E): `latency-guardian`, `test-engineer` (+ pause for owner permission before live paid spend on `pnpm replay:live`)
5. **Repo Invariants:**
   - R1 (`p95 <= 1500 ms`), R4 (customer track triggers normal cards; `agent_policy_watch` strictly scoped to `WARNING:` via `D-139`).
   - Provider SDKs only in `adapters/`; zero model IDs or `\bYou are\b` prose in app/worker code; `packages/ui` tokens only; `pnpm gen` zero drift; zero suppressions/skips without `T-NNN`.
   - Environment note (`doctor.sh` 2026-11-30): Docker is not running locally, so Supabase migrations + pgTAP RLS assertions must be authored in full and `supabase test db` recorded `blocked: local-only` until Docker runs.

## Wave & Stream Map

| Wave | Stream / Branch | Slices | Owned Files |
|---|---|---|---|
| **Wave 0** | Child 0 (`phase9/zni-wave0-slice1`) | Slice 1: ADRs `D-138`–`D-141`, shared card/context contracts, `pnpm gen`, SQLite + Supabase schemas, `migrate_legacy_context()`, `bundle.py`/`company.py`/`needed_keys()`, `packages/engine/src/types.ts` | `docs/DECISIONS.md`, `packages/shared/src/*`, `packages/shared/schema/*`, `apps/agent-worker/sotto_worker/cloud/store.py`, `company.py`, `cloud/bundle.py`, `cloud/app.py` (`needed_keys`/DNA), `packages/engine/src/types.ts`, `supabase/migrations/`, `supabase/tests/`, Wave 0 tests |
| **Wave 1A** | Child A (`phase9/zni-wave1-backend`) | Slice 2 + Slice 7 API: Owner control plane, BYO decoupling, `providers.yaml` stages, Prompt Studio live/preview/addendum, `cloud/intelligence/*`, `features.json` | `apps/agent-worker/sotto_worker/cloud/owner/*`, `cloud/intelligence/*`, `cloud/coaching/*`, `seed/models/providers.yaml`, `cloud/features.json`, `apps/agent-worker/tests/cloud/*`, `scripts/owner-platform-stubs.mjs`, `supabase/migrations/` (if needed for intelligence) |
| **Wave 1B** | Child B (`phase9/zni-wave1-prompts-py`) | Slice 4 + Slice 5 PY: Zero hidden appends, `suggest.md` `---turn---` split, `call_state.md` v2, `policy_watch.md`, `context_merge.md`, `intelligence_extract.md`, `review.md`/`followup.md`, Python pipeline/VAD/EchoGate/Playbook/PolicyWatch/Quota/LLM cache telemetry | `seed/prompts/*`, `apps/agent-worker/sotto_worker/pipeline/*`, `playbook/*`, `prompts/*`, `server/audio.py`, `adapters/llm/*`, `router/*`, `apps/agent-worker/tests/pipeline/*`, `apps/agent-worker/tests/test_*.py` (non-cloud) |
| **Wave 1C** | Child C (`phase9/zni-wave1-ts-engine`) | Slice 3 engine + Slice 4/5/7 TS Engine: `context.ts`, `call_state.ts`, `echo_gate.ts`, `turns.ts`, `playbook.ts`, `spoken.ts`, `policy_watch.ts`, `quota.ts`, `session.ts`, `call.ts`, `review.ts`, `router.ts`, `adapters/llm.ts` + vitest tests | `packages/engine/src/*` and `packages/engine` test/config files |
| **Wave 2** | Child D (`phase9/zni-wave2-ui`) | Slice 3 UI + Slice 6 + Slice 7 UI: `cardFormat.ts`, `SuggestionCard.tsx`, `Knowledge.tsx`, `attached.ts`, `reducer.ts`, `CardStack.tsx`, `call.tsx`, `mini.tsx`, `history/*`, `learning/*`, `coaching/*`, `intelligence/*`, `app/intelligence.tsx`, shell/nav/i18n | `packages/shared/src/cardFormat.ts`, `packages/shared/src/index.ts`, `packages/ui/src/components/SuggestionCard.tsx`, `apps/app/*` (excluding `packages/engine`) |
| **Wave 3** | Child E (`phase9/zni-wave3-bakeoff`) | Slice 8: Golden scenarios `04–08`, replay harness upgrades, **owner confirmation before `pnpm replay:live`**, lock `seed/models/default.yaml` & tuned prompts | `seed/demo/calls/*`, `apps/agent-worker/replay/*`, `seed/models/default.yaml`, tuned `seed/prompts/*`, `apps/agent-worker/tests/test_replay.py`, `test_live_replay.py` |
