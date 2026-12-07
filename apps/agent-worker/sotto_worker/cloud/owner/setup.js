// Owner console Setup Guide controller (L2). Test it asks the server to check one card
// (POST /api/owner/setup/<id>/test, D-146) and shows the server's own words for what it checked.
(() => {
  const root = document.getElementById("owner-setup-steps");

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

  // One card: the step's content, re-rendered after each Test it, and one status line that stays
  // in the page so screen readers announce what the check found.
  function card(step) {
    const el = h("section", { class: "panel", "data-step": step.id });
    const outcome = h("p", { class: "note", role: "status" });

    function show(s) {
      const testBtn = h("button", { type: "button", class: "ghost" }, "Test it");
      testBtn.addEventListener("click", () => void test(s, testBtn));
      const fixLink =
        s.ok || !s.fix_href
          ? null
          : h("a", { class: "button primary", href: safeHref(s.fix_href) }, "Fix it");
      const detail = (s.detail || []).length
        ? h("ul", { class: "setup-steps" }, ...s.detail.map((line) => h("li", {}, line)))
        : null;
      const body = h(
        "div",
        { class: "setup-body" },
        h(
          "div",
          { class: "setup-head" },
          h("strong", {}, s.title),
          h("span", { class: "setup-status" }, s.status),
        ),
        h("p", {}, s.what_it_does),
        detail,
        h("p", { class: "note" }, `Recommended default: ${s.recommended_default}`),
        h("div", { class: "row setup-actions" }, testBtn, fixLink),
      );
      if (el.firstElementChild === outcome || !el.firstElementChild) el.prepend(body);
      else el.firstElementChild.replaceWith(body);
      return testBtn;
    }

    async function test(s, button) {
      button.disabled = true;
      button.textContent = "Testing…";
      try {
        const res = await fetch(`/api/owner/setup/${encodeURIComponent(s.id)}/test`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: "{}",
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        show(data.step).focus();
        outcome.className = "note";
        outcome.textContent = `Checked ${fmtTime(data.test.at)}: ${data.test.summary}`;
      } catch (err) {
        button.disabled = false;
        button.textContent = "Test it";
        outcome.className = "error";
        outcome.textContent = `Test it could not run: ${err.message}`;
      }
    }

    show(step);
    el.append(outcome);
    return el;
  }

  async function load() {
    if (!root) return;
    try {
      const res = await fetch("/api/owner/setup", { credentials: "same-origin" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      root.replaceChildren(...(data.steps || []).map(card));
    } catch {
      root.replaceChildren(
        errorState("Could not load setup steps.", () => {
          root.replaceChildren(skeleton(true));
          void load();
        }),
      );
    }
  }

  void load();
})();
