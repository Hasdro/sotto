/**
 * Post-Call Wizard (Round 4, A1; D-155 bounded shell): calm step-by-step wrap-up after a call
 * (>= 30 s). Steps: 1 Review -> 2 WhatsApp -> 3 Email -> 4 Zoho actions -> 5 Card feedback.
 *
 * Layout (`PostCallShell`, ux-audit B.2): it owns the height it is given. A pinned header (call
 * ended line, step counter + heading, progress dots, Finish later, Close), a body that scrolls
 * only when a step overflows, and a pinned footer (Back · Done for now · Skip · Next/Done), so
 * Next is always in view at 1280×800 and 1024×720.
 *
 * - Steps hide when their feature is off or this call has nothing for them (steps.ts).
 * - R12: Back / Skip / Next / Done for now / Done / Close / Escape NEVER send email or WhatsApp
 *   or write to Zoho; only the step's own confirm buttons do. Ending removes the saved wizard
 *   state and returns to the idle start screen (`onFinish`), never a new listening call.
 * - Each step wrapped in <SafeBoundary name="wizard.stepN">.
 * - "Finish later" persists the step + unsent drafts server-side for 24h (feedback stays 7d).
 */
import { Button, IconButton, radius, space, Text, useTheme } from "@sotto/ui";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Platform, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { useFeature } from "../../components/FeatureGate";
import { SafeBoundary } from "../../components/SafeBoundary";
import { useReview } from "../../lib/deviceHistory";
import { logEvent } from "../../lib/obs";
import { useIsWide } from "../../lib/responsive";
import { useCloud } from "../../lib/useCloud";
import type { Perform } from "../actions/ActionCard";
import { AfterCallChecklist, type SaveLog } from "../actions/AfterCallChecklist";
import type { CardView } from "../cards/reducer";
import { startReview, VoiceReviewHost } from "../coach";
import { useAttachedFor } from "../crm/attached";
import { EmailAction } from "../email";
import type { Draft as EmailDraft } from "../email/api";
import { isRateable } from "../rating/ratings";
import { CallReviewPanel } from "../review/CallReviewPanel";
import { WhatsAppAction } from "../whatsapp";
import type { Message as WhatsAppMessage } from "../whatsapp/api";
import { type SavedWizardState, wizardApi } from "./api";
import { type FeedbackDraftState, FeedbackStep } from "./FeedbackStep";
import {
  computeVisibleSteps,
  goBack,
  goNext,
  goSkip,
  initWizardNav,
  shouldOpenWizard,
  type WizardStepDef,
  type WizardStepNumber,
} from "./steps";
import { type PostCallKey, usePostCallText } from "./strings";

export type PostCallWizardProps = {
  callId: string | null;
  /** Call duration in seconds; calls < 30 s show no wizard and no review (A1). */
  durationS: number;
  /** Cards shown during the call (for Step 5 feedback). */
  cards: readonly CardView[];
  /** Data-driven follow-up flags (D-155) so steps 2–5 hide when this call has nothing for them.
   * EndedView passes all four; they default to "shown" for standalone use (tests, resume). */
  whatsappSuggested?: boolean;
  emailSuggested?: boolean;
  zohoSuggested?: boolean;
  /** Defaults to "at least one finished, rateable AI card". */
  feedbackRateable?: boolean;
  /** Optional saved state when resuming from the queue. */
  initialSaved?: SavedWizardState | null;
  perform?: Perform;
  saveLog?: SaveLog;
  /** Done, Done for now, Close and Escape: the wizard is over (back to idle; never listens). */
  onFinish?: () => void;
  onFinishLater?: (savedStep: WizardStepNumber) => void;
};

type WizardDrafts = {
  whatsapp?: WhatsAppMessage | null;
  email?: EmailDraft | null;
  feedback?: FeedbackDraftState;
};

const STEP_LABEL: Record<WizardStepDef["id"], PostCallKey> = {
  review: "wizard.step.review",
  whatsapp: "wizard.step.whatsapp",
  email: "wizard.step.email",
  zoho: "wizard.step.zoho",
  feedback: "wizard.step.feedback",
};

/** "4:12" / "1:02:05": the call's length for the pinned header. */
export function formatDuration(totalS: number): string {
  const s = Math.max(0, Math.round(totalS));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** Below this window width the shell wraps its header to two lines (390×844 phones). */
const COMPACT_HEADER_MAX = 600;

export function PostCallWizard({
  callId,
  durationS,
  cards,
  whatsappSuggested = true,
  emailSuggested = true,
  zohoSuggested = true,
  feedbackRateable,
  initialSaved = null,
  perform,
  saveLog,
  onFinish,
  onFinishLater,
}: PostCallWizardProps) {
  const ft = usePostCallText();
  const { color } = useTheme();
  const cloud = useCloud();
  const wide = useIsWide();
  const { width: windowWidth } = useWindowDimensions();
  const compactHeader = windowWidth < COMPACT_HEADER_MAX;
  // Outside a SafeAreaProvider (tests, the mini window) there is no inset to respect.
  const bottomInset = useContext(SafeAreaInsetsContext)?.bottom ?? 0;
  const wizardFlag = useFeature("postcall_wizard");
  const reviewFlag = useFeature("call_review");
  const waFlag = useFeature("whatsapp");
  const emailFlag = useFeature("email_send");
  const zohoFlag = useFeature("zoho");
  const voiceCoachFlag = useFeature("voice_coach");
  const voiceCoachReady =
    voiceCoachFlag.state === "available" &&
    Boolean(callId) &&
    (cloud.status !== "signed_in" ||
      Boolean(
        cloud.me.features && "voice_coach" in (cloud.me.features as Record<string, unknown>),
      ));
  const review = useReview(callId);
  const crm = useAttachedFor(callId); // SAFE-001: this call's record only
  const person = crm.kind === "attached" ? crm.brief.person : null;
  const linkedName =
    crm.kind === "attached"
      ? crm.brief.person?.name.trim() || crm.brief.meeting?.title.trim() || ""
      : "";
  const rateable = feedbackRateable ?? cards.some((c) => c.done && isRateable(c));

  const draftsExpired = initialSaved?.status === "drafts_expired";
  const visible = useMemo(
    () =>
      computeVisibleSteps({
        durationS,
        wizardEnabled: wizardFlag.state === "available",
        reviewEnabled: reviewFlag.state === "available",
        whatsappEnabled: waFlag.state === "available",
        whatsappSuggested,
        emailEnabled: emailFlag.state === "available",
        emailSuggested,
        zohoEnabled: zohoFlag.state === "available",
        zohoSuggested,
        feedbackRateable: rateable,
        draftsExpired,
      }),
    [
      durationS,
      wizardFlag.state,
      reviewFlag.state,
      waFlag.state,
      whatsappSuggested,
      emailFlag.state,
      emailSuggested,
      zohoFlag.state,
      zohoSuggested,
      rateable,
      draftsExpired,
    ],
  );

  const [nav, setNav] = useState(() => initWizardNav(visible, initialSaved?.current_step));
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<WizardDrafts>(
    () => (initialSaved?.drafts as WizardDrafts | undefined) ?? {},
  );
  const [areaWidth, setAreaWidth] = useState(0);
  const finished = useRef(false);
  const heading = useRef<{ focus?: () => void } | null>(null);
  const body = useRef<{ scrollTo?: (o: { y: number; animated: boolean }) => void } | null>(null);

  useEffect(() => {
    setNav((prev) =>
      initWizardNav(visible, prev.steps[prev.index]?.number ?? initialSaved?.current_step),
    );
  }, [visible, initialSaved?.current_step]);

  const handleWhatsAppDraft = useCallback((msg: WhatsAppMessage | null) => {
    setDrafts((prev) => {
      if (JSON.stringify(prev.whatsapp ?? null) === JSON.stringify(msg ?? null)) return prev;
      return { ...prev, whatsapp: msg };
    });
  }, []);

  const handleEmailDraft = useCallback((d: EmailDraft) => {
    setDrafts((prev) => {
      if (JSON.stringify(prev.email ?? null) === JSON.stringify(d)) return prev;
      return { ...prev, email: d };
    });
  }, []);

  const handleFeedbackDraft = useCallback((fb: FeedbackDraftState) => {
    setDrafts((prev) => ({ ...prev, feedback: fb }));
  }, []);

  const current = nav.steps[nav.index];
  const stepNumber = current?.number ?? null;

  /**
   * Done (last step), Done for now, Close and Escape. R12: only `wizardApi.remove` (the saved
   * place, not a send) and the caller's `onFinish`; no draft is flushed to any send API.
   */
  const finish = useCallback(
    (how: "done" | "skip_all" | "close" | "escape") => {
      if (finished.current) return;
      finished.current = true;
      if (how !== "done") logEvent("postcall_wizard", "done_early", { step: stepNumber ?? 0 });
      if (callId) {
        try {
          void wizardApi.remove(callId).catch(() => {}); // non-blocking cleanup
        } catch {
          // Non-blocking cleanup.
        }
      }
      onFinish?.();
    },
    [callId, onFinish, stepNumber],
  );

  // Escape (web) = Close, with the same no-send rule. An open dialog, an expanded disclosure or a
  // text field keeps its own Escape.
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const doc = (globalThis as { document?: Document }).document;
    if (!doc) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea") return;
      if (target?.getAttribute?.("aria-expanded") === "true") return;
      if (doc.querySelector('[aria-modal="true"], [role="dialog"]')) return;
      finish("escape");
    };
    doc.addEventListener("keydown", onKey);
    return () => doc.removeEventListener("keydown", onKey);
  }, [finish]);

  // On a step change: back to the top of the body, and focus on the new heading (web) so screen
  // readers and keyboards start at the step, not at the button that was pressed.
  const firstStep = useRef(true);
  useEffect(() => {
    if (stepNumber === null) return;
    if (firstStep.current) {
      firstStep.current = false;
      return;
    }
    body.current?.scrollTo?.({ y: 0, animated: false });
    if (Platform.OS === "web") heading.current?.focus?.();
  }, [stepNumber]);

  if (!shouldOpenWizard({ durationS, wizardEnabled: wizardFlag.state === "available" })) {
    return null;
  }
  const total = nav.steps.length;
  const isFirst = nav.index === 0;
  const isLast = nav.index === total - 1 || !current;
  const sendStep = current?.id === "whatsapp" || current?.id === "email" || current?.id === "zoho";
  const endedLine = [ft("wizard.endedLine", { duration: formatDuration(durationS) }), linkedName]
    .filter(Boolean)
    .join(" · ");

  const handleFinishLater = async () => {
    if (!current) return;
    if (callId) {
      try {
        await wizardApi.save(callId, {
          current_step: current.number,
          drafts: drafts as unknown as Record<string, unknown>,
          completed_steps: [...nav.completed],
          feedback_done: false,
        });
      } catch {
        setSavedNotice(ft("wizard.saveError"));
        return;
      }
    }
    logEvent("postcall_wizard", "finish_later", { step: current.number });
    setSavedNotice(ft("wizard.savedNotice"));
    onFinishLater?.(current.number);
  };

  const talkAction =
    voiceCoachReady && callId ? (
      <Button
        testID="wizard-talk-it-through"
        variant="secondary"
        label={ft("wizard.talkItThrough")}
        onPress={() => void startReview(callId)}
      />
    ) : null;

  const renderStepBody = (step: WizardStepDef) => {
    switch (step.id) {
      case "review":
        return (
          <CallReviewPanel
            callId={callId}
            variant="wizard"
            layoutWidth={areaWidth}
            talkAction={talkAction}
          />
        );
      case "whatsapp":
        return (
          <WhatsAppAction
            compact
            callId={callId}
            customer={{
              ...(person?.name ? { name: person.name } : {}),
              ...(person?.phone ? { phone: person.phone } : {}),
            }}
            preset={drafts.whatsapp ?? null}
            onChoose={handleWhatsAppDraft}
          />
        );
      case "email":
        return (
          <EmailAction
            compact
            callId={callId}
            customer={{
              ...(person?.name ? { name: person.name } : {}),
              ...(person?.email ? { email: person.email } : {}),
            }}
            prepared={drafts.email ?? null}
            onDraft={handleEmailDraft}
          />
        );
      case "zoho":
        return callId ? (
          <AfterCallChecklist
            compact
            callId={callId}
            review={review.status === "ready" ? review.review : null}
            {...(perform ? { perform } : {})}
            {...(saveLog ? { saveLog } : {})}
          />
        ) : null;
      case "feedback":
        return (
          <FeedbackStep
            callId={callId}
            cards={cards}
            draftState={drafts.feedback}
            onDraftChange={handleFeedbackDraft}
          />
        );
    }
  };

  const sendNote = (
    <Text
      variant="label"
      tone="muted"
      numberOfLines={wide ? 2 : 1}
      style={styles.note}
      testID="wizard-no-auto-send-note"
    >
      {ft("wizard.sendNote")}
    </Text>
  );

  const stepTitle = current ? ft(STEP_LABEL[current.id]) : ft("wizard.endedTitle");
  const headingProps = {
    ref: heading,
    // Focusable by script only (web), so focus can land on the heading after Next.
    ...(Platform.OS === "web" ? { tabIndex: -1 } : {}),
  } as object;

  return (
    <View
      testID="postcall-area"
      style={styles.area}
      onLayout={(e) => setAreaWidth(e.nativeEvent.layout.width)}
    >
      <View
        testID="postcall-wizard"
        style={[
          styles.shell,
          {
            paddingHorizontal: wide ? space.xxl : space.lg,
            paddingBottom: space.lg + (wide ? 0 : bottomInset),
          },
        ]}
      >
        {/* HEADER (pinned) */}
        <View
          testID="wizard-header"
          style={[
            styles.header,
            compactHeader ? styles.headerCompact : null,
            { borderBottomColor: color.border },
          ]}
        >
          <View style={[styles.headerMain, compactHeader ? styles.headerMainCompact : null]}>
            <Text
              variant="label"
              tone="muted"
              numberOfLines={1}
              style={styles.endedLine}
              testID="wizard-ended-line"
            >
              {endedLine}
            </Text>
            <View style={styles.stepGroup} accessibilityLiveRegion="polite">
              {current ? (
                <Text variant="label" tone="muted" testID="wizard-step-counter">
                  {ft("wizard.stepOf", { current: nav.index + 1, total })}
                </Text>
              ) : null}
              <Text
                {...headingProps}
                variant="heading"
                weight="semibold"
                accessibilityRole="header"
                numberOfLines={1}
                style={styles.heading}
                testID="wizard-heading"
              >
                {stepTitle}
              </Text>
            </View>
            {total > 1 ? (
              <View
                style={styles.dots}
                accessibilityRole="progressbar"
                accessibilityLabel={
                  current
                    ? ft("wizard.progress", { current: nav.index + 1, total, step: stepTitle })
                    : undefined
                }
                accessibilityValue={{ min: 1, max: total, now: nav.index + 1 }}
                testID="wizard-progress-dots"
              >
                {nav.steps.map((s, idx) => (
                  <View
                    key={s.id}
                    testID={`wizard-dot-${s.number}`}
                    style={[
                      styles.dot,
                      { backgroundColor: idx <= nav.index ? color.primary : color.border },
                    ]}
                  />
                ))}
              </View>
            ) : null}
          </View>
          <View style={styles.headerActions}>
            {current ? (
              <Button
                testID="wizard-finish-later"
                variant="ghost"
                label={ft("wizard.finishLater")}
                onPress={() => void handleFinishLater()}
              />
            ) : null}
            <IconButton
              testID="wizard-close"
              icon="close"
              label={ft("wizard.close")}
              onPress={() => finish("close")}
            />
          </View>
        </View>

        {draftsExpired || savedNotice ? (
          <View style={styles.notices}>
            {draftsExpired ? (
              <Text variant="label" tone="muted" testID="wizard-drafts-expired">
                {ft("wizard.draftsExpired")}
              </Text>
            ) : null}
            {savedNotice ? (
              <Text
                variant="label"
                tone="muted"
                accessibilityLiveRegion="polite"
                testID="wizard-saved"
              >
                {savedNotice}
              </Text>
            ) : null}
          </View>
        ) : null}

        {/* BODY (scrolls only when this step overflows) */}
        <ScrollView
          ref={body as never}
          testID="wizard-body"
          style={styles.body}
          contentContainerStyle={styles.bodyContent}
          keyboardShouldPersistTaps="handled"
        >
          {current ? (
            <SafeBoundary
              key={current.number}
              resetKey={current.number}
              name={current.boundaryName}
            >
              <View testID={`wizard-step-${current.number}`}>{renderStepBody(current)}</View>
            </SafeBoundary>
          ) : (
            <Text variant="body" tone="muted" testID="wizard-nothing-left">
              {ft("wizard.nothingLeft")}
            </Text>
          )}
        </ScrollView>

        {/* Narrow: the no-auto-send note is one pinned line above the footer. */}
        {sendStep && !wide ? <View style={styles.noteLine}>{sendNote}</View> : null}

        {/* FOOTER (pinned) */}
        <View testID="wizard-footer" style={[styles.footer, { borderTopColor: color.border }]}>
          <View style={[styles.footerGroup, styles.footerStart]}>
            {!isFirst && current ? (
              <Button
                testID="wizard-back"
                variant="secondary"
                label={ft("wizard.back")}
                onPress={() => setNav((prev) => goBack(prev))}
              />
            ) : null}
            {sendStep && wide ? sendNote : null}
          </View>
          <View style={styles.footerGroup}>
            {current ? (
              <Button
                testID="wizard-skip-all"
                variant="ghost"
                label={ft("wizard.skipAll")}
                onPress={() => finish("skip_all")}
              />
            ) : null}
            {current && !isLast ? (
              <Button
                testID="wizard-skip"
                variant="ghost"
                label={ft("wizard.skip")}
                onPress={() => setNav((prev) => goSkip(prev))}
              />
            ) : null}
            <Button
              testID={isLast ? "wizard-done" : "wizard-next"}
              variant="primary"
              label={isLast ? ft("wizard.done") : ft("wizard.next")}
              onPress={() => {
                if (isLast) finish("done");
                else setNav((prev) => goNext(prev));
              }}
            />
          </View>
        </View>
      </View>
      <VoiceReviewHost />
    </View>
  );
}

const styles = StyleSheet.create({
  area: { flex: 1, minHeight: 0, width: "100%" },
  shell: {
    flex: 1,
    minHeight: 0,
    width: "100%",
    maxWidth: 960,
    alignSelf: "center",
  },
  header: {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingVertical: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerCompact: { alignItems: "flex-start" },
  headerMain: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    columnGap: space.lg,
    rowGap: space.xs,
  },
  headerMainCompact: { flexDirection: "column", alignItems: "flex-start" },
  endedLine: { flexShrink: 1 },
  stepGroup: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: space.sm,
    flexShrink: 1,
    minWidth: 0,
  },
  heading: { flexShrink: 1 },
  headerActions: { flexDirection: "row", alignItems: "center", gap: space.xs, flexShrink: 0 },
  dots: { flexDirection: "row", alignItems: "center", gap: space.xs },
  dot: { width: 8, height: 8, borderRadius: radius.pill },
  notices: { flexShrink: 0, gap: space.xs, paddingTop: space.sm },
  body: { flex: 1, minHeight: 0 },
  bodyContent: { paddingVertical: space.lg, gap: space.lg },
  footer: {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: space.sm,
    paddingTop: space.md,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footerGroup: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space.sm },
  footerStart: { flex: 1, minWidth: 0 },
  note: { flexShrink: 1, minWidth: 0 },
  noteLine: { flexShrink: 0, paddingBottom: space.xs },
});
