import type { CardMessage, DemoServerMessage } from "@sotto/shared";
import { themes } from "@sotto/ui";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import * as RN from "react-native";
import CallScreen, { CallView } from "../app/call";
import { demoEnabled } from "../features/call/devGate";
import { initialSessionState, type SessionState, sessionReducer } from "../features/call/session";
import type { CallSession } from "../features/call/useCallSession";
import { attachBrief, attachForNextCall, resetCall } from "../features/crm/attached";
import { mockLookup } from "../features/crm/mock";
import { useIsWide } from "../lib/responsive";

jest.mock("../lib/responsive", () => ({ useIsWide: jest.fn(() => false) }));
jest.mock("../features/call/devGate", () => ({ demoEnabled: jest.fn(() => true) }));

const CALL = "0b8f3c1e-7a2d-4e6f-8c9b-1d2e3f4a5b6c";
const hello: DemoServerMessage = {
  type: "hello",
  v: 1,
  company_name: "Palm Grove Realty (demo)",
  mode: "fake",
  scenarios: [
    { id: "price-objection", title: "Price objection" },
    { id: "availability", title: "Availability" },
  ],
};

function card(over: Partial<CardMessage>): DemoServerMessage {
  return {
    type: "card",
    card: {
      v: 1,
      card_id: "6f1c2a52-3b7e-4d0a-9a51-0c3f8e2b7d11",
      call_id: CALL,
      seq: 0,
      type: "answer",
      source: "playbook",
      delta: "Offer a viewing",
      done: false,
      ...over,
    },
  };
}

function stateFrom(msgs: DemoServerMessage[]): SessionState {
  return msgs.reduce<SessionState>(
    (s, msg, i) => sessionReducer(s, { type: "server", msg, now: 1000 + i * 100 }),
    initialSessionState,
  );
}

function session(state: SessionState): CallSession {
  return {
    state,
    start: jest.fn(() => true),
    say: jest.fn(() => true),
    end: jest.fn(() => true),
    retry: jest.fn(),
    dismissNotice: jest.fn(),
    mic: "off",
    source: "mic",
    toggleMic: jest.fn(),
    startListening: jest.fn(),
    dismissEnded: jest.fn(),
  };
}

describe("in-call screen", () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.mocked(useIsWide).mockReturnValue(false);
    jest.mocked(demoEnabled).mockReturnValue(true);
  });

  it("a production build shows the Phase 4 state and opens no socket", async () => {
    jest.mocked(demoEnabled).mockReturnValue(false);
    const ws = jest.fn();
    const original = globalThis.WebSocket;
    globalThis.WebSocket = ws as unknown as typeof WebSocket;
    try {
      await render(<CallScreen />);
      expect(screen.getByText("Live calls aren't available in this version")).toBeOnTheScreen();
      expect(screen.queryByText("Sample call")).toBeNull();
      expect(ws).not.toHaveBeenCalled();
    } finally {
      globalThis.WebSocket = original;
    }
  });

  it("a real account starts by listening, never with scripts or typed lines (D-024)", async () => {
    jest.replaceProperty(RN.Platform, "OS", "web"); // web and desktop hear calls today
    const real: DemoServerMessage = { ...hello, company_name: "AGN IT Services", scenarios: [] };
    const s = session(stateFrom([real]));
    await render(<CallView session={s} mock={false} />);
    expect(screen.queryByTestId("scenario-picker")).toBeNull();
    // Outside the desktop app only the microphone is offered.
    expect(screen.queryByTestId("source-computer")).toBeNull();
    fireEvent.press(screen.getByTestId("start-call"));
    expect(s.startListening).toHaveBeenCalledWith("mic");
  });

  it.each(["ios", "android"] as const)(
    "on %s, says plainly that live calls come with phone calling (T-036)",
    async (os) => {
      jest.replaceProperty(RN.Platform, "OS", os);
      const real: DemoServerMessage = { ...hello, company_name: "AGN IT Services", scenarios: [] };
      const s = session(stateFrom([real]));
      await render(<CallView session={s} mock={false} />);
      expect(screen.getByTestId("phone-calls-later")).toBeOnTheScreen();
      expect(screen.queryByTestId("listen-start")).toBeNull();
      expect(screen.getByText(/Use the Mac or Windows app today/)).toBeOnTheScreen();
    },
  );

  it("a real call shows what Sotto hears and a pause button, with no typing", async () => {
    const real: DemoServerMessage = {
      ...hello,
      company_name: "AGN IT Services",
      scenarios: [],
      stt_vendor: "assemblyai",
    };
    const s = {
      ...session(stateFrom([real, { type: "call_started", call_id: CALL }])),
      mic: "on" as const,
    };
    await render(<CallView session={s} mock={false} />);
    expect(screen.queryByTestId("composer-input")).toBeNull();
    expect(screen.getByText("Listening through the microphone (assemblyai)")).toBeOnTheScreen();
    expect(screen.getByTestId("approximate")).toBeOnTheScreen();
    fireEvent.press(screen.getByTestId("mic-toggle"));
    expect(s.toggleMic).toHaveBeenCalledWith();
  });

  it("announces the hero card to screen readers once, when it is complete", async () => {
    const announce = jest
      .spyOn(RN.AccessibilityInfo, "announceForAccessibility")
      .mockImplementation(() => {});
    const base = [hello, { type: "call_started", call_id: CALL } as DemoServerMessage];
    const streaming = stateFrom([...base, card({ source: "ai" })]);
    const view = await render(<CallView session={session(streaming)} mock={false} />);
    expect(announce).not.toHaveBeenCalled();
    const done = stateFrom([
      ...base,
      card({ source: "ai" }),
      card({ seq: 1, delta: " today.", done: true }),
    ]);
    await view.rerender(<CallView session={session(done)} mock={false} />);
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith("Answer. Offer a viewing today.");
    await view.rerender(<CallView session={session(done)} mock={false} />);
    expect(announce).toHaveBeenCalledTimes(1);
  });

  it("a dropped connection mid-call ends it with a 'Connection lost' line", async () => {
    const st = stateFrom([hello, { type: "call_started", call_id: CALL }, hello]);
    await render(<CallView session={session(st)} mock={false} />);
    // The transcript lives in the context rail, collapsed by default (T-050 density rule).
    expect(screen.queryByText("Connection lost")).toBeNull();
    await fireEvent.press(screen.getByTestId("rail-toggle"));
    expect(screen.getByTestId("rail-toggle")).toBeExpanded();
    // UX2-04: the panel opens on the Context chat; the transcript is one tab away.
    await fireEvent.press(screen.getByTestId("context-tab-transcript"));
    expect(screen.getByText("Connection lost")).toBeOnTheScreen();
    expect(screen.getByText("Call ended")).toBeOnTheScreen();
  });

  it("a server error shows a localised line, not the raw message", async () => {
    const st = stateFrom([hello, { type: "error", message: "KeyError: scenario" }]);
    await render(<CallView session={session(st)} mock={false} />);
    expect(screen.getByText("Something went wrong with this call")).toBeOnTheScreen();
    expect(screen.queryByText("KeyError: scenario")).toBeNull();
  });

  it("shows the connecting state before hello", async () => {
    await render(<CallView session={session(initialSessionState)} mock={false} />);
    expect(screen.getByText("Connecting…")).toBeOnTheScreen();
  });

  it("offline: tells the owner to run pnpm demo and retries on request", async () => {
    const s = session(
      sessionReducer(initialSessionState, { type: "connection", status: "offline" }),
    );
    await render(<CallView session={s} mock={false} />);
    expect(screen.getByText("Restart AGN Sales Shield")).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(s.retry).toHaveBeenCalledTimes(1);
  });

  it("idle: picks a scenario and starts it", async () => {
    const s = session(stateFrom([hello]));
    await render(<CallView session={s} mock={false} />);
    await fireEvent.press(screen.getByRole("radio", { name: "Availability" }));
    await fireEvent.press(screen.getByRole("button", { name: "Start call" }));
    expect(s.start).toHaveBeenCalledWith("availability");
    await fireEvent.press(screen.getByRole("button", { name: "Start without a script" }));
    expect(s.start).toHaveBeenLastCalledWith(null);
  });

  it("header: a practice call says 'Practice'; the mock badge shows behind the dev gate (UX-06a)", async () => {
    await render(
      <CallView
        session={session(stateFrom([hello, { type: "call_started", call_id: CALL }]))}
        mock
      />,
    );
    expect(screen.getByTestId("call-title")).toHaveTextContent("Practice call");
    expect(screen.queryByText("Fake AI")).toBeNull();
    expect(screen.getByText("Sample call")).toBeOnTheScreen();
  });

  it("header: no mock badge when the dev gate is off", async () => {
    jest.mocked(demoEnabled).mockReturnValue(false);
    await render(
      <CallView
        session={session(stateFrom([hello, { type: "call_started", call_id: CALL }]))}
        mock
      />,
    );
    expect(screen.queryByTestId("mock-badge")).toBeNull();
  });

  it("header: a real call shows no mode label; the mode is in the live dot's tooltip (UX-06a)", async () => {
    const real: DemoServerMessage = { ...hello, company_name: "AGN IT Services", scenarios: [] };
    await render(
      <CallView
        session={session(stateFrom([real, { type: "call_started", call_id: CALL }]))}
        mock={false}
      />,
    );
    expect(screen.queryByText("Practice")).toBeNull();
    expect(screen.queryByText("Fake AI")).toBeNull();
    expect(screen.queryByTestId("live-tooltip")).toBeNull();
    await fireEvent(screen.getByTestId("status-live"), "hoverIn");
    expect(screen.getByTestId("live-tooltip")).toHaveTextContent(/^Practice mode · /);
  });

  it("header: the rail toggle is labelled 'Context' and sits before the title; End call is last (UX-15)", async () => {
    await render(
      <CallView
        session={session(stateFrom([hello, { type: "call_started", call_id: CALL }]))}
        mock={false}
      />,
    );
    const toggle = screen.getByRole("button", { name: "Context" });
    expect(screen.getByText("Context")).toBeOnTheScreen();
    const bar = toggle.parent as { children: { props?: { testID?: string } }[] };
    const ids = bar.children.map((c) => c.props?.testID);
    expect(ids[0]).toBe("rail-toggle");
    expect(ids.at(-1)).toBe("end-call");
  });

  it("header: the title names the call, with the company quiet beside the status (UI-005)", async () => {
    const real: DemoServerMessage = { ...hello, company_name: "AGN IT Services", scenarios: [] };
    const st = stateFrom([real, { type: "call_started", call_id: CALL }]);
    await render(<CallView session={session(st)} mock={false} />);
    expect(screen.getByTestId("call-title")).toHaveTextContent(/^Call$/);
    expect(screen.getByTestId("call-company")).toHaveTextContent("AGN IT Services");
    await act(async () => attachBrief((await mockLookup.meetingBrief("m")).brief));
    expect(screen.getByTestId("call-title")).toHaveTextContent("Acme renewal call");
    await act(async () =>
      attachBrief((await mockLookup.brief({ module: "Contacts", id: "x" })).brief),
    );
    expect(screen.getByTestId("call-title")).toHaveTextContent("Jane Doe");
    await act(async () => resetCall());
  });

  it("after a Home pick, an ended call's header never names the next meeting (review)", async () => {
    const real: DemoServerMessage = { ...hello, company_name: "AGN IT Services", scenarios: [] };
    const started = stateFrom([real, { type: "call_started", call_id: CALL }]);
    const view = await render(<CallView session={session(started)} mock={false} />);
    await act(async () =>
      attachBrief((await mockLookup.brief({ module: "Contacts", id: "x" })).brief),
    );
    expect(screen.getByTestId("call-title")).toHaveTextContent("Jane Doe");
    const ended = sessionReducer(started, {
      type: "server",
      msg: { type: "call_ended", call_id: CALL } as DemoServerMessage,
      now: 9000,
    });
    await view.rerender(<CallView session={session(ended)} mock={false} />);
    expect(screen.getByTestId("call-title")).toHaveTextContent("Jane Doe");
    await act(async () => attachForNextCall((await mockLookup.meetingBrief("m")).brief));
    expect(screen.getByTestId("call-title")).not.toHaveTextContent("Acme renewal call");
    await act(async () => resetCall());
  });

  it("while the call ends: the clock stops and End call gives way to 'Ending…' (UX-007)", async () => {
    let st = stateFrom([hello, { type: "call_started", call_id: CALL }]); // started at 1100
    st = sessionReducer(st, { type: "end_requested", now: 23_100 });
    await render(<CallView session={session(st)} mock={false} />);
    expect(screen.queryByTestId("end-call")).toBeNull();
    expect(screen.getByText("Ending…")).toBeOnTheScreen();
    expect(screen.getByText("00:22")).toBeOnTheScreen();
  });

  it("live with no card yet: a listening placeholder holds the hero slot", async () => {
    await render(
      <CallView
        session={session(stateFrom([hello, { type: "call_started", call_id: CALL }]))}
        mock={false}
      />,
    );
    expect(screen.getByTestId("listening")).toBeOnTheScreen();
  });

  it("renders the first delta as the hero card at once, streaming", async () => {
    const st = stateFrom([
      hello,
      { type: "call_started", call_id: CALL },
      { type: "turn_end", at_ms: 1 },
      card({}),
    ]);
    await render(<CallView session={session(st)} mock={false} />);
    expect(screen.getByTestId("hero-card")).toBeOnTheScreen();
    expect(screen.getByText(/Offer a viewing/)).toBeOnTheScreen();
    expect(screen.getByTestId("card-caret")).toBeOnTheScreen();
    // UX-11: timing is logged per card (R1), never printed on the card.
    expect(screen.queryByText(/after the customer stopped/)).toBeNull();
  });

  it("a live AI card suppresses the R2 notice and source chrome (Slice 6)", async () => {
    const st = stateFrom([
      hello,
      { type: "call_started", call_id: CALL },
      card({ source: "ai", done: true }),
    ]);
    await render(<CallView session={session(st)} mock={false} />);
    expect(screen.queryByText("Not in playbook — check first")).toBeNull();
    expect(screen.queryByText("Not in playbook — check before promising")).toBeNull();
    expect(screen.getByTestId("hero-card").props.accessibilityLabel).toBe(
      "Answer. Offer a viewing",
    );
  });

  it("the live hero card has no rating control (UX-02)", async () => {
    const st = stateFrom([
      hello,
      { type: "call_started", call_id: CALL },
      card({ source: "ai", done: true }),
    ]);
    await render(<CallView session={session(st)} mock={false} />);
    expect(screen.queryByRole("button", { name: "Helpful" })).toBeNull();
    expect(screen.queryByText("Was this card helpful?")).toBeNull();
  });

  it("the newest card is the hero; older cards are compact under 'Earlier'", async () => {
    const st = stateFrom([
      hello,
      { type: "call_started", call_id: CALL },
      card({ delta: "First", done: true }),
      card({ card_id: "6f1c2a52-3b7e-4d0a-9a51-0c3f8e2b7d12", delta: "Second", type: "objection" }),
    ]);
    await render(<CallView session={session(st)} mock={false} />);
    expect(screen.getByTestId("hero-card")).toHaveStyle({
      backgroundColor: themes.light.card.objection.heroFill,
    });
    expect(screen.getByText("Earlier in this call")).toBeOnTheScreen();
    expect(screen.getByText("First")).toHaveProp("numberOfLines", 2);
    // One older card opens at a time; pressing it again closes it.
    const older = screen.getByRole("button", { name: /Answer\. First|First/ });
    await fireEvent.press(older);
    expect(screen.getByText("First")).not.toHaveProp("numberOfLines");
    expect(older).toBeExpanded();
    await fireEvent.press(older);
    expect(screen.getByText("First")).toHaveProp("numberOfLines", 2);
  });

  it("types a customer line and sends it", async () => {
    const s = session(stateFrom([hello, { type: "call_started", call_id: CALL }]));
    await render(<CallView session={s} mock={false} />);
    await fireEvent.changeText(screen.getByTestId("composer-input"), "  Is it available?  ");
    await fireEvent.press(screen.getByTestId("composer-send"));
    expect(s.say).toHaveBeenCalledWith("customer", "Is it available?");
  });

  it("switches the speaker to the agent", async () => {
    const s = session(stateFrom([hello, { type: "call_started", call_id: CALL }]));
    await render(<CallView session={s} mock={false} />);
    await fireEvent.press(screen.getByTestId("speaker-toggle"));
    await fireEvent.changeText(screen.getByTestId("composer-input"), "It is.");
    await fireEvent.press(screen.getByTestId("composer-send"));
    expect(s.say).toHaveBeenCalledWith("agent", "It is.");
  });

  it("does not send an empty line", async () => {
    const s = session(stateFrom([hello, { type: "call_started", call_id: CALL }]));
    await render(<CallView session={s} mock={false} />);
    await fireEvent.changeText(screen.getByTestId("composer-input"), "   ");
    await fireEvent.press(screen.getByTestId("composer-send"));
    expect(s.say).not.toHaveBeenCalled();
  });

  it("asks before ending the call, and ends it once on confirm", async () => {
    const s = session(stateFrom([hello, { type: "call_started", call_id: CALL }]));
    await render(<CallView session={s} mock={false} />);
    await fireEvent.press(screen.getByTestId("end-call"));
    expect(s.end).not.toHaveBeenCalled();
    expect(screen.getByText("End this call?")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("confirm-end-keep"));
    expect(screen.queryByTestId("confirm-end")).toBeNull();
    expect(s.end).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId("end-call"));
    await fireEvent.press(screen.getByTestId("confirm-end-yes"));
    expect(s.end).toHaveBeenCalledTimes(1);
  });

  it("an escalation shows 'Sent to your manager' and is dismissed after a while", async () => {
    // Reduced motion: advancing 8 s of fake time otherwise steps every looping animation frame by
    // frame (~0.8 s of CPU when idle, > 5 s under load — the 2026-11-12 flake). The dismissal is
    // what this test checks, not the animations.
    jest.spyOn(RN.AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(true);
    jest.useFakeTimers();
    try {
      const st = stateFrom([
        hello,
        { type: "call_started", call_id: CALL },
        { type: "escalation", question: "Bitcoin deposit?" },
      ]);
      const s = session(st);
      await render(<CallView session={s} mock={false} />);
      expect(screen.getByTestId("toast")).toBeOnTheScreen();
      expect(screen.getAllByText("Sent to your manager").length).toBeGreaterThan(0);
      // UX-07: the toast does not repeat the question (it is in the transcript line).
      expect(screen.getByTestId("toast")).not.toHaveTextContent(/Bitcoin/);
      expect(s.dismissNotice).not.toHaveBeenCalled();
      await act(async () => {}); // let the reduced-motion check resolve and stop the loops
      await act(async () => {
        jest.advanceTimersByTime(8000);
      });
      expect(s.dismissNotice).toHaveBeenCalledWith(st.notice?.id);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    [true, { top: expect.any(Number) }],
    [false, { bottom: expect.any(Number) }],
  ])(
    "the escalation toast sits top-end when wide=%s, above the composer when narrow (UX-07)",
    async (wide, where) => {
      jest.mocked(useIsWide).mockReturnValue(wide);
      const st = stateFrom([
        hello,
        { type: "call_started", call_id: CALL },
        { type: "escalation", question: "Bitcoin deposit?" },
      ]);
      await render(<CallView session={session(st)} mock={false} />);
      const style = RN.StyleSheet.flatten(screen.getByTestId("toast-wrap").props.style);
      expect(style).toMatchObject(where);
      expect(style).toHaveProperty("pointerEvents", "none");
      if (wide) {
        expect(style.bottom).toBeUndefined();
        expect(style.end).toBeDefined();
        expect(style.start).toBeUndefined();
      } else expect(style.top).toBeUndefined();
    },
  );

  it("ended: offers another call and hides the composer", async () => {
    const s = session(
      stateFrom([
        hello,
        { type: "call_started", call_id: CALL },
        { type: "call_ended", call_id: CALL },
      ]),
    );
    await render(<CallView session={s} mock={false} />);
    expect(screen.getByText("Call ended")).toBeOnTheScreen();
    expect(screen.queryByTestId("composer-input")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Start another call" }));
    expect(s.start).toHaveBeenCalledWith(null);
  });

  it("ended: the live card stack is gone, the ended view stays", async () => {
    const s = session(
      stateFrom([
        hello,
        { type: "call_started", call_id: CALL },
        card({ done: true }),
        { type: "call_ended", call_id: CALL },
      ]),
    );
    await render(<CallView session={s} mock={false} />);
    expect(screen.getByText("Call ended")).toBeOnTheScreen();
    expect(screen.queryByTestId("hero-card")).toBeNull();
  });

  it("uses the wide two-column layout at laptop width", async () => {
    jest.mocked(useIsWide).mockReturnValue(true);
    const s = session(stateFrom([hello, { type: "call_started", call_id: CALL }]));
    await render(<CallView session={s} mock={false} />);
    expect(screen.getByTestId("speaker")).toBeOnTheScreen();
    expect(screen.queryByTestId("speaker-toggle")).toBeNull();
  });

  it.each(["light", "dark"] as const)("follows the %s colour scheme", async (scheme) => {
    jest.spyOn(RN, "useColorScheme").mockReturnValue(scheme);
    const st = stateFrom([hello, { type: "call_started", call_id: CALL }, card({ done: true })]);
    await render(<CallView session={session(st)} mock={false} />);
    expect(screen.getByTestId("hero-card")).toHaveStyle({
      backgroundColor: themes[scheme].card.answer.heroFill,
    });
  });

  describe("context rail (UX-01, T-075)", () => {
    const real: DemoServerMessage = { ...hello, company_name: "AGN IT Services", scenarios: [] };
    const inputs = () =>
      (screen.root?.queryAll((n) => n.type === "TextInput") ?? []) as {
        props: { testID?: string };
      }[];

    it("`prepare=1` opens the rail on the Context chat before the call (UX2-04)", async () => {
      jest.replaceProperty(RN.Platform, "OS", "web");
      jest.mocked(useIsWide).mockReturnValue(true);
      await render(<CallView session={session(stateFrom([real]))} mock={false} prepare />);
      expect(screen.getByTestId("call-rail")).toBeOnTheScreen();
      expect(screen.getByTestId("context-chat")).toBeOnTheScreen();
      expect(screen.getByTestId("idle-workspace")).toBeOnTheScreen();
      expect(screen.getByTestId("idle-up-next")).toBeOnTheScreen();
      expect(screen.getByTestId("listen-start")).toBeOnTheScreen();
      // UX2-04: no brief editor in the panel any more.
      expect(screen.queryByTestId("prep-objective")).toBeNull();
      // UI-006 / D-154: one Start call on the screen; the prep coach does not repeat it.
      expect(screen.getAllByRole("button", { name: "Start call" })).toHaveLength(1);
    });

    it("narrow `prepare=1` keeps the context one tap away via Context action instead of a blocking sheet (UX-008, D-154)", async () => {
      jest.replaceProperty(RN.Platform, "OS", "web");
      jest.mocked(useIsWide).mockReturnValue(false);
      await render(<CallView session={session(stateFrom([real]))} mock={false} prepare />);
      expect(screen.queryByTestId("call-rail-sheet")).toBeNull();
      expect(screen.getByTestId("listen-start")).toBeOnTheScreen();
      expect(screen.queryByTestId("prepare-ready")).toBeNull();
      await fireEvent.press(screen.getByTestId("idle-context-open"));
      expect(screen.getByTestId("call-rail-sheet")).toBeOnTheScreen();
      expect(screen.getByTestId("context-chat")).toBeOnTheScreen();
      await fireEvent.press(screen.getByTestId("call-rail-sheet-close"));
      expect(screen.queryByTestId("call-rail-sheet")).toBeNull();
    });

    it("`prepare=1` never pops the rail open during a call when the window widens (review)", async () => {
      jest.replaceProperty(RN.Platform, "OS", "web");
      jest.mocked(useIsWide).mockReturnValue(false);
      const st = stateFrom([real, { type: "call_started", call_id: CALL }]);
      const view = await render(<CallView session={session(st)} mock={false} prepare />);
      expect(screen.queryByTestId("call-rail")).toBeNull();
      jest.mocked(useIsWide).mockReturnValue(true);
      await view.rerender(<CallView session={session(st)} mock={false} prepare />);
      expect(screen.queryByTestId("call-rail")).toBeNull();
    });

    it("without `prepare` the rail stays collapsed before the call; the toggle opens the chat", async () => {
      jest.replaceProperty(RN.Platform, "OS", "web");
      jest.mocked(useIsWide).mockReturnValue(true);
      await render(<CallView session={session(stateFrom([real]))} mock={false} />);
      expect(screen.queryByTestId("call-rail")).toBeNull();
      await fireEvent.press(screen.getByTestId("rail-toggle"));
      expect(screen.getByTestId("context-chat")).toBeOnTheScreen();
    });

    it("live: the chat composer is the only input in the panel; the transcript is a tab (UX2-04)", async () => {
      jest.mocked(useIsWide).mockReturnValue(true);
      const st = stateFrom([real, { type: "call_started", call_id: CALL }]);
      await render(<CallView session={session(st)} mock={false} />);
      await fireEvent.press(screen.getByTestId("rail-toggle"));
      expect(screen.getByTestId("context-chat")).toBeOnTheScreen();
      expect(inputs().map((n) => n.props.testID)).toEqual(["context-chat-composer-input"]);
      // The old rail is gone: no brief, no "Not linked to Zoho", no separate notes field.
      expect(screen.queryByTestId("live-brief")).toBeNull();
      expect(screen.queryByTestId("crm-not-linked")).toBeNull();
      expect(screen.queryByTestId("call-notes")).toBeNull();
      await fireEvent.press(screen.getByTestId("context-tab-transcript"));
      expect(screen.queryByTestId("context-chat")).toBeNull();
      expect(inputs()).toEqual([]);
    });

    it("`check=audio` opens the audio check; Done returns to the start screen (ZC-08)", async () => {
      jest.replaceProperty(RN.Platform, "OS", "web");
      await render(<CallView session={session(stateFrom([real]))} mock={false} check />);
      expect(screen.getByTestId("audio-check")).toBeOnTheScreen();
      expect(screen.queryByTestId("listen-start")).toBeNull();
      await fireEvent.press(screen.getByTestId("check-done"));
      expect(screen.getByTestId("listen-start")).toBeOnTheScreen();
      await fireEvent.press(screen.getByTestId("check-audio-open"));
      expect(screen.getByTestId("audio-check")).toBeOnTheScreen();
    });

    it("at 390 px the rail is a bottom sheet over the card, not instead of it", async () => {
      jest.mocked(useIsWide).mockReturnValue(false);
      const st = stateFrom([real, { type: "call_started", call_id: CALL }, card({ done: true })]);
      await render(<CallView session={session(st)} mock={false} />);
      expect(screen.queryByTestId("call-rail-sheet")).toBeNull();
      await fireEvent.press(screen.getByTestId("rail-toggle"));
      expect(screen.getByTestId("call-rail-sheet")).toBeOnTheScreen();
      expect(screen.getByTestId("call-rail")).toBeOnTheScreen();
      expect(screen.getByTestId("hero-card")).toBeOnTheScreen();
      await fireEvent.press(screen.getByTestId("call-rail-sheet-close"));
      expect(screen.queryByTestId("call-rail-sheet")).toBeNull();
    });
  });
});
