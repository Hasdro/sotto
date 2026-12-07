"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  splitCodes,
  makeIndex,
  auditSubject,
  GLOSSARY_URL,
} = require("../../sotto_worker/cloud/owner/labels.js");

const REGISTRY = {
  feature_groups: ["Live call", "Admin & Platform"],
  features: [
    { id: "call_state", name: "Call state", group: "Live call", description: "Tracks stage." },
  ],
  prompts: [{ id: "summary", name: "After-call summary", description: "Saved to the CRM." }],
  stages: [
    { id: "summary", name: "After-call summary", description: "Summarises the finished call." },
    { id: "stt", name: "Speech-to-text (main)", description: "Transcribes live call audio." },
  ],
  engine_settings: [
    { id: "verdicts.skip", name: "Allow staying silent", description: "No card needed." },
  ],
  engine_patterns: [
    {
      prefix: "context_sources.integration:",
      name: "Integration source",
      description: "Context from it.",
    },
  ],
};

test("decision and requirement codes are split out of the text, the rest is kept", () => {
  assert.deepEqual(splitCodes("Meets R1 · p95 900 ms"), [
    "Meets ",
    { code: "R1" },
    " · p95 900 ms",
  ]);
  assert.deepEqual(splitCodes("keys (D-059)."), ["keys (", { code: "D-059" }, ")."]);
  assert.deepEqual(splitCodes("(D-060, D-061)"), [
    "(",
    { code: "D-060" },
    ", ",
    { code: "D-061" },
    ")",
  ]);
  assert.deepEqual(splitCodes("R4"), [{ code: "R4" }]);
  assert.deepEqual(splitCodes("R5a holds"), [{ code: "R5a" }, " holds"]);
  assert.deepEqual(splitCodes("no codes: ID-0591, xR1, R1x"), ["no codes: ID-0591, xR1, R1x"]);
  assert.deepEqual(splitCodes(""), []);
  assert.deepEqual(splitCodes(null), []);
});

test("the glossary lives at one URL", () => {
  assert.equal(GLOSSARY_URL, "/owner/glossary.html");
});

test("the index finds features, prompts and engine settings by their raw key", () => {
  const ix = makeIndex(REGISTRY);
  assert.deepEqual(ix.groups, ["Live call", "Admin & Platform"]);
  assert.equal(ix.featureEntry("call_state").name, "Call state");
  assert.equal(ix.featureEntry("call_state").group, "Live call");
  assert.equal(ix.promptEntry("summary").name, "After-call summary");
  assert.equal(ix.stageEntry("stt").name, "Speech-to-text (main)");
  assert.equal(ix.stageEntry("nope"), null);
  assert.equal(ix.engineEntry("verdicts.skip").description, "No card needed.");
  assert.equal(ix.featureEntry("nope"), null);
  assert.equal(ix.promptEntry("call_state"), null);
});

test("a company's own integration source is named from the pattern", () => {
  const ix = makeIndex(REGISTRY);
  assert.deepEqual(ix.engineEntry("context_sources.integration:hubspot"), {
    id: "context_sources.integration:hubspot",
    name: "Integration source: hubspot",
    description: "Context from it.",
  });
  assert.equal(ix.engineEntry("context_sources.integration:"), null);
  assert.equal(ix.engineEntry("context_sources.unknown"), null);
});

test("an empty or missing registry names nothing", () => {
  const ix = makeIndex(null);
  assert.deepEqual(ix.groups, []);
  assert.equal(ix.featureEntry("call_state"), null);
  assert.equal(ix.engineEntry("verdicts.skip"), null);
});

test("audit details that start with a registry key get its name", () => {
  const ix = makeIndex(REGISTRY);
  assert.deepEqual(auditSubject(ix, "owner.engine.platform.set", "verdicts.skip=false"), {
    name: "Allow staying silent",
    key: "verdicts.skip",
    rest: " = false",
  });
  assert.deepEqual(auditSubject(ix, "owner.engine.platform.reset", "verdicts.skip"), {
    name: "Allow staying silent",
    key: "verdicts.skip",
    rest: "",
  });
  assert.deepEqual(
    auditSubject(ix, "engine.override.set", "context_sources.integration:hubspot=true"),
    {
      name: "Integration source: hubspot",
      key: "context_sources.integration:hubspot",
      rest: " = true",
    },
  );
  assert.deepEqual(
    auditSubject(ix, "owner.features.kill", "call_state killed for every organisation"),
    { name: "Call state", key: "call_state", rest: " killed for every organisation" },
  );
  assert.deepEqual(auditSubject(ix, "features.toggle", "call_state off"), {
    name: "Call state",
    key: "call_state",
    rest: " off",
  });
  assert.deepEqual(auditSubject(ix, "prompt.created", "summary v2 (platform)"), {
    name: "After-call summary",
    key: "summary",
    rest: " v2 (platform)",
  });
  assert.deepEqual(auditSubject(ix, "owner.prompt.unpublished", "summary (company)"), {
    name: "After-call summary",
    key: "summary",
    rest: " (company)",
  });
  assert.deepEqual(auditSubject(ix, "owner.route.set", "summary=groq/some-model"), {
    name: "After-call summary",
    key: "summary",
    rest: " = groq/some-model",
  });
  assert.deepEqual(auditSubject(ix, "owner.route.reset", "summary"), {
    name: "After-call summary",
    key: "summary",
    rest: "",
  });
  assert.deepEqual(auditSubject(ix, "routing_job.staged", "stt=deepgram/nova-3 on test"), {
    name: "Speech-to-text (main)",
    key: "stt",
    rest: " = deepgram/nova-3 on test",
  });
  assert.deepEqual(auditSubject(ix, "owner.stage.tested", "stt (deepgram/nova-3): ok (120 ms)"), {
    name: "Speech-to-text (main)",
    key: "stt",
    rest: " (deepgram/nova-3): ok (120 ms)",
  });
});

test("other audit details are left as they are", () => {
  const ix = makeIndex(REGISTRY);
  // The same word under an unrelated action is not that registry entry.
  assert.equal(auditSubject(ix, "owner.billing.set", "summary=groq/some-model"), null);
  assert.equal(auditSubject(ix, "owner.engine.platform.set", "timing.unknown=5"), null);
  assert.equal(auditSubject(ix, "owner.features.entitlement", '{"call_state": true}'), null);
  assert.equal(auditSubject(ix, "company.created", "call_state"), null);
  assert.equal(auditSubject(null, "owner.features.kill", "call_state restored"), null);
  assert.equal(auditSubject(ix, "owner.features.kill", ""), null);
});
