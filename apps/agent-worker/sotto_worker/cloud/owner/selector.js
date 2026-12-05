// Shared searchable selector (SS-203, D5). An input that filters {value, label, description}
// options, keyboard operable (arrows, Home/End, Enter, Escape) and announcing its state. The
// selected item shows as its human label; the machine value is read with getValue().
// Pure helpers come first and are unit-tested; the DOM part is vanilla and CSP-safe.

function norm(s) {
  return String(s ?? "")
    .trim()
    .toLowerCase();
}

// Label-prefix matches first, then the other matches, each group in the original order.
function filterOptions(options, query) {
  const q = norm(query);
  if (!q) return options.slice();
  const prefix = [];
  const rest = [];
  for (const o of options) {
    const label = norm(o.label);
    if (label.startsWith(q)) prefix.push(o);
    else if (label.includes(q) || norm(o.value).includes(q) || norm(o.description).includes(q))
      rest.push(o);
  }
  return [...prefix, ...rest];
}

function nextIndex(current, count, key) {
  if (count <= 0) return -1;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (key === "ArrowDown") return current < 0 || current >= count - 1 ? 0 : current + 1;
  if (key === "ArrowUp") return current <= 0 ? count - 1 : current - 1;
  return current;
}

// state: { open, active }. Returns what the control should do for a key, or null to ignore it.
function keyAction(key, state) {
  if (key === "ArrowDown" || key === "ArrowUp") return state.open ? "move" : "open";
  if (key === "Home" || key === "End") return state.open ? "move" : null;
  if (key === "Enter") return state.open && state.active >= 0 ? "select" : "commit";
  if (key === "Escape") return state.open ? "close" : "revert";
  return null;
}

// Typed text -> the option it names (by label or value, ignoring case), else a custom value
// when allowed, else null (the control then reverts to the last selected label).
function resolveCommit(options, text, allowCustom) {
  const t = norm(text);
  if (!t) return null;
  const hit = options.find((o) => norm(o.label) === t || norm(o.value) === t);
  if (hit) return hit;
  if (allowCustom) {
    const v = String(text).trim();
    return { value: v, label: v, custom: true };
  }
  return null;
}

function statusText(count, query) {
  if (count === 0) return "No matches";
  const unit = norm(query) ? "match" : "option";
  const word = unit === "match" ? "matches" : "options";
  return count === 1 ? `1 ${unit}` : `${count} ${word}`;
}

// A provider's model list (strings, or {id, display_name|name, enabled}) -> selector options.
// Switched-off models are not offered. The id is the value; the human name is the label.
function modelOptions(models) {
  const out = [];
  for (const m of models || []) {
    if (typeof m === "string") out.push({ value: m, label: m, description: "" });
    else if (m && m.enabled !== false) {
      const name = m.display_name || m.name || m.id;
      out.push({ value: m.id, label: name, description: name === m.id ? "" : m.id });
    }
  }
  return out;
}

let seq = 0;

// opts: { label (accessible name), options, value, placeholder, allowCustom, id, onChange(value) }
// Returns { el, input, getValue, setValue, setOptions, setDisabled }.
function create(opts) {
  const uid = `ss-sel-${++seq}`;
  let options = (opts.options || []).slice();
  let selected = null; // { value, label }
  let shown = [];
  let active = -1;
  let open = false;
  const allowCustom = !!opts.allowCustom;

  const input = document.createElement("input");
  input.type = "text";
  input.className = "ss-select-input";
  if (opts.id) input.id = opts.id;
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "false");
  input.setAttribute("aria-controls", `${uid}-list`);
  input.setAttribute("aria-label", opts.label || "Select");
  input.autocomplete = "off";
  input.spellcheck = false;
  if (opts.placeholder) input.placeholder = opts.placeholder;

  const list = document.createElement("ul");
  list.className = "ss-select-list";
  list.id = `${uid}-list`;
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", opts.label || "Options");
  list.hidden = true;

  const status = document.createElement("span");
  status.className = "sr-only";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");

  const el = document.createElement("div");
  el.className = "ss-select";
  el.append(input, list, status);

  const announce = (t) => {
    status.textContent = t;
  };

  function place() {
    const r = input.getBoundingClientRect();
    list.style.insetInlineStart = `${Math.round(r.left)}px`;
    list.style.insetBlockStart = `${Math.round(r.bottom + 2)}px`;
    list.style.minInlineSize = `${Math.round(r.width)}px`;
  }

  function setActive(i) {
    active = i;
    for (const [n, li] of [...list.children].entries()) {
      li.setAttribute("aria-selected", n === i ? "true" : "false");
      li.classList.toggle("is-active", n === i);
    }
    if (i >= 0) {
      input.setAttribute("aria-activedescendant", `${uid}-opt-${i}`);
      list.children[i]?.scrollIntoView?.({ block: "nearest" });
    } else {
      input.removeAttribute("aria-activedescendant");
    }
  }

  function renderList(query) {
    shown = filterOptions(options, query);
    list.replaceChildren(
      ...shown.map((o, i) => {
        const li = document.createElement("li");
        li.id = `${uid}-opt-${i}`;
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", "false");
        li.dataset.value = o.value;
        const main = document.createElement("span");
        main.className = "ss-select-label";
        main.textContent = o.label;
        li.append(main);
        if (o.description) {
          const d = document.createElement("span");
          d.className = "ss-select-desc";
          d.textContent = o.description;
          li.append(d);
        }
        // mousedown (not click) so the input keeps focus and blur does not commit first.
        li.addEventListener("mousedown", (ev) => {
          ev.preventDefault();
          choose(o);
        });
        return li;
      }),
    );
    if (!shown.length) {
      const li = document.createElement("li");
      li.className = "ss-select-empty";
      li.setAttribute("role", "presentation");
      li.textContent = allowCustom
        ? "No match: the text you type is used as the value"
        : "No matches";
      list.append(li);
    }
    const cur = selected ? shown.findIndex((o) => o.value === selected.value) : -1;
    setActive(cur >= 0 && !norm(query) ? cur : norm(query) && shown.length ? 0 : -1);
    announce(statusText(shown.length, query));
  }

  function openList(query) {
    renderList(query);
    open = true;
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    place();
  }

  function closeList() {
    open = false;
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  }

  function emit() {
    input.dispatchEvent(new Event("change", { bubbles: true }));
    opts.onChange?.(selected ? selected.value : "");
  }

  function choose(o) {
    const changed = !selected || selected.value !== o.value;
    selected = { value: o.value, label: o.label };
    input.value = o.label;
    closeList();
    announce(`Selected ${o.label}`);
    if (changed) emit();
  }

  function revert() {
    input.value = selected ? selected.label : "";
    closeList();
  }

  function commit() {
    const typed = input.value;
    if (!norm(typed)) {
      if (selected) {
        selected = null;
        emit();
      }
      closeList();
      return;
    }
    const hit = resolveCommit(options, typed, allowCustom);
    if (hit) choose(hit);
    else {
      announce("No matching option; kept the previous choice");
      revert();
    }
  }

  input.addEventListener("input", () => openList(input.value));
  input.addEventListener("focus", () => input.select());
  input.addEventListener("keydown", (ev) => {
    const action = keyAction(ev.key, { open, active });
    if (!action) return;
    if (action === "open") {
      ev.preventDefault();
      openList("");
      if (active < 0) setActive(nextIndex(-1, shown.length, ev.key));
    } else if (action === "move") {
      ev.preventDefault();
      setActive(nextIndex(active, shown.length, ev.key));
    } else if (action === "select") {
      ev.preventDefault();
      choose(shown[active]);
    } else if (action === "commit") {
      ev.preventDefault();
      commit();
    } else if (action === "close") {
      ev.preventDefault();
      ev.stopPropagation();
      revert();
    } else if (action === "revert") {
      revert();
    }
  });
  input.addEventListener("blur", () => {
    if (open || input.value !== (selected ? selected.label : "")) commit();
  });
  if (typeof window === "object") {
    // The list is fixed-positioned, so it follows the input when the page moves.
    window.addEventListener("resize", () => open && place());
    window.addEventListener("scroll", () => open && place(), true);
  }

  function setValue(v) {
    const value = v === null || v === undefined ? "" : String(v);
    const hit = options.find((o) => o.value === value);
    if (hit) selected = { value: hit.value, label: hit.label };
    else if (value && allowCustom) selected = { value, label: value };
    else selected = null;
    input.value = selected ? selected.label : "";
  }

  setValue(opts.value);

  return {
    el,
    input,
    getValue: () => (selected ? selected.value : ""),
    commit,
    setValue,
    setOptions(next, keep = true) {
      options = (next || []).slice();
      const cur = keep && selected ? selected.value : "";
      setValue(cur);
      if (open) renderList(input.value);
    },
    setDisabled(d) {
      input.disabled = !!d;
      if (d) closeList();
    },
  };
}

if (typeof window === "object") window.SearchSelect = { create, filterOptions, modelOptions };
if (typeof module === "object" && module.exports)
  module.exports = {
    filterOptions,
    modelOptions,
    nextIndex,
    keyAction,
    resolveCommit,
    statusText,
    create,
  };
