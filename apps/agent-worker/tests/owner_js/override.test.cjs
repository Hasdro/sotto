"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  modeToEnabled,
  enabledToMode,
  stateLabel,
  buildBody,
  describeOverride,
} = require("../../sotto_worker/cloud/owner/override.js");

test("mode maps to the exact enabled value the server expects", () => {
  assert.equal(modeToEnabled("inherit"), null);
  assert.equal(modeToEnabled("on"), true);
  assert.equal(modeToEnabled("off"), false);
  assert.equal(enabledToMode(1), "on");
  assert.equal(enabledToMode(0), "off");
  assert.equal(stateLabel(1), "Forced ON");
  assert.equal(stateLabel(false), "Forced OFF");
});

test("buildBody keeps the request shape; feature only when the page has one", () => {
  assert.deepEqual(buildBody({ company_id: "c1", user_id: "u1", mode: "on" }), {
    company_id: "c1",
    user_id: "u1",
    enabled: true,
  });
  assert.deepEqual(
    buildBody({ company_id: "c1", user_id: "u1", mode: "inherit", feature_id: "f" }),
    { company_id: "c1", user_id: "u1", feature_id: "f", enabled: null },
  );
});

test("describeOverride shows names, never raw ids, when the user is known", () => {
  const d = describeOverride(
    { company_id: "c1", user_id: "u1", feature_id: "f", enabled: 1 },
    { companyName: "Acme", users: { u1: { name: "Sam Lee", email: "sam@acme.test" } } },
  );
  assert.equal(d.who, "Sam Lee");
  assert.equal(d.detail, "sam@acme.test · Acme");
  assert.ok(!JSON.stringify(d).includes("u1"));
  const gone = describeOverride(
    { company_id: "c1", user_id: "u9", feature_id: "f", enabled: 0 },
    { companyName: "Acme", users: {} },
  );
  assert.equal(gone.who, "Removed user");
});
