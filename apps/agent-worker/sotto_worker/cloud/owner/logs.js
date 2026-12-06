// Owner console UI controller for Call Logs to GitHub (L3, L4)
(() => {
  const statusEl = document.getElementById("logs-repo-status");
  const listEl = document.getElementById("logs-company-list");
  const overrideRoot = document.getElementById("logs-user-override");
  const form = document.getElementById("logs-repo-form");

  function h(tag, attrs = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else if (k === "class") el.className = v;
      else el.setAttribute(k, v === true ? "" : String(v));
    }
    for (const kid of kids.flat()) {
      if (kid !== null && kid !== undefined) el.append(kid instanceof Node ? kid : String(kid));
    }
    return el;
  }

  async function api(path, { method = "GET", body } = {}) {
    const res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `request failed (${res.status})`);
    return data;
  }

  function skeleton(withText) {
    return h(
      "div",
      {
        class: "skel",
        role: withText ? "status" : null,
        "aria-busy": withText ? "true" : null,
        "aria-hidden": withText ? null : "true",
      },
      withText ? h("span", { class: "skel-text" }, "Loading…") : null,
      h("span", { class: "skel-line" }),
      h("span", { class: "skel-line skel-line--short" }),
    );
  }

  function errorState(message, onRetry) {
    return h(
      "div",
      { class: "skel-error", role: "alert" },
      h("p", { class: "error" }, message),
      h("button", { type: "button", class: "ghost", onclick: onRetry }, "Retry"),
    );
  }

  const override =
    overrideRoot && window.UserOverride
      ? window.UserOverride.create({
          root: overrideRoot,
          idPrefix: "logsUser",
          post: (body) => api("/api/owner/logs/user", { method: "POST", body }),
          loadCompany: (id) => api(`/api/owner/companies/${encodeURIComponent(id)}`),
          onChanged: (msg) => {
            if (statusEl) statusEl.textContent = msg;
            void refresh();
          },
          onError: (msg) => {
            if (statusEl) statusEl.textContent = msg;
          },
        })
      : null;

  async function refresh() {
    if (!listEl) return;
    try {
      const data = await api("/api/owner/logs");
      if (statusEl) {
        statusEl.textContent = data.configured
          ? `Connected to ${data.repo}`
          : "Not configured yet — enter a private repo and token above.";
      }
      const rows = (data.companies || []).map((c) => {
        const cb = h("input", {
          type: "checkbox",
          checked: Boolean(c.enabled),
          "aria-label": `Enable call logs for ${c.name}`,
          onchange: async () => {
            try {
              await api("/api/owner/logs/company", {
                method: "POST",
                body: { company_id: c.id, enabled: cb.checked },
              });
              if (statusEl) statusEl.textContent = `Updated ${c.name}.`;
            } catch (err) {
              cb.checked = !cb.checked;
              if (statusEl) statusEl.textContent = err.message;
            }
          },
        });
        return h("div", { class: "row" }, h("span", {}, c.name), h("label", {}, cb, " Enabled"));
      });
      const head = h(
        "div",
        { role: "row", class: "note" },
        ...["Company", "Enabled"].map((t) =>
          h("strong", { role: "columnheader", class: "note" }, t, " "),
        ),
      );
      listEl.replaceChildren(
        ...(rows.length ? [head, ...rows] : [h("p", { class: "note" }, "No companies yet.")]),
      );

      if (override)
        await override.update({ companies: data.companies, overrides: data.user_overrides });
    } catch {
      if (statusEl) statusEl.textContent = "Could not load call-log settings.";
      listEl.replaceChildren(
        errorState("Could not load call-log settings.", () => {
          listEl.replaceChildren(skeleton(true));
          void refresh();
        }),
      );
    }
  }

  form?.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(form);
    try {
      await api("/api/owner/logs/repo", {
        method: "POST",
        body: { repo: String(fd.get("repo") || ""), token: String(fd.get("token") || "") },
      });
      if (statusEl) statusEl.textContent = "Saved.";
      form.reset();
      void refresh();
    } catch (err) {
      if (statusEl) statusEl.textContent = err.message;
    }
  });

  void refresh();
})();
