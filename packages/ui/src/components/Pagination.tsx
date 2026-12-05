/**
 * "Previous · Page 2 of 5 · Next" (UX2-13). Ends are disabled, every control has a name, and
 * the pager hides itself when there is only one page.
 */
import { StyleSheet, View } from "react-native";
import { space } from "../tokens.ts";
import { Button } from "./Button.tsx";
import { Text } from "./Text.tsx";

export type PaginationProps = {
  /** 1-based. */
  page: number;
  pageCount: number;
  onChange: (page: number) => void;
  previousLabel: string;
  nextLabel: string;
  /** e.g. (2, 5) => "Page 2 of 5". */
  pageLabel: (page: number, pageCount: number) => string;
  testID?: string | undefined;
};

export function Pagination({
  page,
  pageCount,
  onChange,
  previousLabel,
  nextLabel,
  pageLabel,
  testID,
}: PaginationProps) {
  if (pageCount <= 1) return null;
  const id = (x: string) => (testID ? `${testID}-${x}` : undefined);
  return (
    <View
      testID={testID}
      role="navigation"
      aria-label={pageLabel(page, pageCount)}
      style={styles.row}
    >
      <Button
        label={previousLabel}
        variant="ghost"
        disabled={page <= 1}
        onPress={() => onChange(page - 1)}
        {...(testID ? { testID: `${testID}-prev` } : {})}
      />
      <Text variant="secondary" tone="muted" testID={id("label")} accessibilityLiveRegion="polite">
        {pageLabel(page, pageCount)}
      </Text>
      <Button
        label={nextLabel}
        variant="ghost"
        disabled={page >= pageCount}
        onPress={() => onChange(page + 1)}
        {...(testID ? { testID: `${testID}-next` } : {})}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: space.md },
});
