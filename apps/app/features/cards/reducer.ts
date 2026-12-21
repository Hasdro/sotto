/**
 * Card stream reducer (pure): turns card-protocol deltas into the cards the in-call screen shows.
 *
 * Rules (ENGINEERING §4, R1, R2):
 * - Deltas are grouped by `card_id` and ordered by `seq`; a repeated `(card_id, seq)` is ignored.
 * - The first delta of a card renders at once, whatever its seq; later deltas fill in around it.
 * - `done: true` closes a card. Text already shown is never removed; after the close, deltas
 *   numbered above every seq received so far are ignored.
 * - A card's type and source are fixed by its first delta.
 * - Turns are keyed by the card's `turn_id` (the customer turn it answers). Only when it is
 *   absent does the client fall back to counting `turn_end` events. A non-holding card replaces
 *   the holding card of the same turn; a holding card is dropped only when its own turn already
 *   has a real card.
 */
import {
  type CardMessage,
  type CardPresentation,
  type CardSource,
  type CardType,
  resolveCardPresentation,
} from "@sotto/shared";

/** Cards kept per call. Older ones are dropped; the screen shows far fewer. */
export const MAX_CARDS = 50;

export type CardTiming = NonNullable<CardMessage["timing"]>;

export type CardView = {
  id: string;
  callId: string;
  type: CardType;
  source: CardSource;
  presentation?: CardPresentation;
  label: string | null;
  /** All deltas received so far, in seq order. */
  text: string;
  done: boolean;
  /** The turn this card answers: its turn_id, or `n:<count of turn_end events>` without one. */
  turnKey: string;
  /** D-165: the customer turn behind this card; null for agent policy-watch warnings. */
  turnId?: string | null;
  /** Monotonic turn sequence at turn_end so delayed older-turn cards never jump above newer turns. */
  turnSeq?: number;
  /** Client clock (ms) when the first delta arrived. */
  firstSeenAt: number;
  /** Client-side delay from the turn_end that opened this turn to the first delta, if known. */
  shownAfterMs: number | null;
  timing: CardTiming | null;
  /** seq → delta. */
  chunks: Readonly<Record<number, string>>;
  /** seq of the message that closed the card. */
  doneSeq: number | null;
  /** D-165: true while this card is currently held on screen. */
  held?: boolean;
  /** D-165: true while held and the customer has spoken more since it appeared. */
  customerSaidMore?: boolean;
  /** D-165: true once the agent has ticked "Got it" for this card. */
  acknowledged?: boolean;
};

export type CardsState = {
  /** Card ids, newest first. */
  order: readonly string[];
  byId: Readonly<Record<string, CardView>>;
  /** Number of turn_end events seen. */
  turn: number;
  /** Client clock of the last turn_end. */
  turnEndedAt: number | null;
  /** Client clock of each turn_end that carried a turn_id. */
  turnEnds: Readonly<Record<string, number>>;
  /** Monotonic turn sequence of each turn_end that carried a turn_id. */
  turnSeqs: Readonly<Record<string, number>>;
  /** Ids replaced or evicted; late deltas for them are ignored. */
  retired: Readonly<Record<string, true>>;
  /** D-165: id of the card currently held on screen, if any. */
  heldCardId: string | null;
  /** D-165: whether the customer said more while `heldCardId` was held. */
  customerSaidMore: boolean;
  /** D-165: card ids the agent has already acknowledged with "Got it". */
  acknowledgedIds: Readonly<Record<string, true>>;
};

export type CardsAction =
  | { type: "card"; card: CardMessage; now: number }
  | { type: "turn_end"; now: number; turnId?: string | null }
  | { type: "card_hold"; cardId: string; held: boolean; customerSaidMore: boolean }
  | { type: "got_it"; cardId: string }
  | { type: "reset" };

export const initialCardsState: CardsState = {
  order: [],
  byId: {},
  turn: 0,
  turnEndedAt: null,
  turnEnds: {},
  turnSeqs: {},
  retired: {},
  heldCardId: null,
  customerSaidMore: false,
  acknowledgedIds: {},
};

/** turn_end times kept per call; older ones are dropped. */
const MAX_TURN_ENDS = 100;

function joinChunks(chunks: Readonly<Record<number, string>>): string {
  return Object.keys(chunks)
    .map(Number)
    .sort((a, b) => a - b)
    .map((seq) => chunks[seq])
    .join("");
}

function isHolding(card: { type: CardType; source: CardSource }): boolean {
  return card.type === "holding" || card.source === "holding";
}

export function cardsReducer(state: CardsState, action: CardsAction): CardsState {
  switch (action.type) {
    case "reset":
      return initialCardsState;
    case "turn_end": {
      const nextTurn = state.turn + 1;
      let turnEnds = state.turnEnds;
      let turnSeqs = state.turnSeqs;
      if (action.turnId) {
        const kept = Object.entries(turnEnds).slice(-(MAX_TURN_ENDS - 1));
        turnEnds = { ...Object.fromEntries(kept), [action.turnId]: action.now };
        const keptSeqs = Object.entries(turnSeqs).slice(-(MAX_TURN_ENDS - 1));
        turnSeqs = { ...Object.fromEntries(keptSeqs), [action.turnId]: nextTurn };
      }
      return { ...state, turn: nextTurn, turnEndedAt: action.now, turnEnds, turnSeqs };
    }
    case "card":
      return applyCard(state, action.card, action.now);
    case "card_hold": {
      if (action.held) {
        if (state.acknowledgedIds[action.cardId]) return state;
        if (
          state.heldCardId === action.cardId &&
          state.customerSaidMore === action.customerSaidMore
        ) {
          return state;
        }
        return {
          ...state,
          heldCardId: action.cardId,
          customerSaidMore: action.customerSaidMore,
        };
      }
      if (state.heldCardId !== action.cardId) return state;
      return { ...state, heldCardId: null, customerSaidMore: false };
    }
    case "got_it": {
      const acknowledgedIds = state.acknowledgedIds[action.cardId]
        ? state.acknowledgedIds
        : { ...state.acknowledgedIds, [action.cardId]: true as const };
      if (state.heldCardId === action.cardId) {
        return {
          ...state,
          acknowledgedIds,
          heldCardId: null,
          customerSaidMore: false,
        };
      }
      return acknowledgedIds === state.acknowledgedIds ? state : { ...state, acknowledgedIds };
    }
  }
}

function applyCard(state: CardsState, msg: CardMessage, now: number): CardsState {
  if (state.retired[msg.card_id]) return state;
  const existing = state.byId[msg.card_id];
  return existing ? updateCard(state, existing, msg) : openCard(state, msg, now);
}

function turnKeyOf(state: CardsState, msg: CardMessage): string {
  return msg.turn_id ?? `n:${state.turn}`;
}

function shownAfter(state: CardsState, msg: CardMessage, now: number): number | null {
  const own = msg.timing?.first_token_ms ?? null;
  let seen: number | null;
  if (msg.turn_id) {
    const at = state.turnEnds[msg.turn_id];
    seen = at === undefined ? null : Math.max(0, now - at);
  } else {
    seen =
      state.turnEndedAt !== null && state.turn > 0 ? Math.max(0, now - state.turnEndedAt) : null;
  }
  // The card's own timing counts from the end of speech (R1); the client gap adds any network
  // delay. On-device calls make the client gap ~0, so take whichever is longer.
  if (seen === null) return null;
  return own === null ? seen : Math.max(seen, own);
}

function openCard(state: CardsState, msg: CardMessage, now: number): CardsState {
  const turnKey = turnKeyOf(state, msg);
  const turnCards = state.order
    .map((id) => state.byId[id])
    .filter((c): c is CardView => c !== undefined && c.turnKey === turnKey);

  if (isHolding(msg) && turnCards.some((c) => !isHolding(c))) {
    // The real answer already arrived for this turn; a late holding line would only distract.
    return { ...state, retired: { ...state.retired, [msg.card_id]: true } };
  }

  const cardTurnSeq =
    msg.turn_id && state.turnSeqs[msg.turn_id] !== undefined
      ? (state.turnSeqs[msg.turn_id] as number)
      : state.turn;

  const card: CardView = {
    id: msg.card_id,
    callId: msg.call_id,
    type: msg.type,
    source: msg.source,
    presentation: resolveCardPresentation(msg),
    label: msg.label ?? null,
    text: msg.delta,
    done: msg.done,
    turnKey,
    turnId: msg.turn_id ?? null,
    turnSeq: cardTurnSeq,
    firstSeenAt: now,
    shownAfterMs: shownAfter(state, msg, now),
    timing: msg.timing ?? null,
    chunks: { [msg.seq]: msg.delta },
    doneSeq: msg.done ? msg.seq : null,
  };

  const replaced = isHolding(card)
    ? new Set<string>()
    : new Set(turnCards.filter(isHolding).map((c) => c.id));

  const remaining = state.order.filter((id) => !replaced.has(id));
  const insertAt = remaining.findIndex((id) => (state.byId[id]?.turnSeq ?? 0) <= cardTurnSeq);
  let order =
    insertAt === -1
      ? [...remaining, card.id]
      : [...remaining.slice(0, insertAt), card.id, ...remaining.slice(insertAt)];
  const evicted = order.slice(MAX_CARDS);
  order = order.slice(0, MAX_CARDS);

  const byId: Record<string, CardView> = { ...state.byId, [card.id]: card };
  const retired: Record<string, true> = { ...state.retired };
  for (const id of [...replaced, ...evicted]) {
    delete byId[id];
    retired[id] = true;
  }
  let heldCardId = state.heldCardId;
  let customerSaidMore = state.customerSaidMore;
  // The engine holds every card of a customer turn (any type); an agent policy-watch warning has
  // no turn and is never held (R4, D-165). `card_hold` from the engine confirms either way.
  if (msg.turn_id) {
    const replacedHeld = state.heldCardId !== null && replaced.has(state.heldCardId);
    heldCardId = card.id;
    customerSaidMore = replacedHeld ? state.customerSaidMore : false;
  }
  if (heldCardId !== null && (replaced.has(heldCardId) || evicted.includes(heldCardId))) {
    heldCardId = null;
    customerSaidMore = false;
  }
  return { ...state, order, byId, retired, heldCardId, customerSaidMore };
}

function updateCard(state: CardsState, card: CardView, msg: CardMessage): CardsState {
  if (msg.seq in card.chunks) return state; // duplicate (card_id, seq)
  if (card.doneSeq !== null && msg.seq > card.doneSeq) return state; // after the close
  const chunks: Record<number, string> = { ...card.chunks, [msg.seq]: msg.delta };
  // The close is at the highest seq seen, so a short `done` never removes text already shown.
  const doneSeq = msg.done ? Math.max(...Object.keys(chunks).map(Number)) : card.doneSeq;
  const next: CardView = {
    ...card,
    presentation: msg.presentation ?? card.presentation,
    label: msg.label ?? card.label,
    timing: msg.timing ?? card.timing,
    chunks,
    text: joinChunks(chunks),
    done: card.done || msg.done,
    doneSeq,
  };
  return { ...state, byId: { ...state.byId, [card.id]: next } };
}

/** Cards newest first. */
export function selectCards(state: CardsState): CardView[] {
  return state.order
    .map((id) => state.byId[id])
    .filter((c): c is CardView => c !== undefined)
    .map((c) => ({
      ...c,
      held: state.heldCardId === c.id,
      customerSaidMore: state.heldCardId === c.id && state.customerSaidMore,
      acknowledged: Boolean(state.acknowledgedIds[c.id]),
    }));
}
