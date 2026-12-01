/**
 * Pluggable Call Context Envelope & `context_merge` distillation (Slice 3 / D-138 / D-140).
 *
 * Manages normalized `ContextSource[]` entries (company DNA, agent note, prior calls, game plan,
 * CRM records, and arbitrary `integration:*` providers), honors org `engine_config.context_sources`
 * toggles (defaulting unknown `integration:*` keys to enabled `true`), performs deterministic
 * 0 ms compaction when light, and distills larger multi-source contexts via `context_merge` under
 * `P2_BACKGROUND` quota gating with offline/timeout/error fallback.
 */
import { type ContextSource, parseContextSource } from "@sotto/shared";
import { renderPrompt, splitTurn, stripTurnMarker } from "./prompts.ts";
import type { ModelRouter } from "./router.ts";
import { enforceWordLimit } from "./turns.ts";
import {
  type Clock,
  type CompanyDna,
  type CompanyProfile,
  type EngineConfig,
  type PromptRecord,
  realClock,
} from "./types.ts";

export const MAX_CALL_CONTEXT_WORDS = 180;
export const CONTEXT_MERGE_TIMEOUT_MS = 5000;
const SYNC_MULTI_MAX_WORDS = 80;
const SYNC_MULTI_MAX_CHARS = 450;
const SYNC_SINGLE_MAX_CHARS = 1000;

const DNA_SECTIONS: readonly (readonly [keyof CompanyDna, string])[] = [
  ["product_offer", "What we sell"],
  ["target_buyer_icp", "Target buyer & problems"],
  ["differentiators_proof", "Differentiators & verified proof"],
  ["pricing_terms_bounds", "Pricing, plans & bounds"],
  ["never_promise_rules", "Never promise"],
  ["default_call_goal", "Default call goal"],
];

/** Format structured `company_dna` fields concisely, keeping legacy text without duplication. */
export function formatCompanyDna(
  company: Pick<CompanyProfile, "dna" | "dna_fields" | "context">,
): string {
  const preformatted = company.dna?.trim();
  if (preformatted) return preformatted;
  const fields = company.dna_fields;
  if (fields) {
    const lines: string[] = [];
    for (const [key, label] of DNA_SECTIONS) {
      const val = (fields[key] ?? "").trim();
      if (val) lines.push(`${label}: ${val}`);
    }
    const legacy = (fields.legacy_migrated_context ?? "").trim();
    const diff = (fields.differentiators_proof ?? "").trim();
    if (legacy && legacy !== diff) lines.push(`Legacy context: ${legacy}`);
    if (lines.length) return lines.join("\n");
  }
  return company.context?.trim() ?? "";
}

/** Check org `context_sources` toggle; unknown/new `integration:*` keys default to `true`. */
export function isContextSourceEnabled(
  kind: string,
  engineConfig?: Pick<EngineConfig, "context_sources"> | null,
): boolean {
  const map = engineConfig?.context_sources;
  if (!map || !Object.hasOwn(map, kind)) return true;
  return Boolean(map[kind]);
}

function wordCount(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

export type ContextEnvelopeOpts = {
  company: CompanyProfile;
  engineConfig?: EngineConfig | undefined;
  clock?: Clock | undefined;
  sources?: readonly ContextSource[] | undefined;
};

/** Manages pluggable pre-call context sources and produces a <= 180 word `<call_context>`. */
export class ContextEnvelope {
  readonly company: CompanyProfile;
  private readonly engineConfig: EngineConfig | undefined;
  private readonly clock: Clock;
  private readonly store = new Map<string, ContextSource>();
  private mergedBrief: string | null = null;
  private merging: Promise<string> | null = null;

  constructor(opts: ContextEnvelopeOpts) {
    this.company = opts.company;
    this.engineConfig = opts.engineConfig ?? opts.company.engine_config;
    this.clock = opts.clock ?? realClock;

    const dnaText = formatCompanyDna(opts.company);
    if (dnaText) {
      this.upsert({
        source_id: "company_dna",
        kind: "company_dna",
        label: "Company DNA",
        content: dnaText,
        priority: 100,
        updated_at: 0,
      });
    }
    if (opts.sources) {
      for (const s of opts.sources) this.upsert(s);
    }
  }

  upsert(source: ContextSource): void {
    const valid = parseContextSource(source);
    this.store.set(valid.source_id, valid);
    this.mergedBrief = null;
  }

  remove(sourceId: string): void {
    if (this.store.delete(sourceId)) {
      this.mergedBrief = null;
    }
  }

  isEnabled(kind: string): boolean {
    return isContextSourceEnabled(kind, this.engineConfig);
  }

  activeSources(): ContextSource[] {
    return [...this.store.values()]
      .filter((s) => s.content.trim().length > 0 && this.isEnabled(s.kind))
      .sort(
        (a, b) =>
          b.priority - a.priority ||
          b.updated_at - a.updated_at ||
          a.source_id.localeCompare(b.source_id),
      );
  }

  /** External/call sources compacted into `<call_context>` (excluding `company_dna`). */
  briefSources(): ContextSource[] {
    return this.activeSources().filter((s) => s.kind !== "company_dna");
  }

  /** Deterministic synchronous compaction (0 ms overhead). */
  compactSync(maxWords = MAX_CALL_CONTEXT_WORDS): string {
    const sources = this.briefSources();
    if (!sources.length) return "";
    const formatted = sources.map((s) => `[${s.label}] ${s.content.trim()}`).join("\n");
    return enforceWordLimit(formatted, maxWords).text;
  }

  needsDistillation(): boolean {
    const sources = this.briefSources();
    if (!sources.length) return false;
    let totalWords = 0;
    let totalChars = 0;
    for (const s of sources) {
      const trimmed = s.content.trim();
      totalWords += wordCount(trimmed);
      totalChars += trimmed.length;
    }
    if (sources.length === 1) {
      return totalWords > MAX_CALL_CONTEXT_WORDS || totalChars > SYNC_SINGLE_MAX_CHARS;
    }
    return totalWords > SYNC_MULTI_MAX_WORDS || totalChars > SYNC_MULTI_MAX_CHARS;
  }

  get brief(): string {
    return this.mergedBrief ?? this.compactSync();
  }

  async merge(opts: {
    router?: ModelRouter | undefined;
    prompt?: PromptRecord | undefined;
    now?: number | undefined;
    signal?: AbortSignal | undefined;
    timeoutMs?: number | undefined;
  }): Promise<string> {
    if (this.merging) return this.merging;
    const task = this.runMerge(opts).finally(() => {
      if (this.merging === task) this.merging = null;
    });
    this.merging = task;
    return task;
  }

  scheduleMerge(opts: {
    router?: ModelRouter | undefined;
    prompt?: PromptRecord | undefined;
    now?: number | undefined;
    signal?: AbortSignal | undefined;
    timeoutMs?: number | undefined;
  }): void {
    if (this.needsDistillation()) {
      void this.merge(opts);
    }
  }

  private async runMerge(opts: {
    router?: ModelRouter | undefined;
    prompt?: PromptRecord | undefined;
    now?: number | undefined;
    signal?: AbortSignal | undefined;
    timeoutMs?: number | undefined;
  }): Promise<string> {
    const fallback = this.compactSync();
    if (
      !this.needsDistillation() ||
      !opts.router ||
      !opts.prompt ||
      !opts.router.hasRoute("context_merge")
    ) {
      this.mergedBrief = fallback;
      return fallback;
    }
    const sourcesText = this.briefSources()
      .map((s) => `[${s.label} (${s.kind})]\n${s.content.trim()}`)
      .join("\n\n");
    const dnaText = this.isEnabled("company_dna")
      ? formatCompanyDna(this.company) || "(none)"
      : "(none)";

    const ctrl = new AbortController();
    const onOuterAbort = () => ctrl.abort();
    opts.signal?.addEventListener("abort", onOuterAbort, { once: true });
    const timeoutCtrl = new AbortController();
    let timedOut = false;
    const timeoutMs = opts.timeoutMs ?? CONTEXT_MERGE_TIMEOUT_MS;
    const timer = this.clock.sleep(timeoutMs, timeoutCtrl.signal).then(() => {
      if (!timeoutCtrl.signal.aborted) {
        timedOut = true;
        ctrl.abort();
      }
    });

    try {
      const rendered = renderPrompt(opts.prompt.body, {
        "company.name": stripTurnMarker(this.company.name),
        "company.dna": stripTurnMarker(dnaText),
        "context.sources": stripTurnMarker(sourcesText),
      });
      const { system, user } = splitTurn(rendered);
      let raw = "";
      for await (const chunk of opts.router.stream(
        "context_merge",
        {
          system,
          messages: [{ role: "user", content: user }],
          max_tokens: 320,
          temperature: 0.1,
          cacheable_prefix: system,
          settings: {},
        },
        {
          t0: opts.now ?? this.clock.now(),
          priority: "P2_BACKGROUND",
          signal: ctrl.signal,
        },
      )) {
        raw += chunk;
      }
      if (timedOut) {
        this.mergedBrief = fallback;
        return fallback;
      }
      const trimmed = raw.trim();
      if (!trimmed) {
        this.mergedBrief = fallback;
        return fallback;
      }
      const limited = enforceWordLimit(trimmed, MAX_CALL_CONTEXT_WORDS).text;
      this.mergedBrief = limited || fallback;
      return this.mergedBrief;
    } catch {
      this.mergedBrief = fallback;
      return fallback;
    } finally {
      timeoutCtrl.abort();
      await timer;
      opts.signal?.removeEventListener("abort", onOuterAbort);
    }
  }
}
