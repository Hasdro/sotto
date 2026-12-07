export const id = "SS-401";
export const title =
  "Human labels from the naming registry (raw key as 12 px grey subtext) on Features, Prompt studio, Live AI & Engine, Voice coach and Audit log; every decision or requirement code shown links to its glossary entry";

const GLOSSARY = "/owner/glossary.html";
const TOUR_KEY = "sotto.adminTourDone";
// Every console view: each renders its content once visited, so the code sweep sees it all.
const VIEWS = [
  "overview",
  "companies",
  "signups",
  "spend",
  "providers",
  "routing",
  "routingjob",
  "prompts",
  "engine",
  "health",
  "features",
  "zoho",
  "bugs",
  "audit",
  "account",
];
const PAGES = [
  "/owner/setup.html",
  "/owner/logs.html",
  "/owner/local-models.html",
  "/owner/memory",
  "/owner/coach.html",
];
// Shown by the console whatever the data: the view subtitles and the routing table.
const ALWAYS_SHOWN = ["D-059", "D-060", "D-061", "D-067", "R1"];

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

async function openView(page, view) {
  await page.evaluate(
    (v) => document.querySelector(`.tabs button[data-view="${v}"]`).click(),
    view,
  );
  await page.locator(`#v-${view}`).waitFor({ state: "visible", timeout: 10_000 });
  await page.locator(`#v-${view} > .skel`).waitFor({ state: "detached", timeout: 10_000 });
}

// Runs in the page: the label of every body row of the tables under `root` (the row header, or
// the first cell), its .label-name and .raw-key parts, and how the raw key is drawn.
function rowLabels(root) {
  const probe = document.createElement("span");
  probe.style.color = "var(--ss-text-muted)";
  document.body.append(probe);
  const muted = getComputedStyle(probe).color;
  probe.remove();
  const out = [];
  for (const tr of document.querySelectorAll(`${root} tbody tr`)) {
    if (tr.matches(".group-row") || tr.querySelector(".empty, .skel, .skel-error")) continue;
    const cell = tr.querySelector("th[scope=row]") || tr.querySelector("td");
    if (!cell) continue;
    const name = cell.querySelector(".label-name");
    const raw = cell.querySelector(".raw-key");
    const style = raw ? getComputedStyle(raw) : null;
    out.push({
      label: (name || cell).textContent.trim(),
      raw: raw ? raw.textContent.trim() : null,
      rawPx: style ? style.fontSize : null,
      rawMuted: style ? style.color === muted : null,
      rawOwnLine: style ? style.display === "block" : null,
    });
  }
  return out;
}

// Runs in the page: every decision or requirement code in the text under `root` (rendered views,
// hidden or not), with the link it sits in.
function codesIn(root) {
  const re = /\b(D-\d{3}|R\d{1,2}a?)\b/g;
  const out = [];
  const host = document.querySelector(root);
  if (!host) return out;
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!el || el.closest("script, style, template")) continue;
    for (const m of n.data.matchAll(re)) {
      const a = el.closest("a[href]");
      out.push({
        code: m[1],
        href: a ? a.getAttribute("href") : null,
        whole: a ? a.textContent.trim() === m[1] : false,
        where: (el.closest("[id]")?.id || el.tagName).slice(0, 40),
      });
    }
  }
  return out;
}

export async function run({ ctx, page, assert }) {
  const reg = await api(ctx, "GET", "/api/owner/registry");
  const RAW = new Set([
    ...reg.features.map((f) => f.id),
    ...reg.prompts.map((p) => p.id),
    ...reg.engine_settings.map((e) => e.id),
  ]);
  const engineDefaults = await api(ctx, "GET", "/api/owner/engine-defaults");
  for (const s of engineDefaults.settings) RAW.add(s.key);
  const companyEngine = await api(
    ctx,
    "GET",
    `/api/owner/companies/${ctx.testCompanyId}/engine-config`,
  );
  for (const s of companyEngine.settings) RAW.add(s.key);
  const featureName = new Map(reg.features.map((f) => [f.id, f.name]));
  const engineName = new Map(reg.engine_settings.map((e) => [e.id, e.name]));

  // Real audit entries: a feature killed and restored, a platform setting saved and reset. The
  // setting is one on its seed default, saved at its current value, so nothing changes.
  const feats = await api(ctx, "GET", "/api/owner/features");
  const feature = feats.features.find((f) => !f.killed_at);
  assert(feature, "a live feature to switch off and on");
  const setting = engineDefaults.settings.find(
    (s) => s.value_type === "boolean" && s.source !== "platform" && engineName.has(s.key),
  );
  assert(setting, "a boolean engine setting on its seed default");
  try {
    await api(ctx, "PUT", `/api/owner/features/${feature.id}/kill`, { killed: true });
  } finally {
    await api(ctx, "PUT", `/api/owner/features/${feature.id}/kill`, { killed: false });
  }
  try {
    await api(ctx, "PATCH", "/api/owner/engine-defaults", {
      [setting.key]: setting.effective_value,
    });
  } finally {
    await api(ctx, "DELETE", `/api/owner/engine-defaults/${encodeURIComponent(setting.key)}`);
  }
  // The same for one company setting, so the company page lists a recent change.
  const companyPath = `/api/owner/companies/${ctx.testCompanyId}/engine-config`;
  const companySetting = companyEngine.settings.find(
    (s) => s.value_type === "boolean" && s.source !== "company" && engineName.has(s.key),
  );
  assert(companySetting, "a boolean company setting that follows the platform");
  try {
    await api(ctx, "PATCH", companyPath, {
      [companySetting.key]: companySetting.effective_value,
    });
  } finally {
    await api(ctx, "DELETE", `${companyPath}/${encodeURIComponent(companySetting.key)}`);
  }

  const problems = [];
  const checkRows = (where, rows, { min = 1, needRaw = true } = {}) => {
    if (rows.length < min) problems.push(`${where}: ${rows.length} rows, expected at least ${min}`);
    for (const r of rows) {
      if (RAW.has(r.label)) problems.push(`${where}: row label is the raw key "${r.label}"`);
      if (!needRaw) continue;
      if (!r.raw) {
        problems.push(`${where}: "${r.label}" has no raw-key subtext`);
        continue;
      }
      if (r.rawPx !== "12px") problems.push(`${where}: raw key ${r.raw} is ${r.rawPx}, not 12px`);
      if (!r.rawMuted) problems.push(`${where}: raw key ${r.raw} is not the muted grey`);
      if (!r.rawOwnLine) problems.push(`${where}: raw key ${r.raw} is not on its own line`);
    }
  };

  await page.addInitScript((k) => localStorage.setItem(k, "1"), TOUR_KEY);
  await page.goto(`${ctx.baseUrl}/owner`);
  await page.locator("#app").waitFor({ state: "visible", timeout: 10_000 });

  // The header links to the glossary.
  const headerLink = page.locator(`.who a[href="${GLOSSARY}"]`);
  assert((await headerLink.count()) === 1, "the console header has one Glossary link");
  assert((await headerLink.innerText()).trim() === "Glossary", "the header link reads Glossary");

  // --- Features: both tables, every row a registry name over its feature id ------------------
  await openView(page, "features");
  await page.locator("#kills tbody tr button[data-feature]").first().waitFor({ timeout: 10_000 });
  const kills = await page.evaluate(rowLabels, "#kills");
  const matrix = await page.evaluate(rowLabels, "#matrix");
  checkRows("Features kill switches", kills, { min: feats.features.length });
  checkRows("Features entitlements", matrix, { min: feats.features.length });
  for (const r of kills)
    if (r.raw && featureName.get(r.raw) !== r.label)
      problems.push(
        `Features: ${r.raw} reads "${r.label}", registry says "${featureName.get(r.raw)}"`,
      );
  await page.screenshot({ path: `${ctx.shotsDir}/SS-401-features.png`, fullPage: true });

  // --- Prompt studio: the picker names each prompt; the key sits under it --------------------
  await openView(page, "prompts");
  await page.locator("#promptKey option").first().waitFor({ state: "attached", timeout: 10_000 });
  const options = await page.$$eval("#promptKey option", (os) =>
    os.map((o) => ({ value: o.value, label: o.textContent.trim() })),
  );
  assert(options.length === reg.prompts.length, `one picker entry per prompt (${options.length})`);
  for (const o of options) {
    if (RAW.has(o.label) || o.label === o.value)
      problems.push(`Prompt studio: picker entry for ${o.value} reads as a raw key`);
  }
  const about = await page.evaluate(() => {
    const raw = document.querySelector("#promptAbout .raw-key");
    return {
      selected: document.querySelector("#promptKey").value,
      raw: raw?.textContent.trim() ?? null,
      px: raw ? getComputedStyle(raw).fontSize : null,
      desc: document.querySelector("#promptAbout .label-desc")?.textContent.trim() ?? "",
    };
  });
  assert(about.raw === about.selected, `the selected prompt's key is shown under the picker`);
  assert(about.px === "12px", `the prompt key is 12 px subtext (${about.px})`);
  assert(about.desc.length > 10, "the selected prompt's description is shown");
  checkRows("Prompt versions", await page.evaluate(rowLabels, "#promptVersions"), {
    needRaw: false,
  });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${ctx.shotsDir}/SS-401-prompts.png` });

  // --- Live AI & Engine ----------------------------------------------------------------------
  await openView(page, "engine");
  await page.locator("#engineDefaultsBox tbody tr").first().waitFor({ timeout: 10_000 });
  const engineRows = await page.evaluate(rowLabels, "#engineDefaultsBox");
  checkRows("Live AI & Engine", engineRows, { min: engineDefaults.settings.length });
  await page.screenshot({ path: `${ctx.shotsDir}/SS-401-engine.png`, fullPage: true });

  // --- Audit log: the entries made above read as names, the key as subtext --------------------
  await openView(page, "audit");
  await page.locator("#audit tbody tr").first().waitFor({ timeout: 10_000 });
  const audit = await page.$$eval("#audit tbody tr", (trs) =>
    trs.map((tr) => {
      const td = tr.children[4];
      return {
        action: tr.children[3]?.textContent.trim(),
        name: td?.querySelector(".label-name")?.textContent.trim() ?? null,
        raw: td?.querySelector(".raw-key")?.textContent.trim() ?? null,
        px: td?.querySelector(".raw-key")
          ? getComputedStyle(td.querySelector(".raw-key")).fontSize
          : null,
        text: td?.textContent.trim() ?? "",
        json: Boolean(td?.querySelector("details")),
      };
    }),
  );
  const row = (action, key) => audit.find((a) => a.action === action && a.raw === key);
  const kill = row("owner.features.kill", feature.id);
  assert(
    kill?.name === `${featureName.get(feature.id)} restored`,
    `kill entry reads "${featureName.get(feature.id)} restored"; got ${JSON.stringify(kill)}`,
  );
  const set = row("owner.engine.platform.set", setting.key);
  assert(
    set?.name === `${engineName.get(setting.key)} = ${JSON.stringify(setting.effective_value)}`,
    `setting entry reads as its name; got ${JSON.stringify(set)}`,
  );
  const reset = row("owner.engine.platform.reset", setting.key);
  assert(
    reset?.name === engineName.get(setting.key),
    `reset entry reads as its name; got ${JSON.stringify(reset)}`,
  );
  for (const a of [kill, set, reset])
    if (a.px !== "12px") problems.push(`Audit log: raw key ${a.raw} is ${a.px}, not 12px`);
  // Every entry about a feature, setting or prompt leads with its name, the key under it.
  const NAMED = /^(owner\.)?(features|engine|prompt)\./;
  for (const a of audit) {
    if (!NAMED.test(a.action) || a.json) continue;
    if (!a.name || !a.raw || RAW.has(a.name))
      problems.push(`Audit log: ${a.action} detail "${a.text}" does not lead with a name`);
  }
  await page.screenshot({ path: `${ctx.shotsDir}/SS-401-audit.png`, fullPage: true });

  // --- Every view rendered: each code is a link to its own glossary entry ---------------------
  const found = [];
  for (const view of VIEWS) {
    await openView(page, view);
    if (view === "overview" || view === "routing")
      await page.screenshot({ path: `${ctx.shotsDir}/SS-401-${view}.png` });
  }
  for (const c of await page.evaluate(codesIn, "body")) found.push({ ...c, page: "console" });

  // The company page: its Live AI & Engine section and its custom-provider note (D-082).
  await page.goto(`${ctx.baseUrl}/owner/company.html?id=${ctx.testCompanyId}`);
  await page.locator("#page").waitFor({ state: "visible", timeout: 10_000 });
  await page.locator("#engineConfig .engine-group tbody tr").first().waitFor({ timeout: 10_000 });
  checkRows(
    "Company Live AI & Engine",
    await page.evaluate(rowLabels, "#engineConfig .engine-group"),
    { min: companyEngine.settings.length },
  );
  const recent = await page.$$eval("#engineConfig .engine-audit-recent tbody tr", (trs) =>
    trs.map((tr) => ({
      name: tr.children[2]?.querySelector(".label-name")?.textContent.trim() ?? null,
      raw: tr.children[2]?.querySelector(".raw-key")?.textContent.trim() ?? null,
      text: tr.children[2]?.textContent.trim() ?? "",
    })),
  );
  assert(
    recent.some((r) => r.raw === companySetting.key),
    `the company's recent changes list ${companySetting.key}`,
  );
  // Engine settings and prompts lead with their names; the list's other entries (company
  // fields, playbook clusters) are not in the registry.
  const promptIds = new Set(reg.prompts.map((p) => p.id));
  const engineKeys = new Set([
    ...reg.engine_settings.map((e) => e.id),
    ...engineDefaults.settings.map((x) => x.key),
    ...companyEngine.settings.map((x) => x.key),
  ]);
  for (const r of recent) {
    const key = r.raw ?? r.text;
    const inRegistry =
      engineKeys.has(key) || (key.startsWith("prompt.") && promptIds.has(key.slice(7)));
    if (inRegistry && (!r.name || !r.raw || RAW.has(r.name)))
      problems.push(`Company recent changes: setting "${r.text}" does not lead with a name`);
  }
  await page.locator("#audit tbody tr").first().waitFor({ timeout: 10_000 });
  for (const c of await page.evaluate(codesIn, "body")) found.push({ ...c, page: "company" });

  for (const path of PAGES) {
    await page.goto(`${ctx.baseUrl}${path}`);
    await page.locator("main").first().waitFor({ state: "visible", timeout: 10_000 });
    await page
      .locator(".skel")
      .first()
      .waitFor({ state: "detached", timeout: 10_000 })
      .catch(() => {});
    if (path.endsWith("coach.html")) {
      await page.locator("#coach-rows tr").first().waitFor({ timeout: 10_000 });
      checkRows("Voice coach", await page.evaluate(rowLabels, "#coach-table"), {
        needRaw: false,
      });
    }
    for (const c of await page.evaluate(codesIn, "body")) found.push({ ...c, page: path });
  }

  for (const c of found)
    if (c.href !== `${GLOSSARY}#${c.code}` || !c.whole)
      problems.push(`${c.page} ${c.where}: ${c.code} is not a link to ${GLOSSARY}#${c.code}`);
  const shown = new Set(found.map((c) => c.code));
  for (const code of ALWAYS_SHOWN)
    if (!shown.has(code)) problems.push(`the sweep did not find ${code} on the console`);
  if (!shown.has("D-082")) problems.push("the company page's D-082 note was not found");

  // --- The glossary: shared shell, one entry per code shown, and a link lands on its entry ----
  await page.goto(`${ctx.baseUrl}${GLOSSARY}`);
  await page.locator("#owner-shell h1").waitFor({ timeout: 10_000 });
  assert(
    (await page.locator("#owner-shell h1").innerText()).trim() === "Glossary",
    "the glossary page has the shared shell head",
  );
  assert(
    (await page.locator('#owner-shell a[href="/owner"]').count()) === 1,
    "the glossary page links back to the console",
  );
  // Every code the console shows, and every code the glossary itself mentions, has an entry.
  const mentioned = (await page.evaluate(codesIn, "main")).map((c) => c.code);
  const entries = await page.evaluate(
    (codes) => {
      const out = {};
      for (const c of codes) {
        const el = document.getElementById(c);
        out[c] = el ? el.textContent.trim().replace(/\s+/g, " ") : null;
      }
      return out;
    },
    [...new Set([...shown, ...mentioned])],
  );
  for (const [code, text] of Object.entries(entries)) {
    if (!text) problems.push(`the glossary has no entry for ${code}`);
    else if (!text.includes(code) || text.split(" ").length < 8)
      problems.push(`the glossary entry for ${code} does not explain it: "${text}"`);
  }

  await page.goto(`${ctx.baseUrl}/owner#v-routing`);
  await page.locator("#v-routing > .skel").waitFor({ state: "detached", timeout: 10_000 });
  const r1 = page.locator(`#v-routing .page-head a[href="${GLOSSARY}#R1"]`);
  assert((await r1.count()) === 1, "the Model routing subtitle links R1");
  await r1.click();
  await page.waitForURL(`**${GLOSSARY}#R1`, { timeout: 10_000 });
  assert(
    await page.evaluate(() => document.querySelector(":target")?.id === "R1"),
    "following R1 lands on its glossary entry",
  );
  await page.screenshot({ path: `${ctx.shotsDir}/SS-401-glossary.png`, fullPage: true });

  assert(problems.length === 0, `\n  ${problems.join("\n  ")}`);
}
