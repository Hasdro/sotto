export const id = "SS-403";
export const title =
  "Grammar: no '(s)' and no '1 <plural>' on any console view, the company page or the standalone pages";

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

const BAD = [
  [/\w\((s|es|ies)\)/, "optional plural in brackets"],
  [
    /(?<![=\w])1 (?!is\b|as\b|has\b|was\b|plus\b|less\b|class\b)[A-Za-z]{3,}s\b/,
    "1 followed by a plural noun",
  ],
  [/\b1 (companies|policies|entries|categories|summaries)\b/i, "1 followed by a -ies plural"],
];

export async function run({ ctx, page, assert }) {
  const problems = [];
  await sweep(ctx, page, async (label, text) => {
    for (const [re, what] of BAD) {
      const m = text.match(re);
      if (m) {
        const near = text.slice(Math.max(0, m.index - 60), m.index + 60).replace(/\s+/g, " ");
        problems.push(`${label}: "${m[0]}" (${what}) near "${near}"`);
      }
    }
  });
  assert(problems.length === 0, `grammar problems:\n  ${problems.join("\n  ")}`);

  // The helper, as loaded on the page.
  await page.goto(`${ctx.baseUrl}/owner`);
  await page.locator("#app").waitFor({ state: "visible", timeout: 10_000 });
  const words = await page.evaluate(() => [0, 1, 2].map((n) => plural(n, "company", "companies")));
  assert(words.join() === "companies,company,companies", `plural gave ${words.join()}`);
}
