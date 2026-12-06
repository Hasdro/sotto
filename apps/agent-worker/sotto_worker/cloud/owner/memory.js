(() => {
  const statusEl = document.getElementById("memoryStatus");
  const listEl = document.getElementById("memoryList");
  const countEl = document.getElementById("memoryCount");
  const searchEl = document.getElementById("memorySearch");
  let companies = [];

  function errorState(message) {
    const wrap = h("div", { class: "skel-error", role: "alert" });
    wrap.appendChild(h("p", { class: "error" }, message));
    const btn = h("button", { type: "button", class: "ghost" }, "Retry");
    btn.addEventListener("click", () => {
      const skel = h("div", { class: "skel", "aria-hidden": "true" });
      skel.appendChild(h("span", { class: "skel-line" }));
      skel.appendChild(h("span", { class: "skel-line skel-line--short" }));
      listEl?.replaceChildren(skel);
      if (statusEl) statusEl.textContent = "Loading style memory…";
      void load();
    });
    wrap.appendChild(btn);
    return wrap;
  }

  function renderRules(rules) {
    if (!rules?.length) {
      return h("p", { class: "ss-muted" }, "No rules yet.");
    }
    const ul = h("ul", { class: "memory-rules" });
    for (const r of rules) {
      const li = h(
        "li",
        { class: r.enabled === false ? "ss-muted" : "" },
        r.enabled === false ? `${r.text} (disabled)` : r.text,
      );
      ul.appendChild(li);
    }
    return ul;
  }

  function render() {
    if (!listEl) return;
    const q = (searchEl?.value ? searchEl.value : "").trim().toLowerCase();
    listEl.replaceChildren();
    const total = companies.reduce((n, c) => n + (c.agents || []).length, 0);
    const matches = (v) =>
      String(v || "")
        .toLowerCase()
        .includes(q);
    const filtered = [];
    let shown = 0;
    for (const c of companies) {
      const all = c.agents || [];
      const byCompany = !q || matches(c.name);
      const agents = byCompany ? all : all.filter((a) => matches(a.name) || matches(a.email));
      if (!byCompany && !agents.length) continue;
      shown += agents.length;
      filtered.push({ ...c, agents });
    }
    if (countEl) {
      countEl.textContent = `${shown} of ${total} ${total === 1 ? "agent" : "agents"} in ${filtered.length} of ${companies.length} ${companies.length === 1 ? "company" : "companies"}`;
    }
    if (!filtered.length) {
      listEl.appendChild(h("p", { class: "ss-muted" }, "No matching companies or agents."));
      return;
    }
    for (const c of filtered) {
      const panel = h("section", { class: "panel", "aria-label": c.name });
      const mode = c.review_before_apply ? "Review before apply" : "Auto-apply";
      panel.appendChild(
        h("h2", {}, `${c.name} · ${c.plan} · ${mode} · ${c.pending_total} pending`),
      );
      panel.appendChild(h("h3", {}, "Company-wide rules"));
      panel.appendChild(renderRules(c.company_rules));
      panel.appendChild(h("h3", {}, "Agents"));
      if (!c.agents?.length) {
        panel.appendChild(h("p", { class: "ss-muted" }, "No active agents."));
      } else {
        for (const a of c.agents) {
          const box = h("div", { class: "agent-memory" });
          const label = `${a.name} (${a.email}) · ${a.role}${a.pending_count ? ` · ${a.pending_count} pending` : ""}`;
          box.appendChild(h("strong", {}, label));
          box.appendChild(renderRules(a.rules));
          panel.appendChild(box);
        }
      }
      listEl.appendChild(panel);
    }
  }

  // Keeps the page's own wording: the HTTP status when the server answered, else the plain text.
  function loadErrorText(err) {
    return err?.status
      ? `Could not load style memory (HTTP ${err.status}).`
      : "Could not load style memory.";
  }

  async function load() {
    try {
      const data = await api("/api/owner/memory");
      companies = Array.isArray(data.companies) ? data.companies : [];
      if (statusEl) {
        statusEl.textContent = `Showing ${companies.length} ${companies.length === 1 ? "company" : "companies"} (read-only).`;
      }
      render();
    } catch (err) {
      const message = loadErrorText(err);
      if (statusEl) statusEl.textContent = message;
      listEl?.replaceChildren(errorState(message));
    }
  }

  if (searchEl) searchEl.addEventListener("input", render);
  void load();
})();
