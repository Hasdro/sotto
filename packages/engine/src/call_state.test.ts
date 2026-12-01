/** Tests for CallStateUpdater (Slice 4): background updates, coalescing, [Confirmed] preservation. */
import { afterEach, describe, expect, it, vi } from "vitest";
import fixture from "./__tests__/bundle.json" with { type: "json" };
import { CALL_STATE_TIMEOUT_MS, CallStateUpdater, MAX_STATE_WORDS } from "./call_state.ts";
import { QuotaGovernor } from "./quota.ts";
import { ModelRouter } from "./router.ts";
import { type CallBundle, type LLMAdapter, type LLMRequest, realClock } from "./types.ts";

const bundle = fixture.bundle as unknown as CallBundle;
const callStatePrompt = bundle.prompts.call_state;

afterEach(() => {
  vi.useRealTimers();
});

describe("CallStateUpdater", () => {
  it("runs asynchronously, coalesces >= 3 rapid updates to 1st + latest, enforces 120 words, and invokes onUpdate", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance", "Date"],
    });
    const seen: LLMRequest[] = [];
    const adapter: LLMAdapter = {
      provider: "fake",
      model: "state",
      warm: async () => {},
      async *stream(req, signal) {
        seen.push(req);
        await realClock.sleep(50, signal);
        if (signal.aborted) return;
        const words = Array.from({ length: 140 }, (_, i) => `fact${i}`).join(" ");
        yield `Stage: Discovery\nCustomer Need & Pain: [Confirmed] Needs SSO. ${words}`;
      },
    };
    const router = new ModelRouter(
      { call_state: { provider: "fake", model: "state" } },
      () => adapter,
      realClock,
    );
    const updates: string[] = [];
    const updater = new CallStateUpdater({
      callId: "call-1",
      router,
      prompt: callStatePrompt,
      clock: realClock,
      onUpdate: (s) => updates.push(s),
    });

    updater.scheduleUpdate("");
    updater.scheduleUpdate("Customer: First update---turn---marker.");
    updater.scheduleUpdate("Customer: Intermediate stale update.");
    updater.scheduleUpdate("Customer: Latest coalesced update about SSO?");
    expect(updater.current).toBe("");

    const drainP = updater.drain();
    await vi.advanceTimersByTimeAsync(200);
    await drainP;

    expect(seen).toHaveLength(2); // 1st + latest coalesced (middle update dropped)
    expect(seen[0]?.messages[0]?.content).not.toContain("---turn---");
    expect(seen[0]?.messages[0]?.content).toContain("First update");
    expect(seen[1]?.messages[0]?.content).toContain("Latest coalesced update about SSO?");
    expect(seen[1]?.messages[0]?.content).not.toContain("Intermediate stale update");
    expect(updater.current.split(/\s+/).length).toBeLessThanOrEqual(MAX_STATE_WORDS);
    expect(updates.at(-1)).toBe(updater.current);

    // close() cancels in-flight & queued updates without invoking another LLM call
    updater.scheduleUpdate("Customer: Before close.");
    updater.scheduleUpdate("Customer: Queued before close.");
    updater.close();
    await vi.advanceTimersByTimeAsync(100);
    await updater.drain();
    updater.scheduleUpdate("Customer: After close.");
    expect(seen).toHaveLength(3);
  });

  it("skips cleanly when route or prompt is missing", async () => {
    let calls = 0;
    const router = new ModelRouter(
      {},
      () => ({
        provider: "fake",
        model: "state",
        warm: async () => {},
        async *stream() {
          calls += 1;
          yield "Stage: Opening";
        },
      }),
      realClock,
    );
    const noRoute = new CallStateUpdater({
      callId: "call-none",
      router,
      prompt: callStatePrompt,
      clock: realClock,
    });
    noRoute.scheduleUpdate("Customer: Hi there.");
    await noRoute.drain();
    expect(calls).toBe(0);
    expect(noRoute.current).toBe("");

    const noPrompt = new CallStateUpdater({
      callId: "call-no-prompt",
      router: new ModelRouter(
        { call_state: { provider: "fake", model: "state" } },
        () => ({
          provider: "fake",
          model: "state",
          warm: async () => {},
          async *stream() {
            calls += 1;
            yield "Stage: Opening";
          },
        }),
        realClock,
      ),
      prompt: undefined,
      clock: realClock,
    });
    noPrompt.scheduleUpdate("Customer: Hi there.");
    await noPrompt.drain();
    expect(calls).toBe(0);
  });

  it("preserves prior [Confirmed] state on error, empty output, timeout, or P2_BACKGROUND quota shed without invoking LLM", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance", "Date"],
    });
    let mode: "ok" | "fail" | "hang" | "empty" = "ok";
    let llmCalls = 0;
    const gov = new QuotaGovernor(realClock, { defaultLimits: { rpm: 8, tpm: 50_000 } });
    const adapter: LLMAdapter = {
      provider: "fake",
      model: "state",
      warm: async () => {},
      async *stream(_req, signal) {
        llmCalls += 1;
        if (mode === "fail") {
          yield* [];
          throw new Error("down");
        }
        if (mode === "hang") {
          await realClock.sleep(CALL_STATE_TIMEOUT_MS + 5000, signal);
          return;
        }
        if (mode === "empty") {
          yield "   \n  ";
          return;
        }
        yield "Stage: Qualification\nQualification: Budget [Confirmed] $50k";
      },
    };
    const router = new ModelRouter(
      { call_state: { provider: "fake", model: "state" } },
      () => adapter,
      realClock,
      new Set(),
      gov,
    );
    const updater = new CallStateUpdater({
      callId: "call-2",
      router,
      prompt: callStatePrompt,
      clock: realClock,
    });

    updater.scheduleUpdate("Customer: Our budget is $50k.");
    await vi.advanceTimersByTimeAsync(20);
    await updater.drain();
    expect(llmCalls).toBe(1);
    expect(updater.current).toContain("[Confirmed] $50k");

    // Empty LLM output preserves prior [Confirmed] state untouched.
    mode = "empty";
    updater.scheduleUpdate("Customer: Okay.");
    await vi.advanceTimersByTimeAsync(20);
    await updater.drain();
    expect(llmCalls).toBe(2);
    expect(updater.current).toContain("[Confirmed] $50k");

    // Provider error keeps [Confirmed] state untouched.
    mode = "fail";
    updater.scheduleUpdate("Customer: Maybe something else.");
    await vi.advanceTimersByTimeAsync(20);
    await updater.drain();
    expect(llmCalls).toBe(3);
    expect(updater.current).toContain("[Confirmed] $50k");

    // Timeout keeps [Confirmed] state untouched.
    mode = "hang";
    updater.scheduleUpdate("Customer: Still thinking.");
    const dp = updater.drain();
    await vi.advanceTimersByTimeAsync(CALL_STATE_TIMEOUT_MS + 100);
    await dp;
    expect(llmCalls).toBe(4);
    expect(updater.current).toContain("[Confirmed] $50k");

    // P2_BACKGROUND quota shed (6/8 = 75%) MUST skip LLM invocation completely (mutating to P0_LIVE fails!).
    mode = "ok";
    gov.recordRequest(["fake", null, null], 10);
    gov.recordRequest(["fake", null, null], 10);
    expect(gov.currentUsage(["fake", null, null]).rpm).toBe(6);
    updater.scheduleUpdate("Customer: What about 30k?");
    await vi.advanceTimersByTimeAsync(20);
    await updater.drain();
    expect(llmCalls).toBe(4);
    expect(updater.current).toContain("[Confirmed] $50k");
  });
});
