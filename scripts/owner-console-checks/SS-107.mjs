export const id = "SS-107";
export const title =
  "Every primary action is disabled until its required fields are valid and names what is missing";

const hintOf = (scope) => scope.locator(".field-hint").first();

async function view(page, name) {
  await page.locator(`button[data-view="${name}"]`).click({ force: true });
  await page.locator(`#v-${name}`).waitFor({ state: "visible", timeout: 10_000 });
  // SS-108b: the view's blocks stay hidden behind a skeleton until its load finishes.
  await page.locator(`#v-${name} > .skel`).waitFor({ state: "detached", timeout: 10_000 });
}

// Empty -> disabled + hint naming `label`; after `fill()` -> enabled and the hint is gone.
async function emptyThenFilled({ assert, button, hint, label, fill, name }) {
  assert(await button.isDisabled(), `${name}: disabled while empty`);
  const text = ((await hint.textContent()) || "").trim();
  assert(text.includes(label), `${name}: hint names "${label}"; got "${text}"`);
  await fill();
  assert(await button.isEnabled(), `${name}: enabled once filled`);
  assert(!((await hint.textContent()) || "").trim(), `${name}: hint clears once filled`);
}

export async function run({ ctx, page, assert }) {
  const cid = ctx.testCompanyId;
  await page.goto(`${ctx.baseUrl}/owner`);
  await page
    .locator('button[data-view="companies"]')
    .waitFor({ state: "visible", timeout: 10_000 });

  // --- Create (dialog) ---------------------------------------------------------------
  await view(page, "companies");
  await page.locator("#newCompany").click({ force: true });
  const create = page.locator('#newForm button[type="submit"]');
  await emptyThenFilled({
    assert,
    name: "Create",
    button: create,
    hint: hintOf(page.locator("#newDialog")),
    label: "Company name",
    fill: async () => {
      await page.fill("#nName", `SS107 Co ${Date.now()}`);
      await page.fill("#nAdmin", "Val Idator");
      await page.fill("#nEmail", "not-an-email");
      assert(await create.isDisabled(), "Create: a malformed email keeps it disabled");
      await page.fill("#nEmail", `ss107-${Date.now()}@example.test`);
    },
  });
  await create.click({ force: true });
  await page
    .locator("#secretDialog, #sDone")
    .first()
    .waitFor({ state: "visible", timeout: 10_000 });
  await page.locator("#sDone").click({ force: true });

  // --- Account forms -----------------------------------------------------------------
  await view(page, "account");
  const forms = [
    [
      "Change password",
      "#pwForm",
      "Current password",
      async () => {
        await page.fill("#pwCur", "x");
        await page.fill("#pwNew", "short");
        assert(
          await page.locator("#pwForm button[type=submit]").isDisabled(),
          "Change password: <10 chars stays disabled",
        );
        await page.fill("#pwNew", "long-enough-pw-1");
      },
    ],
    [
      "Save client",
      "#zohoForm",
      "Client ID",
      async () => {
        await page.fill("#zohoId", "id");
        await page.fill("#zohoSecret", "secret");
      },
    ],
    [
      "Save mailbox",
      "#smtpForm",
      "SMTP server",
      async () => {
        await page.fill("#smtpHost", "smtp.example.test");
        await page.fill("#smtpUser", "u");
        await page.fill("#smtpFromName", "AGN");
        await page.fill("#smtpFrom", "a@example.test");
      },
    ],
    [
      "GitHub Save",
      "#githubForm",
      "Repository",
      async () => {
        await page.fill("#githubRepo", "owner/repo");
      },
    ],
  ];
  for (const [name, form, label, fill] of forms) {
    const scope = page.locator(form);
    await emptyThenFilled({
      assert,
      name,
      button: scope.locator("button[type=submit]"),
      hint: hintOf(scope),
      label,
      fill,
    });
  }

  // --- Zoho clients ------------------------------------------------------------------
  await view(page, "zoho");
  for (const [name, form, label, fill] of [
    [
      "Save (data centre)",
      "#dcForm",
      "Client ID",
      async () => {
        await page.fill("#dcId", "id");
        await page.fill("#dcSecret", "secret");
      },
    ],
    [
      "Save override",
      "#ovrForm",
      "Client ID",
      async () => {
        // SS-306: the company is a searchable picker now, so it is chosen like a user would.
        await page.fill("#ovrCompany", "Test — do not use");
        await page.keyboard.press("Enter");
        await page.fill("#ovrId", "id");
        await page.fill("#ovrSecret", "secret");
      },
    ],
  ]) {
    const scope = page.locator(form);
    await emptyThenFilled({
      assert,
      name,
      button: scope.locator("button[type=submit]"),
      hint: hintOf(scope),
      label,
      fill,
    });
  }

  // --- Engine: integration source ----------------------------------------------------
  await view(page, "engine");
  {
    const scope = page.locator("#engineIntegrationForm");
    await emptyThenFilled({
      assert,
      name: "Add integration source",
      button: scope.locator("button[type=submit]"),
      hint: hintOf(scope),
      label: "Integration source key",
      fill: () => page.fill("#engineIntegrationInput", "ss107test"),
    });
  }

  // --- Prompts: Save draft ------------------------------------------------------------
  await view(page, "prompts");
  {
    const save = page.locator("#saveDraftBtn");
    await page.locator("#promptBody").waitFor({ state: "visible", timeout: 10_000 });
    await page.fill("#promptBody", "");
    assert(await save.isDisabled(), "Save draft: disabled with empty prompt text");
    assert(
      ((await hintOf(page.locator("#promptBodyWrap")).textContent()) || "").includes("Prompt text"),
      "Save draft: hint names Prompt text",
    );
    await page.fill("#promptBody", "Draft text");
    assert(await save.isEnabled(), "Save draft: enabled once filled");
  }

  // --- Provider keys: Save/Replace + Rotate, per row ----------------------------------
  await view(page, "providers");
  {
    const row = page.locator("#providers tbody tr").first();
    await row.waitFor({ state: "visible", timeout: 10_000 });
    const actions = row.locator(".act button.primary, .act button:text-is('Replace')");
    const n = await actions.count();
    assert(n >= 1, "Provider key: a Save/Replace button exists");
    for (let i = 0; i < n; i += 1)
      assert(await actions.nth(i).isDisabled(), `Provider key: button ${i} disabled while empty`);
    assert(
      ((await hintOf(row).textContent()) || "").includes("key is required"),
      "Provider key: hint names the key",
    );
    await row.locator("input").fill("sk-test-value");
    for (let i = 0; i < n; i += 1)
      assert(await actions.nth(i).isEnabled(), `Provider key: button ${i} enabled once pasted`);
  }

  // --- Spend: Set cap (defence in depth: the toast guard stays in the code) -----------
  await view(page, "spend");
  {
    const row = page.locator("#spend tbody tr", { hasText: "" }).first();
    await row.waitFor({ state: "visible", timeout: 10_000 });
    const setCap = row.getByRole("button", { name: "Set cap" });
    await emptyThenFilled({
      assert,
      name: "Set cap",
      button: setCap,
      hint: hintOf(row),
      label: "Monthly cap",
      fill: () => row.locator("input").fill("123"),
    });
    await setCap.click({ force: true });
    await page.waitForFunction(
      () => document.querySelector("#toast, .toast")?.textContent?.includes("cap saved"),
      null,
      { timeout: 10_000 },
    );
  }

  // --- Company page: Add provider (conditional header name), Save source --------------
  await page.goto(`${ctx.baseUrl}/owner/company.html?id=${cid}`);
  await page.locator("#cp-name").scrollIntoViewIfNeeded({ timeout: 15_000 });
  {
    const add = page.getByRole("button", { name: "Add provider" });
    const box = page.locator(".custom-provider");
    await emptyThenFilled({
      assert,
      name: "Add provider",
      button: add,
      hint: hintOf(box),
      label: "Name",
      fill: async () => {
        await page.fill("#cp-name", "SS107 provider");
        assert(await add.isDisabled(), "Add provider: Base URL still missing");
        await page.fill("#cp-base", "https://llm.example.test/v1");
      },
    });
    await page.selectOption("#cp-auth", "custom-header");
    assert(await add.isDisabled(), "Add provider: custom-header needs a header name");
    assert(
      ((await hintOf(box).textContent()) || "").includes("Custom header name"),
      "Add provider: hint names Custom header name",
    );
    await page.fill("#cp-header", "X-Api-Key");
    assert(await add.isEnabled(), "Add provider: enabled once the header name is given");
    await page.selectOption("#cp-auth", "bearer");
    assert(await add.isEnabled(), "Add provider: header name not required for bearer");
    await add.click({ force: true });
    await page.waitForFunction(
      () => document.body.textContent.includes("Custom provider added"),
      null,
      { timeout: 10_000 },
    );
  }
  {
    const input = page.locator("#compIntegrationInput");
    await input.scrollIntoViewIfNeeded();
    const form = page.locator("form.engine-integ-form");
    await emptyThenFilled({
      assert,
      name: "Save source",
      button: form.getByRole("button", { name: "Save source" }),
      hint: hintOf(form),
      label: "Integration name",
      fill: () => input.fill("ss107test"),
    });
  }
}
