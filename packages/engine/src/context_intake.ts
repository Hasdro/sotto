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

export type ContextIntakeKind = "context" | "after_call_note" | "noise";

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
  /** The model's one-line reply ("" from the heuristic: the app writes its own copy). */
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
  "cool",
  "fine",
  "alright",
  "got",
  "it",
  "hmm",
  "hi",
  "hello",
  "great",
  "nice",
  "good",
  "تمام",
  "شكرا",
  "شكراً",
  "نعم",
  "لا",
  "حسنا",
  "حسناً",
  "اوكي",
  "أوكي",
  "طيب",
  "مرحبا",
]);
const PHONE = /\+?\d[\d\s\-().]{6,}\d/;
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;

/** The local fallback: phone/email → after-call note; ≥ 4 words, not all filler → context. */
export function heuristicIntake(message: string): ContextIntakeResult {
  const text = message.trim().replace(/\s+/g, " ");
  const base = { reply: "", follow_up: null, source: "heuristic" as const };
  if (PHONE.test(text) || EMAIL.test(text)) {
    return { ...base, kind: "after_call_note", facts: [], note: text };
  }
  const ws = words(text.toLowerCase().replace(/[.,!?؟،:;'"()]/g, " "));
  const filler = ws.every((w) => FILLERS.has(w));
  if (ws.length >= MIN_CONTEXT_WORDS && !filler) {
    return {
      ...base,
      kind: "context",
      facts: [capWords(text, MAX_HEURISTIC_FACT_WORDS)],
      note: null,
    };
  }
  return { ...base, kind: "noise", facts: [], note: null };
}

const KINDS: readonly ContextIntakeKind[] = ["context", "after_call_note", "noise"];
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
  const fallback = () => heuristicIntake(input.message);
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
      "reply.language": input.language === "ar" ? "Arabic" : "English",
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
