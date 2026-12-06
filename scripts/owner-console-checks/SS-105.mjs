export const id = "SS-105";
export const title = "One shared confirmAction(): same dialog on both pages, x closes like Cancel";

async function api(ctx, method, path, body) {
  const res = await fetch(`${ctx.baseUrl}${path}`, {
    method,
    headers: { "content-type": "application/json", cookie: ctx.cookieHeader },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

// What the user sees in the open dialog, as plain data so both pages can be compared.
const snapshot = (page) =>
  page.evaluate(() => {
    const vis = (sel) => {
      const el = document.querySelector(sel);
      return el ? !el.hidden && getComputedStyle(el).display !== "none" : null;
    };
    return {
      close: document.querySelector("#confirmClose")?.textContent.trim(),
      closeLabel: document.querySelector("#confirmClose")?.getAttribute("aria-label"),
      cancel: document.querySelector("#confirmCancel")?.textContent.trim(),
      ok: document.querySelector("#confirmOk")?.textContent.trim(),
      okClass: document.querySelector("#confirmOk")?.className,
      blast: vis("#confirmBlast"),
      typeWrap: vis("#confirmTypeWrap"),
      structure: [...document.querySelectorAll("#confirmDialog form *")]
        .map((el) => `${el.tagName}#${el.id}.${el.className}`)
        .join(" "),
    };
  });

export async function run({ ctx, page, assert }) {
  const cid = ctx.testCompanyId;
  const requests = [];
  page.on("request", (r) => {
    if (r.method() !== "GET") requests.push(`${r.method()} ${new URL(r.url()).pathname}`);
  });
  const dlg = page.locator("#confirmDialog");
  const open = () => dlg.waitFor({ state: "visible", timeout: 5_000 });
  const gone = () => dlg.waitFor({ state: "hidden", timeout: 5_000 });

  // --- Console page: kill switch -------------------------------------------------------
  await page.goto(`${ctx.baseUrl}/owner`);
  await page.locator('button[data-view="features"]').click({ force: true });
  const killBtn = page.locator("#kills tbody tr button.danger").first();
  await killBtn.waitFor({ state: "visible", timeout: 10_000 });
  await killBtn.click({ force: true });
  await open();
  const consoleSnap = await snapshot(page);
  assert(consoleSnap.close === "×", `console: x button is present; got "${consoleSnap.close}"`);
  assert(consoleSnap.closeLabel === "Close", "console: x button is labelled Close");
  assert(consoleSnap.typeWrap === true, "console: kill switch still requires typed text");
  assert(
    await page.locator("#confirmOk").isDisabled(),
    "console: Turn off stays disabled until the text is typed",
  );
  requests.length = 0;
  await page.locator("#confirmClose").click({ force: true });
  await gone();
  assert(requests.length === 0, `console: x sends no request; got ${requests.join(", ")}`);
  await killBtn.click({ force: true });
  await open();
  await page.keyboard.press("Escape");
  await gone();
  assert(requests.length === 0, "console: Escape sends no request");

  // --- Company page: Suspend ----------------------------------------------------------
  await page.goto(`${ctx.baseUrl}/owner/company.html?id=${encodeURIComponent(cid)}`);
  const suspendBtn = page.getByRole("button", { name: "Suspend", exact: true });
  await suspendBtn.first().waitFor({ state: "visible", timeout: 10_000 });
  await suspendBtn.first().click({ force: true });
  await open();
  const companySnap = await snapshot(page);
  assert(
    companySnap.structure === consoleSnap.structure,
    "dialog structure is identical on the console and the company page",
  );
  assert(companySnap.close === "×" && companySnap.cancel === "Cancel", "company: x and Cancel");
  assert(companySnap.ok === "Suspend company", `company: confirm label; got ${companySnap.ok}`);
  assert(companySnap.okClass === consoleSnap.okClass, "dialog buttons carry the same classes");
  requests.length = 0;
  await page.locator("#confirmClose").click({ force: true });
  await gone();
  assert(requests.length === 0, `company: x sends no request; got ${requests.join(", ")}`);
  let detail = await api(ctx, "GET", `/api/owner/companies/${cid}`);
  assert(!detail.suspended, "company: x leaves the company active");

  // Confirm path from the shared file.
  await suspendBtn.first().click({ force: true });
  await open();
  await page.locator("#confirmOk").click({ force: true });
  await gone();
  await page.locator("#toast", { hasText: "Suspended" }).waitFor({ timeout: 5_000 });
  detail = await api(ctx, "GET", `/api/owner/companies/${cid}`);
  assert(detail.suspended === true, "company: Confirm suspends the company");
  await api(ctx, "PATCH", `/api/owner/companies/${cid}`, { suspended: false });

  // --- Delete company: requireText still enforced --------------------------------------
  await page.goto(`${ctx.baseUrl}/owner/company.html?id=${encodeURIComponent(cid)}`);
  const del = page.getByRole("button", { name: /^Delete .* and all its data/ });
  await del.first().waitFor({ state: "attached", timeout: 10_000 });
  await del.first().click({ force: true });
  await open();
  assert(await page.locator("#confirmTypeWrap").isVisible(), "delete: type-to-confirm is shown");
  assert(await page.locator("#confirmOk").isDisabled(), "delete: Confirm starts disabled");
  await page.locator("#confirmInput").fill("wrong name");
  assert(
    await page.locator("#confirmOk").isDisabled(),
    "delete: wrong text keeps Confirm disabled",
  );
  await page.locator("#confirmInput").fill("Test — do not use");
  assert(await page.locator("#confirmOk").isEnabled(), "delete: exact name enables Confirm");
  requests.length = 0;
  await page.locator("#confirmClose").click({ force: true });
  await gone();
  assert(requests.length === 0, "delete: x sends no request");
  detail = await api(ctx, "GET", `/api/owner/companies/${cid}`);
  assert(detail.id === cid, "delete: company still exists after x");
}
