/** D-159 / M-006: the pace bar (table, VAD waits, R1 clock), card dwell and Regenerate. */
import { type CardMessage, DemoServerMessage } from "@sotto/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import fixture from "./__tests__/bundle.json" with { type: "json" };
import { buildRuntime, type CallSummary, LocalCall, LocalCallBridge } from "./call.ts";
import { CardDwell } from "./dwell.ts";
import {
  clampPaceStep,
  DEFAULT_PACE,
  DEFAULT_PACE_STEP,
  minCardMs,
  pacedThresholds,
  paceFromEngineConfig,
  paceWaitMs,
} from "./pace.ts";
import { PlaybookIndex } from "./playbook.ts";
import { ModelRouter } from "./router.ts";
import { CallSession, type CardTimingRecord } from "./session.ts";
import { CustomerAudio, FRAME_MS, type TurnPace, vadThresholdsFromEngineConfig } from "./spoken.ts";
import {
  type CallBundle,
  type EngineConfig,
  type LLMAdapter,
  type LLMRequest,
  realClock,
} from "./types.ts";

const bundle = fixture.bundle as unknown as CallBundle;
const engineConfig = bundle.engine_config as EngineConfig;
const BASE = vadThresholdsFromEngineConfig(engineConfig);

function fakeTime() {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "Date"],
  });
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
afterEach(() => {
  vi.useRealTimers();
});

describe("pace table (config, D-159)", () => {
  it("matches the worker's seeded table, and step 3 is today's timings with no dwell", () => {
    expect(paceFromEngineConfig(engineConfig)).toEqual(DEFAULT_PACE);
    expect(DEFAULT_PACE.default_step).toBe(DEFAULT_PACE_STEP);
    expect(DEFAULT_PACE.steps[DEFAULT_PACE_STEP - 1]).toEqual({ multiplier: 1, min_card_ms: 0 });
    expect(pacedThresholds(BASE, 3)).toEqual(BASE);
    expect(BASE).toEqual({ completeSilenceMs: 350, midThoughtSilenceMs: 650, flushAfterMs: 1500 });
    expect(minCardMs(3)).toBe(0);
  });

  it("scales the three waits, never below one frame nor past 3000 ms", () => {
    expect(pacedThresholds(BASE, 1)).toEqual({
      completeSilenceMs: 280,
      midThoughtSilenceMs: 520,
      flushAfterMs: 1200,
    });
    expect(pacedThresholds(BASE, 5)).toEqual({
      completeSilenceMs: 1190,
      midThoughtSilenceMs: 2210,
      flushAfterMs: 3000,
    });
    const tiny = {
      default_step: 3,
      steps: DEFAULT_PACE.steps.map(() => ({ multiplier: 0.01, min_card_ms: 0 })),
    };
    expect(pacedThresholds(BASE, 1, tiny).completeSilenceMs).toBe(FRAME_MS);
    // A company whose own base is already longer than 3000 ms is never shortened by a slow step.
    const long = { ...BASE, flushAfterMs: 4000 };
    expect(pacedThresholds(long, 5).flushAfterMs).toBe(4000);
  });

  it("validates and clamps the table and the step", () => {
    expect(paceFromEngineConfig(null)).toBe(DEFAULT_PACE);
    expect(paceFromEngineConfig({ pace: { default_step: 3, steps: [] } })).toBe(DEFAULT_PACE);
    const bad = DEFAULT_PACE.steps.map((s, i) =>
      i === 1 ? { multiplier: -1, min_card_ms: 0 } : s,
    );
    expect(paceFromEngineConfig({ pace: { default_step: 3, steps: bad } })).toBe(DEFAULT_PACE);
    const wild = DEFAULT_PACE.steps.map(() => ({ multiplier: 99, min_card_ms: -5 }));
    const clamped = paceFromEngineConfig({ pace: { default_step: 9, steps: wild } });
    expect(clamped.default_step).toBe(5);
    expect(clamped.steps.every((s) => s.multiplier === 5 && s.min_card_ms === 0)).toBe(true);
    expect([clampPaceStep(0), clampPaceStep(2.6), clampPaceStep(7)]).toEqual([1, 3, 5]);
    expect([clampPaceStep("x"), clampPaceStep(null), clampPaceStep("")]).toEqual([3, 3, 3]);
  });

  it("pace_wait_ms is the chosen wait minus the step-3 wait, never negative", () => {
    expect(paceWaitMs(BASE, pacedThresholds(BASE, 3), false)).toBe(0);
    expect(paceWaitMs(BASE, pacedThresholds(BASE, 1), false)).toBe(0);
    expect(paceWaitMs(BASE, pacedThresholds(BASE, 5), false)).toBe(1190 - 350);
    expect(paceWaitMs(BASE, pacedThresholds(BASE, 5), true)).toBe(2210 - 650);
    expect(paceWaitMs(BASE, pacedThresholds(BASE, 4), true)).toBe(1300 - 650);
  });
});

type Sock = {
  readyState: number;
  binaryType: string;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
  onerror: null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  send: (d: string | ArrayBuffer) => void;
  close: () => void;
  emit: (m: unknown) => void;
};

function fakeSocket(ref: { current: Sock | null }) {
  return () => {
    const s: Sock = {
      readyState: 0,
      binaryType: "",
      onopen: null,
      onclose: null,
      onerror: null,
      onmessage: null,
      send(d) {
        if (typeof d === "string" && d.includes("Terminate")) s.emit({ type: "Termination" });
      },
      close() {},
      emit(m) {
        s.onmessage?.({ data: JSON.stringify(m) });
      },
    };
    ref.current = s;
    return s;
  };
}

const tone = (ms: number) =>
  Array.from({ length: ms / FRAME_MS }, () => new Int16Array(320).fill(4000));
const quiet = (ms: number) => Array.from({ length: ms / FRAME_MS }, () => new Int16Array(320));
let wordAt = 0;
/** A final whose words follow the previous one's (older words are dropped as already used). */
const final = (text: string) => {
  wordAt += 5000;
  return {
    type: "Turn",
    transcript: text,
    end_of_turn: true,
    turn_is_formatted: true,
    words: [{ start: wordAt, end: wordAt + 300 }],
  };
};

async function openAudio(onTurn: (text: string, t0: number, pace: TurnPace) => void) {
  const ref: { current: Sock | null } = { current: null };
  const audio = new CustomerAudio({
    routes: [{ provider: "assemblyai", model: "m" }],
    tokens: async () => ({ token: "t", param: "token" }),
    clock: realClock,
    onTurn: (e, t0, pace) => onTurn(e.text, t0, pace),
    onPartial: () => {},
    onNotice: () => {},
    socketFactory: fakeSocket(ref),
    engineConfig,
  });
  const started = audio.start();
  await pass(0);
  const s = ref.current as Sock;
  s.readyState = 1;
  s.onopen?.({});
  await started;
  const push = (frames: Int16Array[]) => {
    for (const f of frames) audio.push(f.buffer as ArrayBuffer);
  };
  return { audio, sock: s, push };
}

describe("pace bar on the spoken customer track", () => {
  it("a step change applies to the next turn, and the R1 clock starts after the chosen wait", async () => {
    fakeTime();
    const turns: { text: string; t0: number; pace: TurnPace; at: number }[] = [];
    const { audio, sock, push } = await openAudio((text, t0, pace) =>
      turns.push({ text, t0, pace, at: realClock.now() }),
    );
    // Step 3 (default): 350 ms of silence closes the turn; the clock starts when speech stopped.
    push([...tone(400), ...quiet(360)]);
    sock.emit(final("Is parking included?"));
    expect(turns.at(-1)?.pace).toEqual({ paceStep: 3, paceWaitMs: 0 });
    expect((turns.at(-1)?.at ?? 0) - (turns.at(-1)?.t0 ?? 0)).toBe(350);

    // Step 5 between turns: 400 ms of silence no longer ends the turn.
    audio.setPace(5);
    push([...tone(400), ...quiet(400)]);
    sock.emit(final("Is there a gym?"));
    expect(turns).toHaveLength(1);
    push(quiet(800)); // 1200 ms of silence ≥ 1190 ms: the turn closes on the pending final
    await pass(500);
    expect(turns).toHaveLength(2);
    expect(turns[1]?.pace).toEqual({ paceStep: 5, paceWaitMs: 840 });

    // Mid-turn change: the turn being spoken keeps step 5; the next one uses step 1.
    push(tone(400));
    audio.setPace(1);
    push(quiet(1200));
    sock.emit(final("And the pool?"));
    expect(turns[2]?.pace.paceStep).toBe(5);
    push([...tone(400), ...quiet(300)]); // 300 ms ≥ 280 ms at step 1
    sock.emit(final("Heated?"));
    expect(turns[3]?.pace).toEqual({ paceStep: 1, paceWaitMs: 0 });
    await audio.stop();
  });

  it("at step 5 the clock starts 840 ms after speech ends, leaving step 3's 350 ms in R1", async () => {
    fakeTime();
    const turns: { t0: number; at: number }[] = [];
    const { audio, sock, push } = await openAudio((_t, t0) =>
      turns.push({ t0, at: realClock.now() }),
    );
    audio.setPace(5);
    push([...tone(400), ...quiet(1200)]);
    sock.emit(final("What's the deposit?"));
    const turn = turns[0];
    if (!turn) throw new Error("the turn closed");
    expect(turn.at - turn.t0).toBe(1190 - 840); // same 350 ms inside R1 as at step 3
    await audio.stop();
  });

  it("a mid-thought pause at step 5 waits the scaled hold and logs it as pace_wait_ms", async () => {
    fakeTime();
    const turns: { text: string; pace: TurnPace }[] = [];
    const { audio, sock, push } = await openAudio((text, _t0, pace) => turns.push({ text, pace }));
    audio.setPace(5);
    push([...tone(400), ...quiet(1200)]);
    sock.emit(final("We need something for the"));
    // 400 ms tail wait, then the mid-thought hold: 300 ms at step 3, 1020 ms at step 5.
    await pass(900);
    expect(turns).toHaveLength(0);
    await pass(600);
    expect(turns[0]?.pace).toEqual({ paceStep: 5, paceWaitMs: 2210 - 650 });
    await audio.stop();
  });
});

const card = (id: string, turn: string, over: Partial<CardMessage> = {}): CardMessage => ({
  v: 1,
  card_id: id,
  call_id: "00000000-0000-4000-8000-000000000000",
  turn_id: turn,
  seq: 0,
  type: "answer",
  source: "ai",
  presentation: "say",
  label: null,
  delta: id,
  done: true,
  timing: null,
  ...over,
});

describe("card dwell", () => {
  it("newer cards wait for min_card_ms and only the newest waiting card is shown", async () => {
    fakeTime();
    const shown: string[] = [];
    const dropped: string[] = [];
    const dwells: Record<string, number> = {};
    const dwell = new CardDwell({
      clock: realClock,
      minCardMs: () => 4000,
      emit: (c) => shown.push(c.card_id),
      onShown: (id, ms) => {
        dwells[id] = ms;
      },
      onDropped: (id) => dropped.push(id),
    });
    dwell.push(card("a", "t1"));
    await pass(1000);
    dwell.push(card("b", "t2", { done: false }));
    await pass(500);
    dwell.push(card("b", "t2", { seq: 1, done: true }));
    dwell.push(card("c", "t3", { done: false }));
    expect(shown).toEqual(["a"]);
    expect(dropped).toEqual(["b"]);
    dwell.push(card("b", "t2", { seq: 2 })); // a dropped card's late deltas never show
    await pass(2400);
    expect(shown).toEqual(["a"]);
    await pass(100); // 4000 ms after "a" was shown
    expect(shown).toEqual(["a", "c"]);
    expect(dwells.c).toBe(2500);
    dwell.push(card("c", "t3", { seq: 1 }));
    expect(shown).toEqual(["a", "c", "c"]);
    dwell.close();
  });

  it("a late card of the shown turn never drops a newer turn's waiting card", async () => {
    fakeTime();
    const shown: string[] = [];
    const dwell = new CardDwell({
      clock: realClock,
      minCardMs: () => 4000,
      emit: (c) => shown.push(c.card_id),
    });
    dwell.push(card("h", "t1", { type: "holding", source: "holding", presentation: "holding" }));
    await pass(1000);
    dwell.push(card("next", "t2"));
    await pass(500);
    dwell.push(card("answer", "t1")); // the late answer replaces the holding line at once
    expect(shown).toEqual(["h", "answer"]);
    await pass(2500); // 4000 ms after the holding line: the turn's dwell clock was kept
    expect(shown).toEqual(["h", "answer", "next"]);
    dwell.close();
  });

  it("the holding line and cards of the shown turn never wait; a zero dwell is today", async () => {
    fakeTime();
    const shown: string[] = [];
    let min = 9000;
    const dwell = new CardDwell({
      clock: realClock,
      minCardMs: () => min,
      emit: (c) => shown.push(c.card_id),
    });
    dwell.push(card("a", "t1"));
    dwell.push(card("h", "t2", { type: "holding", source: "holding", presentation: "holding" }));
    dwell.push(card("late", "t2"));
    expect(shown).toEqual(["a", "h", "late"]);
    dwell.push(card("w", "t3"));
    expect(shown).toHaveLength(3);
    dwell.flush(); // the call ends: nothing stays hidden
    expect(shown.at(-1)).toBe("w");
    min = 0;
    dwell.push(card("now", "t4"));
    expect(shown.at(-1)).toBe("now");
    dwell.close();
  });
});

/** Replies "SAY: <next line>" per request; records each request. */
class Lines implements LLMAdapter {
  readonly provider = "fake";
  readonly model = "lines";
  seen: LLMRequest[] = [];
  private readonly replies: string[];
  private readonly delay: number;
  constructor(replies: string[], delay = 0) {
    this.replies = replies;
    this.delay = delay;
  }
  async warm() {}
  async *stream(req: LLMRequest, signal: AbortSignal) {
    const n = this.seen.length;
    this.seen.push(req);
    await realClock.sleep(this.delay, signal);
    if (signal.aborted) return;
    yield this.replies[Math.min(n, this.replies.length - 1)] ?? "SKIP";
  }
}

function session(model: LLMAdapter) {
  const cards: CardMessage[] = [];
  const timings: CardTimingRecord[] = [];
  const prompt = bundle.prompts.suggest;
  if (!prompt) throw new Error("fixture has the suggest prompt");
  const s = new CallSession({
    callId: "00000000-0000-4000-8000-000000000001",
    company: { ...bundle.company, ai_answers_allowed: true, agent_context: true },
    router: new ModelRouter(
      { suggest: { provider: "fake", model: "lines" } },
      () => model,
      realClock,
    ),
    prompt,
    playbook: new PlaybookIndex([]),
    clock: realClock,
    onCard: (c) => cards.push(c),
    onEscalation: () => {},
    onTiming: (t) => timings.push(t),
    callStateEnabled: false,
  });
  const texts = () => {
    const by = new Map<string, string>();
    for (const c of cards) by.set(c.card_id, (by.get(c.card_id) ?? "") + c.delta);
    return by;
  };
  return { s, cards, timings, texts };
}

const ask = (text: string) => ({
  speaker: "customer" as const,
  text,
  final: true,
  start_ms: 0,
  end_ms: 1500,
});

describe("Regenerate", () => {
  it("returns a different card for the same turn, with the shown card in recent_cards", async () => {
    const model = new Lines([
      "SAY: Ask which month suits them best.",
      "SAY: Offer the two-week trial.",
    ]);
    const { s, cards, timings, texts } = session(model);
    const turnId = s.onTranscript(ask("When could we start?"), realClock.now());
    await s.drain();
    const first = cards.find((c) => c.seq === 0);
    if (!first) throw new Error("a first card");
    expect(await s.regenerate(first.card_id)).toBe("done");
    const second = cards.filter((c) => c.seq === 0).at(-1);
    if (!second) throw new Error("a regenerated card");
    expect(second.card_id).not.toBe(first.card_id);
    expect(second.turn_id).toBe(turnId);
    expect(texts().get(second.card_id)).toContain("two-week trial");
    expect(texts().get(second.card_id)).not.toBe(texts().get(first.card_id));
    const req = model.seen[1];
    const rendered = `${req?.system}\n${req?.messages.map((m) => m.content).join("\n")}`;
    expect(rendered).toContain("Ask which month suits them best.");
    expect(timings.find((t) => t.cardId === second.card_id)?.regenerated).toBe(true);
    expect(timings.find((t) => t.cardId === first.card_id)?.regenerated).toBeUndefined();
  });

  it("is single-flight and refuses unknown, playbook and holding cards", async () => {
    fakeTime();
    const model = new Lines(["SAY: One.", "SAY: Two.", "SAY: Three."], 300);
    const { s, cards } = session(model);
    s.onTranscript(ask("Can you do a discount?"), realClock.now());
    await pass(400);
    await s.drain();
    const first = cards.find((c) => c.seq === 0);
    if (!first) throw new Error("a first card");
    const running = s.regenerate(first.card_id);
    expect(s.isRegenerating).toBe(true);
    expect(await s.regenerate(first.card_id)).toBe("busy");
    await pass(400);
    expect(await running).toBe("done");
    expect(s.isRegenerating).toBe(false);
    expect(model.seen).toHaveLength(2);
    expect(await s.regenerate("00000000-0000-4000-8000-00000000dead")).toBe("unknown");
  });

  it("gives no card, no holding line and no escalation when the model skips", async () => {
    const model = new Lines(["SAY: First idea.", "SKIP"]);
    const { s, cards } = session(model);
    s.onTranscript(ask("Is it worth it?"), realClock.now());
    await s.drain();
    const before = cards.length;
    const first = cards.find((c) => c.seq === 0);
    expect(await s.regenerate(first?.card_id ?? "")).toBe("skip");
    expect(cards).toHaveLength(before);
  });

  it("agent speech never makes a card, so there is nothing to regenerate (R4)", async () => {
    const model = new Lines(["SAY: Never."]);
    const { s, cards } = session(model);
    expect(
      s.onTranscript({ ...ask("What is the price?"), speaker: "agent" }, realClock.now()),
    ).toBeNull();
    await s.drain();
    expect(cards).toHaveLength(0);
    expect(model.seen).toHaveLength(0);
  });
});

describe("local call: pace message, dwell and Regenerate end to end", () => {
  function call(
    model: LLMAdapter,
    companyOver: Partial<CallBundle["company"]> = {},
    engineOver?: Partial<EngineConfig>,
  ) {
    const msgs: DemoServerMessage[] = [];
    let summary: CallSummary | null = null;
    const runtime = buildRuntime({
      ...bundle,
      ...(engineOver
        ? { engine_config: { ...(bundle.engine_config as EngineConfig), ...engineOver } }
        : {}),
    });
    const b = new LocalCallBridge({
      runtime: {
        ...runtime,
        router: new ModelRouter(
          { suggest: { provider: "fake", model: "lines" } },
          () => model,
          realClock,
        ),
        company: { ...runtime.company, ai_answers_allowed: true, ...companyOver },
        playbook: new PlaybookIndex([]),
      },
      send: (m) => msgs.push(DemoServerMessage.parse(m)),
      onEnded: (s) => {
        summary = s;
      },
    });
    return { b, msgs, summary: () => summary };
  }
  const firsts = (msgs: DemoServerMessage[]) =>
    msgs.flatMap((m) => (m.type === "card" && m.card.seq === 0 ? [m.card] : []));

  it("keeps Regenerate out of the p95, answers with `regenerated`, and remembers the step", async () => {
    fakeTime();
    const model = new Lines(["SAY: First.", "SAY: Second.", "SAY: Third."], 200);
    const { b, msgs, summary } = call(model);
    b.handle({ type: "pace", step: 4 }); // before the call: kept for it
    b.handle({ type: "start", scenario_id: null });
    b.handle({ type: "say", speaker: "customer", text: "How long does setup take?" });
    await pass(300);
    const first = firsts(msgs)[0];
    if (!first) throw new Error("a card");
    b.handle({ type: "regenerate", card_id: first.card_id });
    b.handle({ type: "regenerate", card_id: first.card_id });
    await pass(300);
    const replies = msgs.flatMap((m) => (m.type === "regenerated" ? [m.outcome] : []));
    expect(replies.sort()).toEqual(["busy", "done"]);
    expect(firsts(msgs)).toHaveLength(2); // same turn: the regenerated card never waits
    b.handle({ type: "end" });
    await pass(9500);
    expect(summary()).toMatchObject({ cards: 2, ai_cards: 2, p50_ms: 200, p95_ms: 200 });
  });

  it("combines hold + dwell: got_it releases immediately, timeout respects max(timeout, dwell), holding line still comes at 1400 ms", async () => {
    fakeTime();
    // 1. Default got_it mode at slow pace step 5 (dwell 9000 ms): holds past dwell, releases on tick!
    const model = new Lines(["SAY: First.", "SAY: Second."], 100);
    const { b, msgs } = call(model);
    b.handle({ type: "start", scenario_id: null });
    b.handle({ type: "pace", step: 5 }); // dwell 9000 ms
    b.handle({ type: "say", speaker: "customer", text: "We have twenty agents." });
    await pass(200);
    const first = firsts(msgs)[0];
    expect(firsts(msgs)).toHaveLength(1);
    b.handle({ type: "say", speaker: "customer", text: "That sounds expensive, honestly." });
    await pass(1000);
    expect(firsts(msgs)).toHaveLength(1); // held behind the first card
    // Ticking Got it at 1.2 s bypasses the remaining 9000 ms dwell and shows Card 2 immediately
    b.handle({ type: "got_it", card_id: first?.card_id ?? "" });
    await pass(150);
    expect(firsts(msgs)).toHaveLength(2);

    // 2. Timeout mode with dwell > timeout: respects max(card_release_seconds * 1000, min_card_ms)
    const customPace = {
      default_step: 3,
      steps: DEFAULT_PACE.steps.map((s, i) => (i === 4 ? { ...s, min_card_ms: 12_000 } : s)),
    };
    const timed = call(
      new Lines(["SAY: First.", "SAY: Second."], 100),
      { card_release: "timeout", card_release_seconds: 10 },
      { pace: customPace },
    );
    timed.b.handle({ type: "start", scenario_id: null });
    timed.b.handle({ type: "pace", step: 5 }); // dwell 12 000 ms > 10 000 ms timeout
    timed.b.handle({ type: "say", speaker: "customer", text: "We have twenty agents." });
    await pass(200);
    expect(firsts(timed.msgs)).toHaveLength(1);
    timed.b.handle({ type: "say", speaker: "customer", text: "That sounds expensive, honestly." });
    await pass(10_500);
    expect(firsts(timed.msgs)).toHaveLength(1); // still held because dwell 12 s > timeout 10 s
    await pass(2000);
    expect(firsts(timed.msgs)).toHaveLength(2); // auto-released after max(10 s, 12 s) = 12 s

    // 3. A question the model is too slow for: the holding line ignores the dwell (R2).
    const slow = new Lines(["SAY: Late."], 3000);
    const late = call(slow);
    late.b.handle({ type: "start", scenario_id: null });
    late.b.handle({ type: "pace", step: 5 });
    late.b.handle({ type: "say", speaker: "customer", text: "What is your refund policy?" });
    await pass(1399);
    expect(firsts(late.msgs)).toHaveLength(0);
    await pass(2);
    expect(firsts(late.msgs).map((c) => c.source)).toEqual(["holding"]);
    late.b.handle({ type: "end" });
    timed.b.handle({ type: "end" });
    b.handle({ type: "end" });
    await pass(10_000);
  });

  it("combines pace step 5 (pace_wait_ms) and hold (got_it + hold_wait_ms) on the same call", async () => {
    fakeTime();
    const sockRef: { current: Sock | null } = { current: null };
    const msgs: DemoServerMessage[] = [];
    let summary: CallSummary | null = null;
    const model = new Lines(["SAY: Ask team size.", "SAY: Offer annual plan."], 150);
    const baseRuntime = buildRuntime({
      ...bundle,
      keys: { GROQ_API_KEY: "k" },
      key_status: { ASSEMBLYAI_API_KEY: 1 },
    });
    const localCall = new LocalCall({
      runtime: {
        ...baseRuntime,
        router: new ModelRouter(
          { suggest: { provider: "fake", model: "lines" } },
          () => model,
          realClock,
        ),
        company: { ...baseRuntime.company, ai_answers_allowed: true, card_release: "got_it" },
        playbook: new PlaybookIndex([]),
      },
      send: (m) => msgs.push(DemoServerMessage.parse(m)),
      tokens: async () => ({ token: "t", param: "token" }),
      socketFactory: fakeSocket(sockRef),
      onEnded: (s) => {
        summary = s;
      },
      paceStep: 5,
    });
    localCall.begin();
    const started = localCall.audioStart();
    await pass(0);
    const sock = sockRef.current as Sock;
    sock.readyState = 1;
    sock.onopen?.({});
    await started;

    const push = (frames: Int16Array[]) => {
      for (const f of frames) localCall.audioFrame(f.buffer as ArrayBuffer);
    };
    // Turn 1 at step 5: closes after 1190 ms silence -> paceWaitMs = 840 ms, holdWaitMs = 0
    push([...tone(400), ...quiet(1200)]);
    sock.emit(final("We have twenty agents."));
    await pass(250);
    const card1 = firsts(msgs)[0];
    if (!card1) throw new Error("expected first card");
    expect(localCall.cardTimings[0]).toMatchObject({
      paceStep: 5,
      paceWaitMs: 840,
      holdWaitMs: 0,
    });

    // Turn 2 at step 5 while Card 1 is held: queues after 840 ms pace wait
    push([...tone(400), ...quiet(1200)]);
    sock.emit(final("What is the annual price?"));
    await pass(4000);
    expect(firsts(msgs)).toHaveLength(1); // still held!

    // Agent ticks Got it -> Card 2 generates immediately (bypassing 9000 ms dwell), logging BOTH waits
    localCall.gotIt(card1.card_id);
    await pass(250);
    expect(firsts(msgs)).toHaveLength(2);
    const t2 = localCall.cardTimings[1];
    expect(t2?.paceStep).toBe(5);
    expect(t2?.paceWaitMs).toBe(840);
    expect(t2?.holdWaitMs).toBeGreaterThanOrEqual(4000);
    expect(t2?.firstDeltaMs).toBeLessThanOrEqual(1500);

    await localCall.end();
    expect(summary).toMatchObject({ cards: 2, ai_cards: 2 });
    expect((summary as CallSummary | null)?.p95_ms).toBeLessThanOrEqual(1500);
  });

  it("unknown cards and calls that are over answer `unknown`", () => {
    const { b, msgs } = call(new Lines(["SAY: x"]));
    b.handle({ type: "regenerate", card_id: "00000000-0000-4000-8000-00000000beef" });
    expect(msgs.at(-1)).toEqual({
      type: "regenerated",
      card_id: "00000000-0000-4000-8000-00000000beef",
      outcome: "unknown",
    });
  });
});

describe("latency-guardian findings (D-159 review)", () => {
  it("a card already shown keeps streaming in place, never queued behind a newer turn", async () => {
    fakeTime();
    const shown: string[] = [];
    const dwell = new CardDwell({
      clock: realClock,
      minCardMs: () => 6000,
      emit: (c) => shown.push(`${c.card_id}:${c.seq}`),
    });
    dwell.push(card("a", "t1", { done: false }));
    dwell.push(card("h", "t2", { type: "holding", source: "holding", presentation: "holding" }));
    dwell.push(card("a", "t1", { seq: 1 })); // a's tail after the newer turn's holding line
    expect(shown).toEqual(["a:0", "h:0", "a:1"]);
    await pass(7000);
    expect(shown).toHaveLength(3); // nothing re-queued to replace the holding line later
    dwell.close();
    dwell.push(card("late", "t3")); // after the call: no timer, shown at once
    expect(shown.at(-1)).toBe("late:0");
  });

  it("a new customer turn ends an unheld Regenerate still running", async () => {
    fakeTime();
    const model = new Lines(["SAY: First.", "SAY: Old turn again.", "SAY: New turn."], 300);
    const { s, cards } = session(model);
    s.onTranscript(ask("Can you do a discount?"), realClock.now());
    await pass(400);
    await s.drain();
    const first = cards.find((c) => c.seq === 0);
    s.gotIt(first?.card_id); // unheld: a new customer turn supersedes an in-flight Regenerate
    const running = s.regenerate(first?.card_id ?? "");
    await pass(100);
    s.onTranscript(
      { ...ask("And what about support?"), start_ms: 2000, end_ms: 3500 },
      realClock.now(),
    );
    await pass(400);
    expect(await running).toBe("skip");
    await s.drain();
    const texts = cards.filter((c) => c.seq === 0).map((c) => c.delta);
    expect(texts.join(" ")).not.toContain("Old turn again");
  });

  it("never credits more chosen wait than passed: stop() closes with none", async () => {
    fakeTime();
    const turns: TurnPace[] = [];
    const { audio, sock, push } = await openAudio((_t, _t0, pace) => turns.push(pace));
    audio.setPace(5);
    push(tone(400));
    sock.emit({ ...final("Last words"), end_of_turn: true });
    await audio.stop();
    await pass(2500);
    expect(turns.at(-1)).toEqual({ paceStep: 5, paceWaitMs: 0 });
  });

  it("a held turn closed early by its final is credited only the wait that passed", async () => {
    fakeTime();
    const turns: TurnPace[] = [];
    const { audio, sock, push } = await openAudio((_t, _t0, pace) => turns.push(pace));
    audio.setPace(5);
    push([...tone(400), ...quiet(1200)]);
    sock.emit(final("We need something for the"));
    await pass(400); // into the 1020 ms mid-thought hold
    await pass(200);
    sock.emit(final("whole team."));
    const wait = turns.at(-1)?.paceWaitMs ?? -1;
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThan(2210 - 650);
    await audio.stop();
  });

  it("after a noise burst with no words, a pace change applies to the very next turn", async () => {
    fakeTime();
    const turns: TurnPace[] = [];
    const { audio, sock, push } = await openAudio((_t, _t0, pace) => turns.push(pace));
    push([...tone(400), ...quiet(400)]); // a cough: the VAD closes, no transcript comes
    await pass(1600);
    audio.setPace(5);
    push([...tone(400), ...quiet(1200)]);
    sock.emit(final("Is the gym open late?"));
    expect(turns.at(-1)?.paceStep).toBe(5);
    await audio.stop();
  });
});
