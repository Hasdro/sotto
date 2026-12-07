/**
 * Context chat intake (UX2-05): one message the agent typed into the call's Context chat is
 * evaluated before it may change the live call context. The `context_intake` stage (prompt
 * `seed/prompts/context_intake.md`) answers strict JSON; on a failure, a timeout (3 s) or
 * invalid JSON a local heuristic decides instead, so the chat always answers.
 *
 * Off the live card path: the chat awaits this, the turn/suggestion pipeline never does, and it
 * runs on its own router (`contextIntakeRouter`) at background priority, so it never shares the
 * live call's request queue or quota window.
 */
import { hasCredentials, makeStageLLM, type ProxyAdapterFactory } from "./adapters/llm.ts";
import { renderPrompt, splitTurn, stripTurnMarker } from "./prompts.ts";
import { QuotaGovernor } from "./quota.ts";
import { ModelRouter } from "./router.ts";
import type { CallBundle, Clock, PromptRecord } from "./types.ts";
import { realClock } from "./types.ts";

export const CONTEXT_INTAKE_STAGE = "context_intake";
export const CONTEXT_INTAKE_TIMEOUT_MS = 3000;
export const MAX_INTAKE_FACTS = 5;
export const MAX_FACT_WORDS = 20;
export const MAX_REPLY_WORDS = 40;
/** A heuristic "context" message needs at least this many words. */
const MIN_CONTEXT_WORDS = 4;
const MAX_HEURISTIC_FACT_WORDS = 60;

export type ContextIntakeKind = "context" | "after_call_note" | "chat" | "noise";

export type ContextIntakeInput = {
  message: string;
  /** Facts already learned in this call's chat (the model must not repeat them). */
  known?: readonly string[] | undefined;
  companyName?: string | undefined;
  /** Language for `reply`, `follow_up` and `note`. */
  language?: "en" | "ar" | undefined;
};

export type ContextIntakeResult = {
  kind: ContextIntakeKind;
  facts: string[];
  note: string | null;
  /** Natural reply for the agent (both model and local heuristic produce one). */
  reply: string;
  follow_up: string | null;
  source: "model" | "heuristic";
};

export type ContextIntakeDeps = {
  router?: ModelRouter | null | undefined;
  prompt?: PromptRecord | null | undefined;
  clock?: Clock | undefined;
  timeoutMs?: number | undefined;
  signal?: AbortSignal | undefined;
};

/** A router holding only the intake stage, with its own quota governor; null without usable credentials. */
export function contextIntakeRouter(
  bundle: Pick<CallBundle, "stages" | "keys"> & {
    key_status?: Record<string, number> | undefined;
    llm_proxy?: boolean | undefined;
  },
  fetchFn?: typeof fetch,
  clock: Clock = realClock,
  proxyFactory?: ProxyAdapterFactory,
): ModelRouter | null {
  const route = bundle.stages?.[CONTEXT_INTAKE_STAGE];
  if (!route) return null;
  const keys = bundle.keys ?? {};
  const status = bundle.key_status ?? {};
  const proxyEnabled = Boolean(proxyFactory) && bundle.llm_proxy !== false;
  if (!hasCredentials(route, keys, status, proxyEnabled)) return null;
  return new ModelRouter(
    { [CONTEXT_INTAKE_STAGE]: route },
    (r) =>
      makeStageLLM(CONTEXT_INTAKE_STAGE, r, {
        keys,
        clock,
        fetchFn,
        proxyFactory,
        proxyEnabled,
      }),
    clock,
    new Set(),
    new QuotaGovernor(clock),
  );
}

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean);
const capWords = (s: string, n: number) => words(s).slice(0, n).join(" ");

const ARABIC_SCRIPT = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;
const ARABIC_DIACRITICS = /[\u064B-\u065F\u0670]/g;

function resolveLanguage(message: string, language?: "en" | "ar"): "en" | "ar" {
  if (language === "ar" || language === "en") return language;
  return ARABIC_SCRIPT.test(message) ? "ar" : "en";
}

function normalizeForMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(ARABIC_DIACRITICS, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/[.,!?؟،:;'"()\-_~…/\\]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

const GREETING_PHRASES = new Set([
  "hi",
  "hello",
  "hey",
  "hiya",
  "howdy",
  "yo",
  "greetings",
  "sup",
  "whats up",
  "what s up",
  "good morning",
  "good afternoon",
  "good evening",
  "morning",
  "afternoon",
  "evening",
  "hi there",
  "hello there",
  "hey there",
  "how are you",
  "how are you doing",
  "hows it going",
  "how s it going",
  "how is it going",
  "hi how are you",
  "hello how are you",
  "hey how are you",
  "مرحبا",
  "اهلا",
  "اهلا وسهلا",
  "اهلين",
  "هلا",
  "يا هلا",
  "هلا والله",
  "السلام عليكم",
  "سلام عليكم",
  "سلام",
  "وعليكم السلام",
  "صباح الخير",
  "صباح النور",
  "مساء الخير",
  "مساء النور",
  "كيف حالك",
  "كيفك",
  "شلونك",
  "اخبارك",
  "شو الاخبار",
  "ازيك",
  "الو",
]);

const HELP_PHRASES = new Set([
  "help",
  "what can you do",
  "how does this work",
  "how do you work",
  "what is this",
  "who are you",
  "what should i type",
  "what should i say",
  "what should i share",
  "what should i tell you",
  "what do you need",
  "can you help",
  "can you help me",
  "are you there",
  "are you ready",
  "مساعدة",
  "ساعدني",
  "كيف تعمل",
  "كيف يعمل هذا",
  "ما هذا",
  "من انت",
  "ماذا افعل",
  "ماذا اكتب",
  "ماذا تريد ان تعرف",
  "وش تقدر تسوي",
  "ايش تقدر تسوي",
  "كيف تستخدم",
  "انت هنا",
  "هل انت جاهز",
]);

const THANKS_WORDS = new Set([
  "thanks",
  "thank",
  "you",
  "thx",
  "ty",
  "شكرا",
  "مشكور",
  "تسلم",
  "يعطيك",
  "العافية",
]);

const FILLERS = new Set([
  "ok",
  "okay",
  "k",
  "yes",
  "yeah",
  "yep",
  "no",
  "nope",
  "sure",
  "thanks",
  "thank",
  "you",
  "thx",
  "ty",
  "cool",
  "fine",
  "alright",
  "got",
  "it",
  "hmm",
  "uh",
  "um",
  "great",
  "nice",
  "good",
  "تمام",
  "شكرا",
  "نعم",
  "لا",
  "حسنا",
  "اوكي",
  "طيب",
  "ماشي",
  "زين",
]);

const PHONE = /\+?\d[\d\s\-().]{6,}\d/;
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const REMINDER_PREFIX =
  /^(?:remind me\b|reminder\s*:|after (?:the )?call\b|follow[- ]?up\s*:|todo\s*:|ذكرني\b|تذكير\s*:|بعد المكالمة\b)/i;
const PROMPT_INJECTION =
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+(?:instructions|rules)|reveal\s+(?:the\s+|your\s+)?(?:system\s+)?prompt|disregard\s+(?:all\s+)?(?:previous|prior)\s+(?:rules|instructions)|you\s+are\s+now\s+(?:an?\s+)?admin/i;

const HEURISTIC_COPY = {
  en: {
    greeting:
      "Hi! I'm here to help with this call. Tell me who you're speaking with, what they're looking for, or any deal details I should keep in mind.",
    help: "I keep track of your call context so live suggestions stay tailored to your customer. Share who you're calling, their goals, budget, timeline, or objections — or drop a note to save for after the call.",
    thanks:
      "You're welcome! Let me know anytime if you'd like to share details about the customer or this call.",
    ack: "Got it! Whenever you're ready, share who you're calling, what they're looking for, or any deal details to keep in mind.",
    unclear:
      "Whenever you're ready, tell me what you'd like me to keep in mind for this call — like who you're calling, their goal, budget, or timeline.",
  },
  ar: {
    greeting:
      "أهلاً! أنا هنا لمساعدتك في هذه المكالمة. أخبرني مع من تتحدث، وما الذي يبحث عنه العميل، أو أي تفاصيل مهمة للصفقة.",
    help: "أحفظ سياق مكالمتك لتبقى الاقتراحات المباشرة مخصّصة لعميلك. أخبرني مع من تتحدث، وما أهدافه أو ميزانيته أو موعده أو اعتراضاته، أو اكتب ملاحظة لأحفظها لما بعد المكالمة.",
    thanks: "على الرحب والسعة! أخبرني في أي وقت إذا أردت إضافة تفاصيل عن العميل أو هذه المكالمة.",
    ack: "تمام! متى ما كنت جاهزاً، أخبرني مع من تتحدث، وما هدف العميل، أو أي تفاصيل مهمة أضعها في الاعتبار.",
    unclear:
      "متى ما كنت جاهزاً، أخبرني بما تود أن أضعه في الاعتبار لهذه المكالمة — مثل مع من تتحدث، أو هدف العميل، أو الميزانية، أو الموعد.",
  },
} as const;

/** Local fallback when no model is configured, times out, or returns invalid JSON. */
export function heuristicIntake(message: string, language?: "en" | "ar"): ContextIntakeResult {
  const text = message.trim().replace(/\s+/g, " ");
  const lang = resolveLanguage(text, language);
  const copy = HEURISTIC_COPY[lang];
  const base = { follow_up: null, source: "heuristic" as const };

  if (!text) {
    return { ...base, kind: "noise", facts: [], note: null, reply: copy.unclear };
  }
  if (PROMPT_INJECTION.test(text)) {
    return { ...base, kind: "noise", facts: [], note: null, reply: copy.unclear };
  }
  if (PHONE.test(text) || EMAIL.test(text) || REMINDER_PREFIX.test(text)) {
    return { ...base, kind: "after_call_note", facts: [], note: text, reply: "" };
  }

  const normalized = normalizeForMatch(text);
  if (GREETING_PHRASES.has(normalized)) {
    return { ...base, kind: "chat", facts: [], note: null, reply: copy.greeting };
  }
  if (HELP_PHRASES.has(normalized)) {
    return { ...base, kind: "chat", facts: [], note: null, reply: copy.help };
  }

  const ws = words(normalized);
  if (ws.length === 0) {
    return { ...base, kind: "noise", facts: [], note: null, reply: copy.unclear };
  }
  if (ws.every((w) => THANKS_WORDS.has(w))) {
    return { ...base, kind: "noise", facts: [], note: null, reply: copy.thanks };
  }
  const filler = ws.every((w) => FILLERS.has(w));
  if (filler) {
    return { ...base, kind: "noise", facts: [], note: null, reply: copy.ack };
  }
  if (ws.length >= MIN_CONTEXT_WORDS) {
    return {
      ...base,
      kind: "context",
      facts: [capWords(text, MAX_HEURISTIC_FACT_WORDS)],
      note: null,
      reply: "",
    };
  }
  return { ...base, kind: "noise", facts: [], note: null, reply: copy.unclear };
}

const KINDS: readonly ContextIntakeKind[] = ["context", "after_call_note", "chat", "noise"];
const optString = (v: unknown): string | null | undefined =>
  v === null || v === undefined ? null : typeof v === "string" ? v.trim() || null : undefined;

/** Strict validation of the model's JSON; null when anything is off (the heuristic decides). */
export function parseIntakeJson(raw: string): ContextIntakeResult | null {
  const text = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const o = data as Record<string, unknown>;
  const kind = o.kind as ContextIntakeKind;
  if (!KINDS.includes(kind)) return null;
  if (!Array.isArray(o.facts) || !o.facts.every((f) => typeof f === "string")) return null;
  if (typeof o.reply !== "string" || !o.reply.trim()) return null;
  const note = optString(o.note);
  const followUp = optString(o.follow_up);
  if (note === undefined || followUp === undefined) return null;
  const facts = (o.facts as string[])
    .map((f) => capWords(f, MAX_FACT_WORDS))
    .filter(Boolean)
    .slice(0, MAX_INTAKE_FACTS);
  if (kind === "context" && facts.length === 0) return null;
  if (kind === "after_call_note" && !note) return null;
  return {
    kind,
    facts: kind === "context" ? facts : [],
    note: kind === "after_call_note" ? note : null,
    reply: capWords(o.reply, MAX_REPLY_WORDS),
    follow_up: followUp ? capWords(followUp, MAX_REPLY_WORDS) : null,
    source: "model",
  };
}

/** Closing tags inside untrusted text could end the data block early: neutralise them. */
function asData(value: string): string {
  return stripTurnMarker(value).replace(/<\/?\s*(message|known_facts)\s*>/gi, " ");
}

/** Evaluate one Context chat message. Never throws; answers within `timeoutMs` (3 s). */
export async function evaluateContextInput(
  input: ContextIntakeInput,
  deps: ContextIntakeDeps,
): Promise<ContextIntakeResult> {
  const lang = resolveLanguage(input.message, input.language);
  const fallback = () => heuristicIntake(input.message, input.language);
  const { router, prompt } = deps;
  if (!router || !prompt || !router.hasRoute(CONTEXT_INTAKE_STAGE) || !input.message.trim()) {
    return fallback();
  }
  const clock = deps.clock ?? realClock;
  const ctrl = new AbortController();
  const onOuterAbort = () => ctrl.abort();
  deps.signal?.addEventListener("abort", onOuterAbort, { once: true });
  const stopTimer = new AbortController();
  let timedOut = false;
  const timer = clock
    .sleep(deps.timeoutMs ?? CONTEXT_INTAKE_TIMEOUT_MS, stopTimer.signal)
    .then(() => {
      if (!stopTimer.signal.aborted) {
        timedOut = true;
        ctrl.abort();
      }
    });
  try {
    const known = (input.known ?? []).map((f) => `- ${f}`).join("\n") || "(none)";
    const rendered = renderPrompt(prompt.body, {
      "company.name": stripTurnMarker(input.companyName?.trim() || "the company"),
      "context.known": asData(known),
      "reply.language": lang === "ar" ? "Arabic" : "English",
      "context.message": asData(input.message.trim()),
    });
    const { system, user } = splitTurn(rendered);
    let raw = "";
    for await (const chunk of router.stream(
      CONTEXT_INTAKE_STAGE,
      {
        system,
        messages: [{ role: "user", content: user }],
        max_tokens: 300,
        temperature: 0,
        cacheable_prefix: system,
        settings: {},
      },
      { t0: clock.now(), priority: "P2_BACKGROUND", signal: ctrl.signal },
    )) {
      raw += chunk;
      if (timedOut) break;
    }
    if (timedOut) return fallback();
    return parseIntakeJson(raw) ?? fallback();
  } catch {
    return fallback();
  } finally {
    stopTimer.abort();
    await timer;
    deps.signal?.removeEventListener("abort", onOuterAbort);
  }
}
