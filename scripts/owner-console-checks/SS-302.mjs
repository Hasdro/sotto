export const id = "SS-302";
export const title = "Companies: same-tab rows, filter counts, two distinct empty states";

export async function run({ ctx, page, assert }) {
  await page.goto(`${ctx.baseUrl}/owner#v-companies`);
  await page.locator("#app").waitFor({ state: "visible", timeout: 10_000 });
  await page
    .locator("#v-companies > .skel")
    .waitFor({ state: "detached", timeout: 10_000 })
    .catch(() => {});
  const row = page.locator("#companies tbody tr", { hasText: "Test — do not use" });
  await row.first().waitFor({ state: "visible", timeout: 10_000 });

  // Counts on every filter option match the data (other checks may have added companies).
  const list = await (await page.request.get(`${ctx.baseUrl}/api/owner/companies`)).json();
  const n = (st) => list.companies.filter((c) => !st || c.status === st).length;
  const opts = await page.$$eval("#statusFilter option", (os) =>
    os.map((o) => ({ value: o.value, text: o.textContent.trim() })),
  );
  const labels = {
    "": "All statuses",
    trial: "Trial",
    active: "Active",
    expired: "Expired",
    suspended: "Suspended",
  };
  for (const [v, label] of Object.entries(labels)) {
    const got = opts.find((o) => o.value === v)?.text;
    assert(
      got === `${label} (${n(v)})`,
      `option ${v}: expected "${label} (${n(v)})", got "${got}"`,
    );
  }
  const emptyStatus = ["expired", "suspended", "active"].find((v) => n(v) === 0);
  assert(emptyStatus, "some status has no companies on the scratch database");
  const emptyLabel = labels[emptyStatus];

  // Empty state 1: a search that matches nothing names the query and offers Clear search.
  await page.locator("#search").fill("zzz-nothing");
  const empty = page.locator("#companies tbody td.empty");
  await empty.waitFor({ timeout: 5_000 });
  assert(
    (await empty.textContent()).includes("No company matches 'zzz-nothing'"),
    `search empty state: ${await empty.textContent()}`,
  );
  await empty.getByRole("button", { name: "Clear search" }).click();
  assert((await page.locator("#search").inputValue()) === "", "Clear search empties the box");
  await row.first().waitFor({ state: "visible", timeout: 5_000 });

  // Empty state 2: a status with no companies names the status and offers Clear filter.
  await page.locator("#statusFilter").selectOption(emptyStatus);
  await empty.waitFor({ timeout: 5_000 });
  const msg = (await empty.textContent()) ?? "";
  assert(msg.includes(`No companies with status ${emptyLabel}`), `status empty state: ${msg}`);
  assert(!msg.includes("No company matches"), "the two empty states differ");
  await empty.getByRole("button", { name: "Clear filter" }).click();
  assert((await page.locator("#statusFilter").inputValue()) === "", "Clear filter resets status");
  await row.first().waitFor({ state: "visible", timeout: 5_000 });

  // Row click opens the company in this tab (no new tab), at its deep link.
  const tabsBefore = page.context().pages().length;
  await row.first().click();
  await page.waitForURL(/\/owner\/company\.html\?id=/, { timeout: 10_000 });
  assert(page.context().pages().length === tabsBefore, "no extra tab opened");
  assert(
    page.url().includes(`id=${encodeURIComponent(ctx.testCompanyId)}`),
    "deep link keeps the company id",
  );

  // Back to the console restores Companies and a second click still opens no second tab.
  await page.goBack();
  await page.locator("#companies tbody tr", { hasText: "Test — do not use" }).first().waitFor({
    state: "visible",
    timeout: 10_000,
  });
  await page.locator("#companies tbody tr", { hasText: "Test — do not use" }).first().click();
  await page.waitForURL(/\/owner\/company\.html\?id=/, { timeout: 10_000 });
  assert(page.context().pages().length === tabsBefore, "still one tab after a second click");
}
