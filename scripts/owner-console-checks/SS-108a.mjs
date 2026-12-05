export const id = "SS-108a";
export const title =
  "Standalone owner pages show a skeleton until their data arrives, and an error with Retry if the fetch fails";

const DELAY_MS = 1500;

// path: the page; api: the data request it makes; ready: a selector that only exists once the
// page has rendered real data for the test company.
const PAGES = [
  {
    name: "coach",
    path: "/owner/coach.html",
    api: "/api/owner/coach/companies",
    ready: "#coach-rows input.js-cap",
  },
  {
    name: "local-models",
    path: "/owner/local-models.html",
    api: "/api/owner/local-models",
    ready: "#local-models-list .row",
  },
  {
    name: "logs",
    path: "/owner/logs.html",
    api: "/api/owner/logs",
    ready: "#logs-company-list .row",
  },
  {
    name: "memory",
    path: "/owner/memory",
    api: "/api/owner/memory",
    ready: "#memoryList section.panel",
  },
  {
    name: "setup",
    path: "/owner/setup.html",
    api: "/api/owner/setup",
    ready: "#owner-setup-steps section.panel",
  },
];

export async function run({ ctx, page, assert }) {
  for (const p of PAGES) {
    const apiUrl = (url) => new URL(url).pathname === p.api;

    // 1. Delayed API: the skeleton is the first thing visible, then content replaces it.
    const delayed = async (route) => {
      await new Promise((r) => setTimeout(r, DELAY_MS));
      await route.continue();
    };
    await page.route(apiUrl, delayed);
    await page.goto(`${ctx.baseUrl}${p.path}`, { waitUntil: "domcontentloaded" });
    const skel = page.locator(".skel");
    await skel.first().waitFor({ state: "visible", timeout: 1_000 });
    assert(
      (await page.locator(p.ready).count()) === 0,
      `${p.name}: skeleton is shown before any content`,
    );
    await page.locator(p.ready).first().waitFor({ state: "visible", timeout: 10_000 });
    assert((await skel.count()) === 0, `${p.name}: skeleton is gone once the data has rendered`);
    await page.unroute(apiUrl, delayed);

    // 2. Failing API: an error line with Retry replaces the skeleton, never a spinner forever.
    const failing = (route) =>
      route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"boom"}' });
    await page.route(apiUrl, failing);
    await page.goto(`${ctx.baseUrl}${p.path}`, { waitUntil: "domcontentloaded" });
    const err = page.locator(".skel-error");
    await err.first().waitFor({ state: "visible", timeout: 10_000 });
    assert((await skel.count()) === 0, `${p.name}: skeleton is replaced by the error state`);
    const retry = err.first().getByRole("button", { name: "Retry" });
    assert((await retry.count()) === 1, `${p.name}: error state offers a Retry button`);

    // 3. Retry re-runs the same load and recovers once the API answers.
    await page.unroute(apiUrl, failing);
    await retry.click();
    await page.locator(p.ready).first().waitFor({ state: "visible", timeout: 10_000 });
    assert(
      (await page.locator(".skel, .skel-error").count()) === 0,
      `${p.name}: Retry loads the content and clears the error`,
    );
  }
}
