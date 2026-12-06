// Owner console JS controller for Local & Offline Models (L6, D-096)
(() => {
  const listEl = document.getElementById("local-models-list");
  const statusEl = document.getElementById("local-models-status");
  const overrideRoot = document.getElementById("local-models-override");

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

  function policyCheckbox(c, field, labelText) {
    const cb = h("input", {
      type: "checkbox",
      checked: Boolean(c[field]),
      "aria-label": `${labelText} for ${c.name}`,
      onchange: async () => {
        try {
          await api("/api/owner/local-models/company", {
            method: "POST",
            body: { company_id: c.id, [field]: cb.checked },
          });
          if (statusEl) statusEl.textContent = `Updated ${c.name}.`;
        } catch (err) {
          cb.checked = !cb.checked;
          if (statusEl) statusEl.textContent = err.message;
        }
      },
    });
    return h("label", {}, cb, ` ${labelText}`);
  }

  const override =
    overrideRoot && window.UserOverride
      ? window.UserOverride.create({
          root: overrideRoot,
          idPrefix: "lmUser",
          features: [
            { value: "local_models_text", label: "Local text models" },
            { value: "local_models_voice", label: "Local voice models" },
          ],
          post: (body) => api("/api/owner/local-models/user", { method: "POST", body }),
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
      const data = await api("/api/owner/local-models");
      const rows = (data.companies || []).map((c) =>
        h(
          "div",
          { class: "row" },
          h("strong", {}, c.name),
          policyCheckbox(c, "text_enabled", "Text"),
          policyCheckbox(c, "voice_enabled", "Voice"),
          policyCheckbox(c, "allow_cloud_backup", "Allow cloud backup"),
        ),
      );
      const head = h(
        "div",
        { role: "row", class: "note" },
        ...["Company", "Text", "Voice", "Allow cloud backup"].map((t) =>
          h("strong", { role: "columnheader", class: "note" }, t, " "),
        ),
      );
      listEl.replaceChildren(
        ...(rows.length ? [head, ...rows] : [h("p", { class: "note" }, "No companies yet.")]),
      );

      if (override)
        await override.update({ companies: data.companies, overrides: data.user_overrides });
    } catch {
      if (statusEl) statusEl.textContent = "Could not load local-model policies.";
      listEl.replaceChildren(
        errorState("Could not load local-model policies.", () => {
          listEl.replaceChildren(skeleton(true));
          void refresh();
        }),
      );
    }
  }

  void refresh();
})();
