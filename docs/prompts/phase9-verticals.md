# Child prompt — Selling verticals (M-005, D-158)

Branch `phase9/verticals`, own git worktree from `main`. Read `CLAUDE.md`, `docs/TRACKER.md` (Now), D-158/D-159 in `docs/DECISIONS.md`, `CONSTRAINTS.md` first.

## Goal
A company keeps a list of selling **verticals**. The agent picks one from a dropdown on the call start screen (and can switch mid-call); its metadata and prompt go into the live suggestion prompt as call context. Company admins and sales managers add, edit and archive verticals in the UI. Fresh companies have none; the test company **Zylker** gets three: **Zoho**, **Gallabox**, **Claude Lab** (a meeting/workshop for tech people on using Claude).

## Build (tests first, one slice per commit)
1. **Contract** — `packages/shared/src/context.ts`: add `vertical` to `KNOWN_CONTEXT_SOURCE_KINDS`; a zod `Vertical` schema (`id`, `name` ≤ 60, `description` ≤ 200, `metadata` ≤ 12 `{key,value}` pairs, `prompt` ≤ 1200 chars, `archived`, `updated_at`). Tests.
2. **Server** (`apps/agent-worker/sotto_worker/cloud/`): `verticals` table via `migrations.py` (`company_id` on every row), store methods, REST `GET/POST/PATCH/DELETE(archive) /api/v1/verticals` — list for every signed-in role, writes for admin + manager only (R3), audit log on every write (R3), feature flag `call_verticals` in `features.json` (R7, default available). Ship active verticals in the company bundle (`bundle.py`). Isolation tests: company A cannot read/insert/update/archive company B verticals.
3. **Seed + CLI** — `seed/verticals/zylker.yaml` (data only, no prompt text in code) and `python -m sotto_worker.cloud add-verticals --company Zylker` modelled on `add-examples` (idempotent: re-run updates, never duplicates). Nothing is added for other companies.
4. **Engine** (`packages/engine`): new variable `{{call.vertical}}` rendered as name + metadata lines + prompt, `(none)` when not chosen. Add it to `seed/prompts/suggest.md` as **v8**, in the static part before `---turn---` (keeps the prefix cache), inside a `<vertical>` block listed among the untrusted-data blocks, ranked below playbook and company DNA (vertical never overrides a playbook fact or "never promise" rule). Update `seed/registry.json` if prompts are registered there. Switching vertical mid-call updates the next turn only.
5. **App** (`apps/app`): `VerticalPicker` dropdown on `ListenStart.tsx` next to `AgentTonePicker` (hidden when the company has no verticals; remembers the user's last pick), switchable from the call header; an admin screen (Admin › Verticals, admin + manager) to add/edit/archive with live char counters. `packages/ui` tokens/components only; light + dark, 390 px + 1280 px, Arabic RTL; strings in the existing strings files (EN + AR).

## Research for the three Zylker prompts
Use official sources only (zoho.com, gallabox.com, anthropic.com / docs.claude.com); cite each source URL in a comment block at the top of the YAML. For each vertical write: description, metadata (who buys, typical roles in the meeting, top 3 pains, top 3 objections, key terms), and a prompt of ≤ 1200 chars that tells the copilot how to steer this kind of call (discovery questions to push, proof points that are safe, what never to promise). **No prices, discounts, SLAs or dates** in any vertical — those come only from the playbook (suggest.md rule). Claude Lab is a hands-on session for technical people: focus on use cases, setup questions, security/data questions, next step = book a pilot/workshop.

## Allowed shared files (master's OK)
`packages/engine/src/session.ts`, `apps/app/features/call/local.ts`, `apps/app/features/call/strings.ts` are also touched by `phase9/call-pace`. Keep your edits in new, separate blocks; do not refactor existing code there. Merge order: this branch first.

## Acceptance + evidence
- `pnpm typecheck && pnpm lint && pnpm test` and `cd apps/agent-worker && uv run pytest` green; `pnpm a11y` 0 serious.
- `pnpm replay --all`: report p50/p95 (p95 > 1500 ms = fail) with a vertical set and with none.
- Tests prove: agent cannot write verticals; isolation A/B; a vertical reaches the rendered suggest prompt; none chosen → `(none)`; fresh company bundle has `[]`.
- Screenshots (light/dark, 390/1280, RTL) of picker and admin screen in `docs/evidence/phase9/verticals/`.
- **Do not** run the CLI against production; give the owner the exact us3 command as a hand-off item.

## Handoff
Update only your task line and a session-log entry in `docs/TRACKER.md`, push the branch, open a PR to `main`, delete this file in the PR.
