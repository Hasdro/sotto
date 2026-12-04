#!/usr/bin/env node
/**
 * Verifier for the client UX round 2 (docs/prompts/client-ux-round2.md).
 *
 * Every item in docs/ux/UX-ROUND2-TRACKER.md has checks here. A check reads source files
 * only (no build, no network). Each item also names the test files that prove it; with
 * --run-tests those tests are run too.
 *
 *   node scripts/verify-ux-round2.mjs              static checks + test files exist
 *   node scripts/verify-ux-round2.mjs --run-tests  also run every named test file
 *   node scripts/verify-ux-round2.mjs --only UX2-04,UX2-05
 *
 * Exit 0 only when every selected item passes AND the tracker agrees (an item the tracker
 * marks Done must pass; an item that passes must not be marked Open). Never edit a check to
 * make it pass: change the code, or record a decision and update the check in the same commit.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "apps/app";
const args = process.argv.slice(2);
const RUN_TESTS = args.includes("--run-tests");
const onlyArg = args.find((a) => a.startsWith("--only"));
const ONLY = onlyArg
  ? (onlyArg.includes("=") ? onlyArg.split("=")[1] : (args[args.indexOf(onlyArg) + 1] ?? ""))
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  : null;

// ---------- helpers ----------
const cache = new Map();
function read(p) {
  if (!cache.has(p)) {
    const abs = join(ROOT, p);
    cache.set(p, existsSync(abs) ? readFileSync(abs, "utf8") : null);
  }
  return cache.get(p);
}
const exists = (p) => [`${p} exists`, () => read(p) !== null];
const has = (p, re, why) => [
  why ?? `${p} matches ${re}`,
  () => {
    const s = read(p);
    if (s === null) return `${p} is missing`;
    return re.test(s) || `no match for ${re}`;
  },
];
const lacks = (p, re, why) => [
  why ?? `${p} does not match ${re}`,
  () => {
    const s = read(p);
    if (s === null) return `${p} is missing`;
    const m = s.match(re);
    return !m || `still found "${m[0].slice(0, 60)}"`;
  },
];
/** `a` appears before `b` in the file (both must exist). */
const before = (p, a, b, why) => [
  why,
  () => {
    const s = read(p);
    if (s === null) return `${p} is missing`;
    const ia = s.search(a);
    const ib = s.search(b);
    if (ia < 0) return `no match for ${a}`;
    if (ib < 0) return `no match for ${b}`;
    return ia < ib || `${a} comes after ${b}`;
  },
];
/** A test file exists and contains a test whose name matches `name`. */
const testNamed = (p, name) => [
  `test "${name}" in ${p}`,
  () => {
    const s = read(p);
    if (s === null) return `${p} is missing`;
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return (
      new RegExp(`\\b(it|test)(\\.each\\([^)]*\\))?\\(\\s*["'\`]${esc}`).test(s) ||
      "test name not found"
    );
  },
];
function navItems() {
  const s = read(`${APP}/components/AppShell.tsx`) ?? "";
  const block = s.match(/export const NAV[^=]*=\s*\[([\s\S]*?)\];/);
  if (!block) return null;
  return [...block[1].matchAll(/href:\s*"([^"]+)"/g)].map((m) => m[1]);
}
function countPngs(dir) {
  const abs = join(ROOT, dir);
  if (!existsSync(abs)) return 0;
  return readdirSync(abs).filter((f) => f.endsWith(".png")).length;
}

// ---------- the items ----------
/** @type {{id:string,title:string,checks:[string,()=>true|string|false][],tests:string[]}[]} */
const ITEMS = [
  {
    id: "UX2-01",
    title: "Mini window is off by default and opt-in from Settings",
    checks: [
      has(`${APP}/lib/prefs.ts`, /miniWindow:\s*false/, "default pref miniWindow is false"),
      has(
        `${APP}/lib/prefs.ts`,
        /miniWindowOptInV2|prefsVersion/,
        "one-time migration turns the old default (true) off",
      ),
      before(
        `${APP}/app/settings.tsx`,
        /testID="settings-mini"/,
        /testID="settings-advanced-toggle"/,
        "the mini-window switch sits above Advanced (not hidden inside it)",
      ),
      has(
        `${APP}/app/call.tsx`,
        /miniWindow/,
        "call header shows the Mini window button only when the pref is on",
      ),
      has("apps/desktop/main.cjs", /miniEnabled/, "tray item and ⌃⌥M shortcut respect the pref"),
    ],
    tests: [`${APP}/__tests__/mini-window-optin.test.tsx`],
  },
  {
    id: "UX2-02",
    title: "Mini window shows the live card (not the full app)",
    checks: [
      exists(`${APP}/lib/routes.ts`),
      has(`${APP}/lib/routes.ts`, /export function isBareRoute/, "isBareRoute helper exported"),
      has(
        `${APP}/app/_layout.tsx`,
        /isBareRoute\(/,
        "layout uses isBareRoute (also guards crash recovery)",
      ),
      has(
        "apps/desktop/crash-safety.cjs",
        /isMainSender/,
        "call:take-recovery answers only the main window",
      ),
      testNamed("apps/desktop/test/crash-safety.test.cjs", "take-recovery refuses the mini window"),
      testNamed(`${APP}/__tests__/mini-window.test.tsx`, "mini route never navigates to /call"),
      testNamed(`${APP}/__tests__/mini-window.test.tsx`, "shows the newest card"),
    ],
    tests: [`${APP}/__tests__/mini-window.test.tsx`, "apps/desktop/test/crash-safety.test.cjs"],
  },
  {
    id: "UX2-03",
    title: "Context button and Context panel are on the same (start) side",
    checks: [
      before(
        `${APP}/app/call.tsx`,
        /testID="call-rail"/,
        /contentContainerStyle=\{styles\.mainWide\}/,
        "wide layout renders the panel before the main column (start side)",
      ),
      testNamed(
        `${APP}/__tests__/call-rail-side.test.tsx`,
        "panel opens on the same side as its toggle",
      ),
    ],
    tests: [`${APP}/__tests__/call-rail-side.test.tsx`],
  },
  {
    id: "UX2-04",
    title: "Context panel is a chat that asks for call context first",
    checks: [
      exists(`${APP}/features/call/components/ContextChat.tsx`),
      has(`${APP}/features/call/components/ContextChat.tsx`, /testID="context-chat"/),
      has(`${APP}/app/call.tsx`, /<ContextChat\b/, "call screen renders ContextChat in the panel"),
      lacks(`${APP}/app/call.tsx`, /<CrmRail\b/, "the old CRM rail is not in the Context panel"),
      has(
        `${APP}/lib/i18n.ts`,
        /"context\.chat\.greeting":[\s\S]*"context\.chat\.greeting":/,
        "greeting string in EN and AR",
      ),
      testNamed(
        `${APP}/__tests__/context-chat.test.tsx`,
        "first message asks for the call context",
      ),
      testNamed(
        `${APP}/__tests__/context-chat.test.tsx`,
        "useful input updates the live call context",
      ),
      testNamed(
        `${APP}/__tests__/context-chat.test.tsx`,
        "low-value input is not added and gets a follow-up question",
      ),
    ],
    tests: [`${APP}/__tests__/context-chat.test.tsx`],
  },
  {
    id: "UX2-05",
    title: "Context input is evaluated before it is used (prompt + router stage, fallback)",
    checks: [
      exists("seed/prompts/context_intake.md"),
      has("seed/prompts/context_intake.md", /stage:\s*context_intake/),
      has("seed/models/default.yaml", /context_intake/, "router has a context_intake stage"),
      exists("packages/engine/src/context_intake.ts"),
      has("packages/engine/src/context_intake.ts", /export (async )?function evaluateContextInput/),
      lacks(
        "packages/engine/src/context_intake.ts",
        /(gpt-|claude-|llama|gemini-|groq\/)/i,
        "no model names in code (R6)",
      ),
      testNamed(
        "packages/engine/src/context_intake.test.ts",
        "falls back to the heuristic when the model fails",
      ),
      testNamed("packages/engine/src/context_intake.test.ts", "never blocks the live card path"),
    ],
    tests: ["packages/engine/src/context_intake.test.ts"],
  },
  {
    id: "UX2-06",
    title: "History has filters and shows 10 calls per page",
    checks: [
      exists(`${APP}/features/history/filters.ts`),
      has(`${APP}/features/history/filters.ts`, /export const PAGE_SIZE\s*=\s*10\b/),
      has(`${APP}/app/history/index.tsx`, /testID="history-filters"/),
      has(`${APP}/app/history/index.tsx`, /testID="history-pager"/),
      testNamed(`${APP}/__tests__/history-filters.test.tsx`, "shows 10 calls per page"),
      testNamed(`${APP}/__tests__/history-filters.test.tsx`, "changing a filter returns to page 1"),
    ],
    tests: [`${APP}/__tests__/history-filters.test.tsx`],
  },
  {
    id: "UX2-07",
    title: "Sidebar has at most 6 items; Settings and Account live in the profile menu",
    checks: [
      [
        "NAV has at most 6 items",
        () => {
          const n = navItems();
          return n === null
            ? "NAV not found"
            : n.length <= 6 || `NAV has ${n.length}: ${n.join(", ")}`;
        },
      ],
      [
        "NAV drops /coaching /intelligence /inbox /settings /account",
        () => {
          const n = navItems() ?? [];
          const bad = n.filter((h) =>
            ["/coaching", "/intelligence", "/inbox", "/settings", "/account"].includes(h),
          );
          return bad.length === 0 || `still in NAV: ${bad.join(", ")}`;
        },
      ],
      has(`${APP}/components/ProfilePopup.tsx`, /"\/settings"/, "profile menu opens Settings"),
      has(`${APP}/app/coaching.tsx`, /Redirect/, "old /coaching route redirects"),
      has(`${APP}/app/intelligence.tsx`, /Redirect/, "old /intelligence route redirects"),
      has(`${APP}/app/inbox.tsx`, /Redirect/, "old /inbox route redirects"),
      testNamed(`${APP}/__tests__/nav-ia.test.tsx`, "agent sees Home, Call, History, Playbook"),
    ],
    tests: [`${APP}/__tests__/nav-ia.test.tsx`],
  },
  {
    id: "UX2-08",
    title: "Insights = Reports + Coaching + Company Intelligence as tabs",
    checks: [
      has(`${APP}/app/reports.tsx`, /insights-tab-overview/),
      has(`${APP}/app/reports.tsx`, /insights-tab-coaching/),
      has(`${APP}/app/reports.tsx`, /insights-tab-patterns/),
      has(`${APP}/lib/i18n.ts`, /"nav\.insights"/),
    ],
    tests: [`${APP}/__tests__/nav-ia.test.tsx`],
  },
  {
    id: "UX2-09",
    title: "Playbook holds Answers and Open questions (old Inbox) as tabs, badge on Playbook",
    checks: [
      has(`${APP}/app/playbook.tsx`, /playbook-tab-answers/),
      has(`${APP}/app/playbook.tsx`, /playbook-tab-questions/),
      has(
        `${APP}/components/AppShell.tsx`,
        /href === "\/playbook" && openCount/,
        "open-question count shows on Playbook",
      ),
    ],
    tests: [`${APP}/__tests__/nav-ia.test.tsx`],
  },
  {
    id: "UX2-10",
    title: "Home is quiet",
    checks: [
      lacks(
        `${APP}/features/home/HomeScreen.tsx`,
        /home-company|home-playbook|home-my-questions|home-last-tip/,
        "no Company, Playbook, My questions or Tip panels",
      ),
      lacks(
        `${APP}/features/home/HomeScreen.tsx`,
        /home-stat-/,
        "no stat tiles on Home (they live in Insights)",
      ),
      has(`${APP}/features/home/HomeScreen.tsx`, /home-start/),
      has(`${APP}/features/home/HomeScreen.tsx`, /home-recent/),
      lacks(
        `${APP}/features/coach/ReviewQueueCard.tsx`,
        /\{item\.call_id\}/,
        "review items never show a raw call id",
      ),
      testNamed(`${APP}/__tests__/home-quiet.test.tsx`, "home shows at most four blocks"),
      testNamed(`${APP}/__tests__/home-quiet.test.tsx`, "recent calls shows at most 5"),
    ],
    tests: [`${APP}/__tests__/home-quiet.test.tsx`],
  },
  {
    id: "UX2-11",
    title: "Admin tour does not reopen on every admin tab",
    checks: [
      testNamed(
        `${APP}/__tests__/admin-tour.test.tsx`,
        "closing the tour keeps it closed across admin tabs",
      ),
    ],
    tests: [`${APP}/__tests__/admin-tour.test.tsx`],
  },
  {
    id: "UX2-12",
    title: "Settings is personal only; company AI knowledge moves to Admin › AI",
    checks: [
      lacks(
        `${APP}/app/settings.tsx`,
        /settings\.knowledge/,
        "no company Sales DNA in personal Settings",
      ),
      [
        "an Admin page renders <Knowledge />",
        () => {
          const dir = join(ROOT, APP, "app/admin");
          const hit = readdirSync(dir).some((f) =>
            /<Knowledge\b/.test(read(`${APP}/app/admin/${f}`) ?? ""),
          );
          return hit || "no admin page renders the company knowledge";
        },
      ],
      testNamed(
        `${APP}/__tests__/settings-personal.test.tsx`,
        "settings shows a loading state instead of a blank page",
      ),
    ],
    tests: [`${APP}/__tests__/settings-personal.test.tsx`],
  },
  {
    id: "UX2-13",
    title: "Shared components exist before screens use them",
    checks: [
      ...["Popover", "Tabs", "Pagination", "FilterBar", "ChatThread"].map((c) =>
        has("packages/ui/src/index.ts", new RegExp(`\\b${c}\\b`), `@sotto/ui exports ${c}`),
      ),
      has(
        "packages/ui/src/components/Dropdown.tsx",
        /Popover/,
        "Dropdown uses an anchored Popover on wide windows",
      ),
      testNamed(
        "packages/ui/src/components/Dropdown.test.tsx",
        "opens a popover with search and arrow keys on a wide window",
      ),
    ],
    tests: ["packages/ui/src/components/Dropdown.test.tsx"],
  },
  {
    id: "UX2-14",
    title: "Call start screen: one primary action, all copy in i18n",
    checks: [
      lacks(
        `${APP}/features/call/components/ListenStart.tsx`,
        /\bar\s*\?\s*"/,
        "no inline Arabic/English ternaries",
      ),
      testNamed(`${APP}/__tests__/listen-start.test.tsx`, "shows one primary start button"),
    ],
    tests: [`${APP}/__tests__/listen-start.test.tsx`],
  },
  {
    id: "UX2-15",
    title: "Transcript does not show the customer's words twice (speaker echo)",
    checks: [
      testNamed(
        "packages/engine/src/echo_gate.test.ts",
        "drops an agent line that echoes the customer",
      ),
    ],
    tests: ["packages/engine/src/echo_gate.test.ts"],
  },
  {
    id: "UX2-16",
    title: "History rows: real titles, no badge noise",
    checks: [
      testNamed(
        `${APP}/__tests__/history-filters.test.tsx`,
        "row title uses the contact or company when known",
      ),
      testNamed(`${APP}/__tests__/history-filters.test.tsx`, "only practice calls carry a badge"),
    ],
    tests: [`${APP}/__tests__/history-filters.test.tsx`],
  },
  {
    id: "UX2-17",
    title: "Evidence: gates, replay and screenshots recorded",
    checks: [
      exists("docs/ux/evidence/round2/GATES.md"),
      has(
        "docs/ux/evidence/round2/GATES.md",
        /replay[^\n]*p95[^\n]*\d+\s*ms/i,
        "replay p95 recorded",
      ),
      has("docs/ux/evidence/round2/GATES.md", /a11y[^\n]*0 serious/i, "a11y 0 serious recorded"),
      has(
        "docs/ux/evidence/round2/GATES.md",
        /launch\.mac\.mjs[^\n]*PASS/i,
        "macOS launch test recorded",
      ),
      [
        "at least 16 screenshots in docs/design/screens/ux-round2",
        () => {
          const n = countPngs("docs/design/screens/ux-round2");
          return n >= 16 || `only ${n} PNGs`;
        },
      ],
    ],
    tests: [],
  },
];

// ---------- tracker agreement ----------
function trackerStatus() {
  const s = read("docs/ux/UX-ROUND2-TRACKER.md");
  if (s === null) return null;
  const map = new Map();
  for (const m of s.matchAll(/^\|\s*(UX2-\d+)\s*\|[^|]*\|[^|]*\|\s*([A-Za-z ]+?)\s*\|/gm)) {
    map.set(m[1], m[2].toLowerCase());
  }
  return map;
}

// ---------- run ----------
function runTests(files) {
  const groups = new Map();
  for (const f of files) {
    const pkg = f.startsWith(`${APP}/`)
      ? ["@sotto/app", "jest", APP]
      : f.startsWith("packages/engine/")
        ? ["@sotto/engine", "vitest", "packages/engine"]
        : f.startsWith("packages/ui/")
          ? ["@sotto/ui", f.endsWith(".tsx") ? "jest" : "vitest", "packages/ui"]
          : f.startsWith("apps/desktop/")
            ? ["desktop", "node", "apps/desktop"]
            : null;
    if (!pkg) continue;
    const key = pkg.join("|");
    if (!groups.has(key)) groups.set(key, { pkg, files: [] });
    groups.get(key).files.push(relative(pkg[2], f));
  }
  const failed = new Set();
  for (const { pkg, files: fs } of groups.values()) {
    const [name, runner, dir] = pkg;
    const cmd =
      runner === "node"
        ? ["node", ["--test", ...fs]]
        : runner === "jest"
          ? ["pnpm", ["--filter", name, "exec", "jest", "--runTestsByPath", ...fs]]
          : ["pnpm", ["--filter", name, "exec", "vitest", "run", ...fs]];
    const r = spawnSync(cmd[0], cmd[1], {
      cwd: runner === "node" ? join(ROOT, dir) : ROOT,
      stdio: "inherit",
    });
    if (r.status !== 0) for (const f of fs) failed.add(join(dir, f));
  }
  return failed;
}

const selected = ITEMS.filter((i) => !ONLY || ONLY.includes(i.id));
const tracker = trackerStatus();
const results = [];
let failedTests = new Set();
if (RUN_TESTS) {
  const all = [...new Set(selected.flatMap((i) => i.tests).filter((t) => read(t) !== null))];
  failedTests = runTests(all);
}

for (const item of selected) {
  const problems = [];
  for (const [desc, fn] of item.checks) {
    let r;
    try {
      r = fn();
    } catch (e) {
      r = String(e);
    }
    if (r !== true) problems.push(`${desc}${typeof r === "string" ? ` — ${r}` : ""}`);
  }
  for (const t of item.tests) {
    if (read(t) === null) problems.push(`test file missing: ${t}`);
    else if (failedTests.has(t)) problems.push(`test failed: ${t}`);
  }
  const pass = problems.length === 0;
  const status = tracker?.get(item.id);
  if (!tracker) problems.push("tracker docs/ux/UX-ROUND2-TRACKER.md missing");
  else if (!status) problems.push("item missing from the tracker");
  else if (status === "done" && !pass) problems.push("tracker says Done but checks fail");
  else if (pass && status !== "done")
    problems.push(`checks pass but tracker says "${status}": mark it Done`);
  results.push({ item, pass, problems, status });
}

const pad = (s, n) => (s + " ".repeat(n)).slice(0, n);
console.log(
  `\nUX round 2 verifier — ${RUN_TESTS ? "static checks + tests" : "static checks (add --run-tests to run the tests)"}\n`,
);
for (const { item, pass, problems, status } of results) {
  const ok = pass && problems.length === 0;
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${pad(item.id, 7)} ${pad(status ?? "-", 12)} ${item.title}`,
  );
  for (const p of problems) console.log(`        - ${p}`);
}
const bad = results.filter((r) => !(r.pass && r.problems.length === 0)).length;
console.log(
  `\n${results.length - bad}/${results.length} items pass.${bad ? " Not done." : " All done."}\n`,
);
process.exit(bad ? 1 : 0);
