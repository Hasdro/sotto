/**
 * Idle Call workspace "Needs you" (V3, UX2-10, D-154) + Morning Brief card (V5, off by default per D-152).
 * Mounted from the idle Call workspace.
 */

import { Badge, Button, IconButton, Panel, Popover, Stack, space, Text } from "@sotto/ui";
import { type Href, router } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { useFeature } from "../../components/FeatureGate";
import { SafeBoundary } from "../../components/SafeBoundary";
import { allDeviceCalls, type DeviceCall } from "../../lib/deviceHistory";
import { formatWhen } from "../../lib/format";
import type { Locale, StringKey } from "../../lib/i18n";
import { useI18n } from "../../lib/locale";
import { useCloud } from "../../lib/useCloud";
import { rowTitle } from "../history/title";
import {
  type CoachReviewItem,
  dismissReview,
  getMorningBrief,
  listReviewQueue,
  type MorningBrief,
  type MorningBriefPrefs,
  setMorningBriefPrefs,
  snoozeReview,
} from "./api";
import { briefLines } from "./brief";
import { useCoachText } from "./strings";
import { startReview, VoiceReviewHost } from "./VoiceReviewModal";

/** UX2-10: Needs you lists at most this many rows (reviews first, then open questions). */
export const NEEDS_MAX = 3;

/** An open question shown under Needs you: the team's open count (staff) or one the agent sent. */
export type NeedsQuestion = {
  id: string;
  title: string;
  detail: string;
  /** The page that answers it; none for an agent's own question waiting on the manager. */
  action?: { label: string; href: Href };
};

/**
 * UX2-10 "Needs you": pending call reviews and open questions, at most three rows, each titled
 * with the contact or company and the date (never the call's id), one "Review" action and an
 * overflow menu for the snooze choices and Dismiss. Hidden when there is nothing to do. The
 * morning brief (V5) keeps its own card above it.
 */
export function ReviewQueueCard({
  questions = [],
  style,
}: {
  questions?: readonly NeedsQuestion[];
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <SafeBoundary name="coach.home">
      <ReviewQueueInner questions={questions} style={style} />
    </SafeBoundary>
  );
}

function ReviewQueueInner({
  questions,
  style,
}: {
  questions: readonly NeedsQuestion[];
  style?: StyleProp<ViewStyle>;
}) {
  const tc = useCoachText();
  const { t, locale } = useI18n();
  const cloud = useCloud();
  const signedIn = cloud.status === "signed_in";
  const briefEnabled = signedIn && cloud.me?.features?.morning_brief?.state === "available";
  const reviewFeature = useFeature("call_review");
  const voiceFeature = useFeature("voice_coach");
  const reviewsAllowed =
    signedIn && (reviewFeature.state === "available" || voiceFeature.state === "available");
  const [reviews, setReviews] = useState<CoachReviewItem[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [brief, setBrief] = useState<MorningBrief | null>(null);
  const [briefPrefs, setBriefPrefs] = useState<MorningBriefPrefs | null>(null);

  const load = useCallback(async () => {
    if (reviewsAllowed) {
      try {
        const q = await listReviewQueue();
        setReviews(q.reviews);
        setPendingCount(q.pending_count);
      } catch {
        // Offline or unauthenticated — keep current list.
      }
    }
    if (briefEnabled) {
      try {
        const mb = await getMorningBrief();
        setBrief(mb.brief);
        setBriefPrefs(mb.prefs);
      } catch {
        // Ignore if server unreachable.
      }
    } else {
      setBrief(null);
      setBriefPrefs(null);
    }
  }, [briefEnabled, reviewsAllowed]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!reviewsAllowed && !briefEnabled && questions.length === 0) return null;

  async function handleSnooze(id: string, preset: "1h" | "tomorrow_morning" | "custom") {
    try {
      await snoozeReview(id, preset, {
        ...(preset === "custom" ? { until_ms: Date.now() + 3 * 3600_000 } : {}),
        timezone_offset_min: -new Date().getTimezoneOffset(),
      });
      await load();
    } catch {
      // Handled gracefully.
    }
  }

  async function handleDismiss(id: string) {
    try {
      await dismissReview(id);
      await load();
    } catch {
      // Handled gracefully.
    }
  }

  async function handleToggleBrief() {
    if (!briefPrefs) return;
    try {
      const next = await setMorningBriefPrefs(!briefPrefs.enabled);
      setBriefPrefs(next);
    } catch {
      // Handled gracefully.
    }
  }

  const reviewRows = reviews
    .slice(0, NEEDS_MAX)
    .map((item) => (
      <ReviewRow
        key={item.id}
        item={item}
        onSnooze={(preset) => handleSnooze(item.id, preset)}
        onDismiss={() => handleDismiss(item.id)}
      />
    ));
  const questionRows = questions
    .slice(0, Math.max(0, NEEDS_MAX - reviewRows.length))
    .map((q) => <QuestionRow key={q.id} question={q} />);
  const rows = [...reviewRows, ...questionRows];

  const showBrief = briefEnabled && Boolean(briefPrefs);
  if (!showBrief && rows.length === 0) {
    return <VoiceReviewHost onCompleted={() => void load()} />;
  }

  return (
    <Stack gap="md" testID="coach-home-cards" style={style}>
      {briefEnabled && briefPrefs ? (
        <Panel sunken testID="morning-brief-card">
          <Stack gap="xs">
            <View style={styles.headerRow}>
              <Text variant="label" weight="semibold" accessibilityRole="header">
                {tc("brief.title")}
              </Text>
              <Button
                variant="outline"
                label={briefPrefs.enabled ? tc("brief.off") : tc("brief.on")}
                onPress={handleToggleBrief}
                testID="morning-brief-toggle"
              />
            </View>
            {briefPrefs.enabled && brief
              ? briefLines(brief.content, tc, locale).map((line) => (
                  <Text key={line} variant="label" testID="morning-brief-line">
                    {line}
                  </Text>
                ))
              : null}
          </Stack>
        </Panel>
      ) : null}

      {rows.length > 0 ? (
        <Panel testID="home-needs">
          <Stack gap="sm">
            <View style={styles.headerRow}>
              <Text variant="heading" weight="semibold" accessibilityRole="header">
                {t("home.needs")}
              </Text>
              {pendingCount > 0 ? (
                <Badge
                  label={tc("queue.badge", { count: pendingCount })}
                  testID="review-queue-badge"
                />
              ) : null}
            </View>
            {rows}
          </Stack>
        </Panel>
      ) : null}
      <VoiceReviewHost onCompleted={() => void load()} />
    </Stack>
  );
}

/** The row's title: the linked contact or company of the call kept on this device, else a plain
 * "Call review"; never the call's id. */
export function reviewTitle(
  item: Pick<CoachReviewItem, "call_id" | "created_at">,
  calls: readonly Pick<DeviceCall, "id" | "title" | "company" | "started_at">[],
  t: (key: StringKey) => string,
  untitled: string,
  locale: Locale,
): { title: string; when: string } {
  const call = calls.find((c) => c.id === item.call_id);
  const at = call?.started_at ?? item.created_at;
  const when = formatWhen(new Date(at).toISOString(), locale);
  if (!call) return { title: untitled, when };
  return {
    title: rowTitle({ customer: call.title, company: call.company ?? "", startedAt: at }, t),
    when,
  };
}

function ReviewRow({
  item,
  onSnooze,
  onDismiss,
}: {
  item: CoachReviewItem;
  onSnooze: (preset: "1h" | "tomorrow_morning" | "custom") => void;
  onDismiss: () => void;
}) {
  const tc = useCoachText();
  const { t, locale } = useI18n();
  const [menu, setMenu] = useState(false);
  const { title, when } = reviewTitle(item, allDeviceCalls(), t, tc("queue.untitled"), locale);
  const choose = (run: () => void) => () => {
    setMenu(false);
    run();
  };
  const menuItems: { id: string; label: string; run: () => void }[] = [
    { id: "snooze-1h", label: tc("queue.snooze1h"), run: () => onSnooze("1h") },
    {
      id: "snooze-tomorrow",
      label: tc("queue.snoozeTomorrow"),
      run: () => onSnooze("tomorrow_morning"),
    },
    { id: "snooze-custom", label: tc("queue.snoozePick"), run: () => onSnooze("custom") },
    { id: "dismiss", label: tc("queue.dismiss"), run: onDismiss },
  ];
  return (
    <View style={styles.row} testID={`review-item-${item.id}`}>
      <View style={styles.grow}>
        <Text weight="medium" numberOfLines={1} testID={`review-title-${item.id}`}>
          {`\u2068${title}\u2069`}
        </Text>
        <Text variant="label" tone="muted">
          {item.status === "snoozed" ? `${when} · ${tc("queue.snoozed")}` : when}
        </Text>
      </View>
      <Button
        variant="secondary"
        label={tc("queue.review")}
        onPress={() => startReview(item.call_id, item.id)}
        testID={`review-start-${item.id}`}
      />
      <Popover
        open={menu}
        onClose={() => setMenu(false)}
        role="menu"
        align="end"
        accessibilityLabel={tc("queue.more")}
        trigger={
          <IconButton
            icon="more"
            label={tc("queue.more")}
            onPress={() => setMenu((o) => !o)}
            testID={`review-more-${item.id}`}
          />
        }
      >
        {menuItems.map((m) => (
          <Button
            key={m.id}
            variant="ghost"
            label={m.label}
            onPress={choose(m.run)}
            testID={`review-${m.id}-${item.id}`}
          />
        ))}
      </Popover>
    </View>
  );
}

function QuestionRow({ question: q }: { question: NeedsQuestion }) {
  return (
    <View style={styles.row} testID={`needs-question-${q.id}`}>
      <View style={styles.grow}>
        <Text weight="medium" numberOfLines={2}>
          {q.title}
        </Text>
        <Text variant="label" tone="muted">
          {q.detail}
        </Text>
      </View>
      {q.action ? (
        <Button
          variant="secondary"
          label={q.action.label}
          onPress={() => q.action && router.push(q.action.href)}
          testID={`needs-question-${q.id}-open`}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space.sm },
  grow: { flex: 1, minWidth: 160 },
  // Wraps instead of squeezing the title when the card is narrow (Home's side column, UX-003).
  headerRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.xs,
  },
});
