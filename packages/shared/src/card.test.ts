import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CARD_PRESENTATIONS,
  CARD_PROTOCOL_VERSION,
  cardMessageJsonSchema,
  defaultCardPresentation,
  parseCardMessage,
  resolveCardPresentation,
} from "./card.ts";

const fixtures = join(import.meta.dirname, "..", "fixtures", "cards");
const load = (dir: string) =>
  readdirSync(join(fixtures, dir))
    .filter((f) => f.endsWith(".json"))
    .map((f) => [f, JSON.parse(readFileSync(join(fixtures, dir, f), "utf8"))] as const);

const BASE_CARD = {
  v: 1 as const,
  card_id: "6f1c2a52-3b7e-4d0a-9a51-0c3f8e2b7d11",
  call_id: "0b8f3c1e-7a2d-4e6f-8c9b-1d2e3f4a5b6c",
  seq: 0,
  type: "answer" as const,
  source: "ai" as const,
  delta: "We offer flexible payment plans.",
  done: true,
};

describe("card protocol v1", () => {
  it.each(load("valid"))("accepts valid/%s", (_name, msg) => {
    const card = parseCardMessage(msg);
    expect(card.v).toBe(CARD_PROTOCOL_VERSION);
  });

  it.each(load("invalid"))("rejects invalid/%s", (_name, msg) => {
    expect(() => parseCardMessage(msg)).toThrow();
  });

  it("keeps the committed JSON Schema in sync with the zod schema", () => {
    const committed = JSON.parse(
      readFileSync(join(import.meta.dirname, "..", "schema", "card.v1.schema.json"), "utf8"),
    );
    expect(committed).toEqual(cardMessageJsonSchema());
  });

  it("accepts optional presentation values and null while rejecting unknown ones", () => {
    expect(CARD_PRESENTATIONS).toEqual(["say", "tip", "warning", "holding"]);
    for (const presentation of [...CARD_PRESENTATIONS, null]) {
      const parsed = parseCardMessage({ ...BASE_CARD, presentation });
      expect(parsed.presentation).toBe(presentation);
    }
    expect(() => parseCardMessage({ ...BASE_CARD, presentation: "shout" })).toThrow();
  });

  it("resolves default presentation from card type when presentation is null or absent", () => {
    expect(defaultCardPresentation("warning")).toBe("warning");
    expect(defaultCardPresentation("holding")).toBe("holding");
    expect(defaultCardPresentation("answer")).toBe("say");
    expect(defaultCardPresentation("question")).toBe("say");
    expect(defaultCardPresentation("objection")).toBe("say");
    expect(defaultCardPresentation("signal")).toBe("say");

    expect(resolveCardPresentation(parseCardMessage(BASE_CARD))).toBe("say");
    expect(
      resolveCardPresentation(
        parseCardMessage({ ...BASE_CARD, type: "warning", presentation: null }),
      ),
    ).toBe("warning");
    expect(
      resolveCardPresentation(
        parseCardMessage({ ...BASE_CARD, type: "signal", presentation: "tip" }),
      ),
    ).toBe("tip");
  });
});
