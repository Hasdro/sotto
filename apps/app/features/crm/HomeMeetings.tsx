/**
 * Home / pre-call: the connected user's upcoming Zoho meetings (owner request, 14 Nov 2026;
 * UX-03h). Shown only when Zoho is connected; the next three, each with "Prepare" (binds the
 * meeting's brief to the next call and opens the call screen on the brief editor) and "Start
 * call with this meeting" (binds it and opens the call). The brief is carried into that call
 * (features/crm/attached.ts).
 */
import { Button, Icon, Panel, Stack, space, Text, useTheme } from "@sotto/ui";
import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { useFeature } from "../../components/FeatureGate";
import { useI18n } from "../../lib/locale";
import { useCloud } from "../../lib/useCloud";
import { useCallPhase } from "../call/CallSessionProvider";
import { type MeetingCandidate, zohoMeetingBrief, zohoMeetings } from "./api";
import { attachForNextCall } from "./attached";
import { mockLookup, mockMeetings } from "./mock";
import { type MeetingSource, UpcomingMeetings, whenText } from "./UpcomingMeetings";

/** How many meetings Home lists before "Show more" (UX-03: today's, up to 3). */
export const HOME_MEETINGS = 3;

export function HomeMeetings({
  source,
  brief = zohoMeetingBrief,
  onLoaded,
}: {
  source?: MeetingSource;
  brief?: typeof zohoMeetingBrief;
  onLoaded?: (meetings: MeetingCandidate[]) => void;
}) {
  const { t } = useI18n();
  const zoho = useFeature("zoho");
  const cloud = useCloud();
  // Development only: `/?mock=1` shows canned meetings for screenshots (never in a release).
  const mock =
    __DEV__ &&
    typeof globalThis.location?.search === "string" &&
    globalThis.location.search.includes("mock=1");
  // UX-004: which button is working, so it alone says "Opening…".
  const [busy, setBusy] = useState<{ id: string; action: "prepare" | "start" } | null>(null);
  const [problem, setProblem] = useState(false);
  // Review: a meeting picked during a live call replaced that call's record and brief (the live
  // cards, the saved brief and its History name). The next call is prepared after this one.
  const live = useCallPhase() === "live";
  if (!mock && (cloud.status !== "signed_in" || zoho.state !== "available")) return null;
  const from = source ?? (mock ? mockMeetings : undefined);
  const pull = mock ? mockLookup.meetingBrief : brief;
  /** Binds the meeting's brief to the next call, then opens the call screen (Prepare: on the
   * brief editor). */
  const bindCall = (m: MeetingCandidate, action: "prepare" | "start") => {
    setBusy({ id: m.id, action });
    setProblem(false);
    pull(m.id)
      .then((r) => {
        attachForNextCall(r.brief);
        router.push(action === "prepare" ? "/call?prepare=1" : "/call");
      })
      .catch(() => setProblem(true))
      .finally(() => setBusy(null));
  };
  const working = (action: "prepare" | "start") => (m: MeetingCandidate) =>
    busy?.id === m.id && busy.action === action;
  return (
    <Panel testID="home-meetings">
      <Stack gap="md">
        <Stack gap="xs">
          <Text variant="heading" weight="semibold" accessibilityRole="header">
            {t("meetings.title")}
          </Text>
          <Text variant="label" tone="muted">
            {t("meetings.subtitle")}
          </Text>
        </Stack>
        <UpcomingMeetings
          source={from}
          limit={HOME_MEETINGS}
          {...(onLoaded ? { onLoaded } : {})}
          actions={[
            {
              id: "prepare",
              label: t("meetings.prepare"),
              variant: "secondary",
              busy: busy !== null || live,
              working: working("prepare"),
              onPress: (m) => bindCall(m, "prepare"),
            },
            {
              id: "start",
              label: t("meetings.startWith"),
              variant: "primary",
              busy: busy !== null || live,
              working: working("start"),
              onPress: (m) => bindCall(m, "start"),
            },
          ]}
        />
        {live ? (
          <Text variant="label" tone="muted" testID="meetings-during-call">
            {t("meetings.duringCall")}
          </Text>
        ) : null}
        {problem ? (
          <Text variant="label" tone="muted" aria-live="polite" accessibilityLiveRegion="polite">
            {t("crm.error")}
          </Text>
        ) : null}
      </Stack>
    </Panel>
  );
}

const DAY_MS = 86_400_000;
/** A meeting that began a few minutes ago still counts as next (people join late). */
const GRACE_MS = 15 * 60_000;

/** UX2-10: the first meeting that starts within the next 24 hours, or null. */
export function nextWithinDay(
  meetings: readonly MeetingCandidate[],
  now: number = Date.now(),
): MeetingCandidate | null {
  for (const m of meetings) {
    const at = Date.parse(m.start);
    if (Number.isNaN(at)) continue;
    if (at >= now - GRACE_MS && at <= now + DAY_MS) return m;
  }
  return null;
}

/**
 * UX2-10 Quiet Home: one line for the next Zoho meeting in the coming 24 hours, with "Prepare"
 * (binds the meeting's brief and opens Call with the Context chat open). Nothing at all when
 * Zoho is not connected or no meeting is that close; the full list stays in the call's Context.
 */
export function NextMeeting({
  source,
  brief = zohoMeetingBrief,
  onLoaded,
  style,
}: {
  source?: MeetingSource;
  brief?: typeof zohoMeetingBrief;
  onLoaded?: (meetings: MeetingCandidate[]) => void;
  style?: StyleProp<ViewStyle>;
}) {
  const { t, locale } = useI18n();
  const { color } = useTheme();
  const zoho = useFeature("zoho");
  const cloud = useCloud();
  const live = useCallPhase() === "live";
  const mock =
    __DEV__ &&
    typeof globalThis.location?.search === "string" &&
    globalThis.location.search.includes("mock=1");
  const enabled = mock || (cloud.status === "signed_in" && zoho.state === "available");
  const from = source ?? (mock ? mockMeetings : undefined);
  const pull = mock ? mockLookup.meetingBrief : brief;
  const [next, setNext] = useState<MeetingCandidate | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(false);
  const loaded = useRef(onLoaded);
  loaded.current = onLoaded;

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const list = from ? from.meetings : zohoMeetings;
    list(1)
      .then((r) => {
        if (!alive) return;
        loaded.current?.(r.meetings);
        setNext(nextWithinDay(r.meetings));
      })
      .catch(() => {
        if (alive) setNext(null);
      });
    return () => {
      alive = false;
    };
  }, [enabled, from]);

  if (!enabled || !next) return null;
  const prepare = () => {
    setBusy(true);
    setProblem(false);
    pull(next.id)
      .then((r) => {
        attachForNextCall(r.brief);
        router.push("/call?prepare=1");
      })
      .catch(() => setProblem(true))
      .finally(() => setBusy(false));
  };
  return (
    <Panel testID="home-next-meeting" style={style}>
      <View style={styles.line}>
        <Icon name="calendar" size={20} color={color.textMuted} />
        <View style={styles.grow}>
          <Text variant="label" tone="muted">
            {t("home.nextMeeting")}
          </Text>
          <Text weight="medium" numberOfLines={1}>
            {`\u2068${next.title || t("meetings.untitled")}\u2069 · ${whenText(next.start, next.end, locale)}`}
          </Text>
        </View>
        <Button
          variant="secondary"
          label={busy ? t("meetings.opening") : t("meetings.prepare")}
          disabled={busy || live}
          onPress={prepare}
          testID="home-next-meeting-prepare"
        />
      </View>
      {problem ? (
        <Text variant="label" tone="muted" aria-live="polite" accessibilityLiveRegion="polite">
          {t("crm.error")}
        </Text>
      ) : null}
    </Panel>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space.md },
  grow: { flex: 1, minWidth: 160 },
});
