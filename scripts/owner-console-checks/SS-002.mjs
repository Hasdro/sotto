export const id = "SS-002";
export const title = "Test company is listed and its detail page renders every section";

const SECTIONS = [
  ["sec-plan", "Plan"],
  ["sec-users", "Users"],
  ["sec-integrations", "Integrations"],
  ["sec-models", "Models"],
  ["sec-engine", "Live AI & Engine"],
  ["sec-devices", "Devices"],
  ["sec-calls", "Recent calls"],
  ["sec-audit", "Audit"],
  ["sec-danger", "Danger zone"],
];

export async function run({ ctx, page, assert }) {
  const errors = [];
  // A company with no Zoho connection answers 409 on its AGN-fields read; the page shows
  // "needs connection" for it, so that one response is expected and not an error.
  const expected = (url, status) =>
    status === 409 && /\/zoho\/agn-fields$/.test(new URL(url).pathname);
  page.on("console", (m) => {
    if (m.type() === "error" && !m.text().startsWith("Failed to load resource"))
      errors.push(m.text());
  });
  page.on("response", (r) => {
    if (r.status() >= 400 && !expected(r.url(), r.status()))
      errors.push(`${r.status()} ${r.url()}`);
  });
  page.on("pageerror", (e) => errors.push(String(e)));

  await page.goto(`${ctx.baseUrl}/owner`);
  await page.locator('button[data-view="companies"]').click();
  const row = page.locator("#companies tbody tr", { hasText: "Test — do not use" });
  await row.first().waitFor({ state: "visible", timeout: 10_000 });
  assert((await row.count()) === 1, "exactly one Companies row for the test company");

  await page.goto(`${ctx.baseUrl}/owner/company.html?id=${encodeURIComponent(ctx.testCompanyId)}`);
  await page.locator("#page").waitFor({ state: "visible", timeout: 10_000 });
  assert(
    (await page.locator("#cName").innerText()).includes("Test — do not use"),
    "detail heading names the test company",
  );
  for (const [secId, name] of SECTIONS) {
    const section = page.locator(`#${secId}`);
    assert(await section.isVisible(), `section "${name}" (#${secId}) is visible`);
    assert(
      (await page.locator(`#companySubnav a[href="#${secId}"]`).count()) === 1,
      `subnav links "${name}"`,
    );
  }
  await page.waitForLoadState("networkidle");
  assert(errors.length === 0, `no console errors; got: ${errors.join(" | ")}`);
}
