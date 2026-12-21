/**
 * Merged idle (pre-call) Call workspace (D-154): replaces the separate Home page.
 *
 * Shows a single muted "Next: …" line above the hero only when an upcoming meeting exists,
 * then the hero `ListenStart` panel ("Start call" + source chip, collapsed "Who is this call
 * with?" disclosure, and compact Practice / Test audio / Context ghost row), followed by
 * conditional "Up next" cards in a responsive 2-column grid (≥ 880 px) or 1-column stack.
 * Every "Up next" card renders only when it has real data.
 */
import { space, Text } from "@sotto/ui";
import { type ReactNode, useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { SafeBoundary } from "../../../components/SafeBoundary";
import { allDeviceCalls } from "../../../lib/deviceHistory";
import { countKey } from "../../../lib/i18n";
import { useI18n } from "../../../lib/locale";
import { useRole } from "../../../lib/role";
import type { Perform } from "../../actions/ActionCard";
import { type NeedsQuestion, ReviewQueueCard } from "../../coach/ReviewQueueCard";
import type { MeetingCandidate } from "../../crm/api";
import { NextMeeting } from "../../crm/HomeMeetings";
import { useOpenCount } from "../../escalations/store";
import { DueSteps } from "../../followup";
import { RecentCalls } from "../../home/RecentCalls";
import { SetupChecklist } from "../../home/SetupChecklist";
import { myQuestions, nextLine } from "../../home/upNext";
import type { AudioSource } from "../mic";
import type { Lookup } from "./CrmRail";
import { ListenStart } from "./ListenStart";

export type NeedsSlot = ReactNode | ((questions: NeedsQuestion[]) => ReactNode);

export type IdleWorkspaceProps = {
  /** The desktop app can hear the computer's sound (Zoom, Google Meet, softphones). */
  computer: boolean;
  /** The call app the desktop app sees on the microphone now (bundle id / process), if any. */
  callApp?: string | null;
  onStart: (source: AudioSource) => void;
  /** ZC-08: open the 5-second level check. */
  onCheck?: () => void;
  /** D-073: open the practice call (only when the bundle has the script). */
  onPractice?: (() => void) | undefined;
  /** D-154: open the Context panel (wide rail or narrow bottom sheet). */
  onOpenContext?: (() => void) | undefined;
  /** Dev mock call only: canned Zoho records (never in a release). */
  lookup?: Lookup | undefined;
  perform?: Perform | undefined;
  /** Optional override for the "Needs you" card (used in tests; defaults to ReviewQueueCard). */
  today?: NeedsSlot;
};

/** Content-column width at which "Up next" switches to a 2-column wrap grid. */
const TWO_COL_MIN_WIDTH = 880;

export function IdleWorkspace({
  computer,
  callApp = null,
  onStart,
  onCheck,
  onPractice,
  onOpenContext,
  lookup,
  perform,
  today,
}: IdleWorkspaceProps) {
  const { t, locale } = useI18n();
  const { role } = useRole();
  const openCount = useOpenCount();
  const windowWidth = useWindowDimensions().width;
  const [contentWidth, setContentWidth] = useState<number | null>(null);
  const [next, setNext] = useState<MeetingCandidate | null>(null);

  const twoCol = (contentWidth ?? windowWidth) >= TWO_COL_MIN_WIDTH;
  const cardStyle = twoCol ? styles.cardWide : undefined;
  const agent = role === "agent";

  // Open questions for Needs you: the team's open count for staff, an agent's own questions.
  const questions: NeedsQuestion[] = agent
    ? myQuestions(allDeviceCalls()).map((q, i) => ({
        id: `mine-${i}`,
        title: q,
        detail: t("home.needs.waiting"),
      }))
    : openCount > 0
      ? [
          {
            id: "open",
            title: t(countKey("home.needs.questions", openCount), { n: openCount }),
            detail: t("home.openQuestions"),
            action: { label: t("home.needs.answer"), href: "/playbook?tab=questions" },
          },
        ]
      : [];

  const needsNode =
    today !== undefined ? (
      typeof today === "function" ? (
        today(questions)
      ) : (
        today
      )
    ) : (
      <SafeBoundary name="home.reviewQueue">
        <ReviewQueueCard questions={questions} style={cardStyle} />
      </SafeBoundary>
    );

  return (
    <View
      testID="idle-workspace"
      style={styles.root}
      onLayout={(e) => setContentWidth(e.nativeEvent.layout.width)}
    >
      {next ? (
        <Text variant="secondary" tone="muted" testID="idle-next">
          {nextLine(t, locale, next)}
        </Text>
      ) : null}

      <ListenStart
        computer={computer}
        callApp={callApp}
        onStart={onStart}
        onCheck={onCheck}
        onPractice={onPractice}
        onOpenContext={onOpenContext}
        lookup={lookup}
        perform={perform}
      />

      <View testID="idle-up-next" style={[styles.grid, twoCol ? styles.gridWide : null]}>
        <SetupChecklist style={cardStyle} />
        <NextMeeting onLoaded={(m) => setNext(m[0] ?? null)} style={cardStyle} />
        {needsNode}
        <DueSteps style={cardStyle} />
        <RecentCalls style={cardStyle} />
      </View>
    </View>
  );
}

// D-164: one gap between every card (hero → Up next and inside the grid), and cards in the same
// row share a height, so no short card leaves a hole beside a tall one.
const styles = StyleSheet.create({
  root: { gap: space.xl },
  grid: { gap: space.xl },
  gridWide: { flexDirection: "row", flexWrap: "wrap", alignItems: "stretch" },
  cardWide: { flexBasis: 420, flexGrow: 1 },
});
