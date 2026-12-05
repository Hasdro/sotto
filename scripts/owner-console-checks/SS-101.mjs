export const id = "SS-101";
export const title = "R1 gate: an unbenchmarked model is refused on a live stage, accepted on a non-live one";

// An LLM model from the seed catalogue that no benchmark row exists for on the fresh test database.
const PROVIDER = "groq";
const MODEL = "openai/gpt-oss-20b";

export async function run({ ctx, page, assert }) {
  await page.goto(`${ctx.baseUrl}/owner/company.html?id=${encodeURIComponent(ctx.testCompanyId)}`);
  await page.locator("#page").waitFor({ state: "visible", timeout: 10_000 });

  const put = (stage) =>
    page.request.put(`${ctx.baseUrl}/api/owner/companies/${ctx.testCompanyId}/routes/${stage}`, {
      data: { provider: PROVIDER, model: MODEL },
      headers: { origin: ctx.baseUrl },
    });

  const live = await put("suggest");
  const liveBody = await live.json();
  assert(live.status() === 409, `live stage refused with 409; got ${live.status()}`);
  assert(liveBody.code === "benchmark_failed", `refusal code is benchmark_failed; got ${liveBody.code}`);
  assert(
    /suggest/.test(liveBody.error) && /no passing benchmark/.test(liveBody.error),
    `refusal names the stage and the reason; got "${liveBody.error}"`,
  );

  const other = await put("summary");
  assert(other.status() === 200, `non-live stage saved; got ${other.status()} ${await other.text()}`);
}
