"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  maskIp,
  humaneEpochs,
  hideLabel,
  auditParams,
  pageSummary,
} = require("../../sotto_worker/cloud/owner/audit-view.js");

test("IPv4 keeps three octets, IPv6 keeps four groups", () => {
  assert.equal(maskIp("104.29.203.7"), "104.29.203.xxx");
  assert.equal(
    maskIp("2001:db8:85a3:8d3:1319:8a2e:370:7348"),
    "2001:db8:85a3:8d3:xxxx:xxxx:xxxx:xxxx",
  );
  assert.equal(maskIp(""), "");
  assert.equal(maskIp("not-an-ip"), "not-an-ip");
});

test("epoch milliseconds in free text become dates, other numbers stay", () => {
  const out = humaneEpochs("trial ends 1767225600000, seats 12", (n) => `D${n}`);
  assert.equal(out, "trial ends D1767225600000, seats 12");
  assert.equal(
    humaneEpochs("plain", () => "x"),
    "plain",
  );
});

test("the noise toggle names what it hides", () => {
  assert.equal(
    hideLabel(["keys.delivered", "zoho.read"]),
    "Hide key deliveries & Zoho reads (keys.delivered, zoho.read)",
  );
  assert.equal(hideLabel([]), "Hide key deliveries & Zoho reads");
});

test("query parameters carry the company, search, exact action and noise flag", () => {
  const p = auditParams({
    companyId: "c1",
    q: " login ",
    action: "owner.login",
    hideNoise: true,
    limit: 25,
    offset: 50,
  });
  assert.equal(p.get("company_id"), "c1");
  assert.equal(p.get("q"), "login");
  assert.equal(p.get("action"), "owner.login");
  assert.equal(p.get("exact"), "1");
  assert.equal(p.get("hide_noise"), "1");
  assert.equal(p.get("limit"), "25");
  assert.equal(p.get("offset"), "50");
  const bare = auditParams({ companyId: "c1", limit: 50, offset: 0 });
  assert.equal(bare.has("q"), false);
  assert.equal(bare.has("action"), false);
  assert.equal(bare.has("hide_noise"), false);
});

test("the page summary shows both counts", () => {
  assert.equal(
    pageSummary({ offset: 0, shown: 50, total: 120, hidden: 33, hideNoise: true }),
    "Showing 1–50 · 120 shown · 33 hidden",
  );
  assert.equal(
    pageSummary({ offset: 0, shown: 0, total: 0, hidden: 5, hideNoise: false }),
    "Showing 0–0 · 0 shown · 0 hidden",
  );
});
