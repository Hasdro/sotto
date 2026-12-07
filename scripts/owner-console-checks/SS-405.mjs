import { readFileSync } from "node:fs";
import { join } from "node:path";

export const id = "SS-405";
export const title =
  "Verification runs: U2 Report-an-issue Send, U5 Setup Test it, U6 page subtitles (U1 duplicates)";

const OWNER_DIR = join("apps", "agent-worker", "sotto_worker", "cloud", "owner");
const GITHUB_STATE = /\/api\/owner\/github(\?|$)/;
const GITHUB_ISSUES = /\/api\/owner\/github\/issues(\?|$)/;
const log = (line) => console.log(`     [SS-405] ${line}`);

const decode = (s) =>
  s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");

async function view(page, name) {
  await page.locator(`button[data-view="${name}"]`).click({ force: true });
  await page.locator(`#v-${name}`).waitFor({ state: "visible", timeout: 10_000 });
  await page.locator(`#v-${name} > .skel`).waitFor({ state: "detached", timeout: 10_000 });
}

// Nothing in this check may reach GitHub or any vendor: only the scratch server is allowed.
async function blockOutside(page, base) {
  await page.route(
    (url) => url.origin !== base,
    (route) => route.abort(),
  );
}

// ---------------------------------------------------------------- U2
async function u2({ ctx, page, assert }) {
  const posts = [];
  let configured = true;
  let delayMs = 0;
  await page.route(GITHUB_ISSUES, async (route) => {
    posts.push(route.request().postData());
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ issue_url: "https://github.invalid/o/r/issues/1" }),
    });
  });
  await page.route(GITHUB_STATE, async (route) => {
    if (route.request().method() !== "GET") return route.abort();
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        configured ? { configured: true, repo: "o/r", updated_at: 1 } : { configured: false },
      ),
    });
  });
  const submit = page.locator("#issueSubmit");
  const summary = page.locator("#issueTitleInput");

  // --- configured, response delayed so the "before" state can be read -----------------
  configured = true;
  delayMs = 1500;
  await page.goto(`${ctx.baseUrl}/owner`);
  await page.locator(".issue-btn").first().waitFor({ state: "attached", timeout: 10_000 });
  const before = await submit.isDisabled();
  await page.locator(".issue-btn").first().click({ force: true });
  const pending = await submit.isDisabled();
  await page.locator("#issueDialog").waitFor({ state: "visible", timeout: 10_000 });
  const afterEmpty = await submit.isDisabled();
  await submit.click({ force: true }).catch(() => {});
  assert(posts.length === 0, "configured: Send with an empty summary posts nothing");
  await summary.fill("Test summary");
  const afterFilled = await submit.isEnabled();
  log(
    `U2 configured: Send disabled before open=${before}, while the config check is pending=${pending}, after it returns (empty)=${afterEmpty}, enabled once Summary filled=${afterFilled}`,
  );
  assert(before && pending, "configured: Send is disabled before the config check returns");
  assert(afterEmpty, "configured: Send stays disabled while the summary is empty");
  assert(afterFilled, "configured: Send is enabled once the summary is filled");
  await submit.click();
  await page.waitForFunction(
    () => document.querySelector("#issueMsg")?.textContent?.startsWith("Created:"),
    null,
    { timeout: 10_000 },
  );
  assert(posts.length === 1, "configured: one intercepted POST (no real GitHub issue)");
  await page.locator("#issueDialog").waitFor({ state: "hidden", timeout: 10_000 });

  // --- unconfigured ------------------------------------------------------------------
  configured = false;
  delayMs = 0;
  await page.goto(`${ctx.baseUrl}/owner`);
  await page.locator(".issue-btn").first().click({ force: true });
  await page.locator("#issueDialog").waitFor({ state: "visible", timeout: 10_000 });
  const emptyUn = await submit.isDisabled();
  await summary.fill("Test summary");
  const filledUn = await submit.isDisabled();
  const msg = ((await page.locator("#issueMsg").textContent()) || "").trim();
  await submit.click({ force: true }).catch(() => {});
  log(
    `U2 unconfigured: Send disabled empty=${emptyUn}, disabled even with a summary=${filledUn}; message "${msg}"`,
  );
  assert(emptyUn && filledUn, "unconfigured: Send is disabled with or without a summary");
  assert(msg.includes("GitHub is not set up yet"), "unconfigured: the dialog says why");
  assert(posts.length === 1, "unconfigured: no POST was made");
}

// ---------------------------------------------------------------- U5
async function u5({ ctx, page, assert }) {
  const requests = [];
  page.on("request", (r) => requests.push(`${r.method()} ${new URL(r.url()).pathname}`));
  await page.goto(`${ctx.baseUrl}/owner/setup.html`);
  const cards = page.locator("#owner-setup-steps .panel");
  await cards.first().waitFor({ state: "visible", timeout: 10_000 });
  assert((await cards.count()) === 4, "Setup shows four cards");
  for (let i = 0; i < 4; i += 1) {
    const card = cards.nth(i);
    const name = (await card.locator("strong").textContent()) || "";
    const before = ((await card.locator(".setup-status").textContent()) || "").trim();
    const fix = card.locator("a.button");
    const fixHref = (await fix.count()) ? await fix.getAttribute("href") : null;
    requests.length = 0;
    await card.getByRole("button", { name: "Test it" }).click();
    const said = cards.nth(i).locator('p[role="status"]', { hasText: "Checked" });
    await said.waitFor({ state: "visible", timeout: 10_000 });
    const after = ((await cards.nth(i).locator(".setup-status").textContent()) || "").trim();
    const stepId = await cards.nth(i).getAttribute("data-step");
    const sent = requests.filter((r) => !r.startsWith("GET /owner/"));
    const verdict = before.includes("✓") ? "PASS" : "FAIL";
    log(
      `U5 card "${name}": ${verdict}; status "${before}" -> "${after}"; Fix it ${fixHref ?? "none"}; requests on Test it: ${sent.join(", ")}; result "${((await said.textContent()) || "").trim()}"`,
    );
    // Debt 1 (D-146): Test it runs this card's own check and claims nothing it did not check.
    assert(after === before, `${name}: nothing changed, so the status stays "${before}"`);
    assert(!/verified/i.test(await cards.nth(i).innerText()), `${name}: no "verified" claim`);
    assert(
      sent.length === 1 && sent[0] === `POST /api/owner/setup/${stepId}/test`,
      `${name}: Test it posts its own check once; got ${sent.join(", ")}`,
    );
    if (verdict === "FAIL") assert(fixHref, `${name}: a failing card offers Fix it`);
    if (fixHref) {
      const res = await page.request.get(`${ctx.baseUrl}${fixHref.split("#")[0]}`);
      assert(res.ok(), `${name}: Fix it target ${fixHref} resolves`);
    }
  }
}

// ---------------------------------------------------------------- U6 / U1
async function u6({ ctx, page, assert }) {
  const html = readFileSync(join(OWNER_DIR, "index.html"), "utf8");
  const source = new Map();
  for (const m of html.matchAll(
    /<section id="v-([a-z]+)"[^>]*>\s*<header class="page-head"><h1[^>]*>(.*?)<\/h1><p class="ss-lead ss-muted">(.*?)<\/p><\/header>/g,
  ))
    source.set(m[1], { h1: decode(m[2]), lead: decode(m[3]) });
  assert(source.size === 15, `index.html has 15 headed views; found ${source.size}`);

  await page.goto(`${ctx.baseUrl}/owner`);
  await page.locator('button[data-view="companies"]').waitFor({ state: "visible" });
  for (const [name, want] of source) {
    await view(page, name);
    const head = page.locator(`#v-${name} .page-head`);
    const counts = {
      heads: await head.count(),
      h1: await head.locator("h1").count(),
      leads: await page.locator(`#v-${name} .ss-lead`).count(),
      inText: await head.locator(".page-head-text .ss-lead").count(),
    };
    const got = ((await head.locator(".ss-lead").first().textContent()) || "").trim();
    const gotH1 = ((await head.locator("h1").first().textContent()) || "").trim();
    assert(
      counts.heads === 1 && counts.h1 === 1 && counts.leads === 1 && counts.inText === 1,
      `${name}: one head, one title, one subtitle; got ${JSON.stringify(counts)}`,
    );
    assert(
      got === want.lead,
      `${name}: subtitle differs from source:\n  src ${want.lead}\n  dom ${got}`,
    );
    assert(gotH1 === want.h1, `${name}: title differs from source: ${want.h1} / ${gotH1}`);
  }
  log(
    `U6 console: ${source.size} views, rendered subtitle === index.html source, one subtitle element each`,
  );
  // The whole console: no subtitle element outside a page head, no second head per view.
  const strays = await page.evaluate(
    () => document.querySelectorAll(".ss-lead:not(.page-head .ss-lead)").length,
  );
  assert(strays === 0, `no subtitle outside a page head; found ${strays}`);

  // Standalone pages: the shell renders data-lead once.
  for (const file of ["setup", "logs", "local-models", "memory", "coach"]) {
    const src = readFileSync(join(OWNER_DIR, `${file}.html`), "utf8");
    const lead = decode(/data-lead="([^"]*)"/.exec(src)?.[1] ?? "");
    const ttl = decode(/data-title="([^"]*)"/.exec(src)?.[1] ?? "");
    await page.goto(`${ctx.baseUrl}/owner/${file}.html`);
    await page.locator("#owner-shell .page-head").waitFor({ state: "visible", timeout: 10_000 });
    const leads = page.locator(".ss-lead");
    assert((await leads.count()) === 1, `${file}.html: one subtitle element`);
    assert(
      ((await leads.first().textContent()) || "").trim() === lead,
      `${file}.html: subtitle differs from data-lead`,
    );
    assert(
      ((await page.locator("h1.ss-page-title").textContent()) || "").trim() === ttl,
      `${file}.html: title differs from data-title`,
    );
  }
  log("U6 standalone: setup, logs, local-models, memory, coach render data-lead once");

  // Company page: the subtitle is the JS-filled meta line.
  await page.goto(`${ctx.baseUrl}/owner/company.html?id=${ctx.testCompanyId}`);
  await page.waitForFunction(() => document.querySelector("#cMeta")?.textContent?.trim(), null, {
    timeout: 15_000,
  });
  assert((await page.locator(".ss-lead").count()) === 1, "company page: one subtitle element");
  assert((await page.locator(".page-head").count()) === 1, "company page: one page head");
  log(
    `U6 company page: one subtitle, text "${((await page.locator("#cMeta").textContent()) || "").trim()}"`,
  );
}

export async function run(env) {
  await blockOutside(env.page, env.ctx.baseUrl);
  await u2(env);
  await env.page.unroute(GITHUB_STATE);
  await env.page.unroute(GITHUB_ISSUES);
  await u5(env);
  await u6(env);
}
