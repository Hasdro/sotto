const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { redactString, redactRecord } = require("../crash-safety.cjs");

const SCHEMA = path.join(__dirname, "../../../packages/shared/schema");
const cases = JSON.parse(fs.readFileSync(path.join(SCHEMA, "redaction-cases.json"), "utf8"));

test("desktop redaction.json is byte-identical to the canonical spec (RED-02)", () => {
  const canonical = fs.readFileSync(path.join(SCHEMA, "redaction.json"));
  assert.ok(fs.readFileSync(path.join(__dirname, "../redaction.json")).equals(canonical));
  const worker = path.join(__dirname, "../../agent-worker/sotto_worker/cloud/redaction.json");
  assert.ok(fs.readFileSync(worker).equals(canonical));
});

test("log profile matches the shared cases", () => {
  for (const { input, expected } of cases.log) {
    assert.equal(redactString(input), expected, input);
  }
});

test("blocked keys match the shared cases", () => {
  const meta = {};
  for (const k of [...cases.blocked_keys.blocked, ...cases.blocked_keys.allowed]) meta[k] = "v";
  assert.deepEqual(Object.keys(redactRecord(meta)).sort(), [...cases.blocked_keys.allowed].sort());
});
