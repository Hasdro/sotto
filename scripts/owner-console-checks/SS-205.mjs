export const id = "SS-205";
export const title =
  "Bug reports: one Title Case status list for filter and edit form, every status round-trips, links stay visible while editing";

async function api(ctx, method, path, body, bearer) {
  const headers = { "content-type": "application/json" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  else headers.cookie = ctx.cookieHeader;
  const res = await fetch(`${ctx.baseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON body */
  }
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text}`);
  return data;
}

const REPORT_TITLE = "SS-205 status round trip";
const PAGE_URL = "https://app.test.example/home#settings";

async function seedReport(ctx) {
  const detail = await api(ctx, "GET", `/api/owner/companies/${ctx.testCompanyId}`);
  const admin = detail.users.find((u) => u.email === "admin@test-company.test");
  const temp = (await api(ctx, "POST", `/api/owner/users/${admin.id}/reset`, {}))
    .temporary_password;
  const session = await api(ctx, "POST", "/api/v1/auth/login", {
    email: admin.email,
    password: temp,
    device: { id: "ss205-dev", platform: "web", label: "SS-205 laptop" },
  });
  await api(
    ctx,
    "POST",
    "/api/v1/auth/password",
    { current: temp, new: "Ss205-admin-Pass-1!" },
    session.token,
  );
  const created = await api(
    ctx,
    "POST",
    "/api/v1/bug-reports",
    { title: REPORT_TITLE, description: "Edit me through every status.", page_url: PAGE_URL },
    session.token,
  );
  return created.id;
}

export async function run({ ctx, page, assert }) {
  const reportId = await seedReport(ctx);
  const reportStatus = async () => {
    const all = await api(ctx, "GET", "/api/owner/bug-reports");
    return all.reports.find((r) => r.id === reportId)?.status;
  };

  await page.goto(`${ctx.baseUrl}/owner#v-bugs`);
  await page.locator("#v-bugs").waitFor({ state: "visible", timeout: 10_000 });
  await page
    .locator("#v-bugs > .skel")
    .waitFor({ state: "detached", timeout: 10_000 })
    .catch(() => {});
  const row = page.locator("#bugs tbody tr");
  await row.waitFor({ state: "visible", timeout: 10_000 });

  // 1. The filter and the edit form offer the same Title Case labels, with the server's slugs.
  const filterOpts = await page.$$eval("#bugFilter option", (os) =>
    os.map((o) => [o.value, o.textContent.trim()]),
  );
  const expected = [
    ["new", "New"],
    ["reviewed", "Reviewed"],
    ["submitted", "Submitted"],
    ["closed", "Closed"],
  ];
  assert(
    JSON.stringify(filterOpts.slice(1)) === JSON.stringify(expected),
    `filter lists the four statuses in Title Case with slug values; got ${JSON.stringify(filterOpts)}`,
  );

  await row.getByRole("button", { name: "Edit" }).click();
  const formOpts = await row
    .locator('select[aria-label="Report status"] option')
    .evaluateAll((os) => os.map((o) => [o.value, o.textContent.trim()]));
  assert(
    JSON.stringify(formOpts) === JSON.stringify(expected),
    `edit form lists the same labels and slugs as the filter; got ${JSON.stringify(formOpts)}`,
  );

  // 2. The location link stays visible while editing.
  assert(
    (await row.locator(`a[href="${PAGE_URL}"]`).count()) === 1,
    "location link is visible in edit mode",
  );
  await row.getByRole("button", { name: "Cancel" }).click();

  // 3. Every status round-trips through the edit form, Submitted included.
  for (const [slug, label] of [
    ["reviewed", "Reviewed"],
    ["submitted", "Submitted"],
    ["closed", "Closed"],
    ["new", "New"],
  ]) {
    const r = page.locator("#bugs tbody tr");
    await r.getByRole("button", { name: "Edit" }).click();
    await r.locator('select[aria-label="Report status"]').selectOption({ label });
    await r.getByRole("button", { name: "Save", exact: true }).click();
    await page.waitForFunction(
      ([t, want]) =>
        [...document.querySelectorAll("#bugs tbody tr")].some(
          (tr) => tr.textContent.includes(t) && tr.querySelector(".pill")?.textContent === want,
        ),
      [REPORT_TITLE, label],
      { timeout: 10_000 },
    );
    assert((await reportStatus()) === slug, `saved status is "${slug}" after choosing ${label}`);
    assert(
      (await page
        .locator("#bugs tbody tr", { hasText: REPORT_TITLE })
        .locator(".pill")
        .innerText()) === label,
      `list shows ${label} in Title Case`,
    );
  }
}
