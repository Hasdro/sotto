#!/usr/bin/env node
/**
 * Local verifier harness for the owner console (ADM track, SS-002).
 *
 * Starts the management server on a scratch database, creates the platform owner and the
 * company "Test — do not use" (trial, 1 seat, 1 minute), then runs the browser checks in
 * scripts/owner-console-checks/*.mjs. Nothing here touches production or any real company.
 *
 *   node scripts/verify-owner-console.mjs --no-browser   print the context as JSON, exit
 *   node scripts/verify-owner-console.mjs                run every check in chromium
 *   node scripts/verify-owner-console.mjs --only SS-002,SS-103
 *   node scripts/verify-owner-console.mjs --keep         keep the temp dir and server up
 *
 * A check module exports `id`, `title` and `async run({ ctx, page, assert })`.
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WORKER = join(ROOT, "apps", "agent-worker");
const CHECKS_DIR = join(ROOT, "scripts", "owner-console-checks");
const COOKIE = "sotto_owner";
const OWNER_EMAIL = "owner@console.test";
const COMPANY_NAME = "Test — do not use";

const args = process.argv.slice(2);
const NO_BROWSER = args.includes("--no-browser");
const KEEP = args.includes("--keep");
const onlyArg = args.find((a) => a === "--only" || a.startsWith("--only="));
const ONLY = onlyArg
  ? (onlyArg.includes("=") ? onlyArg.split("=")[1] : (args[args.indexOf(onlyArg) + 1] ?? ""))
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  : null;

let server = null;
let tmp = null;

function stopServer() {
  if (!server || server.exitCode !== null) return;
  try {
    process.kill(-server.pid, "SIGTERM");
  } catch {
    server.kill("SIGTERM");
  }
}

function cleanup() {
  if (KEEP) return;
  stopServer();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
}

process.on("exit", cleanup);
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => process.exit(130));
}

function workerEnv(dataDir) {
  const env = { ...process.env, SOTTO_DATA_DIR: dataDir };
  // Never inherit a real deployment's settings into a scratch run.
  for (const k of ["SOTTO_SECRET_KEY", "SOTTO_PUBLIC_ORIGIN", "SOTTO_OWNER_ORIGIN"]) delete env[k];
  return env;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function waitHealthy(base, ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (server.exitCode !== null) throw new Error(`server exited early (code ${server.exitCode})`);
    try {
      if ((await fetch(`${base}/healthz`)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("server did not become healthy in time");
}

async function call(base, cookie, method, path, body) {
  const headers = { "content-type": "application/json" };
  if (cookie) headers.cookie = cookie;
  const res = await fetch(`${base}${path}`, {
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
  return { res, data, text };
}

async function startHarness() {
  tmp = mkdtempSync(join(tmpdir(), "owner-console-"));
  const dataDir = join(tmp, "data");
  mkdirSync(dataDir);
  const shotsDir = join(tmp, "shots");
  mkdirSync(shotsDir);
  const env = workerEnv(dataDir);

  const pwFile = join(tmp, "owner.pw");
  const made = spawnSync(
    "uv",
    [
      "run",
      "--frozen",
      "python",
      "-m",
      "sotto_worker.cloud",
      "create-owner",
      "--email",
      OWNER_EMAIL,
      "--name",
      "Owner",
      "--password-file",
      pwFile,
    ],
    { cwd: WORKER, env, encoding: "utf8" },
  );
  if (made.status !== 0) throw new Error(`create-owner failed: ${made.stderr || made.stdout}`);
  const temp = /^password: (.+)$/m.exec(readFileSync(pwFile, "utf8"))?.[1];
  if (!temp) throw new Error("create-owner wrote no password");

  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  server = spawn(
    "uv",
    ["run", "--frozen", "python", "-m", "sotto_worker.cloud", "serve", "--port", String(port)],
    { cwd: WORKER, env, detached: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  let serverLog = "";
  for (const stream of [server.stdout, server.stderr]) {
    stream.on("data", (d) => {
      serverLog = (serverLog + d).slice(-4000);
    });
  }
  try {
    await waitHealthy(baseUrl);
  } catch (e) {
    throw new Error(`${e.message}\n${serverLog}`);
  }

  let ownerPassword = temp;
  const login = (pw) =>
    call(baseUrl, null, "POST", "/api/owner/login", { email: OWNER_EMAIL, password: pw });
  const first = await login(temp);
  if (!first.res.ok) throw new Error(`owner login failed: ${first.res.status} ${first.text}`);
  const grab = (r) => {
    const raw = r.headers.getSetCookie().find((c) => c.startsWith(`${COOKIE}=`));
    if (!raw) throw new Error("login set no owner cookie");
    return raw.split(";")[0];
  };
  let cookieHeader = grab(first.res);

  const me = await call(baseUrl, cookieHeader, "GET", "/api/owner/me");
  if (!me.res.ok) throw new Error(`/api/owner/me failed: ${me.res.status} ${me.text}`);
  if (me.data?.must_change) {
    ownerPassword = `${randomBytes(12).toString("base64url")}-Aa1`;
    const changed = await call(baseUrl, cookieHeader, "POST", "/api/owner/password", {
      current: temp,
      new: ownerPassword,
    });
    if (!changed.res.ok)
      throw new Error(`password change failed: ${changed.res.status} ${changed.text}`);
    // The change keeps this session, but sign in again so the cookie is the settled one.
    const again = await login(ownerPassword);
    if (!again.res.ok) throw new Error(`re-login failed: ${again.res.status} ${again.text}`);
    cookieHeader = grab(again.res);
  }

  const created = await call(baseUrl, cookieHeader, "POST", "/api/owner/companies", {
    name: COMPANY_NAME,
    admin_name: "Test Admin",
    admin_email: "admin@test-company.test",
    plan: "trial",
  });
  if (created.res.status !== 201)
    throw new Error(`company create failed: ${created.res.status} ${created.text}`);
  const testCompanyId = created.data.id;
  // 1 is the smallest value the API accepts for both (store.owner_update_company: 1 to hi).
  const shrunk = await call(
    baseUrl,
    cookieHeader,
    "PATCH",
    `/api/owner/companies/${testCompanyId}`,
    {
      seats: 1,
      minutes_month: 1,
    },
  );
  if (!shrunk.res.ok) throw new Error(`company limits failed: ${shrunk.res.status} ${shrunk.text}`);

  return { baseUrl, ownerEmail: OWNER_EMAIL, ownerPassword, cookieHeader, testCompanyId, shotsDir };
}

function assert(cond, message) {
  if (!cond) throw new Error(`assertion failed: ${message}`);
}

async function loadChecks() {
  const files = readdirSync(CHECKS_DIR)
    .filter((f) => f.endsWith(".mjs"))
    .sort();
  const checks = [];
  for (const f of files) {
    const mod = await import(pathToFileURL(join(CHECKS_DIR, f)).href);
    if (typeof mod.id !== "string" || typeof mod.run !== "function") {
      throw new Error(`${f} must export id and run`);
    }
    if (!ONLY || ONLY.includes(mod.id)) checks.push(mod);
  }
  return checks;
}

async function runBrowser(ctx) {
  const checks = await loadChecks();
  if (!checks.length) throw new Error("no checks selected");
  const { chromium } = await import("playwright");
  const browser = await chromium.launch();
  let failed = 0;
  try {
    for (const check of checks) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const url = new URL(ctx.baseUrl);
      await context.addCookies([
        {
          name: COOKIE,
          value: ctx.cookieHeader.slice(COOKIE.length + 1),
          domain: url.hostname,
          path: "/",
        },
      ]);
      const page = await context.newPage();
      try {
        await check.run({ ctx, page, assert });
        console.log(`PASS ${check.id} ${check.title}`);
      } catch (e) {
        failed += 1;
        console.log(
          `FAIL ${check.id} ${check.title}\n     ${String(e.message).split("\n").join("\n     ")}`,
        );
      }
      const shot = join(ctx.shotsDir, `${check.id}.png`);
      await page.screenshot({ path: shot, fullPage: true }).catch(() => {});
      if (existsSync(shot)) console.log(`     screenshot: ${shot}`);
      await context.close();
    }
  } finally {
    await browser.close();
  }
  return failed;
}

async function main() {
  const ctx = await startHarness();
  if (NO_BROWSER) {
    const { ownerPassword: _pw, cookieHeader: _cookie, ...safe } = ctx;
    console.log(JSON.stringify(safe, null, 2));
    return 0;
  }
  const failed = await runBrowser(ctx);
  console.log(failed ? `${failed} check(s) failed` : "all checks passed");
  if (KEEP) {
    console.log(
      `kept: ${tmp}\nserver: ${ctx.baseUrl} (pid ${server.pid}); owner ${ctx.ownerEmail}`,
    );
  }
  return failed ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e.message);
    process.exit(1);
  },
);
