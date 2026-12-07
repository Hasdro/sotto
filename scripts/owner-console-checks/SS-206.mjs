export const id = "SS-206";
export const title =
  "Audit log: honest toggle, both counts, real action dropdown, masked IPs, epoch details as dates";

const EPOCH = 1767225600000; // 1 Jan 2026

export async function run({ ctx, page, assert }) {
  await page.addInitScript(() => localStorage.setItem("sotto.adminTourDone", "1"));
  // Add two known rows (an IPv4 and an IPv6 address, an epoch-ms detail) to the unfiltered answer
  // so masking and date rendering are checked against exact values.
  await page.route(
    (url) => url.pathname === "/api/owner/audit",
    async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      if (!new URL(route.request().url()).searchParams.get("action")) {
        body.items.unshift(
          {
            id: 9e6,
            at: Date.now(),
            company: "—",
            actor: "x@example.com",
            action: "owner.test.epoch",
            detail: `trial ends ${EPOCH}`,
            ip: "104.29.203.7",
          },
          {
            id: 9e6 - 1,
            at: Date.now(),
            company: "—",
            actor: "x@example.com",
            action: "owner.test.v6",
            detail: "plain text stays",
            ip: "2001:db8:85a3:8d3:1319:8a2e:370:7348",
          },
        );
      }
      await route.fulfill({ response: res, json: body });
    },
  );

  await page.goto(`${ctx.baseUrl}/owner`);
  await page.locator("#kpis .kpi").first().waitFor({ state: "attached", timeout: 10_000 });
  await page.locator('button[data-view="audit"]').click();
  await page.locator("#v-audit > .skel").waitFor({ state: "detached", timeout: 10_000 });
  await page.locator("#audit tbody tr").first().waitFor({ timeout: 10_000 });

  // 1. Honest label naming what is hidden.
  const label = await page.locator("#auditHideLabel").innerText();
  assert(
    label.startsWith("Hide key deliveries & Zoho reads (") &&
      label.includes("keys.delivered") &&
      label.includes("zoho.read"),
    `toggle names the hidden actions; got "${label}"`,
  );
  assert(!label.includes("zoho.fields.read"), "toggle does not claim zoho.fields.read");

  // 2. Both counts, on and off.
  const pageText = async () => page.locator("#auditPage").innerText();
  const counts = (t) => {
    const m = /(\d+) shown · (\d+) hidden/.exec(t);
    return m ? [Number(m[1]), Number(m[2])] : null;
  };
  const on = counts(await pageText());
  assert(on !== null, `both counts shown with the toggle on; got "${await pageText()}"`);
  await page.locator("#auditHideNoise").uncheck();
  await page.waitForFunction(() =>
    /· 0 hidden/.test(document.querySelector("#auditPage").textContent),
  );
  const off = counts(await pageText());
  assert(off[1] === 0, `toggle off hides nothing; got "${await pageText()}"`);
  assert(
    off[0] - on[0] === on[1],
    `shown(off) - shown(on) equals hidden(on): ${off[0]}-${on[0]} vs ${on[1]}`,
  );
  await page.locator("#auditHideNoise").check();

  // 3. IP masking, reveal on click.
  const mask = page.locator("#audit tbody tr", { hasText: "owner.test.epoch" }).locator(".ip-mask");
  assert((await mask.innerText()) === "104.29.203.xxx", "IPv4 masked by default");
  await mask.click();
  assert((await mask.innerText()) === "104.29.203.7", "IPv4 revealed on click");
  const v6 = page.locator("#audit tbody tr", { hasText: "owner.test.v6" }).locator(".ip-mask");
  assert(
    (await v6.innerText()) === "2001:db8:85a3:8d3:xxxx:xxxx:xxxx:xxxx",
    `IPv6 keeps first 4 groups; got "${await v6.innerText()}"`,
  );

  // 4. Epoch-ms detail as a date; other detail untouched.
  const epochRow = page.locator("#audit tbody tr", { hasText: "owner.test.epoch" });
  const detail = await epochRow.locator("td").nth(4).innerText();
  assert(
    /Jan 2026/.test(detail) && !detail.includes(String(EPOCH)),
    `epoch rendered as date; got "${detail}"`,
  );
  const plain = await page
    .locator("#audit tbody tr", { hasText: "owner.test.v6" })
    .locator("td")
    .nth(4)
    .innerText();
  assert(plain === "plain text stays", "unknown detail left as-is");

  // 5. Action dropdown lists real actions and filters.
  const opts = await page.locator("#auditAction option").allInnerTexts();
  assert(
    opts[0] === "All actions" && opts.length > 1,
    `dropdown has real actions; got ${opts.length}`,
  );
  assert(
    (await page.locator("#auditAction").evaluate((e) => e.tagName)) === "SELECT",
    "action filter is a select",
  );
  const pick = opts.find((o) => o === "owner.login") ?? opts[1];
  await page.locator("#auditAction").selectOption(pick);
  await page.waitForFunction(
    (p) =>
      [...document.querySelectorAll("#audit tbody tr")].every(
        (r) => r.children[3]?.textContent === p,
      ),
    pick,
  );
  const rows = await page.locator("#audit tbody tr").count();
  assert(rows > 0, `filter by "${pick}" leaves rows`);
}
