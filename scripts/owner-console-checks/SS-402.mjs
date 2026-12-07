export const id = "SS-402";
export const title =
  "One timestamp format everywhere: Asia/Dubai, absolute '04 Dec 2026, 21:40 GST', relative only in brackets after it";

const VIEWS = [
  "overview",
  "companies",
  "signups",
  "spend",
  "providers",
  "routing",
  "routingjob",
  "prompts",
  "engine",
  "health",
  "features",
  "zoho",
  "bugs",
  "audit",
  "account",
];
const PAGES = [
  "/owner/setup.html",
  "/owner/logs.html",
  "/owner/local-models.html",
  "/owner/memory",
  "/owner/coach.html",
];
const TOUR_KEY = "sotto.adminTourDone";

// Calls visit(label) once per console view, the company page and each standalone page, after the
// page's skeleton has cleared. visit receives the visible text of what is on screen.
async function sweep(ctx, page, visit) {
  await page.addInitScript((k) => localStorage.setItem(k, "1"), TOUR_KEY);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${ctx.baseUrl}/owner`);
  await page.locator("#app").waitFor({ state: "visible", timeout: 10_000 });
  for (const view of VIEWS) {
    await page.evaluate(
      (v) => document.querySelector(`.tabs button[data-view="${v}"]`).click(),
      view,
    );
    await page.locator(`#v-${view}`).waitFor({ state: "visible", timeout: 10_000 });
    await page
      .locator(`#v-${view} > .skel`)
      .waitFor({ state: "detached", timeout: 10_000 })
      .catch(() => {});
    await page.waitForTimeout(300);
    await visit(`view ${view}`, await page.locator(`#v-${view}`).innerText());
  }
  await page.goto(`${ctx.baseUrl}/owner/company.html?id=${ctx.testCompanyId}`);
  await page.locator("#page").waitFor({ state: "visible", timeout: 10_000 });
  await page.waitForTimeout(800);
  await visit("company page", await page.locator("#page").innerText());
  for (const path of PAGES) {
    await page.goto(`${ctx.baseUrl}${path}`);
    await page.locator("main").first().waitFor({ state: "visible", timeout: 10_000 });
    await page
      .locator(".skel")
      .first()
      .waitFor({ state: "detached", timeout: 10_000 })
      .catch(() => {});
    await page.waitForTimeout(300);
    await visit(`page ${path}`, await page.locator("main").first().innerText());
  }
}

const GOOD = /\d{2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2} GST/g;
// What a stray timestamp looks like once the good ones are removed.
const STRAY = [
  /\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b/, // 04/12/2026
  /\b\d{4}-\d{2}-\d{2}\b/, // 2026-12-04
  /\b\d{1,2},? [A-Z][a-z]{2,8},? \d{4}\b/, // 4 Dec 2026 without the time
  /\b[A-Z][a-z]{2,8} \d{1,2},? \d{4}\b/, // Dec 4, 2026
  /\b\d{1,2}:\d{2}(:\d{2})?\s?([AP]M)?\b/i, // a clock time outside the format
];

export async function run({ ctx, page, assert }) {
  const problems = [];
  let good = 0;
  let onAudit = 0;
  await sweep(ctx, page, async (label, text) => {
    const found = text.match(GOOD) ?? [];
    good += found.length;
    if (label === "view audit" || label === "company page") onAudit += found.length;
    // Not timestamps: the seed-price "checked" date label and the daily-summary schedule text.
    const rest = text
      .replace(GOOD, " ")
      .replace(/checked \d{4}-\d{2}-\d{2}/g, " ")
      .replace(/Daily \d{2}:\d{2} summary/g, " ");
    for (const re of STRAY) {
      const m = rest.match(re);
      if (m) problems.push(`${label}: "${m[0]}"`);
    }
    // A relative time is only allowed right after the absolute one, in brackets.
    for (const m of text.matchAll(/\b(just now|\d+ (min|h|days?) ago)\b/g)) {
      const before = text.slice(Math.max(0, m.index - 3), m.index);
      if (!before.endsWith("("))
        problems.push(`${label}: relative time without its date: "${m[0]}"`);
    }
  });
  assert(problems.length === 0, `timestamps outside the one format:\n  ${problems.join("\n  ")}`);
  assert(
    good > 0,
    "at least one timestamp in the one format was found (the audit log has the sign-in)",
  );
  assert(onAudit > 0, "the Audit log or the company page shows a timestamp in the one format");

  // The helpers themselves, as loaded on the page.
  await page.goto(`${ctx.baseUrl}/owner`);
  await page.locator("#app").waitFor({ state: "visible", timeout: 10_000 });
  const sample = await page.evaluate(() => ({
    t: fmtTime(Date.UTC(2026, 11, 4, 17, 40)),
    w: fmtTimeWithAgo(Date.now() - 9 * 86400000),
  }));
  assert(sample.t === "04 Dec 2026, 21:40 GST", `fmtTime on the page gave "${sample.t}"`);
  assert(
    /^\d{2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2} GST \(9 days ago\)$/.test(sample.w),
    `fmtTimeWithAgo gave "${sample.w}"`,
  );
}
