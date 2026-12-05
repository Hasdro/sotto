/** Call history (R3: own history on every device). Sample calls only in the local demo (T-024). */

import {
  Badge,
  EmptyState,
  FilterBar,
  type FilterDef,
  Icon,
  type IconName,
  layout,
  Pagination,
  Panel,
  radius,
  Screen,
  space,
  Text,
  TextField,
  useTheme,
} from "@sotto/ui";
import { router, useLocalSearchParams } from "expo-router";
import { useMemo, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { AppLink } from "../../components/AppLink";
import { CallPeek } from "../../components/CallPeek";
import { PageHeader } from "../../components/PageHeader";
import { ChanceMeter } from "../../features/history/ChanceMeter";
import {
  applyFilters,
  DATE_FILTERS,
  DEFAULT_FILTERS,
  FILTER_KEYS,
  type FilterKey,
  type HistoryFilters,
  paginate,
  parseFilters,
  parsePage,
  RESULT_FILTERS,
  SCORE_FILTERS,
  SOURCE_FILTERS,
} from "../../features/history/filters";
import { PAST_CALLS, type PastCall } from "../../features/history/mock";
import { OUTCOME_TONE } from "../../features/history/outcome";
import { useServerCalls } from "../../features/history/server";
import { rowTitle } from "../../features/history/title";
import { searchCalls } from "../../features/reports/objections";
import { SOURCE_META, sourceName } from "../../lib/callSource";
import { sampleDataAllowed } from "../../lib/cloud";
import { allDeviceCalls } from "../../lib/deviceHistory";
import { formatDate, formatTime } from "../../lib/format";
import { countKey } from "../../lib/i18n";
import { useI18n } from "../../lib/locale";

export default function HistoryScreen() {
  const { t } = useI18n();
  const mine = useServerCalls();
  const [query, setQuery] = useState("");
  const hits = useMemo(() => searchCalls(allDeviceCalls(), query), [query]);
  const found = query.trim() ? (mine ?? []).filter((c) => hits.has(c.id)) : mine;
  if (!sampleDataAllowed()) {
    return (
      <Screen scroll maxWidth={layout.readableMaxWidth + 160} testID="history" style={styles.page}>
        <PageHeader icon="history" title={t("history.title")} subtitle={t("history.subtitle")} />
        {mine && mine.length > 0 ? (
          <TextField
            accessibilityLabel={t("history.search")}
            placeholder={t("history.search")}
            value={query}
            onChangeText={(q) => {
              setQuery(q);
              router.setParams({ page: undefined });
            }}
            testID="history-search"
          />
        ) : null}
        {query.trim() && found && found.length === 0 ? (
          <Text tone="muted">{t("history.search.none", { q: query.trim() })}</Text>
        ) : null}
        {found && found.length > 0 ? (
          <>
            <Text variant="label" weight="medium" tone="muted" accessibilityRole="header">
              {t("history.yours")}
            </Text>
            <FilteredCalls calls={found} snippets={query.trim() ? hits : undefined} />
          </>
        ) : null}
        {!mine || mine.length === 0 ? (
          <EmptyState
            title={t("history.none.title")}
            body={t("history.none.body")}
            action={{
              label: t("history.none.sample"),
              onPress: () => router.push(`/history/${PAST_CALLS[0]?.id ?? "c-1042"}`),
            }}
          />
        ) : null}
      </Screen>
    );
  }
  return (
    <Screen scroll maxWidth={layout.readableMaxWidth + 160} testID="history" style={styles.page}>
      <PageHeader icon="history" title={t("history.title")} subtitle={t("history.subtitle")} />
      {mine && mine.length > 0 ? (
        <>
          <Text variant="label" weight="medium" tone="muted" accessibilityRole="header">
            {t("history.yours")}
          </Text>
          <FilteredCalls calls={mine} />
        </>
      ) : (
        <>
          <Text variant="label" weight="medium" tone="muted" accessibilityRole="header">
            {t("history.samples")}
          </Text>
          <FilteredCalls calls={PAST_CALLS} />
        </>
      )}
    </Screen>
  );
}

type Params = Partial<Record<FilterKey | "page", string | string[]>>;

/** FilterBar, one page of calls, the count line and the pager (UX2-06); state in the URL. */
function FilteredCalls({
  calls,
  snippets,
}: {
  calls: readonly PastCall[];
  snippets?: ReadonlyMap<string, string> | undefined;
}) {
  const { t, locale } = useI18n();
  const params = useLocalSearchParams<Params>();
  const { date, source, result, score } = parseFilters(params);
  const filters: HistoryFilters = { date, source, result, score };
  const shown = useMemo(
    () => applyFilters(calls, { date, source, result, score }),
    [calls, date, source, result, score],
  );
  const page = paginate(shown, parsePage(params.page));
  const defs: FilterDef[] = [
    {
      key: "date",
      label: t("history.filter.date"),
      value: filters.date,
      defaultValue: DEFAULT_FILTERS.date,
      options: DATE_FILTERS.map((v) => ({
        value: v,
        label: t(`history.filter.date.${v}` as const),
      })),
    },
    {
      key: "source",
      label: t("history.filter.source"),
      value: filters.source,
      defaultValue: DEFAULT_FILTERS.source,
      options: SOURCE_FILTERS.map((v) => ({
        value: v,
        label:
          v === "all" || v === "phone"
            ? t(`history.filter.source.${v}` as const)
            : sourceName(v, locale),
      })),
    },
    {
      key: "result",
      label: t("history.filter.result"),
      value: filters.result,
      defaultValue: DEFAULT_FILTERS.result,
      options: RESULT_FILTERS.map((v) => ({
        value: v,
        label: t(`history.filter.result.${v}` as const),
      })),
    },
    {
      key: "score",
      label: t("history.filter.score"),
      value: filters.score,
      defaultValue: DEFAULT_FILTERS.score,
      options: SCORE_FILTERS.map((v) => ({
        value: v,
        label: t(`history.filter.score.${v}` as const),
      })),
    },
  ];
  const set = (next: Partial<HistoryFilters>) => {
    const merged = { ...filters, ...next };
    const query: Params = { page: undefined };
    for (const k of FILTER_KEYS)
      query[k] = merged[k] === DEFAULT_FILTERS[k] ? undefined : merged[k];
    router.setParams(query);
  };
  return (
    <>
      <FilterBar
        testID="history-filters"
        accessibilityLabel={t("history.filters")}
        clearLabel={t("history.filters.clear")}
        filters={defs}
        onChange={(key, value) => set({ [key]: value })}
        onClear={() => set(DEFAULT_FILTERS)}
      />
      {page.total === 0 ? (
        <EmptyState
          testID="history-empty"
          title={t("history.filters.none.title")}
          body={t("history.filters.none.body")}
          action={{ label: t("history.filters.clear"), onPress: () => set(DEFAULT_FILTERS) }}
        />
      ) : (
        <>
          <Text variant="secondary" tone="muted" testID="history-count">
            {t(countKey("history.count", page.total), {
              from: page.from,
              to: page.to,
              total: page.total,
            })}
          </Text>
          <CallList calls={page.items} snippets={snippets} />
          <Pagination
            testID="history-pager"
            page={page.page}
            pageCount={page.pageCount}
            onChange={(p) => router.setParams({ page: p > 1 ? String(p) : undefined })}
            previousLabel={t("history.page.prev")}
            nextLabel={t("history.page.next")}
            pageLabel={(p, count) => t("history.page", { page: p, count })}
          />
        </>
      )}
    </>
  );
}

function CallList({
  calls,
  snippets,
}: {
  calls: readonly PastCall[];
  snippets?: ReadonlyMap<string, string> | undefined;
}) {
  const { t, locale } = useI18n();
  const { color } = useTheme();
  const [peek, setPeek] = useState<{ id: string; above: boolean } | null>(null);
  const canHover = Platform.OS === "web";
  return (
    <Panel padded={false} style={styles.list}>
      {calls.map((call, i) => {
        const meta = SOURCE_META[call.source ?? "computer"];
        const cards = call.cardCount ?? call.cards.length;
        const title = rowTitle(call, t);
        return (
          <AppLink
            key={call.id}
            href={`/history/${call.id}`}
            accessibilityRole="link"
            testID={`history-row-${call.id}`}
            {...(canHover
              ? {
                  onHoverIn: () => setPeek({ id: call.id, above: i >= calls.length - 2 }),
                  onHoverOut: () => setPeek((p) => (p?.id === call.id ? null : p)),
                  onFocus: () => setPeek({ id: call.id, above: i >= calls.length - 2 }),
                  onBlur: () => setPeek((p) => (p?.id === call.id ? null : p)),
                }
              : {})}
            style={(state) =>
              StyleSheet.flatten([
                styles.row,
                i > 0 ? { borderTopColor: color.border, borderTopWidth: 1 } : null,
                (state as { hovered?: boolean }).hovered || peek?.id === call.id
                  ? { backgroundColor: color.surfaceSunken }
                  : null,
                peek?.id === call.id ? { zIndex: 30 } : null,
              ])
            }
          >
            <View
              style={[styles.icon, { backgroundColor: color.surfaceSunken }]}
              accessibilityLabel={meta.name}
            >
              <Icon name={meta.icon} size={22} color={color.textMuted} />
            </View>
            <View style={styles.main}>
              <Text
                variant="body"
                weight="semibold"
                numberOfLines={1}
                testID={`history-row-title-${call.id}`}
              >
                {title}
              </Text>
              <View style={styles.facts}>
                {call.company && call.company !== title ? (
                  <Fact icon="home" text={call.company} />
                ) : null}
                <Fact icon="calendar" text={formatDate(call.startedAt, locale)} />
                <Fact icon="clock" text={formatTime(call.startedAt, locale)} />
                <Fact icon="timer" text={t("history.minutes", { count: call.minutes })} />
                <Fact icon="cards" text={t(countKey("home.cardsN", cards), { n: cards })} />
                <Fact icon={meta.icon} text={sourceName(call.source ?? "computer", locale)} />
                {call.success !== undefined ? (
                  <ChanceMeter success={call.success} testID={`history-chance-${call.id}`} />
                ) : null}
              </View>
              {snippets?.get(call.id) ? (
                <Text
                  variant="secondary"
                  tone="muted"
                  numberOfLines={1}
                  testID={`history-snippet-${call.id}`}
                >
                  {snippets.get(call.id)}
                </Text>
              ) : null}
            </View>
            {call.outcome === "practice" ? (
              <View style={styles.meta}>
                <Badge
                  tone={OUTCOME_TONE.practice}
                  label={t("history.outcome.practice")}
                  testID={`history-badge-${call.id}`}
                />
              </View>
            ) : null}
            {peek?.id === call.id ? (
              <View
                testID={`call-peek-wrap-${call.id}`}
                style={[styles.peek, peek.above ? styles.peekAbove : styles.peekBelow]}
              >
                <CallPeek call={call} />
              </View>
            ) : null}
          </AppLink>
        );
      })}
    </Panel>
  );
}

function Fact({ icon, text }: { icon: IconName; text: string }) {
  const { color } = useTheme();
  return (
    <View style={styles.fact}>
      <Icon name={icon} size={14} color={color.textMuted} />
      <Text variant="label" tone="muted" numberOfLines={1}>
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { paddingTop: space.xl, gap: space.md },
  list: { overflow: "visible" },
  peek: { position: "absolute", end: 12, zIndex: 20, elevation: 10 },
  peekBelow: { top: "100%", marginTop: 6 },
  peekAbove: { bottom: "100%", marginBottom: 6 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    minHeight: 64,
  },
  icon: {
    width: 44,
    height: 44,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  main: { flex: 1, minWidth: 0, gap: 4 },
  facts: { flexDirection: "row", flexWrap: "wrap", columnGap: space.md, rowGap: 2 },
  fact: { flexDirection: "row", alignItems: "center", gap: 4 },
  meta: { alignItems: "flex-end", gap: space.xs },
});
