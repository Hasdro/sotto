"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");

// A plain in-memory localStorage, so the test never depends on Node's own Web Storage flags.
const store = new Map();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  writable: true,
  value: {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  },
});
const C = require("../../sotto_worker/cloud/owner/collapsible.js");

const PREFIX = "sotto.owner.collapsible.v1:";
const HINT = "sotto.owner.collapsible.owner";

test("the owner part of a key is a short hash of the email, never the email (D-163)", () => {
  const id = C.ownerKey(" Owner@Example.com ");
  assert.match(id, /^o[0-9a-f]{8}$/);
  assert.equal(id, C.ownerKey("owner@example.com"));
  assert.notEqual(id, C.ownerKey("other@example.com"));
  assert.equal(C.ownerKey(""), "anon");
  assert.equal(C.ownerKey(id), id);
  const key = C.storageKey("owner@example.com", "Company", "sec-users");
  assert.equal(key, `${PREFIX}${id}:company:sec-users`);
  assert.ok(!key.includes("@"));
});

test("state is '1' or '0' per owner, page and section; unknown keys use the default", () => {
  store.clear();
  C.setOwner("a@x.test");
  const me = C.getOwner();
  assert.equal(C.readState(me, "company", "sec-plan", true), true);
  C.writeState(me, "company", "sec-plan", false);
  assert.equal(C.readState(me, "company", "sec-plan", true), false);
  assert.equal(C.readState(me, "index", "sec-plan", true), true);
  assert.equal(C.readState(C.ownerKey("b@x.test"), "company", "sec-plan", true), true);
  for (const [k, v] of store) {
    assert.ok(!k.includes("@") && !v.includes("@"), `no email in ${k}=${v}`);
    if (k.startsWith(PREFIX)) assert.ok(v === "0" || v === "1");
  }
});

test("the owner hint holds the hashed id and is forgotten on sign-out", () => {
  store.clear();
  C.setOwner("a@x.test");
  assert.equal(store.get(HINT), C.ownerKey("a@x.test"));
  C.clearOwner();
  assert.equal(C.getOwner(), "anon");
  assert.equal(store.has(HINT), false);
});
