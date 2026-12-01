/**
 * After-call review, quality scoring, and PII-scrubbed intelligence extraction (owner, 21 Oct;
 * Slice 7): runs automatically on finished non-practice calls >= 30 s without any MIN_RATINGS
 * gate, gated cleanly behind `P2_BACKGROUND` quota checks (`QuotaGovernor`).
 */
import { formatCompanyDna } from "./context.ts";
import { renderPrompt, splitTurn, stripTurnMarker } from "./prompts.ts";
import { QuotaShedError } from "./quota.ts";
import type { ModelRouter } from "./router.ts";
import type { CompanyProfile, PlaybookEntry, PromptRecord } from "./types.ts";

export const REVIEW_DIMENSIONS = [
  "opening",
  "discovery",
  "listening",
  "objections",
  "clarity",
  "next_step",
] as const;
export type ReviewDimension = (typeof REVIEW_DIMENSIONS)[number];

export type CallReview = {
  scores: Record<ReviewDimension, number>;
  /** 0–100: the model's estimate that the customer buys. */
  success: number;
  sentiment: "positive" | "neutral" | "negative";
  summary: string;
  tip: string;
  strengths: string[];
  improve: string[];
  /** v3 (UX-27, INT-01c): what the customer pushed back on, in a few words each. Optional so
   * reviews saved before v3 still read. */
  objections?: string[];
  /** v3: what either side promised to do. */
  commitments?: string[];
  /** v3 (INT-02m): the agreed next step; date YYYY-MM-DD and time HH:MM only when said. */
  next_step?: NextStep | null;
  /** v3 (INT-07): deal-risk signals, each a reason and the customer's short quote. AI-estimated. */
  risks?: RiskSignal[];
};

export type NextStep = { text: string; date: string | null; time: string | null };
export type RiskSignal = { reason: string; quote: string };
/** The chance to close as a band (UX-27): Likely / Unclear / Unlikely in the app. */
export type ChanceBand = "high" | "medium" | "low";

export function chanceBand(success: number): ChanceBand {
  return success >= 65 ? "high" : success >= 35 ? "medium" : "low";
}

export type ReviewLine = { speaker: "customer" | "agent"; text: string };

const clamp = (v: unknown, lo: number, hi: number): number => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : lo;
};
const text = (v: unknown, max: number): string =>
  typeof v === "string" ? v.trim().slice(0, max) : "";
const list = (v: unknown, max = 80): string[] =>
  Array.isArray(v)
    ? v
        .map((x) => text(x, max))
        .filter(Boolean)
        .slice(0, 3)
    : [];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Minimum finished call duration (seconds) before background quality & intelligence run. */
export const MIN_AUTO_CALL_DURATION_S = 30;
const MAX_SIGNALS_PER_KIND = 20;
const MAX_TOTAL_SIGNALS = 40;
const MAX_PHRASE_CHARS = 300;
const MAX_QUALITY_CARDS = 10;

export const MISSED_OPPORTUNITY_CATEGORIES = [
  "skipped_discovery",
  "unanswered_signal",
  "no_next_step",
  "unqualified_budget",
  "unqualified_authority",
  "unhandled_risk",
] as const;
export type MissedOpportunityCategory = (typeof MISSED_OPPORTUNITY_CATEGORIES)[number];
const MISSED_CATEGORY_SET = new Set<string>(MISSED_OPPORTUNITY_CATEGORIES);

export const PLAYBOOK_GAP_SOURCES = ["escalation", "not_helpful", "unanswered"] as const;
export type PlaybookGapSource = (typeof PLAYBOOK_GAP_SOURCES)[number];
const GAP_SOURCE_SET = new Set<string>(PLAYBOOK_GAP_SOURCES);

export type PostCallEligibilityOpts = {
  durationS: number;
  isPractice?: boolean | undefined;
  lines?: readonly ReviewLine[] | undefined;
  requireCustomerSpeech?: boolean | undefined;
};

/**
 * Automatic post-call analysis runs on every finished non-practice call >= 30 s, with zero
 * manual rating-count threshold.
 */
export function canRunPostCallAnalysis(opts: PostCallEligibilityOpts): boolean {
  if (opts.isPractice) return false;
  if (!Number.isFinite(opts.durationS) || opts.durationS < MIN_AUTO_CALL_DURATION_S) return false;
  if (opts.lines !== undefined && opts.requireCustomerSpeech !== false) {
    return opts.lines.some((l) => l.speaker === "customer" && l.text.trim().length > 0);
  }
  return true;
}

/** Style memory (`learned_extract`) runs when ratings or explicit negative signals exist. */
export function shouldRunStyleMemory(opts: {
  ratingsCount: number;
  hasExplicitNegativeSignal?: boolean | undefined;
  isPractice?: boolean | undefined;
}): boolean {
  return !opts.isPractice && (opts.ratingsCount > 0 || Boolean(opts.hasExplicitNegativeSignal));
}

const KEY_RE =
  /\b(?:sk-[A-Za-z0-9_-]{12,}|sk-ant-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{16,}|gho_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|AIza[0-9A-Za-z_-]{20,}|(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,})\b/gi;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const URL_RE = /\bhttps?:\/\/\S+|\bwww\.\S+/gi;
const CARD_RE =
  /(?<!\d)(?:\d{4}[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{1,7}|\d{4}[\s-]?\d{6}[\s-]?\d{4,5})(?!\d)/g;
const EMIRATES_ID_RE = /\b784[-\s]?\d{4}[-\s]?\d{7}[-\s]?\d\b/g;
const SSN_RE = /\b\d{3}[-\s]\d{2}[-\s]\d{4}\b/g;
const ACCOUNT_ID_RE =
  /\b(?:[A-Z]{2}\d{2}[A-Z0-9]{10,28}|(?:acct|cust|acc|user)_[A-Za-z0-9]{4,}|(?:account|acct|id)\s*(?:(?:#|:|no\.)\s*[A-Za-z0-9-]{4,}|(?:number|no)?\s+(?=[A-Za-z0-9-]*\d)[A-Za-z0-9-]{4,}))\b/gi;
const STREET_ADDRESS_RE =
  /\b\d{1,5}[A-Za-z]?\s+(?:[A-Z][a-zA-Z0-9.'-]+\s+){1,4}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way|Parkway|Pkwy|Terrace|Square|Sq)\b\.?/g;
const PRICE_RE =
  /(?:[$€£¥₹]|(?<![\p{L}\p{N}_])(?:USD|AED|EUR|GBP|SAR|QAR|KWD|BHD|OMR|درهم|دراهم|ريال|ريالات|دولار|دولارات|دينار|دنانير|د\.إ|ر\.س))\s*\d[\d,]*(?:\.\d+)?[kKmM]?(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])\d[\d,]*(?:\.\d+)?[kKmM]?\s*(?:USD|AED|EUR|GBP|SAR|QAR|KWD|BHD|OMR|dollars?|dirhams?|euros?|pounds?|درهم|دراهم|ريال|ريالات|دولار|دولارات|دينار|دنانير|د\.إ|ر\.س)(?![\p{L}\p{N}_])/giu;
const PHONE_RE =
  /(?<![\w-])(?!\d{4}-\d{2}-\d{2}\b)(?![0-9a-f]{8}-[0-9a-f]{4}-)(?:(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?|\d{2,4}[\s.-])\d{3,4}[\s.-]?\d{3,4}|\+?\d{7,15})(?![\w-])/gi;
const HONORIFIC_NAME_RE =
  /\b(?:Mr|Mrs|Ms|Miss|Dr|Eng|Sheikh)\.?\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\b/g;
const LABELED_NAME_RE =
  /\b([Cc]ustomer|[Cc]lient|[Pp]rospect|[Ll]ead|[Cc]ontact)\s+([A-Z][a-z]{1,20}(?:\s+[A-Z][a-z]{1,20})?)\b/g;
const AR_HONORIFIC_RE =
  /(?:السيد[ةه]?|الأستاذ[ةه]?|الاستاذ[ةه]?|المهندس[ةه]?|الدكتور[ةه]?|الشيخ|العميل[ةه]?|الزبون[ةه]?)\s+[\u0621-\u064a]+(?:\s+[\u0621-\u064a]+)?/gu;

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * On-device PII scrubber mirroring `cloud/memory/redact.py` & `cloud/intelligence/store.py`:
 * strips keys, emails, URLs, cards, national/account IDs, street addresses, exact prices/amounts,
 * phone numbers, and person names while keeping topical sales language intact.
 */
export function scrubIntelligenceText(
  raw: string,
  opts?: { knownNames?: readonly string[] | undefined; maxChars?: number | undefined },
): string {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  let out = collapsed
    .replace(KEY_RE, "[redacted-key]")
    .replace(EMAIL_RE, "[redacted-email]")
    .replace(URL_RE, "[redacted-url]")
    .replace(EMIRATES_ID_RE, "[redacted-id]")
    .replace(SSN_RE, "[redacted-ssn]")
    .replace(CARD_RE, "[redacted-card]")
    .replace(ACCOUNT_ID_RE, "[redacted-id]")
    .replace(STREET_ADDRESS_RE, "[redacted-address]")
    .replace(PRICE_RE, "[redacted-price]")
    .replace(PHONE_RE, "[redacted-phone]")
    .replace(HONORIFIC_NAME_RE, "[redacted-name]")
    .replace(LABELED_NAME_RE, "$1 [redacted-name]")
    .replace(AR_HONORIFIC_RE, "[redacted-name]");
  for (const name of opts?.knownNames ?? []) {
    const clean = name.trim();
    if (clean.length >= 2) {
      const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegex(clean)}(?![\\p{L}\\p{N}_])`, "giu");
      out = out.replace(re, "[redacted-name]");
    }
  }
  const limit = opts?.maxChars ?? MAX_PHRASE_CHARS;
  return out.replace(/\s+/g, " ").trim().slice(0, limit).trim();
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function collectStageOutput(opts: {
  router: ModelRouter;
  stage: string;
  body: string;
  maxTokens: number;
  temperature: number;
  now: number;
  signal?: AbortSignal | undefined;
  onQuotaShed?: (() => void) | undefined;
  warnLabel: string;
}): Promise<string | null> {
  if (!opts.router.hasRoute(opts.stage)) return null;
  const { system, user } = splitTurn(opts.body);
  try {
    let out = "";
    for await (const chunk of opts.router.stream(
      opts.stage,
      {
        system,
        messages: [{ role: "user", content: user }],
        max_tokens: opts.maxTokens,
        temperature: opts.temperature,
        ...(system ? { cacheable_prefix: system } : {}),
        settings: {},
      },
      {
        t0: opts.now,
        priority: "P2_BACKGROUND",
        ...(opts.signal ? { signal: opts.signal } : {}),
      },
    )) {
      out += chunk;
    }
    return out;
  } catch (err) {
    if (err instanceof QuotaShedError) {
      opts.onQuotaShed?.();
      return null;
    }
    console.warn(`[engine] ${opts.warnLabel} failed`, err);
    return null;
  }
}

function nextStep(v: unknown): NextStep | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const t = text(o.text, 160);
  if (!t) return null;
  const date = typeof o.date === "string" && DATE.test(o.date.trim()) ? o.date.trim() : null;
  const time = typeof o.time === "string" && TIME.test(o.time.trim()) ? o.time.trim() : null;
  return { text: t, date, time };
}

function risks(v: unknown): RiskSignal[] {
  if (!Array.isArray(v)) return [];
  return v
    .flatMap((x) => {
      if (!x || typeof x !== "object") return [];
      const o = x as Record<string, unknown>;
      const reason = text(o.reason, 100);
      return reason ? [{ reason, quote: text(o.quote, 120) }] : [];
    })
    .slice(0, 3);
}

/** Reads the model's JSON (also when wrapped in prose or a code fence); null when unusable. */
export function parseReview(raw: string): CallReview | null {
  const data = extractJsonObject(raw);
  if (!data) return null;
  const s = (data.scores ?? {}) as Record<string, unknown>;
  if (typeof s !== "object" || !REVIEW_DIMENSIONS.some((d) => d in s)) return null;
  const sentiment = data.sentiment;
  const tip = text(data.tip, 240);
  if (!tip) return null;
  return {
    scores: Object.fromEntries(REVIEW_DIMENSIONS.map((d) => [d, clamp(s[d], 0, 10)])) as Record<
      ReviewDimension,
      number
    >,
    success: clamp(data.success, 0, 100),
    sentiment: sentiment === "positive" || sentiment === "negative" ? sentiment : "neutral",
    summary: text(data.summary, 400),
    tip,
    strengths: list(data.strengths),
    improve: list(data.improve),
    objections: list(data.objections, 120),
    commitments: list(data.commitments, 120),
    next_step: nextStep(data.next_step),
    risks: risks(data.risks),
  };
}

export function transcriptText(lines: readonly ReviewLine[]): string {
  return lines
    .map((l) => `${l.speaker === "customer" ? "Customer" : "Agent"}: ${l.text}`)
    .join("\n");
}

function dnaPromptValue(company: CompanyProfile): string {
  return stripTurnMarker(formatCompanyDna(company) || "(none)");
}

/** Asks the summary stage for a review; never throws. */
export async function reviewCall(opts: {
  router: ModelRouter;
  prompt: PromptRecord | undefined;
  company: CompanyProfile;
  lines: readonly ReviewLine[];
  now: number;
  signal?: AbortSignal;
  onQuotaShed?: (() => void) | undefined;
}): Promise<CallReview | null> {
  if (!opts.prompt || !opts.lines.some((l) => l.speaker === "customer")) return null;
  try {
    const dna = dnaPromptValue(opts.company);
    const body = renderPrompt(opts.prompt.body, {
      "company.name": stripTurnMarker(opts.company.name ?? ""),
      "company.call_goal": stripTurnMarker(opts.company.call_goal ?? ""),
      "company.dna": dna,
      "company.context": stripTurnMarker(opts.company.context?.trim() || dna),
      "call.transcript": stripTurnMarker(transcriptText(opts.lines).slice(-12_000)),
    });
    const out = await collectStageOutput({
      router: opts.router,
      stage: "summary",
      body,
      maxTokens: 900,
      temperature: 0.2,
      now: opts.now,
      signal: opts.signal,
      onQuotaShed: opts.onQuotaShed,
      warnLabel: "review",
    });
    return out === null ? null : parseReview(out);
  } catch (err) {
    console.warn("[engine] review failed", err);
    return null;
  }
}

export type FollowUp = { subject: string; body: string };

/** Splits "SUBJECT: …\n<body>"; null when the model gave nothing usable. Exported for tests. */
export function parseFollowUp(raw: string): FollowUp | null {
  const rawText = raw.trim();
  const m = /^SUBJECT:\s*(.+)\n([\s\S]+)$/i.exec(rawText);
  const subject = (m?.[1] ?? "").trim().slice(0, 200);
  const body = (m?.[2] ?? rawText).trim().slice(0, 4000);
  return body ? { subject, body } : null;
}

/** Drafts the customer follow-up email on the summary stage (owner, 22 Oct); never throws. */
export async function draftFollowUp(opts: {
  router: ModelRouter;
  prompt: PromptRecord | undefined;
  company: CompanyProfile;
  lines: readonly ReviewLine[];
  now: number;
  signal?: AbortSignal;
  onQuotaShed?: (() => void) | undefined;
}): Promise<FollowUp | null> {
  if (!opts.prompt || !opts.lines.some((l) => l.speaker === "customer")) return null;
  try {
    const dna = dnaPromptValue(opts.company);
    const body = renderPrompt(opts.prompt.body, {
      "company.name": stripTurnMarker(opts.company.name ?? ""),
      "company.tone": stripTurnMarker(opts.company.tone ?? ""),
      "company.dna": dna,
      "company.context": stripTurnMarker(opts.company.context?.trim() || dna),
      "call.transcript": stripTurnMarker(transcriptText(opts.lines).slice(-12_000)),
    });
    const out = await collectStageOutput({
      router: opts.router,
      stage: "summary",
      body,
      maxTokens: 500,
      temperature: 0.3,
      now: opts.now,
      signal: opts.signal,
      onQuotaShed: opts.onQuotaShed,
      warnLabel: "follow-up draft",
    });
    return out === null ? null : parseFollowUp(out);
  } catch (err) {
    console.warn("[engine] follow-up draft failed", err);
    return null;
  }
}

export type CardQualityJudgment = {
  word_count: number;
  banned_hit: boolean;
  formal: boolean;
  coherence: number;
  reason: string;
};

export type QualityJudgeTarget = {
  cardId?: string | undefined;
  turnText: string;
  cardText: string;
  history?: string | undefined;
};

export type CallQualityJudgmentItem = CardQualityJudgment & {
  cardId?: string | undefined;
  turnText: string;
};

export type CallQualitySummary = {
  judgments: CallQualityJudgmentItem[];
  avgCoherence: number | null;
  passRate: number | null;
  shedByQuota: boolean;
};

/** Parses `quality_judge` JSON output; null when unusable. */
export function parseQualityJudgment(
  raw: string,
  fallbackCardText?: string,
  knownNames?: readonly string[],
): CardQualityJudgment | null {
  const data = extractJsonObject(raw);
  if (!data) return null;
  const hasCoherence = typeof data.coherence === "number" && Number.isFinite(data.coherence);
  const hasWords = typeof data.word_count === "number" && Number.isFinite(data.word_count);
  if (!hasCoherence && !hasWords) return null;
  const fallbackWords = (fallbackCardText ?? "").trim().split(/\s+/).filter(Boolean).length;
  return {
    word_count: hasWords ? clamp(data.word_count, 0, 500) : fallbackWords,
    banned_hit: data.banned_hit === true,
    formal: data.formal === true,
    coherence: hasCoherence ? clamp(data.coherence, 1, 5) : 3,
    reason: scrubIntelligenceText(typeof data.reason === "string" ? data.reason : "", {
      knownNames,
      maxChars: 200,
    }),
  };
}

/** Scores one suggestion card via `quality_judge` under `P2_BACKGROUND` quota; never throws. */
export async function scoreCardQuality(opts: {
  router: ModelRouter;
  prompt: PromptRecord | undefined;
  target: QualityJudgeTarget;
  bannedPhrases?: readonly string[] | undefined;
  knownNames?: readonly string[] | undefined;
  now: number;
  signal?: AbortSignal | undefined;
  onQuotaShed?: (() => void) | undefined;
}): Promise<CardQualityJudgment | null> {
  if (!opts.prompt || !opts.target.cardText.trim() || !opts.target.turnText.trim()) return null;
  try {
    const historyClean = opts.target.history?.trim()
      ? scrubIntelligenceText(opts.target.history, { knownNames: opts.knownNames, maxChars: 4000 })
      : "(none)";
    const turnClean = scrubIntelligenceText(opts.target.turnText, {
      knownNames: opts.knownNames,
      maxChars: 600,
    });
    const body = renderPrompt(opts.prompt.body, {
      "transcript.history": stripTurnMarker(historyClean || "(none)"),
      "turn.text": stripTurnMarker(turnClean || opts.target.turnText.trim()),
      "card.text": stripTurnMarker(opts.target.cardText.trim().slice(0, 600)),
      "tone.banned": stripTurnMarker(
        opts.bannedPhrases?.length ? opts.bannedPhrases.slice(0, 50).join(", ") : "(none)",
      ),
    });
    const out = await collectStageOutput({
      router: opts.router,
      stage: "quality_judge",
      body,
      maxTokens: 200,
      temperature: 0.0,
      now: opts.now,
      signal: opts.signal,
      onQuotaShed: opts.onQuotaShed,
      warnLabel: "quality judge",
    });
    return out === null ? null : parseQualityJudgment(out, opts.target.cardText, opts.knownNames);
  } catch (err) {
    console.warn("[engine] quality judge failed", err);
    return null;
  }
}

/** True when any judged card tripped length, banned-phrase, formality, or coherence thresholds. */
export function hasNegativeQualitySignal(
  quality: Pick<CallQualitySummary, "judgments"> | null | undefined,
): boolean {
  return Boolean(
    quality?.judgments.some(
      (j) => j.banned_hit || j.formal || j.word_count > 18 || j.coherence <= 2,
    ),
  );
}

/**
 * Automatically scores finished non-practice calls >= 30 s on `quality_judge` without any
 * `MIN_RATINGS` gate, stopping cleanly if `QuotaGovernor` sheds `P2_BACKGROUND`.
 */
export async function scoreCallQuality(opts: {
  router: ModelRouter;
  prompt: PromptRecord | undefined;
  targets: readonly QualityJudgeTarget[];
  durationS: number;
  isPractice?: boolean | undefined;
  lines?: readonly ReviewLine[] | undefined;
  bannedPhrases?: readonly string[] | undefined;
  knownNames?: readonly string[] | undefined;
  maxCards?: number | undefined;
  now: number;
  signal?: AbortSignal | undefined;
}): Promise<CallQualitySummary> {
  const empty: CallQualitySummary = {
    judgments: [],
    avgCoherence: null,
    passRate: null,
    shedByQuota: false,
  };
  if (
    !opts.prompt ||
    !opts.targets.length ||
    !opts.router.hasRoute("quality_judge") ||
    !canRunPostCallAnalysis({
      durationS: opts.durationS,
      isPractice: opts.isPractice,
      lines: opts.lines,
    })
  ) {
    return empty;
  }
  const judgments: CallQualityJudgmentItem[] = [];
  let shedByQuota = false;
  const limit = Math.max(1, Math.min(opts.maxCards ?? MAX_QUALITY_CARDS, MAX_QUALITY_CARDS));
  for (const target of opts.targets.slice(0, limit)) {
    if (opts.signal?.aborted) break;
    const j = await scoreCardQuality({
      router: opts.router,
      prompt: opts.prompt,
      target,
      bannedPhrases: opts.bannedPhrases,
      knownNames: opts.knownNames,
      now: opts.now,
      signal: opts.signal,
      onQuotaShed: () => {
        shedByQuota = true;
      },
    });
    if (shedByQuota) break;
    if (j) {
      judgments.push({
        ...j,
        ...(target.cardId !== undefined ? { cardId: target.cardId } : {}),
        turnText: scrubIntelligenceText(target.turnText, {
          knownNames: opts.knownNames,
          maxChars: 240,
        }),
      });
    }
  }
  if (!judgments.length) return { ...empty, shedByQuota };
  const totalCoherence = judgments.reduce((sum, j) => sum + j.coherence, 0);
  const passed = judgments.filter((j) => j.word_count <= 18 && !j.banned_hit).length;
  return {
    judgments,
    avgCoherence: Math.round((totalCoherence / judgments.length) * 100) / 100,
    passRate: Math.round((passed / judgments.length) * 1000) / 1000,
    shedByQuota,
  };
}

export type ObjectionClusterSignal = {
  theme: string;
  scrubbed_phrase: string;
  confidence: number;
};

export type RecurringQuestionSignal = {
  scrubbed_question: string;
  in_playbook: boolean;
  confidence: number;
};

export type MissedOpportunitySignal = {
  category: MissedOpportunityCategory;
  scrubbed_note: string;
  confidence: number;
};

export type PlaybookGapSignal = {
  scrubbed_question: string;
  source: PlaybookGapSource;
  confidence: number;
};

export type IntelligenceSignals = {
  objection_clusters: ObjectionClusterSignal[];
  recurring_questions: RecurringQuestionSignal[];
  missed_opportunities: MissedOpportunitySignal[];
  playbook_gaps: PlaybookGapSignal[];
};

function clampConfidence(v: unknown): number {
  if (v === null || v === undefined || typeof v === "boolean") return 0.5;
  if (typeof v === "string" && !v.trim()) return 0.5;
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return 0.5;
  return Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000;
}

/** Parses `intelligence_extract` JSON and enforces strict on-device PII scrubbing & bounds. */
export function parseIntelligenceSignals(
  raw: string,
  opts?: { knownNames?: readonly string[] | undefined },
): IntelligenceSignals | null {
  const data = extractJsonObject(raw);
  if (!data) return null;
  const bucketKeys = [
    "objection_clusters",
    "recurring_questions",
    "missed_opportunities",
    "playbook_gaps",
  ] as const;
  if (!bucketKeys.some((k) => Array.isArray(data[k]))) return null;

  const scrub = (v: unknown) =>
    typeof v === "string"
      ? scrubIntelligenceText(v, { knownNames: opts?.knownNames, maxChars: MAX_PHRASE_CHARS })
      : "";

  let remaining = MAX_TOTAL_SIGNALS;
  const takeBudget = (): boolean => {
    if (remaining <= 0) return false;
    remaining -= 1;
    return true;
  };

  const objectionClusters: ObjectionClusterSignal[] = [];
  const seenObjections = new Set<string>();
  if (Array.isArray(data.objection_clusters)) {
    for (const item of data.objection_clusters) {
      if (objectionClusters.length >= MAX_SIGNALS_PER_KIND || !remaining) break;
      if (!item || typeof item !== "object") continue;
      const o = item as Record<string, unknown>;
      const theme = scrub(o.theme ?? o.title);
      const phrase = scrub(o.scrubbed_phrase ?? o.phrase ?? o.scrubbed_text) || theme;
      const finalTheme = theme || phrase;
      if (!finalTheme || !phrase) continue;
      const key = `${finalTheme.toLowerCase()}|${phrase.toLowerCase()}`;
      if (seenObjections.has(key) || !takeBudget()) continue;
      seenObjections.add(key);
      objectionClusters.push({
        theme: finalTheme,
        scrubbed_phrase: phrase,
        confidence: clampConfidence(o.confidence),
      });
    }
  }

  const recurringQuestions: RecurringQuestionSignal[] = [];
  const seenQuestions = new Set<string>();
  if (Array.isArray(data.recurring_questions)) {
    for (const item of data.recurring_questions) {
      if (recurringQuestions.length >= MAX_SIGNALS_PER_KIND || !remaining) break;
      if (!item || typeof item !== "object") continue;
      const o = item as Record<string, unknown>;
      const q = scrub(o.scrubbed_question ?? o.question ?? o.title);
      if (!q || seenQuestions.has(q.toLowerCase()) || !takeBudget()) continue;
      seenQuestions.add(q.toLowerCase());
      recurringQuestions.push({
        scrubbed_question: q,
        in_playbook: o.in_playbook === true,
        confidence: clampConfidence(o.confidence),
      });
    }
  }

  const missedOpportunities: MissedOpportunitySignal[] = [];
  const seenMissed = new Set<string>();
  if (Array.isArray(data.missed_opportunities)) {
    for (const item of data.missed_opportunities) {
      if (missedOpportunities.length >= MAX_SIGNALS_PER_KIND || !remaining) break;
      if (!item || typeof item !== "object") continue;
      const o = item as Record<string, unknown>;
      const cat = typeof o.category === "string" ? o.category.trim() : "";
      if (!MISSED_CATEGORY_SET.has(cat)) continue;
      const note = scrub(o.scrubbed_note ?? o.note ?? o.scrubbed_text);
      if (!note) continue;
      const key = `${cat}|${note.toLowerCase()}`;
      if (seenMissed.has(key) || !takeBudget()) continue;
      seenMissed.add(key);
      missedOpportunities.push({
        category: cat as MissedOpportunityCategory,
        scrubbed_note: note,
        confidence: clampConfidence(o.confidence),
      });
    }
  }

  const playbookGaps: PlaybookGapSignal[] = [];
  const seenGaps = new Set<string>();
  if (Array.isArray(data.playbook_gaps)) {
    for (const item of data.playbook_gaps) {
      if (playbookGaps.length >= MAX_SIGNALS_PER_KIND || !remaining) break;
      if (!item || typeof item !== "object") continue;
      const o = item as Record<string, unknown>;
      const q = scrub(o.scrubbed_question ?? o.question ?? o.title);
      if (!q || seenGaps.has(q.toLowerCase()) || !takeBudget()) continue;
      seenGaps.add(q.toLowerCase());
      const rawSource = typeof o.source === "string" ? o.source.trim().toLowerCase() : "";
      const source: PlaybookGapSource = GAP_SOURCE_SET.has(rawSource)
        ? (rawSource as PlaybookGapSource)
        : "unanswered";
      playbookGaps.push({
        scrubbed_question: q,
        source,
        confidence: clampConfidence(o.confidence),
      });
    }
  }

  return {
    objection_clusters: objectionClusters,
    recurring_questions: recurringQuestions,
    missed_opportunities: missedOpportunities,
    playbook_gaps: playbookGaps,
  };
}

function formatPlaybookSummary(playbook: readonly PlaybookEntry[] | undefined): string {
  if (!playbook?.length) return "(none)";
  const lines: string[] = [];
  let total = 0;
  for (const entry of playbook) {
    const line = `- ${entry.question.trim()}: ${entry.short_answer.trim()}`;
    if (total + line.length + 1 > 3000) break;
    lines.push(line);
    total += line.length + 1;
  }
  return lines.length ? lines.join("\n") : "(none)";
}

function formatEscalationsBlock(
  escalations: readonly string[] | undefined,
  notHelpful: readonly string[] | undefined,
  knownNames: readonly string[] | undefined,
): string {
  const lines: string[] = [];
  for (const q of escalations ?? []) {
    const clean = scrubIntelligenceText(q, { knownNames });
    if (clean) lines.push(`- [escalation] ${clean}`);
  }
  for (const q of notHelpful ?? []) {
    const clean = scrubIntelligenceText(q, { knownNames });
    if (clean) lines.push(`- [not_helpful] ${clean}`);
  }
  return lines.length ? lines.join("\n") : "(none)";
}

export type ExtractIntelligenceOpts = {
  router: ModelRouter;
  prompt: PromptRecord | undefined;
  company: CompanyProfile;
  lines: readonly ReviewLine[];
  durationS: number;
  isPractice?: boolean | undefined;
  escalations?: readonly string[] | undefined;
  notHelpfulQuestions?: readonly string[] | undefined;
  playbook?: readonly PlaybookEntry[] | undefined;
  knownNames?: readonly string[] | undefined;
  now: number;
  signal?: AbortSignal | undefined;
  onQuotaShed?: (() => void) | undefined;
};

/**
 * Automatically extracts PII-scrubbed intelligence signals (`objection_clusters`,
 * `recurring_questions`, `missed_opportunities`, `playbook_gaps`) on `quality_judge` under
 * `P2_BACKGROUND` quota checks for finished non-practice calls >= 30 s. Never throws.
 */
export async function extractIntelligence(
  opts: ExtractIntelligenceOpts,
): Promise<IntelligenceSignals | null> {
  if (
    !opts.prompt ||
    !canRunPostCallAnalysis({
      durationS: opts.durationS,
      isPractice: opts.isPractice,
      lines: opts.lines,
    })
  ) {
    return null;
  }
  try {
    const scrubbedTranscript = opts.lines
      .flatMap((l) => {
        const cleaned = scrubIntelligenceText(l.text, {
          knownNames: opts.knownNames,
          maxChars: 1000,
        });
        return cleaned ? [`${l.speaker === "customer" ? "Customer" : "Agent"}: ${cleaned}`] : [];
      })
      .join("\n")
      .slice(-12_000);
    const body = renderPrompt(opts.prompt.body, {
      "company.name": stripTurnMarker(opts.company.name),
      "company.dna": dnaPromptValue(opts.company),
      "company.playbook": stripTurnMarker(formatPlaybookSummary(opts.playbook)),
      "call.transcript": stripTurnMarker(scrubbedTranscript),
      "call.escalations": stripTurnMarker(
        formatEscalationsBlock(opts.escalations, opts.notHelpfulQuestions, opts.knownNames),
      ),
    });
    const out = await collectStageOutput({
      router: opts.router,
      stage: "quality_judge",
      body,
      maxTokens: 700,
      temperature: 0.1,
      now: opts.now,
      signal: opts.signal,
      onQuotaShed: opts.onQuotaShed,
      warnLabel: "intelligence extract",
    });
    return out === null ? null : parseIntelligenceSignals(out, { knownNames: opts.knownNames });
  } catch (err) {
    console.warn("[engine] intelligence extract failed", err);
    return null;
  }
}

export type PostCallAnalysis = {
  ran: boolean;
  skipReason?: "practice" | "too_short" | "no_customer_speech" | "shed_by_quota" | undefined;
  review: CallReview | null;
  quality: CallQualitySummary | null;
  intelligence: IntelligenceSignals | null;
  styleMemoryEligible: boolean;
};

/**
 * Convenience coordinator for Wave 2 post-call outbox: runs `reviewCall`, `scoreCallQuality`,
 * and `extractIntelligence` automatically on finished non-practice calls >= 30 s with no
 * `MIN_RATINGS` dependency, respecting `P2_BACKGROUND` quota checks.
 */
export async function runPostCallAnalysis(opts: {
  router: ModelRouter;
  company: CompanyProfile;
  lines: readonly ReviewLine[];
  durationS: number;
  isPractice?: boolean | undefined;
  reviewPrompt?: PromptRecord | undefined;
  reviewAllowed?: boolean | undefined;
  qualityPrompt?: PromptRecord | undefined;
  qualityTargets?: readonly QualityJudgeTarget[] | undefined;
  bannedPhrases?: readonly string[] | undefined;
  intelligencePrompt?: PromptRecord | undefined;
  escalations?: readonly string[] | undefined;
  notHelpfulQuestions?: readonly string[] | undefined;
  playbook?: readonly PlaybookEntry[] | undefined;
  knownNames?: readonly string[] | undefined;
  ratingsCount?: number | undefined;
  now: number;
  signal?: AbortSignal | undefined;
}): Promise<PostCallAnalysis> {
  const baseStyleEligible = shouldRunStyleMemory({
    ratingsCount: opts.ratingsCount ?? 0,
    hasExplicitNegativeSignal: Boolean(opts.notHelpfulQuestions?.length),
    isPractice: opts.isPractice,
  });
  if (opts.isPractice) {
    return {
      ran: false,
      skipReason: "practice",
      review: null,
      quality: null,
      intelligence: null,
      styleMemoryEligible: false,
    };
  }
  if (!Number.isFinite(opts.durationS) || opts.durationS < MIN_AUTO_CALL_DURATION_S) {
    return {
      ran: false,
      skipReason: "too_short",
      review: null,
      quality: null,
      intelligence: null,
      styleMemoryEligible: baseStyleEligible,
    };
  }
  if (!opts.lines.some((l) => l.speaker === "customer" && l.text.trim().length > 0)) {
    return {
      ran: false,
      skipReason: "no_customer_speech",
      review: null,
      quality: null,
      intelligence: null,
      styleMemoryEligible: baseStyleEligible,
    };
  }

  let shedAny = false;
  const review =
    opts.reviewAllowed !== false && opts.reviewPrompt
      ? await reviewCall({
          router: opts.router,
          prompt: opts.reviewPrompt,
          company: opts.company,
          lines: opts.lines,
          now: opts.now,
          ...(opts.signal ? { signal: opts.signal } : {}),
          onQuotaShed: () => {
            shedAny = true;
          },
        })
      : null;

  const quality =
    opts.qualityPrompt && opts.qualityTargets?.length
      ? await scoreCallQuality({
          router: opts.router,
          prompt: opts.qualityPrompt,
          targets: opts.qualityTargets,
          durationS: opts.durationS,
          isPractice: opts.isPractice,
          lines: opts.lines,
          bannedPhrases: opts.bannedPhrases,
          knownNames: opts.knownNames,
          now: opts.now,
          signal: opts.signal,
        })
      : null;

  const intelligence = opts.intelligencePrompt
    ? await extractIntelligence({
        router: opts.router,
        prompt: opts.intelligencePrompt,
        company: opts.company,
        lines: opts.lines,
        durationS: opts.durationS,
        isPractice: opts.isPractice,
        escalations: opts.escalations,
        notHelpfulQuestions: opts.notHelpfulQuestions,
        playbook: opts.playbook,
        knownNames: opts.knownNames,
        now: opts.now,
        signal: opts.signal,
        onQuotaShed: () => {
          shedAny = true;
        },
      })
    : null;

  if (quality?.shedByQuota) shedAny = true;
  const styleMemoryEligible = baseStyleEligible || hasNegativeQualitySignal(quality);
  const allEmpty = review === null && intelligence === null && !quality?.judgments.length;
  return {
    ran: true,
    ...(allEmpty && shedAny ? { skipReason: "shed_by_quota" as const } : {}),
    review,
    quality,
    intelligence,
    styleMemoryEligible,
  };
}
