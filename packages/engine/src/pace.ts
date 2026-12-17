/**
 * The in-call pace bar (D-159, M-006): five steps from "fast talker" to "lots of pauses". Each
 * step scales the end-of-turn waits and sets how long a card stays before a newer one replaces
 * it. The table is config (`engine_config.pace`, seeded by the worker's `DEFAULT_PACE`); the copy
 * below is only the fallback for a bundle from an older server. Step 3 is today's timings.
 */
import type { VadThresholds } from "./spoken.ts";
import type { EngineConfig, EnginePaceConfig, EnginePaceStep } from "./types.ts";

export const PACE_STEP_COUNT = 5;
export const DEFAULT_PACE_STEP = 3;
/** A scaled silence never waits longer than this (unless the company's own base is longer). */
export const MAX_PACE_SILENCE_MS = 3000;
/** One audio frame (`FRAME_MS` in spoken.ts, which imports this file). */
const MIN_SILENCE_MS = 20;
const MAX_MULTIPLIER = 5;
const MAX_MIN_CARD_MS = 15_000;

/** Mirrors `DEFAULT_PACE` in apps/agent-worker/sotto_worker/company.py (a test keeps them equal). */
export const DEFAULT_PACE: EnginePaceConfig = {
  default_step: DEFAULT_PACE_STEP,
  steps: [
    { multiplier: 0.8, min_card_ms: 0 },
    { multiplier: 0.9, min_card_ms: 0 },
    { multiplier: 1, min_card_ms: 0 },
    { multiplier: 2, min_card_ms: 6000 },
    { multiplier: 3.4, min_card_ms: 9000 },
  ],
};

/** Any input → a whole step from 1 to 5; anything unreadable is the default step. */
export function clampPaceStep(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n) || raw === null || raw === "") return DEFAULT_PACE_STEP;
  return Math.min(PACE_STEP_COUNT, Math.max(1, Math.round(n)));
}

function validStep(raw: unknown): EnginePaceStep | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { multiplier, min_card_ms } = raw as Record<string, unknown>;
  if (typeof multiplier !== "number" || !Number.isFinite(multiplier) || multiplier <= 0) {
    return null;
  }
  const dwell = typeof min_card_ms === "number" && Number.isFinite(min_card_ms) ? min_card_ms : 0;
  return {
    multiplier: Math.min(MAX_MULTIPLIER, multiplier),
    min_card_ms: Math.min(MAX_MIN_CARD_MS, Math.max(0, Math.round(dwell))),
  };
}

/** `engine_config.pace` validated and clamped; a malformed table falls back whole to the default. */
export function paceFromEngineConfig(
  engineConfig?: Pick<EngineConfig, "pace"> | null | undefined,
): EnginePaceConfig {
  const raw = engineConfig?.pace;
  if (!raw || !Array.isArray(raw.steps) || raw.steps.length !== PACE_STEP_COUNT) {
    return DEFAULT_PACE;
  }
  const steps = raw.steps.map(validStep);
  if (steps.some((s) => s === null)) return DEFAULT_PACE;
  return { default_step: clampPaceStep(raw.default_step), steps: steps as EnginePaceStep[] };
}

function stepOf(pace: EnginePaceConfig, step: number): EnginePaceStep {
  return (pace.steps[clampPaceStep(step) - 1] ??
    DEFAULT_PACE.steps[DEFAULT_PACE_STEP - 1]) as EnginePaceStep;
}

function scale(base: number, m: number): number {
  if (m === 1) return base;
  const ceiling = Math.max(MAX_PACE_SILENCE_MS, base);
  return Math.min(ceiling, Math.max(MIN_SILENCE_MS, Math.round(base * m)));
}

/** The end-of-turn waits at `step`; a multiplier of 1 returns `base` untouched (today's timings). */
export function pacedThresholds(
  base: VadThresholds,
  step: number,
  pace: EnginePaceConfig = DEFAULT_PACE,
): VadThresholds {
  const m = stepOf(pace, step).multiplier;
  return {
    completeSilenceMs: scale(base.completeSilenceMs, m),
    midThoughtSilenceMs: scale(base.midThoughtSilenceMs, m),
    flushAfterMs: scale(base.flushAfterMs, m),
  };
}

/** How long a shown card stays before a newer card of another turn replaces it. */
export function minCardMs(step: number, pace: EnginePaceConfig = DEFAULT_PACE): number {
  return stepOf(pace, step).min_card_ms;
}

/**
 * The extra end-of-turn wait the agent chose (`pace_wait_ms`, D-159): the chosen wait minus the
 * step-3 wait for the same turn, never below 0. `held` = the turn waited out a mid-thought pause.
 * The R1 clock starts this long after the customer stopped speaking.
 */
export function paceWaitMs(base: VadThresholds, chosen: VadThresholds, held: boolean): number {
  const chosenWait = held ? chosen.midThoughtSilenceMs : chosen.completeSilenceMs;
  const baseWait = held ? base.midThoughtSilenceMs : base.completeSilenceMs;
  return Math.max(0, chosenWait - baseWait);
}
