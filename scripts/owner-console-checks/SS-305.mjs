export const id = "SS-305";
export const title = "Features: one order, stated autosave, confirm in both directions";

export async function run({ ctx, page, assert }) {
  await page.goto(`${ctx.baseUrl}/owner#v-features`);
  await page.locator("#app").waitFor({ state: "visible", timeout: 10_000 });
  await page
    .locator("#v-features > .skel")
    .waitFor({ state: "detached", timeout: 10_000 })
    .catch(() => {});
  await page.locator("#kills tbody tr button.danger").first().waitFor({ timeout: 10_000 });
  await page.locator("#matrix tbody input[type=checkbox]").first().waitFor({ timeout: 10_000 });

  // 1. One list, one order, one grouping: the entitlements rows follow the kill-switch rows.
  const rowsOf = (sel) =>
    page.$$eval(`${sel} tbody tr`, (trs) =>
      trs.map(
        (tr) =>
          (tr.classList.contains("group-row") ? "G:" : "F:") +
          tr.querySelector("th").textContent.trim(),
      ),
    );
  const kills = await rowsOf("#kills");
  const matrix = await rowsOf("#matrix");
  assert(kills.filter((r) => r.startsWith("F:")).length >= 10, "feature list is not empty");
  assert(
    JSON.stringify(kills) === JSON.stringify(matrix),
    `same rows, same order, same grouping.\nkills:  ${kills.join(" | ")}\nmatrix: ${matrix.join(" | ")}`,
  );

  // 2. Autosave is stated beside the entitlements table; there is no Save button.
  const panel = page.locator("#matrix").locator("xpath=ancestor::div[contains(@class,'panel')]");
  assert(
    /Changes save automatically/.test((await panel.textContent()) ?? ""),
    "autosave statement beside the entitlements table",
  );
  assert((await panel.getByRole("button", { name: /save/i }).count()) === 0, "no Save button");
  const patches = [];
  page.on("request", (r) => {
    if (r.method() === "PATCH" && r.url().includes("/features")) patches.push(r.url());
  });
  const box = page.locator("#matrix tbody input[type=checkbox]").first();
  const was = await box.isChecked();
  await box.click();
  await page.waitForFunction(
    (w) => document.querySelector("#matrix tbody input[type=checkbox]").checked !== w,
    was,
  );
  assert(patches.length === 1, `one PATCH on change (${patches.length})`);
  await page.locator("#matrix tbody input[type=checkbox]").first().click();
  await page.waitForFunction(
    (w) => document.querySelector("#matrix tbody input[type=checkbox]").checked === w,
    was,
  );

  // 3. Dialog in both directions; Cancel changes nothing.
  const dlg = page.locator("#confirmDialog");
  const puts = [];
  page.on("request", (r) => {
    if (r.method() === "PUT" && r.url().includes("/kill")) puts.push(r.postData());
  });
  const off = page.locator("#kills tbody tr button.danger").first();
  await off.click();
  await dlg.waitFor({ state: "visible", timeout: 5_000 });
  assert(/Turn off/.test(await page.locator("#confirmTitle").textContent()), "kill dialog title");
  await page.locator("#confirmCancel").click();
  await dlg.waitFor({ state: "hidden", timeout: 5_000 });
  assert(puts.length === 0, "cancelling the kill dialog sends nothing");
  const featureId = await off.getAttribute("data-feature");
  await off.click();
  await dlg.waitFor({ state: "visible", timeout: 5_000 });
  await page.locator("#confirmInput").fill(featureId);
  await page.locator("#confirmOk").click();
  await dlg.waitFor({ state: "hidden", timeout: 5_000 });
  const on = page.locator(`#kills button[data-feature="${featureId}"]`);
  await page.waitForFunction(
    (f) =>
      document.querySelector(`#kills button[data-feature="${f}"]`)?.textContent === "Turn back on",
    featureId,
  );
  assert(puts.length === 1, "confirmed kill sent once");

  await on.click();
  await dlg.waitFor({ state: "visible", timeout: 5_000 });
  assert(
    /back on/i.test(await page.locator("#confirmTitle").textContent()),
    "turn-on dialog title",
  );
  assert(
    (await page.locator("#confirmBlast").textContent()).includes("every company"),
    "blast radius stated",
  );
  await page.locator("#confirmClose").click();
  await dlg.waitFor({ state: "hidden", timeout: 5_000 });
  assert(puts.length === 1, "closing the turn-on dialog sends nothing");
  assert((await on.textContent()) === "Turn back on", "still off after cancel");
  await on.click();
  await dlg.waitFor({ state: "visible", timeout: 5_000 });
  assert(await page.locator("#confirmOk").isDisabled(), "turn-on stays disabled until typed");
  await page.locator("#confirmInput").fill("wrong");
  assert(await page.locator("#confirmOk").isDisabled(), "a wrong text keeps it disabled");
  await page.locator("#confirmInput").fill(featureId);
  assert(await page.locator("#confirmOk").isEnabled(), "typing the feature id enables it");
  await page.locator("#confirmOk").click();
  await dlg.waitFor({ state: "hidden", timeout: 5_000 });
  await page.waitForFunction(
    (f) =>
      document.querySelector(`#kills button[data-feature="${f}"]`)?.textContent ===
      "Turn off for everyone",
    featureId,
  );
  assert(
    puts.length === 2 && puts[1].includes('"killed":false'),
    "confirmed turn-on sent killed:false",
  );
}
