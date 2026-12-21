import { DemoServerMessage } from "@sotto/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import fixture from "./__tests__/bundle.json" with { type: "json" };
import { checkKeyHost, DemoModel, makeLLM, OpenAIChat, sseData } from "./adapters/llm.ts";
import { openStt, type SocketLike } from "./adapters/stt.ts";
import { buildRuntime, type CallSummary, KEEP_WARM_EVERY_MS, LocalCallBridge } from "./call.ts";
import { matchText, PlaybookIndex } from "./playbook.ts";
import { resolveCompanyAddendum } from "./prompts.ts";
import { AllProvidersFailed, ModelRouter, type RouteResult } from "./router.ts";
import { CallSession } from "./session.ts";
import { CustomerAudio, EndOfTurnVAD, midThought } from "./spoken.ts";
import {
  classify,
  enforceWordLimit,
  renderPrompt,
  stripBannedOpener,
  VerdictParser,
} from "./turns.ts";
import type { CallBundle, LLMAdapter, LLMRequest, TranscriptEvent } from "./types.ts";
import { realClock } from "./types.ts";

const bundle = fixture.bundle as unknown as CallBundle;

/** Fake timers for one test: its waits are instant and exact, so the suite is fast and never
 * flakes on a busy machine (T-043). One spoken-turn test keeps real timers end to end. */
function fakeTime() {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "Date"],
  });
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
afterEach(() => {
  vi.useRealTimers();
});
const REQ: LLMRequest = {
  system: "",
  messages: [{ role: "user", content: "hi" }],
  max_tokens: 50,
  temperature: 0,
  settings: {},
};

describe("playbook", () => {
  const entry = (id: string, question: string, short_answer: string, tags: string[]) => ({
    id,
    kind: "faq",
    question,
    short_answer,
    details: "",
    follow_up: "",
    tags,
  });
  // Six alike entries: a question naming all six keywords scores well below 0.72 against each —
  // so no playbook card — and on equal scores the first three are the three nearest.
  const SIX = [
    entry("deposit", "Deposit terms?", "Ten percent on booking.", ["deposit"]),
    entry("cards", "Card terms?", "Visa, Mastercard and Amex.", ["card"]),
    entry("due", "Instalment terms?", "On the first of each month.", ["instalment"]),
    entry("gym", "Gym terms?", "Rooftop access included.", ["gym"]),
    entry("pool", "Pool terms?", "Heated year round.", ["pool"]),
    entry("parking", "Parking terms?", "One covered space.", ["parking"]),
  ];
  const ASK = "Deposit by card, instalments, and do the gym, pool and parking cost extra?";

  it("gives the model the three nearest entries when no entry is a confident match", async () => {
    const index = new PlaybookIndex(SIX);
    expect(index.lookup(ASK)).toBeNull();
    const seen: LLMRequest[] = [];
    const capture: LLMAdapter = {
      provider: "fake",
      model: "capture",
      warm: async () => {},
      async *stream(req) {
        seen.push(req);
        yield "ANSWER: Visa works for the deposit.";
      },
    };
    const prompt = bundle.prompts.suggest;
    if (!prompt) throw new Error("fixture has the suggest prompt");
    const session = new CallSession({
      callId: "c",
      company: { ...bundle.company, ai_answers_allowed: true },
      router: new ModelRouter(
        { suggest: { provider: "fake", model: "capture" } },
        () => capture,
        realClock,
      ),
      prompt,
      playbook: index,
      clock: realClock,
      onCard: () => {},
      onEscalation: () => {},
      onTiming: () => {},
    });
    session.onTranscript(
      { speaker: "customer", text: ASK, final: true, start_ms: 0, end_ms: 2000 },
      realClock.now(),
    );
    await session.drain();
    expect(seen).toHaveLength(1);
    const text = `${seen[0]?.system}\n${seen[0]?.messages.map((m) => m.content).join("\n")}`;
    for (const e of SIX.slice(0, 3)) {
      expect(text).toContain(e.question);
      expect(text).toContain(e.short_answer);
    }
    expect(text).not.toContain("Gym terms?");
  });

  it("caps the entries given to the model at about 600 characters", () => {
    const long = "word ".repeat(300).trim();
    const index = new PlaybookIndex(SIX.map((e) => ({ ...e, details: long })));
    const text = matchText(index.ranked(ASK, 3));
    expect(text.length).toBeLessThanOrEqual(600);
    expect(text).toContain("Deposit terms?");
  });

  it("picks the same entry as the Python worker for every demo line", () => {
    const index = new PlaybookIndex(bundle.playbook);
    for (const [text, id] of Object.entries(fixture.lookups)) {
      expect(index.lookup(text)?.entry.id ?? null, text).toBe(id);
    }
  });
});

describe("turns", () => {
  const ev = (speaker: "customer" | "agent", text: string): TranscriptEvent => ({
    speaker,
    text,
    final: true,
    start_ms: 0,
    end_ms: 1,
  });
  it("classifies every customer sentence, never the agent's (R4; owner, 21 Oct)", () => {
    expect(classify(ev("customer", "What's the payment plan?"))).toBe("question");
    expect(classify(ev("customer", "That's too expensive"))).toBe("objection");
    expect(classify(ev("customer", "Yes, I saw your ad."))).toBe("statement");
    expect(classify(ev("customer", "Sounds good, how do I sign up?"))).toBe("signal");
    expect(classify(ev("customer", "I'm not interested, thanks"))).toBe("objection");
    expect(classify(ev("customer", "متى نبدأ؟"))).toBe("signal");
    expect(classify(ev("agent", "What's the payment plan?"))).toBeNull();
    expect(classify(ev("customer", "كم السعر؟"))).toBe("question");
  });
  it("skips fillers and two-word acknowledgements", () => {
    for (const filler of ["Okay.", "Yes", "Uh huh", "Mm-hmm, right", "I see.", "تمام", "طيب"])
      expect(classify(ev("customer", filler))).toBeNull();
  });
  it("reads the verdict before showing anything", () => {
    const p = new VerdictParser();
    expect(p.feed("ANS")).toBe("");
    expect(p.feed("WER: Sure")).toBe("Sure");
    expect(p.feed(" thing")).toBe(" thing");
    const n = new VerdictParser();
    expect(n.feed("NO_SAFE")).toBe("");
    expect(n.feed("_ANSWER")).toBe("");
    expect(n.verdict).toBe("no_answer");
    const raw = new VerdictParser();
    expect(raw.feed("Happy to help with that")).toBe("");
    expect(raw.verdict).toBe("skip");
    const say = new VerdictParser();
    const sayOut =
      say.feed("SAY: I hear you, book the Thursday slot.\nWHY: Anchors next step.") + say.finish();
    expect(say.kind).toBe("say");
    expect(sayOut).toBe("Book the Thursday slot.\nWHY: Anchors next step.");

    const tip = new VerdictParser({ banned: ["Great question"] });
    expect(tip.feed("TIP: Great question! ")).toBe("");
    expect(tip.feed("ask what timeline works.\n")).toContain("Ask what timeline works.");
    expect(tip.finish()).toBe("");
    expect(tip.kind).toBe("tip");

    const emptyWhy = new VerdictParser();
    expect(emptyWhy.feed("say: I hear you.\nWHY: Empty main.") + emptyWhy.finish()).toBe("");
    expect(emptyWhy.verdict).toBe("skip");

    const longWords = Array.from({ length: 24 }, (_, i) => `word${i}`).join(" ");
    const over = new VerdictParser();
    const cutOut =
      over.feed(
        `SAY: ${longWords}\nWHY: ${Array.from({ length: 16 }, (_, i) => `why${i}`).join(" ")}`,
      ) + over.finish();
    expect(over.cuts).toBe(2);
    expect(cutOut.split("\n")[0]?.split(" ").length).toBeLessThanOrEqual(18);
    expect(stripBannedOpener("Great question, book tomorrow.")).toEqual({
      cleaned: "Book tomorrow.",
      stripped: true,
    });
    expect(
      enforceWordLimit(
        "First sentence fits cleanly. Second sentence definitely exceeds the eighteen word limit by adding many extra words here right now.",
        18,
      ),
    ).toEqual({ text: "First sentence fits cleanly.", cut: true });
  });
  it("renders prompts and refuses missing variables", () => {
    expect(renderPrompt("Hi {{ a.b }}", { "a.b": "x" })).toBe("Hi x");
    expect(() => renderPrompt("{{missing}}", {})).toThrow(/missing/);
  });
});

class Scripted implements LLMAdapter {
  readonly model = "m";
  calls = 0;
  seen: LLMRequest[] = [];
  readonly provider: string;
  private readonly opts: { delay?: number; text?: string; fail?: boolean };
  constructor(provider: string, opts: { delay?: number; text?: string; fail?: boolean }) {
    this.provider = provider;
    this.opts = opts;
  }
  async warm() {}
  async *stream(req: LLMRequest, signal: AbortSignal) {
    this.calls += 1;
    this.seen.push(req);
    await realClock.sleep(this.opts.delay ?? 0, signal);
    if (signal.aborted) return;
    if (this.opts.fail) throw new Error(`${this.provider} down`);
    yield this.opts.text ?? "ok";
  }
}

async function collect(router: ModelRouter, result: RouteResult): Promise<string> {
  let out = "";
  for await (const t of router.stream("suggest", REQ, { t0: realClock.now(), result })) out += t;
  return out;
}

describe("a card for every customer sentence (owner, 21 Oct)", () => {
  function run(reply: string, ai = true) {
    const cards: { type: string; source: string; done: boolean }[] = [];
    const escalations: unknown[] = [];
    const model: LLMAdapter = {
      provider: "fake",
      model: "scripted",
      warm: async () => {},
      async *stream() {
        yield reply;
      },
    };
    const prompt = bundle.prompts.suggest;
    if (!prompt) throw new Error("fixture has the suggest prompt");
    const session = new CallSession({
      callId: "c",
      company: { ...bundle.company, ai_answers_allowed: ai },
      router: new ModelRouter(
        { suggest: { provider: "fake", model: "scripted" } },
        () => model,
        realClock,
      ),
      prompt,
      playbook: new PlaybookIndex([]),
      clock: realClock,
      onCard: (c) => cards.push(c as (typeof cards)[number]),
      onEscalation: (e) => escalations.push(e),
      onTiming: () => {},
    });
    const say = async (text: string) => {
      session.onTranscript(
        { speaker: "customer", text, final: true, start_ms: 0, end_ms: 1 },
        realClock.now(),
      );
      await session.drain();
    };
    return { cards, escalations, say };
  }
  it("suggests what to say next after a plain statement, in the 'ask next' colour", async () => {
    const r = run("ANSWER: Ask what made the ad stand out to them.");
    await r.say("We saw your ad last week on Instagram.");
    expect(r.cards.filter((c) => c.done).map((c) => [c.type, c.source])).toEqual([
      ["question", "ai"],
    ]);
  });
  it("gives a buying signal its own card", async () => {
    const r = run("ANSWER: Great — shall I send the agreement now?");
    await r.say("Sounds good, how do I sign up?");
    expect(r.cards.filter((c) => c.done).map((c) => c.type)).toEqual(["signal"]);
  });
  it("never holds or escalates a statement the model passes on", async () => {
    const r = run("NO_SAFE_ANSWER");
    await r.say("My brother bought one from you last year.");
    expect(r.cards).toEqual([]);
    expect(r.escalations).toEqual([]);
  });
  it("still holds and escalates an unanswered question (R2)", async () => {
    const r = run("NO_SAFE_ANSWER");
    await r.say("Do you allow pets?");
    expect(r.cards.filter((c) => c.done).map((c) => c.type)).toEqual(["holding"]);
    expect(r.escalations).toHaveLength(1);
  });
  it("emits 0 cards, 0 holding, and 0 escalations on SKIP or malformed model output", async () => {
    for (const out of ["SKIP", "Sure, here are the details without a verdict."]) {
      const r = run(out);
      await r.say("Do you allow pets?");
      expect(r.cards).toEqual([]);
      expect(r.escalations).toEqual([]);
    }
  });
});

describe("cross-engine parity with the Python worker (RED-01)", () => {
  const turnOf = (req: LLMRequest | undefined) => {
    const text = req?.messages.map((m) => m.content).join("\n") ?? "";
    return /<customer_turn>\n([\s\S]*?)\n<\/customer_turn>/.exec(text)?.[1]?.trim() ?? "";
  };
  for (const c of fixture.parity) {
    it(c.name, async () => {
      const seen: LLMRequest[] = [];
      const model: LLMAdapter = {
        provider: "fake",
        model: "scripted",
        warm: async () => {},
        async *stream(req) {
          seen.push(req);
          yield c.reply;
        },
      };
      const prompt = bundle.prompts.suggest;
      if (!prompt) throw new Error("fixture has the suggest prompt");
      const order: string[] = [];
      const meta = new Map<string, { type: string; source: string; text: string }>();
      const session = new CallSession({
        callId: "c",
        company: { ...bundle.company, ai_answers_allowed: true, agent_context: true },
        router: new ModelRouter(
          { suggest: { provider: "fake", model: "scripted" } },
          () => model,
          realClock,
        ),
        prompt,
        playbook: new PlaybookIndex([]),
        clock: realClock,
        onCard: (card) => {
          const k = card as unknown as {
            card_id: string;
            type: string;
            source: string;
            delta: string;
          };
          const cur = meta.get(k.card_id);
          if (cur) cur.text += k.delta;
          else {
            order.push(k.card_id);
            meta.set(k.card_id, { type: k.type, source: k.source, text: k.delta });
          }
        },
        onEscalation: () => {},
        onTiming: () => {},
      });
      for (const [speaker, text, start_ms, end_ms] of c.events as [
        "customer" | "agent",
        string,
        number,
        number,
      ][]) {
        session.onTranscript({ speaker, text, final: true, start_ms, end_ms }, end_ms);
        await session.drain();
        session.gotIt();
      }
      expect(seen.map(turnOf)).toEqual(c.turns);
      expect(seen.map(turnOf)).toEqual(c.expect_turns);
      expect(
        order.map((id) => [meta.get(id)?.type, meta.get(id)?.source, meta.get(id)?.text]),
      ).toEqual(c.cards);
    });
  }
});

describe("router (R2 backup race)", () => {
  const stages = {
    suggest: { provider: "p", model: "m", first_token_ms: 60 },
    suggest_backup: { provider: "b", model: "m", first_token_ms: 60 },
  };
  const router = (p: Scripted, b: Scripted) =>
    new ModelRouter(stages, (route) => (route.provider === "p" ? p : b), realClock);

  it("uses the primary when it is fast", async () => {
    const result: RouteResult = {};
    expect(
      await collect(
        router(new Scripted("p", { text: "P" }), new Scripted("b", { text: "B" })),
        result,
      ),
    ).toBe("P");
    expect(result.winner).toBe("primary");
  });
  it("races the backup after the first-token deadline", async () => {
    fakeTime();
    const result: RouteResult = {};
    const p = collect(
      router(new Scripted("p", { delay: 400, text: "P" }), new Scripted("b", { text: "B" })),
      result,
    );
    await pass(100);
    const out = await p;
    expect(out).toBe("B");
    expect(result.fallbackReason).toBe("timeout");
  });
  it("falls back on an error and fails when both fail", async () => {
    const result: RouteResult = {};
    expect(
      await collect(
        router(new Scripted("p", { fail: true }), new Scripted("b", { text: "B" })),
        result,
      ),
    ).toBe("B");
    expect(result.fallbackReason).toBe("error");
    await expect(
      collect(router(new Scripted("p", { fail: true }), new Scripted("b", { fail: true })), {}),
    ).rejects.toBeInstanceOf(AllProvidersFailed);
  });
  it("gives each model its own settings, not the primary's (T-019)", async () => {
    fakeTime();
    const p = new Scripted("p", { delay: 400, text: "P" });
    const b = new Scripted("b", { text: "B" });
    const r = new ModelRouter(
      {
        suggest: {
          provider: "p",
          model: "m",
          first_token_ms: 60,
          settings: { max_tokens: 300, temperature: 0.2, reasoning_effort: "low" },
        },
        suggest_backup: {
          provider: "b",
          model: "m",
          first_token_ms: 60,
          settings: { max_tokens: 120, temperature: 0.1, reasoning_effort: "none" },
        },
      },
      (route) => (route.provider === "p" ? p : b),
      realClock,
    );
    const collectP = collect(r, {});
    await pass(100);
    expect(await collectP).toBe("B");
    expect(p.seen[0]).toMatchObject({ max_tokens: 300, settings: { reasoning_effort: "low" } });
    expect(b.seen[0]).toMatchObject({
      max_tokens: 120,
      temperature: 0.1,
      settings: { reasoning_effort: "none" },
    });
  });
  it("opens the circuit after three primary failures", async () => {
    const p = new Scripted("p", { fail: true });
    const r = router(p, new Scripted("b", { text: "B" }));
    for (let i = 0; i < 3; i++) await collect(r, {});
    const result: RouteResult = {};
    await collect(r, result);
    expect(result.fallbackReason).toBe("circuit_open");
    expect(p.calls).toBe(3);
  });
});

function sseResponse(events: string[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const e of events) c.enqueue(new TextEncoder().encode(e));
      c.close();
    },
  });
  return new Response(body, { status: 200 });
}

describe("model adapters", () => {
  it("streams OpenAI-compatible SSE and sends the key only to its host", async () => {
    let seen: { url: string; auth: string | null; body: Record<string, unknown> } | null = null;
    const fetchFn = (async (url: string, init: RequestInit) => {
      const headers = init.headers as Record<string, string>;
      seen = { url, auth: headers.authorization ?? null, body: JSON.parse(String(init.body)) };
      return sseResponse([
        'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"lo"}}]}\n\ndata: [DONE]\n\n',
      ]);
    }) as unknown as typeof fetch;
    const llm = makeLLM(
      {
        provider: "openai_compatible",
        model: "x",
        base_url: "https://api.groq.com/openai/v1",
        api_key_env: "GROQ_API_KEY",
        settings: { reasoning_effort: "low" },
      },
      { GROQ_API_KEY: "test-key" },
      realClock,
      fetchFn,
    );
    let out = "";
    for await (const t of llm.stream(
      { ...REQ, settings: { reasoning_effort: "low" } },
      new AbortController().signal,
    ))
      out += t;
    expect(out).toBe("Hello");
    expect(seen).toMatchObject({
      url: "https://api.groq.com/openai/v1/chat/completions",
      auth: "Bearer test-key",
    });
    expect(() => checkKeyHost("GROQ_API_KEY", "https://evil.example.com/v1")).toThrow();
    expect(() => checkKeyHost("GROQ_API_KEY", "http://api.groq.com/v1")).toThrow();
    expect(llm).toBeInstanceOf(OpenAIChat);
  });
  it("parses split SSE frames", async () => {
    const out: string[] = [];
    for await (const d of sseData(
      sseResponse(["data: a", "\n\nda", "ta: b\n\n"]).body as ReadableStream<Uint8Array>,
    ))
      out.push(d);
    expect(out).toEqual(["a", "b"]);
  });
  it("demo model coaches objections and declines facts", async () => {
    const m = new DemoModel(realClock, 1, 0);
    let out = "";
    for await (const t of m.stream(
      { ...REQ, messages: [{ role: "user", content: "Kind of turn: objection." }] },
      new AbortController().signal,
    ))
      out += t;
    expect(out.startsWith("SAY:")).toBe(true);
  });
});

describe("local call (demo protocol, offline model)", () => {
  it("answers from the playbook, holds and escalates unknown facts, coaches objections", async () => {
    fakeTime();
    const sent: unknown[] = [];
    let summary: CallSummary | null = null;
    const runtime = buildRuntime(bundle);
    expect(runtime.mode).toBe("fake");
    const bridge = new LocalCallBridge({
      runtime,
      send: (m) => sent.push(DemoServerMessage.parse(m)),
      onEnded: (s) => {
        summary = s;
      },
    });
    const latestCardId = () =>
      (sent as { type: string; card?: { card_id: string; seq: number } }[])
        .filter((m) => m.type === "card" && m.card?.seq === 0)
        .at(-1)?.card?.card_id ?? "";
    bridge.handle({ type: "say", speaker: "customer", text: "What's the payment plan?" });
    await pass(200);
    bridge.handle({ type: "got_it", card_id: latestCardId() });
    bridge.handle({ type: "say", speaker: "customer", text: "Do you allow pets?" });
    await pass(2200);
    bridge.handle({ type: "got_it", card_id: latestCardId() });
    bridge.handle({
      type: "say",
      speaker: "customer",
      text: "Honestly the location is out of our budget.",
    });
    await pass(2200);
    bridge.handle({ type: "got_it", card_id: latestCardId() });
    bridge.handle({ type: "say", speaker: "agent", text: "What's the payment plan?" });
    await pass(2200);
    bridge.handle({ type: "end" });
    await pass(50);
    const msgs = sent as { type: string; card?: { source: string; done: boolean } }[];
    expect(msgs[0]?.type).toBe("hello");
    const done = msgs.filter((m) => m.type === "card" && m.card?.done).map((m) => m.card?.source);
    expect(done).toEqual(expect.arrayContaining(["playbook", "holding", "ai"]));
    expect(done).toHaveLength(3); // the agent's question triggered nothing (R4)
    expect(msgs.filter((m) => m.type === "escalation")).toHaveLength(1);
    expect(msgs.at(-1)?.type).toBe("call_ended");
    expect(summary).toMatchObject({
      cards: 3,
      playbook_cards: 1,
      holding_lines: 1,
      escalations: 1,
    });
  });
  it("reads a short lead-in sentence together with the question that follows it (T-019)", async () => {
    fakeTime();
    const sent: unknown[] = [];
    const bridge = new LocalCallBridge({
      runtime: buildRuntime(bundle),
      send: (m) => sent.push(DemoServerMessage.parse(m)),
      onEnded: () => {},
    });
    bridge.handle({
      type: "say",
      speaker: "customer",
      text: "My wife worries about the noise from the main road.",
    });
    bridge.handle({ type: "say", speaker: "customer", text: "What would you tell her?" });
    await pass(2200);
    bridge.handle({ type: "end" });
    await pass(50);
    const msgs = sent as { type: string; question?: string; speaker?: string }[];
    const escalations = msgs.filter((m) => m.type === "escalation").map((m) => m.question);
    expect(escalations).toEqual([
      "My wife worries about the noise from the main road. What would you tell her?",
    ]);
    // The transcript still shows what was said, line by line.
    expect(msgs.filter((m) => m.type === "transcript")).toHaveLength(2);
  });
  it("matches the playbook on the customer sentence alone while keeping lead-in for the model prompt (RED-01, D-148)", async () => {
    const seen: LLMRequest[] = [];
    const cards: { source: string; delta: string; done: boolean }[] = [];
    const model: LLMAdapter = {
      provider: "fake",
      model: "scripted",
      warm: async () => {},
      async *stream(req) {
        seen.push(req);
        yield "SAY: Ask what matters most in the comparison.";
      },
    };
    const prompt = bundle.prompts.suggest;
    if (!prompt) throw new Error("fixture has the suggest prompt");
    const session = new CallSession({
      callId: "c-red01",
      company: { ...bundle.company, ai_answers_allowed: true },
      router: new ModelRouter(
        { suggest: { provider: "fake", model: "scripted" } },
        () => model,
        realClock,
      ),
      prompt,
      playbook: new PlaybookIndex(bundle.playbook),
      clock: realClock,
      onCard: (c) => cards.push(c as (typeof cards)[number]),
      onEscalation: () => {},
      onTiming: () => {},
    });
    // 1. Short statement within 4000 ms before a playbook question: playbook wins on sentence alone!
    session.onTranscript(
      {
        speaker: "customer",
        text: "We are comparing three different buildings right now and",
        final: true,
        start_ms: 0,
        end_ms: 2000,
      },
      2000,
    );
    await session.drain();
    const cardsBeforeQ = cards.length;
    session.onTranscript(
      {
        speaker: "customer",
        text: "What's the payment plan?",
        final: true,
        start_ms: 3000,
        end_ms: 4500,
      },
      4500,
    );
    await session.drain();
    const qCards = cards.slice(cardsBeforeQ).filter((c) => c.done);
    expect(qCards.map((c) => c.source)).toEqual(["playbook"]);
    expect(
      cards
        .slice(cardsBeforeQ)
        .map((c) => c.delta)
        .join(""),
    ).toContain("Ten percent on booking");

    // 2. Non-playbook question within 4000 ms: model prompt receives the stitched lead-in.
    seen.length = 0;
    session.gotIt();
    session.onTranscript(
      {
        speaker: "customer",
        text: "Our timeline is flexible.",
        final: true,
        start_ms: 10_000,
        end_ms: 11_000,
      },
      11_000,
    );
    await session.drain();
    session.gotIt();
    session.onTranscript(
      {
        speaker: "customer",
        text: "What is your policy on subletting?",
        final: true,
        start_ms: 12_000,
        end_ms: 13_500,
      },
      13_500,
    );
    await session.drain();
    const turnText =
      /<customer_turn>\n([\s\S]*?)\n<\/customer_turn>/
        .exec(
          seen
            .at(-1)
            ?.messages.map((m) => m.content)
            .join("\n") ?? "",
        )?.[1]
        ?.trim() ?? "";
    expect(turnText).toBe("Our timeline is flexible. What is your policy on subletting?");
  });
  it("turns keys into a live runtime with the backup only when its key exists", () => {
    const splitBackup = {
      ...bundle,
      stages: {
        ...bundle.stages,
        suggest_backup: {
          provider: "openai_compatible",
          model: "gemini-2.5-flash",
          first_token_ms: 700,
          base_url: "https://generativelanguage.googleapis.com/v1beta/openai/",
          api_key_env: "GEMINI_API_KEY",
          settings: { max_tokens: 120, temperature: 0.2, reasoning_effort: "none" },
        },
      },
    };
    const live = buildRuntime({ ...splitBackup, keys: { DEEPSEEK_API_KEY: "k" } });
    expect(live.mode).toBe("live");
    expect(live.company.backup_disabled).toContain("suggest_backup");
    const both = buildRuntime({
      ...bundle,
      keys: { DEEPSEEK_API_KEY: "k" },
      key_status: { ASSEMBLYAI_API_KEY: 1 },
    });
    expect(both.mode).toBe("live");
    expect(both.company.backup_disabled).not.toContain("suggest_backup");
    expect(both.sttRoutes.map((r) => r.provider)).toEqual(["assemblyai"]);
  });
  it("keeps the model warm no more often than the HTTP keep-alive (rate-limit quota)", () => {
    // Every warm ping spends the company's own vendor quota (Groq free tier: ~30 requests/min).
    expect(KEEP_WARM_EVERY_MS).toBeGreaterThanOrEqual(120_000);
  });
  it("tells the agent in plain words when real AI or the backup is off (no key names)", () => {
    const none = buildRuntime({ ...bundle, keys: {} });
    expect(none.notes).toEqual(["Real AI answers are off — ask your admin to connect a model."]);
    const noBackup = buildRuntime({
      ...bundle,
      stages: {
        ...bundle.stages,
        suggest_backup: {
          provider: "openai_compatible",
          model: "gemini-2.5-flash",
          first_token_ms: 700,
          base_url: "https://generativelanguage.googleapis.com/v1beta/openai/",
          api_key_env: "GEMINI_API_KEY",
          settings: { max_tokens: 120, temperature: 0.2, reasoning_effort: "none" },
        },
      },
      keys: { DEEPSEEK_API_KEY: "k" },
    });
    expect(noBackup.notes).toEqual([
      "The backup AI is off — ask your admin to connect a second model.",
    ]);
    for (const note of [...none.notes, ...noBackup.notes]) expect(note).not.toMatch(/_API_KEY/);
  });
  it("says plainly when speech-to-text is not connected (no key names)", async () => {
    fakeTime();
    const msgs: DemoServerMessage[] = [];
    const runtime = buildRuntime({ ...bundle, keys: {} });
    const bridge = new LocalCallBridge({ runtime, send: (m) => msgs.push(m) });
    bridge.handle({ type: "audio_start", sample_rate: 16000 });
    await pass(0);
    const errors = msgs.filter((m) => m.type === "error").map((m) => m.message);
    expect(errors).toEqual(["Speech-to-text is off — ask your admin to connect it."]);
    bridge.close();
  });
});

class FakeSocket implements SocketLike {
  readyState = 0;
  binaryType = "";
  onopen: ((ev: unknown) => void) | null = null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  sent: (string | ArrayBuffer)[] = [];
  readonly url: string;
  constructor(url: string) {
    this.url = url;
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  emit(m: unknown) {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
  send(d: string | ArrayBuffer) {
    this.sent.push(d);
    if (typeof d === "string" && d.includes("Terminate")) this.emit({ type: "Termination" });
  }
  close() {
    this.readyState = 3;
  }
}

describe("speech-to-text (client)", () => {
  it("authenticates with a short-lived token and maps AssemblyAI turns", async () => {
    let sock: FakeSocket | null = null;
    const events: TranscriptEvent[] = [];
    const stream = await openStt(
      { provider: "assemblyai", model: "universal-streaming-english" },
      async () => ({ token: "tmp", param: "token" }),
      {
        onEvent: (e) => events.push(e),
        onError: (e) => {
          throw e;
        },
      },
      (url) => {
        sock = new FakeSocket(url);
        return sock;
      },
    );
    const s = sock as unknown as FakeSocket;
    expect(new URL(s.url).searchParams.get("token")).toBe("tmp");
    s.open();
    for (let i = 0; i < 5; i++) stream.send(new ArrayBuffer(640));
    expect(s.sent.filter((d) => d instanceof ArrayBuffer)).toHaveLength(1); // 100 ms batches
    s.emit({
      type: "Turn",
      transcript: "is there parking",
      end_of_turn: false,
      words: [{ start: 100, end: 900 }],
    });
    s.emit({
      type: "Turn",
      transcript: "Is there parking?",
      end_of_turn: true,
      turn_is_formatted: true,
      words: [{ start: 100, end: 900 }],
    });
    expect(events.map((e) => [e.text, e.final])).toEqual([
      ["is there parking", false],
      ["Is there parking?", true],
    ]);
    await stream.end();
  });
  it("sends audio kept while connecting in chunks AssemblyAI accepts (≤ 1 s)", async () => {
    let sock: FakeSocket | null = null;
    const stream = await openStt(
      { provider: "assemblyai", model: "m" },
      async () => ({ token: "t", param: "token" }),
      { onEvent: () => {}, onError: () => {} },
      (url) => {
        sock = new FakeSocket(url);
        return sock;
      },
    );
    for (let i = 0; i < 70; i++) stream.send(new ArrayBuffer(640)); // 1.4 s before open
    const s = sock as unknown as FakeSocket;
    s.open();
    stream.finalize();
    const chunks = s.sent.filter((d): d is ArrayBuffer => d instanceof ArrayBuffer);
    expect(chunks.reduce((n, c) => n + c.byteLength, 0)).toBe(70 * 640);
    expect(Math.max(...chunks.map((c) => c.byteLength))).toBeLessThanOrEqual(32_000);
    await stream.end();
  });
  it("refuses a vendor address on another host", async () => {
    await expect(
      openStt(
        { provider: "assemblyai", model: "m", base_url: "wss://evil.example.com/ws" },
        async () => ({ token: "t", param: "token" }),
        { onEvent: () => {}, onError: () => {} },
      ),
    ).rejects.toThrow(/must go to/);
  });
});

describe("spoken turns", () => {
  const loud = () => new Int16Array(320).fill(3000).buffer;
  const quiet = () => new Int16Array(320).buffer;

  it("detects speech start and end of turn", () => {
    const vad = new EndOfTurnVAD();
    const marks: string[] = [];
    for (let i = 0; i < 20; i++) marks.push(String(vad.feed(new Int16Array(loud()))));
    for (let i = 0; i < 20; i++) marks.push(String(vad.feed(new Int16Array(quiet()))));
    expect(marks.filter((m) => m !== "null")).toEqual(["start", "end"]);
    expect(midThought("tell me about the")).toBe(true);
    expect(midThought("tell me about parking.")).toBe(false);
  });

  it("releases a sentence-ending final at once, but waits for a final without punctuation", async () => {
    fakeTime();
    let sock: FakeSocket | null = null;
    const turns: string[] = [];
    const audio = new CustomerAudio({
      routes: [{ provider: "assemblyai", model: "m" }],
      tokens: async () => ({ token: "t", param: "token" }),
      clock: realClock,
      onTurn: (e) => turns.push(e.text),
      onPartial: () => {},
      onNotice: () => {},
      socketFactory: (url) => {
        sock = new FakeSocket(url);
        return sock;
      },
    });
    await audio.start();
    const s = sock as unknown as FakeSocket;
    s.open();
    const turn = (transcript: string, start: number) => {
      for (let i = 0; i < 40; i++) audio.push(loud());
      for (let i = 0; i < 20; i++) audio.push(quiet());
      s.emit({
        type: "Turn",
        transcript,
        end_of_turn: true,
        turn_is_formatted: true,
        words: [{ start, end: start + 700 }],
      });
    };
    turn("Is there parking?", 10);
    expect(turns).toEqual(["Is there parking?"]); // no settle wait (T-028)
    turn("what about storage", 1300);
    expect(turns).toHaveLength(1); // no punctuation: the tail wait still applies
    await pass(450);
    expect(turns).toEqual(["Is there parking?", "what about storage"]);
    await audio.stop();
  });

  it("sends one turn with t0 at the end of speech", async () => {
    fakeTime();
    let sock: FakeSocket | null = null;
    const turns: [string, number][] = [];
    const audio = new CustomerAudio({
      routes: [{ provider: "assemblyai", model: "m" }],
      tokens: async () => ({ token: "t", param: "token" }),
      clock: realClock,
      onTurn: (e, t0) => turns.push([e.text, t0]),
      onPartial: () => {},
      onNotice: () => {},
      socketFactory: (url) => {
        sock = new FakeSocket(url);
        return sock;
      },
    });
    await audio.start();
    (sock as unknown as FakeSocket).open();
    for (let i = 0; i < 40; i++) audio.push(loud());
    const before = realClock.now();
    for (let i = 0; i < 20; i++) audio.push(quiet());
    (sock as unknown as FakeSocket).emit({
      type: "Turn",
      transcript: "Is there parking?",
      end_of_turn: true,
      turn_is_formatted: true,
      words: [{ start: 10, end: 700 }],
    });
    await pass(250);
    expect(turns).toHaveLength(1);
    expect(turns[0]?.[0]).toBe("Is there parking?");
    expect(turns[0]?.[1]).toBeLessThanOrEqual(before);
    await audio.stop();
  });
});

describe("spoken turns: audio from before the vendor connects (T-019)", () => {
  const loud = () => new Int16Array(320).fill(3000).buffer;
  const quiet = () => new Int16Array(320).buffer;
  const sentMs = (s: FakeSocket) =>
    s.sent.reduce((n, d) => n + (d instanceof ArrayBuffer ? d.byteLength : 0), 0) / 32;
  const final = (text: string, start: number, end: number) => ({
    type: "Turn",
    transcript: text,
    end_of_turn: true,
    turn_is_formatted: true,
    words: [{ start, end }],
  });

  it("keeps the first words and a second sentence close behind the first", async () => {
    fakeTime();
    let sock: FakeSocket | null = null;
    const turns: string[] = [];
    const audio = new CustomerAudio({
      routes: [{ provider: "assemblyai", model: "m" }],
      tokens: async () => ({ token: "t", param: "token" }),
      clock: realClock,
      onTurn: (e) => turns.push(e.text),
      onPartial: () => {},
      onNotice: () => {},
      socketFactory: (url) => {
        sock = new FakeSocket(url);
        return sock;
      },
    });
    // The microphone runs for 1.5 s while the token is fetched and the socket opens.
    const started = audio.start();
    for (let i = 0; i < 75; i++) audio.push(quiet());
    await started;
    const s = sock as unknown as FakeSocket;
    s.open();
    for (let i = 0; i < 40; i++) audio.push(loud());
    for (let i = 0; i < 20; i++) audio.push(quiet()); // end of turn sends the batch
    const first = sentMs(s) - 1200; // where this sentence starts on the vendor's clock
    s.emit(final("My wife worries about the noise from the main road.", first, first + 800));
    await pass(250);
    for (let i = 0; i < 40; i++) audio.push(loud());
    for (let i = 0; i < 20; i++) audio.push(quiet());
    const second = sentMs(s) - 1200;
    s.emit(final("What would you tell her?", second, second + 800));
    await pass(250);
    expect(turns).toEqual([
      "My wife worries about the noise from the main road.",
      "What would you tell her?",
    ]);
    expect(first).toBeGreaterThanOrEqual(1400); // the 1.5 s before the socket opened was sent
    await audio.stop();
  });

  it("joins a sentence the vendor cut after a dangling word", async () => {
    fakeTime();
    let sock: FakeSocket | null = null;
    const turns: string[] = [];
    const audio = new CustomerAudio({
      routes: [{ provider: "assemblyai", model: "m" }],
      tokens: async () => ({ token: "t", param: "token" }),
      clock: realClock,
      onTurn: (e) => turns.push(e.text),
      onPartial: () => {},
      onNotice: () => {},
      socketFactory: (url) => {
        sock = new FakeSocket(url);
        return sock;
      },
    });
    await audio.start();
    const s = sock as unknown as FakeSocket;
    s.open();
    for (let i = 0; i < 40; i++) audio.push(loud());
    for (let i = 0; i < 20; i++) audio.push(quiet());
    s.emit(final("Is parking included with the.", 0, 600));
    await pass(220); // the vendor's tail arrives after the settle time
    s.emit(final("Apartment?", 700, 800));
    await pass(700);
    expect(turns).toEqual(["Is parking included with the apartment?"]);
    expect(midThought("Is parking included with the.")).toBe(true);
    expect(midThought("Is it included?")).toBe(false);
    await audio.stop();
  });
});

describe("UTF-8 fallback decoder (runtimes without TextDecoder)", () => {
  it("decodes multi-byte text split across chunks", async () => {
    const { makeDecoder } = await import("./adapters/llm.ts");
    const saved = globalThis.TextDecoder;
    Reflect.deleteProperty(globalThis, "TextDecoder"); // a runtime without TextDecoder
    try {
      const d = makeDecoder();
      const bytes = new TextEncoder().encode("سعر – €5 ✓");
      const out =
        d.decode(bytes.slice(0, 3)) + d.decode(bytes.slice(3, 7)) + d.decode(bytes.slice(7));
      expect(out).toBe("سعر – €5 ✓");
    } finally {
      globalThis.TextDecoder = saved;
    }
  });
});

describe("CRM brief (R10, context rail)", () => {
  const briefPrompt = {
    key: "crm_brief",
    version: 1,
    stage: "suggest",
    variables: ["crm.brief"],
    body: "CRM:\n{{crm.brief}}",
  };
  async function ask(brief: string | null, withPrompt = true): Promise<LLMRequest> {
    const seen: LLMRequest[] = [];
    const capture: LLMAdapter = {
      provider: "fake",
      model: "capture",
      warm: async () => {},
      async *stream(req) {
        seen.push(req);
        yield "ANSWER: Sure.";
      },
    };
    const prompt = bundle.prompts.suggest;
    if (!prompt) throw new Error("fixture has the suggest prompt");
    const session = new CallSession({
      callId: "c",
      company: { ...bundle.company, ai_answers_allowed: true },
      router: new ModelRouter(
        { suggest: { provider: "fake", model: "capture" } },
        () => capture,
        realClock,
      ),
      prompt,
      playbook: new PlaybookIndex([]),
      clock: realClock,
      onCard: () => {},
      onEscalation: () => {},
      onTiming: () => {},
      crmBrief: brief === null ? undefined : () => brief,
      briefPrompt: withPrompt ? briefPrompt : undefined,
    });
    session.onTranscript(
      {
        speaker: "customer",
        text: "Can you remind me what we agreed?",
        final: true,
        start_ms: 0,
        end_ms: 2000,
      },
      realClock.now(),
    );
    await session.drain();
    const req = seen[0];
    if (!req) throw new Error("no request");
    return req;
  }

  it("routes crmBrief explicitly through call.context_brief without hidden briefPrompt appends", async () => {
    const req = await ask("Contact: Jane Doe, CFO");
    expect(req.system).toContain("<call_context>\nContact: Jane Doe, CFO\n</call_context>");
    expect(req.messages[0]?.content).not.toContain("CRM:\n");
  });

  it("omits CRM brief when empty or disabled via context_sources", async () => {
    for (const r of [await ask(null), await ask("")]) {
      expect(r.system).toContain("<call_context>\n(none)\n</call_context>");
      expect(r.messages[0]?.content).not.toContain("CRM:");
    }
    const rNoPrompt = await ask("Contact: Jane", false);
    expect(rNoPrompt.system).toContain("<call_context>\nContact: Jane\n</call_context>");
    expect(rNoPrompt.messages[0]?.content).not.toContain("CRM:");
  });
});

describe("Learned instructions (R11, D-034)", () => {
  const learnedPrompt = {
    key: "learned_instructions",
    version: 1,
    stage: "suggest",
    variables: ["learning.instructions"],
    body: "Team style (the playbook wins):\n{{learning.instructions}}",
  };
  async function ask(
    learned: string[] | undefined,
    withPrompt = true,
    styleMemory?: string[],
  ): Promise<LLMRequest> {
    const seen: LLMRequest[] = [];
    const capture: LLMAdapter = {
      provider: "fake",
      model: "capture",
      warm: async () => {},
      async *stream(req) {
        seen.push(req);
        yield "ANSWER: Sure.";
      },
    };
    const prompt = bundle.prompts.suggest;
    if (!prompt) throw new Error("fixture has the suggest prompt");
    const session = new CallSession({
      callId: "c",
      company: { ...bundle.company, ai_answers_allowed: true },
      router: new ModelRouter(
        { suggest: { provider: "fake", model: "capture" } },
        () => capture,
        realClock,
      ),
      prompt,
      playbook: new PlaybookIndex([]),
      clock: realClock,
      onCard: () => {},
      onEscalation: () => {},
      onTiming: () => {},
      learned,
      styleMemory,
      learnedPrompt: withPrompt ? learnedPrompt : undefined,
    });
    session.onTranscript(
      { speaker: "customer", text: "Is it worth it?", final: true, start_ms: 0, end_ms: 2000 },
      realClock.now(),
    );
    await session.drain();
    const req = seen[0];
    if (!req) throw new Error("no request");
    return req;
  }

  it("adds style rules to the cacheable system part (never the turn) without silent appends", async () => {
    const req = await ask(["Keep it under 15 words.", "  ", "Name the next step."]);
    expect(req.system).toContain("Style memory:\n- Keep it under 15 words.\n- Name the next step.");
    expect(req.system).not.toContain("Team style (the playbook wins):");
    expect(req.messages[0]?.content).not.toContain("Keep it under 15 words.");
  });

  it("adds nothing without instructions when prompt has no style_memory slot", async () => {
    for (const r of [await ask(undefined), await ask([]), await ask(["A."], false)]) {
      expect(r.system).not.toContain("Team style");
    }
  });

  it("injects styleMemory rules into the suggest prompt and overrides legacy learned", async () => {
    const req = await ask(["Old company rule."], true, [
      "Company style rule.",
      "Personal agent rule.",
    ]);
    expect(req.system).toContain("- Company style rule.\n- Personal agent rule.");
    expect(req.system).not.toContain("Old company rule.");
  });

  it("injects agentTone, howWeTalk, bannedPhrases, gamePlan, callState, and static cacheablePrefix", async () => {
    const prompt = bundle.prompts.suggest;
    if (!prompt) throw new Error("missing suggest prompt");
    const seen: LLMRequest[] = [];
    const cap: LLMAdapter = {
      provider: "fake",
      model: "capture",
      warm: async () => {},
      async *stream(req) {
        seen.push(req);
        yield "SAY: Send the calendar invite now.";
      },
    };
    const s = new CallSession({
      callId: "c-tone",
      company: { ...bundle.company, ai_answers_allowed: true },
      router: new ModelRouter(
        { suggest: { provider: "fake", model: "capture" } },
        () => cap,
        realClock,
      ),
      prompt,
      playbook: new PlaybookIndex([]),
      clock: realClock,
      onCard: () => {},
      onEscalation: () => {},
      onTiming: () => {},
      agentTone: "direct",
      howWeTalk: "Numbers first",
      bannedPhrases: ["Trust me"],
      gamePlan: "Goal 1: close demo",
      callState: () => "Budget approved",
    });
    s.onTranscript(
      { speaker: "customer", text: "What next?", final: true, start_ms: 0, end_ms: 1000 },
      1000,
    );
    await s.drain();
    const r = seen[0];
    expect(r?.system).toContain("direct — Numbers first");
    expect(r?.system).toContain("Trust me");
    expect(r?.system).toContain("<game_plan>\nGoal 1: close demo\n</game_plan>");
    expect(r?.cacheable_prefix).toBe(r?.system);
    expect(r?.messages[0]?.content).toContain("<call_state>\nBudget approved\n</call_state>");

    const sDynamic = new CallSession({
      callId: "c-tone-fn",
      company: { ...bundle.company, ai_answers_allowed: true },
      router: new ModelRouter(
        { suggest: { provider: "fake", model: "capture" } },
        () => cap,
        realClock,
      ),
      prompt,
      playbook: new PlaybookIndex([]),
      clock: realClock,
      onCard: () => {},
      onEscalation: () => {},
      onTiming: () => {},
      gamePlan: () => "Dynamic callback goal",
    });
    sDynamic.onTranscript(
      { speaker: "customer", text: "What next?", final: true, start_ms: 0, end_ms: 1000 },
      1000,
    );
    await sDynamic.drain();
    expect(seen[1]?.system).toContain("Dynamic callback goal");
  });

  it("maintains <recent_cards> window (max 3, WHY stripped), emits presentation, and wires CallStateUpdater", async () => {
    const prompt = bundle.prompts.suggest;
    const callStatePrompt = bundle.prompts.call_state;
    if (!prompt || !callStatePrompt) throw new Error("missing prompts");
    const seenSuggest: LLMRequest[] = [];
    const seenState: LLMRequest[] = [];
    const cards: {
      seq: number;
      presentation?: string | null | undefined;
      type: string;
      delta: string;
    }[] = [];
    const stateUpdates: string[] = [];
    let turn = 0;
    const s = new CallSession({
      callId: "c-recent",
      company: {
        ...bundle.company,
        ai_answers_allowed: true,
        dna: "Product: Sotto",
        engine_config: {
          ...(bundle.engine_config as NonNullable<CallBundle["engine_config"]>),
          verdicts: {
            skip: true,
            say: true,
            tip: true,
            warning: true,
            agent_policy_watch: true,
            no_safe_answer: true,
          },
          context_sources: {
            company_dna: true,
            playbook: true,
            call_state: true,
            game_plan: true,
          },
        },
      },
      router: new ModelRouter(
        {
          suggest: { provider: "fake", model: "suggest" },
          call_state: { provider: "fake", model: "state" },
        },
        (route) => ({
          provider: "fake",
          model: route.model,
          warm: async () => {},
          async *stream(req) {
            if (route.model === "state") {
              seenState.push(req);
              yield "Stage: Discovery\nCustomer Need & Pain: [Confirmed] Needs CRM sync.";
              return;
            }
            seenSuggest.push(req);
            turn += 1;
            yield `TIP: Ask step ${turn}.\nWHY: Hidden coaching ${turn}.`;
          },
        }),
        realClock,
      ),
      prompt,
      callStatePrompt,
      playbook: new PlaybookIndex([]),
      clock: realClock,
      onCard: (c) => cards.push(c),
      onEscalation: () => {},
      onTiming: () => {},
      onCallState: (st) => stateUpdates.push(st),
    });

    for (let i = 1; i <= 5; i += 1) {
      s.onTranscript(
        {
          speaker: "customer",
          text: `Question ${i}?`,
          final: true,
          start_ms: i * 1000,
          end_ms: i * 1000 + 500,
        },
        i * 1000 + 500,
      );
      await s.drain();
      s.gotIt();
    }

    expect(cards.filter((c) => c.seq === 0).map((c) => c.presentation)).toEqual([
      "tip",
      "tip",
      "tip",
      "tip",
      "tip",
    ]);
    expect(seenState.length).toBeGreaterThanOrEqual(1);
    expect(stateUpdates.at(-1)).toContain("[Confirmed] Needs CRM sync.");
    const lastTurnUser = seenSuggest.at(-1)?.messages[0]?.content ?? "";
    const recentBlock = lastTurnUser.split("<recent_cards>")[1]?.split("</recent_cards>")[0] ?? "";
    expect(recentBlock).not.toContain("WHY:");
    expect(recentBlock).not.toContain("Ask step 1.");
    expect(recentBlock).toContain("- [tip] Ask step 2.");
    expect(recentBlock).toContain("- [tip] Ask step 3.");
    expect(recentBlock).toContain("- [tip] Ask step 4.");
    expect(recentBlock).not.toContain("Ask step 5.");
    expect(lastTurnUser).toContain("[Confirmed] Needs CRM sync.");
  });

  it("aborts an unrendered pending turn (writer === null && !holdingSent) when a new customer turn arrives, but keeps streaming or held turns", async () => {
    fakeTime();
    const prompt = bundle.prompts.suggest;
    if (!prompt) throw new Error("missing suggest prompt");

    // Case 1: Turn 1 still waiting (writer === null && !holdingSent) -> aborted on Turn 2
    const cards1: { card_id: string; source: string; delta: string; done: boolean }[] = [];
    const esc1: unknown[] = [];
    const slowThenFast: LLMAdapter = {
      provider: "fake",
      model: "m",
      warm: async () => {},
      async *stream(req, signal) {
        const turnPart = req.messages[0]?.content.split("<customer_turn>")[1] ?? "";
        const delay = turnPart.includes("pets") ? 400 : 100;
        await realClock.sleep(delay, signal);
        if (signal.aborted) return;
        yield turnPart.includes("pets") ? "NO_SAFE_ANSWER" : "SAY: Nearby schools available.";
      },
    };
    const s1 = new CallSession({
      callId: "c-abort-1",
      company: { ...bundle.company, ai_answers_allowed: true },
      router: new ModelRouter(
        { suggest: { provider: "fake", model: "m" } },
        () => slowThenFast,
        realClock,
      ),
      prompt,
      playbook: new PlaybookIndex([]),
      clock: realClock,
      onCard: (c) => cards1.push(c),
      onEscalation: (e) => esc1.push(e),
      onTiming: () => {},
    });
    const t1Start = realClock.now();
    s1.onTranscript(
      { speaker: "customer", text: "Do you allow pets?", final: true, start_ms: 0, end_ms: 500 },
      t1Start,
    );
    await pass(200);
    s1.onTranscript(
      {
        speaker: "customer",
        text: "Is there a school nearby?",
        final: true,
        start_ms: 600,
        end_ms: 700,
      },
      realClock.now(),
    );
    await pass(6000);
    await s1.drain();
    expect(cards1.filter((c) => c.done).map((c) => c.source)).toEqual(["ai"]);
    expect(cards1.map((c) => c.delta).join("")).toBe("Nearby schools available.");
    expect(esc1).toEqual([]);

    // Case 2: Turn 1 already rendered holding card (holdingSent === true) -> NOT aborted, still escalates
    const cards2: { type: string; source: string; delta: string; done: boolean }[] = [];
    const esc2: { question: string }[] = [];
    const holdThenFast: LLMAdapter = {
      provider: "fake",
      model: "m",
      warm: async () => {},
      async *stream(req, signal) {
        const turnPart = req.messages[0]?.content.split("<customer_turn>")[1] ?? "";
        if (turnPart.includes("pets")) {
          await realClock.sleep(4000, signal);
          if (signal.aborted) return;
          yield "NO_SAFE_ANSWER";
          return;
        }
        await realClock.sleep(50, signal);
        if (signal.aborted) return;
        yield "SAY: School is five minutes away.";
      },
    };
    const s2 = new CallSession({
      callId: "c-abort-2",
      company: { ...bundle.company, ai_answers_allowed: true },
      router: new ModelRouter(
        { suggest: { provider: "fake", model: "m" } },
        () => holdThenFast,
        realClock,
      ),
      prompt,
      playbook: new PlaybookIndex([]),
      clock: realClock,
      onCard: (c) => cards2.push(c),
      onEscalation: (e) => esc2.push(e),
      onTiming: () => {},
    });
    s2.onTranscript(
      { speaker: "customer", text: "Do you allow pets?", final: true, start_ms: 0, end_ms: 500 },
      realClock.now(),
    );
    await pass(1500);
    expect(cards2.map((c) => c.type)).toContain("holding");
    s2.onTranscript(
      {
        speaker: "customer",
        text: "Is there a school nearby?",
        final: true,
        start_ms: 1600,
        end_ms: 2000,
      },
      realClock.now(),
    );
    await pass(6000);
    await s2.drain();
    expect(esc2.map((e) => e.question)).toEqual(["Do you allow pets?"]);
    // Turn 2 waited behind Turn 1's held holding card and generates immediately on Got it
    s2.gotIt();
    await pass(200);
    await s2.drain();
    expect(cards2.some((c) => c.delta.includes("School is five minutes away."))).toBe(true);

    // Case 3: Turn 1 already streaming (writer !== null) -> NOT aborted, finishes naturally
    const cards3: { card_id: string; delta: string; done: boolean }[] = [];
    const streamingAdapter: LLMAdapter = {
      provider: "fake",
      model: "m",
      warm: async () => {},
      async *stream(req, signal) {
        const turnPart = req.messages[0]?.content.split("<customer_turn>")[1] ?? "";
        if (turnPart.includes("pets")) {
          yield "SAY: First ";
          await realClock.sleep(200, signal);
          if (signal.aborted) return;
          yield "streaming card.";
          return;
        }
        await realClock.sleep(50, signal);
        yield "SAY: Second card.";
      },
    };
    const s3 = new CallSession({
      callId: "c-abort-3",
      company: { ...bundle.company, ai_answers_allowed: true },
      router: new ModelRouter(
        { suggest: { provider: "fake", model: "m" } },
        () => streamingAdapter,
        realClock,
      ),
      prompt,
      playbook: new PlaybookIndex([]),
      clock: realClock,
      onCard: (c) => cards3.push(c),
      onEscalation: () => {},
      onTiming: () => {},
    });
    s3.onTranscript(
      { speaker: "customer", text: "Do you allow pets?", final: true, start_ms: 0, end_ms: 500 },
      realClock.now(),
    );
    await pass(50);
    s3.onTranscript(
      {
        speaker: "customer",
        text: "Is there a school nearby?",
        final: true,
        start_ms: 550,
        end_ms: 600,
      },
      realClock.now(),
    );
    await pass(1000);
    await s3.drain();
    // Turn 1 finished streaming without being aborted; Turn 2 waited behind it and releases on Got it
    s3.gotIt();
    await pass(200);
    await s3.drain();
    expect(cards3.filter((c) => c.done)).toHaveLength(2);
    const byCard = [...new Set(cards3.map((c) => c.card_id))].map((id) =>
      cards3
        .filter((c) => c.card_id === id)
        .map((c) => c.delta)
        .join(""),
    );
    expect(byCard).toContain("First streaming card.");
    expect(byCard).toContain("Second card.");
  });

  it("enforces Contextual Bypass Gate (blocks objections, repeats, and say=false), seq>0 metadata, WARNING presentation, resolveCompanyAddendum, and context_sources toggles", async () => {
    const prompt = bundle.prompts.suggest;
    if (!prompt) throw new Error("missing suggest prompt");
    const seen: LLMRequest[] = [];
    const cards: {
      seq: number;
      type: string;
      source: string;
      label?: string | null | undefined;
      presentation?: string | null | undefined;
      delta: string;
      done: boolean;
    }[] = [];
    const faqWithObjText = {
      id: "faq-expensive",
      kind: "faq",
      question: "Too expensive compared to competitors?",
      short_answer: "Compare total lifecycle ROI.",
      details: "",
      follow_up: "",
      tags: ["expensive"],
    };
    let replyMode: "chunks" | "warning" = "chunks";
    const s = new CallSession({
      callId: "c-bypass",
      company: {
        ...bundle.company,
        ai_answers_allowed: true,
        dna: "Unique Secret DNA Fact",
      },
      router: new ModelRouter(
        { suggest: { provider: "fake", model: "m" } },
        () => ({
          provider: "fake",
          model: "m",
          warm: async () => {},
          async *stream(req) {
            seen.push(req);
            if (replyMode === "warning") {
              yield "WARNING: Never match competitor pricing without approval.";
              return;
            }
            yield "TIP: Pivot ";
            yield "to timeline.";
          },
        }),
        realClock,
      ),
      prompt,
      playbook: new PlaybookIndex([...bundle.playbook, faqWithObjText]),
      clock: realClock,
      onCard: (c) => cards.push(c),
      onEscalation: () => {},
      onTiming: () => {},
    });

    // 1. Fresh FAQ >= 0.72 with say allowed -> playbook bypass
    s.onTranscript(
      {
        speaker: "customer",
        text: "What's the payment plan?",
        final: true,
        start_ms: 0,
        end_ms: 500,
      },
      500,
    );
    await s.drain();
    expect(cards.filter((c) => c.done).map((c) => c.source)).toEqual(["playbook"]);
    expect(seen).toHaveLength(0);

    // 2. Repeat of same FAQ -> blocked by recent_cards, routed to contextual suggest; seq > 0 has presentation: null & label: null
    s.gotIt();
    s.onTranscript(
      {
        speaker: "customer",
        text: "What's the payment plan?",
        final: true,
        start_ms: 1000,
        end_ms: 1500,
      },
      1500,
    );
    await s.drain();
    expect(seen).toHaveLength(1);
    const aiChunks = cards.filter((c) => c.source === "ai");
    expect(aiChunks[0]?.seq).toBe(0);
    expect(aiChunks[0]?.presentation).toBe("tip");
    expect(
      aiChunks.filter((c) => c.seq > 0).every((c) => c.presentation === null && c.label === null),
    ).toBe(true);

    // 3. Objection turn matching a >= 0.72 FAQ -> MUST NOT bypass to playbook; routes to suggest & emits WARNING presentation on seq 0
    replyMode = "warning";
    s.gotIt();
    s.onTranscript(
      {
        speaker: "customer",
        text: "Too expensive compared to competitors",
        final: true,
        start_ms: 2000,
        end_ms: 2500,
      },
      2500,
    );
    await s.drain();
    expect(seen).toHaveLength(2);
    const warnCard = cards.find((c) => c.type === "warning");
    expect(warnCard).toMatchObject({ seq: 0, type: "warning", presentation: "warning" });

    // 4. verdicts: { say: false } blocks playbook bypass even on a fresh exact FAQ
    const noSayCards: { source: string; done: boolean }[] = [];
    const noSaySeen: LLMRequest[] = [];
    const sNoSay = new CallSession({
      callId: "c-no-say",
      company: { ...bundle.company, ai_answers_allowed: true },
      router: new ModelRouter(
        { suggest: { provider: "fake", model: "m" } },
        () => ({
          provider: "fake",
          model: "m",
          warm: async () => {},
          async *stream(req) {
            noSaySeen.push(req);
            yield "TIP: Ask discovery.";
          },
        }),
        realClock,
      ),
      prompt,
      playbook: new PlaybookIndex(bundle.playbook),
      clock: realClock,
      onCard: (c) => noSayCards.push(c),
      onEscalation: () => {},
      onTiming: () => {},
      engineConfig: {
        ...(bundle.engine_config as NonNullable<CallBundle["engine_config"]>),
        verdicts: {
          skip: true,
          say: false,
          tip: true,
          warning: true,
          agent_policy_watch: true,
          no_safe_answer: true,
        },
      },
    });
    sNoSay.onTranscript(
      {
        speaker: "customer",
        text: "What's the payment plan?",
        final: true,
        start_ms: 0,
        end_ms: 500,
      },
      500,
    );
    await sNoSay.drain();
    expect(noSaySeen).toHaveLength(1);
    expect(noSayCards.filter((c) => c.done).map((c) => c.source)).toEqual(["ai"]);

    // 5. resolveCompanyAddendum honors prompt_mode ("addendum", "replace", unset default)
    expect(
      resolveCompanyAddendum({
        key: "suggest",
        companyAddendum: { suggest: "Mention 24/7 support." },
      }),
    ).toBe("Mention 24/7 support.");
    expect(
      resolveCompanyAddendum({
        key: "suggest",
        engineConfig: {
          ...(bundle.engine_config as NonNullable<CallBundle["engine_config"]>),
          prompt_mode: { suggest: "replace" },
        },
        companyAddendum: { suggest: "Mention 24/7 support." },
      }),
    ).toBe("");
    expect(
      resolveCompanyAddendum({
        key: "suggest",
        engineConfig: {
          ...(bundle.engine_config as NonNullable<CallBundle["engine_config"]>),
          prompt_mode: { suggest: "addendum" },
        },
        companyAddendum: { suggest: "  Explicit addendum.  " },
      }),
    ).toBe("Explicit addendum.");

    // 6. context_sources toggles hide DNA, playbook, call_state, game_plan
    const sHidden = new CallSession({
      callId: "c-hidden",
      company: {
        ...bundle.company,
        ai_answers_allowed: true,
        dna: "Unique Secret DNA Fact",
        engine_config: {
          ...(bundle.engine_config as NonNullable<CallBundle["engine_config"]>),
          context_sources: {
            company_dna: false,
            playbook: false,
            call_state: false,
            game_plan: false,
          },
        },
      },
      router: new ModelRouter(
        { suggest: { provider: "fake", model: "m" } },
        () => ({
          provider: "fake",
          model: "m",
          warm: async () => {},
          async *stream(req) {
            seen.push(req);
            yield "TIP: Ask timeline.";
          },
        }),
        realClock,
      ),
      prompt,
      playbook: new PlaybookIndex(bundle.playbook),
      clock: realClock,
      onCard: () => {},
      onEscalation: () => {},
      onTiming: () => {},
      gamePlan: "Secret plan text.",
      callState: () => "Secret call state.",
    });
    sHidden.onTranscript(
      {
        speaker: "customer",
        text: "What's the payment plan?",
        final: true,
        start_ms: 0,
        end_ms: 500,
      },
      500,
    );
    await sHidden.drain();
    const lastReq = seen.at(-1);
    expect(lastReq?.system).not.toContain("Unique Secret DNA Fact");
    expect(lastReq?.system).not.toContain("Secret plan text");
    expect(lastReq?.messages[0]?.content).not.toContain("Ten percent on booking");
    expect(lastReq?.messages[0]?.content).not.toContain("Secret call state");
  });
});
