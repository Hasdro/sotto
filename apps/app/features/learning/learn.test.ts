/** Slice 7: auto post-call analysis (>= 30s non-practice, no MIN_RATINGS = 3) & style_memory triggers. */
import type { CallBundle, ModelRouter } from "@sotto/engine";

const mockApi = jest.fn(async (..._args: unknown[]) => ({}));
const mockRefresh = jest.fn(async () => {});
let mockOnline = true;
let mockStatus: "signed_in" | "signed_out" = "signed_in";
let mockFeatures: Record<string, { state: string }> = {};
jest.mock("../../lib/cloud", () => ({
  cloudActive: () => mockOnline,
  cloudApi: (...args: unknown[]) => mockApi(...args),
  cloudState: () => ({ status: mockStatus, me: { features: mockFeatures } }),
  refreshFeatures: () => mockRefresh(),
}));

import { _clearOutboxForTest, _setOutboxStorageForTest, listOutbox } from "../../lib/outbox";
import { ensureIntelligenceOutboxRegistered } from "../coaching/signals";
import { rateCard, resetRatings } from "../rating/ratings";
import { learnAfterCall, parseInstructions } from "./learn";

const bundle = {
  company: {
    name: "Acme",
    tone: "calm",
    call_goal: "Book a meeting",
    holding_line: { en: "One moment" },
    escalation_label: { en: "Checking policy" },
    card_language: "auto",
    ai_answers_allowed: true,
    agent_context: true,
    backup_disabled: [],
    banned_phrases: ["I understand your frustration"],
    context: "",
  },
  playbook: [
    {
      id: "pb-1",
      question: "How long is onboarding?",
      short_answer: "Usually 5 business days.",
      tags: ["onboarding"],
    },
  ],
  prompts: {
    learned_extract: {
      key: "learned_extract",
      version: 1,
      stage: "summary",
      variables: [],
      body: "Now:\n{{learning.current}}\nMax {{learning.max_items}} for {{company.name}}\n{{call.packet}}",
    },
    quality_judge: {
      key: "quality_judge",
      version: 1,
      stage: "quality_judge",
      variables: [],
      body: "Judge turn={{turn.text}} card={{card.text}} banned={{tone.banned}} hist={{transcript.history}}",
    },
    intelligence_extract: {
      key: "intelligence_extract",
      version: 1,
      stage: "intelligence_extract",
      variables: [],
      body: "Extract for {{company.name}} pb={{company.playbook}} esc={{call.escalations}}\n{{call.transcript}}",
    },
  },
  learned: { version: 2, instructions: ["Be brief."] },
} as unknown as CallBundle;

function routerByStage(
  handlers: {
    learned?: string;
    quality?: string;
    intelligence?: string;
  },
  seen: { stage: string; content: string }[] = [],
  enabledStages: readonly string[] = ["summary", "quality_judge"],
): ModelRouter {
  return {
    hasRoute: (stage: string) => enabledStages.includes(stage),
    async *stream(stage: string, req: { messages: { content: string }[] }) {
      const content = req.messages[0]?.content ?? "";
      seen.push({ stage, content });
      if (stage === "quality_judge" && content.startsWith("Extract")) {
        yield handlers.intelligence ??
          JSON.stringify({
            objection_clusters: [
              { theme: "price", scrubbed_phrase: "Too expensive for 10 seats", confidence: 0.85 },
            ],
            recurring_questions: [
              { scrubbed_question: "Do you offer SOC2?", in_playbook: false, confidence: 0.8 },
            ],
            missed_opportunities: [
              {
                category: "unasked_timeline",
                scrubbed_note: "Did not ask buyer timeline",
                confidence: 0.72,
              },
            ],
            playbook_gaps: [
              {
                scrubbed_question: "Do you integrate with SAP?",
                source: "escalation",
                confidence: 0.9,
              },
            ],
          });
        return;
      }
      if (stage === "quality_judge") {
        yield handlers.quality ??
          JSON.stringify({
            coherence: 5,
            banned_hit: false,
            formal: false,
            word_count: 10,
            verbatim_ok: true,
          });
        return;
      }
      yield handlers.learned ?? "NONE";
    },
  } as unknown as ModelRouter;
}

const rate = (n: number) => {
  for (let i = 0; i < n; i++)
    rateCard(
      { id: `k${i}`, callId: "call-1", type: "answer", source: "ai", text: `Card ${i}.` },
      "up",
    );
};

const run = (router: ModelRouter, extra: Partial<Parameters<typeof learnAfterCall>[0]> = {}) =>
  learnAfterCall({
    callId: "call-1",
    router,
    bundle,
    transcript: [
      { kind: "line", speaker: "customer", text: "Do you integrate with SAP?", at_ms: 1000 },
      { kind: "card", id: "k0", type: "answer", source: "ai", text: "Card 0.", at_ms: 2000 },
      { kind: "line", speaker: "customer", text: "Okay thanks", at_ms: 35000 },
    ],
    summary: "Buyer asked about SAP.",
    brief: "",
    durationS: 45,
    isPractice: false,
    now: 5000,
    ...extra,
  });

describe("parseInstructions", () => {
  it("keeps at most 8 dash lines of at most 25 words", () => {
    const many = Array.from({ length: 12 }, (_, i) => `- Rule ${i}`).join("\n");
    expect(parseInstructions(many)).toHaveLength(8);
    expect(parseInstructions(`- ok\n- ${"word ".repeat(26)}\nprose`)).toEqual(["ok"]);
    expect(parseInstructions("NONE")).toEqual([]);
    expect(parseInstructions("I cannot help.")).toBeNull();
  });
});

describe("learnAfterCall (Slice 7 auto post-call + no MIN_RATINGS = 3)", () => {
  beforeEach(() => {
    resetRatings();
    mockApi.mockClear();
    mockRefresh.mockClear();
    const mem = new Map<string, string>();
    _setOutboxStorageForTest({
      getItem: (k) => mem.get(k) ?? null,
      setItem: (k, v) => {
        mem.set(k, v);
      },
      removeItem: (k) => {
        mem.delete(k);
      },
    });
    _clearOutboxForTest();
    ensureIntelligenceOutboxRegistered();
    mockOnline = true;
    mockStatus = "signed_in";
    mockFeatures = {
      learned_instructions: { state: "available" },
      card_ratings: { state: "available" },
      company_intelligence: { state: "available" },
    };
  });

  it("auto-analyzes finished non-practice calls >= 30s at 0 ratings, flushes immediately when online, and queues PII-scrubbed outbox when offline", async () => {
    // 1. Offline: queues in outbox with scrubbed PII and does not upload yet.
    mockOnline = false;
    const seen: { stage: string; content: string }[] = [];
    const outOffline = await run(
      routerByStage(
        {
          intelligence: JSON.stringify({
            objection_clusters: [
              {
                theme: "price",
                scrubbed_phrase: "John@acme.com says pricing is high",
                confidence: 0.88,
              },
            ],
            recurring_questions: [],
            missed_opportunities: [],
            playbook_gaps: [],
          }),
        },
        seen,
      ),
      { knownNames: ["John"] },
    );

    expect(outOffline).toBeNull();
    expect(seen.some((s) => s.content.startsWith("Extract for Acme"))).toBe(true);
    expect(seen.some((s) => s.stage === "summary")).toBe(false);

    const queued = listOutbox().filter((i) => i.kind === "intelligence_signals");
    expect(queued).toHaveLength(1);
    const payload = queued[0]?.payload as {
      call_id: string;
      objection_clusters: { scrubbed_phrase: string }[];
    };
    expect(payload.call_id).toBe("call-1");
    expect(payload.objection_clusters[0]?.scrubbed_phrase).not.toContain("John@acme.com");
    expect(payload.objection_clusters[0]?.scrubbed_phrase).not.toContain("John");
    expect(mockApi).not.toHaveBeenCalledWith("/api/v1/intelligence/signals", expect.anything());

    // 2. Online: immediately flushes outbox POST /api/v1/intelligence/signals on completion.
    _clearOutboxForTest();
    mockOnline = true;
    await run(
      routerByStage({
        intelligence: JSON.stringify({
          objection_clusters: [
            { theme: "price", scrubbed_phrase: "John says costly", confidence: 0.9 },
          ],
          recurring_questions: [],
          missed_opportunities: [],
          playbook_gaps: [],
        }),
      }),
      { callId: "call-online", knownNames: ["John"] },
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mockApi).toHaveBeenCalledWith(
      "/api/v1/intelligence/signals",
      expect.objectContaining({
        method: "POST",
        body: expect.objectContaining({ call_id: "call-online" }),
      }),
    );
  });

  it("allows agents with company_intelligence=no_permission to upload signals, but skips when signed out or off_by_org/off_by_platform", async () => {
    const intel = JSON.stringify({
      objection_clusters: [{ theme: "price", scrubbed_phrase: "Price check", confidence: 0.8 }],
      recurring_questions: [],
      missed_opportunities: [],
      playbook_gaps: [],
    });

    // Agent dashboard permission denied still uploads call signals when org enables intelligence.
    mockFeatures = {
      learned_instructions: { state: "available" },
      card_ratings: { state: "available" },
      company_intelligence: { state: "no_permission" },
    };
    const seenAgent: { stage: string; content: string }[] = [];
    await run(routerByStage({ intelligence: intel }, seenAgent), { callId: "call-agent" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(seenAgent.some((s) => s.content.startsWith("Extract for Acme"))).toBe(true);
    expect(mockApi).toHaveBeenCalledWith(
      "/api/v1/intelligence/signals",
      expect.objectContaining({ body: expect.objectContaining({ call_id: "call-agent" }) }),
    );

    mockApi.mockClear();
    _clearOutboxForTest();

    // Disabled by org / platform or signed out: never runs intelligence_extract.
    for (const setup of [
      () => {
        mockStatus = "signed_in";
        mockFeatures = { company_intelligence: { state: "off_by_org" } };
      },
      () => {
        mockStatus = "signed_in";
        mockFeatures = { company_intelligence: { state: "off_by_platform" } };
      },
      () => {
        mockStatus = "signed_out";
        mockFeatures = { company_intelligence: { state: "available" } };
      },
    ]) {
      setup();
      const seenBlocked: { stage: string; content: string }[] = [];
      await run(routerByStage({ intelligence: intel }, seenBlocked), { callId: "call-blocked" });
      expect(seenBlocked.some((s) => s.content.startsWith("Extract for Acme"))).toBe(false);
      expect(listOutbox()).toHaveLength(0);
    }
  });

  it("runs style_memory on a single rating (no MIN_RATINGS = 3 gate)", async () => {
    rate(1);
    const seen: { stage: string; content: string }[] = [];
    const out = await run(routerByStage({ learned: "- Be concise." }, seen));
    expect(out).toEqual(["Be concise."]);
    expect(mockApi).toHaveBeenCalledWith("/api/v1/learning/proposals", expect.anything());
    expect(mockRefresh).toHaveBeenCalled();
  });

  it("triggers style_memory even at 0 ratings when quality_judge reports a negative signal", async () => {
    const seen: { stage: string; content: string }[] = [];
    const out = await run(
      routerByStage(
        {
          quality: JSON.stringify({
            coherence: 2,
            banned_hit: true,
            formal: false,
            word_count: 14,
            verbatim_ok: true,
          }),
          learned: "- Avoid canned sympathy openers.",
        },
        seen,
      ),
    );
    expect(out).toEqual(["Avoid canned sympathy openers."]);
    expect(seen.some((s) => s.stage === "summary")).toBe(true);
  });

  it("skips auto intelligence analysis on practice or < 30s calls", async () => {
    const seen: { stage: string; content: string }[] = [];
    await run(routerByStage({}, seen), { durationS: 18, isPractice: false });
    await run(routerByStage({}, seen), { durationS: 90, isPractice: true });
    expect(seen).toHaveLength(0);
    expect(listOutbox()).toHaveLength(0);
  });

  it("never runs learned_extract when learned instructions are off", async () => {
    rate(1);
    mockFeatures = { learned_instructions: { state: "off_by_org" } };
    expect(await run(routerByStage({ learned: "- X." }))).toBeNull();
  });

  it("sends the coaching signals of the call: themes and 'not helpful' questions only", async () => {
    rateCard(
      { id: "k0", callId: "call-1", type: "answer", source: "ai", text: "Card 0." },
      "down",
      ["not_relevant"],
    );
    await learnAfterCall({
      callId: "call-1",
      router: routerByStage({ learned: "NONE" }),
      bundle,
      transcript: [
        { kind: "line", speaker: "customer", text: "Too expensive.", at_ms: 1000 },
        { kind: "card", id: "k0", type: "answer", source: "ai", text: "Card 0.", at_ms: 2000 },
      ],
      summary: "",
      brief: "",
      durationS: 45,
      now: 5000,
    });
    expect(mockApi).toHaveBeenCalledWith(
      "/api/v1/coaching/signals",
      expect.objectContaining({
        method: "POST",
        body: expect.objectContaining({
          call_id: "call-1",
          not_helpful: expect.arrayContaining([
            expect.objectContaining({ question: "Too expensive." }),
          ]),
        }),
      }),
    );
  });
});
