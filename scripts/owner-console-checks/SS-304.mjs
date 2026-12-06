export const id = "SS-304";
export const title =
  "Prompt studio: Publish gated with its reason, Test column results, warn before discarding a draft, searchable company picker";

const KEY = "summary";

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

const flat = (s) => s.replace(/\s+/g, " ").trim();

async function openPrompts(ctx, page) {
  await page.goto(`${ctx.baseUrl}/owner#v-prompts`);
  // A hash-only navigation keeps the loaded page; reload so routes set since then apply.
  await page.reload();
  await page.locator("#v-prompts").waitFor({ state: "visible", timeout: 10_000 });
  await page.locator("#v-prompts > .skel").waitFor({ state: "detached", timeout: 10_000 });
  await page.locator("#promptKey option").first().waitFor({ state: "attached", timeout: 10_000 });
}

export async function run({ ctx, page, assert }) {
  const listing = await api(ctx, "GET", "/api/owner/prompts");
  const seed = listing.prompts.find((p) => p.key === KEY);
  const otherKey = listing.prompts.find((p) => p.key !== KEY && p.seed.body !== seed.seed.body).key;
  const otherBody = listing.prompts.find((p) => p.key === otherKey).seed.body;
  const draft = await api(ctx, "POST", "/api/owner/prompts", {
    key: KEY,
    body: `${seed.seed.body}\n\nSS-304 check line.`,
    scope: "platform",
  });
  const vid = draft.id;
  assert(vid, "the draft version was created");
  let liveId = null;
  try {
    await openPrompts(ctx, page);
    await page.locator("#promptKey").selectOption(KEY);
    const row = page.locator("#promptVersions tbody tr", {
      has: page.locator("td", { hasText: "Draft" }),
    });
    await row.first().waitFor({ state: "visible", timeout: 10_000 });

    // (1) Publish is shown but disabled, with the reason, before a passing test
    const publish = row.getByRole("button", { name: "Publish", exact: true });
    assert((await publish.count()) === 1, "an untested draft shows a Publish button");
    assert(await publish.isDisabled(), "Publish is disabled until a passing test exists");
    assert(
      /Test this version first/.test(await row.innerText()),
      `the disabled Publish states why; got "${flat(await row.innerText())}"`,
    );
    assert(
      /Not tested/.test(await row.locator("td").nth(2).innerText()),
      "the Test column says Not tested before a test",
    );

    // (2) After a passing test: Test column shows quality, Publish enables
    await row.getByRole("button", { name: "Test", exact: true }).click();
    await page.locator("#toast", { hasText: "tested" }).waitFor({ timeout: 15_000 });
    const rowAfter = page.locator("#promptVersions tbody tr", {
      has: page.locator("td", { hasText: "Draft" }),
    });
    const testCell = flat(await rowAfter.locator("td").nth(2).innerText());
    assert(
      /Pass/.test(testCell) && /quality 100%/.test(testCell),
      `Test column shows the result; got "${testCell}"`,
    );
    const publishAfter = rowAfter.getByRole("button", { name: "Publish", exact: true });
    assert(await publishAfter.isEnabled(), "Publish is enabled after a passing test");
    assert(
      !/Test this version first/.test(await rowAfter.innerText()),
      "the reason is gone once Publish is enabled",
    );

    // The seed row no longer shows a bare dash and has no empty cells
    const seedRow = page.locator("#promptVersions tbody tr").last();
    const seedTest = flat(await seedRow.locator("td").nth(2).innerText());
    assert(
      seedTest && seedTest !== "—",
      `the seed row's Test column is explained; got "${seedTest}"`,
    );
    assert(
      flat(await seedRow.locator("td").nth(3).innerText()) !== "",
      "the seed row's Actions cell says why it has no actions",
    );

    // Quality · latency from a stored live-path result, and a failed one keeps Publish off
    const fake = (t) =>
      page.route("**/api/owner/prompts", async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const resp = await route.fetch();
        const json = await resp.json();
        for (const p of json.prompts) for (const v of p.versions) if (v.id === vid) v.test = t;
        await route.fulfill({ response: resp, json });
      });
    await fake({ passed: true, quality: 0.9, baseline_quality: 0.8, p50_ms: 700, p95_ms: 1200 });
    await openPrompts(ctx, page);
    await page.locator("#promptKey").selectOption(KEY);
    const live = page.locator("#promptVersions tbody tr", {
      has: page.locator("td", { hasText: "Draft" }),
    });
    const liveCell = flat(await live.locator("td").nth(2).innerText());
    assert(
      /quality 90%/.test(liveCell) && /p95 1200 ms/.test(liveCell),
      `Test column shows quality and latency; got "${liveCell}"`,
    );
    await page.unroute("**/api/owner/prompts");
    await fake({ passed: false, quality: 0.5, baseline_quality: 0.8, p50_ms: 900, p95_ms: 2000 });
    await openPrompts(ctx, page);
    await page.locator("#promptKey").selectOption(KEY);
    const failed = page.locator("#promptVersions tbody tr", {
      has: page.locator("td", { hasText: "Draft" }),
    });
    await failed.first().waitFor({ state: "visible" });
    assert(
      await failed.getByRole("button", { name: "Publish", exact: true }).isDisabled(),
      "a failed test keeps Publish disabled",
    );
    assert(
      /test failed/i.test(await failed.innerText()),
      `a failed test says so next to Publish; got "${flat(await failed.innerText())}"`,
    );
    await page.unroute("**/api/owner/prompts");

    // (3) Dirty check on prompt switch
    await openPrompts(ctx, page);
    await page.locator("#promptKey").selectOption(KEY);
    const body = page.locator("#promptBody");
    const original = await body.inputValue();
    await page.locator("#promptKey").selectOption(otherKey);
    assert(
      (await body.inputValue()) === otherBody,
      "a clean switch loads the other prompt without asking",
    );
    assert(
      !(await page.locator("#confirmDialog").evaluate((d) => d.open)),
      "no dialog on a clean switch",
    );
    await page.locator("#promptKey").selectOption(KEY);
    await body.fill(`${original} UNSAVED EDIT`);
    await page.locator("#promptKey").selectOption(otherKey);
    assert(
      await page.locator("#confirmDialog").evaluate((d) => d.open),
      "a dirty switch opens the confirm dialog",
    );
    assert(
      /unsaved/i.test(await page.locator("#confirmTitle").innerText()),
      "the dialog names the unsaved draft",
    );
    await page.locator("#confirmCancel").click();
    assert(
      (await page.locator("#promptKey").inputValue()) === KEY,
      "Cancel keeps the same prompt selected",
    );
    assert((await body.inputValue()).endsWith("UNSAVED EDIT"), "Cancel keeps the draft text");
    await page.locator("#promptKey").selectOption(otherKey);
    await page.locator("#confirmOk").click();
    await page.waitForFunction((b) => document.querySelector("#promptBody").value === b, otherBody);
    assert(
      (await page.locator("#promptKey").inputValue()) === otherKey,
      "Discard switches to the other prompt",
    );

    // (4) Company picker is the shared SearchSelect; Validate follows it
    const picker = page.locator("#promptCompany");
    assert((await picker.getAttribute("role")) === "combobox", "#promptCompany is a SearchSelect");
    assert((await page.locator("select#promptCompany").count()) === 0, "no native company select");
    assert(await picker.isDisabled(), "the company picker is disabled at platform level");
    await page.locator("#promptScope").selectOption("company");
    await page.waitForFunction(() => !document.querySelector("#promptCompany").disabled, null, {
      timeout: 10_000,
    });
    assert(await picker.isEnabled(), "the company picker enables at company level");
    await page.locator("#promptCompanyMode").selectOption("addendum");
    const saveAddendum = page.locator("#saveAddendumBtn");
    assert(await saveAddendum.isDisabled(), "Save addendum is disabled while no company is chosen");
    assert(
      /Company/.test(await page.locator("#promptAddendumWrap .field-hint").innerText()),
      "the hint names Company",
    );
    await picker.fill("Test — do not use");
    await page
      .locator(`#${await picker.getAttribute("aria-controls")}`)
      .waitFor({ state: "visible" });
    const [req] = await Promise.all([
      page.waitForRequest((r) =>
        r.url().includes(`/api/owner/prompts?company_id=${ctx.testCompanyId}`),
      ),
      page.keyboard.press("Enter"),
    ]);
    assert(req, "choosing the company loads its prompts with the exact company id");
    assert(
      (await picker.inputValue()) === "Test — do not use",
      "the picked company shows its name",
    );
    await page.locator("#promptCompanyMode").selectOption("addendum");
    assert(await saveAddendum.isEnabled(), "Save addendum enables once a company is chosen");

    // Publish goes live (server gating unchanged)
    await page.locator("#promptScope").selectOption("platform");
    await page.locator("#promptKey").selectOption(KEY);
    const pubRow = page.locator("#promptVersions tbody tr", {
      has: page.locator("td", { hasText: "Draft" }),
    });
    await pubRow.getByRole("button", { name: "Publish", exact: true }).click();
    await page.locator("#toast", { hasText: "is live" }).waitFor({ timeout: 10_000 });
    liveId = vid;
    const after = await api(ctx, "GET", "/api/owner/prompts");
    const v = after.prompts.find((p) => p.key === KEY).versions.find((x) => x.id === vid);
    assert(v.status === "published", "the version is published on the server");
  } finally {
    if (liveId)
      await api(ctx, "POST", `/api/owner/prompts/${liveId}/unpublish`, {}).catch(() => {});
  }
}
