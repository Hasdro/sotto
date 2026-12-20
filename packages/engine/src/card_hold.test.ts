/**
 * D-165 & D-166: card hold/release ("got_it" and "timeout"), queued customer turns,
 * Regenerate while held, pace-dwell interplay, half-finished sentence guard,
 * customer-only triggering (R4), and rotated natural holding lines.
 */
import { type CardMessage, DemoServerMessage } from "@sotto/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import fixture from "./__tests__/bundle.json" with { type: "json" };
import type { SocketLike } from "./adapters/stt.ts";
import { buildRuntime, type CallSummary, LocalCall, LocalCallBridge } from "./call.ts";
import { CardDwell } from "./dwell.ts";
import { DEFAULT_PACE } from "./pace.ts";
import { PlaybookIndex } from "./playbook.ts";
import { ModelRouter } from "./router.ts";
import { CallSession, type CardHoldState, type CardTimingRecord } from "./session.ts";
import { FRAME_MS } from "./spoken.ts";
import {
  DEFAULT_BANNED_OPENERS,
  isHalfFinishedSentence,
  MAX_CARD_WORDS,
  stripBannedOpener,
} from "./turns.ts";
import {
  type CallBundle,
  type CompanyProfile,
  DEFAULT_CARD_RELEASE,
  DEFAULT_CARD_RELEASE_SECONDS,
  type EngineConfig,
  type LLMAdapter,
  type LLMRequest,
  MAX_CARD_RELEASE_SECONDS,
  MIN_CARD_RELEASE_SECONDS,
  realClock,
} from "./types.ts";

const bundle = fixture.bundle as unknown as CallBundle;
const SUGGEST_PROMPT = (() => {
  const p = bundle.prompts.suggest;
  if (!p) throw new Error("fixture has the suggest prompt");
  return p;
})();

function fakeTime() {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "Date"],
  });
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

afterEach(() => {
  vi.useRealTimers();
});

class ScriptedLines implements LLMAdapter {
  readonly provider = "fake";
  readonly model = "scripted";
  seen: LLMRequest[] = [];
  private readonly replies: string[];
  private readonly delay: number | ((index: number, req: LLMRequest) => number);

  constructor(replies: string[], delay: number | ((index: number, req: LLMRequest) => number) = 0) {
    this.replies = replies;
    this.delay = delay;
  }

  async warm() {}

  async *stream(req: LLMRequest, signal: AbortSignal) {
    const idx = this.seen.length;
    this.seen.push(req);
    const ms = typeof this.delay === "function" ? this.delay(idx, req) : this.delay;
    if (ms > 0) await realClock.sleep(ms, signal);
    if (signal.aborted) return;
    yield this.replies[Math.min(idx, this.replies.length - 1)] ?? "SKIP";
  }
}

function makeSession(
  model: LLMAdapter,
  opts: {
    company?: Partial<CompanyProfile>;
    playbook?: PlaybookIndex;
    minDwellMs?: () => number;
    vertical?: { name: string; description: string; metadata: []; prompt: string };
    contextBrief?: string;
  } = {},
) {
  const cards: CardMessage[] = [];
  const timings: CardTimingRecord[] = [];
  const holds: CardHoldState[] = [];
  const escalations: string[] = [];
  const s = new CallSession({
    callId: "00000000-0000-4000-8000-000000000010",
    company: {
      ...bundle.company,
      ai_answers_allowed: true,
      agent_context: true,
      ...opts.company,
    },
    router: new ModelRouter(
      { suggest: { provider: "fake", model: "scripted" } },
      () => model,
      realClock,
    ),
    prompt: SUGGEST_PROMPT,
    playbook: opts.playbook ?? new PlaybookIndex([]),
    clock: realClock,
    onCard: (c) => cards.push(c),
    onEscalation: (e) => escalations.push(e.question),
    onTiming: (t) => timings.push(t),
    onHoldState: (h) => holds.push(h),
    minDwellMs: opts.minDwellMs,
    vertical: opts.vertical,
    contextBrief: opts.contextBrief,
    callStateEnabled: false,
  });
  const firstCards = () => cards.filter((c) => c.seq === 0);
  const fullText = (cardId: string) =>
    cards
      .filter((c) => c.card_id === cardId)
      .map((c) => c.delta)
      .join("");
  return { s, cards, firstCards, fullText, timings, holds, escalations };
}

function turnTextOf(req: LLMRequest | undefined): string {
  const user = req?.messages.map((m) => m.content).join("\n") ?? "";
  return /<customer_turn>\n([\s\S]*?)\n<\/customer_turn>/.exec(user)?.[1]?.trim() ?? "";
}

function makeBridge(
  model: LLMAdapter,
  opts: { company?: Partial<CompanyProfile>; engine?: Partial<EngineConfig> } = {},
) {
  const msgs: DemoServerMessage[] = [];
  let summary: CallSummary | null = null;
  const runtime = buildRuntime({
    ...bundle,
    ...(opts.engine
      ? { engine_config: { ...(bundle.engine_config as EngineConfig), ...opts.engine } }
      : {}),
  });
  const b = new LocalCallBridge({
    runtime: {
      ...runtime,
      router: new ModelRouter(
        { suggest: { provider: "fake", model: "scripted" } },
        () => model,
        realClock,
      ),
      company: {
        ...runtime.company,
        ai_answers_allowed: true,
        agent_context: true,
        ...opts.company,
      },
      playbook: new PlaybookIndex([]),
    },
    send: (m) => msgs.push(DemoServerMessage.parse(m)),
    onEnded: (s) => {
      summary = s;
    },
  });
  const firstCards = () =>
    msgs.flatMap((m) => (m.type === "card" && m.card.seq === 0 ? [m.card] : []));
  const holdMsgs = () => msgs.flatMap((m) => (m.type === "card_hold" ? [m] : []));
  return { b, msgs, firstCards, holdMsgs, summary: () => summary };
}

describe("card hold constants and got_it mode (D-165)", () => {
  it("exports default and clamp constants for card release", () => {
    expect(DEFAULT_CARD_RELEASE).toBe("got_it");
    expect(DEFAULT_CARD_RELEASE_SECONDS).toBe(30);
    expect(MIN_CARD_RELEASE_SECONDS).toBe(10);
    expect(MAX_CARD_RELEASE_SECONDS).toBe(120);
  });

  it("holds card, hints on customer speech, queues multiple turns into {{turn.text}}, logs holdWaitMs, and measures R1 from release", async () => {
    fakeTime();
    const model = new ScriptedLines(
      ["SAY: Ask how many reps they have.", "SAY: Offer the annual bundle with Zoho sync."],
      180,
    );
    const { s, firstCards, timings, holds } = makeSession(model, {
      vertical: { name: "Zoho", description: "CRM suite", metadata: [], prompt: "" },
      contextBrief: "CFO approves annual budgets.",
    });

    // Turn 1 triggers Card 1 -> enters hold state
    const t1 = realClock.now();
    s.onTranscript(
      {
        speaker: "customer",
        text: "We are evaluating your platform.",
        final: true,
        start_ms: 0,
        end_ms: 1000,
      },
      t1,
    );
    await pass(250);
    await s.drain();
    expect(firstCards()).toHaveLength(1);
    const card1 = firstCards()[0] as CardMessage;
    expect(s.heldCardId).toBe(card1.card_id);
    expect(holds).toEqual([{ cardId: card1.card_id, held: true, customerSaidMore: false }]);
    expect(timings[0]?.holdWaitMs).toBe(0);

    // Pure filler while held does NOT flip customerSaidMore
    await pass(500);
    s.onTranscript(
      { speaker: "customer", text: "Okay.", final: true, start_ms: 1200, end_ms: 1500 },
      realClock.now(),
    );
    expect(holds).toHaveLength(1);

    // Wrong cardId does NOT release the held card
    expect(s.gotIt("00000000-0000-4000-8000-00000000dead")).toBe(false);
    expect(s.heldCardId).toBe(card1.card_id);

    // Multiple customer turns end while held -> queued, NO replacement card yet, hint emitted once
    await pass(500);
    const queuedAt = realClock.now();
    s.onTranscript(
      {
        speaker: "customer",
        text: "We have twenty reps in Dubai.",
        final: true,
        start_ms: 2000,
        end_ms: 3500,
      },
      queuedAt,
    );
    await pass(2000);
    s.onTranscript(
      {
        speaker: "customer",
        text: "Honestly the price sounds too expensive for us.",
        final: true,
        start_ms: 4000,
        end_ms: 5500,
      },
      realClock.now(),
    );
    await pass(3000);
    expect(firstCards()).toHaveLength(1); // Card 1 was NEVER replaced!
    expect(model.seen).toHaveLength(1);
    expect(holds).toEqual([
      { cardId: card1.card_id, held: true, customerSaidMore: false },
      { cardId: card1.card_id, held: true, customerSaidMore: true },
    ]);

    // Agent ticks Got it -> Card 2 generates AT ONCE with ALL queued customer turns in {{turn.text}}
    const releaseAt = realClock.now();
    expect(s.gotIt(card1.card_id)).toBe(true);
    await pass(250);
    await s.drain();
    expect(firstCards()).toHaveLength(2);
    const card2 = firstCards()[1] as CardMessage;
    expect(card2.type).toBe("objection"); // highest-priority kind across queued turns!
    expect(turnTextOf(model.seen[1])).toBe(
      "We have twenty reps in Dubai. Honestly the price sounds too expensive for us.",
    );
    // Vertical, context brief, and transcript_last_60s flow normally on release-triggered cards
    expect(model.seen[1]?.system).toContain("Vertical: Zoho");
    expect(model.seen[1]?.system).toContain("CFO approves annual budgets.");
    expect(model.seen[1]?.messages[0]?.content).toContain("We have twenty reps in Dubai.");

    // Timing: R1 clock started at release (firstDeltaMs ~ 180 ms <= 1500 ms), holdWaitMs ~ 5000 ms
    const t2 = timings[1];
    expect(t2?.firstDeltaMs).toBe(180);
    expect(t2?.firstDeltaMs).toBeLessThanOrEqual(1500);
    expect(t2?.holdWaitMs).toBe(releaseAt - queuedAt);
    expect(holds).toEqual([
      { cardId: card1.card_id, held: true, customerSaidMore: false },
      { cardId: card1.card_id, held: true, customerSaidMore: true },
      { cardId: card1.card_id, held: false, customerSaidMore: false },
      { cardId: card2.card_id, held: true, customerSaidMore: false },
    ]);
    s.close();
  });

  it("counts release-triggered cards in CallSummary p50/p95 measured from release over LocalCallBridge", async () => {
    fakeTime();
    const model = new ScriptedLines(["SAY: First card.", "SAY: Second card."], 220);
    const { b, firstCards, holdMsgs, summary } = makeBridge(model);
    b.handle({ type: "start", scenario_id: null });
    b.handle({ type: "say", speaker: "customer", text: "Tell me about onboarding." });
    await pass(300);
    const c1 = firstCards()[0] as CardMessage;
    b.handle({ type: "say", speaker: "customer", text: "How fast can we go live?" });
    await pass(10_000); // agent waits 10 s before ticking Got it
    expect(firstCards()).toHaveLength(1);
    expect(holdMsgs().at(-1)).toEqual({
      type: "card_hold",
      card_id: c1.card_id,
      held: true,
      customer_said_more: true,
    });
    b.handle({ type: "got_it", card_id: c1.card_id });
    await pass(300);
    expect(firstCards()).toHaveLength(2);
    b.handle({ type: "end" });
    await pass(100);
    expect(summary()).toMatchObject({
      cards: 2,
      ai_cards: 2,
      p50_ms: 220,
      p95_ms: 220,
    });
  });

  it("updates held card id on late answer replacing a holding card while preserving queued turns", async () => {
    fakeTime();
    const model = new ScriptedLines(
      ["SAY: Yes, covered parking is included.", "SAY: Ask when they want to visit."],
      (idx) => (idx === 0 ? 2200 : 100),
    );
    const { s, firstCards, holds } = makeSession(model);
    s.onTranscript(
      { speaker: "customer", text: "Is parking included?", final: true, start_ms: 0, end_ms: 1000 },
      realClock.now(),
    );
    await pass(1500);
    const holdingCard = firstCards()[0] as CardMessage;
    expect(holdingCard.type).toBe("holding");
    expect(s.heldCardId).toBe(holdingCard.card_id);

    // Customer says more BEFORE the late answer arrives
    s.onTranscript(
      {
        speaker: "customer",
        text: "Can we visit tomorrow afternoon?",
        final: true,
        start_ms: 1600,
        end_ms: 2000,
      },
      realClock.now(),
    );
    // Late answer replaces the holding card of the same turn
    await pass(900);
    await s.drain();
    const lateCard = firstCards()[1] as CardMessage;
    expect(lateCard.source).toBe("ai");
    expect(s.heldCardId).toBe(lateCard.card_id);
    expect(holds.at(-1)).toEqual({
      cardId: lateCard.card_id,
      held: true,
      customerSaidMore: true,
    });

    // Old holding id is rejected; ticking the late answer's id releases the queued visit question
    expect(s.gotIt(holdingCard.card_id)).toBe(false);
    expect(s.gotIt(lateCard.card_id)).toBe(true);
    await pass(200);
    await s.drain();
    expect(firstCards()).toHaveLength(3);
    expect(turnTextOf(model.seen[1])).toBe("Can we visit tomorrow afternoon?");
    s.close();
  });

  it("aborts a pending late answer when the agent ticks Got it on the holding card", async () => {
    fakeTime();
    const model = new ScriptedLines(
      ["SAY: Too late answer.", "SAY: Answer for next turn."],
      (idx) => (idx === 0 ? 3000 : 100),
    );
    const { s, firstCards, escalations } = makeSession(model);
    s.onTranscript(
      { speaker: "customer", text: "Is parking included?", final: true, start_ms: 0, end_ms: 1000 },
      realClock.now(),
    );
    await pass(1500);
    const holdingCard = firstCards()[0] as CardMessage;
    expect(holdingCard.type).toBe("holding");
    s.onTranscript(
      {
        speaker: "customer",
        text: "What about the gym hours?",
        final: true,
        start_ms: 1600,
        end_ms: 2000,
      },
      realClock.now(),
    );
    expect(s.gotIt(holdingCard.card_id)).toBe(true);
    await pass(2500);
    await s.drain();
    // Only holdingCard + gym hours card emitted; stale late answer was aborted
    expect(firstCards()).toHaveLength(2);
    expect(firstCards()[1]?.delta).toContain("Answer for next turn.");
    // R2 step 4: the question the holding line promised to check still reaches the manager, once.
    expect(escalations).toEqual(["Is parking included?"]);
    s.close();
  });

  it("escalates the held question exactly once when Got it drops its pending late answer", async () => {
    fakeTime();
    const model = new ScriptedLines(["SAY: Too late answer.", "SAY: Next card."], (idx) =>
      idx === 0 ? 3000 : 100,
    );
    const { s, firstCards, escalations } = makeSession(model);
    s.onTranscript(
      { speaker: "customer", text: "Is parking included?", final: true, start_ms: 0, end_ms: 1000 },
      realClock.now(),
    );
    await pass(1500);
    const holdingCard = firstCards()[0] as CardMessage;
    expect(holdingCard.type).toBe("holding");
    // Nothing queued: the agent read the holding line and moved on.
    expect(s.gotIt(holdingCard.card_id)).toBe(true);
    await pass(6000);
    await s.drain();
    expect(firstCards()).toHaveLength(1);
    expect(escalations).toEqual(["Is parking included?"]);

    // The next customer end-of-turn triggers a card as before, measured from its own end.
    s.onTranscript(
      { speaker: "customer", text: "Is there a gym?", final: true, start_ms: 9000, end_ms: 9500 },
      realClock.now(),
    );
    await pass(300);
    await s.drain();
    expect(firstCards()).toHaveLength(2);
    expect(firstCards()[1]?.delta).toContain("Next card.");
    expect(escalations).toEqual(["Is parking included?"]);
    s.close();
  });

  it("does not escalate again when Got it follows a holding line that already escalated", async () => {
    fakeTime();
    const model = new ScriptedLines(["NO_SAFE_ANSWER"], 100);
    const { s, firstCards, escalations } = makeSession(model);
    s.onTranscript(
      { speaker: "customer", text: "Is parking included?", final: true, start_ms: 0, end_ms: 1000 },
      realClock.now(),
    );
    await pass(300);
    await s.drain();
    const holdingCard = firstCards()[0] as CardMessage;
    expect(holdingCard.type).toBe("holding");
    expect(escalations).toEqual(["Is parking included?"]);
    expect(s.gotIt(holdingCard.card_id)).toBe(true);
    await pass(100);
    expect(escalations).toEqual(["Is parking included?"]);
    s.close();
  });
});

describe("timeout release mode (D-165)", () => {
  it("auto-releases after card_release_seconds (10 s) and generates queued turn at once", async () => {
    fakeTime();
    const model = new ScriptedLines(["SAY: Card one.", "SAY: Card two."], 100);
    const { s, firstCards, timings, holds } = makeSession(model, {
      company: { card_release: "timeout", card_release_seconds: 10 },
    });
    s.onTranscript(
      {
        speaker: "customer",
        text: "We saw your website today.",
        final: true,
        start_ms: 0,
        end_ms: 500,
      },
      realClock.now(),
    );
    await pass(150);
    expect(firstCards()).toHaveLength(1);
    const c1 = firstCards()[0] as CardMessage;

    await pass(2000);
    s.onTranscript(
      {
        speaker: "customer",
        text: "What does it cost monthly?",
        final: true,
        start_ms: 2000,
        end_ms: 2500,
      },
      realClock.now(),
    );
    await pass(7800); // 9.8 s since Card 1 shown: still held
    expect(firstCards()).toHaveLength(1);

    await pass(350); // past 10 s: auto-released and Card 2 generated!
    await s.drain();
    expect(firstCards()).toHaveLength(2);
    expect(timings[1]?.firstDeltaMs).toBe(100);
    expect(timings[1]?.holdWaitMs).toBeGreaterThanOrEqual(7900);
    expect(holds.some((h) => h.cardId === c1.card_id && !h.held)).toBe(true);
    s.close();
  });

  it("clamps invalid card_release_seconds (5 -> 10 s, 200 -> 120 s, NaN -> 30 s)", async () => {
    fakeTime();
    // 5 -> clamped up to 10 s
    const low = makeSession(new ScriptedLines(["SAY: A.", "SAY: B."], 50), {
      company: { card_release: "timeout", card_release_seconds: 5 },
    });
    low.s.onTranscript(
      { speaker: "customer", text: "We need ten licenses.", final: true, start_ms: 0, end_ms: 500 },
      realClock.now(),
    );
    await pass(100);
    low.s.onTranscript(
      {
        speaker: "customer",
        text: "Is training included?",
        final: true,
        start_ms: 600,
        end_ms: 1000,
      },
      realClock.now(),
    );
    await pass(9500);
    expect(low.firstCards()).toHaveLength(1); // did NOT release at 5 s
    await pass(600);
    await low.s.drain();
    expect(low.firstCards()).toHaveLength(2); // released at 10 s
    low.s.close();

    // 200 -> clamped down to 120 s
    const high = makeSession(new ScriptedLines(["SAY: A.", "SAY: B."], 50), {
      company: { card_release: "timeout", card_release_seconds: 200 },
    });
    high.s.onTranscript(
      { speaker: "customer", text: "We need ten licenses.", final: true, start_ms: 0, end_ms: 500 },
      realClock.now(),
    );
    await pass(100);
    high.s.onTranscript(
      {
        speaker: "customer",
        text: "Is training included?",
        final: true,
        start_ms: 600,
        end_ms: 1000,
      },
      realClock.now(),
    );
    await pass(119_500);
    expect(high.firstCards()).toHaveLength(1);
    await pass(600);
    await high.s.drain();
    expect(high.firstCards()).toHaveLength(2); // released at 120 s, not 200 s
    high.s.close();

    // NaN -> falls back to default 30 s
    const bad = makeSession(new ScriptedLines(["SAY: A.", "SAY: B."], 50), {
      company: { card_release: "timeout", card_release_seconds: Number.NaN },
    });
    bad.s.onTranscript(
      { speaker: "customer", text: "We need ten licenses.", final: true, start_ms: 0, end_ms: 500 },
      realClock.now(),
    );
    await pass(100);
    bad.s.onTranscript(
      {
        speaker: "customer",
        text: "Is training included?",
        final: true,
        start_ms: 600,
        end_ms: 1000,
      },
      realClock.now(),
    );
    await pass(29_500);
    expect(bad.firstCards()).toHaveLength(1);
    await pass(600);
    await bad.s.drain();
    expect(bad.firstCards()).toHaveLength(2); // released at 30 s
    bad.s.close();
  });

  it("allows manual gotIt to release early before timeout without double-firing later", async () => {
    fakeTime();
    const model = new ScriptedLines(["SAY: One.", "SAY: Two."], 50);
    const { s, firstCards } = makeSession(model, {
      company: { card_release: "timeout", card_release_seconds: 30 },
    });
    s.onTranscript(
      {
        speaker: "customer",
        text: "We are looking at options.",
        final: true,
        start_ms: 0,
        end_ms: 500,
      },
      realClock.now(),
    );
    await pass(100);
    const c1 = firstCards()[0] as CardMessage;
    s.onTranscript(
      {
        speaker: "customer",
        text: "What about SLA support?",
        final: true,
        start_ms: 600,
        end_ms: 1000,
      },
      realClock.now(),
    );
    await pass(2000);
    expect(s.gotIt(c1.card_id)).toBe(true); // early manual release at 2 s
    await pass(100);
    await s.drain();
    expect(firstCards()).toHaveLength(2);
    // Advancing past the original 30 s timer does not emit anything extra
    await pass(35_000);
    expect(firstCards()).toHaveLength(2);
    s.close();
  });
});

describe("empty queue on release", () => {
  it("lets the next customer turn trigger immediately with holdWaitMs === 0", async () => {
    fakeTime();
    const model = new ScriptedLines(["SAY: Card one.", "SAY: Card two."], 100);
    const { s, firstCards, timings } = makeSession(model);
    expect(s.gotIt()).toBe(false); // nothing held yet

    s.onTranscript(
      {
        speaker: "customer",
        text: "We want to migrate soon.",
        final: true,
        start_ms: 0,
        end_ms: 500,
      },
      realClock.now(),
    );
    await pass(150);
    await s.drain();
    const c1 = firstCards()[0] as CardMessage;
    // Release with NO queued turns
    expect(s.gotIt(c1.card_id)).toBe(true);
    expect(s.heldCardId).toBeNull();

    // Next customer turn arrives later and triggers immediately with holdWaitMs === 0
    await pass(5000);
    s.onTranscript(
      {
        speaker: "customer",
        text: "Does onboarding include data import?",
        final: true,
        start_ms: 5500,
        end_ms: 6500,
      },
      realClock.now(),
    );
    await pass(150);
    await s.drain();
    expect(firstCards()).toHaveLength(2);
    expect(timings[1]?.holdWaitMs).toBe(0);
    expect(timings[1]?.firstDeltaMs).toBe(100);
    s.close();
  });
});

describe("Regenerate while held (D-159 + D-165)", () => {
  it("finishes even when customer speaks more, updates held card id, preserves queue, and stays out of p95", async () => {
    fakeTime();
    const model = new ScriptedLines(
      ["SAY: Ask their go-live month.", "SAY: Offer a two-week pilot.", "SAY: Answer pricing."],
      (idx) => (idx === 1 ? 300 : 120),
    );
    const { b, firstCards, holdMsgs, summary } = makeBridge(model);
    b.handle({ type: "start", scenario_id: null });
    b.handle({ type: "say", speaker: "customer", text: "When could we start?" });
    await pass(180);
    const c1 = firstCards()[0] as CardMessage;

    // Trigger Regenerate while c1 is held
    b.handle({ type: "regenerate", card_id: c1.card_id });
    await pass(100);
    // Customer speaks while Regenerate is in-flight -> queued, does NOT abort Regenerate!
    b.handle({ type: "say", speaker: "customer", text: "What does the enterprise tier cost?" });
    await pass(260);
    // Regenerate finished and updated the held card id to c2 with customer_said_more: true
    expect(firstCards()).toHaveLength(2);
    const c2 = firstCards()[1] as CardMessage;
    expect(c2.card_id).not.toBe(c1.card_id);
    expect(holdMsgs().at(-1)).toEqual({
      type: "card_hold",
      card_id: c2.card_id,
      held: true,
      customer_said_more: true,
    });

    // Ticking c1 (superseded) does nothing; ticking c2 releases the queued pricing turn!
    b.handle({ type: "got_it", card_id: c1.card_id });
    await pass(200);
    expect(firstCards()).toHaveLength(2);

    b.handle({ type: "got_it", card_id: c2.card_id });
    await pass(200);
    expect(firstCards()).toHaveLength(3);
    expect(turnTextOf(model.seen[2])).toBe("What does the enterprise tier cost?");

    // Regenerated card (300 ms) stays OUT of p95 -> p95 reflects only c1 & c3 (120 ms)!
    b.handle({ type: "end" });
    await pass(100);
    expect(summary()).toMatchObject({ cards: 3, ai_cards: 3, p50_ms: 120, p95_ms: 120 });
  });

  it("aborts an in-flight Regenerate when the agent ticks Got it", async () => {
    fakeTime();
    const model = new ScriptedLines(["SAY: First.", "SAY: Slow regen."], (idx) =>
      idx === 1 ? 400 : 50,
    );
    const { s, firstCards } = makeSession(model);
    s.onTranscript(
      { speaker: "customer", text: "When can we start?", final: true, start_ms: 0, end_ms: 500 },
      realClock.now(),
    );
    await pass(100);
    const c1 = firstCards()[0] as CardMessage;
    const regen = s.regenerate(c1.card_id);
    await pass(100);
    expect(s.gotIt(c1.card_id)).toBe(true);
    await pass(400);
    expect(await regen).toBe("skip");
    expect(firstCards()).toHaveLength(1);
    s.close();
  });
});

describe("pace + hold interplay (D-159 + D-165)", () => {
  it("CardDwell.release() clears shown so the next card displays immediately without waiting", async () => {
    fakeTime();
    const shown: string[] = [];
    const dwell = new CardDwell({
      clock: realClock,
      minCardMs: () => 9000,
      emit: (c) => shown.push(c.card_id),
    });
    const mk = (id: string, turnId: string): CardMessage => ({
      v: 1,
      card_id: id,
      call_id: "00000000-0000-4000-8000-000000000000",
      turn_id: turnId,
      seq: 0,
      type: "answer",
      source: "ai",
      presentation: "say",
      label: null,
      delta: id,
      done: true,
      timing: null,
    });
    dwell.push(mk("c1", "t1"));
    await pass(500);
    dwell.release();
    dwell.push(mk("c2", "t2"));
    expect(shown).toEqual(["c1", "c2"]);
    dwell.close();
  });

  it("timeout mode respects dynamic mid-hold pace increase when min_card_ms exceeds card_release_seconds", async () => {
    fakeTime();
    let dwellMs = 0;
    const model = new ScriptedLines(["SAY: Card one.", "SAY: Card two."], 50);
    const { s, firstCards } = makeSession(model, {
      company: { card_release: "timeout", card_release_seconds: 10 },
      minDwellMs: () => dwellMs,
    });
    s.onTranscript(
      { speaker: "customer", text: "We have ten offices.", final: true, start_ms: 0, end_ms: 500 },
      realClock.now(),
    );
    await pass(100);
    expect(firstCards()).toHaveLength(1);
    s.onTranscript(
      {
        speaker: "customer",
        text: "What about support hours?",
        final: true,
        start_ms: 600,
        end_ms: 1000,
      },
      realClock.now(),
    );
    // Agent increases dwell to 13 s mid-hold (longer than 10 s timeout)
    await pass(4000);
    dwellMs = 13_000;
    await pass(6500); // 10.5 s since Card 1 shown: still held because dwell is 13 s
    expect(firstCards()).toHaveLength(1);
    await pass(2600); // past 13 s: now releases!
    await s.drain();
    expect(firstCards()).toHaveLength(2);
    s.close();
  });

  it("logs both paceWaitMs and holdWaitMs when spoken turns queue at pace step 5", async () => {
    fakeTime();
    const sockRef: {
      current: (SocketLike & { emit: (m: unknown) => void; open: () => void }) | null;
    } = { current: null };
    const msgs: DemoServerMessage[] = [];
    const model = new ScriptedLines(["SAY: First.", "SAY: Second."], 100);
    const baseRuntime = buildRuntime({
      ...bundle,
      keys: { GROQ_API_KEY: "k" },
      key_status: { ASSEMBLYAI_API_KEY: 1 },
    });
    const localCall = new LocalCall({
      runtime: {
        ...baseRuntime,
        router: new ModelRouter(
          { suggest: { provider: "fake", model: "scripted" } },
          () => model,
          realClock,
        ),
        company: { ...baseRuntime.company, ai_answers_allowed: true, card_release: "got_it" },
        playbook: new PlaybookIndex([]),
      },
      send: (m) => msgs.push(DemoServerMessage.parse(m)),
      tokens: async () => ({ token: "t", param: "token" }),
      socketFactory: () => {
        const s = {
          readyState: 0,
          binaryType: "",
          onopen: null as ((ev: unknown) => void) | null,
          onclose: null as ((ev: { code?: number; reason?: string }) => void) | null,
          onerror: null,
          onmessage: null as ((ev: { data: unknown }) => void) | null,
          send(d: string | ArrayBuffer) {
            if (typeof d === "string" && d.includes("Terminate")) s.emit({ type: "Termination" });
          },
          close() {},
          emit(m: unknown) {
            s.onmessage?.({ data: JSON.stringify(m) });
          },
          open() {
            s.readyState = 1;
            s.onopen?.({});
          },
        };
        sockRef.current = s;
        return s;
      },
      paceStep: 5,
    });
    localCall.begin();
    const started = localCall.audioStart();
    await pass(0);
    sockRef.current?.open();
    await started;

    const push = (ms: number, amp: number) => {
      for (let i = 0; i < ms / FRAME_MS; i += 1) {
        localCall.audioFrame(new Int16Array(320).fill(amp).buffer);
      }
    };
    const emitFinal = (text: string, start: number) => {
      sockRef.current?.emit({
        type: "Turn",
        transcript: text,
        end_of_turn: true,
        turn_is_formatted: true,
        words: [{ start, end: start + 300 }],
      });
    };

    push(400, 4000);
    push(1200, 0);
    emitFinal("We have thirty sales reps.", 100);
    await pass(200);
    const c1 = msgs.find((m) => m.type === "card" && m.card.seq === 0);
    if (c1?.type !== "card") throw new Error("expected first card");

    push(400, 4000);
    push(1200, 0);
    emitFinal("Do you integrate with Zoho?", 5000);
    await pass(3000);
    localCall.gotIt(c1.card.card_id);
    await pass(200);

    expect(localCall.cardTimings).toHaveLength(2);
    expect(localCall.cardTimings[1]?.paceStep).toBe(5);
    expect(localCall.cardTimings[1]?.paceWaitMs).toBe(840);
    expect(localCall.cardTimings[1]?.holdWaitMs).toBeGreaterThanOrEqual(3000);
    // Make sure DEFAULT_PACE step 5 dwell (9000 ms) was bypassed by explicit gotIt
    expect(DEFAULT_PACE.steps[4]?.min_card_ms).toBe(9000);
    expect(localCall.cardTimings[1]?.dwellMs).toBeUndefined();
    await localCall.end();
  });
});

describe("half-finished sentence guard and stiff openers (D-165 & D-166)", () => {
  it.each([
    // Trailing ellipsis & open clause punctuation
    ["if you could...", true],
    ["Wait…", true],
    ["We need something fast,", true],
    ["السعر غالي شوي،", true],
    ["Wait —", true],
    ["Let me think –", true],
    ["Here is what we need:", true],
    ["First part;", true],
    ["half-", true],
    // Trailing English connectors, prepositions, determiners, fillers
    ["We need 20 seats and", true],
    ["I like it so", true],
    ["We are waiting because", true],
    ["We need integration with", true],
    ["Tell me about the", true],
    ["We want to", true],
    ["We are going to", true],
    ["I would like to", true],
    ["Well um", true],
    ["Hold on uh", true],
    // Trailing incomplete conditionals, modals & auxiliaries without ?/؟
    ["if you could", true],
    ["if we could", true],
    ["if you can", true],
    ["if we can", true],
    ["I was wondering if you could", true],
    ["The price is", true],
    ["They were", true],
    ["We will", true],
    ["You should", true],
    ["We must", true],
    ["What we did", true],
    // Arabic connectors and incomplete particles
    ["السعر مناسب بس", true],
    ["أبي النظام عشان", true],
    ["نحتاج العرض لكن", true],
    ["بصراحة مهم لأن", true],
    ["أبي العرض لو ممكن", true],
    ["أبي العرض إذا ممكن", true],
    ["أبي العرض اذا ممكن.", true],
    ["أبي العرض لَو مُمْكِن", true],
    ["الربط مع", true],
    ["التأخير بسبب", true],
    ["عندنا فرع في", true],
    // Complete sentences and questions MUST return false
    ["Can we do that?", false],
    ["Is there parking?", false],
    ["What would you tell her?", false],
    ["That sounds expensive.", false],
    ["We saw your ad.", false],
    ["The budget is 500.", false],
    ["We want to launch in 2027.", false],
    ["كم السعر؟", false],
    ["السعر غالي شوي.", false],
    ["", false],
  ])("isHalfFinishedSentence(%j) -> %s", (text, expected) => {
    expect(isHalfFinishedSentence(text)).toBe(expected);
  });

  it("buffers half-finished EN and AR turns (no card) and stitches them onto the real end of turn", async () => {
    const model = new ScriptedLines([
      "SAY: Confirm Zoho sync for 20 seats.",
      "SAY: Offer the custom quote.",
      "SAY: نرسل العرض اليوم.",
    ]);
    const { s, firstCards } = makeSession(model);

    // EN connector "and" -> no card
    expect(
      s.onTranscript(
        {
          speaker: "customer",
          text: "We need 20 seats and",
          final: true,
          start_ms: 0,
          end_ms: 1000,
        },
        1000,
      ),
    ).toBeNull();
    await s.drain();
    expect(firstCards()).toHaveLength(0);

    // Real end of turn -> stitches fragment into promptText!
    s.onTranscript(
      { speaker: "customer", text: "Zoho CRM sync.", final: true, start_ms: 1500, end_ms: 2500 },
      2500,
    );
    await s.drain();
    expect(firstCards()).toHaveLength(1);
    expect(turnTextOf(model.seen[0])).toBe("We need 20 seats and Zoho CRM sync.");
    s.gotIt();

    // Incomplete conditional "if you could..." + "if you could" -> buffered until real end
    expect(
      s.onTranscript(
        {
          speaker: "customer",
          text: "I was wondering if you could...",
          final: true,
          start_ms: 3000,
          end_ms: 4000,
        },
        4000,
      ),
    ).toBeNull();
    expect(
      s.onTranscript(
        { speaker: "customer", text: "if you could", final: true, start_ms: 4200, end_ms: 4800 },
        4800,
      ),
    ).toBeNull();
    await s.drain();
    expect(firstCards()).toHaveLength(1);
    s.onTranscript(
      {
        speaker: "customer",
        text: "send us the annual pricing breakdown.",
        final: true,
        start_ms: 5000,
        end_ms: 6000,
      },
      6000,
    );
    await s.drain();
    expect(firstCards()).toHaveLength(2);
    expect(turnTextOf(model.seen[1])).toBe(
      "I was wondering if you could... if you could send us the annual pricing breakdown.",
    );
    s.gotIt();

    // Arabic "عشان" and "لو ممكن" -> buffered until finished
    expect(
      s.onTranscript(
        { speaker: "customer", text: "أبي العرض عشان", final: true, start_ms: 7000, end_ms: 8000 },
        8000,
      ),
    ).toBeNull();
    expect(
      s.onTranscript(
        { speaker: "customer", text: "لو ممكن", final: true, start_ms: 8200, end_ms: 8800 },
        8800,
      ),
    ).toBeNull();
    await s.drain();
    expect(firstCards()).toHaveLength(2);
    s.onTranscript(
      {
        speaker: "customer",
        text: "نراجع الميزانية مع المدير.",
        final: true,
        start_ms: 9000,
        end_ms: 10_000,
      },
      10_000,
    );
    await s.drain();
    expect(firstCards()).toHaveLength(3);
    expect(turnTextOf(model.seen[2])).toBe("أبي العرض عشان لو ممكن نراجع الميزانية مع المدير.");
    s.close();
  });

  it("drops stale half-finished fragments (>15 s gap) and holds half-finished queued turns on release", async () => {
    const model = new ScriptedLines(["SAY: Card one.", "SAY: Card two."]);
    const { s, firstCards } = makeSession(model);

    // Fragment at t=1 s, then unrelated turn at t=25 s (> 15 s gap) -> stale fragment dropped
    s.onTranscript(
      {
        speaker: "customer",
        text: "We started talking about",
        final: true,
        start_ms: 0,
        end_ms: 1000,
      },
      1000,
    );
    s.onTranscript(
      {
        speaker: "customer",
        text: "What is your onboarding timeline?",
        final: true,
        start_ms: 25_000,
        end_ms: 26_000,
      },
      26_000,
    );
    await s.drain();
    expect(turnTextOf(model.seen[0])).toBe("What is your onboarding timeline?");

    // While Card 1 is held, customer says only a half-finished turn -> on release, stays buffered (NO card!)
    s.onTranscript(
      {
        speaker: "customer",
        text: "We also need because",
        final: true,
        start_ms: 27_000,
        end_ms: 28_000,
      },
      28_000,
    );
    s.gotIt();
    await s.drain();
    expect(firstCards()).toHaveLength(1); // waited for the real end of turn!

    // Customer finishes the sentence -> stitches and emits Card 2
    s.onTranscript(
      {
        speaker: "customer",
        text: "our Riyadh branch launches next month.",
        final: true,
        start_ms: 29_000,
        end_ms: 30_000,
      },
      30_000,
    );
    await s.drain();
    expect(firstCards()).toHaveLength(2);
    expect(turnTextOf(model.seen[1])).toBe(
      "We also need because our Riyadh branch launches next month.",
    );
    s.close();
  });

  it("matches playbook via combined fallback when a FAQ question is split across a fragment", async () => {
    const model = new ScriptedLines(["SAY: Fallback AI."]);
    const { s, firstCards } = makeSession(model, {
      playbook: new PlaybookIndex(bundle.playbook),
    });
    s.onTranscript(
      { speaker: "customer", text: "What is the", final: true, start_ms: 0, end_ms: 800 },
      800,
    );
    s.onTranscript(
      { speaker: "customer", text: "payment plan?", final: true, start_ms: 1000, end_ms: 1600 },
      1600,
    );
    await s.drain();
    expect(firstCards()).toHaveLength(1);
    expect(firstCards()[0]?.source).toBe("playbook");
    expect(model.seen).toHaveLength(0);
    s.close();
  });

  it("strips new stiff EN/AR openers while keeping MAX_CARD_WORDS at 18", () => {
    expect(MAX_CARD_WORDS).toBe(18);
    for (const opener of [
      "Good question",
      "As an AI",
      "I hope this helps",
      "Certainly",
      "Kindly",
      "I appreciate",
      "سؤال ممتاز",
      "بصفتي ذكاءً اصطناعياً",
      "بكل تأكيد",
    ]) {
      expect(DEFAULT_BANNED_OPENERS).toContain(opener);
      const res = stripBannedOpener(`${opener}, share the pricing sheet.`);
      expect(res.stripped).toBe(true);
      expect(res.cleaned).toBe("Share the pricing sheet.");
    }
  });
});

describe("customer-only triggering (R4)", () => {
  it("agent turns never trigger cards, never queue into hold, and never flip customerSaidMore", async () => {
    const model = new ScriptedLines(["SAY: First card.", "SAY: Second card."]);
    const { s, firstCards, holds } = makeSession(model);

    // Agent speaks before any customer turn -> 0 cards
    expect(
      s.onTranscript(
        {
          speaker: "agent",
          text: "What's the payment plan and can we discount it?",
          final: true,
          start_ms: 0,
          end_ms: 1000,
        },
        1000,
      ),
    ).toBeNull();
    await s.drain();
    expect(firstCards()).toHaveLength(0);

    // Customer speaks -> Card 1 held
    s.onTranscript(
      {
        speaker: "customer",
        text: "Tell me about pricing.",
        final: true,
        start_ms: 2000,
        end_ms: 3000,
      },
      3000,
    );
    await s.drain();
    const c1 = firstCards()[0] as CardMessage;
    expect(holds).toEqual([{ cardId: c1.card_id, held: true, customerSaidMore: false }]);

    // Agent speaks multiple times while held -> never flips customerSaidMore, never queues
    s.onTranscript(
      {
        speaker: "agent",
        text: "Our annual tier is forty nine dollars per seat.",
        final: true,
        start_ms: 3500,
        end_ms: 4500,
      },
      4500,
    );
    s.onTranscript(
      {
        speaker: "agent",
        text: "Do you want me to send the proposal?",
        final: true,
        start_ms: 5000,
        end_ms: 6000,
      },
      6000,
    );
    expect(holds).toEqual([{ cardId: c1.card_id, held: true, customerSaidMore: false }]);

    // Ticking Got it releases cleanly with an empty queue -> no card generated from agent speech!
    expect(s.gotIt(c1.card_id)).toBe(true);
    await s.drain();
    expect(firstCards()).toHaveLength(1);
    expect(model.seen).toHaveLength(1);
    s.close();
  });

  it("never holds agent_policy_watch warning cards or blocks customer cards behind them", async () => {
    const model = new ScriptedLines(["SAY: Offer standard pricing."]);
    const { s, firstCards, holds } = makeSession(model, {
      company: {
        dna_fields: {
          product_offer: "",
          target_buyer_icp: "",
          differentiators_proof: "",
          pricing_terms_bounds: "",
          never_promise_rules: "Never promise custom SLA credits.",
          default_call_goal: "",
          legacy_migrated_context: "",
        },
      },
    });
    // Agent violates never_promise_rules -> policy_watch warning card emits, NEVER holds!
    s.onTranscript(
      {
        speaker: "agent",
        text: "We guarantee custom SLA credits if downtime happens.",
        final: true,
        start_ms: 0,
        end_ms: 1000,
      },
      1000,
    );
    await s.drain();
    expect(firstCards().some((c) => c.type === "warning")).toBe(true);
    expect(s.heldCardId).toBeNull();
    expect(holds).toEqual([]);

    // Customer question immediately triggers a card without needing Got it on the warning
    s.onTranscript(
      {
        speaker: "customer",
        text: "What is your standard price?",
        final: true,
        start_ms: 2000,
        end_ms: 3000,
      },
      3000,
    );
    await s.drain();
    expect(firstCards().some((c) => c.source === "ai")).toBe(true);
    s.close();
  });
});

describe("rotated natural holding lines (D-166)", () => {
  const EN_VARIANTS = [
    "I'm not sure. Let me check and tell you.",
    "I don't know that yet. I'll check and tell you.",
    "Let me check with my team and tell you right after.",
    "I want to get that right. Let me check and tell you.",
  ];
  const AR_VARIANTS = [
    "ما أنا متأكد. خلّني أتأكد وأرجع لك.",
    "ما عندي الجواب الحين. بشيك وأخبرك.",
    "خلّني أراجع الفريق وأعطيك الجواب الأكيد.",
    "أبي أعطيك جواب دقيق. بشيك وأرجع لك اليوم.",
  ];

  it("rotates sequentially across configured EN and AR holding_lines variants and never uses canned stiff phrasing", async () => {
    const model = new ScriptedLines(["NO_SAFE_ANSWER"]);
    const enSession = makeSession(model, {
      company: {
        card_language: "en",
        holding_line: {},
        holding_lines: { en: EN_VARIANTS, ar: AR_VARIANTS },
      },
    });
    const questions = [
      "Do you allow pets?",
      "Can we pay in crypto?",
      "Is rooftop helipad access open?",
      "Do you support custom COBOL plugins?",
      "Can we get a 99.9999% uptime guarantee?",
    ];
    for (let i = 0; i < questions.length; i += 1) {
      enSession.s.onTranscript(
        {
          speaker: "customer",
          text: questions[i] as string,
          final: true,
          start_ms: i * 2000,
          end_ms: i * 2000 + 500,
        },
        i * 2000 + 500,
      );
      await enSession.s.drain();
      enSession.s.gotIt();
    }
    const enTexts = enSession.firstCards().map((c) => enSession.fullText(c.card_id));
    expect(enTexts).toEqual([...EN_VARIANTS, EN_VARIANTS[0]]);
    for (const t of enTexts) {
      expect(t).not.toMatch(/Good question|Let me confirm/i);
    }

    const arSession = makeSession(new ScriptedLines(["NO_SAFE_ANSWER"]), {
      company: {
        card_language: "ar",
        holding_line: {},
        holding_lines: { en: EN_VARIANTS, ar: AR_VARIANTS },
      },
    });
    for (let i = 0; i < 3; i += 1) {
      arSession.s.onTranscript(
        {
          speaker: "customer",
          text: `هل يوجد ضمان مخصص رقم ${i + 1}؟`,
          final: true,
          start_ms: i * 2000,
          end_ms: i * 2000 + 500,
        },
        i * 2000 + 500,
      );
      await arSession.s.drain();
      arSession.s.gotIt();
    }
    const arTexts = arSession.firstCards().map((c) => arSession.fullText(c.card_id));
    expect(arTexts).toEqual(AR_VARIANTS.slice(0, 3));
  });

  it("falls back cleanly to built-in natural EN/AR lines when company holding_lines and holding_line are empty", async () => {
    const en = makeSession(new ScriptedLines(["NO_SAFE_ANSWER"]), {
      company: { card_language: "en", holding_line: {}, holding_lines: undefined },
    });
    en.s.onTranscript(
      { speaker: "customer", text: "Do you allow pets?", final: true, start_ms: 0, end_ms: 500 },
      500,
    );
    await en.s.drain();
    expect(en.fullText(en.firstCards()[0]?.card_id ?? "")).toBe(
      "I'm not sure. Let me check and tell you.",
    );

    const ar = makeSession(new ScriptedLines(["NO_SAFE_ANSWER"]), {
      company: { card_language: "ar", holding_line: {}, holding_lines: undefined },
    });
    ar.s.onTranscript(
      { speaker: "customer", text: "هل يوجد خصم خاص؟", final: true, start_ms: 0, end_ms: 500 },
      500,
    );
    await ar.s.drain();
    expect(ar.fullText(ar.firstCards()[0]?.card_id ?? "")).toBe(
      "ما أنا متأكد. خلّني أتأكد وأرجع لك.",
    );

    // Unknown language falls back to EN configured variants or built-in EN default
    const fr = makeSession(new ScriptedLines(["NO_SAFE_ANSWER"]), {
      company: {
        card_language: "fr",
        holding_line: {},
        holding_lines: { en: ["Let me check and get right back to you."] },
      },
    });
    fr.s.onTranscript(
      { speaker: "customer", text: "Est-ce possible?", final: true, start_ms: 0, end_ms: 500 },
      500,
    );
    await fr.s.drain();
    expect(fr.fullText(fr.firstCards()[0]?.card_id ?? "")).toBe(
      "Let me check and get right back to you.",
    );
  });
});
