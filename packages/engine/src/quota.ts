/**
 * Per-provider RPM + TPM Quota Governor with rolling 60 s window and priority shedding (Slice 5),
 * ported from sotto_worker/router/quota.py.
 */
import type { Clock, LLMRequest, StageRoute } from "./types.ts";

export type PriorityClass = "P0_LIVE" | "P1_SAFETY" | "P2_BACKGROUND";
export type ProviderKey = readonly [string, string | null, string | null];

export const WINDOW_MS = 60_000;
export const DEFAULT_429_COOLDOWN_MS = 15_000;
export const DEFAULT_RPM = 30;
export const DEFAULT_TPM = 30_000;
export const DEFAULT_SHED_RATIO = 0.75;

const LIVE_STAGES = new Set(["suggest", "suggest_backup", "trigger", "coach_llm"]);

/** Thrown when a non-live stage is shed or cooled down by the quota governor. */
export class QuotaShedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QuotaShedError";
  }
}

export type QuotaLimits = {
  rpm: number;
  tpm: number;
  backgroundShedRatio: number;
};

export type QuotaDecision = {
  allowed: boolean;
  reason?: string | undefined;
  cooldown?: boolean | undefined;
};

export type WindowEntry = {
  atMs: number;
  tokens: number;
  reconciled: boolean;
};

/** Identity key for rate-limit accounting: `[provider, apiKeyEnv, baseUrl]`. */
export function providerKeyFor(
  route: Pick<StageRoute, "provider"> & Partial<StageRoute>,
): ProviderKey {
  return [route.provider, route.api_key_env ?? null, route.base_url ?? null];
}

export function providerKeyId(key: ProviderKey): string {
  return JSON.stringify(key);
}

export function defaultPriorityForStage(stage: string): PriorityClass {
  return LIVE_STAGES.has(stage) ? "P0_LIVE" : "P2_BACKGROUND";
}

/** Rough input+output token estimate used before completion usage arrives. */
export function estimateRequestTokens(req: LLMRequest, maxTokens?: number): number {
  const chars = req.system.length + req.messages.reduce((sum, m) => sum + m.content.length, 0);
  const outBudget = maxTokens ?? req.max_tokens;
  return Math.max(1, Math.floor(chars / 4) + Math.max(0, outBudget));
}

export function isRateLimitError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const candidate = err as { statusCode?: unknown; status?: unknown };
  return candidate.statusCode === 429 || candidate.status === 429;
}

function readRetryAfterHeader(headers: unknown): string | null {
  if (!headers || typeof headers !== "object") return null;
  if (typeof (headers as { get?: unknown }).get === "function") {
    const val = (headers as { get: (name: string) => string | null }).get("retry-after");
    if (val !== null) return val;
    return (headers as { get: (name: string) => string | null }).get("Retry-After");
  }
  const map = headers as Record<string, unknown>;
  const raw = map["retry-after"] ?? map["Retry-After"];
  return typeof raw === "string" || typeof raw === "number" ? String(raw) : null;
}

export function extractRetryAfterMs(err: unknown): number | null {
  if (!err || typeof err !== "object") return null;
  const candidate = err as {
    retryAfterMs?: unknown;
    retry_after_ms?: unknown;
    response?: { headers?: unknown };
  };
  const direct = candidate.retryAfterMs ?? candidate.retry_after_ms;
  if (typeof direct === "number" && Number.isFinite(direct) && direct > 0) {
    return Math.round(direct);
  }
  const raw = readRetryAfterHeader(candidate.response?.headers);
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const seconds = Number(trimmed);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return Math.max(1000, Math.round(seconds * 1000));
}

/** Rolling 60-second RPM/TPM + HTTP 429 cooldown governor per provider key. */
export class QuotaGovernor {
  private readonly clock: Clock;
  private readonly defaultLimits: QuotaLimits;
  private readonly limitsByKey = new Map<string, QuotaLimits>();
  private readonly events = new Map<string, WindowEntry[]>();
  private readonly cooldownUntil = new Map<string, number>();

  constructor(
    clock: Clock,
    opts?: {
      defaultLimits?: Partial<QuotaLimits> | undefined;
      limitsByKey?: Iterable<readonly [ProviderKey, QuotaLimits]> | undefined;
    },
  ) {
    this.clock = clock;
    this.defaultLimits = {
      rpm: opts?.defaultLimits?.rpm ?? DEFAULT_RPM,
      tpm: opts?.defaultLimits?.tpm ?? DEFAULT_TPM,
      backgroundShedRatio: opts?.defaultLimits?.backgroundShedRatio ?? DEFAULT_SHED_RATIO,
    };
    if (opts?.limitsByKey) {
      for (const [k, v] of opts.limitsByKey) {
        this.limitsByKey.set(providerKeyId(k), v);
      }
    }
  }

  limitsFor(key: ProviderKey): QuotaLimits {
    return this.limitsByKey.get(providerKeyId(key)) ?? this.defaultLimits;
  }

  private prune(keyId: string, nowMs: number): WindowEntry[] {
    let q = this.events.get(keyId);
    if (!q) {
      q = [];
      this.events.set(keyId, q);
    }
    const cutoff = nowMs - WINDOW_MS;
    while (q.length > 0 && (q[0] as WindowEntry).atMs <= cutoff) {
      q.shift();
    }
    return q;
  }

  currentUsage(key: ProviderKey): { rpm: number; tpm: number } {
    const q = this.prune(providerKeyId(key), this.clock.now());
    let tpm = 0;
    for (const e of q) tpm += e.tokens;
    return { rpm: q.length, tpm };
  }

  inCooldown(key: ProviderKey): boolean {
    const until = this.cooldownUntil.get(providerKeyId(key)) ?? -1;
    return this.clock.now() < until;
  }

  allow(
    key: ProviderKey,
    opts: { priority: PriorityClass; estTokens?: number | undefined },
  ): QuotaDecision {
    const now = this.clock.now();
    const keyId = providerKeyId(key);
    const until = this.cooldownUntil.get(keyId) ?? -1;
    if (now < until) {
      return { allowed: false, reason: "http_429_cooldown", cooldown: true };
    }
    if (opts.priority === "P0_LIVE") {
      return { allowed: true };
    }
    const limits = this.limitsFor(key);
    const q = this.prune(keyId, now);
    const rpmUsed = q.length;
    let tpmUsed = 0;
    for (const e of q) tpmUsed += e.tokens;
    if (opts.priority === "P1_SAFETY") {
      if (rpmUsed >= limits.rpm || tpmUsed >= limits.tpm) {
        return { allowed: false, reason: "safety_hard_limit" };
      }
      return { allowed: true };
    }
    const estTokens = opts.estTokens ?? 0;
    const shedRpm = limits.rpm * limits.backgroundShedRatio;
    const shedTpm = limits.tpm * limits.backgroundShedRatio;
    if (rpmUsed >= shedRpm || tpmUsed + estTokens > shedTpm || tpmUsed >= shedTpm) {
      return { allowed: false, reason: "background_shed_threshold" };
    }
    return { allowed: true };
  }

  recordRequest(key: ProviderKey, estTokens: number): WindowEntry {
    const now = this.clock.now();
    const q = this.prune(providerKeyId(key), now);
    const entry: WindowEntry = { atMs: now, tokens: Math.max(0, estTokens), reconciled: false };
    q.push(entry);
    return entry;
  }

  recordActualUsage(
    key: ProviderKey,
    opts: {
      estimatedTokens?: number | undefined;
      actualTokens: number;
      entry?: WindowEntry | undefined;
    },
  ): void {
    const now = this.clock.now();
    const q = this.prune(providerKeyId(key), now);
    const actual = Math.max(0, opts.actualTokens);
    if (opts.entry !== undefined) {
      if (!opts.entry.reconciled) {
        opts.entry.tokens = actual;
        opts.entry.reconciled = true;
      }
      return;
    }
    const delta = actual - (opts.estimatedTokens ?? 0);
    const last = q.at(-1);
    if (last && delta !== 0) {
      last.tokens = Math.max(0, last.tokens + delta);
    } else if (!q.length && actual > 0) {
      q.push({ atMs: now, tokens: actual, reconciled: true });
    }
  }

  record429(key: ProviderKey, retryAfterMs?: number | null): void {
    const now = this.clock.now();
    const keyId = providerKeyId(key);
    const wait =
      retryAfterMs !== undefined && retryAfterMs !== null && retryAfterMs > 0
        ? retryAfterMs
        : DEFAULT_429_COOLDOWN_MS;
    const prev = this.cooldownUntil.get(keyId) ?? -1;
    this.cooldownUntil.set(keyId, Math.max(prev, now + wait));
  }
}
