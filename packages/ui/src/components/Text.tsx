import type { ReactNode } from "react";
import {
  Platform,
  Text as RNText,
  type TextProps as RNTextProps,
  type StyleProp,
  type TextStyle,
} from "react-native";
import { useTheme } from "../theme.tsx";
import {
  arabicFontFamily,
  type FontWeightName,
  fontFamily,
  type Hex,
  type Theme,
  type TypeRole,
  type,
  webFontFallback,
} from "../tokens.ts";

export type TextTone =
  | "default"
  | "muted"
  | "primary"
  | "onPrimary"
  | "danger"
  | "onDanger"
  | "positive"
  | "negative"
  | "success"
  | "caution"
  | "info"
  | "notice"
  | "onInverse";

const toneColor = (theme: Theme, tone: TextTone): Hex => {
  const c = theme.color;
  const map: Record<TextTone, Hex> = {
    default: c.text,
    muted: c.textMuted,
    primary: c.primary,
    onPrimary: c.onPrimary,
    danger: c.danger,
    onDanger: c.onDanger,
    positive: c.positive,
    negative: c.negative,
    success: c.success,
    caution: c.caution,
    info: c.info,
    notice: c.noticeText,
    onInverse: c.onInverseSurface,
  };
  return map[tone];
};

/**
 * fontFamily for a weight (DESIGN-SYSTEM §3.3). On web the Arabic face follows the Latin one, so
 * the browser picks IBM Plex Sans Arabic for Arabic glyphs and Inter for the rest; native falls
 * back to the system Arabic face.
 */
export function fontFor(weight: FontWeightName): TextStyle {
  const family = fontFamily[weight];
  return {
    fontFamily:
      Platform.OS === "web" ? `${family}, ${arabicFontFamily[weight]}, ${webFontFallback}` : family,
  };
}

export type TextProps = Omit<RNTextProps, "style"> & {
  variant?: TypeRole;
  weight?: FontWeightName;
  tone?: TextTone;
  /** Overrides tone, e.g. card text colours. Must be a token value. */
  color?: Hex;
  style?: StyleProp<TextStyle>;
  children?: ReactNode;
};

/** The only text primitive: a type role from the scale, a weight and a colour token. */
export function Text({
  variant = "body",
  weight = "regular",
  tone = "default",
  color,
  style,
  ...rest
}: TextProps) {
  const theme = useTheme();
  return (
    <RNText
      {...rest}
      style={[type[variant], fontFor(weight), { color: color ?? toneColor(theme, tone) }, style]}
    />
  );
}
