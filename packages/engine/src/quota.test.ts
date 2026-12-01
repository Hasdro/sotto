/** Tests for per-provider RPM/TPM QuotaGovernor and priority shedding (Slice 5). */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  defaultPriorityForStage,
  estimateRequestTokens,
  extractRetryAfterMs,
  isRateLimitError,
  providerKeyFor,
  QuotaGovernor,
  QuotaShedError,
} from "./quota.ts";
import { type LLMRequest, realClock } from "./types.ts";

const REQ: LLMRequest = {
  system: "s".repeat(40),
  messages: [{ role: "user", content: "hello world" }],
  max_tokens: 100,
  temperature: 0,
  settings: {},
};

afterEach(() => {
  vi.useRealTimers();
});

describe("QuotaGovernor", () => {
  it("keys rolling 60 s RPM/TPM windows by (provider, apiKeyEnv, baseUrl)", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance", "Date"],
    });
    const gov = new QuotaGovernor(realClock, {
      defaultLimits: { rpm: 4, tpm: 1000 },
    });
    const k1 = providerKeyFor({
      provider: "openai_compatible",
      model: "m1",
      api_key_env: "GROQ_API_KEY",
      base_url: "https://api.groq.com/openai/v1",
    });
    const k2 = providerKeyFor({
      provider: "openai_compatible",
      model: "m2",
      api_key_env: "GEMINI_API_KEY",
      base_url: "https://generativelanguage.googleapis.com/v1beta/openai/",
    });

    for (let i = 0; i < 3; i += 1) {
      expect(gov.allow(k1, { priority: "P0_LIVE", estTokens: 10 }).allowed).toBe(true);
      gov.recordRequest(k1, 10);
    }

    // 3/4 RPM = 75%: P2_BACKGROUND sheds while P0_LIVE and other providers remain unaffected.
    const bg = gov.allow(k1, { priority: "P2_BACKGROUND", estTokens: 10 });
    expect(bg.allowed).toBe(false);
    expect(bg.reason).toBe("background_shed_threshold");
    expect(gov.allow(k1, { priority: "P0_LIVE", estTokens: 10 }).allowed).toBe(true);
    expect(gov.allow(k2, { priority: "P2_BACKGROUND", estTokens: 10 }).allowed).toBe(true);

    // After 60 s rolling window expires, P2_BACKGROUND is allowed again.
    await vi.advanceTimersByTimeAsync(60_001);
    expect(gov.allow(k1, { priority: "P2_BACKGROUND", estTokens: 10 }).allowed).toBe(true);
  });

  it("sheds P2_BACKGROUND on TPM threshold and reconciles per-request handles idempotently", () => {
    const gov = new QuotaGovernor(realClock, {
      defaultLimits: { rpm: 10, tpm: 1000 },
    });
    const k = providerKeyFor({ provider: "fake", model: "m" });
    const h1 = gov.recordRequest(k, 100);
    const h2 = gov.recordRequest(k, 500);
    expect(gov.currentUsage(k)).toEqual({ rpm: 2, tpm: 600 });

    // Reconcile h1 only; repeating reconciliation on h1 is a no-op.
    gov.recordActualUsage(k, { estimatedTokens: 100, actualTokens: 300, entry: h1 });
    gov.recordActualUsage(k, { estimatedTokens: 100, actualTokens: 999, entry: h1 });
    expect(h1.tokens).toBe(300);
    expect(h2.tokens).toBe(500);
    expect(gov.currentUsage(k)).toEqual({ rpm: 2, tpm: 800 });

    // 800 / 1000 = 80% >= 75%: P2_BACKGROUND sheds, P1_SAFETY & P0_LIVE proceed.
    expect(gov.allow(k, { priority: "P2_BACKGROUND", estTokens: 50 }).allowed).toBe(false);
    expect(gov.allow(k, { priority: "P1_SAFETY", estTokens: 50 }).allowed).toBe(true);
    expect(gov.allow(k, { priority: "P0_LIVE", estTokens: 50 }).allowed).toBe(true);
  });

  it("supports limitsByKey overrides, P1_SAFETY TPM limit, and default 15s 429 cooldown", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance", "Date"],
    });
    const customKey = providerKeyFor({
      provider: "openai_compatible",
      model: "m",
      api_key_env: "CUSTOM_KEY",
      base_url: "https://api.example.com/v1",
    });
    const gov = new QuotaGovernor(realClock, {
      defaultLimits: { rpm: 2, tpm: 100, backgroundShedRatio: 0.75 },
      limitsByKey: [[customKey, { rpm: 5, tpm: 200, backgroundShedRatio: 0.75 }]],
    });
    expect(gov.limitsFor(customKey)).toEqual({ rpm: 5, tpm: 200, backgroundShedRatio: 0.75 });
    const k = providerKeyFor({ provider: "fake", model: "m" });
    expect(gov.inCooldown(k)).toBe(false);

    // Fallback reconciliation when entry handle is omitted.
    gov.recordActualUsage(k, { estimatedTokens: 0, actualTokens: 60 });
    gov.recordRequest(k, 40);
    expect(gov.currentUsage(k)).toEqual({ rpm: 2, tpm: 100 });
    gov.recordActualUsage(k, { estimatedTokens: 40, actualTokens: 50 });
    expect(gov.currentUsage(k)).toEqual({ rpm: 2, tpm: 110 });

    expect(gov.allow(k, { priority: "P1_SAFETY", estTokens: 1 })).toEqual({
      allowed: false,
      reason: "safety_hard_limit",
    });

    // TPM limit alone triggers P1_SAFETY hard limit even when RPM < limit
    gov.recordRequest(customKey, 200);
    expect(gov.allow(customKey, { priority: "P1_SAFETY", estTokens: 1 })).toEqual({
      allowed: false,
      reason: "safety_hard_limit",
    });

    // Default 429 cooldown (15_000 ms) when retryAfterMs is omitted
    gov.record429(k);
    expect(gov.inCooldown(k)).toBe(true);
    expect(gov.allow(k, { priority: "P0_LIVE", estTokens: 1 })).toEqual({
      allowed: false,
      reason: "http_429_cooldown",
      cooldown: true,
    });
    await vi.advanceTimersByTimeAsync(14_999);
    expect(gov.inCooldown(k)).toBe(true);
    await vi.advanceTimersByTimeAsync(2);
    expect(gov.inCooldown(k)).toBe(false);
  });

  it("classifies stage priorities, estimates request tokens, and detects 429 retry-after", () => {
    expect(defaultPriorityForStage("suggest")).toBe("P0_LIVE");
    expect(defaultPriorityForStage("suggest_backup")).toBe("P0_LIVE");
    expect(defaultPriorityForStage("call_state")).toBe("P2_BACKGROUND");
    expect(defaultPriorityForStage("context_merge")).toBe("P2_BACKGROUND");
    expect(defaultPriorityForStage("quality_judge")).toBe("P2_BACKGROUND");
    expect(estimateRequestTokens(REQ)).toBeGreaterThan(100);

    const errMs = Object.assign(new Error("429"), { statusCode: 429, retryAfterMs: 3200 });
    expect(isRateLimitError(errMs)).toBe(true);
    expect(extractRetryAfterMs(errMs)).toBe(3200);
    expect(isRateLimitError(new Error("boom"))).toBe(false);
    expect(isRateLimitError(null)).toBe(false);
    expect(extractRetryAfterMs(null)).toBeNull();

    const errHdr = Object.assign(new Error("429"), {
      statusCode: 429,
      response: { headers: { "retry-after": "5" } },
    });
    expect(extractRetryAfterMs(errHdr)).toBe(5000);
    expect(
      extractRetryAfterMs(
        Object.assign(new Error("429"), {
          status: 429,
          response: { headers: new Headers({ "retry-after": "2" }) },
        }),
      ),
    ).toBe(2000);
    expect(
      extractRetryAfterMs(
        Object.assign(new Error("429"), {
          status: 429,
          response: { headers: new Headers({ "Retry-After": "0.5" }) },
        }),
      ),
    ).toBe(1000);
    expect(
      extractRetryAfterMs(
        Object.assign(new Error("429"), {
          statusCode: 429,
          response: { headers: { "retry-after": "invalid" } },
        }),
      ),
    ).toBeNull();
    expect(new QuotaShedError("shed").name).toBe("QuotaShedError");
  });
});
