// Section Save bar (SS-106): one "Save changes" / "Reset" / "N changes" bar per section.
// Dirty tracking is pure: current values are compared with the values captured when the
// section was rendered, so changing a value back to its original clears the dirty state.

function norm(v) {
  if (v === null || v === undefined) return "";
  return typeof v === "object" ? JSON.stringify(v) : String(v);
}

function changedKeys(loaded, current) {
  return Object.keys(current).filter((k) => norm(loaded[k]) !== norm(current[k]));
}

function changeLabel(n) {
  if (n <= 0) return "No changes";
  return n === 1 ? "1 change" : `${n} changes`;
}

// readers: { key: () => value }. The tracker captures the loaded values on creation.
function createTracker(readers) {
  const readAll = () => {
    const out = {};
    for (const k of Object.keys(readers)) out[k] = readers[k]();
    return out;
  };
  let loadedValues = readAll();
  return {
    baseline() {
      loadedValues = readAll();
    },
    loaded: () => ({ ...loadedValues }),
    current: readAll,
    changed: () => changedKeys(loadedValues, readAll()),
    count() {
      return changedKeys(loadedValues, readAll()).length;
    },
  };
}

// fields: { key: { read(), write(value) } }. host: the element holding the controls; its
// input/change events refresh the bar. onSave(changedKeys, currentValues) returns false to
// keep the section dirty (it shows its own error toast); anything else counts as saved.
function create({ fields, host, onSave, label = "Save changes" }) {
  const readers = {};
  for (const k of Object.keys(fields)) readers[k] = fields[k].read;
  const tracker = createTracker(readers);
  const count = document.createElement("span");
  count.className = "savebar-count";
  count.setAttribute("role", "status");
  const reset = document.createElement("button");
  reset.type = "button";
  reset.className = "ghost";
  reset.textContent = "Reset";
  const save = document.createElement("button");
  save.type = "button";
  save.className = "primary";
  save.textContent = label;
  const el = document.createElement("div");
  el.className = "savebar";
  el.append(count, reset, save);
  let busy = false;
  const refresh = () => {
    const n = tracker.count();
    count.textContent = changeLabel(n);
    el.classList.toggle("dirty", n > 0);
    save.disabled = busy || n === 0;
    reset.disabled = busy || n === 0;
  };
  reset.addEventListener("click", () => {
    const loaded = tracker.loaded();
    for (const k of tracker.changed()) fields[k].write(loaded[k]);
    refresh();
  });
  save.addEventListener("click", async () => {
    const keys = tracker.changed();
    if (!keys.length) return;
    busy = true;
    refresh();
    let ok = true;
    try {
      ok = (await onSave(keys, tracker.current())) !== false;
    } finally {
      busy = false;
    }
    if (ok) tracker.baseline();
    refresh();
  });
  if (host) {
    host.addEventListener("input", refresh);
    host.addEventListener("change", refresh);
  }
  refresh();
  return {
    el,
    refresh,
    baseline() {
      tracker.baseline();
      refresh();
    },
    count: () => tracker.count(),
  };
}

if (typeof window === "object")
  window.SaveBar = { create, changedKeys, changeLabel, createTracker };
if (typeof module === "object" && module.exports)
  module.exports = { create, changedKeys, changeLabel, createTracker };
