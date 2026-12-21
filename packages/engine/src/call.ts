/**
 * A whole call on the client (D-022): the demo protocol (packages/shared demo.ts) answered
 * locally instead of by the server's /ws, so the call screen works the same either way.
 * Ported from sotto_worker/server/calls.py + runtime.py.
 */
import type { ContextSource, DemoClientMessage, DemoServerMessage } from "@sotto/shared";
import {
  hasCredentials,
  makeLLM,
  type ProxyAdapterFactory,
  shouldUseProxy,
} from "./adapters/llm.ts";
import {
  type SocketFactory,
  STT_VENDORS,
  type SttRoute,
  type TokenSource,
} from "./adapters/stt.ts";
import { ContextEnvelope } from "./context.ts";
import { CardDwell } from "./dwell.ts";
import { clampPaceStep, minCardMs, paceFromEngineConfig } from "./pace.ts";
import { PlaybookIndex } from "./playbook.ts";
import { ModelRouter } from "./router.ts";
import { CallSession, type CardTimingRecord, type Escalation } from "./session.ts";
import { CustomerAudio, type TurnPace } from "./spoken.ts";
import {
  type CallBundle,
  type Clock,
  type CompanyProfile,
  type EnginePaceConfig,
  type LLMAdapter,
  newId,
  realClock,
  type Speaker,
  type StageRoute,
} from "./types.ts";
import type { VerticalContext } from "./vertical.ts";

const STT_KEY_ENV: Record<string, string> = {
  assemblyai: "ASSEMBLYAI_API_KEY",
  speechmatics: "SPEECHMATICS_API_KEY",
};
/** Warm once at call start, then at the HTTP keep-alive (120 s): each ping spends the company's
 * own vendor quota, and every 25 s cost ten agents ~24 of Groq's ~30 free requests a minute. */
export const KEEP_WARM_EVERY_MS = 120_000;
const MAX_LINE_CHARS = 2000;

export type Runtime = {
  company: CompanyProfile;
  router: ModelRouter;
  playbook: PlaybookIndex;
  mode: "fake" | "live";
  sttRoutes: SttRoute[];
  notes: string[];
  bundle: CallBundle;
  holdingAtMs?: number | undefined;
  lateAnswerUntilMs?: number | undefined;
  localBadge?: string | undefined;
  excludeP95Alarm?: boolean | undefined;
};

/** Routes server-backed stages per-stage through `proxyFactory` so identical route configs do not collide. */
class StageAwareModelRouter extends ModelRouter {
  private readonly proxyAdapters = new Map<string, LLMAdapter>();
  private readonly keys: Record<string, string>;
  private readonly proxyFactory: ProxyAdapterFactory;
  private readonly proxyEnabled: boolean;

  constructor(
    stages: Record<string, StageRoute>,
    keys: Record<string, string>,
    clock: Clock,
    backupDisabled: ReadonlySet<string>,
    fetchFn: typeof fetch | undefined,
    proxyFactory: ProxyAdapterFactory,
    proxyEnabled: boolean,
  ) {
    super(stages, (route) => makeLLM(route, keys, clock, fetchFn), clock, backupDisabled);
    this.keys = keys;
    this.proxyFactory = proxyFactory;
    this.proxyEnabled = proxyEnabled;
  }

  override adapter(stage: string): LLMAdapter {
    const route = this.route(stage);
    if (shouldUseProxy(route, this.keys, this.proxyFactory, this.proxyEnabled)) {
      let cached = this.proxyAdapters.get(stage);
      if (!cached) {
        cached = this.proxyFactory(stage, route);
        this.proxyAdapters.set(stage, cached);
      }
      return cached;
    }
    return super.adapter(stage);
  }
}

/** Live models when the suggest route has a key or server proxy; otherwise the offline demo model.
 * A backup without a key or proxy status is switched off for this call. */
export function buildRuntime(
  bundle: CallBundle,
  clock: Clock = realClock,
  fetchFn?: typeof fetch,
  proxyFactory?: ProxyAdapterFactory,
): Runtime {
  const keys = bundle.keys ?? {};
  const status = bundle.key_status ?? {};
  const proxyEnabled = Boolean(proxyFactory) && bundle.llm_proxy !== false;
  const stages: Record<string, StageRoute> = { ...bundle.stages };
  const disabled = new Set(bundle.company.backup_disabled);
  const notes: string[] = [];
  let mode: "fake" | "live" = "live";
  const origPrimary =
    stages.suggest && hasCredentials(stages.suggest, keys, status, proxyEnabled)
      ? stages.suggest
      : null;
  const origBackup =
    stages.suggest_backup && hasCredentials(stages.suggest_backup, keys, status, proxyEnabled)
      ? stages.suggest_backup
      : null;
  const lm = bundle.local_model ?? null;
  const localLive = Boolean(
    lm && (lm.mode === "local_live" || lm.mode === "local_live_slow_optin") && lm.base_url,
  );

  if (localLive && lm?.base_url) {
    stages.suggest = {
      provider: "openai_compatible",
      model: lm.model || origPrimary?.model || "default",
      base_url: lm.base_url,
      ...(lm.mode === "local_live" ? { first_token_ms: 1500 } : {}),
    };
    const cloudFallback = origBackup ?? origPrimary;
    if (lm.allow_cloud_backup && cloudFallback && !disabled.has("suggest_backup")) {
      stages.suggest_backup = cloudFallback;
    } else {
      disabled.add("suggest_backup");
      delete stages.suggest_backup;
    }
  } else {
    const primary = stages.suggest;
    // Agents read these notes: plain words, no key names (the admin sees the vendor on Keys).
    if (!primary || !hasCredentials(primary, keys, status, proxyEnabled)) {
      stages.suggest = {
        provider: "fake",
        model: "demo",
        first_token_ms: primary?.first_token_ms ?? 700,
      };
      delete stages.suggest_backup;
      mode = "fake";
      notes.push("Real AI answers are off — ask your admin to connect a model.");
    } else {
      const backup = stages.suggest_backup;
      if (backup && !hasCredentials(backup, keys, status, proxyEnabled)) {
        disabled.add("suggest_backup");
        notes.push("The backup AI is off — ask your admin to connect a second model.");
      }
    }
  }
  const sttRoutes: SttRoute[] = (["stt", "stt_backup"] as const)
    .filter((s) => !disabled.has(s))
    .map((s) => stages[s])
    .filter((r): r is StageRoute => r !== undefined && STT_VENDORS.includes(r.provider))
    .filter(
      (r) =>
        Boolean(status[STT_KEY_ENV[r.provider] ?? ""]) ||
        Boolean(keys[STT_KEY_ENV[r.provider] ?? ""]),
    )
    .map((r) => ({
      provider: r.provider,
      model: r.model,
      ...(r.base_url ? { base_url: r.base_url } : {}),
    }));
  const router = proxyFactory
    ? new StageAwareModelRouter(stages, keys, clock, disabled, fetchFn, proxyFactory, proxyEnabled)
    : new ModelRouter(stages, (route) => makeLLM(route, keys, clock, fetchFn), clock, disabled);
  const company: CompanyProfile = {
    ...bundle.company,
    backup_disabled: [...disabled],
    ...(bundle.engine_config ? { engine_config: bundle.engine_config } : {}),
    ...(bundle.company_addendum ? { company_addendum: bundle.company_addendum } : {}),
  };
  return {
    company,
    router,
    playbook: new PlaybookIndex(bundle.playbook),
    mode,
    sttRoutes,
    notes,
    bundle,
    holdingAtMs: lm?.holding_at_ms ?? undefined,
    lateAnswerUntilMs: lm?.mode === "local_live_slow_optin" ? 30_000 : undefined,
    localBadge: lm?.badge ?? undefined,
    excludeP95Alarm: Boolean(lm?.exclude_p95_alarm),
  };
}

export type CallSummary = {
  call_id: string;
  started_at: number;
  duration_s: number;
  cards: number;
  playbook_cards: number;
  ai_cards: number;
  holding_lines: number;
  escalations: number;
  p50_ms: number | null;
  p95_ms: number | null;
  stt_vendor: string;
  llm_vendor: string;
  exclude_p95_alarm?: boolean | undefined;
};

export type LocalCallDeps = {
  runtime: Runtime;
  send: (msg: DemoServerMessage) => void;
  tokens?: TokenSource;
  onEscalation?: (e: Escalation) => void;
  onEnded?: (summary: CallSummary) => void;
  /** C5 / Slice 4: notified whenever background CallStateUpdater updates the running state. */
  onCallState?: ((state: string) => unknown) | undefined;
  clock?: Clock;
  socketFactory?: SocketFactory;
  /** Scenario pacing; 0.5 plays twice as fast. */
  speed?: number;
  /** R10: the brief of the CRM record the agent attached in the context rail ("" = none). */
  crmBrief?: (() => string) | undefined;
  /** Slice 3: pluggable context sources or pre-built envelope / brief. */
  contextEnvelope?: ContextEnvelope | undefined;
  contextSources?: readonly ContextSource[] | undefined;
  contextBrief?: string | (() => string | null | undefined) | undefined;
  /** Agent 3: live prep game plan reader ("" = none). */
  gamePlan?: (() => string | null | undefined) | undefined;
  /** D-158: the selling vertical picked for this call (null = none). */
  vertical?: (() => VerticalContext | null | undefined) | undefined;
  /** D-159: the pace step a new call starts at (the agent's last choice). */
  paceStep?: number | undefined;
};

/** D-159: per-turn / per-card pace notes kept for the most recent ones only. */
const PACE_MEMORY = 200;
function trimOldest(map: Map<string, unknown>): void {
  if (map.size <= PACE_MEMORY) return;
  const oldest = map.keys().next().value;
  if (oldest !== undefined) map.delete(oldest);
}

function percentile(sorted: number[], p: number): number | null {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? null;
}

/** One connection's worth of calls, like the server's /ws handler. */
export class LocalCallBridge {
  private call: LocalCall | null = null;
  /** D-159: the agent's pace step, kept across calls on this connection. */
  private paceStep: number | undefined;

  private readonly deps: LocalCallDeps;

  constructor(deps: LocalCallDeps) {
    this.deps = deps;
    const r = deps.runtime;
    deps.send({
      type: "hello",
      v: 1,
      company_name: r.company.name,
      mode: r.mode,
      scenarios: r.bundle.scenarios.map((s) => ({ id: s.id, title: s.title })),
      stt_vendor: r.sttRoutes[0]?.provider ?? null,
    });
    for (const note of r.notes) deps.send({ type: "notice", message: note.slice(0, 500) });
  }

  handle(msg: DemoClientMessage): void {
    switch (msg.type) {
      case "start": {
        void this.call?.end();
        this.call = this.newCall();
        this.call.begin();
        const scenario = msg.scenario_id
          ? this.deps.runtime.bundle.scenarios.find((s) => s.id === msg.scenario_id)
          : undefined;
        if (msg.scenario_id && !scenario)
          this.deps.send({ type: "error", message: "unknown scenario" });
        if (scenario) void this.call.play(scenario.lines);
        return;
      }
      case "say":
        if (!this.call) {
          this.call = this.newCall();
          this.call.begin();
        }
        this.call.say(msg.speaker, msg.text);
        return;
      case "audio_start":
        if (!this.call) {
          this.call = this.newCall();
          this.call.begin();
        }
        void this.call.audioStart();
        return;
      case "audio_stop":
        void this.call?.audioStop();
        return;
      case "end": {
        const call = this.call;
        this.call = null;
        void call?.end();
        return;
      }
      case "pace":
        this.paceStep = clampPaceStep(msg.step);
        this.call?.setPace(this.paceStep);
        return;
      case "regenerate":
        if (this.call) void this.call.regenerate(msg.card_id);
        else this.deps.send({ type: "regenerated", card_id: msg.card_id, outcome: "unknown" });
        return;
      case "got_it":
        this.call?.gotIt(msg.card_id);
        return;
    }
  }

  private newCall(): LocalCall {
    return new LocalCall(
      this.paceStep === undefined ? this.deps : { ...this.deps, paceStep: this.paceStep },
    );
  }

  audio(pcm: ArrayBuffer): void {
    this.call?.audioFrame(pcm);
  }

  /** The agent's own microphone (owner, 22 Oct 2026): transcribed as context for the AI only;
   * it never triggers a card (R4). Desktop calls on the computer's sound only. */
  agentStart(): void {
    void this.call?.agentStart();
  }

  agentAudio(pcm: ArrayBuffer): void {
    this.call?.agentFrame(pcm);
  }

  agentStop(): void {
    void this.call?.agentStop();
  }

  close(): void {
    void this.call?.end();
    this.call = null;
  }
}

export class LocalCall {
  readonly callId = newId();
  private readonly clock: Clock;
  private readonly startedAt = Date.now();
  private readonly t0: number;
  private readonly session: CallSession;
  private readonly contextEnvelope: ContextEnvelope | undefined;
  private readonly timings: CardTimingRecord[] = [];
  private escalations = 0;
  private audio: CustomerAudio | null = null;
  private agent: CustomerAudio | null = null;
  private sttVendorUsed: string | null = null;
  private keepWarm: ReturnType<typeof setInterval> | null = null;
  private playback: AbortController | null = null;
  private mergeCtrl: AbortController | null = null;
  private ended = false;
  // D-159 (call pace): the table, the step in force, card dwell and per-turn chosen waits.
  private readonly pace: EnginePaceConfig;
  private paceStep: number;
  private readonly dwell: CardDwell;
  private readonly turnPace = new Map<string, TurnPace>();
  private readonly shownLate = new Map<string, Partial<CardTimingRecord>>();

  private readonly deps: LocalCallDeps;

  constructor(deps: LocalCallDeps) {
    this.deps = deps;
    this.clock = deps.clock ?? realClock;
    this.t0 = this.clock.now();
    this.pace = paceFromEngineConfig(
      deps.runtime.bundle.engine_config ?? deps.runtime.company.engine_config,
    );
    this.paceStep = clampPaceStep(deps.paceStep ?? this.pace.default_step);
    this.dwell = new CardDwell({
      clock: this.clock,
      minCardMs: () => minCardMs(this.paceStep, this.pace),
      emit: (card) => deps.send({ type: "card", card }),
      onShown: (cardId, dwellMs) => this.patchTiming(cardId, { dwellMs }),
      onDropped: (cardId) => this.patchTiming(cardId, { superseded: true }),
    });
    const prompt = deps.runtime.bundle.prompts.suggest;
    if (!prompt) throw new Error("the suggest prompt is missing from the bundle");
    this.contextEnvelope =
      deps.contextEnvelope ??
      (deps.contextSources
        ? new ContextEnvelope({
            company: deps.runtime.company,
            engineConfig: deps.runtime.bundle.engine_config,
            clock: this.clock,
            sources: deps.contextSources,
          })
        : undefined);
    this.session = new CallSession({
      callId: this.callId,
      company: deps.runtime.company,
      router: deps.runtime.router,
      prompt,
      playbook: deps.runtime.playbook,
      clock: this.clock,
      onCard: (card) => this.dwell.push(card),
      onEscalation: (e) => {
        this.escalations += 1;
        deps.send({ type: "escalation", question: e.question.slice(0, MAX_LINE_CHARS) });
        deps.onEscalation?.(e);
      },
      onTiming: (t) => {
        if (t.turnKind !== "agent_policy_watch") this.timings.push(this.withPace(t));
      },
      onHoldState: (s) =>
        deps.send({
          type: "card_hold",
          card_id: s.cardId,
          held: s.held,
          customer_said_more: s.customerSaidMore,
        }),
      minDwellMs: () => minCardMs(this.paceStep, this.pace),
      crmBrief: deps.crmBrief,
      contextEnvelope: this.contextEnvelope,
      contextBrief: deps.contextBrief,
      callStatePrompt: deps.runtime.bundle.prompts.call_state,
      policyWatchPrompt: deps.runtime.bundle.prompts.policy_watch,
      onCallState: deps.onCallState,
      engineConfig: deps.runtime.bundle.engine_config ?? deps.runtime.company.engine_config,
      companyAddendum:
        deps.runtime.bundle.company_addendum ?? deps.runtime.company.company_addendum,
      learned: deps.runtime.bundle.learned?.instructions,
      styleMemory: deps.runtime.bundle.style_memory ?? undefined,
      agentTone: deps.runtime.bundle.card_tone?.tone,
      howWeTalk: deps.runtime.bundle.card_tone?.how_we_talk,
      bannedPhrases: (() => {
        const ct = deps.runtime.bundle.card_tone;
        if (!ct) return undefined;
        const merged = [...(ct.banned_en ?? []), ...(ct.banned_ar ?? [])].filter((p) => p.trim());
        return merged.length > 0 ? merged : undefined;
      })(),
      gamePlan: () => deps.gamePlan?.()?.trim() || deps.runtime.bundle.game_plan?.trim() || null,
      holdingAtMs: deps.runtime.holdingAtMs,
      lateAnswerUntilMs: deps.runtime.lateAnswerUntilMs,
      localBadge: deps.runtime.localBadge,
      vertical: deps.vertical,
    });
  }

  // ---- D-159 / M-006: pace bar and Regenerate ----
  /** The pace bar: the next customer turn closes with this step's waits and card dwell. */
  setPace(step: number): void {
    this.paceStep = clampPaceStep(step);
    this.audio?.setPace(this.paceStep);
  }

  async regenerate(cardId: string): Promise<void> {
    const outcome = this.ended ? "unknown" : await this.session.regenerate(cardId);
    this.deps.send({ type: "regenerated", card_id: cardId, outcome });
  }

  /** D-165: agent ticked "Got it" on the held card, releasing hold & passive dwell at once. */
  gotIt(cardId: string): void {
    if (this.ended) return;
    if (this.session.gotIt(cardId)) this.dwell.release();
  }

  private withPace(t: CardTimingRecord): CardTimingRecord {
    const paced = t.turnId ? this.turnPace.get(t.turnId) : undefined;
    const late = this.shownLate.get(t.cardId);
    return {
      ...t,
      ...(paced ? { paceStep: paced.paceStep, paceWaitMs: paced.paceWaitMs } : {}),
      ...late,
    };
  }

  /** Dwell or "superseded" can be known before or after the card's timing record lands. */
  private patchTiming(cardId: string, patch: Partial<CardTimingRecord>): void {
    if (patch.dwellMs === 0) return;
    this.shownLate.set(cardId, { ...this.shownLate.get(cardId), ...patch });
    trimOldest(this.shownLate);
    const at = this.timings.findIndex((t) => t.cardId === cardId);
    if (at >= 0) this.timings[at] = { ...(this.timings[at] as CardTimingRecord), ...patch };
  }

  /** Per-card records of this call (R1 log), with pace step, chosen wait and dwell (D-159). */
  get cardTimings(): readonly CardTimingRecord[] {
    return this.timings;
  }
  // ---- end D-159 ----

  /** Latest finished background call state (C5). */
  get callState(): string {
    return this.session.callState;
  }

  onAgentVoice(startMs: number, endMs: number, text = ""): void {
    this.session.onAgentVoice({ startMs, endMs, text });
  }

  begin(): void {
    this.deps.send({ type: "call_started", call_id: this.callId });
    if (this.contextEnvelope) {
      this.mergeCtrl = new AbortController();
      this.contextEnvelope.scheduleMerge({
        router: this.deps.runtime.router,
        prompt: this.deps.runtime.bundle.prompts.context_merge,
        now: this.clock.now(),
        signal: this.mergeCtrl.signal,
      });
    }
    void this.session.warm();
    this.keepWarm = setInterval(() => void this.session.warm(), KEEP_WARM_EVERY_MS);
  }

  private at(ms?: number): number {
    return Math.max(Math.round((ms ?? this.clock.now()) - this.t0), 0);
  }

  turn(
    speaker: Speaker,
    text: string,
    start: number,
    end: number,
    t0: number,
    opts?: { fromScenario?: boolean; echoRecorded?: boolean; pace?: TurnPace },
  ): void {
    if (this.ended) return;
    const line = text.slice(0, MAX_LINE_CHARS);
    // UX2-15: an agent line that echoes the customer (speakers, no headphones) is dropped before
    // it reaches the transcript, the agent context or the echo gate's agent voice. Practice
    // scripts are typed lines, never an echo.
    if (
      speaker === "agent" &&
      !opts?.fromScenario &&
      this.session.isAgentEcho({ startMs: start, endMs: end, text: line })
    ) {
      return;
    }
    if (speaker === "agent" && !opts?.fromScenario && !opts?.echoRecorded) {
      this.session.onAgentVoice({ startMs: start, endMs: end, text: line });
    }
    const at = this.at(end);
    this.deps.send({ type: "transcript", speaker, text: line, at_ms: at });
    const pace = opts?.pace ?? { paceStep: this.paceStep, paceWaitMs: 0 };
    const turnId = this.session.onTranscript(
      { speaker, text: line, final: true, start_ms: start, end_ms: end },
      t0,
      speaker === "customer" ? pace : undefined,
    );
    if (speaker === "customer" && turnId) {
      this.turnPace.set(turnId, pace);
      trimOldest(this.turnPace);
    }
    if (speaker === "customer") this.deps.send({ type: "turn_end", at_ms: at, turn_id: turnId });
  }

  say(speaker: Speaker, text: string, durationMs = 1500, opts?: { fromScenario?: boolean }): void {
    const now = this.clock.now();
    this.turn(speaker, text, Math.max(now - durationMs, 0), now, now, opts);
  }

  async play(lines: { speaker: Speaker; text: string; gap_ms: number; duration_ms: number }[]) {
    const ctrl = new AbortController();
    this.playback = ctrl;
    const speed = this.deps.speed ?? 1;
    for (const line of lines) {
      await this.clock.sleep((line.gap_ms + line.duration_ms) * speed, ctrl.signal);
      if (ctrl.signal.aborted || this.ended) return;
      this.say(line.speaker, line.text, line.duration_ms, { fromScenario: true });
    }
  }

  async audioStart(): Promise<void> {
    if (this.audio) return;
    const { sttRoutes } = this.deps.runtime;
    if (!sttRoutes.length || !this.deps.tokens) {
      this.deps.send({
        type: "error",
        message: "Speech-to-text is off — ask your admin to connect it.",
      });
      return;
    }
    this.audio = new CustomerAudio({
      routes: sttRoutes,
      tokens: this.deps.tokens,
      clock: this.clock,
      onTurn: (e, t0, pace) => this.turn("customer", e.text, e.start_ms, e.end_ms, t0, { pace }),
      onPartial: (text) =>
        this.deps.send({ type: "partial", speaker: "customer", text: text.slice(0, 2000) }),
      onNotice: (message) => this.deps.send({ type: "notice", message: message.slice(0, 500) }),
      engineConfig:
        this.deps.runtime.bundle.engine_config ?? this.deps.runtime.company.engine_config,
      pace: this.pace,
      paceStep: this.paceStep,
      ...(this.deps.socketFactory ? { socketFactory: this.deps.socketFactory } : {}),
    });
    await this.audio.start();
  }

  audioFrame(pcm: ArrayBuffer): void {
    this.audio?.push(pcm);
  }

  async agentStart(): Promise<void> {
    const { sttRoutes, company } = this.deps.runtime;
    if (this.agent || this.ended || !company.agent_context || !sttRoutes.length) return;
    if (!this.deps.tokens) return;
    const agent = new CustomerAudio({
      routes: sttRoutes,
      tokens: this.deps.tokens,
      clock: this.clock,
      onTurn: (e, t0) => {
        // UX2-15: the customer's echo on the mic is not the agent's voice; turn() drops it.
        if (this.session.isAgentEcho({ startMs: e.start_ms, endMs: e.end_ms, text: e.text }))
          return;
        this.session.onAgentVoice({ startMs: e.start_ms, endMs: e.end_ms, text: e.text });
        this.turn("agent", e.text, e.start_ms, e.end_ms, t0, { echoRecorded: true });
      },
      onPartial: () => {},
      onNotice: () => {}, // the agent's side failing must not alarm the call screen
      engineConfig: this.deps.runtime.bundle.engine_config ?? company.engine_config,
      ...(this.deps.socketFactory ? { socketFactory: this.deps.socketFactory } : {}),
    });
    this.agent = agent;
    await agent.start().catch(() => {
      if (this.agent === agent) this.agent = null;
    });
  }

  agentFrame(pcm: ArrayBuffer): void {
    this.agent?.push(pcm);
  }

  async agentStop(): Promise<void> {
    const agent = this.agent;
    this.agent = null;
    await agent?.stop();
  }

  async audioStop(): Promise<void> {
    const audio = this.audio;
    this.audio = null;
    if (audio?.vendor) this.sttVendorUsed = audio.vendor; // the backup, if the main one failed
    await audio?.stop();
  }

  async end(): Promise<void> {
    if (this.ended) return;
    await Promise.all([this.audioStop(), this.agentStop()]);
    this.ended = true;
    this.playback?.abort();
    this.mergeCtrl?.abort();
    if (this.keepWarm) clearInterval(this.keepWarm);
    const drainTimer = new AbortController();
    await Promise.race([
      this.session.drain().finally(() => drainTimer.abort()),
      this.clock.sleep(9000, drainTimer.signal),
    ]);
    drainTimer.abort();
    this.dwell.flush();
    this.dwell.close();
    this.session.close();
    // R1 (D-159): Regenerate cards and cards never shown (superseded while waiting) stay out.
    const firsts = this.timings
      .filter((t) => !t.regenerated && !t.superseded)
      .map((t) => t.firstDeltaMs)
      .sort((a, b) => a - b);
    const llm = this.timings.find((t) => t.provider && t.provider !== "fake");
    const summary: CallSummary = {
      call_id: this.callId,
      started_at: this.startedAt,
      duration_s: Math.max(1, Math.round((Date.now() - this.startedAt) / 1000)),
      cards: this.timings.length,
      playbook_cards: this.timings.filter((t) => t.source === "playbook").length,
      ai_cards: this.timings.filter((t) => t.source === "ai" || t.source === "backup").length,
      holding_lines: this.timings.filter((t) => t.source === "holding").length,
      escalations: this.escalations,
      p50_ms: percentile(firsts, 0.5),
      p95_ms: percentile(firsts, 0.95),
      stt_vendor: this.sttVendorUsed ?? this.deps.runtime.sttRoutes[0]?.provider ?? "",
      llm_vendor: llm?.provider ?? (this.deps.runtime.mode === "fake" ? "demo" : ""),
      ...(this.deps.runtime.excludeP95Alarm ? { exclude_p95_alarm: true } : {}),
    };
    this.deps.send({ type: "call_ended", call_id: this.callId });
    this.deps.onEnded?.(summary);
  }
}
