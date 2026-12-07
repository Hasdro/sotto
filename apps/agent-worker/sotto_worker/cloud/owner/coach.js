(() => {
  const statusEl = document.getElementById("coach-status");
  const rowsEl = document.getElementById("coach-rows");

  const STATUS_TEXT = {
    ok: "ok — within cap",
    not_configured: "not configured — coach stages not ready",
    off_by_platform: "off — coach not enabled for this company",
    no_cap: "no cap — set a monthly cap",
    cap_reached: "cap reached — coach paused until next month",
  };
  const statusText = (reason) => STATUS_TEXT[reason] || String(reason || "");

  async function coachRequest(path, opts = {}) {
    const res = await fetch(path, {
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      ...opts,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  function tdText(text, className) {
    const td = document.createElement("td");
    if (className) td.className = className;
    td.textContent = text;
    return td;
  }

  function checkboxCell(className, checked, ariaLabel) {
    const td = document.createElement("td");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.className = className;
    input.checked = Boolean(checked);
    input.setAttribute("aria-label", ariaLabel);
    td.appendChild(input);
    return { td, input };
  }

  function renderRow(c) {
    const tr = document.createElement("tr");
    const capVal = c.cap_usd == null ? "" : String(c.cap_usd);
    const estMin = c.cap_minutes == null ? "—" : `${c.cap_minutes} min`;

    tr.appendChild(tdText(c.name || ""));
    const stages = checkboxCell("js-stages", c.stages_configured, "Stages configured");
    tr.appendChild(stages.td);
    const enabled = checkboxCell("js-enabled", c.enabled, "Voice coach enabled");
    tr.appendChild(enabled.td);

    const capTd = document.createElement("td");
    const capInput = document.createElement("input");
    capInput.type = "number";
    capInput.step = "1";
    capInput.min = "0";
    capInput.className = "js-cap";
    capInput.value = capVal;
    capInput.placeholder = "Not set";
    capInput.setAttribute("aria-label", "Monthly cap USD");
    capTd.appendChild(capInput);
    tr.appendChild(capTd);

    const minCell = tdText(estMin, "js-min");
    tr.appendChild(minCell);
    tr.appendChild(
      tdText(
        `$${Number(c.spend_usd || 0).toFixed(2)} (${Number(c.used_minutes || 0).toFixed(1)} min)`,
      ),
    );
    tr.appendChild(tdText(statusText(c.reason)));

    const cpm = Number(c.cost_per_min_usd || 0.04);
    capInput.addEventListener("input", () => {
      const v = Number(capInput.value);
      minCell.textContent = v > 0 && cpm > 0 ? `${(v / cpm).toFixed(1)} min` : "—";
    });
    return { tr, c, stages: stages.input, enabled: enabled.input, capInput };
  }

  function skeletonRow() {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 7;
    const skel = document.createElement("div");
    skel.className = "skel";
    skel.setAttribute("role", "status");
    skel.setAttribute("aria-busy", "true");
    const text = document.createElement("span");
    text.className = "skel-text";
    text.textContent = "Loading…";
    const line = document.createElement("span");
    line.className = "skel-line";
    const short = document.createElement("span");
    short.className = "skel-line skel-line--short";
    skel.append(text, line, short);
    td.appendChild(skel);
    tr.appendChild(td);
    return tr;
  }

  function errorRow(message) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 7;
    const wrap = document.createElement("div");
    wrap.className = "skel-error";
    wrap.setAttribute("role", "alert");
    const p = document.createElement("p");
    p.className = "error";
    p.textContent = message;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ghost";
    btn.textContent = "Retry";
    btn.addEventListener("click", () => {
      rowsEl.replaceChildren(skeletonRow());
      void load();
    });
    wrap.append(p, btn);
    td.appendChild(wrap);
    tr.appendChild(td);
    return tr;
  }

  function mountBar(items) {
    const byId = new Map(items.map((it) => [String(it.c.id), it]));
    const fields = {};
    for (const it of items) {
      const id = String(it.c.id);
      fields[`${id}:stages`] = {
        read: () => it.stages.checked,
        write: (v) => {
          it.stages.checked = v === "true" || v === true;
        },
      };
      fields[`${id}:enabled`] = {
        read: () => it.enabled.checked,
        write: (v) => {
          it.enabled.checked = v === "true" || v === true;
        },
      };
      fields[`${id}:cap`] = {
        read: () => it.capInput.value.trim(),
        write: (v) => {
          it.capInput.value = v === null || v === undefined ? "" : String(v);
          it.capInput.dispatchEvent(new Event("input", { bubbles: true }));
        },
      };
    }
    const host = document.getElementById("coach-table");
    const bar = window.SaveBar.create({
      fields,
      host,
      onSave: async (keys) => {
        const ids = [...new Set(keys.map((k) => k.slice(0, k.lastIndexOf(":"))))];
        statusEl.textContent = `Saving ${ids.length} ${plural(ids.length, "company", "companies")}…`;
        const payloadFor = (id) => {
          const it = byId.get(id);
          const rawCap = it.capInput.value.trim();
          return {
            stages_configured: it.stages.checked,
            enabled: it.enabled.checked,
            cap_usd: rawCap === "" ? null : Number(rawCap),
          };
        };
        try {
          if (ids.length === 1) {
            await coachRequest(`/api/owner/coach/companies/${encodeURIComponent(ids[0])}`, {
              method: "PUT",
              body: JSON.stringify(payloadFor(ids[0])),
            });
          } else {
            await coachRequest("/api/owner/coach/companies", {
              method: "PUT",
              body: JSON.stringify({
                companies: ids.map((id) => ({ id, ...payloadFor(id) })),
              }),
            });
          }
        } catch (err) {
          statusEl.textContent = `Save failed: ${err.message}`;
          return false;
        }
        await load();
        statusEl.textContent = `Saved ${ids.length} ${plural(ids.length, "company", "companies")}.`;
        return true;
      },
    });
    document.getElementById("coach-bar").replaceChildren(bar.el);
  }

  function renderLegend() {
    const legend = document.getElementById("coach-legend");
    legend.textContent = `Status: ${Object.values(STATUS_TEXT).join("; ")}.`;
  }

  async function load() {
    try {
      const data = await coachRequest("/api/owner/coach/companies");
      const companies = data.companies || [];
      rowsEl.replaceChildren();
      const items = companies.map(renderRow);
      for (const it of items) rowsEl.appendChild(it.tr);
      mountBar(items);
      renderLegend();
      statusEl.textContent = `${companies.length} ${plural(companies.length, "company", "companies")} loaded.`;
    } catch (err) {
      statusEl.textContent = `Could not load voice coach settings: ${err.message}`;
      rowsEl.replaceChildren(errorRow("Could not load voice coach settings."));
      document.getElementById("coach-bar").replaceChildren();
    }
  }

  load();
})();
