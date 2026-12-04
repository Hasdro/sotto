# AGN Sales Shield desktop app — UX audit and redesign blueprint

Date: 4 Dec 2026 · App: 0.7.1 (installed macOS build, Apple chip) · Auditor: Mac session (Claude) · Mode: read-only (no code, settings or data changed while auditing)

Companion files: implementation prompt `docs/prompts/client-ux-round2.md` (§11 of this report), tracker `docs/ux/UX-ROUND2-TRACKER.md`, verifier `scripts/verify-ux-round2.mjs`.

**Evidence labels.** **Verified-app** = seen in the running app. **Verified-code** = read in the source, with file and line. **Owner** = the owner's screenshots of 4 Dec. **Hypothesis** = professional judgement not yet proven. Screenshots taken during the audit contain real user names and are not committed; descriptions stand in for them.

---

## 1. Executive summary

**Overall.** The product has strong parts (live cards, playbook, inbox, reports chart, command palette, tray, shortcuts) but the shell around them grew one feature at a time. The result: 11 sidebar items, a Home page with 9 blocks, three pages called some form of "Company Intelligence", and a live-call side panel holding seven unrelated things. Two real bugs make it feel broken: the mini window becomes a second copy of the whole app, and the Admin tour reopens on every Admin tab.

**Biggest usability problems**
1. Mini window opens by itself on every call and then shows the full app instead of the card (bug, root cause found — A-02).
2. The Context panel opens on the opposite side from its button and is overloaded (Zoho link, brief, call state, game plan, "What I know so far", transcript, notes) — A-03, A-04.
3. Home shows everything at once, including raw call UUIDs with five buttons each — A-01.
4. Admin tour reopens on every tab switch after "Close" — A-08.

**Biggest organisational problems**
1. Reports, Coaching and Intelligence are three sidebar items for one job ("how are we doing, what to improve"); two of them link to the third (A-05, A-06).
2. Inbox (unanswered questions) and Playbook (answers) are one workflow split across two items.
3. Personal Settings holds company-level AI knowledge (A-09).

**Most important opportunities**
- 6-item sidebar: Home · Call · History · Playbook · Insights · Admin; Settings/Account in the profile menu.
- Context = one chat that asks for context and learns from the answer.
- A small set of shared components (Popover, Tabs, Pagination, FilterBar, Chat) so every screen behaves the same.

**Design direction.** Quiet, task-first, one primary action per screen, secondary things one click away (tabs, overflow menus, disclosures), nothing removed that someone relies on.

## 2. Technical overview

| Item | Finding (verified-code) |
|---|---|
| Desktop runtime | Electron (`apps/desktop/main.cjs`), custom `app://sotto` protocol serving the static web export (`apps/desktop/web`), `sandbox: true`, `contextIsolation: true`, CSP set per response |
| Frontend | Expo 58 + Expo Router (file routes in `apps/app/app/`), React 19.3, React Native 0.88 rendered through React Native Web |
| UI library | Own kit `packages/ui` (`@sotto/ui`): tokens (`tokens.ts`: `space` 4–48, `radius`, `type`), Button, Dropdown (opens a Sheet), SegmentedControl, Disclosure, Sheet, Toast, Table, StatTile, SuggestionCard, Mascot, Text, TextField, ToggleRow, EmptyState, Spinner, layout `Screen/Stack/Panel` |
| No DOM UI libs | Radix/shadcn/Headless UI/React Aria would not work with RN components; extend `@sotto/ui` instead |
| State | React hooks + small module stores with subscribe (e.g. `features/crm/attached.ts`, `lib/prefs.ts`), `CallSessionProvider` keeps the call alive across navigation |
| Engine | Calls and AI run on the client (D-022) via `packages/engine` (router, prompts, context envelope, echo gate); prompts in `seed/prompts/*.md`, models in `seed/models/*.yaml` |
| Backend | Management server (`apps/agent-worker/sotto_worker/cloud`) for accounts, subscriptions, dashboard; `/api/calls` for history |
| Native integrations | Tray with "● Live", global shortcuts ⌃⌥S/C/M (Windows Ctrl+Shift+Alt), mini always-on-top window, secure token store, auto pick-up of call apps (`call-apps.cjs`), crash recovery (`crash-safety.cjs`), Windows mic helper, notifications, deep links |
| Window | Main 1280×860, min 380×560; mini 520×260, min 300×160 |
| Constraints | R8 density on the live call; R1 p95 ≤ 1500 ms; R4 customer track only; EN + Arabic RTL; light/dark; 390 and 1280 px |

## 3. Current application map

Sidebar for a company admin (verified-app, 11 items): Home · Call · History · Reports · Coaching · Intelligence · Playbook · Inbox (badge 6) · Admin · Settings · Account; profile button at the bottom; ⌘K search at the top; trial strip across the top of every page.

| Section | Screens / tabs | Status |
|---|---|---|
| Home | one page | Inspected (app + code) |
| Call | start screen; live call; ended view; Context panel; practice; scenario picker | Start screen inspected (app); live call and panel from owner screenshots + code (no live call started, to avoid using call minutes and recording) |
| Mini window | `/mini` | Code + owner screenshot |
| History | list; call detail `/history/[id]` | List inspected (app); detail code only |
| Reports | 7/30/90 days, tiles, calls per day, sources | Inspected (app) |
| Coaching | one page | Inspected (app): empty except a link |
| Intelligence | Company Intelligence | Inspected (app): loading state + one switch |
| Playbook | list, search, add, drafts notice, How it works | Inspected (app) |
| Inbox | Open / Answered / Added to playbook | Inspected (app) |
| Admin | People · Connections (Integrations, Attachments) · AI (Learning, Style memory, Tone, Playbook link, Coach) · Company (Setup, Settings, Features, Billing, Reports/bugs, Company) | People inspected; other tabs blocked by the tour bug (A-08), structure from `features/admin/pages.ts` |
| Settings | Appearance, Language, Audio, Live card tone, Zoho, Advanced, Local models, AI knowledge, Health, About | Inspected (app, scrolled) |
| Account | cloud account page | Not opened (code only) |

Not inspected: dark mode, Arabic RTL and 390 px in the installed app (would change the owner's own preferences), Windows, the live call and mini window in person, Admin sub-pages beyond People.

## 4. Screen-by-screen audit

Each finding has an ID used by the tracker.

### A-01 Home (P0) → UX2-10
- **Purpose:** start a call and see what needs attention.
- **Evidence (verified-app, 1280 px):** trial strip; title + Start a call; 4 stat tiles (Calls today, Minutes, Cards shown, Slowest card); Upcoming meetings ("Loading your meetings…"); Tip from your last call; Recent calls (6+); right column: Pending call reviews (0), Company panel, Playbook panel (answers 9, open 6), and a list of review items whose titles are raw call ids (e.g. `a26cdba7-1590-4603-…`) each with five buttons (Talk it through, In 1 hour, Tomorrow morning, Pick a time, Dismiss). Code: `HomeScreen.tsx` sections `home-my-questions`, `home-company`, `home-playbook`, `home-stat-*`, `home-last-tip`, `home-recent`; `ReviewQueueCard.tsx` ~153 renders `{item.call_id}`.
- **Problem / impact:** nine competing blocks, no clear next step besides the button; UUIDs are meaningless; five equal buttons per item make the right column a wall of buttons. Also "Pending call reviews 0 — all caught up" sits above four pending review items (contradiction, verified-app).
- **Recommendation / expected outcome:** four blocks max — header + Start, Next meeting, Needs you (≤ 3 rows, named, one action + ⋯), Recent calls (5). Stats → Insights; Company → Admin; Playbook → Playbook; Tip → call detail. The agent sees one obvious action and only what needs them today.

### A-02 Mini window (P0) → UX2-01, UX2-02
- **Evidence:** Owner screenshot: a small window titled "AGN Sales Shield" showing the full app header, "Call · Zylker · Live · Web call · End call · Pause · Listening…", no card. Code: `DesktopBridge.tsx` ~98 opens it whenever a call goes live and `miniWindow` (default `true`, `lib/prefs.ts`); the switch is hidden in Settings › Advanced. **Root cause:** `useCallSession.ts` ~129 saves recovery `{route:"/call"}` at call start; the mini window loads `/mini`; `_layout.tsx` ~65 runs `takeRecoveryState()` in every window and `router.replace("/call")`; `crash-safety.cjs` ~295 hands the state to any window of the app origin. The mini window turns into a second full app and also steals the main window's recovery state.
- **Impact:** a window jumps over the agent's call app on every call and is useless.
- **Recommendation:** off by default with a one-time migration; visible opt-in switch; when on, it must show only the newest card. Fix recovery to the main window only, and skip recovery on bare routes.

### A-03 Context toggle side (P0) → UX2-03
- **Evidence:** Owner + verified-app: the Context button is on the left of the call header; `call.tsx` ~416 renders the panel after the main column with `borderStartColor`, i.e. on the right.
- **Recommendation:** panel on the start side next to its button; 360 px, short transition; mirrored in RTL.

### A-04 Context panel content (P0) → UX2-04, UX2-05
- **Evidence:** Owner screenshot of the open panel: "Not linked to Zoho · Link", Brief ("No brief yet. Use Edit…"), "What I know so far" disclosure, Transcript, "Note for after the call". Code adds Call state and Game plan (`CrmRail.tsx` `LiveRail` ~109).
- **Problem:** seven unrelated things in a 360 px column during a live call; the agent cannot tell where to put what they know.
- **Existing plumbing to reuse (verified-code):** `features/crm/attached.ts` `setAgentNote` + `agentNoteSource`; `features/call/local.ts` ~103 re-upserts the `agent_note` source into the live context whenever the note changes. Prompt format example: `seed/prompts/context_merge.md`.
- **Recommendation:** the panel is a chat (Chat | Transcript tabs). The assistant asks first; each message is evaluated by a new `context_intake` stage (useful facts / after-call note / noise) with a heuristic fallback, off the live-card path; useful facts update the live context; the reply shows what was learned with Undo. Zoho candidates move to the start screen (R10 kept); notes are captured by the chat.

### A-05 Coaching page (P1) → UX2-08
- **Evidence (verified-app):** title, one sentence, a "Company Intelligence" link, and an empty page. Header icon is a generic "+"-like spark, same icon as Intelligence in the sidebar.
- **Recommendation:** becomes Insights › Coaching with an `EmptyState` explaining when coaching appears.

### A-06 Reports / Intelligence duplication (P1) → UX2-08
- **Evidence (verified-app):** Reports links to "Company Intelligence"; Coaching links to it; Intelligence page is titled "Company Intelligence". Reports itself is good (period switch, 4 tiles, calls-per-day chart, sources).
- **Recommendation:** one Insights page with tabs Overview | Coaching | Patterns.

### A-07 History (P0 for owner items, P2 for rows) → UX2-06, UX2-16
- **Evidence (verified-app):** one search field; one long list; every row named "Morning call"/"Evening call"/"Afternoon call" and every row badged "Live call"; meta row with date, time, duration, cards, source. Code: no paging, `/api/calls` loads all.
- **Recommendation:** FilterBar (Date, Source, Result, Review score), 10 per page with Pagination and a count line, URL-backed state; titles from contact/company; badge only for practice.

### A-08 Admin tour reopens (P0) → UX2-11
- **Evidence (verified-app):** opened Admin → tour; clicked Close → People shows; clicked Connections → the same tour reopened (twice in a row). **Root cause (verified-code):** `AdminTour.tsx` keeps "dismissed" in component state; root `_layout.tsx` ~96 keys the screen boundary on `pathname`, so the admin layout remounts on every tab.
- **Recommendation:** session-level dismissal.

### A-09 Settings mixes personal and company (P1) → UX2-12
- **Evidence (verified-app):** after Zoho and Advanced comes "AI knowledge — Company Sales DNA" with company fields ("What we sell", "Ideal customer…", "Auto-fill from website"). Code: `settings.tsx` ~272 `<Knowledge />` (admin only).
- **Recommendation:** move to Admin › AI. Settings = my preferences only. Add an in-page index on wide windows.

### A-10 Settings blank first paint (P1) → UX2-12
- **Evidence (verified-app):** the first screenshot after opening Settings showed an empty content area (only the trial strip); content appeared on scroll a moment later.
- **Recommendation:** skeleton or spinner while loading.

### A-11 Call start screen (P1) → UX2-14
- **Evidence (verified-app):** "Start listening" (primary) next to "Start listening to this computer's sound" (outline), plus Test audio and Try a practice call: four buttons, two of which mean nearly the same thing. "Quick call context (optional)" field and "Include matching prior calls" switch.
- **Recommendation:** one primary button; the auto-picked source shown as a chip with "change"; secondary row for test/practice; context moves to the chat; "Who is this call with?" row for Zoho.

### A-12 Hard-coded copy (P2) → UX2-14
- **Evidence (verified-code):** `ListenStart.tsx` ~92–110 uses `ar ? "…" : "…"` for labels instead of `lib/i18n.ts`.

### A-13 Transcript echo (P1) → UX2-15
- **Evidence (owner screenshot):** "Customer 00:51 But to be honest prices seems a little bit." and "You 00:51 But to be honest prices seems a little bit high." — the agent mic captured the customer from the speakers. The first bubble has no speaker/time label.
- **Impact:** confusing transcript; agent-track context polluted (cards unaffected, R4).
- **Recommendation:** drop agent lines ≥ 80 % similar to a customer line within ±2.5 s (`echo_gate.ts`), test both directions. Hypothesis: speakers instead of headphones; the fix should still hold.

### A-14 Dropdown on desktop (P0, foundation) → UX2-13
- **Evidence (verified-code):** `packages/ui/src/components/Dropdown.tsx` opens a bottom `Sheet` at every width; used in Admin reports and the email formats editor.
- **Recommendation:** anchored Popover with search (> 8 options), arrow keys, Enter, Escape, ticks, optional descriptions on wide windows; Sheet on narrow.

### A-15 Playbook + Inbox split (P1) → UX2-09
- **Evidence (verified-app):** Playbook (answers, search, Add an answer, drafts notice) and Inbox (open questions with an inline answer box and "Add to playbook") are separate sidebar items, though answering a question creates a playbook answer.
- **Recommendation:** Playbook with tabs Answers | Open questions (badge).

### A-16 Sidebar (P0) → UX2-07
- **Evidence (verified-app):** 11 items, two with the same icon (Coaching, Intelligence), Settings and Account as top-level items although the profile button sits right below them.
- **Recommendation:** 6 items, role-filtered; Settings/Account/Setup guide/Shortcuts/Sign out in the profile menu; old routes redirect.

### A-17 Trial strip (P3) → part of UX2-10
- **Evidence (verified-app):** "Free trial: 43 days left · 3 of 3 seats · 4 of 300 call minutes" on every page.
- **Recommendation:** show it when ≤ 7 days left or a limit ≥ 80 % used (R3 still met: the banner with days left shows when it matters); always visible in Admin › Billing.

### A-18 Admin › People (P3, observation)
- **Evidence (verified-app):** "Add a person" form is first (owner asked for this in round 1) but fully disabled when seats are used up.
- **Recommendation:** keep the order; collapse the form to the seat message + "Add seats" when no seat is free. Not in this round's tracker.

## 5. Cross-screen problems

| Problem | Where | Fix |
|---|---|---|
| Same destination reached from 3 places, under 3 names | Reports, Coaching, Intelligence | Insights tabs |
| One workflow split in two | Inbox / Playbook | Playbook tabs |
| Company settings inside personal settings | Settings › AI knowledge | Admin › AI |
| Overlay that ignores "Close" | Admin tour | session dismissal |
| Machine ids shown to people | Home review queue | contact/company + date |
| Mobile patterns on desktop | Dropdown sheet | Popover on wide |
| Copy outside i18n | ListenStart | i18n keys |
| Loading states missing or blank | Settings, Coaching | Spinner/skeleton/EmptyState |
| Duplicate icons | Coaching/Intelligence sidebar | resolved by IA |

## 6. Proposed information architecture

```
Sidebar                         Profile menu (bottom button)
─────────                       ───────────────────────────
Home                            Settings        (⌘,)
Call                            Account         (cloud only)
History                         Setup guide
Playbook  [badge: open Qs]      Keyboard shortcuts
  ├ Answers                     Sign out
  └ Open questions   (was Inbox)
Insights            (manager+)
  ├ Overview   (was Reports + Home stats)
  ├ Coaching   (was Coaching)
  └ Patterns   (was Intelligence)
Admin               (admin)
  ├ People · Connections · AI (+ Company knowledge) · Company
```

| Change | Existing | Proposed | Why | Preserve |
|---|---|---|---|---|
| Merge analytics | Reports, Coaching, Intelligence | Insights tabs | one question, one place | all charts, period switch, coaching digest, patterns + low-frequency switch |
| Merge Q&A | Inbox, Playbook | Playbook tabs | answering a question creates an answer | escalation list states (R2), counts, "Add to playbook" |
| Move personal pages | Settings, Account in sidebar | profile menu | used rarely; profile button already there | ⌘, shortcut, all settings |
| Company knowledge | Settings | Admin › AI | it is company config | feature gate `ai_knowledge`, admin only |
| Context | 7-part rail | Chat | one place to tell the AI what you know | R10 confirmation, notes, transcript |
| Role views | 10 items for agents' filter base | agent: Home, Call, History, Playbook | less noise for the most frequent user | role gates |

Redirects: `/coaching` → `/reports?tab=coaching`, `/intelligence` → `/reports?tab=patterns`, `/inbox` → `/playbook?tab=questions`.

## 7. Unified design system

Build on `packages/ui` tokens; no screen-local values.

- **Colour:** existing semantic tokens from `useTheme` (`background`, `surface`, `border`, `text`, `textMuted`, accent blue, danger red). One accent for primary actions; red only for destructive or End call; status colours only for status.
- **Type:** existing `type` scale; page title = `type.title`, section = `type.heading`, body, label. One title per page.
- **Spacing:** `space` xs4 · sm8 · md12 · lg16 · xl24 · xxl32 · xxxl48. Page padding xl; between sections xl; inside panels lg.
- **Radius:** existing `radius`; chips/pills full; panels md/lg.
- **Layout:** sidebar 240 px; content max width `layout.readableMaxWidth` (+160 for lists); Context panel 360 px (320–420); breakpoint 768 px (`useWide`).
- **Icons:** the existing `Icon` set, one icon per concept, never two concepts with one icon.

Components (new or changed, all exported from `@sotto/ui`):

| Component | Rule |
|---|---|
| Button | primary (one per view), secondary, ghost, danger; min target 44 px |
| Popover | anchored, flips, Escape/outside closes, focus returns |
| Dropdown | Popover list on wide (search > 8, ↑↓ Enter Esc, tick, description); Sheet on narrow |
| Overflow menu (⋯) | Popover with menu items; for secondary actions in rows |
| Tabs | page tabs, URL `?tab=`, ←/→, count badge |
| SegmentedControl | 2–4 inline choices only |
| FilterBar | chips → Dropdown; "Clear filters" |
| Pagination | Previous · Page n of m · Next; hidden for one page |
| ChatThread / ChatBubble / ChatComposer | assistant start side, user end side; Enter sends; thinking row; live region |
| Disclosure | secondary detail only, never primary content |
| EmptyState / Spinner / skeleton | every async view has all three states (loading, empty, error) |
| Toast | result of an action; errors say what to do next |
| Dialog / Tutorial | closes on Esc; "Close" means closed for the session |

Interaction: visible focus ring on every control; hover state on desktop; one confirmation pattern (dialog) for destructive actions only; transitions 150 ms, none under reduced motion; keyboard: ⌘K palette, ⌘, Settings, ⌃⌥S/C/M kept, Esc closes the top layer. Accessibility: axe 0 serious; labels match visible text; RTL mirrors start/end; Arabic copy for every new string. Resizing: everything works from 380 px; panel becomes a Sheet below 768 px.

## 8. Component improvement inventory

| Component | Current | Problem | Improvement | Screens |
|---|---|---|---|---|
| `Dropdown` | Sheet at all widths | mobile pattern on desktop | Popover on wide | Admin reports, email formats, start-screen source chip, filters |
| `ReviewQueueCard` | UUID title, 5 buttons | unreadable, noisy | name + date, Review + ⋯ | Home |
| `CrmRail` | 7 sections live | overload | replaced by `ContextChat` live; `Finder` reused on start screen | Call |
| `RailToggle` + panel | opposite sides | disorienting | same side | Call |
| `AdminTour` | local state | reopens | session store | Admin |
| `ListenStart` | 4 buttons, inline copy | duplicate action | 1 primary + chip; i18n | Call |
| `HistoryScreen` | search only, no paging | slow to find | FilterBar + Pagination | History |
| `AppShell` NAV | 11 items | too many | 6 + profile menu | all |
| Mini window | full app | bug | card only, opt-in | desktop |

## 9. Prioritised roadmap

| Order | ID | Priority | Depends on |
|---|---|---|---|
| 1 | UX2-13 shared components | P0 | — |
| 2 | UX2-02 mini bug, UX2-01 opt-in | P0 | — |
| 3 | UX2-03 panel side | P0 | — |
| 4 | UX2-05 intake engine, UX2-04 chat | P0 | 13 |
| 5 | UX2-06 history, UX2-16 rows | P0/P2 | 13 |
| 6 | UX2-07 nav, UX2-08 Insights, UX2-09 Playbook | P0/P1 | 13 |
| 7 | UX2-10 Home | P0 | 7–9 (stats/questions have new homes) |
| 8 | UX2-11 tour, UX2-12 Settings, UX2-14 start, UX2-15 echo | P0/P1 | — |
| 9 | UX2-17 evidence | P0 | all |

## 10. Risks and constraints

- **Latency (R1):** the intake model call must never share the live-card queue; replay p95 must stay ≤ 1500 ms.
- **R4:** echo filtering must only remove agent-track lines; never touch the customer track.
- **R8:** the panel's Chat | Transcript switch lives inside the one Context toggle; no new live-call buttons.
- **R10:** moving the Zoho picker must keep "nothing attaches without confirmation", Skip and manual search.
- **Shared components:** `Dropdown` change affects Admin reports and email formats; test them.
- **Route changes:** command palette, deep links (`deep-link.cjs`), tutorial steps and tests reference `/inbox`, `/coaching`, `/intelligence`, `/settings`; redirects keep links alive, tests need updating (not deleting).
- **Prefs migration:** runs once; must not override someone who later turns the mini window on.
- **Native:** tray/shortcut must read the pref from the renderer (main process does not know prefs today).
- **Needs verification:** live call, mini window and RTL/dark/390 px in the installed app; Windows.

## 11. Implementation handoff prompt

The complete, standalone prompt for the implementation agent is `docs/prompts/client-ux-round2.md` (kept in one file so it cannot drift from this report). Short starter:

> Read `docs/prompts/client-ux-round2.md` and do it, in order, one item per commit. Keep `docs/ux/UX-ROUND2-TRACKER.md` true as you go. You are finished only when `node scripts/verify-ux-round2.mjs --run-tests` prints 17/17 and the full gate is green.

## Quality-control checklist

| Check | Status |
|---|---|
| Framework and architecture inspected | Yes |
| Running app opened and explored | Yes (installed 0.7.1, background control, read-only) |
| Every main navigation section inspected | Yes, except Account (code only) |
| Every tab | Partly: Admin tabs beyond People blocked by A-08; Insights-to-be tabs inspected as separate pages |
| Window resizing, dark, RTL | Not in the app (would change owner prefs); covered by required evidence in UX2-17 |
| Live call / mini window | Owner screenshots + code; not reproduced live |
| Criticism backed by evidence | Yes; hypotheses labelled |
| IA, design system, component plan, priorities, risks, handoff | Yes |
| No app code or data changed | Yes (only these docs, the tracker and the verifier were added) |
