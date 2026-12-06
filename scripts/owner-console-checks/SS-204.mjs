export const id = "SS-204";
export const title =
  "One data-centre list: all three pickers show the same codes in the same order with US selected, and a per-DC secret saved without touching the picker goes to us";

const EXPECTED = ["us", "au", "ca", "cn", "eu", "in", "jp", "sa", "uk"];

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
  await page.goto(`${ctx.baseUrl}/owner#v-zoho`);
  await page.locator("#v-zoho").waitFor({ state: "visible", timeout: 10_000 });
  await page
    .locator("#v-zoho > .skel")
    .waitFor({ state: "detached", timeout: 10_000 })
    .catch(() => {});

  // 1. Same codes, same order, US selected, in all three pickers (the Account one is filled
  //    even while its view is hidden).
  const snapshot = (sel) =>
    page.$eval(sel, (s) => ({
      codes: [...s.options].map((o) => o.value),
      labels: [...s.options].map((o) => o.textContent),
      value: s.value,
    }));
  const first = await snapshot("#dcDc");
  assert(
    JSON.stringify(first.codes) === JSON.stringify(EXPECTED),
    `#dcDc lists ${EXPECTED.join(",")}; got ${first.codes.join(",")}`,
  );
  for (const sel of ["#dcDc", "#ovrDc", "#zohoDc"]) {
    const got = await snapshot(sel);
    assert(
      JSON.stringify(got.codes) === JSON.stringify(first.codes) &&
        JSON.stringify(got.labels) === JSON.stringify(first.labels),
      `${sel} matches the shared list`,
    );
    assert(got.value === "us", `${sel} defaults to us; got ${got.value}`);
  }

  // 2. Saving a per-DC secret without touching the picker sends dc "us".
  const putUrls = [];
  page.on("request", (req) => {
    if (req.method() === "PUT" && req.url().includes("/api/owner/zoho/clients/"))
      putUrls.push(new URL(req.url()).pathname);
  });
  await page.fill("#dcId", "ss204-client-id");
  await page.fill("#dcSecret", "ss204-client-secret");
  await page.locator('#dcForm button[type="submit"]').click();
  await page.waitForFunction(
    () => document.querySelector("#dcList")?.textContent.includes("us"),
    null,
    { timeout: 10_000 },
  );
  assert(
    putUrls.length === 1 && putUrls[0] === "/api/owner/zoho/clients/us",
    `per-DC save PUTs to .../us; got ${JSON.stringify(putUrls)}`,
  );
  const z = await api(ctx, "GET", "/api/owner/zoho/clients");
  assert(
    JSON.stringify(z.dc_clients.map((c) => c.dc)) === JSON.stringify(["us"]),
    `stored per-DC secrets are only us; got ${JSON.stringify(z.dc_clients.map((c) => c.dc))}`,
  );

  // Clean up the secret saved on the scratch database.
  await api(ctx, "DELETE", "/api/owner/zoho/clients/us");
}
