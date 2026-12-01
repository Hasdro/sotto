import type { Locale } from "../../lib/i18n";

type Localized = Record<Locale, string>;

export const INTEL_UI = {
  title: { en: "Company Intelligence", ar: "ذكاء الشركة" },
  subtitle: {
    en: "Aggregated customer objections, recurring questions, missed opportunities, and playbook gaps across recent calls.",
    ar: "ملخص موحّد لاعتراضات العملاء والأسئلة المتكررة والفرص الضائعة وفجوات الدليل عبر المكالمات الأخيرة.",
  },
  noRankingNote: {
    en: "Team-wide call patterns only — no individual rep scores or rankings.",
    ar: "أنماط جماعية للمكالمات فقط — بدون ترتيب أو تقييم فردي للموظفين.",
  },
  earlyToggleLabel: {
    en: "Early / low-frequency signals (< 3 calls)",
    ar: "إشارات مبكرة / منخفضة التكرار (< 3 مكالمات)",
  },
  earlyToggleDesc: {
    en: "Keep single-call anecdotes separate from confirmed multi-call trends.",
    ar: "افصل الحالات الفردية المبكرة عن الاتجاهات المؤكدة عبر عدة مكالمات.",
  },
  objectionsTitle: { en: "Most Common Objections", ar: "أكثر الاعتراضات شيوعاً" },
  missedTitle: { en: "Missed Opportunities", ar: "الفرص الضائعة" },
  questionsTitle: { en: "Recurring Customer Questions", ar: "أسئلة العملاء المتكررة" },
  gapsTitle: { en: "Playbook Gaps", ar: "فجوات الدليل" },
  earlySectionTitle: {
    en: "Early signals (< 3 calls)",
    ar: "إشارات مبكرة (< 3 مكالمات)",
  },
  earlySectionSubtitle: {
    en: "Needs more calls or human confirmation before changing playbook defaults.",
    ar: "تحتاج إلى مكالمات إضافية أو تأكيد بشري قبل تعديل الدليل الأساسي.",
  },
  verifiedBadge: { en: "High confidence", ar: "ثقة عالية" },
  inferenceBadge: { en: "Early AI inference", ar: "استنتاج مبدئي بالذكاء" },
  coveredBadge: { en: "Covered in Playbook", ar: "مغطّى في الدليل" },
  uncoveredBadge: { en: "Uncovered", ar: "غير مغطّى" },
  addButton: { en: "Add to Playbook", ar: "إضافة إلى الدليل" },
  dismissButton: { en: "Dismiss", ar: "تجاهل" },
  loading: {
    en: "Loading company intelligence…",
    ar: "جارٍ تحميل ذكاء الشركة…",
  },
  emptyTitle: { en: "No call intelligence yet", ar: "لا توجد بيانات ذكاء بعد" },
  emptyBody: {
    en: "Finished calls over 30 seconds automatically contribute scrubbed objections, questions, and gap signals.",
    ar: "تساهم المكالمات المنتهية التي تتجاوز 30 ثانية تلقائياً بإشارات منقّاة للاعتراضات والأسئلة والفجوات.",
  },
  sectionEmpty: {
    en: "No confirmed trends in this window yet.",
    ar: "لا توجد اتجاهات مؤكدة في هذه الفترة بعد.",
  },
  errorTitle: {
    en: "Could not load company intelligence",
    ar: "تعذّر تحميل ذكاء الشركة",
  },
  errorBody: {
    en: "Check your connection and retry in a moment.",
    ar: "تحقق من الاتصال وأعد المحاولة.",
  },
  signInTitle: {
    en: "Sign in to view Company Intelligence",
    ar: "سجّل الدخول لعرض ذكاء الشركة",
  },
  signInBody: {
    en: "Connect your organization workspace to see aggregated objection themes and playbook gaps.",
    ar: "اربط حساب شركتك لعرض أنماط الاعتراضات وفجوات الدليل.",
  },
  sheetTitle: { en: "Add to Playbook", ar: "إضافة إلى الدليل" },
  questionLabel: { en: "Customer question / objection", ar: "سؤال أو اعتراض العميل" },
  answerLabel: { en: "Recommended answer", ar: "الإجابة المعتمدة" },
  answerPlaceholder: {
    en: "Write the verified response agents should give on live calls…",
    ar: "اكتب الرد المعتمد الذي يجب على الموظف قوله في المكالمة…",
  },
  detailsLabel: { en: "Optional coaching context", ar: "سياق تدريبي إضافي (اختياري)" },
  submitAdd: { en: "Save to Playbook", ar: "حفظ في الدليل" },
  savingAdd: { en: "Saving…", ar: "جارٍ الحفظ…" },
  cancel: { en: "Cancel", ar: "إلغاء" },
  answerRequired: {
    en: "Enter an approved answer before saving to the Playbook.",
    ar: "أدخل إجابة معتمدة قبل الحفظ في الدليل.",
  },
  answerTooLong: {
    en: "Keep the recommended answer to 40 words or fewer so agents can say it live.",
    ar: "اجعل الإجابة المعتمدة 40 كلمة أو أقل ليتمكن الموظف من قولها مباشرة.",
  },
  actionError: {
    en: "Could not update cluster. Please try again.",
    ar: "تعذّر تحديث البند. حاول مجدداً.",
  },
} as const satisfies Record<string, Localized>;

export function formatCallsCount(n: number, locale: Locale): string {
  if (locale === "ar") {
    if (n === 1) return "مكالمة واحدة";
    if (n === 2) return "مكالمتان";
    if (n >= 3 && n <= 10) return `${n} مكالمات`;
    return `${n} مكالمة`;
  }
  return n === 1 ? "1 call" : `${n} calls`;
}

const PATTERN_TAGS: Record<string, Localized> = {
  unasked_timeline: { en: "Unasked Timeline", ar: "تجاهل الجدول الزمني" },
  missed_buying_signal: { en: "Missed Buying Signal", ar: "تفويت إشارة شراء" },
  no_next_step_locked: { en: "No Next Step Locked", ar: "عدم تأكيد الخطوة التالية" },
  no_next_step: { en: "No Next Step Locked", ar: "عدم تأكيد الخطوة التالية" },
  unasked_budget: { en: "Unasked Budget", ar: "عدم سؤال الميزانية" },
  unasked_authority: { en: "Unasked Decision Maker", ar: "عدم تحديد صاحب القرار" },
  unaddressed_objection: { en: "Unaddressed Objection", ar: "اعتراض لم يُعالج" },
};

export function formatPatternTag(topicKey: string, canonicalTitle: string, locale: Locale): string {
  const known = PATTERN_TAGS[topicKey.toLowerCase()];
  if (known) return known[locale];
  if (canonicalTitle.trim()) return canonicalTitle;
  return topicKey
    .split(/[_-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}
