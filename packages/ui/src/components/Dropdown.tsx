/**
 * A single-select dropdown for lists longer than 4 options (D-093): SegmentedControl is
 * documented for 2–4 options and grows past the screen when the list does. A trigger shows
 * the chosen label; tapping it opens a Sheet with the options, and a search field when the list
 * is long (more than 8; UI-016: a short list is quicker to scan than to search). The sheet (not
 * an in-flow list) is what keeps a long list usable on a narrow phone.
 *
 * On a wide window (≥ 768 px, UX2-13) the list opens in a Popover anchored to the trigger
 * instead: ↑/↓ move, Enter picks, Escape closes, typing goes to the search field.
 */
import { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { useTheme } from "../theme.tsx";
import { layout, minTouchTarget, radius, space } from "../tokens.ts";
import { Icon } from "./Icon.tsx";
import { Popover } from "./Popover.tsx";
import { Sheet } from "./Sheet.tsx";
import { Text } from "./Text.tsx";
import { TextField } from "./TextField.tsx";

export type DropdownOption<V extends string> = {
  value: V;
  label: string;
  /** Optional one-line description under the label. */
  description?: string;
};

/** Lists up to this long open without a search field. */
export const DROPDOWN_SEARCH_AFTER = 8;

export type DropdownProps<V extends string> = {
  options: readonly DropdownOption<V>[];
  value: V;
  onChange: (value: V) => void;
  /** Accessible name of the trigger and the sheet. */
  accessibilityLabel: string;
  /** Text shown when the value matches no option. */
  placeholder?: string;
  /** Search field placeholder; English fallback when the app passes none. */
  searchPlaceholder?: string;
  /** Line shown when the search matches nothing. */
  emptyLabel?: string;
  /** "chip" is the compact pill used in a FilterBar; "field" is a form control. */
  variant?: "field" | "chip";
  /** Shown before the chosen label on a chip, e.g. "Date: Last 7 days". */
  prefix?: string;
  /** Chip looks active (a filter is set). */
  active?: boolean;
  /** Window width override (tests, gallery); defaults to the real window. */
  width?: number | undefined;
  testID?: string | undefined;
};

export function Dropdown<V extends string>({
  options,
  value,
  onChange,
  accessibilityLabel,
  placeholder,
  searchPlaceholder = "Search",
  emptyLabel = "Nothing matches.",
  variant = "field",
  prefix,
  active = false,
  width,
  testID,
}: DropdownProps<V>) {
  const { color } = useTheme();
  const window = useWindowDimensions();
  const wide = (width ?? window.width) >= layout.sheetBreakpoint;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const chosen = options.find((o) => o.value === value);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;
  }, [options, query]);
  const disabled = options.length === 0;
  const searchable = options.length > DROPDOWN_SEARCH_AFTER;
  const id = (x: string) => (testID ? `${testID}-${x}` : undefined);
  const pick = (v: V) => {
    setOpen(false);
    onChange(v);
  };
  const openList = () => {
    setQuery("");
    setCursor(
      Math.max(
        0,
        options.findIndex((o) => o.value === value),
      ),
    );
    setOpen(true);
  };
  const chip = variant === "chip";
  const label = chosen ? chosen.label : (placeholder ?? accessibilityLabel);
  // A filter chip shows "Date: All time"; when its label is just the prefix, the name must
  // carry that visible text (axe label-content-name-mismatch, WCAG 2.5.3).
  const triggerText = prefix ? `${prefix}: ${label}` : label;
  const trigger = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        prefix && prefix === accessibilityLabel ? triggerText : accessibilityLabel
      }
      accessibilityState={{ disabled, expanded: open }}
      aria-disabled={disabled}
      aria-expanded={open}
      aria-haspopup={wide ? "listbox" : "dialog"}
      disabled={disabled}
      onPress={() => (open ? setOpen(false) : openList())}
      testID={id("trigger")}
      style={[
        chip ? styles.chip : styles.trigger,
        {
          backgroundColor: chip && active ? color.signalFill : color.surface,
          borderColor: chip && active ? color.signal : color.borderStrong,
        },
      ]}
    >
      <Text
        variant={chip ? "label" : "body"}
        weight={chip ? "medium" : "regular"}
        tone={chosen || chip ? "default" : "muted"}
        numberOfLines={1}
        style={chip ? null : styles.grow}
      >
        {triggerText}
      </Text>
      <Icon name="chevron" size={chip ? 14 : 18} color={color.textMuted} />
    </Pressable>
  );
  const rows = shown.map((o, i) => {
    const selected = o.value === value;
    const hot = wide && i === cursor;
    return (
      <Pressable
        key={o.value}
        accessibilityRole={wide ? "menuitem" : "radio"}
        role={wide ? "option" : undefined}
        aria-selected={wide ? selected : undefined}
        aria-checked={selected}
        accessibilityLabel={o.label}
        onPress={() => pick(o.value)}
        testID={id(o.value)}
        style={[
          styles.item,
          selected || hot ? { backgroundColor: color.surfaceSunken } : null,
          hot ? { borderColor: color.focus } : null,
        ]}
      >
        <View style={styles.grow}>
          <Text variant="body" weight={selected ? "semibold" : "regular"}>
            {o.label}
          </Text>
          {o.description ? (
            <Text variant="label" tone="muted" numberOfLines={1}>
              {o.description}
            </Text>
          ) : null}
        </View>
        {selected ? <Icon name="check" size={18} color={color.primary} /> : null}
      </Pressable>
    );
  });
  const search = searchable ? (
    <TextField
      autoFocus
      accessibilityLabel={searchPlaceholder}
      placeholder={searchPlaceholder}
      value={query}
      onChangeText={(q) => {
        setQuery(q);
        setCursor(0);
      }}
      testID={id("search")}
    />
  ) : null;
  const none =
    shown.length === 0 ? (
      <Text tone="muted" style={styles.none}>
        {emptyLabel}
      </Text>
    ) : null;

  if (wide) {
    return (
      <View testID={testID}>
        <Popover
          open={open}
          onClose={() => setOpen(false)}
          trigger={trigger}
          role="listbox"
          accessibilityLabel={accessibilityLabel}
          testID={id("pop")}
          onKeyDown={(key, e) => {
            const prevent = () => (e as { preventDefault?: () => void }).preventDefault?.();
            if (key === "ArrowDown") {
              prevent();
              setCursor((c) => Math.min(shown.length - 1, c + 1));
            } else if (key === "ArrowUp") {
              prevent();
              setCursor((c) => Math.max(0, c - 1));
            } else if (key === "Enter") {
              const o = shown[cursor];
              if (o) {
                prevent();
                pick(o.value);
              }
            }
          }}
        >
          {search}
          <ScrollView style={styles.list}>{rows}</ScrollView>
          {none}
        </Popover>
      </View>
    );
  }

  return (
    <View testID={testID}>
      {trigger}
      <Sheet
        open={open}
        title={accessibilityLabel}
        onClose={() => setOpen(false)}
        closeLabel={accessibilityLabel}
        testID={id("sheet")}
      >
        {search}
        {rows}
        {none}
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  trigger: {
    minHeight: minTouchTarget,
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingHorizontal: space.lg,
    borderWidth: 1,
    borderRadius: radius.lg,
  },
  chip: {
    minHeight: minTouchTarget,
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs,
    paddingHorizontal: space.md,
    borderWidth: 1,
    borderRadius: radius.pill,
  },
  list: { maxHeight: 280 },
  grow: { flex: 1, minWidth: 0 },
  item: {
    minHeight: minTouchTarget,
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingHorizontal: space.md,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: "transparent",
  },
  none: { padding: space.md },
});
