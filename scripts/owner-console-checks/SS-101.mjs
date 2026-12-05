export const id = "SS-101";
export const title =
  "R1 gate: an unbenchmarked model is refused on a live stage, accepted on a non-live one";

// An LLM model from the seed catalogue that no benchmark row exists for on the fresh test database.
const PROVIDER = "groq";
const MODEL = "openai/gpt-oss-20b";

export async function run({ ctx, page, assert }) {
  await page.goto(`${ctx.baseUrl}/owner/company.html?id=${encodeURIComponent(ctx.testCompanyId)}`);
  await page.locator("#page").waitFor({ state: "visible", timeout: 10_000 });

  // Through the console: Model routing view, type the model into the stage's row, press Use.
  await page.goto(`${ctx.baseUrl}/owner`);
  await page.locator('button[data-view="routing"]').click();
  const useModel = async (rowLabel) => {
    const row = page.locator("#routing tbody tr", {
      has: page.locator("th", { hasText: rowLabel }),
    });
    await row.first().waitFor({ state: "visible", timeout: 10_000 });
    await row.locator('select[aria-label^="Vendor for"]').selectOption(PROVIDER);
    await row.locator('input[aria-label^="Model for"]').fill(MODEL);
    await row.getByRole("button", { name: "Use", exact: true }).click();
  };
  const toast = page.locator("#toast");

  await useModel("Live suggestion (main)");
  await toast
    .filter({ hasText: "no passing benchmark" })
    .waitFor({ state: "visible", timeout: 5_000 });
  const refusal = await toast.innerText();
  assert(
    /suggest/.test(refusal) && /no passing benchmark/.test(refusal),
    `UI refusal names the stage and the reason; got "${refusal}"`,
  );

  await useModel("After-call summary");
  await toast.filter({ hasText: "changed; the next call uses it" }).waitFor({
    state: "visible",
    timeout: 5_000,
  });
  assert(
    /After-call summary changed/.test(await toast.innerText()),
    "non-live stage accepted through the UI",
  );

  const put = (stage) =>
    page.request.put(`${ctx.baseUrl}/api/owner/companies/${ctx.testCompanyId}/routes/${stage}`, {
      data: { provider: PROVIDER, model: MODEL },
      headers: { origin: ctx.baseUrl },
    });

  const live = await put("suggest");
  const liveBody = await live.json();
  assert(live.status() === 409, `live stage refused with 409; got ${live.status()}`);
  assert(
    liveBody.code === "benchmark_failed",
    `refusal code is benchmark_failed; got ${liveBody.code}`,
  );
  assert(
    /suggest/.test(liveBody.error) && /no passing benchmark/.test(liveBody.error),
    `refusal names the stage and the reason; got "${liveBody.error}"`,
  );

  const other = await put("summary");
  assert(
    other.status() === 200,
    `non-live stage saved; got ${other.status()} ${await other.text()}`,
  );
}
