export const id = "SS-303";
export const title =
  "Spend: totals row, scope label, cap identity and price staleness next to the figure";

async function api(ctx, method, path, body) {
  const res = await fetch(`${ctx.baseUrl}${path}`, {
    method,
    headers: { "content-type": "application/json", cookie: ctx.cookieHeader },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}`);
  return res.json();
}

async function openSpend(ctx, page) {
  await page.goto(`${ctx.baseUrl}/owner#v-spend`);
  await page.locator("#v-spend").waitFor({ state: "visible", timeout: 10_000 });
  await page.locator("#v-spend > .skel").waitFor({ state: "detached", timeout: 10_000 });
  await page.locator("#spend tbody tr").first().waitFor({ state: "visible", timeout: 10_000 });
}

export async function run({ ctx, page, assert }) {
  const cid = ctx.testCompanyId;
  await api(ctx, "PUT", `/api/owner/companies/${cid}/spend-cap`, { cap_usd: 50 });
  try {
    await openSpend(ctx, page);
    const data = await api(ctx, "GET", "/api/owner/spend");
    const spend = data.companies.reduce((a, c) => a + c.spend_usd, 0);
    const caps = data.companies.filter((c) => c.cap_usd !== null);
    const capSum = caps.reduce((a, c) => a + c.cap_usd, 0);

    // (1) Totals row
    const total = page.locator("#spend tfoot tr");
    assert((await total.count()) === 1, "one totals row in the spend table footer");
    const totalText = (await total.innerText()).replace(/\s+/g, " ");
    assert(/Total/.test(totalText), `totals row is labelled Total; got "${totalText}"`);
    assert(
      totalText.includes(`${spend.toFixed(2)} USD`),
      `totals row sums this month's spend (${spend.toFixed(2)} USD); got "${totalText}"`,
    );
    assert(
      totalText.includes(`${capSum.toFixed(2)} USD`) && totalText.includes(`${caps.length} of`),
      `totals row sums the caps that are set (${capSum.toFixed(2)} USD, ${caps.length} of ${data.companies.length}); got "${totalText}"`,
    );

    // (2) Scope label next to the figure
    const scope = (await page.locator("#spendScope").innerText()).replace(/\s+/g, " ");
    assert(
      /Platform keys only — BYO stages not counted/.test(scope),
      `scope label states platform keys only; got "${scope}"`,
    );
    assert(
      (await page.locator("#spend thead th").nth(1).innerText()).includes("Platform keys"),
      "the figure's own column header carries the scope",
    );

    // (3) The cap says which cap it is
    const capHead = await page.locator("#spend thead th").nth(2).innerText();
    assert(/Company monthly spend cap/.test(capHead), `cap column names the cap; got "${capHead}"`);
    const capNote = (await page.locator("#spendCapNote").innerText()).replace(/\s+/g, " ");
    assert(
      /Company monthly spend cap — separate from the routing-job budget cap/.test(capNote),
      `cap note separates the two caps; got "${capNote}"`,
    );
    assert(
      capNote.includes(
        data.routing_job_cap_usd === null
          ? "not set"
          : `${Number(data.routing_job_cap_usd).toFixed(2)} USD`,
      ),
      `cap note shows the routing-job cap (${data.routing_job_cap_usd}); got "${capNote}"`,
    );

    // (4) Price staleness beside the figure, not only in the footnote
    assert(
      scope.includes(`Prices from seed table, checked ${data.checked} — not a vendor bill`),
      `staleness reads "Prices from seed table, checked ${data.checked} — not a vendor bill"; got "${scope}"`,
    );
    assert(
      totalText.includes(`checked ${data.checked}`),
      `the totals row repeats when prices were checked; got "${totalText}"`,
    );

    // (5) Set cap still toasts on an empty click path and is disabled until valid (SS-107)
    const row = page.locator("#spend tbody tr", { hasText: "Test — do not use" });
    const setCap = row.getByRole("button", { name: "Set cap" });
    assert(await setCap.isDisabled(), "Set cap stays disabled while the field is empty");
    await row.locator("input").fill("75");
    assert(await setCap.isEnabled(), "Set cap enables once a cap is typed");
  } finally {
    await api(ctx, "PUT", `/api/owner/companies/${cid}/spend-cap`, { cap_usd: null });
  }
}
