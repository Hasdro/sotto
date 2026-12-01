import {
  Badge,
  Button,
  EmptyState,
  layout,
  Panel,
  radius,
  Screen,
  Sheet,
  Spinner,
  Stack,
  space,
  Text,
  TextField,
  ToggleRow,
  useTheme,
} from "@sotto/ui";
import { useCallback, useEffect, useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { PageHeader } from "../../components/PageHeader";
import { CloudError, cloudActive, sampleDataAllowed } from "../../lib/cloud";
import type { Locale } from "../../lib/i18n";
import { useI18n } from "../../lib/locale";
import {
  type IntelligenceCluster,
  type IntelligenceClusterKind,
  type IntelligenceResponse,
  intelligenceApi,
} from "./api";
import { sampleIntelligence } from "./sample";
import { formatCallsCount, formatPatternTag, INTEL_UI } from "./strings";

const MAX_ANSWER_WORDS = 40;

function modeForKind(kind: IntelligenceClusterKind): SectionMode {
  if (kind === "objection") return "objection";
  if (kind === "missed_opportunity") return "missed";
  if (kind === "recurring_question") return "question";
  return "gap";
}

export function IntelligenceDashboard() {
  const { color } = useTheme();
  const { locale } = useI18n();
  const { width } = useWindowDimensions();
  const wide = width >= 760;
  const rtl = locale === "ar";
  const textAlign = rtl ? "right" : "left";

  const [includeEarly, setIncludeEarly] = useState(false);
  const [data, setData] = useState<IntelligenceResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);

  // Add to Playbook Sheet state
  const [editing, setEditing] = useState<IntelligenceCluster | null>(null);
  const [questionText, setQuestionText] = useState("");
  const [answerText, setAnswerText] = useState("");
  const [detailsText, setDetailsText] = useState("");
  const [sheetErr, setSheetErr] = useState<string | null>(null);
  const [savingAdd, setSavingAdd] = useState(false);

  const load = useCallback(
    (early: boolean) => {
      if (!cloudActive()) {
        setData(sampleDataAllowed() ? sampleIntelligence(locale, early) : null);
        setFailed(false);
        return;
      }
      setFailed(false);
      intelligenceApi.fetch(30, early).then(
        (res) => setData(res),
        () => setFailed(true),
      );
    },
    [locale],
  );

  useEffect(() => {
    load(includeEarly);
  }, [includeEarly, load]);

  const openAddSheet = (cluster: IntelligenceCluster) => {
    setEditing(cluster);
    setQuestionText(cluster.canonical_title);
    setAnswerText("");
    setDetailsText(cluster.sample_phrases[0] ?? "");
    setSheetErr(null);
  };

  const handleAddSubmit = async () => {
    if (!editing || savingAdd) return;
    const answer = answerText.trim();
    if (!answer) {
      setSheetErr(INTEL_UI.answerRequired[locale]);
      return;
    }
    if (answer.split(/\s+/).length > MAX_ANSWER_WORDS) {
      setSheetErr(INTEL_UI.answerTooLong[locale]);
      return;
    }
    setSavingAdd(true);
    setSheetErr(null);
    try {
      await intelligenceApi.addToPlaybook(editing.id, {
        question: questionText.trim() || editing.canonical_title,
        answer,
        ...(detailsText.trim() ? { details: detailsText.trim() } : {}),
        kind: editing.kind === "objection" ? "objection" : "faq",
      });
      setEditing(null);
      load(includeEarly);
    } catch (err) {
      const msg =
        err instanceof CloudError && locale !== "ar" && err.message
          ? err.message
          : INTEL_UI.actionError[locale];
      setSheetErr(msg);
    } finally {
      setSavingAdd(false);
    }
  };

  const handleDismiss = async (cluster: IntelligenceCluster) => {
    if (busyId) return;
    setBusyId(cluster.id);
    setActionErr(null);
    try {
      await intelligenceApi.dismiss(cluster.id);
      load(includeEarly);
    } catch (err) {
      const msg =
        err instanceof CloudError && locale !== "ar" && err.message
          ? err.message
          : INTEL_UI.actionError[locale];
      setActionErr(msg);
    } finally {
      setBusyId(null);
    }
  };

  const signedOutEmpty = !cloudActive() && !sampleDataAllowed();
  const loading = data === null && !failed && !signedOutEmpty;
  const hasAnyConfirmed =
    data !== null &&
    data.objections.length +
      data.missed_opportunities.length +
      data.recurring_questions.length +
      data.playbook_gaps.length +
      data.early_signals.length >
      0;

  return (
    <Screen scroll maxWidth={layout.contentMaxWidth} testID="intelligence" style={styles.page}>
      <PageHeader
        icon="spark"
        title={INTEL_UI.title[locale]}
        subtitle={INTEL_UI.subtitle[locale]}
      />

      <Panel sunken testID="intel-controls">
        <Stack gap="sm">
          <Text variant="secondary" tone="muted" style={{ textAlign }}>
            {INTEL_UI.noRankingNote[locale]}
          </Text>
          <ToggleRow
            testID="intel-early-toggle"
            label={INTEL_UI.earlyToggleLabel[locale]}
            description={INTEL_UI.earlyToggleDesc[locale]}
            value={includeEarly}
            onValueChange={setIncludeEarly}
          />
          {actionErr ? (
            <Text variant="secondary" tone="danger" testID="intel-action-error">
              {actionErr}
            </Text>
          ) : null}
        </Stack>
      </Panel>

      {signedOutEmpty ? (
        <EmptyState
          testID="intel-sign-in"
          title={INTEL_UI.signInTitle[locale]}
          body={INTEL_UI.signInBody[locale]}
        />
      ) : failed ? (
        <EmptyState
          testID="intel-error"
          title={INTEL_UI.errorTitle[locale]}
          body={INTEL_UI.errorBody[locale]}
        />
      ) : loading ? (
        <Panel testID="intel-loading">
          <View style={styles.loadingWrap}>
            <Spinner />
            <Text variant="secondary" tone="muted">
              {INTEL_UI.loading[locale]}
            </Text>
          </View>
        </Panel>
      ) : data && !hasAnyConfirmed ? (
        <EmptyState
          testID="intel-empty"
          title={INTEL_UI.emptyTitle[locale]}
          body={INTEL_UI.emptyBody[locale]}
        />
      ) : data ? (
        <Stack gap="xl">
          <View style={wide ? styles.grid : styles.stackCol}>
            <SectionBlock
              testID="intel-section-objections"
              title={INTEL_UI.objectionsTitle[locale]}
              wide={wide}
              locale={locale}
              items={data.objections}
              mode="objection"
              busyId={busyId}
              onAdd={openAddSheet}
              onDismiss={handleDismiss}
            />
            <SectionBlock
              testID="intel-section-missed"
              title={INTEL_UI.missedTitle[locale]}
              wide={wide}
              locale={locale}
              items={data.missed_opportunities}
              mode="missed"
              busyId={busyId}
              onAdd={openAddSheet}
              onDismiss={handleDismiss}
            />
            <SectionBlock
              testID="intel-section-questions"
              title={INTEL_UI.questionsTitle[locale]}
              wide={wide}
              locale={locale}
              items={data.recurring_questions}
              mode="question"
              busyId={busyId}
              onAdd={openAddSheet}
              onDismiss={handleDismiss}
            />
            <SectionBlock
              testID="intel-section-gaps"
              title={INTEL_UI.gapsTitle[locale]}
              wide={wide}
              locale={locale}
              items={data.playbook_gaps}
              mode="gap"
              busyId={busyId}
              onAdd={openAddSheet}
              onDismiss={handleDismiss}
            />
          </View>

          {includeEarly && data.early_signals.length > 0 ? (
            <Panel
              sunken
              testID="intel-section-early"
              style={[styles.earlyPanel, { borderColor: color.borderStrong }]}
            >
              <Stack gap="md">
                <View style={styles.earlyHeader}>
                  <Text variant="title" weight="semibold" style={{ textAlign }}>
                    {INTEL_UI.earlySectionTitle[locale]}
                  </Text>
                  <Badge label="< 3" tone="notice" />
                </View>
                <Text variant="secondary" tone="muted" style={{ textAlign }}>
                  {INTEL_UI.earlySectionSubtitle[locale]}
                </Text>
                {data.early_signals.map((item) => (
                  <ClusterCard
                    key={item.id}
                    item={item}
                    locale={locale}
                    mode={modeForKind(item.kind)}
                    busy={busyId === item.id}
                    onAdd={openAddSheet}
                    onDismiss={handleDismiss}
                  />
                ))}
              </Stack>
            </Panel>
          ) : null}
        </Stack>
      ) : null}

      <Sheet
        open={Boolean(editing)}
        testID="intel-add-sheet"
        title={INTEL_UI.sheetTitle[locale]}
        closeLabel={INTEL_UI.cancel[locale]}
        onClose={() => setEditing(null)}
        footer={
          <View style={styles.sheetFooter}>
            <Button
              variant="ghost"
              size="md"
              label={INTEL_UI.cancel[locale]}
              onPress={() => setEditing(null)}
            />
            <Button
              testID="intel-add-submit"
              variant="primary"
              size="md"
              disabled={savingAdd}
              label={savingAdd ? INTEL_UI.savingAdd[locale] : INTEL_UI.submitAdd[locale]}
              onPress={() => void handleAddSubmit()}
            />
          </View>
        }
      >
        <Stack gap="md">
          <TextField
            testID="intel-add-question"
            label={INTEL_UI.questionLabel[locale]}
            value={questionText}
            onChangeText={setQuestionText}
          />
          <TextField
            testID="intel-add-answer"
            label={INTEL_UI.answerLabel[locale]}
            placeholder={INTEL_UI.answerPlaceholder[locale]}
            multiline
            numberOfLines={4}
            height={96}
            value={answerText}
            onChangeText={setAnswerText}
          />
          <TextField
            testID="intel-add-details"
            label={INTEL_UI.detailsLabel[locale]}
            value={detailsText}
            onChangeText={setDetailsText}
          />
          {sheetErr ? (
            <Text variant="secondary" tone="danger" testID="intel-sheet-error">
              {sheetErr}
            </Text>
          ) : null}
        </Stack>
      </Sheet>
    </Screen>
  );
}

type SectionMode = "objection" | "missed" | "question" | "gap";

function SectionBlock({
  testID,
  title,
  wide,
  locale,
  items,
  mode,
  busyId,
  onAdd,
  onDismiss,
}: {
  testID: string;
  title: string;
  wide: boolean;
  locale: Locale;
  items: readonly IntelligenceCluster[];
  mode: SectionMode;
  busyId: string | null;
  onAdd: (c: IntelligenceCluster) => void;
  onDismiss: (c: IntelligenceCluster) => void;
}) {
  const rtl = locale === "ar";
  return (
    <Panel sunken testID={testID} style={wide ? styles.halfCard : styles.fullCard}>
      <Stack gap="md">
        <Text
          variant="title"
          weight="semibold"
          accessibilityRole="header"
          style={{ textAlign: rtl ? "right" : "left" }}
        >
          {title}
        </Text>
        {items.length === 0 ? (
          <Text variant="secondary" tone="muted" style={{ textAlign: rtl ? "right" : "left" }}>
            {INTEL_UI.sectionEmpty[locale]}
          </Text>
        ) : (
          items.map((item) => (
            <ClusterCard
              key={item.id}
              item={item}
              locale={locale}
              mode={mode}
              busy={busyId === item.id}
              onAdd={onAdd}
              onDismiss={onDismiss}
            />
          ))
        )}
      </Stack>
    </Panel>
  );
}

function ClusterCard({
  item,
  locale,
  mode,
  busy,
  onAdd,
  onDismiss,
}: {
  item: IntelligenceCluster;
  locale: Locale;
  mode: SectionMode;
  busy: boolean;
  onAdd: (c: IntelligenceCluster) => void;
  onDismiss: (c: IntelligenceCluster) => void;
}) {
  const { color } = useTheme();
  const rtl = locale === "ar";
  const textAlign = rtl ? "right" : "left";
  const displayTitle =
    mode === "missed"
      ? formatPatternTag(item.topic_key, item.canonical_title, locale)
      : item.canonical_title;
  const patternLabel = mode === "missed" ? formatPatternTag(item.topic_key, "", locale) : "";
  const confidenceBadge = item.verified
    ? { label: INTEL_UI.verifiedBadge[locale], tone: "primary" as const }
    : { label: INTEL_UI.inferenceBadge[locale], tone: "notice" as const };
  const coverageBadge = item.covered_in_playbook
    ? { label: INTEL_UI.coveredBadge[locale], tone: "primary" as const }
    : { label: INTEL_UI.uncoveredBadge[locale], tone: "notice" as const };

  return (
    <View
      testID={`intel-card-${item.id}`}
      style={[styles.clusterCard, { backgroundColor: color.surface, borderColor: color.border }]}
    >
      <View style={styles.clusterTop}>
        <Text variant="body" weight="semibold" style={[styles.clusterTitle, { textAlign }]}>
          {displayTitle}
        </Text>
        <Badge label={formatCallsCount(item.calls_count, locale)} tone="neutral" />
      </View>

      <View style={styles.badgeRow}>
        <Badge label={confidenceBadge.label} tone={confidenceBadge.tone} />
        {mode === "question" || mode === "gap" ? (
          <Badge label={coverageBadge.label} tone={coverageBadge.tone} />
        ) : null}
        {mode === "missed" && patternLabel && patternLabel !== displayTitle ? (
          <Badge label={patternLabel} tone="neutral" />
        ) : null}
      </View>

      {Array.from(new Set(item.sample_phrases))
        .slice(0, 2)
        .map((quote) => (
          <Text key={`${item.id}-${quote}`} variant="secondary" tone="muted" style={{ textAlign }}>
            “{quote}”
          </Text>
        ))}

      {mode === "gap" ||
      ((mode === "question" || mode === "objection") && !item.covered_in_playbook) ? (
        <View style={styles.cardActions}>
          {!item.covered_in_playbook ? (
            <Button
              testID={`intel-add-${item.id}`}
              variant="secondary"
              size="md"
              disabled={busy}
              label={INTEL_UI.addButton[locale]}
              onPress={() => onAdd(item)}
            />
          ) : null}
          <Button
            testID={`intel-dismiss-${item.id}`}
            variant="ghost"
            size="md"
            disabled={busy}
            label={INTEL_UI.dismissButton[locale]}
            onPress={() => void onDismiss(item)}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  page: {
    gap: space.lg,
    paddingBottom: space.xxl,
  },
  loadingWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space.lg,
  },
  stackCol: {
    gap: space.lg,
  },
  halfCard: {
    flexBasis: "48%",
    flexGrow: 1,
    minWidth: 280,
  },
  fullCard: {
    width: "100%",
  },
  earlyPanel: {
    borderWidth: 1,
  },
  earlyHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
  },
  clusterCard: {
    borderWidth: 1,
    borderRadius: radius.md,
    padding: space.md,
    gap: space.sm,
  },
  clusterTop: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: space.sm,
  },
  clusterTitle: {
    flex: 1,
  },
  badgeRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space.xs,
  },
  cardActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space.sm,
  },
  sheetFooter: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: space.sm,
  },
});
