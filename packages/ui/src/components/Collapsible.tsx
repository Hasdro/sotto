/**
 * The one expand/collapse primitive (D-163; it replaced Disclosure). Two looks:
 * - "plain": an inline row (chevron, title, quiet summary) inside a card or a form;
 * - "section": an outlined card whose header button sits in a heading (WAI-ARIA accordion
 *   pattern), for the long admin and settings pages.
 *
 * The header is a button with `aria-expanded` and `aria-controls`; Enter and Space toggle it
 * (react-native-web presses a role="button" itself; the keydown handler covers other hosts),
 * Escape closes it. The panel stays mounted (hidden while closed) so `aria-controls` always points
 * at a real element. Closed, the chevron points to the inline end, so it mirrors in RTL; open, it
 * points down. It turns only on web and never with "reduce motion".
 *
 * With a `sectionId`, the open/closed state is remembered per user and section
 * (`collapsibleStorage.ts`): the user comes from `userId` or the nearest
 * `CollapsibleUserProvider`. Without one it is plain component state.
 */
import { createContext, type ReactNode, useContext, useId, useState } from "react";
import {
  Platform,
  Pressable,
  type StyleProp,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";
import { useDirection, useTheme } from "../theme.tsx";
import { easing, minTouchTarget, motion, radius, space } from "../tokens.ts";
import { isHovered } from "./Button.tsx";
import { readCollapsibleState, writeCollapsibleState } from "./collapsibleStorage.ts";
import { isActivationKey, keyOf, useFocusRing } from "./focus.ts";
import { Icon, type IconName } from "./Icon.tsx";
import { useReduceMotion } from "./Mascot.tsx";
import { Text } from "./Text.tsx";

const CollapsibleUserContext = createContext<string | null>(null);

/** Scopes remembered Collapsible state to the signed-in user (mounted once by the app). */
export function CollapsibleUserProvider({
  userId,
  children,
}: {
  userId: string | null | undefined;
  children?: ReactNode;
}) {
  return (
    <CollapsibleUserContext.Provider value={userId ?? null}>
      {children}
    </CollapsibleUserContext.Provider>
  );
}

export type CollapsibleVariant = "plain" | "section";

export type CollapsibleProps = {
  title: string;
  /** A leading icon in the header. */
  icon?: IconName | undefined;
  /** One quiet line while closed: a count, the current value, what is inside. */
  summary?: string | undefined;
  /** Keep the summary visible while open too. */
  showSummaryWhenOpen?: boolean | undefined;
  /** Controlled state; leave undefined to let the Collapsible keep (and remember) its own. */
  open?: boolean | undefined;
  defaultOpen?: boolean | undefined;
  onToggle?: ((open: boolean) => void) | undefined;
  /** Stable id of this section: remembers its state per user and names its panel. */
  sectionId?: string | undefined;
  /** Overrides the user of the nearest CollapsibleUserProvider. */
  userId?: string | null | undefined;
  variant?: CollapsibleVariant | undefined;
  /** Heading level of a "section" header (default 2). */
  headingLevel?: 2 | 3 | 4 | undefined;
  /** A non-interactive pill or count at the end of the header. */
  badge?: ReactNode | undefined;
  /** Id of the outer view (an anchor a page can scroll to). */
  nativeID?: string | undefined;
  /** Extra style for the open body, e.g. `{ gap: 0 }` when the content brings its own dividers. */
  bodyStyle?: StyleProp<ViewStyle> | undefined;
  children?: ReactNode | undefined;
  testID?: string | undefined;
};

/** A DOM-safe id segment: letters, digits, "_" and "-" only. */
function idSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "x";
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
  headingLevel = 2,
  badge,
  nativeID,
  bodyStyle,
  children,
  testID,
}: CollapsibleProps) {
  const { color } = useTheme();
  const dir = useDirection();
  const focus = useFocusRing();
  const reduceMotion = useReduceMotion();
  const reactId = idSegment(useId());
  const scopeUser = useContext(CollapsibleUserContext);
  const user = userId === undefined ? scopeUser : userId;
  const section = sectionId?.trim() || null;
  const remember = (who: string | null) =>
    section ? readCollapsibleState(who, section, defaultOpen) : defaultOpen;

  // Remembered state is re-read during render when the user changes (sign-in, account switch),
  // so a different user never sees the previous one's layout for a frame.
  const [own, setOwn] = useState(() => remember(user));
  const [ownUser, setOwnUser] = useState(user);
  if (ownUser !== user) {
    setOwnUser(user);
    setOwn(remember(user));
  }
  const open = controlled ?? own;

  const set = (next: boolean) => {
    if (controlled === undefined) {
      setOwn(next);
      if (section) writeCollapsibleState(user, section, next);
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

  const base = section ? `collapsible-${idSegment(section)}` : `collapsible-${reactId}`;
  const panelId = `${base}-panel`;
  const summaryId = `${base}-summary`;
  const isSection = variant === "section";
  const summaryShown = Boolean(summary) && (!open || showSummaryWhenOpen);
  const rotate = open ? "0deg" : dir === "rtl" ? "90deg" : "-90deg";
  const turn: ViewStyle | null =
    Platform.OS === "web" && !reduceMotion
      ? ({ transition: `transform ${motion.base}ms ${easing.standard}` } as ViewStyle)
      : null;
  const webAria: object = {
    "aria-controls": panelId,
    ...(summaryShown ? { "aria-describedby": summaryId } : {}),
  };

  const header = (
    <Pressable
      testID={testID ? `${testID}-toggle` : undefined}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={summaryShown ? summary : undefined}
      accessibilityState={{ expanded: open }}
      aria-expanded={open}
      {...webAria}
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
        style={[styles.chevron, { transform: [{ rotate }] }, turn]}
      >
        <Icon name="chevron" size={18} color={color.textMuted} />
      </View>
      {icon ? <Icon name={icon} size={isSection ? 20 : 18} color={color.textMuted} /> : null}
      <View style={isSection ? styles.sectionText : styles.plainText}>
        <Text
          variant={isSection ? "heading" : "body"}
          weight={isSection ? "semibold" : "medium"}
          style={isSection ? null : styles.plainTitle}
        >
          {title}
        </Text>
        {summaryShown ? (
          <Text
            nativeID={summaryId}
            testID={testID ? `${testID}-summary` : undefined}
            variant="label"
            tone="muted"
            numberOfLines={1}
            style={styles.summary}
          >
            {summary}
          </Text>
        ) : null}
      </View>
      {badge ? <View style={styles.badge}>{badge}</View> : null}
    </Pressable>
  );

  return (
    <View
      testID={testID}
      nativeID={nativeID}
      style={
        isSection
          ? [styles.sectionWrap, { backgroundColor: color.surface, borderColor: color.border }]
          : styles.plainWrap
      }
    >
      {isSection ? (
        <View
          testID={testID ? `${testID}-heading` : undefined}
          accessibilityRole="header"
          {...({ "aria-level": headingLevel } as object)}
        >
          {header}
        </View>
      ) : (
        header
      )}
      <View
        nativeID={panelId}
        testID={testID ? `${testID}-panel` : undefined}
        aria-hidden={!open}
        accessibilityElementsHidden={!open}
        importantForAccessibility={open ? "auto" : "no-hide-descendants"}
        style={
          open
            ? isSection
              ? [styles.sectionBody, { borderTopColor: color.border }, bodyStyle]
              : [styles.plainBody, bodyStyle]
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
    // The chevron lines up with the content edge; the hover fill reaches into the gutter.
    marginHorizontal: -space.xs,
    paddingHorizontal: space.xs,
  },
  plainText: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: space.sm,
  },
  plainTitle: { flexShrink: 1 },
  plainBody: { paddingStart: space.xl },
  sectionWrap: { borderWidth: 1, borderRadius: radius.xl, overflow: "visible" },
  sectionHead: {
    minHeight: minTouchTarget,
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingHorizontal: space.xl,
    paddingVertical: space.md,
    borderRadius: radius.xl - 1,
  },
  sectionHeadOpen: { borderBottomStartRadius: 0, borderBottomEndRadius: 0 },
  sectionText: { flex: 1, minWidth: 0, gap: 2 },
  summary: { flexShrink: 1 },
  sectionBody: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: space.xl,
    paddingTop: space.lg,
    paddingBottom: space.xl,
    gap: space.md,
  },
  chevron: { alignItems: "center", justifyContent: "center" },
  badge: { flexShrink: 0 },
  pressed: { opacity: 0.8 },
  hidden: { display: "none" },
});
