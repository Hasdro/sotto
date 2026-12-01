/**
 * Single shared card content formatter (Slice 6, D-141):
 * - Splits optional `\nWHY:` coaching insights case-insensitively.
 * - Strips stray leading `SAY:`, `TIP:`, `ANSWER:`, `WARNING:` prefixes.
 * - Formats `"tip"` presentations cleanly (`[Tip: ...]`) while preserving clean `copyText`
 *   without `\nWHY:` and without mutating Arabic/English product terms.
 */
import { type CardPresentation, type CardType, defaultCardPresentation } from "./card.ts";

export type FormattedCardContent = {
  main: string;
  displayText: string;
  copyText: string;
  why: string | null;
  isTip: boolean;
  isWarning: boolean;
  isHolding: boolean;
};

const WHY_RE = /(?:^|\r?\n)\s*WHY:\s*/i;
const LEADING_PREFIX_RE = /^\s*(SAY|TIP|ANSWER|WARNING)\s*[:：]\s*/i;

export function formatCardContent(
  text: string,
  opts?: { presentation?: CardPresentation | null; type?: CardType },
): FormattedCardContent {
  const match = WHY_RE.exec(text);
  const rawMain = match ? text.slice(0, match.index) : text;
  const rawWhy = match ? text.slice(match.index + match[0].length).trim() : "";
  const why = rawWhy.length > 0 ? rawWhy : null;

  let cleaned = rawMain.trim();
  let sawTipPrefix = false;
  let sawWarningPrefix = false;
  while (true) {
    const prefixMatch = LEADING_PREFIX_RE.exec(cleaned);
    if (!prefixMatch) break;
    const tag = (prefixMatch[1] ?? "").toUpperCase();
    if (tag === "TIP") sawTipPrefix = true;
    else if (tag === "WARNING") sawWarningPrefix = true;
    cleaned = cleaned.slice(prefixMatch[0].length).trim();
  }

  const resolvedPresentation =
    opts?.presentation ??
    (opts?.type === "holding" || opts?.type === "warning"
      ? defaultCardPresentation(opts.type)
      : sawTipPrefix
        ? "tip"
        : sawWarningPrefix
          ? "warning"
          : opts?.type
            ? defaultCardPresentation(opts.type)
            : "say");
  const isHolding = resolvedPresentation === "holding" || opts?.type === "holding";
  const isWarning = !isHolding && (resolvedPresentation === "warning" || opts?.type === "warning");
  const isTip = !isHolding && !isWarning && resolvedPresentation === "tip";

  const displayText = isTip && cleaned ? `[Tip: ${cleaned}]` : cleaned;
  return {
    main: cleaned,
    displayText,
    copyText: cleaned,
    why,
    isTip,
    isWarning,
    isHolding,
  };
}
