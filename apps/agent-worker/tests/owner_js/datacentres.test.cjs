"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { DATA_CENTRES, fillPicker } = require("../../sotto_worker/cloud/owner/datacentres.js");

test("the list holds the nine Zoho data-centre codes, US first, the rest alphabetical", () => {
  const codes = DATA_CENTRES.map((d) => d.code);
  assert.deepEqual(codes, ["us", "au", "ca", "cn", "eu", "in", "jp", "sa", "uk"]);
  assert.deepEqual([...codes.slice(1)].sort(), codes.slice(1));
});

test("labels are unique and non-empty", () => {
  const labels = DATA_CENTRES.map((d) => d.label);
  assert.equal(new Set(labels).size, labels.length);
  for (const l of labels) assert.ok(l.length > 0);
});

function fakeDoc() {
  const made = [];
  return {
    made,
    createElement(tag) {
      assert.equal(tag, "option");
      const o = { value: "", textContent: "", defaultSelected: false, selected: false };
      made.push(o);
      return o;
    },
  };
}

test("fillPicker renders every code once, in order, with US as the default", () => {
  const doc = fakeDoc();
  const added = [];
  const select = {
    ownerDocument: doc,
    options: added,
    replaceChildren(...o) {
      added.length = 0;
      added.push(...o);
    },
  };
  fillPicker(select);
  fillPicker(select);
  assert.deepEqual(
    added.map((o) => o.value),
    DATA_CENTRES.map((d) => d.code),
  );
  assert.equal(added.filter((o) => o.defaultSelected).length, 1);
  assert.equal(added[0].defaultSelected, true);
  assert.equal(added[0].value, "us");
});
