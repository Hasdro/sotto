/**
 * The Context chat of one call (UX2-04, D-143): what the agent typed, what the app answered, and
 * the facts it learned. Learned facts reach the live call through the `agent_note` context
 * source (`setAgentNote`, features/crm/attached.ts), which `local.ts` re-sends into the live
 * ContextEnvelope; after-call notes go to `lib/callNotes.ts` for the post-call wizard.
 *
 * Per call: a chat typed before the call carries into it; a new call after another starts an
 * empty chat (same rule as the attached brief, SAFE-001). The log is saved with the call on this
 * device (`contextChatLog`, read by local.ts at the end of the call).
 */
import type { ContextIntakeResult } from "@sotto/engine";
import { useSyncExternalStore } from "react";
import { callNotes, setCallNotes } from "../../lib/callNotes";
import { setAgentNote } from "../crm/attached";

export type ContextChatEntry = {
  id: string;
  role: "assistant" | "user";
  text: string;
  /** Facts this confirmation added to the call context (Undo removes them). */
  facts?: string[];
  undone?: boolean;
};

type State = {
  call: string | null;
  entries: ContextChatEntry[];
  busy: boolean;
};

const EMPTY: State = { call: null, entries: [], busy: false };
let state: State = EMPTY;
let seq = 0;
const listeners = new Set<() => void>();

function set(next: Partial<State>): void {
  state = { ...state, ...next };
  for (const fn of listeners) fn();
}

const nextId = () => {
  seq += 1;
  return `m${seq}`;
};

/** Every fact still in use, oldest first, without duplicates. */
export function learnedFacts(entries: readonly ContextChatEntry[] = state.entries): string[] {
  const out: string[] = [];
  for (const e of entries) {
    if (e.undone) continue;
    for (const f of e.facts ?? []) if (!out.includes(f)) out.push(f);
  }
  return out;
}

/** The facts as the agent note the live prompt reads (one bullet line each). */
function pushFacts(): void {
  setAgentNote(
    learnedFacts()
      .map((f) => `• ${f}`)
      .join("\n"),
  );
}

/** Called with the call screen's call id (same rule as `bindCall`). */
export function bindContextChat(callId: string | null): void {
  if (callId === null || callId === state.call) return;
  if (state.call === null) {
    set({ call: callId });
    if (learnedFacts().length) pushFacts();
    return;
  }
  set({ ...EMPTY, call: callId });
}

export function resetContextChat(): void {
  state = EMPTY;
  for (const fn of listeners) fn();
}

export function addUserMessage(text: string): void {
  set({ entries: [...state.entries, { id: nextId(), role: "user", text }], busy: true });
}

export type ReplyCopy = {
  added: (facts: string[], reply?: string) => string;
  noteSaved: (note: string, reply?: string) => string;
  reply: (reply: string, followUp: string | null) => string;
  off: string;
};

/** Combines a natural reply and optional follow-up without duplicating questions or scolding. */
export function formatChatReply(reply: string, followUp: string | null, fallback: string): string {
  const r = reply.trim();
  const f = followUp?.trim() || "";
  if (r && f) {
    if (r.toLowerCase().includes(f.toLowerCase()) || /[?؟]$/.test(r)) return r;
    return `${r} ${f}`;
  }
  if (r) return r;
  if (f) return f;
  return fallback;
}

/**
 * Applies one evaluated message: useful facts go into the call context (unless the company
 * switched the agent note source off), an after-call note into the call's notes, and natural
 * chat or unclear replies appear without polluting live call context.
 */
export function applyIntake(
  result: ContextIntakeResult,
  copy: ReplyCopy,
  opts: { agentNoteEnabled: boolean },
): void {
  let entry: ContextChatEntry;
  if (result.kind === "context" && result.facts.length) {
    entry = opts.agentNoteEnabled
      ? {
          id: nextId(),
          role: "assistant",
          text: copy.added(result.facts, result.reply),
          facts: result.facts,
        }
      : { id: nextId(), role: "assistant", text: copy.off };
  } else if (result.kind === "after_call_note" && result.note) {
    const prev = callNotes().trim();
    setCallNotes(prev ? `${prev}\n${result.note}` : result.note);
    entry = { id: nextId(), role: "assistant", text: copy.noteSaved(result.note, result.reply) };
  } else {
    entry = { id: nextId(), role: "assistant", text: copy.reply(result.reply, result.follow_up) };
  }
  set({ entries: [...state.entries, entry], busy: false });
  if (entry.facts) pushFacts();
}

/** Undo one confirmation: its facts leave the call context. */
export function undoEntry(id: string, removedText: string): void {
  const target = state.entries.find((e) => e.id === id);
  if (!target?.facts || target.undone) return;
  set({
    entries: [
      ...state.entries.map((e) => (e.id === id ? { ...e, undone: true } : e)),
      { id: nextId(), role: "assistant", text: removedText },
    ],
  });
  pushFacts();
}

/** The chat as saved with the call (History shows it read-only). */
export function contextChatLog(): { id: string; role: "assistant" | "user"; text: string }[] {
  return state.entries.map(({ id, role, text }) => ({ id, role, text }));
}

export function useContextChat(): State {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => state,
    () => state,
  );
}
