/**
 * Client EchoGate (R4 / F-18), ported from sotto_worker/room/__init__.py:
 * suppresses "customer" transcript segments that are the agent's own voice leaking back
 * through speakerphone / car kit / system capture.
 *
 * UX2-15: the other direction too. With speakers instead of headphones the agent's microphone
 * hears the customer, so the same sentence arrived once as "Customer" and again as "You". An
 * agent line whose normalised words are ≥ 80 % the same as a customer line within ±2.5 s is
 * that echo: it is dropped from the transcript and from the agent context. Agent lines never
 * trigger cards (R4), so cards were never affected.
 */

const WORD = /[\p{L}\p{N}_]+/gu;

function wordSet(text: string): Set<string> {
  return new Set(text.toLowerCase().match(WORD) ?? []);
}

/** Words for comparing two lines: case, accents/harakat and tatweel removed. */
export function normalTokens(text: string): string[] {
  return (
    text
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .replace(/\u0640/g, "")
      .toLowerCase()
      .match(WORD) ?? []
  );
}

/** Shared words (with repeats) over the longer line's word count: 0 … 1. */
export function lineSimilarity(a: string, b: string): number {
  const x = normalTokens(a);
  const y = normalTokens(b);
  const longest = Math.max(x.length, y.length);
  if (longest === 0) return 0;
  const counts = new Map<string, number>();
  for (const w of x) counts.set(w, (counts.get(w) ?? 0) + 1);
  let shared = 0;
  for (const w of y) {
    const n = counts.get(w) ?? 0;
    if (n > 0) {
      shared += 1;
      counts.set(w, n - 1);
    }
  }
  return shared / longest;
}

type AgentSegment = { startMs: number; endMs: number; text: string };
type Segment = { startMs: number; endMs: number; text: string };

/** UX2-15: an agent line this similar to a nearby customer line is the customer's echo. */
export const AGENT_ECHO_SIMILARITY = 0.8;
/** UX2-15: how far apart (ms) the two lines may be. */
export const AGENT_ECHO_WINDOW_MS = 2500;
/** UX2-15: shorter agent lines ("Yes.", "Okay, sure") are kept: too short to tell an echo from
 * a genuine reply. */
export const AGENT_ECHO_MIN_WORDS = 3;

export class EchoGate {
  private readonly delayMs: number;
  private readonly overlapRatio: number;
  private readonly textMatch: number;
  private agentSegments: AgentSegment[] = [];
  private customerSegments: Segment[] = [];

  constructor(opts?: {
    maxDelayMs?: number | undefined;
    overlapRatio?: number | undefined;
    textMatch?: number | undefined;
  }) {
    this.delayMs = opts?.maxDelayMs ?? 400;
    this.overlapRatio = opts?.overlapRatio ?? 0.6;
    this.textMatch = opts?.textMatch ?? 0.7;
  }

  agentVoice(startMs: number, endMs: number, text = ""): void {
    this.agentSegments.push({ startMs, endMs, text });
    if (this.agentSegments.length > 50) {
      this.agentSegments = this.agentSegments.slice(-50);
    }
  }

  isEcho(segment: { startMs: number; endMs: number; text: string }): boolean {
    const sStart = Math.min(segment.startMs, segment.endMs);
    const sEnd = Math.max(segment.startMs, segment.endMs);
    const length = Math.max(sEnd - sStart, 1);
    const words = wordSet(segment.text);
    for (const a of this.agentSegments) {
      const aStart = Math.min(a.startMs, a.endMs);
      const aEnd = Math.max(a.startMs, a.endMs);
      const overlap = Math.min(sEnd, aEnd + this.delayMs) - Math.max(sStart, aStart);
      if (overlap <= 0) continue;
      if (overlap / length >= this.overlapRatio) return true;
      if (a.text && words.size > 0) {
        const aWords = wordSet(a.text);
        let shared = 0;
        for (const w of words) {
          if (aWords.has(w)) shared += 1;
        }
        if (shared / words.size >= this.textMatch) return true;
      }
    }
    return false;
  }

  /** UX2-15: a customer line that reached the transcript, kept to spot its echo on the mic. */
  customerVoice(startMs: number, endMs: number, text: string): void {
    this.customerSegments.push({ startMs, endMs, text });
    if (this.customerSegments.length > 50) {
      this.customerSegments = this.customerSegments.slice(-50);
    }
  }

  /** UX2-15: the agent's microphone picked up a customer line from the speakers. */
  isAgentEcho(segment: Segment): boolean {
    if (normalTokens(segment.text).length < AGENT_ECHO_MIN_WORDS) return false;
    const aStart = Math.min(segment.startMs, segment.endMs);
    const aEnd = Math.max(segment.startMs, segment.endMs);
    for (const c of this.customerSegments) {
      const cStart = Math.min(c.startMs, c.endMs);
      const cEnd = Math.max(c.startMs, c.endMs);
      const apart = Math.max(0, aStart - cEnd, cStart - aEnd);
      if (apart > AGENT_ECHO_WINDOW_MS) continue;
      if (lineSimilarity(segment.text, c.text) >= AGENT_ECHO_SIMILARITY) return true;
    }
    return false;
  }
}
