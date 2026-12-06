export const id = "SS-301";
export const title =
  "Overview: severity-ordered queue, consistent cards, chart table, dated snapshot";

const ITEMS = [
  {
    id: "spend_cap_missing",
    severity: "amber",
    title: "1 company without a monthly spend cap",
    detail: "d",
    view: "spend",
    cta_label: "Set spend caps",
  },
  {
    id: "speed_over_limit",
    severity: "red",
    title: "Speed (p95) is 4,765 ms vs 1,500 ms limit",
    detail: "d",
    view: "routing",
    cta_label: "Check model routing",
  },
  {
    id: "signup_webhook_missing",
    severity: "red",
    title: "Sign-ups are being refused",
    detail: "d",
    view: "signups",
    cta_label: "Create webhook secret",
  },
  {
    id: "routing_job_off",
    severity: "amber",
    title: "Weekly R1 benchmarking is off",
    detail: "d",
    view: "routingjob",
    cta_label: "Enable routing job",
  },
  {
    id: "bug_reports_new",
    severity: "amber",
    title: "2 bug report(s) awaiting triage",
    detail: "d",
    view: "bugs",
    cta_label: "Review bug reports",
  },
];

export async function run({ ctx, page, assert }) {
  await page.route("**/api/owner/attention", (route) =>
    route.fulfill({ json: { computed_at: Date.now(), items: ITEMS } }),
  );
  await page.goto(`${ctx.baseUrl}/owner#v-overview`);
  await page.locator("#app").waitFor({ state: "visible", timeout: 10_000 });
  await page
    .locator("#v-overview > .skel")
    .waitFor({ state: "detached", timeout: 10_000 })
    .catch(() => {});
  await page.locator("#kpis .kpi").first().waitFor({ timeout: 10_000 });
  await page.locator("#attention .attention-item").first().waitFor({ timeout: 10_000 });

  // 1. Severity labels and stated order: P0 blocked revenue -> P1 quality -> P2 guardrail.
  const rows = await page.$$eval("#attention .attention-item", (lis) =>
    lis.map((li) => ({
      sev: li.querySelector(".sev")?.textContent.trim(),
      text: li.textContent,
      btn: li.querySelector("button")?.className,
      cta: li.querySelector("button")?.textContent.trim(),
    })),
  );
  assert(rows.length === ITEMS.length, `all queue items shown (${rows.length})`);
  assert(
    rows.map((r) => r.sev).join() === "P0,P1,P1,P2,P2",
    `severity labels in order: ${rows.map((r) => r.sev)}`,
  );
  assert(rows[0].text.includes("Sign-ups are being refused"), "blocked revenue first");
  assert(rows[1].text.includes("Speed (p95)"), "quality breach after it");
  assert(
    rows[3].text.includes("spend cap") || rows[3].text.includes("benchmarking"),
    "guardrails last",
  );
  const order = (await page.locator("#attentionOrder").textContent()) ?? "";
  assert(
    /P0/.test(order) && /P1/.test(order) && /P2/.test(order) && /blocked revenue/i.test(order),
    `the ordering is stated: ${order}`,
  );
  // One button style per severity.
  assert(rows[1].btn === rows[2].btn, "both P1 buttons share one style");
  assert(rows[3].btn === rows[4].btn, "both P2 buttons share one style");
  assert(
    new Set([rows[0].btn, rows[1].btn, rows[3].btn]).size === 3,
    "each severity has its own style",
  );
  // Destinations preserved.
  await page
    .locator("#attention .attention-item button", { hasText: "Check model routing" })
    .click();
  await page.locator("#v-routing").waitFor({ state: "visible", timeout: 10_000 });

  // 2. Grammar fixed on the real server data.
  await page.unroute("**/api/owner/attention");
  const att = await (await page.request.get(`${ctx.baseUrl}/api/owner/attention`)).json();
  assert(!JSON.stringify(att).includes("company(s)"), "no 'company(s)' in the queue");

  // 3. Cards: none clickable, none dead lookalikes; no Unanswered card without a list.
  await page.route("**/api/owner/stats", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    body.platforms = { mac: 2, web: 1, windows: 1 };
    await route.fulfill({ response: res, json: body });
  });
  await page.goto("about:blank");
  await page.goto(`${ctx.baseUrl}/owner#v-overview`);
  await page.locator("#kpis .kpi").first().waitFor({ timeout: 10_000 });
  const cards = await page.$$eval("#kpis .kpi", (els) =>
    els.map((e) => ({
      label: e.querySelector(".label")?.textContent,
      role: e.getAttribute("role"),
      cls: e.className,
    })),
  );
  assert(
    cards.every((c) => c.role === null && !c.cls.includes("clickable")),
    "no card is clickable",
  );
  assert(!cards.some((c) => /Unanswered/.test(c.label)), "no Unanswered questions card");

  // 4. Chart has a table toggle with the same numbers; platforms in plain words.
  const toggle = page.locator("#chartToggle");
  assert((await toggle.getAttribute("aria-expanded")) === "false", "table starts hidden");
  await toggle.click();
  assert((await toggle.getAttribute("aria-expanded")) === "true", "toggle expands");
  const tbl = page.locator("#chartTable table");
  await tbl.waitFor({ state: "visible", timeout: 5_000 });
  assert((await tbl.locator("tbody tr").count()) === 30, "30 day rows");
  const heads = await tbl.locator("thead th").allTextContents();
  assert(
    /Day|Date/.test(heads[0]) && /Calls/.test(heads[1]) && /Minutes/.test(heads[2]),
    `headers: ${heads}`,
  );
  await toggle.click();
  assert(!(await page.locator("#chartTable").isVisible()), "toggle hides the table again");
  const plat = await page.$$eval("#platformBars .barrow span:first-child", (els) =>
    els.map((e) => e.textContent),
  );
  assert(
    plat.join() === "Mac,Web,Windows" || [...plat].sort().join() === "Mac,Web,Windows",
    `platform names are plain words: ${plat}`,
  );

  // 5. Snapshot stamp carries a date.
  const stamp = (await page.locator("#kpiStamp").textContent()) ?? "";
  assert(/\b20\d\d\b/.test(stamp), `stamp has a date with year: ${stamp}`);
  assert(stamp.includes("30-day chart total"), "chart total kept");
}
