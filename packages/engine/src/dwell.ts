/**
 * Card dwell (D-159): at a slow pace step a shown card stays at least `min_card_ms` before a card
 * of another customer turn replaces it. Newer cards wait; only the newest waiting card is shown,
 * older waiting ones are dropped. A card of the shown card's own turn (a late answer replacing the
 * holding line, a regenerated card) and the holding line (R2) itself never wait.
 */
import type { CardMessage } from "@sotto/shared";
import type { Clock } from "./types.ts";

export type CardDwellDeps = {
  clock: Clock;
  /** The dwell in force now (the pace step can change during the call). */
  minCardMs: () => number;
  emit: (card: CardMessage) => void;
  /** A card reached the screen; `dwellMs` = how long it waited behind the shown one. */
  onShown?: ((cardId: string, dwellMs: number) => void) | undefined;
  /** A waiting card was replaced by a newer one before it was ever shown. */
  onDropped?: ((cardId: string) => void) | undefined;
};

type Waiting = { cardId: string; turnId: string | null; since: number; messages: CardMessage[] };

export class CardDwell {
  private shown: { cardId: string; turnId: string | null; at: number } | null = null;
  private waiting: Waiting | null = null;
  private readonly dropped = new Set<string>();
  /** Every card already on screen: its later deltas go straight through, never queued again. */
  private readonly everShown = new Set<string>();
  private timer: { ctrl: AbortController } | null = null;
  private closed = false;

  private readonly deps: CardDwellDeps;

  constructor(deps: CardDwellDeps) {
    this.deps = deps;
  }

  push(card: CardMessage): void {
    if (this.dropped.has(card.card_id)) return;
    if (this.everShown.has(card.card_id) || this.closed) {
      this.everShown.add(card.card_id);
      this.deps.emit(card);
      return;
    }
    if (this.waiting?.cardId === card.card_id) {
      this.waiting.messages.push(card);
      return;
    }
    const now = this.deps.clock.now();
    const min = this.deps.minCardMs();
    const shown = this.shown;
    // A newer card of the shown turn (a late answer replacing the holding line, a Regenerate)
    // replaces it at once, keeps the turn's dwell clock and never drops a newer waiting turn.
    if (shown !== null && card.turn_id != null && card.turn_id === shown.turnId) {
      this.shown = { cardId: card.card_id, turnId: shown.turnId, at: shown.at };
      this.everShown.add(card.card_id);
      this.deps.emit(card);
      this.deps.onShown?.(card.card_id, 0);
      return;
    }
    const free = min <= 0 || shown === null || card.type === "holding" || now - shown.at >= min;
    this.dropWaiting();
    if (free) {
      this.show(card.card_id, card.turn_id ?? null, now, [card], 0);
      return;
    }
    this.waiting = {
      cardId: card.card_id,
      turnId: card.turn_id ?? null,
      since: now,
      messages: [card],
    };
    this.schedule((shown as { at: number }).at + min - now);
  }

  /** D-165: the agent dismissed the shown card ("Got it"), so dwell must not delay the next card. */
  release(): void {
    this.cancelTimer();
    this.shown = null;
  }

  /** Shows the waiting card now (the call is ending: nothing stays hidden). */
  flush(): void {
    this.cancelTimer();
    const w = this.waiting;
    if (!w) return;
    this.waiting = null;
    this.show(
      w.cardId,
      w.turnId,
      this.deps.clock.now(),
      w.messages,
      this.deps.clock.now() - w.since,
    );
  }

  /** The call is over: nothing waits any more (a straggler is shown at once, no timer). */
  close(): void {
    this.closed = true;
    this.cancelTimer();
  }

  private show(
    cardId: string,
    turnId: string | null,
    at: number,
    messages: CardMessage[],
    dwellMs: number,
  ): void {
    this.shown = { cardId, turnId, at };
    this.everShown.add(cardId);
    for (const m of messages) this.deps.emit(m);
    this.deps.onShown?.(cardId, Math.max(0, Math.round(dwellMs)));
  }

  private dropWaiting(): void {
    const w = this.waiting;
    if (!w) return;
    this.cancelTimer();
    this.waiting = null;
    this.dropped.add(w.cardId);
    this.deps.onDropped?.(w.cardId);
  }

  private schedule(ms: number): void {
    this.cancelTimer();
    const ctrl = new AbortController();
    this.timer = { ctrl };
    void this.deps.clock.sleep(Math.max(0, ms), ctrl.signal).then(() => {
      if (ctrl.signal.aborted || this.timer?.ctrl !== ctrl) return;
      this.timer = null;
      this.flush();
    });
  }

  private cancelTimer(): void {
    this.timer?.ctrl.abort();
    this.timer = null;
  }
}
