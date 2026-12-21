/**
 * A single-select dropdown for lists longer than 4 options (D-093): SegmentedControl is
 * documented for 2–4 options and grows past the screen when the list does. A trigger shows
 * the chosen label; tapping it opens a Sheet with the options, and a search field when the list
 * is long (more than 8; UI-016: a short list is quicker to scan than to search). The sheet (not
 * an in-flow list) is what keeps a long list usable on a narrow phone.
 *
 * On a wide window (≥ 768 px, UX2-13) the list opens in a Popover anchored to the trigger
 * instead: ↑/↓/Home/End move, Enter/Space pick, Escape closes and returns focus to the trigger,
 * typing goes to the search field.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { useTheme } from "../theme.tsx";
import { layout, minTouchTarget, radius, space } from "../tokens.ts";
import { isHovered } from "./Button.tsx";
import { keyOf, useFocusRing } from "./focus.ts";
import { Icon } from "./Icon.tsx";
import { Popover } from "./Popover.tsx";
import { Sheet } from "./Sheet.tsx";
import { Text } from "./Text.tsx";
import { TextField } from "./TextField.tsx";

export type DropdownOption<V extends string> = {
  value: V;
  label: string;
  /** Optional description under the label (wraps across lines without truncation). */
  description?: string;
};

/** Lists up to this long open without a search field. */
export const DROPDOWN_SEARCH_AFTER = 8;

export type DropdownProps<V extends string> = {
  options: readonly DropdownOption<V>[];
  value: V;
  onChange: (value: V) => void;
  /** Accessible name of the trigger and the list/sheet. */
  accessibilityLabel: string;
  /** Accessible name of the close button on the narrow-window Sheet (defaults to "Close"). */
  closeLabel?: string | undefined;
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

type FocusableNode = { focus?: () => void };

export function Dropdown<V extends string>({
  options,
  value,
  onChange,
  accessibilityLabel,
  closeLabel = "Close",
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
  const focus = useFocusRing();
  const window = useWindowDimensions();
  const wide = (width ?? window.width) >= layout.sheetBreakpoint;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const optionRefs = useRef<Array<FocusableNode | null>>([]);
  const chosen = options.find((o) => o.value === value);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;
  }, [options, query]);
  const disabled = options.length === 0;
  const searchable = options.length > DROPDOWN_SEARCH_AFTER;
  const hasDescriptions = useMemo(() => options.some((o) => Boolean(o.description)), [options]);
  const id = (x: string) => (testID ? `${testID}-${x}` : undefined);

  optionRefs.current.length = shown.length;

  // On web, move DOM focus into the active option on open and on keyboard navigation (when not searching).
  useEffect(() => {
    if (!open || !wide || searchable || Platform.OS !== "web") return;
    const node = optionRefs.current[cursor];
    if (node?.focus) {
      node.focus();
      return;
    }
    if (typeof requestAnimationFrame === "function") {
      const raf = requestAnimationFrame(() => optionRefs.current[cursor]?.focus?.());
      return () => {
        if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
      };
    }
  }, [open, wide, searchable, cursor]);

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

  const handleMenuKeyDown = (key: string, e: unknown, inSearchInput: boolean) => {
    const ev = e as { preventDefault?: () => void; stopPropagation?: () => void };
    if (key === "Escape") {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      setOpen(false);
      return;
    }
    if (shown.length === 0) return;
    if (key === "ArrowDown") {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      setCursor((c) => Math.min(shown.length - 1, c + 1));
    } else if (key === "ArrowUp") {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      setCursor((c) => Math.max(0, c - 1));
    } else if (key === "Home" && (!inSearchInput || query.length === 0)) {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      setCursor(0);
    } else if (key === "End" && (!inSearchInput || query.length === 0)) {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      setCursor(shown.length - 1);
    } else if (key === "Enter" || (!inSearchInput && (key === " " || key === "Spacebar"))) {
      const o = shown[cursor];
      if (o) {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        pick(o.value);
      }
    }
  };

  const chip = variant === "chip";
  const label = chosen ? chosen.label : (placeholder ?? accessibilityLabel);
  const triggerText = prefix ? `${prefix}: ${label}` : label;
  // WCAG 2.5.3 (axe label-content-name-mismatch): the trigger's name holds its visible text, e.g.
  // "Listening to: Microphone"; `accessibilityLabel` still names the list or sheet it opens.
  const triggerName = prefix
    ? triggerText
    : accessibilityLabel.toLowerCase().includes(label.toLowerCase())
      ? accessibilityLabel
      : `${accessibilityLabel}: ${label}`;
  const trigger = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={triggerName}
      // What pressing it does ("Change what Sales Shield listens to") is still spoken, after the name.
      {...(triggerName === accessibilityLabel ? {} : { accessibilityHint: accessibilityLabel })}
      accessibilityState={{ disabled, expanded: open }}
      aria-disabled={disabled}
      aria-expanded={open}
      aria-haspopup={wide ? "listbox" : "dialog"}
      disabled={disabled}
      onPress={() => (open ? setOpen(false) : openList())}
      onFocus={focus.onFocus}
      onBlur={focus.onBlur}
      testID={id("trigger")}
      style={(state) => [
        chip ? styles.chip : styles.trigger,
        {
          backgroundColor:
            chip && active
              ? color.signalFill
              : isHovered(state) && !disabled
                ? color.surfaceSunken
                : color.surface,
          borderColor: chip && active ? color.signal : color.borderStrong,
        },
        state.pressed && !disabled ? styles.pressed : null,
        disabled ? styles.disabled : null,
        focus.ring,
      ]}
    >
      <Text
        variant={chip ? "label" : "body"}
        weight={chip ? "medium" : "regular"}
        tone={chosen || chip ? "default" : "muted"}
        numberOfLines={1}
        style={chip ? styles.chipText : styles.grow}
      >
        {triggerText}
      </Text>
      <Icon name="chevron" size={chip ? 14 : 18} color={color.textMuted} />
    </Pressable>
  );

  const rows = shown.map((o, i) => {
    const selected = o.value === value;
    const hot = wide && i === cursor;
    const webOptionProps: object = Platform.OS === "web" && wide ? { tabIndex: hot ? 0 : -1 } : {};
    return (
      <Pressable
        key={o.value}
        ref={(node) => {
          optionRefs.current[i] = node as unknown as FocusableNode | null;
        }}
        accessibilityRole={wide ? "menuitem" : "radio"}
        role={wide ? "option" : undefined}
        aria-selected={wide ? selected : undefined}
        aria-checked={wide ? undefined : selected}
        {...webOptionProps}
        // With a description the name comes from the content (label, then description), so it
        // always holds all the visible text (WCAG 2.5.3, axe label-content-name-mismatch).
        {...(o.description ? {} : { accessibilityLabel: o.label })}
        onPress={() => pick(o.value)}
        testID={id(o.value)}
        style={(state) => [
          styles.item,
          selected || hot || isHovered(state) ? { backgroundColor: color.surfaceSunken } : null,
          hot ? { borderColor: color.focus } : null,
          state.pressed ? styles.pressed : null,
        ]}
      >
        <View style={styles.grow}>
          <Text variant="body" weight={selected ? "semibold" : "regular"}>
            {o.label}
          </Text>
          {o.description ? (
            <Text variant="label" tone="muted">
              {o.description}
            </Text>
          ) : null}
        </View>
        {selected ? <Icon name="check" size={18} color={color.primary} /> : null}
      </Pressable>
    );
  });

  const onSearchKey = (e: unknown) => {
    const k = keyOf(e);
    if (k) handleMenuKeyDown(k, e, true);
  };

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
      // react-native-web's TextInput stops keydown bubbling, so the list keys come from here.
      onKeyPress={onSearchKey}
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
          minWidth={hasDescriptions ? 340 : 240}
          maxWidth={420}
          testID={id("pop")}
          onKeyDown={(key, e) => handleMenuKeyDown(key, e, false)}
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
        closeLabel={closeLabel}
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
    justifyContent: "space-between",
    gap: space.xs,
    paddingHorizontal: space.md,
    borderWidth: 1,
    borderRadius: radius.pill,
  },
  chipText: { flexShrink: 1 },
  list: { maxHeight: 280 },
  grow: { flex: 1, minWidth: 0 },
  item: {
    minHeight: minTouchTarget,
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: "transparent",
  },
  pressed: { opacity: 0.85 },
  disabled: { opacity: 0.45 },
  none: { padding: space.md },
});
