/**
 * The hero of the product (DESIGN-SYSTEM §5.3): one suggestion, read at arm's length in one second.
 *
 * Meaningful colour (D-156, amends D-041): every card kind has its own hue, so intent reads in
 * under 0.3 s mid-call. The card is the reference's message bubble (22 px, one 6 px tail corner at
 * the bottom of the reading-start side) in the kind's soft tinted fill, with a 1 px crisp border,
 * an accent stripe on the reading-start edge (6 px hero, 4 px compact) and a labelled kind badge
 * (accent pill, `onAccent` glyph + word): hue, glyph and word, so colour is never the only cue.
 * The sentence stays dark ink on the pale tint. Holding is neutral with a dashed outline; a live
 * "tip" uses the calm signal tint. Source and the R2 notice are one short line under the
 * sentence, and the card prints no timing (UX-11; R1 timing is logged per card, not shown).
 *
 * Text arrives as a stream; the component renders whatever it is given with no entrance
 * animation, so the first delta is visible on the very next frame (R1). A caret marks a card
 * that is still streaming; it disappears when `done` is true.
 */
import { Platform, Pressable, StyleSheet, View } from "react-native";
import { useDirection, useTheme } from "../theme.tsx";
import {
  type CardKind,
  type Hex,
  layout,
  minTouchTarget,
  radius,
  size as sizes,
  space,
} from "../tokens.ts";
import { isActivationKey, keyOf, useFocusRing } from "./focus.ts";
import { Text } from "./Text.tsx";

/** Mirrors the card protocol's `source` (packages/shared card.ts). */
export type SuggestionSource = "playbook" | "ai" | "backup" | "holding";
/** Mirrors the card protocol's `presentation` (packages/shared card.ts). */
export type SuggestionPresentation = "say" | "tip" | "warning" | "holding";

export type SuggestionCardStrings = {
  /** e.g. "Answer", "Ask next". */
  type: string;
  /** e.g. "From your playbook", "AI answer". */
  source: string;
  /** Shown for ai/backup cards when the worker sent no label (R2). Read in full by screen readers. */
  notInPlaybook: string;
  /** The visible form of the R2 notice under the sentence, e.g. "Not in playbook — check first". */
  notInPlaybookShort?: string;
  /** Screen-reader suffix while text is still arriving. */
  streaming: string;
};

export type SuggestionCardProps = {
  type: CardKind;
  source: SuggestionSource;
  text: string;
  done: boolean;
  /** The worker's label (already localised). Wins over the built-in notice text. */
  label?: string | null;
  /** Live call mode (Slice 6): shows crisp suggestion text only on normal cards. */
  live?: boolean;
  /** Live presentation mode ("say" | "tip" | "warning" | "holding"). */
  presentation?: SuggestionPresentation | null;
  variant?: "hero" | "compact";
  /** Hero only: the larger type size used from the wide breakpoint up. */
  wide?: boolean;
  strings: SuggestionCardStrings;
  /** Compact only: show the whole sentence instead of two lines (one card open at a time). */
  expanded?: boolean;
  /** Compact only: an older card stepping back; the sentence uses the muted text token. */
  quiet?: boolean;
  /**
   * Compact only: name the card's type and source in the line under the sentence ("Answer ·
   * From your playbook"). For History (UX-010), where the edge colours have no legend.
   */
  labelled?: boolean;
  /** Hero only (D-165): live "Got it" card-release checkbox row. */
  gotIt?:
    | {
        label: string;
        checked: boolean;
        onToggle: () => void;
        hint?: string | null | undefined;
      }
    | null
    | undefined;
  testID?: string;
};

const GLYPH: Record<CardKind, string> = {
  answer: "“",
  question: "?",
  objection: "≠",
  signal: "↗",
  warning: "!",
  holding: "…",
};

/** Glyphs that point a direction are mirrored in RTL (DESIGN.md §8). */
const GLYPH_RTL: Partial<Record<CardKind, string>> = { answer: "”", question: "؟", signal: "↖" };

/** Whether the R2 notice shows, and its text. */
export function noticeFor(
  source: SuggestionSource,
  label: string | null | undefined,
  fallback: string,
): string | null {
  if (label) return label;
  return source === "ai" || source === "backup" ? fallback : null;
}

export function SuggestionCard({
  type,
  source,
  text,
  done,
  label,
  live = false,
  presentation,
  variant = "hero",
  wide = false,
  strings,
  expanded = false,
  quiet = false,
  labelled = false,
  gotIt = null,
  testID,
}: SuggestionCardProps) {
  const theme = useTheme();
  const direction = useDirection();
  const effectivePresentation: SuggestionPresentation =
    presentation ??
    (type === "warning"
      ? "warning"
      : type === "holding" || source === "holding"
        ? "holding"
        : "say");
  const holding = type === "holding" || source === "holding" || effectivePresentation === "holding";
  const warning = !holding && (type === "warning" || effectivePresentation === "warning");
  const isTip = !holding && !warning && effectivePresentation === "tip";
  const visualKind: CardKind = warning ? "warning" : holding ? "holding" : type;
  const c = theme.card[visualKind];
  const suppressLiveChrome = live && !holding && !warning;
  const notice = suppressLiveChrome
    ? null
    : live && warning
      ? (label ?? null)
      : noticeFor(source, label, strings.notInPlaybook);
  // The visible line: the worker's label, else the short built-in notice (R2).
  const shown = suppressLiveChrome
    ? null
    : live && warning
      ? (label ?? null)
      : noticeFor(source, label, strings.notInPlaybookShort ?? strings.notInPlaybook);
  const sourceLine = live || notice || holding ? null : strings.source;
  const glyph =
    direction === "rtl" ? (GLYPH_RTL[visualKind] ?? GLYPH[visualKind]) : GLYPH[visualKind];
  const id = (part: string) => (testID ? `${testID}-${part}` : undefined);
  const a11yLabel = [strings.type, notice, text, done ? null : strings.streaming]
    .filter(Boolean)
    .join(". ");

  const fill = isTip ? theme.color.signalFill : c.fill;
  const ink = isTip ? theme.color.onSignalFill : c.text;
  const muted = isTip ? theme.color.onSignalFill : c.muted;
  const accent = isTip ? theme.color.signal : c.accent;
  const onAccent = isTip ? theme.color.onPrimary : c.onAccent;
  const edge = holding
    ? { borderColor: c.accent, borderStyle: "dashed" as const, borderWidth: sizes.stroke }
    : {
        borderColor: isTip ? theme.color.border : c.border,
        borderWidth: 1,
        borderStartColor: accent,
      };

  if (variant === "compact") {
    return (
      <View
        testID={testID}
        accessible
        accessibilityLabel={a11yLabel}
        style={[
          styles.compact,
          { backgroundColor: fill },
          edge,
          holding ? null : { borderStartWidth: sizes.bar },
        ]}
      >
        <Disc glyph={glyph} fill={accent} ink={isTip ? onAccent : c.fill} size={sizes.iconSm} />
        <View style={styles.compactBody}>
          <Text
            variant="cardCompact"
            color={quiet ? muted : ink}
            numberOfLines={expanded ? undefined : 2}
          >
            {text}
          </Text>
          {labelled && !live ? (
            <Text variant="label" color={muted} testID={id("kind")}>
              <Text variant="label" weight="semibold" color={muted}>
                {strings.type}
              </Text>
              {shown || sourceLine ? ` · ${shown ?? sourceLine}` : ""}
            </Text>
          ) : shown ? (
            <Text variant="label" color={muted} numberOfLines={1}>
              {shown}
            </Text>
          ) : null}
        </View>
      </View>
    );
  }

  const heroFill = isTip ? fill : c.heroFill;
  const heroText = isTip ? ink : c.heroText;
  const heroMuted = isTip ? muted : c.heroMuted;

  return (
    <View
      testID={testID}
      accessible={!gotIt}
      accessibilityLabel={a11yLabel}
      aria-busy={!done}
      style={[
        styles.hero,
        { backgroundColor: heroFill },
        edge,
        holding ? null : { borderStartWidth: sizes.heroStripe },
      ]}
    >
      <View testID={id("meta")} style={styles.meta}>
        <View
          testID={id("badge")}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.kindBadge, { backgroundColor: accent }]}
        >
          <Text variant="label" weight="semibold" color={onAccent}>
            {glyph}
          </Text>
          <Text variant="label" weight="semibold" color={onAccent} numberOfLines={1}>
            {strings.type}
          </Text>
        </View>
      </View>
      <Text
        testID={id("text")}
        variant={wide ? "cardWide" : "card"}
        weight="medium"
        color={heroText}
      >
        {text}
        {done ? null : (
          <Text variant={wide ? "cardWide" : "card"} color={heroMuted} testID="card-caret">
            {" ▍"}
          </Text>
        )}
      </Text>
      {shown ? (
        <View
          testID={id("notice")}
          style={[
            styles.notice,
            { backgroundColor: theme.color.noticeFill, borderColor: theme.color.noticeBorder },
          ]}
        >
          <Text variant="label" weight="medium" tone="notice">
            {shown}
          </Text>
        </View>
      ) : null}
      {sourceLine ? (
        <Text testID={id("source")} variant="label" weight="medium" color={heroMuted}>
          {sourceLine}
        </Text>
      ) : null}
      {gotIt ? (
        <GotItRow
          label={gotIt.label}
          checked={gotIt.checked}
          onToggle={gotIt.onToggle}
          hint={gotIt.hint}
          heroText={heroText}
          heroMuted={heroMuted}
          id={id}
        />
      ) : null}
    </View>
  );
}

function GotItRow({
  label,
  checked,
  onToggle,
  hint,
  heroText,
  heroMuted,
  id,
}: {
  label: string;
  checked: boolean;
  onToggle: () => void;
  hint?: string | null | undefined;
  heroText: Hex;
  heroMuted: Hex;
  id: (part: string) => string | undefined;
}) {
  const theme = useTheme();
  const focus = useFocusRing();
  const onKeyDown = (e: unknown) => {
    // react-native-web toggles a checkbox role on Space itself; other hosts need this.
    if (Platform.OS !== "web" && isActivationKey(keyOf(e))) onToggle();
  };
  return (
    <View testID={id("got-it-row")} style={styles.gotItWrap}>
      <Pressable
        testID={id("got-it")}
        accessibilityRole="checkbox"
        accessibilityLabel={label}
        accessibilityState={{ checked }}
        aria-checked={checked}
        onPress={onToggle}
        onFocus={focus.onFocus}
        onBlur={focus.onBlur}
        {...{ onKeyDown }}
        style={({ pressed }) => [
          styles.gotItPress,
          pressed ? styles.gotItPressed : null,
          focus.ring,
        ]}
      >
        <View
          testID={id("got-it-box")}
          style={[
            styles.gotItBox,
            checked
              ? { borderColor: theme.color.primary, backgroundColor: theme.color.primary }
              : { borderColor: heroMuted, backgroundColor: theme.color.surface },
          ]}
        >
          {checked ? (
            <Text
              variant="label"
              weight="semibold"
              color={theme.color.onPrimary}
              style={styles.gotItCheck}
            >
              ✓
            </Text>
          ) : null}
        </View>
        <Text variant="secondary" weight="medium" color={heroText}>
          {label}
        </Text>
      </Pressable>
      {hint ? (
        <Text
          testID={id("more-hint")}
          variant="label"
          color={heroMuted}
          accessibilityLiveRegion="polite"
          style={styles.gotItHint}
        >
          {hint}
        </Text>
      ) : null}
    </View>
  );
}

function Disc({
  glyph,
  fill,
  ink,
  size,
}: {
  glyph: string;
  fill: string;
  ink: `#${string}`;
  size: number;
}) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.disc, { width: size, height: size, backgroundColor: fill }]}
    >
      <Text
        variant={size >= sizes.iconMd ? "body" : "label"}
        weight="semibold"
        color={ink}
        style={{ lineHeight: size }}
      >
        {glyph}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  hero: {
    borderRadius: radius.xl,
    borderBottomStartRadius: radius.sm,
    padding: space.xl,
    gap: space.md,
    minHeight: layout.heroMinHeight,
  },
  meta: { flexDirection: "row", alignItems: "center", gap: space.sm },
  kindBadge: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: space.xs + 2,
    paddingHorizontal: space.sm + 2,
    paddingVertical: space.xs - 1,
    borderRadius: radius.pill,
  },
  notice: {
    alignSelf: "flex-start",
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: space.md,
    paddingVertical: space.xs,
  },
  compact: {
    borderRadius: radius.lg,
    borderBottomStartRadius: radius.sm,
    paddingVertical: space.md,
    paddingHorizontal: space.lg,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: space.md,
  },
  compactBody: { flex: 1, gap: space.xs },
  disc: { borderRadius: radius.pill, alignItems: "center", justifyContent: "center" },
  gotItWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space.md,
    rowGap: space.xs,
  },
  gotItPress: {
    minHeight: minTouchTarget,
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: space.sm,
    paddingEnd: space.sm,
    borderRadius: radius.md,
  },
  gotItPressed: { opacity: 0.8 },
  gotItBox: {
    width: sizes.iconSm,
    height: sizes.iconSm,
    borderRadius: radius.sm,
    borderWidth: sizes.stroke,
    alignItems: "center",
    justifyContent: "center",
  },
  gotItCheck: { lineHeight: 16, textAlign: "center" },
  gotItHint: { flexShrink: 1 },
});
