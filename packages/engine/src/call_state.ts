/**
 * Asynchronous running call-state summary (C5, Slice 4), ported from
 * sotto_worker/pipeline/call_state.py.
 *
 * Rewritten after customer turns by `call_state` (`P2_BACKGROUND`), capped at 120 words, and
 * NEVER awaited on the 1.5 s live-card path (0 ms added to card latency).
 */
import { renderPrompt, splitTurn, stripTurnMarker } from "./prompts.ts";
import type { ModelRouter } from "./router.ts";
import { enforceWordLimit } from "./turns.ts";
import { type Clock, type PromptRecord, realClock } from "./types.ts";

export const MAX_STATE_WORDS = 120;
export const CALL_STATE_TIMEOUT_MS = 5000;

export type CallStateUpdaterOpts = {
  callId: string;
  router: ModelRouter;
  prompt?: PromptRecord | undefined;
  clock?: Clock | undefined;
  onUpdate?: ((state: string) => unknown) | undefined;
  timeoutMs?: number | undefined;
};

/** Maintains a <= 120-word running qualification state of the call in the background. */
export class CallStateUpdater {
  readonly callId: string;
  private readonly router: ModelRouter;
  private readonly prompt: PromptRecord | undefined;
  private readonly clock: Clock;
  private readonly onUpdate: ((state: string) => unknown) | undefined;
  private readonly timeoutMs: number;
  private state = "";
  private running: Promise<void> | null = null;
  private activeCtrl: AbortController | null = null;
  private pendingTranscript: string | null = null;
  private closed = false;

  constructor(opts: CallStateUpdaterOpts) {
    this.callId = opts.callId;
    this.router = opts.router;
    this.prompt = opts.prompt;
    this.clock = opts.clock ?? realClock;
    this.onUpdate = opts.onUpdate;
    this.timeoutMs = opts.timeoutMs ?? CALL_STATE_TIMEOUT_MS;
  }

  /** Latest finished call state (empty string before the first update completes). */
  get current(): string {
    return this.state;
  }

  /** Fire-and-forget update. Coalesces to the latest transcript if one is running. */
  scheduleUpdate(transcriptLast60s: string): void {
    if (this.closed || !this.prompt || !transcriptLast60s.trim()) return;
    if (!this.router.hasRoute("call_state")) return;
    if (this.running !== null) {
      this.pendingTranscript = transcriptLast60s;
      return;
    }
    this.launch(transcriptLast60s);
  }

  private launch(transcriptLast60s: string): void {
    const task = this.run(transcriptLast60s).finally(() => {
      if (this.running === task) this.running = null;
      const next = this.closed ? null : this.pendingTranscript;
      this.pendingTranscript = null;
      if (next) this.launch(next);
    });
    this.running = task;
  }

  private async run(transcriptLast60s: string): Promise<void> {
    if (!this.prompt || this.closed) return;
    const ctrl = new AbortController();
    this.activeCtrl = ctrl;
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
        "call.state_previous": stripTurnMarker(this.state) || "(none yet)",
        "transcript.last_60s": stripTurnMarker(transcriptLast60s),
      });
      const { system, user } = splitTurn(rendered);
      let raw = "";
      for await (const chunk of this.router.stream(
        "call_state",
        {
          system,
          messages: [{ role: "user", content: user }],
          max_tokens: 220,
          temperature: 0.1,
          cacheable_prefix: system,
          settings: {},
        },
        {
          t0: this.clock.now(),
          priority: "P2_BACKGROUND",
          signal: ctrl.signal,
        },
      )) {
        raw += chunk;
      }
      const trimmed = raw.trim();
      if (!timedOut && !this.closed && trimmed) {
        const limited = enforceWordLimit(trimmed, MAX_STATE_WORDS).text;
        if (limited) {
          this.state = limited;
          await this.onUpdate?.(this.state);
        }
      }
    } catch {
      // Never fail or overwrite confirmed state if the background update fails or sheds.
    } finally {
      timerCtrl.abort();
      await timer;
      if (this.activeCtrl === ctrl) this.activeCtrl = null;
    }
  }

  async drain(): Promise<void> {
    while (this.running !== null) {
      await this.running;
    }
  }

  close(): void {
    this.closed = true;
    this.pendingTranscript = null;
    this.activeCtrl?.abort();
  }
}
