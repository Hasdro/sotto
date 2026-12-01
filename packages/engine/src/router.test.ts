/**
 * ZC-06 + Slice 5 router tests: platform demotion, failure reporting, quota priority shedding,
 * 429 cooldown enforcement/expiry, outer abort cleanup, and cache telemetry.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { providerKeyFor, QuotaGovernor, QuotaShedError } from "./quota.ts";
import {
  AllProvidersFailed,
  isDemoted,
  ModelRouter,
  type PlatformRoute,
  type PrimaryFailure,
  type RouteResult,
  setFailureReporter,
} from "./router.ts";
import type { LLMAdapter, LLMChunk, LLMRequest, LLMUsage } from "./types.ts";
import { realClock } from "./types.ts";

const REQ: LLMRequest = {
  system: "",
  messages: [{ role: "user", content: "hi" }],
  max_tokens: 50,
  temperature: 0,
  settings: {},
};

class Scripted implements LLMAdapter {
  readonly model = "m";
  calls = 0;
  readonly provider: string;
  private readonly opts: { delay?: number; text?: string; fail?: boolean };
  constructor(provider: string, opts: { delay?: number; text?: string; fail?: boolean }) {
    this.provider = provider;
    this.opts = opts;
  }
  async warm() {}
  async *stream(_req: LLMRequest, signal: AbortSignal) {
    this.calls += 1;
    if (this.opts.delay) await realClock.sleep(this.opts.delay, signal);
    if (signal.aborted) return;
    if (this.opts.fail) throw new Error(`${this.provider} down`);
    yield this.opts.text ?? "ok";
  }
}

function stages(demotedUntil?: number): Record<string, PlatformRoute> {
  return {
    suggest: {
      provider: "p",
      model: "m",
      first_token_ms: 60,
      vendor: "groq",
      ...(demotedUntil === undefined ? {} : { demoted_until: demotedUntil }),
    },
    suggest_backup: { provider: "b", model: "m", first_token_ms: 60, vendor: "gemini" },
  };
}

async function collect(
  router: ModelRouter,
  result: RouteResult,
  signal?: AbortSignal,
): Promise<string> {
  let out = "";
  for await (const t of router.stream("suggest", REQ, {
    t0: realClock.now(),
    result,
    ...(signal ? { signal } : {}),
  })) {
    out += t;
  }
  return out;
}

afterEach(() => {
  setFailureReporter(null);
  vi.useRealTimers();
});

describe("platform demotion (ZC-06)", () => {
  it("uses the backup first while the primary's vendor is demoted", async () => {
    const p = new Scripted("p", { text: "P" });
    const b = new Scripted("b", { text: "B" });
    const r = new ModelRouter(
      stages(Date.now() + 60_000),
      (route) => (route.provider === "p" ? p : b),
      realClock,
    );
    const result: RouteResult = {};
    expect(await collect(r, result)).toBe("B");
    expect(result.winner).toBe("backup");
    expect(result.fallbackReason).toBe("demoted");
    expect(p.calls).toBe(0);
  });

  it("goes back to the primary once the demotion has ended", async () => {
    const p = new Scripted("p", { text: "P" });
    const b = new Scripted("b", { text: "B" });
    const r = new ModelRouter(
      stages(Date.now() - 1),
      (route) => (route.provider === "p" ? p : b),
      realClock,
    );
    const result: RouteResult = {};
    expect(await collect(r, result)).toBe("P");
    expect(result.winner).toBe("primary");
    expect(isDemoted(stages(Date.now() - 1).suggest as PlatformRoute)).toBe(false);
  });

  it("tries the demoted primary when the backup fails, so the agent still gets a card", async () => {
    const p = new Scripted("p", { text: "P" });
    const b = new Scripted("b", { fail: true });
    const r = new ModelRouter(
      stages(Date.now() + 60_000),
      (route) => (route.provider === "p" ? p : b),
      realClock,
    );
    const result: RouteResult = {};
    expect(await collect(r, result)).toBe("P");
    expect(result.winner).toBe("primary");
  });

  it("fails only when both fail", async () => {
    const r = new ModelRouter(
      stages(Date.now() + 60_000),
      (route) => new Scripted(route.provider, { fail: true }),
      realClock,
    );
    await expect(collect(r, {})).rejects.toBeInstanceOf(AllProvidersFailed);
  });

  it("without a backup the demoted primary still runs", async () => {
    const only = { suggest: stages(Date.now() + 60_000).suggest as PlatformRoute };
    const r = new ModelRouter(only, () => new Scripted("p", { text: "P" }), realClock);
    expect(await collect(r, {})).toBe("P");
  });
});

describe("primary failure reports", () => {
  it("reports errors and first-token timeouts of the primary, never of the backup", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
    const seen: PrimaryFailure[] = [];
    setFailureReporter((f) => seen.push(f));
    const failing = new ModelRouter(
      stages(),
      (route) =>
        new Scripted(route.provider, route.provider === "p" ? { fail: true } : { text: "B" }),
      realClock,
    );
    const failP = collect(failing, {});
    await vi.advanceTimersByTimeAsync(0);
    expect(await failP).toBe("B");
    const slow = new ModelRouter(
      stages(),
      (route) =>
        new Scripted(route.provider, route.provider === "p" ? { delay: 400 } : { text: "B" }),
      realClock,
    );
    const slowP = collect(slow, {});
    await vi.advanceTimersByTimeAsync(100);
    expect(await slowP).toBe("B");
    expect(seen).toEqual([
      { stage: "suggest", provider: "groq", reason: "error" },
      { stage: "suggest", provider: "groq", reason: "timeout" },
    ]);
  });

  it("a reporter that throws never breaks a call", async () => {
    setFailureReporter(() => {
      throw new Error("offline");
    });
    const r = new ModelRouter(
      stages(),
      (route) =>
        new Scripted(route.provider, route.provider === "p" ? { fail: true } : { text: "B" }),
      realClock,
    );
    expect(await collect(r, {})).toBe("B");
  });
});

describe("quota & usage telemetry integration", () => {
  it("sheds P2_BACKGROUND call_state under quota pressure while letting suggest run", async () => {
    const mSuggest = new Scripted("p", { text: "SAY: Book Thursday." });
    const mState = new Scripted("s", { text: "Stage: Discovery" });
    const gov = new QuotaGovernor(realClock, { defaultLimits: { rpm: 4, tpm: 50_000 } });
    const r = new ModelRouter(
      {
        suggest: {
          provider: "openai_compatible",
          model: "m-suggest",
          api_key_env: "GROQ_API_KEY",
          base_url: "https://api.groq.com/openai/v1",
          first_token_ms: 500,
        },
        call_state: {
          provider: "openai_compatible",
          model: "m-state",
          api_key_env: "GROQ_API_KEY",
          base_url: "https://api.groq.com/openai/v1",
        },
      },
      (route) => (route.model === "m-suggest" ? mSuggest : mState),
      realClock,
      new Set(),
      gov,
    );

    for (let i = 0; i < 3; i += 1) {
      expect(await collect(r, {})).toBe("SAY: Book Thursday.");
    }
    const ctrl = new AbortController();
    let shed = false;
    try {
      for await (const _chunk of r.stream("call_state", REQ, {
        t0: realClock.now(),
        signal: ctrl.signal,
      })) {
        /* empty */
      }
    } catch (err) {
      shed = err instanceof QuotaShedError;
    }
    expect(shed).toBe(true);
    expect(mState.calls).toBe(0);
    expect(await collect(r, {})).toBe("SAY: Book Thursday.");
  });

  it("enforces 429 cooldown without bypassing on backup error, recovers after expiry, and records pre-winner/zero usage", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance", "Date"],
    });
    let primaryAttempts = 0;
    let primaryHealthy = false;
    let backupFails = false;
    const primaryAdapter: LLMAdapter = {
      provider: "openai_compatible",
      model: "m1",
      warm: async () => {},
      async *stream() {
        yield* [];
        throw new Error("unused");
      },
      async *streamChunks(): AsyncIterable<LLMChunk> {
        primaryAttempts += 1;
        if (!primaryHealthy) {
          yield* [];
          throw Object.assign(new Error("rate limited"), {
            statusCode: 429,
            retryAfterMs: 10_000,
          });
        }
        yield {
          text: "",
          usage: { prompt_tokens: 0, completion_tokens: 0, cached_tokens: 0 },
        };
        yield { text: "SAY: Primary recovered." };
      },
    };
    const backupAdapter: LLMAdapter = {
      provider: "openai_compatible",
      model: "m2",
      warm: async () => {},
      async *stream() {
        yield "SAY: Backup ok.";
      },
      async *streamChunks(): AsyncIterable<LLMChunk> {
        if (backupFails) {
          yield* [];
          throw new Error("backup down");
        }
        yield { text: "SAY: Backup ok." };
        const usage: LLMUsage = {
          prompt_tokens: 200,
          completion_tokens: 20,
          cached_tokens: 150,
          cache_read_input_tokens: 150,
          cache_creation_input_tokens: 0,
        };
        yield { text: "", usage };
      },
    };
    const r = new ModelRouter(
      {
        suggest: {
          provider: "openai_compatible",
          model: "m1",
          api_key_env: "GROQ_API_KEY",
          base_url: "https://api.groq.com/openai/v1",
          first_token_ms: 500,
        },
        suggest_backup: {
          provider: "openai_compatible",
          model: "m2",
          api_key_env: "GEMINI_API_KEY",
          base_url: "https://generativelanguage.googleapis.com/v1beta/openai/",
          first_token_ms: 500,
        },
      },
      (route) => (route.model === "m1" ? primaryAdapter : backupAdapter),
      realClock,
    );

    const res1: RouteResult = {};
    expect(await collect(r, res1)).toBe("SAY: Backup ok.");
    expect(primaryAttempts).toBe(1);
    expect(res1).toMatchObject({
      winner: "backup",
      promptTokens: 200,
      completionTokens: 20,
      cachedTokens: 150,
      cacheReadInputTokens: 150,
      cacheCreationInputTokens: 0,
      cacheHitRatio: 0.75,
    });

    // Fix 3: When primary is in 429 cooldown and backup ALSO fails, primary MUST NOT be invoked!
    backupFails = true;
    await expect(collect(r, {})).rejects.toBeInstanceOf(AllProvidersFailed);
    expect(primaryAttempts).toBe(1);

    // After 10s cooldown expires, primary runs again and pre-winner usage + 0 prompt_tokens are handled
    backupFails = false;
    primaryHealthy = true;
    await vi.advanceTimersByTimeAsync(10_001);
    expect(r.quota.inCooldown(providerKeyFor(r.route("suggest")))).toBe(false);
    const res3: RouteResult = {};
    expect(await collect(r, res3)).toBe("SAY: Primary recovered.");
    expect(primaryAttempts).toBe(2);
    expect(res3.winner).toBe("primary");
    expect(res3.cacheHitRatio).toBe(0);

    // If backup is also cooled down, P0_LIVE throws QuotaShedError cleanly (cleaning up outer abort listener).
    const outerCtrl = new AbortController();
    r.quota.record429(providerKeyFor(r.route("suggest")), 10_000);
    r.quota.record429(providerKeyFor(r.route("suggest_backup")), 10_000);
    await expect(collect(r, {}, outerCtrl.signal)).rejects.toBeInstanceOf(QuotaShedError);

    // Single-route stage without backup throws QuotaShedError cleanly when cooled down
    const single = new ModelRouter(
      { suggest: { provider: "fake", model: "m" } },
      () => primaryAdapter,
      realClock,
    );
    single.quota.record429(["fake", null, null], 5000);
    await expect(collect(single, {})).rejects.toBeInstanceOf(QuotaShedError);
  });
});
