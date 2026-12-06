export const id = "SS-310";
export const title =
  "Voice coach: section Save bar, scoped spend label, defined status set, human stage names, plural fix";

export async function run({ ctx, page, assert }) {
  await page.goto(`${ctx.baseUrl}/owner/coach.html`);
  await page.locator("#coach-rows .skel").waitFor({ state: "detached", timeout: 15_000 });
  const rows = page.locator("#coach-rows tr");
  await rows.first().waitFor({ timeout: 10_000 });

  // 1. One section Save bar; no per-row Save; checkboxes are pure controls.
  const bar = page.locator(".savebar");
  const save = bar.getByRole("button", { name: "Save changes" });
  const reset = bar.getByRole("button", { name: "Reset", exact: true });
  const count = bar.locator(".savebar-count");
  assert((await bar.count()) === 1, "exactly one Save bar");
  assert(
    (await page.getByRole("button", { name: "Save", exact: true }).count()) === 0,
    "no per-row Save button remains",
  );
  assert(await save.isDisabled(), "Save changes disabled until something changes");
  assert(await reset.isDisabled(), "Reset disabled until something changes");
  assert((await count.textContent()).trim() === "No changes", "bar starts at No changes");

  const row = rows.first();
  const enabled = row.locator("input.js-enabled");
  const cap = row.locator("input.js-cap");
  const origEnabled = await enabled.isChecked();
  const origCap = await cap.inputValue();

  // Dirty count, change-back, Reset.
  await enabled.setChecked(!origEnabled);
  assert((await count.textContent()).trim() === "1 change", "toggle shows 1 change");
  await cap.fill("7");
  assert((await count.textContent()).trim() === "2 changes", "toggle + cap shows 2 changes");
  assert(
    (await row.locator(".js-min").textContent()).includes("min"),
    "estimated minutes follow the cap",
  );
  await enabled.setChecked(origEnabled);
  await cap.fill(origCap);
  assert(await save.isDisabled(), "changing back clears the dirty state");
  await enabled.setChecked(!origEnabled);
  await cap.fill("7");
  await reset.click();
  assert((await enabled.isChecked()) === origEnabled, "Reset restores the checkbox");
  assert((await cap.inputValue()) === origCap, "Reset restores the cap");
  assert(await save.isDisabled(), "bar clean after Reset");

  // Save persists through the same endpoint and payload.
  const puts = [];
  page.on("request", (r) => {
    if (r.method() === "PUT" && r.url().includes("/api/owner/coach/companies/"))
      puts.push(JSON.parse(r.postData() ?? "{}"));
  });
  await cap.fill("7");
  await enabled.setChecked(true);
  await enabled.locator("xpath=ancestor::tr//input[@class='js-stages']").setChecked(true);
  await save.click();
  await page.waitForFunction(
    () => document.querySelector(".savebar-count")?.textContent.trim() === "No changes",
    null,
    { timeout: 10_000 },
  );
  assert(puts.length === 1, `one PUT for the one changed company (got ${puts.length})`);
  assert(
    Object.keys(puts[0]).sort().join(",") === "cap_usd,enabled,stages_configured",
    `payload shape unchanged: ${Object.keys(puts[0])}`,
  );
  assert(puts[0].cap_usd === 7 && puts[0].enabled === true, "payload carries the edits");
  await page.reload();
  await page.locator("#coach-rows .skel").waitFor({ state: "detached", timeout: 15_000 });
  const again = page.locator("#coach-rows tr").first();
  assert((await again.locator("input.js-cap").inputValue()) === "7", "saved cap persists");
  assert(await again.locator("input.js-enabled").isChecked(), "saved enabled persists");

  // 2. Scoped spend label.
  const heads = (await page.locator("#coach-table thead th").allTextContents()).map((t) =>
    t.trim(),
  );
  assert(heads.includes("Voice coach spend this month"), `spend header scoped: ${heads}`);
  assert(!heads.includes("Month spend"), "old unscoped header gone");
  assert(!heads.includes("Actions"), "no actions column");

  // 3. Defined status set with meaning.
  const status = (await again.locator("td").nth(6).textContent()).trim();
  assert(status === "ok — within cap", `status text defined: "${status}"`);
  assert(
    (await page.locator("#coach-legend").textContent()).includes("cap reached"),
    "status legend lists the defined set",
  );

  // 4. Human stage names (no raw keys) and plural fix.
  const lead = await page.locator("#owner-shell .ss-lead").textContent();
  assert(!/coach_(stt|llm|tts)/.test(lead), `lead has no raw stage keys: ${lead}`);
  const msg = (await page.locator("#coach-status").textContent()).trim();
  assert(!/\b1 companies\b/.test(msg), `no "1 companies": ${msg}`);
  assert(/^\d+ compan(y|ies) loaded\.$/.test(msg), `status line: ${msg}`);
}
