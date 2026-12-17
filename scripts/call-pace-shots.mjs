#!/usr/bin/env node
// D-159 evidence: the in-call pace bar and the Regenerate button, light/dark × EN/AR (RTL) ×
// 390/1280 px, cut from /gallery's call-pace block (the web build has no live call).
// Usage: node scripts/call-pace-shots.mjs [out-dir]. Needs `pnpm --filter @sotto/app export:web`
// and a Playwright Chromium.
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const dist = resolve(join(root, "apps", "app", "dist"));
const out = resolve(process.argv[2] ?? join(root, "docs", "evidence", "phase9", "call-pace"));
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".ttf": "font/ttf",
  ".png": "image/png",
  ".json": "application/json",
};

const server = createServer((req, res) => {
  const path = normalize(decodeURIComponent((req.url ?? "/").split("?")[0]));
  let file = join(dist, path);
  if (!file.startsWith(dist)) return res.writeHead(404).end();
  try {
    if (statSync(file).isDirectory()) file = join(file, "index.html");
    statSync(file);
  } catch {
    if (extname(path)) return res.writeHead(404).end();
    file = join(dist, "index.html");
  }
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
  res.end(readFileSync(file));
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const base = `http://127.0.0.1:${server.address().port}`;
mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
try {
  for (const width of [390, 1280]) {
    for (const scheme of ["light", "dark"]) {
      for (const locale of ["en", "ar"]) {
        const context = await browser.newContext({
          colorScheme: scheme,
          viewport: { width, height: 900 },
          deviceScaleFactor: 2,
        });
        await context.addInitScript(
          ([l, s]) => {
            localStorage.setItem("sotto.locale", l);
            localStorage.setItem(
              "sotto.prefs",
              JSON.stringify({ theme: s, miniWindowOptInV2: true }),
            );
          },
          [locale, scheme],
        );
        const page = await context.newPage();
        await page.goto(`${base}/gallery`, { waitUntil: "networkidle" });
        await page.waitForTimeout(800);
        const block = page.getByTestId(`gallery-call-pace-${scheme}-${locale}`);
        await block.scrollIntoViewIfNeeded();
        const name = `pace-regenerate-${scheme}-${locale}-${width}.png`;
        await block.screenshot({ path: join(out, name) });
        console.log(name);
        await context.close();
      }
    }
  }
} finally {
  await browser.close();
  server.close();
}
