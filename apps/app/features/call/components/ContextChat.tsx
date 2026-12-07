/**
 * The Context panel's chat (UX2-04, D-143): the one place for call context, before and during
 * the call. It opens with one question (no model call). Each message is evaluated first
 * (`evaluateContextInput`, UX2-05, off the live card path): useful facts go into the live call
 * context, an after-call note to the post-call wizard, noise nowhere (one follow-up question).
 */
import {
  type CallBundle,
  type ContextIntakeInput,
  type ContextIntakeResult,
  contextIntakeRouter,
  evaluateContextInput,
  isContextSourceEnabled,
} from "@sotto/engine";
import { Button, ChatComposer, type ChatMessage, ChatThread, space } from "@sotto/ui";
import { useMemo, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { makeProxyFactory } from "../../../lib/llmProxy";
import { useI18n } from "../../../lib/locale";
import { useCloud } from "../../../lib/useCloud";
import {
  addUserMessage,
  applyIntake,
  learnedFacts,
  type ReplyCopy,
  undoEntry,
  useContextChat,
} from "../contextChat";

export type Evaluate = (input: ContextIntakeInput) => Promise<ContextIntakeResult>;

/** The engine evaluator on the company bundle's own intake router (never the live call's). */
function useBundleEvaluate(bundle: CallBundle | null): Evaluate {
  return useMemo(() => {
    const fetchFn =
      Platform.OS === "web" ? undefined : (require("expo/fetch") as { fetch: typeof fetch }).fetch;
    let router: ReturnType<typeof contextIntakeRouter> = null;
    try {
      router = bundle
        ? contextIntakeRouter(bundle, fetchFn, undefined, makeProxyFactory({ fetchFn }))
        : null;
    } catch {
      router = null; // no usable route: the heuristic answers
    }
    const prompt = bundle?.prompts.context_intake ?? null;
    return (input) => evaluateContextInput(input, { router, prompt });
  }, [bundle]);
}

export function ContextChat({ evaluate }: { evaluate?: Evaluate } = {}) {
  const { t, locale } = useI18n();
  const cloud = useCloud();
  const bundle = cloud.status === "signed_in" ? cloud.bundle : null;
  const fromBundle = useBundleEvaluate(bundle);
  const run = evaluate ?? fromBundle;
  const chat = useContextChat();
  const [draft, setDraft] = useState("");

  const copy: ReplyCopy = {
    added: (facts) =>
      [t("context.chat.added"), ...facts.slice(0, 5).map((f) => `• ${f}`)].join("\n"),
    noteSaved: (note) => t("context.chat.noteSaved", { note }),
    notAdded: (followUp) =>
      `${t("context.chat.notAdded")} ${followUp?.trim() || t("context.chat.followUp")}`,
    off: t("context.chat.off"),
  };

  const send = (text: string) => {
    const message = text.trim();
    if (!message || chat.busy) return;
    setDraft("");
    const known = learnedFacts();
    addUserMessage(message);
    void run({
      message,
      known,
      companyName: bundle?.company.name,
      language: locale === "ar" ? "ar" : "en",
    })
      .catch(
        (): ContextIntakeResult => ({
          kind: "noise",
          facts: [],
          note: null,
          reply: "",
          follow_up: null,
          source: "heuristic",
        }),
      )
      .then((result) =>
        applyIntake(result, copy, {
          agentNoteEnabled: isContextSourceEnabled("agent_note", bundle?.engine_config),
        }),
      );
  };

  const messages: ChatMessage[] = [
    { id: "greeting", role: "assistant", text: t("context.chat.greeting") },
    ...chat.entries.map((e) => ({
      id: e.id,
      role: e.role,
      text: e.text,
      ...(e.facts && !e.undone
        ? {
            actions: (
              <Button
                variant="ghost"
                label={t("context.chat.undo")}
                onPress={() => undoEntry(e.id, t("context.chat.undone"))}
                testID={`context-chat-undo-${e.id}`}
              />
            ),
          }
        : {}),
    })),
  ];

  return (
    <View testID="context-chat" style={styles.root}>
      <ChatThread
        messages={messages}
        thinking={chat.busy}
        thinkingLabel={t("context.chat.thinking")}
        testID="context-chat-thread"
      />
      <View style={styles.composer}>
        <ChatComposer
          value={draft}
          onChangeText={setDraft}
          onSend={send}
          placeholder={t("context.chat.placeholder")}
          sendLabel={t("context.chat.send")}
          disabled={chat.busy}
          testID="context-chat-composer"
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 320 },
  composer: { padding: space.md, paddingTop: 0 },
});
