import { describe, expect, it } from "vitest";
import { CARD_KINDS, contrastRatio, type Hex, type Theme, themes } from "./tokens.ts";

const keys = (o: object) => Object.keys(o).sort();
const STATUS = ["success", "caution", "danger", "info"] as const;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
type ColorKey = keyof Theme["color"];

/** Every text-on-fill pair the UI renders (DESIGN.md §3). Text needs 4.5:1 (WCAG 1.4.3). */
const TEXT_PAIRS: [fg: ColorKey, bg: ColorKey][] = [
  ["text", "background"],
  ["textMuted", "background"],
  ["text", "surface"],
  ["textMuted", "surface"],
  ["text", "surfaceSunken"],
  ["textMuted", "surfaceSunken"],
  ["text", "bubble"],
  ["textMuted", "bubble"],
  ["primary", "surfaceSunken"],
  ["primary", "background"],
  ["primary", "surface"],
  ["onPrimary", "primary"],
  ["onDanger", "danger"],
  ["danger", "background"],
  ["danger", "surface"],
  ["danger", "surfaceSunken"],
  ["positive", "surface"],
  ["negative", "surface"],
  ["positive", "background"],
  ["negative", "background"],
  ["onInverseSurface", "inverseSurface"],
  ["onToast", "toastFill"],
  ["text", "surfaceRaised"],
  ["textMuted", "surfaceRaised"],
  ["noticeText", "noticeFill"],
  ["signal", "background"],
  ["signal", "surface"],
  ["onPrimary", "signal"],
  ["onSignalFill", "signalFill"],
];

/** Control outlines and the focus ring need 3:1 against what they sit on (WCAG 1.4.11). */
const NON_TEXT_PAIRS: [fg: ColorKey, bg: ColorKey][] = [
  ["borderStrong", "background"],
  ["borderStrong", "surface"],
  ["focus", "background"],
  ["focus", "surface"],
  ["noticeBorder", "noticeFill"],
  ["focus", "surfaceRaised"],
  ["borderStrong", "surfaceRaised"],
  // UI-006: the outline button's edge on a sunken panel (the context rail, the prep coach).
  ["borderStrong", "surfaceSunken"],
];

describe("design tokens", () => {
  it("light and dark define the same colour tokens", () => {
    expect(keys(themes.dark.color)).toEqual(keys(themes.light.color));
    expect(keys(themes.dark.card)).toEqual(keys(themes.light.card));
    for (const kind of CARD_KINDS) {
      expect(keys(themes.dark.card[kind])).toEqual(keys(themes.light.card[kind]));
    }
  });

  it("defines a palette for every card type in the protocol", () => {
    expect(keys(themes.light.card)).toEqual([...CARD_KINDS].sort());
  });

  it("uses lowercase #rrggbb everywhere, so contrast maths is exact", () => {
    const all: Hex[] = [
      ...Object.values(themes.light.color),
      ...Object.values(themes.dark.color),
      ...CARD_KINDS.flatMap((k) => [
        ...Object.values(themes.light.card[k]),
        ...Object.values(themes.dark.card[k]),
      ]),
    ];
    for (const hex of all) expect(hex).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("the dark toast is a raised dark surface with a visible border, not inverted (UX-40)", () => {
    const d = themes.dark.color;
    expect(d.toastFill).toBe(d.surfaceRaised);
    // Darker than its own text, like every other dark surface.
    expect(contrastRatio(d.toastFill, "#000000")).toBeLessThan(contrastRatio(d.onToast, "#000000"));
    expect(contrastRatio(d.toastBorder, d.background)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(d.toastBorder, d.toastFill)).toBeGreaterThanOrEqual(3);
  });

  describe.each(["light", "dark"] as const)("%s theme meets WCAG 2.2 AA", (name) => {
    const t = themes[name];

    it("body text on background ≥ 4.5:1", () => {
      expect(contrastRatio(t.color.text, t.color.background)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.color.textMuted, t.color.background)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.color.text, t.color.surface)).toBeGreaterThanOrEqual(4.5);
    });

    it.each(TEXT_PAIRS)("text %s on %s ≥ 4.5:1", (fg, bg) => {
      expect(contrastRatio(t.color[fg], t.color[bg])).toBeGreaterThanOrEqual(4.5);
    });

    it.each(NON_TEXT_PAIRS)("control %s on %s ≥ 3:1", (fg, bg) => {
      expect(contrastRatio(t.color[fg], t.color[bg])).toBeGreaterThanOrEqual(3);
    });

    it.each(CARD_KINDS)("%s card text on its fill ≥ 4.5:1", (type) => {
      const card = t.card[type];
      expect(contrastRatio(card.text, card.fill)).toBeGreaterThanOrEqual(4.5);
    });

    it.each(CARD_KINDS)("%s card meta line on its fill ≥ 4.5:1", (type) => {
      const card = t.card[type];
      expect(contrastRatio(card.muted, card.fill)).toBeGreaterThanOrEqual(4.5);
    });

    it.each(CARD_KINDS)("%s card icon glyph (fill colour) on its accent disc ≥ 4.5:1", (type) => {
      const card = t.card[type];
      expect(contrastRatio(card.fill, card.accent)).toBeGreaterThanOrEqual(4.5);
    });

    it.each(CARD_KINDS)("%s card accent on the page background ≥ 3:1 (compact cards)", (type) => {
      expect(contrastRatio(t.card[type].accent, t.color.background)).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(t.card[type].accent, t.color.surface)).toBeGreaterThanOrEqual(3);
    });

    it.each(CARD_KINDS)("the R2 notice is readable inside a %s card", (type) => {
      // The notice keeps its own fill; its border must still separate it from the card fill.
      expect(contrastRatio(t.color.noticeText, t.color.noticeFill)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.color.noticeBorder, t.card[type].fill)).toBeGreaterThanOrEqual(3);
    });

    it.each(CARD_KINDS)("%s hero card: sentence and meta line on the hero fill ≥ 4.5:1", (type) => {
      const card = t.card[type];
      expect(contrastRatio(card.heroText, card.heroFill)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(card.heroMuted, card.heroFill)).toBeGreaterThanOrEqual(4.5);
      // The icon disc is heroText with the glyph in heroFill: the same pair.
    });

    it.each(CARD_KINDS)(
      "%s hero card stands apart from the page (D-156: its crisp border and accent stripe ≥ 3:1; holding: its dashed accent outline)",
      (type) => {
        const card = t.card[type];
        if (type === "holding") {
          expect(contrastRatio(card.accent, card.heroFill)).toBeGreaterThanOrEqual(3);
          expect(contrastRatio(card.accent, t.color.background)).toBeGreaterThanOrEqual(3);
          return;
        }
        expect(contrastRatio(card.border, t.color.background)).toBeGreaterThanOrEqual(3);
        expect(contrastRatio(card.accent, t.color.background)).toBeGreaterThanOrEqual(3);
      },
    );

    it.each(CARD_KINDS)("the R2 notice box is distinct inside a %s hero card", (type) => {
      const fill = t.card[type].heroFill;
      const edge = Math.max(
        contrastRatio(t.color.noticeFill, fill),
        contrastRatio(t.color.noticeBorder, fill),
      );
      expect(edge).toBeGreaterThanOrEqual(3);
    });
  });

  describe.each(["light", "dark"] as const)("%s Quiet Paper Glass rules (D-041)", (name) => {
    const t = themes[name];

    it.each(["customer", "agent"] as const)(
      "%s transcript text and label on its bubble ≥ 4.5:1",
      (who) => {
        const s = t.speaker[who];
        expect(contrastRatio(s.text, s.fill)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(s.label, s.fill)).toBeGreaterThanOrEqual(4.5);
      },
    );

    it("the opaque glass fallback keeps body text readable", () => {
      expect(contrastRatio(t.color.text, t.glass.fallback)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.color.textMuted, t.glass.fallback)).toBeGreaterThanOrEqual(4.5);
    });

    it("tertiary text is visibly weaker than muted text (decorative only)", () => {
      expect(contrastRatio(t.color.textTertiary, t.color.background)).toBeLessThan(
        contrastRatio(t.color.textMuted, t.color.background),
      );
    });
  });

  describe.each(["light", "dark"] as const)("%s semantic colours (D-156)", (name) => {
    const t = themes[name];
    const colors = t.color as Record<string, Hex>;
    /** A colour token by its (computed) name; fails loudly if the token is missing. */
    const c = (key: string): Hex => {
      const v = colors[key];
      if (!v) throw new Error(`missing colour token ${key}`);
      return v;
    };

    it.each(STATUS)("%s: solid text ≥ 4.5 on background, surface, surfaceSunken", (s) => {
      for (const bg of ["background", "surface", "surfaceSunken"]) {
        expect(contrastRatio(c(s), c(bg))).toBeGreaterThanOrEqual(4.5);
      }
    });

    it.each(STATUS)("%s: on-fill text ≥ 4.5, solid chip label ≥ 4.5, dot on fill ≥ 3", (s) => {
      expect(contrastRatio(c(`on${cap(s)}Fill`), c(`${s}Fill`))).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c(`on${cap(s)}`), c(s))).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c(s), c(`${s}Fill`))).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(c("text"), c(`${s}Fill`))).toBeGreaterThanOrEqual(4.5);
    });

    it.each(STATUS)("%s: border ≥ 3 on background, surface and its own fill", (s) => {
      for (const bg of ["background", "surface", `${s}Fill`]) {
        expect(contrastRatio(c(`${s}Border`), c(bg))).toBeGreaterThanOrEqual(3);
      }
    });

    it("the status families are four distinct hues", () => {
      expect(new Set(STATUS.map((s) => c(s))).size).toBe(STATUS.length);
      expect(new Set(STATUS.map((s) => c(`${s}Fill`))).size).toBe(STATUS.length);
    });

    it("positive and negative are aliases of success and danger", () => {
      expect(t.color.positive).toBe(t.color.success);
      expect(t.color.negative).toBe(t.color.danger);
    });

    it.each(CARD_KINDS)("%s card: badge label on accent ≥ 4.5; stripe on fill ≥ 3", (k) => {
      const card = t.card[k];
      expect(contrastRatio(card.onAccent, card.accent)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(card.accent, card.fill)).toBeGreaterThanOrEqual(3);
    });

    it.each(CARD_KINDS)("%s card: border ≥ 3 on background, surface and its fill", (k) => {
      const card = t.card[k];
      for (const bg of [t.color.background, t.color.surface, card.fill]) {
        expect(contrastRatio(card.border, bg)).toBeGreaterThanOrEqual(3);
      }
    });

    it("every card kind has its own fill and its own accent (intent at a glance)", () => {
      expect(new Set(CARD_KINDS.map((k) => t.card[k].fill)).size).toBe(CARD_KINDS.length);
      expect(new Set(CARD_KINDS.map((k) => t.card[k].accent)).size).toBe(CARD_KINDS.length);
    });

    it("hero = tinted fill with ink text (no solid-accent hero)", () => {
      for (const k of CARD_KINDS) {
        expect(t.card[k].heroFill).toBe(t.card[k].fill);
        expect(t.card[k].heroText).toBe(t.card[k].text);
        expect(t.card[k].heroMuted).toBe(t.card[k].muted);
        expect(contrastRatio(t.card[k].heroText, t.card[k].heroFill)).toBeGreaterThanOrEqual(4.5);
      }
    });

    it("live tip card: sentence on signalFill ≥ 4.5, signal stripe ≥ 3, badge label ≥ 4.5", () => {
      expect(contrastRatio(t.color.onSignalFill, t.color.signalFill)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.color.signal, t.color.signalFill)).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(t.color.onPrimary, t.color.signal)).toBeGreaterThanOrEqual(4.5);
    });

    it("nav active: label on signalFill ≥ 4.5, indicator (primary) ≥ 3 on background and signalFill", () => {
      expect(contrastRatio(t.color.onSignalFill, t.color.signalFill)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.color.primary, t.color.background)).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(t.color.primary, t.color.signalFill)).toBeGreaterThanOrEqual(3);
    });

    it("chat bubbles: user on signalFill, assistant on surfaceRaised ≥ 4.5", () => {
      expect(contrastRatio(t.color.onSignalFill, t.color.signalFill)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.color.text, t.color.surfaceRaised)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.color.textMuted, t.color.surfaceRaised)).toBeGreaterThanOrEqual(4.5);
    });

    it("progress fills ≥ 3 on their track (border)", () => {
      expect(contrastRatio(t.color.success, t.color.border)).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(t.color.primary, t.color.border)).toBeGreaterThanOrEqual(3);
    });

    it("score bars (success / caution / danger) ≥ 3 on their track (surfaceSunken)", () => {
      for (const s of ["success", "caution", "danger"] as const) {
        expect(contrastRatio(t.color[s], t.color.surfaceSunken)).toBeGreaterThanOrEqual(3);
      }
    });

    it("risk callout: text on cautionFill ≥ 4.5, cautionBorder stripe ≥ 3", () => {
      expect(contrastRatio(t.color.text, t.color.cautionFill)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.color.cautionBorder, t.color.cautionFill)).toBeGreaterThanOrEqual(3);
    });
  });

  it("computes the known contrast of black on white", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
  });
});
