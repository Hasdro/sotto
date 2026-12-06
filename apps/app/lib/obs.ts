/**
 * Client observability (S2, L5): metadata-only event logging with strict redaction
 * and a local safety copy for critical errors (≤ 5 MB / 7 days) plus diagnostics export.
 *
 * Contract (§3.4 / §3.5):
 *   logEvent(stage, event, meta?)
 */

import spec from "../../../packages/shared/schema/redaction.json";

export type ObsLevel = "info" | "warn" | "error";
export type ObsMetaValue = string | number | boolean | null | undefined;
export type ObsMeta = {
  callId?: string | null;
  level?: ObsLevel;
  durationMs?: number | null;
  [key: string]: ObsMetaValue;
};

export type ObsEvent = {
  tsMs: number;
  stage: string;
  event: string;
  level: ObsLevel;
  callId: string | null;
  durationMs: number | null;
  meta: Record<string, string | number | boolean>;
};

const BLOCKED_KEYS = new Set<string>(spec.blocked_keys);
const BLOCKED_SUBSTRINGS: readonly string[] = spec.blocked_substrings;

type Rule = { re: RegExp; replacement: string };

/** Compiles one canonical profile (`redaction.json`, RED-02) once at load. */
function compileProfile(profile: "log" | "pii"): Rule[] {
  const prof: { order: string[]; replacements: Record<string, string> } = spec.profiles[profile];
  return prof.order.map((name) => {
    const pat = (
      spec.patterns as Record<string, { source: string; flags: string; replacement: string }>
    )[name];
    if (!pat) throw new Error(`redaction spec: unknown pattern ${name}`);
    return {
      re: new RegExp(pat.source, `g${pat.flags}`),
      replacement: prof.replacements[name] ?? pat.replacement,
    };
  });
}

const LOG_RULES = compileProfile("log");

const MAX_STR_LEN = 256;
const MAX_RING = 200;
const SAFETY_MAX_ITEMS = 200;
const SAFETY_STORAGE_KEY = "sotto.safety_log";
export const SAFETY_MAX_BYTES = 5 * 1024 * 1024; // 5 MB (L5)
export const SAFETY_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days (L5)

const ring: ObsEvent[] = [];
const listeners = new Set<(ev: ObsEvent) => void>();
let criticalHook: ((entry: ObsEvent) => void) | null = null;

export function registerCriticalHook(fn: ((entry: ObsEvent) => void) | null): void {
  criticalHook = fn;
}

function isBlockedKey(key: string): boolean {
  const low = key.toLowerCase().trim();
  if (BLOCKED_KEYS.has(low)) return true;
  return BLOCKED_SUBSTRINGS.some((sub) => low.includes(sub));
}

export function redactMultilineText(value: string): string {
  let out = value;
  for (const { re, replacement } of LOG_RULES) out = out.replace(re, replacement);
  return out;
}

export function redactText(value: string): string {
  const cleaned = redactMultilineText(value);
  return cleaned.length > MAX_STR_LEN ? `${cleaned.slice(0, MAX_STR_LEN)}…` : cleaned;
}

export function redactMeta(
  meta: Record<string, ObsMetaValue>,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (k === "callId" || k === "level" || k === "durationMs") continue;
    if (v === null || v === undefined) continue;
    if (isBlockedKey(k)) continue;
    if (typeof v === "boolean" || typeof v === "number") out[k] = v;
    else if (typeof v === "string") out[k] = redactText(v);
  }
  return out;
}

type DesktopObsBridge = {
  logCritical?: (entry: ObsEvent) => Promise<void> | void;
  readDiagnostics?: () => Promise<string>;
};

function desktopObs(): DesktopObsBridge | null {
  return (globalThis as { sottoDesktop?: DesktopObsBridge }).sottoDesktop ?? null;
}

function persistCriticalLocal(entry: ObsEvent, now = Date.now()): void {
  const bridge = desktopObs();
  if (bridge?.logCritical) {
    try {
      void bridge.logCritical(entry);
    } catch {
      // Never throw from logging
    }
  }
  try {
    const ls = globalThis.localStorage;
    if (!ls) return;
    const raw = ls.getItem(SAFETY_STORAGE_KEY);
    const parsed: ObsEvent[] = raw ? (JSON.parse(raw) as ObsEvent[]) : [];
    const cutoff = now - SAFETY_MAX_AGE_MS;
    const kept = parsed
      .filter((e) => typeof e?.tsMs === "number" && e.tsMs >= cutoff)
      .slice(-(SAFETY_MAX_ITEMS - 1));
    kept.push(entry);
    // Keep within 5 MB ceiling by dropping oldest entries first.
    let serialized = JSON.stringify(kept);
    while (serialized.length > SAFETY_MAX_BYTES && kept.length > 1) {
      kept.shift();
      serialized = JSON.stringify(kept);
    }
    ls.setItem(SAFETY_STORAGE_KEY, serialized);
  } catch {
    // Storage quota or unavailable — ring buffer still holds the event.
  }
}

export function clearSafetyLog(): void {
  ring.length = 0;
  try {
    globalThis.localStorage?.removeItem(SAFETY_STORAGE_KEY);
  } catch {
    // Ignore storage unavailable
  }
}

export function logEvent(stage: string, event: string, meta: ObsMeta = {}): void {
  const now = Date.now();
  const level: ObsLevel = meta.level ?? "info";
  const entry: ObsEvent = {
    tsMs: now,
    stage: redactText(stage),
    event: redactText(event),
    level,
    callId: meta.callId ? redactText(String(meta.callId)) : null,
    durationMs: typeof meta.durationMs === "number" ? meta.durationMs : null,
    meta: redactMeta(meta),
  };
  ring.push(entry);
  if (ring.length > MAX_RING) ring.shift();
  if (level === "error") {
    persistCriticalLocal(entry, now);
    criticalHook?.(entry);
  }
  for (const l of listeners) {
    try {
      l(entry);
    } catch {
      // Listeners must never crash the caller.
    }
  }
}

export function recentEvents(limit = 50): readonly ObsEvent[] {
  if (limit <= 0) return [];
  return ring.slice(-limit);
}

export function clearEvents(): void {
  ring.length = 0;
}

export function subscribeEvents(fn: (ev: ObsEvent) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Read local critical safety log entries (L5), pruned to 7 days. */
export function readSafetyLog(now = Date.now()): ObsEvent[] {
  try {
    const raw = globalThis.localStorage?.getItem(SAFETY_STORAGE_KEY);
    if (!raw) return [];
    const cutoff = now - SAFETY_MAX_AGE_MS;
    const parsed = JSON.parse(raw) as ObsEvent[];
    return Array.isArray(parsed)
      ? parsed.filter((e) => typeof e?.tsMs === "number" && e.tsMs >= cutoff)
      : [];
  } catch {
    return [];
  }
}

/** Redacted diagnostics string for Help → "Copy diagnostics" (L5). */
export async function buildDiagnosticsText(
  extra?: Record<string, string | number | boolean>,
): Promise<string> {
  const bridge = desktopObs();
  let desktopLog = "";
  if (bridge?.readDiagnostics) {
    try {
      desktopLog = await bridge.readDiagnostics();
    } catch {
      desktopLog = "";
    }
  }
  const summary = {
    generatedAt: new Date().toISOString(),
    env: extra ? redactMeta(extra) : {},
    recentErrors: readSafetyLog().slice(-25),
    recentEvents: ring.slice(-30),
    desktopLog: desktopLog ? redactMultilineText(desktopLog) : undefined,
  };
  return JSON.stringify(summary, null, 2);
}
