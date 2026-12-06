/**
 * What the agent attached to the current call (R10): the Zoho record they picked (never chosen
 * by the app), the structured brief they wrote or edited (T-056), the optional quick note, and
 * opt-in local prior-call matches. Synchronized via `buildContextSources` into `@sotto/engine`'s
 * `ContextEnvelope` (`D-138` / `D-140`), and the brief is saved with the call on the server.
 */
import { type ContextSource, type EngineConfig, isContextSourceEnabled } from "@sotto/engine";
import { useSyncExternalStore } from "react";
import { allDeviceCalls, type DeviceCall } from "../../lib/deviceHistory";
import { logEvent } from "../../lib/obs";
import { enqueue, registerOutboxSender } from "../../lib/outbox";
import { type Brief, saveCallBrief } from "./api";

export type Attached = { kind: "none" } | { kind: "skipped" } | { kind: "attached"; brief: Brief };

export const PREP_FIELDS = [
  "tldr",
  "objective",
  "attendees",
  "pains",
  "competitors",
  "next_step",
] as const;
export type PrepField = (typeof PREP_FIELDS)[number];
export type Prep = Record<PrepField, string>;
const EMPTY_PREP: Prep = {
  tldr: "",
  objective: "",
  attendees: "",
  pains: "",
  competitors: "",
  next_step: "",
};
/** The labels the live prompt sees (data headings, not instructions). */
const PREP_LABEL: Record<PrepField, string> = {
  tldr: "TLDR",
  objective: "Call objective",
  attendees: "Attendees",
  pains: "Pains",
  competitors: "Competitors",
  next_step: "Next step",
};
const PREP_MAX = 400;
const TEXT_MAX = 2000;
const GAME_PLAN_MAX = 1600;

/**
 * `auto`: brief fields filled from the linked Zoho record, with the value filled in (UX-006).
 * `call`: the call the record and brief belong to; null while they wait for the next call
 * (picked on Home, or added before the call starts). SAFE-001.
 */
type State = { crm: Attached; prep: Prep; auto: Partial<Prep>; call: string | null };
const NONE: State = { crm: { kind: "none" }, prep: EMPTY_PREP, auto: {}, call: null };
let state: State = NONE;
/**
 * The call bound last. The call screen binds its call id again every time it opens, and the
 * session keeps an ended call's id until the next call starts, so binding that same id again
 * must change nothing: a meeting picked on Home after the call stays with the next call.
 */
let lastBound: string | null = null;
let gamePlanText = "";
let quickSnapshot: { note: string; priorCalls: boolean } = { note: "", priorCalls: false };
/** UX2-04: holds the Context chat's learned facts (bullet lines), not one typed line. */
const AGENT_NOTE_MAX = 1200;
const listeners = new Set<() => void>();

function notify(): void {
  for (const fn of listeners) fn();
}

function set(next: Partial<State>): void {
  state = { ...state, ...next };
  notify();
}

/**
 * What a linked record fills in before the agent types (UX-006): the meeting title as the
 * objective, its agenda and the open deal as the TLDR, the people as attendees. Zoho's own
 * data only, no added words, so it reads the same in English and Arabic. Pure.
 */
export function prefillFrom(brief: Brief): Partial<Prep> {
  const m = brief.meeting;
  const deal = brief.deals.find((d) => d.name.trim());
  const dealLine = deal ? [deal.name, deal.stage].map((x) => x.trim()).filter(Boolean) : [];
  const fill: Partial<Prep> = {
    objective: m?.title.trim() ?? "",
    tldr: [m?.agenda.trim() ?? "", dealLine.join(" · ")].filter(Boolean).join("\n"),
    attendees: m?.participants.length ? m.participants.join(", ") : (brief.person?.name ?? ""),
  };
  return Object.fromEntries(
    Object.entries(fill)
      .map(([f, v]) => [f, (v ?? "").slice(0, PREP_MAX)])
      .filter(([, v]) => v),
  ) as Partial<Prep>;
}

/** True while a brief field still holds what Zoho filled in (the agent has not changed it). */
export function isPrefilled(s: State, field: PrepField): boolean {
  const auto = s.auto[field];
  return auto !== undefined && s.prep[field] === auto;
}

/**
 * The brief as the agent wrote it: a field still holding Zoho's prefill counts as empty. That
 * data already travels as the Zoho record, so the AI, the coach and the after-call note never
 * get it twice, and Zoho never gets its own data written back as a note (UX-006).
 */
export function agentPrep(s: State): Prep {
  const out = { ...s.prep };
  for (const f of PREP_FIELDS) if (isPrefilled(s, f)) out[f] = "";
  return out;
}

export function attachBrief(brief: Brief): void {
  // Empty fields start from the record; a field the agent already wrote is never replaced.
  const prep = { ...state.prep };
  const auto: Partial<Prep> = {};
  for (const [f, v] of Object.entries(prefillFrom(brief)) as [PrepField, string][]) {
    if (prep[f].trim()) continue;
    prep[f] = v;
    auto[f] = v;
  }
  set({ crm: { kind: "attached", brief }, prep, auto });
}
export const skipCrm = () => set({ crm: { kind: "skipped" } });
/** "Change": unlinks the record and empties the fields it filled that the agent left as they
 * were, so the next record never inherits the last one's attendees (UX-006). */
export const clearCrm = () => {
  const prep = { ...state.prep };
  for (const f of PREP_FIELDS) if (isPrefilled(state, f)) prep[f] = "";
  set({ crm: { kind: "none" }, prep, auto: {} });
};
/** Nothing attached, an empty brief, no quick note or game plan. */
function clearState(): void {
  gamePlanText = "";
  quickSnapshot = { note: "", priorCalls: false };
  set(NONE);
}

/** A new call: nothing attached, an empty brief, and no call bound yet. */
export const resetCall = () => {
  lastBound = null;
  clearState();
};

/**
 * Clear previous call's bound attachments before starting a follow-up call from EndedView,
 * while preserving Home/Prepare pre-call attachments (`state.call === null`).
 */
export function clearBoundCall(): void {
  if (state.call !== null) clearState();
  lastBound = null;
}

export function crmContextKey(): string {
  const crmPart = state.crm.kind === "attached" ? state.crm.brief.text : "";
  const prepPart = PREP_FIELDS.map((f) => state.prep[f]).join("\u0000");
  return `${quickSnapshot.priorCalls ? "1" : "0"}\u0000${crmPart}\u0000${prepPart}`;
}

export function agentNoteSource(now = Date.now()): ContextSource | null {
  const note = quickSnapshot.note.trim();
  if (!note) return null;
  return {
    source_id: "agent_note",
    kind: "agent_note",
    label: "Agent context (chat)",
    content: note,
    priority: 90,
    updated_at: now,
  };
}

export function agentNote(): string {
  return quickSnapshot.note;
}

export function setAgentNote(text: string): void {
  const next = text.slice(0, AGENT_NOTE_MAX);
  if (next === quickSnapshot.note) return;
  quickSnapshot = { ...quickSnapshot, note: next };
  notify();
}

export function priorCallsEnabled(): boolean {
  return quickSnapshot.priorCalls;
}

export function setPriorCallsEnabled(enabled: boolean): void {
  if (enabled === quickSnapshot.priorCalls) return;
  quickSnapshot = { ...quickSnapshot, priorCalls: enabled };
  notify();
}

export function clearAttached(): void {
  resetCall();
}

export function resetAttached(): void {
  resetCall();
}

export function subscribeAttached(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useQuickContext(): { note: string; priorCalls: boolean } {
  return useSyncExternalStore(
    subscribeAttached,
    () => quickSnapshot,
    () => quickSnapshot,
  );
}

export function setGamePlanText(text: string | null | undefined): void {
  gamePlanText = (text ?? "").trim().slice(0, GAME_PLAN_MAX);
}

export function attachedGamePlanText(): string {
  return gamePlanText;
}

/** Picked on the home screen: becomes the next call's brief. */
export function attachForNextCall(brief: Brief): void {
  clearState();
  attachBrief(brief);
}

/**
 * Called with the call screen's call id. A new call keeps what was prepared for it (a meeting
 * picked on Home, or what was added before it started); a record or brief that belongs to
 * another call is dropped, so it never carries into this one (SAFE-001).
 */
export function bindCall(callId: string | null): void {
  if (callId === null || callId === lastBound) return;
  if (state.call !== null) clearState();
  lastBound = callId;
  set({ call: callId });
}
export function setPrep(field: PrepField, value: string): void {
  set({ prep: { ...state.prep, [field]: value.slice(0, PREP_MAX) } });
}

export function attachedBriefText(): string {
  const parts: string[] = [];
  if (state.crm.kind === "attached") parts.push(state.crm.brief.text);
  const prep = agentPrep(state); // an untouched prefill is already in the Zoho text above
  for (const f of PREP_FIELDS) {
    const v = prep[f].trim().replace(/\s+/g, " ");
    if (v) parts.push(`${PREP_LABEL[f]}: ${v}`);
  }
  return parts.join("\n").slice(0, TEXT_MAX);
}

/** UX-009: the name the call is saved under: the linked person, else the meeting or the deal,
 * with the person's company. Null when nothing is linked (History names the call itself). */
export function attachedCallName(): { title: string; company: string } | null {
  if (state.crm.kind !== "attached") return null;
  const b = state.crm.brief;
  const title = (b.person?.name || b.meeting?.title || b.deals[0]?.name || "").trim();
  return title ? { title, company: (b.account?.name ?? "").trim() } : null;
}

export type CallContact = {
  name?: string;
  email?: string;
  phone?: string;
  company?: string;
  zoho_module?: string;
  zoho_id?: string;
};

/** PROD-004 / SAFE-001: per-call Zoho contact snapshot sent with POST /api/v1/usage. */
export function attachedContact(): CallContact | null {
  if (state.crm.kind !== "attached") return null;
  const p = state.crm.brief.person;
  if (!p) return null;
  const company = (state.crm.brief.account?.name ?? "").trim();
  const out: CallContact = {
    ...(p.name?.trim() ? { name: p.name.trim() } : {}),
    ...(p.email?.trim() ? { email: p.email.trim() } : {}),
    ...(p.phone?.trim() ? { phone: p.phone.trim() } : {}),
    ...(company ? { company } : {}),
    ...(p.module ? { zoho_module: p.module } : {}),
    ...(p.id ? { zoho_id: p.id } : {}),
  };
  return Object.keys(out).length ? out : null;
}

registerOutboxSender("call_brief", async (payload) => {
  const { callId, brief } = payload as { callId: string; brief: Record<string, unknown> };
  await saveCallBrief(callId, brief);
});

/** Saves the brief with the call (server, company-scoped). Nothing to save: nothing sent. */
export function saveBriefFor(callId: string): Promise<void> {
  const crm = state.crm.kind === "attached" ? state.crm.brief : null;
  const prep = Object.fromEntries(
    PREP_FIELDS.filter((f) => state.prep[f].trim()).map((f) => [f, state.prep[f].trim()]),
  );
  if (!crm && Object.keys(prep).length === 0) return Promise.resolve();
  const brief = {
    ...prep,
    ...(crm
      ? {
          crm: {
            text: crm.text,
            meeting_id: crm.meeting?.id ?? null,
            // INT-12: the Zoho Deal id for the weekly export (ids only, no text).
            deal_id: crm.deals.find((d) => d.id)?.id ?? null,
            person: crm.person ? { module: crm.person.module, id: crm.person.id } : null,
          },
        }
      : {}),
  };
  return saveCallBrief(callId, brief)
    .then(() => {})
    .catch(() => {
      logEvent("crm.brief", "save_failed", { level: "warn", callId });
      enqueue("call_brief", { callId, brief }, { dedupeKey: `brief:${callId}` });
    });
}

export function useAttachedState(): State {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => state,
    () => state,
  );
}

/**
 * One call's record and brief (SAFE-001). History, the follow-up, the plan and the Zoho rows of
 * a call never take the record of a later call or of a meeting prepared for the next one:
 * another call's state reads as nothing attached.
 */
export function useAttachedStateFor(callId: string | null): State {
  const s = useAttachedState();
  return callId !== null && s.call === callId ? s : NONE;
}

export function useAttachedFor(callId: string | null): Attached {
  return useAttachedStateFor(callId).crm;
}

export type PriorCallQuery = {
  name?: string | null;
  company?: string | null;
  phone?: string | null;
  title?: string | null;
  max?: number;
};

/** Match prior device calls by contact, company, phone, or title against stored local calls. */
export function matchPriorCalls(
  calls: readonly DeviceCall[],
  query?: PriorCallQuery,
): DeviceCall[] {
  const contact = attachedContact();
  const named = attachedCallName();
  const personTitle = state.crm.kind === "attached" ? state.crm.brief.person?.title : "";
  const rawTokens = [
    query?.name ?? contact?.name,
    query?.company ?? contact?.company ?? named?.company,
    query?.phone ?? contact?.phone,
    query?.title ?? named?.title ?? personTitle,
  ];
  const tokens = [
    ...new Set(rawTokens.map((v) => (v ?? "").trim().toLowerCase()).filter((v) => v.length >= 2)),
  ];
  if (tokens.length === 0) return [];
  const cap = query?.max ?? 3;
  return calls
    .filter((call) => {
      const topFields = [
        call.title,
        call.company ?? "",
        call.notes ?? "",
        call.review?.summary ?? "",
      ]
        .join(" ")
        .toLowerCase();
      if (tokens.some((tok) => topFields.includes(tok))) return true;
      for (const e of call.transcript ?? []) {
        if ("text" in e && typeof e.text === "string") {
          const lower = e.text.toLowerCase();
          if (tokens.some((tok) => lower.includes(tok))) return true;
        }
      }
      return false;
    })
    .sort((a, b) => b.started_at - a.started_at)
    .slice(0, cap);
}

/** Build normalized ContextEnvelope sources for CRM, quick agent note, and opt-in prior calls. */
export function buildContextSources(opts?: {
  priorCalls?: readonly DeviceCall[];
  extraSources?: readonly ContextSource[];
  engineConfig?: Pick<EngineConfig, "context_sources"> | null;
  now?: number;
}): ContextSource[] {
  const now = opts?.now ?? Date.now();
  const raw: ContextSource[] = [];

  const crmText = attachedBriefText();
  if (crmText.trim()) {
    raw.push({
      source_id: "crm:zoho",
      kind: "crm:zoho",
      label: "Zoho CRM brief",
      content: crmText,
      priority: 70,
      updated_at: now,
    });
  }

  const note = quickSnapshot.note.trim();
  if (note) {
    raw.push({
      source_id: "agent_note",
      kind: "agent_note",
      label: "Agent context (chat)",
      content: note,
      priority: 90,
      updated_at: now,
    });
  }

  if (quickSnapshot.priorCalls) {
    const matched = matchPriorCalls(opts?.priorCalls ?? allDeviceCalls());
    if (matched.length > 0) {
      const summary = matched
        .map((c) => {
          const date = new Date(c.started_at).toISOString().slice(0, 10);
          const detail = (c.review?.summary || c.notes || "").trim().slice(0, 180);
          const who = [c.title, c.company].filter(Boolean).join(" · ");
          return [date, who, detail].filter(Boolean).join(" — ");
        })
        .join("\n");
      raw.push({
        source_id: "prior_calls",
        kind: "prior_calls",
        label: "Prior local calls",
        content: summary,
        priority: 60,
        updated_at: now,
      });
    }
  }

  if (opts?.extraSources?.length) {
    raw.push(...opts.extraSources);
  }

  const sourceEnabled = (kind: ContextSource["kind"]) => {
    if (typeof isContextSourceEnabled === "function") {
      return isContextSourceEnabled(kind, opts?.engineConfig);
    }
    const map = opts?.engineConfig?.context_sources;
    return !map || !Object.hasOwn(map, kind) ? true : Boolean(map[kind]);
  };

  return raw.filter((s) => sourceEnabled(s.kind));
}
