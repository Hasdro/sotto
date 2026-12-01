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
  it("runs asynchronously, coalesces rapid updates, enforces 120 words, and invokes onUpdate", async () => {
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
    updater.scheduleUpdate("Customer: We need annual pricing---turn---now.");
    updater.scheduleUpdate("Customer: Does annual include SSO onboarding?");
    expect(updater.current).toBe("");

    const drainP = updater.drain();
    await vi.advanceTimersByTimeAsync(200);
    await drainP;

    expect(seen).toHaveLength(2); // first + coalesced second
    expect(seen[0]?.messages[0]?.content).not.toContain("---turn---");
    expect(updater.current.split(/\s+/).length).toBeLessThanOrEqual(MAX_STATE_WORDS);
    expect(updates.at(-1)).toBe(updater.current);

    updater.close();
    updater.scheduleUpdate("Customer: After close.");
    expect(seen).toHaveLength(2);
  });

  it("preserves prior [Confirmed] state on error, timeout, or P2_BACKGROUND quota shed", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance", "Date"],
    });
    let mode: "ok" | "fail" | "hang" = "ok";
    const gov = new QuotaGovernor(realClock, { defaultLimits: { rpm: 4, tpm: 50_000 } });
    const adapter: LLMAdapter = {
      provider: "fake",
      model: "state",
      warm: async () => {},
      async *stream(_req, signal) {
        if (mode === "fail") {
          yield* [];
          throw new Error("down");
        }
        if (mode === "hang") {
          await realClock.sleep(CALL_STATE_TIMEOUT_MS + 5000, signal);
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
    expect(updater.current).toContain("[Confirmed] $50k");

    // Provider error keeps [Confirmed] state untouched.
    mode = "fail";
    updater.scheduleUpdate("Customer: Maybe something else.");
    await vi.advanceTimersByTimeAsync(20);
    await updater.drain();
    expect(updater.current).toContain("[Confirmed] $50k");

    // Timeout keeps [Confirmed] state untouched.
    mode = "hang";
    updater.scheduleUpdate("Customer: Still thinking.");
    const dp = updater.drain();
    await vi.advanceTimersByTimeAsync(CALL_STATE_TIMEOUT_MS + 100);
    await dp;
    expect(updater.current).toContain("[Confirmed] $50k");

    // Quota shed keeps [Confirmed] state untouched.
    mode = "ok";
    gov.recordRequest(["fake", null, null], 10); // 3/4 = 75% -> P2_BACKGROUND sheds
    updater.scheduleUpdate("Customer: What about 30k?");
    await vi.advanceTimersByTimeAsync(20);
    await updater.drain();
    expect(updater.current).toContain("[Confirmed] $50k");
  });
});
