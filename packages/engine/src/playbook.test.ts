/** Tests for upgraded bilingual PlaybookIndex & Contextual Bypass Gate (Slice 5). */
import { describe, expect, it } from "vitest";
import fixture from "./__tests__/bundle.json" with { type: "json" };
import {
  CONFIDENT,
  canBypassToPlaybook,
  normalizeArText,
  normalizeSearchToken,
  PlaybookIndex,
  stripArTashkeel,
  tokens,
} from "./playbook.ts";
import type { CallBundle, PlaybookEntry } from "./types.ts";

const bundle = fixture.bundle as unknown as CallBundle;

function mkEntry(
  partial: Partial<PlaybookEntry> & Pick<PlaybookEntry, "id" | "question" | "short_answer">,
): PlaybookEntry {
  return {
    kind: "faq",
    details: "",
    follow_up: "",
    tags: [],
    ...partial,
  };
}

describe("bilingual PlaybookIndex & Contextual Bypass Gate", () => {
  it("normalizes Arabic search tokens without altering display text and preserves EN tech tokens", () => {
    expect(stripArTashkeel("السِّعْرُ")).toBe("السعر");
    expect(normalizeArText("إدَارةُ")).toBe("اداره");
    expect(normalizeSearchToken("السِّعْرُ")).toBe("سعر");
    expect(normalizeSearchToken("والخِدْمَة")).toBe("خدمه");
    expect(normalizeSearchToken("إدارة")).toBe("اداره");
    expect(normalizeSearchToken("أو")).toBe("");
    expect(normalizeSearchToken("ال")).toBe("");
    expect(normalizeSearchToken("CRM")).toBe("crm");
    expect(normalizeSearchToken("API")).toBe("api");
    expect(tokens("API والربط")).toContain("api");

    const arFaq = mkEntry({
      id: "ar#1",
      kind: "faq",
      question: "هل يدعم النظام الربط عبر API؟",
      short_answer: "نعم، يوجد تكامل جاهز مع CRM عبر API.",
      details: "الربط السحابي يتم خلال يوم واحد.",
      tags: ["تكامل", "ربط"],
    });
    const arObj = mkEntry({
      id: "ar#obj",
      kind: "objection",
      question: "السعر غالي مقارنة بالمنافسين",
      short_answer: "نراجع العائد الشهري معك.",
      tags: ["سعر"],
    });
    const pb = new PlaybookIndex([arFaq, arObj]);
    const hit = pb.nearest("التكامل السحابى مع API");
    expect(hit?.entry.id).toBe("ar#1");
    expect(hit?.entry.question).toBe("هل يدعم النظام الربط عبر API؟");
    expect(hit?.entry.short_answer).toBe("نعم، يوجد تكامل جاهز مع CRM عبر API.");
  });

  it("enforces CONFIDENT = 0.72 and the Contextual Bypass Gate", () => {
    expect(CONFIDENT).toBe(0.72);
    const exactFaq = mkEntry({
      id: "f1",
      kind: "faq",
      question: "What is SLA?",
      short_answer: "SLA is 99.9%.",
      tags: ["sla"],
    });
    const weakFaq = mkEntry({
      id: "f2",
      kind: "faq",
      question: "What is your onboarding timeline?",
      short_answer: "Takes two weeks across kickoff, integration, training, and validation.",
    });
    const objEntry = mkEntry({
      id: "o1",
      kind: "objection",
      question: "Too expensive compared to competitors",
      short_answer: "Compare total ROI.",
      tags: ["expensive"],
    });
    const pb = new PlaybookIndex([exactFaq, weakFaq, objEntry]);

    const faqHit = pb.nearest("What is SLA?");
    expect(faqHit).not.toBeNull();
    expect(faqHit?.score).toBeGreaterThanOrEqual(0.72);
    expect(canBypassToPlaybook(faqHit, { turnKind: "question" })).toBe(true);
    expect(canBypassToPlaybook(faqHit, { turnKind: "objection" })).toBe(false);
    expect(canBypassToPlaybook(faqHit, { turnKind: "question", recentTopics: ["f1"] })).toBe(false);

    const weakHit = pb.nearest("onboarding?");
    expect(weakHit).not.toBeNull();
    expect(weakHit?.score).toBeLessThan(0.72);
    expect(canBypassToPlaybook(weakHit, { turnKind: "question" })).toBe(false);

    const objHit = pb.nearest("Too expensive compared to competitors");
    expect(canBypassToPlaybook(objHit, { turnKind: "question" })).toBe(false);
  });

  it("matches bundle.json Python lookups 100%", () => {
    const pb = new PlaybookIndex(bundle.playbook);
    for (const [text, id] of Object.entries(fixture.lookups)) {
      expect(pb.lookup(text)?.entry.id ?? null, text).toBe(id);
    }
  });
});
