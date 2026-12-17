import { minTouchTarget, radius, size, space, Text, useFocusRing, useTheme } from "@sotto/ui";
import { Pressable, StyleSheet, View } from "react-native";
import { useI18n } from "../../../lib/locale";
import { PACE_STEPS, paceStepKey, usePaceText } from "../paceText";

/** The arrow / Home / End keys of a slider (WAI-ARIA); in RTL the left and right arrows swap. */
export function nextPaceStep(step: number, key: string | undefined, rtl: boolean): number | null {
  const up = rtl ? "ArrowLeft" : "ArrowRight";
  const down = rtl ? "ArrowRight" : "ArrowLeft";
  if (key === up || key === "ArrowUp") return Math.min(5, step + 1);
  if (key === down || key === "ArrowDown") return Math.max(1, step - 1);
  if (key === "Home") return 1;
  if (key === "End") return 5;
  return null;
}

function keyOf(e: unknown): string | undefined {
  const ev = e as { key?: string; nativeEvent?: { key?: string } };
  return ev.nativeEvent?.key ?? ev.key;
}

type Props = { step: number; onChange: (step: number) => void };

/**
 * D-159: the customer's pace, from "fast talker" to "lots of pauses", inside the listen bar (R8:
 * no new chrome). One slider for keyboards and screen readers (arrows, Home/End; swipe up/down);
 * the five ticks are its pointer targets. A slower step waits longer before a card and keeps each
 * card up longer; the middle step is the usual timing.
 */
export function PaceBar({ step, onChange }: Props) {
  const tp = usePaceText();
  const { dir } = useI18n();
  const { color } = useTheme();
  const focus = useFocusRing();
  const name = tp(paceStepKey(step));
  const set = (next: number | null) => {
    if (next !== null && next !== step) onChange(next);
  };
  return (
    <View style={styles.row} testID="pace-bar">
      <Text variant="label" tone="muted">
        {tp("pace.label")}
      </Text>
      <View
        testID="pace-slider"
        role="slider"
        accessibilityRole="adjustable"
        accessible
        focusable
        tabIndex={0}
        accessibilityLabel={tp("pace.group")}
        accessibilityHint={tp("pace.hint")}
        aria-valuemin={1}
        aria-valuemax={5}
        aria-valuenow={step}
        aria-valuetext={name}
        accessibilityValue={{ min: 1, max: 5, now: step, text: name }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(e) =>
          set(
            e.nativeEvent.actionName === "increment"
              ? Math.min(5, step + 1)
              : e.nativeEvent.actionName === "decrement"
                ? Math.max(1, step - 1)
                : null,
          )
        }
        onFocus={focus.onFocus}
        onBlur={focus.onBlur}
        {...{
          onKeyDown: (e: unknown) => {
            const next = nextPaceStep(step, keyOf(e), dir === "rtl");
            if (next === null) return;
            (e as { preventDefault?: () => void }).preventDefault?.();
            set(next);
          },
        }}
        style={[styles.track, focus.ring]}
      >
        {PACE_STEPS.map((s) => (
          <Pressable
            key={s}
            testID={`pace-step-${s}`}
            aria-hidden
            accessible={false}
            focusable={false}
            tabIndex={-1}
            importantForAccessibility="no"
            onPress={() => set(s)}
            style={styles.tick}
          >
            <View
              style={[
                styles.mark,
                { backgroundColor: s <= step ? color.primary : color.borderStrong },
                s === step ? styles.current : null,
              ]}
            />
          </Pressable>
        ))}
      </View>
      <Text variant="label" weight="medium" testID="pace-name">
        {name}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: space.sm, flexWrap: "wrap" },
  track: { flexDirection: "row", alignItems: "center", borderRadius: radius.pill },
  tick: {
    minHeight: minTouchTarget,
    minWidth: space.xl,
    alignItems: "center",
    justifyContent: "center",
  },
  mark: { width: space.lg, height: size.bar * 2, borderRadius: radius.pill },
  current: { height: size.bar * 4 },
});
