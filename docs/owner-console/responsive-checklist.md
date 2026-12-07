# Owner console responsive checklist (SS-404)

Checked in Chromium by `scripts/owner-console-checks/SS-404.mjs` at 768x1024 and 390x844 on the local test company. Per page and width it asserts: no horizontal document scroll, and every visible button, link, field and checkbox is at least 24 px, inside the viewport and not covered by another element after scrolling it into view. Severity: P0 content or control unreachable; P1 control unusable (clipped, overlapped, under 24 px) or forced page scroll; P2 cosmetic.

Screenshots are written by the harness to `<temp dir>/shots/` (run `node scripts/verify-owner-console.mjs --only SS-404 --keep` to keep them). They are not committed. Name pattern: `SS-404-<page>-<width>.png`.

## Fixes (all in `owner.css`)

- Checkbox and radio inputs 20 px -> 24 px; labels that wrap one are flex rows with a 28 px minimum height (P1, every page).
- `summary` elements get a 24 px minimum height (P1: audit JSON details, prompt payload preview).
- Sidebar footer links (`.who a`) 18 px -> 28 px minimum height (P1, 768 px).
- At 899 px and below the footer links, Take the tour and Sign out form one strip that scrolls sideways; before, the five links were squeezed to 15-23 px wide (P1, 390 px).
- At 520 px and below the top bar is no longer sticky (it was about 20 percent of the screen) and buttons inside the main area may wrap and shrink to the screen: the company Delete button was 466 px wide and forced a page scroll to 507 px (P1, company page, 390 px).
- Features entitlement matrix: the pinned name column is 11rem at 899 px and below and 7.5rem at 520 px and below, so the checkboxes beside it are not covered (P1).
- Take the tour at 1280x900 (SS-103 note): the footer now fits, with the section list shrinking and scrolling before the footer does; nav buttons are 34 px on desktop.
- Call logs and Local models: the column header strip (SS-312) and the rows share one grid; at 520 px and below the strip is hidden and each cell keeps its own label.

## Results

| Page / view | 768 | 390 | What broke | Status | Screenshots |
|---|---|---|---|---|---|
| Console: overview | P1 -> OK | P1 -> OK | Footer links under 24 px (768); 20 px checkboxes/summary where present | Fixed (P1) | SS-404-view-overview-768.png, SS-404-view-overview-390.png |
| Console: companies | P1 -> OK | P1 -> OK | Footer links under 24 px; search field measured via its pill (OK) | Fixed (P1) | SS-404-view-companies-768.png, SS-404-view-companies-390.png |
| Console: signups | P1 -> OK | P1 -> OK | Footer links under 24 px (768); 20 px checkboxes/summary where present | Fixed (P1) | SS-404-view-signups-768.png, SS-404-view-signups-390.png |
| Console: spend | P1 -> OK | P1 -> OK | Footer links under 24 px (768); 20 px checkboxes/summary where present | Fixed (P1) | SS-404-view-spend-768.png, SS-404-view-spend-390.png |
| Console: providers | P1 -> OK | P1 -> OK | Footer links under 24 px (768); 20 px checkboxes/summary where present | Fixed (P1) | SS-404-view-providers-768.png, SS-404-view-providers-390.png |
| Console: routing | P1 -> OK | P1 -> OK | Footer links under 24 px (768); 20 px checkboxes/summary where present | Fixed (P1) | SS-404-view-routing-768.png, SS-404-view-routing-390.png |
| Console: routingjob | P1 -> OK | P1 -> OK | Footer links under 24 px (768); 20 px checkboxes/summary where present | Fixed (P1) | SS-404-view-routingjob-768.png, SS-404-view-routingjob-390.png |
| Console: prompts | P1 -> OK | P1 -> OK | Footer links under 24 px (768); 20 px checkboxes/summary where present | Fixed (P1) | SS-404-view-prompts-768.png, SS-404-view-prompts-390.png |
| Console: engine | P1 -> OK | P1 -> OK | Footer links under 24 px (768); 20 px checkboxes/summary where present | Fixed (P1) | SS-404-view-engine-768.png, SS-404-view-engine-390.png |
| Console: health | P1 -> OK | P1 -> OK | Footer links under 24 px (768); 20 px checkboxes/summary where present | Fixed (P1) | SS-404-view-health-768.png, SS-404-view-health-390.png |
| Console: features | P1 -> OK | P1 -> OK | Pinned name column covered the checkboxes; 20 px checkboxes | Fixed (P1) | SS-404-view-features-768.png, SS-404-view-features-390.png |
| Console: zoho | P1 -> OK | P1 -> OK | Footer links under 24 px (768); 20 px checkboxes/summary where present | Fixed (P1) | SS-404-view-zoho-768.png, SS-404-view-zoho-390.png |
| Console: bugs | P1 -> OK | P1 -> OK | Footer links under 24 px (768); 20 px checkboxes/summary where present | Fixed (P1) | SS-404-view-bugs-768.png, SS-404-view-bugs-390.png |
| Console: audit | P1 -> OK | P1 -> OK | Footer links under 24 px (768); 20 px checkboxes/summary where present | Fixed (P1) | SS-404-view-audit-768.png, SS-404-view-audit-390.png |
| Console: account | P1 -> OK | P1 -> OK | Footer links under 24 px (768); 20 px checkboxes/summary where present | Fixed (P1) | SS-404-view-account-768.png, SS-404-view-account-390.png |
| Company page: home (all sections on one page) | P1 -> OK | P1 -> OK | Delete button forced 507 px page width at 390; 20 px checkboxes, summary | Fixed (P1) | SS-404-company-home-768.png, SS-404-company-home-390.png |
| Company page: #sec-plan | OK | OK | Sections share the page; width checked per anchor | OK | SS-404-company-home-768.png, SS-404-company-home-390.png |
| Company page: #sec-users | OK | OK | Sections share the page; width checked per anchor | OK | SS-404-company-home-768.png, SS-404-company-home-390.png |
| Company page: #sec-integrations | OK | OK | Sections share the page; width checked per anchor | OK | SS-404-company-home-768.png, SS-404-company-home-390.png |
| Company page: #sec-models | OK | OK | Sections share the page; width checked per anchor | OK | SS-404-company-home-768.png, SS-404-company-home-390.png |
| Company page: #sec-engine | OK | OK | Sections share the page; width checked per anchor | OK | SS-404-company-home-768.png, SS-404-company-home-390.png |
| Company page: #sec-devices | OK | OK | Sections share the page; width checked per anchor | OK | SS-404-company-home-768.png, SS-404-company-home-390.png |
| Company page: #sec-calls | OK | OK | Sections share the page; width checked per anchor | OK | SS-404-company-home-768.png, SS-404-company-home-390.png |
| Company page: #sec-audit | OK | OK | Sections share the page; width checked per anchor | OK | SS-404-company-home-768.png, SS-404-company-home-390.png |
| Company page: #sec-danger | OK | OK | Sections share the page; width checked per anchor | OK | SS-404-company-home-768.png, SS-404-company-home-390.png |
| Page: setup | OK | OK | none | OK | SS-404-page-setup-768.png, SS-404-page-setup-390.png |
| Page: logs | P1 -> OK | P1 -> OK | Header strip not aligned with rows; checkbox 20 px | Fixed (P1) | SS-404-page-logs-768.png, SS-404-page-logs-390.png |
| Page: local-models | P1 -> OK | P1 -> OK | Header strip not aligned with rows; checkbox 20 px | Fixed (P1) | SS-404-page-local-models-768.png, SS-404-page-local-models-390.png |
| Page: memory | P1 -> OK | P1 -> OK | 20 px checkbox / search pill measure (checkbox fixed) | Fixed (P1) | SS-404-page-memory-768.png, SS-404-page-memory-390.png |
| Page: coach | P1 -> OK | P1 -> OK | 20 px checkbox / search pill measure (checkbox fixed) | Fixed (P1) | SS-404-page-coach-768.png, SS-404-page-coach-390.png |
| Tour dialog | OK | OK | none (buttons inside viewport) | OK | SS-404-tour-dialog-768.png, SS-404-tour-dialog-390.png |
| Sidebar Take the tour at 1280x900 | OK | n/a | Button was at y 1058 of 900 | Fixed (P1) | n/a |

## Known issues (P2, left as is)

- Features matrix at 390 px: feature name and its description run together in the pinned column (`Card ratingsHelpful / not helpful...`). Needs HTML: wrap the name in a block element or add a line break between the name and `span.meta`.
- Local models page title wraps to three lines next to its lead text at 768 px (page-head is a two-column flex). Cosmetic.
- The console section strip and footer strip scroll sideways at 899 px and below with the scrollbar hidden; there is no overflow cue. Cosmetic.
- Wide tables (Companies, Features, Audit, Health, Spend, devices and calls on the company page) scroll sideways inside their own box at 390 px; the page does not scroll. Usable, not redesigned.
- Wrapped long button labels at 390 px stay pill-shaped. Cosmetic.

## Needs HTML

None for P0/P1. The one P2 above that needs HTML is the Features matrix name/description separation.
