import { join } from "node:path";

export const id = "SS-404";
export const title =
  "Responsive: every console view, the company page and the standalone pages at 768 and 390 px";

const WIDTHS = [
  { w: 768, h: 1024 },
  { w: 390, h: 844 },
];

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

const SECTIONS = [
  "plan",
  "users",
  "integrations",
  "models",
  "engine",
  "devices",
  "calls",
  "audit",
  "danger",
];

const PAGES = [
  { name: "setup", path: "/owner/setup.html" },
  { name: "logs", path: "/owner/logs.html", ready: "#logs-company-list .row" },
  { name: "local-models", path: "/owner/local-models.html", ready: "#local-models-list .row" },
  { name: "memory", path: "/owner/memory" },
  { name: "coach", path: "/owner/coach.html" },
];

const TOUR_KEY = "sotto.adminTourDone";

// Runs in the page. Returns the problems found among the visible controls, after scrolling each
// one into view the way a user would (page and nested scroll boxes).
function auditControls() {
  const problems = [];
  const vw = window.innerWidth;
  const sel = [
    "button",
    "a[href]",
    "select",
    "textarea",
    "input:not([type=hidden])",
    "summary",
    "[role=button]",
  ].join(",");
  const label = (el) =>
    `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}${
      el.className && typeof el.className === "string" ? `.${el.className.split(/\s+/)[0]}` : ""
    } "${(el.getAttribute("aria-label") || el.textContent || el.value || "")
      .trim()
      .replace(/\s+/g, " ")
      .slice(0, 40)}"`;
  const seen = new Set();
  for (const raw of document.querySelectorAll(sel)) {
    if (raw.closest("dialog:not([open])")) continue;
    if (raw.closest("[hidden]") || !raw.checkVisibility()) continue;
    const isBox = raw.matches("input[type=checkbox],input[type=radio]");
    // A checkbox is hit through its label; a search field through its pill (.ss-search).
    const el = (isBox ? raw.closest("label") : raw.closest("label.ss-search")) || raw;
    if (seen.has(el)) continue;
    seen.add(el);
    if (raw.matches("a[href]") && raw.closest("p,td,th,small,dd,.note,label")) continue; // inline text link
    const first = el.getBoundingClientRect();
    if (first.width < 2 || first.height < 2) continue; // visually-hidden helper
    el.scrollIntoView({ block: "center", inline: "center" });
    const r = el.getBoundingClientRect();
    const why = [];
    if (r.height < 24 || r.width < 24)
      why.push(`target ${Math.round(r.width)}x${Math.round(r.height)} < 24`);
    if (r.left < -1 || r.right > vw + 1)
      why.push(`outside viewport x ${Math.round(r.left)}..${Math.round(r.right)} of ${vw}`);
    const cx = Math.min(Math.max(r.left + r.width / 2, 0), vw - 1);
    const cy = Math.min(Math.max(r.top + r.height / 2, 0), window.innerHeight - 1);
    const hit = document.elementFromPoint(cx, cy);
    if (!hit || !(el === hit || el.contains(hit) || hit.contains(el)))
      why.push(`covered by ${hit ? label(hit) : "nothing"}`);
    if (why.length) problems.push(`${label(el)}: ${why.join("; ")}`);
  }
  window.scrollTo(0, 0);
  return problems;
}

export async function run({ ctx, page, assert }) {
  const failures = [];
  const rows = [];
  const record = async (name, w, shot, audit = true) => {
    const dims = await page.evaluate(() => ({
      doc: document.documentElement.scrollWidth,
      body: document.body.scrollWidth,
      vw: window.innerWidth,
    }));
    const issues = [];
    if (Math.max(dims.doc, dims.body) > dims.vw + 1) {
      const wide = await page.evaluate(() => {
        const out = [];
        for (const e of document.body.querySelectorAll("*")) {
          const r = e.getBoundingClientRect();
          if (r.width > 0 && r.right > window.innerWidth + 1 && e.checkVisibility()) {
            let scrolls = false;
            for (let a = e.parentElement; a && a !== document.body; a = a.parentElement) {
              const o = getComputedStyle(a).overflowX;
              if (o === "auto" || o === "scroll" || o === "hidden") scrolls = true;
            }
            if (!scrolls)
              out.push(
                `${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ""}.${String(e.className).split(" ")[0]} right=${Math.round(r.right)}`,
              );
          }
        }
        return out.slice(0, 6);
      });
      issues.push(
        `horizontal page scroll: content ${Math.max(dims.doc, dims.body)} px in ${dims.vw} px; widest: ${wide.join(", ")}`,
      );
    }
    if (audit) for (const p of await page.evaluate(auditControls)) issues.push(p);
    const file = `SS-404-${name}-${w}.png`;
    if (shot) await page.screenshot({ path: join(ctx.shotsDir, file), fullPage: true });
    rows.push(`${issues.length ? "FAIL" : "ok  "} ${name} @${w}`);
    for (const i of issues) failures.push(`${name} @${w}: ${i}`);
  };

  await page.addInitScript((k) => {
    try {
      localStorage.setItem(k, "1");
    } catch {
      /* storage unavailable */
    }
  }, TOUR_KEY);

  // The Phase 1 note: "Take the tour" must be reachable at 1280x900 without scrolling the sidebar.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${ctx.baseUrl}/owner`);
  await page.locator("#app").waitFor({ state: "visible", timeout: 10_000 });
  const tour = await page.evaluate(() => {
    const b = document.getElementById("tourBtn");
    const r = b.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { bottom: r.bottom, vh: window.innerHeight, ok: hit === b || b.contains(hit) };
  });
  if (!(tour.bottom <= tour.vh && tour.ok))
    failures.push(
      `tour button @1280x900: bottom ${Math.round(tour.bottom)} of ${tour.vh}, hit ${tour.ok}`,
    );

  for (const { w, h } of WIDTHS) {
    await page.setViewportSize({ width: w, height: h });

    // Console views.
    await page.goto(`${ctx.baseUrl}/owner`);
    await page.locator("#app").waitFor({ state: "visible", timeout: 10_000 });
    for (const view of VIEWS) {
      await page.evaluate(
        (v) => document.querySelector(`.tabs button[data-view="${v}"]`).click(),
        view,
      );
      await page.locator(`#v-${view}`).waitFor({ state: "visible", timeout: 10_000 });
      await page
        .locator(`#v-${view} > .skel`)
        .waitFor({ state: "detached", timeout: 10_000 })
        .catch(() => {});
      await page.waitForTimeout(250);
      await record(`view-${view}`, w, true);
    }
    // Every nav item and the sidebar footer links are reachable (audited with the page above:
    // they are controls too), plus the tour dialog.
    await page.evaluate(() => document.getElementById("tourBtn").click());
    await page.locator("#tourDialog[open]").waitFor({ state: "visible", timeout: 5000 });
    const dlg = await page.evaluate(() => {
      const r = document.getElementById("tourDialog").getBoundingClientRect();
      const bad = [];
      for (const b of document.querySelectorAll("#tourDialog button")) {
        const br = b.getBoundingClientRect();
        if (br.left < 0 || br.right > window.innerWidth || br.bottom > window.innerHeight)
          bad.push(
            `${b.id}: ${Math.round(br.left)}..${Math.round(br.right)} x, bottom ${Math.round(br.bottom)}`,
          );
      }
      return { left: r.left, right: r.right, bad };
    });
    if (dlg.left < 0 || dlg.right > w + 1) failures.push(`tour dialog @${w}: outside viewport`);
    for (const b of dlg.bad) failures.push(`tour dialog @${w}: ${b}`);
    await page.screenshot({ path: join(ctx.shotsDir, `SS-404-tour-dialog-${w}.png`) });
    await page.evaluate(() => document.getElementById("tourClose").click());

    // Company page and each of its sections.
    await page.goto(`${ctx.baseUrl}/owner/company.html?id=${ctx.testCompanyId}`);
    await page.locator("#page").waitFor({ state: "visible", timeout: 10_000 });
    await page.waitForTimeout(500);
    await record("company-home", w, true);
    // All nine sections sit on this one page (the controls were audited above); here each anchor
    // is followed and the page width checked.
    for (const s of SECTIONS) {
      await page.evaluate((x) => {
        location.hash = `sec-${x}`;
      }, s);
      await page.waitForTimeout(300);
      await record(`company-${s}`, w, false, false);
    }

    // Standalone pages.
    for (const p of PAGES) {
      await page.goto(`${ctx.baseUrl}${p.path}`);
      await page.locator("main").first().waitFor({ state: "visible", timeout: 10_000 });
      if (p.ready)
        await page.locator(p.ready).first().waitFor({ state: "visible", timeout: 10_000 });
      await page
        .locator(".skel")
        .first()
        .waitFor({ state: "detached", timeout: 10_000 })
        .catch(() => {});
      await page.waitForTimeout(300);
      await record(`page-${p.name}`, w, true);
    }
  }

  // Column header strip aligned with its rows (Call logs, Local models), at both widths.
  for (const p of [PAGES[1], PAGES[2]]) {
    for (const { w, h } of WIDTHS) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(`${ctx.baseUrl}${p.path}`);
      await page.locator(p.ready).first().waitFor({ state: "visible", timeout: 10_000 });
      const info = await page.evaluate((readySel) => {
        const row = document.querySelector(readySel);
        const head = row.parentElement.querySelector(".col-head");
        if (!head || head.checkVisibility() === false) return { hidden: true };
        const heads = [...head.querySelectorAll("strong")].map(
          (s) => s.getBoundingClientRect().left,
        );
        const cells = [...row.children].map((c) => c.getBoundingClientRect().left);
        return { heads, cells };
      }, p.ready);
      if (info.hidden) continue; // narrow layout drops the strip; each cell then carries its own label
      const ok =
        info.heads.length === info.cells.length &&
        info.heads.every((x, i) => Math.abs(x - info.cells[i]) <= 4);
      if (!ok)
        failures.push(
          `${p.name} @${w}: column header strip not aligned with rows (heads ${info.heads.map(Math.round)} vs cells ${info.cells.map(Math.round)})`,
        );
    }
  }

  for (const r of rows) console.log(`     ${r}`);
  assert(
    failures.length === 0,
    `${failures.length} responsive problem(s):\n${failures.map((f) => `  - ${f}`).join("\n")}`,
  );
}
