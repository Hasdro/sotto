/**
 * Compact Recent calls card for the idle Call workspace (D-154): at most 3 rows, hidden when
 * there are no calls yet, linking to History detail. No latency badge or "Last call · " prefix.
 */
import { Icon, Panel, radius, space, Text, useTheme } from "@sotto/ui";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { AppLink } from "../../components/AppLink";
import { deviceCalls } from "../../lib/deviceHistory";
import { formatWhen } from "../../lib/format";
import { countKey } from "../../lib/i18n";
import { useI18n } from "../../lib/locale";
import { callTitle } from "../history/title";

/** Maximum recent calls shown in the idle Call workspace; "See all" opens History when more exist. */
export const RECENT_MAX = 3;

export function RecentCalls({ style }: { style?: StyleProp<ViewStyle> } = {}) {
  const { t, locale } = useI18n();
  const { color } = useTheme();
  const calls = deviceCalls();
  if (calls.length === 0) return null;

  return (
    <Panel testID="home-recent" style={[styles.section, style]}>
      <View style={styles.head}>
        <Text variant="heading" weight="semibold" accessibilityRole="header" style={styles.flex}>
          {t("home.recent")}
        </Text>
        {calls.length > RECENT_MAX ? (
          <AppLink href="/history" accessibilityRole="link" testID="home-see-all">
            <Text variant="label" weight="medium" tone="primary">
              {t("home.seeAll")}
            </Text>
          </AppLink>
        ) : null}
      </View>
      {calls.slice(0, RECENT_MAX).map((c) => (
        <AppLink
          key={c.id}
          href={`/history/${c.id}`}
          accessibilityRole="link"
          testID={`home-recent-${c.id}`}
          style={(state) => [
            styles.callRow,
            (state as { hovered?: boolean }).hovered
              ? { backgroundColor: color.surfaceSunken }
              : null,
          ]}
        >
          <View style={[styles.rowIcon, { backgroundColor: color.surfaceSunken }]}>
            <Icon name="history" size={18} color={color.text} />
          </View>
          <View style={styles.flex}>
            <Text weight="medium" numberOfLines={1}>
              {callTitle(c.title, c.started_at, t)}
            </Text>
            {/* UX-009: History's 24-hour Dubai clock, not the computer's 12-hour one. */}
            <Text variant="label" tone="muted">
              {`${formatWhen(new Date(c.started_at).toISOString(), locale)} · ${t(
                countKey("home.cardsN", c.cards),
                { n: c.cards },
              )}`}
            </Text>
          </View>
        </AppLink>
      ))}
    </Panel>
  );
}

const styles = StyleSheet.create({
  section: { padding: space.xl, gap: space.md },
  head: { flexDirection: "row", alignItems: "center", gap: space.md },
  flex: { flex: 1, minWidth: 0 },
  rowIcon: {
    width: 44,
    height: 44,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  callRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingVertical: space.sm,
    paddingHorizontal: space.sm,
    marginHorizontal: -space.sm,
    borderRadius: radius.lg,
  },
});
