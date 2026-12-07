/**
 * The after-call review (owner, 21 Oct; UX-27; D-155): a calm summary first — the mascot's mood
 * and the coach's tip, then the chance to close (Likely / Unclear / Unlikely) and the customer's
 * mood as labelled badges, and deal-risk signals labelled AI-estimated (INT-07) only when there
 * are any. Everything else (summary, scores, talk time, strengths, the full transcript link) is
 * under Details, collapsed. Two columns from 960 px of available width, one below.
 * `variant="wizard"` drops the outer box (the post-call shell already frames it). No emoji:
 * colour, shape and words.
 */
import type { CallReview, ReviewDimension } from "@sotto/engine";
import { chanceBand, REVIEW_DIMENSIONS } from "@sotto/engine";
import {
  Badge,
  type BadgeTone,
  Button,
  Disclosure,
  type Hex,
  Mascot,
  moodFor,
  radius,
  space,
  Text,
  useTheme,
} from "@sotto/ui";
import { router } from "expo-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";
import { deviceCall, useReview } from "../../lib/deviceHistory";
import { useI18n } from "../../lib/locale";
import { setPrefs } from "../../lib/prefs";
import { TalkMeter } from "../call/components/TalkMeter";
import { noReviewReason } from "./noReview";
import { useReviewText } from "./strings";

/** At or above this available width the review uses two columns (3fr / 2fr). */
export const REVIEW_TWO_COLUMN_MIN = 960;
/** Risk rows shown in the summary; the rest are under Details. */
const RISKS_SHOWN = 3;

export type CallReviewPanelProps = {
  callId: string | null;
  /** "wizard": no outer bordered box (the post-call shell frames it) and a transcript link. */
  variant?: "default" | "wizard";
  /** Width of the area the review sits in, when the caller measures it (the wizard); otherwise
   * the panel measures itself. */
  layoutWidth?: number;
  /** An action for the summary column, e.g. the wizard's "Talk it through". */
  talkAction?: ReactNode;
};

export function CallReviewPanel({
  callId,
  variant = "default",
  layoutWidth,
  talkAction,
}: CallReviewPanelProps) {
  const { t } = useI18n();
  const { color } = useTheme();
  const state = useReview(callId);
  const [ownWidth, setOwnWidth] = useState(0);
  const boxed = variant !== "wizard";
  const shell = (children: ReactNode) => (
    <View
      testID={`review-${state.status}`}
      onLayout={(e) => setOwnWidth(e.nativeEvent.layout.width)}
      style={
        boxed
          ? [styles.panel, { backgroundColor: color.surface, borderColor: color.border }]
          : styles.bare
      }
    >
      {children}
    </View>
  );
  if (state.status === "pending") {
    return shell(
      <View style={styles.row}>
        <Mascot state="reviewing" size={44} />
        <View style={styles.flex}>
          <Text weight="semibold">{t("review.pending.title")}</Text>
          <Text variant="label" tone="muted">
            {t("review.pending.body")}
          </Text>
        </View>
        {talkAction}
      </View>,
    );
  }
  if (state.status === "none") {
    const reason = noReviewReason(callId ? deviceCall(callId) : null);
    return shell(
      <View style={styles.row}>
        <Mascot mood="noResult" size={44} label={t("review.mood.noResult")} />
        <Text variant="label" tone="muted" style={styles.flex} testID={`review-none-${reason}`}>
          {t(`review.none.${reason}`)}
        </Text>
        {reason === "failed" ? (
          <Button
            variant="outline"
            label={t("review.none.report")}
            onPress={() => {
              setPrefs({ bugReportRequested: true }); // Settings opens the report form
              router.push("/settings");
            }}
            testID="review-none-report"
          />
        ) : null}
      </View>,
    );
  }
  const width = layoutWidth && layoutWidth > 0 ? layoutWidth : ownWidth;
  return shell(
    <Review
      review={state.review}
      callId={callId}
      twoColumn={width >= REVIEW_TWO_COLUMN_MIN}
      transcriptLink={variant === "wizard"}
      talkAction={talkAction}
    />,
  );
}

const CHANCE_TONE: Record<"high" | "medium" | "low", BadgeTone> = {
  high: "answer", // success family until Job 5 adds semantic tokens
  medium: "objection", // caution (amber)
  low: "warning", // danger
};
const MOOD_TONE: Record<CallReview["sentiment"], BadgeTone> = {
  positive: "answer",
  neutral: "neutral",
  negative: "warning",
};

function Review({
  review,
  callId,
  twoColumn,
  transcriptLink,
  talkAction,
}: {
  review: CallReview;
  callId: string | null;
  twoColumn: boolean;
  transcriptLink: boolean;
  talkAction: ReactNode;
}) {
  const { t } = useI18n();
  const rt = useReviewText();
  const { card, color } = useTheme();
  const tone = (v: number): Hex =>
    v >= 7 ? card.answer.accent : v >= 4 ? card.objection.accent : card.warning.accent;
  const resultMood = moodFor(review.success, review.sentiment);
  const band = chanceBand(review.success);
  const lines = (callId ? (deviceCall(callId)?.transcript ?? []) : []).flatMap((e, i) =>
    e.kind === "line" ? [{ id: i, speaker: e.speaker, text: e.text, atMs: e.at_ms }] : [],
  );
  const risks = review.risks ?? [];
  const shownRisks = risks.slice(0, RISKS_SHOWN);
  const moreRisks = risks.slice(RISKS_SHOWN);
  const riskText = (r: (typeof risks)[number]) =>
    r.quote ? `${r.reason} · “${r.quote}”` : r.reason;
  return (
    <View style={styles.body}>
      {/* UX-27: the summary first — tip and mood on the start side, chance and mood badges on
          the end side (stacked below 960 px). */}
      <View style={twoColumn ? styles.columns : styles.body} testID="review-line">
        <View style={[styles.gap, twoColumn ? styles.mainCol : null]} testID="review-main">
          <View style={styles.tipRow}>
            <Mascot
              mood={resultMood}
              sentiment={review.sentiment}
              size={40}
              label={t(`review.mood.${resultMood}`)}
            />
            <View style={styles.flex} testID="review-tip">
              <Text variant="label" weight="semibold" tone="muted">
                {t("review.tip")}
              </Text>
              <Text variant="heading" weight="semibold" accessibilityRole="header">
                {review.tip}
              </Text>
            </View>
          </View>
          {shownRisks.length > 0 ? (
            <View
              style={[
                styles.risks,
                {
                  backgroundColor: card.objection.fill,
                  borderStartColor: card.objection.accent,
                },
              ]}
              testID="review-risks"
            >
              <View style={styles.row}>
                <Text variant="label" weight="semibold" color={card.objection.text}>
                  {rt("rv.risks")}
                </Text>
                <View style={[styles.tag, { borderColor: color.border }]}>
                  <Text variant="label" tone="muted">
                    {rt("rv.aiEstimated")}
                  </Text>
                </View>
              </View>
              {shownRisks.map((r) => (
                <View key={r.reason} style={styles.point}>
                  <View style={[styles.dot, { backgroundColor: card.warning.accent }]} />
                  <Text variant="label" style={styles.flex} color={card.objection.text}>
                    {riskText(r)}
                  </Text>
                </View>
              ))}
              {moreRisks.length > 0 ? (
                <Text variant="label" tone="muted" testID="review-risks-more">
                  {rt("rv.moreRisks", { n: moreRisks.length })}
                </Text>
              ) : null}
            </View>
          ) : null}
        </View>
        <View style={[styles.gap, twoColumn ? styles.sideCol : null]} testID="review-summary">
          <View style={styles.badgeRow}>
            <Text variant="label" weight="semibold" tone="muted">
              {rt("rv.chanceLabel")}
            </Text>
            <View
              testID="review-chance"
              accessible
              accessibilityLabel={rt("rv.chance.a11y", {
                band: rt(`rv.chance.${band}`),
                n: review.success,
              })}
            >
              <Badge tone={CHANCE_TONE[band]} dot label={rt(`rv.chance.${band}`)} />
            </View>
            <Text
              variant="label"
              weight="semibold"
              style={styles.num}
              importantForAccessibility="no"
              aria-hidden
            >
              {`${review.success}%`}
            </Text>
          </View>
          <View style={styles.badgeRow}>
            <Text variant="label" weight="semibold" tone="muted">
              {rt("rv.mood")}
            </Text>
            <Badge
              tone={MOOD_TONE[review.sentiment]}
              dot
              label={t(`review.mood.${review.sentiment}`)}
              testID="review-mood"
            />
          </View>
          {talkAction ? <View style={styles.action}>{talkAction}</View> : null}
        </View>
      </View>

      <Disclosure
        title={rt("rv.details")}
        summary={rt("rv.detailsSummary")}
        testID="review-details"
      >
        <View style={styles.body}>
          {review.summary ? (
            <View style={styles.gap}>
              <Text variant="label" weight="semibold" tone="muted">
                {rt("rv.summary")}
              </Text>
              <Text variant="label">{review.summary}</Text>
            </View>
          ) : null}
          {moreRisks.length > 0 ? (
            <View style={styles.gap} testID="review-risks-rest">
              {moreRisks.map((r) => (
                <View key={r.reason} style={styles.point}>
                  <View style={[styles.dot, { backgroundColor: card.warning.accent }]} />
                  <Text variant="label" style={styles.flex}>
                    {riskText(r)}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
          <View style={styles.gap}>
            <View style={styles.between}>
              <Text weight="semibold">{t("review.success")}</Text>
              <Text
                variant="heading"
                weight="semibold"
                color={tone(review.success / 10)}
                style={styles.num}
              >
                {`${review.success}%`}
              </Text>
            </View>
            <Slider
              value={review.success / 100}
              fill={tone(review.success / 10)}
              big
              testID="review-success"
            />
          </View>
          <View style={styles.grid}>
            {REVIEW_DIMENSIONS.map((d: ReviewDimension) => (
              <View key={d} style={styles.cell}>
                <View style={styles.between}>
                  <Text variant="label" weight="medium">
                    {t(`review.dim.${d}`)}
                  </Text>
                  <Text variant="label" weight="semibold" style={styles.num}>
                    {`${review.scores[d]}/10`}
                  </Text>
                </View>
                <Slider value={review.scores[d] / 10} fill={tone(review.scores[d])} />
              </View>
            ))}
          </View>
          {lines.length > 0 ? (
            <View style={styles.gap} testID="review-talk">
              <Text variant="label" weight="semibold" tone="muted">
                {rt("rv.talk")}
              </Text>
              <TalkMeter lines={lines} variant="full" />
            </View>
          ) : null}
          <View style={styles.lists}>
            <Points
              title={t("review.strengths")}
              items={review.strengths}
              dot={card.answer.accent}
            />
            <Points
              title={t("review.improve")}
              items={review.improve}
              dot={card.objection.accent}
            />
          </View>
          <Text variant="label" tone="muted">
            {t("review.disclaimer")}
          </Text>
          {transcriptLink && callId ? (
            <View style={styles.action}>
              <Button
                variant="ghost"
                label={rt("rv.openTranscript")}
                onPress={() => router.push(`/history/${callId}`)}
                testID="review-open-transcript"
              />
            </View>
          ) : null}
        </View>
      </Disclosure>
    </View>
  );
}

function Points({ title, items, dot }: { title: string; items: string[]; dot: Hex }) {
  if (items.length === 0) return null;
  return (
    <View style={styles.points}>
      <Text variant="label" weight="semibold" tone="muted">
        {title}
      </Text>
      {items.map((p) => (
        <View key={p} style={styles.point}>
          <View style={[styles.dot, { backgroundColor: dot }]} />
          <Text variant="label" style={styles.flex}>
            {p}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** A read-only slider: a track, a fill that grows in, and a knob at the value. */
function Slider({
  value,
  fill,
  big = false,
  testID,
}: {
  value: number;
  fill: Hex;
  big?: boolean;
  testID?: string;
}) {
  const { color } = useTheme();
  const grow = useRef(new Animated.Value(0)).current;
  const v = Math.min(1, Math.max(0, value));
  useEffect(() => {
    Animated.timing(grow, {
      toValue: v,
      duration: 700,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    }).start();
  }, [grow, v]);
  const h = big ? 10 : 6;
  const knob = big ? 18 : 12;
  const width = grow.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"] });
  return (
    <View
      testID={testID}
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: 100, now: Math.round(v * 100) }}
      style={[styles.track, { height: knob, justifyContent: "center" }]}
    >
      <View
        style={[
          styles.rail,
          { height: h, borderRadius: h / 2, backgroundColor: color.surfaceSunken },
        ]}
      >
        <Animated.View style={{ width, height: h, borderRadius: h / 2, backgroundColor: fill }} />
      </View>
      <Animated.View
        style={[
          styles.knob,
          {
            width: knob,
            height: knob,
            borderRadius: knob / 2,
            borderColor: fill,
            backgroundColor: color.surface,
            // RTL-safe: the knob sits from the reading-start edge (mirrors in Arabic).
            start: grow.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"] }),
            marginStart: -knob / 2,
          },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    padding: space.xl,
    borderRadius: radius.xl,
    borderWidth: 1,
    gap: space.md,
  },
  bare: { gap: space.md },
  body: { gap: space.lg },
  columns: { flexDirection: "row", alignItems: "flex-start", gap: space.xl },
  mainCol: { flex: 3, minWidth: 0 },
  sideCol: { flex: 2, minWidth: 0 },
  tipRow: { flexDirection: "row", alignItems: "flex-start", gap: space.md },
  risks: {
    gap: space.xs,
    padding: space.md,
    borderRadius: radius.md,
    borderStartWidth: 4,
  },
  badgeRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space.sm },
  action: { flexDirection: "row", justifyContent: "flex-start" },
  row: { flexDirection: "row", alignItems: "center", gap: space.md, flexWrap: "wrap" },
  flex: { flex: 1, minWidth: 0 },
  between: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    gap: space.sm,
  },
  gap: { gap: space.sm },
  num: { fontVariant: ["tabular-nums"] },
  dot: { width: 8, height: 8, borderRadius: 4 },
  tag: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.pill,
    paddingHorizontal: space.sm,
  },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: space.lg },
  cell: { flexGrow: 1, flexBasis: 220, gap: space.xs },
  track: { position: "relative" },
  rail: { overflow: "hidden" },
  knob: { position: "absolute", borderWidth: 3 },
  lists: { flexDirection: "row", flexWrap: "wrap", gap: space.xl },
  points: { flexGrow: 1, flexBasis: 220, gap: space.xs },
  point: { flexDirection: "row", alignItems: "center", gap: space.sm },
});
