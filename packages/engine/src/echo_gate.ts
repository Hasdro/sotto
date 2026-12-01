/**
 * Client EchoGate (R4 / F-18), ported from sotto_worker/room/__init__.py:
 * suppresses "customer" transcript segments that are the agent's own voice leaking back
 * through speakerphone / car kit / system capture.
 */

const WORD = /[\p{L}\p{N}_]+/gu;

function wordSet(text: string): Set<string> {
  return new Set(text.toLowerCase().match(WORD) ?? []);
}

type AgentSegment = { startMs: number; endMs: number; text: string };

export class EchoGate {
  private readonly delayMs: number;
  private readonly overlapRatio: number;
  private readonly textMatch: number;
  private agentSegments: AgentSegment[] = [];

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
}
