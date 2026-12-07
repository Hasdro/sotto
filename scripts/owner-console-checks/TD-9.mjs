export const id = "TD-9";
export const title =
  "Labels & toasts (debt 9): stage names render in audit log and decision/requirement codes in toasts link to the glossary";

export async function run({ ctx, page, assert }) {
  // Trigger a harmless owner.stage.tested audit entry so the audit log holds a stage-keyed detail.
  await fetch(`${ctx.baseUrl}/api/owner/routes/suggest/test`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: ctx.cookieHeader },
    body: "{}",
  });

  await page.goto(`${ctx.baseUrl}/owner#v-audit`);
  await page.reload();
  await page.locator("#v-audit").waitFor({ state: "visible", timeout: 10_000 });
  await page.locator("#audit tbody tr").first().waitFor({ timeout: 10_000 });

  const stageRow = page.locator("#audit tbody tr", { hasText: "owner.stage.tested" }).first();
  await stageRow.waitFor({ timeout: 10_000 });
  const nameText = (await stageRow.locator(".label-name").textContent()).trim();
  const rawText = (await stageRow.locator(".raw-key").textContent()).trim();
  assert(
    nameText.startsWith("Live suggestion (main)"),
    `stage audit row shows registry name; got "${nameText}"`,
  );
  assert(rawText === "suggest", `stage audit row keeps raw key "suggest"; got "${rawText}"`);

  // Codes inside toast render as glossary links and pause auto-hide while hovered.
  await page.evaluate(() => window.toast("Meets R1 (D-059)"));
  const toastEl = page.locator("#toast");
  await toastEl.waitFor({ state: "visible", timeout: 3_000 });
  const r1Link = toastEl.locator('a.code-link[href="/owner/glossary.html#R1"]');
  const dLink = toastEl.locator('a.code-link[href="/owner/glossary.html#D-059"]');
  assert((await r1Link.count()) === 1, "R1 inside toast links to glossary");
  assert((await dLink.count()) === 1, "D-059 inside toast links to glossary");

  await toastEl.hover();
  await page.waitForTimeout(3100);
  assert(await toastEl.isVisible(), "toast remains visible while hovered");
}
