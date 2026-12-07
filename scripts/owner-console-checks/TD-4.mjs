export const id = "TD-4";
export const title =
  "Sign-up queue (debt 4): with no platform mailbox, Approve says no invite was sent, the queue says why and offers Send invite";

const log = (line) => console.log(`     [TD-4] ${line}`);

async function api(ctx, method, path, body) {
  const res = await fetch(`${ctx.baseUrl}${path}`, {
    method,
    headers: { "content-type": "application/json", cookie: ctx.cookieHeader },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${await res.text()}`);
  return res.json();
}

const approveOf = (id) => (r) =>
  new URL(r.url()).pathname === `/api/owner/signups/${id}/approve` &&
  r.request().method() === "POST";

export async function run({ ctx, page, assert }) {
  await page.route(
    (url) => url.origin !== ctx.baseUrl,
    (route) => route.abort(),
  );
  // An earlier check may have saved a platform mailbox; this check needs none. Its login is
  // write-only, so the restore at the end saves the same server and sender with a placeholder login.
  const saved = await api(ctx, "GET", "/api/owner/smtp");
  if (saved.configured) await api(ctx, "DELETE", "/api/owner/smtp");
  try {
    const made = await api(ctx, "POST", "/api/owner/signups/test", {});
    const signup = made.signups.find((s) => s.company_id === made.company_id);
    assert(signup, "the test sign-up is in the queue");

    await page.goto(`${ctx.baseUrl}/owner#v-signups`);
    const notice = page.locator("#signupMailbox");
    await notice.waitFor({ state: "visible", timeout: 10_000 });
    assert(
      /No platform mailbox is set up/.test(await notice.innerText()),
      "the queue says no platform mailbox is set up",
    );
    const row = page.locator("#signups tbody tr", { hasText: signup.email });
    await row.waitFor({ timeout: 10_000 });

    // Approve: the answer and the row say no invite went out; Send invite is offered.
    const [approved] = await Promise.all([
      page.waitForResponse(approveOf(signup.id)),
      row.getByRole("button", { name: "Approve", exact: true }).click(),
    ]);
    const first = await approved.json();
    assert(first.invite === "no_mailbox", `Approve answers no_mailbox; got ${first.invite}`);
    await page
      .locator("#toast", { hasText: "no invite sent, because no platform mailbox is set up" })
      .waitFor({ state: "visible", timeout: 5_000 });
    const sendInvite = row.getByRole("button", { name: "Send invite", exact: true });
    await sendInvite.waitFor({ timeout: 5_000 });
    const after = await row.innerText();
    assert(
      /No invite sent/.test(after) && /Approved/.test(after) && !/Invite sent/.test(after),
      `the row says approved, no invite sent; got "${after}"`,
    );
    const approvedAt = first.signups.find((s) => s.id === signup.id)?.approved_at;
    assert(approvedAt, "approved_at is recorded");

    // Send invite with still no mailbox: nothing sent, and the first approval time stays.
    const [again] = await Promise.all([
      page.waitForResponse(approveOf(signup.id)),
      sendInvite.click(),
    ]);
    const second = await again.json();
    assert(second.invite === "no_mailbox", `Send invite answers no_mailbox; got ${second.invite}`);
    const kept = second.signups.find((s) => s.id === signup.id);
    assert(
      kept?.approved_at === approvedAt && kept?.invited_at === null,
      "Send invite keeps the first approval time and records no invite",
    );
    await page.screenshot({ path: `${ctx.shotsDir}/TD-4-no-mailbox.png`, fullPage: false });

    // The notice's button opens Account › Email with the server field focused.
    await page.locator("#signupToMailbox").click();
    await page.locator("#v-account").waitFor({ state: "visible", timeout: 5_000 });
    assert(
      await page.locator("#smtpHost").evaluate((el) => el === document.activeElement),
      "Open Account › Email focuses the SMTP server field",
    );
    log(`approve and Send invite both answered no_mailbox for ${signup.email}; notice shown`);
  } finally {
    if (saved.configured) {
      await api(ctx, "PUT", "/api/owner/smtp", {
        host: saved.host,
        port: saved.port,
        username: "td-4-restored",
        password: "td-4-placeholder-password",
        from_name: saved.from_name,
        from_address: saved.from_address,
      });
    }
  }
}
