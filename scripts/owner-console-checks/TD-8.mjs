export const id = "TD-8";
export const title =
  "SS-404 P2 layout (debt 8): features label separation, local-models heading, overflow cues, wide tables, non-pill wrapped buttons across light/dark, 390/768/1280, LTR/RTL";

async function setMode(page, theme, dir) {
  await page.evaluate(
    ([t, d]) => {
      document.documentElement.dataset.theme = t;
      document.documentElement.dir = d;
      window.dispatchEvent(new Event("resize"));
    },
    [theme, dir],
  );
  await page.waitForTimeout(80);
}

export async function run({ ctx, page, assert }) {
  const combos = [
    { theme: "light", dir: "ltr" },
    { theme: "dark", dir: "ltr" },
    { theme: "light", dir: "rtl" },
  ];

  // 1. Features #matrix at 390x844 + overflow cues on tabs, who, and tables + Companies wide table
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${ctx.baseUrl}/owner`);
  await page.evaluate(() => localStorage.setItem("sotto.adminTourDone", "1"));
  await page.reload();
  await page.locator(".tabs button[data-view='features']").click();
  await page.locator("#matrix tbody tr:not(.group-row)").first().waitFor({ timeout: 10_000 });

  for (const { theme, dir } of combos) {
    await setMode(page, theme, dir);
    const labelCheck = await page.evaluate(() => {
      const row = document.querySelector("#matrix tbody tr:not(.group-row)");
      const th = row.querySelector("th[scope=row]");
      const name = th.querySelector(".label-name").getBoundingClientRect();
      const desc = th.querySelector(".label-desc").getBoundingClientRect();
      const cb = row.querySelector("input[type=checkbox]").getBoundingClientRect();
      const thRect = th.getBoundingClientRect();
      const docOverflow = document.documentElement.scrollWidth - window.innerWidth;
      return {
        stacked: name.bottom <= desc.top + 1,
        separateCols:
          document.documentElement.dir === "rtl"
            ? cb.right <= thRect.left + 2
            : cb.left >= thRect.right - 2,
        docOverflow,
      };
    });
    assert(
      labelCheck.stacked,
      `${theme}/${dir} 390: #matrix feature name sits on its own block above description`,
    );
    assert(
      labelCheck.separateCols,
      `${theme}/${dir} 390: #matrix checkbox does not overlap label column`,
    );
    assert(
      labelCheck.docOverflow <= 1,
      `${theme}/${dir} 390 features: no page scroll (overflow=${labelCheck.docOverflow})`,
    );

    // Strip overflow cues on .tabs and .who at 390
    const stripCues = await page.evaluate(() =>
      [".tabs", ".who"].map((sel) => {
        const el = document.querySelector(sel);
        const overflows = el.scrollWidth > el.clientWidth + 2;
        const attr = el.getAttribute("data-overflow");
        const shadow = getComputedStyle(el).boxShadow;
        return { sel, overflows, attr, shadow };
      }),
    );
    for (const c of stripCues) {
      if (c.overflows) {
        assert(Boolean(c.attr), `${theme}/${dir} 390 ${c.sel}: has data-overflow cue`);
        assert(
          c.shadow && c.shadow !== "none",
          `${theme}/${dir} 390 ${c.sel}: shows box-shadow cue`,
        );
      }
    }
  }

  // Wide table overflow cue at 390 (#companies)
  await page.locator(".tabs button[data-view='companies']").click();
  await page.locator("#companies tbody tr").first().waitFor({ timeout: 10_000 });
  for (const { theme, dir } of combos) {
    await setMode(page, theme, dir);
    const tbl = await page.evaluate(() => {
      const wrap = document.querySelector("#companies").closest(".table-wrap");
      return {
        overflows: wrap.scrollWidth > wrap.clientWidth + 2,
        attr: wrap.getAttribute("data-overflow"),
        shadow: getComputedStyle(wrap).boxShadow,
        docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    assert(
      tbl.docOverflow <= 1,
      `${theme}/${dir} 390 companies: wide table scrolls inside its box`,
    );
    if (tbl.overflows) {
      assert(
        Boolean(tbl.attr) && tbl.shadow !== "none",
        `${theme}/${dir} 390 #companies wrap has scroll cue`,
      );
    }
  }

  // 2. Company page wrapped long button radius at 390 + desktop 1280 check
  await page.goto(`${ctx.baseUrl}/owner/company.html?id=${encodeURIComponent(ctx.testCompanyId)}`);
  const dangerBtn = page.locator("#sec-danger button.danger").first();
  await dangerBtn.waitFor({ timeout: 10_000 });
  await setMode(page, "light", "ltr");
  const btnRadius = await dangerBtn.evaluate((b) => {
    const r = parseFloat(getComputedStyle(b).borderTopLeftRadius);
    return { r, docOverflow: document.documentElement.scrollWidth - window.innerWidth };
  });
  assert(
    btnRadius.r <= 20,
    `390 wrapped action button is rounded rect, not pill (radius=${btnRadius.r}px)`,
  );
  assert(btnRadius.docOverflow <= 1, `390 company page has no horizontal doc scroll`);

  // 3. Local models page heading at 768x1024 in LTR & RTL
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.goto(`${ctx.baseUrl}/owner/local-models.html`);
  await page.locator("#local-models-list .row").first().waitFor({ timeout: 10_000 });
  for (const { theme, dir } of combos) {
    await setMode(page, theme, dir);
    const hCheck = await page.evaluate(() => {
      const h1 = document.querySelector(".page-head h1.ss-page-title");
      const box = h1.closest(".page-head-text");
      const cs = getComputedStyle(h1);
      const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.3;
      const lines = h1.getBoundingClientRect().height / lh;
      return { hasWrap: Boolean(box?.querySelector("p.ss-lead")), lines };
    });
    assert(
      hCheck.hasWrap,
      `${theme}/${dir} 768 local-models: title and lead share .page-head-text`,
    );
    assert(
      hCheck.lines < 2.2,
      `${theme}/${dir} 768 local-models: heading is <= 2 lines (got ${hCheck.lines.toFixed(2)})`,
    );
  }

  // 4. Desktop 1280x900 check
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${ctx.baseUrl}/owner`);
  await page.locator("#v-overview").waitFor({ state: "visible", timeout: 10_000 });
  const desk = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert(desk <= 1, `1280x900 console: no horizontal overflow (got ${desk})`);
}
