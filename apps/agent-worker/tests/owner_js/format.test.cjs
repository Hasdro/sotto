"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { fmtTime, fmtTimeWithAgo, plural } = require("../../sotto_worker/cloud/owner/format.js");

test("a winter date is shown in Asia/Dubai (UTC+4) with the GST suffix", () => {
  assert.equal(fmtTime(Date.UTC(2026, 11, 4, 17, 40)), "04 Dec 2026, 21:40 GST");
});

test("a summer date has no daylight-saving shift (Dubai stays UTC+4)", () => {
  assert.equal(fmtTime(Date.UTC(2026, 6, 15, 8, 5)), "15 Jul 2026, 12:05 GST");
  assert.equal(fmtTime(Date.UTC(2026, 8, 3, 0, 0)), "03 Sep 2026, 04:00 GST");
});

test("midnight rolls the date over in Dubai, not in UTC", () => {
  assert.equal(fmtTime(Date.UTC(2026, 11, 31, 20, 0)), "01 Jan 2027, 00:00 GST");
  assert.equal(fmtTime(Date.UTC(2026, 11, 31, 19, 59)), "31 Dec 2026, 23:59 GST");
});

test("a missing time is a dash", () => {
  assert.equal(fmtTime(null), "—");
  assert.equal(fmtTime(undefined), "—");
  assert.equal(fmtTime(0), "—");
});

test("fmtTimeWithAgo keeps the absolute time first and the relative time secondary", () => {
  const at = Date.UTC(2026, 11, 4, 17, 40);
  const day = 86400000;
  assert.equal(fmtTimeWithAgo(at, at + 30000), "04 Dec 2026, 21:40 GST (just now)");
  assert.equal(fmtTimeWithAgo(at, at + 5 * 60000), "04 Dec 2026, 21:40 GST (5 min ago)");
  assert.equal(fmtTimeWithAgo(at, at + 3 * 3600000), "04 Dec 2026, 21:40 GST (3 h ago)");
  assert.equal(fmtTimeWithAgo(at, at + day), "04 Dec 2026, 21:40 GST (1 day ago)");
  assert.equal(fmtTimeWithAgo(at, at + 9 * day), "04 Dec 2026, 21:40 GST (9 days ago)");
  assert.equal(fmtTimeWithAgo(null), "never");
});

test("plural picks the singular only for exactly one", () => {
  assert.equal(plural(0, "company", "companies"), "companies");
  assert.equal(plural(1, "company", "companies"), "company");
  assert.equal(plural(2, "company", "companies"), "companies");
  assert.equal(plural(3, "stage"), "stages");
  assert.equal(plural(1, "stage"), "stage");
});
