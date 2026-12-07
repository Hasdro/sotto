export const id = "TD-6";
export const title =
  "Prompt studio (debt 6): Test, Publish and Back to default keep unsaved editor text intact";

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

export async function run({ ctx, page, assert }) {
  const listing = await api(ctx, "GET", "/api/owner/prompts");
  const seed = listing.prompts.find((p) => p.key === KEY);
  const draft = await api(ctx, "POST", "/api/owner/prompts", {
    key: KEY,
    body: `${seed.seed.body}\n\nTD-6 draft version.`,
    scope: "platform",
  });
  let liveId = draft.id;
  try {
    await page.goto(`${ctx.baseUrl}/owner#v-prompts`);
    await page.reload();
    await page.locator("#v-prompts").waitFor({ state: "visible", timeout: 10_000 });
    await page.locator("#v-prompts > .skel").waitFor({ state: "detached", timeout: 10_000 });
    await page.locator("#promptKey").selectOption(KEY);

    const unsaved = `${seed.seed.body}\n\nTD-6 UNSAVED EDITOR TEXT`;
    await page.locator("#promptBody").fill(unsaved);

    // 1. Test preserves unsaved editor text
    const draftRow = page
      .locator("#promptVersions tbody tr", {
        has: page.locator("td", { hasText: "Draft" }),
      })
      .first();
    await draftRow.getByRole("button", { name: "Test", exact: true }).click();
    await page.locator("#toast", { hasText: "tested" }).waitFor({ timeout: 15_000 });
    assert(
      (await page.locator("#promptBody").inputValue()) === unsaved,
      "unsaved prompt text survives Test",
    );

    // 2. Publish preserves unsaved editor text
    const publishBtn = draftRow.getByRole("button", { name: "Publish", exact: true });
    await publishBtn.waitFor({ state: "visible", timeout: 5_000 });
    await publishBtn.click();
    await page.locator("#toast", { hasText: "is live" }).waitFor({ timeout: 10_000 });
    assert(
      (await page.locator("#promptBody").inputValue()) === unsaved,
      "unsaved prompt text survives Publish",
    );

    // 3. Back to default preserves unsaved editor text
    const liveRow = page
      .locator("#promptVersions tbody tr", {
        has: page.locator("td", { hasText: "Live" }),
      })
      .first();
    await liveRow.getByRole("button", { name: "Back to default", exact: true }).click();
    await page
      .locator("#toast", { hasText: "Default version is live again" })
      .waitFor({ timeout: 10_000 });
    assert(
      (await page.locator("#promptBody").inputValue()) === unsaved,
      "unsaved prompt text survives Back to default",
    );
    liveId = null;
  } finally {
    if (liveId) {
      await api(ctx, "POST", `/api/owner/prompts/${liveId}/unpublish`, {}).catch(() => {});
    }
  }
}
