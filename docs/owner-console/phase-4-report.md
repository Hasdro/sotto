# Owner console — Phase 4 report (copy, polish, verification)

Plan: `ADMIN_PANEL_IMPLEMENTATION_AGENT_PROMPT.md` §4 Phase 4. Branch: `int/adm`. Written by the orchestrator from the helpers' reports and the Mac gate (O-06). Every task was built by a Claude helper in its own local worktree (`orc/<task>`), reviewed and merged with `--no-ff` (O-18: these tasks need the Chromium harness on the Mac; O-27: no farm job until the Neon model name is confirmed). Waves were set by shared files: SS-401 and SS-402/403 both edit every owner page script, so they ran one after the other, and only after the security track's shared owner module (RED-03) was merged into `int/adm` (O-25).

## Results

| Task | Branch | What changed | Evidence | Status |
|---|---|---|---|---|
| SS-404 Responsive at 768 and 390 px | `orc/adm-p4-responsive` | `owner.css` only: 24 px minimum targets (checkboxes, radios, `summary`, footer links), the footer links and the two buttons form one sideways strip at 899 px and below, the top bar stops being sticky at 520 px and below, long button labels wrap, the Features matrix name column is pinned at 11rem / 7.5rem so the checkboxes stay reachable, and the SS-312 header strips share one grid with their rows. "Take the tour" is reachable at 1280×900 without scrolling the sidebar (Phase 1 note). | `SS-404.mjs` (every console view, the company page and the standalone pages at 768×1024 and 390×844: no horizontal page scroll, every control ≥ 24 px and clickable); `docs/owner-console/responsive-checklist.md` with screenshots | merged |
| SS-405 Verification runs (U2, U3, U5, U6) | `orc/adm-p4-verify` | No product code. `docs/owner-console/verification-u2-u3-u5-u6.md` answers each question from a run. U2: Send stays disabled before and during the GitHub config check, with an empty summary, and when GitHub is not set up. U3: a stage with no key fails (`POST /api/v1/stt-token/assemblyai` → 400 `no_key`; the owner stage test reports "No key — will fail"). U5: three defects filed, not fixed (see notes). U6: every subtitle matches its source; U1 not reproducible. | `SS-405.mjs`; `test_stt_no_key.py` | merged |
| SS-402 One timestamp format | `orc/adm-p4-format` | New `owner/format.js` (`fmtTime`, `fmtTimeWithAgo`, `plural`), loaded after `shared.js` on every page. Every timestamp reads "04 Dec 2026, 21:40 GST" (Asia/Dubai); a relative time appears only in brackets after it. | `format.test.cjs` (summer, winter, midnight rollover in Dubai, plural 0/1/2); `SS-402.mjs` scans visible text on every view and page | merged |
| SS-403 Grammar and pluralisation | `orc/adm-p4-format` | One `plural` helper wherever a count is shown; no "(s)" and no "1 <plural>" left, including four server-built strings in `owner/routes.py` and `owner/setup.py`. | `SS-403.mjs` | merged |
| SS-401 Human labels + glossary | `orc/adm-p4-labels` | A naming registry is data, not code: `seed/registry.json` (32 features in 4 groups, 23 prompts, 20 engine settings, stage parameters and prompt settings), served owner-only by `GET /api/owner/registry`. `owner/labels.js` shows the human name with a one-line description and the raw key as 12 px grey subtext on Features, Prompt studio, Live AI & Engine, Voice coach and the Audit log. The 32-name JS map moved into the registry and was deleted. New `glossary.html` (the SS-208 shell) explains every D-code and R-code shown on a page, and each code links to its entry. | `test_owner_registry.py` (every feature in the catalog, every prompt key in `seed/prompts`, every engine setting key has an entry; owner-only); `labels.test.cjs`; `SS-401.mjs` (no visible row label equals a raw key; every code shown links to an existing glossary entry) | merged |

## Cross-track merges in this phase

- `int/sec` `da80333` → `982bd4e`: the security track's shared owner module (`owner/shared.js`, RED-03) is loaded first on every page; the console's own shared scripts (`report-issue.js`, `confirm.js`, `override.js`, `shell.js`) now use its helpers, so `$`, `h`, `toast`, `api` and `attachIssueShot` are each defined once. Merge fix: after the SMTP preset (RED-06) fills the server field, an `input` event is fired so the console's validation and Save bar see it.
- `int/sec` `7a43fa2` → `98acb26`: `cloud/store.py` became a facade over `cloud/repositories/*` (ARCH-02). The console's own `store.py` changes (SS-201 Companies p95, SS-206 audit filters) were re-applied in `repositories/companies.py`; its `owner/platform.py` changes (SS-101, SS-102) merged in place.
- `int/sec` `5e4a9c2` → `484a54a`: a test-only typing fix for Python 3.12/3.13.

## Gate

Mac, `int/adm` `2ed30f4`, 7 Dec 2026. Green on the first run.

| Check | Result |
|---|---|
| `pnpm typecheck` (TS + mypy strict; mypy also as Python 3.12 and 3.13) | ok, no issues in 335 files |
| `pnpm lint` (biome + ruff) + `scripts/check-boundaries.sh` | ok |
| worker pytest + coverage | 1446 passed, 91% (floors ok) |
| app jest | 896 passed |
| ui / engine / shared / supabase fn | 130 + 195 / 242 / 36 / 12 passed |
| desktop `npm test` | 44/44 |
| `pnpm gen` | clean, whole tree |
| web export + bundle | 672 KB / 700 KB |
| `pnpm a11y` | 106 page checks, 0 serious or critical |
| replay (synthetic) | 28 cards, p50 717 / p95 1115 ms, R4 0, R2 drill PASS |
| gitleaks | no leaks |
| no added skips or suppressions | ok |
| `pnpm verify:owner` (all checks) | 35/35 PASS: SS-002, SS-101–SS-107, SS-108a, SS-108b, SS-201–SS-208, SS-301–SS-312, SS-401–SS-405 |

## Notes for later phases and for the owner

- SS-405 U5 defects (filed, not fixed — the spec says file them): Setup's "Test it" runs no check (it re-reads `GET /api/owner/setup` and adds "(verified)", even to a failing card, `setup.js`); the Local models card can never fail (`ok=True`, `setup.py`); the Providers card passes on any one key while saying "Primary + backup LLM and STT connected" (`setup.py`).
- SS-404 P2 items left as is: Features matrix at 390 px runs the feature name into its description (needs an HTML change); Local models title wraps to three lines at 768 px; the sideways strips have no overflow cue; wide tables scroll inside their own box at 390 px; wrapped long button labels stay pill-shaped.
- SS-402: day labels on the 30-day chart, the seed price date ("checked 2026-11-14") and schedule text ("Daily 08:00") are not timestamps and keep their format.
- SS-403: the plan's two examples ("1 company(s)", "1 companies loaded.") were already gone; `SS-308.mjs` now expects "Create 4 missing fields on Deals" (the copy this task changes).
- SS-401: the plan's "13 of 32 feature names" was already 32 in code; the Voice coach subtitle and Audit epoch dates were already fixed (SS-206). D-064, D-068 and D-095 now appear only in code comments but stay in the glossary; D-082 and R4, shown but not listed in the plan, were added. Codes in index.html subtitles become links when the page loads (SS-405 compares rendered subtitles with the HTML source). Not covered: route and routing-job audit details still start with the raw stage id (stages are not in the registry), and codes inside short-lived toasts are not links. Models keep their catalogue names (R6 keeps model names in `seed/models`).
