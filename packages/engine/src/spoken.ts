/**
 * A spoken customer track on the client (D-022), configurable bilingual VAD, and sticky
 * auto language confidence, ported from sotto_worker/server/audio.py & pipeline/session.py.
 */
import type { SttRoute, SttStream, TokenSource } from "./adapters/stt.ts";
import { openStt, type SocketFactory } from "./adapters/stt.ts";
import { DEFAULT_PACE_STEP, pacedThresholds, paceFromEngineConfig, paceWaitMs } from "./pace.ts";
import { stripArTashkeel } from "./playbook.ts";
import type {
  Clock,
  CompanyProfile,
  EngineConfig,
  EnginePaceConfig,
  EngineTimingConfig,
  TranscriptEvent,
} from "./types.ts";

export const FRAME_MS = 20;
const FRAME_SAMPLES = 320;
export const END_SILENCE_MS = 300;
export const DEFAULT_COMPLETE_SILENCE_MS = 350;
export const DEFAULT_MID_THOUGHT_SILENCE_MS = 650;
export const DEFAULT_FLUSH_AFTER_MS = 1500;
const MIN_SPEECH_MS = 160;
const FLUSH_AFTER_MS = 1500;
const TAIL_WAIT_MS = 400;
const HOLD_MS = 500;
const MIN_THRESHOLD = 350;
const NOISE_FACTOR = 3;
const STOP_WAIT_MS = 2000;
/** Audio kept while a vendor connects (token + socket), sent once it is open (T-019). */
const MAX_UNSENT_FRAMES = 500; // 10 s

/** Matches single sentence-ending period (not ellipsis .. / ...) or ? / ! / ؟. */
export const SENTENCE_END = /(?:^|[^.])\.\s*$|[?!؟]\s*$/;
export const TRAILING_OPEN_PUNCT = /(?:\.\.\.|[,،—–:;\-…])\s*$/;

const CONTINUATION_WORDS = new Set(
  (
    "and but or so because the a an to of for with my our your their is are was if that which " +
    "about in on at from than like um uh"
  ).split(" "),
);
const AR_CONTINUATION_WORDS = new Set([
  "يعني",
  "بس",
  "عشان",
  "عشن",
  "و",
  "أو",
  "او",
  "لأن",
  "لان",
  "لو",
  "حتى",
  "إذا",
  "اذا",
  "علاوة",
]);

const URL_RE = /https?:\/\/\S+/gi;
const TECH_LOANWORDS = new Set([
  "crm",
  "api",
  "erp",
  "cloud",
  "saas",
  "sla",
  "ai",
  "ui",
  "ux",
  "sdk",
  "sso",
  "vpn",
  "http",
  "https",
  "url",
  "pdf",
  "json",
  "sql",
  "sip",
  "voip",
  "sms",
  "otp",
  "roi",
  "kpi",
  "b2b",
  "b2c",
  "zoho",
  "zoom",
  "whatsapp",
  "excel",
]);

export type VadThresholds = {
  completeSilenceMs: number;
  midThoughtSilenceMs: number;
  flushAfterMs: number;
};

function clampTimingMs(raw: unknown, fallback: number): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(n) && raw !== null && raw !== ""
    ? Math.max(FRAME_MS, Math.round(n))
    : fallback;
}

/** Resolve VAD thresholds from `engine_config.timing` with Slice 5 defaults (350/650/1500). */
export function vadThresholdsFromEngineConfig(
  engineConfig?: Pick<EngineConfig, "timing"> | { timing?: Partial<EngineTimingConfig> } | null,
): VadThresholds {
  const timing = engineConfig?.timing;
  return {
    completeSilenceMs: clampTimingMs(timing?.complete_silence_ms, DEFAULT_COMPLETE_SILENCE_MS),
    midThoughtSilenceMs: clampTimingMs(
      timing?.mid_thought_silence_ms,
      DEFAULT_MID_THOUGHT_SILENCE_MS,
    ),
    flushAfterMs: clampTimingMs(timing?.flush_after_ms, DEFAULT_FLUSH_AFTER_MS),
  };
}

export function rms(frame: Int16Array): number {
  if (!frame.length) return 0;
  let sum = 0;
  for (const s of frame) sum += s * s;
  return Math.sqrt(sum / frame.length);
}

/** True when the utterance ends mid-clause (open punctuation, ellipsis, or EN/AR connector). */
export function midThought(text: string): boolean {
  const stripped = text.trim();
  if (!stripped) return false;
  if (TRAILING_OPEN_PUNCT.test(stripped)) return true;
  if (/[?!؟]\s*$/.test(stripped)) return false;
  const words = stripped.toLowerCase().match(/[a-z']+|[\u0600-\u06ff]+/g) ?? [];
  const rawLast = words.at(-1);
  if (!rawLast) return false;
  const last = stripArTashkeel(rawLast);
  if (CONTINUATION_WORDS.has(last) || AR_CONTINUATION_WORDS.has(last)) return true;
  if (SENTENCE_END.test(stripped)) return false;
  return false;
}

/** Joins finals; a piece cut after a dangling word loses its "." and the next piece goes on. */
function joinFinals(texts: string[]): string {
  let out = "";
  for (const raw of texts) {
    const text = raw.trim();
    if (!text) continue;
    if (out && midThought(out) && /\.\s*$/.test(out)) {
      out = `${out.replace(/\.\s*$/, "")} ${text.charAt(0).toLowerCase()}${text.slice(1)}`;
    } else {
      out = out ? `${out} ${text}` : text;
    }
  }
  return out;
}

/** Sticky per-session language confidence for `"auto"` mode (immune to single tech loanwords). */
export class StickyLanguageDetector {
  private sticky: "en" | "ar" | null = null;
  private arScore = 0;
  private enScore = 0;

  detect(customerText: string, cardLanguage = "auto"): "en" | "ar" {
    if (cardLanguage === "en" || cardLanguage === "ar") return cardLanguage;
    const cleaned = customerText.replace(URL_RE, " ");
    const arTokens = cleaned.match(/[\u0600-\u06ff]+/g) ?? [];
    const enTokens = cleaned.match(/[A-Za-z]+/g) ?? [];
    const treatCapsAsAcronym = arTokens.length > 0 || this.sticky === "ar";
    const strongEn = enTokens.filter((w) => {
      if (TECH_LOANWORDS.has(w.toLowerCase())) return false;
      if (treatCapsAsAcronym && w.length >= 2 && w.length <= 6 && /^[A-Z]+$/.test(w)) {
        return false;
      }
      return true;
    });
    const arCount = arTokens.length;
    const enCount = strongEn.length;
    this.arScore = this.arScore * 0.6 + arCount;
    this.enScore = this.enScore * 0.6 + enCount;
    if (this.sticky === null) {
      if (arCount > 0 && arCount >= enCount) {
        this.sticky = "ar";
        return "ar";
      }
      if (enCount > 0) {
        this.sticky = "en";
        return "en";
      }
      return /[\u0600-\u06ff]/.test(customerText) ? "ar" : "en";
    }
    if (this.sticky === "ar" && arCount === 0 && enCount >= 2 && this.enScore > this.arScore) {
      this.sticky = "en";
    } else if (
      this.sticky === "en" &&
      enCount === 0 &&
      arCount >= 2 &&
      this.arScore > this.enScore
    ) {
      this.sticky = "ar";
    }
    return this.sticky;
  }
}

export function languageFor(company: Pick<CompanyProfile, "card_language">, text: string): string {
  return new StickyLanguageDetector().detect(text, company.card_language);
}

export class EndOfTurnVAD {
  speaking = false;
  speechMs = 0;
  silenceMs = 0;
  noiseFloor = 100;
  private candidateMs = 0;

  private endSilenceMs: number;

  constructor(endSilenceMs = DEFAULT_COMPLETE_SILENCE_MS) {
    this.endSilenceMs = endSilenceMs;
  }

  /** D-159: the pace bar changes the end-of-sentence silence between turns. */
  setEndSilence(ms: number): void {
    this.endSilenceMs = ms;
  }

  static fromEngineConfig(engineConfig?: Pick<EngineConfig, "timing"> | null): EndOfTurnVAD {
    const { completeSilenceMs } = vadThresholdsFromEngineConfig(engineConfig);
    return new EndOfTurnVAD(completeSilenceMs);
  }

  threshold(): number {
    return Math.max(MIN_THRESHOLD, this.noiseFloor * NOISE_FACTOR);
  }

  feed(frame: Int16Array): "start" | "end" | null {
    const level = rms(frame);
    const voiced = level > this.threshold();
    if (!voiced) this.noiseFloor = 0.95 * this.noiseFloor + 0.05 * level;
    if (!this.speaking) {
      this.candidateMs = voiced ? this.candidateMs + FRAME_MS : 0;
      if (this.candidateMs >= MIN_SPEECH_MS) {
        this.speaking = true;
        this.speechMs = this.candidateMs;
        this.silenceMs = 0;
        this.candidateMs = 0;
        return "start";
      }
      return null;
    }
    if (voiced) {
      this.speechMs += FRAME_MS;
      this.silenceMs = 0;
      return null;
    }
    this.silenceMs += FRAME_MS;
    if (this.silenceMs >= this.endSilenceMs) {
      this.speaking = false;
      return "end";
    }
    return null;
  }
}

/** D-159: the pace step a turn closed under and the extra wait it chose (R1 clock starts after). */
export type TurnPace = { paceStep: number; paceWaitMs: number };

export type CustomerAudioDeps = {
  routes: SttRoute[];
  tokens: TokenSource;
  clock: Clock;
  /** `t0` is the R1 clock start: when the customer stopped, plus the chosen `pace.paceWaitMs`. */
  onTurn: (event: TranscriptEvent, t0: number, pace: TurnPace) => void;
  onPartial: (text: string) => void;
  onNotice: (message: string) => void;
  socketFactory?: SocketFactory | undefined;
  engineConfig?: Pick<EngineConfig, "timing"> | null | undefined;
  timing?: Partial<EngineTimingConfig> | null | undefined;
  /** D-159: the pace table (defaults to `engineConfig.pace`) and the step to start at. */
  pace?: EnginePaceConfig | undefined;
  paceStep?: number | undefined;
};

export class CustomerAudio {
  private readonly vad: EndOfTurnVAD;
  private completeSilenceMs: number;
  private holdMs: number;
  private flushAfterMs: number;
  /** D-159: step-3 (today's) waits, the table, the step in force and one waiting for the turn. */
  private readonly baseWaits: VadThresholds;
  private readonly pace: EnginePaceConfig;
  private paceStep = DEFAULT_PACE_STEP;
  private chosenWaits: VadThresholds;
  private pendingPaceStep: number | null = null;
  private heldTurn = false;
  private pending: TranscriptEvent[] = [];
  private streamMs = 0;
  private streamBase = 0;
  private lastTurnStreamEnd: number | null = null;
  private hold = false;
  private speechStart: number | null = null;
  private closing: [number, number, number] | null = null;
  private stt: SttStream | null = null;
  private routeIndex = 0;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private carry = new Int16Array(0);
  private carryByte: number | null = null;
  private unsent: ArrayBuffer[] = [];
  private unsentStartMs = 0;
  private stopped = false;
  vendor: string | null = null;

  private readonly deps: CustomerAudioDeps;

  constructor(deps: CustomerAudioDeps) {
    this.deps = deps;
    if (!deps.routes.length) throw new Error("no speech-to-text vendor is set up");
    if (deps.engineConfig !== undefined || deps.timing !== undefined) {
      const resolved = vadThresholdsFromEngineConfig(
        deps.engineConfig ?? (deps.timing ? { timing: deps.timing } : null),
      );
      this.completeSilenceMs = resolved.completeSilenceMs;
      this.holdMs = Math.max(0, resolved.midThoughtSilenceMs - resolved.completeSilenceMs);
      this.flushAfterMs = resolved.flushAfterMs;
    } else {
      this.completeSilenceMs = END_SILENCE_MS;
      this.holdMs = HOLD_MS;
      this.flushAfterMs = FLUSH_AFTER_MS;
    }
    this.vad = new EndOfTurnVAD(this.completeSilenceMs);
    this.baseWaits = {
      completeSilenceMs: this.completeSilenceMs,
      midThoughtSilenceMs: this.completeSilenceMs + this.holdMs,
      flushAfterMs: this.flushAfterMs,
    };
    this.chosenWaits = this.baseWaits;
    this.pace = deps.pace ?? paceFromEngineConfig(deps.engineConfig as Pick<EngineConfig, "pace">);
    if (deps.paceStep !== undefined) this.applyPace(deps.paceStep);
  }

  /** D-159: the pace bar. Applies at once between turns, else when the current turn closes. */
  setPace(step: number): void {
    // Between turns, or after a noise burst left a closing with no words: apply at once.
    const between = this.closing === null || this.pending.length === 0;
    if (between && !this.vad.speaking && !this.hold) this.applyPace(step);
    else this.pendingPaceStep = step;
  }

  private applyPace(step: number): void {
    this.pendingPaceStep = null;
    this.paceStep = step;
    this.chosenWaits = pacedThresholds(this.baseWaits, step, this.pace);
    this.completeSilenceMs = this.chosenWaits.completeSilenceMs;
    this.holdMs = Math.max(0, this.chosenWaits.midThoughtSilenceMs - this.completeSilenceMs);
    this.flushAfterMs = this.chosenWaits.flushAfterMs;
    this.vad.setEndSilence(this.completeSilenceMs);
  }

  async start(): Promise<void> {
    await this.openNext();
  }

  private async openNext(): Promise<void> {
    while (this.routeIndex < this.deps.routes.length && !this.stopped) {
      const route = this.deps.routes[this.routeIndex] as SttRoute;
      this.routeIndex += 1;
      try {
        const stt = await openStt(
          route,
          this.deps.tokens,
          {
            onEvent: (e) => this.event(e),
            onError: (err) => this.failed(route, err),
          },
          this.deps.socketFactory,
        );
        this.streamBase = this.unsent.length ? this.unsentStartMs : this.streamMs;
        for (const frame of this.unsent) stt.send(frame);
        this.unsent = [];
        this.stt = stt;
        this.vendor = route.provider;
        return;
      } catch (err) {
        this.failed(route, err instanceof Error ? err : new Error(String(err)), false);
      }
    }
    this.vendor = null;
  }

  private failed(route: SttRoute, err: Error, reopen = true): void {
    this.stt = null;
    const more = this.routeIndex < this.deps.routes.length;
    this.deps.onNotice(
      `speech-to-text ${route.provider} failed (${err.message})${more ? "; switching to the backup vendor" : ""}`,
    );
    if (reopen && more) void this.openNext();
  }

  /** Raw PCM16 mono 16 kHz from the microphone, any length. */
  push(pcm: ArrayBuffer): void {
    if (this.stopped) return;
    let bytes = new Uint8Array(pcm);
    if (this.carryByte !== null) {
      const joined = new Uint8Array(bytes.byteLength + 1);
      joined[0] = this.carryByte;
      joined.set(bytes, 1);
      bytes = joined;
      this.carryByte = null;
    }
    const evenLen = bytes.byteLength - (bytes.byteLength % 2);
    if (bytes.byteLength % 2 === 1) this.carryByte = bytes[bytes.byteLength - 1] ?? null;
    const incoming = new Int16Array(evenLen / 2);
    new Uint8Array(incoming.buffer).set(bytes.subarray(0, evenLen));
    const all = new Int16Array(this.carry.length + incoming.length);
    all.set(this.carry);
    all.set(incoming, this.carry.length);
    let at = 0;
    while (all.length - at >= FRAME_SAMPLES) {
      const frame = all.slice(at, at + FRAME_SAMPLES);
      at += FRAME_SAMPLES;
      if (this.stt) this.stt.send(frame.buffer);
      else this.keep(frame.buffer);
      this.streamMs += FRAME_MS;
      this.onVad(this.vad.feed(frame));
    }
    this.carry = all.slice(at);
  }

  private keep(frame: ArrayBuffer): void {
    if (!this.unsent.length) this.unsentStartMs = this.streamMs;
    this.unsent.push(frame);
    if (this.unsent.length > MAX_UNSENT_FRAMES) {
      this.unsent.shift();
      this.unsentStartMs += FRAME_MS;
    }
  }

  private onVad(change: "start" | "end" | null): void {
    const now = this.deps.clock.now();
    if (change === "start") {
      const unsent = this.pending.map((e) => e.text).join(" ");
      if (this.closing !== null && (this.hold || midThought(unsent))) {
        this.hold = false;
        this.heldTurn = false;
        this.closing = null;
        this.clearFlush();
      } else {
        this.speechStart = now - this.vad.speechMs;
      }
    } else if (change === "end") {
      const end = now - this.completeSilenceMs;
      const start = Math.min(this.speechStart ?? end, end - this.vad.speechMs);
      this.closing = [start, end, this.streamMs - this.completeSilenceMs];
      try {
        this.stt?.finalize();
      } catch {
        /* a failed finalize only costs vendor latency */
      }
      this.armFlush();
    }
  }

  private clearFlush(): void {
    if (this.flushTimer !== null) clearTimeout(this.flushTimer);
    this.flushTimer = null;
  }

  private armFlush(wait?: number): void {
    this.clearFlush();
    const ms = wait ?? (this.pending.length ? TAIL_WAIT_MS : this.flushAfterMs);
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, ms);
  }

  private event(e: TranscriptEvent): void {
    if (!e.final) {
      this.deps.onPartial(e.text);
      return;
    }
    this.deps.onPartial("");
    const last = this.lastTurnStreamEnd;
    if (last !== null && this.streamBase + e.start_ms < last) return;
    this.pending.push(e);
    if (this.closing === null) return;
    if (SENTENCE_END.test(e.text)) this.flush();
    else this.armFlush(TAIL_WAIT_MS);
  }

  private flush(): void {
    this.clearFlush();
    const closing = this.closing;
    if (!this.pending.length || closing === null) return;
    const [start, end, endStream] = closing;
    let mine = this.pending.filter((e) => this.streamBase + e.start_ms < endStream);
    const rest = mine.length ? this.pending.filter((e) => !mine.includes(e)) : [];
    if (!mine.length) mine = this.pending;
    const text = joinFinals(mine.map((e) => e.text));
    if (!this.hold && midThought(text)) {
      this.hold = true;
      this.heldTurn = true;
      this.armFlush(this.holdMs);
      return;
    }
    // Never credit more extra wait than really passed since the customer stopped (a final can
    // close a held turn early; stop() closes with no wait at all), so t0 is never in the future.
    const elapsed = this.deps.clock.now() - end;
    const baseWait = this.heldTurn
      ? this.baseWaits.midThoughtSilenceMs
      : this.baseWaits.completeSilenceMs;
    const waitMs = Math.min(
      paceWaitMs(this.baseWaits, this.chosenWaits, this.heldTurn),
      Math.max(0, Math.round(elapsed - baseWait)),
    );
    const paced: TurnPace = { paceStep: this.paceStep, paceWaitMs: waitMs };
    this.hold = false;
    this.heldTurn = false;
    this.pending = rest;
    this.closing = null;
    this.lastTurnStreamEnd = endStream;
    if (this.pendingPaceStep !== null) this.applyPace(this.pendingPaceStep);
    if (text) {
      this.deps.onTurn(
        { speaker: "customer", text, final: true, start_ms: start, end_ms: end },
        end + waitMs,
        paced,
      );
    }
  }

  /** End of the spoken track: let the vendor send its last finals, then send the last turn. */
  async stop(): Promise<void> {
    if (this.stopped) return;
    const stt = this.stt;
    if (stt !== null) {
      const stopTimer = new AbortController();
      await Promise.race([
        stt.end().finally(() => stopTimer.abort()),
        this.deps.clock.sleep(STOP_WAIT_MS, stopTimer.signal),
      ]);
      stopTimer.abort();
    }
    this.stopped = true;
    if (this.pending.length) {
      if (this.closing === null) {
        const now = this.deps.clock.now();
        this.closing = [this.speechStart ?? now, now, this.streamMs];
      }
      this.hold = true;
      this.flush();
    }
    this.clearFlush();
    this.stt = null;
    this.unsent = [];
  }
}
