export const id = "SS-308";
export const title =
  "Company page: one nav with active state, labelled overrides, full templates note, explained Zoho fields, filtered Audit, labelled Danger zone, size-ordered plans";

const NAME = "Test — do not use";
const TEMPLATES = Array.from({ length: 20 }, (_, i) => ({
  name: `lab_template_${String(i + 1).padStart(2, "0")}`,
  language: "en",
  params: [
    { name: "p1", source: "" },
    { name: "p2", source: "" },
  ],
}));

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
  const cid = ctx.testCompanyId;
  const json = (route, body) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

  // --- Fixtures: one company engine override that differs from the platform ---------------
  const eng = await api(ctx, "GET", `/api/owner/companies/${cid}/engine-config`);
  const flag = eng.settings.find((s) => s.value_type === "boolean");
  assert(flag, "an engine boolean setting exists to override");
  await api(ctx, "PATCH", `/api/owner/companies/${cid}/engine-config`, {
    [flag.key]: !flag.platform_value,
  });

  // --- Mocks: Gallabox (20 templates, 1 selected, long unmapped list) and Zoho fields -------
  const gbStatus = {
    configured: true,
    channel: { set: true, label: "Main number" },
    templates: [TEMPLATES[0]],
  };
  await page.route(
    (u) => u.pathname === `/api/owner/companies/${cid}/gallabox`,
    async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      await json(route, gbStatus);
    },
  );
  await page.route(
    (u) => u.pathname === `/api/owner/companies/${cid}/gallabox/discover`,
    (route) =>
      json(route, {
        channels: [{ ref: "ch1", label: "Main number", selected: true }],
        templates: TEMPLATES,
        unmapped: Object.fromEntries(
          TEMPLATES.map((t) => [`${t.name}/${t.language}`, ["p1", "p2"]]),
        ),
        hidden: 0,
        status: gbStatus,
      }),
  );
  await page.route(
    (u) => u.pathname === `/api/owner/companies/${cid}/zoho/agn-fields`,
    (route) =>
      route.request().method() === "GET"
        ? json(route, {
            connected_as: "agent@test-company.test",
            fields: ["Call score", "Chance band", "Top objection", "Last call date"].map((l) => ({
              label: l,
              api_name: `AGN_${l.replace(/ /g, "_")}`,
              type: "text",
              exists: false,
              writable: true,
            })),
          })
        : route.continue(),
  );
  // Known audit rows for this company, added to the unfiltered answer.
  await page.route(
    (u) => u.pathname === "/api/owner/audit",
    async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      const sp = new URL(route.request().url()).searchParams;
      if (!sp.get("action") && !sp.get("q")) {
        body.items.unshift({
          id: 9e6,
          at: Date.now(),
          company: NAME,
          actor: "x@example.com",
          action: "owner.test.ip",
          detail: "plain",
          ip: "104.29.203.7",
        });
      }
      await route.fulfill({ response: res, json: body });
    },
  );
  const auditUrls = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/api/owner/audit") auditUrls.push(r.url());
  });

  await page.goto(`${ctx.baseUrl}/owner/company.html?id=${encodeURIComponent(cid)}`);
  await page.locator("#page").waitFor({ state: "visible", timeout: 10_000 });

  // --- Loading state: progress, not a contradiction -----------------------------------------
  const rollup = await page.locator("#intRollup").innerText();
  assert(
    /Checking integrations/.test(rollup) && /as each check finishes/.test(rollup),
    `loading rollup explains itself; got "${rollup}"`,
  );
  const tileEarly = await page.locator('.tile[aria-label^="Integrations"]').innerText();
  assert(/checking/i.test(tileEarly), `integrations tile reads as progress; got "${tileEarly}"`);
  await page.waitForFunction(() =>
    /^Integrations: \d of 5 set up/.test(document.querySelector("#intRollup").textContent),
  );
  await page.locator("#gallabox .tpl-item").first().waitFor({ timeout: 10_000 });
  await page.locator("#engineConfig .engine-pill").first().waitFor({ timeout: 10_000 });
  await page.locator("#agn button.primary").waitFor({ timeout: 10_000 });
  await page.locator("#models tbody tr").first().waitFor({ timeout: 10_000 });
  await page.locator("#audit tbody tr").first().waitFor({ timeout: 10_000 });

  // --- 1. One navigation system with an active state ----------------------------------------
  const link = (sec) => page.locator(`#companySubnav a[href="#${sec}"]`);
  const hash = () => page.evaluate(() => location.hash);
  const current = () =>
    page.evaluate(() =>
      [...document.querySelectorAll("#companySubnav a[aria-current]")].map((a) =>
        a.getAttribute("href"),
      ),
    );
  assert(
    (await page.locator("#companySubnav a").count()) === 9,
    "nav keeps its nine section links",
  );

  await link("sec-users").click();
  assert((await hash()) === "#sec-users", `link click writes the hash; got ${await hash()}`);
  assert(
    JSON.stringify(await current()) === '["#sec-users"]',
    `exactly the clicked link is active; got ${JSON.stringify(await current())}`,
  );

  await page.locator('.tile[aria-label^="Devices"]').click();
  assert((await hash()) === "#sec-devices", `card click writes the hash; got ${await hash()}`);
  assert(
    JSON.stringify(await current()) === '["#sec-devices"]',
    `card click activates the same link; got ${JSON.stringify(await current())}`,
  );

  // Let the smooth scroll from the card click finish before scrolling by hand.
  let lastY = -1;
  for (let i = 0; i < 40; i++) {
    const y = await page.evaluate(() => scrollY);
    if (y === lastY) break;
    lastY = y;
    await page.waitForTimeout(300);
  }
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    const navBottom = document.getElementById("companySubnav").getBoundingClientRect().bottom;
    const y = document.getElementById("sec-models").getBoundingClientRect().top + scrollY;
    document.documentElement.style.scrollBehavior = "auto";
    scrollTo(0, y - navBottom);
  });
  await page.waitForFunction(
    () =>
      document
        .querySelector('#companySubnav a[href="#sec-models"]')
        ?.getAttribute("aria-current") === "location",
    null,
    { timeout: 5_000 },
  );
  assert(
    JSON.stringify(await current()) === '["#sec-models"]',
    `scrolling moves the active link; got ${JSON.stringify(await current())}`,
  );
  await page.evaluate(() => scrollTo(0, 0));

  // --- 2. Renamed section, differs-from-platform marker -------------------------------------
  const label = "Live AI & Engine (company overrides)";
  assert((await link("sec-engine").innerText()) === label, "nav link renamed");
  assert((await page.locator("#engineTitle").innerText()) === label, "section heading renamed");
  assert(
    (await page.locator('.tile[aria-label^="Live AI"]').innerText()).includes("differ"),
    "tile speaks of differences from platform",
  );
  const diff = await page.locator("#engineDiff").innerText();
  const dm = /^(\d+) of (\d+) settings differ from platform/.exec(diff);
  assert(dm && Number(dm[1]) >= 1 && Number(dm[2]) > 10, `override count line; got "${diff}"`);
  const marked = await page
    .locator("#engineConfig .engine-pill", { hasText: "Differs from platform" })
    .count();
  assert(marked === Number(dm[1]), `one marker per differing setting: ${marked} vs ${dm[1]}`);
  const row = page.locator("#engineConfig tbody tr", { hasText: flag.key });
  assert(
    (await row.locator(".engine-pill").innerText()) === "Differs from platform",
    "the overridden setting carries the marker",
  );

  // --- 3. Templates note complete; selection is a setup step --------------------------------
  const note = page.locator("#tplUnmapped");
  const noteText = await note.innerText();
  for (const t of TEMPLATES)
    assert(noteText.includes(t.name), `unmapped note lists ${t.name} in full`);
  assert(noteText.includes("p1, p2"), "unmapped note lists the parameters");
  const clipped = await note.evaluate(
    (el) =>
      el.scrollHeight > el.clientHeight + 1 || getComputedStyle(el).textOverflow === "ellipsis",
  );
  assert(!clipped, "unmapped note is not clipped");
  const steps = page.locator("#gbSetup li");
  assert((await steps.count()) === 3, "three setup steps");
  const step3 = await steps.nth(2).innerText();
  assert(
    /templates/i.test(step3) && /1 of 20/.test(step3),
    `step 3 is template selection with the count; got "${step3}"`,
  );

  // --- 4. Zoho creation explained before its button -----------------------------------------
  const explain = page.locator("#agnExplain");
  const ex = await explain.innerText();
  assert(
    /Deals/.test(ex) && /custom fields?/i.test(ex) && /delet/i.test(ex),
    `explains what is created and how to undo; got "${ex}"`,
  );
  const before = await page.evaluate(() => {
    const e = document.querySelector("#agnExplain");
    const b = document.querySelector("#agn button.primary");
    return Boolean(e.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  assert(before, "explanation comes before the button");
  assert(
    /^Create 4 missing field\(s\) on Deals/.test(
      await page.locator("#agn button.primary").innerText(),
    ),
    "button still names the count",
  );

  // --- 5. Company Audit with the platform log's filters -------------------------------------
  assert(
    auditUrls.length > 0 &&
      auditUrls.every((u) => new URL(u).searchParams.get("company_id") === cid),
    "every audit request is scoped to this company",
  );
  const hideLabel = await page.locator("#auditHideLabel").innerText();
  assert(
    hideLabel.startsWith("Hide key deliveries & Zoho reads (") &&
      hideLabel.includes("keys.delivered"),
    `toggle names what it hides; got "${hideLabel}"`,
  );
  const opts = await page.locator("#auditAction option").allInnerTexts();
  assert(opts[0] === "All actions" && opts.length > 1, "action dropdown has real actions");
  const mask = page.locator("#audit tbody tr", { hasText: "owner.test.ip" }).locator(".ip-mask");
  assert((await mask.innerText()) === "104.29.203.xxx", "IP masked by default");
  await mask.click();
  assert((await mask.innerText()) === "104.29.203.7", "IP revealed on click");
  const summary = async () => page.locator("#auditPage").innerText();
  assert(/\d+ shown · \d+ hidden/.test(await summary()), `both counts; got "${await summary()}"`);
  await page.locator("#auditHideNoise").uncheck();
  await page.waitForFunction(() =>
    /· 0 hidden/.test(document.querySelector("#auditPage").textContent),
  );
  await page.locator("#auditHideNoise").check();
  const pick = opts.find((o) => o === "company.update") ?? opts.find((o) => o !== "All actions");
  await page.locator("#auditAction").selectOption(pick);
  await page.waitForFunction((p) => {
    const rows = [...document.querySelectorAll("#audit tbody tr")];
    return (
      rows.length > 0 &&
      rows.every((r) => r.children[2]?.textContent === p || r.querySelector(".empty"))
    );
  }, pick);
  const lastUrl = new URL(auditUrls.at(-1));
  assert(
    lastUrl.searchParams.get("action") === pick && lastUrl.searchParams.get("exact") === "1",
    "action filter sent as exact match",
  );
  await page.locator("#auditAction").selectOption("");
  await page.locator("#auditSearch").fill("zzz-no-such-text");
  await page.waitForFunction(() =>
    /Nothing|No matching/.test(document.querySelector("#audit").textContent),
  );

  // --- 6. Danger zone labelled --------------------------------------------------------------
  const danger = await page.locator("#danger").innerText();
  assert(
    danger.includes(`Delete ${NAME} and all its data — this cannot be undone`),
    `danger button names target and consequence; got "${danger}"`,
  );
  assert(/users?/.test(danger) && /devices?/.test(danger), "danger zone states what goes with it");

  // --- 7. Back to platform explains why it is disabled --------------------------------------
  const back = page.locator("#models button", { hasText: "Back to platform" });
  assert((await back.count()) >= 10, "every stage row has the button");
  const tipped = await back.evaluateAll(
    (bs) =>
      bs.filter((b) => b.disabled && /nothing to revert/i.test(b.closest("[title]")?.title ?? ""))
        .length,
  );
  const disabled = await back.evaluateAll((bs) => bs.filter((b) => b.disabled).length);
  assert(disabled > 0, "at least one stage has no company route");
  assert(tipped === disabled, `all ${disabled} disabled buttons carry the reason; ${tipped} do`);

  // --- 8. Plans: one list, ordered by size, team/custom kept --------------------------------
  const plans = await page.locator("#fPlan option").evaluateAll((os) => os.map((o) => o.value));
  assert(
    JSON.stringify(plans) ===
      JSON.stringify(["trial", "starter", "growth", "team", "custom", "scale"]),
    `plans ordered by seats; got ${plans}`,
  );
  const labels = await page.locator("#fPlan option").allInnerTexts();
  assert(
    labels.every((l) => /seats/.test(l)),
    `each plan shows its size; got ${labels}`,
  );

  // The new-company dialog on the console reads the same list.
  await page.goto(`${ctx.baseUrl}/owner`);
  const nPlans = await page.locator("#nPlan option").evaluateAll((os) => os.map((o) => o.value));
  assert(JSON.stringify(nPlans) === JSON.stringify(plans), `#nPlan order matches; got ${nPlans}`);
  const nLabels = await page.locator("#nPlan option").allInnerTexts();
  assert(
    nLabels.every((l) => /seats/.test(l) && /min/.test(l)),
    `#nPlan labels; got ${nLabels}`,
  );
  assert((await page.locator("#nPlan").inputValue()) === "trial", "#nPlan defaults to trial");
  assert(
    nLabels[0] === "Trial · 14 days · 3 seats · 300 min" &&
      nLabels[2] === "Growth · 10 seats · 5,000 min",
    `#nPlan display names; got ${nLabels}`,
  );
  assert(JSON.stringify(labels) === JSON.stringify(nLabels), "both pages show the same labels");
}
