/** D-159 / M-006: the pace bar in the listen bar and Regenerate on the live AI card, the mini
 * window's button, and the session state behind them. */
import type { DemoServerMessage } from "@sotto/shared";
import { UIProvider } from "@sotto/ui";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import MiniWindow from "../app/mini";
import { CardStack, canRegenerate } from "../features/call/components/CardStack";
import { ListenBar } from "../features/call/components/ListenBar";
import { nextPaceStep, PaceBar } from "../features/call/components/PaceBar";
import { miniStateOf } from "../features/call/DesktopBridge";
import { PACE_TEXT } from "../features/call/paceText";
import { initialSessionState, type SessionState, sessionReducer } from "../features/call/session";
import type { CallSession } from "../features/call/useCallSession";
import type { CardView } from "../features/cards/reducer";
import type { MiniState } from "../lib/desktop";
import { LocaleProvider } from "../lib/locale";

jest.mock("../components/FeatureGate", () => ({
  ...jest.requireActual("../components/FeatureGate"),
  useFeature: () => ({ state: "available" }),
}));

const CALL = "0b8f3c1e-7a2d-4e6f-8c9b-1d2e3f4a5b6c";
const ID = "6f1c2a52-3b7e-4d0a-9a51-0c3f8e2b7d11";

const view = (over: Partial<CardView> = {}): CardView => ({
  id: ID,
  callId: CALL,
  type: "answer",
  source: "ai",
  label: null,
  text: "Offer the two-week trial.",
  done: true,
  turnKey: "t1",
  firstSeenAt: 0,
  shownAfterMs: 600,
  timing: null,
  chunks: {},
  doneSeq: 1,
  ...over,
});

const wrap = (node: React.ReactNode, direction: "ltr" | "rtl" = "ltr") => (
  <LocaleProvider>
    <UIProvider direction={direction}>{node}</UIProvider>
  </LocaleProvider>
);

describe("pace bar", () => {
  it("moves with the arrow keys, Home and End; left and right swap in Arabic", () => {
    expect(nextPaceStep(3, "ArrowRight", false)).toBe(4);
    expect(nextPaceStep(3, "ArrowLeft", false)).toBe(2);
    expect(nextPaceStep(3, "ArrowRight", true)).toBe(2);
    expect(nextPaceStep(3, "ArrowLeft", true)).toBe(4);
    expect(nextPaceStep(5, "ArrowUp", false)).toBe(5);
    expect(nextPaceStep(1, "ArrowDown", false)).toBe(1);
    expect([nextPaceStep(3, "Home", false), nextPaceStep(3, "End", false)]).toEqual([1, 5]);
    expect(nextPaceStep(3, "a", false)).toBeNull();
  });

  it("is one labelled slider with five steps for screen readers, keys and pointers", async () => {
    const onChange = jest.fn();
    await render(wrap(<PaceBar step={3} onChange={onChange} />));
    const slider = screen.getByTestId("pace-slider");
    expect(slider.props.accessibilityValue).toEqual({ min: 1, max: 5, now: 3, text: "Normal" });
    expect(slider.props.accessibilityLabel).toBe("Customer's pace");
    expect(screen.getByTestId("pace-name")).toHaveTextContent("Normal");
    await fireEvent(slider, "keyDown", { key: "ArrowRight", preventDefault: () => {} });
    expect(onChange).toHaveBeenLastCalledWith(4);
    await fireEvent(slider, "accessibilityAction", { nativeEvent: { actionName: "decrement" } });
    expect(onChange).toHaveBeenLastCalledWith(2);
    await fireEvent.press(screen.getByTestId("pace-step-5", { includeHiddenElements: true }));
    expect(onChange).toHaveBeenLastCalledWith(5);
    await fireEvent.press(screen.getByTestId("pace-step-3", { includeHiddenElements: true })); // the step already set: no change
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it("has every step named in English and Arabic", () => {
    for (const locale of ["en", "ar"] as const) {
      for (const k of Object.keys(PACE_TEXT.en) as (keyof typeof PACE_TEXT.en)[]) {
        expect(PACE_TEXT[locale][k].trim()).not.toBe("");
      }
    }
  });

  it("sits inside the listen bar only when the call_pace feature gives it a step", async () => {
    const props = {
      state: "on" as const,
      source: "computer" as const,
      vendor: "AssemblyAI",
      partial: null,
      onToggle: () => {},
    };
    const { rerender } = await render(wrap(<ListenBar {...props} />));
    expect(screen.queryByTestId("pace-bar")).toBeNull();
    await rerender(wrap(<ListenBar {...props} pace={{ step: 5, onChange: () => {} }} />));
    expect(screen.getByTestId("listen-bar")).toContainElement(screen.getByTestId("pace-bar"));
    expect(screen.getByTestId("pace-name")).toHaveTextContent("Lots of pauses");
  });
});

describe("Regenerate on the live card", () => {
  const stack = async (
    cards: CardView[],
    state: { cardId: string; status: "running" | "none" } | null,
  ) => {
    const onPress = jest.fn();
    await render(wrap(<CardStack cards={cards} wide listening regenerate={{ onPress, state }} />));
    return { onPress };
  };

  it("only a finished AI card can be regenerated: never a playbook answer or the holding line", () => {
    expect(canRegenerate(view())).toBe(true);
    expect(canRegenerate(view({ source: "backup" }))).toBe(true);
    expect(canRegenerate(view({ source: "playbook" }))).toBe(false);
    expect(canRegenerate(view({ type: "holding", source: "holding" }))).toBe(false);
    expect(canRegenerate(view({ done: false }))).toBe(false);
    expect(canRegenerate(undefined)).toBe(false);
  });

  it("asks for another card for the hero, and shows it working", async () => {
    const { onPress } = await stack([view()], null);
    await fireEvent.press(screen.getByTestId("hero-regenerate"));
    expect(onPress).toHaveBeenCalledWith(ID);
    expect(screen.getByTestId("hero-regenerate")).toHaveTextContent("Another card");
  });

  it("is busy while one runs and says when nothing different came", async () => {
    await stack([view()], { cardId: ID, status: "running" });
    expect(screen.getByTestId("hero-regenerate")).toHaveTextContent("Finding another…");
    expect(screen.getByTestId("hero-regenerate")).toBeBusy();
    await render(
      wrap(
        <CardStack
          cards={[view()]}
          wide
          listening
          regenerate={{ onPress: () => {}, state: { cardId: ID, status: "none" } }}
        />,
      ),
    );
    expect(screen.getByTestId("hero-regenerate-none")).toHaveTextContent(
      "No different card for this moment",
    );
  });

  it("is absent on playbook and holding cards, after the call, and without the feature", async () => {
    await stack([view({ source: "playbook" })], null);
    expect(screen.queryByTestId("hero-regenerate")).toBeNull();
    await render(wrap(<CardStack cards={[view()]} wide listening={false} regenerate={null} />));
    expect(screen.queryByTestId("hero-regenerate")).toBeNull();
    await render(wrap(<CardStack cards={[view()]} wide listening />));
    expect(screen.queryByTestId("hero-regenerate")).toBeNull();
  });
});

describe("session state for Regenerate", () => {
  const live = (): SessionState =>
    [
      { type: "hello", v: 1, company_name: "Z", mode: "live", scenarios: [] },
      { type: "call_started", call_id: CALL },
    ].reduce<SessionState>(
      (s, msg) => sessionReducer(s, { type: "server", msg: msg as DemoServerMessage, now: 1 }),
      initialSessionState,
    );
  const server = (s: SessionState, msg: DemoServerMessage) =>
    sessionReducer(s, { type: "server", msg, now: 2 });

  it("runs one at a time; busy keeps it running; a new call clears it", () => {
    let s = sessionReducer(live(), { type: "regenerate_requested", cardId: ID });
    expect(s.regenerate).toEqual({ cardId: ID, status: "running" });
    expect(sessionReducer(s, { type: "regenerate_requested", cardId: "x" })).toBe(s);
    s = server(s, { type: "regenerated", card_id: ID, outcome: "busy" });
    expect(s.regenerate?.status).toBe("running");
    s = server(s, { type: "regenerated", card_id: ID, outcome: "unknown" });
    expect(s.regenerate).toBeNull();
    s = sessionReducer(s, { type: "regenerate_requested", cardId: ID });
    s = server(s, { type: "call_started", call_id: "1b8f3c1e-7a2d-4e6f-8c9b-1d2e3f4a5b6c" });
    expect(s.regenerate).toBeNull();
    expect(sessionReducer(initialSessionState, { type: "regenerate_requested", cardId: ID })).toBe(
      initialSessionState,
    );
  });
});

describe("mini window", () => {
  let push: ((s: MiniState) => void) | null = null;
  const miniAction = jest.fn();
  beforeEach(() => {
    (globalThis as { sottoDesktop?: unknown }).sottoDesktop = {
      onMini: (cb: (s: MiniState) => void) => {
        push = cb;
        return () => {
          push = null;
        };
      },
      miniAction,
    };
  });
  afterEach(() => {
    (globalThis as { sottoDesktop?: unknown }).sottoDesktop = undefined;
    push = null;
  });

  it("offers Another card on a live AI card and asks the main window for it", async () => {
    const state = [
      { type: "hello", v: 1, company_name: "Z", mode: "live", scenarios: [] },
      { type: "call_started", call_id: CALL },
      {
        type: "card",
        card: {
          v: 1,
          card_id: ID,
          call_id: CALL,
          seq: 0,
          type: "answer",
          source: "ai",
          delta: "Offer the trial.",
          done: true,
        },
      },
    ].reduce<SessionState>(
      (s, msg) => sessionReducer(s, { type: "server", msg: msg as DemoServerMessage, now: 1 }),
      initialSessionState,
    );
    const session = { state, pace: 3, regenerate: jest.fn() } as unknown as CallSession;
    const mini = miniStateOf(session, "computer");
    expect(mini.card).toMatchObject({ regenerable: true, regenerating: false });
    expect(miniStateOf({ ...session, pace: null }, "computer").card?.regenerable).toBeUndefined();
    await render(<MiniWindow />);
    await act(async () => push?.(mini));
    await fireEvent.press(screen.getByTestId("mini-regenerate"));
    expect(miniAction).toHaveBeenCalledWith("regenerate");
  });
});
