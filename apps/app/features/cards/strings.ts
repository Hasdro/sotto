/**
 * Copy for the live "Got it" card-release checkbox and its admin setting (D-165), English and
 * Arabic in step. Kept apart from lib/i18n.ts so this stream merges cleanly.
 */
import type { Locale } from "../../lib/i18n";
import { useI18n } from "../../lib/locale";

const en = {
  "gotIt.label": "Got it",
  "gotIt.moreHint": "Customer said more. Tick Got it for a new card.",
  "release.title": "Card release",
  "release.hint": "Choose when a live card can be replaced by the next one.",
  "release.gotIt": "Wait for Got it",
  "release.gotItHint":
    "The card stays until the agent ticks Got it. Everything the customer says in the meantime goes into the next card.",
  "release.timeout": "Auto-release timer",
  "release.timeoutHint":
    "The card releases automatically after the timer, or sooner when the agent ticks Got it.",
  "release.secondsLabel": "Release after (seconds)",
  "release.secondsHint": "Between 10 and 120 seconds (default 30).",
  "release.secondsError": "Enter a whole number from 10 to 120.",
  "release.save": "Save",
  "release.saved": "Saved",
  "release.error": "Could not save card release setting.",
} as const;

export type CardsTextKey = keyof typeof en;

const ar: Record<CardsTextKey, string> = {
  "gotIt.label": "فهمت",
  "gotIt.moreHint": "تحدّث العميل أكثر. ضع علامة «فهمت» لبطاقة جديدة.",
  "release.title": "تحديث البطاقة",
  "release.hint": "اختر متى يمكن استبدال البطاقة المباشرة بالبطاقة التالية.",
  "release.gotIt": "انتظار «فهمت»",
  "release.gotItHint":
    "تبقى البطاقة حتى يضغط الوكيل «فهمت». كل ما يقوله العميل في الأثناء يدخل في البطاقة التالية.",
  "release.timeout": "مؤقّت تلقائي",
  "release.timeoutHint": "تتحرر البطاقة تلقائيًا بعد المؤقّت، أو قبل ذلك عندما يضغط الوكيل «فهمت».",
  "release.secondsLabel": "التحرير بعد (ثوانٍ)",
  "release.secondsHint": "بين 10 و120 ثانية (الافتراضي 30).",
  "release.secondsError": "أدخل رقمًا صحيحًا بين 10 و120.",
  "release.save": "حفظ",
  "release.saved": "تم الحفظ",
  "release.error": "تعذّر حفظ إعداد تحديث البطاقة.",
};

export const CARDS_TEXT: Record<Locale, Record<CardsTextKey, string>> = { en, ar };

export function useCardsText(): (key: CardsTextKey, vars?: Record<string, string>) => string {
  const { locale } = useI18n();
  return (key, vars) =>
    Object.entries(vars ?? {}).reduce(
      (s, [k, v]) => s.split(`{${k}}`).join(v),
      CARDS_TEXT[locale][key] as string,
    );
}
