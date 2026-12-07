// Shared shell for the standalone owner pages (SS-208): back link, page header and the
// SS-108 loading skeleton, rendered once for Setup, Call logs, Local models, Style memory and
// Voice coach. Classic deferred script (the confirm.js pattern): load it before the page script.
// Builds its nodes with h() from shared.js (RED-03), which the page loads first.
//
// A page carries <div id="owner-shell" data-title="..." data-lead="..."></div> where the head
// goes, and marks each container its script fills with data-shell-skel (the skeleton is
// replaced by that script's own render, or by its error state).
(() => {
  function skeleton() {
    return h(
      "div",
      { class: "skel", role: "status", "aria-busy": "true" },
      h("span", { class: "skel-text" }, "Loading…"),
      h("span", { class: "skel-line" }),
      h("span", { class: "skel-line skel-line--short" }),
    );
  }

  function render() {
    const host = document.getElementById("owner-shell");
    if (host) {
      const lead = host.dataset.lead;
      host.replaceChildren(
        h("p", {}, h("a", { href: "/owner" }, "← Owner console")),
        h(
          "header",
          { class: "page-head" },
          h(
            "div",
            { class: "page-head-text" },
            h("h1", { class: "ss-page-title" }, host.dataset.title || ""),
            lead ? h("p", { class: "ss-lead ss-muted" }, lead) : "",
          ),
        ),
      );
    }
    for (const slot of document.querySelectorAll("[data-shell-skel]")) {
      slot.replaceChildren(skeleton());
    }
  }

  render();
})();
