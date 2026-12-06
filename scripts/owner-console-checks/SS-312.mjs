import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const id = "SS-312";
export const title =
  "Call logs and Local models: shared override component, autosave statement, column headers, no D-095";

const OWNER_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "apps",
  "agent-worker",
  "sotto_worker",
  "cloud",
  "owner",
);

const PAGES = [
  {
    name: "logs",
    path: "/owner/logs.html",
    ready: "#logs-company-list .row",
    root: "#logs-company-list",
    prefix: "logsUser",
    headers: ["Company", "Enabled"],
    description: /Call logs - redacted call diagnostics/,
  },
  {
    name: "local-models",
    path: "/owner/local-models.html",
    ready: "#local-models-list .row",
    root: "#local-models-list",
    prefix: "lmUser",
    headers: ["Company", "Text", "Voice", "Allow cloud backup"],
    description: /Text - local LLM endpoint/,
  },
];

export async function run({ ctx, page, assert }) {
  for (const p of PAGES) {
    const src = readFileSync(join(OWNER_DIR, `${p.name}.js`), "utf8");
    const html = readFileSync(join(OWNER_DIR, `${p.name}.html`), "utf8");
    assert(
      src.includes("UserOverride.create("),
      `${p.name}.js: uses the shared override component`,
    );
    assert(!/user_id|Forced ON/.test(src), `${p.name}.js: no local override implementation`);
    assert(!/D-095/.test(html + src), `${p.name}: no "D-095" left`);
    // Verified on the code: the policy checkboxes POST on change, so the page says so.
    assert(/onchange/.test(src), `${p.name}.js: policy checkboxes save on change`);
    assert(!/savebar|Save bar/i.test(src), `${p.name}.js: no save bar (autosave page)`);

    await page.goto(`${ctx.baseUrl}${p.path}`);
    await page.locator(p.ready).first().waitFor({ state: "visible", timeout: 10_000 });
    const body = await page.locator("main").innerText();
    assert(!/D-095/.test(body), `${p.name}: "D-095" not shown`);
    assert(/Changes save automatically/.test(body), `${p.name}: says "Changes save automatically"`);
    assert(
      (await page.locator(`#${p.prefix}Company`).getAttribute("role")) === "combobox",
      `${p.name}: shared override component is mounted`,
    );
    const heads = (await page.locator(`${p.root} [role="columnheader"]`).allInnerTexts()).map((t) =>
      t.trim(),
    );
    for (const hd of p.headers)
      assert(heads.includes(hd), `${p.name}: column header "${hd}"; got ${heads.join(" | ")}`);
    assert(p.description.test(body), `${p.name}: one-line column description present`);
    if (p.name === "local-models")
      assert(/Voice - local STT\/voice endpoint/.test(body), "local-models: voice description");
  }
}
