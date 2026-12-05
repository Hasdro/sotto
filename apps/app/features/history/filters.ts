/**
 * History filters and paging (UX2-06). Pure functions over the calls already loaded; the screen
 * keeps the filters and the page in the URL query so Back and navigation keep them.
 */
import type { CallSource } from "../../lib/callSource";
import type { PastCall } from "./mock";

export const PAGE_SIZE = 10;

export const DATE_FILTERS = ["all", "today", "7d", "30d"] as const;
export const SOURCE_FILTERS = ["all", "computer", "mic", "browser", "phone", "practice"] as const;
export const RESULT_FILTERS = ["all", "cards", "none"] as const;
export const SCORE_FILTERS = ["all", "80", "50", "low", "none"] as const;

export type DateFilter = (typeof DATE_FILTERS)[number];
export type SourceFilter = (typeof SOURCE_FILTERS)[number];
export type ResultFilter = (typeof RESULT_FILTERS)[number];
export type ScoreFilter = (typeof SCORE_FILTERS)[number];

export type HistoryFilters = {
  date: DateFilter;
  source: SourceFilter;
  result: ResultFilter;
  score: ScoreFilter;
};

export const DEFAULT_FILTERS: HistoryFilters = {
  date: "all",
  source: "all",
  result: "all",
  score: "all",
};

export const FILTER_KEYS = ["date", "source", "result", "score"] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];

const ALLOWED: { [K in FilterKey]: readonly HistoryFilters[K][] } = {
  date: DATE_FILTERS,
  source: SOURCE_FILTERS,
  result: RESULT_FILTERS,
  score: SCORE_FILTERS,
};

type Param = string | string[] | undefined;
const one = (p: Param): string | undefined => (Array.isArray(p) ? p[0] : p);

/** Filters from the URL query; an unknown value falls back to "all". */
export function parseFilters(params: Readonly<Record<string, Param>>): HistoryFilters {
  const pick = <K extends FilterKey>(key: K): HistoryFilters[K] => {
    const v = one(params[key]);
    return (ALLOWED[key] as readonly string[]).includes(v ?? "")
      ? (v as HistoryFilters[K])
      : DEFAULT_FILTERS[key];
  };
  return {
    date: pick("date"),
    source: pick("source"),
    result: pick("result"),
    score: pick("score"),
  };
}

/** The page from the URL query, 1 when missing or not a positive whole number. */
export function parsePage(param: Param): number {
  const n = Number(one(param));
  return Number.isInteger(n) && n >= 1 ? n : 1;
}

/**
 * The filter group of a call source. Meeting and chat apps are heard through the computer's
 * sound, so they count as "Computer sound"; Google Meet runs in a browser ("Web call"); desk
 * phones and softphones are "Phone app".
 */
export function sourceGroup(source: CallSource | undefined): Exclude<SourceFilter, "all"> {
  switch (source) {
    case "mic":
      return "mic";
    case "practice":
      return "practice";
    case "browser":
    case "meet":
      return "browser";
    case "3cx":
    case "yeastar":
    case "softphone":
    case "facetime":
    case "whatsapp":
      return "phone";
    default:
      return "computer";
  }
}

const DAY = 24 * 60 * 60 * 1000;

function inDate(startedAt: string, date: DateFilter, now: number): boolean {
  if (date === "all") return true;
  const at = Date.parse(startedAt);
  if (date === "today") {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    return at >= start.getTime();
  }
  return at >= now - (date === "7d" ? 7 : 30) * DAY;
}

function inScore(success: number | undefined, score: ScoreFilter): boolean {
  switch (score) {
    case "all":
      return true;
    case "none":
      return success === undefined;
    case "80":
      return success !== undefined && success >= 80;
    case "50":
      return success !== undefined && success >= 50 && success < 80;
    case "low":
      return success !== undefined && success < 50;
  }
}

/** The calls that match every filter, in their original order. */
export function applyFilters(
  calls: readonly PastCall[],
  filters: HistoryFilters,
  now: number = Date.now(),
): PastCall[] {
  return calls.filter((c) => {
    if (!inDate(c.startedAt, filters.date, now)) return false;
    if (filters.source !== "all") {
      const group = c.outcome === "practice" ? "practice" : sourceGroup(c.source);
      if (group !== filters.source) return false;
    }
    if (filters.result !== "all") {
      const cards = c.cardCount ?? c.cards.length;
      if (cards > 0 !== (filters.result === "cards")) return false;
    }
    return inScore(c.success, filters.score);
  });
}

export type Page<T> = {
  items: T[];
  /** 1-based, clamped to the last page. */
  page: number;
  pageCount: number;
  /** 1-based position of the first and last item shown; 0 when empty. */
  from: number;
  to: number;
  total: number;
};

/** One page of PAGE_SIZE calls; a page past the end shows the last page. */
export function paginate<T>(calls: readonly T[], page: number): Page<T> {
  const total = calls.length;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const p = Math.min(Math.max(1, Math.floor(page) || 1), pageCount);
  const start = (p - 1) * PAGE_SIZE;
  const items = calls.slice(start, start + PAGE_SIZE);
  return {
    items,
    page: p,
    pageCount,
    from: items.length ? start + 1 : 0,
    to: start + items.length,
    total,
  };
}
