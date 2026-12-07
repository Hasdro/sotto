(() => {
  const statusEl = document.getElementById("memoryStatus");
  const listEl = document.getElementById("memoryList");
  const searchEl = document.getElementById("memorySearch");
  let companies = [];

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
    const filtered = companies.filter((c) => {
      if (!q) return true;
      if (c.name.toLowerCase().includes(q)) return true;
      return (c.agents || []).some(
        (a) => a.name.toLowerCase().includes(q) || a.email.toLowerCase().includes(q),
      );
    });
    if (!filtered.length) {
      listEl.appendChild(h("p", { class: "ss-muted" }, "No matching companies."));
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
      if (statusEl) statusEl.textContent = loadErrorText(err);
    }
  }

  if (searchEl) searchEl.addEventListener("input", render);
  void load();
})();
