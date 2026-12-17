import { describe, expect, it } from "vitest";
import {
  type ContextSource,
  type ContextSourceKind,
  KNOWN_CONTEXT_SOURCE_KINDS,
  parseContextSource,
  parseVertical,
  VERTICAL_LIMITS,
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
      "vertical",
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

describe("Vertical schema (D-158)", () => {
  const base = {
    id: "v-1",
    name: "Zoho",
    description: "Zoho One and CRM for growing teams.",
    metadata: [{ key: "Who buys", value: "Sales directors" }],
    prompt: "Push discovery on current CRM.",
    archived: false,
    updated_at: 1_700_000_000_000,
  };

  it("accepts a vertical at every limit", () => {
    const v = parseVertical({
      ...base,
      name: "n".repeat(VERTICAL_LIMITS.name),
      description: "d".repeat(VERTICAL_LIMITS.description),
      metadata: Array.from({ length: VERTICAL_LIMITS.metadataPairs }, (_, i) => ({
        key: `k${i}`,
        value: "v",
      })),
      prompt: "p".repeat(VERTICAL_LIMITS.prompt),
    });
    expect(v.metadata).toHaveLength(12);
  });

  it("rejects over-limit fields, empty names, empty pairs and unknown fields", () => {
    expect(() => parseVertical({ ...base, name: "" })).toThrow();
    expect(() => parseVertical({ ...base, name: "n".repeat(61) })).toThrow();
    expect(() => parseVertical({ ...base, description: "d".repeat(201) })).toThrow();
    expect(() => parseVertical({ ...base, prompt: "p".repeat(1201) })).toThrow();
    const pairs = Array.from({ length: 13 }, () => ({ key: "k", value: "v" }));
    expect(() => parseVertical({ ...base, metadata: pairs })).toThrow();
    expect(() => parseVertical({ ...base, metadata: [{ key: "", value: "v" }] })).toThrow();
    expect(() => parseVertical({ ...base, extra: 1 })).toThrow();
  });
});
