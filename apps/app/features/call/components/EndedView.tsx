/**
 * After the call (UX-04): one short review line, one checklist of suggested Zoho updates
 * (nothing pre-ticked, one save), one follow-up card, then a clear done state. Cards and the
 * transcript live in History detail. "Start another call" stays secondary while an item is
 * still open (UX-24) and becomes the primary action once everything is saved or skipped.
 *
 * D-155: when the post-call wizard runs, it owns the whole area (bounded shell, pinned header and
 * footer): no separate "Call ended" panel and no "Start another call" row. Its steps are chosen
 * from this call's data (a phone, an email, Zoho rows, rateable cards), and Done / Done for now /
 * Close return to the idle start screen through `onDismiss` — never a new listening call.
 */
import { Button, Panel, Stack, space, Text } from "@sotto/ui";
import { router } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { FeatureGate, useFeature } from "../../../components/FeatureGate";
import { SafeBoundary } from "../../../components/SafeBoundary";
import { useReview } from "../../../lib/deviceHistory";
import { useI18n } from "../../../lib/locale";
import type { Perform } from "../../actions/ActionCard";
import { AfterCallChecklist, type SaveLog } from "../../actions/AfterCallChecklist";
import { afterCallItems } from "../../actions/checklist";
import { ZohoGate } from "../../actions/PostCallPanel";
import type { CardView } from "../../cards/reducer";
import { useAttachedFor } from "../../crm/attached";
import { useZoho } from "../../crm/useZoho";
import { MIN_WIZARD_DURATION_S, PostCallWizard } from "../../postcall";
import { isRateable } from "../../rating/ratings";
import { CallReviewPanel } from "../../review/CallReviewPanel";
import { FollowUp } from "../../review/FollowUp";
import { useReviewText } from "../../review/strings";
import { usePracticeRun } from "../practice";
import { useCallText } from "../strings";

type Props = {
  /** Cards shown during the call (for "n suggestions"). */
  cardCount: number;
  /** A practice call (scripted scenarios or the dev mock stream). */
  practice: boolean;
  /** The dev-only `?mock=1` stream: canned Zoho writes. */
  mock: boolean;
  callId: string | null;
  /** Call duration in seconds; calls < 30s suppress post-call wizard/review (Round 4, A1). */
  durationS?: number | undefined;
  /** Cards shown during the call (for Step 5 style feedback). */
  cards?: readonly CardView[] | undefined;
  /** Dev mock: canned Zoho writes (never in a release). */
  perform?: Perform | undefined;
  /** Tests: the call-log write. */
  saveLog?: SaveLog | undefined;
  onAgain: () => void;
  /** D-155: leave the ended screen for the idle start screen (wizard Done / Done for now /
   * Close). Never starts listening; required so no caller can fall back to `onAgain`. */
  onDismiss: () => void;
};

/** Whether the ended phase is the post-call wizard (bounded, full-height): call.tsx renders it
 * outside the page scroller. Pure; mirrors EndedView's own rule. */
export function endedWizardShown(opts: {
  practice: boolean;
  durationS: number | undefined;
  wizardAvailable: boolean;
}): boolean {
  return (
    !opts.practice &&
    opts.wizardAvailable &&
    opts.durationS !== undefined &&
    opts.durationS >= MIN_WIZARD_DURATION_S
  );
}

export function EndedView({
  cardCount,
  practice,
  mock,
  callId,
  durationS,
  cards,
  perform,
  saveLog,
  onAgain,
  onDismiss,
}: Props) {
  const { t } = useI18n();
  const rt = useReviewText();
  const tc = useCallText();
  const keptNothing = usePracticeRun(); // D-073: a practice run in a real account
  const review = useReview(callId);
  const wizardFlag = useFeature("postcall_wizard");
  const [openUpdates, setOpenUpdates] = useState(0);
  const [openFollowUp, setOpenFollowUp] = useState(0);
  const onUpdates = useCallback((n: number) => setOpenUpdates(n), []);
  const onFollowUp = useCallback((n: number) => setOpenFollowUp(n), []);
  const open = openUpdates + openFollowUp;
  const wizardManaged = !practice && durationS !== undefined && wizardFlag.state === "available";
  const showWizard = endedWizardShown({
    practice,
    durationS,
    wizardAvailable: wizardFlag.state === "available",
  });
  const showUpdates = (!practice || mock) && callId;
  if (showWizard && durationS !== undefined) {
    return (
      <View style={styles.bounded} testID="after-call">
        <SafeBoundary name="call.ended.wizard">
          <EndedWizard
            callId={callId}
            durationS={durationS}
            cards={cards ?? []}
            review={review.status === "ready" ? review.review : null}
            perform={perform}
            saveLog={saveLog}
            onDone={onDismiss}
          />
        </SafeBoundary>
      </View>
    );
  }
  return (
    <Stack gap="md" testID="after-call">
      <Panel style={styles.ended} testID="call-ended">
        <View style={styles.grow}>
          <Text variant="heading" weight="semibold" accessibilityRole="header">
            {t("call.ended.title")}
          </Text>
          <Text variant="body" tone="muted">
            {t("call.ended.body", { cards: cardCount })}
          </Text>
          {practice && keptNothing ? (
            <Text variant="label" tone="muted" testID="practice-ended">
              {tc("practice.ended")}
            </Text>
          ) : null}
        </View>
        {callId && !practice ? (
          <Button
            variant="ghost"
            label={rt("after.inHistory")}
            onPress={() => router.push(`/history/${callId}`)}
            testID="after-history"
          />
        ) : null}
      </Panel>
      {!wizardManaged && !practice ? (
        <FeatureGate feature="call_review">
          <CallReviewPanel callId={callId} />
        </FeatureGate>
      ) : null}
      {!wizardManaged && showUpdates ? (
        // R12, draft D-044 (backlog): each ticked row is its own approval and its own idempotent write.
        <ZohoGate>
          <AfterCallChecklist
            callId={callId}
            review={review.status === "ready" ? review.review : null}
            {...(perform ? { perform } : {})}
            {...(saveLog ? { saveLog } : {})}
            onOpenChange={onUpdates}
          />
        </ZohoGate>
      ) : null}
      {!wizardManaged && !practice ? (
        <FeatureGate feature="follow_up">
          <FollowUp callId={callId} auto onOpenChange={onFollowUp} />
        </FeatureGate>
      ) : null}
      <View style={styles.again} testID={`after-again-${open > 0 ? "secondary" : "primary"}`}>
        {open === 0 && !practice ? (
          <Text variant="body" weight="semibold" testID="after-all-done">
            {rt("after.allDone")}
          </Text>
        ) : null}
        <View style={styles.grow} />
        <Button
          variant={open > 0 ? "secondary" : "primary"}
          label={t("call.ended.again")}
          onPress={onAgain}
          testID="call-again"
        />
      </View>
    </Stack>
  );
}

/** The wizard with its steps chosen from this call's data (D-155, ux-audit B.4). */
function EndedWizard({
  callId,
  durationS,
  cards,
  review,
  perform,
  saveLog,
  onDone,
}: {
  callId: string | null;
  durationS: number;
  cards: readonly CardView[];
  review: Parameters<typeof afterCallItems>[0]["review"];
  perform?: Perform | undefined;
  saveLog?: SaveLog | undefined;
  onDone: () => void;
}) {
  const crm = useAttachedFor(callId); // SAFE-001: this call's record only
  const brief = crm.kind === "attached" ? crm.brief : null;
  const person = brief?.person ?? null;
  const zohoFlag = useFeature("zoho");
  const [zohoReady, setZohoReady] = useState<boolean | null>(null);
  const zohoItems = useMemo(
    () => (callId ? afterCallItems({ callId, brief, review }) : 0),
    [callId, brief, review],
  );
  return (
    <>
      {zohoFlag.state === "available" ? <ZohoReadyProbe onReady={setZohoReady} /> : null}
      <PostCallWizard
        callId={callId}
        durationS={durationS}
        cards={cards}
        whatsappSuggested={Boolean(person?.phone?.trim())}
        emailSuggested={Boolean(person?.email?.trim())}
        // Unknown (still loading) counts as ready: the feature itself is already "available".
        zohoSuggested={zohoReady !== false && zohoItems > 0}
        feedbackRateable={cards.some((c) => c.done && isRateable(c))}
        {...(perform ? { perform } : {})}
        {...(saveLog ? { saveLog } : {})}
        onFinish={onDone}
      />
    </>
  );
}

/** Mounted only when the Zoho feature is on: reports connected and not needing a reconnect. */
function ZohoReadyProbe({ onReady }: { onReady: (ready: boolean | null) => void }) {
  const { status } = useZoho();
  const ready = status === null ? null : Boolean(status.connected) && !status.needs_reconnect;
  useEffect(() => onReady(ready), [onReady, ready]);
  return null;
}

const styles = StyleSheet.create({
  bounded: { flex: 1, minHeight: 0 },
  grow: { flex: 1 },
  ended: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space.md },
  again: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space.md },
});
