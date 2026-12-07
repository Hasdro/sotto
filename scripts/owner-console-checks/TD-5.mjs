export const id = "TD-5";
export const title =
  "Company page (debt 5): Report an issue names the section in the current #sec-* address after a tile, a section link and Back; the unused tile dialog is gone";

export async function run({ ctx, page, assert }) {
  await page.route(
    (url) => url.origin !== ctx.baseUrl,
    (route) => route.abort(),
  );
  const base = `${ctx.baseUrl}/owner/company.html?id=${encodeURIComponent(ctx.testCompanyId)}`;
  await page.goto(base);
  await page.locator("#tiles .tile").first().waitFor({ timeout: 10_000 });
  await page.locator(".issue-btn").first().waitFor({ state: "attached", timeout: 10_000 });

  const at = (hash) => page.waitForFunction((h) => location.hash === h, hash, { timeout: 5_000 });
  const issueAddress = async () => {
    await page.locator(".issue-btn").first().click({ force: true });
    await page.locator("#issueDialog[open]").waitFor({ timeout: 5_000 });
    const value = await page.locator("#issueAddr").inputValue();
    await page.keyboard.press("Escape");
    await page.locator("#issueDialog").waitFor({ state: "hidden", timeout: 5_000 });
    return value;
  };

  assert((await issueAddress()) === base, "with no section in the address: the page alone");

  // A tile writes its section to the address, and the issue names it.
  await page.locator('#tiles .tile[aria-label^="Models:"]').click();
  await at("#sec-models");
  const afterTile = await issueAddress();
  assert(afterTile === `${base}#sec-models`, `after the Models tile; got ${afterTile}`);

  // Debt 5: a section link after a tile. The issue follows the link, not the last tile.
  await page.locator('#companySubnav a[href="#sec-plan"]').click();
  await at("#sec-plan");
  const afterLink = await issueAddress();
  assert(afterLink === `${base}#sec-plan`, `after the Plan link; got ${afterLink}`);

  // Back returns to the Models address, and the issue follows it again.
  await page.goBack();
  await at("#sec-models");
  const afterBack = await issueAddress();
  assert(afterBack === `${base}#sec-models`, `after Back; got ${afterBack}`);
  assert((await page.locator("#tileDialog").count()) === 0, "the unused #tileDialog is gone");
}
