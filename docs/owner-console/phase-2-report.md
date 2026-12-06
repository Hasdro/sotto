# Owner console — Phase 2 report (shared foundations)

Plan: `ADMIN_PANEL_IMPLEMENTATION_AGENT_PROMPT.md` §4 Phase 2. Branch: `int/adm`. Written by the orchestrator from the helpers' reports and the Mac gate (O-06). Every task was built by a Claude helper in its own local worktree (`orc/<task>`), reviewed and merged with `--no-ff` (O-18: these tasks need the Chromium harness on the Mac). Waves were set by shared files (O-21); before an ADM change to a file SEC also changes, `int/adm` first took `int/sec`'s head (O-25: `74b70e6`, `f168da3`).

## Results

| Task | Branch | What changed | Evidence | Status |
|---|---|---|---|---|
| SS-201 stats cleanup | `orc/adm-p2-stats` | dead p95 mean (`AVG(p95_ms)`, `p95_avg_ms`, JS fallback) removed; Overview tiles labelled "Calls · <Mon YYYY>" (UTC month), "Speed p95 · last 30 days" with a keyboard/screen-reader reachable definition; Companies header "Speed p95 · 30 days"; company "Recent calls (N) · last 50 calls" | `test_owner_stats_attention.py`; `SS-201.mjs` (Overview = Companies = API value) | merged |
| SS-202 hash routing | `orc/adm-p2-routing` | real `#v-*` routing: restore on load, unknown falls back, no history growth | `SS-202.mjs` | merged |
| SS-203 shared selector + override | `orc/adm-p2-selector` | `owner/selector.js` (searchable picker) and `owner/override.js` (per-user override) used by platform, company, logs and local-models pages | owner tests; `SS-203.mjs` | merged |
| SS-204 one data-centre list | `orc/adm-p2-dc` | `owner/datacentres.js` holds the 9 codes once (US first, then alphabetical) and fills all three pickers; inline lists deleted | `datacentres.test.cjs`; `test_owner_datacentres.py`; `SS-204.mjs` | merged |
| SS-205 bug reports | `orc/adm-p2-bugs` | one Title Case status list (checked against `store.BUG_STATUSES` by pytest); location, screenshot and GitHub links stay visible while editing | `test_owner_slice_2b1.py`, `test_signup_otp_github_bugs.py`; `SS-205.mjs` | merged |
| SS-206 audit log | `orc/adm-p2-audit` | toggle label built from the server's hidden-action list; "N shown · H hidden"; action dropdown from a distinct-values query (exact match); IPs masked in the UI with per-row reveal; epoch-ms details shown as dates | `test_owner_audit_filters.py`; `SS-206.mjs` | merged |
| SS-207 provider "Works" | `orc/adm-p2-providers` | saving a key runs the same vendor test as Test (a failed test never un-saves); each row states Works / Failed / Not verified, the method in plain words and the date; Rotate confirms the 20-minute window; BYO sub-line truthful | `test_owner_providers.py`; `SS-207.mjs` (vendor calls mocked) | merged |
| SS-208 shared shell + one Report-an-issue dialog | `orc/adm-p2-shell` | `owner/shell.js` renders the back link (top-left), header and skeleton on Setup, Call logs, Local models, Style memory and Voice coach; one serving path (the `owner_page` allowlist; coach.py and memory.py no longer serve pages, every URL unchanged, `/owner/memory` kept by an alias); `owner/report-issue.js` builds the one dialog used by the console and the company page (same POST contract) | `test_owner_shell.py`; `SS-208.mjs` (GitHub intercepted) | merged |

## Gate

Mac, `int/adm` `9253788` → `4305999`, 6 Dec 2026. Round 1 failed on one item, fixed in round 2.

| Check | Result |
|---|---|
| `pnpm typecheck` (TS + mypy strict) | ok (round 1: one mypy error in `test_owner_shell.py`, `base_url` type → `4305999`) |
| `pnpm lint` (biome + ruff + check-boundaries) | ok |
| worker pytest + coverage | 1285 passed, 91% (floors ok) |
| app jest | 860 passed |
| ui / engine / shared / supabase fn | 130 + 195 / 214 / 36 / 12 passed |
| desktop `npm test` | ok |
| `pnpm gen` | clean diff |
| web export + bundle | 671 KB / 700 KB |
| replay (`int/sec` live-path changes are merged here) | p50 717 / p95 1115 ms, R4 0 |
| `pnpm a11y` | 106 page checks, 0 serious |
| gitleaks | no leaks |
| no added skips or suppressions | ok |
| `pnpm verify:owner` (all checks) | 18/18 PASS: SS-002, SS-101–SS-107, SS-108a, SS-108b, SS-201–SS-208 |

## Notes for later phases and for the owner

- SS-204: `#dcDc` now defaults to US (was EU), as D7 decides. Before deploying, check Zoho clients › Per data centre in production for a secret stored under `eu` by the old default; do not re-target it silently.
- SS-207: saving a provider key now calls the vendor once (the test). Deepgram and ElevenLabs have no test address and show "Not verified". `tests/cloud/conftest.py` fakes `app.list_models` for every cloud test so no test reaches a vendor.
- SS-201: Recent calls shows the latest 50 calls (the query has no day window); the JS label constant must follow the `LIMIT` in `store.py`.
- SS-205: "Reported from:" was already added once (only by `github.issue_markdown`); closed with an end-to-end test, no code removed.
- SS-206: the action filter gained an optional `exact=1` parameter (the default prefix match is unchanged). `zoho.fields.read` is not hidden by the toggle, and the label says exactly what is hidden.
- SS-208: the five standalone pages answer 200 on the owner host without the owner cookie (as before); the data APIs they call enforce it (tested per page). Style memory and Voice coach scripts are now served as `text/javascript`.
- SS-203: company pickers `#promptCompany` / `#ovrCompany` stay native until SS-304 / SS-306; company Templates is a checklist (SS-308).
