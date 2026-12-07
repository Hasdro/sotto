export const id = "SS-309";
export const title =
  "Style memory: the filter narrows by agent and company with a count; creation path and labels are explained";

const rule = (text) => ({ text, enabled: true });
const agent = (name, email, rules = [], pending = 0) => ({
  user_id: email,
  name,
  email,
  role: "agent",
  rules,
  pending_count: pending,
});
const DATA = {
  companies: [
    {
      company_id: "c1",
      name: "Alpha Co",
      plan: "trial",
      review_before_apply: false,
      company_rules: [rule("Be brief")],
      pending_total: 1,
      agents: [
        agent("Mahsa Rad", "mahsa@alpha.test", [rule("Greet warmly")], 1),
        agent("Omar Ali", "omar@alpha.test"),
      ],
    },
    {
      company_id: "c2",
      name: "Beta Ltd",
      plan: "active",
      review_before_apply: true,
      company_rules: [],
      pending_total: 0,
      agents: [agent("Lena Fox", "lena@beta.test")],
    },
  ],
};

export async function run({ ctx, page, assert }) {
  await page.route(
    (url) => new URL(url).pathname === "/api/owner/memory",
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(DATA),
      }),
  );
  await page.goto(`${ctx.baseUrl}/owner/memory`);
  await page.locator("#memoryList section.panel").first().waitFor({ timeout: 10_000 });

  const panels = page.locator("#memoryList section.panel");
  const agents = page.locator("#memoryList .agent-memory");
  const count = page.locator("#memoryCount");
  const search = page.locator("#memorySearch");

  assert((await panels.count()) === 2, "two companies shown without a filter");
  assert((await agents.count()) === 3, "three agents shown without a filter");
  assert(
    /3 of 3 agents/.test(await count.innerText()),
    `count unfiltered: ${await count.innerText()}`,
  );

  await search.fill("mahsa");
  assert((await panels.count()) === 1, "agent filter keeps only the company of the match");
  assert((await agents.count()) === 1, "agent filter keeps only the matching agent");
  assert(/Mahsa/.test(await agents.first().innerText()), "matching agent is Mahsa");
  assert(
    /1 of 3 agents/.test(await count.innerText()),
    `count by agent: ${await count.innerText()}`,
  );

  await search.fill("OMAR@ALPHA");
  assert((await agents.count()) === 1, "email filter (case-insensitive) matches one agent");

  await search.fill("beta");
  assert((await panels.count()) === 1, "company filter keeps one company");
  assert((await agents.count()) === 1, "company filter shows that company's agents");
  assert(
    /1 of 3 agents/.test(await count.innerText()),
    `count by company: ${await count.innerText()}`,
  );

  await search.fill("alpha co");
  assert((await agents.count()) === 2, "company name match shows all its agents");

  await search.fill("zzz-nothing");
  assert((await panels.count()) === 0, "no match shows no company");
  assert(/0 of 3 agents/.test(await count.innerText()), "count shows zero");
  assert(/No matching/.test(await page.locator("#memoryList").innerText()), "empty message shown");

  await search.fill("");
  assert((await agents.count()) === 3, "clearing the filter restores all agents");

  // Creation path and inline explanations.
  const body = await page.locator("main").innerText();
  assert(/created from rated cards/i.test(body), "page states rules come from rated cards");
  assert(/Learned instructions/.test(body), "page names Learned instructions");
  assert(/Auto-apply/.test(body) && /Review before apply/.test(body), "Auto-apply explained");
  assert(/pending/i.test(await page.locator("#memoryHelp").innerText()), "pending explained");

  // Read-only: the page issues no write requests.
  const writes = [];
  page.on("request", (r) => {
    if (r.method() !== "GET") writes.push(r.method());
  });
  await search.fill("beta");
  assert(writes.length === 0, "no write requests from the page");
}
