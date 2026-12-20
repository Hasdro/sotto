/** Older cards are dimmed and light up on hover (owner, 22 Oct). */
import { themes, UIProvider } from "@sotto/ui";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { CardStack } from "../features/call/components/CardStack";
import type { CardView } from "../features/cards/reducer";
import { registerCardRelease } from "../features/cards/releaseChannel";
import { LocaleProvider } from "../lib/locale";

const card = (id: string, text: string): CardView => ({
  id,
  callId: "c",
  type: "answer",
  source: "playbook",
  label: null,
  text,
  done: true,
  turnKey: id,
  firstSeenAt: 0,
  shownAfterMs: 600,
  timing: null,
  chunks: {},
  doneSeq: 1,
});

describe("earlier cards", () => {
  it("are dimmed until hovered", async () => {
    jest.useFakeTimers();
    await render(
      <LocaleProvider>
        <UIProvider direction="ltr">
          <CardStack cards={[card("b", "Newest."), card("a", "Older.")]} wide listening={false} />
        </UIProvider>
      </LocaleProvider>,
    );
    // Dimmed by colour (the card kind's muted ink, AA on its tint), not by opacity (T-050, D-156).
    expect(screen.getByText("Older.")).toHaveStyle({ color: themes.light.card.answer.muted });
    await fireEvent(screen.getByTestId("earlier-a"), "hoverIn");
    await act(async () => {
      jest.advanceTimersByTime(300);
    });
    expect(screen.getByText("Older.")).toHaveStyle({ color: themes.light.color.text });
    jest.useRealTimers();
  });
});

jest.mock("../components/FeatureGate", () => ({
  ...jest.requireActual("../components/FeatureGate"),
  useFeature: () => ({ state: "available" }),
}));

const ai = (id: string, text: string, over: Partial<CardView> = {}): CardView => ({
  ...card(id, text),
  source: "ai",
  ...over,
});

const stack = (cards: CardView[], listening = true) =>
  render(
    <LocaleProvider>
      <UIProvider direction="ltr">
        <CardStack cards={cards} wide listening={listening} />
      </UIProvider>
    </LocaleProvider>,
  );

describe("live hero (Slice 6 minimal live UI)", () => {
  it("has no rating control, no Why? toggle, no notice, and no source footer during the live call", async () => {
    await stack([ai("h", "SAY: Hero.\nWHY: Strong angle.")]);
    expect(screen.getByText("Hero.")).toBeOnTheScreen();
    expect(screen.queryByTestId("rating-h")).toBeNull();
    expect(screen.queryByTestId("hero-why-toggle-h")).toBeNull();
    expect(screen.queryByText(/Strong angle/)).toBeNull();
    expect(screen.queryByText(/Not in playbook/)).toBeNull();
    expect(screen.queryByText("Answer")).toBeNull();
    expect(screen.queryByText("AI answer")).toBeNull();
    expect(screen.queryByText(/after the customer stopped/)).toBeNull();
  });

  it("formats live tip presentations calmly and shows warning caution labels", async () => {
    const view = await stack([
      ai("tip-1", "TIP: Ask about their Q3 deadline.\nWHY: Unlocks urgency.", {
        presentation: "tip",
        type: "question",
      }),
    ]);
    expect(screen.getByText("[Tip: Ask about their Q3 deadline.]")).toBeOnTheScreen();
    expect(screen.queryByTestId("hero-why-toggle-tip-1")).toBeNull();

    await view.rerender(
      <LocaleProvider>
        <UIProvider direction="ltr">
          <CardStack
            cards={[
              ai("warn-1", "WARNING: Do not promise custom SLA.", {
                type: "warning",
                presentation: "warning",
                label: "Unverified policy caution",
              }),
            ]}
            wide
            listening
          />
        </UIProvider>
      </LocaleProvider>,
    );
    expect(screen.getByText("Do not promise custom SLA.")).toBeOnTheScreen();
    expect(screen.getByText("Unverified policy caution")).toBeOnTheScreen();
  });

  it("shows a small live dot, not the mascot, beside the listening line (UX-43a)", async () => {
    await stack([]);
    expect(screen.getByTestId("live-dot", { includeHiddenElements: true })).toBeOnTheScreen();
    expect(screen.queryByTestId(/^mascot/, { includeHiddenElements: true })).toBeNull();
  });
});

describe("earlier cards and after-call coaching/ratings (Slice 6)", () => {
  it("suppresses live rating buttons on collapsed earlier cards while listening", async () => {
    await stack([ai("b", "Newest."), ai("a", "Older.")], true);
    expect(screen.queryByTestId("rating-a")).toBeNull();
    await fireEvent(screen.getByTestId("earlier-a"), "focus");
    expect(screen.queryByRole("button", { name: "Helpful" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Not helpful" })).toBeNull();
  });

  it("after the call every AI card shows source/notice, Why? toggle, and ratings; playbook and holding never rate", async () => {
    await stack(
      [
        ai("c", "Newest.\nWHY: Builds momentum."),
        card("p", "From the playbook."),
        ai("h", "Hold on.", { type: "holding", source: "holding" }),
        ai("a", "Older."),
      ],
      false,
    );
    expect(screen.getByText("Not in playbook — check first")).toBeOnTheScreen();
    expect(screen.getByTestId("hero-why-toggle-c")).toBeOnTheScreen();
    expect(screen.getByTestId("rating-c")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("show-earlier"));
    expect(screen.getByTestId("rating-a")).toBeOnTheScreen();
    expect(screen.queryByTestId("rating-p")).toBeNull();
    expect(screen.queryByTestId("rating-h")).toBeNull();
  });
});

describe("earlier list (UX-13, UX-14)", () => {
  it("shows 2 earlier cards and 'Show earlier (1)' for the rest", async () => {
    await stack([card("d", "D."), card("c", "C."), card("b", "B."), card("a", "A.")]);
    expect(screen.getByTestId("earlier-c")).toBeOnTheScreen();
    expect(screen.getByTestId("earlier-b")).toBeOnTheScreen();
    expect(screen.queryByTestId("earlier-a")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Show earlier (1)" }));
    expect(screen.getByTestId("earlier-a")).toBeOnTheScreen();
  });

  it("earlier cards keep their kind's tint, border and 4 px stripe, not the white surface (D-156)", async () => {
    await stack([card("b", "B."), card("a", "A.")]);
    const c = themes.light.card.answer;
    expect(screen.getByTestId("earlier-a-card")).toHaveStyle({
      backgroundColor: c.fill,
      borderColor: c.border,
      borderStartColor: c.accent,
      borderStartWidth: 4,
    });
  });

  it("drops a holding card once a real card for the same turn exists", async () => {
    const holding = card("h", "I'm not sure. Let me check and tell you.");
    holding.type = "holding";
    holding.source = "holding";
    holding.turnKey = "t1";
    const real = { ...card("r", "Real answer."), turnKey: "t1" };
    await stack([card("n", "Newest."), real, holding]);
    expect(screen.queryByTestId("earlier-h")).toBeNull();
    expect(screen.getByTestId("earlier-r")).toBeOnTheScreen();
  });

  it("keeps a holding card whose turn has no real card yet, with its dashed edge", async () => {
    const holding = {
      ...card("h", "I'm not sure. Let me check and tell you."),
      type: "holding" as const,
      source: "holding" as const,
    };
    await stack([card("n", "Newest."), holding]);
    expect(screen.getByTestId("earlier-h-card")).toHaveStyle({ borderStyle: "dashed" });
  });
});

describe("hero slot (PROD-002 regression)", () => {
  it("holds exactly one hero card while new cards keep arriving", async () => {
    const ids = ["a", "b", "c", "d", "e"];
    const cardsUpTo = (n: number) =>
      ids
        .slice(0, n)
        .reverse()
        .map((id) => card(id, `Card ${id}.`));
    const tree = (n: number) => (
      <LocaleProvider>
        <UIProvider direction="ltr">
          <CardStack cards={cardsUpTo(n)} wide listening />
        </UIProvider>
      </LocaleProvider>
    );
    const view = await render(tree(1));
    for (let n = 2; n <= ids.length; n++) await view.rerender(tree(n));
    expect(screen.getAllByTestId("hero-card")).toHaveLength(1);
    expect(screen.getByTestId("hero-card")).toHaveTextContent(/Card e\./);
  });
});

describe("live Got it release control (D-165)", () => {
  it.each([
    ["playbook", card("p1", "From playbook.")],
    ["ai", ai("a1", "From AI.")],
    [
      "holding",
      {
        ...card("h1", "I'm not sure. Let me check and tell you."),
        type: "holding" as const,
        source: "holding" as const,
      },
    ],
  ])("shows the Got it checkbox on live %s hero cards and invokes onToggle", async (_kind, c) => {
    const onToggle = jest.fn();
    await render(
      <LocaleProvider>
        <UIProvider direction="ltr">
          <CardStack cards={[c]} wide listening gotIt={{ onToggle }} />
        </UIProvider>
      </LocaleProvider>,
    );
    const box = screen.getByRole("checkbox", { name: "Got it" });
    expect(box).not.toBeChecked();
    await fireEvent.press(box);
    expect(onToggle).toHaveBeenCalledWith(c.id);
  });

  it("omits Got it on a lone policy-watch warning and after the call ends (R11 ratings remain)", async () => {
    const warning = ai("w1", "Do not promise custom SLAs.", {
      type: "warning",
      presentation: "warning",
      label: "Caution",
      turnId: null,
    });
    const view = await render(
      <LocaleProvider>
        <UIProvider direction="ltr">
          <CardStack cards={[warning]} wide listening />
        </UIProvider>
      </LocaleProvider>,
    );
    expect(screen.queryByTestId("hero-card-got-it")).toBeNull();

    await view.rerender(
      <LocaleProvider>
        <UIProvider direction="ltr">
          <CardStack cards={[ai("a2", "Ended AI card.")]} wide listening={false} />
        </UIProvider>
      </LocaleProvider>,
    );
    expect(screen.queryByTestId("hero-card-got-it")).toBeNull();
    expect(screen.getByTestId("rating-a2")).toBeOnTheScreen();
  });

  it("shows the quiet more-speech hint when customerSaidMore is true and hides it once ticked", async () => {
    const held = ai("a3", "Offer a pilot.", { held: true, customerSaidMore: true });
    const view = await render(
      <LocaleProvider>
        <UIProvider direction="ltr">
          <CardStack cards={[held]} wide listening />
        </UIProvider>
      </LocaleProvider>,
    );
    expect(screen.getByTestId("hero-card-more-hint")).toHaveTextContent(
      "Customer said more. Tick Got it for a new card.",
    );

    await view.rerender(
      <LocaleProvider>
        <UIProvider direction="ltr">
          <CardStack
            cards={[{ ...held, acknowledged: true, held: false, customerSaidMore: false }]}
            wide
            listening
          />
        </UIProvider>
      </LocaleProvider>,
    );
    expect(screen.getByRole("checkbox", { name: "Got it" })).toBeChecked();
    expect(screen.queryByTestId("hero-card-more-hint")).toBeNull();
  });

  it("shows Got it on a warning card that answers a customer turn (the engine holds it)", async () => {
    const onToggle = jest.fn();
    const warning = ai("w2", "Do not promise a discount yet.", {
      type: "warning",
      presentation: "warning",
      label: "Caution",
      turnId: "t-w2",
      held: true,
    });
    await render(
      <LocaleProvider>
        <UIProvider direction="ltr">
          <CardStack cards={[warning]} wide listening gotIt={{ onToggle }} />
        </UIProvider>
      </LocaleProvider>,
    );
    await fireEvent.press(screen.getByRole("checkbox", { name: "Got it" }));
    expect(onToggle).toHaveBeenCalledWith("w2");
  });

  it("keeps Got it for the held card when a policy-watch warning lands on top of it", async () => {
    const onToggle = jest.fn();
    const held = ai("a5", "Offer the yearly plan.", {
      turnId: "t-a5",
      held: true,
      customerSaidMore: true,
    });
    const watch = ai("pw1", "Do not promise a 20% cut.", {
      type: "warning",
      presentation: "warning",
      label: "Caution",
      turnId: null,
      turnKey: "n:1",
    });
    const view = await render(
      <LocaleProvider>
        <UIProvider direction="ltr">
          <CardStack cards={[watch, held]} wide listening gotIt={{ onToggle }} />
        </UIProvider>
      </LocaleProvider>,
    );
    expect(screen.getByTestId("hero-card")).toHaveTextContent(/20% cut/);
    const box = screen.getByRole("checkbox", { name: "Got it" });
    expect(box).not.toBeChecked();
    expect(screen.getByTestId("hero-card-more-hint")).toHaveTextContent(
      "Customer said more. Tick Got it for a new card.",
    );
    await fireEvent.press(box);
    expect(onToggle).toHaveBeenCalledWith("a5");

    // Once released, nothing is held: the policy-watch warning alone shows no checkbox.
    await view.rerender(
      <LocaleProvider>
        <UIProvider direction="ltr">
          <CardStack
            cards={[watch, { ...held, held: false, customerSaidMore: false, acknowledged: true }]}
            wide
            listening
            gotIt={{ onToggle }}
          />
        </UIProvider>
      </LocaleProvider>,
    );
    expect(screen.queryByTestId("hero-card-got-it")).toBeNull();
  });

  it("falls back to releaseChannel when no explicit gotIt prop is passed", async () => {
    const released = jest.fn(() => true);
    const cleanup = registerCardRelease("c", released);
    try {
      await render(
        <LocaleProvider>
          <UIProvider direction="ltr">
            <CardStack cards={[card("p2", "Via channel.")]} wide listening />
          </UIProvider>
        </LocaleProvider>,
      );
      await fireEvent.press(screen.getByTestId("hero-card-got-it"));
      expect(released).toHaveBeenCalledWith("p2");
    } finally {
      cleanup();
    }
  });

  it("renders Arabic label and more-speech hint in Arabic RTL", async () => {
    await render(
      <LocaleProvider initial="ar">
        <UIProvider direction="rtl">
          <CardStack
            cards={[ai("ar1", "اعرض خطة سنوية.", { held: true, customerSaidMore: true })]}
            wide
            listening
          />
        </UIProvider>
      </LocaleProvider>,
    );
    expect(screen.getByRole("checkbox", { name: "فهمت" })).toBeOnTheScreen();
    expect(screen.getByTestId("hero-card-more-hint")).toHaveTextContent(
      "تحدّث العميل أكثر. ضع علامة «فهمت» لبطاقة جديدة.",
    );
  });
});
