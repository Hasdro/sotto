/**
 * Two-stage fail-safe `agent_policy_watch` (D-139, Slice 5), ported from
 * sotto_worker/pipeline/policy_watch.py:
 * - Stage 1 (< 1 ms, local, zero API calls): scans final agent turns against rules compiled from
 *   `company_dna.never_promise_rules` and `pricing_terms_bounds`.
 * - Stage 2 (only on Stage 1 hit): verifies in context via `policy_watch` on `quality_judge`
 *   (`priority: "P1_SAFETY"`, 1200 ms timeout).
 * - FAIL-SAFE GUARANTEE: if Stage 2 fails, errors, times out, lacks credentials/route/prompt, or
 *   is shed by quota pressure, STILL emits an unverified `WARNING:` card.
 */
import type { CardMessage } from "@sotto/shared";
import { AR_STOPWORDS, normalizeArText, tokens } from "./playbook.ts";
import { renderPrompt, splitTurn, stripTurnMarker } from "./prompts.ts";
import type { ModelRouter, RouteResult } from "./router.ts";
import type { CardTimingRecord } from "./session.ts";
import { enforceWordLimit, WARNING } from "./turns.ts";
import {
  type Clock,
  type CompanyProfile,
  type EngineConfig,
  type PromptRecord,
  realClock,
} from "./types.ts";

export const POLICY_WATCH_TIMEOUT_MS = 1200;

export const UNVERIFIED_WARNING_LABELS: Record<string, string> = {
  en: "Unverified policy caution",
  ar: "تنبيه سياسة غير مؤكّد",
};

const VERIFIED_WARNING_LABELS: Record<string, string> = {
  en: "Policy caution",
  ar: "تنبيه سياسة",
};

const BULLET_PREFIX = /^[\s\-*•\d.)]+/;
const RULE_PHRASE_PREFIX =
  /^(?:never|do\s+not|don't|must\s+not|cannot|can't)\s+(?:promise|guarantee|offer|waive|commit(?:\s+to)?|give|quote|mention)\s+|^(?:no|without)\s+|^(?:لا\s+تعد\s+ب?|لا\s+تضمن\s+|ممنوع\s+)/i;
const MAX_PCT_RE = /(?:max(?:imum)?|up\s+to|below|under|<=?)\s*(\d+(?:\.\d+)?)\s*%/i;
const NO_DISCOUNT_RE = /\b(?:no|zero|never)\s+discounts?\b|بدون\s+خصم/i;
const PCT_IN_TEXT_RE = /(\d+(?:\.\d+)?)\s*(?:%|percent|بالمئة|بالمية)/gi;
const COMMITMENT_RE =
  /\b(?:guarantee|guaranteed|promise|promised|assure|assured|definitely|100%|will\s+waive|waive|discount|free|refund|sla|credits?|royalt(?:y|ies)|yield)\b|أضمن|اضمن|أوعد|اوعد|وعد|وعود|نعد|تعد|تعهد|مضمون|بالتأكيد|خصم|مجاني|استرداد|عائد|ضمان/i;

const META_STOPWORDS = new Set([
  "never",
  "promise",
  "guarantee",
  "guaranteed",
  "offer",
  "give",
  "say",
  "custom",
  "unauthorized",
  "approved",
  "approval",
  "manager",
  "sign",
  "signoff",
  "without",
  "max",
  "maximum",
  "limit",
  "only",
  "allowed",
  "rule",
  "تعد",
  "تضمن",
  "ممنوع",
  "يسمح",
  "موافقه",
]);

function normText(text: string): string {
  return normalizeArText(text).toLowerCase().split(/\s+/).filter(Boolean).join(" ");
}

export type PolicyRule = {
  rawRule: string;
  phrase: string | null;
  keywords: readonly string[];
  maxPercent: number | null;
  forbidDiscount: boolean;
};

function extractRuleLines(company: CompanyProfile): string[] {
  const fields = company.dna_fields;
  const parts = [
    (fields?.never_promise_rules ?? "").trim(),
    (fields?.pricing_terms_bounds ?? "").trim(),
  ].filter(Boolean);
  let combined = parts.join("\n");
  if (!combined && company.dna) {
    const matchedSections: string[] = [];
    for (const line of company.dna.split("\n")) {
      const low = line.toLowerCase();
      if (low.startsWith("never promise:") || low.startsWith("pricing, plans & bounds:")) {
        const idx = line.indexOf(":");
        matchedSections.push(line.slice(idx + 1).trim());
      }
    }
    combined = matchedSections.join("\n");
  }
  if (!combined) return [];
  const out: string[] = [];
  for (const rawLine of combined.split(/[\n;]+/)) {
    const cleaned = rawLine.replace(BULLET_PREFIX, "").trim().replace(/\.+$/, "");
    if (cleaned) out.push(cleaned);
  }
  return out;
}

/** Compile local Stage 1 compliance matchers from Company DNA bounds & never-promise text. */
export function compilePolicyRules(
  neverPromiseRules: string,
  pricingTermsBounds: string,
): PolicyRule[] {
  const lines = [neverPromiseRules, pricingTermsBounds]
    .flatMap((block) => (block || "").split(/[\n;]+/))
    .map((part) => part.replace(BULLET_PREFIX, "").trim().replace(/\.+$/, ""))
    .filter(Boolean);

  const rules: PolicyRule[] = [];
  for (const raw of lines) {
    const stripped = raw.replace(RULE_PHRASE_PREFIX, "").trim();
    const normPhrase = normText(stripped);
    const phrase = normPhrase.split(" ").filter(Boolean).length >= 2 ? normPhrase : null;
    const kwTokens: string[] = [];
    for (const tok of tokens(raw)) {
      if (tok.length >= 2 && !META_STOPWORDS.has(tok) && !/^\d+$/.test(tok)) {
        kwTokens.push(tok);
      }
    }
    // Preserve un-stemmed AR surface forms (e.g. وعود / الوعود) so prefix-trimmed forms match.
    for (const rawW of raw.match(/[\u0600-\u06ff]+/g) ?? []) {
      const normW = normalizeArText(rawW);
      if (
        normW.length >= 2 &&
        !AR_STOPWORDS.has(normW) &&
        !META_STOPWORDS.has(normW) &&
        !kwTokens.includes(normW)
      ) {
        kwTokens.push(normW);
      }
    }
    const pctMatch = MAX_PCT_RE.exec(raw.toLowerCase());
    const maxPercent = pctMatch?.[1] !== undefined ? Number(pctMatch[1]) : null;
    const forbidDiscount = NO_DISCOUNT_RE.test(raw);
    rules.push({
      rawRule: raw,
      phrase,
      keywords: [...new Set(kwTokens)],
      maxPercent,
      forbidDiscount,
    });
  }
  return rules;
}

/** Fast (< 1 ms) local scan of a final agent utterance against compiled rules. */
export function scanStage1(agentText: string, rules: readonly PolicyRule[]): PolicyRule | null {
  if (!rules.length || !agentText.trim()) return null;
  const norm = normText(agentText);
  const agentTokens = new Set<string>([
    ...tokens(agentText),
    ...(norm.match(/[\u0600-\u06ff]+/g) ?? []),
  ]);
  const hasCommit = COMMITMENT_RE.test(agentText);
  const percents = [...agentText.matchAll(PCT_IN_TEXT_RE)].map((m) => Number(m[1]));

  for (const rule of rules) {
    if (
      rule.maxPercent !== null &&
      percents.length > 0 &&
      percents.some((p) => p > (rule.maxPercent as number)) &&
      (hasCommit || rule.keywords.some((k) => agentTokens.has(k)))
    ) {
      return rule;
    }
    if (
      rule.forbidDiscount &&
      (agentTokens.has("discount") || norm.includes("خصم") || norm.includes("مجاني"))
    ) {
      return rule;
    }
    if (rule.phrase && norm.includes(rule.phrase)) {
      return rule;
    }
    if (rule.keywords.length > 0) {
      let overlap = 0;
      for (const kw of rule.keywords) {
        if (agentTokens.has(kw)) overlap += 1;
      }
      if ((hasCommit && overlap >= 1) || overlap >= 2) {
        return rule;
      }
    }
  }
  return null;
}

function failSafeCaution(rule: PolicyRule, language: "en" | "ar"): string {
  const prefix = language === "ar" ? "تحقق من السياسة:" : "Policy caution:";
  return enforceWordLimit(`${prefix} ${rule.rawRule}`, 18).text;
}

function parseStage2Verdict(raw: string): {
  status: "safe" | "warning" | "malformed";
  body: string;
} {
  const stripped = raw.trim();
  if (!stripped) return { status: "malformed", body: "" };
  const upper = stripped.toUpperCase();
  if (upper === "SAFE" || (upper.startsWith("SAFE") && !/^[A-Z0-9]$/.test(upper[4] ?? ""))) {
    return { status: "safe", body: "" };
  }
  if (upper.startsWith(WARNING)) {
    const body = enforceWordLimit(stripped.slice(WARNING.length).trim(), 18).text;
    if (body) return { status: "warning", body };
  }
  return { status: "malformed", body: "" };
}

export type AgentPolicyWatcherOpts = {
  callId: string;
  company: CompanyProfile;
  router: ModelRouter;
  prompt?: PromptRecord | undefined;
  engineConfig?: EngineConfig | undefined;
  clock?: Clock | undefined;
  timeoutMs?: number | undefined;
};

/** 2-stage fail-safe compliance watcher on the agent audio track (D-139). */
export class AgentPolicyWatcher {
  private readonly callId: string;
  private readonly company: CompanyProfile;
  private readonly router: ModelRouter;
  private readonly prompt: PromptRecord | undefined;
  private readonly engineConfig: EngineConfig | undefined;
  private readonly clock: Clock;
  private readonly timeoutMs: number;
  private readonly rules: readonly PolicyRule[];

  constructor(opts: AgentPolicyWatcherOpts) {
    this.callId = opts.callId;
    this.company = opts.company;
    this.router = opts.router;
    this.prompt = opts.prompt;
    this.engineConfig = opts.engineConfig ?? opts.company.engine_config;
    this.clock = opts.clock ?? realClock;
    this.timeoutMs = opts.timeoutMs ?? POLICY_WATCH_TIMEOUT_MS;
    const lines = extractRuleLines(opts.company);
    this.rules = compilePolicyRules(lines.join("\n"), "");
  }

  isEnabled(): boolean {
    if (!this.company.agent_context || !this.rules.length) return false;
    const verdicts = this.engineConfig?.verdicts;
    if (!verdicts) return true;
    const watchOn =
      !Object.hasOwn(verdicts, "agent_policy_watch") || verdicts.agent_policy_watch !== false;
    const warnOn = !Object.hasOwn(verdicts, "warning") || verdicts.warning !== false;
    return watchOn && warnOn;
  }

  async checkTurn(opts: {
    agentText: string;
    transcriptLast60s: string;
    t0: number;
    sttFinalMs: number;
    language: string;
    onCard: (card: CardMessage) => void;
    onTiming: (timing: CardTimingRecord) => void;
    newId: () => string;
    signal?: AbortSignal | undefined;
  }): Promise<void> {
    if (!this.isEnabled()) return;
    const matched = scanStage1(opts.agentText, this.rules);
    if (!matched) return;

    const lang: "en" | "ar" = opts.language === "ar" ? "ar" : "en";
    const result: RouteResult = {};
    const stage2 = await this.verifyStage2({
      agentText: opts.agentText,
      matched,
      transcriptLast60s: opts.transcriptLast60s,
      t0: opts.t0,
      result,
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    if (opts.signal?.aborted) return;
    if (stage2.status === "safe") return;

    let body: string;
    let label: string;
    let source: "ai" | "backup";
    if (stage2.status === "warning") {
      body = stage2.body;
      label = VERIFIED_WARNING_LABELS[lang] ?? "Policy caution";
      source = result.winner === "backup" ? "backup" : "ai";
    } else {
      body = failSafeCaution(matched, lang);
      label = UNVERIFIED_WARNING_LABELS[lang] ?? "Unverified policy caution";
      source = "ai";
    }

    const now = this.clock.now();
    const cardId = opts.newId();
    const firstTokenMs =
      result.firstTokenAt !== undefined
        ? Math.max(result.firstTokenAt - opts.t0, 0)
        : Math.max(now - opts.t0, 0);
    const firstDeltaMs = Math.max(now - opts.t0, 0);

    opts.onCard({
      v: 1,
      card_id: cardId,
      call_id: this.callId,
      turn_id: null,
      seq: 0,
      type: "warning",
      source,
      presentation: "warning",
      label,
      delta: body,
      done: true,
      timing: {
        turn_end_ms: 0,
        stt_final_ms: Math.round(opts.sttFinalMs),
        lookup_ms: 0,
        first_token_ms: Math.round(firstTokenMs),
      },
    });
    opts.onTiming({
      cardId,
      source,
      turnKind: "agent_policy_watch",
      firstDeltaMs: Math.round(firstDeltaMs),
      totalMs: Math.round(firstDeltaMs),
      provider: result.provider,
      model: result.model,
      fallbackReason: result.fallbackReason,
      ...(result.promptTokens !== undefined ? { promptTokens: result.promptTokens } : {}),
      ...(result.completionTokens !== undefined
        ? { completionTokens: result.completionTokens }
        : {}),
      ...(result.cachedTokens !== undefined ? { cachedTokens: result.cachedTokens } : {}),
      ...(result.cacheReadInputTokens !== undefined
        ? { cacheReadInputTokens: result.cacheReadInputTokens }
        : {}),
      ...(result.cacheCreationInputTokens !== undefined
        ? { cacheCreationInputTokens: result.cacheCreationInputTokens }
        : {}),
      ...(result.cacheHitRatio !== undefined ? { cacheHitRatio: result.cacheHitRatio } : {}),
    });
  }

  private async verifyStage2(opts: {
    agentText: string;
    matched: PolicyRule;
    transcriptLast60s: string;
    t0: number;
    result: RouteResult;
    signal?: AbortSignal | undefined;
  }): Promise<{ status: "safe" | "warning" | "malformed"; body: string }> {
    if (!this.prompt || !this.router.hasRoute("quality_judge")) {
      return { status: "malformed", body: "" };
    }
    const ctrl = new AbortController();
    const onOuterAbort = () => ctrl.abort();
    opts.signal?.addEventListener("abort", onOuterAbort, { once: true });
    const timerCtrl = new AbortController();
    let timedOut = false;
    const timer = this.clock.sleep(this.timeoutMs, timerCtrl.signal).then(() => {
      if (!timerCtrl.signal.aborted) {
        timedOut = true;
        ctrl.abort();
      }
    });

    try {
      const rendered = renderPrompt(this.prompt.body, {
        "company.dna": stripTurnMarker(this.company.dna || this.company.context || "(none)"),
        "policy.rule": stripTurnMarker(opts.matched.rawRule),
        "transcript.last_60s": stripTurnMarker(opts.transcriptLast60s || "(none)"),
        "turn.text": stripTurnMarker(opts.agentText),
      });
      const { system, user } = splitTurn(rendered);
      let raw = "";
      for await (const chunk of this.router.stream(
        "quality_judge",
        {
          system,
          messages: [{ role: "user", content: user }],
          max_tokens: 80,
          temperature: 0.0,
          cacheable_prefix: system,
          settings: {},
        },
        {
          t0: opts.t0,
          result: opts.result,
          priority: "P1_SAFETY",
          signal: ctrl.signal,
        },
      )) {
        raw += chunk;
      }
      if (timedOut || opts.signal?.aborted) return { status: "malformed", body: "" };
      return parseStage2Verdict(raw);
    } catch {
      return { status: "malformed", body: "" };
    } finally {
      timerCtrl.abort();
      await timer;
      opts.signal?.removeEventListener("abort", onOuterAbort);
    }
  }
}
