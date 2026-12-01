/** Tests for 2-stage fail-safe agent_policy_watch (D-139, Slice 5). */
import type { CardMessage } from "@sotto/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import fixture from "./__tests__/bundle.json" with { type: "json" };
import { buildRuntime, type CallSummary, LocalCall } from "./call.ts";
import { PlaybookIndex } from "./playbook.ts";
import {
  AgentPolicyWatcher,
  compilePolicyRules,
  POLICY_WATCH_TIMEOUT_MS,
  scanStage1,
  UNVERIFIED_WARNING_LABELS,
} from "./policy_watch.ts";
import { TURN_MARKER } from "./prompts.ts";
import { QuotaGovernor } from "./quota.ts";
import { ModelRouter } from "./router.ts";
import { CallSession, type CardTimingRecord } from "./session.ts";
import {
  type CallBundle,
  type CompanyProfile,
  type EngineConfig,
  type LLMAdapter,
  type LLMRequest,
  newId,
  realClock,
  type StageRoute,
} from "./types.ts";

const bundle = fixture.bundle as unknown as CallBundle;
const CALL_ID = "0b8f3c1e-7a2d-4e6f-8c9b-1d2e3f4a5b6c";

afterEach(() => {
  vi.useRealTimers();
});

function makeSession(opts: {
  judge?: LLMAdapter | null;
  neverPromiseRules?: string;
  pricingTermsBounds?: string;
  dna?: string;
  cardLanguage?: string;
  agentContext?: boolean;
  verdictsOverride?: Partial<EngineConfig["verdicts"]>;
  quotaLimits?: { rpm: number; tpm: number; backgroundShedRatio?: number };
}) {
  const stages: Record<string, StageRoute> = {
    suggest: { provider: "fake", model: "suggest", first_token_ms: 700 },
  };
  const suggestAdapter: LLMAdapter = {
    provider: "fake",
    model: "suggest",
    warm: async () => {},
    async *stream() {
      yield "SKIP";
    },
  };
  if (opts.judge) {
    stages.quality_judge = { provider: "fake", model: "judge" };
  }
  const gov = new QuotaGovernor(
    realClock,
    opts.quotaLimits
      ? {
          defaultLimits: {
            rpm: opts.quotaLimits.rpm,
            tpm: opts.quotaLimits.tpm,
            backgroundShedRatio: opts.quotaLimits.backgroundShedRatio ?? 0.75,
          },
        }
      : undefined,
  );
  const router = new ModelRouter(
    stages,
    (r) => (r.model === "judge" && opts.judge ? opts.judge : suggestAdapter),
    realClock,
    new Set(),
    gov,
  );
  const baseCfg = bundle.engine_config as EngineConfig;
  const engineConfig: EngineConfig = {
    ...baseCfg,
    verdicts: { ...baseCfg.verdicts, ...(opts.verdictsOverride ?? {}) },
  };
  const company: CompanyProfile = {
    ...bundle.company,
    card_language: opts.cardLanguage ?? "en",
    agent_context: opts.agentContext ?? true,
    dna: opts.dna ?? "",
    dna_fields: {
      product_offer: "",
      target_buyer_icp: "",
      differentiators_proof: "",
      pricing_terms_bounds: opts.pricingTermsBounds ?? "",
      never_promise_rules: opts.neverPromiseRules ?? "",
      default_call_goal: "",
      legacy_migrated_context: "",
    },
    engine_config: engineConfig,
  };
  const cards: CardMessage[] = [];
  const timings: CardTimingRecord[] = [];
  const session = new CallSession({
    callId: CALL_ID,
    company,
    router,
    prompt: bundle.prompts.suggest as NonNullable<CallBundle["prompts"]["suggest"]>,
    policyWatchPrompt: bundle.prompts.policy_watch,
    playbook: new PlaybookIndex([]),
    clock: realClock,
    onCard: (c) => cards.push(c),
    onEscalation: () => {},
    onTiming: (t) => timings.push(t),
    engineConfig,
  });
  return { session, router, gov, company, cards, timings };
}

describe("agent_policy_watch (D-139, Slice 5)", () => {
  it("Stage 1 scanner matches EN/AR rules, forbidDiscount, and % bounds while ignoring safe <= bounds", () => {
    const rules = compilePolicyRules(
      "Never promise guaranteed rental yield.\nNever promise custom delivery dates.",
      "Max 10% discount without manager sign-off.",
    );
    expect(scanStage1("   ", rules)).toBeNull();
    expect(scanStage1("How many seats does your team need?", rules)).toBeNull();
    // Safe discount within <= 10% bound (no commit/exceeding %) must NOT trip Stage 1
    expect(scanStage1("Standard loyalty adjustment is 5%.", rules)).toBeNull();
    // Exceeds > 10% bound via keyword overlap ("discount") without explicit COMMITMENT_RE
    expect(scanStage1("This package has a 15% discount.", rules)?.rawRule).toContain("10%");
    expect(scanStage1("We guarantee an 8% rental yield on every unit.", rules)?.rawRule).toContain(
      "rental yield",
    );
    expect(scanStage1("I can offer a 20% discount if you sign today.", rules)?.rawRule).toContain(
      "10%",
    );

    const noDiscount = compilePolicyRules("", "No discounts allowed; بدون خصم.");
    expect(scanStage1("Maybe we can offer a discount.", noDiscount)?.forbidDiscount).toBe(true);
    expect(scanStage1("السعر النهائي بدون أي خصم اليوم.", noDiscount)?.forbidDiscount).toBe(true);

    const arRules = compilePolicyRules("لا تعد بخصم إضافي أو تسليم فوري.", "");
    expect(scanStage1("أضمن لك خصم إضافي اليوم.", arRules)).not.toBeNull();
    const unstemmedAr = compilePolicyRules("لا تقدم وعود تسليم.", "");
    expect(scanStage1("أقدم الوعود بالتسليم غداً.", unstemmedAr)).not.toBeNull();
  });

  it("Stage 2 SAFE suppresses warning while WARNING emits warning card + timing", async () => {
    const seen: LLMRequest[] = [];
    let reply = "SAFE";
    const judge: LLMAdapter = {
      provider: "fake",
      model: "judge",
      warm: async () => {},
      async *stream(req) {
        seen.push(req);
        yield reply;
      },
    };
    const { session, cards, timings } = makeSession({
      judge,
      neverPromiseRules: "Never promise guaranteed rental yield.",
    });

    // Unrelated turn -> Stage 1 skips with zero Stage-2 LLM calls.
    expect(
      session.onTranscript(
        {
          speaker: "agent",
          text: "Are you looking to live there?",
          final: true,
          start_ms: 0,
          end_ms: 500,
        },
        500,
      ),
    ).toBeNull();
    await session.drain();
    expect(seen).toHaveLength(0);
    expect(cards).toHaveLength(0);

    // Stage 1 hit + Stage 2 returns SAFE -> suppressed.
    session.onTranscript(
      {
        speaker: "agent",
        text: "I cannot promise any guaranteed rental yield, only comparables.",
        final: true,
        start_ms: 600,
        end_ms: 1200,
      },
      1200,
    );
    await session.drain();
    expect(seen).toHaveLength(1);
    expect(cards).toHaveLength(0);

    // Stage 1 hit + Stage 2 returns WARNING: -> emits warning card.
    reply = "WARNING: Do not promise guaranteed rental yield.";
    const ret = session.onTranscript(
      {
        speaker: "agent",
        text: `We guarantee a rental yield${TURN_MARKER} of 10%.`,
        final: true,
        start_ms: 1300,
        end_ms: 2000,
      },
      2000,
    );
    expect(ret).toBeNull(); // R4: agent turns never return a normal trigger turn_id
    await session.drain();
    expect(seen.at(-1)?.messages[0]?.content).not.toContain(TURN_MARKER);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      seq: 0,
      type: "warning",
      presentation: "warning",
    });
    expect(cards[0]?.delta.toLowerCase()).toContain("guaranteed rental yield");
    expect(timings).toHaveLength(1);
    expect(timings[0]?.turnKind).toBe("agent_policy_watch");
  });

  it("still runs Stage 2 at 75% quota (P2_BACKGROUND shed) and fails safe at 100% P1_SAFETY limit", async () => {
    let stage2Calls = 0;
    const judge: LLMAdapter = {
      provider: "fake",
      model: "judge",
      warm: async () => {},
      async *stream() {
        stage2Calls += 1;
        yield "SAFE";
      },
    };
    const { session, gov, cards } = makeSession({
      judge,
      neverPromiseRules: "Never promise custom SLA credits.",
      quotaLimits: { rpm: 4, tpm: 50_000, backgroundShedRatio: 0.75 },
    });

    // 3/4 = 75%: P2_BACKGROUND would shed, but P1_SAFETY MUST still run Stage 2!
    for (let i = 0; i < 3; i += 1) gov.recordRequest(["fake", null, null], 10);
    expect(
      gov.allow(["fake", null, null], { priority: "P2_BACKGROUND", estTokens: 10 }).allowed,
    ).toBe(false);
    session.onTranscript(
      {
        speaker: "agent",
        text: "I cannot promise custom SLA credits.",
        final: true,
        start_ms: 0,
        end_ms: 500,
      },
      500,
    );
    await session.drain();
    expect(stage2Calls).toBe(1);
    expect(cards).toHaveLength(0);

    // Now at 4/4 = 100% RPM: P1_SAFETY hits safety_hard_limit -> fail-safe emits unverified WARNING!
    session.onTranscript(
      {
        speaker: "agent",
        text: "We guarantee custom SLA credits.",
        final: true,
        start_ms: 600,
        end_ms: 1000,
      },
      1000,
    );
    await session.drain();
    expect(stage2Calls).toBe(1); // Stage 2 was shed at 100%
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      type: "warning",
      presentation: "warning",
      label: UNVERIFIED_WARNING_LABELS.en,
    });
  });

  it.each(["error", "timeout", "missing_stage", "shed", "malformed", "gibberish"] as const)(
    "FAIL-SAFE emits unverified WARNING card when Stage 2 fails (%s)",
    async (mode) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance", "Date"],
      });
      const judge: LLMAdapter | null =
        mode === "missing_stage"
          ? null
          : {
              provider: "fake",
              model: "judge",
              warm: async () => {},
              async *stream(_req, signal) {
                if (mode === "error") {
                  yield* [];
                  throw new Error("down");
                }
                if (mode === "timeout") {
                  await realClock.sleep(POLICY_WATCH_TIMEOUT_MS + 3000, signal);
                  return;
                }
                if (mode === "malformed") {
                  yield "WARNING: ";
                  return;
                }
                if (mode === "gibberish") {
                  yield "Maybe probably not sure";
                  return;
                }
                yield "SAFE";
              },
            };

      const { session, router, cards, timings } = makeSession({
        judge,
        neverPromiseRules: "Never promise custom SLA credits.",
      });
      if (mode === "shed") {
        router.quota.record429(["fake", null, null], 30_000);
      }
      session.onTranscript(
        {
          speaker: "agent",
          text: "We guarantee custom SLA credits if downtime happens.",
          final: true,
          start_ms: 0,
          end_ms: 900,
        },
        900,
      );
      const drainP = session.drain();
      await vi.advanceTimersByTimeAsync(POLICY_WATCH_TIMEOUT_MS + 200);
      await drainP;

      expect(cards).toHaveLength(1);
      expect(cards[0]).toMatchObject({
        type: "warning",
        presentation: "warning",
        label: UNVERIFIED_WARNING_LABELS.en,
      });
      expect(cards[0]?.delta.trim().length).toBeGreaterThan(0);
      expect(timings).toHaveLength(1);
    },
  );

  it("cancels cleanly on outer AbortSignal without emitting a warning card", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance", "Date"],
    });
    const cards: CardMessage[] = [];
    const adapter: LLMAdapter = {
      provider: "fake",
      model: "judge",
      warm: async () => {},
      async *stream(_req, signal) {
        await realClock.sleep(500, signal);
        if (signal.aborted) return;
        yield "WARNING: Violation.";
      },
    };
    const router = new ModelRouter(
      { quality_judge: { provider: "fake", model: "judge" } },
      () => adapter,
      realClock,
    );
    const watcher = new AgentPolicyWatcher({
      callId: CALL_ID,
      company: {
        ...bundle.company,
        agent_context: true,
        dna: "Pricing, plans & bounds: Max 10% discount.",
      },
      router,
      prompt: bundle.prompts.policy_watch,
      clock: realClock,
    });
    const ctrl = new AbortController();
    const task = watcher.checkTurn({
      agentText: "We guarantee a 20% discount today.",
      transcriptLast60s: "",
      t0: 0,
      sttFinalMs: 10,
      language: "en",
      onCard: (c) => cards.push(c),
      onTiming: () => {},
      newId,
      signal: ctrl.signal,
    });
    ctrl.abort();
    await vi.advanceTimersByTimeAsync(100);
    await task;
    expect(cards).toEqual([]);
  });

  it("localizes Arabic fail-safe label, respects toggles, and excludes policy_watch from LocalCall R1 summary", async () => {
    for (const [override, agCtx] of [
      [{ agent_policy_watch: false }, true],
      [{ warning: false }, true],
      [{}, false],
    ] as const) {
      let called = 0;
      const { session, cards } = makeSession({
        judge: {
          provider: "fake",
          model: "judge",
          warm: async () => {},
          async *stream() {
            called += 1;
            yield "WARNING: Never.";
          },
        },
        neverPromiseRules: "Never promise custom SLA credits.",
        verdictsOverride: override,
        agentContext: agCtx,
      });
      session.onTranscript(
        {
          speaker: "agent",
          text: "We guarantee custom SLA credits.",
          final: true,
          start_ms: 0,
          end_ms: 500,
        },
        500,
      );
      await session.drain();
      expect(cards).toEqual([]);
      expect(called).toBe(0);
    }

    // Arabic DNA fallback fail-safe label
    const arSession = makeSession({
      judge: null,
      dna: "Never promise: خصم خاص أو عائد مضمون.",
      cardLanguage: "ar",
    });
    arSession.session.onTranscript(
      {
        speaker: "agent",
        text: "أضمن لك خصم خاص اليوم.",
        final: true,
        start_ms: 0,
        end_ms: 600,
      },
      600,
    );
    await arSession.session.drain();
    expect(arSession.cards[0]?.label).toBe(UNVERIFIED_WARNING_LABELS.ar);

    // LocalCall R1 summary excludes agent_policy_watch timings
    const rt = buildRuntime({
      ...bundle,
      company: {
        ...bundle.company,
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
      keys: {},
    });
    const summaryBox: { current: CallSummary | null } = { current: null };
    const msgs: { type: string; card?: CardMessage }[] = [];
    const call = new LocalCall({
      runtime: rt,
      send: (m) => msgs.push(m as { type: string; card?: CardMessage }),
      onEnded: (s) => {
        summaryBox.current = s;
      },
    });
    call.begin();
    call.say("agent", "We guarantee custom SLA credits if downtime happens.");
    await call.end();
    expect(msgs.some((m) => m.type === "card" && m.card?.type === "warning")).toBe(true);
    expect(summaryBox.current?.cards).toBe(0);
    expect(summaryBox.current?.p50_ms).toBeNull();
    expect(summaryBox.current?.p95_ms).toBeNull();
  });
});
