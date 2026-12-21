import {
  Button,
  buttonInset,
  Collapsible,
  Dropdown,
  Mascot,
  Panel,
  radius,
  space,
  Text,
  ToggleRow,
  useTheme,
} from "@sotto/ui";
import { useEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { ExternalLinkButton } from "../../../components/ExternalLinkButton";
import { useFeature } from "../../../components/FeatureGate";
import { cloudOrigin } from "../../../lib/cloud";
import { allDeviceCalls } from "../../../lib/deviceHistory";
import { countKey } from "../../../lib/i18n";
import { useI18n } from "../../../lib/locale";
import { usePrefs } from "../../../lib/prefs";
import { useIsWide } from "../../../lib/responsive";
import type { Perform } from "../../actions/ActionCard";
import {
  matchPriorCalls,
  setPriorCallsEnabled,
  useAttachedState,
  useQuickContext,
} from "../../crm/attached";
import { VerticalPicker } from "../../verticals/VerticalPicker";
import { callAppName } from "../callApp";
import type { AudioSource } from "../mic";
import { useCallText } from "../strings";
import { type Lookup, ZohoPart } from "./CrmRail";

type Props = {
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
};

/** What the start screen offers, given what the app can hear and sees. Pure (UX-20). */
export function startPlan(
  computer: boolean,
  callApp: string | null,
): {
  primary: AudioSource;
  secondary: AudioSource | null;
  detected: boolean;
} {
  if (computer && callApp) return { primary: "computer", secondary: "mic", detected: true };
  return { primary: "mic", secondary: computer ? "computer" : null, detected: false };
}

/**
 * Before a real call (owner, 21 Oct; UX-20, UX2-14, D-154): one hero card with one primary button
 * ("Start call") and source chip on the same row. A detected call app makes the computer's sound
 * the source (exact, R4: the customer is the call's sound, the agent the microphone, never one
 * mixed track); otherwise the microphone. "Who is this call with?" (including prior-calls match)
 * stays collapsed in one Collapsible, and Practice call / Test audio / Context sit in a compact
 * ghost row below, their text on the card's content edge (D-164). Auto pick-up still starts by
 * itself. Every string comes from i18n.
 *
 * Practice (D-073, owner Q15): a quiet link to the neutral practice call, never typed lines.
 */
export function ListenStart({
  computer,
  callApp = null,
  onStart,
  onCheck,
  onPractice,
  onOpenContext,
  lookup,
  perform,
}: Props) {
  const tc = useCallText();
  const { t } = useI18n();
  const zoho = useFeature("zoho");
  const { color } = useTheme();
  const wide = useIsWide();
  const { autoPickup } = usePrefs();
  const quick = useQuickContext();
  const attached = useAttachedState();
  const crmPerson = attached.crm.kind === "attached" ? attached.crm.brief.person : null;
  const crmAccount = attached.crm.kind === "attached" ? attached.crm.brief.account : null;
  const matchName = crmPerson?.name ?? null;
  const linkedName =
    attached.crm.kind === "attached"
      ? (crmPerson?.name || attached.crm.brief.meeting?.title || "").trim()
      : "";
  const matchCompany = crmAccount?.name ?? null;
  const matchPhone = crmPerson?.phone ?? null;
  const matchTitle = crmPerson?.title ?? null;
  const matchedCount = useMemo(
    () =>
      quick.priorCalls
        ? matchPriorCalls(allDeviceCalls(), {
            name: matchName,
            company: matchCompany,
            phone: matchPhone,
            title: matchTitle,
          }).length
        : 0,
    [quick.priorCalls, matchName, matchCompany, matchPhone, matchTitle],
  );
  const plan = startPlan(computer, callApp);
  // UX2-14: the source follows what the app sees until the person picks one themselves.
  const [picked, setPicked] = useState<AudioSource | null>(null);
  useEffect(() => {
    if (!plan.secondary) setPicked(null);
  }, [plan.secondary]);
  const source: AudioSource = picked ?? plan.primary;
  const priorDesc = quick.priorCalls
    ? matchedCount > 0
      ? t(countKey("start.prior.matched", matchedCount), { n: matchedCount })
      : t("start.prior.none")
    : t("start.prior.off");
  const watching = computer && autoPickup && !plan.detected;
  const name = callAppName(callApp);
  const title = plan.detected
    ? name
      ? tc("start.detected", { app: name })
      : tc("start.detectedAny")
    : tc("start.title");
  const body = plan.detected ? tc("start.detectedBody") : !computer ? tc("start.webBody") : null;
  // D-154: one primary CTA; secondary tools sit in a compact ghost row.
  const tool = (label: string, onPress: () => void, testID: string) => (
    <Button variant="ghost" label={label} onPress={onPress} testID={testID} />
  );
  const computerLabel = name ?? t("start.source.computer");
  const who = zoho.state !== "no_permission";
  const tools = Boolean(onPractice || onCheck || onOpenContext);
  return (
    <Panel
      style={[
        styles.panel,
        wide ? null : styles.panelNarrow,
        // The last rows are 44 pt controls with air of their own: a smaller bottom padding keeps
        // the space under them equal to the space above the title.
        who || tools ? (wide ? styles.footWide : styles.footNarrow) : null,
      ]}
      testID="listen-start"
    >
      <View style={styles.head}>
        <Mascot state={plan.detected || watching ? "listening" : "idle"} size={48} />
        <View style={styles.headText}>
          <Text variant="title" weight="semibold" accessibilityRole="header" testID="start-title">
            {title}
          </Text>
          {body ? (
            <Text variant="body" tone="muted">
              {body}
            </Text>
          ) : null}
        </View>
      </View>
      {watching ? (
        <View
          testID="start-watching"
          style={[
            styles.watch,
            { backgroundColor: color.successFill, borderColor: color.successBorder },
          ]}
        >
          <View style={[styles.liveDot, { backgroundColor: color.success }]} />
          <Text variant="label" weight="medium" color={color.onSuccessFill}>
            {tc("start.watching")}
          </Text>
        </View>
      ) : null}
      <View style={[styles.actions, wide ? null : styles.actionsNarrow]}>
        <Button
          size="lg"
          label={tc("start.call")}
          onPress={() => onStart(source)}
          testID="start-call"
        />
        {plan.secondary ? (
          <Dropdown<AudioSource>
            variant="chip"
            prefix={t("start.source")}
            accessibilityLabel={t("start.source.change")}
            value={source}
            onChange={setPicked}
            options={[
              {
                value: "computer",
                label: computerLabel,
                description: t("start.source.computerBody"),
              },
              {
                value: "mic",
                label: t("start.source.mic"),
                description: t("start.source.micBody"),
              },
            ]}
            testID="start-source"
          />
        ) : (
          <Text variant="label" tone="muted" testID="start-source-fixed">
            {`${t("start.source")}: ${t("start.source.mic")}`}
          </Text>
        )}
        {/* D-158: what this call sells; hidden when the company has no verticals. */}
        <VerticalPicker />
      </View>
      {who || tools ? (
        <View style={styles.foot}>
          {/* UX2-04 & D-154: who the call is with (R10) + prior-calls match in one Collapsible. */}
          {who ? (
            <Collapsible
              title={t("context.chat.who")}
              {...(linkedName ? { summary: linkedName } : {})}
              testID="start-who"
            >
              <View style={styles.whoBody}>
                <ZohoPart lookup={lookup} perform={perform} />
                <ToggleRow
                  testID="prior-calls-toggle"
                  label={t("start.prior")}
                  description={priorDesc}
                  value={quick.priorCalls}
                  onValueChange={setPriorCallsEnabled}
                />
              </View>
            </Collapsible>
          ) : null}
          {tools ? (
            <View testID="start-tools" style={styles.tools}>
              {onPractice ? tool(tc("call.practiceTitle"), onPractice, "practice-open") : null}
              {onCheck ? tool(tc("check.open"), onCheck, "check-audio-open") : null}
              {onOpenContext
                ? tool(tc("call.rail.label"), onOpenContext, "idle-context-open")
                : null}
            </View>
          ) : null}
        </View>
      ) : null}
    </Panel>
  );
}

const styles = StyleSheet.create({
  // D-158/D-164: on web the dropdown lists are portalled above the page; on a native tablet they
  // still draw in the flow, so the card lets them extend past its edge and over the next card.
  panel: { gap: space.lg, padding: space.xl, overflow: "visible", zIndex: 1 },
  panelNarrow: { padding: space.lg },
  footWide: { paddingBottom: space.md },
  footNarrow: { paddingBottom: space.sm },
  // "Who is this call with?" and the quick links share one block: both rows carry 44 pt of air.
  foot: { gap: space.xs },
  head: { flexDirection: "row", alignItems: "center", gap: space.lg, flexWrap: "wrap" },
  headText: { flex: 1, gap: space.xs, minWidth: 220 },
  watch: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    alignSelf: "flex-start",
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.pill,
  },
  liveDot: { width: 8, height: 8, borderRadius: 4 },
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.md },
  whoBody: { gap: space.md },
  // Ghost buttons pad their label; pulling the row back puts the first label on the content edge.
  tools: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space.xs,
    marginStart: -buttonInset.md,
  },
  actionsNarrow: { flexDirection: "column", flexWrap: "nowrap", alignItems: "stretch" },
});

/** Phones (T-036): the phone app cannot hear another app's call yet (no native capture until
 * phone calling, Phase 4), so it says so instead of offering a start that fails. */
export function PhoneCallsLater({ onPractice }: { onPractice?: (() => void) | undefined } = {}) {
  const { t } = useI18n();
  const tc = useCallText();
  const wide = useIsWide();
  const origin = cloudOrigin();
  return (
    <Panel style={[styles.panel, wide ? null : styles.panelNarrow]} testID="phone-calls-later">
      <Text variant="title" weight="semibold" accessibilityRole="header">
        {t("call.phone.title")}
      </Text>
      <Text variant="body" tone="muted">
        {t("call.phone.body")}
      </Text>
      {origin ? (
        <ExternalLinkButton
          label={t("call.phone.download")}
          variant="secondary"
          url={`${origin}/downloads/`}
          testID="phone-downloads"
        />
      ) : null}
      {/* D-073: the practice call needs no call audio, so phones can try it too. */}
      {onPractice ? (
        <Button
          label={tc("practice.open")}
          variant="ghost"
          onPress={onPractice}
          testID="practice-open"
        />
      ) : null}
    </Panel>
  );
}
