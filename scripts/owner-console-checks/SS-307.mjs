export const id = "SS-307";
export const title = "Account: four named vaults, named Removes, saved chips, labelled repos";

async function put(ctx, path, body) {
  const res = await fetch(`${ctx.baseUrl}${path}`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie: ctx.cookieHeader },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`PUT ${path} -> ${res.status} ${await res.text()}`);
}

export async function run({ ctx, page, assert }) {
  const SECRET = "s3cret-value-never-rendered";
  await put(ctx, "/api/owner/zoho", { client_id: "cid-1234567", client_secret: SECRET, dc: "us" });
  await put(ctx, "/api/owner/smtp", {
    host: "smtp.example.test",
    port: 465,
    username: "mailer-user",
    password: SECRET,
    from_name: "AGN",
    from_address: "noreply@example.test",
  });
  await put(ctx, "/api/owner/github", { repo: "acme/issues-repo", token: SECRET });

  await page.route("**/api/owner/**", (route) => route.continue());
  await page.goto(`${ctx.baseUrl}/owner#v-account`);
  await page.locator("#app").waitFor({ state: "visible", timeout: 10_000 });
  await page
    .locator("#v-account > .skel")
    .waitFor({ state: "detached", timeout: 10_000 })
    .catch(() => {});
  await page.locator("#zohoRemove").waitFor({ state: "visible", timeout: 10_000 });

  // 1. Subtitle names all four sections.
  const lead = (await page.locator("#v-account .ss-lead").textContent()) ?? "";
  for (const word of ["password", "Zoho", "email", "GitHub"])
    assert(lead.includes(word), `subtitle names ${word}: ${lead}`);

  // 2. Four vaults, each says what is saved and what removing it breaks.
  for (const form of ["pwForm", "zohoForm", "smtpForm", "githubForm"]) {
    const info = page.locator(`#${form} .vault-info`);
    assert((await info.count()) === 1, `${form} has one vault description`);
    assert(/Saves/.test(await info.textContent()), `${form} says what is saved`);
    if (form !== "pwForm")
      assert(/Removing/.test(await info.textContent()), `${form} says what removing breaks`);
  }

  // 3. Removes are named by target.
  const names = {
    zohoRemove: "Remove Zoho client",
    smtpRemove: "Remove SMTP mailbox",
    githubRemove: "Remove GitHub connection",
  };
  for (const [idn, name] of Object.entries(names)) {
    const t = ((await page.locator(`#${idn}`).textContent()) ?? "").trim();
    assert(t === name, `${idn} reads "${name}", got "${t}"`);
  }
  const dlg = page.locator("#confirmDialog");
  await page.locator("#zohoRemove").click();
  await dlg.waitFor({ state: "visible", timeout: 5_000 });
  assert(
    (await page.locator("#confirmOk").textContent()).includes("Zoho"),
    "the dialog confirm names the Zoho client",
  );
  await page.locator("#confirmCancel").click();
  await dlg.waitFor({ state: "hidden", timeout: 5_000 });

  // 4. Write-only fields show Saved chips with a date and never render a secret.
  for (const chip of [
    "zohoIdChip",
    "zohoSecretChip",
    "smtpUserChip",
    "smtpPassChip",
    "githubTokenChip",
  ]) {
    const el = page.locator(`#${chip}`);
    assert(await el.isVisible(), `${chip} is visible`);
    assert(/^Saved · .*\d{4}/.test((await el.textContent()).trim()), `${chip} has a dated label`);
  }
  const values = await page.$$eval("#v-account input", (els) => els.map((e) => e.value).join("|"));
  assert(!values.includes(SECRET), "no secret in any field");
  assert(
    !values.includes("cid-1234567") && !values.includes("mailer-user"),
    "no saved id or username",
  );
  assert(!(await page.locator("#v-account").innerHTML()).includes(SECRET), "no secret in the DOM");

  // 5. The GitHub repo is labelled by purpose.
  const repoLabel = (await page.locator('label[for="githubRepo"]').textContent()) ?? "";
  assert(/issues/i.test(repoLabel), `repo label says issues: ${repoLabel}`);
  assert(
    /call logs/i.test(await page.locator("#githubForm .vault-info").textContent()),
    "the GitHub vault separates call logs from issues",
  );

  // 6. Removing hides the chips again.
  await page.locator("#githubRemove").click();
  await dlg.waitFor({ state: "visible", timeout: 5_000 });
  await page.locator("#confirmOk").click();
  await dlg.waitFor({ state: "hidden", timeout: 5_000 });
  await page.locator("#githubTokenChip").waitFor({ state: "hidden", timeout: 5_000 });
}
