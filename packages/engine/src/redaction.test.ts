import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import cases from "../../shared/schema/redaction-cases.json" with { type: "json" };
import { scrubIntelligenceText } from "./review.ts";

const SCHEMA = new URL("../../shared/schema/", import.meta.url);
const read = (rel: string) => readFileSync(new URL(rel, SCHEMA));

describe("redaction parity (RED-02)", () => {
  it("generated copies are byte-identical to the canonical spec", () => {
    const canonical = read("redaction.json");
    for (const copy of [
      new URL("../../../apps/desktop/redaction.json", SCHEMA),
      new URL("../../../apps/agent-worker/sotto_worker/cloud/redaction.json", SCHEMA),
    ]) {
      expect(readFileSync(copy).equals(canonical)).toBe(true);
    }
  });

  it.each(cases.pii)("pii profile: $input", ({ input, expected }) => {
    expect(scrubIntelligenceText(input)).toBe(expected);
  });
});
