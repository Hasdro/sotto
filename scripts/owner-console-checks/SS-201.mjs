export const id = "SS-201";
export const title = "Stats: windows labelled, Speed tooltip, Overview and Companies agree";

const DEAD = ["p95", "avg", "ms"].join("_"); // the removed mean field
const HINT = "95th percentile of per-call p95 values, last 30 days";

async function api(ctx, method, path, body, extra = {}) {
  const res = await fetch(`${ctx.baseUrl}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      origin: ctx.baseUrl,
      ...(extra.cookie ? { cookie: extra.cookie } : {}),
      ...(extra.bearer ? { authorization: `Bearer ${extra.bearer}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {}
  return { res, data, text };
}

// Gives a throwaway company three real calls through the public API, as its admin.
async function seedCalls(ctx, assert) {
  const email = "stats-201@console.test";
  const made = await api(
    ctx,
    "POST",
    "/api/owner/companies",
    { name: "Stats 201 test", admin_name: "Stats Admin", admin_email: email, plan: "trial" },
    { cookie: ctx.cookieHeader },
  );
  assert(made.res.status === 201, `test company created (${made.res.status})`);
  const temp = made.data.temporary_password;
  const device = { id: "ss201-dev", platform: "web", label: "SS-201" };
  const login = await api(ctx, "POST", "/api/v1/auth/login", { email, password: temp, device });
  assert(login.res.ok, `company admin signs in (${login.res.status})`);
  const bearer = login.data.token;
  const fresh = `${ctx.ownerPassword}-Zz9`;
  const changed = await api(
    ctx,
    "POST",
    "/api/v1/auth/password",
    { current: temp, new: fresh },
    { bearer },
  );
  assert(changed.res.ok, `first password change (${changed.res.status})`);
  const t = Date.now();
  for (const [i, p95] of [800, 1200, 1900].entries()) {
    const r = await api(
      ctx,
      "POST",
      "/api/v1/usage",
      {
        call_id: `ss201-${i}`,
        started_at: t - (i + 1) * 60_000,
        duration_s: 60,
        cards: 2,
        playbook_cards: 1,
        ai_cards: 1,
        holding_lines: 0,
        escalations: 0,
        p95_ms: p95,
      },
      { bearer },
    );
    assert(r.res.ok, `usage ${i} accepted (${r.res.status})`);
  }
}

export async function run({ ctx, page, assert }) {
  await seedCalls(ctx, assert);

  const stats = (await api(ctx, "GET", "/api/owner/stats", undefined, { cookie: ctx.cookieHeader }))
    .data;
  assert(!(DEAD in (stats ?? {})), "stats carry no dead mean field");
  const rows = (
    await api(ctx, "GET", "/api/owner/companies", undefined, { cookie: ctx.cookieHeader })
  ).data.companies;
  assert(
    rows.every((c) => !(DEAD in c)),
    "companies carry no dead mean field",
  );

  await page.goto(`${ctx.baseUrl}/owner#v-overview`);
  await page.locator("#app").waitFor({ state: "visible", timeout: 10_000 });
  await page
    .locator("#v-overview > .skel")
    .waitFor({ state: "detached", timeout: 10_000 })
    .catch(() => {});
  await page.locator("#kpis .kpi").first().waitFor({ timeout: 10_000 });

  const month = new Date().toLocaleDateString("en-US", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
  const labels = await page.$$eval("#kpis .kpi .label", (els) => els.map((e) => e.textContent));
  assert(labels.includes(`Calls · ${month}`), `Calls tile labelled with ${month}: ${labels}`);
  assert(labels.includes(`Cards · ${month}`), "Cards tile carries the month");
  assert(
    labels.some((l) => l.startsWith("Unanswered questions · ")),
    "Unanswered tile carries the month",
  );
  assert(!labels.some((l) => /this month/i.test(l)), "no unlabeled 'this month' label");
  assert(labels.includes("Speed p95 · last 30 days"), "Speed tile carries its window");

  const speed = page.locator("#kpis .kpi", { hasText: "Speed p95" });
  assert((await speed.getAttribute("title")) === HINT, "Speed tile title is the p95 definition");
  const describedBy = await speed.getAttribute("aria-describedby");
  assert(!!describedBy, "Speed tile has aria-describedby");
  const described = await page.evaluate(
    (i) => document.getElementById(i)?.textContent,
    describedBy,
  );
  assert(described === HINT, "aria-describedby text is the p95 definition");

  const overviewSpeed = (await speed.locator(".value").textContent()).trim();
  assert(/^[\d,]+ ms$/.test(overviewSpeed), `Overview Speed is a number (${overviewSpeed})`);
  const stamp = (await page.locator("#kpiStamp").textContent()) ?? "";
  assert(stamp.includes("30-day chart total"), "chart total carries its window");

  await page.locator('.tabs button[data-view="companies"]').dispatchEvent("click");
  await page.locator("#v-companies").waitFor({ state: "visible", timeout: 10_000 });
  await page
    .locator("#v-companies > .skel")
    .waitFor({ state: "detached", timeout: 10_000 })
    .catch(() => {});
  const head = page.locator("#v-companies th.num", { hasText: "Speed p95" });
  await head.waitFor({ timeout: 10_000 });
  assert(
    (await head.textContent()).includes("30 days"),
    "Companies Speed column carries its window",
  );
  assert(
    (await page.locator("#v-companies th", { hasText: "Calls 30d" }).count()) === 1,
    "Calls 30d",
  );
  const row = page.locator("#v-companies tbody tr", { hasText: "Stats 201 test" });
  await row.waitFor({ timeout: 10_000 });
  const cells = await row.locator("td").allTextContents();
  const companySpeed = cells[5].trim();
  const expected = rows.find((c) => c.name === "Stats 201 test").p95_ms_30d;
  assert(
    companySpeed === `${expected.toLocaleString()} ms`,
    `Companies Speed for the test company (${companySpeed}) matches the API (${expected})`,
  );
  // One seeded company holds every counted call, so platform and company p95 are the same.
  assert(
    overviewSpeed === companySpeed,
    `Overview Speed (${overviewSpeed}) equals Companies Speed (${companySpeed})`,
  );

  const seeded = rows.find((c) => c.name === "Stats 201 test");
  await page.goto(`${ctx.baseUrl}/owner/company.html?id=${encodeURIComponent(seeded.id)}`);
  const title = page.locator("#callsTitle");
  await page.waitForFunction(
    () => /last \d+ calls/.test(document.querySelector("#callsTitle")?.textContent ?? ""),
    null,
    { timeout: 10_000 },
  );
  assert(
    /Recent calls \(3\) · last 50 calls/.test(await title.textContent()),
    "Recent calls window",
  );
}
