"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { addressWithSection } = require("../../sotto_worker/cloud/owner/report-issue.js");

const SECTIONS = ["sec-plan", "sec-users", "sec-models", "sec-danger"];
const BASE = "https://us3.example.test/owner/company.html?id=c-1";

test("the section in the current address is kept (debt 5)", () => {
  assert.equal(addressWithSection(`${BASE}#sec-models`, SECTIONS), `${BASE}#sec-models`);
  assert.equal(addressWithSection(`${BASE}#sec-danger`, SECTIONS), `${BASE}#sec-danger`);
});

test("no fragment gives the page address alone", () => {
  assert.equal(addressWithSection(BASE, SECTIONS), BASE);
  assert.equal(addressWithSection(`${BASE}#`, SECTIONS), BASE);
});

test("a fragment that names no section of the page is dropped", () => {
  assert.equal(addressWithSection(`${BASE}#token=secret`, SECTIONS), BASE);
  assert.equal(addressWithSection(`${BASE}#sec-unknown`, SECTIONS), BASE);
  assert.equal(addressWithSection(`${BASE}#sec-plan#x`, SECTIONS), BASE);
});
