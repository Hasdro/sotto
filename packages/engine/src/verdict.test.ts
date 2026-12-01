/** Tests for strict VerdictParser (Slice 4): SKIP/SAY/TIP/WARNING/NO_SAFE_ANSWER + allowedVerdicts. */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_BANNED_OPENERS,
  presentationForKind,
  sanitizeCard,
  splitWhy,
  VerdictParser,
} from "./turns.ts";

function feedAll(chunks: string[], allowedVerdicts?: readonly string[]) {
  const parser = new VerdictParser({
    banned: DEFAULT_BANNED_OPENERS,
    ...(allowedVerdicts ? { allowedVerdicts } : {}),
  });
  const shown = chunks.map((c) => parser.feed(c)).join("") + parser.finish();
  return {
    verdict: parser.verdict,
    kind: parser.kind,
    presentation: parser.presentation,
    shown,
  };
}

describe("strict VerdictParser (Slice 4)", () => {
  it.each([
    [["SAY:", " Ten", " percent."], "answer", "say", "say", "Ten percent."],
    [["TIP:", " Ask", " about timeline."], "answer", "tip", "tip", "Ask about timeline."],
    [
      ["WARNING:", " Never", " guarantee ROI."],
      "answer",
      "warning",
      "warning",
      "Never guarantee ROI.",
    ],
    [["ANSWER:", " Ten", " percent."], "answer", "answer", "say", "Ten percent."],
    [["ANS", "WER: Yes", " it is."], "answer", "answer", "say", "Yes it is."],
    [["  SAY:Yes"], "answer", "say", "say", "Yes"],
    [["NO_SAFE", "_ANSWER"], "no_answer", null, "say", ""],
    [["NO_SAFE_ANSWER", " because"], "no_answer", null, "say", ""],
    [["SKIP"], "skip", null, "say", ""],
    [["  skip", " — small talk"], "skip", null, "say", ""],
    // Malformed / unprefixed / truncated text MUST drop to SKIP (no fallback-to-answer).
    [["Sure, ", "ten percent."], "skip", null, "say", ""],
    [["Yes"], "skip", null, "say", ""],
    [["Skipping ahead"], "skip", null, "say", ""],
    [["SKIP_OTHER"], "skip", null, "say", ""],
    [["NO_SAFE_ANSWER_V2"], "skip", null, "say", ""],
    [["AN"], "skip", null, "say", ""],
    [["NO_SAFE"], "skip", null, "say", ""],
    [[], "skip", null, "say", ""],
    [["SAY: I hear you.\nWHY: Only insight."], "skip", null, "say", ""],
  ])("parses %j -> %s", (chunks, verdict, kind, presentation, shown) => {
    expect(feedAll(chunks)).toEqual({ verdict, kind, presentation, shown });
  });

  it("holds pending state across prefix chunks and strips trailing incomplete WHY", () => {
    const p1 = new VerdictParser();
    expect(p1.feed("NO_")).toBe("");
    expect(p1.verdict).toBe("pending");
    const p2 = new VerdictParser();
    expect(p2.feed("SKI")).toBe("");
    expect(p2.verdict).toBe("pending");
    expect(p2.feed("P")).toBe("");
    expect(p2.finish()).toBe("");
    expect(p2.verdict).toBe("skip");

    expect(feedAll(["SAY: Confirmed.\nWHY"])).toEqual({
      verdict: "answer",
      kind: "say",
      presentation: "say",
      shown: "Confirmed.",
    });
  });

  it("enforces per-org allowedVerdicts cleanly", () => {
    expect(feedAll(["TIP: Pause."], ["skip", "say"])).toMatchObject({
      verdict: "skip",
      kind: null,
      shown: "",
    });
    expect(feedAll(["WARNING: Stop."], ["skip", "say"])).toMatchObject({
      verdict: "skip",
      kind: null,
      shown: "",
    });
    expect(feedAll(["SAY: Hi."], ["skip", "tip"])).toMatchObject({
      verdict: "skip",
      kind: null,
      shown: "",
    });
    expect(feedAll(["ANSWER: Hi."], ["skip", "tip"])).toMatchObject({
      verdict: "skip",
      kind: null,
      shown: "",
    });
    expect(feedAll(["NO_SAFE_ANSWER"], ["skip", "say"])).toMatchObject({
      verdict: "skip",
      kind: null,
      shown: "",
    });
    // Explicit skip disabled -> falls back to no_answer when no_safe_answer is active.
    expect(feedAll(["SKIP"], ["say", "no_safe_answer"])).toMatchObject({
      verdict: "no_answer",
      kind: null,
      shown: "",
    });
    expect(feedAll(["SKIP — no"], ["say", "no_safe_answer"])).toMatchObject({
      verdict: "no_answer",
      kind: null,
      shown: "",
    });
    expect(feedAll(["SKIP"], ["say"])).toMatchObject({
      verdict: "skip",
      kind: null,
      shown: "",
    });
  });

  it("exposes splitWhy, sanitizeCard, and presentationForKind helpers", () => {
    expect(presentationForKind("tip")).toBe("tip");
    expect(presentationForKind("warning")).toBe("warning");
    expect(presentationForKind("say")).toBe("say");
    expect(presentationForKind(null)).toBe("say");

    expect(splitWhy("Book Thursday.\nWHY: Locks next step.")).toEqual({
      main: "Book Thursday.",
      why: "Locks next step.",
    });
    expect(splitWhy("Plain line.")).toEqual({ main: "Plain line.", why: null });

    const sanitized = sanitizeCard(
      "Great question! We can book a quick Friday demo so you see it live. " +
        "And we also add five extra onboarding sessions for free next month.\n" +
        "WHY: Keeps the buyer focused on a concrete next step instead of debating endlessly.",
    );
    expect(sanitized.strips).toBe(1);
    expect(sanitized.cuts).toBe(2);
    expect(sanitized.main.split(/\s+/).length).toBeLessThanOrEqual(18);
    expect(sanitized.why?.split(/\s+/).length).toBeLessThanOrEqual(12);
  });
});
