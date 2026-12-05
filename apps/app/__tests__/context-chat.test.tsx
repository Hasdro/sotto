/** UX2-04: the Context panel is a chat. It asks for the call context first, adds useful facts
 * to the live call context (the `agent_note` source), and asks a follow-up for low-value input. */
import type { ContextIntakeResult } from "@sotto/engine";
import { UIProvider } from "@sotto/ui";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { ContextChat } from "../features/call/components/ContextChat";
import { bindContextChat, contextChatLog, resetContextChat } from "../features/call/contextChat";
import { agentNote, agentNoteSource, resetCall } from "../features/crm/attached";
import { callNotes, setCallNotes } from "../lib/callNotes";
import { LocaleProvider } from "../lib/locale";

jest.mock("../lib/useCloud", () => ({ useCloud: () => ({ status: "off" }) }));

const wrap = (el: React.ReactElement, locale: "en" | "ar" = "en") =>
  render(
    <LocaleProvider initial={locale}>
      <UIProvider direction={locale === "ar" ? "rtl" : "ltr"}>{el}</UIProvider>
    </LocaleProvider>,
  );

const model = (r: Partial<ContextIntakeResult>) => async (): Promise<ContextIntakeResult> => ({
  kind: "noise",
  facts: [],
  note: null,
  reply: "",
  follow_up: null,
  source: "model",
  ...r,
});

async function say(text: string) {
  await fireEvent.changeText(screen.getByTestId("context-chat-composer-input"), text);
  await act(async () => {
    fireEvent.press(screen.getByTestId("context-chat-composer-send"));
  });
}

beforeEach(() => {
  resetCall();
  resetContextChat();
  setCallNotes("");
});

describe("Context chat (UX2-04)", () => {
  it("first message asks for the call context", async () => {
    const evaluate = jest.fn(model({}));
    await wrap(<ContextChat evaluate={evaluate} />);
    expect(screen.getByTestId("context-chat")).toBeOnTheScreen();
    expect(
      screen.getByText(
        "What should I know about this call? Who you're talking to, what they want, budget, deadline, anything you promised before.",
      ),
    ).toBeOnTheScreen();
    // Shown at once, without a model call.
    expect(evaluate).not.toHaveBeenCalled();
  });

  it("asks in Arabic too", async () => {
    await wrap(<ContextChat evaluate={model({})} />, "ar");
    expect(screen.getByText(/ما الذي يجب أن أعرفه عن هذه المكالمة/)).toBeOnTheScreen();
  });

  it("useful input updates the live call context", async () => {
    const evaluate = jest
      .fn(model({ kind: "context", facts: ["Competitor is Acme CRM"] }))
      .mockImplementationOnce(
        model({
          kind: "context",
          facts: ["CFO is Sara", "budget cap 10%", "wants it live before Q1"],
        }),
      );
    await wrap(<ContextChat evaluate={evaluate} />);
    await say("CFO is Sara, budget cap 10%, wants it live before Q1");
    expect(evaluate).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "CFO is Sara, budget cap 10%, wants it live before Q1",
        language: "en",
      }),
    );
    expect(screen.getByText(/Got it\. I'll use:/)).toBeOnTheScreen();
    expect(screen.getByText(/• budget cap 10%/)).toBeOnTheScreen();
    expect(agentNote()).toBe("• CFO is Sara\n• budget cap 10%\n• wants it live before Q1");
    expect(agentNoteSource()?.content).toContain("budget cap 10%");

    // The next message knows what was already learned.
    await say("Their competitor is Acme CRM, they dislike its pricing");
    expect(evaluate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        known: ["CFO is Sara", "budget cap 10%", "wants it live before Q1"],
      }),
    );
    expect(agentNote()).toContain("• Competitor is Acme CRM");

    // Undo removes that confirmation's facts from the call context.
    const undo = screen.getAllByTestId(/^context-chat-undo-/);
    expect(undo).toHaveLength(2);
    await fireEvent.press(undo[0] as never);
    expect(agentNote()).toBe("• Competitor is Acme CRM");
    expect(screen.getAllByTestId(/^context-chat-undo-/)).toHaveLength(1);
  });

  it("low-value input is not added and gets a follow-up question", async () => {
    // No model available: the local heuristic decides ("ok" is a filler).
    await wrap(<ContextChat />);
    await say("ok");
    expect(screen.getByText("I didn't add that. Who is the decision maker?")).toBeOnTheScreen();
    expect(agentNote()).toBe("");
    expect(agentNoteSource()).toBeNull();
  });

  it("uses the model's follow-up question when it has one", async () => {
    await wrap(<ContextChat evaluate={model({ follow_up: "When do they need it live?" })} />);
    await say("thanks");
    expect(screen.getByText("I didn't add that. When do they need it live?")).toBeOnTheScreen();
  });

  it("saves an after-call note for the post-call wizard", async () => {
    await wrap(
      <ContextChat evaluate={model({ kind: "after_call_note", note: "new phone 050 123 4567" })} />,
    );
    await say("new phone 050 123 4567");
    expect(screen.getByText("Saved for after the call: new phone 050 123 4567")).toBeOnTheScreen();
    expect(callNotes()).toBe("new phone 050 123 4567");
    expect(agentNote()).toBe("");
  });

  it("resets for a new call and keeps a chat typed before the call", async () => {
    await wrap(<ContextChat evaluate={model({ kind: "context", facts: ["budget 50k"] })} />);
    await say("budget is fifty thousand dollars");
    bindContextChat("call-1"); // typed before the call: carried into it
    expect(contextChatLog()).toHaveLength(2);
    expect(agentNote()).toBe("• budget 50k");
    await act(async () => bindContextChat("call-2")); // the next call starts empty
    expect(contextChatLog()).toEqual([]);
    expect(screen.queryByText(/budget 50k/)).toBeNull();
  });
});
