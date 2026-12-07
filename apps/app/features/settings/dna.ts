import { buildRuntime, type CallBundle, type CompanyDna, renderPrompt } from "@sotto/engine";
import { CloudError, cloudApi } from "../../lib/cloud";
import type { Locale } from "../../lib/i18n";
import { makeProxyFactory } from "../../lib/llmProxy";

export type CompanyDnaFields = CompanyDna;

export type CompanyDnaResponse = CompanyDnaFields & {
  dna_fields: CompanyDnaFields;
  dna: string;
  ai_knowledge: boolean;
  ai_knowledge_state?: "on" | "off_by_platform" | "off_by_org" | string;
};

export type DnaEditableKey = Exclude<keyof CompanyDnaFields, "legacy_migrated_context">;

export const DNA_FIELD_MAX = 8000;
export const DNA_GOAL_MAX = 500;

export const EMPTY_DNA_FIELDS: CompanyDnaFields = {
  product_offer: "",
  target_buyer_icp: "",
  differentiators_proof: "",
  pricing_terms_bounds: "",
  never_promise_rules: "",
  default_call_goal: "",
  legacy_migrated_context: "",
};

type LocalizedText = Record<Locale, string>;

export type DnaFieldMeta = {
  key: DnaEditableKey;
  maxChars: number;
  multiline: boolean;
  label: LocalizedText;
  placeholder: LocalizedText;
  hint?: LocalizedText;
};

export const DNA_FIELD_META: readonly DnaFieldMeta[] = [
  {
    key: "product_offer",
    maxChars: DNA_FIELD_MAX,
    multiline: true,
    label: { en: "What we sell", ar: "ماذا نبيع" },
    placeholder: {
      en: "Core product, service, and who runs it.",
      ar: "المنتج أو الخدمة الأساسية وكيفية عملها.",
    },
  },
  {
    key: "target_buyer_icp",
    maxChars: DNA_FIELD_MAX,
    multiline: true,
    label: {
      en: "Ideal customer & problems solved",
      ar: "العميل المثالي والمشكلات التي نحلها",
    },
    placeholder: {
      en: "Company size, buyer roles, and urgent pain points.",
      ar: "حجم الشركة، أصحاب القرار، وأبرز التحديات التي نعالجها.",
    },
  },
  {
    key: "differentiators_proof",
    maxChars: DNA_FIELD_MAX,
    multiline: true,
    label: {
      en: "Differentiators & verified proof",
      ar: "عوامل التميّز والإثباتات الموثّقة",
    },
    placeholder: {
      en: "Verified metrics, certifications, or real customer outcomes.",
      ar: "أرقام معتمدة أو شهادات أمان أو نتائج فعلية للعملاء.",
    },
    hint: {
      en: "Only state verified facts—AI will never invent proof not listed here.",
      ar: "اذكر حقائق موثّقة فقط — لن يختلق المساعد أي إثباتات غير مذكورة هنا.",
    },
  },
  {
    key: "pricing_terms_bounds",
    maxChars: DNA_FIELD_MAX,
    multiline: true,
    label: {
      en: "Pricing, plans & negotiation bounds",
      ar: "الأسعار والخطط وحدود التفاوض",
    },
    placeholder: {
      en: "List prices, minimums, trial terms, and approved discount limits.",
      ar: "الأسعار المعتمدة، الحد الأدنى، شروط التجربة، وسقف الخصومات المسموحة.",
    },
  },
  {
    key: "never_promise_rules",
    maxChars: DNA_FIELD_MAX,
    multiline: true,
    label: {
      en: "Hard 'Never promise' boundaries",
      ar: "حدود صارمة: لا تعد أبداً بـ",
    },
    placeholder: {
      en: "Strict no-go commitments (e.g. custom SLAs, unbuilt features, refunds).",
      ar: "التزامات ممنوعة تماماً (مثل المزايا غير المبنية أو الاسترجاع غير المعتمد).",
    },
  },
  {
    key: "default_call_goal",
    maxChars: DNA_GOAL_MAX,
    multiline: false,
    label: { en: "Default call goal", ar: "الهدف الافتراضي للمكالمة" },
    placeholder: {
      en: "Book a 15-minute technical walkthrough.",
      ar: "حجز جلسة عرض عملي لمدة 15 دقيقة.",
    },
  },
];

export const DNA_UI = {
  heading: { en: "Company Sales DNA", ar: "هوية المبيعات للشركة" },
  subtitle: {
    en: "Structured facts, bounds, and promises every live call automatically starts with.",
    ar: "الحقائق والحدود والقواعد الثابتة التي تنطلق بها كل مكالمة مباشرة تلقائياً.",
  },
  autofillButton: {
    en: "Auto-fill from website / pasted pitch",
    ar: "تعبئة تلقائية من الموقع أو نص العرض",
  },
  saveButton: { en: "Save Sales DNA", ar: "حفظ هوية المبيعات" },
  savingButton: { en: "Saving…", ar: "جارٍ الحفظ…" },
  saved: { en: "Company Sales DNA saved.", ar: "تم حفظ هوية المبيعات." },
  signInRequired: {
    en: "Sign in to load and edit your organization's Company Sales DNA.",
    ar: "سجّل الدخول لعرض وتعديل هوية المبيعات الخاصة بشركتك.",
  },
  loadError: {
    en: "Could not load Company Sales DNA. Check connection and try again.",
    ar: "تعذّر تحميل هوية المبيعات. تحقق من الاتصال وحاول مجدداً.",
  },
  saveError: {
    en: "Could not save changes. Please verify field lengths and try again.",
    ar: "تعذّر حفظ التعديلات. تحقق من طول الحقول وحاول مجدداً.",
  },
  tooLongError: {
    en: "One or more fields exceed the allowed character limit.",
    ar: "أحد الحقول يتجاوز الحد الأقصى المسموح للأحرف.",
  },
  legacyBadge: { en: "Legacy notes migrated", ar: "ملاحظات سابقة منقولة" },
  legacyTitle: {
    en: "Review migrated context and move useful facts into structured fields above.",
    ar: "راجع النص المنقول وانقل النقاط المفيدة إلى الحقول المنظمة أعلاه.",
  },
  legacyClear: { en: "Clear legacy notes", ar: "مسح الملاحظات القديمة" },
  sheetTitle: {
    en: "Auto-fill Company Sales DNA",
    ar: "تعبئة هوية المبيعات تلقائياً",
  },
  sourceWebsite: { en: "Website URL", ar: "رابط الموقع" },
  sourcePitch: { en: "Paste pitch", ar: "لصق النص" },
  sourceSwitchLabel: { en: "Source type", ar: "نوع المصدر" },
  urlLabel: { en: "Company website URL", ar: "رابط موقع الشركة" },
  urlPlaceholder: { en: "https://company.example", ar: "https://company.example" },
  pitchLabel: { en: "Pitch, brochure, or FAQ text", ar: "نص تعريفي أو عرض مبيعات" },
  pitchPlaceholder: {
    en: "Paste your product summary, pricing sheet, and strict policy rules…",
    ar: "الصق وصف المنتج، قائمة الأسعار، والضوابط الصارمة…",
  },
  draftButton: { en: "Draft preview", ar: "معاينة المسودة" },
  draftingButton: { en: "Drafting…", ar: "جارٍ الإعداد…" },
  previewNotice: {
    en: "Preview only — inspect carefully before applying. Nothing is saved until you confirm.",
    ar: "معاينة فقط — راجع الحقول بدقة قبل الاعتماد، ولن يُحفظ شيء حتى تؤكد الحفظ.",
  },
  applyButton: { en: "Apply to fields", ar: "تطبيق على الحقول" },
  closeButton: { en: "Close", ar: "إغلاق" },
  sourceRequiredError: {
    en: "Enter a website URL or paste source text first.",
    ar: "أدخل رابط الموقع أو الصق نصاً للمتابعة.",
  },
  fetchError: {
    en: "Could not fetch website content. Paste your pitch text directly instead.",
    ar: "تعذّر جلب محتوى الموقع. يمكنك لصق النص مباشرة كبديل.",
  },
  bootstrapOffError: {
    en: "Website scanning is disabled by your workspace admin. Switch to Paste pitch instead.",
    ar: "مسح المواقع معطّل حالياً. استخدم خيار لصق النص بدلاً من ذلك.",
  },
  consentRequiredError: {
    en: "Website scanning requires admin bootstrap consent first, or switch to Paste pitch.",
    ar: "يتطلب مسح المواقع موافقة المشرف أولاً، أو استخدم خيار لصق النص.",
  },
  adminOnlyError: {
    en: "Only workspace admins can edit Company Sales DNA.",
    ar: "يستطيع مشرفو الشركة فقط تعديل هوية المبيعات.",
  },
  aiDisabledBanner: {
    en: "Company Sales DNA editing is disabled for this workspace.",
    ar: "تحرير هوية المبيعات معطّل لهذه الشركة.",
  },
} as const satisfies Record<string, LocalizedText>;

export function localizeDnaError(err: unknown, fallback: string, locale: Locale): string {
  if (!(err instanceof CloudError)) return fallback;
  const code = (err.code ?? "").toLowerCase();
  if (code.includes("consent")) return DNA_UI.consentRequiredError[locale];
  if (code.includes("feature_off") || code.includes("off_by")) {
    return DNA_UI.bootstrapOffError[locale];
  }
  if (code === "forbidden" || err.status === 403) return DNA_UI.adminOnlyError[locale];
  if (locale === "ar") return fallback;
  return err.message || fallback;
}

export function normalizeDnaFields(raw?: Partial<CompanyDnaFields> | null): CompanyDnaFields {
  return {
    product_offer: String(raw?.product_offer ?? ""),
    target_buyer_icp: String(raw?.target_buyer_icp ?? ""),
    differentiators_proof: String(raw?.differentiators_proof ?? ""),
    pricing_terms_bounds: String(raw?.pricing_terms_bounds ?? ""),
    never_promise_rules: String(raw?.never_promise_rules ?? ""),
    default_call_goal: String(raw?.default_call_goal ?? ""),
    legacy_migrated_context: String(raw?.legacy_migrated_context ?? ""),
  };
}

export async function fetchCompanyDna(): Promise<CompanyDnaResponse> {
  const res = await cloudApi<CompanyDnaResponse>("/api/v1/company/dna");
  const fields = normalizeDnaFields(res.dna_fields ?? res);
  return { ...res, ...fields, dna_fields: fields };
}

export async function saveCompanyDna(fields: CompanyDnaFields): Promise<CompanyDnaResponse> {
  const body = normalizeDnaFields(fields);
  const res = await cloudApi<CompanyDnaResponse>("/api/v1/company/dna", {
    method: "PUT",
    body,
  });
  const saved = normalizeDnaFields(res.dna_fields ?? res);
  return { ...res, ...saved, dna_fields: saved };
}

export function extractCompanyDnaDraft(
  raw: string,
): Partial<Record<DnaEditableKey, string>> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const cleaned = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
    const out: Partial<Record<DnaEditableKey, string>> = {};
    for (const { key } of DNA_FIELD_META) {
      const val = parsed[key];
      if (typeof val === "string" && val.trim()) {
        out[key] = val.trim();
      }
    }
    return Object.keys(out).length > 0 ? out : null;
  } catch {
    return null;
  }
}

export function fallbackDraftCompanyDna(
  sourceText: string,
): Partial<Record<DnaEditableKey, string>> {
  const sentences = sourceText
    .split(/[\n.!؟]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const offer: string[] = [];
  const icp: string[] = [];
  const pricing: string[] = [];
  const neverPromise: string[] = [];
  const goal: string[] = [];

  for (const s of sentences) {
    const lower = s.toLowerCase();
    if (/never promise|do not promise|must not|prohibited|لا تعد|ممنوع/.test(lower)) {
      neverPromise.push(s);
    } else if (/\$|€|£|sar|aed|price|pricing|plan|discount|seat|mo\b|السعر|باقة|خصم/.test(lower)) {
      pricing.push(s);
    } else if (/book|schedule|demo|walkthrough|audit|call goal|حجز|عرض/.test(lower)) {
      goal.push(s);
    } else if (/for\s+\w+|teams|directors|managers|enterprise|smb|للشركات|مدراء/.test(lower)) {
      icp.push(s);
    } else {
      offer.push(s);
    }
  }

  return {
    product_offer: offer.slice(0, 3).join(". ").slice(0, DNA_FIELD_MAX),
    target_buyer_icp: icp.slice(0, 2).join(". ").slice(0, DNA_FIELD_MAX),
    differentiators_proof: "",
    pricing_terms_bounds: pricing.slice(0, 2).join(". ").slice(0, DNA_FIELD_MAX),
    never_promise_rules: neverPromise.slice(0, 2).join(". ").slice(0, DNA_FIELD_MAX),
    default_call_goal: (goal[0] ?? "").slice(0, DNA_GOAL_MAX),
  };
}

export async function draftCompanyDna(opts: {
  bundle: CallBundle | null;
  source: "website" | "paste";
  text: string;
}): Promise<Partial<Record<DnaEditableKey, string>>> {
  const cleanText = opts.text.trim().slice(0, 12_000);
  if (!cleanText) return {};

  const promptEntry = opts.bundle?.prompts?.company_dna_draft as
    | { body?: string; text?: string }
    | undefined;
  const template = promptEntry?.body ?? promptEntry?.text;
  if (opts.bundle && template) {
    try {
      const runtime = await buildRuntime(opts.bundle, undefined, undefined, makeProxyFactory());
      const rendered = renderPrompt(template, {
        "company.name": opts.bundle.company.name,
        "bootstrap.source": opts.source,
        "bootstrap.material": cleanText,
      });
      let acc = "";
      for await (const chunk of runtime.router.stream(
        "summary",
        {
          system: "",
          messages: [{ role: "user", content: rendered }],
          max_tokens: 700,
          temperature: 0.1,
          settings: {},
        },
        { t0: Date.now() },
      )) {
        acc += chunk;
      }
      const parsed = extractCompanyDnaDraft(acc);
      if (parsed) return parsed;
    } catch {
      // Fall back to deterministic extraction when model runtime is unavailable.
    }
  }

  return fallbackDraftCompanyDna(cleanText);
}

export function dnaFieldsHaveOverflow(fields: CompanyDnaFields): boolean {
  return DNA_FIELD_META.some((m) => fields[m.key].length > m.maxChars);
}
