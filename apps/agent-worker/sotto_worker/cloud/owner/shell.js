// Shared shell for the standalone owner pages (SS-208): back link, page header and the
// SS-108 loading skeleton, rendered once for Setup, Call logs, Local models, Style memory and
// Voice coach. Classic deferred script (the confirm.js pattern): load it before the page script.
//
// A page carries <div id="owner-shell" data-title="..." data-lead="..."></div> where the head
// goes, and marks each container its script fills with data-shell-skel (the skeleton is
// replaced by that script's own render, or by its error state).
(() => {
  function el(tag, attrs, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === "class") node.className = v;
      else node.setAttribute(k, v);
    }
    for (const kid of kids) node.append(kid);
    return node;
  }

  function skeleton() {
    return el(
      "div",
      { class: "skel", role: "status", "aria-busy": "true" },
      el("span", { class: "skel-text" }, "Loading…"),
      el("span", { class: "skel-line" }),
      el("span", { class: "skel-line skel-line--short" }),
    );
  }

  function render() {
    const host = document.getElementById("owner-shell");
    if (host) {
      const lead = host.dataset.lead;
      host.replaceChildren(
        el("p", {}, el("a", { href: "/owner" }, "← Owner console")),
        el(
          "header",
          { class: "page-head" },
          el("h1", { class: "ss-page-title" }, host.dataset.title || ""),
          lead ? el("p", { class: "ss-lead ss-muted" }, lead) : "",
        ),
      );
    }
    for (const slot of document.querySelectorAll("[data-shell-skel]")) {
      slot.replaceChildren(skeleton());
    }
  }

  render();
})();
