import type { ReactNode } from "react";
import { Pressable, type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { useTheme } from "../theme.tsx";
import { type Hex, minTouchTarget, radius, size, space } from "../tokens.ts";
import { useFocusRing } from "./focus.ts";
import { Spinner } from "./Spinner.tsx";
import { Text } from "./Text.tsx";

export type ButtonVariant =
  | "primary"
  | "secondary"
  | "outline"
  | "ghost"
  | "danger"
  | "dangerGhost";

export type ButtonProps = {
  label: string;
  onPress?: () => void;
  variant?: ButtonVariant;
  /**
   * "lg" for the one main action of an agent screen; "md" elsewhere. Both are pills ≥ 44 pt
   * (the reference's 36 px pill is kept for pointer-only HTML pages, DESIGN-SYSTEM §4.1).
   */
  size?: "md" | "lg";
  disabled?: boolean;
  /**
   * Working on it (UX-004): a spinner takes the leading slot, presses are ignored and assistive
   * tech hears "busy". Not dimmed like `disabled`, so the label ("Opening…") stays readable.
   */
  busy?: boolean;
  /** Leading visual, e.g. a dot or glyph. Decorative: hidden from screen readers. */
  leading?: ReactNode;
  /** Trailing visual after the label, e.g. the external-link mark. Decorative, like `leading`. */
  trailing?: ReactNode;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  /** Shown under a disabled button to say why it is disabled, e.g. "Enter a client ID first". */
  helper?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
};

export function Button({
  label,
  onPress,
  variant = "primary",
  size = "md",
  disabled = false,
  busy = false,
  leading,
  trailing,
  accessibilityLabel,
  accessibilityHint,
  helper,
  testID,
  style,
}: ButtonProps) {
  const { color } = useTheme();
  const focus = useFocusRing();
  const why = disabled && helper ? helper : undefined;
  const inactive = disabled || busy;
  const palette: Record<
    ButtonVariant,
    { fill: Hex | "transparent"; text: Hex; border: Hex | "transparent" }
  > = {
    // One primary per view (D-041). Secondary is the reference's neutral chip: flat gray, no border.
    primary: { fill: color.primary, text: color.onPrimary, border: color.primary },
    secondary: { fill: color.surfaceSunken, text: color.text, border: color.surfaceSunken },
    // UI-006: the gray chip vanishes on a sunken (gray) panel; there the second-level action is
    // a surface pill with the strong edge (≥ 3:1 on sunken, tokens.test.ts).
    outline: { fill: color.surface, text: color.text, border: color.borderStrong },
    ghost: { fill: "transparent", text: color.primary, border: "transparent" },
    danger: { fill: color.danger, text: color.onDanger, border: color.danger },
    // UI-012: the first step of a destructive action beside a ghost link (e.g. Remove next to
    // Edit): red text, no fill; the filled `danger` button is for the confirmation.
    dangerGhost: { fill: "transparent", text: color.danger, border: "transparent" },
  };
  const p = palette[variant];
  const button = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={why ?? accessibilityHint}
      aria-disabled={inactive}
      aria-busy={busy}
      disabled={inactive}
      onPress={onPress}
      testID={testID}
      onFocus={focus.onFocus}
      onBlur={focus.onBlur}
      style={(state) => [
        styles.base,
        size === "lg" ? styles.lg : null,
        { backgroundColor: p.fill, borderColor: p.border },
        isHovered(state) && !inactive
          ? variant === "secondary" || variant === "ghost"
            ? { backgroundColor: color.bubble, borderColor: color.bubble }
            : variant === "outline"
              ? { backgroundColor: color.bubble }
              : variant === "dangerGhost"
                ? { backgroundColor: color.surfaceSunken, borderColor: color.surfaceSunken }
                : styles.hovered
          : null,
        state.pressed ? styles.pressed : null,
        disabled ? styles.disabled : null,
        focus.ring,
        style,
      ]}
    >
      {busy ? (
        <Spinner color={p.text} {...(testID ? { testID: `${testID}-spinner` } : {})} />
      ) : leading ? (
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {leading}
        </View>
      ) : null}
      <Text
        variant={size === "lg" ? "body" : "secondary"}
        weight="medium"
        color={p.text}
        numberOfLines={1}
      >
        {label}
      </Text>
      {trailing ? (
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {trailing}
        </View>
      ) : null}
    </Pressable>
  );
  if (!why) return button;
  return (
    <View style={styles.withHelper}>
      {button}
      <Text variant="label" tone="muted">
        {why}
      </Text>
    </View>
  );
}

/**
 * The inline padding of a Button by size. A row of ghost buttons that should line up with the
 * text above it (a card's quick links) pulls itself back by this much (`marginStart`).
 */
export const buttonInset = { md: space.lg + 2, lg: space.xl } as const;

/** react-native-web passes `hovered` to the style callback; native never does. */
export function isHovered(state: object): boolean {
  return (state as { hovered?: boolean }).hovered === true;
}

const styles = StyleSheet.create({
  base: {
    minHeight: minTouchTarget,
    minWidth: minTouchTarget,
    paddingHorizontal: buttonInset.md,
    borderRadius: radius.pill,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: space.sm,
  },
  lg: { minHeight: size.controlLg, paddingHorizontal: buttonInset.lg },
  hovered: { opacity: 0.92 },
  pressed: { opacity: 0.85, transform: [{ scale: 0.98 }] },
  disabled: { opacity: 0.45 },
  withHelper: { gap: space.xs, alignItems: "flex-start" },
});
