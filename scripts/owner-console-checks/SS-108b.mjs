export const id = "SS-108b";
export const title =
  "Every console view shows a skeleton until its data arrives, and an error with Retry if the load fails";

const DELAY_MS = 1500;

// view: nav button data-view; fail: the API path whose failure must surface the error state;
// ready: a selector that only has content once the view rendered data for the test company.
// The Account view's three loaders catch their own errors (they print the message in place),
// so it is checked for the skeleton only.
const VIEWS = [
  { view: "overview", fail: "/api/owner/stats", ready: "#kpis .kpi" },
  { view: "companies", fail: "/api/owner/companies", ready: "#companies tbody tr" },
  { view: "features", fail: "/api/owner/features", ready: "#kills tbody tr" },
  { view: "providers", fail: "/api/owner/providers", ready: "#providers tbody tr" },
  { view: "routing", fail: "/api/owner/providers", ready: "#routing tbody tr" },
  { view: "routingjob", fail: "/api/owner/routing-job", ready: "#v-routingjob h2" },
  { view: "spend", fail: "/api/owner/spend", ready: "#spend tbody tr" },
  { view: "prompts", fail: "/api/owner/prompts", ready: "#promptKey option" },
  { view: "engine", fail: "/api/owner/engine-defaults", ready: "#v-engine .panel h2" },
  { view: "health", fail: "/api/owner/health", ready: "#health tbody tr" },
  { view: "zoho", fail: "/api/owner/zoho/clients", ready: "#dcList > *" },
  { view: "signups", fail: "/api/owner/signups", ready: "#hookUrl:not(:empty)" },
  { view: "bugs", fail: "/api/owner/bug-reports", ready: "#bugs tbody tr" },
  { view: "audit", fail: "/api/owner/audit", ready: "#audit tbody tr" },
  { view: "account", fail: null, ready: "#zohoState:not(:text-is('Loading…'))" },
];

export async function run({ ctx, page, assert }) {
  await page.addInitScript(() => localStorage.setItem("sotto.adminTourDone", "1"));
  const isApi = (url) => {
    const p = new URL(url).pathname;
    return p.startsWith("/api/owner/") && p !== "/api/owner/me";
  };
  const delayed = async (route) => {
    await new Promise((r) => setTimeout(r, DELAY_MS));
    await route.continue();
  };

  for (const v of VIEWS) {
    const sec = page.locator(`#v-${v.view}`);
    const skel = sec.locator(".skel");
    const ready = page.locator(v.ready).first();

    // Start from a loaded console, then switch to the view with every API answer delayed.
    await page.goto(`${ctx.baseUrl}/owner`);
    await page.locator("#kpis .kpi").first().waitFor({ state: "attached", timeout: 10_000 });
    if (v.view !== "overview") {
      await page.route(isApi, delayed);
      await page.locator(`button[data-view="${v.view}"]`).click({ force: true });
    } else {
      // Revisit: leave Overview, then come back with the API delayed.
      await page.locator('button[data-view="companies"]').click({ force: true });
      await page.route(isApi, delayed);
      await page.locator('button[data-view="overview"]').click({ force: true });
    }
    await skel.first().waitFor({ state: "visible", timeout: 1_000 });
    assert(
      (await ready.isVisible()) === false,
      `${v.view}: no stale or blank content while loading`,
    );
    await ready.waitFor({ state: "visible", timeout: 10_000 }).catch(async () => {
      await ready.waitFor({ state: "attached", timeout: 1_000 });
    });
    await skel.first().waitFor({ state: "detached", timeout: 10_000 });
    assert((await skel.count()) === 0, `${v.view}: skeleton is gone once the data has rendered`);
    assert(
      (await sec.locator(".skel-error").count()) === 0,
      `${v.view}: no error state after a successful load`,
    );
    await page.unroute(isApi, delayed);

    if (!v.fail) continue;

    // Failing API: an error line with Retry replaces the skeleton, never a spinner forever.
    const failing = (route) => {
      if (new URL(route.request().url()).pathname === v.fail)
        return route.fulfill({
          status: 500,
          contentType: "application/json",
          body: '{"error":"boom"}',
        });
      return route.continue();
    };
    await page.goto(`${ctx.baseUrl}/owner`);
    await page.locator("#kpis .kpi").first().waitFor({ state: "attached", timeout: 10_000 });
    if (v.view === "overview") {
      await page.locator('button[data-view="companies"]').click({ force: true });
    }
    await page.route(isApi, failing);
    await page.locator(`button[data-view="${v.view}"]`).click({ force: true });
    const err = sec.locator(".skel-error");
    await err.first().waitFor({ state: "visible", timeout: 10_000 });
    assert((await skel.count()) === 0, `${v.view}: skeleton is replaced by the error state`);
    const retry = err.first().getByRole("button", { name: "Retry" });
    assert((await retry.count()) === 1, `${v.view}: error state offers a Retry button`);

    // Retry re-runs the same load and recovers once the API answers.
    await page.unroute(isApi, failing);
    await retry.click({ force: true });
    await ready.waitFor({ state: "attached", timeout: 10_000 });
    await skel
      .first()
      .waitFor({ state: "detached", timeout: 10_000 })
      .catch(() => {});
    assert(
      (await sec.locator(".skel, .skel-error").count()) === 0,
      `${v.view}: Retry loads the content and clears the error`,
    );
    assert(
      (await ready.isVisible()) || v.view === "prompts",
      `${v.view}: content is visible again`,
    );
  }
}
