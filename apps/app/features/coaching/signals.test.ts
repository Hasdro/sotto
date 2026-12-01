import type { DeviceEntry } from "../../lib/deviceHistory";
import type { RatedCard } from "../rating/ratings";

const mockApi = jest.fn(async (..._args: unknown[]) => ({}));
let mockCloudState: {
  status: "signed_in" | "signed_out";
  me: { features: Record<string, { state: string }> };
} = {
  status: "signed_in",
  me: { features: { company_intelligence: { state: "available" } } },
};
jest.mock("../../lib/cloud", () => ({
  cloudActive: () => mockCloudState.status === "signed_in",
  cloudState: () => mockCloudState,
  cloudApi: (...args: unknown[]) => mockApi(...args),
}));

import {
  _clearOutboxForTest,
  _setOutboxStorageForTest,
  flushOutbox,
  listOutbox,
} from "../../lib/outbox";
import {
  buildIntelligencePayload,
  buildSignals,
  enqueueIntelligenceSignals,
  ensureIntelligenceOutboxRegistered,
} from "./signals";

const line = (speaker: "customer" | "agent", text: string): DeviceEntry => ({
  kind: "line",
  speaker,
  text,
  at_ms: 1000,
});

const card = (type: string, text: string): DeviceEntry => ({
  kind: "card",
  type,
  source: "ai",
  text,
  at_ms: 2000,
});

const rating = (text: string, vote: "up" | "down"): RatedCard => ({
  cardId: "c1",
  callId: "call-1",
  type: "answer",
  source: "ai",
  text,
  rating: vote,
  reasons: [],
});

describe("buildSignals", () => {
  it("sends objection themes and the question before each 'not helpful' card, never agent words", () => {
    const transcript: DeviceEntry[] = [
      line("customer", "That is too expensive for us."),
      card("objection", "Offer the yearly plan."),
      line("agent", "SECRET AGENT WORDS"),
      card("answer", "Hold firm on yearly pricing."),
      line("customer", "Can we integrate with SAP?"),
      card("answer", "Yes via API."),
    ];
    const s = buildSignals("c1", transcript, [
      rating("Hold firm on yearly pricing.", "down"),
      rating("Yes via API.", "down"),
    ]);
    expect(s).not.toBeNull();
    expect(s?.objections).toEqual(["price"]);
    expect(s?.not_helpful.map((n) => n.question)).toContain("Can we integrate with SAP?");
    expect(JSON.stringify(s)).not.toContain("SECRET AGENT WORDS");
  });

  it("sends nothing for a quiet call", () => {
    expect(buildSignals("c2", [line("customer", "Hello")], [])).toBeNull();
  });
});

describe("intelligence_signals outbox & PII scrubbing", () => {
  beforeEach(() => {
    mockApi.mockClear();
    mockCloudState = {
      status: "signed_in",
      me: { features: { company_intelligence: { state: "available" } } },
    };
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
  });

  it("scrubs PII, enqueues to outbox, and flushes POST /api/v1/intelligence/signals", async () => {
    const payload = buildIntelligencePayload(
      "call-9",
      {
        objection_clusters: [
          {
            theme: "price",
            scrubbed_phrase: "Ahmed at +971501234567 said ahmed@corp.sa thinks it's costly",
            confidence: 0.84,
          },
        ],
        recurring_questions: [
          { scrubbed_question: "Does Ahmed get SSO?", in_playbook: false, confidence: 0.77 },
        ],
        missed_opportunities: [],
        playbook_gaps: [],
      },
      ["Ahmed"],
    );

    expect(JSON.stringify(payload)).not.toContain("Ahmed");
    expect(JSON.stringify(payload)).not.toContain("ahmed@corp.sa");
    expect(JSON.stringify(payload)).not.toContain("+971501234567");

    const id = enqueueIntelligenceSignals("call-9", {
      objection_clusters: payload.objection_clusters,
      recurring_questions: payload.recurring_questions,
      missed_opportunities: [],
      playbook_gaps: [],
    });
    expect(id).toBeTruthy();
    expect(listOutbox()).toHaveLength(1);

    await flushOutbox();
    expect(mockApi).toHaveBeenCalledWith(
      "/api/v1/intelligence/signals",
      expect.objectContaining({
        method: "POST",
        body: expect.objectContaining({ call_id: "call-9" }),
      }),
    );
    expect(listOutbox()).toHaveLength(0);
  });

  it("blocks enqueue when signed out or company_intelligence is disabled, but allows agent no_permission", () => {
    const sample = {
      objection_clusters: [{ theme: "price", scrubbed_phrase: "Too costly", confidence: 0.8 }],
      recurring_questions: [],
      missed_opportunities: [],
      playbook_gaps: [],
    };

    mockCloudState = {
      status: "signed_out",
      me: { features: { company_intelligence: { state: "available" } } },
    };
    expect(enqueueIntelligenceSignals("call-out", sample)).toBeNull();

    mockCloudState = {
      status: "signed_in",
      me: { features: { company_intelligence: { state: "off_by_org" } } },
    };
    expect(enqueueIntelligenceSignals("call-org-off", sample)).toBeNull();

    mockCloudState = {
      status: "signed_in",
      me: { features: { company_intelligence: { state: "off_by_platform" } } },
    };
    expect(enqueueIntelligenceSignals("call-plat-off", sample)).toBeNull();

    mockCloudState = {
      status: "signed_in",
      me: { features: { company_intelligence: { state: "no_permission" } } },
    };
    expect(enqueueIntelligenceSignals("call-agent", sample)).toBeTruthy();
    expect(listOutbox()).toHaveLength(1);
  });
});
