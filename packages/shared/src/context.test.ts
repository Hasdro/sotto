import { describe, expect, it } from "vitest";
import {
  type ContextSource,
  type ContextSourceKind,
  KNOWN_CONTEXT_SOURCE_KINDS,
  parseContextSource,
} from "./index.ts";

describe("ContextSource schema", () => {
  it("accepts all known kinds and arbitrary integration:* kinds", () => {
    expect(KNOWN_CONTEXT_SOURCE_KINDS).toEqual([
      "company_dna",
      "playbook",
      "call_state",
      "agent_note",
      "prior_calls",
      "game_plan",
      "crm:zoho",
    ]);
    const kinds: ContextSourceKind[] = [
      ...KNOWN_CONTEXT_SOURCE_KINDS,
      "integration:hubspot",
      "integration:salesforce-eu",
    ];
    for (const kind of kinds) {
      const parsed: ContextSource = parseContextSource({
        source_id: `src-${kind}`,
        kind,
        label: "Source label",
        content: "Context body",
        priority: 80,
        updated_at: 1_700_000_000_000,
      });
      expect(parsed.kind).toBe(kind);
    }
  });

  it("rejects empty/uppercase/malformed integration:* suffixes, unknown kinds, and unknown fields", () => {
    const base = {
      source_id: "src-1",
      label: "Test",
      content: "Body",
      priority: 10,
      updated_at: 100,
    };
    expect(() => parseContextSource({ ...base, kind: "integration:" })).toThrow();
    expect(() => parseContextSource({ ...base, kind: "integration:HubSpot" })).toThrow();
    expect(() => parseContextSource({ ...base, kind: "integration:-bad" })).toThrow();
    expect(() => parseContextSource({ ...base, kind: "crm:hubspot" })).toThrow();
    expect(() => parseContextSource({ ...base, kind: "company_dna", extra: true })).toThrow();
    expect(() => parseContextSource({ ...base, kind: "company_dna", updated_at: -1 })).toThrow();
  });
});
