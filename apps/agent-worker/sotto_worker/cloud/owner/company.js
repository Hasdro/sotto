// Company profile (round 2, D-078): one page per company, opened in a new tab from Companies.
// Same origin, same owner sign-in. Plain JS, no build step, strict CSP (no inline code).

const id = new URLSearchParams(location.search).get("id");
let c = null;

// Round 3 (D-092): tile state. Each integration/model status is "ok" | "warn" | "bad" | null
// (null = not known yet). renderTiles() rebuilds the tile grid from c + tileState.
const tileState = {
  gallabox: null,
  webhook: null,
  orgSmtp: null,
  agn: null,
  sender: null,
  models: null, // {status, stages, companyRoutes, unavailable}
  engine: null, // {total, customized}
};

const fmtNum = (n) => (n === null || n === undefined ? "—" : Number(n).toLocaleString());
const fmtWhen = fmtTimeWithAgo;

api.onUnauthorized = () => {
  $("#signedOut").hidden = false;
  $("#page").hidden = true;
  return true;
};

function table(head, rows) {
  if (!rows.length) return h("p", { class: "empty" }, "None yet.");
  return h(
    "div",
    { class: "table-wrap" },
    h(
      "table",
      {},
      h(
        "thead",
        {},
        h(
          "tr",
          {},
          head.map((t) => h("th", {}, t)),
        ),
      ),
      h(
        "tbody",
        {},
        rows.map((r) =>
          h(
            "tr",
            {},
            r.map((cell) => h("td", {}, cell)),
          ),
        ),
      ),
    ),
  );
}
function showSecret(title, value) {
  $("#sTitle").textContent = title;
  $("#sValue").textContent = value;
  $("#secretDialog").showModal();
}
$("#sDone").addEventListener("click", () => {
  $("#sValue").textContent = "";
  $("#secretDialog").close();
});
$("#sCopy").addEventListener("click", () =>
  navigator.clipboard?.writeText($("#sValue").textContent).then(
    () => toast("Copied"),
    () => toast("Select the text and copy it"),
  ),
);

// --- tiles (D-092): one tile per section; a tile scrolls to its section (SS-308) -------------
const ENGINE_TITLE = "Live AI & Engine (company overrides)";
const SECTIONS = {
  plan: { title: "Plan", sec: "sec-plan" },
  users: { title: "Users", sec: "sec-users" },
  integrations: { title: "Integrations", sec: "sec-integrations" },
  models: { title: "Models", sec: "sec-models" },
  engine: { title: ENGINE_TITLE, sec: "sec-engine" },
  devices: { title: "Devices", sec: "sec-devices" },
  calls: { title: "Recent calls", sec: "sec-calls" },
  audit: { title: "Audit", sec: "sec-audit" },
  danger: { title: "Danger zone", sec: "sec-danger" },
};
function tileSummary(key) {
  switch (key) {
    case "plan":
      return {
        dot: c.suspended ? "bad" : c.status === "trial" ? "warn" : "ok",
        head: c.plan,
        sub:
          c.days_left !== null
            ? `${c.days_left} ${plural(c.days_left, "day", "days")} left`
            : `${c.seats_used} / ${c.seats} seats`,
      };
    case "users":
      return {
        dot: "neutral",
        head: String(c.users.length),
        sub: plural(c.users.length, "user"),
      };
    case "integrations": {
      const parts = [
        tileState.gallabox,
        tileState.webhook,
        tileState.orgSmtp,
        tileState.agn,
        tileState.sender,
      ];
      const known = parts.filter((s) => s !== null);
      const done = parts.filter((s) => s === "ok" || s === "warn").length;
      const bad = known.some((s) => s === "bad");
      if (known.length < 5)
        return {
          dot: bad ? "bad" : "neutral",
          head: "Checking…",
          sub: `${known.length} of 5 checked so far`,
        };
      return {
        dot: bad ? "bad" : done === 5 ? "ok" : "warn",
        head: `${done} of 5`,
        sub: "integrations set up",
      };
    }
    case "models": {
      const m = tileState.models;
      if (!m) return { dot: "neutral", head: "—", sub: "per-company routes" };
      return {
        dot: m.unavailable ? "bad" : m.companyRoutes ? "ok" : "neutral",
        head: `${m.companyRoutes} of ${m.stages} custom`,
        sub: m.unavailable
          ? `${m.unavailable} ${plural(m.unavailable, "model")} unavailable`
          : "stages",
      };
    }
    case "engine": {
      const eng = tileState.engine;
      if (!eng) return { dot: "neutral", head: "—", sub: "engine settings" };
      return {
        dot: eng.customized ? "ok" : "neutral",
        head: eng.customized ? `${eng.customized} differ` : "Same as platform",
        sub: eng.customized
          ? `from platform, of ${eng.total} ${plural(eng.total, "setting")}`
          : `${eng.total} ${plural(eng.total, "setting")}`,
      };
    }
    case "devices":
      return {
        dot: "neutral",
        head: String(c.devices.length),
        sub: plural(c.devices.length, "device"),
      };
    case "calls":
      return {
        dot: "neutral",
        head: String(c.calls.length),
        sub: plural(c.calls.length, "recent call"),
      };
    case "audit":
      return { dot: "neutral", head: String(c.audit.length), sub: "audit entries" };
    case "danger":
      return { dot: "neutral", head: "Delete", sub: "company and all its data" };
    default:
      return { dot: "neutral", head: "—", sub: "" };
  }
}
// --- collapsible sections (D-163) -----------------------------------------------------------
// Every #sec-* panel folds into a remembered section (collapsible.js) whose closed summary is
// its tile's line. Plan and Users start open; a tile, a section link or a #sec-* address opens
// its section before scrolling to it.
const FOLD_OPEN = new Set(["sec-plan", "sec-users"]);
function foldLine(key) {
  const s = tileSummary(key);
  const parts = [s.head, s.sub].filter((x) => x && x !== "—");
  // "12 devices", "0 of 11 custom stages", but "trial · 14 days left".
  return parts.join(/^\d/.test(String(s.head)) ? " " : " · ");
}
function foldSections() {
  const C = window.Collapsible;
  if (!C || !c) return;
  for (const key of Object.keys(SECTIONS)) {
    const el = document.getElementById(SECTIONS[key].sec);
    if (!el) continue;
    C.enhance(el, {
      id: SECTIONS[key].sec,
      page: "company",
      summary: foldLine(key),
      defaultOpen: FOLD_OPEN.has(SECTIONS[key].sec),
    });
  }
  C.resolveOwner();
}
function renderTiles() {
  if (!c) return;
  for (const key of Object.keys(SECTIONS)) {
    window.Collapsible?.setSummary(SECTIONS[key].sec, foldLine(key), "company");
  }
  $("#tiles").replaceChildren(
    ...Object.keys(SECTIONS).map((key) => {
      const s = tileSummary(key);
      return h(
        "li",
        {},
        h(
          "button",
          {
            type: "button",
            class: "tile",
            onclick: () => goToSection(SECTIONS[key].sec),
            "aria-label": `${SECTIONS[key].title}: ${s.head}, ${s.sub}`,
          },
          // The spaces keep the words apart in the visible text that the name must contain
          // (WCAG 2.5.3); the grid does not render them.
          h("span", { class: `tile-dot ${s.dot}` }),
          h("span", { class: "tile-title" }, SECTIONS[key].title),
          " ",
          h("span", { class: "tile-head" }, s.head),
          " ",
          h("span", { class: "tile-sub" }, s.sub),
        ),
      );
    }),
  );
  renderRollup();
}
function renderRollup() {
  const parts = [
    tileState.gallabox,
    tileState.webhook,
    tileState.orgSmtp,
    tileState.agn,
    tileState.sender,
  ];
  const known = parts.filter((s) => s !== null).length;
  if (!known) {
    $("#intRollup").textContent =
      "Checking integrations… the count updates as each check finishes.";
    return;
  }
  if (known < 5) {
    $("#intRollup").textContent =
      `Checking integrations… (${known} of 5 checked so far; the count updates as each check finishes)`;
    return;
  }
  const done = parts.filter((s) => s === "ok" || s === "warn").length;
  $("#intRollup").textContent = `Integrations: ${done} of 5 set up.`;
}
// --- one navigation system (SS-308) --------------------------------------------------------
// Section links and summary cards both go through goToSection(): it writes the #sec-* hash and
// marks the matching link active. Scrolling moves the active link; a click holds it until the
// smooth scroll has settled so the page-bottom rule cannot override the target.
const NAV = $("#companySubnav");
const NAV_LINKS = [...NAV.querySelectorAll("a")];
const NAV_IDS = NAV_LINKS.map((a) => a.getAttribute("href").slice(1));
let navHold = 0;
function setActive(sec) {
  for (const a of NAV_LINKS) {
    if (a.getAttribute("href") === `#${sec}`) a.setAttribute("aria-current", "location");
    else a.removeAttribute("aria-current");
  }
}
function goToSection(sec) {
  const el = document.getElementById(sec);
  if (!el) return;
  window.Collapsible?.openSection(sec);
  if (location.hash !== `#${sec}`) history.pushState(null, "", `#${sec}`);
  setActive(sec);
  navHold = Date.now() + 200;
  el.scrollIntoView({ behavior: "smooth", block: "start" });
}
function spyScroll() {
  if (Date.now() < navHold) {
    navHold = Date.now() + 200;
    return;
  }
  const line = NAV.getBoundingClientRect().bottom + 24;
  let cur = NAV_IDS[0];
  for (const sec of NAV_IDS) {
    const el = document.getElementById(sec);
    if (el && el.getBoundingClientRect().top <= line) cur = sec;
  }
  if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2)
    cur = NAV_IDS[NAV_IDS.length - 1];
  setActive(cur);
}
for (const a of NAV_LINKS) {
  a.addEventListener("click", (e) => {
    e.preventDefault();
    goToSection(a.getAttribute("href").slice(1));
  });
}
window.addEventListener("scroll", spyScroll, { passive: true });
window.addEventListener("hashchange", () => {
  const sec = location.hash.slice(1);
  if (NAV_IDS.includes(sec)) {
    window.Collapsible?.openSection(sec);
    setActive(sec);
    navHold = Date.now() + 200;
    document.getElementById(sec)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
});

// --- GitHub issue reporting (D-085): the dialog and its logic live in report-issue.js --------
// The dialog fills in the page address with the section in the current #sec-* address: tiles,
// section links and Back all write it (goToSection, hashchange).
function pageAddress() {
  return window.ReportIssue.addressWithSection(location.href, NAV_IDS);
}
window.ReportIssue.init({ api, toast, pageAddress });

async function load() {
  if (!id) {
    $("#cName").textContent = "No company";
    $("#page").hidden = false;
    return;
  }
  c = await api(`/api/owner/companies/${id}`);
  document.title = `${c.name} · AGN Sales Shield · Owner`;
  $("#cName").textContent = c.name;
  $("#cMeta").textContent =
    `${c.plan} · ${c.seats_used} / ${c.seats} ${plural(c.seats, "seat")} · ` +
    `${fmtNum(c.minutes_used)} / ${fmtNum(c.minutes_month)} ${plural(c.minutes_month, "minute")} this month`;
  $("#page").hidden = false;
  renderStats();
  renderPlan();
  renderUsers();
  renderDevices();
  renderCalls();
  renderAudit();
  renderDanger();
  renderOrgSmtp();
  renderUserSmtp();
  renderAgn();
  renderGallabox();
  renderWebhook();
  renderModels();
  loadEngineConfig();
  loadSender();
  foldSections();
  renderTiles();
  const start = location.hash.slice(1);
  if (NAV_IDS.includes(start)) goToSection(start);
  else spyScroll();
}
load().catch((err) => {
  if (err.message !== "signed out") toast(err.message);
});

// --- platform sender (D-089): the DB platform SMTP scope, read-only here ---------------------
async function loadSender() {
  let s = null;
  try {
    s = await api("/api/owner/sender");
  } catch {
    s = null;
  }
  const box = $("#sender");
  if (!s) {
    tileState.sender = null;
    box.replaceChildren(h("p", { class: "note" }, "Platform sender status unavailable."));
    return;
  }
  tileState.sender = s.configured ? "ok" : "bad";
  box.replaceChildren(
    h(
      "p",
      {},
      s.configured
        ? h("span", { class: "status ok" }, `Configured · ${s.from_address}`)
        : h("span", { class: "status bad" }, "Not configured"),
    ),
    h(
      "p",
      { class: "note" },
      s.configured
        ? `Host ${s.host} · last test ${s.tested_at ? fmtWhen(s.tested_at) : "never"}${s.test_ok === false ? " · last test failed" : ""}. Change it in the owner console › Account › Email (SMTP).`
        : "Set the platform mailbox in the owner console › Account › Email (SMTP). Welcome emails and OTPs go out from it.",
    ),
  );
  renderTiles();
}

// --- the company itself ----------------------------------------------------------------------
function renderStats() {
  $("#stats").replaceChildren(
    h(
      "div",
      { class: "stat3" },
      h(
        "div",
        {},
        h("b", {}, h("span", { class: `pill ${c.status}` }, c.status)),
        h(
          "span",
          {},
          c.days_left !== null
            ? `${c.days_left} ${plural(c.days_left, "day", "days")} left (${fmtTime(c.ends_at)})`
            : c.plan,
        ),
      ),
      h(
        "div",
        {},
        h("b", {}, `${fmtNum(c.minutes_used)} / ${fmtNum(c.minutes_month)}`),
        h("span", {}, `${plural(c.minutes_month, "minute")} this month`),
      ),
      h("div", {}, h("b", {}, `${c.seats_used} / ${c.seats}`), h("span", {}, "seats used")),
    ),
  );
}

function renderPlan() {
  const plan = h("select", { id: "fPlan" });
  window.OwnerPlans.fillPlanSelect(plan, c.plan);
  const seats = h("input", { id: "fSeats", type: "number", min: 1, value: c.seats });
  const mins = h("input", { id: "fMins", type: "number", min: 1, value: c.minutes_month });
  const extend = h("input", { id: "fExtend", type: "number", min: 0, max: 366, value: 0 });
  const notes = h("textarea", { id: "fNotes", rows: 2 }, c.notes || "");
  const save = async () => {
    const body = {};
    if (plan.value !== c.plan) body.plan = plan.value;
    if (Number(seats.value) !== c.seats) body.seats = Number(seats.value);
    if (Number(mins.value) !== c.minutes_month) body.minutes_month = Number(mins.value);
    if (Number(extend.value) > 0) body.extend_days = Number(extend.value);
    if (notes.value !== (c.notes || "")) body.notes = notes.value;
    if (!Object.keys(body).length) return true;
    try {
      c = await api(`/api/owner/companies/${c.id}`, { method: "PATCH", body });
      load();
      toast("Saved");
      return true;
    } catch (err) {
      toast(err.message);
      return false;
    }
  };
  const planWrap = h("div", {});
  const planBar = window.SaveBar.create({
    host: planWrap,
    fields: {
      plan: { read: () => plan.value, write: (v) => (plan.value = v) },
      seats: { read: () => seats.value, write: (v) => (seats.value = v) },
      minutes: { read: () => mins.value, write: (v) => (mins.value = v) },
      extend: { read: () => extend.value, write: (v) => (extend.value = v) },
      notes: { read: () => notes.value, write: (v) => (notes.value = v) },
    },
    onSave: save,
  });
  const suspend = async () => {
    const suspending = !c.suspended;
    if (
      suspending &&
      !(await confirmAction({
        title: `Suspend ${c.name}?`,
        body: "Live calls are blocked immediately; sign-in and history stay available.",
        blast: `Affects: ${c.users.length} ${plural(c.users.length, "user")} at ${c.name}.`,
        confirmLabel: "Suspend company",
      }))
    )
      return;
    c = await api(`/api/owner/companies/${c.id}`, {
      method: "PATCH",
      body: { suspended: suspending },
    });
    load();
    toast(c.suspended ? "Suspended: calls blocked, sign-in still works" : "Re-activated");
  };
  planWrap.replaceChildren(
    h(
      "div",
      { class: "formgrid" },
      h("div", {}, h("label", { for: "fPlan" }, "Plan"), plan),
      h(
        "div",
        {},
        h(
          "label",
          { for: "fExtend" },
          c.plan === "trial" ? "Extend trial by (days)" : "Mark paid for (days)",
        ),
        extend,
      ),
      h("div", {}, h("label", { for: "fSeats" }, "Seats"), seats),
      h("div", {}, h("label", { for: "fMins" }, "Minutes per month"), mins),
      h("div", { class: "full" }, h("label", { for: "fNotes" }, "Private notes"), notes),
    ),
    h(
      "div",
      { class: "row" },
      h(
        "button",
        { type: "button", class: c.suspended ? "" : "danger", onclick: suspend },
        c.suspended ? "Re-activate" : "Suspend",
      ),
    ),
    planBar.el,
  );
  $("#planForm").replaceChildren(planWrap);
}

function renderUsers() {
  $("#usersTitle").textContent = `Users (${c.users.length})`;
  $("#users").replaceChildren(
    table(
      ["Name", "Role", "Last seen", ""],
      c.users.map((u) => [
        [u.name, h("span", { class: "meta" }, u.email)],
        u.active ? u.role : `${u.role} (disabled)`,
        fmtWhen(u.last_seen_at),
        [
          h(
            "button",
            {
              type: "button",
              class: "ghost",
              onclick: async () => {
                const r = await api(`/api/owner/users/${u.id}/reset`, {
                  method: "POST",
                  body: {},
                });
                showSecret(`New password for ${u.email}`, r.temporary_password);
              },
            },
            "Reset password",
          ),
          h(
            "button",
            {
              type: "button",
              class: "ghost",
              onclick: async () => {
                if (
                  u.active &&
                  !(await confirmAction({
                    title: `Disable ${u.name} (${u.email})?`,
                    body: "They will be signed out immediately.",
                    confirmLabel: "Disable user",
                  }))
                )
                  return;
                await api(`/api/owner/users/${u.id}/active`, {
                  method: "POST",
                  body: { active: !u.active },
                });
                load();
                toast(u.active ? "User disabled and signed out" : "User enabled");
              },
            },
            u.active ? "Disable" : "Enable",
          ),
        ],
      ]),
    ),
  );
}

function renderDevices() {
  $("#devicesTitle").textContent = `Devices (${c.devices.length})`;
  $("#devices").replaceChildren(
    table(
      ["Device", "User", "Version", "Last seen", ""],
      c.devices.map((d) => [
        [d.label, h("span", { class: "meta" }, d.platform)],
        d.user.email,
        d.app_version,
        fmtWhen(d.last_seen),
        d.revoked
          ? "signed out"
          : h(
              "button",
              {
                type: "button",
                class: "ghost",
                onclick: async () => {
                  if (
                    !(await confirmAction({
                      title: `Sign out ${d.label} (${d.user.email})?`,
                      body: "This device will be signed out and must sign in again.",
                      confirmLabel: "Sign out",
                    }))
                  )
                    return;
                  await api(`/api/owner/devices/${d.id}`, { method: "DELETE" });
                  load();
                  toast("Device signed out");
                },
              },
              "Sign out",
            ),
      ]),
    ),
  );
}

const CALLS_SHOWN = 50; // owner_company() returns the latest 50 calls, no day window
function renderCalls() {
  $("#callsTitle").textContent =
    `Recent calls (${c.calls.length}) · last ${CALLS_SHOWN} ${plural(CALLS_SHOWN, "call")}`;
  $("#calls").replaceChildren(
    table(
      ["When", "Agent", "Length", "Cards", "Holding", "p95"],
      c.calls.map((k) => [
        fmtWhen(k.started_at),
        k.email,
        `${Math.round(k.duration_s / 60)} min`,
        k.cards,
        k.holding_lines,
        k.p95_ms === null ? "—" : `${k.p95_ms} ms`,
      ]),
    ),
  );
}

// Company Audit: the platform log's filters (audit-view.js) on /api/owner/audit, scoped to this company.
const AUDIT_LIMIT = 50;
let auditOffset = 0;
function renderAudit(resetOffset = false) {
  if (resetOffset) auditOffset = 0;
  const params = window.AuditView.auditParams({
    companyId: id,
    q: $("#auditSearch").value,
    action: $("#auditAction").value,
    hideNoise: $("#auditHideNoise").checked,
    limit: AUDIT_LIMIT,
    offset: auditOffset,
  });
  Promise.all([
    api(`/api/owner/audit?${params.toString()}`),
    window.Labels.load().catch(() => null),
  ])
    .then(([data, names]) => {
      // SS-401: without the registry the details stay as logged.
      const named = (a) => names && ((text) => window.Labels.auditSubject(names, a.action, text));
      const items = data.items || [];
      const sel = $("#auditAction");
      const keep = sel.value;
      const actions = data.actions || [];
      sel.replaceChildren(
        h("option", { value: "" }, "All actions"),
        ...actions.map((name) => h("option", { value: name }, name)),
      );
      sel.value = actions.includes(keep) ? keep : "";
      $("#auditHideLabel").textContent = window.AuditView.hideLabel(data.hidden_actions);
      const total = data.total ?? items.length;
      $("#auditTitle").textContent = `Audit (${total})`;
      $("#audit tbody").replaceChildren(
        ...(items.length
          ? items.map((a) =>
              h(
                "tr",
                {},
                h("td", {}, fmtWhen(a.at)),
                h("td", {}, a.actor || "—"),
                h("td", {}, a.action),
                window.AuditView.detailCell(h, a.detail, fmtTime, named(a)),
                window.AuditView.ipCell(h, a.ip),
              ),
            )
          : [h("tr", {}, h("td", { colspan: 5, class: "empty" }, "Nothing logged yet."))]),
      );
      $("#auditPage").textContent = window.AuditView.pageSummary({
        offset: auditOffset,
        shown: items.length,
        total,
        hidden: data.hidden ?? 0,
        hideNoise: $("#auditHideNoise").checked,
      });
      $("#auditPrev").disabled = auditOffset === 0;
      $("#auditNext").disabled = !data.has_more;
    })
    .catch((err) => {
      if (err.message !== "signed out") toast(err.message);
    });
}
$("#auditSearch").addEventListener("input", () => renderAudit(true));
$("#auditAction").addEventListener("change", () => renderAudit(true));
$("#auditHideNoise").addEventListener("change", () => renderAudit(true));
$("#auditPrev").addEventListener("click", () => {
  auditOffset = Math.max(0, auditOffset - AUDIT_LIMIT);
  renderAudit();
});
$("#auditNext").addEventListener("click", () => {
  auditOffset += AUDIT_LIMIT;
  renderAudit();
});

function renderDanger() {
  $("#danger").replaceChildren(
    h(
      "p",
      {},
      `Deleting ${c.name} permanently removes its ${c.users.length} ${plural(c.users.length, "user")}, ${c.devices.length} ${plural(c.devices.length, "device")}, calls and settings. There is no undo.`,
    ),
    h(
      "button",
      {
        type: "button",
        class: "danger",
        onclick: async () => {
          if (
            !(await confirmAction({
              title: `Delete ${c.name}?`,
              body: "Permanently deletes this company, its users, devices, calls, and settings. This cannot be undone.",
              blast: `Affects: ${c.users.length} ${plural(c.users.length, "user")}, ${c.devices.length} ${plural(c.devices.length, "device")} · irreversible.`,
              confirmLabel: "Delete company",
              requireText: c.name,
            }))
          )
            return;
          await api(`/api/owner/companies/${c.id}?confirm=${encodeURIComponent(c.name)}`, {
            method: "DELETE",
          });
          window.close();
          toast("Company deleted");
        },
      },
      `Delete ${c.name} and all its data — this cannot be undone`,
    ),
  );
}

// --- email: one mailbox form, used for the org and for one user --------------------------------
// prefix ("org" / "user") keeps the two forms' field ids unique on the page (D-093: every
// label is associated with its field via for/id).
function smtpForm(actions, prefix) {
  const host = h("input", {
    id: `${prefix}-smtp-host`,
    autocomplete: "off",
    spellcheck: false,
    placeholder: "smtp.hostinger.com",
  });
  const port = h(
    "select",
    { id: `${prefix}-smtp-port` },
    h("option", { value: "465", selected: true }, "465 · SSL"),
    h("option", { value: "587" }, "587 · STARTTLS"),
  );
  const user = h("input", { id: `${prefix}-smtp-user`, autocomplete: "off", spellcheck: false });
  const pass = h("input", {
    id: `${prefix}-smtp-pass`,
    type: "password",
    autocomplete: "new-password",
  });
  const fromName = h("input", { id: `${prefix}-smtp-from-name`, autocomplete: "off" });
  const from = h("input", { id: `${prefix}-smtp-from`, type: "email", autocomplete: "off" });
  const statusLine = h("p", {});
  const msg = h("p", { class: "note", role: "status" });
  const presetHint = h("p", { class: "note", role: "status" });
  // RED-06: a typed mailbox address suggests the server; what the admin already typed stays.
  from.addEventListener("change", async () => {
    presetHint.textContent = "";
    if (!from.value.includes("@")) return;
    try {
      const r = await api(`/api/owner/smtp/preset?email=${encodeURIComponent(from.value)}`);
      if (r.found === "none") return;
      if (!host.value.trim()) {
        host.value = r.preset.host;
        port.value = String(r.preset.port);
        // A scripted fill fires no input event: let the SaveBar (SS-106) count it.
        host.dispatchEvent(new Event("input", { bubbles: true }));
      }
      presetHint.textContent = `Detected: ${r.preset.label}`;
    } catch {
      presetHint.textContent = "";
    }
  });
  const read = () => ({
    host: host.value,
    port: Number(port.value),
    username: user.value,
    password: pass.value,
    from_name: fromName.value,
    from_address: from.value,
  });
  const fill = (s) => {
    host.value = s.host || "";
    port.value = String(s.port || 465);
    user.value = "";
    pass.value = "";
    fromName.value = s.from_name || "";
    from.value = s.from_address || "";
    statusLine.replaceChildren(
      s.configured
        ? h("span", { class: "status ok" }, "Mailbox saved")
        : h("span", { class: "status warn" }, "No mailbox saved yet"),
    );
    msg.textContent = "";
    bar?.baseline();
  };
  const wrap = h("div", {});
  const bar = window.SaveBar.create({
    host: wrap,
    fields: {
      host: { read: () => host.value, write: (v) => (host.value = v) },
      port: { read: () => port.value, write: (v) => (port.value = v) },
      user: { read: () => user.value, write: (v) => (user.value = v) },
      pass: { read: () => pass.value, write: (v) => (pass.value = v) },
      fromName: { read: () => fromName.value, write: (v) => (fromName.value = v) },
      from: { read: () => from.value, write: (v) => (from.value = v) },
    },
    onSave: async () => {
      try {
        await actions.save(read());
        msg.textContent = "Saved";
        return true;
      } catch (err) {
        msg.textContent = err.message;
        return false;
      }
    },
  });
  const test = h(
    "button",
    {
      type: "button",
      class: "ghost",
      onclick: async () => {
        try {
          await actions.test();
          msg.textContent = "Test email sent to your inbox.";
        } catch (err) {
          msg.textContent = err.message;
        }
      },
    },
    "Send test email",
  );
  const remove = h(
    "button",
    {
      type: "button",
      class: "ghost",
      onclick: async () => {
        if (
          !(await confirmAction({
            title: "Remove SMTP mailbox?",
            body: "Email sending will fall back to the next configured mailbox or stop if none is set.",
            blast: `Affects: ${prefix === "org" ? c.name : "selected user"}.`,
            confirmLabel: "Remove mailbox",
          }))
        )
          return;
        try {
          await actions.remove();
          fill({ configured: false });
          msg.textContent = "Removed";
        } catch (err) {
          msg.textContent = err.message;
        }
      },
    },
    "Remove",
  );
  wrap.replaceChildren(
    statusLine,
    h(
      "div",
      { class: "formgrid" },
      h("div", {}, h("label", { for: `${prefix}-smtp-host` }, "SMTP server"), host),
      h("div", {}, h("label", { for: `${prefix}-smtp-port` }, "Port"), port),
      h("div", {}, h("label", { for: `${prefix}-smtp-user` }, "Username"), user),
      h(
        "div",
        {},
        h("label", { for: `${prefix}-smtp-pass` }, "Password (empty keeps the saved one)"),
        pass,
      ),
      h("div", {}, h("label", { for: `${prefix}-smtp-from-name` }, "From name"), fromName),
      h("div", {}, h("label", { for: `${prefix}-smtp-from` }, "From address"), from, presetHint),
    ),
    h("div", { class: "row" }, test, remove),
    msg,
    bar.el,
  );
  return { el: wrap, fill };
}

async function renderOrgSmtp() {
  const box = $("#orgSmtp");
  let status;
  try {
    status = await api(`/api/owner/companies/${id}/smtp`);
  } catch (err) {
    box.replaceChildren(h("p", { class: "note" }, err.message));
    return;
  }
  const form = smtpForm(
    {
      save: (d) => api(`/api/owner/companies/${id}/smtp`, { method: "PUT", body: d }),
      test: () => api(`/api/owner/companies/${id}/smtp/test`, { method: "POST", body: {} }),
      remove: () => api(`/api/owner/companies/${id}/smtp`, { method: "DELETE" }),
    },
    "org",
  );
  tileState.orgSmtp =
    status.active === "org" ? "ok" : status.active === "platform" ? "warn" : "bad";
  box.replaceChildren(
    h(
      "p",
      {},
      status.active === "org"
        ? h("span", { class: "status ok" }, "This mailbox sends the company's email.")
        : status.active === "platform"
          ? h(
              "span",
              { class: "status warn" },
              "No company mailbox: the platform mailbox sends the company's email.",
            )
          : h(
              "span",
              { class: "status bad" },
              "No mailbox anywhere: email cannot be sent for this company yet.",
            ),
    ),
    form.el,
  );
  form.fill(status.org);
  renderTiles();
}

async function renderUserSmtp() {
  const box = $("#userSmtp");
  const pick = h(
    "select",
    { id: "userPick" },
    c.users.map((u) => h("option", { value: u.id }, `${u.name} (${u.email})`)),
  );
  const form = smtpForm(
    {
      save: (d) =>
        api(`/api/owner/companies/${id}/users/${pick.value}/smtp`, { method: "PUT", body: d }),
      test: () =>
        api(`/api/owner/companies/${id}/users/${pick.value}/smtp/test`, {
          method: "POST",
          body: {},
        }),
      remove: () =>
        api(`/api/owner/companies/${id}/users/${pick.value}/smtp`, { method: "DELETE" }),
    },
    "user",
  );
  const loadOne = async () => {
    try {
      form.fill(await api(`/api/owner/companies/${id}/users/${pick.value}/smtp`));
    } catch (err) {
      form.fill({ configured: false });
      toast(err.message);
    }
  };
  pick.addEventListener("change", loadOne);
  box.replaceChildren(
    h("div", { class: "formgrid" }, h("div", {}, h("label", { for: "userPick" }, "User"), pick)),
    form.el,
  );
  if (c.users.length) await loadOne();
  else form.fill({ configured: false });
}

// --- Zoho: the four AGN fields on Deals ---------------------------------------------------------
async function renderAgn() {
  const box = $("#agn");
  let data;
  try {
    data = await api(`/api/owner/companies/${id}/zoho/agn-fields`);
  } catch (err) {
    box.replaceChildren(
      h(
        "p",
        { class: "note" },
        "Zoho is not connected for this company yet. Ask an admin of the company to connect " +
          "Zoho in the app first; the fields are then created through that admin's connection.",
      ),
      h("p", { class: "note" }, err.message),
    );
    return;
  }
  const missing = data.fields.filter((f) => !f.exists);
  const msg = h("p", { class: "note", role: "status" });
  tileState.agn = missing.length ? "warn" : "ok";
  box.replaceChildren(
    h(
      "p",
      {},
      missing.length
        ? h("span", { class: "status warn" }, `${missing.length} of 4 fields missing on Deals`)
        : h("span", { class: "status ok" }, "All four fields exist on Deals"),
    ),
    h("p", { class: "note" }, `Checked through ${data.connected_as}'s Zoho connection.`),
    table(
      ["Field", "Type", "Exists", ""],
      data.fields.map((f) => [
        [f.label, h("span", { class: "meta" }, f.api_name)],
        f.type,
        f.exists ? "Yes" : "No",
        f.exists ? "" : f.writable ? "will be created" : "same label, other name — left alone",
      ]),
    ),
    missing.length
      ? h(
          "p",
          { id: "agnExplain", class: "note" },
          `Creating adds ${missing.length} custom ${plural(missing.length, "field")} to the Deals module in this company's own Zoho CRM, through ${data.connected_as}'s connection: ${missing
            .map((f) => f.label)
            .join(
              ", ",
            )}. Nothing else is changed, and Deal stage and amount are never written. To undo it, delete those fields in Zoho CRM › Setup › Modules and Fields › Deals.`,
        )
      : null,
    missing.length
      ? h(
          "button",
          {
            type: "button",
            class: "primary",
            onclick: async () => {
              try {
                data = await api(`/api/owner/companies/${id}/zoho/agn-fields`, {
                  method: "POST",
                  body: { confirm: true },
                });
                renderAgn();
                toast(
                  `Created ${data.created.length || "no"} ${plural(data.created.length, "field")}`,
                );
              } catch (err) {
                msg.textContent = err.message;
              }
            },
          },
          `Create ${missing.length} missing ${plural(missing.length, "field")} on Deals`,
        )
      : h(
          "p",
          { class: "note" },
          "All four fields exist on Deals. Stage and amount are never written.",
        ),
    msg,
  );
  renderTiles();
}

// --- Gallabox: keys, number, templates, webhook --------------------------------------------------
const SOURCES = [
  "customer.name",
  "customer.first_name",
  "customer.phone",
  "agent.name",
  "agent.first_name",
  "company.name",
  "meeting.date",
  "meeting.time",
  "meeting.place",
  "deal.name",
];

async function renderGallabox() {
  const box = $("#gallabox");
  let status;
  try {
    status = await api(`/api/owner/companies/${id}/gallabox`);
  } catch (err) {
    box.replaceChildren(h("p", { class: "note" }, err.message));
    return;
  }
  const key = h("input", {
    id: "gb-key",
    autocomplete: "off",
    spellcheck: false,
    placeholder: "Gallabox API key",
  });
  const secret = h("input", {
    id: "gb-secret",
    type: "password",
    autocomplete: "off",
    placeholder: "Gallabox API secret",
  });
  const account = h("input", {
    id: "gb-account",
    autocomplete: "off",
    spellcheck: false,
    placeholder: "Account ID",
  });
  const msg = h("p", { class: "note", role: "status" });
  const pickers = h("div", {});
  const saveKeys = async () => {
    try {
      status = await api(`/api/owner/companies/${id}/gallabox`, {
        method: "PUT",
        body: { api_key: key.value, api_secret: secret.value, account_id: account.value },
      });
      renderGallabox();
      toast("Saved");
      return true;
    } catch (err) {
      msg.textContent = err.message;
      return false;
    }
  };
  const keysWrap = h("div", {});
  const keysBar = window.SaveBar.create({
    host: keysWrap,
    fields: {
      key: { read: () => key.value, write: (v) => (key.value = v) },
      secret: { read: () => secret.value, write: (v) => (secret.value = v) },
      account: { read: () => account.value, write: (v) => (account.value = v) },
    },
    onSave: saveKeys,
  });
  const remove = async () => {
    if (
      !(await confirmAction({
        title: `Remove Gallabox keys for ${c.name}?`,
        body: "WhatsApp sending and template discovery will stop for this company until new keys are saved.",
        blast: `Affects: ${c.name}.`,
        confirmLabel: "Remove Gallabox",
      }))
    )
      return;
    try {
      status = await api(`/api/owner/companies/${id}/gallabox`, { method: "DELETE" });
      renderGallabox();
      toast("Removed");
    } catch (err) {
      msg.textContent = err.message;
    }
  };
  tileState.gallabox = status.configured ? (status.channel.set ? "ok" : "warn") : "bad";
  box.replaceChildren(
    h(
      "p",
      {},
      status.configured
        ? status.channel.set
          ? h(
              "span",
              { class: "status ok" },
              [
                "Connected",
                status.channel.label || null,
                `${status.templates.length} ${plural(status.templates.length, "template")} allowed`,
              ]
                .filter(Boolean)
                .join(" · "),
            )
          : h("span", { class: "status warn" }, "Keys saved · no WhatsApp number picked yet")
        : h(
            "span",
            { class: "status bad" },
            "Not connected. Save the keys, then pick a number and the templates.",
          ),
    ),
    h(
      "ol",
      { id: "gbSetup", class: "setup-steps" },
      h("li", {}, status.configured ? "Done: keys saved" : "Save the API keys"),
      h(
        "li",
        {},
        status.channel.set
          ? `Done: WhatsApp number picked${status.channel.label ? ` (${status.channel.label})` : ""}`
          : "Pick the WhatsApp number",
      ),
      h(
        "li",
        { id: "gbSetupTemplates" },
        status.configured
          ? `Choose the templates agents may send — ${status.templates.length} allowed so far`
          : "Choose the templates agents may send",
      ),
    ),
    keysWrap,
    msg,
    pickers,
  );
  keysWrap.replaceChildren(
    h(
      "div",
      { class: "formgrid" },
      h("div", {}, h("label", { for: "gb-key" }, "API key (empty keeps the saved one)"), key),
      h(
        "div",
        {},
        h("label", { for: "gb-secret" }, "API secret (empty keeps the saved one)"),
        secret,
      ),
      h("div", {}, h("label", { for: "gb-account" }, "Account ID"), account),
    ),
    h(
      "div",
      { class: "row" },
      h("button", { type: "button", class: "ghost", onclick: remove }, "Remove"),
      h(
        "button",
        {
          type: "button",
          class: "ghost",
          onclick: () => loadDiscover(pickers, status),
          disabled: !status.configured,
        },
        "Refresh from Gallabox",
      ),
    ),
    keysBar.el,
  );
  if (status.configured) loadDiscover(pickers, status).catch((err) => toast(err.message));
  renderTiles();
}

async function loadDiscover(pickers, status) {
  const found = await api(`/api/owner/companies/${id}/gallabox/discover`, {
    method: "POST",
    body: {},
  });
  const current = new Map(status.templates.map((t) => [`${t.name}/${t.language}`, t]));
  const chan = h(
    "select",
    { id: "gb-channel" },
    found.channels.map((ch) => h("option", { value: ch.ref, selected: ch.selected }, ch.label)),
  );
  const chanMsg = h("p", { class: "note", role: "status" });
  const chanWrap = h("div", {});
  const chanBar = window.SaveBar.create({
    host: chanWrap,
    fields: { channel: { read: () => chan.value, write: (v) => (chan.value = v) } },
    onSave: async () => {
      try {
        await api(`/api/owner/companies/${id}/gallabox/channel`, {
          method: "PUT",
          body: { ref: chan.value },
        });
        chanMsg.textContent = "Number saved";
        return true;
      } catch (err) {
        chanMsg.textContent = err.message;
        return false;
      }
    },
  });
  // Templates (D-093): a contained, searchable list — not a <details> that pushes the
  // whole page down. Each template is a checkbox row; each parameter gets a visible,
  // associated label (for/id) instead of a bare span.
  const items = found.templates.map((t) => {
    const k = `${t.name}/${t.language}`;
    const cur = current.get(k);
    const cb = h("input", { type: "checkbox", checked: !!cur });
    const mapping = {};
    const paramRows = t.params.map((p) => {
      const pid = `tpl-${k.replace(/[^a-zA-Z0-9_-]/g, "-")}-${p.name.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
      const sel = h("select", { id: pid, "aria-label": `Source for ${p.name} in ${t.name}` }, [
        h("option", { value: "" }, "agent types it"),
        ...SOURCES.map((s) =>
          h(
            "option",
            {
              value: s,
              selected:
                s === (cur?.params.find((x) => x.name === p.name)?.source || p.source || ""),
            },
            s,
          ),
        ),
      ]);
      mapping[p.name] = sel;
      return h("div", { class: "tpl-param" }, h("label", { for: pid }, p.name), sel);
    });
    return {
      k,
      cb,
      mapping,
      el: h(
        "div",
        { class: "tpl-item" },
        h("label", { class: "tpl-name" }, cb, ` ${t.name} (${t.language})`),
        ...paramRows,
      ),
    };
  });
  const summary = h("p", { class: "note" });
  const updateSummary = () => {
    const n = items.filter((i) => i.cb.checked).length;
    summary.textContent = `${n} of ${items.length} templates selected`;
    $("#gbSetupTemplates")?.replaceChildren(
      `Choose the templates agents may send — ${n} of ${items.length} templates selected`,
    );
  };
  for (const i of items) i.cb.addEventListener("change", updateSummary);
  updateSummary();
  const search = h("input", {
    type: "search",
    placeholder: "Search templates…",
    "aria-label": "Search templates",
  });
  const list = h("div", { class: "tpl-list" }, ...items.map((i) => i.el));
  search.addEventListener("input", () => {
    const q = search.value.trim().toLowerCase();
    for (const i of items) i.el.style.display = !q || i.k.toLowerCase().includes(q) ? "" : "none";
  });
  const tplMsg = h("p", { class: "note", role: "status" });
  const tplWrap = h("div", {});
  const tplFields = {};
  for (const i of items) {
    tplFields[i.k] = {
      read: () => ({
        on: i.cb.checked,
        map: Object.fromEntries(Object.entries(i.mapping).map(([n, sel]) => [n, sel.value])),
      }),
      write: (v) => {
        i.cb.checked = v.on;
        for (const [n, sel] of Object.entries(i.mapping)) sel.value = v.map[n] ?? "";
        updateSummary();
      },
    };
  }
  const tplBar = window.SaveBar.create({
    host: tplWrap,
    fields: tplFields,
    onSave: async () => {
      try {
        await api(`/api/owner/companies/${id}/gallabox/templates`, {
          method: "PUT",
          body: {
            selected: items
              .filter((i) => i.cb.checked)
              .map((i) => ({
                name: i.k.split("/")[0],
                language: i.k.split("/")[1],
                mapping: Object.fromEntries(
                  Object.entries(i.mapping).map(([n, sel]) => [n, sel.value]),
                ),
              })),
          },
        });
        tplMsg.textContent = "Templates saved";
        return true;
      } catch (err) {
        tplMsg.textContent = err.message;
        return false;
      }
    },
  });
  chanWrap.replaceChildren(
    h("h3", {}, "WhatsApp number"),
    h(
      "div",
      { class: "formgrid" },
      h("div", {}, h("label", { for: "gb-channel" }, "Number"), chan),
    ),
    chanBar.el,
    chanMsg,
  );
  tplWrap.replaceChildren(
    h("h3", {}, "Templates"),
    h(
      "p",
      { class: "note" },
      "Step 3 of 3: tick only the templates agents may send. Unticked templates are never sent, so lab and test templates can stay off.",
    ),
    found.unmapped && Object.keys(found.unmapped).length
      ? h(
          "div",
          { id: "tplUnmapped", class: "note" },
          h("p", {}, "These still need a source (agents type them until one is set):"),
          h(
            "ul",
            { class: "tpl-unmapped" },
            Object.entries(found.unmapped).map(([t, ps]) => h("li", {}, `${t} (${ps.join(", ")})`)),
          ),
        )
      : null,
    summary,
    search,
    list,
    tplBar.el,
    tplMsg,
  );
  pickers.replaceChildren(chanWrap, tplWrap);
}

async function renderWebhook() {
  const box = $("#webhook");
  let st;
  try {
    st = await api(`/api/owner/companies/${id}/gallabox/webhook`);
  } catch (err) {
    box.replaceChildren(h("p", { class: "note" }, err.message));
    return;
  }
  const msg = h("p", { class: "note", role: "status" });
  tileState.webhook = st.configured ? (st.enabled ? "ok" : "warn") : "bad";
  box.replaceChildren(
    h(
      "p",
      {},
      st.configured
        ? h("span", { class: "status ok" }, `Configured · ${st.url}`)
        : h("span", { class: "status bad" }, "Not configured"),
    ),
    h(
      "p",
      { class: "note" },
      st.enabled
        ? "Delivery status is on for this company."
        : "Delivery status is off for this company — turn the WhatsApp status feature on in Features first.",
    ),
    h(
      "button",
      {
        type: "button",
        class: "primary",
        disabled: !st.enabled,
        onclick: async () => {
          try {
            const r = await api(`/api/owner/companies/${id}/gallabox/webhook`, {
              method: "POST",
              body: {},
            });
            showSecret("Webhook secret — paste it into Gallabox › Settings › Webhooks", r.secret);
            renderWebhook();
          } catch (err) {
            msg.textContent = err.message;
          }
        },
      },
      st.configured ? "Rotate URL and secret" : "Create webhook",
    ),
    msg,
  );
  renderTiles();
}

// --- Models: per-company routes + custom providers (D-081, D-084) ------------------------------
async function renderModels() {
  const box = $("#models");
  let routes;
  let provs;
  try {
    [routes, provs] = await Promise.all([
      api(`/api/owner/companies/${id}/routes`),
      // Company context: the server includes this company's custom providers when
      // company_id is given (contract §A). Built-ins work without it.
      api(`/api/owner/providers?company_id=${encodeURIComponent(id)}`),
    ]);
  } catch (err) {
    box.replaceChildren(h("p", { class: "note" }, err.message));
    return;
  }
  const providers = provs.providers;
  // Normalise models: the new shape is [{id, display_name, enabled}]; the current server
  // returns plain strings. Accept both; only enabled models are offered (D-081).
  const modelsOf = (p) =>
    (p.models || []).map((m) =>
      typeof m === "string"
        ? { id: m, name: m, enabled: true }
        : { id: m.id, name: m.display_name || m.id, enabled: m.enabled !== false },
    );
  const enabledModels = (p) => modelsOf(p).filter((m) => m.enabled);
  const customProviders = providers.filter((p) => p.custom);

  // --- custom providers: add / models + enable toggles / test / remove -------------------------
  const customBox = h("div", {});
  const customProviderBlock = (cp) => {
    const models = modelsOf(cp);
    const msg = h("p", { class: "note", role: "status" });
    const slug = String(cp.id).replace(/[^a-zA-Z0-9_-]/g, "-");
    const addId = h("input", {
      id: `cp-${slug}-model-id`,
      placeholder: "Model id, e.g. my-model-1",
      autocomplete: "off",
      spellcheck: false,
    });
    const addName = h("input", {
      id: `cp-${slug}-model-name`,
      placeholder: "Display name (optional)",
      autocomplete: "off",
    });
    return h(
      "div",
      { class: "custom-provider" },
      h(
        "h4",
        {},
        cp.name,
        " ",
        h(
          "span",
          { class: "meta" },
          `${cp.base_url || ""} · ${cp.format || "chat-completions"} · ${cp.auth_mode || "bearer"}`,
        ),
      ),
      models.length
        ? h(
            "ul",
            { class: "plain" },
            models.map((m) =>
              h(
                "li",
                {},
                h(
                  "label",
                  {},
                  h("input", {
                    type: "checkbox",
                    checked: m.enabled,
                    onchange: async (e) => {
                      try {
                        await api(
                          `/api/owner/companies/${id}/providers/${cp.id}/models/${encodeURIComponent(m.id)}`,
                          { method: "PATCH", body: { enabled: e.target.checked } },
                        );
                        renderModels();
                      } catch (err) {
                        e.target.checked = !e.target.checked;
                        msg.textContent = err.message;
                      }
                    },
                  }),
                  ` ${m.name} `,
                  h("span", { class: "meta" }, m.id),
                ),
              ),
            ),
          )
        : h("p", { class: "note" }, "No models yet — add one below."),
      h(
        "div",
        { class: "formgrid" },
        h("div", {}, h("label", { for: `cp-${slug}-model-id` }, "Model id"), addId),
        h("div", {}, h("label", { for: `cp-${slug}-model-name` }, "Display name"), addName),
      ),
      h(
        "div",
        { class: "row" },
        h(
          "button",
          {
            type: "button",
            class: "ghost",
            onclick: async () => {
              if (!addId.value.trim()) {
                msg.textContent = "Type a model id first.";
                return;
              }
              try {
                await api(`/api/owner/companies/${id}/providers/${cp.id}/models`, {
                  method: "POST",
                  body: {
                    id: addId.value.trim(),
                    display_name: addName.value.trim() || undefined,
                  },
                });
                renderModels();
              } catch (err) {
                msg.textContent = err.message;
              }
            },
          },
          "Add model",
        ),
        h(
          "button",
          {
            type: "button",
            class: "ghost",
            onclick: async () => {
              try {
                const r = await api(`/api/owner/companies/${id}/providers/${cp.id}/test`, {
                  method: "POST",
                  body: {},
                });
                msg.textContent = r.ok ? `Works: ${r.detail}` : `Failed: ${r.detail}`;
                if (r.ok) renderModels();
              } catch (err) {
                msg.textContent = err.message;
              }
            },
          },
          "Test connection",
        ),
        h(
          "button",
          {
            type: "button",
            class: "danger",
            onclick: async () => {
              if (
                !(await confirmAction({
                  title: `Remove custom provider ${cp.name}?`,
                  body: "Any stage using this provider will reset and must be re-picked.",
                  blast: `Affects: ${c.name}.`,
                  confirmLabel: "Remove provider",
                }))
              )
                return;
              try {
                await api(`/api/owner/companies/${id}/providers/${cp.id}`, { method: "DELETE" });
                renderModels();
              } catch (err) {
                msg.textContent = err.message;
              }
            },
          },
          "Remove provider",
        ),
      ),
      msg,
    );
  };
  const customForm = () => {
    const name = h("input", {
      id: "cp-name",
      placeholder: "e.g. Local Ollama",
      autocomplete: "off",
    });
    const base = h("input", {
      id: "cp-base",
      placeholder: "https://…/v1",
      autocomplete: "off",
      spellcheck: false,
    });
    const format = h(
      "select",
      { id: "cp-format" },
      ["chat-completions", "anthropic-compatible", "responses-api", "google-generative-ai"].map(
        (f) => h("option", { value: f }, f),
      ),
    );
    const auth = h(
      "select",
      { id: "cp-auth" },
      ["bearer", "api-key-header", "custom-header"].map((a) => h("option", { value: a }, a)),
    );
    const headerName = h("input", {
      id: "cp-header",
      placeholder: "Header name, e.g. X-Api-Key",
      autocomplete: "off",
      disabled: true,
    });
    const cred = h("input", {
      id: "cp-cred",
      type: "password",
      placeholder: "API key",
      autocomplete: "new-password",
    });
    const msg = h("p", { class: "note", role: "status" });
    auth.addEventListener("change", () => {
      headerName.disabled = auth.value !== "custom-header";
    });
    const addBtn = h(
      "button",
      {
        type: "button",
        class: "primary",
        onclick: async () => {
          if (!name.value.trim() || !base.value.trim()) {
            msg.textContent = "Name and base URL are required.";
            return;
          }
          try {
            await api(`/api/owner/companies/${id}/providers`, {
              method: "POST",
              body: {
                name: name.value.trim(),
                base_url: base.value.trim(),
                format: format.value,
                auth_mode: auth.value,
                ...(auth.value === "custom-header" ? { auth_header: headerName.value.trim() } : {}),
                credential: cred.value || undefined,
              },
            });
            renderModels();
            toast("Custom provider added");
          } catch (err) {
            msg.textContent = err.message;
          }
        },
      },
      "Add provider",
    );
    const panel = h(
      "div",
      { class: "custom-provider" },
      h("h4", {}, "Add a custom provider"),
      h(
        "p",
        { class: "note" },
        window.Labels.codeLinks(
          "Name, endpoint and key. The endpoint is stored in the database and resolved by the server — the app never supplies one (D-082). Only chat-completions over Bearer is wired to calls this round; other formats are stored for later.",
        ),
      ),
      h(
        "div",
        { class: "formgrid" },
        h("div", {}, h("label", { for: "cp-name" }, "Name"), name),
        h("div", {}, h("label", { for: "cp-base" }, "Base URL"), base),
        h("div", {}, h("label", { for: "cp-format" }, "Format"), format),
        h("div", {}, h("label", { for: "cp-auth" }, "Auth mode"), auth),
        h("div", {}, h("label", { for: "cp-header" }, "Custom header name"), headerName),
        h("div", {}, h("label", { for: "cp-cred" }, "API key"), cred),
      ),
      h("div", { class: "row" }, addBtn),
      msg,
    );
    window.Validate.bind({
      buttons: addBtn,
      after: addBtn,
      rules: [
        { el: name, label: "Name" },
        { el: base, label: "Base URL" },
        {
          el: headerName,
          label: "Custom header name",
          applies: () => auth.value === "custom-header",
        },
      ],
    });
    return panel;
  };
  customBox.replaceChildren(
    h("h3", {}, "Custom providers"),
    h(
      "p",
      { class: "note" },
      "Providers you add here belong to this company only. Switch a model off and any stage using it must be re-picked — it never falls back silently.",
    ),
    ...customProviders.map(customProviderBlock),
    customForm(),
  );

  // --- built-in models: enable toggles (D-081) -------------------------------------------------
  // Seed models are platform-wide; toggling one calls the platform override endpoint
  // (PATCH /api/owner/providers/{pid}/models/{mid}). A switched-off model stops being
  // offered in the stage rows below; stages already using it keep working until re-picked.
  const builtinBox = h("div", {});
  builtinBox.replaceChildren(
    h("h3", {}, "Built-in models"),
    h(
      "p",
      { class: "note" },
      "Switch a model off and it stops being offered for new picks. Stages already using it keep working until re-picked — they never fall back silently.",
    ),
    ...providers
      .filter((p) => !p.custom)
      .map((p) => {
        const models = modelsOf(p);
        const msg = h("p", { class: "note", role: "status" });
        return h(
          "div",
          { class: "custom-provider" },
          h("h4", {}, p.name),
          models.length
            ? h(
                "ul",
                { class: "plain" },
                models.map((m) =>
                  h(
                    "li",
                    {},
                    h(
                      "label",
                      {},
                      h("input", {
                        type: "checkbox",
                        checked: m.enabled,
                        onchange: async (e) => {
                          try {
                            await api(
                              `/api/owner/providers/${encodeURIComponent(p.id)}/models/${encodeURIComponent(m.id)}`,
                              { method: "PATCH", body: { enabled: e.target.checked } },
                            );
                            renderModels();
                          } catch (err) {
                            e.target.checked = !e.target.checked;
                            msg.textContent = err.message;
                          }
                        },
                      }),
                      ` ${m.name} `,
                      h("span", { class: "meta" }, m.id),
                    ),
                  ),
                ),
              )
            : h(
                "p",
                { class: "note" },
                "No fixed model list — any model id can be typed in the stage rows below.",
              ),
          msg,
        );
      }),
  );

  // --- per-stage routes ------------------------------------------------------------------------
  let unavailable = 0;
  const stageFields = {};
  const stageLabels = {};
  const modelsWrap = h("div", {});
  const rows = routes.stages.map((stage) => {
    const mine = providers.filter((p) => p.kind === stage.kind);
    const prov = h(
      "select",
      { id: `prov-${stage.id}`, "aria-label": `Provider for ${stage.label}` },
      mine.map((p) => h("option", { value: p.id, selected: p.id === stage.provider_id }, p.name)),
    );
    const modelCell = h("div", {});
    const msg = h("span", { class: "note" });
    let modelCtl = null;
    const fillModels = () => {
      const p = providers.find((x) => x.id === prov.value);
      const enabled = p ? enabledModels(p) : [];
      const current = stage.model;
      const hasList = enabled.length > 0;
      const inList = current && enabled.some((m) => m.id === current);
      const opts = window.SearchSelect.modelOptions(enabled);
      let initial = current || "";
      let placeholder = hasList ? "Search models…" : "Type a model id";
      msg.textContent = "";
      if (hasList && current && !inList) {
        if (stage.model_available === false) {
          // Server-flagged as disabled/removed: force a re-pick, never silently fall back.
          initial = "";
          placeholder = `${current} (unavailable)`;
          msg.textContent = "This model is disabled or removed — pick a new one.";
        } else {
          // Not in the seed list (e.g. set as free text on the platform view): keep it
          // selectable so saving does not silently change the route.
          opts.unshift({ value: current, label: `${current} (custom)`, description: "" });
        }
      }
      // No models listed for this provider (e.g. OpenRouter/OpenAI/Anthropic today): the
      // typed text is the model id, same as the platform routing view (D-093).
      modelCtl = window.SearchSelect.create({
        id: `model-${stage.id}`,
        label: `Model for ${stage.label}`,
        options: opts,
        value: initial,
        placeholder,
        allowCustom: !hasList,
      });
      modelCell.replaceChildren(
        modelCtl.el,
        hasList
          ? null
          : h("p", { class: "note" }, "No models listed for this provider — type one."),
      );
    };
    prov.addEventListener("change", fillModels);
    fillModels();
    stageFields[stage.id] = {
      read: () => ({ provider: prov.value, model: modelCtl.getValue() }),
      write: (v) => {
        prov.value = v.provider;
        fillModels();
        modelCtl.setValue(v.model);
      },
    };
    stageLabels[stage.id] = stage.label;
    const hasOwnRoute = stage.source === "company";
    const resetBtn = h(
      "button",
      {
        type: "button",
        class: "ghost",
        disabled: !hasOwnRoute,
        onclick: async () => {
          try {
            await api(`/api/owner/companies/${id}/routes/${stage.id}`, { method: "DELETE" });
            renderModels();
          } catch (err) {
            msg.textContent = err.message;
          }
        },
      },
      "Back to platform",
    );
    // A disabled button gets no hover or focus, so the reason sits on a wrapper.
    const reset = h(
      "span",
      {
        class: "reset-wrap",
        title: hasOwnRoute
          ? "Use the platform's setting for this stage"
          : "No custom stage — nothing to revert",
      },
      resetBtn,
    );
    // The server's model_available flag is the authority (D-081): the seed list is only
    // suggestions, so a model merely absent from it is not "unavailable".
    const isUnavailable = !!stage.model && stage.model_available === false;
    if (isUnavailable) unavailable += 1;
    return h(
      "tr",
      {},
      h("td", {}, stage.label),
      h(
        "td",
        {},
        stage.provider_id && stage.model ? `${stage.provider_id} / ${stage.model}` : "—",
        isUnavailable ? h("span", { class: "status bad" }, " unavailable") : null,
        h("span", { class: "meta" }, ` ${stage.source}`),
        stage.key_source
          ? h(
              "span",
              {
                class: `status ${stage.key_source.source === "missing" ? "bad" : "ok"}`,
              },
              ` ${stage.key_source.label}`,
            )
          : null,
        stage.benchmark
          ? h("span", { class: "meta" }, ` · p95 ${stage.benchmark.p95_ms} ms`)
          : null,
      ),
      h(
        "td",
        {},
        h("div", { class: "pick" }, h("label", { for: `prov-${stage.id}` }, "Provider"), prov),
        h("div", { class: "pick" }, h("label", { for: `model-${stage.id}` }, "Model"), modelCell),
      ),
      h("td", {}, reset, " ", msg),
    );
  });
  const companyRoutes = routes.stages.filter((s) => s.source === "company").length;
  tileState.models = {
    status: unavailable ? "bad" : companyRoutes ? "ok" : "neutral",
    stages: routes.stages.length,
    companyRoutes,
    unavailable,
  };
  $("#modelsTitle").textContent =
    `Models (${routes.stages.length} ${plural(routes.stages.length, "stage")}` +
    (unavailable ? ` · ${unavailable} unavailable` : "") +
    ")";
  const modelsBar = window.SaveBar.create({
    host: modelsWrap,
    fields: stageFields,
    onSave: async (keys, now) => {
      for (const sid of keys) {
        if (!now[sid].model) {
          toast(`${stageLabels[sid]}: pick a model first`);
          return false;
        }
      }
      try {
        if (keys.length === 1) {
          const sid = keys[0];
          await api(`/api/owner/companies/${id}/routes/${sid}`, {
            method: "PUT",
            body: { provider: now[sid].provider, model: now[sid].model },
          });
        } else {
          await api(`/api/owner/companies/${id}/routes`, {
            method: "PUT",
            body: {
              routes: keys.map((sid) => ({
                stage: sid,
                provider: now[sid].provider,
                model: now[sid].model,
              })),
            },
          });
        }
      } catch (err) {
        toast(keys.length === 1 ? `${stageLabels[keys[0]]}: ${err.message}` : err.message);
        return false;
      }
      toast("Saved — the next call uses it");
      renderModels();
      return true;
    },
  });
  modelsWrap.replaceChildren(
    h(
      "p",
      { class: "note" },
      routes.byo
        ? "BYO billing is ON: stages use this company's own saved keys when present (otherwise platform keys)."
        : "BYO billing is OFF: per-company model routes run cleanly using AGN platform keys.",
    ),
    customBox,
    builtinBox,
    h(
      "div",
      { class: "table-wrap" },
      h(
        "table",
        {},
        h(
          "thead",
          {},
          h(
            "tr",
            {},
            h("th", { scope: "col" }, "Stage"),
            h("th", { scope: "col" }, "Now"),
            h("th", { scope: "col" }, "Change to"),
            h("th", { scope: "col" }, h("span", { class: "sr-only" }, "Actions")),
          ),
        ),
        h("tbody", {}, ...rows),
      ),
    ),
    modelsBar.el,
  );
  box.replaceChildren(modelsWrap);
  renderTiles();
}

const COMPANY_ENGINE_TITLES = {
  verdicts: "Verdicts",
  context_sources: "Context Envelope Sources",
  timing: "Turn Silence & Flushes (ms)",
  stage_params: "Stage LLM Parameters",
  prompt_mode: "Prompt Modes",
  intelligence: "Company Intelligence Thresholds",
};

// SS-401: each setting reads as its registry name (the server's label if the registry has none);
// a logged prompt.<key> names that prompt.
let compLabels = null;
const compEngineEntry = (s) =>
  compLabels?.engineEntry(s.key) || { name: s.label || s.key, description: "" };
function loggedSetting(key) {
  const entry = key.startsWith("prompt.")
    ? compLabels?.promptEntry(key.slice("prompt.".length))
    : compLabels?.engineEntry(key);
  return entry ? { name: entry.name, description: "" } : null;
}

function companyEngineInput(s) {
  const inputId = `comp-eng-${s.key.replace(/[^a-z0-9_-]/gi, "_")}`;
  const label = compEngineEntry(s).name;
  if (s.value_type === "boolean") {
    const chk = h("input", { id: inputId, type: "checkbox", "aria-label": label });
    chk.checked = Boolean(s.effective_value);
    return { el: chk, read: () => chk.checked, write: (v) => (chk.checked = Boolean(v)) };
  }
  if (s.value_type === "select") {
    const opts = s.bounds?.options || ["inherit", "addendum", "replace"];
    const sel = h(
      "select",
      { id: inputId, "aria-label": label },
      ...opts.map((o) => h("option", { value: o }, o)),
    );
    if (s.effective_value !== null && s.effective_value !== undefined) {
      sel.value = String(s.effective_value);
    }
    return { el: sel, read: () => sel.value, write: (v) => (sel.value = String(v)) };
  }
  const attrs = {
    id: inputId,
    type: "number",
    "aria-label": label,
    value: s.effective_value ?? "",
  };
  if (s.bounds) {
    if (s.bounds.min !== undefined) attrs.min = s.bounds.min;
    if (s.bounds.max !== undefined) attrs.max = s.bounds.max;
    if (s.bounds.step !== undefined) attrs.step = s.bounds.step;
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

async function refreshCompanyAudit() {
  try {
    c = await api(`/api/owner/companies/${encodeURIComponent(id)}`);
    renderAudit();
  } catch {
    // Non-fatal: keep existing audit entries if company refresh fails.
  }
}

async function loadEngineConfig() {
  const box = $("#engineConfig");
  let data = null;
  try {
    [data, compLabels] = await Promise.all([
      api(`/api/owner/companies/${encodeURIComponent(id)}/engine-config`),
      window.Labels.load(),
    ]);
  } catch (err) {
    box.replaceChildren(h("p", { class: "note" }, err.message || "Unable to load engine config."));
    return;
  }
  renderEngineConfig(data);
}

function renderEngineConfig(data) {
  const box = $("#engineConfig");
  const settings = data.settings || [];
  // "Differs" compares the company's value with the platform's, not just where it is stored.
  const differs = (s) =>
    s.source === "company" && String(s.effective_value) !== String(s.platform_value);
  const customCount = settings.filter(differs).length;
  tileState.engine = { total: settings.length, customized: customCount };
  $("#engineTitle").textContent = ENGINE_TITLE;
  $("#engineDiff").textContent =
    `${customCount} of ${settings.length} ${plural(settings.length, "setting")} differ from platform. Each one is marked "Differs from platform"; the rest follow the platform.`;

  const byCat = new Map();
  for (const s of settings) {
    if (!byCat.has(s.category)) byCat.set(s.category, []);
    byCat.get(s.category).push(s);
  }

  const groups = [];
  const engineFields = {};
  const engineWrap = h("div", {});
  for (const [cat, items] of byCat.entries()) {
    const rows = items.map((s) => {
      const ctrl = companyEngineInput(s);
      const isCustom = s.source === "company";
      const pill = h(
        "span",
        { class: isCustom ? "status ok engine-pill" : "status engine-pill" },
        differs(s)
          ? "Differs from platform"
          : isCustom
            ? "Customized (same as platform)"
            : "Inherited (Platform)",
      );
      engineFields[s.key] = { read: ctrl.read, write: ctrl.write };
      const resetBtn = h(
        "button",
        {
          type: "button",
          class: "ghost",
          disabled: !isCustom,
          onclick: async () => {
            try {
              const next = await api(
                `/api/owner/companies/${encodeURIComponent(id)}/engine-config/${encodeURIComponent(s.key)}`,
                { method: "DELETE" },
              );
              await refreshCompanyAudit();
              renderEngineConfig(next);
              toast(`Reset ${compEngineEntry(s).name} to platform default`);
            } catch (err) {
              toast(err.message);
            }
          },
        },
        "Reset to default",
      );
      return h(
        "tr",
        {},
        h("th", { scope: "row" }, window.Labels.labelNodes(compEngineEntry(s), s.key)),
        h("td", {}, pill),
        h("td", {}, ctrl.el),
        h(
          "td",
          {},
          s.platform_value === null || s.platform_value === undefined
            ? "—"
            : String(s.platform_value),
        ),
        h("td", { class: "act" }, isCustom ? resetBtn : null),
      );
    });
    groups.push(
      h(
        "div",
        { class: "engine-group" },
        h("h3", {}, COMPANY_ENGINE_TITLES[cat] || cat),
        h(
          "div",
          { class: "table-wrap" },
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
                h("th", { scope: "col" }, "Source"),
                h("th", { scope: "col" }, "Value"),
                h("th", { scope: "col" }, "Platform default"),
                h("th", { scope: "col" }, h("span", { class: "sr-only" }, "Actions")),
              ),
            ),
            h("tbody", {}, ...rows),
          ),
        ),
      ),
    );
  }

  const integInput = h("input", {
    id: "compIntegrationInput",
    placeholder: "e.g. hubspot or pipedrive",
    spellcheck: "false",
  });
  const integToggle = h(
    "select",
    { id: "compIntegrationEnabled", "aria-label": "Initial state" },
    h("option", { value: "true" }, "Enabled (true)"),
    h("option", { value: "false" }, "Disabled (false)"),
  );
  const saveSourceBtn = h("button", { type: "submit", class: "primary" }, "Save source");
  const integForm = h(
    "form",
    {
      class: "row engine-integ-form",
      onsubmit: async (e) => {
        e.preventDefault();
        const raw = integInput.value.trim().toLowerCase();
        if (!raw) return toast("Enter an integration name");
        const key = raw.startsWith("context_sources.")
          ? raw
          : raw.startsWith("integration:")
            ? `context_sources.${raw}`
            : `context_sources.integration:${raw}`;
        try {
          const next = await api(`/api/owner/companies/${encodeURIComponent(id)}/engine-config`, {
            method: "PATCH",
            body: { [key]: integToggle.value === "true" },
          });
          integInput.value = "";
          await refreshCompanyAudit();
          renderEngineConfig(next);
          toast(`Saved ${key}`);
        } catch (err) {
          toast(err.message);
        }
      },
    },
    h("label", { for: "compIntegrationInput" }, "Add / toggle integration source"),
    integInput,
    integToggle,
    saveSourceBtn,
  );
  window.Validate.bind({
    buttons: saveSourceBtn,
    rules: [{ el: integInput, label: "Integration name" }],
  });

  const engineAudits = (c?.audit || [])
    .filter(
      (a) => a.action?.includes("engine") || (a.setting_key && !a.setting_key.startsWith("route.")),
    )
    .slice(0, 12);
  const auditWrap = h(
    "div",
    { class: "engine-audit-recent" },
    h("h3", {}, "Recent engine & prompt config changes"),
    engineAudits.length
      ? table(
          ["When", "Who", "Setting", "Change"],
          engineAudits.map((a) => [
            fmtWhen(a.at),
            a.actor || "—",
            a.setting_key
              ? window.Labels.labelNodes(loggedSetting(a.setting_key), a.setting_key)
              : a.action,
            `${a.previous_value ?? "unset"} → ${a.new_value ?? "reset"}`,
          ]),
        )
      : h("p", { class: "note" }, "No engine configuration changes recorded yet."),
  );

  const engineBar = window.SaveBar.create({
    host: engineWrap,
    fields: engineFields,
    onSave: async (keys, now) => {
      let next = null;
      try {
        next = await api(`/api/owner/companies/${encodeURIComponent(id)}/engine-config`, {
          method: "PATCH",
          body: Object.fromEntries(keys.map((key) => [key, now[key]])),
        });
      } catch (err) {
        toast(err.message);
        return false;
      }
      await refreshCompanyAudit();
      renderEngineConfig(next);
      toast(
        keys.length === 1
          ? `Saved ${compLabels?.engineEntry(keys[0])?.name || keys[0]}`
          : `Saved ${keys.length} ${plural(keys.length, "setting")}`,
      );
      return true;
    },
  });
  engineWrap.replaceChildren(...groups, engineBar.el);
  box.replaceChildren(engineWrap, integForm, auditWrap);
  renderTiles();
}
