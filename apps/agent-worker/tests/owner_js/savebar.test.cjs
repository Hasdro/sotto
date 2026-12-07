"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  changedKeys,
  changeLabel,
  createTracker,
} = require("../../sotto_worker/cloud/owner/savebar.js");

test("changedKeys lists only values that differ from the loaded ones", () => {
  const loaded = { a: 1, b: "x", c: true };
  assert.deepEqual(changedKeys(loaded, { a: 1, b: "x", c: true }), []);
  assert.deepEqual(changedKeys(loaded, { a: 2, b: "x", c: false }), ["a", "c"]);
});

test("a number and its string form are the same value", () => {
  assert.deepEqual(changedKeys({ a: 5 }, { a: "5" }), []);
  assert.deepEqual(changedKeys({ a: "" }, { a: "" }), []);
});

test("objects compare by content", () => {
  const loaded = { s: { provider: "p", model: "m" } };
  assert.deepEqual(changedKeys(loaded, { s: { provider: "p", model: "m" } }), []);
  assert.deepEqual(changedKeys(loaded, { s: { provider: "p", model: "n" } }), ["s"]);
});

test("changeLabel", () => {
  assert.equal(changeLabel(0), "No changes");
  assert.equal(changeLabel(1), "1 change");
  assert.equal(changeLabel(3), "3 changes");
});

test("tracker: change then change back clears the dirty state", () => {
  const vals = { a: 1, b: 2 };
  const t = createTracker({ a: () => vals.a, b: () => vals.b });
  assert.equal(t.count(), 0);
  vals.a = 9;
  assert.equal(t.count(), 1);
  assert.deepEqual(t.changed(), ["a"]);
  vals.a = 1;
  assert.equal(t.count(), 0);
});

test("tracker: baseline() adopts the current values as loaded", () => {
  const vals = { a: 1 };
  const t = createTracker({ a: () => vals.a });
  vals.a = 4;
  assert.equal(t.count(), 1);
  t.baseline();
  assert.equal(t.count(), 0);
  vals.a = 1;
  assert.equal(t.count(), 1);
});

test("tracker: loaded() returns the baseline values for Reset", () => {
  const vals = { a: 1 };
  const t = createTracker({ a: () => vals.a });
  vals.a = 7;
  assert.deepEqual(t.loaded(), { a: 1 });
});
