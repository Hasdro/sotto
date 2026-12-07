/**
 * Step 5 of the Post-Call Wizard (Round 4, A2; compact rows, D-155): card feedback + whole-call
 * feedback box.
 * - Only AI advice cards are rateable (R11).
 * - One compact row per card: the sentence (2 lines) with 👍 / 👎 (44 px targets). The reason
 *   chips (too long, too formal, wrong, not relevant; good phrasing after 👍) and the optional
 *   per-card note appear only once the card is rated.
 * - Whole-call feedback ("What should the AI do differently?"): one line, grows on focus;
 *   supports OS dictation.
 * - Everything submits via `submitFeedbackOrQueue` (server `add_feedback` or offline outbox) and
 *   triggers the background merge job, surfacing a "Learned N new things – view" toast.
 */
import {
  Button,
  IconButton,
  minTouchTarget,
  radius,
  Stack,
  space,
  Text,
  TextField,
  Toast,
  useTheme,
} from "@sotto/ui";
import { router } from "expo-router";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useCloud } from "../../lib/useCloud";
import type { CardView } from "../cards/reducer";
import {
  type CanonicalReason,
  isRateable,
  type Rating,
  REASONS_FOR,
  rateCard,
} from "../rating/ratings";
import { memoryApi, submitFeedbackOrQueue } from "./api";
import { type PostCallKey, usePostCallText } from "./strings";

export type CardDraft = {
  rating: Rating | null;
  reasons: CanonicalReason[];
  note: string;
};

export type FeedbackDraftState = {
  drafts: Record<string, CardDraft>;
  callNote: string;
  submitted?: boolean;
};

export type FeedbackStepProps = {
  callId: string | null;
  /** All cards from the call; non-AI cards (playbook/holding) are filtered out per R11. */
  cards: readonly CardView[];
  draftState?: FeedbackDraftState | undefined;
  onDraftChange?: (state: FeedbackDraftState) => void;
  onSubmitted?: (result: { queued: boolean; learnedCount: number }) => void;
};

const REASON_KEY: Record<CanonicalReason, PostCallKey> = {
  too_long: "feedback.reason.too_long",
  too_formal: "feedback.reason.too_formal",
  wrong: "feedback.reason.wrong",
  not_relevant: "feedback.reason.not_relevant",
  good_phrasing: "feedback.reason.good_phrasing",
};

export function FeedbackStep({
  callId,
  cards,
  draftState,
  onDraftChange,
  onSubmitted,
}: FeedbackStepProps) {
  const ft = usePostCallText();
  const { color } = useTheme();
  const cloud = useCloud();
  const isAdmin = cloud.status === "signed_in" && cloud.me.user.role === "admin";
  const rateable = cards.filter((c) => c.done && isRateable(c));
  const [drafts, setDrafts] = useState<Record<string, CardDraft>>(() => draftState?.drafts ?? {});
  const [callNote, setCallNote] = useState(() => draftState?.callNote ?? "");
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(() => Boolean(draftState?.submitted));
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [learnedCount, setLearnedCount] = useState(0);
  const [noteOpen, setNoteOpen] = useState(() => Boolean(draftState?.callNote));

  const syncDrafts = (
    nextDrafts: Record<string, CardDraft>,
    nextNote: string,
    nextSubmitted: boolean,
  ) => {
    onDraftChange?.({ drafts: nextDrafts, callNote: nextNote, submitted: nextSubmitted });
  };

  const draftOf = (id: string): CardDraft => drafts[id] ?? { rating: null, reasons: [], note: "" };

  const setCardDraft = (id: string, patch: Partial<CardDraft>) => {
    setSubmitted(false);
    setDrafts((prev) => {
      const next = {
        ...prev,
        [id]: { ...(prev[id] ?? { rating: null, reasons: [], note: "" }), ...patch },
      };
      syncDrafts(next, callNote, false);
      return next;
    });
  };

  const toggleReason = (id: string, reason: CanonicalReason) => {
    const cur = draftOf(id);
    const has = cur.reasons.includes(reason);
    setCardDraft(id, {
      reasons: has ? cur.reasons.filter((r) => r !== reason) : [...cur.reasons, reason],
    });
  };

  const handleSubmit = async () => {
    setBusy(true);
    setStatusMsg(null);
    let anyQueued = false;
    let submittedAny = false;
    try {
      for (const card of rateable) {
        const d = drafts[card.id];
        if (!d || (!d.rating && !d.note.trim())) continue;
        submittedAny = true;
        if (d.rating) {
          rateCard(card, d.rating, d.reasons, d.note);
        }
        const res = await submitFeedbackOrQueue({
          call_id: callId,
          source: "card",
          rating: d.rating,
          reasons: d.reasons,
          note: d.note.trim() || null,
          card_id: card.id,
        });
        if (res.queued) anyQueued = true;
      }
      if (callNote.trim()) {
        submittedAny = true;
        const res = await submitFeedbackOrQueue({
          call_id: callId,
          source: "call_note",
          rating: null,
          reasons: [],
          note: callNote.trim(),
        });
        if (res.queued) anyQueued = true;
      }

      let learned = 0;
      if (submittedAny && !anyQueued) {
        try {
          const merged = await memoryApi.merge(callId);
          learned = merged.status !== "pending" ? merged.learned_count : 0;
          setLearnedCount(learned);
        } catch {
          // Raw feedback is already saved on the server; background retry handles merge failures.
        }
      }
      setSubmitted(true);
      syncDrafts(drafts, callNote, true);
      setStatusMsg(anyQueued ? ft("feedback.queuedOffline") : ft("feedback.saved"));
      onSubmitted?.({ queued: anyQueued, learnedCount: learned });
    } finally {
      setBusy(false);
    }
  };

  const hasInput =
    Boolean(callNote.trim()) ||
    Object.values(drafts).some((d) => d.rating !== null || Boolean(d.note.trim()));

  return (
    <Stack gap="md" testID="wizard-feedback-step">
      <View style={styles.header}>
        <Text variant="body" weight="semibold">
          {ft("feedback.heading")}
        </Text>
        <Text variant="label" tone="muted">
          {ft("feedback.subheading")}
        </Text>
      </View>

      {learnedCount > 0 ? (
        <Toast
          testID="feedback-learned-toast"
          title={
            learnedCount === 1
              ? ft("feedback.learnedOne")
              : ft("feedback.learnedToast", { count: learnedCount })
          }
          action={{
            label: ft("memory.title"),
            onPress: () => router.push(isAdmin ? "/admin/memory" : "/memory"),
          }}
        />
      ) : null}

      {rateable.length === 0 ? (
        <Text variant="body" tone="muted" testID="feedback-no-cards">
          {ft("feedback.noCards")}
        </Text>
      ) : (
        <View style={[styles.list, { borderColor: color.border }]}>
          {rateable.map((card, i) => {
            const d = draftOf(card.id);
            const reasons = d.rating ? REASONS_FOR[d.rating] : [];
            return (
              <View
                key={card.id}
                testID={`feedback-card-${card.id}`}
                style={[
                  styles.cardRow,
                  i > 0 ? { borderTopWidth: StyleSheet.hairlineWidth } : null,
                  { borderColor: color.border },
                ]}
              >
                <View style={styles.rateRow}>
                  <Text variant="body" numberOfLines={2} style={styles.cardText}>
                    {card.text}
                  </Text>
                  <View style={styles.thumbs} accessibilityRole="toolbar">
                    <IconButton
                      testID={`fb-up-${card.id}`}
                      icon="check"
                      label={ft("feedback.up")}
                      selected={d.rating === "up"}
                      outlined
                      onPress={() =>
                        setCardDraft(card.id, {
                          rating: d.rating === "up" ? null : "up",
                          reasons: [],
                        })
                      }
                    />
                    <IconButton
                      testID={`fb-down-${card.id}`}
                      icon="close"
                      label={ft("feedback.down")}
                      selected={d.rating === "down"}
                      outlined
                      onPress={() =>
                        setCardDraft(card.id, {
                          rating: d.rating === "down" ? null : "down",
                          reasons: [],
                        })
                      }
                    />
                  </View>
                </View>
                {d.rating ? (
                  <View style={styles.after} testID={`fb-after-${card.id}`}>
                    <Text variant="label" tone="muted">
                      {ft("feedback.moreReasons")}
                    </Text>
                    <View style={styles.row}>
                      {reasons.map((reason) => {
                        const on = d.reasons.includes(reason);
                        return (
                          <Pressable
                            key={reason}
                            testID={`fb-reason-${reason}-${card.id}`}
                            onPress={() => toggleReason(card.id, reason)}
                            accessibilityRole="checkbox"
                            accessibilityState={{ checked: on }}
                            aria-checked={on}
                            style={({ pressed }) => [
                              styles.chip,
                              {
                                borderColor: on ? color.primary : color.border,
                                backgroundColor: on ? color.surfaceSunken : "transparent",
                                opacity: pressed ? 0.8 : 1,
                              },
                            ]}
                          >
                            <Text
                              variant="label"
                              weight={on ? "semibold" : "medium"}
                              tone={on ? "primary" : "muted"}
                            >
                              {ft(REASON_KEY[reason])}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                    <TextField
                      testID={`fb-note-${card.id}`}
                      accessibilityLabel={ft("feedback.cardNoteLabel")}
                      placeholder={ft("feedback.cardNotePlaceholder")}
                      value={d.note}
                      onChangeText={(txt) => setCardDraft(card.id, { note: txt })}
                    />
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
      )}

      <View testID="feedback-whole-call">
        <TextField
          testID="feedback-call-note"
          label={ft("feedback.callNoteLabel")}
          placeholder={ft("feedback.callNotePlaceholder")}
          value={callNote}
          onChangeText={(txt) => {
            setCallNote(txt);
            setSubmitted(false);
            syncDrafts(drafts, txt, false);
          }}
          onFocus={() => setNoteOpen(true)}
          onBlur={() => setNoteOpen(Boolean(callNote.trim()))}
          // One line until focused (or filled); then it grows for dictation.
          multiline={noteOpen}
          {...(noteOpen ? { height: 88 } : {})}
        />
      </View>

      {statusMsg ? (
        <Text
          variant="label"
          tone="muted"
          accessibilityLiveRegion="polite"
          aria-live="polite"
          testID="feedback-status"
        >
          {statusMsg}
        </Text>
      ) : null}

      <View style={styles.submitRow}>
        <Button
          testID="feedback-submit"
          label={busy ? ft("feedback.saving") : ft("feedback.submit")}
          disabled={busy || !hasInput || submitted}
          onPress={() => void handleSubmit()}
        />
      </View>
    </Stack>
  );
}

const styles = StyleSheet.create({
  header: { gap: space.xs },
  row: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  list: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.lg },
  cardRow: { paddingHorizontal: space.md, paddingVertical: space.xs, gap: space.sm },
  rateRow: { flexDirection: "row", alignItems: "center", gap: space.sm },
  cardText: { flex: 1, minWidth: 0 },
  thumbs: { flexDirection: "row", gap: space.xs, flexShrink: 0 },
  after: { gap: space.xs, paddingBottom: space.sm },
  submitRow: { flexDirection: "row", justifyContent: "flex-end" },
  chip: {
    minHeight: minTouchTarget,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
});
