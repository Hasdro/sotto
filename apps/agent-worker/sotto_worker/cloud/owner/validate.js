// Disabled-until-valid primary actions (SS-107). A button is bound to the fields it needs;
// it stays disabled while any applicable field is empty or invalid, and a small hint next to
// it names what is missing. The server keeps validating: this only decides when the button
// enables. Conditional fields are expressed per call site with `applies`.

function isBlank(v) {
  return v === null || v === undefined || String(v).trim() === "";
}

function isEmail(v) {
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(v ?? "").trim());
}

// rules: [{ el?, label, value?, applies?, valid?, reason? }]. A blank applicable field is
// "is required"; a filled one that fails `valid` reports `reason`.
function missingFor(rules) {
  const out = [];
  for (const r of rules) {
    if (r.applies && !r.applies()) continue;
    const v = r.value ? r.value() : r.el.value;
    if (isBlank(v)) out.push({ label: r.label, reason: "is required" });
    else if (r.valid && !r.valid(String(v).trim()))
      out.push({ label: r.label, reason: r.reason || "is invalid" });
  }
  return out;
}

function messageFor(items) {
  if (!items.length) return "";
  if (items.every((i) => i.reason === "is required")) {
    const names = items.map((i) => i.label);
    if (names.length === 1) return `${names[0]} is required`;
    return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} are required`;
  }
  return items.map((i) => `${i.label} ${i.reason}`).join("; ");
}

const bindings = new Set();
let hintSeq = 0;

// buttons: a button or array of buttons that share the same rules. blocked(): true while
// something else keeps the action off (it then owns the explanation, so no hint is shown).
// after: node the hint is inserted after (default: the last button).
function bind({ buttons, rules, blocked, after }) {
  const list = Array.isArray(buttons) ? buttons : [buttons];
  const hint = document.createElement("span");
  hint.className = "field-hint";
  hint.id = `field-hint-${++hintSeq}`;
  (after || list[list.length - 1]).after(hint);
  const binding = {
    refresh() {
      const isBlocked = blocked ? blocked() : false;
      const items = missingFor(rules);
      for (const b of list) {
        b.disabled = isBlocked || items.length > 0;
        if (items.length && !isBlocked) b.setAttribute("aria-describedby", hint.id);
        else b.removeAttribute("aria-describedby");
      }
      hint.textContent = isBlocked ? "" : messageFor(items);
    },
    list,
  };
  bindings.add(binding);
  binding.refresh();
  return binding;
}

// Re-evaluates every live binding; bindings whose buttons left the page are dropped.
function refreshAll() {
  for (const b of [...bindings]) {
    if (!b.list.some((x) => x.isConnected)) bindings.delete(b);
    else b.refresh();
  }
}

if (typeof document === "object") {
  document.addEventListener("input", refreshAll);
  document.addEventListener("change", refreshAll);
  document.addEventListener("reset", () => setTimeout(refreshAll, 0));
}
if (typeof window === "object") window.Validate = { bind, refreshAll, isBlank, isEmail };
if (typeof module === "object" && module.exports)
  module.exports = { bind, refreshAll, isBlank, isEmail, messageFor, missingFor };
