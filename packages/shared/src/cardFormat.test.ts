import { describe, expect, it } from "vitest";
import { formatCardContent } from "./cardFormat.ts";

describe("formatCardContent", () => {
  it("splits optional \\nWHY: case-insensitively and returns clean main and copyText", () => {
    const out = formatCardContent(
      "Offer the 14-day pilot first.\nwhy: Lowers buyer friction while keeping urgency.",
    );
    expect(out).toEqual({
      main: "Offer the 14-day pilot first.",
      displayText: "Offer the 14-day pilot first.",
      copyText: "Offer the 14-day pilot first.",
      why: "Lowers buyer friction while keeping urgency.",
      isTip: false,
      isWarning: false,
      isHolding: false,
    });
  });

  it("strips stray leading SAY:, TIP:, ANSWER:, WARNING: prefixes without altering body text", () => {
    expect(formatCardContent("SAY: Ask what CRM they use today.")).toMatchObject({
      main: "Ask what CRM they use today.",
      displayText: "Ask what CRM they use today.",
      copyText: "Ask what CRM they use today.",
      isTip: false,
    });

    expect(formatCardContent("answer: Yes, we integrate with their ERP.")).toMatchObject({
      main: "Yes, we integrate with their ERP.",
      displayText: "Yes, we integrate with their ERP.",
      copyText: "Yes, we integrate with their ERP.",
    });

    expect(
      formatCardContent("WARNING: Do not promise custom SLA dates.\nWHY: Requires legal review.", {
        type: "warning",
      }),
    ).toEqual({
      main: "Do not promise custom SLA dates.",
      displayText: "Do not promise custom SLA dates.",
      copyText: "Do not promise custom SLA dates.",
      why: "Requires legal review.",
      isTip: false,
      isWarning: true,
      isHolding: false,
    });
  });

  it("formats tip presentation cleanly with [Tip: ...] displayText while keeping copyText clean", () => {
    const out = formatCardContent("TIP: Pause and let the CFO answer first.\nWHY: Avoid rushing.", {
      presentation: "tip",
      type: "question",
    });
    expect(out).toEqual({
      main: "Pause and let the CFO answer first.",
      displayText: "[Tip: Pause and let the CFO answer first.]",
      copyText: "Pause and let the CFO answer first.",
      why: "Avoid rushing.",
      isTip: true,
      isWarning: false,
      isHolding: false,
    });
  });

  it("treats legacy TIP: prefix without presentation as a tip unless presentation overrides", () => {
    expect(formatCardContent("TIP: Confirm decision timeline.")).toMatchObject({
      main: "Confirm decision timeline.",
      displayText: "[Tip: Confirm decision timeline.]",
      copyText: "Confirm decision timeline.",
      isTip: true,
    });
    expect(
      formatCardContent("TIP: Confirm decision timeline.", { presentation: "say" }),
    ).toMatchObject({
      main: "Confirm decision timeline.",
      displayText: "Confirm decision timeline.",
      copyText: "Confirm decision timeline.",
      isTip: false,
    });
    expect(
      formatCardContent("TIP: Ask about Q3 timeline.", {
        presentation: null,
        type: "question",
      }),
    ).toEqual({
      main: "Ask about Q3 timeline.",
      displayText: "[Tip: Ask about Q3 timeline.]",
      copyText: "Ask about Q3 timeline.",
      why: null,
      isTip: true,
      isWarning: false,
      isHolding: false,
    });
  });

  it("handles holding presentation and type cleanly", () => {
    const out = formatCardContent("Let me confirm that for you.", {
      type: "holding",
      presentation: "holding",
    });
    expect(out).toMatchObject({
      main: "Let me confirm that for you.",
      displayText: "Let me confirm that for you.",
      copyText: "Let me confirm that for you.",
      isTip: false,
      isWarning: false,
      isHolding: true,
    });
  });

  it("handles empty or prefix-only streaming chunks safely without emitting empty [Tip: ]", () => {
    expect(formatCardContent("TIP:", { presentation: "tip" })).toMatchObject({
      main: "",
      displayText: "",
      copyText: "",
      why: null,
      isTip: true,
    });
    expect(formatCardContent("   ")).toMatchObject({
      main: "",
      displayText: "",
      copyText: "",
      why: null,
    });
  });

  it("never mutates Arabic text or embedded English product terms (CRM, API, cloud, ERP)", () => {
    const ar = "نسألهم كيف يربطون نظام CRM و API مع cloud و ERP حالياً.";
    const out = formatCardContent(`SAY: ${ar}\nWHY: لفهم البنية الحالية.`, {
      presentation: "say",
      type: "question",
    });
    expect(out.main).toBe(ar);
    expect(out.displayText).toBe(ar);
    expect(out.copyText).toBe(ar);
    expect(out.why).toBe("لفهم البنية الحالية.");
  });
});
