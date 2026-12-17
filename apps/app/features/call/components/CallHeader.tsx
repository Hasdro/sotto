import {
  Badge,
  Button,
  Icon,
  IconButton,
  LRI,
  minTouchTarget,
  PDI,
  radius,
  size,
  space,
  Text,
  useFocusRing,
  useGlassStyle,
  useTheme,
} from "@sotto/ui";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { SourceChip } from "../../../components/SourceChip";
import { useCallSource } from "../../../lib/callSource";
import { useI18n } from "../../../lib/locale";
import { shortcutKeys } from "../../../lib/platform";
import { VerticalPicker } from "../../verticals/VerticalPicker";
import { demoEnabled } from "../devGate";
import type { Phase } from "../session";
import { useCallText } from "../strings";
import { clock } from "./strings";

type Props = {
  /** UI-005: what this call is — "Practice call", the linked meeting or contact, else "Call". */
  title: string;
  /** The company, quiet beside the status (UI-005). */
  company: string;
  phase: Phase;
  /** Shown only in the live dot's tooltip (UX-06a). */
  mode: "fake" | "live";
  /** A practice call (scripted scenarios or the dev mock): the only mode word in the header. */
  practice?: boolean;
  startedAt: number | null;
  endedAt: number | null;
  mock: boolean;
  onEnd: () => void;
  wide: boolean;
  /** The context rail (transcript, notes; later prep and CRM): collapsed by default (T-050). */
  rail?: { open: boolean; onToggle: () => void } | null;
  /** Desktop app only (PROD-002): shows the floating mini window. */
  onMini?: (() => void) | null;
  /** UX-007: End was pressed and the call is finishing: no second End, the clock has stopped. */
  ending?: boolean;
  /** The End button's words ("End practice" on a practice call). */
  endLabel?: string;
};

/**
 * The context-rail toggle with its visible label on the start side, then the call's title with
 * the company, status and a running clock under it, and End call alone on the end side (UX-15,
 * UI-005). The status is plain text with one warm dot (T-050); the AI mode lives in that dot's
 * tooltip, and a practice call says so once, in its title (UX-06a, UI-005). The mock badge needs
 * the dev gate as well as `mock`.
 */
export function CallHeader({
  title,
  company,
  phase,
  mode,
  practice = false,
  startedAt,
  endedAt,
  mock,
  onEnd,
  wide,
  rail = null,
  onMini = null,
  ending = false,
  endLabel,
}: Props) {
  const { color } = useTheme();
  const { t } = useI18n();
  const ct = useCallText();
  const source = useCallSource();
  const miniHint = ct("mini.buttonHint", { keys: `${LRI}${shortcutKeys().mini}${PDI}` });
  return (
    <View
      testID="call-header"
      style={[styles.bar, { backgroundColor: color.background }, wide ? styles.barWide : null]}
    >
      {rail ? <RailToggle open={rail.open} onToggle={rail.onToggle} /> : null}
      <View style={styles.titleBlock}>
        <Text
          variant={wide ? "title" : "heading"}
          weight="semibold"
          numberOfLines={2}
          accessibilityRole="header"
          testID="call-title"
        >
          {title}
        </Text>
        <View style={styles.badges}>
          {company && company !== title ? (
            <Text variant="label" tone="muted" numberOfLines={1} testID="call-company">
              {company}
            </Text>
          ) : null}
          {phase === "live" && ending ? (
            <Text variant="label" weight="semibold" tone="muted" testID="status-ending">
              {ct("call.ending")}
            </Text>
          ) : null}
          {phase === "live" && !ending ? (
            <LiveStatus
              practice={practice}
              tip={`${t(mode === "live" ? "call.mode.live" : "call.mode.fake")} · ${t(
                mode === "live" ? "call.mode.liveHint" : "call.mode.fakeHint",
              )}`}
            />
          ) : null}
          {phase === "ended" ? (
            <Text variant="label" weight="semibold" tone="muted">
              {t("call.status.ended")}
            </Text>
          ) : null}
          {/* A practice call's title already says so (UI-005): no "Practice" chip as well. */}
          {phase !== "idle" && source && !(practice && source === "practice") ? (
            <SourceChip source={source} />
          ) : null}
          {/* D-158: switch the selling vertical mid-call; the next card uses it. */}
          {phase === "live" && !practice ? <VerticalPicker testID="vertical-switch" /> : null}
          {phase !== "idle" && startedAt !== null ? (
            <CallClock startedAt={startedAt} endedAt={endedAt} />
          ) : null}
          {mock && demoEnabled() ? (
            <Badge tone="notice" label={t("call.mockBadge")} testID="mock-badge" />
          ) : null}
        </View>
      </View>
      {onMini ? (
        wide ? (
          <Button
            variant="secondary"
            label={ct("mini.button")}
            leading={<Icon name="screen" size={16} color={color.text} />}
            onPress={onMini}
            accessibilityHint={miniHint}
            testID="mini-window-open"
          />
        ) : (
          <IconButton
            icon="screen"
            label={ct("mini.button")}
            onPress={onMini}
            accessibilityHint={miniHint}
            testID="mini-window-open"
          />
        )
      ) : null}
      {phase === "live" && !ending ? (
        <Button
          label={endLabel ?? t("call.end")}
          variant="danger"
          onPress={onEnd}
          testID="end-call"
        />
      ) : null}
    </View>
  );
}

/** "Live" with its dot; hover or focus shows the AI mode (UX-06a). */
/**
 * D-156: a real live call is the success family (green chip, green dot); a practice call is the
 * info family, so "live with a customer" never looks like a rehearsal or a link.
 */
function LiveStatus({ tip, practice }: { tip: string; practice: boolean }) {
  const { color } = useTheme();
  // Floating chrome (D-041): the tooltip is glass.
  const glass = useGlassStyle();
  const { t } = useI18n();
  const [shown, setShown] = useState(false);
  return (
    <Pressable
      testID="status-live"
      accessibilityRole="text"
      accessibilityLabel={t("call.status.live")}
      accessibilityHint={tip}
      onHoverIn={() => setShown(true)}
      onHoverOut={() => setShown(false)}
      onFocus={() => setShown(true)}
      onBlur={() => setShown(false)}
      style={[styles.status, { backgroundColor: practice ? color.infoFill : color.successFill }]}
    >
      <View
        testID="status-live-dot"
        style={[styles.liveDot, { backgroundColor: practice ? color.info : color.success }]}
      />
      <Text
        variant="label"
        weight="medium"
        color={practice ? color.onInfoFill : color.onSuccessFill}
      >
        {t("call.status.live")}
      </Text>
      {shown ? (
        <View testID="live-tooltip" pointerEvents="none" style={[styles.tip, glass]}>
          <Text variant="label">{tip}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

/** UX-15: a labelled toggle on the start side, away from End call. */
function RailToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const { color } = useTheme();
  const { t } = useI18n();
  const ct = useCallText();
  const focus = useFocusRing();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={ct("call.rail.label")}
      accessibilityHint={t(open ? "call.rail.hide" : "call.rail.show")}
      accessibilityState={{ expanded: open }}
      aria-expanded={open}
      onPress={onToggle}
      onFocus={focus.onFocus}
      onBlur={focus.onBlur}
      testID="rail-toggle"
      style={({ pressed }) => [
        styles.railToggle,
        // The neutral chip (D-041): gray fill, darker when the rail is open; no outline.
        { backgroundColor: open ? color.bubble : color.surfaceSunken },
        pressed ? styles.pressed : null,
        focus.ring,
      ]}
    >
      {/* A panel glyph: two columns, the start one is the panel (UX2-03: it opens there). */}
      <View style={[styles.railGlyph, { borderColor: color.text }]}>
        <View
          style={[
            styles.railGlyphPane,
            { borderEndColor: color.text },
            open ? { backgroundColor: color.text } : null,
          ]}
        />
      </View>
      <Text variant="label" weight="medium">
        {ct("call.rail.label")}
      </Text>
    </Pressable>
  );
}

/** Its own component so the once-a-second tick re-renders only this text. */
function CallClock({ startedAt, endedAt }: { startedAt: number; endedAt: number | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (endedAt !== null) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [endedAt]);
  const { color } = useTheme();
  return (
    <View style={styles.clock}>
      <Icon name="timer" size={14} color={color.textMuted} />
      <Text variant="label" weight="medium" tone="muted">
        {clock((endedAt ?? now) - startedAt)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  status: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs + 2,
    minHeight: 28,
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
  },
  liveDot: { width: size.dot, height: size.dot, borderRadius: radius.pill },
  railToggle: {
    minWidth: minTouchTarget,
    minHeight: minTouchTarget,
    paddingHorizontal: space.lg,
    borderRadius: radius.pill,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: space.sm,
  },
  tip: {
    position: "absolute",
    top: "100%",
    start: 0,
    marginTop: space.xs,
    zIndex: 10,
    minWidth: 220,
    borderRadius: radius.lg,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  railGlyph: {
    width: 20,
    height: 16,
    borderWidth: size.stroke,
    borderRadius: 3,
    flexDirection: "row",
    justifyContent: "flex-start",
  },
  railGlyphPane: { width: 7, borderEndWidth: size.stroke },
  pressed: { opacity: 0.8 },
  clock: { flexDirection: "row", alignItems: "center", gap: 4 },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
  },
  barWide: { paddingHorizontal: space.xxl, paddingVertical: space.lg },
  titleBlock: { flex: 1, gap: space.xs, minWidth: 0 },
  badges: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space.sm },
});
