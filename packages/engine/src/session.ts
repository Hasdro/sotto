/**
 * One call's live path on the client (D-022), ported from sotto_worker/pipeline/session.py:
 * customer final turn → trigger → playbook → (AI via router, backup race) → streamed card,
 * the holding line at t0 + 1400 ms, a late answer replacing it until t0 + 5 s, and exactly one
 * escalation per (call, question).
 */
import type { CardMessage, CardPresentation } from "@sotto/shared";
import { CallStateUpdater } from "./call_state.ts";
import { type ContextEnvelope, formatCompanyDna, isContextSourceEnabled } from "./context.ts";
import { EchoGate } from "./echo_gate.ts";
import {
  CONFIDENT,
  canBypassToPlaybook,
  matchText,
  NEAR_ENTRIES,
  type PlaybookHit,
  type PlaybookIndex,
} from "./playbook.ts";
import { AgentPolicyWatcher } from "./policy_watch.ts";
import { renderPrompt, resolveCompanyAddendum, splitTurn, stripTurnMarker } from "./prompts.ts";
import type { ModelRouter, RouteResult } from "./router.ts";
import { languageFor, StickyLanguageDetector } from "./spoken.ts";
import {
  classify,
  isHalfFinishedSentence,
  isPureFiller,
  type Presentation,
  presentationForKind,
  questionHash,
  splitWhy,
  type TurnKind,
  VerdictParser,
} from "./turns.ts";
import {
  type CardReleaseMode,
  type Clock,
  type CompanyProfile,
  DEFAULT_CARD_RELEASE,
  DEFAULT_CARD_RELEASE_SECONDS,
  type EngineConfig,
  type LLMRequest,
  MAX_CARD_RELEASE_SECONDS,
  MIN_CARD_RELEASE_SECONDS,
  newId,
  type PromptRecord,
  type TranscriptEvent,
} from "./types.ts";
import { formatVertical, type VerticalContext } from "./vertical.ts";

export { languageFor };

export const HOLDING_AT_MS = 1400;

/** Which card each kind of customer turn gets; colours in packages/ui tokens (owner, 21 Oct). */
const CARD_FOR: Record<TurnKind, CardType> = {
  question: "answer",
  objection: "objection",
  signal: "signal",
  statement: "question",
};

/** Questions and objections must never go unanswered: holding line, then the manager (R2). */
function needsAnswer(kind: TurnKind): boolean {
  return kind === "question" || kind === "objection";
}
export const LATE_ANSWER_UNTIL_MS = 5000;
export const ANSWER_HARD_LIMIT_MS = 8000;
const CONTEXT_WINDOW_MS = 60_000;
const RECENT_CARDS_WINDOW = 3;
/** D-159: AI cards a Regenerate can still target. */
const REGENERATE_MEMORY = 20;
export const SUGGEST_VERDICT_KEYS = ["skip", "say", "tip", "warning", "no_safe_answer"] as const;
/** A customer statement this close before a question is read with it ("My wife worries about the
 * noise. What would you tell her?"): the AI prompt and the manager escalation see the whole ask,
 * while the playbook matches the current sentence alone (RED-01, D-148). */
const LEAD_IN_GAP_MS = 4000;
const LEAD_IN_MAX_CHARS = 300;
/** D-165: half-finished fragments older than this are dropped rather than stitched to a new topic. */
const FRAGMENT_MAX_GAP_MS = 15_000;
const LANGUAGE_NAME: Record<string, string> = { en: "English", ar: "Arabic" };

const KIND_PRIORITY: Record<TurnKind, number> = {
  objection: 4,
  signal: 3,
  question: 2,
  statement: 1,
};

function higherKind(a: TurnKind | null, b: TurnKind | null): TurnKind | null {
  if (a === null) return b;
  if (b === null) return a;
  return KIND_PRIORITY[a] >= KIND_PRIORITY[b] ? a : b;
}

/** D-166: built-in natural holding lines used only if the bundle carries no variants or single line. */
const DEFAULT_HOLDING_LINES: Record<string, readonly string[]> = {
  en: ["I'm not sure. Let me check and tell you."],
  ar: ["ما أنا متأكد. خلّني أتأكد وأرجع لك."],
};

/** D-165: hold status of the current live suggestion card. */
export type CardHoldState = {
  cardId: string;
  held: boolean;
  customerSaidMore: boolean;
};

type CardType = CardMessage["type"];
type CardSource = CardMessage["source"];

export type Escalation = {
  callId: string;
  question: string;
  language: string;
  transcriptExcerpt: string;
  at: number;
};

export type CardTimingRecord = {
  cardId: string;
  source: CardSource;
  turnKind: TurnKind | "agent_policy_watch";
  firstDeltaMs: number;
  totalMs: number;
  provider?: string | undefined;
  model?: string | undefined;
  fallbackReason?: string | undefined;
  promptTokens?: number | undefined;
  completionTokens?: number | undefined;
  cachedTokens?: number | undefined;
  cacheReadInputTokens?: number | undefined;
  cacheCreationInputTokens?: number | undefined;
  cacheHitRatio?: number | undefined;
  // D-159 (call pace): the card's turn, pace step and chosen wait, dwell, and regenerate marks.
  turnId?: string | undefined;
  /** A Regenerate card: logged, kept out of the R1 p95. */
  regenerated?: boolean | undefined;
  paceStep?: number | undefined;
  /** The extra end-of-turn wait the agent chose; the R1 clock starts after it. */
  paceWaitMs?: number | undefined;
  /** D-165: how long customer turns waited behind a held card before release; R1 starts at release. */
  holdWaitMs?: number | undefined;
  /** How long the card waited behind the shown one before it reached the screen. */
  dwellMs?: number | undefined;
  /** Replaced by a newer waiting card before it was ever shown. */
  superseded?: boolean | undefined;
};

/** D-159: what `CallSession.regenerate` did. */
export type RegenerateOutcome = "done" | "skip" | "busy" | "unknown";

type RecentCard = {
  presentation: CardPresentation;
  text: string;
  topicId?: string | undefined;
};

type Turn = {
  turnId: string;
  event: TranscriptEvent;
  /** The current sentence with any short preceding customer statement for the prompt & manager. */
  promptText: string;
  kind: TurnKind;
  t0: number;
  sttFinalMs: number;
  language: string;
  lookupMs: number;
  /** The nearest playbook entries (score > 0), best first; the model sees them (T-032). */
  nearest: PlaybookHit[];
  /** D-165: milliseconds waited behind a held card (0 when triggered immediately). */
  holdWaitMs: number;
  /** Optional pace notes propagated from spoken/queued turns. */
  paceStep?: number | undefined;
  paceWaitMs?: number | undefined;
};

type QueuedTurn = {
  event: TranscriptEvent;
  text: string;
  kind: TurnKind | null;
  t0: number;
  paceStep?: number | undefined;
  paceWaitMs?: number | undefined;
};

type HeldCard = {
  cardId: string;
  turnId: string;
  shownAt: number;
  customerSaidMore: boolean;
  timeoutCtrl: AbortController | null;
};

type PendingFragment = {
  text: string;
  lastEndMs: number;
  paceStep?: number | undefined;
  paceWaitMs?: number | undefined;
};

export type TranscriptPace = {
  paceStep?: number | undefined;
  paceWaitMs?: number | undefined;
};

export type SessionDeps = {
  callId: string;
  company: CompanyProfile;
  router: ModelRouter;
  prompt: PromptRecord;
  playbook: PlaybookIndex;
  clock: Clock;
  onCard: (card: CardMessage) => void;
  onEscalation: (e: Escalation) => void;
  onTiming: (t: CardTimingRecord) => void;
  /** Deprecated: kept for caller compatibility; routed through `{{call.context_brief}}` only. */
  crmBrief?: (() => string) | undefined;
  /** Deprecated: silent prompt appends are retired (Slice 4). */
  briefPrompt?: PromptRecord | undefined;
  /** R11: the org's learned instructions, fixed for the whole call (from the bundle). */
  learned?: readonly string[] | undefined;
  /** R11 / A4: merged company + personal style memory rules (replaces legacy learned when set). */
  styleMemory?: readonly string[] | undefined;
  /** C3 / D-094: resolved effective card tone preset ("casual"|"direct"|"warm"|"formal"). */
  agentTone?: string | undefined;
  /** C3 / D-094: optional company free-text style guidance ("how we talk"). */
  howWeTalk?: string | undefined;
  /** C3 / D-094: merged banned opener phrases for this call. */
  bannedPhrases?: readonly string[] | undefined;
  /** Agent 3: optional rendered game plan text for this call (string or live getter). */
  gamePlan?: string | (() => string | null | undefined) | null | undefined;
  /** C5: optional live call state reader (overrides internal CallStateUpdater when non-empty). */
  callState?: (() => string) | undefined;
  /** C5 / Slice 4: background `call_state` prompt record from the bundle. */
  callStatePrompt?: PromptRecord | undefined;
  /** D-139 / Slice 5: `policy_watch` Stage-2 prompt record from the bundle. */
  policyWatchPrompt?: PromptRecord | undefined;
  /** C5 / Slice 4: toggle background CallStateUpdater (defaults to true). */
  callStateEnabled?: boolean | undefined;
  /** C5 / Slice 4: notified whenever background CallStateUpdater finishes an update. */
  onCallState?: ((state: string) => unknown) | undefined;
  /** Slice 3: pluggable context envelope or direct call_context brief. */
  contextEnvelope?: ContextEnvelope | undefined;
  contextBrief?: string | (() => string | null | undefined) | undefined;
  /** D-140: resolved engine_config & addenda (falls back to `company.engine_config`). */
  engineConfig?: EngineConfig | undefined;
  companyAddendum?: Record<string, string> | undefined;
  /** Deprecated: silent prompt appends are retired (Slice 4). */
  learnedPrompt?: PromptRecord | undefined;
  /** D-096: override holding line deadline (e.g. 1500 ms for opted-in slow local model). */
  holdingAtMs?: number | undefined;
  /** D-096: extend window during which a slow local model answer replaces the holding line. */
  lateAnswerUntilMs?: number | undefined;
  /** D-096: card notice badge shown when local model wins (e.g. "local model – slower"). */
  localBadge?: string | undefined;
  /** D-158: the selling vertical picked for this call; a getter so a switch counts next turn. */
  vertical?: VerticalContext | (() => VerticalContext | null | undefined) | null | undefined;
  /** D-165: notified whenever a suggestion card enters, updates, or leaves hold state. */
  onHoldState?: ((state: CardHoldState) => void) | undefined;
  /** D-165: current minimum card dwell from the pace bar (used by timeout release mode). */
  minDwellMs?: (() => number) | undefined;
};

type PendingTurnHandle = {
  turnId: string;
  /** The turn itself, so a release can still escalate its question (R2 step 4, D-165). */
  turn: Turn;
  ctrl: AbortController;
  writer: CardWriter | null;
  holdingSent: boolean;
  aborted: boolean;
};

class CardWriter {
  readonly cardId = newId();
  private seq = 0;
  private firstDelta: number | null = null;
  private chunks: string[] = [];
  closed = false;

  private readonly s: CallSession;
  private readonly type: CardType;
  private readonly source: CardSource;
  private readonly label: string | null;
  private readonly turn: Turn;
  private readonly result: RouteResult | null;
  private readonly presentation: Presentation;
  private readonly topicId: string | undefined;
  /** D-159: a Regenerate card (kept out of the R1 p95). */
  regenerated = false;

  constructor(
    s: CallSession,
    type: CardType,
    source: CardSource,
    label: string | null,
    turn: Turn,
    result: RouteResult | null = null,
    presentation?: Presentation,
    topicId?: string,
  ) {
    this.s = s;
    this.type = type;
    this.source = source;
    this.label = label;
    this.turn = turn;
    this.result = result;
    this.presentation =
      presentation ?? (type === "holding" ? "holding" : type === "warning" ? "warning" : "say");
    this.topicId = topicId;
  }

  /** D-159: the finished card's text (main line only), for Regenerate's "already shown". */
  private finalText = "";
  get shownText(): string {
    return splitWhy(this.finalText).main.trim().split(/\s+/).filter(Boolean).join(" ");
  }

  delta(text: string, done = false): void {
    const now = this.s.clock.now();
    let timing: CardMessage["timing"] = null;
    if (this.seq === 0) {
      this.firstDelta = Math.max(now - this.turn.t0, 0);
      const firstToken =
        this.result?.firstTokenAt !== undefined
          ? Math.max(this.result.firstTokenAt - this.turn.t0, 0)
          : Math.max(now - this.turn.t0, 0);
      timing = {
        turn_end_ms: 0,
        stt_final_ms: Math.round(this.turn.sttFinalMs),
        lookup_ms: Math.round(this.turn.lookupMs),
        first_token_ms: Math.round(firstToken),
      };
    }
    if (text) this.chunks.push(text);
    const card: CardMessage = {
      v: 1,
      card_id: this.cardId,
      call_id: this.s.callId,
      turn_id: this.turn.turnId,
      seq: this.seq,
      type: this.type,
      source: this.source,
      presentation: this.seq === 0 ? this.presentation : null,
      label: this.seq === 0 ? this.label : null,
      delta: text,
      done,
      timing,
    };
    const isFirst = this.seq === 0;
    this.seq += 1;
    this.closed = done;
    this.s.deps.onCard(card);
    if (isFirst) this.s.onCardShown(this.cardId, this.turn.turnId, this.regenerated);
    if (done) {
      this.finalText = this.chunks.join("").trim();
      const fullText = this.chunks.join("").trim();
      const { main } = splitWhy(fullText);
      const singleLine = main.trim().split(/\s+/).filter(Boolean).join(" ");
      if (this.type !== "holding" && singleLine) {
        this.s.recordRecentCard(this.presentation, singleLine, this.topicId);
      }
      this.s.deps.onTiming({
        cardId: this.cardId,
        source: this.source,
        turnKind: this.turn.kind,
        firstDeltaMs: Math.round(this.firstDelta ?? 0),
        totalMs: Math.round(Math.max(now - this.turn.t0, 0)),
        turnId: this.turn.turnId,
        holdWaitMs: this.turn.holdWaitMs,
        ...(this.turn.paceStep !== undefined ? { paceStep: this.turn.paceStep } : {}),
        ...(this.turn.paceWaitMs !== undefined ? { paceWaitMs: this.turn.paceWaitMs } : {}),
        ...(this.regenerated ? { regenerated: true } : {}),
        provider: this.result?.provider,
        model: this.result?.model,
        fallbackReason: this.result?.fallbackReason,
        ...(this.result?.promptTokens !== undefined
          ? { promptTokens: this.result.promptTokens }
          : {}),
        ...(this.result?.completionTokens !== undefined
          ? { completionTokens: this.result.completionTokens }
          : {}),
        ...(this.result?.cachedTokens !== undefined
          ? { cachedTokens: this.result.cachedTokens }
          : {}),
        ...(this.result?.cacheReadInputTokens !== undefined
          ? { cacheReadInputTokens: this.result.cacheReadInputTokens }
          : {}),
        ...(this.result?.cacheCreationInputTokens !== undefined
          ? { cacheCreationInputTokens: this.result.cacheCreationInputTokens }
          : {}),
        ...(this.result?.cacheHitRatio !== undefined
          ? { cacheHitRatio: this.result.cacheHitRatio }
          : {}),
      });
    }
  }
}

export class CallSession {
  readonly callId: string;
  readonly clock: Clock;
  readonly echoGate = new EchoGate();
  private readonly languageDetector = new StickyLanguageDetector();
  private readonly events: TranscriptEvent[] = [];
  private readonly escalated = new Set<string>();
  private readonly running = new Set<Promise<void>>();
  private readonly aborts = new Set<AbortController>();
  private readonly recentCards: RecentCard[] = [];
  private readonly callStateUpdater: CallStateUpdater;
  private readonly policyWatch: AgentPolicyWatcher;
  private readonly baseCallStateEnabled: boolean;
  private readonly releaseMode: CardReleaseMode;
  private readonly releaseTimeoutMs: number;
  private activePending: PendingTurnHandle | null = null;
  private heldCard: HeldCard | null = null;
  private queuedTurns: QueuedTurn[] = [];
  private pendingFragment: PendingFragment | null = null;
  private holdingIndex = 0;
  holdingAt = HOLDING_AT_MS;
  lateAnswerUntilMs = LATE_ANSWER_UNTIL_MS;
  answerHardLimitMs = ANSWER_HARD_LIMIT_MS;
  verdictCuts = 0;
  verdictStrips = 0;

  readonly deps: SessionDeps;

  constructor(deps: SessionDeps) {
    this.deps = deps;
    this.callId = deps.callId;
    this.clock = deps.clock;
    this.baseCallStateEnabled = deps.callStateEnabled ?? true;
    this.releaseMode = deps.company.card_release === "timeout" ? "timeout" : DEFAULT_CARD_RELEASE;
    const rawSec = deps.company.card_release_seconds;
    const parsedSec =
      typeof rawSec === "number" && Number.isFinite(rawSec)
        ? Math.round(rawSec)
        : DEFAULT_CARD_RELEASE_SECONDS;
    const clampedSec = Math.min(
      MAX_CARD_RELEASE_SECONDS,
      Math.max(MIN_CARD_RELEASE_SECONDS, parsedSec),
    );
    this.releaseTimeoutMs = clampedSec * 1000;
    const timing = this.engineConfig()?.timing;
    if (deps.holdingAtMs !== undefined) this.holdingAt = deps.holdingAtMs;
    else if (timing?.holding_at_ms !== undefined) this.holdingAt = timing.holding_at_ms;
    if (deps.lateAnswerUntilMs !== undefined) {
      this.lateAnswerUntilMs = deps.lateAnswerUntilMs;
    } else if (timing?.late_answer_until_ms !== undefined) {
      this.lateAnswerUntilMs = timing.late_answer_until_ms;
    }
    this.answerHardLimitMs = Math.max(ANSWER_HARD_LIMIT_MS, this.lateAnswerUntilMs + 3000);
    this.callStateUpdater = new CallStateUpdater({
      callId: deps.callId,
      router: deps.router,
      prompt: deps.callStatePrompt,
      clock: deps.clock,
      onUpdate: deps.onCallState,
    });
    this.policyWatch = new AgentPolicyWatcher({
      callId: deps.callId,
      company: deps.company,
      router: deps.router,
      prompt: deps.policyWatchPrompt,
      engineConfig: this.engineConfig(),
      clock: deps.clock,
    });
  }

  private engineConfig(): EngineConfig | undefined {
    return this.deps.engineConfig ?? this.deps.company.engine_config;
  }

  private isSourceEnabled(kind: string): boolean {
    return isContextSourceEnabled(kind, this.engineConfig());
  }

  private isCallStateEnabled(): boolean {
    return this.baseCallStateEnabled && this.isSourceEnabled("call_state");
  }

  get callState(): string {
    const manual = this.deps.callState?.().trim();
    return manual || this.callStateUpdater.current;
  }

  onAgentVoice(segment: { startMs: number; endMs: number; text?: string | undefined }): void {
    this.echoGate.agentVoice(segment.startMs, segment.endMs, segment.text ?? "");
  }

  /** UX2-15: an agent line that is the customer's words heard again through the speakers. */
  isAgentEcho(segment: { startMs: number; endMs: number; text: string }): boolean {
    return this.echoGate.isAgentEcho(segment);
  }

  languageFor(customerText: string): string {
    return this.languageDetector.detect(customerText, this.deps.company.card_language);
  }

  recordRecentCard(presentation: CardPresentation, text: string, topicId?: string): void {
    this.recentCards.push({ presentation, text, topicId });
    if (this.recentCards.length > RECENT_CARDS_WINDOW) {
      this.recentCards.splice(0, this.recentCards.length - RECENT_CARDS_WINDOW);
    }
  }

  private recentCardsText(): string {
    if (!this.recentCards.length) return "(none yet)";
    return this.recentCards.map((c) => `- [${c.presentation}] ${c.text}`).join("\n");
  }

  private allowedVerdicts(): string[] {
    const verdicts = this.engineConfig()?.verdicts;
    if (!verdicts) return [...SUGGEST_VERDICT_KEYS];
    const active = SUGGEST_VERDICT_KEYS.filter(
      (k) => !Object.hasOwn(verdicts, k) || verdicts[k] !== false,
    );
    return active.length ? [...active] : ["skip"];
  }

  warm(): Promise<void> {
    return this.deps.router.warm("suggest");
  }

  /** D-165: id of the card currently held on screen, or null when free. */
  get heldCardId(): string | null {
    return this.heldCard?.cardId ?? null;
  }

  /** D-165: called by CardWriter when a customer-speech suggestion card opens (`seq === 0`). */
  onCardShown(cardId: string, turnId: string, isRegenerated = false): void {
    if (this.heldCard !== null && (this.heldCard.turnId === turnId || isRegenerated)) {
      this.heldCard.cardId = cardId;
      this.heldCard.turnId = turnId;
      this.deps.onHoldState?.({
        cardId,
        held: true,
        customerSaidMore: this.heldCard.customerSaidMore,
      });
      return;
    }
    if (this.heldCard?.timeoutCtrl) {
      this.heldCard.timeoutCtrl.abort();
      this.aborts.delete(this.heldCard.timeoutCtrl);
    }
    const held: HeldCard = {
      cardId,
      turnId,
      shownAt: this.clock.now(),
      customerSaidMore: false,
      timeoutCtrl: null,
    };
    this.heldCard = held;
    this.deps.onHoldState?.({ cardId, held: true, customerSaidMore: false });
    if (this.releaseMode === "timeout") {
      const waitMs = Math.max(this.releaseTimeoutMs, this.deps.minDwellMs?.() ?? 0);
      this.scheduleReleaseTimeout(held, waitMs);
    }
  }

  private scheduleReleaseTimeout(held: HeldCard, delayMs: number): void {
    if (held.timeoutCtrl) {
      held.timeoutCtrl.abort();
      this.aborts.delete(held.timeoutCtrl);
    }
    const ctrl = new AbortController();
    held.timeoutCtrl = ctrl;
    this.aborts.add(ctrl);
    void this.clock.sleep(Math.max(0, delayMs), ctrl.signal).then(() => {
      this.aborts.delete(ctrl);
      if (ctrl.signal.aborted || this.heldCard !== held || held.timeoutCtrl !== ctrl) return;
      held.timeoutCtrl = null;
      const extra = (this.deps.minDwellMs?.() ?? 0) - (this.clock.now() - held.shownAt);
      if (extra > 0) {
        this.scheduleReleaseTimeout(held, extra);
        return;
      }
      this.releaseHeld();
    });
  }

  /** D-165: agent ticked "Got it" on the held card; returns true when a held card was released. */
  gotIt(cardId?: string): boolean {
    return this.releaseHeld(cardId);
  }

  private releaseHeld(expectedCardId?: string): boolean {
    const held = this.heldCard;
    if (held === null) return false;
    if (expectedCardId !== undefined && expectedCardId !== held.cardId) return false;
    if (held.timeoutCtrl) {
      held.timeoutCtrl.abort();
      this.aborts.delete(held.timeoutCtrl);
      held.timeoutCtrl = null;
    }
    const releaseTime = this.clock.now();
    const prevCardId = held.cardId;
    const prevTurnId = held.turnId;
    this.heldCard = null;
    this.regenerateCtrl?.abort();
    const pending = this.activePending;
    if (pending && pending.turnId === prevTurnId && pending.writer === null && !pending.aborted) {
      // The agent moved on from the holding line: a late answer would replace the next card, so
      // it is dropped, and the question still goes to the manager (R2 step 4), exactly once.
      pending.aborted = true;
      pending.ctrl.abort();
      if (pending.holdingSent) this.escalate(pending.turn);
    }
    this.deps.onHoldState?.({ cardId: prevCardId, held: false, customerSaidMore: false });
    const queued = this.queuedTurns;
    this.queuedTurns = [];
    if (!queued.length) return true;
    const allText = queued
      .map((q) => q.text.trim())
      .filter(Boolean)
      .join(" ");
    if (!allText) return true;
    const first = queued[0] as QueuedTurn;
    const last = queued.at(-1) as QueuedTurn;
    const hasPace = queued.some((q) => q.paceStep !== undefined || q.paceWaitMs !== undefined);
    const queuedPaceStep = [...queued].reverse().find((q) => q.paceStep !== undefined)?.paceStep;
    const queuedPaceWaitMs = hasPace
      ? queued.reduce((m, q) => Math.max(m, q.paceWaitMs ?? 0), 0)
      : undefined;
    if (isHalfFinishedSentence(allText)) {
      this.pendingFragment = {
        text: allText,
        lastEndMs: last.event.end_ms,
        ...(queuedPaceStep !== undefined ? { paceStep: queuedPaceStep } : {}),
        ...(queuedPaceWaitMs !== undefined ? { paceWaitMs: queuedPaceWaitMs } : {}),
      };
      return true;
    }
    let kind: TurnKind | null = classify({ ...last.event, text: allText });
    for (const q of queued) {
      kind = higherKind(kind, q.kind);
    }
    if (kind === null) return true;
    const holdWaitMs = Math.max(0, Math.round(releaseTime - first.t0));
    const turn: Turn = {
      turnId: newId(),
      event: last.event,
      promptText: allText,
      kind,
      t0: releaseTime,
      sttFinalMs: 0,
      language: this.languageFor(allText),
      lookupMs: 0,
      nearest: [],
      holdWaitMs,
      ...(queuedPaceStep !== undefined ? { paceStep: queuedPaceStep } : {}),
      ...(queuedPaceWaitMs !== undefined ? { paceWaitMs: queuedPaceWaitMs } : {}),
    };
    this.startTurn(turn);
    return true;
  }

  private startTurn(turn: Turn): string {
    const handle: PendingTurnHandle = {
      turnId: turn.turnId,
      turn,
      ctrl: new AbortController(),
      writer: null,
      holdingSent: false,
      aborted: false,
    };
    this.activePending = handle;
    const task = this.runTurn(turn, handle).catch((err) =>
      console.warn("[engine] turn failed", err),
    );
    this.running.add(task);
    void task.finally(() => this.running.delete(task));
    if (
      this.isCallStateEnabled() &&
      this.deps.company.ai_answers_allowed &&
      this.deps.callStatePrompt
    ) {
      this.callStateUpdater.scheduleUpdate(this.context(turn.event.end_ms));
    }
    return turn.turnId;
  }

  /** Feed a transcript event; `t0` is when the speaker stopped (the R1 clock start). Returns the
   * turn id when the event starts a turn that will produce a card. */
  onTranscript(event: TranscriptEvent, t0: number, pace?: TranscriptPace): string | null {
    if (!event.final) return null;
    if (
      event.speaker === "customer" &&
      this.echoGate.isEcho({ startMs: event.start_ms, endMs: event.end_ms, text: event.text })
    ) {
      return null;
    }
    if (event.speaker === "agent" && !this.deps.company.agent_context) return null;
    // UX2-15: the customer's words picked up by the agent's microphone stay out of the context.
    if (
      event.speaker === "agent" &&
      this.echoGate.isAgentEcho({ startMs: event.start_ms, endMs: event.end_ms, text: event.text })
    ) {
      return null;
    }
    if (event.speaker === "customer") {
      this.echoGate.customerVoice(event.start_ms, event.end_ms, event.text);
    }
    const previous = this.events.at(-1);
    this.events.push(event);
    if (this.events.length > 500) {
      this.events.splice(0, this.events.length - 500);
    }
    if (event.speaker === "agent") {
      if (this.policyWatch.isEnabled()) {
        const lang =
          this.deps.company.card_language === "en" || this.deps.company.card_language === "ar"
            ? this.deps.company.card_language
            : /[\u0600-\u06ff]/.test(event.text)
              ? "ar"
              : "en";
        const sttFinalMs = Math.max(this.clock.now() - t0, 0);
        const watchCtrl = new AbortController();
        this.aborts.add(watchCtrl);
        const watchTask = this.policyWatch
          .checkTurn({
            agentText: event.text,
            transcriptLast60s: this.context(event.end_ms),
            t0,
            sttFinalMs,
            language: lang,
            onCard: this.deps.onCard,
            onTiming: this.deps.onTiming,
            newId,
            signal: watchCtrl.signal,
          })
          .catch((err) => console.warn("[engine] policy watch failed", err))
          .finally(() => {
            this.aborts.delete(watchCtrl);
            this.running.delete(watchTask);
          });
        this.running.add(watchTask);
      }
      return null; // R4: agent speech never classifies or triggers normal cards
    }
    if (
      this.pendingFragment !== null &&
      event.start_ms - this.pendingFragment.lastEndMs > FRAGMENT_MAX_GAP_MS
    ) {
      this.pendingFragment = null;
    }
    if (this.heldCard !== null) {
      const piece = event.text.trim();
      const carried = this.pendingFragment;
      this.pendingFragment = null;
      const text = carried ? `${carried.text} ${piece}`.trim() : piece;
      if (!text) return null;
      if (!this.queuedTurns.length && isPureFiller(text) && !isHalfFinishedSentence(text)) {
        return null;
      }
      const kind = classify({ ...event, text });
      const mergedPaceStep = pace?.paceStep ?? carried?.paceStep;
      const hasPace =
        pace?.paceWaitMs !== undefined ||
        carried?.paceWaitMs !== undefined ||
        mergedPaceStep !== undefined;
      const mergedPaceWaitMs = hasPace
        ? Math.max(pace?.paceWaitMs ?? 0, carried?.paceWaitMs ?? 0)
        : undefined;
      this.queuedTurns.push({
        event,
        text,
        kind,
        t0,
        ...(mergedPaceStep !== undefined ? { paceStep: mergedPaceStep } : {}),
        ...(mergedPaceWaitMs !== undefined ? { paceWaitMs: mergedPaceWaitMs } : {}),
      });
      if (!this.heldCard.customerSaidMore) {
        const combinedQueued = this.queuedTurns
          .map((q) => q.text.trim())
          .filter(Boolean)
          .join(" ");
        if (kind !== null || classify({ ...event, text: combinedQueued }) !== null) {
          this.heldCard.customerSaidMore = true;
          this.deps.onHoldState?.({
            cardId: this.heldCard.cardId,
            held: true,
            customerSaidMore: true,
          });
        }
      }
      return null;
    }
    if (isHalfFinishedSentence(event.text)) {
      const piece = event.text.trim();
      const prevFrag = this.pendingFragment;
      const mergedPaceStep = pace?.paceStep ?? prevFrag?.paceStep;
      const hasPace =
        pace?.paceWaitMs !== undefined ||
        prevFrag?.paceWaitMs !== undefined ||
        mergedPaceStep !== undefined;
      const mergedPaceWaitMs = hasPace
        ? Math.max(pace?.paceWaitMs ?? 0, prevFrag?.paceWaitMs ?? 0)
        : undefined;
      this.pendingFragment = {
        text: prevFrag ? `${prevFrag.text} ${piece}` : piece,
        lastEndMs: event.end_ms,
        ...(mergedPaceStep !== undefined ? { paceStep: mergedPaceStep } : {}),
        ...(mergedPaceWaitMs !== undefined ? { paceWaitMs: mergedPaceWaitMs } : {}),
      };
      return null;
    }
    const fragment = this.pendingFragment;
    this.pendingFragment = null;
    const combinedText = fragment ? `${fragment.text} ${event.text.trim()}` : event.text;
    const kind = higherKind(
      classify(event),
      fragment ? classify({ ...event, text: combinedText }) : null,
    );
    if (kind === null) return null;
    this.regenerateCtrl?.abort(); // D-159: a new customer turn ends an unheld Regenerate still running
    const prev = this.activePending;
    if (prev && !prev.aborted && prev.writer === null && !prev.holdingSent) {
      prev.aborted = true;
      prev.ctrl.abort();
    }
    const leadIn =
      !fragment &&
      previous !== undefined &&
      previous.speaker === "customer" &&
      event.speaker === "customer" &&
      (classify(previous) ?? "statement") === "statement" &&
      previous.text.length <= LEAD_IN_MAX_CHARS &&
      event.start_ms - previous.end_ms <= LEAD_IN_GAP_MS
        ? previous.text.trim()
        : "";
    const promptText = fragment
      ? combinedText
      : leadIn
        ? `${leadIn} ${event.text.trim()}`
        : event.text;
    const turnPaceStep = pace?.paceStep ?? fragment?.paceStep;
    const hasPace =
      pace?.paceWaitMs !== undefined ||
      fragment?.paceWaitMs !== undefined ||
      turnPaceStep !== undefined;
    const turnPaceWaitMs = hasPace
      ? Math.max(pace?.paceWaitMs ?? 0, fragment?.paceWaitMs ?? 0)
      : undefined;
    const turn: Turn = {
      turnId: newId(),
      event,
      promptText,
      kind,
      t0,
      sttFinalMs: Math.max(this.clock.now() - t0, 0),
      language: this.languageFor(promptText),
      lookupMs: 0,
      nearest: [],
      holdWaitMs: 0,
      ...(turnPaceStep !== undefined ? { paceStep: turnPaceStep } : {}),
      ...(turnPaceWaitMs !== undefined ? { paceWaitMs: turnPaceWaitMs } : {}),
    };
    return this.startTurn(turn);
  }

  async drain(): Promise<void> {
    while (this.running.size) await Promise.allSettled([...this.running]);
    await this.callStateUpdater.drain();
  }

  close(): void {
    this.callStateUpdater.close();
    if (this.heldCard?.timeoutCtrl) {
      this.heldCard.timeoutCtrl.abort();
      this.aborts.delete(this.heldCard.timeoutCtrl);
    }
    this.heldCard = null;
    this.queuedTurns = [];
    this.pendingFragment = null;
    for (const c of this.aborts) c.abort();
  }

  private async runTurn(turn: Turn, handle: PendingTurnHandle): Promise<void> {
    try {
      await Promise.resolve(); // let the caller send turn_end first (same order as the worker)
      if (handle.aborted) return;
      const cardType = CARD_FOR[turn.kind];
      const asked = needsAnswer(turn.kind);
      if (this.isSourceEnabled("playbook")) {
        const started = this.clock.now();
        // Contextual Bypass Gate sends only fresh, non-objection FAQs >= 0.72 straight to the
        // agent when `say` is allowed; everything else passes top NEAR_ENTRIES to suggest.
        // D-148: match the current sentence alone first; only fall back to combined text when needed.
        let top = this.deps.playbook.ranked(turn.event.text, NEAR_ENTRIES);
        if (turn.promptText !== turn.event.text && (top[0]?.score ?? 0) < CONFIDENT) {
          const combinedTop = this.deps.playbook.ranked(turn.promptText, NEAR_ENTRIES);
          if ((combinedTop[0]?.score ?? 0) > (top[0]?.score ?? 0)) {
            top = combinedTop;
          }
        }
        turn.lookupMs = this.clock.now() - started;
        turn.nearest = top.filter((h) => h.score > 0);
        const recentTopics = new Set(
          this.recentCards.map((c) => c.topicId).filter((id): id is string => Boolean(id)),
        );
        const recentTexts = new Set(
          this.recentCards.map((c) => c.text.replace(/\s+/g, " ").trim().toLowerCase()),
        );
        const topHit = top[0] ?? null;
        const alreadyCovered =
          topHit !== null &&
          recentTexts.has(topHit.entry.short_answer.replace(/\s+/g, " ").trim().toLowerCase());
        if (
          this.allowedVerdicts().includes("say") &&
          topHit !== null &&
          !alreadyCovered &&
          canBypassToPlaybook(topHit, { turnKind: turn.kind, recentTopics })
        ) {
          const type = turn.kind === "statement" ? "answer" : cardType;
          const writer = new CardWriter(
            this,
            type,
            "playbook",
            null,
            turn,
            null,
            "say",
            topHit.entry.id,
          );
          handle.writer = writer;
          writer.delta(topHit.entry.short_answer, true);
          return;
        }
      }
      if (!this.deps.company.ai_answers_allowed) {
        if (asked) {
          handle.holdingSent = true;
          this.holding(turn);
          this.escalate(turn);
        }
        return;
      }
      await this.aiTurn(turn, cardType, handle);
    } finally {
      if (this.activePending === handle) this.activePending = null;
    }
  }

  private aiWriter(
    turn: Turn,
    cardType: CardType,
    result: RouteResult,
    presentation: Presentation = "say",
  ): CardWriter {
    const source: CardSource = result.winner === "backup" ? "backup" : "ai";
    const labels = this.deps.company.escalation_label;
    const baseLabel = labels[turn.language] ?? labels.en ?? null;
    const label = source !== "backup" && this.deps.localBadge ? this.deps.localBadge : baseLabel;
    const writer = new CardWriter(this, cardType, source, label, turn, result, presentation);
    this.rememberAiCard(writer, turn, cardType);
    return writer;
  }

  // ---- D-159 / M-006: Regenerate the current AI card (call pace stream) ----
  private regenerating = false;
  private regenerateCtrl: AbortController | null = null;
  private readonly aiCards = new Map<string, { writer: CardWriter; turn: Turn; type: CardType }>();

  private rememberAiCard(writer: CardWriter, turn: Turn, type: CardType): void {
    this.aiCards.set(writer.cardId, { writer, turn, type });
    if (this.aiCards.size > REGENERATE_MEMORY) {
      const oldest = this.aiCards.keys().next().value;
      if (oldest !== undefined) this.aiCards.delete(oldest);
    }
  }

  /** True while a Regenerate runs (single-flight: the button stays disabled). */
  get isRegenerating(): boolean {
    return this.regenerating;
  }

  /**
   * A different card for the same customer turn as AI card `cardId`: the suggest stage runs again
   * through the router (quota governor included) with that card in `recent_cards` as already
   * shown and `turn.regenerate` = "yes". Single-flight; no holding line, no escalation; the new
   * card is marked `regenerated` and kept out of the R1 p95. Only customer turns ever reach here
   * (R4): agent speech never creates an AI card.
   */
  async regenerate(cardId: string): Promise<RegenerateOutcome> {
    if (this.regenerating) return "busy";
    const known = this.aiCards.get(cardId);
    if (!known?.writer.closed || !this.deps.company.ai_answers_allowed) return "unknown";
    this.regenerating = true;
    const shown = known.writer.shownText;
    if (shown && !this.recentCards.some((c) => c.text === shown)) {
      this.recordRecentCard("say", shown);
    }
    const turn: Turn = {
      ...known.turn,
      t0: this.clock.now(),
      sttFinalMs: 0,
      lookupMs: 0,
      holdWaitMs: 0,
    };
    const ctrl = new AbortController();
    const limit = new AbortController();
    this.regenerateCtrl = ctrl;
    this.aborts.add(ctrl);
    void this.clock.sleep(this.answerHardLimitMs, limit.signal).then(() => ctrl.abort());
    const result: RouteResult = {};
    let writer: CardWriter | null = null;
    const parser = new VerdictParser({
      ...(this.deps.bannedPhrases ? { banned: this.deps.bannedPhrases } : {}),
      allowedVerdicts: this.allowedVerdicts(),
    });
    const emit = (text: string) => {
      if (writer === null) {
        const type: CardType = parser.kind === "warning" ? "warning" : known.type;
        writer = this.aiWriter(turn, type, result, presentationForKind(parser.kind));
        writer.regenerated = true;
      }
      writer.delta(text);
    };
    try {
      const request = this.request(turn, true);
      let stopped = false;
      for await (const chunk of this.deps.router.stream("suggest", request, {
        t0: turn.t0,
        result,
        signal: ctrl.signal,
      })) {
        if (ctrl.signal.aborted) break;
        const text = parser.feed(chunk);
        if (parser.verdict === "no_answer" || parser.verdict === "skip") {
          stopped = true;
          break;
        }
        if (text) emit(text);
      }
      if (!stopped && !ctrl.signal.aborted) {
        const tail = parser.finish();
        if (tail) emit(tail);
      }
    } catch (err) {
      console.warn("[engine] regenerate failed", err);
    } finally {
      limit.abort();
      ctrl.abort();
      this.aborts.delete(ctrl);
      if (this.regenerateCtrl === ctrl) this.regenerateCtrl = null;
      this.regenerating = false;
    }
    const w = writer as CardWriter | null;
    if (w === null) return "skip";
    if (!w.closed) w.delta("", true);
    return "done";
  }
  // ---- end D-159 Regenerate ----

  private async aiTurn(turn: Turn, cardType: CardType, handle: PendingTurnHandle): Promise<void> {
    const result: RouteResult = {};
    const ctrl = handle.ctrl;
    this.aborts.add(ctrl);
    let writer: CardWriter | null = null;
    let request: LLMRequest;
    try {
      request = this.request(turn);
    } catch (err) {
      console.warn("[engine] prompt failed", err);
      if (!handle.aborted && needsAnswer(turn.kind)) {
        handle.holdingSent = true;
        this.holding(turn);
        this.escalate(turn);
      }
      this.aborts.delete(ctrl);
      return;
    }
    const allowed = this.allowedVerdicts();
    const suggest = async (): Promise<"answered" | "skip" | "no_answer"> => {
      const parser = new VerdictParser({
        ...(this.deps.bannedPhrases ? { banned: this.deps.bannedPhrases } : {}),
        allowedVerdicts: allowed,
      });
      const emit = (chunkText: string) => {
        const effectiveType: CardType = parser.kind === "warning" ? "warning" : cardType;
        if (writer === null) {
          writer = this.aiWriter(turn, effectiveType, result, presentationForKind(parser.kind));
          handle.writer = writer;
        }
        writer.delta(chunkText);
      };
      for await (const chunk of this.deps.router.stream("suggest", request, {
        t0: turn.t0,
        result,
        signal: ctrl.signal,
      })) {
        if (handle.aborted || ctrl.signal.aborted) return "skip";
        const text = parser.feed(chunk);
        if (parser.verdict === "no_answer") return "no_answer";
        if (parser.verdict === "skip") return "skip";
        if (text) emit(text);
      }
      if (handle.aborted || ctrl.signal.aborted) return "skip";
      const tail = parser.finish();
      if (tail) emit(tail);
      this.verdictCuts += parser.cuts;
      this.verdictStrips += parser.strips;
      if (writer === null) {
        return parser.verdict === "no_answer" ? "no_answer" : "skip";
      }
      (writer as CardWriter).delta("", true);
      return "answered";
    };
    let finished = false;
    let outcome: "answered" | "skip" | "no_answer" = "no_answer";
    const task = suggest().then(
      (res) => {
        finished = true;
        outcome = res;
      },
      () => {
        finished = true;
        outcome = handle.aborted ? "skip" : "no_answer";
      },
    );
    const until = async (at: number) => {
      const stop = new AbortController();
      const onOuterAbort = () => stop.abort();
      ctrl.signal.addEventListener("abort", onOuterAbort, { once: true });
      await Promise.race([task, this.clock.sleep(at - this.clock.now(), stop.signal)]);
      ctrl.signal.removeEventListener("abort", onOuterAbort);
      stop.abort();
      return finished;
    };
    let holdingSent = false;
    try {
      // Statements and buying signals get no holding line: a late card still helps (owner, 21 Oct).
      let done = await until(
        turn.t0 + (needsAnswer(turn.kind) ? this.holdingAt : this.lateAnswerUntilMs),
      );
      if (!done && !handle.aborted && writer === null && needsAnswer(turn.kind)) {
        handle.holdingSent = true;
        holdingSent = true;
        this.holding(turn);
        done = await until(turn.t0 + this.lateAnswerUntilMs);
      }
      if (!done && !handle.aborted && writer !== null) {
        await until(turn.t0 + this.answerHardLimitMs);
      }
    } finally {
      ctrl.abort();
      this.aborts.delete(ctrl);
    }
    const w = writer as CardWriter | null;
    if (w !== null && !w.closed) w.delta("", true); // close what the agent reads; never retract
    if (handle.aborted) return;
    if (outcome === "no_answer" && needsAnswer(turn.kind)) {
      if (w === null && !holdingSent) {
        handle.holdingSent = true;
        this.holding(turn);
      }
      this.escalate(turn);
    }
  }

  private holdingLinesFor(lang: string): readonly string[] {
    const configured = this.deps.company.holding_lines?.[lang]
      ?.map((s) => s.trim())
      .filter(Boolean);
    if (configured && configured.length > 0) return configured;
    const single = this.deps.company.holding_line[lang]?.trim();
    if (single) return [single];
    const builtIn = DEFAULT_HOLDING_LINES[lang];
    if (builtIn) return builtIn;
    const enConfigured = this.deps.company.holding_lines?.en?.map((s) => s.trim()).filter(Boolean);
    if (enConfigured && enConfigured.length > 0) return enConfigured;
    const enSingle = this.deps.company.holding_line.en?.trim();
    if (enSingle) return [enSingle];
    return DEFAULT_HOLDING_LINES.en as readonly string[];
  }

  private holding(turn: Turn): void {
    const list = this.holdingLinesFor(turn.language);
    const text = list[this.holdingIndex % list.length] as string;
    this.holdingIndex += 1;
    new CardWriter(this, "holding", "holding", null, turn, null, "holding").delta(text, true);
  }

  private escalate(turn: Turn): void {
    const key = questionHash(turn.promptText);
    if (this.escalated.has(key)) return;
    this.escalated.add(key);
    this.deps.onEscalation({
      callId: this.callId,
      question: turn.promptText,
      language: turn.language,
      transcriptExcerpt: this.context(turn.event.end_ms),
      at: turn.t0,
    });
  }

  private context(until: number): string {
    return this.events
      .filter((e) => until - CONTEXT_WINDOW_MS <= e.end_ms && e.end_ms <= until)
      .map((e) => `${e.speaker === "customer" ? "Customer" : "Agent"}: ${e.text}`)
      .join("\n");
  }

  private resolveContextBrief(): string {
    if (this.deps.contextEnvelope) {
      return this.deps.contextEnvelope.brief;
    }
    if (this.deps.contextBrief !== undefined) {
      const raw =
        typeof this.deps.contextBrief === "function"
          ? this.deps.contextBrief()
          : this.deps.contextBrief;
      return raw?.trim() ?? "";
    }
    if (this.deps.crmBrief && this.isSourceEnabled("crm:zoho")) {
      return this.deps.crmBrief().trim();
    }
    return "";
  }

  /** D-158: `{{call.vertical}}`, read per turn so a mid-call switch applies from the next one. */
  private verticalText(): string {
    if (!this.isSourceEnabled("vertical")) return "(none)";
    const v = typeof this.deps.vertical === "function" ? this.deps.vertical() : this.deps.vertical;
    return formatVertical(v);
  }

  private request(turn: Turn, regenerate = false): LLMRequest {
    const company = this.deps.company;
    const usePlaybook = this.isSourceEnabled("playbook");
    const useDna = this.isSourceEnabled("company_dna");
    const useGamePlan = this.isSourceEnabled("game_plan");
    const useCallState = this.isCallStateEnabled();

    const styleSource =
      this.deps.styleMemory !== undefined ? this.deps.styleMemory : (this.deps.learned ?? []);
    const learned = styleSource.map((l) => l.trim()).filter(Boolean);
    const tonePreset = this.deps.agentTone?.trim() || "casual";
    const howWeTalk = this.deps.howWeTalk?.trim() || "";
    const agentToneVal = howWeTalk ? `${tonePreset} — ${howWeTalk}` : tonePreset;
    const bannedVal = this.deps.bannedPhrases?.length
      ? this.deps.bannedPhrases.slice(0, 50).join(", ")
      : "(none)";
    const gpRaw = useGamePlan
      ? typeof this.deps.gamePlan === "function"
        ? this.deps.gamePlan()
        : this.deps.gamePlan
      : "";
    const dnaFormatted = formatCompanyDna(company);
    const dnaVal = useDna ? stripTurnMarker(dnaFormatted || "(none)") : "(none)";
    const legacyCtxVal = useDna
      ? stripTurnMarker(company.context?.trim() || dnaFormatted || "(none)")
      : "(none)";
    const addendumVal = resolveCompanyAddendum({
      key: this.deps.prompt.key || "suggest",
      engineConfig: this.engineConfig(),
      companyAddendum: this.deps.companyAddendum ?? company.company_addendum,
    });
    const callStateVal = useCallState
      ? stripTurnMarker(this.callState || "(none yet)")
      : "(none yet)";
    const playbookVal = usePlaybook
      ? stripTurnMarker(matchText(turn.nearest) || "(none)")
      : "(none)";
    const contextBriefVal = stripTurnMarker(this.resolveContextBrief() || "(none)");

    const variables: Record<string, string> = {
      "company.name": stripTurnMarker(company.name),
      "company.dna": dnaVal,
      "company.override_prompt": stripTurnMarker(addendumVal || "(none)"),
      "company.tone": stripTurnMarker(company.tone),
      "company.call_goal": stripTurnMarker(company.call_goal),
      "company.context": legacyCtxVal,
      "agent.tone": stripTurnMarker(agentToneVal),
      "tone.banned": stripTurnMarker(bannedVal),
      "agent.style_memory": stripTurnMarker(learned.map((l) => `- ${l}`).join("\n") || "(none)"),
      "call.game_plan": stripTurnMarker(gpRaw?.trim() || "(none)"),
      "call.context_brief": contextBriefVal,
      "call.vertical": this.verticalText(),
      "call.allowed_verdicts": this.allowedVerdicts()
        .map((v) => v.toUpperCase())
        .join(", "),
      "call.recent_cards": stripTurnMarker(this.recentCardsText()),
      "call.state": callStateVal,
      "playbook.match": playbookVal,
      "transcript.last_60s": stripTurnMarker(this.context(turn.event.end_ms)),
      "turn.kind": turn.kind,
      "turn.text": stripTurnMarker(turn.promptText),
      // D-159: "yes" when the agent asked for a different card for this turn (suggest v9).
      "turn.regenerate": regenerate ? "yes" : "no",
      "card.language": LANGUAGE_NAME[turn.language] ?? turn.language,
    };
    const rendered = renderPrompt(this.deps.prompt.body, variables);
    const { system, user } = splitTurn(rendered);
    const settings = this.deps.router.route("suggest").settings ?? {};
    return {
      system,
      messages: [{ role: "user", content: user }],
      max_tokens: Number(settings.max_tokens ?? 120),
      temperature: Number(settings.temperature ?? 0.2),
      cacheable_prefix: system,
      settings,
    };
  }
}
