// Shared collapsible sections for the owner console (D-163): accessible accordion trigger,
// closed one-line summary, RTL chevron mirroring, and per-owner localStorage persistence.
// The key is `sotto.owner.collapsible.v1:<owner>:<page>:<section>` with values "1"/"0" only;
// <owner> is a short hash of the signed-in owner's email, never the email or a token.
// Classic script (loaded after shared.js, before page scripts); also loadable by node:test.

const STORAGE_PREFIX = "sotto.owner.collapsible.v1:";
const OWNER_HINT_KEY = "sotto.owner.collapsible.owner";
const SVG_NS = "http://www.w3.org/2000/svg";

const memStore = new Map();
const registry = new Map();
let panelSeq = 0;

function norm(value, fallback) {
  const clean = String(value ?? "")
    .trim()
    .toLowerCase();
  return clean || fallback;
}

/** "anon", or "o" + the FNV-1a hash of the normalised email: stable, short, not the address. */
function ownerKey(raw) {
  const clean = norm(raw, "");
  if (!clean || clean === "anon") return "anon";
  if (/^o[0-9a-f]{8}$/.test(clean)) return clean;
  let hash = 0x811c9dc5;
  for (let i = 0; i < clean.length; i++) {
    hash ^= clean.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `o${hash.toString(16).padStart(8, "0")}`;
}

function storageKey(ownerId, pageId, sectionId) {
  return `${STORAGE_PREFIX}${ownerKey(ownerId)}:${norm(pageId, "owner")}:${norm(sectionId, "section")}`;
}

function safeGet(key) {
  try {
    const ls = typeof globalThis === "object" ? globalThis.localStorage : null;
    if (ls && typeof ls.getItem === "function") return ls.getItem(key);
  } catch {
    return memStore.has(key) ? memStore.get(key) : null;
  }
  return memStore.has(key) ? memStore.get(key) : null;
}

function safeSet(key, value) {
  try {
    const ls = typeof globalThis === "object" ? globalThis.localStorage : null;
    if (ls && typeof ls.setItem === "function") {
      ls.setItem(key, value);
      return;
    }
  } catch {
    // Fall through to in-memory store when localStorage throws.
  }
  memStore.set(key, value);
}

function readState(ownerId, pageId, sectionId, defaultOpen = false) {
  const raw = safeGet(storageKey(ownerId, pageId, sectionId));
  if (raw === "1") return true;
  if (raw === "0") return false;
  return Boolean(defaultOpen);
}

function writeState(ownerId, pageId, sectionId, open) {
  safeSet(storageKey(ownerId, pageId, sectionId), open ? "1" : "0");
}

// The last signed-in owner's hashed id, so a new tab shows their layout before /me answers.
function readOwnerHint() {
  return ownerKey(safeGet(OWNER_HINT_KEY));
}

function writeOwnerHint(ownerId) {
  if (ownerId && ownerId !== "anon") {
    safeSet(OWNER_HINT_KEY, ownerId);
    return;
  }
  memStore.delete(OWNER_HINT_KEY);
  try {
    globalThis.localStorage?.removeItem?.(OWNER_HINT_KEY);
  } catch {
    // Ignore storage access restrictions.
  }
}

let currentOwner = readOwnerHint();
let resolvingOwner = null;

function getOwner() {
  return currentOwner;
}

function refreshAll() {
  for (const entry of registry.values()) {
    const open = readState(currentOwner, entry.page, entry.id, entry.defaultOpen);
    entry.setOpen(open, { persist: false });
  }
}

function setOwner(ownerId) {
  currentOwner = ownerKey(ownerId);
  writeOwnerHint(currentOwner);
  refreshAll();
  return currentOwner;
}

function clearOwner() {
  currentOwner = "anon";
  writeOwnerHint(null);
  refreshAll();
}

function resolveOwner() {
  if (resolvingOwner) return resolvingOwner;
  if (typeof fetch !== "function") return Promise.resolve(currentOwner);
  resolvingOwner = fetch("/api/owner/me", { credentials: "same-origin" })
    .then((res) => (res.ok ? res.json().catch(() => null) : null))
    .then((data) => {
      if (data && typeof data.email === "string" && data.email.trim()) {
        setOwner(data.email);
      }
      return currentOwner;
    })
    .catch(() => currentOwner)
    .finally(() => {
      resolvingOwner = null;
    });
  return resolvingOwner;
}

function isDomNode(value) {
  return Boolean(
    value &&
      typeof value === "object" &&
      ("nodeType" in value || typeof value.appendChild === "function"),
  );
}

function appendItem(parent, item, doc) {
  if (item === null || item === undefined || item === false) return;
  if (Array.isArray(item)) {
    for (const child of item) appendItem(parent, child, doc);
    return;
  }
  if (isDomNode(item)) {
    parent.appendChild(item);
    return;
  }
  const text = String(item);
  if (typeof doc.createTextNode === "function") parent.appendChild(doc.createTextNode(text));
  else if (typeof parent.append === "function") parent.append(text);
  else parent.textContent = `${parent.textContent || ""}${text}`;
}

function makeChevron(doc) {
  const span = doc.createElement("span");
  span.className = "ss-collapsible__chevron";
  span.setAttribute("aria-hidden", "true");
  if (typeof doc.createElementNS === "function") {
    const svg = doc.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("focusable", "false");
    svg.setAttribute("aria-hidden", "true");
    const poly = doc.createElementNS(SVG_NS, "polyline");
    poly.setAttribute("points", "6 9 12 15 18 9");
    svg.appendChild(poly);
    span.appendChild(svg);
  } else {
    span.textContent = "▾";
  }
  return span;
}

function makePanelId(page, id) {
  const slug = `${norm(page, "owner")}-${norm(id, "section")}`.replace(/[^a-z0-9_-]+/g, "-");
  panelSeq += 1;
  return `panel-${slug}-${panelSeq}`;
}

function addClasses(el, ...names) {
  for (const name of names) {
    if (!name) continue;
    for (const token of String(name).split(/\s+/)) {
      if (!token) continue;
      if (el.classList && typeof el.classList.add === "function") {
        el.classList.add(token);
      } else {
        const cur = String(el.className || "")
          .split(/\s+/)
          .filter(Boolean);
        if (!cur.includes(token)) {
          cur.push(token);
          el.className = cur.join(" ");
        }
      }
    }
  }
}

function hasClass(el, token) {
  if (el.classList && typeof el.classList.contains === "function") {
    return el.classList.contains(token);
  }
  return String(el.className || "")
    .split(/\s+/)
    .includes(token);
}

function wireSection({
  doc,
  root,
  id,
  page,
  titleEl,
  summaryText,
  defaultOpen,
  nested,
  flush,
  headingTag,
  bodyEl,
}) {
  const pageId = norm(page, "owner");
  const sectionId = norm(id || root.id, "section");
  const panelId = bodyEl.id || makePanelId(pageId, sectionId);
  bodyEl.id = panelId;
  addClasses(bodyEl, "ss-collapsible__body");

  addClasses(
    root,
    "ss-collapsible",
    nested ? "ss-collapsible--nested" : "",
    flush ? "ss-collapsible--flush" : "",
  );
  root.setAttribute("data-collapsible-id", sectionId);
  root.setAttribute("data-collapsible-enhanced", "1");

  const summaryEl = doc.createElement("span");
  summaryEl.className = "ss-collapsible__summary";
  summaryEl.textContent = summaryText ? String(summaryText) : "";

  const trigger = doc.createElement("button");
  trigger.type = "button";
  trigger.className = "ss-collapsible__trigger";
  trigger.setAttribute("aria-controls", panelId);
  trigger.appendChild(makeChevron(doc));
  trigger.appendChild(titleEl);
  trigger.appendChild(summaryEl);

  const head = doc.createElement(headingTag || (nested ? "h3" : "h2"));
  head.className = "ss-collapsible__head";
  head.appendChild(trigger);

  root.appendChild(head);
  root.appendChild(bodyEl);

  let open = false;
  function setOpen(next, opts = {}) {
    const persist = opts.persist !== false;
    open = Boolean(next);
    root.setAttribute("data-open", open ? "true" : "false");
    trigger.setAttribute("aria-expanded", open ? "true" : "false");
    bodyEl.hidden = !open;
    if (persist) writeState(currentOwner, pageId, sectionId, open);
  }

  function isOpen() {
    return open;
  }

  function setSummary(text) {
    summaryEl.textContent = text ? String(text) : "";
  }

  trigger.addEventListener("click", () => {
    setOpen(!open, { persist: true });
  });
  trigger.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && open) {
      setOpen(false, { persist: true });
      if (typeof e.preventDefault === "function") e.preventDefault();
    }
  });

  setOpen(readState(currentOwner, pageId, sectionId, Boolean(defaultOpen)), { persist: false });

  const handle = { root, trigger, bodyEl, summaryEl, setOpen, isOpen, setSummary };
  const regKey = `${pageId}:${sectionId}`;
  registry.set(regKey, {
    id: sectionId,
    rawId: String(id || root.id || sectionId),
    page: pageId,
    defaultOpen: Boolean(defaultOpen),
    root,
    setOpen,
    isOpen,
    setSummary,
    handle,
  });
  return handle;
}

function create({
  id,
  page = "owner",
  title = "",
  summary = "",
  defaultOpen = false,
  nested = false,
  flush = false,
  body = null,
  className = "",
  headingTag = "",
  doc: customDoc = null,
} = {}) {
  const doc = customDoc || (typeof document === "object" ? document : null);
  if (!doc) throw new Error("Collapsible.create requires a document");

  const root = doc.createElement("section");
  if (className) addClasses(root, className);

  const titleEl = doc.createElement("span");
  titleEl.className = "ss-collapsible__title";
  appendItem(titleEl, title, doc);

  const bodyEl = doc.createElement("div");
  appendItem(bodyEl, body, doc);

  return wireSection({
    doc,
    root,
    id,
    page,
    titleEl,
    summaryText: summary,
    defaultOpen,
    nested,
    flush,
    headingTag: headingTag || (nested ? "h3" : "h2"),
    bodyEl,
  });
}

function findDirectHeading(sectionEl) {
  const children = sectionEl.childNodes ? [...sectionEl.childNodes] : [];
  for (const child of children) {
    const tag = String(child.tagName || "").toUpperCase();
    if (tag === "H2" || tag === "H3") return child;
  }
  return null;
}

function enhance(
  sectionEl,
  {
    id,
    page = "owner",
    title,
    summary = "",
    defaultOpen = false,
    nested = false,
    flush = false,
    headingTag = "",
  } = {},
) {
  if (!sectionEl) return null;
  for (const entry of registry.values()) {
    if (entry.root === sectionEl) {
      if (summary) entry.setSummary(summary);
      return entry.handle;
    }
  }

  const doc = sectionEl.ownerDocument || (typeof document === "object" ? document : null);
  if (!doc) throw new Error("Collapsible.enhance requires a document");

  const existingHeading = findDirectHeading(sectionEl);
  const titleEl = doc.createElement("span");
  titleEl.className = "ss-collapsible__title";

  let resolvedTag = headingTag;
  if (existingHeading) {
    if (existingHeading.id) {
      titleEl.id = existingHeading.id;
      existingHeading.removeAttribute?.("id");
    }
    if (!resolvedTag) {
      const origTag = String(existingHeading.tagName || "").toLowerCase();
      if (origTag === "h2" || origTag === "h3") resolvedTag = origTag;
    }
    if (title === undefined || title === null) {
      const headingKids = existingHeading.childNodes ? [...existingHeading.childNodes] : [];
      for (const kid of headingKids) titleEl.appendChild(kid);
    } else {
      appendItem(titleEl, title, doc);
    }
    if (typeof existingHeading.remove === "function") existingHeading.remove();
    else if (typeof sectionEl.removeChild === "function") sectionEl.removeChild(existingHeading);
  } else {
    appendItem(titleEl, title ?? "", doc);
  }

  const bodyEl = doc.createElement("div");
  const remaining = sectionEl.childNodes ? [...sectionEl.childNodes] : [];
  for (const node of remaining) bodyEl.appendChild(node);

  const isFlush = Boolean(flush) || hasClass(sectionEl, "flush");

  return wireSection({
    doc,
    root: sectionEl,
    id: id || sectionEl.id || "section",
    page,
    titleEl,
    summaryText: summary,
    defaultOpen,
    nested,
    flush: isFlush,
    headingTag: resolvedTag || (nested ? "h3" : "h2"),
    bodyEl,
  });
}

function findEntry(idOrElementId, page) {
  const raw = String(idOrElementId ?? "").replace(/^#/, "");
  const needle = norm(raw, "");
  const pageFilter = page ? norm(page, "owner") : null;
  if (!needle) return null;
  if (pageFilter) {
    const exact = registry.get(`${pageFilter}:${needle}`);
    if (exact) return exact;
  }
  for (const entry of registry.values()) {
    if (pageFilter && entry.page !== pageFilter) continue;
    if (entry.id === needle || entry.rawId === raw || (entry.root.id && entry.root.id === raw)) {
      return entry;
    }
  }
  return null;
}

function setSummary(sectionId, text, page) {
  const entry = findEntry(sectionId, page);
  if (!entry) return false;
  entry.setSummary(text);
  return true;
}

function openContaining(el, opts = {}) {
  let opened = false;
  let cur = el;
  while (cur) {
    for (const entry of registry.values()) {
      if (entry.root === cur) {
        entry.setOpen(true, opts);
        opened = true;
      }
    }
    cur = cur.parentElement || cur.parentNode || null;
  }
  return opened;
}

function openSection(idOrElementId, opts = {}) {
  const entry = findEntry(idOrElementId);
  if (!entry) return false;
  entry.setOpen(true, opts);
  const parent = entry.root.parentElement || entry.root.parentNode || null;
  if (parent) openContaining(parent, opts);
  return true;
}

function resetRegistry() {
  registry.clear();
  memStore.clear();
}

const Collapsible = {
  ownerKey,
  storageKey,
  readState,
  writeState,
  getOwner,
  setOwner,
  clearOwner,
  resolveOwner,
  create,
  enhance,
  setSummary,
  openSection,
  openContaining,
  resetRegistry,
};

if (typeof window === "object") window.Collapsible = Collapsible;
if (typeof module === "object" && module.exports) module.exports = Collapsible;
