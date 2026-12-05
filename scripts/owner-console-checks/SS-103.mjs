export const id = "SS-103";
export const title = "Tour plays once, every close path persists, early navigation cancels it";

const KEY = "sotto.adminTourDone";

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
  const tourOpen = (p) => p.locator("#tourDialog[open]");
  const settle = (p) => p.waitForTimeout(1200);

  // 1. First load plays the tour once; Skip persists; reload shows no tour.
  {
    const { context, page } = await freshPage(ctx, harnessPage);
    try {
      await page.goto(`${ctx.baseUrl}/owner`);
      await tourOpen(page).waitFor({ state: "visible", timeout: 10_000 });
      assert(
        (await page.locator("#tourNever").count()) === 0,
        "the redundant 'do not show again' checkbox is gone",
      );
      await page.locator("#tourSkip").click();
      assert((await page.evaluate((k) => localStorage.getItem(k), KEY)) === "1", "Skip persists");
      await page.reload();
      await page.locator("#app").waitFor({ state: "visible", timeout: 10_000 });
      await settle(page);
      assert((await tourOpen(page).count()) === 0, "no replay after Skip + reload");
    } finally {
      await context.close();
    }
  }

  // 2. Done persists too.
  {
    const { context, page } = await freshPage(ctx, harnessPage);
    try {
      await page.goto(`${ctx.baseUrl}/owner`);
      await tourOpen(page).waitFor({ state: "visible", timeout: 10_000 });
      for (let i = 0; i < 4; i += 1) await page.locator("#tourNext").click();
      assert((await page.locator("#tourNext").innerText()) === "Done", "last step reads Done");
      await page.locator("#tourNext").click();
      assert((await tourOpen(page).count()) === 0, "Done closes the tour");
      assert((await page.evaluate((k) => localStorage.getItem(k), KEY)) === "1", "Done persists");
      await page.reload();
      await page.locator("#app").waitFor({ state: "visible", timeout: 10_000 });
      await settle(page);
      assert((await tourOpen(page).count()) === 0, "no replay after Done + reload");
    } finally {
      await context.close();
    }
  }

  // 3. The x button closes like Skip.
  {
    const { context, page } = await freshPage(ctx, harnessPage);
    try {
      await page.goto(`${ctx.baseUrl}/owner`);
      await tourOpen(page).waitFor({ state: "visible", timeout: 10_000 });
      await page.locator("#tourClose").click();
      assert((await tourOpen(page).count()) === 0, "the x closes the tour");
      assert((await page.evaluate((k) => localStorage.getItem(k), KEY)) === "1", "x persists");
    } finally {
      await context.close();
    }
  }

  // 4. Navigating within 600 ms cancels the auto-play and the clicked view stays.
  {
    const { context, page } = await freshPage(ctx, harnessPage);
    try {
      await page.goto(`${ctx.baseUrl}/owner`);
      await page.locator("#app").waitFor({ state: "visible", timeout: 10_000 });
      await page.locator('button[data-view="providers"]').click();
      await settle(page);
      assert((await tourOpen(page).count()) === 0, "tour never opens after early navigation");
      assert(await page.locator("#v-providers").isVisible(), "the clicked view (providers) stays");
      assert(
        (await page.locator("#v-companies").isVisible()) === false,
        "owner is not yanked to Companies",
      );
    } finally {
      await context.close();
    }
  }

  // 5. Standalone page and back: no tour once it was dismissed; "Take the tour" still works.
  {
    const { context, page } = await freshPage(ctx, harnessPage);
    try {
      await page.goto(`${ctx.baseUrl}/owner`);
      await tourOpen(page).waitFor({ state: "visible", timeout: 10_000 });
      await page.locator("#tourSkip").click();
      await page.goto(
        `${ctx.baseUrl}/owner/company.html?id=${encodeURIComponent(ctx.testCompanyId)}`,
      );
      await page.locator("#page").waitFor({ state: "visible", timeout: 10_000 });
      await page.goBack();
      await page.locator("#app").waitFor({ state: "visible", timeout: 10_000 });
      await settle(page);
      assert((await tourOpen(page).count()) === 0, "no tour after standalone page and back");
      // The button sits below the fold of the sidebar at 1280x900; dispatch the click directly.
      await page.locator("#tourBtn").dispatchEvent("click");
      await tourOpen(page).waitFor({ state: "visible", timeout: 5_000 });
      assert(true, "Take the tour opens on demand");
    } finally {
      await context.close();
    }
  }
}
