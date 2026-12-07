// Owner console helpers shared by every page script (RED-03). Loaded as
// <script type="module" src="/owner/shared.js"> before the page scripts. The page scripts are
// classic deferred scripts and cannot import, so the helpers are also published on globalThis.

const $ = (s, el = document) => el.querySelector(s);

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const kid of kids.flat())
    if (kid !== null && kid !== undefined) el.append(kid instanceof Node ? kid : String(kid));
  return el;
}

function armToastTimer(t, ms) {
  clearTimeout(toast.timer);
  toast.ms = ms;
  if (!toast.paused) toast.timer = setTimeout(() => (t.hidden = true), ms);
}

function toast(msg) {
  const t = $("#toast");
  if (!t) return;
  if (!t.dataset.bound) {
    t.dataset.bound = "1";
    const pause = () => {
      toast.paused = true;
      clearTimeout(toast.timer);
    };
    const resume = () => {
      toast.paused = false;
      if (!t.hidden) armToastTimer(t, toast.ms || 2800);
    };
    t.addEventListener("pointerenter", pause);
    t.addEventListener("focusin", pause);
    t.addEventListener("pointerleave", resume);
    t.addEventListener("focusout", (e) => {
      if (!t.contains(e.relatedTarget)) resume();
    });
  }
  const text = String(msg ?? "");
  const node = window.Labels?.codeSpan ? window.Labels.codeSpan(text) : text;
  t.replaceChildren(node);
  t.hidden = false;
  toast.paused = false;
  const hasLink = Boolean(t.querySelector("a.code-link"));
  armToastTimer(t, hasLink ? 6000 : 2800);
}

const SCROLL_CUE_SEL = ".tabs, .who, .table-wrap";

function updateScrollCue(el) {
  const max = el.scrollWidth - el.clientWidth;
  if (max <= 2) {
    delete el.dataset.overflow;
    return;
  }
  const rtl = getComputedStyle(el).direction === "rtl";
  const left = rtl ? Math.abs(el.scrollLeft) : el.scrollLeft;
  const atStart = left <= 2;
  const atEnd = left >= max - 2;
  if (!atStart && !atEnd) el.dataset.overflow = "both";
  else if (!atEnd) el.dataset.overflow = "end";
  else if (!atStart) el.dataset.overflow = "start";
  else delete el.dataset.overflow;
}

if (typeof document === "object") {
  let cueRaf = 0;
  const seen = new WeakSet();
  const ro =
    typeof ResizeObserver === "function"
      ? new ResizeObserver((entries) => {
          for (const e of entries) updateScrollCue(e.target);
        })
      : null;
  const scanCues = () => {
    cueRaf = 0;
    for (const el of document.querySelectorAll(SCROLL_CUE_SEL)) {
      if (ro && !seen.has(el)) {
        seen.add(el);
        ro.observe(el);
      }
      updateScrollCue(el);
    }
  };
  const scheduleCues = () => {
    if (!cueRaf) cueRaf = requestAnimationFrame(scanCues);
  };
  document.addEventListener(
    "scroll",
    (e) => {
      if (e.target instanceof Element && e.target.matches(SCROLL_CUE_SEL))
        updateScrollCue(e.target);
    },
    true,
  );
  window.addEventListener("resize", scheduleCues, { passive: true });
  const mo = typeof MutationObserver === "function" ? new MutationObserver(scheduleCues) : null;
  const start = () => {
    scanCues();
    if (mo && document.body) mo.observe(document.body, { childList: true, subtree: true });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
}

// A page may set api.onUnauthorized = (path) => boolean. On a 401 it is called; when it returns
// true the call throws "signed out" (the page has shown its own signed-out view).
async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body !== undefined ? { "content-type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && api.onUnauthorized?.(path) === true) throw new Error("signed out");
  if (!res.ok)
    throw Object.assign(new Error(data.error || `request failed (${res.status})`), {
      status: res.status,
    });
  return data;
}

// Uploads an issue screenshot and resolves to its URL.
async function attachIssueShot(file) {
  const res = await fetch("/api/owner/issue-attachments", {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": file.type },
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `upload failed (${res.status})`);
  return data.url;
}

Object.assign(globalThis, { $, h, toast, api, attachIssueShot });

export { $, api, attachIssueShot, h, toast };
