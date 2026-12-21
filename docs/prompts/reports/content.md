1 Status: done (all brief points met; one small extra file touched, see line 9)
2 Branch: phase9/content @ a1aa966 (report commit follows on top)
3 Changed: Claude Lab vertical (no prices/dates) in seed/verticals/agn-it-services.yaml plus 26 playbook entries in agn-it-services-playbook.yaml (price, date, venue, seats, funnel); zylker.yaml renamed; add-verticals now idempotent add/update of verticals and playbook (no deletes); new rename-company command; Zylker renamed in owned files; D-161 and D-162 written
4 Tests: pytest 1526 passed (one facade test failed on upsert_seed, fixed, rerun green); pnpm test exit 0; typecheck, lint, check-boundaries ok; owned-files zylker grep empty
5 Evidence: docs/evidence/phase9/agn-round/content/ (verification.txt, 6 screenshots: owner companies and audit, app verticals list, Claude Lab edit, playbook, call picker)
6 Decisions: D-161 (Claude Lab content, repeatable update, no migration), D-162 (rename policy, ids and history keep Zylker)
7 Source gaps: no payment link or venue street address or parking note; dates have no year (read as 2026 from the header); funnel numbers are marked estimates; one objection row says AED 199 against AED 99 elsewhere (treated as typo); objection rows "I am busy" and "Its expensive" are unfinished notes; no Bring-a-Friend or invite details beyond the doc; seats-left count not given
8 us3 commands, in order: cd to the server app dir, then (a) python -m sotto_worker.cloud rename-company --from "Zylker" --to "AGN IT Services" (b) python -m sotto_worker.cloud add-verticals --company "AGN IT Services" (c) rerun both; expect "no change" and "0 added, 0 updated" (take a DB backup first)
9 Outside owned list: apps/agent-worker/sotto_worker/cloud/store.py (3-line upsert_seed facade method required by test_repositories); no schema migration
10 Next: release worker merges phase9/content, runs line 8 on us3, then renames leftover Zylker in apps/app, packages, desktop, owner/**, scripts; no blockers
