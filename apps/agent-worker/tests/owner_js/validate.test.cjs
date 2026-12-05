"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  isBlank,
  isEmail,
  messageFor,
  missingFor,
} = require("../../sotto_worker/cloud/owner/validate.js");

const rule = (label, value, extra = {}) => ({ label, value: () => value, ...extra });

test("isBlank treats empty and whitespace-only values as missing", () => {
  assert.equal(isBlank(""), true);
  assert.equal(isBlank("   "), true);
  assert.equal(isBlank(null), true);
  assert.equal(isBlank(undefined), true);
  assert.equal(isBlank("x"), false);
  assert.equal(isBlank("0"), false);
});

test("isEmail accepts one address and rejects the obvious non-addresses", () => {
  assert.equal(isEmail("a@b.co"), true);
  assert.equal(isEmail("a@b"), false);
  assert.equal(isEmail("a b@c.co"), false);
  assert.equal(isEmail(""), false);
});

test("missingFor lists every empty required field, in order, with the default reason", () => {
  const items = missingFor([rule("Name", ""), rule("Base URL", "https://x"), rule("Key", "  ")]);
  assert.deepEqual(items, [
    { label: "Name", reason: "is required" },
    { label: "Key", reason: "is required" },
  ]);
});

test("missingFor returns nothing when every field is valid", () => {
  assert.deepEqual(missingFor([rule("Name", "a"), rule("Key", "b")]), []);
});

test("a conditional rule is skipped while it does not apply", () => {
  let mode = "bearer";
  const rules = [
    rule("Name", "acme"),
    { label: "Custom header name", value: () => "", applies: () => mode === "custom-header" },
  ];
  assert.deepEqual(missingFor(rules), []);
  mode = "custom-header";
  assert.deepEqual(missingFor(rules), [{ label: "Custom header name", reason: "is required" }]);
});

test("a custom validator names its own reason once the field is not blank", () => {
  const rules = [
    rule("New password", "short", {
      valid: (v) => v.length >= 10,
      reason: "must be at least 10 characters",
    }),
  ];
  assert.deepEqual(missingFor(rules), [
    { label: "New password", reason: "must be at least 10 characters" },
  ]);
  const blank = [rule("New password", "", { valid: (v) => v.length >= 10, reason: "must be x" })];
  assert.deepEqual(missingFor(blank), [{ label: "New password", reason: "is required" }]);
});

test("messageFor reads naturally for one, two and many missing fields", () => {
  assert.equal(messageFor([]), "");
  assert.equal(messageFor([{ label: "Name", reason: "is required" }]), "Name is required");
  assert.equal(
    messageFor([
      { label: "Name", reason: "is required" },
      { label: "Key", reason: "is required" },
    ]),
    "Name and Key are required",
  );
  assert.equal(
    messageFor([
      { label: "A", reason: "is required" },
      { label: "B", reason: "is required" },
      { label: "C", reason: "is required" },
    ]),
    "A, B and C are required",
  );
  assert.equal(
    messageFor([
      { label: "Name", reason: "is required" },
      { label: "Password", reason: "must be at least 10 characters" },
    ]),
    "Name is required; Password must be at least 10 characters",
  );
});
