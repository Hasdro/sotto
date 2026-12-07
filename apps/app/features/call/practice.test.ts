/** Practice call in a real account (D-073): the script plays on the engine, the hello list never
 * offers it, and once it ends nothing is written to device history, the server, review,
 * learning or the manager's inbox. A real call right after works as before. */
import type { CallBundle } from "@sotto/engine";
import practiceSeed from "../../../../seed/practice/practice.json";

const mockReviewCall = jest.fn(async () => null);
let mockOnEnded: ((s: unknown) => void) | null = null;
let mockOnEscalation: ((e: unknown) => void) | null = null;
let mockSend: ((m: unknown) => void) | null = null;
const mockHandled: unknown[] = [];
const mockRuntimeBundles: { scenarios: { id: string }[] }[] = [];
const mockProxyFactories: unknown[] = [];
jest.mock("@sotto/engine", () => ({
  buildRuntime: (
    b: { scenarios: { id: string }[] },
    _clock: unknown,
    _fetch: unknown,
    p: unknown,
  ) => {
    mockRuntimeBundles.push(b);
    mockProxyFactories.push(p);
    return { router: {}, company: {}, mode: "live" };
  },
  reviewCall: (...args: unknown[]) => mockReviewCall(...(args as [])),
  LocalCallBridge: class {
    constructor(opts: {
      onEnded: (s: unknown) => void;
      onEscalation: (e: unknown) => void;
      send: (m: unknown) => void;
    }) {
      mockOnEnded = opts.onEnded;
      mockOnEscalation = opts.onEscalation;
      mockSend = opts.send;
    }
    handle(msg: unknown) {
      mockHandled.push(msg);
    }
    close() {}
  },
}));
const mockApi = jest.fn(async () => ({}));
jest.mock("../../lib/cloud", () => ({
  CloudError: class extends Error {
    status: number;
    constructor(status = 0, _code = "", message = "") {
      super(message);
      this.status = status;
    }
  },
  cloudOrigin: () => "https://srv.test",
  cloudApi: (...args: unknown[]) => mockApi(...(args as [])),
  cloudState: () => ({
    status: "signed_in",
    me: { features: { call_review: { state: "available" } } },
  }),
  setCallLive: jest.fn(),
}));
const mockSave = jest.fn();
jest.mock("../../lib/deviceHistory", () => ({
  markReviewing: jest.fn(),
  saveDeviceCall: (...a: unknown[]) => mockSave(...a),
  setDeviceReview: jest.fn(),
}));
const mockLearn = jest.fn(async () => {});
jest.mock("../learning/learn", () => ({
  learnAfterCall: (...a: unknown[]) => mockLearn(...(a as [])),
}));
const mockBrief = jest.fn(async () => {});
jest.mock("../crm/attached", () => ({
  attachedBriefText: () => "",
  attachedCallName: () => null,
  attachedContact: () => null,
  saveBriefFor: (...a: unknown[]) => mockBrief(...(a as [])),
}));

import { connectLocal } from "./local";
import { practiceRun, practiceScenario, setPracticeRun } from "./practice";

const CALL = "11111111-1111-4111-8111-111111111111";
const SUMMARY = { call_id: CALL, started_at: Date.now(), cards: 2, p50_ms: 1, p95_ms: 1 };
const handlers = { onStatus: jest.fn(), onMessage: jest.fn() };
const bundle = {
  prompts: { review: {} },
  plan: { can_call: true },
  scenarios: [],
  practice: practiceSeed,
} as unknown as CallBundle;

function hello(scenarios: { id: string; title: string }[]) {
  return { type: "hello", v: 1, company_name: "Acme", mode: "live", scenarios, stt_vendor: null };
}

beforeEach(() => {
  for (const m of [mockReviewCall, mockApi, mockSave, mockLearn, mockBrief, handlers.onMessage])
    m.mockClear();
  mockHandled.length = 0;
  mockRuntimeBundles.length = 0;
  mockProxyFactories.length = 0;
  setPracticeRun(false);
});

describe("practice seed", () => {
  it("is one neutral script with no company data", () => {
    const s = practiceScenario(bundle);
    expect(s?.id).toBe("practice:practice");
    expect(s?.lines.some((l) => l.speaker === "customer")).toBe(true);
    const text = JSON.stringify(practiceSeed).toLowerCase();
    for (const word of ["palm grove", "realty", "aed", "dubai", "apartment"])
      expect(text).not.toContain(word);
  });

  it("is absent from an older bundle", () => {
    expect(practiceScenario({ scenarios: [] } as unknown as CallBundle)).toBeNull();
  });
});

describe("a practice call", () => {
  it("plays on the engine but is never offered in the hello list", () => {
    connectLocal(bundle, handlers as never);
    expect(mockRuntimeBundles[0]?.scenarios.map((s) => s.id)).toEqual(["practice:practice"]);
    mockSend?.(hello([{ id: "practice:practice", title: "Practice call" }]));
    expect(handlers.onMessage).toHaveBeenLastCalledWith(expect.objectContaining({ scenarios: [] }));
  });

  it("leaves nothing behind after it ends", () => {
    const b = connectLocal(bundle, handlers as never);
    expect(b.send({ type: "start", scenario_id: "practice:practice" })).toBe(true);
    expect(practiceRun()).toBe(true);
    mockSend?.({ type: "call_started", call_id: CALL });
    mockSend?.({ type: "escalation", question: "How much?", call_id: CALL });
    mockOnEscalation?.({ question: "How much?", transcriptExcerpt: "", callId: CALL });
    mockOnEnded?.(SUMMARY);
    expect(mockSave).not.toHaveBeenCalled(); // device history
    expect(mockApi).not.toHaveBeenCalled(); // calls/start, escalations, usage, review numbers
    expect(mockReviewCall).not.toHaveBeenCalled();
    expect(mockLearn).not.toHaveBeenCalled();
    expect(mockBrief).not.toHaveBeenCalled();
    // No "sent to your manager" toast either.
    expect(handlers.onMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "escalation" }),
    );
    expect(practiceRun()).toBe(true); // the after-call view still knows it was practice
  });

  it("does not change the next real call", () => {
    const b = connectLocal(bundle, handlers as never);
    b.send({ type: "start", scenario_id: "practice:practice" });
    b.send({ type: "start", scenario_id: null });
    expect(practiceRun()).toBe(false);
    mockSend?.({ type: "call_started", call_id: CALL });
    mockOnEnded?.(SUMMARY);
    expect(mockApi).toHaveBeenCalledWith("/api/v1/calls/start", expect.anything());
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(mockApi).toHaveBeenCalledWith("/api/v1/usage", expect.anything());
  });
});

describe("the call start gate (SEC-01, SEC-06)", () => {
  const live = { ...bundle, keys: {}, llm_proxy: true, key_status: { EXAMPLE_LLM_KEY: 1 } };
  const start = async (b: typeof live = live) => {
    const bridge = connectLocal(b as CallBundle, handlers as never);
    bridge.send({ type: "start", scenario_id: null } as never);
    mockSend?.({ type: "call_started", call_id: CALL });
    await new Promise((r) => setTimeout(r, 0));
    return bridge;
  };

  it("builds its runtime with the server proxy factory", () => {
    connectLocal(live as CallBundle, handlers as never);
    expect(typeof mockProxyFactories[0]).toBe("function");
  });

  it("passes a practice- call id to the proxy for practice runs without calling calls/start (D-150)", () => {
    const llmProxy = require("../../lib/llmProxy") as typeof import("../../lib/llmProxy");
    const spy = jest.spyOn(llmProxy, "makeProxyFactory");
    try {
      const bridge = connectLocal(live as CallBundle, handlers as never);
      const opts = spy.mock.calls[0]?.[0];
      expect(typeof opts?.callId).toBe("function");

      bridge.send({ type: "start", scenario_id: "practice:practice" } as never);
      mockSend?.({ type: "call_started", call_id: CALL });
      expect(opts?.callId?.()).toBe(`practice-${CALL}`);
      expect(mockApi).not.toHaveBeenCalledWith("/api/v1/calls/start", expect.anything());

      // Next real call restores the bare call_id and calls calls/start.
      bridge.send({ type: "start", scenario_id: null } as never);
      mockSend?.({ type: "call_started", call_id: CALL });
      expect(opts?.callId?.()).toBe(CALL);
      expect(mockApi).toHaveBeenCalledWith("/api/v1/calls/start", expect.anything());
    } finally {
      spy.mockRestore();
    }
  });

  it.each([402, 403])("ends the call and says so when calls/start answers %i", async (status) => {
    const { CloudError } = jest.requireMock("../../lib/cloud");
    mockApi.mockImplementationOnce(async () => {
      throw new CloudError(status, "plan_blocked", "account pending approval");
    });
    await start();
    expect(mockApi).toHaveBeenCalledWith("/api/v1/calls/start", expect.anything());
    expect(mockHandled).toContainEqual({ type: "end" });
    expect(handlers.onMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "notice", message: expect.stringContaining("approval") }),
    );
  });

  it("ends the call with an error on another server refusal", async () => {
    const { CloudError } = jest.requireMock("../../lib/cloud");
    mockApi.mockImplementationOnce(async () => {
      throw new CloudError(409, "conflict", "already started");
    });
    await start();
    expect(mockHandled).toContainEqual({ type: "end" });
    expect(handlers.onMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  });

  it("lets the call go on when the server cannot be reached", async () => {
    const { CloudError } = jest.requireMock("../../lib/cloud");
    mockApi.mockImplementationOnce(async () => {
      throw new CloudError(0, "offline", "offline");
    });
    await start();
    expect(mockHandled).not.toContainEqual({ type: "end" });
  });
});
