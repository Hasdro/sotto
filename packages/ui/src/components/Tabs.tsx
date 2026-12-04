/**
 * Page-level tabs (UX2-13): Insights, Playbook and Admin groups. `role="tablist"`, ←/→ move
 * between tabs (mirrored in RTL), an optional count badge per tab. The value is controlled so
 * the app can keep it in the URL (`?tab=`); `SegmentedControl` stays for 2–4 inline choices.
 * A tab is named by its visible label and count (no override label: axe label-content-name-mismatch).
 */
import { Pressable, StyleSheet, View } from "react-native";
import { useDirection, useTheme } from "../theme.tsx";
import { minTouchTarget, radius, space } from "../tokens.ts";
import { keyOf } from "./focus.ts";
import { Text } from "./Text.tsx";

export type TabItem<V extends string> = {
  value: V;
  label: string;
  /** Shown as a small count after the label when > 0. */
  count?: number;
  testID?: string | undefined;
};

export type TabsProps<V extends string> = {
  tabs: readonly TabItem<V>[];
  value: V;
  onChange: (value: V) => void;
  accessibilityLabel: string;
  testID?: string | undefined;
};

export function Tabs<V extends string>({
  tabs,
  value,
  onChange,
  accessibilityLabel,
  testID,
}: TabsProps<V>) {
  const { color } = useTheme();
  const dir = useDirection();
  const index = Math.max(
    0,
    tabs.findIndex((t) => t.value === value),
  );
  const move = (step: number) => {
    const next = tabs[(index + step + tabs.length) % tabs.length];
    if (next) onChange(next.value);
  };
  return (
    <View
      testID={testID}
      role="tablist"
      accessibilityRole="tablist"
      aria-label={accessibilityLabel}
      accessibilityLabel={accessibilityLabel}
      onKeyDown={(e: unknown) => {
        const key = keyOf(e);
        const fwd = dir === "rtl" ? "ArrowLeft" : "ArrowRight";
        const back = dir === "rtl" ? "ArrowRight" : "ArrowLeft";
        if (key === fwd) move(1);
        else if (key === back) move(-1);
      }}
      style={[styles.row, { borderColor: color.border }]}
    >
      {tabs.map((t) => {
        const selected = t.value === value;
        return (
          <Pressable
            key={t.value}
            role="tab"
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            aria-selected={selected}
            onPress={() => onChange(t.value)}
            testID={t.testID ?? (testID ? `${testID}-${t.value}` : undefined)}
            style={[styles.tab, { borderBottomColor: selected ? color.primary : "transparent" }]}
          >
            <Text
              variant="secondary"
              weight={selected ? "semibold" : "medium"}
              tone={selected ? "default" : "muted"}
            >
              {t.label}
            </Text>
            {t.count ? (
              <View style={[styles.count, { backgroundColor: color.signalFill }]}>
                <Text variant="timestamp" weight="semibold" color={color.onSignalFill}>
                  {String(t.count)}
                </Text>
              </View>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", gap: space.lg, borderBottomWidth: 1 },
  tab: {
    minHeight: minTouchTarget,
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs,
    borderBottomWidth: 2,
    marginBottom: -1,
  },
  count: {
    minWidth: 20,
    paddingHorizontal: space.xs,
    borderRadius: radius.pill,
    alignItems: "center",
  },
});
