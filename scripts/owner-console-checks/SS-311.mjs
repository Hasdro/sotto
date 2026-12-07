export const id = "SS-311";
export const title =
  "Setup guide: Fix links land on their views, title left / status right / description below, plan wording";

export async function run({ ctx, page, assert }) {
  // The harness server has no provider keys (providers card fails) and one trial company (companies
  // card passes). Show every card with a failure state so both Fix links can be followed.
  await page.route("**/api/owner/setup", async (route) => {
    const res = await route.fetch();
    const data = await res.json();
    for (const s of data.steps) if (s.fix_href) s.ok = false;
    await route.fulfill({ response: res, json: data });
  });
  await page.goto(`${ctx.baseUrl}/owner/setup.html`);
  await page.locator("#owner-setup-steps .skel").waitFor({ state: "detached", timeout: 15_000 });
  const cards = page.locator("#owner-setup-steps > section");
  await cards.first().waitFor({ timeout: 10_000 });
  assert((await cards.count()) === 4, `four setup cards (got ${await cards.count()})`);

  // Subtitle no longer promises Fix it links for every card.
  const lead = (await page.locator("#owner-shell").textContent()) ?? "";
  assert(!/and Fix it links\./.test(lead), `subtitle drops the blanket promise: ${lead}`);

  // Layout: title left, status right, description below.
  for (let i = 0; i < 4; i++) {
    const card = cards.nth(i);
    const t = await card.locator("strong").first().boundingBox();
    const st = await card.locator(".setup-status").boundingBox();
    const d = await card.locator("p").first().boundingBox();
    assert(t && st && d, `card ${i}: title, status and description are visible`);
    assert(t.x < st.x, `card ${i}: title is left of the status (${t.x} < ${st.x})`);
    assert(Math.abs(t.y - st.y) < 12, `card ${i}: title and status share a line`);
    assert(d.y > t.y + t.height - 1, `card ${i}: description sits below the title`);
  }

  // Status wording: one word per company state.
  const companies = cards.filter({ hasText: "Companies & seats" });
  const status = ((await companies.locator(".setup-status").textContent()) ?? "").trim();
  assert(/Trial/.test(status) && !/active/i.test(status), `companies status says Trial: ${status}`);

  // The local-models card can fail now (debt 2, D-146): its Fix link opens the Local models page.
  const local = cards.filter({ hasText: "Local / offline model policy" });
  assert(
    (await local.getByRole("link", { name: "Fix it" }).getAttribute("href")) ===
      "/owner/local-models.html",
    "local models Fix link opens the Local models page",
  );
  assert((await local.getByRole("button", { name: "Test it" }).count()) === 1, "Test it stays");

  // Fix links land on the named views (Test it is never pressed).
  const providersFix = cards
    .filter({ hasText: "AI & speech provider keys" })
    .getByRole("link", { name: "Fix it" });
  assert((await providersFix.getAttribute("href")) === "/owner#v-providers", "providers href");
  await providersFix.click();
  await page.waitForURL(/\/owner#v-providers$/);
  await page.locator("#v-providers").waitFor({ state: "visible", timeout: 10_000 });
  assert(await page.locator("#v-companies").isHidden(), "providers view only");

  await page.goBack();
  await page.locator("#owner-setup-steps > section").first().waitFor({ timeout: 10_000 });
  const companiesFix = page
    .locator("#owner-setup-steps > section")
    .filter({ hasText: "Companies & seats" })
    .getByRole("link", { name: "Fix it" });
  assert((await companiesFix.getAttribute("href")) === "/owner#v-companies", "companies href");
  await companiesFix.click();
  await page.waitForURL(/\/owner#v-companies$/);
  await page.locator("#v-companies").waitFor({ state: "visible", timeout: 10_000 });
  assert(await page.locator("#v-providers").isHidden(), "companies view only");
}
