export const id = "SS-306";
export const title =
  "Zoho clients: actionable empty states, multi-DC explained, jargon removed, searchable company picker";

async function api(ctx, method, path, body) {
  const res = await fetch(`${ctx.baseUrl}${path}`, {
    method,
    headers: { "content-type": "application/json", cookie: ctx.cookieHeader },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}`);
  return res.json();
}

const flat = (s) => s.replace(/\s+/g, " ").trim();

async function openZoho(ctx, page) {
  await page.goto(`${ctx.baseUrl}/owner#v-zoho`);
  await page.locator("#v-zoho").waitFor({ state: "visible", timeout: 10_000 });
  await page.locator("#v-zoho > .skel").waitFor({ state: "detached", timeout: 10_000 });
  await page.locator("#dcList > *").first().waitFor({ state: "visible", timeout: 10_000 });
}

export async function run({ ctx, page, assert }) {
  const cid = ctx.testCompanyId;
  const state = await api(ctx, "GET", "/api/owner/zoho/clients");
  assert(
    state.dc_clients.length === 0 && state.overrides.length === 0,
    "the test company starts with no per-DC secrets and no overrides",
  );
  await openZoho(ctx, page);

  // (2) Jargon: no internal decision ids, "home us" explained, multi-DC in one line
  const text = flat(await page.locator("#v-zoho").innerText());
  assert(!/D-0\d\d/.test(text), `no internal decision id on the page; got "${text.slice(0, 200)}"`);
  const lead = flat(await page.locator("#v-zoho .ss-lead").innerText());
  assert(
    /multi-DC|multiple data centres/i.test(lead) &&
      /same client ID/i.test(lead) &&
      /own secret/i.test(lead),
    `one line explains multi-DC (same client ID, one secret per data centre); got "${lead}"`,
  );
  const main = flat(await page.locator("#zohoMain").innerText());
  assert(!/\bhome\b/.test(main), `the main-client line does not say "home"; got "${main}"`);
  if (state.platform.configured) {
    assert(/main data centre/i.test(main), `the main data centre is named plainly; got "${main}"`);
  } else {
    assert(/Account/.test(main), `the no-client line points at Account; got "${main}"`);
  }

  // (1) Each empty section carries its next action inline
  const dcEmpty = flat(await page.locator("#dcList").innerText());
  assert(
    /Save a per-DC secret above/.test(dcEmpty),
    `empty "Per data centre" says what to do; got "${dcEmpty}"`,
  );
  assert(
    (await page.locator("#dcList .empty button, #dcList .empty a").count()) >= 1,
    "the empty per-DC state has a button that jumps to the form",
  );
  const ovrEmpty = flat(await page.locator("#ovrList").innerText());
  assert(
    /Save a company override above/.test(ovrEmpty),
    `empty "Overrides" says what to do; got "${ovrEmpty}"`,
  );
  await page.locator("#dcList .empty button, #dcList .empty a").first().click();
  assert(
    await page.evaluate(() => document.activeElement?.id === "dcId"),
    "the per-DC empty-state action focuses the Client ID field of its form",
  );

  // (3) Both Save buttons are disabled until valid and say what is missing
  for (const [form, name] of [
    ["#dcForm", "Save"],
    ["#ovrForm", "Save override"],
  ]) {
    const save = page.locator(`${form} button[type=submit]`);
    assert(await save.isDisabled(), `${name}: disabled while the form is empty`);
    assert(
      /required/.test((await page.locator(`${form} .field-hint`).first().innerText()) || ""),
      `${name}: the hint names what is missing`,
    );
  }

  // Company picker is the shared searchable selector; Validate follows it
  const picker = page.locator("#ovrCompany");
  assert((await picker.getAttribute("role")) === "combobox", "#ovrCompany is a SearchSelect");
  assert((await page.locator("select#ovrCompany").count()) === 0, "no native company select");
  const save = page.locator("#ovrForm button[type=submit]");
  await page.fill("#ovrId", "id-306-test");
  await page.fill("#ovrSecret", "secret-306-test");
  assert(await save.isDisabled(), "Save override: still disabled while no company is chosen");
  assert(
    /Company/.test(await page.locator("#ovrForm .field-hint").innerText()),
    "Save override: the hint names Company",
  );
  await picker.fill("Test — do not use");
  const list = page.locator(`#${await picker.getAttribute("aria-controls")}`);
  await list.waitFor({ state: "visible", timeout: 5_000 });
  await page.keyboard.press("Enter");
  assert((await picker.inputValue()) === "Test — do not use", "the picked company shows its name");
  assert(await save.isEnabled(), "Save override: enabled once company, ID and secret are given");

  const [put] = await Promise.all([
    page.waitForRequest(
      (r) => r.url().endsWith(`/api/owner/companies/${cid}/zoho-client`) && r.method() === "PUT",
    ),
    save.click(),
  ]);
  assert(
    put.postDataJSON().client_id === "id-306-test",
    "the save goes to the exact company id behind the picked name",
  );
  const toastText = await page
    .locator("#toast")
    .innerText()
    .catch(() => "");
  assert(!/not allowed|error|invalid/i.test(toastText), `override save toast: "${toastText}"`);
  await page.locator("#ovrList table").waitFor({ state: "visible", timeout: 10_000 });
  const after = await api(ctx, "GET", "/api/owner/zoho/clients");
  assert(
    after.overrides.some((o) => o.company_id === cid),
    "the override exists on the server",
  );
  assert(
    !/Save a company override above/.test(await page.locator("#ovrList").innerText()),
    "the empty-state action disappears once an override exists",
  );
  await api(ctx, "DELETE", `/api/owner/companies/${cid}/zoho-client`);
}
