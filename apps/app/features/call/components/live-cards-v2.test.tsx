import { formatCardContent } from "@sotto/shared";
import { UIProvider } from "@sotto/ui";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { LocaleProvider } from "../../../lib/locale";
import type { CardView } from "../../cards/reducer";
import { CallStatePanel } from "./CallStatePanel";
import { CardStack } from "./CardStack";
import { agentTalkShare, TalkMeter } from "./TalkMeter";

function wrap(ui: React.ReactNode) {
  return (
    <UIProvider>
      <LocaleProvider>{ui}</LocaleProvider>
    </UIProvider>
  );
}

describe("formatCardContent (C1 / Slice 6)", () => {
  it("splits main line and optional WHY insight", () => {
    const res = formatCardContent(
      "Offer the 14-day pilot first.\nWHY: Lowers buyer friction while keeping urgency.",
    );
    expect(res.main).toBe("Offer the 14-day pilot first.");
    expect(res.why).toBe("Lowers buyer friction while keeping urgency.");
  });

  it("returns null why when absent", () => {
    const res = formatCardContent("Ask what their launch date is.");
    expect(res.main).toBe("Ask what their launch date is.");
    expect(res.why).toBeNull();
  });

  it("suppresses WHY during live calls and shows WHY behind a collapsed toggle after call", async () => {
    const hero: CardView = {
      id: "c1",
      callId: "call-1",
      turnKey: "t1",
      type: "answer",
      source: "ai",
      presentation: "say",
      label: null,
      text: "Offer the 14-day pilot first.\nWHY: Lowers buyer friction.",
      done: true,
      firstSeenAt: 1000,
      shownAfterMs: null,
      timing: null,
      chunks: { 0: "Offer the 14-day pilot first.\nWHY: Lowers buyer friction." },
      doneSeq: 0,
    };
    const view = await render(wrap(<CardStack cards={[hero]} wide={false} listening />));
    expect(screen.getByTestId("hero-card")).toHaveTextContent(/Offer the 14-day pilot first\./);
    expect(screen.getByTestId("hero-card-got-it")).toBeOnTheScreen();
    expect(screen.queryByTestId("hero-why-toggle-c1")).toBeNull();
    expect(screen.queryByTestId("hero-why-body-c1")).toBeNull();

    await view.rerender(wrap(<CardStack cards={[hero]} wide={false} listening={false} />));
    expect(screen.queryByTestId("hero-card-got-it")).toBeNull();
    expect(screen.queryByTestId("hero-why-body-c1")).toBeNull();
    await fireEvent.press(screen.getByTestId("hero-why-toggle-c1"));
    expect(screen.getByTestId("hero-why-body-c1")).toHaveTextContent(/Lowers buyer friction\./);
  });
});

describe("CallStatePanel (C5)", () => {
  it("renders collapsed by default and opens on press", async () => {
    await render(wrap(<CallStatePanel state="Customer wants annual pricing. Stage: discovery." />));
    expect(screen.getByTestId("call-state-panel")).toBeTruthy();
    expect(screen.queryByTestId("call-state-body")).toBeNull();
    await fireEvent.press(screen.getByTestId("call-state-toggle"));
    expect(screen.getByTestId("call-state-body")).toHaveTextContent(/annual pricing/);
  });
});

describe("TalkMeter (C8)", () => {
  it("computes rounded agent talk share", () => {
    expect(agentTalkShare(0, 0)).toBeNull();
    expect(agentTalkShare(3000, 7000)).toBe(30);
    expect(agentTalkShare(7000, 3000)).toBe(70);
  });

  it("hides completely in approximate mode", async () => {
    await render(wrap(<TalkMeter agentMs={5000} customerMs={5000} approximate />));
    expect(screen.queryByTestId("talk-meter")).toBeNull();
  });

  it("renders agent percentage when separate tracks are active", async () => {
    await render(wrap(<TalkMeter agentMs={4000} customerMs={6000} approximate={false} />));
    expect(screen.getByTestId("talk-meter")).toBeTruthy();
    expect(screen.getByTestId("talk-meter-pct")).toHaveTextContent("40%");
  });
});
