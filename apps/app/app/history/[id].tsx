/** One past call: review, after-call items, transcript and the cards shown (R1, R3, UX-04);
 * AI cards can be rated here (UX-02h). */
import { formatCardContent } from "@sotto/shared";
import {
  Badge,
  Button,
  ChatBubble,
  Collapsible,
  EmptyState,
  Icon,
  layout,
  Panel,
  Screen,
  SuggestionCard,
  space,
  Text,
  TranscriptLine,
  useTheme,
} from "@sotto/ui";
import { router, useLocalSearchParams } from "expo-router";
import { StyleSheet, View } from "react-native";
import { FeatureGate } from "../../components/FeatureGate";
import { SourceChip } from "../../components/SourceChip";
import { cardStrings, clock } from "../../features/call/components/strings";
import { useCallText } from "../../features/call/strings";
import { AfterCallList } from "../../features/history/AfterCallList";
import { findCall } from "../../features/history/mock";
import { OUTCOME_TONE } from "../../features/history/outcome";
import { RecordingPlayer } from "../../features/history/RecordingPlayer";
import { pastCardView } from "../../features/history/rating";
import { useServerCall } from "../../features/history/server";
import { callTitle } from "../../features/history/title";
import { RatingControls } from "../../features/rating/RatingControls";
import { CallReviewPanel } from "../../features/review/CallReviewPanel";
import { FollowUp } from "../../features/review/FollowUp";
import { deviceCall } from "../../lib/deviceHistory";
import { formatDate, formatTime } from "../../lib/format";
import { useI18n } from "../../lib/locale";
import { useIsWide } from "../../lib/responsive";

export default function CallDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t, locale } = useI18n();
  const ct = useCallText();
  const wide = useIsWide();
  const { color } = useTheme();
  const sample = findCall(String(id));
  const fromServer = useServerCall(String(id), sample !== undefined);
  const call = sample ?? (typeof fromServer === "string" ? undefined : fromServer);
  const chat = sample ? [] : (deviceCall(String(id))?.context_chat ?? []);
  const back = (
    <Button
      variant="ghost"
      label={t("history.detail.back")}
      onPress={() => router.push("/history")}
    />
  );
  if (!call && fromServer === "loading") {
    return <Screen style={styles.center}>{null}</Screen>;
  }
  if (!call) {
    return (
      <Screen style={styles.center}>
        <EmptyState
          title={t("history.notFound")}
          action={{ label: t("history.detail.back"), onPress: () => router.push("/history") }}
        />
      </Screen>
    );
  }
  const transcript = (
    <Panel style={styles.col}>
      <Text variant="label" weight="medium" tone="muted" accessibilityRole="header">
        {t("history.detail.transcript")}
      </Text>
      {call.transcript.map((l) => (
        <TranscriptLine
          key={`${l.atMs}-${l.speaker}`}
          speaker={l.speaker}
          speakerLabel={t(`call.speaker.${l.speaker}`)}
          text={l.text}
          time={clock(l.atMs)}
        />
      ))}
    </Panel>
  );
  const cards = (
    <View style={styles.col}>
      <Text variant="label" weight="medium" tone="muted" accessibilityRole="header">
        {t("history.detail.cards")}
      </Text>
      {call.cards.length === 0 ? (
        <Panel sunken testID="history-no-cards">
          <Text variant="label" tone="muted">
            {t("history.detail.noCards")}
          </Text>
        </Panel>
      ) : null}
      {call.cards.map((c) => {
        const view = pastCardView(call.id, c);
        const formatted = formatCardContent(c.text, {
          presentation: c.presentation ?? null,
          type: c.type,
        });
        return (
          <View key={`${c.atMs}-${c.type}`} style={styles.cardRow}>
            <Text variant="label" tone="muted" style={styles.time}>
              {clock(c.atMs)}
            </Text>
            <View style={[styles.grow, styles.cardCol]}>
              {/* UX-010: the whole sentence, and its type in words (the colours have no legend). */}
              <SuggestionCard
                variant="compact"
                live={false}
                presentation={c.presentation ?? null}
                type={c.type}
                source={c.source}
                text={formatted.displayText}
                done
                expanded
                labelled
                strings={cardStrings(t, c.type, c.source)}
                testID={`history-card-${view.id}`}
              />
              {formatted.why ? (
                <Collapsible title={ct("card.why")} testID={`history-why-${view.id}`}>
                  <Text variant="label" tone="muted" testID={`history-why-body-${view.id}`}>
                    {formatted.why}
                  </Text>
                </Collapsible>
              ) : null}
              {/* UX-02h, R11: AI advice cards are rateable here too; playbook and holding never. */}
              {sample ? null : <RatingControls card={view} labelled />}
            </View>
          </View>
        );
      })}
    </View>
  );
  return (
    <Screen scroll maxWidth={layout.contentMaxWidth} testID="history-detail" style={styles.page}>
      <View style={styles.backRow}>{back}</View>
      <View style={styles.head}>
        <Text variant="title" weight="semibold" accessibilityRole="header">
          {callTitle(call.customer, call.startedAt, t)}
        </Text>
        <View style={styles.metaRow}>
          <Badge tone={OUTCOME_TONE[call.outcome]} label={t(`history.outcome.${call.outcome}`)} />
          {call.source ? <SourceChip source={call.source} /> : null}
          {call.company ? <Meta icon="home" text={call.company} color={color.textMuted} /> : null}
          <Meta icon="calendar" text={formatDate(call.startedAt, locale)} color={color.textMuted} />
          <Meta icon="clock" text={formatTime(call.startedAt, locale)} color={color.textMuted} />
          <Meta
            icon="timer"
            text={t("history.minutes", { count: call.minutes })}
            color={color.textMuted}
          />
        </View>
      </View>
      {sample ? null : (
        <View style={styles.review}>
          <FeatureGate feature="call_review">
            <CallReviewPanel callId={String(id)} />
          </FeatureGate>
          <FeatureGate feature="follow_up">
            <FollowUp callId={String(id)} />
          </FeatureGate>
        </View>
      )}
      {sample ? null : (
        <FeatureGate feature="recordings">
          <RecordingPlayer callId={String(id)} />
        </FeatureGate>
      )}
      {sample ? null : <AfterCallList callId={String(id)} />}
      {call.notes ? (
        <Panel style={styles.notes} testID="call-detail-notes">
          <View style={styles.notesTitle}>
            <Icon name="note" size={15} color={color.textMuted} />
            <Text variant="label" weight="medium" tone="muted" accessibilityRole="header">
              {t("history.detail.notes")}
            </Text>
          </View>
          <Text>{call.notes}</Text>
        </Panel>
      ) : null}
      {/* UX2-04: the call's Context chat, read-only (kept on this device with the call). */}
      {chat.length ? (
        <Collapsible title={t("context.chat.history")} testID="call-detail-chat">
          <View style={styles.chat}>
            {chat.map((m) => (
              <ChatBubble key={m.id} role={m.role}>
                {m.text}
              </ChatBubble>
            ))}
          </View>
        </Collapsible>
      ) : null}
      <View style={[styles.body, wide ? styles.bodyWide : null]}>
        {wide ? transcript : cards}
        {wide ? cards : transcript}
      </View>
    </Screen>
  );
}

function Meta({
  icon,
  text,
  color,
}: {
  icon: "home" | "calendar" | "clock" | "timer";
  text: string;
  color: string;
}) {
  return (
    <View style={styles.metaFact}>
      <Icon name={icon} size={15} color={color} />
      <Text variant="body" tone="muted">
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { paddingTop: space.lg },
  center: { justifyContent: "center" },
  backRow: { alignItems: "flex-start", marginStart: -space.lg },
  head: { gap: space.sm, marginBottom: space.xl },
  metaRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space.md },
  metaFact: { flexDirection: "row", alignItems: "center", gap: 4 },
  notesTitle: { flexDirection: "row", alignItems: "center", gap: 4 },
  body: { gap: space.xl },
  review: { marginBottom: space.xl, gap: space.md },
  notes: { gap: space.xs, marginBottom: space.xl },
  chat: { gap: space.sm, marginBottom: space.xl },
  bodyWide: { flexDirection: "row", alignItems: "flex-start" },
  col: { flex: 1, gap: space.md },
  cardRow: { flexDirection: "row", alignItems: "flex-start", gap: space.md },
  time: { width: 44, paddingTop: space.md },
  grow: { flex: 1 },
  cardCol: { gap: space.xs },
});
