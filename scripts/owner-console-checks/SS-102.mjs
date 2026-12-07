export const id = "SS-102";
export const title =
  "Sign-up webhook: secret shown once with copy buttons, 401 on a wrong secret, test button gated, Approve says whether the invite went out, rotation confirms";

export async function run({ ctx, page, assert }) {
  const hook = `${ctx.baseUrl}/hooks/zoho-forms/signup`;
  const form = (email) => ({ company: "SS-102 Co", name: "Lee Lead", email });
  const post = (email, secret) =>
    page.request.post(hook, {
      data: form(email),
      headers: secret ? { "X-AGN-Signup-Secret": secret } : {},
    });

  await page.goto(`${ctx.baseUrl}/owner`);
  await page.locator('button[data-view="signups"]').click();
  const test = page.locator("#hookTest");
  const rotate = page.locator("#hookRotate");
  await rotate.waitFor({ state: "visible", timeout: 10_000 });

  // Before any secret: the warning stays, the test button is disabled and says why.
  await page
    .locator("#hookState", { hasText: "No secret yet" })
    .waitFor({ state: "visible", timeout: 5_000 });
  assert(await test.isDisabled(), "Send test sign-up is disabled before a secret exists");
  assert(
    /secret/i.test((await test.getAttribute("title")) ?? ""),
    "the disabled test button has a tooltip that states why",
  );
  assert(!(await page.locator("#hookSecretArea").isVisible()), "no secret area before generation");
  const noSecret = await post("a@ss102.test", "");
  const noSecretBody = await noSecret.text();
  assert(noSecret.status() === 401, `a post with no secret is 401; got ${noSecret.status()}`);

  // Generate: the area appears with the secret and three copy buttons.
  await rotate.click();
  await page.locator("#hookSecretArea").waitFor({ state: "visible", timeout: 5_000 });
  const secret = (await page.locator("#hookSecretValue").innerText()).trim();
  assert(secret.length >= 16, "the secret is shown after generation");
  assert(
    (await page.locator("#hookSecretHeader").innerText()).trim() === "X-AGN-Signup-Secret",
    "the header name is shown",
  );
  assert(
    (await page.locator("#hookSecretUrl").innerText()).trim() === hook,
    "the POST URL is shown",
  );
  for (const sel of ["#hookCopyUrl", "#hookCopyHeader", "#hookCopyValue"]) {
    assert(await page.locator(sel).isVisible(), `${sel} copy button is visible`);
  }
  assert(!(await test.isDisabled()), "Send test sign-up is enabled once a secret exists");

  // Shown once: dismissing clears it from the page.
  await page.locator("#hookSecretDone").click();
  assert(!(await page.locator("#hookSecretArea").isVisible()), "secret area closes");
  assert(
    !(await page.locator("body").innerText()).includes(secret),
    "the secret is gone from the page after dismissing",
  );

  // Right secret: listed. Wrong secret: 401 with the same body as a missing one.
  const ok = await post("b@ss102.test", secret);
  assert(ok.status() === 201, `right secret creates the sign-up; got ${ok.status()}`);
  const wrong = await post("c@ss102.test", "not-the-secret");
  assert(wrong.status() === 401, `wrong secret is 401; got ${wrong.status()}`);
  assert((await wrong.text()) === noSecretBody, "401 body is the same as before");

  // Test sign-up, then Approve. D-147: the scratch server has no platform mailbox yet, so no
  // invite goes out and the queue says so (TD-4 covers the notice and Send invite in full).
  await test.click();
  const testRow = page.locator("#signups tbody tr", { hasText: "Test — delete me" }).first();
  await testRow.waitFor({ state: "visible", timeout: 5_000 });
  assert(/No invite sent/.test(await testRow.innerText()), "test sign-up shows No invite sent");
  const [approved] = await Promise.all([
    page.waitForResponse((r) =>
      /\/api\/owner\/signups\/[^/]+\/approve$/.test(new URL(r.url()).pathname),
    ),
    testRow.getByRole("button", { name: "Approve", exact: true }).click(),
  ]);
  const invite = (await approved.json()).invite;
  assert(invite === "no_mailbox", `with no mailbox Approve answers no_mailbox; got ${invite}`);
  await testRow
    .getByRole("button", { name: "Send invite", exact: true })
    .waitFor({ state: "visible", timeout: 5_000 });
  assert(
    /No invite sent/.test(await testRow.innerText()),
    "the approved row still says No invite sent",
  );
  const listed = await (await page.request.get(`${ctx.baseUrl}/api/owner/signups`)).json();
  const row = listed.signups.find((s) => s.company === "Test — delete me");
  assert(row?.approved_at && !row?.invited_at, "approved_at is recorded and no invite is");
  assert(
    listed.signups.some((s) => s.email === "b@ss102.test"),
    "the webhook sign-up is listed",
  );

  // Rotating asks first; cancelling leaves the secret working.
  await rotate.click();
  const dialog = page.locator("#confirmDialog");
  await dialog.waitFor({ state: "visible", timeout: 5_000 });
  assert(/Rotate the sign-up secret/.test(await dialog.innerText()), "rotation asks to confirm");
  await page.locator("#confirmCancel").click();
  assert(
    (await post("d@ss102.test", secret)).status() === 201,
    "cancelled rotation keeps the old secret working",
  );
  await rotate.click();
  await dialog.waitFor({ state: "visible", timeout: 5_000 });
  await page.locator("#confirmOk").click();
  await page.locator("#hookSecretArea").waitFor({ state: "visible", timeout: 5_000 });
  assert(
    (await post("e@ss102.test", secret)).status() === 401,
    "after confirmed rotation the old secret is refused",
  );
}
