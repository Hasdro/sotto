/**
 * In-call screen (R1, R2, R4): the hero of the product.
 *
 * Signed in to a Sotto server (D-022), the call runs on this device and listens to the customer:
 * the computer's sound (Zoom, Google Meet, softphones) or the microphone (D-024). Development
 * builds without a server use the local demo bridge (D-013); `?mock=1` (development only) replays
 * a canned call so the screen can be reviewed without the worker (mock-stream.ts).
 * `/call?practice=1` (D-073) offers the neutral practice script in any account: labelled
 * "Practice", never saved, rated or uploaded (features/call/practice.ts).
 */
import {
  EmptyState,
  layout,
  motion,
  Screen,
  Sheet,
  space,
  Tabs,
  Toast,
  useReduceMotion,
  useTheme,
} from "@sotto/ui";
import { useLocalSearchParams } from "expo-router";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Animated, Platform, ScrollView, StyleSheet, View } from "react-native";
import { useFeature } from "../components/FeatureGate";
import { SafeBoundary } from "../components/SafeBoundary";
import { useSharedCall } from "../features/call/CallSessionProvider";
import { useCallApp } from "../features/call/callApp";
import { AudioCheck } from "../features/call/components/AudioCheck";
import { CallHeader } from "../features/call/components/CallHeader";
import { CardStack } from "../features/call/components/CardStack";
import { Composer, type MicControl } from "../features/call/components/Composer";
import { ConfirmEnd } from "../features/call/components/ConfirmEnd";
import { ContextChat } from "../features/call/components/ContextChat";
import { EndedView, endedWizardShown } from "../features/call/components/EndedView";
import { IdleWorkspace } from "../features/call/components/IdleWorkspace";
import { ListenBar } from "../features/call/components/ListenBar";
import { PhoneCallsLater } from "../features/call/components/ListenStart";
import { PracticeStart } from "../features/call/components/PracticeStart";
import { ScenarioPicker } from "../features/call/components/ScenarioPicker";
import { TalkMeter } from "../features/call/components/TalkMeter";
import { TranscriptPane } from "../features/call/components/TranscriptPane";
import { bindContextChat } from "../features/call/contextChat";
import { demoEnabled } from "../features/call/devGate";
import { computerAudioAvailable } from "../features/call/mic";
import { practiceScenario, usePracticeRun } from "../features/call/practice";
import { useCallText } from "../features/call/strings";
import { type CallSession, useCallSession } from "../features/call/useCallSession";
import { selectCards } from "../features/cards/reducer";
import {
  bindCall,
  clearBoundCall,
  useAttachedFor,
  useAttachedState,
} from "../features/crm/attached";
import { mockLookup, mockPerform } from "../features/crm/mock";
import { useEscalations } from "../features/escalations/store";
import { desktop } from "../lib/desktop";
import { useI18n } from "../lib/locale";
import { prefs, setPrefs, usePrefs } from "../lib/prefs";
import { useIsWide } from "../lib/responsive";
import { useCloud } from "../lib/useCloud";

export default function CallScreen() {
  // demoEnabled() is constant for the life of the build, so the hook order never changes.
  return demoEnabled() ? <DemoCallScreen /> : <NotInThisBuild />;
}

function DemoCallScreen() {
  const params = useLocalSearchParams<{
    mock?: string;
    prepare?: string;
    check?: string;
    practice?: string;
  }>();
  const mock = __DEV__ && params.mock === "1"; // never in a release build (D-024)
  // Idle workspace's "Prepare" (UX-03h): `/call?prepare=1` opens the rail on the Context chat.
  // Idle workspace's "Test audio" (UX-10, ZC-08): `/call?check=audio` opens the level check.
  // Idle workspace's "Practice call" (D-073): `/call?practice=1` opens the practice start.
  const opts = {
    prepare: params.prepare === "1",
    check: params.check === "audio",
    practice: params.practice === "1",
  };
  return mock ? <MockCallScreen {...opts} /> : <SharedCallScreen {...opts} />;
}
type Opts = { prepare: boolean; check: boolean; practice: boolean };

/** The real call: held by CallSessionProvider, so leaving this screen keeps it live (T-025). */
function SharedCallScreen(opts: Opts) {
  const { session, activate } = useSharedCall();
  useEffect(activate, [activate]);
  // An escalated question is now in the manager's inbox on the server: refresh the badge.
  const { reload } = useEscalations();
  const escalated = session.state.escalations.length;
  useEffect(() => {
    if (escalated > 0) reload();
  }, [escalated, reload]);
  return <CallView session={session} mock={false} {...opts} />;
}

/** `?mock=1` (development only): a canned call owned by this screen alone. */
function MockCallScreen(opts: Opts) {
  const { locale } = useI18n();
  const session = useCallSession({ mock: true, locale });
  return <CallView session={session} mock {...opts} />;
}

/** Production builds: no local demo bridge and no mock calls (D-013). Exported for tests. */
export function NotInThisBuild() {
  const { t } = useI18n();
  return (
    <Screen testID="call-not-in-build" style={styles.center}>
      <EmptyState
        mascot="offline"
        title={t("call.notInThisBuild.title")}
        body={t("call.notInThisBuild.body")}
      />
    </Screen>
  );
}

/** The screen for a given session; exported for tests. */
export function CallView({
  session,
  mock,
  prepare = false,
  check = false,
  practice: askPractice = false,
}: {
  session: CallSession;
  mock: boolean;
  /** `/call?prepare=1`: open the rail on the brief editor before the call. */
  prepare?: boolean;
  /** `/call?check=audio`: open the 5-second audio check (ZC-08). */
  check?: boolean;
  /** `/call?practice=1`: open the practice start (D-073). */
  practice?: boolean;
}) {
  const { t } = useI18n();
  const tc = useCallText();
  const wide = useIsWide();
  const { color } = useTheme();
  const { state } = session;
  const notice = state.notice;
  const { dismissNotice } = session;
  const [confirming, setConfirming] = useState(false);
  const talkMeterGate = useFeature("talk_meter");
  const wizardGate = useFeature("postcall_wizard");
  const talkDurations = useMemo(() => {
    let agentMs = 0;
    let customerMs = 0;
    for (const e of state.transcript) {
      const words = e.text.trim() ? e.text.trim().split(/\s+/).length : 0;
      const ms = words > 0 ? Math.max(500, words * 350) : 0;
      if (e.speaker === "agent") agentMs += ms;
      else if (e.speaker === "customer") customerMs += ms;
    }
    return { agentMs, customerMs };
  }, [state.transcript]);
  // Density rule (T-050): the live call shows the card, the status and one collapsed rail toggle.
  // Before the call the same toggle opens the brief editor (UX-01); Home's Prepare opens it on a
  // wide window. On a narrow one the rail is a sheet over everything, so it stays one tap away
  // (UX-008).
  const [railOpen, setRailOpen] = useState(prepare && wide);
  const [checking, setChecking] = useState(check);
  useEffect(() => {
    if (check) setChecking(true);
  }, [check]);
  const callApp = useCallApp();
  const cloud = useCloud();
  const { crm: current } = useAttachedState();
  // Review: once the call has ended, the header names only this call's record, never a meeting
  // picked on Home for the next call.
  const own = useAttachedFor(state.callId);
  const linked = state.phase === "ended" ? own : current;
  const script = practiceScenario(cloud.status === "signed_in" ? cloud.bundle : null);
  const practiceRun = usePracticeRun();
  const [practicing, setPracticing] = useState(askPractice);
  useEffect(() => {
    if (askPractice) setPracticing(true);
  }, [askPractice]);
  const live = state.phase === "live";
  const idle = state.phase === "idle";
  // `?prepare=1` opens the rail before the call only: widening the window during a call never
  // pops it open over the card (the parameter stays in the address for the whole call).
  useEffect(() => {
    if (prepare && wide && idle) setRailOpen(true);
  }, [prepare, wide, idle]);
  // A new call starts with a clean brief, unless a meeting was picked for it on Home.
  useEffect(() => bindCall(state.callId), [state.callId]);
  // UX2-04: the Context chat is per call; one typed before the call carries into it.
  useEffect(() => bindContextChat(state.callId), [state.callId]);
  const [panelTab, setPanelTab] = useState<"chat" | "transcript">("chat");
  useEffect(() => {
    if (!live) setConfirming(false);
  }, [live]);

  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => dismissNotice(notice.id), motion.toastMs);
    return () => clearTimeout(id);
  }, [notice, dismissNotice]);
  // UX2-01: opt-in; the header Mini window button shows only when Settings has it on.
  const { miniWindow } = usePrefs();

  if (state.connection === "offline" && session.pipeline?.status !== "reconnecting") {
    return (
      <Screen testID="call-offline" style={styles.center}>
        <EmptyState
          mascot="offline"
          title={t("call.offline.title")}
          body={t("call.offline.body")}
          code={t("call.offline.command")}
          action={{ label: t("call.offline.retry"), onPress: session.retry }}
        />
      </Screen>
    );
  }
  if (!state.hello) {
    return (
      <Screen testID="call-connecting" style={styles.center}>
        <EmptyState title={t("call.connecting.title")} body={t("call.connecting.body")} />
      </Screen>
    );
  }

  const cards = selectCards(state.cards);
  const vendor = state.hello.stt_vendor ?? null;
  // Scripted (development only): scenarios or the mock stream, with typed lines. A real account
  // has neither (D-024): the call is heard, never typed. Its practice call (D-073) plays the
  // neutral script with nothing to type, and is labelled and kept apart the same way.
  const scripted = mock || state.hello.scenarios.length > 0;
  const realPractice = !scripted && practiceRun && !idle;
  const practice = scripted || realPractice;
  const startPractice = () => {
    if (!script) return;
    session.start(script.id);
    // Home's "Try a practice call" step (D-073) is done once one has started.
    const done = prefs().setupDone;
    if (!done.includes("practice")) setPrefs({ setupDone: [...done, "practice"] });
  };
  const mic: MicControl | null =
    vendor && !mock && Platform.OS === "web"
      ? { state: session.mic, vendor, onToggle: () => session.toggleMic() }
      : null;
  const listenBar = (
    <ListenBar
      state={session.mic}
      source={session.source}
      vendor={vendor}
      partial={state.partial}
      onToggle={() => session.toggleMic()}
      // D-159: the pace bar rides in the listen bar (no new chrome, R8).
      pace={
        session.pace != null && session.setPace
          ? { step: session.pace, onChange: session.setPace }
          : null
      }
    />
  );
  // PROD-002: the desktop app's floating card, one click from the call (also ⌃⌥M from any app).
  const showMini = miniWindow ? desktop()?.showMini : undefined;
  // UI-005: the header names the call — the practice, the linked meeting or contact — not the
  // company, which stays beside the status.
  const linkedTitle =
    linked.kind === "attached"
      ? linked.brief.meeting?.title.trim() || linked.brief.person?.name.trim() || ""
      : "";
  const header = (
    <CallHeader
      onMini={showMini ? () => showMini(true) : null}
      title={practice ? tc("call.practiceTitle") : linkedTitle || tc("call.title")}
      company={state.hello.company_name}
      phase={state.phase}
      mode={state.hello.mode}
      practice={practice}
      startedAt={state.startedAt}
      // UX-007: the clock stops when the agent ends the call, while the engine finishes.
      endedAt={state.endedAt ?? state.endRequestedAt}
      ending={state.endRequestedAt !== null}
      endLabel={realPractice ? tc("call.endPractice") : undefined}
      mock={mock}
      // A practice run keeps nothing (D-073), so it ends at once; a real call asks first (T-025).
      onEnd={() => (realPractice ? session.end() : setConfirming(true))}
      wide={wide}
      rail={{ open: railOpen, onToggle: () => setRailOpen((o) => !o) }}
    />
  );
  const showRail = railOpen;
  // UX2-04 (D-143): the Context panel is a chat (default) with the transcript one tab away. The
  // Zoho "Who is this call with?" row lives on the start screen; after-call notes come from the
  // chat (lib/callNotes.ts).
  const transcriptPane = (
    <TranscriptPane
      lines={state.transcript}
      scroll={wide}
      {...(wide ? {} : { limit: 6 })}
      hideTalkMeter={live && talkMeterGate.state === "available"}
    />
  );
  const panel = (
    <View style={styles.panel}>
      <View style={styles.panelTabs}>
        <Tabs
          tabs={[
            { value: "chat", label: t("context.chat.tabChat"), testID: "context-tab-chat" },
            {
              value: "transcript",
              label: t("context.chat.tabTranscript"),
              testID: "context-tab-transcript",
            },
          ]}
          value={panelTab}
          onChange={setPanelTab}
          accessibilityLabel={t("context.chat.tabs")}
        />
      </View>
      <SafeBoundary name="call.rail">
        {panelTab === "chat" ? (
          <ContextChat />
        ) : (
          <View style={wide ? styles.sideScroll : styles.transcriptNarrow}>{transcriptPane}</View>
        )}
      </SafeBoundary>
    </View>
  );
  const controls = scripted ? (
    live ? (
      <Composer
        onSay={session.say}
        disabled={false}
        compact={!wide}
        mic={mic}
        partial={state.partial}
      />
    ) : null
  ) : live && !realPractice ? (
    listenBar
  ) : null;
  const confirm = (
    <ConfirmEnd
      open={confirming}
      onCancel={() => setConfirming(false)}
      onConfirm={() => {
        setConfirming(false);
        session.end();
      }}
    />
  );
  const durationS =
    state.startedAt !== null && state.endedAt !== null
      ? Math.max(0, Math.round((state.endedAt - state.startedAt) / 1000))
      : undefined;
  // D-155: the post-call wizard owns the viewport (pinned header and footer), so it renders
  // outside the page scroller; practice and short calls keep the scrolling ended view.
  const endedWizard =
    state.phase === "ended" &&
    endedWizardShown({ practice, durationS, wizardAvailable: wizardGate.state === "available" });
  const ended =
    state.phase === "ended" ? (
      <EndedView
        cardCount={cards.length}
        practice={practice}
        mock={mock}
        callId={state.callId ?? null}
        durationS={durationS}
        cards={cards}
        perform={mock ? mockPerform : undefined}
        onAgain={() =>
          realPractice
            ? startPractice()
            : scripted
              ? session.start(null)
              : session.startListening(session.source)
        }
        // Done / Done for now / Close: back to the idle start screen, never listening (R12).
        onDismiss={() => {
          clearBoundCall();
          session.dismissEnded();
        }}
      />
    ) : null;
  const main = (
    <View style={styles.mainStack}>
      {state.phase === "idle" && scripted ? (
        <ScenarioPicker scenarios={state.hello.scenarios} onStart={session.start} />
      ) : null}
      {state.phase === "idle" && !scripted && practicing ? (
        <PracticeStart
          available={Boolean(script)}
          onStart={startPractice}
          onReal={() => setPracticing(false)}
        />
      ) : null}
      {state.phase === "idle" && !scripted && !practicing ? (
        Platform.OS === "web" ? (
          checking ? (
            <AudioCheck computer={computerAudioAvailable()} onDone={() => setChecking(false)} />
          ) : (
            <IdleWorkspace
              computer={computerAudioAvailable()}
              callApp={callApp}
              onStart={session.startListening}
              onCheck={() => setChecking(true)}
              onPractice={script ? () => setPracticing(true) : undefined}
              onOpenContext={() => setRailOpen(true)}
              lookup={mock ? mockLookup : undefined}
              perform={mock ? mockPerform : undefined}
            />
          )
        ) : (
          <PhoneCallsLater onPractice={script ? () => setPracticing(true) : undefined} />
        )
      ) : null}
      {endedWizard ? null : ended}
      {state.phase !== "idle" && state.phase !== "ended" ? (
        <SafeBoundary name="call.cards">
          {live && talkMeterGate.state === "available" ? (
            <TalkMeter
              agentMs={talkDurations.agentMs}
              customerMs={talkDurations.customerMs}
              approximate={session.source === "mic"}
            />
          ) : null}
          <CardStack
            cards={cards}
            wide={wide}
            listening={live}
            speaking={Boolean(state.partial)}
            practice={practice}
            // D-159: Regenerate on the live AI card (call_pace on).
            regenerate={
              session.regenerate && session.pace != null
                ? { onPress: session.regenerate, state: state.regenerate ?? null }
                : null
            }
          />
        </SafeBoundary>
      ) : null}
    </View>
  );
  // UX-07: top-end on wide, above the composer on narrow; never takes a touch (pointerEvents
  // none), so rows under it stay usable. An escalation says only "Sent to your manager": the
  // question is already in the transcript line.
  const pipelineBanner = session.pipeline?.bannerText ?? null;
  const toast = notice ? (
    <View testID="toast-wrap" style={[styles.toast, wide ? styles.toastWide : styles.toastNarrow]}>
      <Toast
        testID="toast"
        title={t(
          notice.kind === "escalation"
            ? "call.escalated.title"
            : notice.kind === "info"
              ? "call.notice.title"
              : "call.error.title",
        )}
        {...(notice.kind === "error"
          ? { body: t("call.error.body") }
          : notice.kind === "info"
            ? { body: notice.text }
            : {})}
      />
    </View>
  ) : pipelineBanner ? (
    <View testID="toast-wrap" style={[styles.toast, wide ? styles.toastWide : styles.toastNarrow]}>
      <Toast testID="pipeline-banner" title={pipelineBanner} />
    </View>
  ) : null;

  if (wide) {
    // UX2-03: the panel opens on the start side, beside its toggle (left in LTR, right in RTL);
    // the row follows the layout direction, so rendering it first puts it at the start edge.
    return (
      <View testID="call-live" style={styles.row}>
        {showRail ? (
          <View
            testID="call-rail"
            accessibilityLabel={t("call.rail.title")}
            role="complementary"
            style={[styles.side, { backgroundColor: color.surface, borderEndColor: color.border }]}
          >
            <FadeIn>{panel}</FadeIn>
          </View>
        ) : null}
        <View style={styles.grow}>
          {header}
          {/* The toast sits at the top-end of the content, under the header's controls. */}
          <View style={styles.grow}>
            {endedWizard ? (
              <View style={styles.bounded} testID="call-ended-bounded">
                {ended}
              </View>
            ) : (
              <ScrollView
                contentContainerStyle={[styles.mainWide, idle ? styles.mainWideIdle : null]}
              >
                {main}
              </ScrollView>
            )}
            {toast}
          </View>
          {confirm}
          {controls}
        </View>
      </View>
    );
  }

  return (
    <View testID="call-live" style={styles.grow}>
      {header}
      <View style={styles.grow}>
        {endedWizard ? (
          <View style={styles.bounded} testID="call-ended-bounded">
            {ended}
          </View>
        ) : (
          <ScrollView contentContainerStyle={styles.mainNarrow}>{main}</ScrollView>
        )}
        {/* UX-01: on a phone the rail is a bottom sheet over the card, never instead of it. */}
        <Sheet
          open={showRail}
          title={t("call.rail.title")}
          closeLabel={tc("ui.close")}
          onClose={() => setRailOpen(false)}
          testID="call-rail-sheet"
        >
          <View testID="call-rail" style={styles.railNarrow}>
            {panel}
          </View>
        </Sheet>
        {toast}
        {confirm}
      </View>
      {controls}
    </View>
  );
}

/** UX2-03: on the desktop (web) the panel fades in over 150 ms; at once when the OS asks for
 * reduced motion, and on native, where the panel is a bottom sheet anyway. */
function FadeIn({ children }: { children: ReactNode }) {
  const reduce = useReduceMotion() || Platform.OS !== "web";
  const opacity = useRef(new Animated.Value(reduce ? 1 : 0)).current;
  useEffect(() => {
    if (reduce) {
      opacity.setValue(1);
      return;
    }
    const anim = Animated.timing(opacity, {
      toValue: 1,
      duration: motion.base,
      useNativeDriver: false,
    });
    anim.start();
    return () => anim.stop();
  }, [reduce, opacity]);
  return <Animated.View style={[styles.grow, { opacity }]}>{children}</Animated.View>;
}

const styles = StyleSheet.create({
  center: { justifyContent: "center" },
  grow: { flex: 1 },
  bounded: { flex: 1, minHeight: 0 },
  row: { flex: 1, flexDirection: "row" },
  mainStack: { gap: space.xl },
  mainWide: {
    padding: space.xxl,
    width: "100%",
    maxWidth: layout.contentMaxWidth - layout.transcriptWidth,
    alignSelf: "center",
  },
  mainWideIdle: { maxWidth: 960 },
  mainNarrow: { padding: space.lg, gap: space.xl },
  railNarrow: { minHeight: 420 },
  panel: { flex: 1 },
  panelTabs: { paddingHorizontal: space.md, paddingTop: space.sm },
  transcriptNarrow: { padding: space.md },
  side: {
    width: layout.contextPanelWidth,
    minWidth: 320,
    maxWidth: 420,
    borderEndWidth: 1,
  },
  sideScroll: { flex: 1, padding: space.lg },
  toast: { position: "absolute", pointerEvents: "none" },
  toastNarrow: { bottom: space.md, start: space.md, end: space.md },
  toastWide: { top: space.lg, end: space.xxl, maxWidth: layout.toastMaxWidth, width: "100%" },
});
