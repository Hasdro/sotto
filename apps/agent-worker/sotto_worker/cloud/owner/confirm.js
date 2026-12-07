// Shared destructive-confirmation dialog (SS-105, D4). Loaded by index.html and company.html
// before their page scripts; both pages carry the same #confirmDialog markup. Uses $ from
// shared.js (RED-03), which both pages load first.
function confirmAction({ title, body, blast, confirmLabel = "Confirm", requireText = null }) {
  return new Promise((resolve) => {
    const dlg = $("#confirmDialog");
    $("#confirmTitle").textContent = title;
    $("#confirmBody").textContent = body;
    const blastEl = $("#confirmBlast");
    blastEl.textContent = blast || "";
    blastEl.hidden = !blast;
    const typeWrap = $("#confirmTypeWrap");
    const input = $("#confirmInput");
    const okBtn = $("#confirmOk");
    const cancelBtn = $("#confirmCancel");
    const closeBtn = $("#confirmClose");
    okBtn.textContent = confirmLabel;
    input.value = "";
    if (requireText) {
      typeWrap.hidden = false;
      $("#confirmTypeLabel").textContent = `Type "${requireText}" to confirm`;
      okBtn.disabled = true;
      input.oninput = () => {
        okBtn.disabled = input.value !== requireText;
      };
    } else {
      typeWrap.hidden = true;
      okBtn.disabled = false;
      input.oninput = null;
    }
    const done = (yes) => {
      dlg.close();
      resolve(yes);
    };
    cancelBtn.onclick = () => done(false);
    closeBtn.onclick = () => done(false);
    okBtn.onclick = () => done(true);
    dlg.oncancel = () => resolve(false);
    dlg.showModal();
    cancelBtn.focus();
  });
}
if (typeof module === "object" && module.exports) module.exports = { confirmAction };
