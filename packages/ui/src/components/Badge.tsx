import { StyleSheet, View } from "react-native";
import { useTheme } from "../theme.tsx";
import { type CardKind, type Hex, radius, size, space } from "../tokens.ts";
import { Text } from "./Text.tsx";

/** Status tones say good / caution / bad / info (D-156). */
export type StatusTone = "success" | "caution" | "danger" | "info";

/**
 * Status tones (`success`, `caution`, `danger`, `info`) carry state; card-kind tones are only for
 * naming a card kind (they reuse the card palettes: tinted fill, ink text, accent dot).
 */
export type BadgeTone = CardKind | StatusTone | "neutral" | "primary" | "notice";

export type BadgeProps = {
  label: string;
  tone?: BadgeTone;
  /** A leading dot, e.g. the live indicator. */
  dot?: boolean;
  /** Allow long labels (e.g. Setup guide test results) to wrap inside narrow cards. */
  wrap?: boolean;
  testID?: string;
};

export function Badge({ label, tone = "neutral", dot = false, wrap = false, testID }: BadgeProps) {
  const theme = useTheme();
  const tones: Record<BadgeTone, { fill: Hex; text: Hex; dot: Hex }> = {
    neutral: {
      fill: theme.color.surfaceSunken,
      text: theme.color.text,
      dot: theme.color.textMuted,
    },
    primary: { fill: theme.color.primary, text: theme.color.onPrimary, dot: theme.color.onPrimary },
    notice: {
      fill: theme.color.noticeFill,
      text: theme.color.noticeText,
      dot: theme.color.noticeBorder,
    },
    success: {
      fill: theme.color.successFill,
      text: theme.color.onSuccessFill,
      dot: theme.color.success,
    },
    caution: {
      fill: theme.color.cautionFill,
      text: theme.color.onCautionFill,
      dot: theme.color.caution,
    },
    danger: {
      fill: theme.color.dangerFill,
      text: theme.color.onDangerFill,
      dot: theme.color.danger,
    },
    info: { fill: theme.color.infoFill, text: theme.color.onInfoFill, dot: theme.color.info },
    answer: { ...pick(theme.card.answer) },
    question: { ...pick(theme.card.question) },
    signal: { ...pick(theme.card.signal) },
    objection: { ...pick(theme.card.objection) },
    warning: { ...pick(theme.card.warning) },
    holding: { ...pick(theme.card.holding) },
  };
  const t = tones[tone];
  return (
    <View
      testID={testID}
      style={[styles.badge, wrap ? styles.wrapBadge : null, { backgroundColor: t.fill }]}
    >
      {dot ? <View style={[styles.dot, { backgroundColor: t.dot }]} /> : null}
      <Text
        variant="label"
        weight="medium"
        color={t.text}
        numberOfLines={wrap ? undefined : 1}
        style={styles.label}
      >
        {label}
      </Text>
    </View>
  );
}

function pick(c: { fill: Hex; text: Hex; accent: Hex }) {
  return { fill: c.fill, text: c.text, dot: c.accent };
}

const styles = StyleSheet.create({
  badge: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    maxWidth: "100%",
    flexShrink: 1,
    gap: space.xs + 2,
    paddingHorizontal: space.sm + 2,
    paddingVertical: space.xs - 1,
    borderRadius: radius.pill,
  },
  wrapBadge: {
    borderRadius: radius.md,
  },
  label: {
    flexShrink: 1,
  },
  dot: { width: size.dot, height: size.dot, borderRadius: radius.pill },
});
