/**
 * Home (owner, 21 Oct; UX-10, UX-43b, UX2-10 Quiet Home): what is next for me. The next meeting
 * in the title, the first-run steps until they are done, then at most four blocks: the header
 * with Start a call, the next meeting (24 h), Needs you and the last five calls. Today's
 * numbers live in Insights › Overview, the last call's tip in that call's History page, the
 * company line in Admin and the playbook count in Playbook (UX2-10). Agents never see model
 * names or company stats (draft D-050 (backlog)).
 */

import { Badge, Button, Icon, radius, space, Text, useTheme } from "@sotto/ui";
import { useRouter } from "expo-router";
import { useState } from "react";
import { ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { AppLink } from "../../components/AppLink";
import { allDeviceCalls, type DeviceCall, deviceCalls } from "../../lib/deviceHistory";
import {
  daysFromToday,
  formatSeconds,
  formatTime,
  formatWeekday,
  formatWhen,
} from "../../lib/format";
import { countKey, type Locale } from "../../lib/i18n";
import { useI18n } from "../../lib/locale";
import { useRole } from "../../lib/role";
import { useCloud } from "../../lib/useCloud";
import type { NeedsQuestion } from "../coach/ReviewQueueCard";
import type { MeetingCandidate } from "../crm/api";
import { NextMeeting } from "../crm/HomeMeetings";
import { useOpenCount } from "../escalations/store";
import { DueSteps } from "../followup";
import { callTitle } from "../history/title";
import { SetupChecklist } from "./SetupChecklist";

export function startOfToday(now = Date.now()): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** UX-25: questions this agent sent to the manager, newest first, from calls on this device
 * (agents cannot list the company inbox, draft D-050 (backlog)). */
export function myQuestions(calls: readonly DeviceCall[], max = 3): string[] {
  const out: string[] = [];
  for (const c of calls) {
    for (const e of [...c.transcript].reverse()) {
      const q = e.kind === "escalation" ? e.text.trim() : "";
      if (q && !out.includes(q)) out.push(q);
      if (out.length >= max) return out;
    }
  }
  return out;
}

/** UX-43b: the hero line: the next meeting, or a plain ready line. UX-002: a meeting on another
 * day says "tomorrow" or its weekday, so Monday's 11:00 never reads as today's. */
export function nextLine(
  t: ReturnType<typeof useI18n>["t"],
  locale: Locale,
  next: MeetingCandidate | null,
  now: Date = new Date(),
): string {
  if (!next || Number.isNaN(new Date(next.start).getTime())) return t("home.ready");
  // The title is often Latin inside an Arabic line: isolate its direction (FSI … PDI, UX-41).
  const title = `\u2068${next.title || t("meetings.untitled")}\u2069`;
  const time = formatTime(next.start, locale);
  const days = daysFromToday(next.start, now);
  if (days === 0) return t("home.next", { title, time });
  if (days === 1) return t("home.nextTomorrow", { title, time });
  return t("home.nextOn", { title, day: formatWeekday(next.start, locale), time });
}

/** UX2-10: Recent calls lists at most this many; "See all" opens History. */
export const RECENT_MAX = 5;

type NeedsSlot = React.ReactNode | ((questions: NeedsQuestion[]) => React.ReactNode);

/**
 * UX2-10 Quiet Home: at most four blocks — the header with Start a call, the next meeting,
 * Needs you (the `today` slot: reviews and open questions) and Recent calls. The first-run
 * checklist sits above them until it is done.
 */
export function HomeScreen({ today }: { today?: NeedsSlot } = {}) {
  const { t, locale } = useI18n();
  const { color } = useTheme();
  const router = useRouter();
  const cloud = useCloud();
  const { role } = useRole();
  const wide = useWindowDimensions().width >= 1000;
  const openCount = useOpenCount();
  const calls = deviceCalls();
  const [next, setNext] = useState<MeetingCandidate | null>(null);
  const me = cloud.status === "signed_in" ? cloud.me : null;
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
  const needs = typeof today === "function" ? today(questions) : today;

  return (
    <ScrollView
      style={{ backgroundColor: color.background }}
      contentContainerStyle={[styles.page, wide ? styles.pageWide : null]}
      testID="home"
    >
      {/* Quiet Paper Glass (D-041): the page header is plain type on the canvas, not a box. */}
      <View style={styles.hero} testID="home-header">
        <View style={styles.flex}>
          <Text
            variant={wide ? "pageTitle" : "title"}
            weight="semibold"
            accessibilityRole="header"
            testID="home-next"
          >
            {nextLine(t, locale, next)}
          </Text>
          <Text variant={wide ? "heading" : "body"} tone="muted">
            {me ? me.user.name : t("home.signedOut")}
          </Text>
        </View>
        <Button
          label={t("home.start")}
          onPress={() => router.push("/call?prepare=1")}
          testID="home-start"
        />
      </View>

      <SetupChecklist />

      <View style={styles.blocks} testID="home-blocks">
        {/* Owner request (14 Nov 2026): the next Zoho meeting, when one is within 24 hours. */}
        <NextMeeting onLoaded={(m) => setNext(m[0] ?? null)} />
        <View style={styles.blocks} testID="home-needs-slot">
          {needs}
          <DueSteps />
        </View>
        <Section
          title={t("home.recent")}
          testID="home-recent"
          action={
            calls.length > RECENT_MAX ? (
              <AppLink href="/history" accessibilityRole="link" testID="home-see-all">
                <Text variant="label" weight="medium" tone="primary">
                  {t("home.seeAll")}
                </Text>
              </AppLink>
            ) : null
          }
        >
          {calls.length === 0 ? (
            <Text tone="muted">{t("home.noCalls")}</Text>
          ) : (
            calls.slice(0, RECENT_MAX).map((c, i) => (
              <AppLink
                key={c.id}
                href={`/history/${c.id}`}
                accessibilityRole="link"
                testID={i === 0 ? "home-last-call" : `home-recent-${c.id}`}
                style={(state) => [
                  styles.callRow,
                  (state as { hovered?: boolean }).hovered
                    ? { backgroundColor: color.surfaceSunken }
                    : null,
                ]}
              >
                <View style={[styles.rowIcon, { backgroundColor: color.surfaceSunken }]}>
                  <Icon name="history" size={18} color={color.text} />
                </View>
                <View style={styles.flex}>
                  <Text weight="medium" numberOfLines={1}>
                    {i === 0
                      ? `${t("home.lastCall")} · ${callTitle(c.title, c.started_at, t)}`
                      : callTitle(c.title, c.started_at, t)}
                  </Text>
                  {/* UX-009: History's 24-hour Dubai clock, not the computer's 12-hour one. */}
                  <Text variant="label" tone="muted">
                    {`${formatWhen(new Date(c.started_at).toISOString(), locale)} · ${t(
                      countKey("home.cardsN", c.cards),
                      { n: c.cards },
                    )}`}
                  </Text>
                </View>
                {c.p95_ms !== null ? (
                  <Badge
                    label={formatSeconds(c.p95_ms, locale)}
                    tone={c.p95_ms <= 1500 ? "neutral" : "warning"}
                  />
                ) : null}
              </AppLink>
            ))
          )}
        </Section>
      </View>
      <Text variant="label" tone="muted" style={styles.powered}>
        {t("brand.poweredBy")}
      </Text>
    </ScrollView>
  );
}

function Section({
  title,
  children,
  testID,
  action,
}: {
  title: string;
  children: React.ReactNode;
  testID?: string;
  action?: React.ReactNode;
}) {
  const { color } = useTheme();
  return (
    <View
      testID={testID}
      style={[styles.section, { backgroundColor: color.surface, borderColor: color.border }]}
    >
      <View style={styles.sectionHead}>
        <Text variant="heading" weight="semibold" accessibilityRole="header" style={styles.flex}>
          {title}
        </Text>
        {action}
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { padding: space.xl, gap: space.xl, maxWidth: 880, width: "100%", alignSelf: "center" },
  pageWide: { paddingHorizontal: space.xxxl, paddingTop: space.xxxl },
  flex: { flex: 1, minWidth: 0 },
  hero: {
    flexDirection: "row",
    alignItems: "flex-end",
    flexWrap: "wrap",
    gap: space.lg,
    marginBottom: space.sm,
  },
  rowIcon: {
    width: 44,
    height: 44,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  // Outlined card (DESIGN-SYSTEM §4.4): surface, hairline, 22 px radius, no shadow.
  section: {
    padding: space.xl,
    gap: space.md,
    borderRadius: radius.xl,
    borderWidth: 1,
  },
  blocks: { gap: space.lg },
  sectionHead: { flexDirection: "row", alignItems: "center", gap: space.md },
  callRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingVertical: space.sm,
    paddingHorizontal: space.sm,
    marginHorizontal: -space.sm,
    borderRadius: radius.lg,
  },
  powered: { textAlign: "center", marginTop: space.md },
});
