# Decisions

One entry per decision. Never edit an old entry; supersede it with a new one.

Format: `D-NNN — Title` · date · status · decision · why · rejected options.

---

## D-001 — Product name: Sotto
2026-10-13 · accepted
- **Decision:** The product is called Sotto (from *sotto voce*, "in a low voice").
- **Why:** Short, works in English and Arabic markets, describes the product (a private
  whisper to the agent), no conflicting sales product found in a first search.
- **Open:** Trademark and domain check before public launch.

## D-002 — The app is the phone
2026-10-13 · accepted
- **Decision:** Calls go through the app (WebRTC media server + SIP trunk), not the phone's own dialer.
- **Why:** iOS and Android do not let apps read normal call audio. Running the call
  through our media server gives a separate customer track on every platform (R4, R5).
- **Rejected:** Recording the phone's dialer calls (blocked), single-mic diarization only (unreliable).

## D-003 — Prompts and models are data, not code
2026-10-13 · accepted
- **Decision:** All prompts come from a versioned prompt registry; all model calls go
  through a model router with provider adapters, including OpenAI-compatible endpoints
  (Ollama, vLLM, LM Studio, Groq, OpenRouter).
- **Why:** R6 — per-company customization, open-source and local models, safe rollback.

## D-004 — Engineering workflow: addyosmani/agent-skills
2026-10-13 · accepted
- **Decision:** Use the agent-skills plugin (spec → plan → build → test → review → ship)
  as the single workflow framework, plus Anthropic's frontend-design plugin for visual design.
- **Why:** Covers spec, TDD, ADRs, security, observability and shipping with verification
  gates; MIT; widely used. One framework only, to keep context small and behaviour consistent.
- **Rejected:** Stacking Superpowers / Spec Kit / BMAD on top (overlapping instructions).

## D-005 — Client framework (OPEN → resolved by D-010)
- **Options:** Expo (React Native, TypeScript; recommended) vs Flutter (Dart).
- **Decide in:** Phase 1, before any app code.

## D-006 — Skills are vendored into the repo, not installed as plugins
2026-10-13 · accepted · refines D-004
- **Decision:** These are copied into the repo:
  - agent-skills v0.6.12 (`1be8e34`): skills, references, agents and commands;
  - the official `frontend-design` skill.

  They live under `.claude/`. Two commands are renamed to avoid clashing with built-ins: `/plan` → `/breakdown`, `/review` → `/quality-review`.

  Plugins stay enabled only for:
  - tools that are not instructions: `context7`, `playwright`, `typescript-lsp`, `pyright-lsp`;
  - `security-guidance`, which is a hook.
- **Why:**
  - The same skills load in cloud sessions (claude.ai/code) and locally, with no install step.
  - The version is pinned and reviewable in git.
- **Rejected:** Installing the agent-skills plugin from its marketplace. Cloud availability is uncertain, the version can drift, and having both plugin and vendored copies would load every skill twice.
- **Update procedure:** `.claude/skills/README.md`.

## D-007 — The tracker is the project's memory
2026-10-13 · accepted
- **Decision:**
  - `docs/TRACKER.md` is the single status file: Now, phase board, task board with IDs from `docs/phases/`, waiting on owner, and an append-only session log.
  - Every session starts with `/next-task` and ends with `/handoff`.
  - A SessionStart hook prints the tracker's Now section.
- **Why:** Work moves between cloud sessions and the local Mac. Conversation memory does not carry over; the repo does.
- **Rejected:**
  - Status only in PR descriptions, which are not visible offline or to a fresh agent.
  - `tasks/todo.md` as the master list. It is per-task and is overwritten by `/breakdown`.

## D-008 — Branch per phase; the owner merges
2026-10-13 · accepted
- **Decision:**
  - Each phase gets its own branch, `phase-N-<slug>`. A cloud-generated `claude/…` branch is acceptable if it is recorded in the tracker.
  - A draft PR is opened early. The owner merges to `main`.
  - A new session continues an unmerged phase branch instead of starting a second one.
- **Why:** Cloud and local sessions alternate. One branch per phase avoids diverging trackers. It also gives the owner one review point per phase.

## D-009 — Build on working assumptions while the Phase 0 interview is deferred
2026-10-18 · accepted (owner instruction: "skip the questions for now … go ahead with your own recommendation")
- **Decision:**
  - P0.1 (interview) and P0.3 (real playbook content) wait for the owner. `docs/BRIEF.md` holds working assumptions marked `ASSUMED:`; the items that must not be hard-wired are marked `OPEN:`.
  - The Phase 0 exit gate is waived for starting Phase 1. Phase 1 needs only the BRIEF numbers, used for the cost estimate.
  - Where a task needs an owner choice, Claude takes its own recommendation, records it as a decision, and lists it under *Waiting on owner* for confirmation.
  - This session's cloud branch, `claude/friendly-gates-fbhqdv`, carries both the Phase 0 drafts and Phase 1 (refines D-008). The owner reviews them as one PR.
- **Why:** The owner wants progress without blocking on the interview. Phase 1 (skeleton, CI, boundaries) does not depend on business facts. Every assumption sits behind a setting, the model router or the prompt registry (D-003), so the answers can change it later without a rewrite.
- **Risk:** If a wrong assumption reaches code, rework follows. To limit that, assumptions only reach `seed/` data and settings, never logic.
- **Rejected:** Waiting for the interview, which stalls all work. Inventing playbook content, which would tune the engine on guesses (see the phase-0 pitfalls).

## D-010 — Client framework: Expo (resolves D-005)
2026-10-18 · accepted under D-009 (Claude's recommendation; the owner may override before Phase 3)
- **Decision:** `apps/app` is an Expo app (React Native + TypeScript, expo-router) for iOS, Android and web. Desktop starts as the installable web build, with Tauri later.
- **Comparison for this project:**

| Criterion | Expo (React Native + TS) | Flutter (Dart) |
|---|---|---|
| LiveKit SDK | `@livekit/react-native` with the official Expo config plugin (`@livekit/react-native-expo-plugin`). Needs a dev build, not Expo Go. Web uses `livekit-client` directly. | `livekit_client` covers Android, iOS, web, macOS, Windows and Linux in one package. |
| CallKit / ConnectionService | `react-native-callkeep` (community library) plus the LiveKit audio session APIs | Community packages (`flutter_callkit_incoming`); no official LiveKit guidance |
| Web and desktop | react-native-web gives a real DOM, a PWA and a Tauri shell later. It shares the TS card protocol and Supabase client with the web admin. | Web renders to canvas, which is weaker for admin tables, text selection and accessibility. Desktop builds are native. |
| Claude's strength | TypeScript and React are the strongest. Design tools (frontend-design, Playwright screenshots) target the DOM. | Good, but less training data and no DOM screenshots for the design loop |
| Hiring | The React/TS pool is the largest. | Smaller |
| RTL | `I18nManager` on native and `dir` on web. Both are mature, with a reload needed when switching direction. | Built-in `Directionality`, excellent |
| Shared code with the worker | The card protocol is one zod schema, with JSON Schema generated for Python. | It would need a separate Dart codegen. |

- **Why:** Expo wins on web/admin quality, shared TypeScript types, Claude's productivity and hiring. Flutter's advantage, native desktop, is not needed before Phase 8.
- **Sources (checked 2026-10-18):**
  - npm: `expo@58.0.14`, `@livekit/react-native@3.1.0`, `@livekit/react-native-expo-plugin@1.1.0`;
  - https://github.com/livekit/client-sdk-react-native-expo-plugin (install steps, iOS and Android options);
  - https://github.com/livekit/client-sdk-flutter (platforms).
- **Rejected:** Flutter, for the reasons above.

## D-011 — TypeScript lint and format: Biome
2026-10-18 · accepted under D-009 (settles the open choice in ENGINEERING §2)
- **Decision:** Biome (`@biomejs/biome`) is the single TypeScript linter and formatter, configured in the root `biome.json`. The worker uses ruff.
- **Why:**
  - One fast tool keeps the PostToolUse format hook and the Stop hook under the 20 s budget (P1.4).
  - It needs one config instead of the ESLint + Prettier plugin stack.
- **Trade-off:** Biome does not run every ESLint plugin, so Expo's own ESLint config is not used. Biome's React hooks rules are on.
- **Rejected:** ESLint + Prettier, which is slower and needs two configs.

## D-012 — The worker uses a per-call JWT, not the service role
2026-10-18 · accepted under D-009 · supersedes the "service role … in worker" clause of ENGINEERING §10
- **Decision:**
  - The `livekit-token` edge function mints a per-call worker JWT: role `worker`, claims `company_id` and `call_id`, TTL = maximum call length. It passes the token in the dispatch.
  - The worker uses only this token for Supabase, so RLS policies apply to every worker query.
  - The pgTAP isolation matrix includes the `worker` role (P5.2).
- **Why:** With the service role, the worker bypasses RLS. Then a missing `company_id` filter (for example in a playbook lookup) would leak another company's data, and the isolation tests would never catch it (R3). The architecture review found this, ARCHITECTURE §2–§3.
- **Rejected:**
  - Service role plus careful filters, which is untestable by RLS tests.
  - `SECURITY DEFINER` functions for every worker read, which means more surface to test and keep in sync.

## D-013 — Autonomous overnight run; a local demo before live calls
2026-10-18 · accepted (owner: "keep running without waiting for my response to approve the phases … when you need my decision go ahead with your recommendation")
- **Decision:**
  - Phase gates that need owner approval are passed provisionally. The owner reviews everything together on return.
  - All work stays on the cloud branch `claude/friendly-gates-fbhqdv` (PR #1), because this session may push only there.
  - The first testable deliverable is a **local demo** that runs on the Mac with `pnpm demo`:
    - the real worker pipeline (Phase 2) serves a dev-only WebSocket bridge on localhost;
    - the Expo web app (Phase 3 in-call screen) connects to it;
    - the customer side is typed or scripted, which stands in for STT and telephony.
  - With `ANTHROPIC_API_KEY` set in `.env`, suggestions come from the real model; without it, from fakes.
  - Live phone calls (Phase 4) wait for accounts: LiveKit Cloud, a SIP trunk, Apple and Google developer accounts. The rule "ask before creating accounts or spending money" still holds.
- **Why:** The owner wants something to try on the Mac after a few hours. Real calls need accounts that only the owner can create. The demo exercises everything except telephony, with the same card protocol and pipeline.
- **Guard rails:**
  - The bridge binds to 127.0.0.1 only. It is dev-only and never part of a production build.
  - Its message schema lives in `packages/shared` like the card protocol.
  - Demo company content is fictional and lives in `seed/demo/`, never in `playbook/` (no invented content for the owner's real playbook).

## D-014 — Visual direction "Prompter's box" (P3.1)
2026-10-18 · accepted under D-013 (Claude's choice; the owner reviews the screenshots in `docs/evidence/p3/` and `docs/evidence/demo/`)
- **Decision:**
  - Quiet, cool surfaces with an ink-teal brand colour. The suggestion card is loud: one hue per card type, plus an 8 px voice bar on the side where reading starts.
  - No shadows or gradients, and nothing moves on the read path.
  - Typeface: Readex Pro (Latin + Arabic, 3 weights). Hero sentence 28 px on phones, 36 px from 900 px wide.
  - One breakpoint at 900 px: bottom tabs and a thumb-reach composer below it; sidebar and transcript pane above it.
  - Arabic uses Western digits.
  - Details and the rejected second direction are in `docs/DESIGN.md`.
- **Why:** The card must be readable in one glance mid-conversation (ENGINEERING §11, RESEARCH §6). A calm shell keeps attention on the card.
- **New dependencies:** `@expo-google-fonts/readex-pro`, `expo-font` (DESIGN.md explains why).

## D-015 — Edge-function logic is pure and unit-tested (P4.2)
2026-10-18 · accepted under D-013
- **Decision:**
  - `supabase/functions` is a pnpm workspace package (`@sotto/functions`). Each function's decisions live in a pure module (for example `livekit-token/policy.ts`) with vitest tests.
  - The Deno entry point only loads rows (caller JWT, so RLS applies), calls the policy, and talks to providers through `_shared/adapters/`.
- **Why:** Cloud sessions have no Deno or Supabase runtime. Pure policies keep the security decisions tested in CI: membership, plan or trial, device revocation, destination allowlist, rate limit and least-privilege grants.

## D-016 — No Claude models; free OpenAI-compatible providers by default, keys bound to their host
2026-10-19 · accepted (owner: "I won't use Claude model so keep the llm vendor open … I'll start using free AI providers")
- **Decision:**
  - `seed/models/default.yaml` routes every LLM stage to free OpenAI-compatible providers. Groq (open gpt-oss models) is the primary for `trigger`, `suggest` and `summary`; Google Gemini, through its OpenAI endpoint, is the R2 backup and the judge. Nothing needs an Anthropic key. The Anthropic and OpenAI adapters stay, so any company can still choose them (R6).
  - A route names its platform key with `api_key_env`. `adapters/factory.py` sends each platform key only to its provider's host over https (`COMPATIBLE_KEY_HOSTS`). Rows from the database can't set `api_key_env`, and a route without one gets no secret.
  - This closes older gaps found in a security review. `OPENAI_COMPATIBLE_API_KEY` used to go to any `openai_compatible` base URL, including one a company admin chose; it is no longer read. A company row with provider `openai` and its own base URL used to receive `OPENAI_API_KEY`.
  - The `openai` and `anthropic` adapters now refuse any base URL other than their official host. Company rows (`model_routes`) may not use them until per-company secrets exist (Phase 6), because those adapters run on the platform's key.
  - The router caches adapters and circuits per key name too, so a keyless company copy of a platform route can never share its adapter.
- **Why:**
  - The owner doesn't use Claude and wants to start free.
  - Groq has the fastest free first token, which matters most for R1. Gemini is a different company, so one outage can't take out both (R2).
- **Risks:**
  - Free tiers have rate limits (about 30 requests a minute on Groq) and may train on inputs (the Gemini free tier). They are for development and test calls only. Before real customer calls, switch to paid no-training tiers; that is a settings change.
  - Model IDs change. P2.3 checks them on the golden set, and a renamed model shows up as holding lines, never as a crash.
- **Rejected:**
  - OpenRouter free models as the primary: a 50-requests-a-day cap.
  - Cerebras: its permanent free tier ended in mid-2026.
  - A local model as the primary: laptop latency misses R1 (P2.9 measures it).


## D-017 — Owner approves the decisions made on his behalf
2026-10-19 · accepted (owner, on the decisions page: https://claude.ai/artifact/7KfhEygJMdxMi5gPRdmWV6, db `answers/owner` v23; copied in `docs/OWNER-ANSWERS.md`)
- **Decision:**
  - D-009, D-010, D-011, D-012, D-013, D-014 and D-015 are **owner-approved**. They were accepted provisionally under D-009 or D-013; they are now final.
  - `docs/ARCHITECTURE.md` is **owner-approved** as the Phase 1 architecture (closes P1.2).
  - D-016 is confirmed as the owner's own choice: Groq is the primary LLM and Google Gemini Flash is the backup (R2). Both are free tiers.
- **Applies with these owner answers** (details in `docs/BRIEF.md`):
  - Keys are handed over in `.env` on the Mac only, never as cloud-environment secrets. Live-provider tests (P2.3 and later) therefore run in local sessions; cloud sessions stay on fake models.
  - The budget while building is $0: free tiers only. The test phone line still needs an explicit ask.
- **Why:** The owner submitted the page on 2026-10-19 with every recommendation kept on these items.
- **Old entries are not edited** (the rule above). Read this entry with D-009 to D-016.

## D-018 — English only for calls and cards; the UI keeps Arabic RTL
2026-10-19 · accepted (owner: languages "Mostly English", note *"Consider it only English"*; card language "Always English")
- **Decision:**
  - Customer speech is **English**. STT is chosen and benchmarked for English only. There is no Gulf Arabic or mid-sentence code-switching requirement.
  - Cards are **always English**. The platform default for `card_language` becomes `en` (it was `auto`, which meant "the customer's language"). The setting stays per company, so a company can still choose otherwise later without a code change.
  - The holding line and the "not in playbook" label keep their Arabic text in seed data, but they are not used while cards are English.
  - **The UI keeps Arabic RTL.** R5 requires right-to-left support. The owner's answer is about call and card language, not the interface, and changing a requirement needs the owner. R5 stays as written until the owner explicitly changes it.
  - The demo company (`seed/demo/`, fictional) keeps its Arabic scenario as an RTL showcase; it is not product data.
- **Effects:**
  - BRIEF: languages, card language and the numbers table (language split) are updated.
  - P2.3: the STT pick-list targets English real-time streaming.
  - The playbook lookup's Arabic normalisation stays; it costs nothing and supports a future Arabic company.
- **Rejected:**
  - Removing Arabic from the UI now: that is an R5 change the owner did not ask for.
  - Removing the `auto` option: it is a per-company setting (R6), so it costs nothing to keep.

## D-019 — The owner chooses vendors; keys come from the owner; an in-app keys panel
2026-10-20 · accepted (owner: "regarding the model vendors, keep it option where I can select, you just take keys from me … in the final result I want an admin panel to be able to add these keys with help me link to them")
- **Decision:**
  - Vendor choice is the owner's (or a company admin's) for every stage, including speech-to-text. Claude recommends but never locks one in. Every vendor in `docs/PROVIDER-KEYS.md` sits behind the same adapter interface, so choosing one is a setting.
  - **STT:** P2.3 builds real-time adapters for all four listed vendors (Deepgram, AssemblyAI, Speechmatics, ElevenLabs), not just two. The owner picks the primary and backup by setting, then adds the keys.
  - Keys come only from the owner:
    - today, as `.env` on the Mac (D-017);
    - in the final product, through the **Keys & providers** admin panel (P6.7, added to R6). The panel has a "Get a key" link and how-to for every vendor, a connection test, and write-only encrypted storage.
- **Why:** The owner wants to stay free to switch vendors and to manage keys himself without editing files.
- **Effects:**
  - R6 gains the panel requirement and an acceptance test.
  - Phase 6 gains P6.7.
  - `docs/PROVIDER-KEYS.md` is the source for the panel's provider catalogue.
  - D-016's host binding moves from code into that catalogue in P6.7.
- **Later:** placement moved by D-038, then to the owner console by D-059.

## D-020 — A hosted Sotto server for the demo, with the keys panel and a spoken customer track
2026-10-20 (night) · accepted by Claude under the owner's standing instruction for this run ("even if you need my decision and it is something reversible go ahead with your recommendation"); owner reviews in the morning
- **Context:** The owner wants a demo that works and a backend hosted on his own server (`us3`), plus the Keys & providers panel (D-019). The D-013 bridge was localhost-only by design and used a WebSocket-only server that cannot take request bodies.
- **Decision:**
  - The demo bridge becomes **the Sotto server** (`apps/agent-worker/sotto_worker/server/`), on **Starlette + uvicorn**. It serves the web app, runs calls over `/ws` (typed, scripted, or **spoken** customer audio from the browser microphone → real-time STT → the real pipeline), and the admin API for the keys panel and call history.
  - **Two modes.** Local (`pnpm demo`): localhost only, no access code, data in `.sotto-data/` (git-ignored). Hosted (`deploy/`): refuses to start without `SOTTO_ACCESS_CODE`, `SOTTO_SECRET_KEY` and `SOTTO_PUBLIC_ORIGIN`. Behind Caddy (automatic HTTPS), with a signed HttpOnly, Secure, SameSite=Strict session cookie, an origin check on sockets and state changes, and login rate limiting.
  - **Keys:** write-only. Each key is encrypted with AES-256-GCM, with the key name as associated data. The master secret is `SOTTO_SECRET_KEY`, kept in the server's env file and never in the DB or git. Storage is SQLite (`SOTTO_DATA_DIR`). Keys are never returned by any API. Each key is only sent to its own vendor host (D-016). Panel keys take precedence over env keys. This **extends D-017**: keys may now also live encrypted on the owner's server, entered by the owner in the panel.
  - **Vendor per stage:** the panel picks a vendor and a model per stage from `seed/models/providers.yaml`. The stage's deadlines and limits stay from the seed. The next call uses the change (R6), with no deploy.
  - **End of turn on a spoken track is ours (T-007):** an energy VAD ends the turn after 300 ms of quiet, `finalize()` forces the vendor's final, and t0 (R1) is the end of speech. The primary STT falls back to the backup on error (R2).
  - **Sample data only.** The hosted demo uses the fictional demo company and its sample playbook. No real customer calls go through it until the owner answers the free-tier data question (BRIEF OPEN).
- **Supersedes:** D-013's "never deploy the bridge", but only for this hardened server. The rest of D-013 stands.
- **Not decided here:** production auth stays Supabase (Phase 5), and live telephony stays LiveKit (Phase 4). The SQLite store is replaced by Supabase tables in Phases 5–6; the API shapes are meant to survive.
- **Rejected:**
  - Keeping the websockets-only server: it cannot take request bodies for the admin API.
  - A Node backend: the pipeline is Python.
  - Copying the Mac `.env` to the server: that breaks D-017's spirit; the owner enters keys in the panel instead.
- **Reversible:** delete `deploy/` and run local only. The server code is also the local demo.

## D-021 — Default speech-to-text: AssemblyAI main, Speechmatics backup (was Deepgram + AssemblyAI)
2026-10-20 · accepted by Claude under the owner's overnight instruction (reversible in Admin → Keys & providers; the owner reviews)
- **Evidence:** `pnpm spoken:live` on the full spoken path (browser-style 20 ms PCM → VAD 300 ms → forced final → pipeline), live keys, same five sentences:

  | Vendor | Transcript after end of speech | Whole sentences |
  |---|---|---|
  | AssemblyAI | ~500–535 ms | 5/5 |
  | Speechmatics | ~520–555 ms | 5/5 |
  | Deepgram | ~715–970 ms | 4/5 (answers Finalize with the sentence split in two; the tail can arrive after the turn) |

- **Decision:** the seed default becomes AssemblyAI (main) and Speechmatics (backup). They are different companies (R2), the fastest two measured, and AssemblyAI has the cheapest paid rate ($0.15/h). Deepgram stays fully supported and selectable.
- **Caveats:**
  - Speechmatics' free plan allows 2 concurrent sessions, which is fine as a backup for a demo.
  - The audio is synthetic, so P2.8 golden calls must confirm these results on real voices before the pilot.
- **Supersedes:** the STT-OPTIONS recommendation of Deepgram as primary (2026-10-20).

## D-022 — Client apps run the call; the us3 server only manages accounts and subscriptions
2026-10-20 · owner direction (chat, 2026-10-20 10:00). Sub-choices were made by Claude as recommendations, and the owner reviews them in the Project Hub's Decisions tab.

**Owner direction:**
- All API calls and network-heavy work (speech-to-text streams, model calls) run **on the client**: the phone, desktop, web or Chrome extension app.
- The server on us3 does as little as possible and holds as little data as possible. It handles:
  - sign up and log in;
  - companies, plans, trials, seats and devices;
  - company configuration;
  - the usage numbers that clients report;
  - an owner-only admin dashboard with client stats and management tools.
- Log in and sign up happen inside the apps.

**Design (Claude, reversible):**
- **Engine:** `packages/engine` (TypeScript) is a port of the worker's call pipeline. It covers the playbook lookup, the prompt registry render, the model router with the 0.7 s backup race and the holding line, the OpenAI-compatible, Anthropic and Gemini streaming adapters, and the AssemblyAI and Speechmatics streaming STT. The engine runs in every client and speaks the same demo protocol as `/ws`, so the call screen does not change.
- **Python worker:** stays. It remains the reference implementation for replays, benchmarks and the local demo, and Phase 4 LiveKit telephony may still need it.
- **Management server:** `sotto_worker.cloud` (Starlette + SQLite), run by systemd behind Caddy on us3. There is no Docker: 1 vCPU and 1 GB RAM are too small for it.
  - **Data:** one SQLite file, backed up nightly. Every company-scoped table has `company_id`. Isolation is enforced in the single data-access module and covered by API-level isolation tests: company A cannot read or change company B rows through any route. This replaces RLS for this server; the Supabase/RLS migrations stay in the repo, unused, until a decision supersedes them.
  - **Auth:**
    - Passwords are hashed with scrypt.
    - Opaque bearer tokens: 32 random bytes, stored as SHA-256, one per device, revocable.
    - Login and signup are rate-limited per client and globally.
    - Apps send `Authorization: Bearer`, with no cookies, so cross-origin clients (desktop, extension, mobile) need no CSRF handling.
    - The owner dashboard uses a separate SameSite=Strict cookie and is served from the same origin only.
  - **Provider keys:**
    - Recommendation: the company admin enters them once in the app.
    - The server stores them AES-GCM encrypted (as in D-020).
    - The server hands them only to signed-in users of that company, and only while the plan allows calls.
    - This supersedes the "no secrets in client apps" reading for runtime-delivered, per-company keys. No key is ever bundled into a build.
    - Vendor short-lived tokens (AssemblyAI) replace raw keys where available.
  - **Plans:**
    - A trial lasts 14 days with 3 seats and 300 minutes, per the owner's earlier answers.
    - States: trial, active, suspended, expired. When expired or suspended, sign-in still works and calls are blocked.
    - Billing is manual for now: the owner marks a company paid in the dashboard.
- **Desktop:** Electron wraps the web build (Windows, Mac and Linux from one Mac). The Chrome extension is an MV3 side panel that wraps the same web build.
- **Supersedes:**
  - D-020's hosted call path for production use. Server-side `/ws` calls remain for `pnpm demo` only.
  - The Supabase plan in Phase 5, for auth and tenancy on this server.
- **Amendment (2026-10-20, security review T-017):**
  - Devices receive only the model keys that the company's current routes use. They never receive speech keys; those go out as short-lived tokens only. Each delivery is written to the audit log, and key tests run on the server.
  - The owner console moved to its own origin, `https://owner.<domain>` (`SOTTO_OWNER_ORIGIN`). Its pages and the app never share an origin.
  - Usage minutes are capped by the server's own record of when each call started (`/api/v1/calls/start`).
- **Later:** provider keys amended by D-061 (shared platform keys; per-company keys are the D-059 BYO case).

## D-023 — Phones open navigation from the left: a menu button and a drawer (was bottom tabs)
2026-10-20 · owner feedback after installing the Android APK ("the dashboard (navigation menu) must be on the left"). Supersedes the narrow-screen part of DESIGN.md §6 (bottom tabs).

**Decision:**
- **Below the wide breakpoint (900 px):** a top bar with a menu button (start side) and the wordmark. The button opens a drawer from the start edge with the same contents as the desktop sidebar: Call, History, Playbook, Inbox (open-question count), Admin, Account (when signed in to a server), the demo role switch, and the user and company footer. The bottom tab bar is removed.
- **At or above the breakpoint:** the 248 px sidebar is unchanged.
- **Right-to-left:** the drawer opens from the right in Arabic, and the menu button sits on the right.
- **Behaviour:** the drawer closes on an item tap, a scrim tap, the close button, Escape (web) and Android back. On web, focus stays inside the open drawer. Open count also shows as a dot on the menu button, so an open question is visible without opening the menu.
- **Motion:** the drawer slides in over `motion.base` (200 ms) because it answers a tap (DESIGN.md §7); with "reduce motion" on, it appears without sliding.
- **No new dependency:** built with React Native `Modal` + `Animated` and `packages/ui` tokens. A scrim colour token (`scrim`) is added to `packages/ui`.

**Why:** the owner asked for it; it also frees the bottom edge on phones, removes the role-switch bar from the top of every page, and gives phone and desktop the same navigation model.

**Trade-off:** one extra tap to change area on a phone. The call screen, where speed matters, needs no navigation during a call.

## D-024 — Real calls on the desktop: hear the computer's sound; real accounts carry no demo data
2026-10-20 · owner: "keep the focus on the Mac version … ready for real world with Zoom, Google Meet and Yeastar calls; remove the fake customer data call, we are over the demo phase".

**Decision:**
- **Customer audio on the desktop = the computer's sound output** (R4 "desktop with another softphone", exact). The Electron app answers `getDisplayMedia` with `audio: "loopback"` (Apple's Core Audio tap on macOS 14.2+, `NSAudioCaptureUsageDescription` in Info.plist) and its own window as the required picture, so no screen-recording permission is needed; the page drops the video track at once. Covers Zoom, Google Meet, Teams and the Yeastar Linkus / 3CX desktop softphones with no change to the phone system.
- **The microphone stays as the second source** for in-person and speakerphone calls, with the R4 "Approximate" badge (no voice-sample matching yet).
- **Real accounts see a "Start listening" panel**, choose the source, and get a listening bar (pause/resume, words heard so far). No scenario picker, no typed lines. The `?mock=1` stream only exists in development builds.
- **The cloud bundle carries no demo data:** no sample playbook, no scripted scenarios, and neutral company defaults (`seed/company/default.yaml`) instead of the Palm Grove realty tone and goal. Only the engine test fixture asks for samples (`build_bundle(samples=True)`).

**Why:** the owner's real calls run in Zoom, Meet and Yeastar on the Mac; the speakers carry only the other side, so capture is exact without telephony integration (Phase 4 stays the path for a dial pad and real numbers inside the app).

**Trade-offs:** macOS asks once for "system audio recording" (must be allowed by the user; launched from a terminal, macOS checks the terminal instead). All system sound is heard, including notifications, during a call. The agent's own track is not captured on the desktop yet.
- **Later:** amended by D-073 (practice calls in real accounts, one neutral script).

## D-025 — The main AI gets 1150 ms before the backup is raced (owner, 21 Oct 2026)

**Context.** R2 says "no first token within 700 ms → backup". The seed's `first_token_ms` is measured from the end of the customer's speech (t0), but the request only leaves ~0.6 s after t0 (STT final + turn decision). So the main model had ~0.1 s of its own, and the live replay started the backup on 2–3 of 11 turns without it ever winning — wasted requests on free quotas (review brief B1.2, T-029).

**Decision.** The owner chose "raise" on the hub: `suggest.first_token_ms` = 1150 ms from t0 (≈ 550 ms of the model's own time). R2's "700 ms" is read as the model's own time. The holding line at t0 + 1400 ms and R1's 1500 ms p95 are unchanged.

**Consequences.** Fewer duplicate requests; a slow main model shows the holding line rather than a backup card slightly more often. Replay must stay ≤ 1500 ms p95.

## D-026 — Product name: AGN Sales Shield (supersedes D-001)
2026-11-12 · owner (phase 9 brief)
- **Decision:** The user-facing product is **AGN Sales Shield**, short form **Sales Shield**. No tagline until the owner approves one. The logo is a standalone symbol (no letters), chosen by the owner from three vector directions (T-048).
- **Technical identifiers stay:** `com.sotto.app`, `app.sotto.desktop`, repo Hasdro/sotto, the `app://sotto` origin and its localStorage keys, the `sotto-desktop` user-data folder, package names `@sotto/*`, the `sotto_worker` module, env vars `SOTTO_*`.
- **Why:** the owner's brand; renaming identifiers would break installs, sessions and stored data.
- **Supersedes:** D-001 (name Sotto).

## D-027 — Desktop-only for now (R5 superseded)
2026-11-12 · owner (phase 9 brief)
- **Decision:** Releases are macOS and Windows desktop only. iPhone, Android, the Chrome extension and Linux are on hold: their code stays in the repo and keeps passing its tests, but gets no release work. R5 is superseded by R5a (see REQUIREMENTS).
- **Why:** focus; the owner's real calls are on desktops.
- **Consequence:** UI checks still cover 390 px (small windows, the mini window) and 1280 px.

## D-028 — Feature flags: one catalog, five states, three layers
2026-11-12 · owner (phase 9 brief), design by Claude
- **Decision:** A central catalog (one module shared by server and app) lists every capability with its role audience, dependencies and the connection it needs. The server computes each user's effective state: `available`, `off_by_platform`, `off_by_org`, `needs_connection`, `no_permission`, evaluated in that order. Layers: platform entitlement + global kill switch (owner console), org toggle (Admin → Features, default on), role. No per-user toggle.
- **UI:** unavailable workflow features are greyed with a one-line reason and an action; role-irrelevant features are hidden. Admins see the whole catalog.
- **Enforcement:** see D-036.
- **Rejected:** per-user toggles (clutter, support load); hiding instead of greying (agents can't tell why a feature is missing).

## D-029 — Persistent login: 90-day sliding refresh, OS secure storage
2026-11-12 · owner (phase 9 brief), design by Claude
- **Decision:** Agent-app sessions become an access token (short-lived) plus a rotating refresh token with a 90-day sliding inactivity window. Refresh-token reuse revokes the whole device session (theft signal). Tokens live in OS secure storage through Electron `safeStorage` (Keychain / Credential Manager); web builds keep `localStorage` as a fallback. The client never signs out on network errors or 5xx; it signs out only on logout, password change, admin revoke, device removal, or 90 days unused. The existing 30-day token is exchanged once for the new pair on first start of 0.3.0 (no forced re-login). The owner console keeps its own shorter cookie session.
- **Supersedes:** the auth token lifetime and "any 401 deletes the token" behaviour under D-022.
- **Rejected:** long-lived single tokens (no rotation, no theft signal).
- **Amendment (2026-11-12, flags-auth fixes):** (1) A lost refresh answer is not theft: the refresh token the current pair replaced may renew again for as long as that pair has never been used (no request with its access token, no refresh with its refresh token); only after the successor is used does the old token count as reuse and revoke the device session. No time window. The same holds for `/auth/migrate`: the 0.2.0 token gets a fresh pair until the first pair is used. (2) Local data on sign-out: this device's call history and recordings (kept per account) are deleted only on a manual sign-out or when the server answers `device_removed` (the person or an admin removed the device). A revoke, a reused token, a password change elsewhere or 90 days unused end the session but keep that data for the next sign-in of the same account. (3) A desktop that cannot encrypt (no safeStorage) never migrates a 0.2.0 token; it keeps using it until it ends, because a pair it cannot save would be lost at quit.

## D-030 — Version ladder and release channels
2026-11-12 · owner (phase 9 brief)
- **Decision:** 0.3.0 Foundation → 0.4.0 Pre-call → 0.5.0 Learning loop → 0.6.0 Post-call actions → 0.7.0 WhatsApp → 0.8.0 Release. Each version is tagged `vX.Y.0` on GitHub Releases (private archive) with the macOS DMGs and the Windows installer; the public landing page at `salesshield.agncompu.com` (us3, Caddy) hosts the downloads. Unsigned builds, no auto-update, no paid signing this round. Desktop and web share one version number (`apps/desktop/package.json` = `APP_VERSION`).
- **Rejected:** a public repo for downloads; auto-update before signing exists.

## D-031 — Zoho: per-user OAuth through the server; Meetings module; v1 permission matrix
2026-11-12 · owner (phase 9 brief), design by Claude
- **Decision:** Each agent connects their own Zoho account (server-based OAuth; the client secret and each user's refresh token stay on the server, AES-GCM encrypted like provider keys). All Zoho reads and writes go through the management server, which checks the flag state, the org permission matrix and the approval, writes the audit row, and makes writes idempotent. Data centre chosen at connect, remembered per org (US, EU, IN, AU, JP, CA, CN). v1 matrix: read Leads, Contacts, Accounts, Deals, Meetings, Notes; write Leads, Contacts, Meetings, and Notes on Deals. No Deal stage/amount or Account writes. The meeting record is the CRM Meetings module; its API name is verified against the owner's org with `GET /crm/v8/settings/modules` before coding, mapped if it differs; never silently create an Event.
- **Why server-side:** the OAuth client secret cannot ship in a client (D-022 "no key in a build"); approval, audit and idempotency must not depend on the client.
- **Amends D-022:** the server now proxies CRM calls. It still never carries call audio or live suggestions.
- **Later:** data centre detection D-046; the "no Deal writes" line is amended by D-069 for allow-listed AGN fields (Stage/Amount still blocked).

## D-032 — Email: org-approved senders, formats with static blocks
2026-11-12 · owner (phase 9 brief)
- **Decision:** Senders are approved per org (Hostinger SMTP now; Resend optional; Gmail/Microsoft OAuth later); the agent picks a sender per email. Admin → Email holds formats (name, action type, example body, tone, length, static blocks with placeholders); defaults: follow-up and meeting confirmation. The model writes only the variable body; static blocks (name, title, company, signature) are merged verbatim afterwards; optional per-user signature override. Sending goes through the server after explicit confirmation, with an audit row.
- **Builds on:** the existing `mail.py` SMTP adapter (manager escalation email).

## D-033 — WhatsApp through Gallabox: template-first
2026-11-12 · owner (phase 9 brief)
- **Decision:** v1 sends approved templates only, from an org allow-list, after agent approval, through the server. The adapter exposes `window_status() -> open|closed|unknown`; free-form stays disabled until a reliable window signal is documented and verified on the owner's account; anything but an authoritative `open`, re-checked right before send, falls back to a template. The last 100 messages are read as transient call context and not stored; only the sent message, template and approval are logged. No bulk sends.
- **Why:** a ban on the owner's WhatsApp number would be far worse than a less flexible message.

## D-034 — Learned instructions: per org, minimised packet, playbook wins
2026-11-12 · owner (phase 9 brief)
- **Decision:** Only AI advice cards are rateable. After a call with ≥ 3 ratings, a minimised packet (summary, prep brief, rated cards with the customer turn before and after, rating and reason; never the full transcript) goes to the learning prompt (prompt registry, model router). At most 8 instructions of ≤ 25 words, stored per org as a prompt-registry variable, versioned and revertible; auto-apply by default with a per-org "review before apply" switch. They never override the playbook or hard rules and never edit the playbook. New instructions apply from the next call. Replay after the prompt change.

## D-035 — Session orchestration: a cheap master and delegated workstreams
2026-11-12 · owner (phase 9 brief)
- **Decision:** The master session plans, decomposes, reviews, merges and keeps the tracker true; it does not run long builds, full suites or large refactors. Subagents do research, focused implementation, test runs and reviews; child sessions (each with its own branch and worktree, at most 3 in parallel) do independent workstreams from prompts in `docs/prompts/`. No two sessions touch the same files; the master owns the merge order. Rules in CLAUDE.md § Session orchestration.

## D-036 — How flags are enforced when the client runs the call (D-022)
2026-11-12 · Claude (technical)
- **Context:** D-028 requires the server to reject every non-available action, but under D-022 live suggestions and call review run in the client.
- **Decision:** The server is the only place that computes flag state. (1) Every server route that serves a capability checks it and answers `403 {"error":"feature_unavailable","state":…,"feature":…}`: key and token delivery, recording upload, review sync, reports, settings writes, Zoho, email and Gallabox. (2) The session config the client fetches carries the effective feature map; the app greys from it and refreshes it on sign-in, on focus and every 10 minutes. (3) A client-only capability is effectively stopped because the server withholds what it needs (the model keys for its route, the upload, the integration call).
- **Accepted limit:** a modified client using its own keys can run client-only logic; it can never reach company data, integrations or the server's keys.

## D-037 — Zoho brief goes in through its own prompt; connect link is browser-bound
2026-11-13 · Claude (technical, zoho-slice)
- **Decision:** (1) The attached Zoho brief reaches the live model through a separate `crm_brief` prompt in the registry (`seed/prompts/crm_brief.md`), not a new variable in `suggest`, because 0.3.0 clients break when `suggest` gets an unknown variable. (2) The `/auth/zoho/start` link only completes in the browser that opened it (state bound to that browser), so a forwarded link cannot attach someone else's Zoho account.
- **Consequence:** older clients keep working without the brief; a user who starts the connect on one device must finish it there.

## D-038 — Model and prompt configuration lives in the web admin panel only
2026-11-13 · owner
- **Decision:** models, providers, keys, router and prompt studio are configured in the web admin panel (company admin) and owner console (platform). The desktop client hides those screens and only fetches the effective config. Supersedes the in-app placement of D-019's panel; its write-only key rules stay.
- **Later:** superseded by D-059 (owner console; company BYO only when AGN enables it).

## D-039 — SMTP and Gallabox credentials per org in Admin → Integrations
2026-11-13 · owner
- **Decision:** SMTP (host, port, user, password, from) and Gallabox (API key, secret, channel, template allow-list) are entered per org in Admin → Integrations, write-only and encrypted, with a platform fallback in the owner console (org wins), the same pattern as the Zoho client (D-037). Credentials are never collected in chat or stored in git.
- **Later:** the Zoho-client part is amended by D-064 (owner-console override).

## D-040 — Learned instructions go in the cacheable system part through their own prompt
2026-11-13 · Claude (technical, learning-admin)
- **Decision:** approved learned instructions reach the live model through a separate `learned_instructions` prompt appended to the cacheable system part (same pattern as D-037), from the next call only; the playbook wins on conflict. Older bundles skip the block, so 0.3.x clients keep working. Extraction uses `learned_extract` on a minimised packet (summary, brief, rated cards with the customer turn before and after), never the full transcript.

## D-041 — Muse-ai design system replaces the current visual style (owner, 14 Nov 2026)
2026-11-14 · owner (style choice) + Claude (adaptation, design-system session)
- **Context:** the owner wants every Sales Shield app and online panel to follow the reference style in `docs/design/reference/muse-ai/` ("Quiet Paper Glass").
- **Decision:** `docs/design/DESIGN-SYSTEM.md` replaces DESIGN.md's "Prompter's box" visuals (D-014, T-050 evolution). Near-white canvas, the reference gray ramp, one blue accent (`#005bbf`), pill controls, 22/6 bubbles, glass + float shadow on floating chrome only, 100–300 ms standard-ease motion; dark derived from the ramp. Fonts: Inter + IBM Plex Sans Arabic (replaces Readex Pro). The live hero card is an accent-filled bubble (warning red, holding neutral); compact cards and badges are neutral with the type hue only in small marks. `packages/ui/tokens.ts` stays the single source; `tokens.css` is generated from it for HTML pages.
- **Departures from the reference (requirements win):** 44 pt targets, outlined inputs (WCAG 1.4.11), focus rings, a red warning card, a dark theme, slightly taller line heights for Arabic (DESIGN-SYSTEM §10). Muse's mascot, fonts and copy are not reused.
- **Consequence:** the app and admin/HTML redesigns build on branch `phase9/design-system`; tests keep every contrast pair at AA.


---

Review backlog, November 2026 (`docs/reviews/backlog-2026-11.md`). D-042…D-058 are the master's technical decisions drafted there on 13 Nov and already cited in code as "draft D-0NN (backlog)"; they keep their numbers and are accepted as written. D-059…D-073 record the owner's answers to the 15 questions in that file's § Needs the owner ("all recommended", 14 Nov 2026), one entry per question (Q1 → D-059 … Q15 → D-073).

## D-042 — The live call carries no rating question, no timing line and no CRM form
2026-11-13 · Claude (technical, review backlog; UX-02, UX-11, UX-19) · accepted 2026-11-14
- **Decision:** the live hero card has no rating controls and no "On screen x s after…" line; the live rail has no CRM form. Ratings sit on collapsed cards, after the call and in History.
- **Unchanged:** R11 (only AI advice cards are rateable); R1 timing is still logged per card and shown in History detail and Reports.

## D-043 — No during-call side panel for Lead/Contact
2026-11-13 · Claude (technical, review backlog; UX-19, INT-11) · accepted 2026-11-14
- **Decision:** unknown callers get a dedupe search and a prefilled Lead before the call starts and in the after-call checklist. During the call there is one "Note for after the call" field.
- **Supersedes:** the phase 9 brief line "During the call, a side panel limited to lead creation and contact updates" (`docs/phases/phase-9-product-round.md`).

## D-044 — After-call checklist approval
2026-11-13 · Claude (technical, review backlog; UX-04) · accepted 2026-11-14
- **Decision:** nothing is pre-ticked. Each ticked item is its own approval, its own idempotent write and its own audit row; "Save n to Zoho" submits only the ticked items. R12 holds.

## D-045 — One follow-up card
2026-11-13 · Claude (technical, review backlog; UX-05) · accepted 2026-11-14
- **Decision:** the `followup` draft becomes the email body; WhatsApp is the second tab; there is one send path per channel.

## D-046 — Zoho data centre detected from the OAuth callback
2026-11-13 · Claude (technical, review backlog; ZC-02) · accepted 2026-11-14
- **Decision:** the server reads `location` / `accounts-server` from the OAuth callback and stores the data centre per user. A "Change" link keeps R10's "chosen data centre". Refines D-031's "chosen at connect".

## D-047 — Call-log Note
2026-11-13 · Claude (technical, review backlog; INT-01) · accepted 2026-11-14
- **Decision:** one structured Note per call; parent order Deal → Contact → Lead; no transcript text, only the review's structured summary; idempotency key per call and kind; audited.

## D-048 — Stage and source guidance is seed data in `crm_brief`
2026-11-13 · Claude (technical, review backlog; INT-03, INT-16) · accepted 2026-11-14
- **Decision:** stage guidance, `Lead_Source` and campaign name reach the brief through `seed/prompts/crm_brief.md`, at most 150 tokens, labelled "as of prep". Replay p95 ≤ 1500 ms is the gate.

## D-049 — Recording is an org policy
2026-11-13 · Claude (technical, review backlog; ZC A4) · accepted 2026-11-14
- **Decision:** the admin sets `record_calls` once for the company; the per-agent toggle becomes a read-only line.

## D-050 — Agents never see model names, admin stats, the Inbox or the playbook editor
2026-11-13 · Claude (technical, review backlog; UX-25, ZC app map) · accepted 2026-11-14
- **Decision:** in line with the R3 role table. A page outside the role's areas says why, whatever the URL.

## D-051 — Desktop admin in four groups; Keys & providers leaves the desktop
2026-11-13 · Claude (technical, review backlog; UX-29) · accepted 2026-11-14
- **Decision:** the admin area has four groups: People, Connections, AI, Company. Keys & providers is not on the desktop app (applies D-038; D-059 then moves it to the owner console).

## D-052 — SMTP presets from the admin's domain
2026-11-13 · Claude (technical, review backlog; ZC-03) · accepted 2026-11-14
- **Decision:** presets (Google, Microsoft 365, Hostinger, Zoho Mail, Other) are picked from a known-domain map plus an MX lookup with `dnspython` (small, pure-Python, judged not major). If it cannot be added, the static map plus "Other" ships alone.
- **Related:** D-065 (customer SMTP is the default sender).

## D-053 — Password reset by email
2026-11-13 · Claude (technical, review backlog; UX-39) · accepted 2026-11-14
- **Decision:** emailed single-use token, 30 minutes, rate-limited per address and per client, audited, no account enumeration; using it revokes the user's other refresh tokens (D-029).

## D-054 — Desktop deep link scheme `agn-sales-shield://`
2026-11-13 · Claude (technical, review backlog; UX-35) · accepted 2026-11-14
- **Decision:** used only for "return to the app" (for example after the Zoho connect); it never carries a token.

## D-055 — Follow-up steps re-ask the agent
2026-11-13 · Claude (technical, review backlog; INT-08) · accepted 2026-11-14
- **Decision:** an in-process scheduler on the management server (no new dependency) creates a desktop notification per step; nothing is sent without the agent's tap (R12, D-033).

## D-056 — Blueprint is read-only
2026-11-13 · Claude (technical, review backlog; INT-04) · accepted 2026-11-14
- **Decision:** the rail shows a Blueprint checklist ("to move to X you still need …") and may suggest a Note; transitions are never executed (D-031, R12).

## D-057 — Config health is computed by the server
2026-11-13 · Claude (technical, review backlog; ZC-14) · accepted 2026-11-14
- **Decision:** one status per org (`ok` / `needs_attention` + reason) shipped in the session config with the feature map (D-036); the apps only render it with a fix link.

## D-058 — Review-backlog file ownership
2026-11-13 · Claude (technical, review backlog) · accepted 2026-11-14
- **Decision:** within a wave, each hub file has one owner: `apps/app/lib/i18n.ts`, `cloud/app.py`, `cloud/store.py`, `cloud/features.json`, `cloud/bundle.py`, `apps/app/components/AppShell.tsx`, `apps/app/app/admin/_layout.tsx`, `apps/desktop/**`. New strings go in feature-local `strings.ts` files (pattern of `features/email/strings.ts`). Any other stream that needs a line in a hub writes the exact line in its report; the master adds it at merge. Builds on D-035 (no two sessions touch the same files).

## D-059 — Providers, keys, model routing and the prompt studio move to the owner console (owner, 14 Nov 2026)
2026-11-14 · owner (backlog Q1 → 1a)
- **Decision:** the Keys & providers panel, the model router settings and the prompt studio are run by AGN in the owner console (DD-1, DD-2). A company admin sees and edits them only when AGN enables "bring your own" (BYO) for that company (platform entitlement, default off). Company overrides of prompts are owner-only.
- **Amends:** R6 "Keys & providers panel" and "Prompt studio" audience (REQUIREMENTS). **Supersedes:** D-038 (web admin as the place for model and prompt configuration); D-019's write-only key rules stay.
- **Rejected:** keys and models only (1b); today's split (1c).

## D-060 — AGN pays vendor usage, bundled in the plan minutes (owner, 14 Nov 2026)
2026-11-14 · owner (backlog Q2 → 2a)
- **Decision:** AI and speech-to-text usage on AGN's platform keys is paid by AGN and included in the plan minutes (DD-3). Before pricing is set, AGN gets a cost-per-minute estimate from the live replay.
- **Open (owner):** running `pnpm replay:live` with real keys spends money; the owner starts it. Until then the estimate tool reports from the synthetic replay and the seed price table, marked "estimate".
- **Rejected:** metered overage (2b); customers bring their own keys as the default (2c; still possible per D-059 BYO).

## D-061 — Shared platform keys with per-tenant sub-keys, spend caps and alerts (owner, 14 Nov 2026)
2026-11-14 · owner (backlog Q3 → 3a)
- **Decision:** one set of AGN platform keys serves every company (ZC-12, B2). Where a vendor offers per-tenant sub-keys or short-lived tokens, the server hands out those instead of the raw key; keys rotate without a release; usage is metered per company with a spend cap and an 80 % alert.
- **Cap values come from the owner.** The setting ships with no default spend: an unset cap means metering and the 80 % alert are off for that company and the owner console marks it "Cap not set".
- **Amends:** D-022 "Provider keys" (per-company keys entered by the admin are now the BYO case of D-059).
- **Rejected:** one vendor account per company (3b); an AGN relay for all model traffic (3c, adds a hop against R1).

## D-062 — The agent track as context is a platform default, not a company setting (owner, 14 Nov 2026)
2026-11-14 · owner (backlog Q4 → 4a)
- **Decision:** the admin toggle "transcribe the agent track as context" is removed (DD-5). AGN sets it platform-wide; today's behaviour is unchanged. The agent track still never triggers a card (R4).
- **Amends:** R4 "(setting)" → "(platform default)".

## D-063 — AI-vendor consent step with placeholder legal text (owner, 14 Nov 2026)
2026-11-14 · owner (backlog Q5 → 5a)
- **Decision:** onboarding gets a "Who processes your calls" step (DD-4): sub-processor list, the admin's choice and timestamp audited, a "primary vendors only" switch. The text ships as "DRAFT — not legal text".
- **Open (owner):** the sub-processor list and the legal wording come from the owner or counsel before the release that shows the step to customers.

## D-064 — Zoho multi-DC on the existing client; per-org client becomes an owner override (owner, 14 Nov 2026)
2026-11-14 · owner (backlog Q6 → 6a)
- **Decision:** the owner enables multi-DC on the existing Zoho API client (Zoho API console). The server picks the client by the detected data centre (D-046). The per-org Zoho client form leaves Admin › Integrations and becomes an override in the owner console (ZC-01, DD-6).
- **Amends:** D-039's Zoho-client placement (the SMTP and Gallabox parts of D-039 stay in Admin › Integrations).
- **Open (owner):** the multi-DC switch in the Zoho API console is the owner's step.

## D-065 — Customer SMTP with presets is the default sender; AGN's Hostinger SMTP is the fallback (owner, 14 Nov 2026)
2026-11-14 · owner (backlog Q7 → 7a)
- **Decision:** companies send from their own SMTP, set up through presets (D-052); AGN's Hostinger SMTP stays the platform fallback (D-039). No paid transactional vendor is added.
- **Consistent with:** D-032 (Resend stays optional, not the default).

## D-066 — Playbook bootstrap from CRM, website and documents, after consent (owner, 14 Nov 2026)
2026-11-14 · owner (backlog Q8 → 8a)
- **Decision:** the playbook can be bootstrapped from Zoho, the company website and a pasted document (ZC-04), only after the consent step (D-063). Every generated entry lands as "needs review" and never answers on a call until a manager approves it. Prompts and models go through the registry and router.

## D-067 — Automatic model routing, weekly, under an owner-set monthly cap (owner, 14 Nov 2026)
2026-11-14 · owner (backlog Q9 → 9a)
- **Decision:** a benchmark-based routing job (ZC-05) runs weekly on the golden calls, stages a candidate, canaries it on AGN's demo org and rolls back on failure; R6's "only a model whose last benchmark meets R1" holds.
- **Cap value comes from the owner.** The monthly spend cap setting ships with no default: while it is unset the job does not run.
- **Depends on:** golden calls (P0.5). Until they exist the job is built and tested on the synthetic set and stays off.

## D-068 — Self-signup creates a trial company (owner, 14 Nov 2026)
2026-11-14 · owner (backlog Q10 → 10a)
- **Decision:** the Zoho Forms sign-up on the landing page creates a trial company and the first admin invite (ZC-10), rate-limited, and lists it in an owner sign-up queue where AGN can suspend or delete it.
- **Amends:** R3 ("Create companies" is no longer platform-owner-only).

## D-069 — One Zoho scope bundle; allow-listed AGN fields on Deals (owner, 14 Nov 2026)
2026-11-14 · owner (backlog Q11 → 11a)
- **Decision:** Tasks (INT-02), Blueprint definitions (INT-04, read-only per D-056), custom Deal fields (INT-06), Campaigns (INT-16) and the Notifications scope T-081 needs (INT-13) ship in one release with one reconnect per agent. INT-06 creates AGN-owned custom fields in the customer's Zoho org (score, chance band, top objection, last call date) and may write only those fields on Deals, each write approved (R12).
- **Amends:** D-031's v1 matrix "no Deal writes" for that allow-list only. Stage and Amount stay blocked by test (R12 unchanged).

## D-070 — WhatsApp meeting reminders need one tap each (owner, 14 Nov 2026)
2026-11-14 · owner (backlog Q12 → 12a)
- **Decision:** meeting reminders (INT-09, UTILITY template, org flag default off) are sent only after the agent taps once per reminder. No standing approval. R12 and D-033 unchanged.

## D-071 — Gallabox delivery/read status, status only (owner, 14 Nov 2026)
2026-11-14 · owner (backlog Q13 → 13a)
- **Decision:** an HMAC-verified Gallabox status webhook (INT-10) records sent/delivered/read/failed per sent message; no message text is stored (D-033).
- **Open (owner):** it works only if AGN's Gallabox plan includes webhooks (Essential/Advanced); the feature stays off until the owner confirms.

## D-072 — Zoho Analytics through a weekly CSV export only (owner, 14 Nov 2026)
2026-11-14 · owner (backlog Q14 → 14a)
- **Decision:** a weekly CSV export (scores, counts, categories, Zoho ids; no transcript) for Zoho Analytics (INT-12). No live push and no new vendor integration.

## D-073 — Practice calls in real accounts (owner, 14 Nov 2026)
2026-11-14 · owner (backlog Q15 → 15a; tracker T-038)
- **Decision:** real accounts may run a practice call, labelled "Practice", never saved to History, Reports, ratings or learning, and never uploaded. The first-run checklist gets its "Try a practice call" step.
- **Amends:** D-024 "real accounts carry no demo data", for one neutral practice script only.

## D-074 — R12 rests on code for Deals (engineering, 15 Nov 2026)
2026-11-15 · engineering (T-082 draft, recorded in wave-4 hardening)
- **Context:** D-069 grants `ZohoCRM.modules.deals.UPDATE`, so the OAuth scope no longer stops a Deal write; only our code does.
- **Decision:** the adapter's `update_deal_fields` allow-list (the 4 AGN api names) is the only Deal write. A test (`test_only_three_callers_reach_the_raw_write`) pins that `_request` has exactly two callers, `_send` (module allow-list) and `update_deal_fields`. Stage and Amount stay blocked by test. Blueprint is read per record with `deals.READ`; no Blueprint or layout settings scope is requested.
- **Also:** a Task or AGN-field write names a `call_id` the caller started or reported in their own company; any other id is 404 (wave-4 hardening).
- **Open (owner):** the AGN Deal PUT sends no `trigger`, so Zoho runs its default workflow/Blueprint rules on the field change. Closed by D-075.

## D-075 — AGN Deal field writes never fire the customer's Zoho automation (owner, 15 Nov 2026)
2026-11-15 · owner (closes D-074's open point)
- **Decision:** `update_deal_fields` (the AGN-field PUT on Deals, D-069) sends `"trigger": []`. Zoho CRM v8 runs the record's workflow, approval and blueprint automation when `trigger` is omitted; `[]` runs none (insert/update records docs). A test pins the body.
- **Scope:** only the Deal AGN-field write. The Contact update (an agent-approved edit of the customer's own data, the same edit a person makes in Zoho) and the creates (Events, Leads, Tasks, Notes) keep Zoho's default, so the customer's rules run as for a manual entry.

## D-076 — Playbook bootstrap is a feature flag, off by default (owner, 15 Nov 2026)
2026-11-15 · owner (T-083 hub line 7)
- **Decision:** `playbook_bootstrap` joins the catalog (roles admin and manager, `default: off`). Every `/api/v1/playbook/bootstrap` route checks it after the role check and returns `feature_unavailable` (`off_by_org`) until a company admin turns it on in Admin › Features. The Playbook page's panel shows the reason (and the Features link for admins) while it is off and calls no route. Consent (D-063) is still required on top.

## D-078 — Vendor-only configuration (owner, 18 Nov 2026)
2026-11-18 · owner (M-002, T-097)
- **Decision:** Zoho AGN fields, SMTP, Gallabox + delivery webhook, and model configuration are configured only in the owner console, per organisation, by the vendor/owner. The client app no longer carries any of that configuration UI and no longer exposes client write endpoints for it.
- **What stays in the client:** the Zoho connection itself (the user's own Zoho login); Gallabox status only ("Gallabox Connected" / "Gallabox not connected" + channel label); email formats (now rich text, D-080).
- **Why:** a user — even an admin — must not be able to change what the vendor sells or what the organisation is charged for; the vendor sets it once and it applies to every user in the organisation.

## D-079 — Model visibility boundary (owner, 18 Nov 2026)
2026-11-18 · owner (M-002, T-100)
- **Decision:** the client shows no model UI anywhere and the bundle no longer carries `providers[].models`, `overrides`, or `key_source`. Model configuration is per organisation in the owner console.
- **Boundary (stated plainly):** the effective provider+model per stage still reaches the device, because calls go direct to vendors (D-038 architecture). Full invisibility would need server-side proxying, which is NOT in this round.

## D-080 — Email formats are rich text (owner, 18 Nov 2026)
2026-11-18 · owner (M-002, T-098)
- **Decision:** email formats store Markdown. The editor has a bold/italic/list/link toolbar. The server renders `multipart/alternative` (plain-text part = markers stripped; HTML part = a sanitised Markdown subset) only when the filled text contains Markdown — plain formats send exactly as before (single text part). Subject stays plain text.

## D-081 — Provider/model system, OpenCode model (owner, 19 Nov 2026)
2026-11-19 · owner (M-003, T-103/T-104)
- **Decision:** one provider entity per organisation: immutable id, name, kind (`llm` | `stt`), format (chat-completions default; anthropic-compatible / responses-api / google-generative-ai stored, only chat-completions wired), auth mode (bearer default; api-key-header / custom-header stored, only bearer wired), base URL, key env, and models — each `{id, display_name, enabled}`. Selection = connect provider → per-model Enabled toggles (immediate, no Save) → per-stage picker over connected providers' ENABLED models only, searchable, storing the `providerId/modelId` pair. A stored model later disabled or removed shows as unavailable and forces a re-pick — never a silent fallback.
- **Built-in toggles:** seed models are toggled through a platform override table (`platform_model_overrides`) via `PATCH /api/owner/providers/{pid}/models/{mid:path}`; the override merges into `providers_out` and `company_catalog()`, and `route_for(require_enabled=True)` refuses a listed-but-disabled seed model with `model_unavailable` (400). Disabling never breaks a live call (the bundle path leaves `require_enabled` off).
- **TTS:** carried as a modality in the data model only. No TTS adapter is built this round — a whole new adapter family, deferred.
- **Scope:** per organisation, owner-console-only (D-078/D-079 unchanged). No custom STT and no non-chat-completions/Bearer format is runnable this round (guarded `invalid` in `check_route`).

## D-082 — Endpoints are server-resolved, never client-supplied (owner, 19 Nov 2026)
2026-11-19 · owner (M-003, T-103/T-104)
- **Decision:** a route stores `(provider_id, model)` only. The server resolves the base URL from the provider record — the seed catalogue for built-ins (including DeepSeek), the `custom_providers` table for custom providers. The client never supplies an endpoint. This is what "endpoint detected by the DB" means.

## D-083 — DeepSeek is a first-class provider (owner, 19 Nov 2026)
2026-11-19 · owner (M-003, T-103)
- **Decision:** DeepSeek joins the seed catalogue as an OpenAI-compatible provider (`openai_compatible` + `OpenAILLM`; no new adapter). Models are **`deepseek-flash`** and **`deepseek-v4-pro`** — `deepseek-chat` / `deepseek-reasoner` were retired 24 Jul 2026 and are NOT added. Base URL `https://api.deepseek.com/v1`; key `DEEPSEEK_API_KEY` host-bound in `adapters/factory.py` and `packages/engine/src/adapters/llm.ts`; prices in `prices.yaml` (flash $0.30 in / $1.20 out, cache-hit $0.006; v4-pro $1.32 in / $3.96 out, cache-hit $0.044, peak per MTok, off-peak half); tenant-auth mode `console_only` (DeepSeek has no sub-key/token API).
- **Accepted gap:** a live benchmark run needs a real key + live calls — the benchmark guard only fires when a failed `model_benchmarks` row exists, so a DeepSeek route with no row passes unchecked. Mac/gate step.

## D-084 — Custom providers live in the database (owner, 19 Nov 2026)
2026-11-19 · owner (M-003, T-104)
- **Decision:** per-company table `custom_providers` (id, company_id, name, base_url, format, auth_mode, auth_header, models_json, created/updated). The cloud Seed/catalog merges them like the local server's `with_endpoints`. `providers_out` includes them flagged `custom: true`; the bundle emits `base_url` for a custom stage route but never the key except through the existing keys allow-list; `vendor_of` returns the custom provider id.
- **Key storage (corrected from the round contract):** the custom provider's key is vaulted as `ENDPOINT_<SLUG>_KEY` inside `company_keys`, not under a `custom-provider:{company_id}:{provider_id}` vault name — so `keys_for_call` delivers it through the existing allow-list, the same way the local server's `ENDPOINT_CUSTOMOLLAMA_KEY` works. (The contract's vault name would have stranded the key where no call path could reach it.)

## D-085 — GitHub issues from the owner console (owner, 19 Nov 2026)
2026-11-19 · owner (M-003, T-106)
- **Decision:** no OAuth, no App install. The owner pastes a repo name (`owner/repo`) and a token into the owner console (Account view › GitHub issues); the token is encrypted in the vault (vault name `platform:github`, table `platform_github`), write-only, owner-only, and the status shows repo + saved date only. Issue creation is server-side via GitHub REST (`POST /repos/{repo}/issues`); the token is decrypted at call time, never logged, never sent to a client. Every page carries a small GitHub icon opening a dialog that auto-fills the exact page address (location.href + `#v-<name>` or `#sec-<key>`) and a screenshot upload, plus a description; submit creates the issue.
- **Screenshot hosting:** the screenshot is uploaded to the server (raw image body, ≤5 MB, PNG/JPEG/WebP/GIF — no multipart, `python-multipart` is not a dependency) and served back at an unguessable public URL (`GET /api/v1/issue-attachments/{token}`, image only, no listing), embedded as a Markdown image in the issue body. The upload answers with an **absolute** URL; the bug-report store keeps the **relative** path only (external hosts are rejected) and the submit path re-prefixes it with the server origin before calling GitHub.

## D-086 — Bug reports: client → vendor review → GitHub (owner, 19 Nov 2026)
2026-11-19 · owner (M-003, T-107)
- **Decision:** table `bug_reports` (id, company_id, user_id, title, description, page_url, screenshot_url, status `new|reviewed|submitted|closed`, github_issue_url, created_at, updated_at). In the app the user reports description only — no auto-capture — and may attach screenshots/files. The vendor reviews and edits the report in the owner console (Bug reports tab) and, if it passes review, submits it as a GitHub issue; the issue URL is stored on the report.
- **Screenshot rule:** only server-hosted `/api/v1/issue-attachments/` URLs are accepted on a bug report; external URLs are rejected (400). The in-app review queue works only where the browser also holds an owner session on the same origin (local/demo); in production the owner console is the queue.

## D-087 — Signup: new-company API, OTP, welcome email (owner, 19 Nov 2026)
2026-11-19 · owner (M-003, T-108)
- **Decision:** the CRM calls a new `POST /api/v1/companies` with a shared secret (second secret in `platform_settings`, header `X-AGN-Signup-Secret`, HMAC like the Forms pattern). Body: company name, admin name, admin email, Zoho plan code, trial. It creates the company + first admin (random password, `must_change=True`), sets defaults, records `companies.billing_plan_code` (new nullable column), and sends a welcome email + 6-digit OTP (10-min TTL, hash-only, max 5 attempts, single-use) in the background. Duplicate email → 200 no-op. Plan mapping: `SHIELD-STARTER` → starter, `SHIELD-GROWTH` → growth, `SHIELD-SCALE` → scale.
- **OTP endpoints:** `POST /api/v1/auth/otp/request` (always `{ok: true}`, no enumeration) and `POST /api/v1/auth/otp/verify` → `{access, refresh, must_change}`. The OTP is minted synchronously in the handler (the background task under Starlette's test portal never resumed) — only the mail goes to the background.
- **First password:** while `must_change` is set, `change_password` needs no current password — the OTP session is the proof. (The CRM admin's password is random and unknown, so the welcome email's "choose your own password" would otherwise be impossible.) Rotating a known password still needs the current one.
- **Welcome email:** subject "Welcome to AGN Sales Shield" / AR "مرحباً بك في AGN Sales Shield", sent in the background after company creation (new-company API and self-signup), only when a platform sender is configured; failures are logged, never blocking.

## D-088 — Internal plan presets match Zoho Billing (owner, 19 Nov 2026)
2026-11-19 · owner (M-003, T-108/T-109)
- **Decision:** starter seats **5 → 3** (to match the Zoho Starter product actually sold); add **growth (10 seats, 5,000 min)** and **scale (100 seats, 20,000 min)** — growth/scale numbers provisional, one-line change in `PLANS`. The company-page plan dropdown gains growth/scale. Existing companies are unaffected until their plan is re-saved.

## D-089 — Platform sender is the DB platform SMTP scope (owner, 19 Nov 2026)
2026-11-19 · owner (M-003, T-108)
- **Decision:** the canonical platform sender path is DB `smtp:platform`. The legacy file-based `platform:email` stays as the fallback for sends, NOT removed. The mailbox `sales-shield@agncompu.com` must be provisioned and its credentials entered via the owner SMTP page (owner/Mac step); the code never hardcodes the address. The sender read model now carries `tested_at`/`test_ok`.

## D-090 — Client billing reads a server plan table; Zoho webhook deferred (owner, 19 Nov 2026)
2026-11-19 · owner (M-003, T-109)
- **Decision:** the client billing screen reads plan/price from a server-side plan table (`GET /api/v1/billing`): Starter AED 990, Growth AED 2,490, Scale AED 4,990/mo; extra agent AED 149. "What they paid" = the current plan's monthly price + `paid_until` (no payment history exists in the repo). The Upgrade button shows only when `upgrade_url` is a real URL. Upgrade/subscribe links use placeholder hrefs `TODO-ZOHO-HOSTED-URL-STARTER`/`-GROWTH`/`-SCALE` until the real hosted page URLs are copied from Zoho Billing (Mac step, never guessed) — the page must not go live with them as-is.
- **Deferred:** the Zoho Billing webhook receiver (owner handles payments on the Zoho end; the signup API is this round's scope).

## D-091 — Take-a-tour, client and admin (owner, 19 Nov 2026)
2026-11-19 · owner (M-003, T-110)
- **Decision:** the client tour (existing 5-step `Tutorial.tsx` modal) auto-plays on first sign-in while `tutorialDone` is false; Skip and "Don't show this again" stay. Closing without the box hides it for this sign-in only — it plays again next sign-in. ⌘K `act-tutorial` now sets `tutorialRequested: true` (it previously only cleared `tutorialDone` and showed nothing). The admin tour is a separate 5-step overlay in the owner console (plain JS) with its own "do not show again" (`localStorage sotto.adminTourDone`) and a "Take the tour" button. Desktop inherits the client tour (same web build).
- **Later:** admin tour changed by the owner-console round (ADM SS-103, SS-202, Dec 2026). The "do not show again" box is gone. Skip, Done, × and Escape all set `sotto.adminTourDone`, so the tour plays once per browser profile. It plays only when the console opens without a `#v-*` address, 600 ms after sign-in, and the owner's first view change before then cancels it. "Take the tour" still replays it.

## D-092 — Company page is tiles opening popups (owner, 19 Nov 2026)
2026-11-19 · owner (M-003, T-105)
- **Decision:** the company page shows tiles — Users, Devices (a SEPARATE tile, not inside Users), Integrations (Gallabox + delivery webhook + Email org/per-user SMTP + Zoho fields + platform sender status), Models, Plan, Calls, Audit, Danger zone. Each tile has a status dot + headline number; click opens a `<dialog>` with the existing section body (nodes moved in/out so existing renderers work verbatim). Every section gets an `id` (`#sec-*`). Status uses the owner.css `.pill`/`.status` system only (plus a new `.status.warn` amber); the unused `.ss-badge`/`.ss-dot` system in components.css is not used.
- **Later:** tiles no longer open a `<dialog>`. Since Slice 2B (`6e51870`) a tile scrolls to its section on the page. The owner-console round (ADM SS-308, Dec 2026) made the tiles and the section links one navigation: both write the `#sec-*` address and mark the active link, and a page opened at a `#sec-*` address scrolls to that section.

## D-093 — Dropdowns: contained, searchable, labelled (owner, 19 Nov 2026)
2026-11-19 · owner (M-003, T-105/T-110)
- **Decision:** owner console — the Gallabox templates `<details>` picker is replaced with a contained scrollable searchable list; every select gets a visible associated label; empty model lists fall back to a free-text input. Client — a new `@sotto/ui` `Dropdown` (Sheet-based, searchable single-select) for lists over 4 options, first used by the FormatsEditor format picker (replacing the dynamic-length SegmentedControl); 2–3-option SegmentedControls stay.

## D-094 — Card style v2 (Round 4, 25 Nov 2026)
2026-11-25 · master (Round 4, C1–C3, C6)
- **Decision:** Replace the 25-word limit in `seed/prompts/suggest.md` v4 with two-part cards (`SAY:` concise 1–2 sentences ≤ 18 words each, optional `TIP:`, optional `WHY:` insight ≤ 12 words), EN/AR banned-opener stripping, and company/agent card tone presets (`direct`, `warm`, `consultative`, `brief`).

## D-095 — Per-user owner overrides (Round 4, 25 Nov 2026)
2026-11-25 · master (Round 4, R7 exception, D-136)
- **Decision:** While R7 forbids per-user feature toggles generally, the platform owner (only) may set per-user overrides strictly for `call_logs_github`, `local_models_text`, and `local_models_voice`. Company admins and agents cannot set or view per-user feature overrides.

## D-096 — Slow local model for live cards, R1 exception (Round 4, 25 Nov 2026)
2026-11-25 · master (Round 4, L6, R1 exception)
- **Decision:** After running the local model benchmark, a user may opt in to use a slow local text model for live cards after an explicit latency warning. The holding line still appears by 1500 ms (R2), and the local card replaces it when ready with a `"local model – slower"` badge. Those calls are timed and logged but excluded from the R1 1500 ms p95 alarm.

## D-097 — Desktop releases: Apple-chip Mac and Windows only (Round 4, 25 Nov 2026)
2026-11-25 · master (Round 4, S3, R5a update)
- **Decision:** Starting with `0.7.0`, published desktop installers are Apple-chip macOS (`arm64` DMG) and Windows (`win-x64` Setup EXE) only. Intel Mac (`x64`) builds stop; CI and `scripts/downloads-manifest.mjs` validate `mac-arm64` and `win-x64`, and both installers must pass launch smoke tests (`launch.mac.mjs`, `launch.win.mjs`) before publishing.

## D-098 — Automatic call-log GitHub issues (Round 4, 25 Nov 2026)
2026-11-25 · master (Round 4, L3–L5)
- **Decision:** Call-event telemetry logs (redacted metadata only — zero transcript text, names, phones, emails, keys, or auth tokens) file automatically as GitHub issues to a separate private logs repository without manual approval, alongside a local redacted safety log (≤ 5 MB, 7-day retention). User-written client bug reports continue to go through the owner review queue (`bug_reports`) before submission to GitHub.

## D-099 — Round 4 working rules (Round 4, 25 Nov 2026)
2026-11-25 · master (Round 4, L1)
- **Decision:** New features in Round 4 default to ON except `call_logs_github`, `local_models_text`, `local_models_voice`, and `voice_coach` (default OFF). Four parallel workstreams merge in order `4 → 2 → 1 → 3` (`round4/platform` → `round4/wizard-memory` → `round4/live-cards` → `round4/voice-coach`) for release `0.7.0`.

## D-100 — WHY insight transport without breaking CardMessage schema (25 Nov 2026)
2026-11-25 · Agent 1 (Round 4, R4-A1-1)
- **Decision:** `VerdictParser.finish()` appends optional `WHY:` insight (≤ 12 words) as `\nWHY: <insight>` to card text; `CardStack.tsx` splits it via `splitCardWhy()` and renders it collapsed by default, keeping the `@sotto/shared` `CardMessage` protocol backwards-compatible across parallel Round 4 branches.

## D-101 — CallStateUpdater coalescing async queue (25 Nov 2026)
2026-11-25 · Agent 1 (Round 4, R4-A1-4)
- **Decision:** Background call-state updates coalesce pending transcripts to the latest turn if a previous `call_state` LLM call is still in flight, capping output at 120 words and adding 0 ms to the live card path.

## D-102 — CardToneStore precedence and tenant isolation (25 Nov 2026)
2026-11-25 · Agent 1 (Round 4, R4-A1-2)
- **Decision:** Tone resolution strictly follows `agent > company > platform`, with company `allowed_presets` gating agent choices and `company_id` scoping every company and agent row.

## D-110 — Style memory scopes extending cloud/learning (25 Nov 2026)
2026-11-25 · Agent 2 (Round 4, R4-A3)
- **Decision:** Style memory extends `cloud/learning/` with per-agent and company scopes. Existing company `learned_versions` migrate once into company-wide `memory_versions`; `get_style_memory()` returns ≤ 12 enabled rules with company rules prioritized ahead of per-agent rules.

## D-111 — Canonical Round 4 feedback reasons with legacy mapping (25 Nov 2026)
2026-11-25 · Agent 2 (Round 4, R4-A2)
- **Decision:** Feedback chips use `too_long`, `too_formal`, `wrong`, and `not_relevant` (plus `good_phrasing` for thumbs-up); legacy `not_our_style` maps to `too_formal` on both client and server.

## D-112 — Server-side post-call wizard persistence (25 Nov 2026)
2026-11-25 · Agent 2 (Round 4, R4-A1)
- **Decision:** `postcall_wizard_state` persists "Finish later" active step and unsent drafts for 24 h; after 24 h drafts are cleared and Step 5 (Card feedback) stays in the review queue for 7 days.

## D-113 — Feature-local bilingual strings for Post-Call Wizard and Style Memory (25 Nov 2026)
2026-11-25 · Agent 2 (Round 4, R4-A1..A4)
- **Decision:** Keeps `apps/app/features/postcall/strings.ts` self-contained (English + Arabic) to avoid `lib/i18n.ts` conflicts across parallel Round 4 agents (following D-058).

## D-120 — Voice coach router stages and default-off rollout (25 Nov 2026)
2026-11-25 · Agent 3 (Round 4, T-R4-A3-02)
- **Decision:** Seed defaults configure `coach_stt`, `coach_llm`, and `coach_tts` with Deepgram Nova-3 + Groq + Deepgram Aura-2; `voice_coach` stays `default: "off"` and hidden until the owner configures stages, enables the company, and sets a positive monthly USD cap.

## D-121 — Voice coach vendor pricing and TTS adapter (25 Nov 2026)
2026-11-25 · Agent 3 (Round 4, T-R4-A3-02)
- **Decision:** Implemented `DeepgramTTSAdapter` (`/v1/speak`, streaming, interruptible) behind `TTSAdapter` protocol; `DEFAULT_COST_PER_MIN_USD = 0.04` is used to display estimated minutes beside the monthly USD cap (owner-overridable per company).

## D-122 — Game plan pre-rendered contract (25 Nov 2026)
2026-11-25 · Agent 3 (Round 4, T-R4-A3-01)
- **Decision:** `get_game_plan(company_id, call_id)` returns pre-rendered text (≤ 150 words) saved at prep time so injecting `{{call.game_plan}}` into live cards adds zero latency to the 1500 ms R1 budget.

## D-123 — Review queue lifecycle and transcript privacy (25 Nov 2026)
2026-11-25 · Agent 3 (Round 4, T-R4-A3-03)
- **Decision:** Calls < 30 s create no review; snooze supports 1 h, tomorrow 08:00 local, or custom; 1 reminder after 24 h; 7-day expiry; review transcripts stay private to the agent unless the company admin enables `allow_admin_transcript`.

## D-130 — Local provider seed section (25 Nov 2026)
2026-11-25 · Agent 4 (Round 4, R4-P6)
- **Decision:** Store self-hosted HTTP/LAN provider templates (`local_openai`, `local_stt`, `local_tts`) under top-level `local_providers:` in `seed/models/providers.yaml` so cloud `providers:` keeps strict `https://` URL validation.

## D-131 — Obs redaction allowlist (25 Nov 2026)
2026-11-25 · Agent 4 (Round 4, R4-P4/P5)
- **Decision:** Allow numeric token-size counters (`tokens_in`, `tokens_out`, `request_bytes`, `response_bytes`) in `obs` logs while stripping auth tokens (`access_token`, `refresh_token`, `auth_token`, `auth_header`, `token`) and PII/transcript keys.

## D-132 — Idempotent-only network retries (25 Nov 2026)
2026-11-25 · Agent 4 (Round 4, R4-P1)
- **Decision:** `cloud.ts` `request()` and `server.ts` `api()` apply a 15 s `AbortController` timeout and ≤ 2 retries (`300 ms`, `900 ms`) only for idempotent HTTP methods (`GET`, `HEAD`, `PUT`, `DELETE`, `OPTIONS`) or explicit `idempotent: true`; `POST` is never retried automatically.

## D-133 — Single-flight persistent outbox (25 Nov 2026)
2026-11-25 · Agent 4 (Round 4, R4-P1)
- **Decision:** `apps/app/lib/outbox.ts` persists queued items with optional `dedupeKey` and serializes `flushOutbox()` through a single-flight promise so reconnects never send duplicate follow-ups or feedback.

## D-134 — Desktop crash reload loop guard (25 Nov 2026)
2026-11-25 · Agent 4 (Round 4, R4-P1)
- **Decision:** `apps/desktop/crash-safety.cjs` caps automatic renderer reloads at 5 per minute to prevent infinite crash loops while preserving active route and call recovery state on transient crashes.

## D-135 — Event-driven pipeline recovery (25 Nov 2026)
2026-11-25 · Agent 4 (Round 4, R4-P1)
- **Decision:** Mid-call pipeline drops are coordinated through `PipelineSupervisor` (`apps/app/lib/pipelineSupervisor.ts`) with `[200, 500, 1000] ms` backoff (≤ 3 s total), leaving `pipeline/` decoupled.

## D-136 — Enforcement of D-095 per-user overrides (25 Nov 2026)
2026-11-25 · Agent 4 (Round 4, R4-P5)
- **Decision:** `cloud/features.py` restricts `Layers.user_overrides` strictly to `PER_USER_OVERRIDE_IDS = {"call_logs_github", "local_models_text", "local_models_voice"}` and `cloud/obs/store.py` rejects any other feature ID with `CloudError("invalid")`.

## D-137 — Web bundle budget adjusted from 450 KB to 700 KB total (owner, 27 Nov 2026)
2026-11-27 · owner (T-044)
- **Decision:** Raise `BUDGET_KB` in `CONSTRAINTS.md` and `scripts/check_bundle_size.py` from `450 KB` to `700 KB` gzipped JS across all exported route chunks (`dist/_expo/static/js/web/*.js`). Source-map profiling on `0.7.0` showed `610.3 KB` total across 34 chunks (`284.5 KB` `expo-router`/`react-native-web`/`react-dom` framework entry alone, `62.8 KB` `zod`, `~263 KB` across 32 code-split routes, EN/AR strings, and workspace engine/UI code), making `≤ 450 KB` across all chunks combined impractical without stripping features or leaving Expo. Owner-approved adjustment (`T-044`, expires `2027-06-30`); future trimming target is decoupling `zod` runtime validation (`~55–63 KB`).

## D-138 — Structured `company_dna` replacing raw `company.context` with non-destructive migration (30 Nov 2026)
2026-11-30 · Wave 0 / Slice 1
- **Decision:** Replace free-text `company_settings["context"]` with a normalized, tenant-scoped `company_dna` table (`product_offer`, `target_buyer_icp`, `differentiators_proof`, `pricing_terms_bounds`, `never_promise_rules`, `default_call_goal`, `legacy_migrated_context`, `updated_at`), and enrich `playbook` with `details`, `follow_up`, and `kind` (`faq | objection | product`). On startup, an idempotent `migrate_legacy_context()` helper preserves every non-empty `company_settings["context"]` row in `company_dna.differentiators_proof` and `company_dna.legacy_migrated_context` and copies `text_defaults["call_goal"]` into `company_dna.default_call_goal` without modifying `prompt_versions` or deleting legacy rows. `context` is marked in `RETIRED_SETTINGS` with transitional read/write-through compatibility and dual `company.dna` / `company.dna_fields` / `company.context` bundle fields (all withheld when `ai_knowledge` is off per D-036) until Wave 1/2 switches all prompt consumers to `company.dna`.

## D-139 — Separate `agent_policy_watch` (`WARNING:`-only guard alongside R4) (30 Nov 2026)
2026-11-30 · Wave 0 / Slice 1
- **Decision:** Keep R4 intact for all coaching/answer/question/objection/signal cards—only the customer audio track may trigger normal cards, while the agent track remains context at most. Authorize an isolated, asynchronous agent-side compliance watch (`agent_policy_watch`, independently toggleable via `verdicts.agent_policy_watch`) restricted exclusively to emitting `WARNING:` cards when agent speech appears to violate `company_dna.never_promise_rules` (such as unauthorized discounts, guarantees, or custom delivery timelines). When AI verification fails, times out, or is offline, the guard emits the `WARNING:` card fail-safely rather than silently dropping a compliance alert.

## D-140 — Per-company model routing decoupled from BYO billing and granular engine inheritance (30 Nov 2026)
2026-11-30 · Wave 0 / Slice 1 (supersedes D-079 auto-BYO on `set_company_route()`)
- **Decision:** Decouple per-company model routing from BYO billing so setting a company route does not implicitly activate `company_byo`; `keys_for_call()` and `stage_key_source()` use a company key only when `byo_on` is true and the company has stored that key, otherwise falling back to AGN's platform key. Store sparse per-company overrides in `company_engine_overrides` inheriting key-by-key from `platform_engine_config` and canonical defaults across four namespaces: `verdicts.*`, `context_sources.*` (where any unknown/future `integration:*` key resolves to `true` unless explicitly stored `false`), `timing.*`, and `stage_params.<stage>.{temperature,max_tokens,reasoning_effort,first_token_ms}`, plus `prompt_mode.<key>` (`inherit | addendum | replace`) and `company_prompt_addendum.<key>`. Expand `CLIENT_STAGES` in `bundle.py` to `("stt", "stt_backup", "suggest", "suggest_backup", "call_state", "context_merge", "quality_judge", "summary")`, update `needed_keys()` to deliver keys for active feature-gated client stages while keeping STT keys server-side, and record structured `setting_key`, `previous_value`, and `new_value` audit diffs on config mutations. Slice 1 delivers the database schema, engine inheritance resolution, bundle expansion, and structured `audit` schema; removing the auto-BYO activation inside `cloud/owner/platform.py` (`set_company_route()`) and owner console endpoints/UI lands in Slice 2 (Wave 1 Child A).

## D-141 — Live card wire `presentation` field and cross-device PII-scrubbed intelligence signals (30 Nov 2026)
2026-11-30 · Wave 0 / Slice 1
- **Decision:** Add optional `presentation: z.enum(["say", "tip", "warning", "holding"]).nullish()` to `CardMessage` in `@sotto/shared` (generated to JSON Schema and Pydantic `CardMessage`, backward compatible when null/absent with default resolution `warning -> "warning"`, `holding -> "holding"`, else `"say"`). During live calls, cards render strictly as suggestion-only cues without metadata badges, `Why?` expanders, or rating controls (preserving post-call `Why?` and ratings in History/Review). Post-call structured `ContextSource[]` and cross-device intelligence signals scrub PII/raw transcripts before upload and respect per-organization opt-out and feature gating.

## D-142 — Desktop mini window is opt-in (UX round 2, 4 Dec 2026)
2026-12-04 · UX2-01 (owner report: an extra window opened on every call)
- **Decision:** The floating mini window is off by default (`miniWindow: false`). A one-time prefs migration (`miniWindowOptInV2`) turns it off once for devices that saved the old default; afterwards the person's choice stands. The switch moves out of Settings › Advanced into a visible "During a call" group (desktop only). While off, the call header hides its Mini window button, the renderer reports the pref to Electron (`setMiniEnabled` → `mini-enabled`, main window only) and the main process hides the tray item, ignores ⌃⌥M and never opens the window. Turned on, today's behaviour returns (opens inactive on call start, never steals focus). Together with UX2-02 (bare routes skip crash recovery; `call:take-recovery` answers only the main window), the mini window shows only the newest card.

## D-143 — The Context chat replaces the CRM rail (UX round 2, 4 Dec 2026)
2026-12-04 · UX2-04 + UX2-05 (owner: the panel was a wall of forms; context should be a conversation)
- **Decision:** The call screen's Context panel (wide: start-side column; narrow: bottom sheet) is a chat (`ContextChat`) with one `Tabs` switch, Chat (default) | Transcript; `call.tsx` no longer renders `CrmRail`. The chat opens with one question (no model call). Each message is evaluated by the `context_intake` router stage (prompt `seed/prompts/context_intake.md`, strict JSON, message treated as untrusted data) through `evaluateContextInput` in `@sotto/engine`: 3 s cap, heuristic fallback, its own router and quota governor at background priority, never awaited by the turn/suggestion pipeline. Useful facts become bullet lines of the existing `agent_note` context source (`setAgentNote`, raised to 1200 chars, only when `isContextSourceEnabled("agent_note")`), so `local.ts` re-sends them into the live `ContextEnvelope`; no second path. After-call notes go to `lib/callNotes.ts` (post-call wizard unchanged); noise adds nothing and gets one follow-up question. Each confirmation has Undo. The chat is per call (a pre-call chat carries into the call; the next call starts empty) and is saved with the call **on this device** (`DeviceCall.context_chat`, read-only in History detail); the server keeps no copy (no server change this round). Moved elsewhere: the Zoho "Who is this call with?" row (meetings, search, Skip, pick; R10 confirmation unchanged) to the start screen via the existing `Finder` (`ZohoPart`); the start screen's "Quick call context" field is removed. Not shown live any more: the brief editor, Call state, Game plan, "What I know so far" and "Not linked to Zoho · Link"; the pre-call game-plan coach (`PrepCoachPanel`) is therefore not reachable from the call screen until History detail gains it.

## D-144 — Navigation: six sections, personal pages in the profile menu (UX round 2, 4 Dec 2026)
2026-12-04 · UX2-07 + UX2-08 + UX2-09 (owner: eleven sidebar items; audit A-05/A-06)
- **Decision:** The sidebar (`NAV` in `AppShell.tsx`) has six sections at most: Home, Call, History, Playbook, Insights (`/reports`), Admin. `ROLE_AREAS` (`lib/role.tsx`) filters them: agent → Home, Call, History, Playbook (answers read-only, as before: only managers and admins edit); manager → + Insights; admin → all six. Coaching and Company Intelligence become the Insights tabs Coaching and Patterns; the Inbox becomes Playbook › Open questions. The tab lives in the URL (`?tab=`, `lib/useTabParam.ts`); an unknown tab, or one the role may not see, falls back to the first. `/inbox` and `/intelligence` stay as areas in the role table so the same rules gate those tabs (agents never see escalations, draft D-050; Patterns is for managers and admins, plus the `company_intelligence` feature gate). The old routes `/coaching`, `/intelligence` and `/inbox` are `<Redirect>`s to their tabs, so links and bookmarks keep working. Settings, Account (on a server only), Setup guide and the keyboard shortcuts move into the profile menu (`ProfilePopup.tsx`), which now opens without an account too; ⌘, / Ctrl+, opens Settings; the quick search (⌘K) indexes Settings, Account and the tabs by role. The open-question count moves to the Playbook item (managers and admins). `/reports` stays ungated by URL as before (the server scopes the numbers to the person), but agents no longer see it in the sidebar; their coaching is reachable at `/reports?tab=coaching`.

## D-145 — `cloud/` is the production backend; the org's instructions have one history (SEC 4.3, 6 Dec 2026)
2026-12-06 · accepted · SEC Task 4.3 item 4 (RED-05, ARCH-03); amends D-022 (status of `supabase/`), D-034 and D-110 (where learned instructions live)
- **Decision (RED-05):** `apps/agent-worker/sotto_worker/cloud/` (Starlette + SQLite, D-022) is the canonical production backend. `supabase/` (Postgres migrations, RLS policies, pgTAP tests, `functions/`) is an archived reference specification of the tenancy rules: no app or server code connects to it. It stays intact only so CI's `database` job (`.github/workflows/ci.yml`, `scripts/db-test.sh`: migrations + RLS isolation via pgTAP) keeps passing, until a later decision retires that job. New tables and tenancy rules go into `cloud/` (`company_id` on every row, API-level isolation tests), not into `supabase/migrations/`.
- **Decision (ARCH-03):** the org's instructions have one store and one version history: style memory's company scope (`memory_versions` / `memory_state` with `scope='company'`, `user_id=''`). `cloud/learning` keeps every route and response shape of `/api/v1/ratings` and `/api/v1/learning/*`, its write limits (≤ 8 instructions of ≤ 25 words and ≤ 220 characters), its `learning.*` audit names and its rule that a non-admin's learning run always waits for review, but it reads and writes the list only through `MemoryStore`'s company-scope entry point. Each learning change is one company version that `/api/v1/memory/*` shows, and each company-scope change made there is what `/api/v1/learning` shows. Memory keeps its own limits (≤ 12 rules of ≤ 240 characters, ≤ 12 in `get_style_memory`). The bundle's `learned` and the features' `learned_version` are that scope's active version and enabled items, in the same shapes as before. "Review before apply" is one switch, `memory_settings.review_before_apply`, set from either API (on, it also holds agents' merged rules for approval, as memory's switch always did); while nobody has set it, learning runs wait for review (SEC-04) and agents' merged rules apply, as before. Memory's first-read migration runs before every learning read or write; `learned_versions` and `learning_state` are no longer written; no table is dropped and the schema is unchanged.
- **Prompt:** unchanged. Both engines fill `{{agent.style_memory}}` from one list, `style_memory` when the bundle has it, else `learned` (`packages/engine/src/session.ts`, `sotto_worker/pipeline/session.py`), so no instruction reaches the prompt twice; for an org whose two lists were equal, the rendered text stays the same.
- **Why:** after D-110's one-time copy the two lists drifted apart: a learning edit never reached style memory and the reverse, so `learned` and `style_memory` in one bundle could disagree. `supabase/` costs CI time but runs no production traffic.
- **Rejected:** retiring `/api/v1/learning/*` (installed apps call it); a new shared table (a schema change and a third copy); syncing both lists on every write (two histories remain); deleting `supabase/` now (CI's `database` job runs it).
- **Open:** rows the one-time migration never copies (pending or older `learned_versions`) stay in place, unread. The app's `LearnedVersion.origin` type knows `learning | edit | revert` only; versions made in the memory API can also be `promote` or `migration`.

## D-146 — Setup guide: each card reports the real state; Test it runs a real check (owner-console debt, 7 Dec 2026)
2026-12-07 · accepted · fixes `docs/owner-console/remaining-debt.md` §3 items 1–3 (SS-405 U5 defects 1–3)
- **Decision (Test it):** each card's Test it is a server check, `POST /api/owner/setup/{id}/test` (owner, mutating). On Providers it runs the vendor test of each saved AGN key that the card's stages use, once per key, the same test the Providers view runs, stored the same way; a vendor with no test and a stage with no key are named, never called. The other three cards have nothing outside AGN to call, so Test it reads their settings again and says exactly that ("GitHub was not called"). The answer is the fresh card plus `{ok, at, summary}`; the page shows "Checked <time>: <summary>" in a status line and never says "verified".
- **Decision (Providers):** the card covers exactly the stages its recommended default names: `suggest`, `suggest_backup`, `stt`, `stt_backup` (each stage's platform route, else the seed default). It passes only when each one's vendor has an AGN key whose last vendor test passed, or whose vendor has no test (Deepgram, ElevenLabs). A failed or untested key is not ready. The default text reads "Main + backup LLM and STT, each with a working AGN key"; the card lists the four stages with their key state.
- **Decision (Local models):** the card needs attention when a company has local models on (its policy, or one of its users' overrides) while Allow cloud backup is off: a local server that fails mid-call then has no fallback, against the recommended default. Otherwise it passes and says what is on ("off for every company", "on for N companies, cloud backup on"). Fix it opens `/owner/local-models.html`.
- **Why:** SS-405 found that Test it only re-read `GET /api/owner/setup` and appended "(verified)", even to a failing card; the Local models card hard-coded `ok: True`; the Providers card passed on any one key while its text promised main and backup LLM and STT.
- **Rejected:** keeping the re-read under a new name (the owner loses the key test the button promises); counting an untested key as ready (it would claim "working" without a test); flagging every company with cloud backup off (it matters only where local models are on); a GitHub call for the call-logs card (no test exists for that repo yet).
- **Open:** the question detector (`trigger`) and the other LLM stages stay outside the Providers card, as its text says. A key with no stored test shows "not tested yet" until Test it runs.

## D-147 — Every platform email goes from the DB platform mailbox first; with none, the path says "not sent" (owner-console debt, 7 Dec 2026)
2026-12-07 · accepted · owner ("Yes, add them", via the orchestration session) · applies D-089 to every platform email; supersedes the SEC 2.3 outbox rule that kept manager and spend mail on the legacy mailer (`0e65b06`, REL-01: recorded only in `deliver_platform_mail`'s docstring and the outbox payload's `"via": "mailer"`, never as a decision); fixes `docs/owner-console/remaining-debt.md` §8 (sign-up invite) and the mail paths listed there
- **Decision (one sender):** every email AGN sends as the platform goes through `cloud/email/platform_mailer.py` (`PlatformMailer`): the DB platform SMTP mailbox (`smtp_accounts` scope `platform`, owner console › Account › Email) first, then `email.json` (`CloudConfig.mailer`), else nothing. Covered: sign-up invites (`send_invite`), R2 manager emails (`escalation_post` → `email_managers`, outbox), spend alerts (`notify_owner`, outbox), coach cap alerts and review reminders (`_coach_send_email`), the coaching digest (preview route and weekly job, asked on each use so a mailbox saved later works without a restart), and the outbox's `platform_mail` handler, which now ignores `"via"` (older queued jobs go DB-first too). Password reset and the CRM's OTP and welcome email already did this (D-087, D-089); their readiness check now uses the same sender.
- **Decision (honest "not sent"):** with no mailbox nothing is attempted or queued, and each path says so: the sign-up Approve answers `invite: "no_mailbox"` (or `"failed"` when the send raised) and keeps no `invited_at`, so the owner console's sign-up queue shows "No invite sent", a notice that no platform mailbox is set up with a button to Account › Email, and a Send invite button on approved rows (the same endpoint; the first approval time and its single audit entry stay). The webhook sign-up does the same: no invite on record unless one was sent. `POST /api/v1/escalations` answers `email: "queued" | "no_mailbox" | "no_recipients" | "duplicate"`; R2's one email per new question (outbox key `esc-<item>-<address>`) and the outbox retry schedule are unchanged. Spend alerts log `spend alert (no platform mailbox)`; coach sends raise `NoMailbox`, which their callers already log as an email failure; the digest preview answers `sent: false`. `GET /api/owner/signups` carries `mailbox: true | false`.
- **Why:** production has the DB `platform` row and no `/var/lib/sotto/email.json`, so manager questions (R2 step 4), spend alerts, coach mail, digests and sign-up invites went nowhere while Approve answered `invite: "sent"` (owner-console phase 5 report, SS-501 run).
- **Rejected:** copying the DB mailbox into `email.json` on the server (two places to keep in step, and the password would sit in a second file); a per-path choice of mailer (the D-089 order is the same for every platform email); queuing mail with no mailbox until one exists (an old invite or alert would go out days later without anyone deciding it).
- **Open:** the CRM welcome email and password reset keep their own send code (they already go DB-first); `email.json` stays as the fallback, as D-089 says.

## D-148 — Match the playbook on the customer sentence alone; keep lead-in stitching for the model prompt and escalations (RED-01, 7 Dec 2026)
2026-12-07 · accepted · supersedes the O-30 skip of RED-01 lead-in stitching (`4debc43`)
- **Decision:** Both the TypeScript engine (`packages/engine/src/session.ts`) and the Python worker (`apps/agent-worker/sotto_worker/pipeline/session.py`) match the playbook on the current customer sentence alone (`turn.event.text`, unmodified). A short preceding customer statement (`<= 300` chars, gap `<= 4000` ms) is stitched only into `turn.promptText` / `turn.prompt_text` for the AI `suggest` prompt (`{{turn.text}}`) and manager escalations (`question` / `question_hash`, keeping T-019 parity).
- **Why:** Stitching the lead-in onto `turn.event.text` in TS dropped TF-IDF playbook scores below the `0.72` threshold (for example `"We are comparing three different buildings right now and"` + `"What's the payment plan?"` dropped from `0.746` to `0.459`), causing a holding line instead of the playbook answer (breaking R2) and forcing O-30 to skip porting the lead-in to Python. Keeping playbook matching on the current sentence while sending the stitched ask to the AI prompt and escalations satisfies R2, T-019, and cross-engine parity.
- **Rejected:** Replacing `turn.event.text` with the stitched string (breaks R2 FAQ matches); dropping lead-in from escalations (breaks T-019's `"My wife worries about the noise from the main road. What would you tell her?"` escalation context); keeping Python without lead-in (leaves the two engines inconsistent).

## D-149 — All-or-nothing batch section saves in the owner console (owner-console leftovers C4, 7 Dec 2026)
2026-12-07 · accepted · fixes `docs/owner-console/remaining-debt.md` §3 item 5 (SS-106)
- **Decision:** Every multi-row owner-console section Save bar commits all changed rows in one request and one SQLite transaction, or saves nothing and keeps the bar dirty with an error message:
  - Engine defaults (`PATCH /api/owner/engine-defaults`) and per-company engine config (`PATCH /api/owner/companies/{id}/engine-config`) now send all changed keys in a single `PATCH` body; both server handlers already validate every key before opening `store._tx()`.
  - Per-company model routes add `PUT /api/owner/companies/{id}/routes` (`{"routes": [{"stage", "provider", "model"}, ...]}`), handled by `platform.set_company_routes`, which validates all routes (including `require_fresh_benchmark`) before writing all rows in one transaction; `company.js` uses it whenever more than one stage changed, keeping `PUT /routes/{stage}` for a single stage.
  - Voice Coach company settings add `PUT /api/owner/coach/companies` (`{"companies": [{"id", "stages_configured", "enabled", "cap_usd"}, ...]}`), handled by `CoachStore.configure_companies_coach`, which validates every company row before writing all rows in one transaction; `coach.js` uses it whenever more than one company changed, keeping `PUT /api/owner/coach/companies/{company_id}` for a single company (SS-310 compatibility).
- **Why:** Sequential per-row requests in `platform.js`, `company.js`, and `coach.js` left earlier rows saved when a later row failed validation or R1 benchmark checks. Server-side validation + single SQLite transactions avoid partial state and client-side rollback races.
- **Rejected:** Client-side compensating rollbacks after partial writes (cannot guarantee atomicity if the network drops or a revert fails, and leaves confusing partial audit entries).

## D-150 — Allow `practice-` call IDs on live LLM stages with per-user rate limit and full metering (7 Dec 2026)
2026-12-07 · accepted · owner-delegated decision resolving `HANDOFF_DESKTOP_AGENT.md` §6 (practice calls)
- **Decision:** Practice calls keep their client isolation (excluded from `/api/v1/calls/start`, minutes billing, device call history, escalations, learning, and review uploads), while passing a `practice-<id>` `call_id` to `POST /api/v1/llm/stream`. On live stages (`LLM_OWN_CALL_STAGES`), the server proxy accepts `call_id` starting with `practice-` (non-empty suffix) without requiring a `call_starts` row, subject to all company suspension/trial/cap checks, full LLM token metering in `llm_usage_ledger` (`call_id = "practice-..."`), and a dedicated per-user rate limit (`practice_llm_limit`: 20 requests per 10 minutes per user, 5,000 total).
- **Why:** Removing vendor keys from bundles (`bundle.keys = {}`, SEC-01) left practice mode with zero live AI cards because the proxy rejected `practice-` IDs. A dedicated 20 req / 10 min per-user rate limit plus token metering makes self-onboarding practice runs work out of the box without enabling unbilled live calls or bypassing minute caps.
- **Rejected:** Keeping practice AI cards permanently broken (`400`); routing practice calls into `call_starts` (would charge plan call minutes for scripted onboarding).

## D-151 — Resolve remaining pre-0.8.0 owner-console, copy, and release-gate product choices (7 Dec 2026)
2026-12-07 · accepted · owner-delegated decisions closing `HANDOFF_DESKTOP_AGENT.md` §6 and `remaining-debt.md` §1
- **Q1 (`team` & `custom` plans):** Keep both listed in the owner console as owner-assigned / invoice-billed plans; do not invent self-serve Zoho checkout URLs or prices until commercial pricing is finalized.
- **Q2 (benchmark expiry window):** Keep `BENCHMARK_MAX_AGE_DAYS = 14` on live-stage assignments (`SS-101`).
- **Q3 (audit IP privacy default):** Keep audit-log IP addresses masked by default with per-row click-to-reveal (`owner/audit-view.js`).
- **O-32 (Arabic landing pricing copy):** Accept `"حتى 100 موظف"` in `apps/landing/i18n.js` (`pricing.scale.seats`) as final (consistent MSA with `"3 موظفين"`, `"10 موظفين"`, and `"كل موظف إضافي"`).
- **D-063 (Legal/consent `DRAFT` copy):** Keep explicit `DRAFT` markers on consent/legal pages until pre-public legal sign-off (must be replaced before onboarding external customer orgs).
- **O-27 (Farm agent 6 model name):** Keep `"Gemini 4 Hydrogen (XHigh)"` unchanged on the farm machine and defer confirming the exact `Neon (XHigh)` CLI model string until the next multi-agent farm run.
- **`SS-101` & `replay:live` / golden calls (`P0.5`, `P2.8`):** Keep `SS-101` enforced; run `python -m sotto_worker.cloud benchmark` on `us3` on demand whenever assigning a new live-stage model, and keep deterministic `pnpm replay --all` (`p95 <= 1500 ms`, `R4 = 0`) as the release gate until recorded pilot calls exist.

## D-152 — Disable Morning Briefs by default (7 Dec 2026)
2026-12-07 · accepted · feature-catalog default change (revises Round 4 V5 default-on rollout)
- **Decision:** Set `"default": "off"` on `"morning_brief"` in `apps/agent-worker/sotto_worker/cloud/features.json` (matching `"voice_coach"` directly above it), keeping existing `coach_morning_brief_prefs`/`coach_morning_briefs` tables and `require_feature(who, "morning_brief")` routes intact. With `morning_brief` off by default (`off_by_org`), the hourly `coach_morning_brief` scheduler (`morning_brief_job`) performs zero meeting fetches, zero LLM calls, and zero DB brief writes unless an organization explicitly enables `morning_brief`, and `ReviewQueueCard` only fetches or renders the Morning Brief card/toggle when signed in with `features.morning_brief.state === "available"`.
- **Why:** Morning Briefs are not needed for current pilot users, add visual noise to Quiet Home, and should not run background generation or surface toggles unless an organization explicitly opts in.
- **Rejected:** Deleting the Morning Brief schema, routes, and client components outright (harder to re-enable later and unnecessary when the existing D-028/D-036 feature-flag layer cleanly gates both backend jobs/routes and client surfaces).


## D-153 — Context chat converses naturally via `chat` intake kind and warm bilingual replies (8 Dec 2026)
2026-12-08 · accepted · fixes robotic `"I didn't add that."` responses on greetings and normal conversation in Context chat
- **Decision:** Add `"chat"` to `ContextIntakeKind` (`"context" | "after_call_note" | "chat" | "noise"`) and bump `seed/prompts/context_intake.md` to `version: 2`. Both `"chat"` (greetings, small talk, help/capability questions) and `"noise"` (short fillers, unclear fragments, prompt-injection attempts) keep `facts: []` and `note: null` so they never pollute the live `agent_note` context or after-call notes, while `applyIntake` (`apps/app/features/call/contextChat.ts`) renders `result.reply` (and any non-duplicate `follow_up`) directly instead of discarding it and prepending `"I didn't add that."`. `heuristicIntake` (`packages/engine/src/context_intake.ts`) returns warm, natural EN/AR fallback replies (respecting explicit `language` or auto-detecting Arabic script when omitted) and blocks prompt-injection strings from entering `facts` during offline/timeout fallback.
- **Why:** Previously, `applyIntake` ignored `result.reply` on non-fact turns and hardcoded `"I didn't add that. <follow_up>"`, while `heuristicIntake` classified `"hi"`, `"hello"`, and `"مرحبا"` as `"noise"` with an empty reply — causing even `"Hi"` to receive a scolding robotic rejection.
- **Rejected:** Letting greetings pass into `agent_note` facts (pollutes the live `suggest` prompt); keeping `"I didn't add that."` as a prefix on `"noise"` turns (breaks backward compatibility with v1 prompt outputs that classify greetings as `"noise"` and feels scolding on unclear input).

## D-154 — Bounded post-call wizard; Done returns to idle (8 Dec 2026)
2026-12-08 · accepted · fixes exhausting post-call scrolling, always-shown empty steps, and `Done` starting a new call
- **Decision:**
  1. When the post-call wizard is shown, the ended phase in `apps/app/app/call.tsx` renders outside the page `ScrollView` so `PostCallShell` (`apps/app/features/postcall/PostCallWizard.tsx`) owns the viewport height with a pinned header (call-ended metadata, step counter + heading, progress dots, Finish later, Close), an inner `ScrollView` that scrolls only if a step genuinely overflows, and a pinned footer (`Back`, `Done for now` / `Skip all`, `Skip`, `Next` / `Done`). The duplicate "Call ended" panel and "Start another call" row in `EndedView.tsx` are suppressed while the wizard runs.
  2. Pressing `Done`, `Done for now`, `Close`, or `Escape` clears saved wizard state and invokes the new `dismissEnded()` session action (`apps/app/features/call/session.ts`: `ended -> idle`, preserving `hello` and clearing call state) — never `startListening`. Practice calls retain "Again".
  3. Wizard steps are data-driven (`apps/app/features/postcall/steps.ts`, `EndedView.tsx`): WhatsApp requires a known phone, Email requires a known email, Zoho requires a connected account (not needing reconnect) with `afterCallItems(...) > 0`, Feedback requires at least one rateable card (`feedbackRateable`), and Review requires `call_review`. When zero steps remain, the shell shows only the compact ended header and `Done`.
  4. `CallReviewPanel` (`variant="wizard"`) drops the nested outer box, leads with a calm visual summary (Coach tip, Chance and Mood badges, `Talk it through`, and up to 3 Risks only when present) in a 2-column layout at `>= 960px`, collapses secondary metrics and an "Open full transcript" link under `Details`, and positions the score slider knob from the reading-start edge (RTL-safe).
  5. Inside the wizard, Email, WhatsApp, and Zoho render compact cards (chips + collapsible secondary fields), and `FeedbackStep` renders one compact row per card with reason chips and note inputs revealed only after rating. `R12` stays strictly enforced: only explicit clicks on `email-confirm`, `whatsapp-confirm`, and `after-save` send or write; navigation and closing never do.
- **Why:** Previously the wizard footer lived at the bottom of the page scroller (below the fold at 1280×800 and 1024×720), every optional step rendered because suggestion flags were never passed from `EndedView`, and pressing `Done` started audio capture for a brand-new call.
- **Rejected:** Leaving the footer inside the page scroller; requiring a pre-existing follow-up draft before showing the Email step (drafts are generated on demand, which would hide Email on nearly every call); auto-sending any follow-up on `Done` or `Skip all` (violates R12).

## D-155 — Merge Home into the idle Call workspace and simplify client navigation to five sections (8 Dec 2026)
2026-12-08 · accepted · UX round 3 (supersedes D-144 six-section sidebar)
- **Decision:** Collapse `Home` and `Call` into one top-level `Call` section, reducing `NAV` in `AppShell.tsx` to five sections at most (`Call`, `History`, `Playbook`, `Insights`, `Admin`; filtered by `ROLE_AREAS` in `lib/role.tsx`). Root `/` redirects directly to `/call`, and `/home` remains a redirect alias to `/call` that preserves `?step=` query parameters for legacy desktop follow-up notifications and bookmarks (`areaOf("/home") === "/call"`, `isActive` highlights `Call` for `/`, `/home*`, and `/call*`). On web/desktop, the idle `Call` phase renders `IdleWorkspace` (`features/call/components/IdleWorkspace.tsx`): an optional single muted `Next: …` line when a meeting exists, one hero `ListenStart` panel with a single primary **Start call** (`start.call`, EN/AR) CTA + source chip, collapsed `Who is this call with?` disclosure (housing the prior-calls toggle), and a compact ghost quick-actions row (`Practice call`, `Test audio`, `Context`), followed by conditional "Up next" cards (Setup checklist, Next meeting within 24 h, Needs you, Due follow-ups, and at most 3 Recent calls with no p95 badge or empty placeholder) in a responsive 2-column grid (≥ 880 px). During live calls, `ShellBanner` suppresses non-urgent health and plan banners (showing only `offline` and `paused`). Client-wide cleanups remove duplicate History/Insights subtitles, collapse Playbook Suggestions + Bootstrap into a single conditional `Suggestions (n)` disclosure and move Playbook Help to an info `IconButton`, tighten Insights into a 2-column grid ≥ 960 px, localize Settings' Local & offline models heading (EN/AR), flatten Setup to a single `<Screen scroll maxWidth={760}>`, and eliminate `${color.scrim}` hex-alpha concatenation in `CommandPalette` and `Tutorial`.
- **Why:** Having separate Home and Call pages duplicated the primary start CTA and forced two clicks plus a route transition to start a call, while empty home sections and non-urgent mid-call banners added cognitive clutter.
- **Rejected:** Keeping `/home` as a sixth sidebar tab alongside `/call` (preserves the two-click start tax); hard-removing `/home` without a redirect alias (would break desktop follow-up notifications and saved bookmarks).

## D-156 — Meaningful semantic color system across client UI (8 Dec 2026)
2026-12-08 · accepted · amends D-041 (owner-approved: tinted per-kind `SuggestionCard` fills, borders, accent stripes and labelled kind badges) · UX audit Part C (Job 5)
- **Decision:**
  1. `packages/ui/src/tokens.ts` gains first-class status families in both themes — `success`, `caution`, `danger`, `info`, each with a solid, `*Fill`, `on*Fill`, `*Border` and `on*` — and keeps `positive` / `negative` as one-release aliases of `success` / `danger`. Card colours never carry status; status colours never name a card kind.
  2. `CardColors` gains `border` and `onAccent`. Every `CARD_KINDS` entry has its own soft tinted fill, crisp border and accent (answer emerald, question blue, objection amber, signal violet, warning rose/red, holding neutral + dashed); text stays dark ink (`text` / `muted`), and `heroFill = fill`, `heroText = text`, `heroMuted = muted` (hero and compact differ by size and stripe width, not colour).
  3. `SuggestionCard`: hero and compact use `fill`, a 1 px `border` and a reading-start `accent` stripe (6 px hero / 4 px compact); the hero shows a labelled kind badge (`accent` pill, `onAccent` glyph + localized kind word — hue, glyph, word); holding keeps its dashed outline; `presentation: "tip"` keeps `signalFill` / `onSignalFill` / `signal`. `Badge` adds `success` / `caution` / `danger` / `info` tones; `ChatThread` user bubbles use `signalFill` / `onSignalFill` and assistant bubbles `surfaceRaised` + hairline `border`; `Mascot` maps listening → `success`, mixed → `caution`, needs work → `danger`; the active nav row (`AppShell`, `NavRow`) is `signalFill` + `onSignalFill` label/icon + a 3 px `primary` reading-start indicator.
  4. App surfaces move to status tokens: Live chip `successFill` + `success` dot (practice → `info`), watching pill `success`, recording dot `danger`, approximate badge and talk-too-much bar `caution`, review chance/mood (`Likely` / `Unclear` / `Unlikely` → success / caution / danger), risk callout `cautionFill` + 4 px `cautionBorder` stripe, score bars and History chance meter success / caution / danger, setup progress (`primary` partial, `success` complete on a `border` track), connected / saved / active badges `success`, plan badge `success` / `info`, billing status `success` / `info` / `danger`. `/gallery` shows a bilingual "Semantic colours" swatch section. `scripts/check_boundaries.py` `app-raw-colour` now also rejects alpha-suffix concatenation (`${color.x}66`).
  5. `packages/ui/src/tokens.test.ts` replaces the two superseded D-041 rules ("one neutral fill for every type", "hero uses the accent family") with WCAG AA assertions in light and dark: status solids ≥ 4.5 on background / surface / surfaceSunken, on-fill and solid-chip labels ≥ 4.5, borders ≥ 3 on page and own fill, card badge labels ≥ 4.5, stripes and borders ≥ 3, distinct fills and accents for all six kinds, nav / chat / progress / score / risk pairs. `tokens.css` is regenerated and synced to the owner console and landing copies.
- **Why:** All card kinds shared one neutral compact fill and one blue hero, so only a 20–28 px glyph disc distinguished intent — failing the < 0.3 s mid-call goal. "Good / caution / bad" borrowed card accents across ~15 call sites, so retuning a card colour silently changed review outcomes, badges and the mascot; Live was blue like links and questions; and the active nav row was a weak gray.
- **Rejected:** Keeping solid accent-filled heroes and adding only a badge + stripe (keeps the "every card is blue" problem); saturated solid per-kind heroes (loud, hurts long-read legibility and dark-mode comfort); reusing card accents for status (the coupling this decision removes).

## D-157 — Switch all backend LLM stages to DeepSeek (`deepseek-flash` and `deepseek-v4-pro`) (8 Dec 2026)
2026-12-08 · accepted · owner decision consolidating all default LLM routing on DeepSeek; amends D-016 and D-083
- **Decision:** Route all 11 default LLM stages in `seed/models/default.yaml` to DeepSeek (`provider: openai_compatible`, `base_url: https://api.deepseek.com/v1`, `api_key_env: DEEPSEEK_API_KEY`), replacing Groq (`openai/gpt-oss-20b` / `openai/gpt-oss-120b`) and Google Gemini (`gemini-2.5-flash`):
  - Low-latency live and background utility stages (`trigger`, `suggest`, `suggest_backup`, `memory_merge`, `call_state`, `context_merge`, `context_intake`, `coach_llm`) use `deepseek-flash`.
  - Deep post-call and grading stages (`summary`, `judge`, `quality_judge`) use `deepseek-v4-pro`.
  - All 11 stages and `seed/models/providers.yaml` (`deepseek.route`) set `reasoning_effort: none` because DeepSeek enables Thinking Mode (`high`) by default, which otherwise adds seconds of TTFT latency and counts hidden `reasoning_content` tokens against `max_tokens` (starving tight callers such as `policy_watch` `max_tokens=80` and `summary.py` `max_tokens=300`).
  - Non-LLM stages (`stt`, `stt_backup`, `turn`, `embed`, `coach_stt`, `coach_tts`) remain untouched (`stt`/`stt_backup` stay on distinct providers `assemblyai`/`speechmatics`).
  - Both OpenAI-compatible adapters (`apps/agent-worker/sotto_worker/adapters/llm/openai.py` and `packages/engine/src/adapters/llm.ts`) extract DeepSeek's `usage.prompt_cache_hit_tokens` into `cached_tokens`, drop `delta.reasoning_content` from card output, and cache a 400/422 fallback if an OpenAI-compatible endpoint rejects `reasoning_effort`.
- **Why:** Consolidating on DeepSeek eliminates free-tier quota cliffs (Groq 200K TPD / Gemini 20 RPD), removes multi-vendor LLM credential friction, and leverages DeepSeek's automatic prefix caching (`$0.006/MTok` flash cache-hit input, `$0.044/MTok` v4-pro) while keeping Groq/Gemini selectable in the Owner Console catalogue if needed.
- **Rejected:** Leaving `reasoning_effort` unset on DeepSeek stages (triggers default `high` thinking mode and breaks R1 / `max_tokens` caps); using retired `deepseek-chat` / `deepseek-reasoner` IDs (retired 2026-07-24, D-083); touching STT/TTS routing.
- **Open:** Production deploy on `us3` requires adding `DEEPSEEK_API_KEY` in the Owner Console / platform vault (currently missing on `us3`) and running `python -m sotto_worker.cloud benchmark` / live stage verification before cutover; `apps/app/features/admin/consentText.ts` DRAFT sub-processor wording remains owner/counsel-owned under D-063/D-151.

## D-158 — Selling verticals as per-call context (17 Dec 2026)
2026-12-17 · accepted · owner request (M-005); owner picked "admin + manager edit"
- **Decision:** A company keeps a list of **verticals** (what the agent is selling on this call). Each vertical = `name`, short `description`, `metadata` (ordered key/value list, e.g. product line, buyer roles, key terms) and a `prompt` (instructions for the live copilot, capped). Stored per company on the management server (`company_id`, isolation test), shipped to the client in the company bundle. Company admins and sales managers add/edit/archive them (like the playbook, R3); every role picks one from a dropdown on the call start screen and can switch it mid-call. The chosen vertical enters the live prompt as a new context source `vertical` → `{{call.vertical}}` in the static (cached) part of `suggest.md`, treated as untrusted data and ranked below playbook and company DNA. Fresh companies get **no** verticals; the test company Zylker gets three (Zoho, Gallabox, Claude Lab) from seed data via a CLI command, not code.
- **Why:** One company sells different product lines to different buyers; the copilot needs to know which one this call is about.
- **Rejected:** Verticals as extra playbooks (too heavy); a per-user vertical list (the owner wants a company-wide list); defaults for every new company (owner said none).

## D-159 — Call pace bar, R1 clock after the chosen wait, regenerate card (17 Dec 2026)
2026-12-17 · accepted · owner request (M-006); owner picked "exclude chosen wait"; amends R1
- **Decision:** The live call shows a **pace bar** (5 steps, "fast talker" ↔ "lots of pauses"; middle step = today's timings, the default). Each step scales the end-of-turn waits (`complete_silence_ms`, `mid_thought_silence_ms`, `flush_after_ms`) and sets a minimum time a card stays before the next one replaces it (newer cards wait, only the latest waiting one is shown). The step table is config data in `engine_config` (seed), not code. The extra wait the agent chose (`pace_wait_ms`) is logged per card and is **not** counted in R1: the 1500 ms clock starts when the chosen pause window closes. A **Regenerate** button on the current card asks for a different card for the same customer turn (previous card passed as already-shown); regenerated cards are logged as such and kept out of the R1 p95.
- **Why:** Some customers speak fast, some pause a lot; fixed timings made cards fire mid-thought and flip too fast.
- **Rejected:** Keeping R1 strict (caps the bar's range so it cannot help pausy speakers); dropping slow-pace calls from the p95 entirely (loses the real latency signal).

## D-160 — Overnight round 0.9.0: Claude Lab playbook, calmer cards, collapsible UI, AGN IT Services (21 Dec 2026)
2026-12-21 · accepted · owner prompt `docs/prompts/next-round-agn-it-services.md` (owner asleep; for this round only, merge to `main`, deploy to `us3` and publishing are pre-authorized)
- **Decision:** The version is **0.9.0**: a minor bump, because live cards now wait for "Got it", a visible behavior change, and the round also adds a new UI pattern and new content. Four worker streams run on the Antigravity CLI (`agy`, `gemini-4-neon-xhigh`, falling back to `claude-opus-5-5-high`): `content` (the Claude Lab playbook plus the rename Zylker → "AGN IT Services"; one stream, because both edit the verticals seed), `ui` (collapsible sections, Call page fixes), `cards` (card hold, plain language; live path, so the replay gate applies), then `release` (integrate, CI, build, deploy, publish, install). Each worker gets its own worktree outside `.claude/` (`../sotto-wt/<stream>`, so Biome lints normally), branch, port block, Electron profile and owned-file list, and writes a 10-line report to `docs/prompts/reports/<stream>.md`. Reserved decision numbers: D-161–D-162 content, D-163–D-164 ui, D-165–D-167 cards, D-168 release. Card hold: by default a card is released on "Got it"; a 30 s `timeout` is the per-company alternative (details in D-165).
- **Why:** The owner wants the release installed by morning. Disjoint file ownership avoids merge conflicts, and 3 parallel workers is the cap (D-035).
- **Rejected:** 0.8.2, because a patch number would hide a behavior change. Separate content and rename workers, because both edit `seed/verticals/zylker.yaml`.
- **Update (21 Dec 2026, after the release):** the agy quotas ran out early (Gemini 5-hour quota after about 25 min with 3 workers; the Claude quota at once when the large Gemini conversations were resumed on Opus). As the owner's prompt allows, the content, ui and cards streams were finished from their pushed WIP commits by Claude Code subagents of the orchestrator session, and the release ran on agy Gemini after its quota reset. No D-167 or D-168 was needed.

## D-161 — Claude Lab vertical, companion playbook seed and idempotent `add-verticals` (21 Dec 2026)
2026-12-21 · accepted · overnight round `content` stream (D-160); builds on D-158
- **Decision:** Keep the existing `Vertical` schema and limits (`VERTICAL_LIMITS`: 12 metadata pairs ≤ 200 chars, description ≤ 200, prompt ≤ 1200) with **no schema migration** and no UI changes. Update the `Claude Lab` vertical in `seed/verticals/agn-it-services.yaml` with all non-price/date/venue/funnel guidance (audience, goal, must-not-sell redirect, contact order, 6-step CLOSER flow, objections summary, WhatsApp messages 1–3, after-they-pay checklist, Bring-a-Friend script, existing-prospect invite script, safe proof and live steering prompt) while enforcing zero prices, currencies, percentages, SLAs or dates in vertical text. Store all live prices, dates, venue, seat cap, funnel targets, full objection scripts, WhatsApp templates and unconfirmed source-doc flags in a companion company playbook seed `seed/verticals/agn-it-services-playbook.yaml` (26 plain-English entries; every `answer` ≤ 2 short sentences and ≤ 25 words with no stiff/AI filler; detailed agent guidance in `details`). Make `VerticalsStore.upsert_seed` and new `PlaybookRepository.upsert_seed` truly idempotent (skip `UPDATE`, `updated_at` bumps and audit rows when existing rows match; update changed or archived rows in place keeping `id`; never delete rows or touch other companies), and extend `python -m sotto_worker.cloud add-verticals --company <name>` to automatically upsert `<slug>-playbook.yaml` alongside `<slug>.yaml` when present.
- **Why:** Fits cleanly into the existing shared strict zod contract (`packages/shared/src/context.ts`) and app UI without a merge-hotspot migration, preserves `suggest.md`'s rule that prices and dates come only from the playbook, and gives the release worker one repeatable zero-diff-on-rerun command.
- **Rejected:** Adding vertical schema columns or raising `VERTICAL_LIMITS` (would require cross-stream edits in `packages/shared`, `apps/app`, and a numbered migration); putting AED 99 / dates in the vertical (violates D-158 / `suggest.md`); splitting verticals and playbook into two separate CLI commands.

## D-162 — Test company rename policy (`Zylker` → `AGN IT Services`) and `rename-company` CLI (21 Dec 2026)
2026-12-21 · accepted · overnight round `content` stream (D-160); amends D-158 test-company naming
- **Decision:** Rename the test company from "Zylker" to `"AGN IT Services"` across `seed/verticals/agn-it-services.yaml` (renamed from `zylker.yaml`), worker CLI help text, worker cloud tests and `ADMIN_PANEL_IMPLEMENTATION_AGENT_PROMPT.md`. Add an idempotent CLI command `python -m sotto_worker.cloud rename-company --from <old> --to <new>` that updates `companies.name` in place while preserving `companies.id` and every related row, records a structured `company.renamed` audit entry (`setting_key="name"`, `previous_value`, `new_value`), returns a zero-write no-op when already renamed, and refuses target-name collisions, missing names, invalid inputs or ambiguous matches. **What keeps "Zylker" and why:** (1) Historical records stay untouched as history: past entries in `docs/DECISIONS.md` (through D-160), `docs/TRACKER.md`, pre-round `docs/evidence/**`, `tasks/archive/**`, dated historical reports (`docs/ux/DESKTOP_APP_UX_AUDIT.md`, `docs/owner-console/phase-0-report.md`, `docs/muse/INBOX.md` completed item M-005), and `docs/prompts/**` (stream briefs removed/managed by `release` and orchestrator); (2) On `us3`, existing `companies.id` (UUID) is preserved and historical `audit` / `signups.company_name` rows from prior events are never rewritten; no active technical identifier keeps `zylker`; (3) Files outside the `content` stream's owned list (`apps/app/__tests__/**`, `packages/engine/src/review.test.ts`, `scripts/*.mjs`, `scripts/zoho-pages-sample.py`) are left to the `release` worker after merge per D-160.
- **Why:** Keeps database foreign keys, sessions, calls, verticals and playbooks intact on `us3` without data loss, preserves historical audit truth, and honors disjoint stream ownership.
- **Rejected:** Creating a new company and migrating rows (breaks `company_id`, tokens and history); rewriting historical `audit` or `signups` rows or past decision/tracker entries; editing unowned app/package/script files in parallel with the `ui` and `cards` streams.

## D-163 — One shared Collapsible with remembered open/closed state, in the app and the console (21 Dec 2026)
2026-12-21 · accepted · D-160 `ui` stream (owner asleep); the busiest admin, settings and console pages were long walls of forms
- **Decision:** `packages/ui` has one expand/collapse primitive, `Collapsible` (it replaces `Disclosure`; every use migrated). Two looks: `plain` (an inline row) and `section` (an outlined card whose header button sits inside a heading, the WAI-ARIA accordion pattern). The header is a button with `aria-expanded`, `aria-controls` (the panel stays mounted, hidden while closed) and, while closed, `aria-describedby` on a one-line summary; Enter/Space toggle, Escape closes, the focus ring is visible, the chevron points to the inline end when closed (mirrored in RTL) and only turns when motion is allowed. With a `sectionId` the state is remembered per user: key `sotto.collapsible.v1:<user id|anon>:<section id>`, values `"1"`/`"0"` only, in localStorage with an in-memory fallback; the user comes from `CollapsibleUserProvider`, mounted once in `app/_layout.tsx` with the signed-in user's id. Pages folded: Admin › Company defaults (`admin.settings.<id>`; Company DNA starts closed, the consent list stays open), Verticals (AI notes, steering prompt, archived list), Instructions (ratings and versions, closed by default), Settings (provider health, local models). The owner console uses one script, `owner/collapsible.js`, with the `.ss-collapsible*` styles in the synced `components.css`; its key is `sotto.owner.collapsible.v1:<owner>:<page>:<section>`, where `<owner>` is a short FNV-1a hash of the owner's email, never the address or a token. Console pages folded: the company page (every `#sec-*` panel, summary = its tile line, Plan and Users open; tiles, section links and `#sec-*` addresses open the section first), Providers and keys, Features, Prompt studio, Zoho and Account forms.
- **Why:** One component keeps keyboard, screen-reader and RTL behavior identical everywhere; remembering the state per user lets each admin keep only the parts they use open without a settings screen, and the stored values say nothing sensitive.
- **Rejected:** Keeping `Disclosure` next to a new component (two patterns for one job). Remembering per device only (a shared PC would mix people's layouts). Folding every section by default (first-time admins would not see the consent list or the call settings).

## D-164 — Dropdown and popover rules: portalled, opaque, sized to their options, keyboard-complete (21 Dec 2026)
2026-12-21 · accepted · D-160 `ui` stream; on the desktop Call page the "Listening to" list drew under the next rows, its text was unreadable and the option descriptions were cut
- **Decision:** On web `Popover` renders into `document.body` with fixed coordinates from `placePopover` (opens below, flips above when there is more room, clamps to 12 px from the viewport edges, mirrors in RTL, max height 360 px) at z-index 1000 on an opaque `surfaceRaised` surface with `borderStrong`; on native it stays in the flow. A `Dropdown` list is at least as wide as its trigger (340 px when options have descriptions, at most 420 px or the viewport) and never truncates an option: descriptions wrap. Opening moves focus to the selected option; arrows, Home and End move it; Enter or Space picks; Escape and Tab close and return focus to the trigger; an outside click closes without stealing focus. The trigger's accessible name holds its visible text ("Listening to: Microphone"), its purpose is the hint, and an option with a description is named by its content (WCAG 2.5.3). Rows of ghost links that should line up with the text above them pull back by `buttonInset` so the first label sits on the content edge.
- **Why:** react-native-web makes every View a stacking context (`position: relative; z-index: 0`), so no z-index inside a card can lift a list above the next card; a portal fixes the cause once for every dropdown instead of patching each page.
- **Rejected:** Raising z-index per card (breaks again with the next card), and clipping long options with an ellipsis (the agent must read what each source means).

## D-165 — Card hold: a card stays until "Got it", R1 clock from the release (21 Dec 2026)
2026-12-21 · accepted · owner prompt `docs/prompts/next-round-agn-it-services.md` via D-160 (owner asleep; settled by the `cards` stream); amends R1
- **Decision:** Every card that answers a customer turn (playbook, AI, holding line, and a `WARNING:` verdict of that turn) shows a "Got it" checkbox (Arabic "فهمت") and stays until the agent ticks it. The company setting `card_release` is `got_it` (default) or `timeout`, which releases the card after `card_release_seconds` (default 30, 10–120); it is stored with the company settings (`/api/company/settings`), served in the call bundle and audit-logged, and the admin control is `apps/app/features/cards/CardReleaseSetting.tsx`. While a card is held, no new card replaces it: customer turns that end are kept as context and the card shows "Customer said more. Tick Got it for a new card." On release, all of them go into one next card at once; its 1500 ms clock starts at the release, the time from the end of the first kept turn to the release is logged per card as `hold_wait_ms`, and the card counts in the p95 from the release. With nothing kept, the next end of turn triggers a card as before. Kept filler alone makes no card, and text that ends half-finished ("and", "so", "because", "if you could…", and the Arabic equivalents) waits up to 15 s for the rest of the sentence. Agent policy-watch warnings (D-139) are never held and show no box; when one lands on top of a held card, its box releases the held card. With the pace bar (D-159), "Got it" ends the hold and the pace dwell at once, and `timeout` waits the longer of `card_release_seconds` and the pace step's minimum card time; one card can log both `pace_wait_ms` and `hold_wait_ms`. Regenerate still works on a held card (the new card is held and stays out of the p95), and "Got it" cancels a Regenerate still running. "Got it" on a holding line whose late answer is still pending drops that answer, and the manager escalation (R2 step 4) is still sent exactly once. Hold runs in the client engine (D-022) and in the Python pipeline behind `card_hold_enabled` (the replay turns it on; the D-020 demo server holds nothing and takes `got_it` silently). Protocol: client `got_it {card_id}`, engine `card_hold {card_id, held, customer_said_more}`. `pnpm replay --all` ticks "Got it" as soon as each card shows, plus a run where the agent waits 10 s before each tick; that run must keep the p95 from release ≤ 1500 ms with no agent-triggered card.
- **Why:** Cards changed while the agent was still reading or saying the last one; the owner asked for a card that waits for the agent (D-160).
- **Rejected:** Counting `hold_wait_ms` in R1 (it is the agent's reading time, not latency); dropping what the customer said during a hold (loses the ask); a per-user release toggle (R7 allows none).

## D-166 — Plain card language, rotated holding lines, banned-word and reading-level checks (21 Dec 2026)
2026-12-21 · accepted · owner prompt via D-160 (owner asleep; settled by the `cards` stream); amends R2 step 3, extends D-094
- **Decision:** The seed prompts (`suggest` v10, `policy_watch` v2, `playbook_bootstrap` v2, `quality_judge` v2) ask for at most 2 short sentences (≤ 18 words on the card, about 20 in all) in plain everyday English that a non-native speaker reads at a glance, and the same in Arabic (Gulf or simple MSA as spoken in the call, tech loanwords in English): no jargon, filler, "As an AI" or stiff polite lines. The old holding line ("Good question. Let me confirm…") is gone from seeds, code, tests and current docs (history keeps it). R2 step 3 now names short natural holding lines rotated through each call from `seed/cards/holding_lines.yaml` (4 EN, 4 AR), served in the bundle as `holding_lines`. The banned list is seed data, `seed/cards/tone_defaults.yaml` v2: `banned_phrases` (EN, AR) feed the live prompt and stay the platform default the owner can edit (D-102); `banned_words` (jargon) feed the checks. The list keeps fragments of the old line on purpose, as a guard. The checks run in tests with no new dependency (`apps/agent-worker/replay/readability.py`, plain Python) over the seed prompts' card examples, the holding lines, the valid card fixtures and every AI, backup and holding card of the synthetic replay, and per card in the replay's quality stage. Thresholds: ≤ 2 sentences; ≤ 20 words (18 on a card, 12 for a holding line); ≤ 14 words per sentence on average; English: Flesch–Kincaid grade ≤ 8.0, words of 3+ syllables (names and tech terms aside) ≤ 20 %, average word ≤ 5.5 letters; Arabic: words longer than 7 letters (diacritics and attached prefixes removed) ≤ 25 %; no banned phrase or word.
- **Why:** Most users are not native English speakers (owner prompt), and one canned line on every hard question sounded robotic.
- **Rejected:** A readability package such as `textstat` (a new dependency for a few formulas); one fixed holding line per language (sounds canned when repeated); removing the old line's fragments from the banned list (they are the guard).
