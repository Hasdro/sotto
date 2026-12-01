/**
 * After a call (INT-05, INT-15): the few signals the coaching view and playbook suggestions need,
 * built on the device (D-022). The objection themes of the call (price, timing…, no words), and
 * for each AI card the agent marked "not helpful", the customer's question just before it (one
 * line, like an escalation). Nothing else from the call leaves the device.
 */
import { type IntelligenceSignals, scrubIntelligenceText } from "@sotto/engine";
import { cloudApi, cloudState } from "../../lib/cloud";
import type { DeviceEntry } from "../../lib/deviceHistory";
import { enqueue, registerOutboxSender } from "../../lib/outbox";
import { stateOf } from "../flags/catalog";
import type { RatedCard } from "../rating/ratings";
import { type Theme, themeOf } from "../reports/objections";

const QUESTION_CHARS = 300;
const MAX_QUESTIONS = 20;

export type CallSignals = {
  call_id: string;
  objections: Theme[];
  not_helpful: { question: string }[];
};

const clip = (text: string) => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > QUESTION_CHARS ? one.slice(0, QUESTION_CHARS) : one;
};

export function buildSignals(
  callId: string,
  transcript: readonly DeviceEntry[],
  ratings: readonly RatedCard[],
): CallSignals | null {
  const themes = new Set<Theme>();
  const before = new Map<string, string>(); // card text → the customer's line before it
  let said = "";
  for (const e of transcript) {
    if (e.kind === "line" && e.speaker === "customer") said = e.text;
    if (e.kind !== "card") continue;
    if (e.type === "objection" && said) themes.add(themeOf(said));
    if (said && !before.has(e.text.trim())) before.set(e.text.trim(), said);
  }
  const questions: string[] = [];
  for (const r of ratings) {
    if (r.rating !== "down") continue;
    const q = before.get(r.text.trim());
    if (q && !questions.includes(clip(q))) questions.push(clip(q));
  }
  if (themes.size === 0 && questions.length === 0) return null;
  return {
    call_id: callId,
    objections: [...themes],
    not_helpful: questions.slice(0, MAX_QUESTIONS).map((question) => ({ question })),
  };
}

export type IntelligenceSignalsPayload = IntelligenceSignals & {
  call_id: string;
};

/** Register the durable outbox sender for automatic post-call intelligence signals. */
export function ensureIntelligenceOutboxRegistered(): void {
  registerOutboxSender("intelligence_signals", async (payload) => {
    await cloudApi("/api/v1/intelligence/signals", {
      method: "POST",
      body: payload,
    });
  });
}

ensureIntelligenceOutboxRegistered();

/** Scrub PII on device before intelligence signals ever leave the client (D-022 / D-133). */
export function buildIntelligencePayload(
  callId: string,
  signals: IntelligenceSignals,
  knownNames?: readonly string[],
): IntelligenceSignalsPayload {
  const scrub = (text: string, maxChars: number) =>
    typeof scrubIntelligenceText === "function"
      ? scrubIntelligenceText(text, { knownNames, maxChars })
      : text.trim().slice(0, maxChars);
  return {
    call_id: callId,
    objection_clusters: signals.objection_clusters
      .map((item) => ({
        theme: scrub(item.theme, 64),
        scrubbed_phrase: scrub(item.scrubbed_phrase, 160),
        confidence: item.confidence,
      }))
      .filter((item) => item.theme && item.scrubbed_phrase),
    recurring_questions: signals.recurring_questions
      .map((item) => ({
        scrubbed_question: scrub(item.scrubbed_question, 160),
        in_playbook: Boolean(item.in_playbook),
        confidence: item.confidence,
      }))
      .filter((item) => item.scrubbed_question),
    missed_opportunities: signals.missed_opportunities
      .map((item) => ({
        category: item.category,
        scrubbed_note: scrub(item.scrubbed_note, 160),
        confidence: item.confidence,
      }))
      .filter((item) => item.scrubbed_note),
    playbook_gaps: signals.playbook_gaps
      .map((item) => ({
        scrubbed_question: scrub(item.scrubbed_question, 160),
        source: item.source,
        confidence: item.confidence,
      }))
      .filter((item) => item.scrubbed_question),
  };
}

/**
 * True when signed in and `company_intelligence` is not disabled by the org or platform
 * (agents with `"no_permission"` on the dashboard still contribute scrubbed call signals).
 */
export function intelligenceSignalsAllowed(): boolean {
  const s = cloudState();
  if (s.status !== "signed_in") return false;
  const st = stateOf(s.me.features, "company_intelligence").state;
  return st !== "off_by_platform" && st !== "off_by_org";
}

export function enqueueIntelligenceSignals(
  callId: string,
  signals: IntelligenceSignals,
  opts?: { knownNames?: readonly string[] },
): string | null {
  if (typeof cloudState === "function" && !intelligenceSignalsAllowed()) return null;
  ensureIntelligenceOutboxRegistered();
  const payload = buildIntelligencePayload(callId, signals, opts?.knownNames);
  const count =
    payload.objection_clusters.length +
    payload.recurring_questions.length +
    payload.missed_opportunities.length +
    payload.playbook_gaps.length;
  if (count === 0) return null;
  return enqueue("intelligence_signals", payload, { dedupeKey: `intel:${callId}` });
}
