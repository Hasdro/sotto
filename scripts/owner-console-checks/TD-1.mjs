export const id = "TD-1";
export const title =
  "Setup guide (debt 1–3): Test it runs its card's check and says what it checked, Providers lists its four stages, Local models can fail";

const log = (line) => console.log(`     [TD-1] ${line}`);

async function api(ctx, method, path, body) {
  const res = await fetch(`${ctx.baseUrl}${path}`, {
    method,
    headers: { "content-type": "application/json", cookie: ctx.cookieHeader },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${await res.text()}`);
  return res.json();
}

async function open(ctx, page) {
  await page.goto(`${ctx.baseUrl}/owner/setup.html`);
  await page.locator("#owner-setup-steps > section").first().waitFor({ timeout: 10_000 });
}

export async function run({ ctx, page, assert }) {
  // Nothing may leave the scratch origin (no vendor, no GitHub).
  await page.route(
    (url) => url.origin !== ctx.baseUrl,
    (route) => route.abort(),
  );
  const posts = [];
  page.on("request", (r) => {
    if (r.method() === "POST") posts.push(new URL(r.url()).pathname);
  });
  await open(ctx, page);
  const card = (step) => page.locator(`#owner-setup-steps > section[data-step="${step}"]`);

  // Debt 3: the Providers card checks the four stages its text names, and lists them.
  const providers = card("providers");
  const lines = await providers.locator("ul.setup-steps li").allInnerTexts();
  assert(
    lines.length === 4 &&
      lines[0].startsWith("Live suggestion (main):") &&
      lines[1].startsWith("Live suggestion (backup):") &&
      lines[2].startsWith("Speech-to-text (main):") &&
      lines[3].startsWith("Speech-to-text (backup):"),
    `Providers lists main and backup LLM and STT; got ${JSON.stringify(lines)}`,
  );
  const text = await providers.innerText();
  assert(
    text.includes("Recommended default: Main + backup LLM and STT, each with a working AGN key"),
    "the recommended default names what the check covers",
  );
  const status = (await providers.locator(".setup-status").innerText()).trim();
  assert(status === "Providers: not set up", `no keys on the harness: not set up; got ${status}`);
  log(`Providers: "${status}"; stages: ${lines.join(" | ")}`);

  // Debt 1: Test it sends this card's own check and says what it did; never "verified".
  posts.length = 0;
  await providers.getByRole("button", { name: "Test it" }).click();
  const outcome = providers.locator('p[role="status"]', { hasText: "Checked" });
  await outcome.waitFor({ timeout: 10_000 });
  const said = (await outcome.innerText()).trim();
  assert(
    said.endsWith("No key is saved for these stages, so no vendor was called."),
    `Providers Test it says no vendor was called; got "${said}"`,
  );
  assert(
    JSON.stringify(posts) === '["/api/owner/setup/providers/test"]',
    `Test it posts its card's check once; got ${posts.join(", ")}`,
  );
  assert(!/verified/i.test(await providers.innerText()), "no card claims verified");
  assert(
    (await providers
      .getByRole("button", { name: "Test it" })
      .evaluate((b) => b === document.activeElement)) === true,
    "focus returns to Test it after the check",
  );
  log(`Providers Test it: "${said}"`);

  // Debt 2: Local models turns red when a company has local models on and cloud backup off.
  const local = card("local_models");
  assert(
    (await local.locator(".setup-status").innerText()).trim() ===
      "Local models: off for every company ✓",
    "Local models: off for every company on the harness",
  );
  await api(ctx, "POST", "/api/owner/local-models/company", {
    company_id: ctx.testCompanyId,
    text_enabled: true,
    allow_cloud_backup: false,
  });
  try {
    await open(ctx, page);
    const st = (await local.locator(".setup-status").innerText()).trim();
    assert(st === "Local models: cloud backup off for 1 company", `local status: ${st}`);
    const items = await local.locator("ul.setup-steps li").allInnerTexts();
    assert(
      items.length === 1 && items[0].endsWith(": local models on, cloud backup off"),
      `local detail names the company; got ${JSON.stringify(items)}`,
    );
    const fix = local.getByRole("link", { name: "Fix it" });
    assert(
      (await fix.getAttribute("href")) === "/owner/local-models.html",
      "Local models Fix it opens the Local models page",
    );
    posts.length = 0;
    await local.getByRole("button", { name: "Test it" }).click();
    const localSaid = local.locator('p[role="status"]', { hasText: "Checked" });
    await localSaid.waitFor({ timeout: 10_000 });
    assert(
      (await localSaid.innerText())
        .trim()
        .endsWith("Read every company's local-model switches and cloud backup again."),
      "Local models Test it says it read the switches again",
    );
    assert(
      JSON.stringify(posts) === '["/api/owner/setup/local_models/test"]',
      `Local models Test it posts its check; got ${posts.join(", ")}`,
    );
    log(`Local models with backup off: "${st}", ${items[0]}, Fix it → local-models.html`);
  } finally {
    await api(ctx, "POST", "/api/owner/local-models/company", {
      company_id: ctx.testCompanyId,
      text_enabled: false,
      allow_cloud_backup: true,
    });
  }
}
