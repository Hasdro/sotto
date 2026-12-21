#!/usr/bin/env node
// D-158 evidence: the call-start vertical picker and the Verticals screen, signed in against a
// LOCAL management server, in light/dark, English/Arabic (RTL), 1280/390 px, with axe
// (serious/critical) on every state.
//   EXPO_PUBLIC_SOTTO_SERVER=http://127.0.0.1:8789 pnpm --filter @sotto/app export:web
//   (cd apps/agent-worker && SOTTO_DATA_DIR=<tmp> uv run python -m sotto_worker.cloud serve \
//      --port 8789 --static ../app/dist)
//   sign up a test company "AGN IT Services", then `python -m sotto_worker.cloud add-verticals --company "AGN IT Services"`
//   node scripts/verticals-shots.mjs http://127.0.0.1:8789 <admin email> <password file> [outDir]
// Never point it at production: it signs in with a test admin of a local company.
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const [base, email, pwFile, outArg] = process.argv.slice(2);
if (!base || !email || !pwFile || !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base)) {
  console.error("usage: node scripts/verticals-shots.mjs http://127.0.0.1:<port> <email> <pwFile>");
  process.exit(2);
}
const out = resolve(outArg ?? join(root, "docs/evidence/phase9/verticals"));
mkdirSync(out, { recursive: true });
const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const browser = await chromium.launch();
const prefs = JSON.stringify({
  tutorialDone: true,
  adminTourDone: true,
  miniWindowOptInV2: true,
  playbookHelpSeen: true,
});

const login = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await login.addInitScript((p) => localStorage.setItem("sotto.prefs", p), prefs);
const lp = await login.newPage();
await lp.goto(`${base}/call`, { waitUntil: "networkidle" });
if (!(await lp.getByTestId("acct-email").count())) await lp.getByTestId("acct-switch").click();
await lp.getByTestId("acct-email").fill(email);
await lp.getByTestId("acct-password").fill(readFileSync(pwFile, "utf8").trim());
await lp.getByTestId("acct-submit").click();
await lp.waitForLoadState("networkidle");
await lp.waitForTimeout(1500);
const state = await login.storageState();
await login.close();

/** The admin's first-run consent step (D-063) covers the page until it is put off. */
async function dismissConsent(page) {
  const later = page.getByTestId("consent-later");
  if (await later.count()) {
    await later.click();
    await page.waitForTimeout(300);
  }
}

let bad = 0;
async function check(page, name) {
  await page.screenshot({ path: join(out, `${name}.jpg`), type: "jpeg", quality: 72 });
  await page.evaluate(axe);
  const res = await page.evaluate(() =>
    globalThis.axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] }),
  );
  const sev = res.violations.filter((v) => ["serious", "critical"].includes(v.impact));
  console.log(`${sev.length ? "FAIL" : "ok  "} ${name}`);
  for (const v of sev)
    console.log(
      `     ${v.impact}: ${v.id} — ${v.nodes
        .map((n) => n.target.join(" "))
        .slice(0, 3)
        .join(" | ")}`,
    );
  bad += sev.length;
}

for (const scheme of ["light", "dark"])
  for (const locale of ["en", "ar"])
    for (const width of [1280, 390]) {
      const ctx = await browser.newContext({
        colorScheme: scheme,
        viewport: { width, height: width > 500 ? 900 : 844 },
        storageState: state,
        reducedMotion: "reduce",
      });
      await ctx.addInitScript(
        ([l, p]) => {
          localStorage.setItem("sotto.locale", l);
          localStorage.setItem("sotto.prefs", p);
        },
        [locale, prefs],
      );
      const page = await ctx.newPage();
      const tag = `${width}-${scheme}-${locale === "ar" ? "rtl" : "ltr"}`;
      await page.goto(`${base}/call`, { waitUntil: "networkidle" });
      await page.waitForTimeout(800);
      await dismissConsent(page);
      await page.getByTestId("vertical-picker-trigger").click();
      await page.waitForTimeout(400);
      await check(page, `picker-${tag}`);
      await page.goto(`${base}/verticals`, { waitUntil: "networkidle" });
      await page.waitForTimeout(800);
      await dismissConsent(page);
      await check(page, `admin-list-${tag}`);
      await page.locator('[data-testid^="vertical-edit-"]').first().click();
      await page.waitForTimeout(400);
      await check(page, `admin-edit-${tag}`);
      await ctx.close();
    }
await browser.close();
console.log(bad ? `\n${bad} problem(s)` : "\nall clean: axe 0 serious/critical");
process.exit(bad ? 1 : 0);
