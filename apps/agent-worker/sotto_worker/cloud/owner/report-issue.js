// Report an issue on GitHub (D-085): one dialog definition for the console and the company page.
// Classic deferred script (the confirm.js pattern). Load it after validate.js and before the
// page script, then call ReportIssue.init({ api, toast, pageAddress }) once. Uses $, h and
// attachIssueShot from shared.js (RED-03), which every owner page loads first.
// POST contract (do not change): /api/owner/github/issues {title, body, page_url, screenshot_url?};
// the screenshot is uploaded first (attachIssueShot) and only its url is sent.

// The address an issue names: the page without its fragment, plus the fragment when it is one of
// the page's sections (`ids`), so the issue opens where the owner was. Pure; node:test loads it.
function addressWithSection(href, ids) {
  const at = href.indexOf("#");
  if (at < 0) return href;
  const base = href.slice(0, at);
  const fragment = href.slice(at + 1);
  return ids.includes(fragment) ? `${base}#${fragment}` : base;
}

(() => {
  if (typeof window !== "object") return; // node:test: only addressWithSection is used
  let shotUrl = null;
  let ready = null; // {configured, repo} from GET /api/owner/github, or null while unknown
  let opts = null;

  function field(id, label, control) {
    return [h("label", { for: id }, label), control];
  }

  function buildDialog() {
    const dlg = h("dialog", {
      id: "issueDialog",
      class: "ss-sheet ss-glass",
      "aria-labelledby": "issueTitle",
    });
    dlg.append(
      h("h2", { id: "issueTitle" }, "Report an issue"),
      h(
        "p",
        { class: "note" },
        "The report lands as an issue in the GitHub repo set in Account › GitHub issues.",
      ),
      ...field(
        "issueAddr",
        "Page",
        h("input", { id: "issueAddr", readonly: true, spellcheck: "false" }),
      ),
      ...field(
        "issueTitleInput",
        "Summary",
        h("input", {
          id: "issueTitleInput",
          maxlength: "140",
          placeholder: "One line: what is wrong",
        }),
      ),
      ...field(
        "issueDesc",
        "What happened",
        h("textarea", {
          id: "issueDesc",
          rows: "4",
          placeholder: "What you saw, and what you expected",
        }),
      ),
      ...field(
        "issueShot",
        "Screenshot (optional)",
        h("input", { id: "issueShot", type: "file", accept: "image/*" }),
      ),
      h("p", { id: "issueShotState", class: "note", role: "status" }),
      h(
        "div",
        { class: "row" },
        h("button", { type: "button", id: "issueCancel", class: "ghost" }, "Cancel"),
        h("button", { type: "button", id: "issueSubmit", class: "primary" }, "Send to GitHub"),
      ),
      h("p", { id: "issueMsg", class: "note", role: "status" }),
    );
    document.body.append(dlg);
  }

  function bugIcon() {
    // Stroke bug icon, same style as the sidebar icons (fill none, stroke currentColor).
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("class", "ico");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    svg.innerHTML =
      '<ellipse cx="12" cy="14" rx="5" ry="6"/><path d="M12 8V5M9 5.5 7 3.5M15 5.5 17 3.5M7 12H3.5M7 16H3.5M17 12h3.5M17 16h3.5M10 14h4"/>';
    return svg;
  }

  // One icon button in the page head (JS-added so every page head gets one).
  function addIssueButtons() {
    for (const head of document.querySelectorAll(".page-head")) {
      if (head.querySelector(".issue-btn")) continue;
      const wrap = h("div", { class: "page-head-text" });
      while (head.firstChild) wrap.append(head.firstChild);
      const btn = h(
        "button",
        {
          type: "button",
          class: "ss-icon-btn issue-btn",
          "aria-label": "Report an issue on GitHub",
          title: "Report an issue on GitHub",
        },
        bugIcon(),
      );
      btn.addEventListener("click", open);
      head.append(wrap, btn);
    }
  }

  async function open() {
    $("#issueAddr").value = opts.pageAddress();
    $("#issueTitleInput").value = "";
    $("#issueDesc").value = "";
    $("#issueShot").value = "";
    $("#issueShotState").textContent = "";
    $("#issueMsg").textContent = "";
    shotUrl = null;
    if (ready === null) {
      try {
        ready = await opts.api("/api/owner/github");
      } catch {
        ready = { configured: false };
      }
    }
    window.Validate.refreshAll();
    $("#issueMsg").textContent = ready.configured
      ? ""
      : "GitHub is not set up yet — add the repo and token in the owner console › Account › GitHub issues.";
    $("#issueDialog").showModal();
  }

  async function upload(e) {
    const file = e.target.files[0];
    if (!file) return;
    $("#issueShotState").textContent = "Uploading…";
    try {
      shotUrl = await attachIssueShot(file);
      $("#issueShotState").textContent = "Screenshot attached.";
    } catch (err) {
      shotUrl = null;
      $("#issueShotState").textContent = err.message;
    }
  }

  async function submit() {
    const title = $("#issueTitleInput").value.trim();
    const body = $("#issueDesc").value.trim();
    if (!title) {
      $("#issueMsg").textContent = "Add a one-line summary first.";
      return;
    }
    $("#issueMsg").textContent = "Sending…";
    try {
      const r = await opts.api("/api/owner/github/issues", {
        method: "POST",
        body: {
          title,
          body,
          page_url: $("#issueAddr").value,
          ...(shotUrl ? { screenshot_url: shotUrl } : {}),
        },
      });
      $("#issueMsg").textContent = `Created: ${r.issue_url}`;
      opts.toast("Issue created on GitHub");
      setTimeout(() => $("#issueDialog").close(), 1200);
    } catch (err) {
      $("#issueMsg").textContent = err.message;
    }
  }

  function init(options) {
    opts = options;
    buildDialog();
    $("#issueCancel").addEventListener("click", () => $("#issueDialog").close());
    window.Validate.bind({
      buttons: $("#issueSubmit"),
      after: $("#issueSubmit").parentElement,
      blocked: () => !ready?.configured,
      rules: [{ el: $("#issueTitleInput"), label: "Summary" }],
    });
    $("#issueShot").addEventListener("change", upload);
    $("#issueSubmit").addEventListener("click", submit);
    addIssueButtons();
  }

  // The console updates the GitHub settings in place; it hands the new state over.
  function setReady(state) {
    ready = state;
  }

  window.ReportIssue = { init, setReady, addressWithSection };
})();
if (typeof module === "object" && module.exports) module.exports = { addressWithSection };
