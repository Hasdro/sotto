/**
 * D-155 (ux-audit Part B): the bounded post-call shell. Header and footer are pinned outside the
 * body scroller at 1280×800 and 1024×720; the ended phase renders outside the page ScrollView;
 * Done / Done for now / Close / Escape never send (R12) and return to idle without listening;
 * steps hide from the call's data; the feedback step is compact; English and Arabic.
 */
import type { DemoServerMessage } from "@sotto/shared";
import { UIProvider } from "@sotto/ui";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import type { ReactNode } from "react";
import * as RN from "react-native";
import { StyleSheet } from "react-native";
import type { CardView } from "../features/cards/reducer";

let mockDims = { width: 1280, height: 800 };
jest.mock("react-native", () => {
  const rn = jest.requireActual("react-native");
  rn.useWindowDimensions = () => ({ ...mockDims, scale: 1, fontScale: 1 });
  return rn;
});

const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  router: { push: (...args: unknown[]) => mockPush(...args) },
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({}),
}));

let mockFeatures: Record<string, { state: string }> = {};
jest.mock("../lib/useCloud", () => ({
  useCloud: () => ({
    status: "signed_in",
    me: {
      user: { id: "u1", email: "a@acme.test", name: "Agnes", role: "agent" },
      company: null,
      features: mockFeatures,
    },
    bundle: null,
  }),
}));

let mockZohoStatus: Record<string, unknown> = { connected: true };
const mockApi = jest.fn();
jest.mock("../lib/cloud", () => {
  const actual = jest.requireActual("../lib/cloud");
  return {
    ...actual,
    cloudActive: () => true,
    cloudApi: (...args: unknown[]) => mockApi(...args),
  };
});

import { CallView } from "../app/call";
import { EndedView } from "../features/call/components/EndedView";
import { initialSessionState, type SessionState, sessionReducer } from "../features/call/session";
import type { CallSession } from "../features/call/useCallSession";
import type { Brief } from "../features/crm/api";
import { attachBrief, bindCall, resetCall } from "../features/crm/attached";
import { FeedbackStep, PostCallWizard } from "../features/postcall";
import { formatDuration } from "../features/postcall/PostCallWizard";
import { POSTCALL_KEYS } from "../features/postcall/strings";
import type { Locale } from "../lib/i18n";
import { LocaleProvider } from "../lib/locale";

function wrap(ui: ReactNode, locale: Locale = "en") {
  return (
    <LocaleProvider initial={locale}>
      <UIProvider direction={locale === "ar" ? "rtl" : "ltr"}>{ui}</UIProvider>
    </LocaleProvider>
  );
}

const ALL_ON = {
  postcall_wizard: { state: "available" },
  call_review: { state: "available" },
  whatsapp: { state: "available" },
  email_send: { state: "available" },
  zoho: { state: "available" },
  voice_coach: { state: "off_by_org" },
};

const aiCard: CardView = {
  id: "card-ai-1",
  callId: "c1",
  type: "answer",
  source: "ai",
  label: null,
  text: "Mention flexible billing terms, and that the first month can be paid after the pilot.",
  done: true,
  turnKey: "t1",
  firstSeenAt: 0,
  shownAfterMs: 320,
  timing: null,
  chunks: {},
  doneSeq: 1,
};
const playbookCard: CardView = { ...aiCard, id: "card-pb-1", source: "playbook" };

const BRIEF: Brief = {
  person: {
    module: "Contacts",
    id: "4150868000000224005",
    name: "Jane Doe",
    title: "CFO",
    email: "jane@acme.test",
    phone: "+1 555 0100",
  },
  account: null,
  deals: [],
  notes: [],
} as unknown as Brief;

/** Paths that may only follow an explicit Send / Save click (R12). */
const SEND = /\/api\/v1\/(email\/send$|whatsapp\/send$|zoho\/actions\/|memory\/feedback|ratings)/;
const sends = () =>
  mockApi.mock.calls.filter(([path]) => typeof path === "string" && SEND.test(path));

function route(path: string): unknown {
  if (path.startsWith("/api/v1/zoho/status")) return mockZohoStatus;
  if (path === "/api/v1/email/attachments") return { attachments: [] };
  if (path === "/api/v1/email/senders")
    return { senders: [{ id: "org", from_name: "Acme", from_address: "sales@acme.test" }] };
  if (path === "/api/v1/email/formats")
    return {
      formats: [
        {
          id: "f1",
          name: "Follow-up",
          kind: "follow_up",
          subject: "Thanks",
          opening: "",
          body: "Hello",
          signature: "",
        },
      ],
    };
  if (path === "/api/v1/whatsapp/templates")
    return {
      freeform: false,
      templates: [
        {
          name: "thanks",
          language: "en",
          category: "UTILITY",
          status: "APPROVED",
          body: "Hi {{name}}, thanks for the call.",
          params: [{ name: "name" }],
        },
      ],
    };
  return {};
}

const flat = (id: string) =>
  (StyleSheet.flatten(screen.getByTestId(id).props.style) ?? {}) as Record<string, unknown>;

beforeEach(() => {
  jest.clearAllMocks();
  mockDims = { width: 1280, height: 800 };
  mockFeatures = { ...ALL_ON };
  mockZohoStatus = { connected: true };
  mockApi.mockReset().mockImplementation(async (path: string) => route(path));
  resetCall();
});

describe("bounded PostCallShell (B.2)", () => {
  it.each([
    [1280, 800],
    [1024, 720],
  ])("at %i×%i the footer and header are pinned outside the body scroller", async (w, h) => {
    mockDims = { width: w, height: h };
    await render(
      wrap(
        <PostCallWizard
          callId="c1"
          durationS={252}
          cards={[aiCard]}
          whatsappSuggested={false}
          emailSuggested={false}
          zohoSuggested={false}
        />,
      ),
    );
    const footer = screen.getByTestId("wizard-footer");
    const header = screen.getByTestId("wizard-header");
    const body = screen.getByTestId("wizard-body");
    for (const id of ["wizard-next", "wizard-skip-all", "wizard-skip"]) {
      expect(within(footer).getByTestId(id)).toBeOnTheScreen();
      expect(body).not.toContainElement(screen.getByTestId(id));
    }
    for (const id of ["wizard-close", "wizard-finish-later", "wizard-step-counter"]) {
      expect(within(header).getByTestId(id)).toBeOnTheScreen();
      expect(body).not.toContainElement(screen.getByTestId(id));
    }
    expect(within(body).getByTestId("wizard-step-1")).toBeOnTheScreen();
    // Header and footer never shrink; the body takes the rest and scrolls only inside itself.
    expect(flat("wizard-header").flexShrink).toBe(0);
    expect(flat("wizard-footer").flexShrink).toBe(0);
    expect(flat("wizard-body")).toMatchObject({ flex: 1, minHeight: 0 });
    expect(flat("postcall-wizard")).toMatchObject({ flex: 1, minHeight: 0, maxWidth: 960 });
    expect(body.type).toBe("RCTScrollView");
    // The old "Call ended" panel is merged into one header line.
    expect(screen.getByTestId("wizard-ended-line")).toHaveTextContent("Call ended · 4:12");
    expect(screen.getByTestId("wizard-progress-dots")).toHaveProp(
      "accessibilityLabel",
      "Step 1 of 2, Call review",
    );
  });

  it("the ended call renders outside the page ScrollView in the call screen", async () => {
    const real: DemoServerMessage = {
      type: "hello",
      v: 1,
      company_name: "AGN IT Services",
      mode: "live",
      scenarios: [],
    };
    const CALL = "0b8f3c1e-7a2d-4e6f-8c9b-1d2e3f4a5b6c";
    const ended = [
      real,
      { type: "call_started", call_id: CALL },
      { type: "call_ended", call_id: CALL },
    ]
      .map((msg, i) => ({ msg: msg as DemoServerMessage, now: i === 2 ? 96_000 : 1_000 }))
      .reduce<SessionState>(
        (s, a) => sessionReducer(s, { type: "server", ...a }),
        initialSessionState,
      );
    const session: CallSession = {
      state: ended,
      start: jest.fn(() => true),
      say: jest.fn(() => true),
      end: jest.fn(() => true),
      retry: jest.fn(),
      dismissNotice: jest.fn(),
      dismissEnded: jest.fn(),
      mic: "off",
      source: "computer",
      toggleMic: jest.fn(),
      startListening: jest.fn(),
    };
    await render(wrap(<CallView session={session} mock={false} />));
    const wizard = screen.getByTestId("postcall-wizard");
    expect(screen.getByTestId("call-ended-bounded")).toContainElement(wizard);
    let node = wizard.parent;
    while (node) {
      expect(node.type).not.toBe("RCTScrollView");
      node = node.parent;
    }
    // One terminal action: no "Call ended" panel and no "Start another call" row.
    expect(screen.queryByTestId("call-ended")).toBeNull();
    expect(screen.queryByTestId("call-again")).toBeNull();
    await fireEvent.press(screen.getByTestId("wizard-skip-all"));
    expect(session.dismissEnded).toHaveBeenCalledTimes(1);
    expect(session.startListening).not.toHaveBeenCalled();
    expect(session.start).not.toHaveBeenCalled();
  });

  it("formats the call length", () => {
    expect(formatDuration(252)).toBe("4:12");
    expect(formatDuration(5)).toBe("0:05");
    expect(formatDuration(3725)).toBe("1:02:05");
  });
});

describe("R12: ending the wizard never sends and never listens", () => {
  async function openAtStep(step: number) {
    bindCall("c1");
    attachBrief(BRIEF);
    const onFinish = jest.fn();
    const saveLog = jest.fn();
    await render(
      wrap(
        <PostCallWizard
          callId="c1"
          durationS={120}
          cards={[aiCard]}
          saveLog={saveLog}
          onFinish={onFinish}
        />,
      ),
    );
    await act(async () => {});
    for (let i = 1; i < step; i++) await fireEvent.press(screen.getByTestId("wizard-next"));
    await act(async () => {});
    return { onFinish, saveLog };
  }
  const expectNoSend = (saveLog: jest.Mock) => {
    expect(sends()).toEqual([]);
    expect(saveLog).not.toHaveBeenCalled();
    expect(mockApi).toHaveBeenCalledWith("/api/v1/postcall/wizard/c1", { method: "DELETE" });
  };

  it("Done for now on the WhatsApp step", async () => {
    const { onFinish, saveLog } = await openAtStep(2);
    expect(screen.getByTestId("wizard-step-2")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("wizard-skip-all"));
    expect(onFinish).toHaveBeenCalledTimes(1);
    expectNoSend(saveLog);
  });

  it("Close on the Email step, with an edited draft", async () => {
    const { onFinish, saveLog } = await openAtStep(3);
    await waitFor(() => expect(screen.getByTestId("email-subject")).toBeOnTheScreen());
    await fireEvent.changeText(screen.getByTestId("email-subject"), "Next steps");
    await fireEvent.press(screen.getByTestId("wizard-close"));
    expect(onFinish).toHaveBeenCalledTimes(1);
    expectNoSend(saveLog);
  });

  it("Next through every step and Done (with a rated card) sends nothing", async () => {
    const { onFinish, saveLog } = await openAtStep(5);
    expect(screen.getByTestId("wizard-feedback-step")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("fb-up-card-ai-1"));
    await fireEvent.press(screen.getByTestId("wizard-done"));
    expect(onFinish).toHaveBeenCalledTimes(1);
    expectNoSend(saveLog);
  });

  it("Escape (web) closes with the same rule", async () => {
    jest.replaceProperty(RN.Platform, "OS", "web");
    const listeners: Record<string, (e: unknown) => void> = {};
    const g = globalThis as { document?: unknown };
    const had = g.document;
    g.document = {
      addEventListener: (t: string, f: (e: unknown) => void) => {
        listeners[t] = f;
      },
      removeEventListener: () => {},
      querySelector: () => null,
      documentElement: {},
    };
    try {
      const { onFinish, saveLog } = await openAtStep(4);
      await act(async () =>
        listeners.keydown?.({ key: "Escape", defaultPrevented: false, target: null }),
      );
      expect(onFinish).toHaveBeenCalledTimes(1);
      expectNoSend(saveLog);
    } finally {
      g.document = had;
    }
  });

  it("compact cards: To and phone as chips, rare fields behind a disclosure", async () => {
    await openAtStep(2);
    await waitFor(() => expect(screen.getByTestId("whatsapp-phone-chip")).toBeOnTheScreen());
    expect(screen.getByTestId("whatsapp-phone-chip")).toHaveTextContent(/\+1 555 0100/);
    expect(screen.queryByTestId("whatsapp-phone")).toBeNull();
    expect(screen.getByTestId("whatsapp-filled")).toHaveTextContent(
      "Hi Jane, thanks for the call.",
    );
    expect(screen.queryByTestId("whatsapp-name")).toBeNull(); // under "Edit fields"
    await fireEvent.press(screen.getByTestId("whatsapp-phone-change"));
    expect(screen.getByTestId("whatsapp-phone")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("wizard-next"));
    await waitFor(() => expect(screen.getByTestId("email-to-chip")).toBeOnTheScreen());
    expect(screen.getByTestId("email-to-chip")).toHaveTextContent(/jane@acme\.test/);
    expect(screen.getByTestId("email-subject")).toBeOnTheScreen();
    expect(screen.queryByTestId("email-cc")).toBeNull();
    await fireEvent.press(screen.getByTestId("email-more-toggle"));
    expect(screen.getByTestId("email-cc")).toBeOnTheScreen();
    expect(sends()).toEqual([]);
  });

  it("EndedView: Done returns to idle through onDismiss, never onAgain", async () => {
    mockZohoStatus = { connected: false };
    const onAgain = jest.fn();
    const onDismiss = jest.fn();
    await render(
      wrap(
        <EndedView
          cardCount={1}
          practice={false}
          mock={false}
          callId="c-ended"
          durationS={95}
          cards={[]}
          onAgain={onAgain}
          onDismiss={onDismiss}
        />,
      ),
    );
    await act(async () => {});
    await fireEvent.press(screen.getByTestId("wizard-done"));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onAgain).not.toHaveBeenCalled();
  });
});

describe("data-driven steps (B.4)", () => {
  const steps = () => {
    const counter = screen.queryByTestId("wizard-step-counter");
    return counter ? Number(/of (\d+)/.exec(String(counter.props.children))?.[1]) : 0;
  };
  async function ended(cards: CardView[] = []) {
    await render(
      wrap(
        <EndedView
          cardCount={cards.length}
          practice={false}
          mock={false}
          callId="c-data"
          durationS={95}
          cards={cards}
          onAgain={jest.fn()}
          onDismiss={jest.fn()}
        />,
      ),
    );
    await act(async () => {});
  }

  it("nothing linked, Zoho not connected, no rateable card: only the review", async () => {
    mockZohoStatus = { connected: false };
    await ended([playbookCard]);
    expect(steps()).toBe(1);
    expect(screen.getByTestId("wizard-done")).toBeOnTheScreen();
    expect(screen.queryByTestId("wizard-progress-dots")).toBeNull();
  });

  it("a phone but no email: WhatsApp shows, Email does not", async () => {
    mockZohoStatus = { connected: false };
    bindCall("c-data");
    attachBrief({ ...BRIEF, person: { ...BRIEF.person, email: "" } } as Brief);
    await ended([aiCard]);
    expect(steps()).toBe(3); // review, WhatsApp, feedback
    await fireEvent.press(screen.getByTestId("wizard-next"));
    expect(screen.getByTestId("wizard-heading")).toHaveTextContent("WhatsApp follow-up");
    await fireEvent.press(screen.getByTestId("wizard-next"));
    expect(screen.getByTestId("wizard-heading")).toHaveTextContent("Card feedback");
  });

  it("Zoho shows only when connected and not needing a reconnect", async () => {
    await ended();
    expect(steps()).toBe(2); // review, Zoho
    await screen.unmount();
    mockZohoStatus = { connected: true, needs_reconnect: true };
    await ended();
    expect(steps()).toBe(1);
  });

  it("no step at all: the ended line and Done", async () => {
    mockFeatures = { ...ALL_ON, call_review: { state: "off_by_org" } };
    mockZohoStatus = { connected: false };
    const onDismiss = jest.fn();
    await render(
      wrap(
        <EndedView
          cardCount={0}
          practice={false}
          mock={false}
          callId="c-none"
          durationS={40}
          cards={[]}
          onAgain={jest.fn()}
          onDismiss={onDismiss}
        />,
      ),
    );
    await act(async () => {});
    expect(screen.getByTestId("wizard-ended-line")).toHaveTextContent("Call ended · 0:40");
    expect(screen.getByTestId("wizard-nothing-left")).toBeOnTheScreen();
    expect(screen.queryByTestId("wizard-step-counter")).toBeNull();
    await fireEvent.press(screen.getByTestId("wizard-done"));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});

describe("compact FeedbackStep (B.4)", () => {
  it("one row per card; reasons and note only after a rating", async () => {
    await render(wrap(<FeedbackStep callId="c1" cards={[aiCard, playbookCard]} />));
    const row = screen.getByTestId("feedback-card-card-ai-1");
    expect(within(row).getByText(aiCard.text)).toHaveProp("numberOfLines", 2);
    expect(screen.queryByTestId("feedback-card-card-pb-1")).toBeNull();
    expect(screen.queryByTestId("fb-note-card-ai-1")).toBeNull();
    expect(screen.queryByTestId("fb-reason-too_long-card-ai-1")).toBeNull();

    await fireEvent.press(screen.getByTestId("fb-down-card-ai-1"));
    expect(screen.getByTestId("fb-reason-too_long-card-ai-1")).toBeOnTheScreen();
    expect(screen.getByTestId("fb-note-card-ai-1")).toBeOnTheScreen();

    await fireEvent.press(screen.getByTestId("fb-up-card-ai-1"));
    expect(screen.queryByTestId("fb-reason-too_long-card-ai-1")).toBeNull();
    expect(screen.getByTestId("fb-reason-good_phrasing-card-ai-1")).toBeOnTheScreen();

    await fireEvent.press(screen.getByTestId("fb-up-card-ai-1")); // un-rate
    expect(screen.queryByTestId("fb-note-card-ai-1")).toBeNull();
  });

  it("the whole-call note is one line until focused", async () => {
    await render(wrap(<FeedbackStep callId="c1" cards={[aiCard]} />));
    expect(screen.getByTestId("feedback-call-note")).toHaveProp("multiline", false);
    await fireEvent(screen.getByTestId("feedback-call-note"), "focus");
    expect(screen.getByTestId("feedback-call-note")).toHaveProp("multiline", true);
  });
});

describe("accessibility and Arabic", () => {
  it("moves focus to the step heading after Next (web)", async () => {
    jest.replaceProperty(RN.Platform, "OS", "web");
    const focus = jest.fn();
    const spy = jest
      .spyOn(jest.requireActual("react-native").Text.prototype ?? {}, "focus" as never)
      .mockImplementation(focus as never);
    try {
      await render(
        wrap(
          <PostCallWizard
            callId="c1"
            durationS={120}
            cards={[aiCard]}
            whatsappSuggested={false}
            emailSuggested={false}
            zohoSuggested={false}
          />,
        ),
      );
      expect(focus).not.toHaveBeenCalled(); // not on first open
      await fireEvent.press(screen.getByTestId("wizard-next"));
      expect(focus).toHaveBeenCalled();
      expect(screen.getByTestId("wizard-heading")).toHaveTextContent("Card feedback");
      expect(screen.getByTestId("wizard-heading")).toHaveProp("accessibilityRole", "header");
    } finally {
      spy.mockRestore();
    }
  });

  it("renders header and footer in Arabic with direction-safe styles", async () => {
    await render(
      wrap(
        <PostCallWizard
          callId="c1"
          durationS={120}
          cards={[aiCard]}
          whatsappSuggested={false}
          emailSuggested={false}
          zohoSuggested={false}
        />,
        "ar",
      ),
    );
    await fireEvent.press(screen.getByTestId("wizard-next"));
    expect(screen.getByTestId("wizard-ended-line")).toHaveTextContent("انتهت المكالمة · 2:00");
    expect(screen.getByTestId("wizard-skip-all")).toHaveTextContent("انتهيت الآن");
    expect(screen.getByTestId("wizard-done")).toHaveTextContent("تم");
    expect(screen.getByLabelText("إغلاق")).toBeOnTheScreen();
    // Back sits in the footer's start group (the right edge in RTL): no left/right anywhere.
    const footer = screen.getByTestId("wizard-footer");
    expect(within(footer).getByTestId("wizard-back")).toBeOnTheScreen();
    for (const id of ["postcall-wizard", "wizard-header", "wizard-footer"]) {
      const s = flat(id);
      for (const k of ["left", "right", "marginLeft", "marginRight", "paddingLeft", "paddingRight"])
        expect(s[k]).toBeUndefined();
    }
  });

  it("every post-call string exists in English and Arabic", () => {
    expect([...POSTCALL_KEYS.ar].sort()).toEqual([...POSTCALL_KEYS.en].sort());
  });
});
