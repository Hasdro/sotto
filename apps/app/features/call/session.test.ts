import type { DemoServerMessage } from "@sotto/shared";
import { selectCards } from "../cards/reducer";
import {
  initialSessionState,
  type SessionAction,
  type SessionState,
  sessionReducer,
} from "./session";

const CALL = "0b8f3c1e-7a2d-4e6f-8c9b-1d2e3f4a5b6c";
const OTHER = "0b8f3c1e-7a2d-4e6f-8c9b-000000000000";
const CARD = "6f1c2a52-3b7e-4d0a-9a51-0c3f8e2b7d11";

const server = (msg: DemoServerMessage, now = 0): SessionAction => ({ type: "server", msg, now });
const run = (actions: SessionAction[], from: SessionState = initialSessionState) =>
  actions.reduce(sessionReducer, from);

const hello: DemoServerMessage = {
  type: "hello",
  v: 1,
  company_name: "Palm Grove Realty (demo)",
  mode: "live",
  scenarios: [{ id: "price-objection", title: "Price objection" }],
};
const started: DemoServerMessage = { type: "call_started", call_id: CALL };
const cardMsg = (call_id = CALL, seq = 0): DemoServerMessage => ({
  type: "card",
  card: {
    v: 1,
    card_id: CARD,
    call_id,
    seq,
    type: "answer",
    source: "playbook",
    delta: "Hi",
    done: false,
  },
});

describe("sessionReducer", () => {
  it("starts connecting, idle, with nothing to show", () => {
    expect(initialSessionState).toMatchObject({
      connection: "connecting",
      phase: "idle",
      hello: null,
    });
  });

  it("hello opens the connection and stores company, mode and scenarios", () => {
    const s = run([server(hello)]);
    expect(s.connection).toBe("open");
    expect(s.hello?.mode).toBe("live");
    expect(s.hello?.scenarios).toHaveLength(1);
  });

  it("goes offline and back on connection events, keeping the same object when unchanged", () => {
    const s1 = run([{ type: "connection", status: "offline" }]);
    expect(s1.connection).toBe("offline");
    expect(sessionReducer(s1, { type: "connection", status: "offline" })).toBe(s1);
  });

  it("stays offline during a reconnect attempt until hello arrives", () => {
    const offline = run([{ type: "connection", status: "offline" }]);
    expect(sessionReducer(offline, { type: "connection", status: "connecting" })).toBe(offline);
    expect(sessionReducer(offline, server(hello)).connection).toBe("open");
  });

  it("call_started resets the call and goes live", () => {
    const s = run([server(hello), server(started, 100), server(cardMsg()), server(started, 200)]);
    expect(s).toMatchObject({ phase: "live", callId: CALL, startedAt: 200 });
    expect(selectCards(s.cards)).toHaveLength(0);
  });

  it("appends transcript lines for both speakers in order", () => {
    const s = run([
      server(started),
      server({ type: "transcript", speaker: "customer", text: "Is it available?", at_ms: 1000 }),
      server({ type: "transcript", speaker: "agent", text: "It is.", at_ms: 2000 }),
    ]);
    expect(s.transcript.map((l) => [l.speaker, l.text])).toEqual([
      ["customer", "Is it available?"],
      ["agent", "It is."],
    ]);
    expect(new Set(s.transcript.map((l) => l.id)).size).toBe(2);
  });

  it("ignores transcript and cards before a call starts", () => {
    const s = run([
      server({ type: "transcript", speaker: "customer", text: "x", at_ms: 1 }),
      server(cardMsg()),
    ]);
    expect(s.transcript).toHaveLength(0);
    expect(selectCards(s.cards)).toHaveLength(0);
  });

  it("routes cards through the card reducer, measuring from turn_end", () => {
    const s = run([
      server(started, 0),
      server({ type: "turn_end", at_ms: 5 }, 1000),
      server(cardMsg(), 1700),
    ]);
    expect(selectCards(s.cards)[0]).toMatchObject({ text: "Hi", shownAfterMs: 700 });
  });

  it("drops cards of another call", () => {
    const s = run([server(started), server(cardMsg(OTHER))]);
    expect(selectCards(s.cards)).toHaveLength(0);
  });

  it("passes the turn_id of turn_end to the card reducer", () => {
    const T = "11111111-1111-4111-8111-111111111111";
    const s = run([server(started, 0), server({ type: "turn_end", at_ms: 5, turn_id: T }, 1000)]);
    expect(s.cards.turnEnds[T]).toBe(1000);
  });

  it("a hello during a live call means the connection dropped: the call ends with a system line", () => {
    const live = run([server(hello), server(started, 1000)]);
    const s = sessionReducer(live, server(hello, 5000));
    expect(s.phase).toBe("ended");
    expect(s.endedAt).toBe(5000);
    expect(s.transcript.at(-1)).toMatchObject({
      speaker: "system",
      system: "connection_lost",
      atMs: 4000,
    });
    expect(selectCards(sessionReducer(s, server(cardMsg())).cards)).toHaveLength(0);
  });

  it("a hello when no call is live just refreshes the greeting", () => {
    const s = run([server(hello), server({ ...hello, mode: "live" } as DemoServerMessage)]);
    expect(s.phase).toBe("idle");
    expect(s.hello?.mode).toBe("live");
    expect(s.transcript).toHaveLength(0);
  });

  it("ignores an escalation outside a live call", () => {
    const s = run([server(hello), server({ type: "escalation", question: "Q" })]);
    expect(s).toMatchObject({ escalations: [], notice: null, transcript: [] });
  });

  it("an escalation adds a system line, a record and a toast", () => {
    const s = run([
      server(started, 1000),
      server({ type: "escalation", question: "Bitcoin?" }, 4000),
    ]);
    expect(s.transcript.at(-1)).toMatchObject({
      speaker: "system",
      system: "escalation",
      text: "Bitcoin?",
      atMs: 3000,
    });
    expect(s.escalations).toEqual([{ question: "Bitcoin?", at: 4000 }]);
    expect(s.notice).toMatchObject({ kind: "escalation", text: "Bitcoin?" });
  });

  it("dismisses only the notice it names", () => {
    const s = run([server(started), server({ type: "escalation", question: "Q" })]);
    const id = s.notice?.id ?? -1;
    expect(sessionReducer(s, { type: "dismiss_notice", id: id + 99 })).toBe(s);
    expect(sessionReducer(s, { type: "dismiss_notice", id }).notice).toBeNull();
  });

  it("call_ended ends the current call but not for another call id", () => {
    const live = run([server(started)]);
    expect(sessionReducer(live, server({ type: "call_ended", call_id: OTHER })).phase).toBe("live");
    expect(sessionReducer(live, server({ type: "call_ended", call_id: CALL }, 9)).phase).toBe(
      "ended",
    );
  });

  it("cards that arrive after the call ended are ignored", () => {
    const s = run([
      server(started),
      server({ type: "call_ended", call_id: CALL }),
      server(cardMsg()),
    ]);
    expect(selectCards(s.cards)).toHaveLength(0);
  });

  it("an error from the bridge becomes a toast (the raw message stays out of the UI)", () => {
    const s = run([server({ type: "error", message: "Unknown scenario" })]);
    expect(s.notice).toMatchObject({ kind: "error" });
  });
});

describe("spoken customer track (D-020)", () => {
  const CALL_ID = "0b8f3c1e-7a2d-4e6f-8c9b-1d2e3f4a5b6c";
  const live = sessionReducer(initialSessionState, {
    type: "server",
    msg: { type: "call_started", call_id: CALL_ID },
    now: 1,
  });

  it("shows partial words until the customer's final line arrives", () => {
    const hearing = sessionReducer(live, {
      type: "server",
      msg: { type: "partial", speaker: "customer", text: "what is the" },
      now: 2,
    });
    expect(hearing.partial).toBe("what is the");
    const done = sessionReducer(hearing, {
      type: "server",
      msg: { type: "transcript", speaker: "customer", text: "What is the price?", at_ms: 900 },
      now: 3,
    });
    expect(done.partial).toBeNull();
    expect(done.transcript.at(-1)?.text).toBe("What is the price?");
  });

  it("turns a server notice into an info toast", () => {
    const next = sessionReducer(live, {
      type: "server",
      msg: { type: "notice", message: "switching to the backup vendor" },
      now: 5,
    });
    expect(next.notice).toMatchObject({ kind: "info", text: "switching to the backup vendor" });
  });
});

describe("ending a call (UX-007)", () => {
  const ended: DemoServerMessage = { type: "call_ended", call_id: CALL };

  it("the call's length stops when the agent ends it, not when the engine finishes", () => {
    const s = run([
      server(hello),
      server(started, 1000),
      { type: "end_requested", now: 23_000 },
      server(ended, 31_000), // the engine drains for up to 9 s before it says so
    ]);
    expect(s.phase).toBe("ended");
    expect(s.endedAt).toBe(23_000);
  });

  it("only a live call can be asked to end, and only the first request counts", () => {
    expect(run([server(hello), { type: "end_requested", now: 5 }]).endRequestedAt).toBeNull();
    const s = run([
      server(hello),
      server(started, 1000),
      { type: "end_requested", now: 2000 },
      { type: "end_requested", now: 3000 },
    ]);
    expect(s.endRequestedAt).toBe(2000);
    expect(s.phase).toBe("live");
  });

  it("a call that ends by itself keeps the engine's time, and the next call starts clean", () => {
    const s = run([server(hello), server(started, 1000), server(ended, 9000)]);
    expect(s.endedAt).toBe(9000);
    const next = run(
      [{ type: "end_requested", now: 9500 }, server(started, 10_000)],
      run([server(hello), server(started, 1000), { type: "end_requested", now: 4000 }]),
    );
    expect(next.endRequestedAt).toBeNull();
    expect(next.endedAt).toBeNull();
  });

  it("dismiss_ended (D-155): ended -> idle, keeps hello and the connection, clears the call", () => {
    const over = run([
      server(hello),
      server(started, 1000),
      server(cardMsg(CALL, 0), 1100),
      server(ended, 9000),
    ]);
    expect(over.phase).toBe("ended");
    const idle = sessionReducer(over, { type: "dismiss_ended" });
    expect(idle.phase).toBe("idle");
    expect(idle.hello).toBe(over.hello);
    expect(idle.connection).toBe("open");
    expect(idle.callId).toBeNull();
    expect(idle.startedAt).toBeNull();
    expect(idle.endedAt).toBeNull();
    expect(selectCards(idle.cards)).toEqual([]);
    expect(idle.transcript).toEqual([]);
  });

  it("dismiss_ended does nothing outside the ended phase", () => {
    const live = run([server(hello), server(started, 1000)]);
    expect(sessionReducer(live, { type: "dismiss_ended" })).toBe(live);
    const idle = run([server(hello)]);
    expect(sessionReducer(idle, { type: "dismiss_ended" })).toBe(idle);
  });
});

describe("card hold and Got it (D-165)", () => {
  it("routes card_hold and got_it through the card reducer while live, ignoring when idle/ended", () => {
    const idle = run([
      server(hello),
      server({ type: "card_hold", card_id: CARD, held: true, customer_said_more: true }),
      { type: "got_it", cardId: CARD },
    ]);
    expect(idle.cards.heldCardId).toBeNull();
    expect(idle.cards.acknowledgedIds).toEqual({});

    const live = run([
      server(hello),
      server(started, 1000),
      server(cardMsg(CALL, 0), 1100),
      server({ type: "card_hold", card_id: CARD, held: true, customer_said_more: true }, 1200),
    ]);
    expect(selectCards(live.cards)[0]).toMatchObject({
      id: CARD,
      held: true,
      customerSaidMore: true,
      acknowledged: false,
    });

    const released = sessionReducer(live, { type: "got_it", cardId: CARD });
    expect(selectCards(released.cards)[0]).toMatchObject({
      id: CARD,
      held: false,
      customerSaidMore: false,
      acknowledged: true,
    });
  });
});
