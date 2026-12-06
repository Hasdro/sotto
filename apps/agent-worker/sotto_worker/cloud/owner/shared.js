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

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 2800);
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
