/** After-call review, quality scoring, and PII-scrubbed intelligence extraction (Slice 7). */
import { describe, expect, it } from "vitest";
import fixture from "./__tests__/bundle.json" with { type: "json" };
import {
  AgentPolicyWatcher,
  type CallBundle,
  CallStateUpdater,
  ContextEnvelope,
  canRunPostCallAnalysis,
  chanceBand,
  draftFollowUp,
  EchoGate,
  extractIntelligence,
  hasNegativeQualitySignal,
  type LLMAdapter,
  type LLMRequest,
  LocalCall,
  MIN_AUTO_CALL_DURATION_S,
  ModelRouter,
  parseFollowUp,
  parseIntelligenceSignals,
  parseQualityJudgment,
  parseReview,
  QuotaGovernor,
  realClock,
  reviewCall,
  runPostCallAnalysis,
  scoreCallQuality,
  scoreCardQuality,
  scrubIntelligenceText,
  shouldRunStyleMemory,
} from "./index.ts";

const bundle = fixture.bundle as unknown as CallBundle;

const GOOD = {
  scores: { opening: 8, discovery: 14, listening: -2, objections: 6.6, clarity: "7", next_step: 5 },
  success: 140,
  sentiment: "positive",
  summary: "Asked about delivery; agreed to a demo.",
  tip: "Ask about budget before the demo.",
  strengths: ["warm opening", "clear answers", "good pace", "extra"],
  improve: ["no budget question"],
};

describe("call review", () => {
  it("reads the model's JSON, even in a code fence, and clamps every number", () => {
    const r = parseReview(`Here you go:\n\`\`\`json\n${JSON.stringify(GOOD)}\n\`\`\``);
    expect(r?.scores).toEqual({
      opening: 8,
      discovery: 10,
      listening: 0,
      objections: 7,
      clarity: 7,
      next_step: 5,
    });
    expect(r?.success).toBe(100);
    expect(r?.sentiment).toBe("positive");
    expect(r?.strengths).toHaveLength(3);
  });

  it("refuses replies with no scores or no tip", () => {
    expect(parseReview("I cannot review this call.")).toBeNull();
    expect(parseReview('{"scores":{},"tip":"x"}')).toBeNull();
    expect(parseReview(JSON.stringify({ ...GOOD, tip: "" }))).toBeNull();
    expect(parseReview("{broken")).toBeNull();
  });

  const route = (reply: () => AsyncGenerator<string>) => {
    const model: LLMAdapter = { provider: "fake", model: "m", warm: async () => {}, stream: reply };
    return new ModelRouter({ summary: { provider: "fake", model: "m" } }, () => model, realClock);
  };
  const prompt = {
    key: "review",
    version: 1,
    stage: "summary",
    variables: [],
    body: "{{company.name}} {{company.call_goal}}\n{{call.transcript}}",
  };
  const company = { name: "AGN IT Services", call_goal: "book a demo" } as Parameters<
    typeof reviewCall
  >[0]["company"];
  const lines = [{ speaker: "customer" as const, text: "Do you deliver?" }];

  it("asks the summary stage once and returns the checked review", async () => {
    const r = await reviewCall({
      router: route(async function* () {
        yield JSON.stringify(GOOD).slice(0, 20);
        yield JSON.stringify(GOOD).slice(20);
      }),
      prompt,
      company,
      lines,
      now: 0,
    });
    expect(r?.tip).toBe("Ask about budget before the demo.");
  });

  it("gives null instead of throwing when the model fails, prompt vars are missing, or nothing to review", async () => {
    const failing = route(async function* () {
      yield* [];
      throw new Error("down");
    });
    expect(await reviewCall({ router: failing, prompt, company, lines, now: 0 })).toBeNull();
    expect(
      await reviewCall({ router: failing, prompt: undefined, company, lines, now: 0 }),
    ).toBeNull();
    expect(
      await reviewCall({
        router: failing,
        prompt,
        company,
        lines: [{ speaker: "agent", text: "Hi" }],
        now: 0,
      }),
    ).toBeNull();

    // Missing template variable triggers renderPrompt catch cleanly (no throw)
    const badPrompt = { ...prompt, body: "{{missing.var}}" };
    expect(
      await reviewCall({ router: failing, prompt: badPrompt, company, lines, now: 0 }),
    ).toBeNull();
    expect(
      await draftFollowUp({ router: failing, prompt: badPrompt, company, lines, now: 0 }),
    ).toBeNull();
  });
});

describe("review v3 fields (UX-27, INT-01c, INT-02m, INT-07)", () => {
  const V3 = {
    ...GOOD,
    objections: ["price too high", "", "needs board sign-off"],
    commitments: ["send the proposal by Friday"],
    next_step: { text: "Demo with the CFO", date: "2026-11-20", time: "15:30" },
    risks: [
      { reason: "Budget not confirmed", quote: "we have not set a budget yet" },
      { reason: "", quote: "ignored" },
      { reason: "Competitor named", quote: "x".repeat(300) },
    ],
  };

  it("reads objections, commitments, the agreed next step and risk signals", () => {
    const r = parseReview(JSON.stringify(V3));
    expect(r?.objections).toEqual(["price too high", "needs board sign-off"]);
    expect(r?.commitments).toEqual(["send the proposal by Friday"]);
    expect(r?.next_step).toEqual({ text: "Demo with the CFO", date: "2026-11-20", time: "15:30" });
    expect(r?.risks).toHaveLength(2);
    expect(r?.risks?.[0]).toEqual({
      reason: "Budget not confirmed",
      quote: "we have not set a budget yet",
    });
    expect(r?.risks?.[1]?.quote.length).toBeLessThanOrEqual(120);
  });

  it("drops a malformed date or time instead of guessing, and keeps v2 replies working", () => {
    const r = parseReview(
      JSON.stringify({
        ...V3,
        next_step: { text: "Call back", date: "next Tuesday", time: "3pm" },
      }),
    );
    expect(r?.next_step).toEqual({ text: "Call back", date: null, time: null });
    const v2 = parseReview(JSON.stringify(GOOD));
    expect(v2?.objections).toEqual([]);
    expect(v2?.commitments).toEqual([]);
    expect(v2?.next_step).toBeNull();
    expect(v2?.risks).toEqual([]);
  });

  it("bands the chance to close: Likely / Unclear / Unlikely", () => {
    expect(chanceBand(80)).toBe("high");
    expect(chanceBand(65)).toBe("high");
    expect(chanceBand(64)).toBe("medium");
    expect(chanceBand(35)).toBe("medium");
    expect(chanceBand(34)).toBe("low");
    expect(chanceBand(0)).toBe("low");
  });
});

describe("follow-up email", () => {
  it("splits the subject from the body, and keeps a reply without a subject", () => {
    expect(parseFollowUp("SUBJECT: Your quote\nHi Sara,\nThanks for your time.")).toEqual({
      subject: "Your quote",
      body: "Hi Sara,\nThanks for your time.",
    });
    expect(parseFollowUp("Hi Sara, thanks.")).toEqual({ subject: "", body: "Hi Sara, thanks." });
    expect(parseFollowUp("   ")).toBeNull();
  });

  it("renders v4 review and v3 followup bundle prompts using company.dna", async () => {
    const seen: LLMRequest[] = [];
    const model: LLMAdapter = {
      provider: "fake",
      model: "m",
      warm: async () => {},
      async *stream(req) {
        seen.push(req);
        if (seen.length === 1) yield JSON.stringify(GOOD);
        else yield "SUBJECT: Follow up\nThanks for speaking today.";
      },
    };
    const router = new ModelRouter(
      { summary: { provider: "fake", model: "m" } },
      () => model,
      realClock,
    );
    const company = { ...bundle.company, dna: "Product: Two-bed residences in Dubai." };
    const lines = [{ speaker: "customer" as const, text: "What is the unit layout?" }];

    const r = await reviewCall({
      router,
      prompt: bundle.prompts.review,
      company,
      lines,
      now: 0,
    });
    const f = await draftFollowUp({
      router,
      prompt: bundle.prompts.followup,
      company,
      lines,
      now: 0,
    });
    expect(r?.tip).toBe("Ask about budget before the demo.");
    expect(f?.subject).toBe("Follow up");
    expect(seen[0]?.messages[0]?.content).toContain("Product: Two-bed residences in Dubai.");
    expect(seen[1]?.messages[0]?.content).toContain("Product: Two-bed residences in Dubai.");
  });
});

describe("Slice 7 post-call quality & intelligence extraction", () => {
  it("exports all Slice 3/4/5/7 symbols cleanly from @sotto/engine index", () => {
    expect(ContextEnvelope).toBeTypeOf("function");
    expect(CallStateUpdater).toBeTypeOf("function");
    expect(EchoGate).toBeTypeOf("function");
    expect(AgentPolicyWatcher).toBeTypeOf("function");
    expect(QuotaGovernor).toBeTypeOf("function");
    expect(LocalCall).toBeTypeOf("function");
  });

  it("enforces >= 30 s non-practice eligibility without MIN_RATINGS = 3", () => {
    const lines = [{ speaker: "customer" as const, text: "Tell me about pricing." }];
    expect(MIN_AUTO_CALL_DURATION_S).toBe(30);
    expect(canRunPostCallAnalysis({ durationS: 29, lines })).toBe(false);
    expect(canRunPostCallAnalysis({ durationS: Number.NaN, lines })).toBe(false);
    expect(canRunPostCallAnalysis({ durationS: 30, isPractice: true, lines })).toBe(false);
    expect(
      canRunPostCallAnalysis({
        durationS: 45,
        lines: [{ speaker: "agent", text: "Hello?" }],
      }),
    ).toBe(false);
    expect(canRunPostCallAnalysis({ durationS: 30, lines })).toBe(true);
    expect(canRunPostCallAnalysis({ durationS: 30 })).toBe(true);

    expect(shouldRunStyleMemory({ ratingsCount: 0 })).toBe(false);
    expect(shouldRunStyleMemory({ ratingsCount: 1 })).toBe(true);
    expect(shouldRunStyleMemory({ ratingsCount: 0, hasExplicitNegativeSignal: true })).toBe(true);
    expect(
      shouldRunStyleMemory({ ratingsCount: 3, hasExplicitNegativeSignal: true, isPractice: true }),
    ).toBe(false);
  });

  it("scrubs EN/AR PII, unspaced currencies, SSN/IBAN, while preserving UUIDs, ISO dates, and plain prose", () => {
    const callUuid = "0b8f3c1e-7a2d-4e6f-8c9b-1d2e3f4a5b6c";
    const raw =
      `Call ${callUuid} on 2026-11-20: Customer John Doe at 120 King Road emailed john@acme.com ` +
      "from +971 50 123 4567 about $45,000, AED5000, USD1200, 5000 درهم, درهم 5000, د.إ 5000, ر.س 5000 " +
      "with card 4111-2222-3333-4444, ID 784-1990-1234567-1, SSN 123-45-6789, IBAN DE89370400440532013000, " +
      "acct_987654, key sk-1234567890abcdef, https://acme.test/deal. Our account no longer needs USED500 CRM API.";
    const scrubbed = scrubIntelligenceText(raw, {
      knownNames: ["Fatima Hassan"],
      maxChars: 800,
    });
    expect(scrubbed).toContain(callUuid);
    expect(scrubbed).toContain("2026-11-20");
    expect(scrubbed).toContain("Our account no longer needs USED500 CRM API.");
    expect(scrubbed).not.toContain("John Doe");
    expect(scrubbed).not.toContain("120 King Road");
    expect(scrubbed).not.toContain("john@acme.com");
    expect(scrubbed).not.toContain("+971 50 123 4567");
    expect(scrubbed).not.toContain("$45,000");
    expect(scrubbed).not.toContain("AED5000");
    expect(scrubbed).not.toContain("USD1200");
    expect(scrubbed).not.toContain("5000");
    expect(scrubbed).not.toContain("4111-2222-3333-4444");
    expect(scrubbed).not.toContain("784-1990-1234567-1");
    expect(scrubbed).not.toContain("123-45-6789");
    expect(scrubbed).not.toContain("DE89370400440532013000");
    expect(scrubbed).not.toContain("acct_987654");
    expect(scrubbed).not.toContain("sk-1234567890abcdef");
    expect(scrubbed).not.toContain("https://acme.test");

    const ar = scrubIntelligenceText(
      "العميل أحمد علي طلب خصم 15k AED و درهم 9000 عبر 050-123-4567 مع Fatima Hassan",
      {
        knownNames: ["Fatima Hassan"],
      },
    );
    expect(ar).not.toContain("أحمد علي");
    expect(ar).not.toContain("15k AED");
    expect(ar).not.toContain("9000");
    expect(ar).not.toContain("050-123-4567");
    expect(ar).not.toContain("Fatima Hassan");
    expect(scrubIntelligenceText("   ")).toBe("");
    expect(scrubIntelligenceText("a ".repeat(200), { maxChars: 25 }).length).toBeLessThanOrEqual(
      25,
    );
  });

  it("parses quality_judge verdicts and auto-scores calls >= 30 s under P2_BACKGROUND quota", async () => {
    expect(parseQualityJudgment("not json")).toBeNull();
    expect(parseQualityJudgment('{"reason":"empty"}')).toBeNull();
    expect(
      parseQualityJudgment(
        '```json\n{"coherence":9,"banned_hit":false,"formal":true,"reason":"Call Mr. John Smith"}\n```',
        "One two three",
      ),
    ).toEqual({
      word_count: 3,
      banned_hit: false,
      formal: true,
      coherence: 5,
      reason: "Call [redacted-name]",
    });

    const seen: LLMRequest[] = [];
    const judgeModel: LLMAdapter = {
      provider: "fake",
      model: "judge",
      warm: async () => {},
      async *stream(req) {
        seen.push(req);
        if (seen.length === 1) {
          yield '{"word_count":10,"banned_hit":false,"formal":false,"coherence":5,"reason":"Sharp answer"}';
        } else {
          yield '{"word_count":22,"banned_hit":true,"formal":true,"coherence":2,"reason":"Too long for john@x.com"}';
        }
      },
    };
    const gov = new QuotaGovernor(realClock, {
      defaultLimits: { rpm: 100, tpm: 100_000, backgroundShedRatio: 0.75 },
    });
    const router = new ModelRouter(
      { quality_judge: { provider: "fake", model: "judge" } },
      () => judgeModel,
      realClock,
      new Set(),
      gov,
    );
    const summary = await scoreCallQuality({
      router,
      prompt: bundle.prompts.quality_judge,
      durationS: 45,
      lines: [{ speaker: "customer", text: "What about CRM sync?" }],
      targets: [
        {
          cardId: "c1",
          turnText: "What about CRM sync?",
          cardText: "Native two-way CRM sync included.",
        },
        {
          cardId: "c2",
          turnText: "Any setup fee?",
          cardText: `Great question! ${"word ".repeat(20)}`,
        },
      ],
      bannedPhrases: ["Great question"],
      maxCards: 1,
      now: 0,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.cacheable_prefix).toContain("quality judge");
    expect(summary.shedByQuota).toBe(false);
    expect(summary.avgCoherence).toBe(5);
    expect(summary.passRate).toBe(1);
    expect(hasNegativeQualitySignal(summary)).toBe(false);

    const summary2 = await scoreCallQuality({
      router,
      prompt: bundle.prompts.quality_judge,
      durationS: 45,
      lines: [{ speaker: "customer", text: "What about CRM sync?" }],
      targets: [
        {
          cardId: "c2",
          turnText: "Any setup fee?",
          cardText: `Great question! ${"word ".repeat(20)}`,
        },
      ],
      now: 0,
    });
    expect(hasNegativeQualitySignal(summary2)).toBe(true);

    // Shed by P2_BACKGROUND quota stops cleanly without throwing
    gov.record429(["fake", null, null], 30_000);
    const shedSummary = await scoreCallQuality({
      router,
      prompt: bundle.prompts.quality_judge,
      durationS: 45,
      lines: [{ speaker: "customer", text: "What about CRM sync?" }],
      targets: [
        { cardId: "c1", turnText: "What about CRM sync?", cardText: "Native sync included." },
      ],
      now: 0,
    });
    expect(shedSummary).toEqual({
      judgments: [],
      avgCoherence: null,
      passRate: null,
      shedByQuota: true,
    });
    expect(
      await scoreCardQuality({
        router,
        prompt: bundle.prompts.quality_judge,
        target: { turnText: "", cardText: "x" },
        now: 0,
      }),
    ).toBeNull();
  });

  it("parses intelligence_extract JSON with confidence bounds, null/empty guards, category guards, and PII scrubbing", () => {
    expect(parseIntelligenceSignals("no json")).toBeNull();
    expect(parseIntelligenceSignals('{"other":[]}')).toBeNull();

    const parsed = parseIntelligenceSignals(
      JSON.stringify({
        objection_clusters: [
          {
            theme: "Price concern",
            scrubbed_phrase: "Customer John Smith said $50,000 is high",
            confidence: 1.4,
          },
          {
            theme: "Price concern",
            scrubbed_phrase: "Customer [redacted-name] said [redacted-price] is high",
            confidence: 0.9,
          },
          { theme: "   ", scrubbed_phrase: "", confidence: 0.5 },
        ],
        recurring_questions: [
          { scrubbed_question: "Does CRM sync work via API?", in_playbook: true, confidence: null },
          { scrubbed_question: "Is there an Arabic UI?", in_playbook: false, confidence: "" },
          { scrubbed_question: "Export support?", in_playbook: false, confidence: "   " },
        ],
        missed_opportunities: [
          {
            category: "skipped_discovery",
            scrubbed_note: "Emailed jane@acme.com without asking timeline",
            confidence: 0.78,
          },
          { category: "made_up_category", scrubbed_note: "ignored", confidence: 0.9 },
        ],
        playbook_gaps: [
          {
            scrubbed_question: "What is the SLA for +971 50 555 1234?",
            source: "escalation",
            confidence: -0.2,
          },
          {
            scrubbed_question: "Multi-region failover?",
            source: "weird_source",
            confidence: "bad",
          },
        ],
      }),
    );
    expect(parsed).toEqual({
      objection_clusters: [
        {
          theme: "Price concern",
          scrubbed_phrase: "Customer [redacted-name] said [redacted-price] is high",
          confidence: 1,
        },
      ],
      recurring_questions: [
        { scrubbed_question: "Does CRM sync work via API?", in_playbook: true, confidence: 0.5 },
        { scrubbed_question: "Is there an Arabic UI?", in_playbook: false, confidence: 0.5 },
        { scrubbed_question: "Export support?", in_playbook: false, confidence: 0.5 },
      ],
      missed_opportunities: [
        {
          category: "skipped_discovery",
          scrubbed_note: "Emailed [redacted-email] without asking timeline",
          confidence: 0.78,
        },
      ],
      playbook_gaps: [
        {
          scrubbed_question: "What is the SLA for [redacted-phone]?",
          source: "escalation",
          confidence: 0,
        },
        {
          scrubbed_question: "Multi-region failover?",
          source: "unanswered",
          confidence: 0.5,
        },
      ],
    });

    // Caps signals at 20 per kind and 40 total
    const bulk = parseIntelligenceSignals(
      JSON.stringify({
        objection_clusters: Array.from({ length: 25 }, (_, i) => ({
          theme: `Theme ${i}`,
          scrubbed_phrase: `Phrase ${i}`,
          confidence: 0.8,
        })),
        recurring_questions: Array.from({ length: 25 }, (_, i) => ({
          scrubbed_question: `Question ${i}?`,
          in_playbook: false,
          confidence: 0.75,
        })),
        missed_opportunities: [
          { category: "no_next_step", scrubbed_note: "Skipped close", confidence: 0.7 },
        ],
        playbook_gaps: [{ scrubbed_question: "Extra?", source: "not_helpful", confidence: 0.7 }],
      }),
    );
    expect(bulk?.objection_clusters).toHaveLength(20);
    expect(bulk?.recurring_questions).toHaveLength(20);
    expect(bulk?.missed_opportunities).toHaveLength(0);
    expect(bulk?.playbook_gaps).toHaveLength(0);
  });

  it("extractIntelligence & runPostCallAnalysis auto-run on >= 30 s calls and respect P2_BACKGROUND quota", async () => {
    const seen: LLMRequest[] = [];
    let formalQuality = false;
    const model: LLMAdapter = {
      provider: "fake",
      model: "m",
      warm: async () => {},
      async *stream(req) {
        seen.push(req);
        const sys = req.system;
        if (sys.includes("quality judge")) {
          yield formalQuality
            ? '{"word_count":24,"banned_hit":false,"formal":true,"coherence":2,"reason":"Too stiff"}'
            : '{"word_count":9,"banned_hit":false,"formal":false,"coherence":5,"reason":"Clear"}';
          return;
        }
        if (sys.includes("intelligence signals")) {
          yield JSON.stringify({
            objection_clusters: [
              { theme: "Budget", scrubbed_phrase: "Pricing over budget", confidence: 0.88 },
            ],
            recurring_questions: [
              {
                scrubbed_question: "Do you integrate with Zoho CRM?",
                in_playbook: true,
                confidence: 0.9,
              },
            ],
            missed_opportunities: [
              {
                category: "no_next_step",
                scrubbed_note: "No meeting date locked",
                confidence: 0.74,
              },
            ],
            playbook_gaps: [
              { scrubbed_question: "Do you support SSO?", source: "escalation", confidence: 0.82 },
            ],
          });
          return;
        }
        yield JSON.stringify(GOOD);
      },
    };
    const gov = new QuotaGovernor(realClock, {
      defaultLimits: { rpm: 100, tpm: 100_000, backgroundShedRatio: 0.75 },
    });
    const router = new ModelRouter(
      {
        summary: { provider: "fake", model: "m" },
        quality_judge: { provider: "fake", model: "m" },
      },
      () => model,
      realClock,
      new Set(),
      gov,
    );
    const lines = [
      {
        speaker: "customer" as const,
        text: "Mr. Omar said AED5000 is too expensive and asked about SSO.",
      },
      { speaker: "agent" as const, text: "   " },
    ];

    // Skips short, practice, and agent-only calls cleanly without touching router
    const shortRes = await runPostCallAnalysis({
      router,
      company: bundle.company,
      lines,
      durationS: 20,
      reviewPrompt: bundle.prompts.review,
      qualityPrompt: bundle.prompts.quality_judge,
      intelligencePrompt: bundle.prompts.intelligence_extract,
      now: 0,
    });
    expect(shortRes.ran).toBe(false);
    expect(shortRes.skipReason).toBe("too_short");
    expect(seen).toHaveLength(0);

    const practiceRes = await runPostCallAnalysis({
      router,
      company: bundle.company,
      lines,
      durationS: 90,
      isPractice: true,
      reviewPrompt: bundle.prompts.review,
      intelligencePrompt: bundle.prompts.intelligence_extract,
      now: 0,
    });
    expect(practiceRes.skipReason).toBe("practice");
    expect(seen).toHaveLength(0);

    const noCustRes = await runPostCallAnalysis({
      router,
      company: bundle.company,
      lines: [{ speaker: "agent", text: "Hello?" }],
      durationS: 60,
      now: 0,
    });
    expect(noCustRes.skipReason).toBe("no_customer_speech");

    // Clean quality + reviewAllowed: false + 0 ratings -> skips review, styleMemoryEligible is false
    const cleanRes = await runPostCallAnalysis({
      router,
      company: bundle.company,
      lines,
      durationS: 65,
      reviewPrompt: bundle.prompts.review,
      reviewAllowed: false,
      qualityPrompt: bundle.prompts.quality_judge,
      qualityTargets: [
        { cardId: "c1", turnText: "Do you integrate with CRM?", cardText: "Yes, native CRM sync." },
      ],
      intelligencePrompt: bundle.prompts.intelligence_extract,
      ratingsCount: 0,
      now: 0,
    });
    expect(cleanRes.review).toBeNull();
    expect(cleanRes.styleMemoryEligible).toBe(false);
    expect(cleanRes.intelligence?.objection_clusters[0]?.confidence).toBe(0.88);

    // Isolate hasNegativeQualitySignal (no notHelpfulQuestions, 0 ratings -> still styleMemoryEligible!)
    formalQuality = true;
    const negQualRes = await runPostCallAnalysis({
      router,
      company: { ...bundle.company, dna: "Product: Sotto enterprise copilot." },
      lines,
      durationS: 65,
      reviewPrompt: bundle.prompts.review,
      qualityPrompt: bundle.prompts.quality_judge,
      qualityTargets: [
        { cardId: "c1", turnText: "Do you integrate with CRM?", cardText: "Yes, native CRM sync." },
      ],
      intelligencePrompt: bundle.prompts.intelligence_extract,
      escalations: ["Do you support SSO for john@acme.com?"],
      playbook: bundle.playbook,
      knownNames: ["Omar"],
      ratingsCount: 0,
      now: 0,
    });
    expect(negQualRes.ran).toBe(true);
    expect(negQualRes.review?.tip).toBe("Ask about budget before the demo.");
    expect(negQualRes.quality?.passRate).toBe(0);
    expect(negQualRes.styleMemoryEligible).toBe(true);
    // Input transcript & escalations scrubbed before hitting quality_judge; blank agent line skipped
    const intelReq = seen.find((r) => r.system.includes("intelligence signals"));
    expect(intelReq?.messages[0]?.content).not.toContain("john@acme.com");
    expect(intelReq?.messages[0]?.content).not.toContain("AED5000");
    expect(intelReq?.messages[0]?.content).not.toContain("Agent:");

    // QuotaGovernor P2_BACKGROUND threshold (75% RPM) sheds intelligence & review cleanly
    for (let i = 0; i < 75; i += 1) gov.recordRequest(["fake", null, null], 10);
    const shedRes = await runPostCallAnalysis({
      router,
      company: bundle.company,
      lines,
      durationS: 65,
      reviewPrompt: bundle.prompts.review,
      qualityPrompt: bundle.prompts.quality_judge,
      qualityTargets: [{ cardId: "c1", turnText: "Q?", cardText: "A." }],
      intelligencePrompt: bundle.prompts.intelligence_extract,
      now: 0,
    });
    expect(shedRes.ran).toBe(true);
    expect(shedRes.skipReason).toBe("shed_by_quota");
    expect(shedRes.review).toBeNull();
    expect(shedRes.intelligence).toBeNull();
    expect(shedRes.quality?.shedByQuota).toBe(true);

    // Direct extractIntelligence returns null cleanly when gated out or bad prompt vars
    expect(
      await extractIntelligence({
        router,
        prompt: bundle.prompts.intelligence_extract,
        company: bundle.company,
        lines,
        durationS: 10,
        now: 0,
      }),
    ).toBeNull();
    const intelPrompt = bundle.prompts.intelligence_extract;
    if (!intelPrompt) throw new Error("missing intelligence_extract prompt");
    expect(
      await extractIntelligence({
        router,
        prompt: { ...intelPrompt, body: "{{bad.var}}" },
        company: bundle.company,
        lines,
        durationS: 60,
        now: 0,
      }),
    ).toBeNull();
  });
});
