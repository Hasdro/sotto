/**
 * The floating mini window (desktop, owner 22 Oct): the newest card, big enough to read at a
 * glance beside Zoom or the softphone. It shows what the main window sends and runs no call of
 * its own. The whole sentence shows (UX-005): a long card scrolls inside the small window
 * instead of being cut after two lines.
 */
import { type CardSource, type CardType, formatCardContent } from "@sotto/shared";
import { Button, Icon, Mascot, SuggestionCard, space, Text, useTheme } from "@sotto/ui";
import { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { SourceChip } from "../components/SourceChip";
import { cardStrings } from "../features/call/components/strings";
import { usePaceText } from "../features/call/paceText";
import { isCallSource } from "../lib/callSource";
import { desktop, type MiniState } from "../lib/desktop";
import { useI18n } from "../lib/locale";

export default function MiniWindow() {
  const { t } = useI18n();
  const tp = usePaceText();
  const { color } = useTheme();
  const [s, setS] = useState<MiniState>({ live: false, card: null, partial: null, source: null });
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => desktop()?.onMini?.(setS), []);
  useEffect(
    () => () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
    },
    [],
  );
  const card = s.card;
  const formatted = card
    ? formatCardContent(card.text, {
        presentation: card.presentation ?? null,
        type: card.type as CardType,
      })
    : null;
  return (
    <View style={[styles.page, { backgroundColor: color.background }]} testID="mini">
      <View style={styles.top}>
        <Mascot
          state={!s.live ? "idle" : card && !card.done ? "thinking" : "listening"}
          size={28}
        />
        {!s.live && s.source && isCallSource(s.source) ? <SourceChip source={s.source} /> : null}
        <View style={styles.grow} />
        {card && formatted ? (
          <Button
            variant="ghost"
            testID="mini-copy"
            label={copied ? t("mini.copied") : t("mini.copy")}
            onPress={() => {
              const clip = globalThis.navigator?.clipboard;
              if (!clip?.writeText) return;
              void clip
                .writeText(formatted.copyText)
                .then(() => {
                  if (copiedTimer.current) clearTimeout(copiedTimer.current);
                  setCopied(true);
                  copiedTimer.current = setTimeout(() => {
                    copiedTimer.current = null;
                    setCopied(false);
                  }, 1200);
                })
                .catch(() => {});
            }}
          />
        ) : null}
        {card?.regenerable ? (
          <Button
            variant="ghost"
            testID="mini-regenerate"
            label={tp(card.regenerating ? "regen.running" : "regen.button")}
            busy={Boolean(card.regenerating)}
            accessibilityHint={tp("regen.hint")}
            onPress={() => desktop()?.miniAction?.("regenerate")}
          />
        ) : null}
        <Button
          variant="secondary"
          label={t("mini.open")}
          onPress={() => desktop()?.miniAction?.("open")}
        />
      </View>
      {card && formatted ? (
        <ScrollView
          testID="mini-card-scroll"
          style={styles.cardScroll}
          contentContainerStyle={styles.cardScrollBody}
        >
          <SuggestionCard
            variant="compact"
            live={s.live}
            presentation={card.presentation ?? null}
            expanded
            type={card.type as CardType}
            source={card.source as CardSource}
            label={card.label}
            text={formatted.displayText}
            done={card.done}
            strings={cardStrings(t, card.type as CardType, card.source as CardSource)}
          />
        </ScrollView>
      ) : (
        <Text tone="muted">{t(s.live ? "mini.waiting" : "mini.idle")}</Text>
      )}
      {s.partial ? (
        <View style={styles.partial}>
          <Icon name="mic" size={14} color={color.textMuted} />
          <Text variant="label" tone="muted" numberOfLines={2} style={styles.partialText}>
            {s.partial}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, padding: space.md, gap: space.sm },
  top: { flexDirection: "row", alignItems: "center", gap: space.sm },
  grow: { flex: 1 },
  cardScroll: { flexGrow: 0, flexShrink: 1 },
  cardScrollBody: { flexGrow: 0 },
  partial: { flexDirection: "row", alignItems: "flex-start", gap: space.xs },
  partialText: { flex: 1, minWidth: 0 },
});
