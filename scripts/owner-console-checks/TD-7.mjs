export const id = "TD-7";
export const title =
  "Section save (debt 7, D-149): multi-row edits send one batch request and leave nothing half-saved on failure";

export async function run({ ctx, page, assert }) {
  // 1. Engine defaults: two edited inputs send one PATCH with both keys; a server failure keeps the bar dirty and persists neither key.
  await page.goto(`${ctx.baseUrl}/owner#v-engine`);
  await page.reload();
  await page.locator("#v-engine").waitFor({ state: "visible", timeout: 10_000 });
  const inputs = page.locator("#engineDefaultsBox input[type=number]");
  await inputs.nth(1).waitFor({ timeout: 10_000 });

  const v0 = await inputs.nth(0).inputValue();
  const v1 = await inputs.nth(1).inputValue();
  const bump = async (loc) =>
    loc.evaluate((el) => {
      const min = el.min === "" ? -Infinity : Number(el.min);
      const max = el.max === "" ? Infinity : Number(el.max);
      const step = el.step && el.step !== "any" ? Number(el.step) : 1;
      const cur = Number(el.value);
      return String(cur + step <= max ? cur + step : Math.max(min, cur - step));
    });
  const n0 = await bump(inputs.nth(0));
  const n1 = await bump(inputs.nth(1));

  const patchBodies = [];
  await page.route("**/api/owner/engine-defaults", async (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
    patchBodies.push(JSON.parse(route.request().postData() || "{}"));
    await route.fulfill({
      status: 400,
      contentType: "application/json",
      body: JSON.stringify({ code: "invalid", error: "simulated batch failure" }),
    });
  });

  await inputs.nth(0).fill(n0);
  await inputs.nth(1).fill(n1);
  const bar = page.locator("#v-engine .savebar");
  assert(
    (await bar.locator(".savebar-count").textContent()).trim() === "2 changes",
    "2 changes counted",
  );
  await bar.getByRole("button", { name: "Save changes" }).click();
  await page.locator("#toast", { hasText: "simulated batch failure" }).waitFor({ timeout: 10_000 });
  assert(patchBodies.length === 1, `exactly 1 batch PATCH sent (got ${patchBodies.length})`);
  assert(
    Object.keys(patchBodies[0]).length === 2,
    `batch PATCH carries both changed keys (${Object.keys(patchBodies[0]).join(", ")})`,
  );
  assert(
    (await bar.locator(".savebar-count").textContent()).trim() === "2 changes",
    "bar stays dirty on failure",
  );

  await page.unroute("**/api/owner/engine-defaults");
  await page.reload();
  await page.locator("#engineDefaultsBox input[type=number]").first().waitFor({ timeout: 10_000 });
  assert(
    (await page.locator("#engineDefaultsBox input[type=number]").nth(0).inputValue()) === v0,
    "first row unchanged",
  );
  assert(
    (await page.locator("#engineDefaultsBox input[type=number]").nth(1).inputValue()) === v1,
    "second row unchanged",
  );

  // 2. Real server-side atomic batch rollback on company models (PUT /api/owner/companies/{id}/routes).
  const cid = ctx.testCompanyId;
  const routesRes = await fetch(
    `${ctx.baseUrl}/api/owner/companies/${encodeURIComponent(cid)}/routes`,
    {
      headers: { cookie: ctx.cookieHeader },
    },
  );
  const routesBefore = (await routesRes.json()).stages;
  const badBatch = await fetch(
    `${ctx.baseUrl}/api/owner/companies/${encodeURIComponent(cid)}/routes`,
    {
      method: "PUT",
      headers: { "content-type": "application/json", cookie: ctx.cookieHeader },
      body: JSON.stringify({
        routes: [
          { stage: "suggest", provider: "groq", model: "openai/gpt-oss-20b" },
          { stage: "trigger", provider: "groq", model: "openai/gpt-oss-120b" },
        ],
      }),
    },
  );
  assert(
    badBatch.status === 409 || badBatch.status === 400,
    `unbenchmarked batch rejected (${badBatch.status})`,
  );
  const routesAfter = (
    await (
      await fetch(`${ctx.baseUrl}/api/owner/companies/${encodeURIComponent(cid)}/routes`, {
        headers: { cookie: ctx.cookieHeader },
      })
    ).json()
  ).stages;
  assert(
    JSON.stringify(routesAfter) === JSON.stringify(routesBefore),
    "company routes stayed completely unchanged after failed batch",
  );
}
