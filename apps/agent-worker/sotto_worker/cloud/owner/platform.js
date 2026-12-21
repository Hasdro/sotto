// Owner console, platform views (T-079): providers and keys, model routing, prompt studio,
// health board, Zoho clients and the sign-up queue. Uses $, h, api and toast from shared.js and table and
// fmtWhen from owner.js (both loaded first). Plain JS, strict CSP: no inline code.

const btn = (label, onclick, cls = "ghost", extra = {}) =>
  h("button", { type: "button", class: cls, onclick, ...extra }, label);
const status = (ok, text) => h("span", { class: `status ${ok ? "ok" : "bad"}` }, text);
const run = async (fn, done) => {
  try {
    await fn();
    if (done) toast(done);
  } catch (err) {
    toast(err.message);
  }
};
let ownerCompanies = [];
async function companyOptions(select, withNone = false) {
  ownerCompanies = (await api("/api/owner/companies")).companies;
  select.replaceChildren(
    ...(withNone ? [h("option", { value: "" }, "—")] : []),
    ...ownerCompanies.map((c) => h("option", { value: c.id }, c.name)),
  );
  window.Validate.refreshAll();
}
// --- providers and keys --------------------------------------------------------------------
async function loadProviders() {
  renderProviders(await api("/api/owner/providers"));
  renderByo((await api("/api/owner/byo")).companies);
}
function testCell(t) {
  const when = fmtWhen(t.at);
  if (!t.ok)
    return h(
      "span",
      {},
      status(false, `Failed · ${t.detail}`),
      h("small", { class: "kill-note" }, h("br"), `Tested ${when}`),
    );
  if (!t.verified)
    return h(
      "span",
      {},
      h("span", { class: "status" }, "Not verified"),
      h("small", { class: "kill-note" }, h("br"), `${t.method} · ${when}`),
    );
  return h(
    "span",
    {},
    status(true, "Works"),
    h("small", { class: "kill-note" }, h("br"), `${t.method || t.detail} · ${when}`),
  );
}
function renderProviders(data) {
  const savedKeys = data.providers.filter((p) => p.key_set).length;
  window.Collapsible?.setSummary(
    "providers-keys",
    `${savedKeys} of ${data.providers.length} keys saved`,
    "owner",
  );
  $("#providers tbody").replaceChildren(
    ...data.providers.map((p) => {
      const input = h("input", {
        type: "password",
        autocomplete: "off",
        spellcheck: "false",
        "aria-label": `New ${p.name} key`,
        placeholder: p.key_set ? "Replace key" : "Paste key",
      });
      const save = async () => {
        if (!input.value.trim()) return toast("Paste the key first");
        await run(async () => {
          const r = await api(`/api/owner/keys/${p.key_env}`, {
            method: "PUT",
            body: { value: input.value.trim() },
          });
          renderProviders(r);
          toast(
            r.result?.ok
              ? `${p.name} key saved and tested`
              : `${p.name} key saved; test failed: ${r.result?.detail || "no result"}`,
          );
        });
      };
      const row = h(
        "tr",
        {},
        h(
          "th",
          { scope: "row" },
          p.name,
          h("br"),
          h("a", { href: p.key_page, target: "_blank", rel: "noopener noreferrer" }, "Get a key"),
          h("small", { class: "kill-note" }, ` ${p.kind.toUpperCase()} · ${p.free || ""}`),
        ),
        h(
          "td",
          {},
          p.key_set ? status(true, `Saved ${fmtTime(p.updated_at)}`) : h("span", {}, "Not set"),
          p.retiring
            ? h(
                "small",
                { class: "kill-note" },
                h("br"),
                `Rotated ${fmtWhen(p.retiring.rotated_at)}; old key retiring until ${fmtWhen(p.retiring.retire_at)}. Revoke it at the vendor after that.`,
              )
            : null,
        ),
        h("td", {}, p.test ? testCell(p.test) : "Not tested yet"),
        h("td", {}, input),
        h(
          "td",
          { class: "act" },
          btn(p.key_set ? "Replace" : "Save", save, p.key_set ? "ghost" : "primary"),
          p.key_set
            ? btn(
                "Rotate",
                async () => {
                  if (!input.value.trim()) return toast("Paste the next key first");
                  if (
                    !(await confirmAction({
                      title: `Rotate ${p.name} key?`,
                      body: `The old key stops working in ${data.rotate_window_min} minutes. Apps switch to the next key on their next config refresh.`,
                      blast: "Affects: every non-BYO company using this provider.",
                      confirmLabel: "Rotate key",
                    }))
                  )
                    return;
                  return run(async () => {
                    renderProviders(
                      await api(`/api/owner/keys/${p.key_env}/rotate`, {
                        method: "POST",
                        body: { value: input.value.trim() },
                      }),
                    );
                  }, `${p.name}: apps switch to the next key within 10 minutes`);
                },
                "primary",
                {
                  title:
                    "Apps switch on their next config refresh; the old key retires after 20 minutes",
                },
              )
            : null,
          p.key_set
            ? btn("Test", () =>
                run(async () => {
                  const r = await api(`/api/owner/keys/${p.key_env}/test`, {
                    method: "POST",
                    body: {},
                  });
                  renderProviders(r);
                  toast(`${p.name}: ${r.result.detail}`);
                }),
              )
            : null,
          p.key_set
            ? btn(
                "Remove",
                async () => {
                  if (
                    !(await confirmAction({
                      title: `Remove ${p.name} key?`,
                      body: `Live calls routed to ${p.name} will fail until a new key is saved or routes are switched.`,
                      blast: "Affects: every non-BYO company using this provider.",
                      confirmLabel: "Remove key",
                    }))
                  )
                    return;
                  await run(async () => {
                    renderProviders(
                      await api(`/api/owner/keys/${p.key_env}`, { method: "DELETE" }),
                    );
                  }, `${p.name} key removed`);
                },
                "danger",
              )
            : null,
        ),
      );
      window.Validate.bind({
        buttons: [...row.querySelectorAll(".act button")].filter((b) =>
          ["Save", "Replace", "Rotate"].includes(b.textContent),
        ),
        after: input,
        rules: [{ el: input, label: `${p.name} key` }],
      });
      return row;
    }),
  );
}
function renderByo(list) {
  const updateByoSummary = () => {
    const on = list.filter((c) => c.byo).length;
    window.Collapsible?.setSummary(
      "providers-byo",
      `${on} ${plural(on, "company", "companies")} with BYO`,
      "owner",
    );
  };
  updateByoSummary();
  $("#byoList").replaceChildren(
    list.length
      ? h(
          "ul",
          { class: "plain" },
          list.map((c) =>
            h(
              "li",
              {},
              h(
                "label",
                {},
                h("input", {
                  type: "checkbox",
                  checked: c.byo,
                  onchange: (e) =>
                    run(
                      async () => {
                        await api(`/api/owner/companies/${c.id}/byo`, {
                          method: "PUT",
                          body: { enabled: e.target.checked },
                        });
                        c.byo = e.target.checked;
                        updateByoSummary();
                      },
                      `${c.name}: bring your own ${e.target.checked ? "on" : "off"}`,
                    ),
                }),
                ` ${c.name}`,
              ),
            ),
          ),
        )
      : h("p", { class: "empty" }, "No companies yet."),
  );
}

// --- model routing -------------------------------------------------------------------------
let providerList = [];
async function loadRouting() {
  renderRouting(await api("/api/owner/providers"));
}
function benchText(b) {
  if (!b) return "Never benchmarked — R1 not verified";
  return `${b.ok ? "Meets R1" : "Misses R1"} · p50 ${b.p50_ms ?? "—"} · p95 ${b.p95_ms ?? "—"} ms · ${fmtTime(b.at)}`;
}
function keySourceBadge(ks) {
  if (!ks) return null;
  if (ks.source === "missing")
    return h("span", { class: "status bad" }, ks.label || "No key — will fail");
  const when = ks.updated_at ? ` · saved ${fmtTime(ks.updated_at)}` : "";
  return h("span", { class: "status ok" }, `${ks.label}${when}`);
}
function renderRouting(data) {
  providerList = data.providers;
  const unbenchmarked = data.stages.filter((s) => s.live && !s.benchmark);
  const banner = $("#routingBanner");
  if (banner) {
    banner.replaceChildren(
      ...(unbenchmarked.length
        ? [
            h(
              "div",
              { class: "panel attention-item warn" },
              h(
                "div",
                { class: "attention-copy" },
                h(
                  "span",
                  { class: "status warn" },
                  window.Labels.codeSpan(
                    `${unbenchmarked.length} live ${plural(unbenchmarked.length, "stage")} ${plural(unbenchmarked.length, "has", "have")} never been benchmarked against R1 (1,500 ms)`,
                  ),
                ),
                h(
                  "span",
                  { class: "meta" },
                  window.Labels.codeLinks(
                    "Enable the weekly Routing job to verify live stages meet R1.",
                  ),
                ),
              ),
              btn("Open Routing job", () => show("routingjob"), "primary"),
            ),
          ]
        : []),
    );
  }
  $("#routing tbody").replaceChildren(
    ...data.stages.map((s) => {
      const vendors = providerList.filter((p) => p.kind === s.kind && p.client);
      const pick = h(
        "select",
        { "aria-label": `Vendor for ${s.label}` },
        vendors.map((p) => h("option", { value: p.id, selected: p.id === s.provider_id }, p.name)),
      );
      const optionsFor = () =>
        window.SearchSelect.modelOptions(providerList.find((p) => p.id === pick.value)?.models);
      const modelSel = window.SearchSelect.create({
        label: `Model for ${s.label}`,
        options: optionsFor(),
        value: s.model || "",
        placeholder: "Search or type a model…",
        allowCustom: true,
      });
      const model = modelSel.el;
      pick.addEventListener("change", () => modelSel.setOptions(optionsFor(), true));
      const prev = s.history.length > 0;
      const liveLabel = s.live ? (s.benchmark?.ok ? " Live" : " Live (unverified)") : null;
      const row = h(
        "tr",
        {},
        h(
          "th",
          { scope: "row" },
          s.label,
          liveLabel ? h("small", { class: "kill-note" }, liveLabel) : null,
        ),
        h(
          "td",
          {},
          `${s.provider_id || "—"} · ${s.model || "—"}`,
          h("br"),
          h("small", {}, s.source === "platform" ? "AGN choice" : "Default"),
          s.key_source ? h("br") : null,
          keySourceBadge(s.key_source),
        ),
        h(
          "td",
          {},
          s.benchmark
            ? status(s.benchmark.ok, window.Labels.codeSpan(benchText(s.benchmark)))
            : h("span", { class: "status warn" }, window.Labels.codeSpan(benchText(null))),
        ),
        h("td", { class: "pick-cell" }, pick, " ", model),
        h(
          "td",
          { class: "act" },
          btn("Test stage", (e) =>
            run(async () => {
              e.target.disabled = true;
              e.target.textContent = "Testing…";
              try {
                const r = await api(`/api/owner/routes/${s.id}/test`, {
                  method: "POST",
                  body: {},
                });
                toast(`${s.label}: ${r.ok ? "Pass" : "Fail"} (${r.latency_ms} ms) — ${r.detail}`);
              } finally {
                e.target.disabled = false;
                e.target.textContent = "Test stage";
              }
            }),
          ),
          btn(
            "Use",
            () =>
              run(async () => {
                modelSel.commit();
                renderRouting(
                  await api(`/api/owner/routes/${s.id}`, {
                    method: "PUT",
                    body: { provider: pick.value, model: modelSel.getValue() },
                  }),
                );
              }, `${s.label} changed; the next call uses it`),
            "primary",
          ),
          prev
            ? btn("Roll back", () =>
                run(async () => {
                  renderRouting(
                    await api(`/api/owner/routes/${s.id}/rollback`, { method: "POST", body: {} }),
                  );
                }, `${s.label} rolled back`),
              )
            : null,
          s.source === "platform"
            ? btn("Default", () =>
                run(async () => {
                  renderRouting(await api(`/api/owner/routes/${s.id}`, { method: "DELETE" }));
                }, `${s.label} back to the default`),
              )
            : null,
        ),
      );
      window.Validate.bind({
        buttons: [...row.querySelectorAll(".act button")].filter((b) => b.textContent === "Use"),
        after: model,
        rules: [
          { el: pick, label: "Vendor" },
          { value: () => modelSel.input.value, label: "Model" },
        ],
      });
      return row;
    }),
  );
}

// --- prompt studio -------------------------------------------------------------------------
let promptData = null;
let previewTimer = null;
// The company picker is the shared searchable selector (SS-203, D5); getValue() is the id.
const promptCompanySel = window.SearchSelect.create({
  id: "promptCompany",
  label: "Company",
  placeholder: "Search companies…",
});
$("#promptCompanyHost").append(promptCompanySel.el);
// What the editor currently shows, and the text it loaded: switching away from edited text asks
// first (SS-304, reusing the SS-106 dirty tracker).
const promptShown = { key: "", scope: "platform", company: "" };
const promptTracker = window.SaveBar.createTracker({
  body: () => $("#promptBody").value,
  addendum: () => $("#promptAddendum").value,
});
const promptDirty = () =>
  promptTracker
    .changed()
    .some((k) => !$(k === "body" ? "#promptBodyWrap" : "#promptAddendumWrap").hidden);
async function confirmDiscardDraft() {
  if (!promptDirty()) return true;
  return confirmAction({
    title: "Discard your unsaved draft?",
    body: "The text you edited is not saved as a draft yet. Switching now loses it.",
    confirmLabel: "Discard draft",
  });
}

function activePromptSource(promptItem, scope, companyId, companyMode = "inherit") {
  const publishedCompany =
    scope === "company" && companyId && companyMode === "replace"
      ? promptItem.versions.find(
          (v) => v.status === "published" && v.scope === "company" && v.company_id === companyId,
        )
      : null;
  if (publishedCompany) {
    return {
      body: publishedCompany.body,
      label: `Company Override v${publishedCompany.version}`,
      isCustom: true,
    };
  }
  const publishedPlatform = promptItem.versions.find(
    (v) => v.status === "published" && v.scope === "platform",
  );
  if (publishedPlatform) {
    return {
      body: publishedPlatform.body,
      label: `Live Platform v${publishedPlatform.version}`,
      isCustom: false,
    };
  }
  return {
    body: promptItem.seed.body,
    label: `Default (seed) v${promptItem.seed.version}`,
    isCustom: false,
  };
}

// SS-401: the picker shows each prompt's registry name; its description and raw key sit under it.
let promptLabels = null;
async function loadPrompts(opts = {}) {
  const companyId = $("#promptScope").value === "company" ? promptCompanySel.getValue() : "";
  const url = companyId
    ? `/api/owner/prompts?company_id=${encodeURIComponent(companyId)}`
    : "/api/owner/prompts";
  [promptData, promptLabels] = await Promise.all([api(url), window.Labels.load()]);
  const sel = $("#promptKey");
  const keep = sel.value;
  sel.replaceChildren(
    ...promptData.prompts.map((p) =>
      h("option", { value: p.key }, promptLabels.promptEntry(p.key)?.name || p.key),
    ),
  );
  if (keep) sel.value = keep;
  ownerCompanies = (await api("/api/owner/companies")).companies;
  promptCompanySel.setOptions(ownerCompanies.map((c) => ({ value: c.id, label: c.name })));
  window.Validate.refreshAll();
  const keepDraft = Boolean(opts?.preserveDraft) && promptDirty();
  renderPrompt(!keepDraft, keepDraft);
}

async function refreshPromptPreview() {
  const key = $("#promptKey").value;
  if (!key) return;
  const scope = $("#promptScope").value;
  const companyId = scope === "company" ? promptCompanySel.getValue() || null : null;
  const mode = scope === "company" ? $("#promptCompanyMode").value : "inherit";
  const bodyPayload = {
    key,
    scope,
    company_id: companyId,
    mode,
    addendum: scope === "company" && mode === "addendum" ? $("#promptAddendum").value : undefined,
    body:
      scope === "platform" || (scope === "company" && mode === "replace")
        ? $("#promptBody").value
        : undefined,
  };
  try {
    const prev = await api("/api/owner/prompts/preview", { method: "POST", body: bodyPayload });
    $("#promptPreviewSystem").textContent = prev.compiled_system || "";
    $("#promptPreviewUser").textContent = prev.compiled_user || "";
    const unresolved = prev.unresolved_hidden_appends?.length
      ? ` · unresolved: ${prev.unresolved_hidden_appends.join(", ")}`
      : "";
    $("#promptPreviewMeta").textContent =
      `Source: ${prev.scope_used}${prev.addendum_used ? " + addendum" : ""}${unresolved}`;
  } catch (err) {
    $("#promptPreviewMeta").textContent = err.message || "Preview unavailable";
  }
}

function schedulePreviewRefresh() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    refreshPromptPreview();
  }, 220);
}

$("#promptKey").addEventListener("change", async () => {
  if (!(await confirmDiscardDraft())) {
    $("#promptKey").value = promptShown.key;
    return;
  }
  renderPrompt(true);
});
$("#promptScope").addEventListener("change", async () => {
  if (!(await confirmDiscardDraft())) {
    $("#promptScope").value = promptShown.scope;
    return;
  }
  loadPrompts().catch((err) => toast(err.message));
});
$("#promptCompany").addEventListener("change", async () => {
  if ($("#promptScope").value !== "company") return;
  if (!(await confirmDiscardDraft())) {
    promptCompanySel.setValue(promptShown.company);
    return;
  }
  loadPrompts().catch((err) => toast(err.message));
});
$("#promptCompanyMode").addEventListener("change", () => {
  renderPrompt(true, true);
});
$("#promptBody").addEventListener("input", schedulePreviewRefresh);
$("#promptAddendum").addEventListener("input", schedulePreviewRefresh);
$("#promptPreviewBtn").addEventListener("click", () => {
  refreshPromptPreview();
});
window.Validate.bind({
  buttons: $("#saveAddendumBtn"),
  after: $("#resetAddendumBtn"),
  rules: [{ value: () => promptCompanySel.getValue(), label: "Company" }],
});
$("#saveAddendumBtn").addEventListener("click", () => {
  const companyId = promptCompanySel.getValue();
  if (!companyId) return toast("Select a company first");
  run(async () => {
    await api(`/api/owner/companies/${encodeURIComponent(companyId)}/prompts/addendum`, {
      method: "PUT",
      body: {
        key: $("#promptKey").value,
        addendum: $("#promptAddendum").value,
        mode: $("#promptCompanyMode").value,
      },
    });
    await loadPrompts();
  }, "Company addendum saved");
});
function revertCompanyPromptToInherit() {
  const companyId = promptCompanySel.getValue();
  if (!companyId) return toast("Select a company first");
  const key = $("#promptKey").value;
  run(async () => {
    await api(
      `/api/owner/companies/${encodeURIComponent(companyId)}/prompts/addendum?key=${encodeURIComponent(key)}`,
      { method: "DELETE" },
    );
    await api(`/api/owner/companies/${encodeURIComponent(companyId)}/engine-config`, {
      method: "PATCH",
      body: { [`prompt_mode.${key}`]: "inherit" },
    });
    $("#promptCompanyMode").value = "inherit";
    $("#promptAddendum").value = "";
    await loadPrompts();
  }, "Reverted to inherited platform prompt");
}
$("#resetAddendumBtn").addEventListener("click", revertCompanyPromptToInherit);
$("#revertInheritBtn").addEventListener("click", revertCompanyPromptToInherit);

function testText(t) {
  if (!t) return "Not tested";
  if (t.p95_ms === undefined) {
    const q = typeof t.quality === "number" ? ` · quality ${Math.round(t.quality * 100)}%` : "";
    return `${t.passed ? "Pass" : "Fail"}${q} · ${t.detail}`;
  }
  return `${t.passed ? "Pass" : "Fail"} · quality ${Math.round(t.quality * 100)}% (seed ${Math.round((t.baseline_quality ?? 0) * 100)}%) · p50 ${t.p50_ms} · p95 ${t.p95_ms} ms · synthetic`;
}
// Publish is always offered for a version that is not live. The server requires a passing test
// before a first publish; until there is one the button is off and the reason sits beside it.
function publishControls(v) {
  if (v.status === "published") return [];
  const publish = (label) =>
    btn(
      label,
      () =>
        run(async () => {
          await api(`/api/owner/prompts/${v.id}/publish`, { method: "POST", body: {} });
          await loadPrompts({ preserveDraft: true });
        }, `v${v.version} is live`),
      "primary",
    );
  if (v.published_at || v.test?.passed)
    return [publish(v.published_at ? "Roll back to this" : "Publish")];
  const reason = v.test
    ? "Test failed — fix the prompt, then test again"
    : "Test this version first";
  const hint = h("span", { class: "field-hint", id: `pub-hint-${v.id}` }, reason);
  const button = publish("Publish");
  button.disabled = true;
  button.setAttribute("aria-describedby", hint.id);
  return [button, hint];
}
function renderPrompt(resetBody, preserveMode = false) {
  const p =
    promptData.prompts.find((x) => x.key === $("#promptKey").value) || promptData.prompts[0];
  if (!p) return;
  const scope = $("#promptScope").value;
  const isCompany = scope === "company";
  const companyId = isCompany ? promptCompanySel.getValue() : "";
  promptCompanySel.setDisabled(!isCompany);
  $("#promptCompanyModeWrap").hidden = !isCompany;

  const hasPublishedOverride =
    isCompany &&
    Boolean(companyId) &&
    p.versions.some(
      (v) => v.status === "published" && v.scope === "company" && v.company_id === companyId,
    );
  const savedMode =
    promptData.company_modes?.[p.key] || (hasPublishedOverride ? "replace" : "inherit");
  const savedAddendum = promptData.company_addenda?.[p.key] || "";
  if (resetBody && isCompany && !preserveMode) {
    $("#promptCompanyMode").value = savedMode;
    $("#promptAddendum").value = savedAddendum;
  }
  const activeMode = isCompany ? $("#promptCompanyMode").value : "replace";
  $("#promptAddendumWrap").hidden = !isCompany || activeMode !== "addendum";
  $("#promptBodyWrap").hidden = isCompany && activeMode !== "replace";
  $("#revertInheritBtn").hidden =
    !isCompany || (savedMode === "inherit" && activeMode === "inherit");

  const active = activePromptSource(p, scope, companyId, activeMode);
  $("#promptActiveBadge").textContent = active.label;
  const about = promptLabels?.promptEntry(p.key);
  $("#promptAbout").replaceChildren(
    ...(about ? [h("span", { class: "label-desc" }, about.description)] : []),
    h("span", { class: "raw-key" }, p.key),
  );
  $("#promptVars").textContent = `Prompt variables: ${p.variables.join(", ") || "none"}`;
  $("#promptPlatVars").textContent = promptData.platform_variables?.length
    ? `Allowlisted platform variables: ${promptData.platform_variables.join(", ")}`
    : "";
  if (resetBody) $("#promptBody").value = active.body;
  promptShown.key = p.key;
  promptShown.scope = scope;
  promptShown.company = companyId;
  if (resetBody) promptTracker.baseline();
  window.Validate.refreshAll();
  const name = (id) => ownerCompanies.find((c) => c.id === id)?.name || "a company";
  const rows = [
    ...[...p.versions].reverse().map((v) =>
      h(
        "tr",
        {},
        h("th", { scope: "row" }, `v${v.version}`),
        h("td", {}, v.scope === "platform" ? "Platform" : `${v.scope}: ${name(v.company_id)}`),
        h(
          "td",
          {},
          v.status === "published"
            ? status(true, "Live")
            : v.status === "draft"
              ? "Draft"
              : "Earlier",
        ),
        h(
          "td",
          {},
          v.test ? status(v.test.passed, window.Labels.codeSpan(testText(v.test))) : "Not tested",
        ),
        h(
          "td",
          { class: "act" },
          btn("Test", (e) =>
            run(async () => {
              const target = e.currentTarget;
              target.disabled = true;
              target.textContent = "Testing…";
              try {
                await api(`/api/owner/prompts/${v.id}/test`, { method: "POST", body: {} });
                await loadPrompts({ preserveDraft: true });
              } finally {
                target.disabled = false;
                target.textContent = "Test";
              }
            }, `v${v.version} tested`),
          ),
          ...publishControls(v),
          v.status === "published"
            ? btn("Back to default", () =>
                run(async () => {
                  await api(`/api/owner/prompts/${v.id}/unpublish`, { method: "POST", body: {} });
                  await loadPrompts({ preserveDraft: true });
                }, "Default version is live again"),
              )
            : null,
        ),
      ),
    ),
    h(
      "tr",
      {},
      h("th", { scope: "row" }, `v${p.seed.version}`),
      h("td", {}, "Default (seed)"),
      h(
        "td",
        {},
        p.versions.some((v) => v.status === "published" && v.scope === "platform")
          ? "Earlier"
          : status(true, "Live"),
      ),
      h("td", {}, "Baseline a test must match"),
      h("td", {}, h("span", { class: "note" }, "Built in — nothing to publish here")),
    ),
  ];
  $("#promptVersions tbody").replaceChildren(...rows);
  window.Collapsible?.setSummary(
    "prompt-versions",
    `${rows.length} ${plural(rows.length, "version")}`,
    "owner",
  );
  refreshPromptPreview();
}
window.Validate.bind({
  buttons: $("#saveDraftBtn"),
  rules: [
    { el: $("#promptBody"), label: "Prompt text" },
    {
      value: () => promptCompanySel.getValue(),
      label: "Company",
      applies: () => $("#promptScope").value === "company",
    },
  ],
});
$("#promptForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const scope = $("#promptScope").value;
  const companyId = scope === "company" ? promptCompanySel.getValue() : undefined;
  if (scope === "company") {
    if (!companyId) return toast("Select a company first");
    if ($("#promptCompanyMode").value !== "replace") {
      return toast("Select Full Override mode to save a replacement prompt");
    }
  }
  $("#promptMsg").textContent = "";
  run(async () => {
    if (scope === "company" && companyId) {
      await api(`/api/owner/companies/${encodeURIComponent(companyId)}/engine-config`, {
        method: "PATCH",
        body: { [`prompt_mode.${$("#promptKey").value}`]: "replace" },
      });
    }
    await api("/api/owner/prompts", {
      method: "POST",
      body: {
        key: $("#promptKey").value,
        body: $("#promptBody").value,
        scope,
        company_id: companyId,
      },
    });
    await loadPrompts();
  }, "Draft saved; test it before publishing");
});

// --- Live AI & Engine (platform defaults) ---------------------------------------------------
const ENGINE_CATEGORY_TITLES = {
  verdicts: "Verdicts",
  context_sources: "Context Envelope Sources",
  timing: "Turn Silence & Flushes (ms)",
  stage_params: "Stage LLM Parameters",
  intelligence: "Company Intelligence Thresholds",
};

// SS-401: each setting reads as its registry name (the server's label if the registry has none).
let platEngineLabels = null;
const platEngineEntry = (s) =>
  platEngineLabels?.engineEntry(s.key) || { name: s.label || s.key, description: "" };
async function loadEngineDefaults() {
  const [data, labels] = await Promise.all([
    api("/api/owner/engine-defaults"),
    window.Labels.load(),
  ]);
  platEngineLabels = labels;
  renderEngineDefaults(data);
}

function buildEngineInput(setting) {
  const inputId = `plat-${setting.key.replace(/[^a-z0-9_-]/gi, "_")}`;
  const label = platEngineEntry(setting).name;
  if (setting.value_type === "boolean") {
    const chk = h("input", { id: inputId, type: "checkbox", "aria-label": label });
    chk.checked = Boolean(setting.effective_value);
    return { el: chk, read: () => chk.checked, write: (v) => (chk.checked = Boolean(v)) };
  }
  if (setting.value_type === "select") {
    const opts = setting.bounds?.options || ["low", "medium", "high"];
    const sel = h(
      "select",
      { id: inputId, "aria-label": label },
      ...opts.map((o) => h("option", { value: o }, o)),
    );
    if (setting.effective_value !== null && setting.effective_value !== undefined) {
      sel.value = String(setting.effective_value);
    }
    return { el: sel, read: () => sel.value, write: (v) => (sel.value = String(v)) };
  }
  const attrs = {
    id: inputId,
    type: "number",
    "aria-label": label,
    value: setting.effective_value ?? "",
  };
  if (setting.bounds) {
    if (setting.bounds.min !== undefined) attrs.min = setting.bounds.min;
    if (setting.bounds.max !== undefined) attrs.max = setting.bounds.max;
    if (setting.bounds.step !== undefined) attrs.step = setting.bounds.step;
  }
  const inp = h("input", attrs);
  return {
    el: inp,
    read: () => {
      const val = Number(inp.value);
      return Number.isNaN(val) ? inp.value : val;
    },
    write: (v) => (inp.value = v),
  };
}

function renderEngineDefaults(data) {
  const byCategory = new Map();
  for (const s of data.settings || []) {
    if (!byCategory.has(s.category)) byCategory.set(s.category, []);
    byCategory.get(s.category).push(s);
  }
  const sections = [];
  const engineFields = {};
  let catIndex = 0;
  for (const [cat, items] of byCategory.entries()) {
    const overriddenCount = items.filter((s) => s.source === "platform").length;
    const rows = items.map((s) => {
      const ctrl = buildEngineInput(s);
      engineFields[s.key] = { read: ctrl.read, write: ctrl.write };
      const resetBtn = btn("Reset to default", () =>
        run(
          async () => {
            await api(`/api/owner/engine-defaults/${encodeURIComponent(s.key)}`, {
              method: "DELETE",
            });
            await loadEngineDefaults();
          },
          `${platEngineEntry(s).name} reverted to seed default`,
        ),
      );
      return h(
        "tr",
        {},
        h("th", { scope: "row" }, window.Labels.labelNodes(platEngineEntry(s), s.key)),
        h("td", {}, ctrl.el),
        h(
          "td",
          {},
          s.default_value === null || s.default_value === undefined ? "—" : String(s.default_value),
        ),
        h("td", {}, s.source === "platform" ? status(true, "Platform override") : "Seed default"),
        h("td", { class: "act" }, s.source === "platform" ? resetBtn : null),
      );
    });
    const tableWrap = h(
      "section",
      {
        class: "table-wrap",
        tabindex: "0",
        "aria-label": `${ENGINE_CATEGORY_TITLES[cat] || cat} defaults`,
      },
      h(
        "table",
        {},
        h(
          "thead",
          {},
          h(
            "tr",
            {},
            h("th", { scope: "col" }, "Setting"),
            h("th", { scope: "col" }, "Value"),
            h("th", { scope: "col" }, "Seed default"),
            h("th", { scope: "col" }, "Source"),
            h("th", { scope: "col" }, h("span", { class: "sr-only" }, "Actions")),
          ),
        ),
        h("tbody", {}, ...rows),
      ),
    );
    const catSummary =
      `${items.length} ${plural(items.length, "setting")}` +
      (overriddenCount ? ` · ${overriddenCount} overridden` : "");
    if (window.Collapsible) {
      const col = window.Collapsible.create({
        id: `engine-default-${cat}`,
        page: "owner",
        title: ENGINE_CATEGORY_TITLES[cat] || cat,
        summary: catSummary,
        defaultOpen: catIndex < 2,
        flush: true,
        body: tableWrap,
      });
      sections.push(col.root);
    } else {
      sections.push(
        h(
          "div",
          { class: "panel flush" },
          h("div", { class: "engine-head" }, h("h2", {}, ENGINE_CATEGORY_TITLES[cat] || cat)),
          tableWrap,
        ),
      );
    }
    catIndex += 1;
  }
  const engineWrap = h("div", { class: "engine-groups" }, ...sections);
  const engineBar = window.SaveBar.create({
    host: engineWrap,
    fields: engineFields,
    onSave: async (keys, now) => {
      try {
        await api("/api/owner/engine-defaults", {
          method: "PATCH",
          body: Object.fromEntries(keys.map((key) => [key, now[key]])),
        });
      } catch (err) {
        toast(err.message);
        return false;
      }
      await loadEngineDefaults();
      const one = platEngineLabels?.engineEntry(keys[0])?.name || keys[0];
      toast(keys.length === 1 ? `${one} updated` : `${keys.length} settings updated`);
      return true;
    },
  });
  engineWrap.append(engineBar.el);
  $("#engineDefaultsBox").replaceChildren(engineWrap);
}

window.Validate.bind({
  buttons: $("#engineIntegrationForm button[type=submit]"),
  rules: [{ el: $("#engineIntegrationInput"), label: "Integration source key" }],
});
$("#engineIntegrationForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const raw = $("#engineIntegrationInput").value.trim().toLowerCase();
  if (!raw) return toast("Enter an integration key name");
  const key = raw.startsWith("context_sources.")
    ? raw
    : raw.startsWith("integration:")
      ? `context_sources.${raw}`
      : `context_sources.integration:${raw}`;
  run(
    async () => {
      await api("/api/owner/engine-defaults", {
        method: "PATCH",
        body: { [key]: true },
      });
      $("#engineIntegrationInput").value = "";
      window.Validate.refreshAll();
      await loadEngineDefaults();
    },
    `Registered ${platEngineLabels?.engineEntry(key)?.name || key}`,
  );
});

// --- health board (ZC-06) ------------------------------------------------------------------
async function loadHealth() {
  renderHealth(await api("/api/owner/health"));
}
function renderHealth(data) {
  const r = data.rule;
  $("#healthRule").textContent =
    `Auto-demotion: ${r.threshold} ${plural(r.threshold, "failure")} from at least ${r.min_companies} ${plural(r.min_companies, "company", "companies")} within ${r.window_min} min demote a vendor for ${r.demote_min} min. Manual demotion lasts ${r.manual_demote_min || 30} min.`;
  $("#health tbody").replaceChildren(
    ...data.providers.map((p) =>
      h(
        "tr",
        {},
        h("th", { scope: "row" }, p.name),
        h(
          "td",
          {},
          p.demoted
            ? status(false, `Demoted until ${fmtTime(p.until)}${p.manual ? " (by you)" : ""}`)
            : status(true, "Primary as set"),
          p.reason && p.demoted ? h("small", { class: "kill-note" }, ` ${p.reason}`) : null,
        ),
        h("td", { class: "num" }, String(p.failures_10m)),
        h("td", { class: "num" }, String(p.companies_10m)),
        h("td", { class: "num" }, String(p.failures_24h)),
        h(
          "td",
          { class: "act" },
          p.demoted
            ? btn("Restore", () =>
                run(async () => {
                  renderHealth(await api(`/api/owner/health/${p.id}/demote`, { method: "DELETE" }));
                }, `${p.name} restored`),
              )
            : btn(
                "Demote 30 min",
                async () => {
                  if (
                    !(await confirmAction({
                      title: `Demote ${p.name} for 30 minutes?`,
                      body: `Calls will skip ${p.name} and use backup providers for 30 minutes.`,
                      blast: "Affects: every company · apps follow within 10 minutes.",
                      confirmLabel: "Demote 30 min",
                    }))
                  )
                    return;
                  await run(async () => {
                    renderHealth(
                      await api(`/api/owner/health/${p.id}/demote`, {
                        method: "POST",
                        body: { minutes: 30 },
                      }),
                    );
                  }, `${p.name} demoted; apps follow within 10 minutes`);
                },
                "danger",
              ),
        ),
      ),
    ),
  );
}

// --- Zoho clients (ZC-01) ------------------------------------------------------------------
// The override's company picker is the shared searchable selector (SS-203, D5).
const ovrCompanySel = window.SearchSelect.create({
  id: "ovrCompany",
  label: "Company",
  placeholder: "Search companies…",
});
$("#ovrCompanyHost").append(ovrCompanySel.el);
async function loadZohoClients() {
  renderZohoClients(await api("/api/owner/zoho/clients"));
  ownerCompanies = (await api("/api/owner/companies")).companies;
  ovrCompanySel.setOptions(ownerCompanies.map((c) => ({ value: c.id, label: c.name })));
  window.Validate.refreshAll();
}
// owner.js no longer provides a table helper, so the two register lists build their own.
const registerTable = (head, rows) =>
  h(
    "div",
    { class: "table-wrap" },
    h(
      "table",
      {},
      h("thead", {}, h("tr", {}, ...head.map((t) => h("th", { scope: "col" }, t)))),
      h("tbody", {}, ...rows.map((r) => h("tr", {}, ...r.map((c) => h("td", {}, c))))),
    ),
  );
const emptyWithAction = (text, actionLabel, focusId) =>
  h(
    "p",
    { class: "empty" },
    `${text} `,
    btn(
      actionLabel,
      () => {
        const target = $(`#${focusId}`);
        if (target) {
          window.Collapsible?.openContaining?.(target);
          target.focus();
        }
      },
      "ghost",
    ),
  );
function renderZohoClients(z) {
  window.Collapsible?.setSummary(
    "zoho-main",
    z.platform.configured ? `Configured (${z.platform.dc ?? "—"})` : "Not configured",
    "owner",
  );
  window.Collapsible?.setSummary(
    "zoho-dc-list",
    `${z.dc_clients.length} ${plural(z.dc_clients.length, "data centre")}`,
    "owner",
  );
  window.Collapsible?.setSummary(
    "zoho-ovr-list",
    `${z.overrides.length} ${plural(z.overrides.length, "override")}`,
    "owner",
  );
  $("#zohoMain").textContent = z.platform.configured
    ? `Client ID ends ${z.platform.client_id_ends ?? "…"} · main data centre ${z.platform.dc ?? "—"} · saved ${fmtTime(z.platform.updated_at)}`
    : "No main client yet (Account › Zoho OAuth client).";
  $("#dcList").replaceChildren(
    z.dc_clients.length
      ? registerTable(
          ["Data centre", "Client ID", "Saved", ""],
          z.dc_clients.map((c) => [
            c.dc,
            `ends ${c.client_id_ends}`,
            fmtTime(c.updated_at),
            btn(
              "Remove",
              async () => {
                if (
                  !(await confirmAction({
                    title: `Remove Zoho ${c.dc} client secret?`,
                    body: `Companies in the ${c.dc} data centre will lose Zoho refresh until a secret is saved again.`,
                    blast: `Affects: all companies on Zoho ${c.dc}.`,
                    confirmLabel: "Remove secret",
                  }))
                )
                  return;
                await run(async () => {
                  renderZohoClients(
                    await api(`/api/owner/zoho/clients/${c.dc}`, { method: "DELETE" }),
                  );
                }, `${c.dc} removed`);
              },
              "danger",
            ),
          ]),
        )
      : emptyWithAction(
          "No per-data-centre secrets yet, so the main client's secret is used in every data centre. Save a per-DC secret above to add one.",
          "Go to the form",
          "dcId",
        ),
  );
  $("#ovrList").replaceChildren(
    z.overrides.length
      ? registerTable(
          ["Company", "Data centre", "Client ID", "Saved", ""],
          z.overrides.map((o) => [
            o.company,
            o.dc,
            `ends ${o.client_id_ends}`,
            fmtTime(o.updated_at),
            btn(
              "Remove",
              async () => {
                if (
                  !(await confirmAction({
                    title: `Remove Zoho override for ${o.company}?`,
                    body: `${o.company} will revert to the platform Zoho client and users may need to reconnect.`,
                    blast: `Affects: ${o.company}.`,
                    confirmLabel: "Remove override",
                  }))
                )
                  return;
                await run(async () => {
                  renderZohoClients(
                    await api(`/api/owner/companies/${o.company_id}/zoho-client`, {
                      method: "DELETE",
                    }),
                  );
                }, `${o.company} uses the AGN client again`);
              },
              "danger",
            ),
          ]),
        )
      : emptyWithAction(
          "No company overrides yet, so every company uses the AGN client. Save a company override above to give one company its own Zoho app.",
          "Go to the form",
          "ovrCompany",
        ),
  );
}
window.Validate.bind({
  buttons: $("#dcForm button[type=submit]"),
  rules: [
    { el: $("#dcId"), label: "Client ID" },
    { el: $("#dcSecret"), label: "Client secret" },
  ],
});
$("#dcForm").addEventListener("submit", (e) => {
  e.preventDefault();
  run(async () => {
    renderZohoClients(
      await api(`/api/owner/zoho/clients/${$("#dcDc").value}`, {
        method: "PUT",
        body: { client_id: $("#dcId").value, client_secret: $("#dcSecret").value },
      }),
    );
    $("#dcSecret").value = "";
    $("#dcId").value = "";
    window.Validate.refreshAll();
  }, "Saved");
});
window.Validate.bind({
  buttons: $("#ovrForm button[type=submit]"),
  rules: [
    { value: () => ovrCompanySel.getValue(), label: "Company" },
    { el: $("#ovrId"), label: "Client ID" },
    { el: $("#ovrSecret"), label: "Client secret" },
  ],
});
$("#ovrForm").addEventListener("submit", (e) => {
  e.preventDefault();
  run(async () => {
    renderZohoClients(
      await api(`/api/owner/companies/${ovrCompanySel.getValue()}/zoho-client`, {
        method: "PUT",
        body: {
          client_id: $("#ovrId").value,
          client_secret: $("#ovrSecret").value,
          dc: $("#ovrDc").value,
        },
      }),
    );
    $("#ovrSecret").value = "";
    $("#ovrId").value = "";
    window.Validate.refreshAll();
  }, "Override saved");
});

// --- sign-up queue (ZC-10) -----------------------------------------------------------------
let hookHasSecret = false;
const hookPostUrl = () => `${location.origin}/hooks/zoho-forms/signup`;
// D-147: the toast says what really happened to the first admin's invite.
function inviteToast(s, invite, approving) {
  const done = approving ? `${s.company} approved` : s.company;
  if (invite === "sent") return `${done}: invite sent to ${s.email}`;
  if (invite === "no_mailbox")
    return `${done}: no invite sent, because no platform mailbox is set up (Account › Email)`;
  if (invite === "failed")
    return `${done}: the invite email failed; press Send invite to try again`;
  if (!approving) return `${s.company}: the invite already went out`;
  return `${done}: calls use AGN's providers now`;
}
function approveSignup(s, approving) {
  return run(async () => {
    const r = await api(`/api/owner/signups/${s.id}/approve`, { method: "POST", body: {} });
    await loadSignups();
    toast(inviteToast(s, r.invite, approving));
  });
}
async function loadSignups() {
  const data = await api("/api/owner/signups");
  $("#signupMailbox").hidden = data.mailbox !== false;
  $("#hookUrl").textContent = hookPostUrl();
  hookHasSecret = Boolean(data.secret_set_at);
  const testBtn = $("#hookTest");
  testBtn.disabled = !data.secret_set_at;
  testBtn.title = data.secret_set_at
    ? ""
    : "Make a webhook secret first: without one the webhook refuses every sign-up.";
  $("#hookState").textContent = data.secret_set_at
    ? `Secret set ${fmtTime(data.secret_set_at)}. It is shown only once; make a new one if it is lost.`
    : "No secret yet: the webhook refuses every sign-up until you make one.";
  const refEl = $("#hookRefused");
  if (refEl) {
    if (data.refused_count > 0) {
      refEl.hidden = false;
      refEl.textContent = `Refused sign-up attempts (missing or wrong secret): ${data.refused_count}${data.refused_last_at ? ` · last ${fmtWhen(data.refused_last_at)}` : ""}.`;
    } else {
      refEl.hidden = true;
    }
  }
  $("#signups tbody").replaceChildren(
    ...(data.signups.length
      ? data.signups.map((s) =>
          h(
            "tr",
            {},
            h("td", {}, fmtWhen(s.created_at)),
            h("th", { scope: "row" }, s.company),
            h("td", {}, s.name, h("br"), h("small", {}, s.email)),
            h(
              "td",
              {},
              s.status === "trial" || s.status === "active"
                ? status(
                    true,
                    s.status === "trial" ? `Trial to ${fmtTime(s.trial_ends_at)}` : "Active",
                  )
                : status(false, s.status === "deleted" ? "Deleted" : "Suspended"),
            ),
            h(
              "td",
              {},
              s.invited_at ? `Invite sent ${fmtWhen(s.invited_at)}` : "No invite sent",
              h("br"),
              s.approved_at
                ? h("small", {}, `Approved ${fmtWhen(s.approved_at)}`)
                : h("small", {}, "Waiting: no AGN keys until approved"),
            ),
            h(
              "td",
              { class: "act" },
              s.company_id && !s.approved_at
                ? btn("Approve", () => approveSignup(s, true), "primary")
                : null,
              // D-147: an approved sign-up whose invite did not go out (no mailbox, or the send
              // failed) gets its own retry; the same endpoint keeps the first approval time.
              s.company_id && s.approved_at && !s.invited_at && s.status !== "deleted"
                ? btn("Send invite", () => approveSignup(s, false))
                : null,
              s.company_id
                ? btn(s.status === "suspended" ? "Restore" : "Suspend", async () => {
                    const suspending = s.status !== "suspended";
                    if (
                      suspending &&
                      !(await confirmAction({
                        title: `Suspend ${s.company}?`,
                        body: "Live calls are blocked immediately; sign-in and history stay available.",
                        blast: `Affects: all users at ${s.company}.`,
                        confirmLabel: "Suspend company",
                      }))
                    )
                      return;
                    await run(
                      async () => {
                        await api(`/api/owner/companies/${s.company_id}`, {
                          method: "PATCH",
                          body: { suspended: suspending },
                        });
                        await loadSignups();
                      },
                      suspending ? "Suspended: calls are blocked" : "Restored",
                    );
                  })
                : null,
              s.company_id
                ? btn(
                    "Delete",
                    async () => {
                      if (
                        !(await confirmAction({
                          title: `Delete ${s.company}?`,
                          body: "Permanently deletes this company, its users, devices, calls, and settings. This cannot be undone.",
                          blast: `Affects: ${s.company} · irreversible.`,
                          confirmLabel: "Delete company",
                          requireText: s.company,
                        }))
                      )
                        return;
                      await run(async () => {
                        await api(
                          `/api/owner/companies/${s.company_id}?confirm=${encodeURIComponent(s.company)}`,
                          { method: "DELETE" },
                        );
                        await loadSignups();
                      }, "Deleted");
                    },
                    "danger",
                  )
                : null,
            ),
          ),
        )
      : [h("tr", {}, h("td", { colspan: 6, class: "empty" }, "No sign-ups yet."))]),
  );
}
const copyHook = (selector, what) =>
  navigator.clipboard?.writeText($(selector).textContent).then(
    () => toast(`${what} copied`),
    () => toast("Select the text and copy it"),
  );
function hideHookSecret() {
  $("#hookSecretValue").textContent = "";
  $("#hookSecretArea").hidden = true;
}
$("#hookCopyUrl").addEventListener("click", () => copyHook("#hookSecretUrl", "POST URL"));
$("#hookCopyHeader").addEventListener("click", () => copyHook("#hookSecretHeader", "Header name"));
$("#hookCopyValue").addEventListener("click", () => copyHook("#hookSecretValue", "Header value"));
$("#hookSecretDone").addEventListener("click", hideHookSecret);
$("#hookRotate").addEventListener("click", async () => {
  if (
    hookHasSecret &&
    !(await confirmAction({
      title: "Rotate the sign-up secret?",
      body: "The old secret stops working immediately; update Zoho Forms with the new one.",
      blast: "Affects: the live Zoho Forms sign-up webhook until it is updated.",
      confirmLabel: "Make new secret",
    }))
  )
    return;
  await run(async () => {
    const r = await api("/api/owner/signups/secret", { method: "POST", body: {} });
    $("#hookSecretUrl").textContent = hookPostUrl();
    $("#hookSecretHeader").textContent = r.header;
    $("#hookSecretValue").textContent = r.secret;
    $("#hookSecretArea").hidden = false;
    await loadSignups();
  });
});
$("#hookTest")?.addEventListener("click", () =>
  run(async () => {
    await api("/api/owner/signups/test", { method: "POST", body: {} });
    await loadSignups();
  }, "Test sign-up added to the queue"),
);

// --- routing job (ZC-05) ---------------------------------------------------------------------
const JOB_STATE = {
  cap_unset: ["bad", "Off · Set a monthly cap to enable"],
  waiting_golden: ["bad", "Waiting for golden calls"],
  ready: ["ok", "Ready · runs weekly"],
};
async function loadRoutingJob() {
  await companyOptions($("#routingDemo"), true);
  renderRoutingJob(await api("/api/owner/routing-job"));
}
function renderRoutingJob(s) {
  const [tone, text] = JOB_STATE[s.status] || ["bad", s.status];
  const lines = [
    h("h2", {}, "State"),
    h("p", {}, h("span", { class: `status ${tone}` }, text)),
    h(
      "p",
      { class: "note" },
      s.monthly_cap_usd === null
        ? "Monthly cap: not set. Nothing runs and nothing is spent."
        : `Monthly cap: ${s.monthly_cap_usd.toFixed(2)} USD · spent this month: ${s.spent_usd.toFixed(2)} USD`,
    ),
  ];
  if (s.status === "waiting_golden")
    lines.push(
      h(
        "p",
        { class: "note" },
        "The job is built and tested on the synthetic calls; it benchmarks real models only on recorded golden calls (P0.5), which do not exist yet.",
      ),
    );
  for (const c of s.canaries)
    lines.push(
      h(
        "p",
        {},
        `Canary on ${c.stage}: ${c.provider_id}/${c.model} since ${fmtWhen(c.since)} (benchmark p95 ${c.bench_p95} ms)`,
      ),
    );
  $("#routingJobState").replaceChildren(...lines);
  $("#routingCap").value = s.monthly_cap_usd ?? "";
  $("#routingDemo").value = s.demo_company_id ?? "";
  $("#routingRuns tbody").replaceChildren(
    ...(s.runs.length
      ? s.runs.map((r) =>
          h(
            "tr",
            {},
            h("td", {}, fmtWhen(r.at)),
            h("td", {}, r.status),
            h("td", {}, r.source),
            h(
              "td",
              {},
              r.detail
                .map((d) => `${d.stage}: ${d.staged || d.canary || d.result || ""}`)
                .join("; ") || "—",
            ),
          ),
        )
      : [h("tr", {}, h("td", { colspan: "4" }, "No runs yet."))]),
  );
}
const saveRoutingJob = (body) =>
  run(async () => {
    renderRoutingJob(await api("/api/owner/routing-job", { method: "PUT", body }));
  }, "Routing job saved");
$("#routingJobSave").addEventListener("click", () => {
  const raw = $("#routingCap").value.trim();
  const body = { demo_company_id: $("#routingDemo").value || null };
  if (raw) body.monthly_cap_usd = Number(raw);
  return saveRoutingJob(body);
});
$("#routingCapClear").addEventListener("click", () => saveRoutingJob({ monthly_cap_usd: null }));
$("#routingToSpend")?.addEventListener("click", () => show("spend"));
$("#signupToMailbox")?.addEventListener("click", async () => {
  await show("account");
  window.Collapsible?.openSection("account-smtp");
  $("#smtpHost")?.focus();
});

// --- spend (ZC-12) -------------------------------------------------------------------------
const SPEND_STATE = {
  cap_not_set: ["warn", "No guardrail — set a cap"],
  ok: ["ok", "Under 80 %"],
  alert: ["warn", "Over 80 % · owner alerted"],
  capped: ["bad", "Cap reached · AGN keys withheld"],
};
async function loadSpend() {
  const data = await api("/api/owner/spend");
  const policyEl = $("#spendPolicy p");
  if (policyEl && data.at_cap_behaviour) policyEl.textContent = data.at_cap_behaviour;
  const priceNote = `Prices from seed table, checked ${data.checked} — not a vendor bill`;
  $("#spendNote").textContent =
    `Estimates from seed/models/prices.yaml (checked ${data.checked}); not a vendor bill. Stages a company runs on its own keys (BYO) are not counted.`;
  $("#spendScope").textContent = `Platform keys only — BYO stages not counted. ${priceNote}.`;
  const jobCap =
    data.routing_job_cap_usd === null || data.routing_job_cap_usd === undefined
      ? "not set"
      : `${Number(data.routing_job_cap_usd).toFixed(2)} USD`;
  $("#spendCapNote").textContent =
    `Company monthly spend cap — separate from the routing-job budget cap (${jobCap}, set under Routing job).`;
  const spendSum = data.companies.reduce((a, c) => a + c.spend_usd, 0);
  const capped = data.companies.filter((c) => c.cap_usd !== null);
  const capSum = capped.reduce((a, c) => a + c.cap_usd, 0);
  $("#spend tfoot").replaceChildren(
    h(
      "tr",
      {},
      h("th", { scope: "row" }, "Total"),
      h(
        "td",
        { class: "num" },
        `${spendSum.toFixed(2)} USD`,
        h("small", { class: "ss-muted" }, ` platform keys · prices checked ${data.checked}`),
      ),
      h(
        "td",
        { class: "num" },
        `${capSum.toFixed(2)} USD`,
        h(
          "small",
          { class: "ss-muted" },
          ` ${capped.length} of ${data.companies.length} have a cap`,
        ),
      ),
      h("td", {}),
      h("td", {}),
      h("td", {}),
    ),
  );
  $("#spend tbody").replaceChildren(
    ...data.companies.map((c) => {
      const input = h("input", {
        type: "number",
        min: "1",
        step: "1",
        inputmode: "decimal",
        "aria-label": `New company monthly spend cap for ${c.name}`,
        placeholder: c.cap_usd === null ? "Not set" : String(c.cap_usd),
      });
      const [tone, text] = SPEND_STATE[c.status];
      const pctNum = c.ratio === null ? null : Math.min(100, Math.round(c.ratio * 100));
      const pct = c.ratio === null ? "" : ` · ${Math.round(c.ratio * 100)} %`;
      const bar = (() => {
        if (pctNum === null) return null;
        const fill = h("div", { class: `fill ${tone === "ok" ? "" : tone}` });
        fill.style.width = `${pctNum}%`;
        return h("div", { class: "minibar" }, h("div", { class: "track" }, fill));
      })();
      const put = (cap) =>
        run(
          async () => {
            await api(`/api/owner/companies/${c.id}/spend-cap`, {
              method: "PUT",
              body: { cap_usd: cap },
            });
            await loadSpend();
          },
          cap === null ? `${c.name}: cap removed` : `${c.name}: cap saved`,
        );
      const row = h(
        "tr",
        {},
        h("th", { scope: "row" }, c.name),
        h("td", { class: "num" }, `${c.spend_usd.toFixed(2)} USD`),
        h("td", { class: "num" }, c.cap_usd === null ? "—" : `${c.cap_usd.toFixed(2)} USD`),
        h("td", {}, h("span", { class: `status ${tone}` }, text + pct), bar),
        h("td", {}, input),
        h(
          "td",
          { class: "act" },
          btn(
            "Set cap",
            () =>
              input.value.trim() ? put(Number(input.value)) : toast("Enter a cap in US dollars"),
            "primary",
          ),
          c.cap_usd === null
            ? null
            : btn("Remove cap", async () => {
                if (
                  !(await confirmAction({
                    title: `Remove the monthly spend cap for ${c.name}?`,
                    body: "Calls will continue with no spend guardrail.",
                    confirmLabel: "Remove cap",
                  }))
                )
                  return;
                await put(null);
              }),
        ),
      );
      window.Validate.bind({
        buttons: [...row.querySelectorAll(".act button")].filter(
          (b) => b.textContent === "Set cap",
        ),
        after: input,
        rules: [{ el: input, label: "Monthly cap" }],
      });
      return row;
    }),
  );
}

function initPlatformCollapsibles() {
  if (!window.Collapsible) return;
  window.Collapsible.enhance($("#providersKeysPanel"), {
    id: "providers-keys",
    page: "owner",
    title: "Provider keys",
    defaultOpen: true,
    flush: true,
    summary: "Platform API keys",
  });
  window.Collapsible.enhance($("#byoPanel"), {
    id: "providers-byo",
    page: "owner",
    defaultOpen: false,
    summary: "Companies with BYO",
  });
  window.Collapsible.enhance($("#promptForm"), {
    id: "prompt-editor",
    page: "owner",
    defaultOpen: true,
    summary: "Edit prompt and company mode",
  });
  window.Collapsible.enhance($("#promptVersionsPanel"), {
    id: "prompt-versions",
    page: "owner",
    title: "Version history",
    defaultOpen: true,
    flush: true,
    summary: "Prompt versions",
  });
  window.Collapsible.enhance($("#engineIntegrationForm"), {
    id: "engine-add-integration",
    page: "owner",
    defaultOpen: false,
    summary: "Register a custom context source",
  });
  window.Collapsible.enhance($("#zohoMainPanel"), {
    id: "zoho-main",
    page: "owner",
    defaultOpen: true,
    summary: "Platform Zoho OAuth client",
  });
  window.Collapsible.enhance($("#dcForm"), {
    id: "zoho-dc-form",
    page: "owner",
    defaultOpen: false,
    summary: "Add or update regional secret",
  });
  window.Collapsible.enhance($("#dcListPanel"), {
    id: "zoho-dc-list",
    page: "owner",
    defaultOpen: false,
    summary: "0 data centres",
  });
  window.Collapsible.enhance($("#ovrForm"), {
    id: "zoho-ovr-form",
    page: "owner",
    defaultOpen: false,
    summary: "Company-specific Zoho app",
  });
  window.Collapsible.enhance($("#ovrListPanel"), {
    id: "zoho-ovr-list",
    page: "owner",
    defaultOpen: false,
    summary: "0 overrides",
  });
}

initPlatformCollapsibles();

window.platformViews = {
  providers: loadProviders,
  routingjob: loadRoutingJob,
  spend: loadSpend,
  routing: loadRouting,
  prompts: loadPrompts,
  engine: loadEngineDefaults,
  health: loadHealth,
  zoho: loadZohoClients,
  signups: loadSignups,
};
