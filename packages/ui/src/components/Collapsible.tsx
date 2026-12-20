/**
 * Accessible expand/collapse primitive (replaces Disclosure). Supports two variants:
 * - "plain": inline disclosure row flush with surrounding card content.
 * - "section": Quiet Paper Glass outlined card with overflow: "visible" so nested dropdowns
 *   and popovers never clip, a clear heading header, hairline divider and body padding.
 *
 * When `sectionId` is provided in uncontrolled mode, open/closed state is remembered per
 * `(userId, sectionId)` via `collapsibleStorage.ts`. The panel View always stays mounted in the
 * DOM (hidden when closed) so `aria-controls` always references a valid element.
 */
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, View, type ViewStyle } from "react-native";
import { useDirection, useTheme } from "../theme.tsx";
import { easing, minTouchTarget, motion, radius, space } from "../tokens.ts";
import { isHovered } from "./Button.tsx";
import {
  collapsibleStorageKey,
  readCollapsibleState,
  writeCollapsibleState,
} from "./collapsibleStorage.ts";
import { isActivationKey, keyOf, useFocusRing } from "./focus.ts";
import { Icon, type IconName } from "./Icon.tsx";
import { useReduceMotion } from "./Mascot.tsx";
import { Text } from "./Text.tsx";

export type CollapsibleVariant = "plain" | "section";

export type CollapsibleProps = {
  title: string;
  /** Optional leading icon in the header. */
  icon?: IconName | undefined;
  /** One-line muted summary shown while closed (or always when `showSummaryWhenOpen` is true). */
  summary?: string | undefined;
  /** Keep showing `summary` when expanded. Defaults to false. */
  showSummaryWhenOpen?: boolean | undefined;
  /** Controlled open state; leave undefined for uncontrolled state. */
  open?: boolean | undefined;
  defaultOpen?: boolean | undefined;
  onToggle?: ((open: boolean) => void) | undefined;
  /** Persists uncontrolled state keyed by `(userId, sectionId)` and builds a deterministic panel id. */
  sectionId?: string | undefined;
  /** Scopes persisted open/closed state per user; changes after mount re-read stored state. */
  userId?: string | null | undefined;
  variant?: CollapsibleVariant | undefined;
  /** Marks the title text with accessibilityRole="header". Defaults to true in "section" variant. */
  heading?: boolean | undefined;
  /** Optional non-interactive trailing pill or count in the header. */
  badge?: ReactNode | undefined;
  /** Passed to the outer container View (e.g. for anchor scroll targets). */
  nativeID?: string | undefined;
  children?: ReactNode | undefined;
  testID?: string | undefined;
};

function toSafeIdSegment(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned || fallback;
}

export function Collapsible({
  title,
  icon,
  summary,
  showSummaryWhenOpen = false,
  open: controlled,
  defaultOpen = false,
  onToggle,
  sectionId,
  userId,
  variant = "plain",
  heading,
  badge,
  nativeID,
  children,
  testID,
}: CollapsibleProps) {
  const { color } = useTheme();
  const dir = useDirection();
  const focus = useFocusRing();
  const reduceMotion = useReduceMotion();
  const reactId = useId();

  const cleanSectionId = sectionId?.trim() || undefined;
  const panelId = cleanSectionId
    ? `collapsible-panel-${toSafeIdSegment(cleanSectionId, "section")}`
    : `collapsible-panel-${toSafeIdSegment(reactId, "panel")}`;

  const [own, setOwn] = useState<boolean>(() =>
    cleanSectionId ? readCollapsibleState(userId, cleanSectionId, defaultOpen) : defaultOpen,
  );

  const storageKeyRef = useRef<string | null>(
    cleanSectionId ? collapsibleStorageKey(userId, cleanSectionId) : null,
  );

  useEffect(() => {
    if (controlled !== undefined) return;
    const nextKey = cleanSectionId ? collapsibleStorageKey(userId, cleanSectionId) : null;
    if (nextKey === storageKeyRef.current) return;
    storageKeyRef.current = nextKey;
    if (cleanSectionId) {
      setOwn(readCollapsibleState(userId, cleanSectionId, defaultOpen));
    }
  }, [controlled, userId, cleanSectionId, defaultOpen]);

  const open = controlled ?? own;
  const isSection = variant === "section";
  const isHeading = heading ?? isSection;
  const showSummary = Boolean(summary) && (!open || showSummaryWhenOpen);

  const set = (next: boolean) => {
    if (controlled === undefined) {
      setOwn(next);
      if (cleanSectionId) {
        writeCollapsibleState(userId, cleanSectionId, next);
      }
    }
    onToggle?.(next);
  };

  const onKeyDown = (e: unknown) => {
    const k = keyOf(e);
    const prevent = () => (e as { preventDefault?: () => void }).preventDefault?.();
    if (k === "Escape" && open) {
      prevent();
      set(false);
    } else if (Platform.OS !== "web" && isActivationKey(k)) {
      // react-native-web already presses a role="button" on Enter/Space; avoid a double toggle.
      prevent();
      set(!open);
    }
  };

  const rotate = open ? "0deg" : dir === "rtl" ? "90deg" : "-90deg";
  const chevronTransition: ViewStyle | null =
    Platform.OS === "web" && !reduceMotion
      ? ({ transition: `transform ${motion.base}ms ${easing.standard}` } as ViewStyle)
      : null;

  const ariaControlsProp: object = { "aria-controls": panelId };

  const summaryNode = showSummary ? (
    <Text
      testID={testID ? `${testID}-summary` : undefined}
      variant="label"
      tone="muted"
      numberOfLines={1}
      style={isSection ? styles.sectionSummary : styles.plainSummary}
    >
      {summary}
    </Text>
  ) : null;

  const titleNode = (
    <Text
      variant={isSection ? "heading" : "body"}
      weight={isSection ? "semibold" : "medium"}
      accessibilityRole={isHeading ? "header" : undefined}
      style={isSection ? undefined : styles.grow}
    >
      {title}
    </Text>
  );

  return (
    <View
      testID={testID}
      nativeID={nativeID}
      style={
        isSection
          ? [
              styles.sectionWrap,
              { backgroundColor: color.surface, borderColor: color.border },
            ]
          : styles.plainWrap
      }
    >
      <Pressable
        testID={testID ? `${testID}-toggle` : undefined}
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityHint={summary}
        accessibilityState={{ expanded: open }}
        aria-expanded={open}
        {...ariaControlsProp}
        onPress={() => set(!open)}
        onFocus={focus.onFocus}
        onBlur={focus.onBlur}
        {...({ onKeyDown } as object)}
        style={(state) => [
          isSection ? styles.sectionHead : styles.plainHead,
          isSection && open ? styles.sectionHeadOpen : null,
          isHovered(state) ? { backgroundColor: color.surfaceSunken } : null,
          state.pressed ? styles.pressed : null,
          focus.ring,
        ]}
      >
        <View
          testID={testID ? `${testID}-chevron` : undefined}
          style={[styles.chevron, { transform: [{ rotate }] }, chevronTransition]}
        >
          <Icon name="chevron" size={18} color={color.textMuted} />
        </View>
        {icon ? <Icon name={icon} size={isSection ? 20 : 18} color={color.textMuted} /> : null}
        {isSection ? (
          <View style={styles.sectionTitleCol}>
            {titleNode}
            {summaryNode}
          </View>
        ) : (
          <>
            {titleNode}
            {summaryNode}
          </>
        )}
        {badge ? <View style={styles.badge}>{badge}</View> : null}
      </Pressable>
      <View
        nativeID={panelId}
        testID={testID ? `${testID}-panel` : undefined}
        aria-hidden={!open}
        accessibilityElementsHidden={!open}
        importantForAccessibility={open ? "yes" : "no-hide-descendants"}
        style={
          open
            ? isSection
              ? [styles.sectionBody, { borderTopColor: color.border }]
              : styles.plainBody
            : styles.hidden
        }
      >
        {open ? children : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  plainWrap: { gap: space.sm },
  plainHead: {
    minHeight: minTouchTarget,
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    borderRadius: radius.lg,
    marginHorizontal: -space.xs,
    paddingHorizontal: space.xs,
  },
  plainBody: { paddingStart: space.xl },
  plainSummary: { flexShrink: 1 },
  sectionWrap: {
    borderWidth: 1,
    borderRadius: radius.xl,
    overflow: "visible",
  },
  sectionHead: {
    minHeight: minTouchTarget,
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingHorizontal: space.xl,
    paddingVertical: space.md,
    borderRadius: radius.xl - 1,
  },
  sectionHeadOpen: {
    borderBottomStartRadius: 0,
    borderBottomEndRadius: 0,
  },
  sectionTitleCol: { flex: 1, minWidth: 0, gap: 2 },
  sectionSummary: { flexShrink: 1 },
  sectionBody: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: space.xl,
    paddingTop: space.md,
    paddingBottom: space.xl,
  },
  chevron: { alignItems: "center", justifyContent: "center" },
  grow: { flexGrow: 1, flexShrink: 1 },
  badge: { flexShrink: 0 },
  pressed: { opacity: 0.8 },
  hidden: { display: "none" },
});
