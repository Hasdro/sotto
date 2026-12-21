import { fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { UIProvider } from "../theme.tsx";
import { themes } from "../tokens.ts";
import { noticeFor, SuggestionCard, type SuggestionCardStrings } from "./SuggestionCard.tsx";

const strings: SuggestionCardStrings = {
  type: "Answer",
  source: "From your playbook",
  notInPlaybook: "Not in playbook — check before promising",
  streaming: "still arriving",
};

describe("SuggestionCard", () => {
  it("renders the streamed text and a caret while the card is open", async () => {
    await render(
      <SuggestionCard
        type="answer"
        source="playbook"
        text="Ask what"
        done={false}
        strings={strings}
        testID="c"
      />,
    );
    expect(screen.getByText(/Ask what/)).toBeOnTheScreen();
    expect(screen.getByTestId("card-caret")).toBeOnTheScreen();
    expect(screen.getByTestId("c")).toHaveProp("aria-busy", true);
  });

  it("drops the caret when done", async () => {
    await render(
      <SuggestionCard type="answer" source="playbook" text="Done." done strings={strings} />,
    );
    expect(screen.queryByTestId("card-caret")).toBeNull();
  });

  it.each(["ai", "backup"] as const)("shows the R2 notice for source %s", async (source) => {
    await render(
      <SuggestionCard type="answer" source={source} text="x" done strings={strings} testID="c" />,
    );
    expect(screen.getByText("Not in playbook — check before promising")).toBeOnTheScreen();
  });

  it("shows no notice for playbook answers without a label", async () => {
    await render(
      <SuggestionCard type="answer" source="playbook" text="x" done strings={strings} testID="c" />,
    );
    expect(screen.queryByTestId("c-notice")).toBeNull();
  });

  it("prefers the worker's localised label over the built-in text", async () => {
    await render(
      <SuggestionCard
        type="answer"
        source="ai"
        label="ليس في الدليل"
        text="x"
        done
        strings={strings}
      />,
    );
    expect(screen.getByText("ليس في الدليل")).toBeOnTheScreen();
    expect(screen.queryByText(strings.notInPlaybook)).toBeNull();
  });

  it("uses the card type's fill colour", async () => {
    await render(
      <UIProvider scheme="dark">
        <SuggestionCard
          type="objection"
          source="playbook"
          text="x"
          done
          strings={strings}
          testID="c"
        />
      </UIProvider>,
    );
    expect(screen.getByTestId("c")).toHaveStyle({
      backgroundColor: themes.dark.card.objection.heroFill,
    });
  });

  it("draws the holding line with a dashed outline instead of the voice bar", async () => {
    await render(
      <SuggestionCard
        type="holding"
        source="holding"
        text="I'm not sure. Let me check and tell you."
        done
        strings={strings}
        testID="c"
      />,
    );
    expect(screen.getByTestId("c")).toHaveStyle({ borderStyle: "dashed" });
  });

  it("gives screen readers one label with type, notice and text", async () => {
    await render(
      <SuggestionCard
        type="answer"
        source="ai"
        text="Offer a visit."
        done
        strings={strings}
        testID="c"
      />,
    );
    expect(screen.getByTestId("c")).toHaveProp(
      "accessibilityLabel",
      "Answer. Not in playbook — check before promising. Offer a visit.",
    );
  });

  it("compact variant truncates to two lines", async () => {
    await render(
      <SuggestionCard
        type="question"
        source="playbook"
        text="Long text"
        done
        variant="compact"
        strings={strings}
      />,
    );
    expect(screen.getByText("Long text")).toHaveProp("numberOfLines", 2);
  });

  it("compact labelled (History): names the type and the source under the sentence (UX-010)", async () => {
    await render(
      <SuggestionCard
        type="answer"
        source="playbook"
        text="x"
        done
        variant="compact"
        labelled
        strings={strings}
        testID="c"
      />,
    );
    expect(screen.getByTestId("c-kind")).toHaveTextContent("Answer · From your playbook");
  });

  it("compact labelled AI card: the type and the R2 notice", async () => {
    await render(
      <SuggestionCard
        type="question"
        source="ai"
        text="x"
        done
        variant="compact"
        labelled
        strings={{ ...strings, type: "Ask next" }}
        testID="c"
      />,
    );
    expect(screen.getByTestId("c-kind")).toHaveTextContent(
      "Ask next · Not in playbook — check before promising",
    );
  });

  it("compact labelled holding line: the type alone", async () => {
    await render(
      <SuggestionCard
        type="holding"
        source="holding"
        text="x"
        done
        variant="compact"
        labelled
        strings={{ ...strings, type: "Holding line" }}
        testID="c"
      />,
    );
    expect(screen.getByTestId("c-kind")).toHaveTextContent(/^Holding line$/);
  });
});

describe("SuggestionCard reading order (UX-11, UX-12)", () => {
  const short = {
    ...strings,
    source: "AI answer",
    notInPlaybookShort: "Not in playbook — check first",
  };

  /** testIDs of the card's direct children, in render order. */
  const order = (id: string) =>
    (screen.getByTestId(id).children as { props?: { testID?: string } }[]).map(
      (c) => c.props?.testID,
    );

  it("hero header is the labelled kind badge only: glyph and type word, no source above the sentence (D-156)", async () => {
    await render(
      <SuggestionCard
        type="answer"
        source="ai"
        text="Offer a visit."
        done
        strings={short}
        testID="c"
      />,
    );
    const badge = screen.getByTestId("c-badge", { includeHiddenElements: true });
    expect(badge).toHaveTextContent(/Answer/);
    expect(screen.queryByText("AI answer", { includeHiddenElements: true })).toBeNull();
    // The badge is decoration for sighted readers; screen readers get the type once, in the label.
    expect(screen.queryByText("Answer")).toBeNull();
    expect(screen.getByTestId("c").props.accessibilityLabel).toMatch(/^Answer\. /);
  });

  it("AI source: the short R2 notice sits under the sentence", async () => {
    await render(
      <SuggestionCard
        type="answer"
        source="ai"
        text="Offer a visit."
        done
        strings={short}
        testID="c"
      />,
    );
    expect(screen.getByText("Not in playbook — check first")).toBeOnTheScreen();
    const kids = order("c");
    expect(kids.indexOf("c-notice")).toBeGreaterThan(kids.indexOf("c-text"));
  });

  it("playbook source: no notice; the source is one quiet line under the sentence", async () => {
    await render(
      <SuggestionCard type="answer" source="playbook" text="x" done strings={strings} testID="c" />,
    );
    expect(screen.queryByTestId("c-notice")).toBeNull();
    expect(screen.getByText("From your playbook")).toBeOnTheScreen();
    const kids = order("c");
    expect(kids.indexOf("c-source")).toBeGreaterThan(kids.indexOf("c-text"));
  });

  it("prints no timing line", async () => {
    await render(
      <SuggestionCard type="answer" source="playbook" text="x" done strings={strings} testID="c" />,
    );
    expect(screen.queryByText(/after the customer stopped/)).toBeNull();
    expect(order("c")).toEqual(["c-meta", "c-text", "c-source"]);
  });

  it("compact: the kind's tinted fill, crisp border and 4 px accent stripe (D-156)", async () => {
    await render(
      <SuggestionCard
        type="answer"
        source="ai"
        text="x"
        done
        variant="compact"
        strings={short}
        testID="c"
      />,
    );
    const card = themes.light.card.answer;
    expect(screen.getByTestId("c")).toHaveStyle({
      backgroundColor: card.fill,
      borderColor: card.border,
      borderWidth: 1,
      borderStartWidth: 4,
      borderStartColor: card.accent,
    });
    expect(screen.getByText("Not in playbook — check first")).toBeOnTheScreen();
    expect(screen.queryByText("Answer")).toBeNull();
  });

  it("compact quiet card recedes through its muted ink, not a different hue (UX-13)", async () => {
    await render(
      <SuggestionCard
        type="question"
        source="playbook"
        text="Older line"
        done
        quiet
        variant="compact"
        strings={strings}
        testID="c"
      />,
    );
    expect(screen.getByText("Older line")).toHaveStyle({
      color: themes.light.card.question.muted,
    });
  });

  it("compact holding card keeps its dashed edge (UX-14)", async () => {
    await render(
      <SuggestionCard
        type="holding"
        source="holding"
        text="x"
        done
        variant="compact"
        strings={strings}
        testID="c"
      />,
    );
    expect(screen.getByTestId("c")).toHaveStyle({
      borderStyle: "dashed",
      borderColor: themes.light.card.holding.accent,
    });
  });
});

describe("SuggestionCard kind colours (D-156)", () => {
  it.each(["light", "dark"] as const)(
    "%s hero: every kind has its tinted fill, crisp border, 6 px accent stripe and accent badge",
    async (scheme) => {
      for (const type of ["answer", "question", "objection", "signal", "warning"] as const) {
        const view = await render(
          <UIProvider scheme={scheme}>
            <SuggestionCard
              type={type}
              source="playbook"
              text="x"
              done
              strings={{ ...strings, type: `kind-${type}` }}
              testID="c"
            />
          </UIProvider>,
        );
        const c = themes[scheme].card[type];
        expect(screen.getByTestId("c")).toHaveStyle({
          backgroundColor: c.fill,
          borderColor: c.border,
          borderWidth: 1,
          borderStartWidth: 6,
          borderStartColor: c.accent,
        });
        expect(screen.getByTestId("c-badge", { includeHiddenElements: true })).toHaveStyle({
          backgroundColor: c.accent,
        });
        expect(screen.getByText(`kind-${type}`, { includeHiddenElements: true })).toHaveStyle({
          color: c.onAccent,
        });
        expect(screen.getByTestId("c-text")).toHaveStyle({ color: c.text });
        await view.unmount();
      }
    },
  );

  it("hero holding keeps its dashed neutral outline and no stripe", async () => {
    await render(
      <SuggestionCard
        type="holding"
        source="holding"
        text="One moment."
        done
        strings={strings}
        testID="c"
      />,
    );
    const s = StyleSheet.flatten(screen.getByTestId("c").props.style);
    expect(s.borderStyle).toBe("dashed");
    expect(s.borderStartWidth).toBeUndefined();
    expect(s.backgroundColor).toBe(themes.light.card.holding.fill);
  });
});

describe("SuggestionCard glyphs in RTL", () => {
  it.each([
    ["answer", "”"],
    ["question", "؟"],
    ["warning", "!"],
  ] as const)("%s uses %s in RTL", async (type, glyph) => {
    await render(
      <UIProvider direction="rtl">
        <SuggestionCard type={type} source="playbook" text="x" done strings={strings} />
      </UIProvider>,
    );
    expect(screen.getByText(glyph, { includeHiddenElements: true })).toBeOnTheScreen();
  });
});

describe("noticeFor", () => {
  it("returns null for playbook and holding sources without a label", () => {
    expect(noticeFor("playbook", null, "n")).toBeNull();
    expect(noticeFor("holding", undefined, "n")).toBeNull();
  });
  it("falls back to the built-in text for ai and backup", () => {
    expect(noticeFor("ai", null, "n")).toBe("n");
    expect(noticeFor("backup", "", "n")).toBe("n");
  });
});

describe("SuggestionCard live minimal mode (Slice 6)", () => {
  it("suppresses R2 notice and source footer when live=true on normal AI/playbook cards", async () => {
    const view = await render(
      <SuggestionCard
        live
        presentation="say"
        type="answer"
        source="ai"
        text="Offer the annual plan with onboarding included."
        done
        strings={strings}
        testID="c"
      />,
    );
    expect(screen.getByText("Offer the annual plan with onboarding included.")).toBeOnTheScreen();
    expect(screen.queryByTestId("c-notice")).toBeNull();
    expect(screen.queryByTestId("c-source")).toBeNull();
    expect(screen.queryByText(strings.notInPlaybook)).toBeNull();
    expect(screen.getByTestId("c")).toHaveProp(
      "accessibilityLabel",
      "Answer. Offer the annual plan with onboarding included.",
    );

    await view.rerender(
      <SuggestionCard
        live
        presentation="say"
        type="answer"
        source="playbook"
        text="From playbook line."
        done
        strings={strings}
        testID="c"
      />,
    );
    expect(screen.queryByTestId("c-source")).toBeNull();
    expect(screen.queryByText(strings.source)).toBeNull();
  });

  it("renders tip presentation with calm signalFill tint in light and dark", async () => {
    const view = await render(
      <UIProvider scheme="light">
        <SuggestionCard
          live
          presentation="tip"
          type="question"
          source="ai"
          text="[Tip: Ask who signs off on security.]"
          done
          strings={strings}
          testID="c"
        />
      </UIProvider>,
    );
    expect(screen.getByTestId("c")).toHaveStyle({
      backgroundColor: themes.light.color.signalFill,
      borderStartColor: themes.light.color.signal,
    });
    expect(screen.getByTestId("c-text")).toHaveStyle({
      color: themes.light.color.onSignalFill,
    });
    expect(screen.queryByTestId("c-notice")).toBeNull();

    await view.rerender(
      <UIProvider scheme="dark">
        <SuggestionCard
          live
          presentation="tip"
          type="question"
          source="ai"
          text="[Tip: Ask who signs off on security.]"
          done
          strings={strings}
          testID="c"
        />
      </UIProvider>,
    );
    expect(screen.getByTestId("c")).toHaveStyle({
      backgroundColor: themes.dark.color.signalFill,
      borderStartColor: themes.dark.color.signal,
    });
    expect(screen.getByTestId("c-text")).toHaveStyle({
      color: themes.dark.color.onSignalFill,
    });
  });

  it("keeps high-visibility red caution styling and warning label when live=true", async () => {
    await render(
      <SuggestionCard
        live
        presentation="warning"
        type="warning"
        source="ai"
        label="Unverified policy caution"
        text="Do not promise custom SLAs."
        done
        strings={strings}
        testID="c"
      />,
    );
    expect(screen.getByTestId("c")).toHaveStyle({
      backgroundColor: themes.light.card.warning.heroFill,
    });
    expect(screen.getByTestId("c-notice")).toBeOnTheScreen();
    expect(screen.getByText("Unverified policy caution")).toBeOnTheScreen();
  });

  it("keeps dashed holding outline when live=true", async () => {
    await render(
      <SuggestionCard
        live
        presentation="holding"
        type="holding"
        source="holding"
        text="I'm not sure. Let me check and tell you."
        done
        strings={strings}
        testID="c"
      />,
    );
    expect(screen.getByTestId("c")).toHaveStyle({
      borderStyle: "dashed",
      borderColor: themes.light.card.holding.accent,
    });
  });

  it("suppresses R2 notice in live compact mode (e.g. /mini) on non-warning cards", async () => {
    await render(
      <SuggestionCard
        live
        variant="compact"
        expanded
        presentation="say"
        type="answer"
        source="ai"
        text="Clean compact line."
        done
        strings={strings}
        testID="c"
      />,
    );
    expect(screen.getByText("Clean compact line.")).toBeOnTheScreen();
    expect(screen.queryByText(strings.notInPlaybook)).toBeNull();
  });
});

describe("SuggestionCard gotIt checkbox (D-165)", () => {
  it("renders unchecked, meets touch-target minimum, and calls onToggle on press", async () => {
    const onToggle = jest.fn();
    await render(
      <SuggestionCard
        live
        type="answer"
        source="playbook"
        text="Offer a site visit this week."
        done
        strings={strings}
        gotIt={{ label: "Got it", checked: false, onToggle }}
        testID="c"
      />,
    );
    const checkbox = screen.getByRole("checkbox", { name: "Got it" });
    expect(checkbox).toBe(screen.getByTestId("c-got-it"));
    expect(checkbox).not.toBeChecked();
    expect(checkbox).toHaveProp("accessibilityState", { checked: false });
    expect(screen.getByTestId("c-got-it-box")).toHaveStyle({
      borderColor: themes.light.card.answer.heroMuted,
      backgroundColor: themes.light.color.surface,
    });
    expect(screen.queryByText("✓")).toBeNull();
    expect(screen.queryByTestId("c-more-hint")).toBeNull();

    await fireEvent.press(checkbox);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("renders checked state with primary fill and crisp tick", async () => {
    await render(
      <SuggestionCard
        live
        type="answer"
        source="playbook"
        text="Offer a site visit this week."
        done
        strings={strings}
        gotIt={{ label: "Got it", checked: true, onToggle: () => {} }}
        testID="c"
      />,
    );
    const checkbox = screen.getByRole("checkbox", { name: "Got it" });
    expect(checkbox).toBeChecked();
    expect(checkbox).toHaveProp("accessibilityState", { checked: true });
    expect(screen.getByTestId("c-got-it-box")).toHaveStyle({
      borderColor: themes.light.color.primary,
      backgroundColor: themes.light.color.primary,
    });
    expect(screen.getByText("✓")).toHaveStyle({ color: themes.light.color.onPrimary });
  });

  it("shows and hides the quiet more-speech hint with polite live region", async () => {
    const hint = "Customer said more. Tick Got it for a new card.";
    const view = await render(
      <SuggestionCard
        live
        type="answer"
        source="ai"
        text="Offer the annual plan."
        done
        strings={strings}
        gotIt={{ label: "Got it", checked: false, onToggle: () => {}, hint }}
        testID="c"
      />,
    );
    const more = screen.getByTestId("c-more-hint");
    expect(more).toHaveTextContent(hint);
    expect(more).toHaveProp("accessibilityLiveRegion", "polite");

    await view.rerender(
      <SuggestionCard
        live
        type="answer"
        source="ai"
        text="Offer the annual plan."
        done
        strings={strings}
        gotIt={{ label: "Got it", checked: false, onToggle: () => {}, hint: null }}
        testID="c"
      />,
    );
    expect(screen.queryByTestId("c-more-hint")).toBeNull();
  });

  it("renders Arabic label and hint cleanly in RTL", async () => {
    const arHint = "تحدّث العميل أكثر. ضع علامة «فهمت» لبطاقة جديدة.";
    await render(
      <UIProvider direction="rtl">
        <SuggestionCard
          live
          type="answer"
          source="playbook"
          text="اعرض معاينة هذا الأسبوع."
          done
          strings={strings}
          gotIt={{ label: "فهمت", checked: false, onToggle: () => {}, hint: arHint }}
          testID="c"
        />
      </UIProvider>,
    );
    expect(screen.getByTestId("c-got-it")).toHaveProp("accessibilityLabel", "فهمت");
    expect(screen.getByText("فهمت")).toBeOnTheScreen();
    expect(screen.getByTestId("c-more-hint")).toHaveTextContent(arHint);
  });

  it("uses dark-mode surface, primary, and muted tokens", async () => {
    const view = await render(
      <UIProvider scheme="dark">
        <SuggestionCard
          live
          type="objection"
          source="playbook"
          text="Ask what their quote includes."
          done
          strings={strings}
          gotIt={{
            label: "Got it",
            checked: false,
            onToggle: () => {},
            hint: "Customer said more.",
          }}
          testID="c"
        />
      </UIProvider>,
    );
    expect(screen.getByTestId("c-got-it-box")).toHaveStyle({
      borderColor: themes.dark.card.objection.heroMuted,
      backgroundColor: themes.dark.color.surface,
    });
    expect(screen.getByTestId("c-more-hint")).toHaveStyle({
      color: themes.dark.card.objection.heroMuted,
    });

    await view.rerender(
      <UIProvider scheme="dark">
        <SuggestionCard
          live
          type="objection"
          source="playbook"
          text="Ask what their quote includes."
          done
          strings={strings}
          gotIt={{ label: "Got it", checked: true, onToggle: () => {} }}
          testID="c"
        />
      </UIProvider>,
    );
    expect(screen.getByTestId("c-got-it-box")).toHaveStyle({
      borderColor: themes.dark.color.primary,
      backgroundColor: themes.dark.color.primary,
    });
    expect(screen.getByText("✓")).toHaveStyle({ color: themes.dark.color.onPrimary });
  });

  it("omits the checkbox when gotIt is omitted or on compact cards", async () => {
    const view = await render(
      <SuggestionCard
        live
        type="answer"
        source="playbook"
        text="Plain hero."
        done
        strings={strings}
        testID="c"
      />,
    );
    expect(screen.queryByTestId("c-got-it")).toBeNull();

    await view.rerender(
      <SuggestionCard
        live
        variant="compact"
        type="answer"
        source="playbook"
        text="Compact card."
        done
        strings={strings}
        gotIt={{ label: "Got it", checked: false, onToggle: () => {} }}
        testID="c"
      />,
    );
    expect(screen.queryByTestId("c-got-it")).toBeNull();
  });
});
