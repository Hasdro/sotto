/**
 * Trigger rules and strict VerdictParser, ported from sotto_worker/pipeline/trigger.py and
 * verdict.py (Slice 4). R4: only final customer turns can trigger a card.
 */
import type { CardPresentation } from "@sotto/shared";
import { stripArTashkeel } from "./playbook.ts";
import { renderPrompt } from "./prompts.ts";
import type { TranscriptEvent } from "./types.ts";

export { renderPrompt };

/** statement: anything else the customer says; signal: buying interest (owner, 21 Oct). */
export type TurnKind = "question" | "objection" | "signal" | "statement";

const OBJECTION = new RegExp(
  "\\b(too expensive|expensive|cheaper|quoted|quote|less than|discount|think about it|" +
    "think it over|not interested|no thanks|send me|whatsapp|call me later|not sure|" +
    "another company|other company|competitor|out of (?:my|our) budget|risky|too much)\\b" +
    "|غالي|أرخص|ارخص|مو مهتم|مش مهتم|خصم|أفكر|افكر|ارسل|أرسل|واتساب",
  "i",
);
const QUESTION_START = new RegExp(
  "^\\s*(what|what's|whats|how|when|where|why|which|who|whose|do|does|did|is|are|can|could|" +
    "will|would|should|shall|have|has|may|any)\\b" +
    "|^\\s*(هل|كم|متى|كيف|وين|أين|اين|شو|ماذا|ليش|لماذا|ايش|إيش)",
  "i",
);

const SIGNAL = new RegExp(
  "\\b(sounds (good|great)|let'?s (do it|go ahead|proceed)|how do (i|we) (sign|pay|buy|order|start)|" +
    "when can (we|i) start|send (me )?the (contract|invoice|agreement|proposal)|where do i sign|" +
    "i'?m interested|we'?re interested|ready to (buy|sign|start|go)|book it|count me in)\\b" +
    "|متى نبدأ|كيف أدفع|كيف ادفع|ارسل العقد|أرسل العقد|موافق|نبدأ|مهتم",
  "i",
);
// Acknowledgements that carry nothing to answer: no card for these.
const FILLER =
  /^(ok(ay)?|yes|yeah|yep|no|right|sure|uh+ ?huh|mm+-?hmm+|hmm+|i see|got it|thanks?|thank you|تمام|طيب|اي|ايوه|نعم|لا|اوكي|ماشي)$/i;
const MIN_STATEMENT_WORDS = 3;

const TRAILING_OPEN_PUNCT_RE = /(?:\.{2,}|[,،؛—–:;\-…])\s*$/;
const QUESTION_OR_EXCL_END_RE = /[?!؟]\s*$/;

const EN_CONTINUATION_WORDS = new Set([
  "and",
  "but",
  "or",
  "so",
  "because",
  "since",
  "while",
  "although",
  "though",
  "unless",
  "until",
  "if",
  "when",
  "where",
  "whether",
  "that",
  "which",
  "who",
  "whose",
  "than",
  "as",
  "like",
  "before",
  "after",
  "once",
  "the",
  "a",
  "an",
  "my",
  "our",
  "your",
  "their",
  "his",
  "her",
  "its",
  "this",
  "these",
  "those",
  "to",
  "of",
  "for",
  "with",
  "about",
  "in",
  "on",
  "at",
  "from",
  "into",
  "by",
  "without",
  "through",
  "between",
  "um",
  "uh",
  "uhm",
  "erm",
  "hmm",
]);

const EN_TRAILING_AUX_MODALS = new Set([
  "is",
  "are",
  "was",
  "were",
  "have",
  "has",
  "had",
  "will",
  "would",
  "can",
  "could",
  "should",
  "shall",
  "may",
  "might",
  "must",
  "do",
  "does",
  "did",
]);

const AR_CONTINUATION_WORDS = new Set([
  "و",
  "أو",
  "او",
  "بس",
  "لكن",
  "لأن",
  "لان",
  "عشان",
  "عشن",
  "يعني",
  "لو",
  "إذا",
  "اذا",
  "حتى",
  "علاوة",
  "مع",
  "عن",
  "في",
  "من",
  "إلى",
  "الى",
  "على",
  "بسبب",
]);

const AR_TRAILING_PHRASES = new Set(["لو ممكن", "إذا ممكن", "اذا ممكن"]);

/**
 * D-165: true when a turn ends mid-clause or mid-thought (trailing ellipsis, open punctuation,
 * EN/AR connector, preposition, determiner, filler, or incomplete conditional/modal/auxiliary
 * without `?`/`؟`), so the engine waits for the real end of turn instead of answering a fragment.
 */
export function isHalfFinishedSentence(text: string): boolean {
  const stripped = text.trim();
  if (!stripped) return false;
  if (TRAILING_OPEN_PUNCT_RE.test(stripped)) return true;
  if (QUESTION_OR_EXCL_END_RE.test(stripped)) return false;
  const words = stripped.toLowerCase().match(/[a-z0-9']+|[\u0600-\u06ff]+|[\u0660-\u0669]+/g) ?? [];
  const rawLast = words.at(-1);
  if (!rawLast) return false;
  const last = stripArTashkeel(rawLast);
  if (
    EN_CONTINUATION_WORDS.has(last) ||
    EN_TRAILING_AUX_MODALS.has(last) ||
    AR_CONTINUATION_WORDS.has(last)
  ) {
    return true;
  }
  if (words.length >= 2) {
    const prev = stripArTashkeel(words.at(-2) ?? "");
    if (AR_TRAILING_PHRASES.has(`${prev} ${last}`)) return true;
  }
  return false;
}

/** True when the utterance is purely a short acknowledgement with no substantive content. */
export function isPureFiller(text: string): boolean {
  const words = text
    .replace(/[^\p{L}\p{N}'\s-]/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return true;
  return FILLER.test(words.join(" ").toLowerCase());
}

export function classify(event: TranscriptEvent): TurnKind | null {
  if (event.speaker !== "customer" || !event.final) return null;
  const text = event.text.trim();
  if (OBJECTION.test(text)) return "objection";
  if (SIGNAL.test(text)) return "signal";
  if (text.endsWith("?") || text.endsWith("؟") || QUESTION_START.test(text)) return "question";
  const words = text
    .replace(/[^\p{L}\p{N}'\s-]/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const bare = words.join(" ").toLowerCase();
  if (words.length < MIN_STATEMENT_WORDS || FILLER.test(bare)) return null;
  return "statement";
}

export const SKIP = "SKIP";
export const SAY = "SAY:";
export const TIP = "TIP:";
export const WARNING = "WARNING:";
export const ANSWER = "ANSWER:";
export const NO_ANSWER = "NO_SAFE_ANSWER";
export const ALL_VERDICTS = ["skip", "say", "tip", "warning", "no_safe_answer"] as const;
const PREFIXES = [SAY, TIP, WARNING, ANSWER] as const;
export const MAX_CARD_WORDS = 18;
export const MAX_WHY_WORDS = 12;
const MAX_BUF_CHARS = 4096;

export const DEFAULT_BANNED_OPENERS: readonly string[] = [
  "I hear you",
  "I understand your concern",
  "Great question",
  "Good question",
  "That's a great question",
  "I completely understand",
  "As an AI",
  "I hope this helps",
  "Certainly",
  "Kindly",
  "I appreciate",
  "أفهمك تماماً",
  "أتفهم قلقك",
  "سؤال رائع",
  "سؤال ممتاز",
  "هذا سؤال رائع",
  "أفهم قلقك",
  "بصفتي ذكاءً اصطناعياً",
  "بكل تأكيد",
];

const SENTENCE_END = /[.!?؟](?:["'”’)]*)$/;
const LEADING_SEP = /^[\s,.:;!\-—–،؛"'“”‘’•]+/;
const WHY_SPLIT_RE = /(?:^|\n)\s*WHY:\s*/i;
const WHY_TAIL_RE = /\n[^\S\n]*(?:W(?:H(?:Y:?)?)?)?$/i;

function splitWords(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isIdentChar(ch: string): boolean {
  return /^[\p{L}\p{N}_]$/u.test(ch);
}

export function stripBannedOpener(
  text: string,
  banned: readonly string[] = DEFAULT_BANNED_OPENERS,
): { cleaned: string; stripped: boolean } {
  const original = text.trimStart();
  let work = original;
  let stripped = false;
  const ordered = [...new Set(banned.map((p) => p.trim()).filter(Boolean))].sort(
    (a, b) => b.length - a.length,
  );
  const patterns = ordered.map(
    (p) => new RegExp(`^\\s*${escapeRegExp(p)}(?=$|[^0-9A-Za-z_])`, "i"),
  );
  let changed = true;
  while (changed && work) {
    changed = false;
    const probe = work.replace(/^[-*•"'“‘\s]+/, "");
    for (const pat of patterns) {
      const m = pat.exec(probe);
      if (m) {
        work = probe.slice(m[0].length).replace(LEADING_SEP, "");
        stripped = true;
        changed = true;
        break;
      }
    }
  }
  let cleaned = stripped ? work : original;
  if (stripped && cleaned && /^[a-z]/.test(cleaned)) {
    cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  }
  return { cleaned, stripped };
}

export function enforceWordLimit(
  text: string,
  maxWords = MAX_CARD_WORDS,
): { text: string; cut: boolean } {
  const tokens = splitWords(text);
  if (tokens.length <= maxWords) return { text: tokens.join(" "), cut: false };
  const win = tokens.slice(0, maxWords);
  let lastSentence = -1;
  for (let i = 0; i < win.length; i += 1) {
    if (SENTENCE_END.test(win[i] ?? "")) lastSentence = i;
  }
  if (lastSentence >= 0) return { text: win.slice(0, lastSentence + 1).join(" "), cut: true };
  return { text: win.join(" "), cut: true };
}

export function splitWhy(text: string): { main: string; why: string | null } {
  const m = WHY_SPLIT_RE.exec(text);
  if (!m) return { main: text.trim(), why: null };
  const main = text.slice(0, m.index).trim();
  const why = text.slice(m.index + m[0].length).trim();
  return { main, why: why || null };
}

export function sanitizeCard(
  rawBody: string,
  opts?: {
    banned?: readonly string[] | undefined;
    maxWords?: number | undefined;
    maxWhyWords?: number | undefined;
  },
): { main: string; why: string | null; cuts: number; strips: number } {
  const { main: mainRaw, why: whyRaw } = splitWhy(rawBody);
  let cuts = 0;
  let strips = 0;
  const { cleaned, stripped } = stripBannedOpener(mainRaw, opts?.banned ?? DEFAULT_BANNED_OPENERS);
  if (stripped) strips += 1;
  const limited = enforceWordLimit(cleaned, opts?.maxWords ?? MAX_CARD_WORDS);
  if (limited.cut) cuts += 1;
  let why: string | null = null;
  if (whyRaw) {
    const whyLimited = enforceWordLimit(whyRaw, opts?.maxWhyWords ?? MAX_WHY_WORDS);
    if (whyLimited.cut) cuts += 1;
    why = whyLimited.text || null;
  }
  return { main: limited.text, why, cuts, strips };
}

export type Verdict = "pending" | "answer" | "no_answer" | "skip";
export type CardKind = "say" | "tip" | "warning" | "answer";
export type Presentation = CardPresentation;

export function presentationForKind(kind: CardKind | null): Presentation {
  if (kind === "tip") return "tip";
  if (kind === "warning") return "warning";
  return "say";
}

/** Reads "SKIP / SAY: / TIP: / WARNING: / ANSWER:" or "NO_SAFE_ANSWER", enforces C2 limits. */
export class VerdictParser {
  verdict: Verdict = "pending";
  kind: CardKind | null = null;
  why: string | null = null;
  cuts = 0;
  strips = 0;
  private readonly banned: readonly string[];
  private readonly maxBannedLen: number;
  private readonly maxWords: number;
  private readonly allowed: ReadonlySet<string>;
  private buffer = "";
  private bodyBuf = "";
  private emitted = "";
  private inWhy = false;
  private whyBuf = "";
  private openerResolved = false;
  private wordLimitHit = false;
  private capitalizeNext = false;

  constructor(opts?: {
    banned?: readonly string[] | undefined;
    maxWords?: number | undefined;
    allowedVerdicts?: readonly string[] | undefined;
  }) {
    this.banned = (opts?.banned ?? DEFAULT_BANNED_OPENERS).map((p) => p.trim()).filter(Boolean);
    this.maxBannedLen = this.banned.reduce((m, p) => Math.max(m, p.length), 0);
    this.maxWords = opts?.maxWords ?? MAX_CARD_WORDS;
    this.allowed = opts?.allowedVerdicts
      ? new Set(opts.allowedVerdicts.map((v) => v.trim().toLowerCase()).filter(Boolean))
      : new Set(ALL_VERDICTS);
  }

  get presentation(): Presentation {
    return presentationForKind(this.kind);
  }

  private couldBePrefix(head: string): boolean {
    const up = head.toUpperCase();
    if (!up) return true;
    return (
      PREFIXES.some((p) => p.startsWith(up)) || NO_ANSWER.startsWith(up) || SKIP.startsWith(up)
    );
  }

  private resolveSkip(): void {
    if (this.allowed.has("skip")) this.verdict = "skip";
    else if (this.allowed.has("no_safe_answer")) this.verdict = "no_answer";
    else this.verdict = "skip";
  }

  private resolveNoAnswer(): void {
    this.verdict = this.allowed.has("no_safe_answer") ? "no_answer" : "skip";
  }

  private couldBeBanned(text: string): boolean {
    if (!this.banned.length) return false;
    const low = text
      .trimStart()
      .replace(/^[-*•"'“‘\s]+/, "")
      .toLowerCase();
    if (!low) return true;
    if (low.length > this.maxBannedLen + 2) return false;
    return this.banned.some((p) => p.toLowerCase().startsWith(low));
  }

  private emitSafeDelta(incoming: string): string {
    if (this.inWhy) {
      if (this.whyBuf.length < MAX_BUF_CHARS) {
        this.whyBuf += incoming.slice(0, MAX_BUF_CHARS - this.whyBuf.length);
      }
      return "";
    }
    let next = incoming;
    if (this.capitalizeNext && next) {
      const trimmed = next.replace(LEADING_SEP, "");
      if (trimmed) {
        next = /^[a-z]/.test(trimmed)
          ? trimmed.charAt(0).toUpperCase() + trimmed.slice(1)
          : trimmed;
        this.capitalizeNext = false;
      } else {
        next = "";
      }
    }
    if (next && this.bodyBuf.length < MAX_BUF_CHARS) {
      this.bodyBuf += next.slice(0, MAX_BUF_CHARS - this.bodyBuf.length);
    }
    const whyMatch = WHY_SPLIT_RE.exec(this.bodyBuf);
    if (whyMatch) {
      this.inWhy = true;
      this.whyBuf = this.bodyBuf.slice(whyMatch.index + whyMatch[0].length, MAX_BUF_CHARS);
      this.bodyBuf = this.bodyBuf.slice(0, whyMatch.index);
      return this.flushMain(true);
    }
    if (!this.openerResolved) {
      if (this.couldBeBanned(this.bodyBuf)) return "";
      const { cleaned, stripped } = stripBannedOpener(this.bodyBuf, this.banned);
      if (stripped) {
        this.strips += 1;
        if (!cleaned) this.capitalizeNext = true;
      }
      this.bodyBuf = cleaned;
      this.openerResolved = true;
    }
    return this.flushMain(false);
  }

  private flushMain(final: boolean): string {
    if (this.wordLimitHit) return "";
    if (!this.openerResolved) {
      const { cleaned, stripped } = stripBannedOpener(this.bodyBuf, this.banned);
      if (stripped) this.strips += 1;
      this.bodyBuf = cleaned;
      this.openerResolved = true;
    }
    let candidate = this.bodyBuf.replace(WHY_TAIL_RE, "");
    if (final) candidate = candidate.replace(/\r?\n+$/, "");
    const tokens = splitWords(candidate);
    let target: string;
    if (tokens.length > this.maxWords) {
      const limited = enforceWordLimit(candidate, this.maxWords);
      this.cuts += 1;
      this.wordLimitHit = true;
      target = limited.text;
    } else {
      target = !this.emitted ? candidate.trimStart() : candidate;
    }
    if (target.startsWith(this.emitted)) {
      const delta = target.slice(this.emitted.length);
      this.emitted = target;
      return delta;
    }
    return "";
  }

  feed(text: string): string {
    if (this.verdict === "answer") return this.emitSafeDelta(text);
    if (this.verdict === "no_answer" || this.verdict === "skip") return "";
    if (this.buffer.length < MAX_BUF_CHARS) {
      this.buffer += text.slice(0, MAX_BUF_CHARS - this.buffer.length);
    }
    const head = this.buffer.trimStart();
    const headUp = head.toUpperCase();
    if (
      headUp.startsWith(NO_ANSWER) &&
      (headUp.length === NO_ANSWER.length || !isIdentChar(headUp[NO_ANSWER.length] ?? ""))
    ) {
      this.resolveNoAnswer();
      return "";
    }
    if (
      headUp.startsWith(SKIP) &&
      headUp.length > SKIP.length &&
      !isIdentChar(headUp[SKIP.length] ?? "")
    ) {
      this.resolveSkip();
      return "";
    }
    for (const [prefix, kind, verdictKey] of [
      [SAY, "say", "say"],
      [TIP, "tip", "tip"],
      [WARNING, "warning", "warning"],
      [ANSWER, "answer", "say"],
    ] as const) {
      if (headUp.startsWith(prefix)) {
        if (!this.allowed.has(verdictKey)) {
          this.verdict = "skip";
          return "";
        }
        this.verdict = "answer";
        this.kind = kind;
        return this.emitSafeDelta(head.slice(prefix.length));
      }
    }
    if (!this.couldBePrefix(head)) {
      // Strict contract: malformed/unrecognized output drops to SKIP (never fallback-to-answer).
      this.verdict = "skip";
      return "";
    }
    return "";
  }

  finish(): string {
    let out = "";
    if (this.verdict === "pending") {
      const headUp = this.buffer.trim().toUpperCase();
      if (headUp === SKIP) {
        this.resolveSkip();
        return "";
      }
      this.verdict = "skip";
      return "";
    }
    if (this.verdict !== "answer") return "";
    out += this.flushMain(true);
    if (!this.emitted.trim()) {
      this.verdict = "skip";
      this.kind = null;
      return "";
    }
    if (this.whyBuf.trim()) {
      const whyLim = enforceWordLimit(this.whyBuf, MAX_WHY_WORDS);
      if (whyLim.cut) this.cuts += 1;
      this.why = whyLim.text || null;
      if (this.why) out += `\nWHY: ${this.why}`;
    }
    return out;
  }
}

export function questionHash(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
