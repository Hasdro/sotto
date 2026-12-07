import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const id = "SS-203";
export const title =
  "Shared searchable selector: model by substring, per-user override by name on both pages, delete removes it";

const OWNER_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "apps",
  "agent-worker",
  "sotto_worker",
  "cloud",
  "owner",
);

async function getJson(ctx, path) {
  const res = await fetch(`${ctx.baseUrl}${path}`, { headers: { cookie: ctx.cookieHeader } });
  if (!res.ok) throw new Error(`GET ${path} -> ${res.status}`);
  return res.json();
}

// Keyboard only: choose an option by typing a substring, moving with the arrows, pressing Enter.
async function pickByKeyboard(page, input, text, wantLabel) {
  await input.fill(text);
  const list = page.locator(`#${await input.getAttribute("aria-controls")}`);
  await list.waitFor({ state: "visible", timeout: 5_000 });
  const labels = await list.locator('[role="option"] .ss-select-label').allInnerTexts();
  const at = labels.indexOf(wantLabel);
  if (at < 0) throw new Error(`"${wantLabel}" is not offered for "${text}": ${labels.join(", ")}`);
  for (let i = 0; i < at; i += 1) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
}

async function overridePage(ctx, page, assert, { path, prefix, endpoint, listEndpoint, feature }) {
  const company = await getJson(ctx, `/api/owner/companies/${ctx.testCompanyId}`);
  const adminUser = company.users[0];
  assert(adminUser?.name, "the test company has a named admin user");

  await page.goto(`${ctx.baseUrl}${path}`);
  const companyInput = page.locator(`#${prefix}Company`);
  const userInput = page.locator(`#${prefix}User`);
  await companyInput.waitFor({ state: "visible", timeout: 10_000 });
  assert(
    (await companyInput.getAttribute("role")) === "combobox",
    `${path}: company picker is a combobox`,
  );
  // The raw-ID text box and the native company select are gone.
  assert(
    (await page.locator(`input[name="user_id"]`).count()) === 0,
    `${path}: no free-text user id`,
  );

  await pickByKeyboard(page, companyInput, "Test", "Test — do not use");
  await page.waitForFunction((sel) => !document.querySelector(sel).disabled, `#${prefix}User`);
  await pickByKeyboard(page, userInput, adminUser.name.slice(1, 6), adminUser.name);
  assert(
    (await userInput.inputValue()) === adminUser.name,
    `${path}: the picked user shows as its name`,
  );
  await page.locator(`#${prefix}Mode`).selectOption("on");
  if (feature) await page.locator(`#${prefix}Feature`).selectOption(feature);

  const save = page.getByRole("button", { name: "Save user override" });
  const [req] = await Promise.all([
    page.waitForRequest((r) => r.url().endsWith(endpoint) && r.method() === "POST"),
    save.click(),
  ]);
  const sent = req.postDataJSON();
  assert(
    sent.company_id === ctx.testCompanyId && sent.user_id === adminUser.id && sent.enabled === true,
    `${path}: the request carries the exact ids and enabled=true; got ${JSON.stringify(sent)}`,
  );
  if (feature) assert(sent.feature_id === feature, `${path}: feature_id is sent`);

  const row = page.locator(".override-row", { hasText: adminUser.name });
  await row.waitFor({ state: "visible", timeout: 10_000 });
  const rowText = await row.innerText();
  assert(!rowText.includes(adminUser.id), `${path}: the list shows the name, not the raw id`);
  assert(/Forced ON/.test(rowText), `${path}: the list shows the state`);
  assert(
    /follows the company setting/.test(await page.locator(".override-list .note").innerText()),
    `${path}: the delete control says what it does`,
  );

  const [delReq] = await Promise.all([
    page.waitForRequest((r) => r.url().endsWith(endpoint) && r.method() === "POST"),
    row.getByRole("button", { name: /Remove override/ }).click(),
  ]);
  assert(delReq.postDataJSON().enabled === null, `${path}: delete sends enabled=null`);
  await page.locator(".override-row").waitFor({ state: "detached", timeout: 10_000 });
  const after = await getJson(ctx, listEndpoint);
  assert(
    !(after.user_overrides || []).some((o) => o.user_id === adminUser.id),
    `${path}: the override is gone on the server`,
  );
}

export async function run({ ctx, page, assert }) {
  // --- Model routing: type a substring, pick with the keyboard, the exact id is sent --------
  const providers = await getJson(ctx, "/api/owner/providers");
  const groq = providers.providers.find((p) => p.id === "groq");
  const model = groq.models.find((m) => (m.enabled ?? true) && /[a-z]{4,}/i.test(m.id));
  const modelId = model.id ?? model;
  const modelLabel = model.display_name || modelId;
  const needle = modelId.slice(-6);

  await page.goto(`${ctx.baseUrl}/owner`);
  await page.locator('button[data-view="routing"]').click();
  await page.locator("#v-routing > .skel").waitFor({ state: "detached", timeout: 10_000 });
  const row = page.locator("#routing tbody tr", {
    has: page.locator("th", { hasText: "After-call summary" }),
  });
  await row.first().waitFor({ state: "visible", timeout: 10_000 });
  await row.locator('select[aria-label^="Vendor for"]').selectOption("groq");
  const modelInput = row.locator('input[aria-label^="Model for"]');
  assert((await modelInput.getAttribute("role")) === "combobox", "model picker is a combobox");

  await modelInput.fill("zzz-no-such-model");
  await page.keyboard.press("Escape");
  assert(
    (await modelInput.inputValue()) !== "zzz-no-such-model",
    "Escape drops the half-typed text and restores the previous choice",
  );
  assert((await modelInput.getAttribute("aria-expanded")) === "false", "Escape closes the list");

  await pickByKeyboard(page, modelInput, needle, modelLabel);
  assert(
    (await modelInput.inputValue()) === modelLabel,
    `the picked model shows its label; got "${await modelInput.inputValue()}"`,
  );
  const [put] = await Promise.all([
    page.waitForRequest((r) => r.url().includes("/api/owner/routes/") && r.method() === "PUT"),
    row.getByRole("button", { name: "Use", exact: true }).click(),
  ]);
  const body = put.postDataJSON();
  assert(
    body.provider === "groq" && body.model === modelId,
    `the request carries the exact model value "${modelId}"; got ${JSON.stringify(body)}`,
  );

  // --- Per-user override on both pages ---------------------------------------------------------
  await overridePage(ctx, page, assert, {
    path: "/owner/logs.html",
    prefix: "logsUser",
    endpoint: "/api/owner/logs/user",
    listEndpoint: "/api/owner/logs",
    feature: null,
  });
  await overridePage(ctx, page, assert, {
    path: "/owner/local-models.html",
    prefix: "lmUser",
    endpoint: "/api/owner/local-models/user",
    listEndpoint: "/api/owner/local-models",
    feature: "local_models_voice",
  });

  // --- No local override implementation is left in either page script ---------------------------
  for (const f of ["logs.js", "local-models.js"]) {
    const src = readFileSync(join(OWNER_DIR, f), "utf8");
    assert(!/user_id|Forced ON/.test(src), `${f}: no local override implementation`);
    assert(src.includes("UserOverride.create("), `${f}: uses the shared override component`);
  }
}
