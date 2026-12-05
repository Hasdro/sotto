// Shared per-user override (SS-203): company picker + user selector + mode select + a list of
// the current overrides with a delete control. Used by Call logs and Local models. Needs
// selector.js loaded first. The request shape is the one the server already takes:
// { company_id, user_id, [feature_id], enabled: true | false | null }.

const MODES = [
  { value: "inherit", label: "Inherit company" },
  { value: "on", label: "Force on" },
  { value: "off", label: "Force off" },
];

function modeToEnabled(mode) {
  if (mode === "on") return true;
  if (mode === "off") return false;
  return null;
}

function enabledToMode(enabled) {
  return enabled ? "on" : "off";
}

function stateLabel(enabled) {
  return enabled ? "Forced ON" : "Forced OFF";
}

function buildBody({ company_id, user_id, mode, feature_id }) {
  const body = { company_id, user_id };
  if (feature_id) body.feature_id = feature_id;
  body.enabled = modeToEnabled(mode);
  return body;
}

// ctx: { companyName, users: { [userId]: { name, email } }, featureLabel? }.
// Never returns the raw user id: a user that no longer exists reads "Removed user".
function describeOverride(o, ctx) {
  const u = ctx.users?.[o.user_id];
  const who = u ? u.name || u.email || "Unnamed user" : "Removed user";
  const parts = [];
  if (u?.name && u.email) parts.push(u.email);
  parts.push(ctx.companyName || "Unknown company");
  if (ctx.featureLabel) parts.push(ctx.featureLabel);
  return { who, detail: parts.join(" · "), state: stateLabel(o.enabled) };
}

function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (k === "class") n.className = v;
    else n.setAttribute(k, v === true ? "" : String(v));
  }
  for (const kid of kids.flat()) {
    if (kid !== null && kid !== undefined) n.append(kid instanceof Node ? kid : String(kid));
  }
  return n;
}

// cfg: { root, idPrefix, post(body) -> Promise, loadCompany(id) -> Promise<{users}>,
//        features?: [{value,label}], onChanged(message), onError(message) }
// Returns { update({ companies: [{id,name}], overrides }) }.
function create(cfg) {
  const p = cfg.idPrefix;
  const usersByCompany = new Map();
  let companies = [];
  let overrides = [];
  let seq = 0;

  const company = window.SearchSelect.create({
    id: `${p}Company`,
    label: "Company",
    placeholder: "Search companies…",
    onChange: () => void loadUsers(false),
  });
  const user = window.SearchSelect.create({
    id: `${p}User`,
    label: "User",
    placeholder: "Search users by name or email…",
  });
  user.setDisabled(true);
  const feature = cfg.features
    ? el(
        "select",
        { id: `${p}Feature`, name: "feature_id" },
        cfg.features.map((f) => el("option", { value: f.value }, f.label)),
      )
    : null;
  const mode = el(
    "select",
    { id: `${p}Mode`, name: "mode" },
    MODES.map((m) => el("option", { value: m.value }, m.label)),
  );
  const save = el("button", { type: "submit", class: "primary" }, "Save user override");
  const hint = el("span", { class: "field-hint" });
  const listEl = el("div", { class: "override-list" });
  const form = el(
    "form",
    { class: "override-form" },
    el("label", { for: company.input.id }, "Company"),
    company.el,
    el("label", { for: user.input.id }, "User"),
    user.el,
    feature ? el("label", { for: feature.id }, "Feature") : null,
    feature,
    el("label", { for: mode.id }, "Override"),
    mode,
    el("p", {}, save, " ", hint),
  );
  cfg.root.replaceChildren(form, listEl);

  const syncSave = () => {
    const missing = !company.getValue() ? "Company" : !user.getValue() ? "User" : "";
    save.disabled = !!missing;
    hint.textContent = missing ? `${missing} is required` : "";
  };
  form.addEventListener("change", syncSave);
  syncSave();

  async function usersOf(companyId) {
    if (!usersByCompany.has(companyId)) {
      const data = await cfg.loadCompany(companyId);
      const map = {};
      for (const u of data.users || []) map[u.id] = { name: u.name || "", email: u.email || "" };
      usersByCompany.set(companyId, map);
    }
    return usersByCompany.get(companyId);
  }

  async function loadUsers(keep) {
    const id = company.getValue();
    const mine = ++seq;
    if (!keep) user.setOptions([], false);
    // Stays disabled until this company's users have arrived, so a search never runs on [].
    user.setDisabled(!id || !keep);
    syncSave();
    if (!id) return;
    try {
      const map = await usersOf(id);
      if (mine !== seq) return;
      user.setOptions(
        Object.entries(map).map(([uid, u]) => ({
          value: uid,
          label: u.name || u.email || "Unnamed user",
          description: u.name ? u.email : "",
        })),
        keep,
      );
      user.setDisabled(false);
    } catch (err) {
      cfg.onError?.(err.message);
    }
    syncSave();
  }

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (save.disabled) return;
    try {
      await cfg.post(
        buildBody({
          company_id: company.getValue(),
          user_id: user.getValue(),
          mode: mode.value,
          feature_id: feature ? feature.value : "",
        }),
      );
      usersByCompany.clear();
      cfg.onChanged?.("User override updated.");
    } catch (err) {
      cfg.onError?.(err.message);
    }
  });

  async function renderList() {
    const names = new Map(companies.map((c) => [c.id, c.name]));
    const ids = [...new Set(overrides.map((o) => o.company_id))];
    await Promise.all(ids.map((id) => usersOf(id).catch(() => ({}))));
    const featureLabels = new Map((cfg.features || []).map((f) => [f.value, f.label]));
    if (!overrides.length) {
      listEl.replaceChildren(el("p", { class: "note" }, "No per-user overrides yet."));
      return;
    }
    listEl.replaceChildren(
      el(
        "p",
        { class: "note" },
        "Remove override deletes the override: the user follows the company setting again.",
      ),
      ...overrides.map((o) => {
        const d = describeOverride(o, {
          companyName: names.get(o.company_id),
          users: usersByCompany.get(o.company_id),
          featureLabel: o.feature_id ? featureLabels.get(o.feature_id) : "",
        });
        const del = el(
          "button",
          {
            type: "button",
            class: "ghost",
            "aria-label": `Remove override for ${d.who}`,
            title: "Deletes this override. The user follows the company setting again.",
            onclick: async () => {
              try {
                await cfg.post(
                  buildBody({
                    company_id: o.company_id,
                    user_id: o.user_id,
                    mode: "inherit",
                    feature_id: o.feature_id && cfg.features ? o.feature_id : "",
                  }),
                );
                usersByCompany.clear();
                cfg.onChanged?.(`Override removed for ${d.who}.`);
              } catch (err) {
                cfg.onError?.(err.message);
              }
            },
          },
          "Remove override",
        );
        return el(
          "div",
          { class: "row override-row" },
          el("span", { class: "override-who" }, el("strong", {}, d.who), el("br"), d.detail),
          el("span", {}, d.state),
          del,
        );
      }),
    );
  }

  return {
    async update(data) {
      companies = data.companies || [];
      overrides = data.overrides || [];
      company.setOptions(
        companies.map((c) => ({ value: c.id, label: c.name })),
        true,
      );
      if (!company.getValue() && companies.length === 1) company.setValue(companies[0].id);
      await loadUsers(true);
      await renderList();
    },
  };
}

if (typeof window === "object") window.UserOverride = { create };
if (typeof module === "object" && module.exports)
  module.exports = { modeToEnabled, enabledToMode, stateLabel, buildBody, describeOverride, MODES };
