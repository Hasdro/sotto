/**
 * Selling verticals (D-158): the call-start picker, the in-call switch and the Verticals screen.
 * English and Arabic in step (pattern of features/call/strings.ts); kept in this feature's own
 * file so the parallel call-pace stream (D-159) can edit the call strings without conflicts.
 */
import type { Locale } from "../../lib/i18n";
import { useI18n } from "../../lib/locale";

const en = {
  "picker.prefix": "Selling",
  "picker.label": "Choose what you are selling on this call",
  "picker.none": "No vertical",
  "picker.noneBody": "Cards use only the playbook and company profile",
  "picker.switched": "Vertical changed; the next card uses {name}.",
  "admin.title": "Verticals",
  "admin.intro":
    "What your team sells. Agents pick one at the start of a call; its notes and steer go into the live cards. The playbook and company profile always win.",
  "admin.add": "Add vertical",
  "admin.empty": "No verticals yet. Add one for each product line your team sells.",
  "admin.name": "Name",
  "admin.description": "Short description",
  "admin.metadata": "Notes for the AI",
  "admin.metadataHelp": "Who buys, roles in the meeting, pains, objections, key terms.",
  "admin.key": "Label",
  "admin.value": "Value",
  "admin.addLine": "Add line",
  "admin.removeLine": "Remove line {n}",
  "admin.prompt": "How to steer the call",
  "admin.promptHelp":
    "Discovery questions to push, safe proof points, what never to promise. No prices or dates: those come from the playbook.",
  "admin.count": "{n} of {max}",
  "admin.save": "Save",
  "admin.cancel": "Cancel",
  "admin.edit": "Edit",
  "admin.archive": "Archive",
  "admin.restore": "Restore",
  "admin.archived": "Archived",
  "admin.showArchived": "Show archived ({n})",
  "admin.hideArchived": "Hide archived",
  "admin.saved": "Saved.",
  "admin.error": "Could not save. Check the fields and try again.",
  "admin.loadError": "Could not load verticals. Try again.",
  "admin.retry": "Try again",
  "admin.lines": "{n} notes",
} as const;

export type VerticalTextKey = keyof typeof en;

const ar: Record<VerticalTextKey, string> = {
  "picker.prefix": "نبيع",
  "picker.label": "اختر ما تبيعه في هذه المكالمة",
  "picker.none": "بلا قطاع",
  "picker.noneBody": "تعتمد البطاقات على الدليل وملف الشركة فقط",
  "picker.switched": "تغيّر القطاع؛ البطاقة التالية تعتمد {name}.",
  "admin.title": "القطاعات",
  "admin.intro":
    "ما يبيعه فريقك. يختار الوكيل قطاعاً في بداية المكالمة، فتدخل ملاحظاته وتوجيهه في البطاقات المباشرة. الدليل وملف الشركة لهما الأولوية دائماً.",
  "admin.add": "أضف قطاعاً",
  "admin.empty": "لا توجد قطاعات بعد. أضف واحداً لكل خط منتجات يبيعه فريقك.",
  "admin.name": "الاسم",
  "admin.description": "وصف قصير",
  "admin.metadata": "ملاحظات للذكاء الاصطناعي",
  "admin.metadataHelp": "من يشتري، والأدوار في الاجتماع، والمشكلات، والاعتراضات، والمصطلحات.",
  "admin.key": "العنوان",
  "admin.value": "القيمة",
  "admin.addLine": "أضف سطراً",
  "admin.removeLine": "احذف السطر {n}",
  "admin.prompt": "كيف توجّه المكالمة",
  "admin.promptHelp":
    "أسئلة الاستكشاف، والأدلة الآمنة، وما لا يجب الوعد به أبداً. بلا أسعار أو تواريخ: مصدرها الدليل.",
  "admin.count": "{n} من {max}",
  "admin.save": "احفظ",
  "admin.cancel": "إلغاء",
  "admin.edit": "تعديل",
  "admin.archive": "أرشفة",
  "admin.restore": "استعادة",
  "admin.archived": "مؤرشف",
  "admin.showArchived": "عرض المؤرشف ({n})",
  "admin.hideArchived": "إخفاء المؤرشف",
  "admin.saved": "تم الحفظ.",
  "admin.error": "تعذّر الحفظ. راجع الحقول وحاول مرة أخرى.",
  "admin.loadError": "تعذّر تحميل القطاعات. حاول مرة أخرى.",
  "admin.retry": "حاول مرة أخرى",
  "admin.lines": "{n} ملاحظات",
};

export const VERTICAL_TEXT: Record<Locale, Record<VerticalTextKey, string>> = { en, ar };

export function useVerticalText(): (key: VerticalTextKey, vars?: Record<string, string>) => string {
  const { locale } = useI18n();
  return (key, vars) =>
    Object.entries(vars ?? {}).reduce(
      (s, [k, v]) => s.split(`{${k}}`).join(v),
      VERTICAL_TEXT[locale][key] as string,
    );
}
