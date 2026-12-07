/** Where a call came from, as Sotto's icon and a name (owner, 22 Oct): Zoom, Yeastar, Microphone. */
import { Icon, radius, space, Text, useTheme } from "@sotto/ui";
import { StyleSheet, View } from "react-native";
import { type CallSource, SOURCE_META, sourceName } from "../lib/callSource";
import { useI18n } from "../lib/locale";

export function SourceChip({ source, compact = false }: { source: CallSource; compact?: boolean }) {
  const { color } = useTheme();
  const { locale } = useI18n();
  const meta = SOURCE_META[source];
  // The name is localised: "Practice" showed in English on the Arabic call header (T-091).
  const name = sourceName(source, locale);
  const practice = source === "practice";
  return (
    <View
      testID={`source-${source}`}
      accessibilityLabel={name}
      style={[
        styles.chip,
        // D-156: a practice call is informational (info family); real sources stay neutral.
        practice
          ? { backgroundColor: color.infoFill, borderColor: color.infoBorder }
          : { backgroundColor: color.surfaceSunken, borderColor: color.border },
        compact ? styles.compact : null,
      ]}
    >
      <Icon name={meta.icon} size={16} color={practice ? color.onInfoFill : color.textMuted} />
      {compact ? null : (
        <Text
          variant="label"
          weight="medium"
          numberOfLines={1}
          color={practice ? color.onInfoFill : color.text}
        >
          {name}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs,
    paddingHorizontal: space.sm,
    paddingVertical: 2,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  compact: { paddingHorizontal: space.xs },
});
