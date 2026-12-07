// Shared audit-log pieces (SS-206 behaviour, reused by the company page, SS-308): IP masking,
// epoch-ms details as dates, the honest noise label, request parameters and the count line.
// Classic script: browser global window.AuditView; node:test loads it through module.exports.

const EPOCH_MS = /\b[1-4]\d{12}\b/g;

function humaneEpochs(text, fmt) {
  return text.replace(EPOCH_MS, (m) => fmt(Number(m)));
}

function maskIp(ip) {
  if (!ip) return "";
  if (ip.includes(":")) {
    const groups = ip.split(":");
    return groups.length > 4 ? `${groups.slice(0, 4).join(":")}:xxxx:xxxx:xxxx:xxxx` : ip;
  }
  const parts = ip.split(".");
  return parts.length === 4 ? `${parts.slice(0, 3).join(".")}.xxx` : ip;
}

function hideLabel(hiddenActions) {
  const names = (hiddenActions || []).join(", ");
  return names ? `Hide key deliveries & Zoho reads (${names})` : "Hide key deliveries & Zoho reads";
}

// The exact-match action filter and the noise flag are the ones /api/owner/audit already takes.
function auditParams({ companyId, q, action, hideNoise, limit, offset }) {
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (companyId) params.set("company_id", companyId);
  const text = (q || "").trim();
  if (text) params.set("q", text);
  const act = (action || "").trim();
  if (act) {
    params.set("action", act);
    params.set("exact", "1");
  }
  if (hideNoise) params.set("hide_noise", "1");
  return params;
}

function pageSummary({ offset, shown, total, hidden, hideNoise }) {
  const start = total ? offset + 1 : 0;
  const end = offset + shown;
  return `Showing ${start}–${end} · ${total} shown · ${hideNoise ? hidden : 0} hidden`;
}

// DOM cells take the caller's h() (shared.js) as an argument so no second one is defined here.
function ipCell(h, ip) {
  if (!ip) return h("td", {}, "—");
  const btn = h(
    "button",
    { type: "button", class: "ip-mask", title: "Click to reveal the full address" },
    maskIp(ip),
  );
  let shown = false;
  btn.addEventListener("click", () => {
    shown = !shown;
    btn.textContent = shown ? ip : maskIp(ip);
    btn.title = shown ? "Click to mask the address" : "Click to reveal the full address";
  });
  return h("td", {}, btn);
}

// SS-401: named(text), when given, returns { name, key, rest } for a detail that starts with a
// setting, prompt or feature key (Labels.auditSubject); the cell then leads with the human name
// and keeps the raw key as grey subtext.
function detailCell(h, detail, fmt, named) {
  const text = String(detail || "").trim();
  if (!text) return h("td", {}, "—");
  if (
    (text.startsWith("{") && text.endsWith("}")) ||
    (text.startsWith("[") && text.endsWith("]"))
  ) {
    try {
      const pretty = humaneEpochs(JSON.stringify(JSON.parse(text), null, 2), fmt);
      return h("td", {}, h("details", {}, h("summary", {}, "JSON details"), h("pre", {}, pretty)));
    } catch {
      /* fall through to plain text */
    }
  }
  const subject = named ? named(text) : null;
  if (subject)
    return h(
      "td",
      {},
      h("span", { class: "label-name" }, `${subject.name}${humaneEpochs(subject.rest, fmt)}`),
      h("span", { class: "raw-key" }, subject.key),
    );
  return h("td", {}, humaneEpochs(text, fmt));
}

if (typeof window === "object") {
  window.AuditView = {
    maskIp,
    humaneEpochs,
    hideLabel,
    auditParams,
    pageSummary,
    ipCell,
    detailCell,
  };
}
if (typeof module === "object" && module.exports)
  module.exports = { maskIp, humaneEpochs, hideLabel, auditParams, pageSummary };
