/**
 * Copy for the in-call pace bar and the Regenerate button (D-159, M-006), English and Arabic in
 * step. Kept apart from strings.ts so this stream merges cleanly with the others touching it.
 */
import type { Locale } from "../../lib/i18n";
import { useI18n } from "../../lib/locale";

const en = {
  "pace.label": "Pace",
  "pace.group": "Customer's pace",
  "pace.hint": "Slower waits longer before a card and keeps each card up longer.",
  "pace.step1": "Fast talker",
  "pace.step2": "Quick",
  "pace.step3": "Normal",
  "pace.step4": "Pauses",
  "pace.step5": "Lots of pauses",
  "pace.set": "Set pace to {name}",
  "regen.button": "Another card",
  "regen.running": "Finding another…",
  "regen.none": "No different card for this moment",
  "regen.hint": "Asks for a different suggestion for the same customer sentence.",
} as const;

export type PaceTextKey = keyof typeof en;

const ar: Record<PaceTextKey, string> = {
  "pace.label": "الإيقاع",
  "pace.group": "إيقاع العميل",
  "pace.hint": "الأبطأ ينتظر أطول قبل البطاقة ويُبقي كل بطاقة ظاهرة مدة أطول.",
  "pace.step1": "يتكلم بسرعة",
  "pace.step2": "سريع",
  "pace.step3": "عادي",
  "pace.step4": "يتوقف",
  "pace.step5": "يتوقف كثيرًا",
  "pace.set": "اضبط الإيقاع على {name}",
  "regen.button": "بطاقة أخرى",
  "regen.running": "جارٍ البحث عن بديل…",
  "regen.none": "لا توجد بطاقة مختلفة لهذه اللحظة",
  "regen.hint": "يطلب اقتراحًا مختلفًا لجملة العميل نفسها.",
};

export const PACE_TEXT: Record<Locale, Record<PaceTextKey, string>> = { en, ar };

export const PACE_STEPS = [1, 2, 3, 4, 5] as const;
export const DEFAULT_PACE_STEP = 3;

export function paceStepKey(step: number): PaceTextKey {
  const clamped = Math.min(5, Math.max(1, Math.round(step))) as 1 | 2 | 3 | 4 | 5;
  return `pace.step${clamped}`;
}

export function usePaceText(): (key: PaceTextKey, vars?: Record<string, string>) => string {
  const { locale } = useI18n();
  return (key, vars) =>
    Object.entries(vars ?? {}).reduce(
      (s, [k, v]) => s.split(`{${k}}`).join(v),
      PACE_TEXT[locale][key] as string,
    );
}
