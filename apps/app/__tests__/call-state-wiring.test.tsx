import { UIProvider } from "@sotto/ui";
import { fireEvent, render } from "@testing-library/react-native";
import type { ReactElement } from "react";

let mockLocale: "en" | "ar" = "en";
let mockScheme: "light" | "dark" = "light";

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
}));

jest.mock("../lib/locale", () => {
  const i18n = jest.requireActual("../lib/i18n");
  return {
    useI18n: () => ({
      locale: mockLocale,
      direction: mockLocale === "ar" ? "rtl" : "ltr",
      t: (key: string, vars?: Record<string, string | number>) => i18n.t(key, mockLocale, vars),
      setLocale: jest.fn(),
    }),
  };
});

import { CrmRail } from "../features/call/components/CrmRail";
import { ListenStart } from "../features/call/components/ListenStart";
import { initialSessionState, sessionReducer } from "../features/call/session";
import { agentNote, priorCallsEnabled, resetAttached } from "../features/crm/attached";

function renderEl(el: ReactElement) {
  return render(
    <UIProvider scheme={mockScheme} direction={mockLocale === "ar" ? "rtl" : "ltr"}>
      {el}
    </UIProvider>,
  );
}

describe("Context prep UI & live CallStatePanel wiring", () => {
  beforeEach(() => {
    mockLocale = "en";
    mockScheme = "light";
    resetAttached();
  });

  it("start screen: no Quick call context field (the Context chat replaces it, UX2-04); prior_calls opt-in still works without blocking Listen", async () => {
    const onStart = jest.fn();
    const ui = await renderEl(
      <ListenStart computer callApp={null} onStart={onStart} onCheck={jest.fn()} />,
    );

    expect(ui.queryByTestId("quick-context-input")).toBeNull();
    expect(agentNote()).toBe("");

    await fireEvent.press(ui.getByTestId("start-who-toggle"));
    await fireEvent(ui.getByTestId("prior-calls-toggle"), "valueChange", true);
    expect(priorCallsEnabled()).toBe(true);

    await fireEvent.press(ui.getByRole("button", { name: "Start call" }));
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it("stores live callState on sessionReducer and renders CallStatePanel inside live CrmRail without adding extra TextInputs", async () => {
    const summary =
      "Stage: Objection | Goal: Book 15m pilot review\nObjection: Security questionnaire timeline\nPromise: Send SOC2 Type II packet today";
    const s0 = initialSessionState;
    const s1 = sessionReducer(s0, {
      type: "call_state",
      callState: summary,
    });

    expect(s1.callState).toBe(summary);

    const ui = await renderEl(<CrmRail stage="live" callId="call-1" callState={s1.callState} />);

    expect(ui.getByTestId("call-state-panel")).toBeTruthy();
    await fireEvent.press(ui.getByTestId("call-state-toggle"));

    expect(ui.getByText(/Security questionnaire timeline/)).toBeTruthy();
    expect(ui.getByText(/Send SOC2 Type II packet today/)).toBeTruthy();

    // Preserves invariant from call.test.tsx: live CrmRail adds zero open TextInputs (quick context stays pre-call only).
    const inputs = (ui.root?.queryAll((n) => n.type === "TextInput") ?? []) as {
      props: { testID?: string };
    }[];
    expect(inputs).toEqual([]);
  });

  it("renders the pre-call start screen cleanly in Arabic dark mode", async () => {
    mockLocale = "ar";
    mockScheme = "dark";
    const ui = await renderEl(
      <ListenStart computer callApp={null} onStart={jest.fn()} onCheck={jest.fn()} />,
    );
    expect(ui.queryByTestId("quick-context-input")).toBeNull();
    expect(ui.getByText("مع من هذه المكالمة؟")).toBeTruthy();
    expect(ui.queryByTestId("prior-calls-toggle")).toBeNull();
    await fireEvent.press(ui.getByTestId("start-who-toggle"));
    expect(ui.getByTestId("prior-calls-toggle")).toBeTruthy();
  });
});
