export const id = "SS-207";
export const title =
  "Providers: save shows the test result on the row, Deepgram is not verified, each row states method and date, Rotate warns, Bring your own default is truthful";

// The page's own /api/owner/providers and /api/owner/keys/* calls are answered here, so no
// request reaches a vendor. The server side (save runs the test, failed test keeps the key) is
// covered by tests/cloud/test_owner_providers.py with injected vendor testers.
export async function run({ ctx, page, assert }) {
  const real = await (
    await fetch(`${ctx.baseUrl}/api/owner/providers`, { headers: { cookie: ctx.cookieHeader } })
  ).json();
  const state = {
    window: 20,
    rows: new Map(), // key_env -> {ok, detail, method, verified, at}
  };
  const view = () => ({
    ...real,
    rotate_window_min: state.window,
    providers: real.providers.map((p) => ({
      ...p,
      key_set: state.rows.has(p.key_env),
      updated_at: state.rows.has(p.key_env) ? Date.now() : null,
      test: state.rows.get(p.key_env) ?? null,
    })),
  });
  const reply = (route, body) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  const calls = [];
  await page.route("**/api/owner/providers", (route) => reply(route, view()));
  await page.route("**/api/owner/keys/**", (route) => {
    const req = route.request();
    const env = new URL(req.url()).pathname.split("/")[4];
    calls.push(`${req.method()} ${new URL(req.url()).pathname}`);
    if (req.method() === "PUT") {
      const p = real.providers.find((x) => x.key_env === env);
      const t = Date.now();
      let result;
      if (p.kind === "llm")
        result = {
          ok: true,
          detail: "11 models available",
          method: "Listed 11 models",
          verified: true,
        };
      else if (p.id === "assemblyai")
        result = {
          ok: true,
          detail: "the vendor issued a streaming token",
          method: "Vendor issued a streaming token",
          verified: true,
        };
      else
        result = {
          ok: true,
          detail: "saved (this vendor has no test address)",
          method: "This vendor has no test — key saved, not verified",
          verified: false,
        };
      state.rows.set(env, { ...result, at: t });
      return reply(route, {
        ...view(),
        result: { ok: result.ok, detail: result.detail },
      });
    }
    return reply(route, view());
  });

  await page.goto(`${ctx.baseUrl}/owner`);
  await page.locator('button[data-view="providers"]').click({ force: true });
  await page.locator("#v-providers > .skel").waitFor({ state: "detached", timeout: 10_000 });
  const rowOf = (name) => page.locator("#providers tbody tr", { hasText: name }).first();
  const save = async (name, key) => {
    const row = rowOf(name);
    await row.locator("input").fill(key);
    await row.getByRole("button", { name: /^(Save|Replace)$/ }).click({ force: true });
  };

  // An LLM provider with a test address: the result appears on the row at once.
  const llm = real.providers.find((p) => p.kind === "llm");
  await save(llm.name, "test-key-not-real-0001");
  await rowOf(llm.name).getByText("Works", { exact: true }).waitFor({ timeout: 5_000 });
  let text = await rowOf(llm.name).innerText();
  assert(text.includes("Listed 11 models"), `LLM row states the method; got "${text}"`);
  assert(/just now|min ago/.test(text), `LLM row states when it was tested; got "${text}"`);

  // A token vendor.
  await save("AssemblyAI", "test-key-not-real-0002");
  await rowOf("AssemblyAI").getByText("Works", { exact: true }).waitFor({ timeout: 5_000 });
  text = await rowOf("AssemblyAI").innerText();
  assert(text.includes("Vendor issued a streaming token"), `token row; got "${text}"`);

  // Deepgram has no test address: never "Works".
  await save("Deepgram", "test-key-not-real-0003");
  await rowOf("Deepgram").getByText("Not verified", { exact: true }).waitFor({ timeout: 5_000 });
  text = await rowOf("Deepgram").innerText();
  assert(!text.includes("Works"), `Deepgram row never says Works; got "${text}"`);
  assert(
    text.includes("This vendor has no test") && text.includes("not verified"),
    `Deepgram row says it has no test; got "${text}"`,
  );
  assert(/just now|min ago/.test(text), `Deepgram row states the save time; got "${text}"`);

  // Rotate states the consequence, and Cancel sends nothing.
  const row = rowOf(llm.name);
  await row.locator("input").fill("test-next-key-not-real-0004");
  calls.length = 0;
  await row.getByRole("button", { name: "Rotate", exact: true }).click({ force: true });
  await page.locator("#confirmDialog").waitFor({ state: "visible", timeout: 5_000 });
  const body = await page.locator("#confirmBody").innerText();
  assert(
    body.includes("The old key stops working in 20 minutes"),
    `Rotate dialog states the consequence; got "${body}"`,
  );
  await page.locator("#confirmCancel").click({ force: true });
  await page.locator("#confirmDialog").waitFor({ state: "hidden", timeout: 5_000 });
  assert(calls.length === 0, `Cancel sends no request; got ${calls.join(", ")}`);

  // Bring your own states the real default.
  const sub = await page
    .locator("#v-providers .panel h2", { hasText: "Bring your own" })
    .innerText();
  assert(
    !sub.includes("(default off)") && sub.includes("off for new companies"),
    `BYO sub-line states the default; got "${sub}"`,
  );
}
