/**
 * A small chat (UX2-13): the Context panel's conversation. Assistant bubbles sit on the start
 * side and user bubbles on the end side (mirrored in RTL by flex alignment). New assistant
 * messages are announced politely; the thread scrolls to the newest message.
 */
import { type ReactNode, useRef } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { useTheme } from "../theme.tsx";
import { minTouchTarget, radius, space, type } from "../tokens.ts";
import { Icon } from "./Icon.tsx";
import { Spinner } from "./Spinner.tsx";
import { fontFor, Text } from "./Text.tsx";

export type ChatRole = "assistant" | "user";

export type ChatMessage = {
  id: string;
  role: ChatRole;
  text: string;
  /** Optional controls under the bubble text, e.g. "Undo". */
  actions?: ReactNode;
};

export function ChatBubble({
  role,
  children,
  actions,
  testID,
}: {
  role: ChatRole;
  children: ReactNode;
  actions?: ReactNode;
  testID?: string | undefined;
}) {
  const { color } = useTheme();
  const mine = role === "user";
  return (
    <View
      testID={testID}
      accessibilityLiveRegion={mine ? undefined : "polite"}
      aria-live={mine ? undefined : "polite"}
      style={[
        styles.bubble,
        mine
          ? [styles.mine, { backgroundColor: color.signalFill }]
          : [
              styles.theirs,
              {
                // D-156: assistant replies sit on the raised surface (white in light, one step up
                // in dark) with a hairline, so they never compete with the live suggestion card;
                // the user's own lines take the calm signal tint.
                backgroundColor: color.surfaceRaised,
                borderColor: color.border,
                borderWidth: 1,
              },
            ],
      ]}
    >
      <Text variant="secondary" color={mine ? color.onSignalFill : color.text}>
        {children}
      </Text>
      {actions ? <View style={styles.actions}>{actions}</View> : null}
    </View>
  );
}

export function ChatThread({
  messages,
  thinking = false,
  thinkingLabel,
  testID,
}: {
  messages: readonly ChatMessage[];
  thinking?: boolean;
  thinkingLabel: string;
  testID?: string | undefined;
}) {
  const ref = useRef<{ scrollToEnd?: (o: { animated: boolean }) => void } | null>(null);
  return (
    <ScrollView
      ref={(n) => {
        ref.current = n as unknown as typeof ref.current;
      }}
      testID={testID}
      style={styles.thread}
      contentContainerStyle={styles.threadContent}
      onContentSizeChange={() => ref.current?.scrollToEnd?.({ animated: false })}
    >
      {messages.map((m) => (
        <ChatBubble
          key={m.id}
          role={m.role}
          actions={m.actions}
          {...(testID ? { testID: `${testID}-msg-${m.id}` } : {})}
        >
          {m.text}
        </ChatBubble>
      ))}
      {thinking ? (
        <View
          style={[styles.theirs, styles.thinking]}
          {...(testID ? { testID: `${testID}-thinking` } : {})}
        >
          <Spinner />
          <Text variant="label" tone="muted">
            {thinkingLabel}
          </Text>
        </View>
      ) : null}
    </ScrollView>
  );
}

export type ChatComposerProps = {
  value: string;
  onChangeText: (text: string) => void;
  onSend: (text: string) => void;
  placeholder: string;
  sendLabel: string;
  disabled?: boolean;
  testID?: string | undefined;
};

/** Multi-line composer: Enter sends, Shift+Enter starts a new line. */
export function ChatComposer({
  value,
  onChangeText,
  onSend,
  placeholder,
  sendLabel,
  disabled = false,
  testID,
}: ChatComposerProps) {
  const { color } = useTheme();
  const send = () => {
    const text = value.trim();
    if (!text || disabled) return;
    onSend(text);
  };
  const id = (x: string) => (testID ? `${testID}-${x}` : undefined);
  return (
    <View
      testID={testID}
      style={[styles.composer, { borderColor: color.borderStrong, backgroundColor: color.surface }]}
    >
      <TextInput
        multiline
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={color.textMuted}
        accessibilityLabel={placeholder}
        editable={!disabled}
        testID={id("input")}
        onKeyPress={(e) => {
          const ev = e.nativeEvent as { key: string; shiftKey?: boolean };
          if (Platform.OS === "web" && ev.key === "Enter" && !ev.shiftKey) {
            (e as unknown as { preventDefault?: () => void }).preventDefault?.();
            send();
          }
        }}
        style={[styles.input, type.secondary, fontFor("regular"), { color: color.text }]}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={sendLabel}
        accessibilityState={{ disabled: disabled || !value.trim() }}
        disabled={disabled || !value.trim()}
        onPress={send}
        testID={id("send")}
        style={[
          styles.send,
          { backgroundColor: value.trim() ? color.primary : color.surfaceSunken },
        ]}
      >
        <Icon name="arrowLeft" size={18} color={value.trim() ? color.onPrimary : color.textMuted} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  thread: { flex: 1 },
  threadContent: { gap: space.sm, padding: space.md },
  bubble: {
    maxWidth: "88%",
    borderRadius: radius.xl,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    gap: space.xs,
  },
  mine: { alignSelf: "flex-end", borderBottomEndRadius: radius.sm },
  theirs: { alignSelf: "flex-start", borderBottomStartRadius: radius.sm },
  thinking: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingHorizontal: space.md,
  },
  actions: { flexDirection: "row", gap: space.sm },
  composer: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: space.sm,
    borderWidth: 1,
    borderRadius: radius.xl,
    padding: space.xs,
    paddingStart: space.md,
  },
  input: {
    flex: 1,
    minHeight: minTouchTarget - space.sm,
    maxHeight: 140,
    paddingVertical: space.sm,
  },
  send: {
    width: minTouchTarget,
    height: minTouchTarget,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
    transform: [{ rotate: "90deg" }],
  },
});
