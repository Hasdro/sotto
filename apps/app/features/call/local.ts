/**
 * Calls on this device (D-022): the client engine answers the demo protocol locally, so the call
 * screen works exactly as with the D-020 server socket. The management server only mints a
 * short-lived speech-to-text token at microphone start and receives the call's numbers at the end.
 */
import {
  buildRuntime,
  type CallBundle,
  type CallSummary,
  ContextEnvelope,
  isContextSourceEnabled,
  LocalCallBridge,
  reviewCall,
  type SttToken,
} from "@sotto/engine";
import {
  type CardPresentation,
  DemoClientMessage as DemoClientSchema,
  type DemoServerMessage,
  parseDemoServerMessage,
} from "@sotto/shared";
import { Platform } from "react-native";
import { callNotes } from "../../lib/callNotes";
import { type CallSource, callSource } from "../../lib/callSource";
import { CloudError, cloudApi, cloudState, setCallLive } from "../../lib/cloud";
import {
  type DeviceEntry,
  markReviewing,
  saveDeviceCall,
  setDeviceReview,
} from "../../lib/deviceHistory";
import { makeProxyFactory } from "../../lib/llmProxy";
import {
  agentNote,
  agentNoteSource,
  attachedBriefText,
  attachedCallName,
  attachedContact,
  attachedGamePlanText,
  buildContextSources,
  clearBoundCall,
  crmContextKey,
  saveBriefFor,
  subscribeAttached,
} from "../crm/attached";
import { stateOf } from "../flags/catalog";
import { learnAfterCall } from "../learning/learn";
// D-158: the selling vertical picked at call start (or switched mid-call).
import { selectedVerticalForCall } from "../verticals/selection";
import type { Bridge, BridgeHandlers } from "./bridge";
import { contextChatLog } from "./contextChat";
import { isPracticeId, practiceRun, practiceScenario, setPracticeRun } from "./practice";

/** Call review is a flagged feature (D-028): when it is not available the transcript never goes
 * to the after-call model at all (D-036). */
export function reviewAllowed(): boolean {
  const s = cloudState();
  return s.status !== "signed_in" || stateOf(s.me.features, "call_review").state === "available";
}

export function connectLocal(bundle: CallBundle, handlers: BridgeHandlers): Bridge {
  handlers.onStatus("connecting");
  const blocked = bundle.plan && !bundle.plan.can_call ? bundle.plan : null;
  let transcript: DeviceEntry[] = [];
  const escalations: string[] = [];
  let startedAt = Date.now();
  let source: CallSource = "computer";
  const cardText = new Map<string, string>();
  const cardPresentation = new Map<string, CardPresentation>();
  // React Native's built-in fetch cannot stream a response; Expo's can (cards word by word).
  const fetchFn =
    Platform.OS === "web" ? undefined : (require("expo/fetch") as { fetch: typeof fetch }).fetch;
  // D-073: the practice script plays on the same engine; the hello list never offers it, so a
  // real account still shows the listen screen (call.tsx decides from `bundle.practice`).
  const practice = practiceScenario(bundle);
  // SEC-01/06: cloud models run through the server proxy, bound to the running call. The gate
  // settles once the server accepted the call; nothing is sent to STT or the proxy before then.
  let proxyCallId: string | undefined;
  let startGate: Promise<void> = Promise.resolve();
  const runtime = buildRuntime(
    practice ? { ...bundle, scenarios: [...bundle.scenarios, practice] } : bundle,
    undefined,
    fetchFn,
    makeProxyFactory({ callId: () => proxyCallId, ready: () => startGate, fetchFn }),
  );
  let lastPriorKey = typeof crmContextKey === "function" ? crmContextKey() : "";
  let lastNote = typeof agentNote === "function" ? agentNote() : "";

  const readSources = () =>
    typeof buildContextSources === "function"
      ? buildContextSources({ engineConfig: bundle.engine_config })
      : [];
  const envelope =
    typeof ContextEnvelope === "function"
      ? new ContextEnvelope({
          company: runtime.company,
          engineConfig: bundle.engine_config,
          sources: readSources(),
        })
      : undefined;
  const syncEnvelope = () => {
    if (!envelope) return;
    for (const id of ["crm:zoho", "agent_note", "prior_calls"] as const) {
      envelope.remove(id);
    }
    for (const src of readSources()) {
      envelope.upsert(src);
    }
    if (typeof crmContextKey === "function") lastPriorKey = crmContextKey();
    if (typeof agentNote === "function") lastNote = agentNote();
  };
  const syncAttachedUpdate = () => {
    if (!envelope) return;
    const nextPriorKey = typeof crmContextKey === "function" ? crmContextKey() : lastPriorKey;
    const nextNote = typeof agentNote === "function" ? agentNote() : lastNote;
    if (nextPriorKey !== lastPriorKey) {
      syncEnvelope();
      return;
    }
    if (nextNote !== lastNote) {
      lastNote = nextNote;
      envelope.remove("agent_note");
      const noteSrc = typeof agentNoteSource === "function" ? agentNoteSource() : null;
      const enabled =
        typeof isContextSourceEnabled === "function"
          ? isContextSourceEnabled("agent_note", bundle.engine_config)
          : bundle.engine_config?.context_sources?.agent_note !== false;
      if (noteSrc && enabled) {
        envelope.upsert(noteSrc);
      }
    }
  };
  const unsubscribeAttached =
    typeof subscribeAttached === "function" ? subscribeAttached(syncAttachedUpdate) : () => {};

  const emit = (raw: DemoServerMessage) => {
    let msg: DemoServerMessage;
    try {
      msg = parseDemoServerMessage(raw);
    } catch (err) {
      console.warn("[engine] dropped an invalid message", err);
      return;
    }
    if (msg.type === "hello") {
      msg = { ...msg, scenarios: msg.scenarios.filter((x) => !isPracticeId(x.id)) };
    }
    // No "sent to your manager" toast on a practice call: nothing was sent.
    if (msg.type === "escalation" && practiceRun()) return;
    remember(msg);
    handlers.onMessage(msg);
    if (msg.type === "call_started") {
      setCallLive(true);
      // Practice calls stay out of calls/start and minutes billing, but pass a `practice-` id to
      // the server proxy so practice live cards work under a dedicated per-user rate limit and
      // full LLM token metering (D-150).
      proxyCallId = practiceRun() ? `practice-${msg.call_id}` : msg.call_id;
      startGate = practiceRun() ? Promise.resolve() : registerStart(msg.call_id);
      startGate.catch(() => {}); // the refusal is shown by registerStart; requests re-throw it
    }
  };
  // The server notes when the call began (minutes are capped by its own clock) and can refuse it
  // (plan ended, not approved, feature off). Any refusal ends the call; only "server unreachable"
  // (status 0) lets it go on, as the proxy then fails visibly on its own.
  const registerStart = async (callId: string): Promise<void> => {
    try {
      await cloudApi("/api/v1/calls/start", { method: "POST", body: { call_id: callId } });
    } catch (err) {
      if (!(err instanceof CloudError) || err.status === 0) return;
      if (err.status === 402 || err.status === 403) {
        emit({ type: "notice", message: `Calls are paused: ${err.message}. Ask your admin.` });
      } else {
        emit({ type: "error", message: `The call could not start: ${err.message}` });
      }
      bridge.handle({ type: "end" });
      throw err;
    }
  };
  const remember = (msg: DemoServerMessage) => {
    if (msg.type === "call_started") {
      source = callSource() ?? "computer";
      transcript = [];
      cardText.clear();
      cardPresentation.clear();
      startedAt = Date.now();
    } else if (msg.type === "transcript") {
      transcript.push({ kind: "line", speaker: msg.speaker, text: msg.text, at_ms: msg.at_ms });
    } else if (msg.type === "escalation") {
      transcript.push({ kind: "escalation", text: msg.question, at_ms: Date.now() - startedAt });
    } else if (msg.type === "card") {
      const c = msg.card;
      const text = (cardText.get(c.card_id) ?? "") + c.delta;
      if (c.presentation) cardPresentation.set(c.card_id, c.presentation);
      if (c.done) {
        cardText.delete(c.card_id);
        const presentation = c.presentation ?? cardPresentation.get(c.card_id);
        cardPresentation.delete(c.card_id);
        if (text.trim()) {
          transcript.push({
            kind: "card",
            type: c.type,
            source: c.source,
            ...(presentation ? { presentation } : {}),
            id: c.card_id,
            text: text.trim(),
            at_ms: Date.now() - startedAt,
          });
        }
      } else cardText.set(c.card_id, text);
    }
  };
  const ended = (s: CallSummary) => {
    setCallLive(false);
    // Practice (D-073): no History, no brief, no review, no learning, no usage report.
    if (practiceRun()) return;
    void saveBriefFor(s.call_id); // T-056: the brief is kept with the call (server, org-scoped)
    // UX-009: the linked Zoho name; "" lets History name it in the reader's language and clock.
    const named = attachedCallName();
    saveDeviceCall({
      id: s.call_id,
      started_at: s.started_at,
      ended_at: Date.now(),
      title: named?.title ?? "",
      ...(named?.company ? { company: named.company } : {}),
      mode: runtime.mode,
      cards: s.cards,
      p50_ms: s.p50_ms,
      p95_ms: s.p95_ms,
      source,
      notes: callNotes(true),
      ...(contextChatLog().length ? { context_chat: contextChatLog() } : {}),
      transcript: transcript.slice(-500),
    });
    // The review runs after the call, on the summary model; the screens show it when it lands.
    const lines = transcript.flatMap((e) =>
      e.kind === "line" ? [{ speaker: e.speaker, text: e.text }] : [],
    );
    // R11 + Slice 7: auto post-call quality/intelligence analysis + style memory without MIN_RATINGS = 3.
    const knownNames = [attachedContact()?.name, named?.title, named?.company].filter(
      (v): v is string => Boolean(v?.trim()),
    );
    const learn = (summary: string) =>
      void learnAfterCall({
        callId: s.call_id,
        router: runtime.router,
        bundle,
        transcript,
        summary,
        brief: attachedBriefText(),
        now: Date.now(),
        durationS: s.duration_s,
        isPractice: practiceRun(),
        knownNames,
        escalations: [...escalations],
      });
    if (reviewAllowed()) review(s.call_id, lines, learn);
    else learn("");
    const contact = attachedContact();
    void cloudApi("/api/v1/usage", {
      method: "POST",
      body: {
        ...s,
        source,
        ...(named?.title ? { title: named.title } : {}),
        ...(contact ? { contact } : {}),
      },
    }).catch((err) => console.warn("[engine] usage not reported", err));
  };
  const review = (
    callId: string,
    lines: { speaker: "customer" | "agent"; text: string }[],
    then: (summary: string) => void,
  ) => {
    markReviewing(callId);
    void reviewCall({
      router: runtime.router,
      prompt: bundle.prompts.review,
      company: runtime.company,
      lines,
      now: Date.now(),
    }).then((result) => {
      setDeviceReview(callId, result);
      then(result?.summary ?? "");
      // Reports (owner, 22 Oct): only the numbers go to the server, never the summary or tips.
      if (result) {
        const { scores, success, sentiment } = result;
        void cloudApi(`/api/v1/calls/${encodeURIComponent(callId)}/review`, {
          method: "POST",
          body: { scores, success, sentiment },
        }).catch(() => {}); // the usage report may not have landed yet: Reports just lack it
      }
    });
  };
  const bridge = new LocalCallBridge({
    runtime,
    send: emit,
    tokens: async (vendor) => {
      await startGate;
      return cloudApi<SttToken>(`/api/v1/stt-token/${encodeURIComponent(vendor)}`, {
        method: "POST",
        timeoutMs: 2500,
      });
    },
    onEscalation: (e) => {
      if (practiceRun()) return; // a practice question never reaches the manager
      escalations.push(e.question);
      void cloudApi("/api/v1/escalations", {
        method: "POST",
        body: { question: e.question, transcript_excerpt: e.transcriptExcerpt, call_id: e.callId },
      }).catch((err) => console.warn("[engine] escalation not sent", err));
    },
    onEnded: ended,
    onCallState: (callState) => handlers.onCallState?.(callState),
    ...(envelope ? { contextEnvelope: envelope } : {}),
    crmBrief: attachedBriefText, // R10: the record the agent attached in the context rail
    gamePlan: attachedGamePlanText, // B2: saved prep game plan for the live suggest prompt
    vertical: selectedVerticalForCall, // D-158: read per turn, so a switch counts next card
  });
  if (blocked) {
    emit({
      type: "notice",
      message: `Calls are paused: ${blocked.blocked_reason ?? blocked.status}. Ask your admin.`,
    });
  }
  return {
    send(msg) {
      const parsed = DemoClientSchema.safeParse(msg);
      if (!parsed.success) return false;
      if (blocked && msg.type !== "end") {
        emit({
          type: "error",
          message: `calls are paused (${blocked.blocked_reason ?? blocked.status})`,
        });
        return false;
      }
      // Set before the engine sees the start, so its first messages already know.
      if (parsed.data.type === "start") {
        if (typeof clearBoundCall === "function") clearBoundCall();
        syncEnvelope();
        setPracticeRun(isPracticeId(parsed.data.scenario_id));
      }
      bridge.handle(parsed.data);
      return true;
    },
    sendAudio(pcm) {
      bridge.audio(pcm);
      return true;
    },
    agent: {
      start: () => bridge.agentStart(),
      push: (pcm) => bridge.agentAudio(pcm),
      stop: () => bridge.agentStop(),
    },
    close() {
      unsubscribeAttached();
      setCallLive(false);
      bridge.close();
    },
  };
}
