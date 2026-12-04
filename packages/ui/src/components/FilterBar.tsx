/**
 * A row of filter chips (UX2-13). Each chip is a chip-style Dropdown (a Popover on wide
 * windows, a Sheet on narrow ones). "Clear filters" appears when any filter differs from its
 * default. The row wraps on narrow windows.
 */
import { StyleSheet, View } from "react-native";
import { space } from "../tokens.ts";
import { Button } from "./Button.tsx";
import { Dropdown, type DropdownOption } from "./Dropdown.tsx";

export type FilterDef = {
  key: string;
  label: string;
  options: readonly DropdownOption<string>[];
  value: string;
  /** The "no filter" value, e.g. "all". */
  defaultValue: string;
};

export type FilterBarProps = {
  filters: readonly FilterDef[];
  onChange: (key: string, value: string) => void;
  onClear: () => void;
  clearLabel: string;
  accessibilityLabel: string;
  /** Window width override (tests). */
  width?: number | undefined;
  testID?: string | undefined;
};

export function FilterBar({
  filters,
  onChange,
  onClear,
  clearLabel,
  accessibilityLabel,
  width,
  testID,
}: FilterBarProps) {
  const anySet = filters.some((f) => f.value !== f.defaultValue);
  return (
    <View testID={testID} role="group" aria-label={accessibilityLabel} style={styles.row}>
      {filters.map((f) => (
        <Dropdown
          key={f.key}
          variant="chip"
          prefix={f.label}
          active={f.value !== f.defaultValue}
          options={f.options}
          value={f.value}
          onChange={(v) => onChange(f.key, v)}
          accessibilityLabel={f.label}
          {...(width !== undefined ? { width } : {})}
          {...(testID ? { testID: `${testID}-${f.key}` } : {})}
        />
      ))}
      {anySet ? (
        <Button
          label={clearLabel}
          variant="ghost"
          onPress={onClear}
          {...(testID ? { testID: `${testID}-clear` } : {})}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.sm },
});
