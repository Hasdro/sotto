# SS-405 verification: U2, U3, U5, U6 (and U1)

Run on the local harness (`scripts/verify-owner-console.mjs`): scratch database, test company
"Test — do not use", vendors and GitHub unreachable (Playwright aborts every request outside the
scratch origin; `/api/owner/github*` is intercepted). Nothing touched production.
Evidence: `node scripts/verify-owner-console.mjs --only SS-405` (log lines tagged `[SS-405]`) and
`apps/agent-worker/tests/cloud/test_stt_no_key.py`.

## U2: Report-an-issue Send, GitHub configured and unconfigured

Verdict: **not submittable when empty. No fix needed.** SS-107 already covers it.

| State | Send button |
|---|---|
| Before the config check returns (response held 1.5 s; dialog still closed) | disabled |
| While the check is pending (after clicking the bug icon) | disabled |
| Configured, check returned, Summary empty | disabled; a forced click posts nothing |
| Configured, Summary filled | enabled; one POST, intercepted (no real issue) |
| Unconfigured, Summary empty | disabled |
| Unconfigured, Summary filled | still disabled; dialog says "GitHub is not set up yet — add the repo and token in the owner console › Account › GitHub issues." |

Code: `report-issue.js:190` `blocked: () => !ready?.configured` (`ready` is `null` until the check
returns, so the button starts blocked); rule `Summary` at `report-issue.js:191`.

## U3: STT main on AssemblyAI with no AssemblyAI key

Verdict: **the stage fails. The "No key — will fail" copy stands.** Answered from code and tests;
a live call is not possible here.

- Console badge: `platform.py:706-732` `stage_key_source` returns `{"source": "missing",
  "label": "No key — will fail"}` when neither a BYO company key nor a `platform_keys` row exists;
  shown by `platform.js:233` `keySourceBadge`.
- Call path: before audio starts the app asks `POST /api/v1/stt-token/assemblyai`
  (`app.py:1599`). `store.effective_key` (`store.py:1597-1621`) finds no key, so `app.py:1617`
  raises `CloudError("no_key", "no assemblyai key is set up; ask AGN support")` (HTTP 400).
  `minter` (the vendor call) is never reached, so no STT token exists for the call.
- Owner stage test: `routes.py:276` answers `ok: false, "No key saved for this stage's provider"`.
- Proof: `tests/cloud/test_stt_no_key.py` (2 tests): default `stt` stage is `assemblyai` with
  the badge, the token request returns 400 `no_key` and the minter list stays empty, the stage
  test reports no key; saving the key clears the badge and the token is issued.

Caveat: the second stage `stt_backup` is separate; this run did not exercise the client's
fallback to it (client code, out of scope).

## U5: Setup "Test it" on the four cards

Verdict: **two cards fail on a fresh test company (expected: nothing configured), two pass.
"Test it" itself is not a check. It is a re-read of the status.**

| Card | Result | Status text |
|---|---|---|
| AI & speech provider keys | FAIL | "Providers: not set up" (Fix it → `/owner#v-providers`) |
| Private call-logs GitHub repo | FAIL | "Logs repo: not set up" (Fix it → `/owner/logs.html`) |
| Local / offline model policy | PASS | "Local models: policy ready ✓" |
| Companies & seats | PASS | "Companies: 1 Trial ✓" |

Defects found (filed here, not fixed, per the task):
1. **"Test it" tests nothing.** `setup.js:61` re-runs `load(s.id)`, which only calls
   `GET /api/owner/setup` and appends "(verified)" to whatever the status was, including
   "not set up (verified)". Observed: the only request on each click is `GET /api/owner/setup`.
   The word "verified" on a failing card is misleading.
2. **Local models card is always OK.** `setup.py:58` hard-codes `"ok": True`, so it can never
   fail and "Test it" cannot detect a problem.
3. **Providers card passes on any one key.** `setup.py:30`: `ok = provider_keys > 0`,
   while the card's default text says "Primary + backup LLM and STT connected". One unrelated key
   shows "N key(s) configured ✓".

## U6: page subtitles against source

Verdict: **no mismatch. No string changed.**

Compared the rendered text with `index.html` for all 15 console views (title and subtitle), with
each standalone page's `data-title` / `data-lead` (setup, logs, local-models, memory, coach), and
checked the company page. All 15 views and 5 standalone pages match exactly. The company page
subtitle is JS-filled (`company.js:342`, e.g. "trial · 1 / 1 seats · 0 / 1 minutes this month").

## U1: duplicate subtitle elements or a second render path

Verdict: **not reproducible. No duplicate element and no second render path exist.**

Per view: exactly one `.page-head`, one `h1`, one `.ss-lead`; no `.ss-lead` outside a page head;
standalone pages render one head from `shell.js:37-39`; the company page has one. The only DOM
rewrite of a head is `report-issue.js:95-110`, which moves the existing title and subtitle into a
`.page-head-text` wrapper and adds the bug button; it does not copy them. No cause was found; if the doubling is seen again, it needs a screenshot with the viewport width.
