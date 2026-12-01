/**
 * Bilingual PlaybookIndex & Contextual Bypass Gate (Slice 5), ported from
 * sotto_worker/playbook/index.py:
 * weighted TF-IDF cosine over `question * 3 + tags * 2 + short_answer + details`, Arabic search
 * normalization (preserving original display text), and contextual bypass gating.
 */
import type { TurnKind } from "./turns.ts";
import type { PlaybookEntry } from "./types.ts";

const WORD = /[a-z0-9]+|[\u0600-\u06ff]+/g;
const AR_TASHKEEL = /[\u064b-\u065f\u0670\u0640]/g;
const AR_CHAR_MAP: Record<string, string> = {
  أ: "ا",
  إ: "ا",
  آ: "ا",
  ى: "ي",
  ة: "ه",
};
const AR_CHAR_RE = /[أإآىة]/g;

export const STOPWORDS = new Set(
  (
    "a an and are as at be but by can could do does for from had has have how i im if in is it " +
    "its just like me my of on or our so that the their them then there they this to us was " +
    "we what whats when where which who why will with would you your honestly really actually " +
    "please okay ok well"
  ).split(" "),
);

export const AR_STOPWORDS = new Set(
  (
    "من في علي عن مع الي او و ال هل كم كيف متي اين ماذا لماذا ما لا نعم اي ايوه طيب تمام " +
    "هذا هذه ذلك تلك الذي التي الذين هو هي هم نحن انا انت انتم ان كان يكون بس يعني عشان عشن " +
    "لو حتي اذا قد لم لن كل بعض عند بين عبر"
  ).split(" "),
);

/** Minimum cosine similarity for Contextual Bypass Gate (Slice 5). */
export const CONFIDENT = 0.72;

/** Strip Arabic diacritics (tashkeel and tatweel) without altering base letters. */
export function stripArTashkeel(text: string): string {
  return text.replace(AR_TASHKEEL, "");
}

/** Normalize Arabic diacritics and letter variants (alef, alef maksura, teh marbuta). */
export function normalizeArText(text: string): string {
  return stripArTashkeel(text).replace(AR_CHAR_RE, (ch) => AR_CHAR_MAP[ch] ?? ch);
}

/** Normalize a single token for search matching only (never alters displayed text). */
export function normalizeSearchToken(token: string): string {
  if (!token) return "";
  if (/^[a-z0-9']+$/i.test(token)) {
    let word = token.toLowerCase().replaceAll("'", "");
    if (!word || STOPWORDS.has(word)) return "";
    if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) {
      word = word.slice(0, -1);
    }
    return STOPWORDS.has(word) ? "" : word;
  }
  let word = normalizeArText(token);
  if (!word || AR_STOPWORDS.has(word)) return "";
  if (word.startsWith("و") && word.length - 1 >= 3) word = word.slice(1);
  if (word.startsWith("ال") && word.length - 2 >= 3) word = word.slice(2);
  return AR_STOPWORDS.has(word) ? "" : word;
}

export function tokens(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.toLowerCase().replaceAll("'", "").match(WORD) ?? []) {
    const norm = normalizeSearchToken(raw);
    if (norm) out.push(norm);
  }
  return out;
}

type Vector = Map<string, number>;

export type PlaybookHit = { entry: PlaybookEntry; score: number };

export class PlaybookIndex {
  private readonly idf = new Map<string, number>();
  private readonly vectors: Vector[];

  readonly entries: PlaybookEntry[];

  constructor(entries: PlaybookEntry[]) {
    this.entries = entries;
    const docs = entries.map((e) => {
      const qTokens = tokens(e.question);
      const tagTokens = tokens(e.tags.join(" "));
      return [
        ...qTokens,
        ...qTokens,
        ...qTokens,
        ...tagTokens,
        ...tagTokens,
        ...tokens(e.short_answer),
        ...tokens(e.details),
      ];
    });
    const df = new Map<string, number>();
    for (const doc of docs) for (const t of new Set(doc)) df.set(t, (df.get(t) ?? 0) + 1);
    const n = Math.max(docs.length, 1);
    for (const [t, c] of df) this.idf.set(t, Math.log((1 + n) / (1 + c)) + 1);
    this.vectors = docs.map((d) => this.vector(d));
  }

  private vector(toks: string[]): Vector {
    const counts = new Map<string, number>();
    for (const t of toks) counts.set(t, (counts.get(t) ?? 0) + 1);
    const vec: Vector = new Map();
    for (const [t, c] of counts) vec.set(t, c * (this.idf.get(t) ?? 0));
    let norm = 0;
    for (const v of vec.values()) norm += v * v;
    norm = Math.sqrt(norm) || 1;
    for (const [t, v] of vec) vec.set(t, v / norm);
    return vec;
  }

  /** The `n` best-scoring entries, best first, whatever their confidence. */
  ranked(text: string, n: number): PlaybookHit[] {
    const query = this.vector(tokens(text));
    const hits = this.entries.map((entry, i) => {
      const vec = this.vectors[i] as Vector;
      let score = 0;
      for (const [t, w] of query) score += w * (vec.get(t) ?? 0);
      return { entry, score };
    });
    return hits.sort((a, b) => b.score - a.score).slice(0, n);
  }

  /** Best match regardless of confidence (null only for an empty playbook). */
  nearest(text: string): PlaybookHit | null {
    return this.ranked(text, 1)[0] ?? null;
  }

  lookup(text: string): PlaybookHit | null {
    const hit = this.nearest(text);
    return hit !== null && hit.score >= CONFIDENT ? hit : null;
  }
}

/** Contextual Bypass Gate: zero-LLM bypass ONLY for fresh, non-objection FAQ >= CONFIDENT. */
export function canBypassToPlaybook(
  hit: PlaybookHit | null,
  opts: {
    turnKind: TurnKind | string;
    recentTopics?: ReadonlySet<string> | readonly string[] | undefined;
  },
): boolean {
  if (hit === null || hit.score < CONFIDENT) return false;
  if (hit.entry.kind !== "faq" || opts.turnKind === "objection") return false;
  const recent = opts.recentTopics;
  if (!recent) return true;
  if (Array.isArray(recent)) return !recent.includes(hit.entry.id);
  return !(recent as ReadonlySet<string>).has(hit.entry.id);
}

/** How much playbook text the model gets in `playbook.match` (T-032). */
export const MATCH_MAX_CHARS = 600;
/** How many near entries the model sees when none is a confident match (T-032). */
export const NEAR_ENTRIES = 3;

/** The entries the model may draw on: question, short answer and details each, best first,
 * capped at `max` characters so the prompt (and its first token) stays small. */
export function matchText(hits: PlaybookHit[], max = MATCH_MAX_CHARS): string {
  let out = "";
  for (const { entry } of hits) {
    const piece = [entry.question, entry.short_answer, entry.details]
      .map((s) => s.trim())
      .filter(Boolean)
      .join("\n");
    const sep = out ? "\n\n" : "";
    if (out.length + sep.length + piece.length <= max) {
      out += sep + piece;
      continue;
    }
    const room = max - out.length - sep.length;
    if (room > 40) out += sep + clip(piece, room);
    break;
  }
  return out;
}

function clip(text: string, max: number): string {
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${space > max / 2 ? cut.slice(0, space) : cut}…`;
}
