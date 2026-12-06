// Owner console Setup Guide controller (L2)
(() => {
  const root = document.getElementById("owner-setup-steps");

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

  function safeHref(href) {
    const raw = String(href || "");
    return raw.startsWith("/") ? raw : "/owner";
  }

  async function load(verifiedId = null) {
    if (!root) return;
    try {
      const res = await fetch("/api/owner/setup", { credentials: "same-origin" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const cards = (data.steps || []).map((s) => {
        const statusText = verifiedId === s.id ? `${s.status} (verified)` : s.status;
        const testBtn = h(
          "button",
          {
            type: "button",
            class: "ghost",
            onclick: () => void load(s.id),
          },
          "Test it",
        );
        const fixLink =
          s.ok || !s.fix_href
            ? null
            : h("a", { class: "button primary", href: safeHref(s.fix_href) }, "Fix it");
        return h(
          "section",
          { class: "panel" },
          h(
            "div",
            { class: "setup-head" },
            h("strong", {}, s.title),
            h("span", { class: "setup-status" }, statusText),
          ),
          h("p", {}, s.what_it_does),
          h("p", { class: "note" }, `Recommended default: ${s.recommended_default}`),
          h("div", { class: "row setup-actions" }, testBtn, fixLink),
        );
      });
      root.replaceChildren(...cards);
    } catch {
      root.replaceChildren(
        errorState("Could not load setup steps.", () => {
          root.replaceChildren(skeleton(true));
          void load(verifiedId);
        }),
      );
    }
  }

  void load();
})();
