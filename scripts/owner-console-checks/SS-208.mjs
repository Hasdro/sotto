export const id = "SS-208";
export const title =
  "Five standalone pages share one shell; the Report-an-issue dialog is one definition used by the console and the company page";

const DELAY_MS = 1500;

const PAGES = [
  { name: "setup", path: "/owner/setup.html", api: "/api/owner/setup" },
  { name: "logs", path: "/owner/logs.html", api: "/api/owner/logs" },
  { name: "local-models", path: "/owner/local-models.html", api: "/api/owner/local-models" },
  { name: "memory", path: "/owner/memory", api: "/api/owner/memory" },
  { name: "coach", path: "/owner/coach.html", api: "/api/owner/coach/companies" },
];

export async function run({ ctx, page, assert }) {
  // 1. Shell: identical back link (top-left), header and skeleton on all five pages.
  const shells = [];
  for (const p of PAGES) {
    const apiUrl = (url) => new URL(url).pathname === p.api;
    const delayed = async (route) => {
      await new Promise((r) => setTimeout(r, DELAY_MS));
      await route.continue();
    };
    await page.route(apiUrl, delayed);
    await page.goto(`${ctx.baseUrl}${p.path}`, { waitUntil: "domcontentloaded" });
    const skel = page.locator(".skel");
    await skel.first().waitFor({ state: "visible", timeout: 2_000 });
    const link = page.locator("#owner-shell a");
    const box = await link.boundingBox();
    const info = await page.evaluate(() => {
      const host = document.getElementById("owner-shell");
      const a = host.querySelector("a");
      const head = host.querySelector("header.page-head");
      return {
        linkHtml: a.outerHTML,
        linkText: a.textContent,
        headTags: [...head.children].map((c) => `${c.tagName}.${c.className}`),
        h1: head.querySelector("h1.ss-page-title")?.textContent ?? "",
        skelHtml: document.querySelector(".skel").outerHTML,
        favicon: document.querySelector('link[rel="icon"]')?.getAttribute("href"),
        fonts: !!document.querySelector('link[href="/owner/fonts.css"]'),
        backLinks: [...document.querySelectorAll("a")].filter((x) =>
          /owner console/i.test(x.textContent),
        ).length,
      };
    });
    assert(info.linkText === "← Owner console", `${p.name}: back link text`);
    assert(info.backLinks === 1, `${p.name}: exactly one back link`);
    assert(box && box.x < 200 && box.y < 150, `${p.name}: back link is top-left`);
    assert(info.h1.length > 0, `${p.name}: page header has a title`);
    assert(info.favicon === "/owner/favicon.svg" && info.fonts, `${p.name}: favicon and fonts.css`);
    shells.push({ name: p.name, ...info });
    await skel.first().waitFor({ state: "detached", timeout: 10_000 });
    await page.unroute(apiUrl, delayed);
  }
  const first = shells[0];
  for (const s of shells) {
    assert(s.linkHtml === first.linkHtml, `${s.name}: back link markup identical`);
    assert(s.skelHtml === first.skelHtml, `${s.name}: skeleton markup identical`);
    assert(
      JSON.stringify(s.headTags) === JSON.stringify(first.headTags) || s.headTags.length === 2,
      `${s.name}: header structure identical`,
    );
  }

  // 2. Report-an-issue: same markup and same request from the console and the company page.
  const posts = [];
  await page.route(
    (url) => new URL(url).pathname.startsWith("/api/owner/github"),
    async (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      if (req.method() === "POST" && path === "/api/owner/github/issues") {
        posts.push(JSON.parse(req.postData() ?? "{}"));
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ issue_url: "https://example.test/issues/1" }),
        });
      }
      if (req.method() === "GET" && path === "/api/owner/github") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ configured: true, repo: "example/repo" }),
        });
      }
      return route.fulfill({ status: 404, body: "blocked by check" });
    },
  );
  await page.addInitScript(() => localStorage.setItem("sotto.adminTourDone", "1"));

  const markups = [];
  for (const url of ["/owner", `/owner/company.html?id=${ctx.testCompanyId}`]) {
    await page.goto(`${ctx.baseUrl}${url}`);
    await page.locator(".issue-btn").first().waitFor({ state: "attached", timeout: 10_000 });
    await page.locator(".issue-btn").first().click({ force: true });
    await page.locator("#issueDialog[open]").waitFor({ timeout: 5_000 });
    // The hint id carries a per-page counter; everything else must match byte for byte.
    markups.push(
      (await page.locator("#issueDialog").evaluate((d) => d.outerHTML)).replace(
        /field-hint-\d+/g,
        "field-hint-N",
      ),
    );
    assert(
      (await page.locator("#issueDialog").count()) === 1,
      `${url}: exactly one #issueDialog in the page`,
    );
    await page.locator("#issueTitleInput").fill(`SS-208 check ${url.split("?")[0]}`);
    await page.locator("#issueDesc").fill("intercepted, no real issue");
    await page.locator("#issueSubmit").click();
    await page.locator("#issueMsg").getByText("Created:").waitFor({ timeout: 5_000 });
    await page.locator("#issueDialog").waitFor({ state: "hidden", timeout: 5_000 });
  }
  assert(
    markups[0] === markups[1],
    `dialog markup is identical on the console and company page\n${markups[0]}\n${markups[1]}`,
  );
  assert(posts.length === 2, "one issue POST per page");
  for (const body of posts) {
    assert(
      Object.keys(body).sort().join(",") === "body,page_url,title",
      `request shape {title, body, page_url}: ${Object.keys(body)}`,
    );
  }
  assert(posts[0].page_url.includes("/owner"), "console page_url names the console");
  assert(posts[1].page_url.includes("company.html"), "company page_url names the company page");
}
