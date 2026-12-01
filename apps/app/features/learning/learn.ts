/**
 * Post-call intelligence & style memory (D-034, T-059, Slice 7): automatically analyzes finished
 * non-practice calls >= 30 s, queues PII-scrubbed intelligence signals when enabled, and updates
 * personal style rules on >= 1 rating or a negative `quality_judge` signal. New rules reach the
 * live prompt through the next bundle, never the call that just ended or one already running.
 */
import {
  type CallBundle,
  canRunPostCallAnalysis,
  type ModelRouter,
  type QualityJudgeTarget,
  renderPrompt,
  runPostCallAnalysis,
  shouldRunStyleMemory,
} from "@sotto/engine";
import { cloudActive, cloudApi, cloudState, refreshFeatures } from "../../lib/cloud";
import { type DeviceEntry, deviceCall } from "../../lib/deviceHistory";
import { flushOutbox } from "../../lib/outbox";
import { coachingApi } from "../coaching/api";
import {
  buildSignals,
  enqueueIntelligenceSignals,
  intelligenceSignalsAllowed,
} from "../coaching/signals";
import { stateOf } from "../flags/catalog";
import { type RatedCard, ratingsFor } from "../rating/ratings";
import { buildPacket, MAX_ITEMS } from "./packet";

const MAX_WORDS = 25;

/** "- rule" lines → at most 8 rules of at most 25 words; NONE → []; junk → null. */
export function parseInstructions(raw: string): string[] | null {
  const text = raw.trim();
  if (/^NONE\.?$/i.test(text)) return [];
  const out: string[] = [];
  for (const line of text.split("\n")) {
    const m = /^\s*(?:[-*•]|\d+[.)])\s+(.+)$/.exec(line);
    const rule = m?.[1]?.replace(/\s+/g, " ").trim();
    if (!rule || rule.split(" ").length > MAX_WORDS || out.includes(rule)) continue;
    out.push(rule);
  }
  return out.length ? out.slice(0, MAX_ITEMS) : null;
}

export function learningAllowed(): boolean {
  const s = cloudState();
  return (
    s.status === "signed_in" && stateOf(s.me.features, "learned_instructions").state === "available"
  );
}

/** INT-05, INT-15: objection themes and "not helpful" questions for coaching. Never throws. */
export async function sendCoachingSignals(
  callId: string,
  transcript: readonly DeviceEntry[],
  ratings: readonly RatedCard[],
): Promise<boolean> {
  if (cloudState().status !== "signed_in") return false;
  const signals = buildSignals(callId, transcript, ratings);
  if (!signals) return false;
  try {
    await coachingApi.signals(signals);
    return true;
  } catch (err) {
    console.warn("[coaching] signals not sent", err);
    return false;
  }
}

function estimateDurationS(transcript: readonly DeviceEntry[]): number {
  let first: number | null = null;
  let last = 0;
  for (const e of transcript) {
    if (e.kind !== "line") continue;
    if (first === null || e.at_ms < first) first = e.at_ms;
    if (e.at_ms > last) last = e.at_ms;
  }
  return first === null ? 0 : Math.max(0, Math.round((last - first) / 1000));
}

function buildQualityTargets(transcript: readonly DeviceEntry[]): QualityJudgeTarget[] {
  const targets: QualityJudgeTarget[] = [];
  let lastCustomer = "";
  for (const e of transcript) {
    if (e.kind === "line" && e.speaker === "customer") {
      lastCustomer = e.text;
    } else if (e.kind === "card" && e.type !== "holding" && e.text.trim()) {
      targets.push({
        ...(e.id ? { cardId: e.id } : {}),
        turnText: lastCustomer,
        cardText: e.text,
      });
    }
  }
  return targets;
}

/** Runs once per call; never throws. Resolves to the instructions sent, or null. */
export async function learnAfterCall(opts: {
  callId: string;
  router: ModelRouter;
  bundle: CallBundle;
  transcript: readonly DeviceEntry[];
  summary: string;
  brief: string;
  now: number;
  durationS?: number;
  isPractice?: boolean;
  knownNames?: readonly string[];
  escalations?: readonly string[];
}): Promise<string[] | null> {
  const prompt = opts.bundle.prompts.learned_extract;
  const ratings = ratingsFor(opts.callId);
  void sendCoachingSignals(opts.callId, opts.transcript, ratings);

  const lines = opts.transcript.flatMap((e) =>
    e.kind === "line" ? [{ speaker: e.speaker, text: e.text }] : [],
  );
  const durationS = opts.durationS ?? estimateDurationS(opts.transcript);
  const signals = buildSignals(opts.callId, opts.transcript, ratings);
  const notHelpfulQuestions = signals?.not_helpful.map((n) => n.question) ?? [];
  const qualityTargets = buildQualityTargets(opts.transcript);

  let styleMemoryEligible: boolean | null = null;
  const intelAllowed =
    typeof intelligenceSignalsAllowed === "function" ? intelligenceSignalsAllowed() : false;
  const canAutoAnalyze =
    !opts.isPractice &&
    typeof canRunPostCallAnalysis === "function" &&
    typeof runPostCallAnalysis === "function" &&
    canRunPostCallAnalysis({ durationS, isPractice: opts.isPractice, lines });
  if (canAutoAnalyze) {
    try {
      const analysis = await runPostCallAnalysis({
        router: opts.router,
        company: opts.bundle.company,
        lines,
        durationS,
        isPractice: opts.isPractice,
        reviewAllowed: false,
        qualityPrompt: opts.bundle.prompts.quality_judge,
        qualityTargets,
        bannedPhrases: [
          ...(opts.bundle.card_tone?.banned_en ?? []),
          ...(opts.bundle.card_tone?.banned_ar ?? []),
        ],
        intelligencePrompt: intelAllowed ? opts.bundle.prompts.intelligence_extract : undefined,
        escalations: opts.escalations,
        notHelpfulQuestions,
        playbook: opts.bundle.playbook,
        knownNames: opts.knownNames,
        ratingsCount: ratings.length,
        now: opts.now,
      });
      if (analysis.intelligence && intelAllowed) {
        const queuedId = enqueueIntelligenceSignals(opts.callId, analysis.intelligence, {
          knownNames: opts.knownNames,
        });
        if (queuedId && typeof cloudActive === "function" && cloudActive()) {
          void flushOutbox().catch(() => {});
        }
      }
      styleMemoryEligible = analysis.styleMemoryEligible;
    } catch (err) {
      console.warn("[intelligence] post-call analysis failed", err);
    }
  }

  const runStyle =
    styleMemoryEligible ??
    (typeof shouldRunStyleMemory === "function"
      ? shouldRunStyleMemory({
          ratingsCount: ratings.length,
          hasExplicitNegativeSignal: false,
          isPractice: opts.isPractice,
        })
      : !opts.isPractice && ratings.length > 0);
  if (!prompt || !runStyle || !learningAllowed()) return null;
  try {
    const current = opts.bundle.learned?.instructions ?? [];
    const body = renderPrompt(prompt.body, {
      "company.name": opts.bundle.company.name,
      "learning.current": current.length ? current.map((l) => `- ${l}`).join("\n") : "(none)",
      "learning.max_items": String(MAX_ITEMS),
      "call.packet": buildPacket({
        summary: opts.summary,
        brief: opts.brief,
        transcript: opts.transcript,
        ratings,
      }),
    });
    let out = "";
    for await (const chunk of opts.router.stream(
      "summary",
      {
        system: "",
        messages: [{ role: "user", content: body }],
        max_tokens: 400,
        temperature: 0.2,
        settings: {},
      },
      { t0: opts.now },
    ))
      out += chunk;
    const instructions = parseInstructions(out);
    if (instructions === null) return null;
    await cloudApi("/api/v1/learning/proposals", {
      method: "POST",
      body: {
        call_id: opts.callId,
        instructions,
        // UX-06c: "From the call with <name>" in the editor (the call's title on this device).
        source_label: deviceCall(opts.callId)?.title ?? "",
      },
    });
    void refreshFeatures(); // a new active version reloads the bundle between calls
    return instructions;
  } catch (err) {
    console.warn("[learning] not learned", err);
    return null;
  }
}
