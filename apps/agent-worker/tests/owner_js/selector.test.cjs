"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  filterOptions,
  modelOptions,
  nextIndex,
  resolveCommit,
  statusText,
  keyAction,
} = require("../../sotto_worker/cloud/owner/selector.js");

const OPTS = [
  { value: "llama-3.3-70b", label: "Llama 3.3 70B", description: "groq" },
  { value: "openai/gpt-oss-20b", label: "GPT OSS 20B", description: "fast" },
  { value: "gemini-2.5-flash", label: "Gemini Flash" },
];

test("an empty query keeps every option in order", () => {
  assert.deepEqual(
    filterOptions(OPTS, "").map((o) => o.value),
    OPTS.map((o) => o.value),
  );
});

test("a substring matches label, value or description, ignoring case", () => {
  assert.deepEqual(
    filterOptions(OPTS, "OSS").map((o) => o.value),
    ["openai/gpt-oss-20b"],
  );
  assert.deepEqual(
    filterOptions(OPTS, "gemini-2").map((o) => o.value),
    ["gemini-2.5-flash"],
  );
  assert.deepEqual(
    filterOptions(OPTS, "groq").map((o) => o.value),
    ["llama-3.3-70b"],
  );
  assert.deepEqual(filterOptions(OPTS, "zzz"), []);
});

test("label-prefix matches come before other matches", () => {
  const list = [
    { value: "a", label: "Big Gem" },
    { value: "b", label: "Gem small" },
  ];
  assert.deepEqual(
    filterOptions(list, "gem").map((o) => o.value),
    ["b", "a"],
  );
});

test("arrow keys move the active option and wrap", () => {
  assert.equal(nextIndex(-1, 3, "ArrowDown"), 0);
  assert.equal(nextIndex(2, 3, "ArrowDown"), 0);
  assert.equal(nextIndex(0, 3, "ArrowUp"), 2);
  assert.equal(nextIndex(-1, 3, "ArrowUp"), 2);
  assert.equal(nextIndex(1, 3, "Home"), 0);
  assert.equal(nextIndex(0, 3, "End"), 2);
  assert.equal(nextIndex(-1, 0, "ArrowDown"), -1);
});

test("keyAction maps keys to what the control does", () => {
  assert.equal(keyAction("ArrowDown", { open: false, active: -1 }), "open");
  assert.equal(keyAction("ArrowDown", { open: true, active: -1 }), "move");
  assert.equal(keyAction("Enter", { open: true, active: 1 }), "select");
  assert.equal(keyAction("Enter", { open: true, active: -1 }), "commit");
  assert.equal(keyAction("Enter", { open: false, active: -1 }), "commit");
  assert.equal(keyAction("Escape", { open: true, active: 0 }), "close");
  assert.equal(keyAction("Escape", { open: false, active: -1 }), "revert");
  assert.equal(keyAction("a", { open: true, active: 0 }), null);
});

test("resolveCommit matches by label or value, else custom only when allowed", () => {
  assert.deepEqual(resolveCommit(OPTS, "gpt oss 20b", false), OPTS[1]);
  assert.deepEqual(resolveCommit(OPTS, "llama-3.3-70b", false), OPTS[0]);
  assert.equal(resolveCommit(OPTS, "gpt", false), null);
  assert.deepEqual(resolveCommit(OPTS, " my-model ", true), {
    value: "my-model",
    label: "my-model",
    custom: true,
  });
  assert.equal(resolveCommit(OPTS, "   ", true), null);
});

test("statusText says how many options match", () => {
  assert.equal(statusText(0, "zz"), "No matches");
  assert.equal(statusText(1, "a"), "1 match");
  assert.equal(statusText(4, ""), "4 options");
  assert.equal(statusText(4, "a"), "4 matches");
});

test("modelOptions accepts strings and objects, drops switched-off models, labels by name", () => {
  const out = modelOptions([
    "plain-id",
    { id: "m1", display_name: "Model One", enabled: true },
    { id: "m2", display_name: "Off", enabled: false },
    { id: "m3" },
  ]);
  assert.deepEqual(out, [
    { value: "plain-id", label: "plain-id", description: "" },
    { value: "m1", label: "Model One", description: "m1" },
    { value: "m3", label: "m3", description: "" },
  ]);
});
