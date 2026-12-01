/** Tests for Slice 3 pluggable ContextEnvelope & context_merge distillation. */
import { afterEach, describe, expect, it, vi } from "vitest";
import fixture from "./__tests__/bundle.json" with { type: "json" };
import {
  CONTEXT_MERGE_TIMEOUT_MS,
  ContextEnvelope,
  formatCompanyDna,
  MAX_CALL_CONTEXT_WORDS,
} from "./context.ts";
import { QuotaGovernor } from "./quota.ts";
import { ModelRouter } from "./router.ts";
import {
  type CallBundle,
  type ContextSource,
  type EngineConfig,
  type LLMAdapter,
  type LLMRequest,
  realClock,
} from "./types.ts";

const bundle = fixture.bundle as unknown as CallBundle;
const mergePrompt = bundle.prompts.context_merge;

afterEach(() => {
  vi.useRealTimers();
});

function src(
  kind: ContextSource["kind"],
  content: string,
  priority = 50,
  id?: string,
): ContextSource {
  return {
    source_id: id ?? `src-${kind}`,
    kind,
    label: kind,
    content,
    priority,
    updated_at: 1_700_000_000_000,
  };
}

describe("ContextEnvelope & context_merge", () => {
  it("formats dna_fields with legacy dedup, falls back to company.context, and supports remove()", () => {
    const emptyFields = {
      product_offer: "",
      target_buyer_icp: "",
      differentiators_proof: "ISO-27001 certified",
      pricing_terms_bounds: "",
      never_promise_rules: "",
      default_call_goal: "",
      legacy_migrated_context: "ISO-27001 certified",
    };
    // Deduplicates legacy_migrated_context when identical to differentiators_proof
    expect(formatCompanyDna({ dna: "", dna_fields: emptyFields, context: "" })).toBe(
      "Differentiators & verified proof: ISO-27001 certified",
    );
    // Preserves legacy_migrated_context when distinct
    expect(
      formatCompanyDna({
        dna: "",
        dna_fields: { ...emptyFields, legacy_migrated_context: "Legacy onboarding notes" },
        context: "",
      }),
    ).toContain("Legacy context: Legacy onboarding notes");
    // Falls back to legacy company.context when dna_fields are all empty
    expect(
      formatCompanyDna({
        dna: "",
        dna_fields: { ...emptyFields, differentiators_proof: "", legacy_migrated_context: "" },
        context: "Legacy string context",
      }),
    ).toBe("Legacy string context");

    const env = new ContextEnvelope({
      company: { ...bundle.company, dna: "", context: "" },
      sources: [src("agent_note", "Remove me", 80, "note-a")],
    });
    expect(env.brief).toContain("Remove me");
    env.remove("non-existent");
    env.remove("note-a");
    expect(env.brief).toBe("");
  });

  it("auto-attaches company_dna (priority 100) and respects withheld empty DNA", () => {
    const withDna = new ContextEnvelope({
      company: {
        ...bundle.company,
        dna: "What we sell: Cloud ERP\nNever promise: Custom SLAs",
      },
    });
    expect(withDna.activeSources()).toEqual([
      expect.objectContaining({
        kind: "company_dna",
        priority: 100,
        content: "What we sell: Cloud ERP\nNever promise: Custom SLAs",
      }),
    ]);

    const withheld = new ContextEnvelope({
      company: { ...bundle.company, dna: "", context: "" },
    });
    expect(withheld.activeSources()).toEqual([]);
    expect(formatCompanyDna(withheld.company)).toBe("");
  });

  it("enforces org context_sources toggles and defaults unknown integration:* keys to true", () => {
    const engineConfig: EngineConfig = {
      ...(bundle.engine_config as EngineConfig),
      context_sources: {
        company_dna: false,
        playbook: true,
        call_state: true,
        agent_note: true,
        prior_calls: false,
        game_plan: true,
        "crm:zoho": true,
        "integration:hubspot": false,
      },
    };
    const env = new ContextEnvelope({
      company: { ...bundle.company, dna: "Secret DNA" },
      engineConfig,
      sources: [
        src("agent_note", "CFO cares about Q1 rollout.", 80),
        src("prior_calls", "Discussed pricing last week.", 70),
        src("crm:zoho", "Stage: Negotiation", 60),
        src("integration:hubspot", "Disabled HubSpot deal", 50),
        src("integration:salesforce-eu", "New auto-enabled SFDC context", 55),
      ],
    });

    const kinds = env.activeSources().map((s) => s.kind);
    expect(kinds).toEqual(["agent_note", "crm:zoho", "integration:salesforce-eu"]);
    expect(kinds).not.toContain("company_dna");
    expect(kinds).not.toContain("prior_calls");
    expect(kinds).not.toContain("integration:hubspot");
  });

  it("compacts synchronously with 0 LLM calls when <= 1 light source or small total length", async () => {
    let calls = 0;
    const adapter: LLMAdapter = {
      provider: "fake",
      model: "merge",
      warm: async () => {},
      async *stream() {
        calls += 1;
        yield "Should not run";
      },
    };
    const router = new ModelRouter(
      { context_merge: { provider: "fake", model: "merge" } },
      () => adapter,
      realClock,
    );

    const light = new ContextEnvelope({
      company: bundle.company,
      sources: [src("agent_note", "Follow-up with CFO on timeline, price sensitive", 80)],
    });
    light.scheduleMerge({ router, prompt: mergePrompt, now: 0 });
    const out1 = await light.merge({ router, prompt: mergePrompt, now: 0 });
    expect(calls).toBe(0);
    expect(out1).toContain("Follow-up with CFO on timeline, price sensitive");

    const tinyMulti = new ContextEnvelope({
      company: bundle.company,
      sources: [src("agent_note", "Price sensitive", 80), src("crm:zoho", "Stage: Demo", 60)],
    });
    const out2 = await tinyMulti.merge({ router, prompt: mergePrompt, now: 0 });
    expect(calls).toBe(0);
    expect(out2).toContain("Price sensitive");
    expect(out2).toContain("Stage: Demo");

    // Single long source (> 180 words or > 1000 chars) DOES require distillation
    const singleLong = new ContextEnvelope({
      company: bundle.company,
      sources: [src("crm:zoho", "detail ".repeat(190), 80)],
    });
    expect(singleLong.needsDistillation()).toBe(true);
  });

  it("distills multiple substantial sources, deduplicates concurrent merge(), and strips ---turn---", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
    const seen: LLMRequest[] = [];
    const adapter: LLMAdapter = {
      provider: "fake",
      model: "merge",
      warm: async () => {},
      async *stream(req, signal) {
        seen.push(req);
        await realClock.sleep(20, signal);
        const words = Array.from({ length: 210 }, (_, i) => `brief${i}`).join(" ");
        yield words;
      },
    };
    const router = new ModelRouter(
      { context_merge: { provider: "fake", model: "merge" } },
      () => adapter,
      realClock,
    );
    const env = new ContextEnvelope({
      company: {
        ...bundle.company,
        dna: "Product: Sotto\nNever promise: Free seats",
        engine_config: {
          ...(bundle.engine_config as EngineConfig),
          context_sources: {
            company_dna: false,
            agent_note: true,
            "crm:zoho": true,
            prior_calls: true,
          },
        },
      },
      sources: [
        src("agent_note", `Note with ---turn--- marker ${"detail ".repeat(40)}`, 80),
        src("crm:zoho", `Zoho deal stage Qualification ${"record ".repeat(40)}`, 70),
        src("prior_calls", `Prior call committed to Thursday demo ${"history ".repeat(30)}`, 60),
      ],
    });
    const p1 = env.merge({ router, prompt: mergePrompt, now: 100 });
    const p2 = env.merge({ router, prompt: mergePrompt, now: 100 });
    await vi.advanceTimersByTimeAsync(50);
    const [distilled1, distilled2] = await Promise.all([p1, p2]);
    expect(distilled1).toBe(distilled2);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.system).toContain("Distill the pre-call context sources");
    expect(seen[0]?.messages[0]?.content).not.toContain("---turn---");
    expect(seen[0]?.messages[0]?.content).toContain("<company_dna>\n(none)\n</company_dna>");
    expect(distilled1.split(/\s+/).length).toBeLessThanOrEqual(MAX_CALL_CONTEXT_WORDS);
    expect(env.brief).toBe(distilled1);
  });

  it("falls back cleanly to deterministic sync compaction on offline, empty LLM, timeout, outer abort, error, or quota shed", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
    const longSources = [
      src("agent_note", `Urgent note ${"alpha ".repeat(55)}`, 90),
      src("crm:zoho", `CRM record ${"beta ".repeat(55)}`, 70),
    ];

    // 1. Offline / missing route
    const emptyRouter = new ModelRouter(
      {},
      () => {
        throw new Error("unused");
      },
      realClock,
    );
    const envOffline = new ContextEnvelope({ company: bundle.company, sources: longSources });
    const offlineBrief = await envOffline.merge({
      router: emptyRouter,
      prompt: mergePrompt,
      now: 0,
    });
    expect(offlineBrief).toContain("Urgent note");
    expect(offlineBrief.split(/\s+/).length).toBeLessThanOrEqual(MAX_CALL_CONTEXT_WORDS);

    // 2. P2_BACKGROUND quota shed
    const gov = new QuotaGovernor(realClock, { defaultLimits: { rpm: 1, tpm: 10_000 } });
    gov.recordRequest(["fake", null, null], 10);
    let modelCalled = false;
    const routerShed = new ModelRouter(
      { context_merge: { provider: "fake", model: "m" } },
      () => ({
        provider: "fake",
        model: "m",
        warm: async () => {},
        async *stream() {
          modelCalled = true;
          yield "LLM summary";
        },
      }),
      realClock,
      new Set(),
      gov,
    );
    const envShed = new ContextEnvelope({ company: bundle.company, sources: longSources });
    const shedBrief = await envShed.merge({ router: routerShed, prompt: mergePrompt, now: 0 });
    expect(modelCalled).toBe(false);
    expect(shedBrief).toContain("Urgent note");

    // 3. Empty LLM response -> fallback
    const routerEmpty = new ModelRouter(
      { context_merge: { provider: "fake", model: "m" } },
      () => ({
        provider: "fake",
        model: "m",
        warm: async () => {},
        async *stream() {
          yield "   ";
        },
      }),
      realClock,
    );
    const envEmpty = new ContextEnvelope({ company: bundle.company, sources: longSources });
    expect(await envEmpty.merge({ router: routerEmpty, prompt: mergePrompt, now: 0 })).toContain(
      "Urgent note",
    );

    // 4. Timeout -> fallback
    const routerSlow = new ModelRouter(
      { context_merge: { provider: "fake", model: "m" } },
      () => ({
        provider: "fake",
        model: "m",
        warm: async () => {},
        async *stream(_req, signal) {
          await realClock.sleep(CONTEXT_MERGE_TIMEOUT_MS + 1000, signal);
          if (!signal.aborted) yield "Too late";
        },
      }),
      realClock,
    );
    const envSlow = new ContextEnvelope({ company: bundle.company, sources: longSources });
    const slowP = envSlow.merge({
      router: routerSlow,
      prompt: mergePrompt,
      now: 0,
      timeoutMs: 100,
    });
    await vi.advanceTimersByTimeAsync(150);
    expect(await slowP).toContain("Urgent note");

    // 5. Outer AbortSignal + scheduleMerge -> fallback
    const envAborted = new ContextEnvelope({ company: bundle.company, sources: longSources });
    const ctrl = new AbortController();
    envAborted.scheduleMerge({
      router: routerSlow,
      prompt: mergePrompt,
      now: 0,
      signal: ctrl.signal,
    });
    ctrl.abort();
    await vi.advanceTimersByTimeAsync(10);
    expect(envAborted.brief).toContain("Urgent note");

    // 6. Model throws error
    const routerErr = new ModelRouter(
      { context_merge: { provider: "fake", model: "m" } },
      () => ({
        provider: "fake",
        model: "m",
        warm: async () => {},
        async *stream() {
          yield* [];
          throw new Error("provider down");
        },
      }),
      realClock,
    );
    const envErr = new ContextEnvelope({ company: bundle.company, sources: longSources });
    const errBrief = await envErr.merge({ router: routerErr, prompt: mergePrompt, now: 0 });
    expect(errBrief).toContain("Urgent note");
  });
});
