export const id = "SS-104";
export const title = "Disable user, device Sign out and Remove cap each ask for confirmation";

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

const login = (ctx, email, password, deviceId, label) =>
  api(ctx, "POST", "/api/v1/auth/login", {
    email,
    password,
    device: { id: deviceId, platform: "web", label },
  }).then((r) => r.token);

// The test company has one seat and one admin; give it room, add a second user, and make
// one device for each user so every action has a named target.
async function seed(ctx) {
  const cid = ctx.testCompanyId;
  await api(ctx, "PATCH", `/api/owner/companies/${cid}`, { seats: 5 });
  const detail = await api(ctx, "GET", `/api/owner/companies/${cid}`);
  const admin = detail.users.find((u) => u.email === "admin@test-company.test");
  const adminTemp = (await api(ctx, "POST", `/api/owner/users/${admin.id}/reset`, {}))
    .temporary_password;
  const adminToken = await login(ctx, admin.email, adminTemp, "ss104-admin-dev", "Admin laptop");
  const adminPw = "Ss104-admin-Pass-1!";
  await api(ctx, "POST", "/api/v1/auth/password", { current: adminTemp, new: adminPw }, adminToken);
  const invited = await api(
    ctx,
    "POST",
    "/api/v1/team",
    { email: "second@test-company.test", name: "Second Agent", role: "agent" },
    adminToken,
  );
  await login(
    ctx,
    "second@test-company.test",
    invited.temporary_password,
    "ss104-second-dev",
    "Second phone",
  );
  await api(ctx, "PUT", `/api/owner/companies/${cid}/spend-cap`, { cap_usd: 50 });
}

async function expectDialog(page, assert, { title: t, body, blast, label }) {
  const dlg = page.locator("#confirmDialog");
  await dlg.waitFor({ state: "visible", timeout: 5_000 });
  const gotTitle = (await page.locator("#confirmTitle").innerText()).trim();
  assert(gotTitle === t, `${label}: dialog title is "${t}"; got "${gotTitle}"`);
  const text = `${await page.locator("#confirmBody").innerText()} ${await page.locator("#confirmBlast").innerText()}`;
  assert(text.includes(body), `${label}: dialog states "${body}"; got "${text.trim()}"`);
  void blast;
}

export async function run({ ctx, page, assert }) {
  await seed(ctx);
  const cid = ctx.testCompanyId;
  const url = `${ctx.baseUrl}/owner/company.html?id=${encodeURIComponent(cid)}`;
  const toast = page.locator("#toast");
  const confirmOk = async () => {
    await page.locator("#confirmDialog").waitFor({ state: "visible", timeout: 5_000 });
    await page.locator("#confirmOk").click({ force: true });
  };
  const cancel = async (label) => {
    await page.locator("#confirmCancel").click({ force: true });
    await page.locator("#confirmDialog").waitFor({ state: "hidden", timeout: 5_000 });
    assert(!(await toast.isVisible()), `${label}: Cancel shows no toast`);
  };

  // --- Disable user ---------------------------------------------------------------------
  await page.goto(url);
  await page.locator("#users").waitFor({ state: "visible", timeout: 10_000 });
  const userRow = page.locator("#users tbody tr", { hasText: "second@test-company.test" });
  await userRow.getByRole("button", { name: "Disable" }).click({ force: true });
  await expectDialog(page, assert, {
    label: "Disable user",
    title: "Disable Second Agent (second@test-company.test)?",
    body: "They will be signed out immediately.",
  });
  await cancel("Disable user");
  let detail = await api(ctx, "GET", `/api/owner/companies/${cid}`);
  assert(
    detail.users.find((u) => u.email === "second@test-company.test").active === true,
    "Disable user: Cancel leaves the user active",
  );
  await userRow.getByRole("button", { name: "Disable" }).click({ force: true });
  await confirmOk();
  await page
    .locator("#toast", { hasText: "User disabled and signed out" })
    .waitFor({ timeout: 5_000 });
  detail = await api(ctx, "GET", `/api/owner/companies/${cid}`);
  assert(
    detail.users.find((u) => u.email === "second@test-company.test").active === false,
    "Disable user: Confirm disables the user",
  );

  // --- Device Sign out ------------------------------------------------------------------
  await page.goto(url);
  await page.locator("#devices").waitFor({ state: "visible", timeout: 10_000 });
  const devRow = page.locator("#devices tbody tr", { hasText: "Admin laptop" });
  await devRow.getByRole("button", { name: "Sign out" }).click({ force: true });
  await expectDialog(page, assert, {
    label: "Device sign out",
    title: "Sign out Admin laptop (admin@test-company.test)?",
    body: "This device will be signed out",
  });
  await cancel("Device sign out");
  detail = await api(ctx, "GET", `/api/owner/companies/${cid}`);
  assert(
    detail.devices.find((d) => d.label === "Admin laptop").revoked === false,
    "Device sign out: Cancel leaves the device signed in",
  );
  await devRow.getByRole("button", { name: "Sign out" }).click({ force: true });
  await confirmOk();
  await page.locator("#toast", { hasText: "Device signed out" }).waitFor({ timeout: 5_000 });
  detail = await api(ctx, "GET", `/api/owner/companies/${cid}`);
  assert(
    detail.devices.find((d) => d.label === "Admin laptop").revoked === true,
    "Device sign out: Confirm signs the device out",
  );

  // --- Remove cap -----------------------------------------------------------------------
  await page.goto(`${ctx.baseUrl}/owner`);
  await page.locator('button[data-view="spend"]').click({ force: true });
  await page.waitForLoadState("networkidle");
  const capRow = page.locator("#spend tbody tr", { hasText: "Test — do not use" });
  await capRow.getByRole("button", { name: "Remove cap" }).click({ force: true });
  await expectDialog(page, assert, {
    label: "Remove cap",
    title: "Remove the monthly spend cap for Test — do not use?",
    body: "Calls will continue with no spend guardrail.",
  });
  await cancel("Remove cap");
  let spend = await api(ctx, "GET", "/api/owner/spend");
  assert(
    spend.companies.find((c) => c.id === cid).cap_usd === 50,
    "Remove cap: Cancel keeps the cap",
  );
  await capRow.getByRole("button", { name: "Remove cap" }).click({ force: true });
  await confirmOk();
  await page
    .locator("#toast", { hasText: "Test — do not use: cap removed" })
    .waitFor({ timeout: 5_000 });
  spend = await api(ctx, "GET", "/api/owner/spend");
  assert(
    spend.companies.find((c) => c.id === cid).cap_usd === null,
    "Remove cap: Confirm removes the cap",
  );
}
