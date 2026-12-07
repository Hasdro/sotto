export const id = "SS-501";
export const title =
  "Regression walkthrough: sign in, Overview, Companies, one saved change per Save-bar section survives a reload, sign-up approved, bug report to GitHub (intercepted), routing-job state";

const COMPANY = "Test — do not use";
const ADMIN_EMAIL = "admin@test-company.test";
const ISSUE_URL = "https://github.invalid/example/issues/issues/501";
const REPORT_TITLE = "SS-501 walkthrough report";
const ISSUE_TITLE = "SS-501 walkthrough: test issue";
const TOUR_KEY = "sotto.adminTourDone";
const JOB_TEXT = {
  cap_unset: "Off · Set a monthly cap to enable",
  waiting_golden: "Waiting for golden calls",
  ready: "Ready · runs weekly",
};
// Fixture mailboxes, saved through the API first: each mailbox section then changes one field the
// way an owner would. Nothing is ever sent (Send test email is never clicked, and is blocked).
const ORG_MAILBOX = {
  host: "smtp.example.test",
  port: 465,
  username: "ss501-org",
  password: "not-a-real-password",
  from_name: "SS-501 Org",
  from_address: "org@test-company.test",
};
const USER_MAILBOX = {
  ...ORG_MAILBOX,
  username: "ss501-admin",
  from_name: "SS-501 Admin",
  from_address: ADMIN_EMAIL,
};
// What the Gallabox stand-in offers once keys are saved (the real discover asks Gallabox).
const DISCOVER = {
  channels: [
    { ref: "ss501-line-a", label: "SS-501 line A", selected: false },
    { ref: "ss501-line-b", label: "SS-501 line B", selected: false },
  ],
  templates: [
    {
      name: "ss501_follow_up",
      language: "en",
      category: "UTILITY",
      status: "APPROVED",
      body: "Hi {{1}}, thanks for the call.",
      params: [
        { name: "1", component: "body", type: "text", example: "Sam", source: "customer.name" },
      ],
    },
  ],
  unmapped: {},
  hidden: 0,
};
const log = (line) => console.log(`     [SS-501] ${line}`);

async function api(ctx, method, path, body, bearer) {
  const headers = { "content-type": "application/json" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  else headers.cookie = ctx.cookieHeader;
  const res = await fetch(`${ctx.baseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON body */
  }
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text}`);
  return data;
}

// Polls the server until `test(answer)` holds: a section may re-render before or after its save lands.
async function until(ctx, path, test, what) {
  const end = Date.now() + 10_000;
  let last = null;
  for (;;) {
    last = await api(ctx, "GET", path);
    if (test(last)) return last;
    if (Date.now() > end) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`assertion failed: ${what}; last ${path}: ${JSON.stringify(last).slice(0, 400)}`);
}

// A different value inside the input's bounds, so the save is accepted (SS-106's rule).
const bump = (input) =>
  input.evaluate((el) => {
    const min = el.min === "" ? -Infinity : Number(el.min);
    const max = el.max === "" ? Infinity : Number(el.max);
    const step = el.step && el.step !== "any" ? Number(el.step) : 1;
    const cur = Number(el.value);
    return String(cur + step <= max ? cur + step : Math.max(min, cur - step));
  });

// The Save bar of the section that holds `control`: its nearest wrapper with a bar as a child.
const BAR = "div[contains(concat(' ', normalize-space(@class), ' '), ' savebar ')]";
const barOf = (control) => control.locator(`xpath=ancestor::div[${BAR}][1]/${BAR}`);

async function saveSection(bar, assert, label, want = "1 change") {
  const got = ((await bar.locator(".savebar-count").textContent()) || "").trim();
  assert(got === want, `${label}: the Save bar counts "${want}"; got "${got}"`);
  await bar.getByRole("button", { name: "Save changes" }).click();
  await bar.locator(".savebar-count", { hasText: /^No changes$/ }).waitFor({ timeout: 10_000 });
}

async function settleView(page, assert, name) {
  await page.locator(`#v-${name}`).waitFor({ state: "visible", timeout: 10_000 });
  await page.locator(`#v-${name} > .skel`).waitFor({ state: "detached", timeout: 15_000 });
  assert(
    (await page.locator(`#v-${name} > .skel-error`).count()) === 0,
    `${name}: the view loads without an error`,
  );
  const hash = await page.evaluate(() => location.hash);
  assert(hash === `#v-${name}`, `${name}: the address ends in #v-${name}; got "${hash}"`);
}

async function view(page, assert, name) {
  await page.locator(`button[data-view="${name}"]`).click({ force: true });
  await settleView(page, assert, name);
}

async function reloadConsole(page, assert, name) {
  await page.reload();
  await page.locator("#app").waitFor({ state: "visible", timeout: 10_000 });
  await settleView(page, assert, name);
}

// A company section link scrolls to its section and writes #sec-* (SS-308).
async function goToSection(page, sec) {
  await page.locator(`#companySubnav a[href="#${sec}"]`).click();
  await page.waitForFunction((h) => location.hash === h, `#${sec}`, { timeout: 5_000 });
}

// Nothing in this walkthrough may reach a vendor or GitHub: only the scratch server is allowed,
// vendor-calling server routes are blocked, and GitHub, Gallabox and the MX lookup get stand-ins.
async function guard(page, base) {
  const seen = {
    outside: [],
    blocked: [],
    github: [],
    issues: [],
    submits: [],
    gallabox: [],
    errors: [],
  };
  const name = (req) => `${req.method()} ${new URL(req.url()).pathname}`;
  page.on("pageerror", (err) => seen.errors.push(err.message));
  await page.route(
    (url) => url.origin !== base,
    (route) => {
      seen.outside.push(route.request().url());
      return route.abort();
    },
  );
  await page.route(
    (url) =>
      url.origin === base &&
      ((/\/test$/.test(url.pathname) && url.pathname !== "/api/owner/signups/test") ||
        /\/zoho\/agn-fields$/.test(url.pathname) ||
        /\/gallabox\/templates\/load$/.test(url.pathname)),
    (route) => {
      if (route.request().method() === "GET") return route.fallback();
      seen.blocked.push(name(route.request()));
      return route.fulfill({ status: 503, json: { error: "blocked by the SS-501 walkthrough" } });
    },
  );
  await page.route(/\/api\/owner\/github(\/|\?|$)/, (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() === "GET" && path === "/api/owner/github")
      return route.fulfill({ json: { configured: true, repo: "example/issues", updated_at: 1 } });
    if (req.method() === "POST" && path === "/api/owner/github/issues") {
      seen.issues.push(req.postDataJSON());
      return route.fulfill({ json: { issue_url: ISSUE_URL } });
    }
    seen.github.push(name(req));
    return route.fulfill({ status: 404, json: { error: "not part of the SS-501 walkthrough" } });
  });
  // The server files the queued report on GitHub itself, so the browser call is the stand-in.
  await page.route(/\/api\/owner\/bug-reports\/[^/?]+\/submit(\?|$)/, (route) => {
    seen.submits.push(name(route.request()));
    return route.fulfill({ json: { issue_url: ISSUE_URL } });
  });
  await page.route(
    /\/api\/owner\/companies\/[^/]+\/gallabox\/(discover|channel|templates)(\?|$)/,
    (route) => {
      const req = route.request();
      const what = /\/gallabox\/([a-z]+)/.exec(new URL(req.url()).pathname)[1];
      seen.gallabox.push({ what, method: req.method(), body: req.postDataJSON() });
      if (what === "discover") return route.fulfill({ json: DISCOVER });
      return route.fulfill({
        json: { configured: true, channel: { set: true, label: "SS-501 line B" }, templates: [] },
      });
    },
  );
  await page.route(/\/api\/owner\/smtp\/preset(\?|$)/, (route) =>
    route.fulfill({
      json: {
        found: "none",
        domain: "",
        preset: { id: "other", label: "Other", host: "", port: 465 },
      },
    }),
  );
  return seen;
}

// Fixtures through the API: the two mailboxes, and one bug report filed by the company's admin
// the way the app files it (SS-205's path).
async function seed(ctx) {
  const cid = ctx.testCompanyId;
  const detail = await api(ctx, "GET", `/api/owner/companies/${cid}`);
  const admin = detail.users.find((u) => u.email === ADMIN_EMAIL);
  if (!admin) throw new Error("assertion failed: the test company has its admin user");
  await api(ctx, "PUT", `/api/owner/companies/${cid}/smtp`, ORG_MAILBOX);
  await api(ctx, "PUT", `/api/owner/companies/${cid}/users/${admin.id}/smtp`, USER_MAILBOX);
  const temp = (await api(ctx, "POST", `/api/owner/users/${admin.id}/reset`, {}))
    .temporary_password;
  const session = await api(ctx, "POST", "/api/v1/auth/login", {
    email: admin.email,
    password: temp,
    device: { id: "ss501-dev", platform: "web", label: "SS-501 laptop" },
  });
  await api(
    ctx,
    "POST",
    "/api/v1/auth/password",
    { current: temp, new: "Ss501-admin-Pass-1!" },
    session.token,
  );
  const report = await api(
    ctx,
    "POST",
    "/api/v1/bug-reports",
    {
      title: REPORT_TITLE,
      description: "Filed by the SS-501 regression walkthrough.",
      page_url: "https://app.test.example/home",
    },
    session.token,
  );
  return { admin, reportId: report.id };
}

// A model stage outside the R1 gate (no benchmark needed) and a different enabled model for it:
// the same vendor's other model when it has one, else another runnable vendor's model.
function pickRoute(routes, providers) {
  const enabled = (p) =>
    (p.models || [])
      .filter((m) => typeof m === "string" || m.enabled !== false)
      .map((m) => (typeof m === "string" ? m : m.id));
  const stages = routes.stages.filter((s) => !s.live && s.kind === "llm");
  const ordered = [
    ...stages.filter((s) => s.id === "summary"),
    ...stages.filter((s) => s.id !== "summary"),
  ];
  for (const stage of ordered) {
    const usable = providers.filter(
      (p) => p.kind === stage.kind && p.client !== false && !p.custom,
    );
    const own = usable.find((p) => p.id === stage.provider_id);
    for (const p of own ? [own, ...usable.filter((x) => x !== own)] : usable) {
      const model = enabled(p).find((m) => !(p.id === stage.provider_id && m === stage.model));
      if (model) return { stage, provider: p.id, model };
    }
  }
  return null;
}

// ---------------------------------------------------------------- 1. sign in
async function signIn({ ctx, page, assert }) {
  await page.context().clearCookies();
  await page.goto(`${ctx.baseUrl}/owner`);
  await page.locator("#login").waitFor({ state: "visible", timeout: 10_000 });
  assert(await page.locator("#app").isHidden(), "signed out: the console stays hidden");
  await page.locator("#email").fill(ctx.ownerEmail);
  await page.locator("#password").fill(ctx.ownerPassword);
  await page.locator("#loginForm").getByRole("button", { name: "Sign in" }).click();
  await page.locator("#app").waitFor({ state: "visible", timeout: 10_000 });
  const who = ((await page.locator("#whoEmail").textContent()) || "").trim();
  assert(who === ctx.ownerEmail, `the console names the signed-in owner; got "${who}"`);
  // First console load in this browser: the tour opens by itself; Skip closes it for good.
  await page.locator("#tourDialog[open]").waitFor({ state: "visible", timeout: 10_000 });
  await page.locator("#tourSkip").click();
  assert((await page.locator("#tourDialog[open]").count()) === 0, "Skip closes the tour");
  assert(
    (await page.evaluate((k) => localStorage.getItem(k), TOUR_KEY)) === "1",
    "Skip is remembered",
  );
  log("sign in: the form opens the console; the first-run tour opens, Skip closes it for good");
}

// ---------------------------------------------------------------- 2. Overview, Companies
async function overviewAndCompanies({ ctx, page, assert }) {
  await view(page, assert, "overview");
  const stats = await api(ctx, "GET", "/api/owner/stats");
  const tile = page.locator("#kpis .kpi", {
    has: page.locator(".label", { hasText: /^Companies$/ }),
  });
  const shown = Number(((await tile.locator(".value").textContent()) || "").replace(/\D/g, ""));
  assert(shown === stats.companies, `Overview: Companies tile ${shown} = API ${stats.companies}`);
  await reloadConsole(page, assert, "overview");
  await page.waitForTimeout(1_000);
  assert((await page.locator("#tourDialog[open]").count()) === 0, "no tour after a reload");
  log(`Overview: loads, Companies tile = ${shown}; a reload restores #v-overview with no tour`);

  await view(page, assert, "companies");
  const row = page.locator("#companies tbody tr", { hasText: COMPANY }).first();
  await row.waitFor({ state: "visible", timeout: 10_000 });
  await row.click();
  await page.waitForURL(/\/owner\/company\.html\?id=/, { timeout: 10_000 });
  assert(
    page.url().includes(`id=${encodeURIComponent(ctx.testCompanyId)}`),
    "the row opens the test company",
  );
  log(`Companies: the "${COMPANY}" row opens its company page in the same tab`);
}

// ---------------------------------------------------------------- 3. company page sections
async function companyReady(page) {
  await page.locator("#cName", { hasText: COMPANY }).waitFor({ timeout: 15_000 });
  for (const sel of [
    "#planForm .savebar",
    "#engineConfig .savebar",
    "#models .savebar",
    "#orgSmtp .savebar",
    "#userSmtp .savebar",
    "#gallabox .savebar",
  ])
    await page.locator(sel).first().waitFor({ timeout: 15_000 });
}

async function companySections({ ctx, page, assert }, seen, admin) {
  const cid = ctx.testCompanyId;
  const done = {};
  await companyReady(page);

  // Live AI & Engine (company overrides): one timing setting.
  await goToSection(page, "sec-engine");
  const eng = await api(ctx, "GET", `/api/owner/companies/${cid}/engine-config`);
  const engKey = eng.settings.find(
    (s) => s.value_type === "integer" && s.key.startsWith("timing."),
  )?.key;
  assert(engKey, "the company engine lists a timing setting");
  const engInput = page.locator(`#comp-eng-${engKey.replace(/[^a-z0-9_-]/gi, "_")}`);
  done.engKey = engKey;
  done.engine = await bump(engInput);
  await engInput.fill(done.engine);
  await saveSection(barOf(engInput), assert, "Engine");
  await until(
    ctx,
    `/api/owner/companies/${cid}/engine-config`,
    (d) => {
      const s = d.settings.find((x) => x.key === engKey);
      return s?.source === "company" && String(s.effective_value) === done.engine;
    },
    `Engine: ${engKey} is saved as ${done.engine}`,
  );
  log(`Engine: ${engKey} -> ${done.engine}, saved`);

  // Models: one stage outside the R1 gate gets another enabled model.
  await goToSection(page, "sec-models");
  const routes = await api(ctx, "GET", `/api/owner/companies/${cid}/routes`);
  const provs = await api(ctx, "GET", `/api/owner/providers?company_id=${encodeURIComponent(cid)}`);
  const pick = pickRoute(routes, provs.providers);
  assert(pick, "a non-live model stage has another enabled model to switch to");
  done.route = pick;
  const sid = pick.stage.id;
  const prov = page.locator(`#prov-${sid}`);
  if (pick.provider !== pick.stage.provider_id) await prov.selectOption(pick.provider);
  await page.locator(`#model-${sid}`).fill(pick.model);
  await page.keyboard.press("Tab");
  await saveSection(barOf(prov), assert, "Models");
  await until(
    ctx,
    `/api/owner/companies/${cid}/routes`,
    (d) => {
      const s = d.stages.find((x) => x.id === sid);
      return s?.source === "company" && s.provider_id === pick.provider && s.model === pick.model;
    },
    `Models: ${sid} is saved as ${pick.provider} / ${pick.model}`,
  );
  log(`Models: ${pick.stage.label} -> ${pick.provider} / ${pick.model}, saved`);

  // Integrations: company mailbox, per-user mailbox, then Gallabox keys, number and templates.
  await goToSection(page, "sec-integrations");
  const orgName = page.locator("#org-smtp-from-name");
  assert(
    (await orgName.inputValue()) === ORG_MAILBOX.from_name,
    "Email (company): the saved mailbox is shown",
  );
  done.orgName = "SS-501 Org (edited)";
  await orgName.fill(done.orgName);
  await saveSection(barOf(orgName), assert, "Email (company)");
  await until(
    ctx,
    `/api/owner/companies/${cid}/smtp`,
    (d) => d.org?.from_name === done.orgName,
    "Email (company): the From name is saved",
  );
  log(`Email (company): From name -> "${done.orgName}", saved`);

  await page.locator("#userPick").selectOption(admin.id);
  await page.waitForFunction(
    (v) => document.querySelector("#user-smtp-from-name")?.value === v,
    USER_MAILBOX.from_name,
    { timeout: 10_000 },
  );
  const userName = page.locator("#user-smtp-from-name");
  done.userName = "SS-501 Admin (edited)";
  await userName.fill(done.userName);
  await saveSection(barOf(userName), assert, "Email per user");
  await until(
    ctx,
    `/api/owner/companies/${cid}/users/${admin.id}/smtp`,
    (d) => d.from_name === done.userName,
    "Email per user: the From name is saved",
  );
  log(`Email per user (${admin.email}): From name -> "${done.userName}", saved`);

  const gbKey = page.locator("#gb-key");
  await gbKey.fill("ss501-key-0001");
  await page.locator("#gb-secret").fill("ss501-secret-0001");
  await page.locator("#gb-account").fill("ss501-account-01");
  await saveSection(barOf(gbKey), assert, "WhatsApp keys", "3 changes");
  await page
    .locator("#gallabox .status", { hasText: "Keys saved · no WhatsApp number picked yet" })
    .waitFor({ timeout: 10_000 });
  await until(
    ctx,
    `/api/owner/companies/${cid}/gallabox`,
    (d) => d.configured === true,
    "WhatsApp keys: saved",
  );
  log("WhatsApp (Gallabox) keys: saved; the status reads Keys saved, no number picked yet");

  const chan = page.locator("#gb-channel");
  await chan.waitFor({ timeout: 10_000 });
  await chan.selectOption("ss501-line-b");
  await saveSection(barOf(chan), assert, "WhatsApp number");
  await page
    .locator("#gallabox p.note", { hasText: /^Number saved$/ })
    .waitFor({ timeout: 10_000 });
  const chanPut = seen.gallabox.filter((g) => g.what === "channel");
  assert(
    chanPut.length === 1 && chanPut[0].body?.ref === "ss501-line-b",
    `WhatsApp number: one PUT with the picked ref; got ${JSON.stringify(chanPut)}`,
  );

  const tpl = page
    .locator("#gallabox .tpl-item", { hasText: "ss501_follow_up" })
    .locator('input[type="checkbox"]');
  await tpl.check();
  await saveSection(barOf(tpl), assert, "WhatsApp templates");
  await page
    .locator("#gallabox p.note", { hasText: /^Templates saved$/ })
    .waitFor({ timeout: 10_000 });
  const tplPut = seen.gallabox.filter((g) => g.what === "templates");
  const want = [{ name: "ss501_follow_up", language: "en", mapping: { 1: "customer.name" } }];
  assert(
    tplPut.length === 1 && JSON.stringify(tplPut[0].body?.selected) === JSON.stringify(want),
    `WhatsApp templates: one PUT with the ticked template; got ${JSON.stringify(tplPut)}`,
  );
  log("WhatsApp number and templates: each Save sends its PUT (Gallabox stand-in, see report)");

  // Plan last: its save re-renders the whole page.
  await goToSection(page, "sec-plan");
  const seats = page.locator("#fSeats");
  const before = Number(await seats.inputValue());
  done.seats = String(before + 1);
  await seats.fill(done.seats);
  await saveSection(barOf(seats), assert, "Plan");
  await until(
    ctx,
    `/api/owner/companies/${cid}`,
    (d) => d.seats === before + 1,
    `Plan: seats saved as ${done.seats}`,
  );
  log(`Plan: seats ${before} -> ${done.seats}, saved`);
  return done;
}

async function companyReload({ page, assert }, admin, done) {
  await page.reload();
  await companyReady(page);
  const engine = page.locator(`#comp-eng-${done.engKey.replace(/[^a-z0-9_-]/gi, "_")}`);
  assert((await engine.inputValue()) === done.engine, "after reload: the engine value stays");
  const now = await page.evaluate((label) => {
    for (const tr of document.querySelectorAll("#models tbody tr"))
      if (tr.cells[0]?.textContent.trim() === label) return tr.cells[1]?.textContent ?? "";
    return null;
  }, done.route.stage.label);
  assert(
    now?.includes(`${done.route.provider} / ${done.route.model}`) && /\bcompany\b/.test(now),
    `after reload: Models shows the company route; got "${now}"`,
  );
  assert(
    (await page.locator("#org-smtp-from-name").inputValue()) === done.orgName,
    "after reload: the company mailbox From name stays",
  );
  await page.locator("#userPick").selectOption(admin.id);
  await page.waitForFunction(
    (v) => document.querySelector("#user-smtp-from-name")?.value === v,
    done.userName,
    { timeout: 10_000 },
  );
  await page
    .locator("#gallabox .status", { hasText: "Keys saved · no WhatsApp number picked yet" })
    .waitFor({ timeout: 10_000 });
  assert(
    (await page.locator("#fSeats").inputValue()) === done.seats,
    "after reload: the seats stay",
  );
  log("company page reloaded: engine, model route, both mailboxes, WhatsApp keys and seats stay");
}

// ---------------------------------------------------------------- 4. platform engine, coach
async function platformEngine({ ctx, page, assert }, engKey) {
  await page.goto(`${ctx.baseUrl}/owner#v-engine`);
  await page.locator("#app").waitFor({ state: "visible", timeout: 10_000 });
  await settleView(page, assert, "engine");
  const defaults = await api(ctx, "GET", "/api/owner/engine-defaults");
  const timing = defaults.settings.filter(
    (s) => s.value_type === "integer" && s.key.startsWith("timing."),
  );
  const key = (timing.find((s) => s.key !== engKey) || timing[0])?.key;
  assert(key, "the platform engine lists a timing setting");
  const input = page.locator(`#plat-${key.replace(/[^a-z0-9_-]/gi, "_")}`);
  await input.waitFor({ timeout: 10_000 });
  const next = await bump(input);
  await input.fill(next);
  await saveSection(barOf(input), assert, "Live AI & Engine (platform)");
  await until(
    ctx,
    "/api/owner/engine-defaults",
    (d) => {
      const s = d.settings.find((x) => x.key === key);
      return s?.source === "platform" && String(s.effective_value) === next;
    },
    `platform engine: ${key} is saved as ${next}`,
  );
  await reloadConsole(page, assert, "engine");
  const again = page.locator(`#plat-${key.replace(/[^a-z0-9_-]/gi, "_")}`);
  await again.waitFor({ timeout: 10_000 });
  assert((await again.inputValue()) === next, "after reload: the platform engine value stays");
  log(
    `Live AI & Engine (platform): ${key} -> ${next}, saved; a reload restores the view and value`,
  );
}

async function voiceCoach({ ctx, page, assert }) {
  const open = async () => {
    await page.goto(`${ctx.baseUrl}/owner/coach.html`);
    await page.locator("#coach-rows .skel").waitFor({ state: "detached", timeout: 15_000 });
    const row = page
      .locator("#coach-rows tr")
      .filter({ has: page.locator("td:first-child", { hasText: COMPANY }) })
      .first();
    await row.waitFor({ timeout: 10_000 });
    return row.locator("input.js-cap");
  };
  const cap = await open();
  const next = String((Number(await cap.inputValue()) || 0) + 1);
  await cap.fill(next);
  await saveSection(page.locator("#coach-bar .savebar"), assert, "Voice coach");
  await page.locator("#coach-status", { hasText: /^Saved 1 company\.$/ }).waitFor();
  await until(
    ctx,
    "/api/owner/coach/companies",
    (d) => d.companies.find((c) => c.id === ctx.testCompanyId)?.cap_usd === Number(next),
    `Voice coach: the cap is saved as ${next}`,
  );
  const again = await open();
  assert((await again.inputValue()) === next, "after reload: the voice coach cap stays");
  log(`Voice coach: monthly cap -> ${next} USD for ${COMPANY}, saved; it stays after a reload`);
}

// ---------------------------------------------------------------- 5. sign-up queue
async function signUp({ ctx, page, assert }) {
  await view(page, assert, "signups");
  const test = page.locator("#hookTest");
  if (await test.isDisabled()) {
    // No secret yet on this server: make the first one (nothing to rotate, so no confirmation).
    await page.locator("#hookRotate").click();
    await page.locator("#hookSecretArea").waitFor({ state: "visible", timeout: 5_000 });
    await page.locator("#hookSecretDone").click();
    await page.waitForFunction(() => !document.querySelector("#hookTest").disabled, null, {
      timeout: 5_000,
    });
  }
  const [made] = await Promise.all([
    page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === "/api/owner/signups/test" && r.request().method() === "POST",
    ),
    test.click(),
  ]);
  const body = await made.json();
  const signup = body.signups.find((s) => s.company_id === body.company_id);
  assert(signup, "the test sign-up is in the queue answer");
  const row = page.locator("#signups tbody tr", { hasText: signup.email });
  await row.waitFor({ timeout: 10_000 });
  const before = await row.innerText();
  assert(
    /No invite sent/.test(before) && /Waiting: no AGN keys until approved/.test(before),
    `the new sign-up waits for approval; got "${before}"`,
  );
  const [approved] = await Promise.all([
    page.waitForResponse(
      (r) => new URL(r.url()).pathname === `/api/owner/signups/${signup.id}/approve`,
    ),
    row.getByRole("button", { name: "Approve", exact: true }).click(),
  ]);
  // D-147: the row says whether the invite really went out. The scratch server's mailbox (if an
  // earlier check saved one) points at a server that does not exist, so it is normally not sent.
  const invite = (await approved.json()).invite;
  const sent = invite === "sent";
  await (sent
    ? row.getByText(/Invite sent/)
    : row.getByRole("button", { name: "Send invite" })
  ).waitFor({ timeout: 20_000 });
  await reloadConsole(page, assert, "signups");
  const after = await page.locator("#signups tbody tr", { hasText: signup.email }).innerText();
  assert(
    (sent ? /Invite sent/ : /No invite sent/).test(after) && /Approved/.test(after),
    `after reload: approved, and the invite state matches "${invite}"; got "${after}"`,
  );
  assert(
    (await page
      .locator("#signups tbody tr", { hasText: signup.email })
      .getByRole("button", { name: "Approve", exact: true })
      .count()) === 0,
    "after reload: no Approve button on the approved sign-up",
  );
  const listed = await api(ctx, "GET", "/api/owner/signups");
  const saved = listed.signups.find((s) => s.id === signup.id);
  assert(
    saved?.approved_at && Boolean(saved?.invited_at) === sent,
    "approved_at is recorded, and invited_at only when the invite was sent",
  );
  log(
    `sign-up: test sign-up ${signup.email} created, approved (invite: ${invite}); stays approved`,
  );
}

// ---------------------------------------------------------------- 6. bug report to GitHub
async function bugReport({ page, assert }, seen, reportId) {
  await view(page, assert, "bugs");
  const row = page.locator("#bugs tbody tr", { hasText: REPORT_TITLE });
  await row.waitFor({ timeout: 10_000 });
  const reloaded = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/owner/bug-reports" && r.request().method() === "GET",
  );
  await row.getByRole("button", { name: "Submit to GitHub" }).click();
  await page.locator("#toast", { hasText: `Issue created: ${ISSUE_URL}` }).waitFor();
  await reloaded;
  assert(
    seen.submits.length === 1 &&
      seen.submits[0] === `POST /api/owner/bug-reports/${reportId}/submit`,
    `Submit to GitHub: one intercepted submit for the report; got ${seen.submits.join(", ")}`,
  );
  log("bug report: the queued report's Submit to GitHub posts its submit (intercepted)");

  await page.locator("#v-bugs .issue-btn").click();
  await page.locator("#issueDialog").waitFor({ state: "visible", timeout: 10_000 });
  const addr = await page.locator("#issueAddr").inputValue();
  assert(addr.endsWith("/owner#v-bugs"), `Report an issue: the address is this view; got ${addr}`);
  await page.locator("#issueTitleInput").fill(ISSUE_TITLE);
  await page.locator("#issueDesc").fill("Filed by the SS-501 walkthrough; never sent to GitHub.");
  await page.locator("#issueSubmit").click();
  await page.waitForFunction(
    () => document.querySelector("#issueMsg")?.textContent?.startsWith("Created:"),
    null,
    { timeout: 10_000 },
  );
  await page.locator("#issueDialog").waitFor({ state: "hidden", timeout: 10_000 });
  const sent = seen.issues[0];
  assert(
    seen.issues.length === 1 &&
      sent.title === ISSUE_TITLE &&
      sent.page_url === addr &&
      typeof sent.body === "string",
    `Report an issue: one POST with title, body and page_url; got ${JSON.stringify(seen.issues)}`,
  );
  log("bug report: Report an issue from Bug reports files a test issue (intercepted)");
}

// ---------------------------------------------------------------- 7. routing job
async function routingJob({ ctx, page, assert }) {
  await view(page, assert, "routingjob");
  const stateText = async () =>
    ((await page.locator("#routingJobState .status").textContent()) || "").trim();
  const capText = async () =>
    ((await page.locator("#routingJobState p.note").first().textContent()) || "").trim();
  const before = await api(ctx, "GET", "/api/owner/routing-job");
  const shown = await stateText();
  assert(
    shown === JOB_TEXT[before.status],
    `routing job: "${before.status}" reads "${JOB_TEXT[before.status]}"; got "${shown}"`,
  );
  const setting = before.monthly_cap_usd === null;
  if (setting) {
    await page.locator("#routingCap").fill("25");
    await page.locator("#routingJobSave").click();
  } else {
    await page.locator("#routingCapClear").click();
  }
  const after = await until(
    ctx,
    "/api/owner/routing-job",
    (d) => (setting ? d.monthly_cap_usd === 25 : d.monthly_cap_usd === null),
    "routing job: the cap change is saved",
  );
  assert(
    setting ? after.status !== "cap_unset" : after.status === "cap_unset",
    `routing job: the state follows the cap; got ${after.status}`,
  );
  const wantState = JOB_TEXT[after.status];
  const wantCap = setting ? "Monthly cap: 25.00 USD" : "Monthly cap: not set.";
  await page.locator("#routingJobState .status", { hasText: wantState }).waitFor();
  assert((await capText()).startsWith(wantCap), `routing job: the cap line reads "${wantCap}"`);
  await reloadConsole(page, assert, "routingjob");
  assert((await stateText()) === wantState, "after reload: the routing-job state stays");
  assert((await capText()).startsWith(wantCap), "after reload: the cap line stays");
  if (setting) await page.locator("#routingCapClear").click();
  else {
    await page.locator("#routingCap").fill(String(before.monthly_cap_usd));
    await page.locator("#routingJobSave").click();
  }
  await until(
    ctx,
    "/api/owner/routing-job",
    (d) => d.monthly_cap_usd === before.monthly_cap_usd && d.status === before.status,
    "routing job: the cap is put back",
  );
  await page.locator("#routingJobState .status", { hasText: JOB_TEXT[before.status] }).waitFor();
  log(
    `routing job: "${shown}" -> "${wantState}" after a cap change, kept after reload, then put back`,
  );
}

export async function run(env) {
  const { ctx, page, assert } = env;
  const { admin, reportId } = await seed(ctx);
  const seen = await guard(page, ctx.baseUrl);

  await signIn(env);
  await overviewAndCompanies(env);
  const done = await companySections(env, seen, admin);
  await companyReload(env, admin, done);
  await platformEngine(env, done.engKey);
  await signUp(env);
  await bugReport(env, seen, reportId);
  await routingJob(env);
  await voiceCoach(env);

  assert(seen.outside.length === 0, `no request left the scratch server: ${seen.outside}`);
  assert(seen.blocked.length === 0, `no vendor-calling route was hit: ${seen.blocked}`);
  assert(seen.github.length === 0, `no other GitHub call was made: ${seen.github}`);
  assert(seen.errors.length === 0, `no script errors on any page: ${seen.errors.join(" | ")}`);
  log("guards: nothing left the scratch server, no vendor route hit, no page script errors");
}
