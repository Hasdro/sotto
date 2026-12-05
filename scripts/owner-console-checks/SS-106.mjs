export const id = "SS-106";
export const title =
  "One section Save bar replaces per-row Saves (dirty count, change-back, Reset)";

// A different value inside the input's bounds, so the PATCH is accepted.
const bump = (input) =>
  input.evaluate((el) => {
    const min = el.min === "" ? -Infinity : Number(el.min);
    const max = el.max === "" ? Infinity : Number(el.max);
    const step = el.step && el.step !== "any" ? Number(el.step) : 1;
    const cur = Number(el.value);
    return String(cur + step <= max ? cur + step : Math.max(min, cur - step));
  });

const exactSaves = (scope) => scope.getByRole("button", { name: "Save", exact: true });

async function exerciseBar(page, assert, box, label) {
  const bar = box.locator(".savebar");
  const save = bar.getByRole("button", { name: "Save changes" });
  const reset = bar.getByRole("button", { name: "Reset", exact: true });
  const count = bar.locator(".savebar-count");
  assert((await bar.count()) === 1, `${label}: exactly one Save bar`);
  assert((await exactSaves(box).count()) === 0, `${label}: no per-row "Save" button remains`);
  assert(await save.isDisabled(), `${label}: Save changes is disabled until something changes`);
  assert(await reset.isDisabled(), `${label}: Reset is disabled until something changes`);

  const input = box.locator("table input[type=number]").first();
  const original = await input.inputValue();
  const next = await bump(input);

  await input.fill(next);
  assert((await count.textContent()).trim() === "1 change", `${label}: bar shows "1 change"`);
  assert(await save.isEnabled(), `${label}: Save changes enables when dirty`);
  assert(await reset.isEnabled(), `${label}: Reset enables when dirty`);

  await input.fill(original);
  assert(await save.isDisabled(), `${label}: changing back to the original disables the bar`);
  assert((await count.textContent()).trim() === "No changes", `${label}: back to "No changes"`);

  await input.fill(next);
  await reset.click();
  assert((await input.inputValue()) === original, `${label}: Reset restores the loaded value`);
  assert(await save.isDisabled(), `${label}: bar is clean after Reset`);

  await input.fill(next);
  await save.click();
  await page.waitForFunction(
    (sel) => {
      const b = document.querySelector(`${sel} .savebar-count`);
      return b && b.textContent.trim() === "No changes";
    },
    `#${await box.getAttribute("id")}`,
    { timeout: 10_000 },
  );
  return next;
}

export async function run({ ctx, page, assert }) {
  const cid = ctx.testCompanyId;

  // --- Company page ----------------------------------------------------------------------
  await page.goto(`${ctx.baseUrl}/owner/company.html?id=${encodeURIComponent(cid)}`);
  const engine = page.locator("#engineConfig");
  await engine.locator("table input[type=number]").first().waitFor({ timeout: 15_000 });
  await page.locator("#models .savebar").waitFor({ timeout: 15_000 });

  const plan = page.locator("#planForm");
  assert((await plan.locator(".savebar").count()) === 1, "plan: one Save bar");
  assert(
    await plan.getByRole("button", { name: "Save changes" }).isDisabled(),
    "plan: Save changes starts disabled",
  );
  assert(
    (await plan.getByRole("button", { name: "Save plan" }).count()) === 0,
    "plan: no Save plan",
  );
  await plan.locator("#fSeats").fill("3");
  assert(
    (await plan.locator(".savebar-count").textContent()).trim() === "1 change",
    "plan: editing seats shows 1 change",
  );

  const models = page.locator("#models");
  assert((await models.locator(".savebar").count()) === 1, "models: one Save bar");
  assert((await exactSaves(models).count()) === 0, "models: no per-row Save button");
  assert(
    await models.getByRole("button", { name: "Save changes" }).isDisabled(),
    "models: Save changes starts disabled",
  );

  const saved = await exerciseBar(page, assert, engine, "company engine");
  await page.reload();
  const again = page.locator("#engineConfig table input[type=number]").first();
  await again.waitFor({ timeout: 15_000 });
  assert((await again.inputValue()) === saved, "company engine: saved value persists on reload");

  // --- Platform Live AI & Engine ---------------------------------------------------------
  await page.goto(`${ctx.baseUrl}/owner`);
  await page.locator('button[data-view="engine"]').click({ force: true });
  const platform = page.locator("#engineDefaultsBox");
  await platform.locator("table input[type=number]").first().waitFor({ timeout: 15_000 });
  const platformSaved = await exerciseBar(page, assert, platform, "platform engine");
  await page.reload();
  await page.locator('button[data-view="engine"]').click({ force: true });
  const platformAgain = page.locator("#engineDefaultsBox table input[type=number]").first();
  await platformAgain.waitFor({ timeout: 15_000 });
  assert(
    (await platformAgain.inputValue()) === platformSaved,
    "platform engine: saved value persists on reload",
  );
}
