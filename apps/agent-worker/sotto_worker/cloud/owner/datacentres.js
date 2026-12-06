"use strict";
// The one Zoho data-centre list for the owner console (D7): US first, then the other codes
// alphabetically. Every select[data-dc-picker] is filled from it; US is the default.
const DATA_CENTRES = [
  { code: "us", label: "zoho.com (US)" },
  { code: "au", label: "zoho.com.au" },
  { code: "ca", label: "zohocloud.ca" },
  { code: "cn", label: "zoho.com.cn" },
  { code: "eu", label: "zoho.eu" },
  { code: "in", label: "zoho.in" },
  { code: "jp", label: "zoho.jp" },
  { code: "sa", label: "zoho.sa" },
  { code: "uk", label: "zoho.uk" },
];

function fillPicker(select) {
  const doc = select.ownerDocument;
  const options = DATA_CENTRES.map((dc, i) => {
    const o = doc.createElement("option");
    o.value = dc.code;
    o.textContent = dc.label;
    if (i === 0) {
      o.defaultSelected = true;
      o.selected = true;
    }
    return o;
  });
  select.replaceChildren(...options);
}

function fillAll(root) {
  for (const s of root.querySelectorAll("select[data-dc-picker]")) fillPicker(s);
}

if (typeof document === "object") {
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", () => fillAll(document));
  else fillAll(document);
}

if (typeof module === "object" && module.exports) module.exports = { DATA_CENTRES, fillPicker };
