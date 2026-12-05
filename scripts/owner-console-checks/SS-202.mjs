export const id = "SS-202";
export const title = "Hash routing on #v-*: restore on load, unknown falls back, no history growth";

async function freshPage(ctx, page) {
  const browser = page.context().browser();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const url = new URL(ctx.baseUrl);
  await context.addCookies([
    {
      name: "sotto_owner",
      value: ctx.cookieHeader.slice("sotto_owner=".length),
      domain: url.hostname,
      path: "/",
    },
  ]);
  return { context, page: await context.newPage() };
}

export async function run({ ctx, page: harnessPage, assert }) {
  const ready = async (p, view) => {
    await p.locator("#app").waitFor({ state: "visible", timeout: 10_000 });
    await p.locator(`#v-${view}`).waitFor({ state: "visible", timeout: 10_000 });
    await p
      .locator(`#v-${view} > .skel`)
      .waitFor({ state: "detached", timeout: 10_000 })
      .catch(() => {});
  };
  const visibleViews = (p) =>
    p.evaluate(() =>
      [...document.querySelectorAll(".view")].filter((s) => !s.hidden).map((s) => s.id),
    );
  const { context, page } = await freshPage(ctx, harnessPage);
  try {
    // 1. A deep link opens that view; a first-ever load (tour not done) stays on it.
    await page.goto(`${ctx.baseUrl}/owner#v-spend`);
    await ready(page, "spend");
    await page.waitForTimeout(1200);
    assert(
      (await visibleViews(page)).join() === "v-spend",
      "#v-spend opens Spend only (first-ever load)",
    );
    assert((await page.locator("#tourDialog[open]").count()) === 0, "tour does not open over it");
    assert(
      (await page.evaluate(() => location.hash)) === "#v-spend",
      "the hash stays #v-spend after the tour window",
    );

    // 2. Reload on every nav view restores it; show() writes the hash.
    const views = await page.$$eval(".tabs button", (bs) => bs.map((b) => b.dataset.view));
    assert(views.length >= 10, `found the nav views (${views.length})`);
    for (const view of views) {
      await page.locator(`.tabs button[data-view="${view}"]`).dispatchEvent("click");
      await ready(page, view);
      assert(
        (await page.evaluate(() => location.hash)) === `#v-${view}`,
        `clicking ${view} writes #v-${view}`,
      );
      await page.reload();
      await ready(page, view);
      assert((await visibleViews(page)).join() === `v-${view}`, `reload restores ${view}`);
      assert(
        (await page.locator(`.tabs button[data-view="${view}"]`).getAttribute("aria-current")) ===
          "page",
        `${view} nav item is current after reload`,
      );
    }

    // 3. Unknown hash falls back to Overview.
    await page.goto("about:blank");
    await page.goto(`${ctx.baseUrl}/owner#v-nope`);
    await ready(page, "overview");
    assert((await visibleViews(page)).join() === "v-overview", "#v-nope opens Overview");

    // 4. A view URL in a fresh page opens that view.
    const fresh = await context.newPage();
    await fresh.goto(`${ctx.baseUrl}/owner#v-audit`);
    await ready(fresh, "audit");
    assert((await visibleViews(fresh)).join() === "v-audit", "view URL in a new tab opens it");
    await fresh.close();

    // 5. Five switches do not grow history.
    await page.goto("about:blank");
    await page.goto(`${ctx.baseUrl}/owner`);
    await ready(page, "overview");
    const before = await page.evaluate(() => history.length);
    for (const view of ["companies", "spend", "health", "audit", "account"]) {
      await page.locator(`.tabs button[data-view="${view}"]`).dispatchEvent("click");
      await ready(page, view);
    }
    const after = await page.evaluate(() => history.length);
    assert(after === before, `history.length unchanged after 5 switches (${before} -> ${after})`);
  } finally {
    await context.close();
  }
}
