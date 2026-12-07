/** UX2-01: the mini window is off by default and opt-in from Settings (above Advanced); the
 * call header's Mini window button, the tray item and ⌃⌥M follow the switch. */
import type { DemoServerMessage } from "@sotto/shared";
import { UIProvider } from "@sotto/ui";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { CallView } from "../app/call";
import SettingsScreen from "../app/settings";
import { DesktopBridge } from "../features/call/DesktopBridge";
import { initialSessionState, type SessionState, sessionReducer } from "../features/call/session";
import type { CallSession } from "../features/call/useCallSession";
import { LocaleProvider } from "../lib/locale";
import { RoleProvider } from "../lib/role";

type Mod = typeof import("../lib/prefs");

jest.mock("../lib/responsive", () => ({ useIsWide: () => false }));
jest.mock("../features/call/devGate", () => ({ demoEnabled: () => true }));
jest.mock("../features/call/mic", () => ({
  ...jest.requireActual("../features/call/mic"),
  computerAudioAvailable: () => true,
}));
jest.mock("../lib/useCloud", () => ({ useCloud: () => ({ status: "off" }) }));
jest.mock("../lib/cloud", () => ({
  ...jest.requireActual("../lib/cloud"),
  APP_VERSION: "0.0.0-test",
  cloudApi: jest.fn(() => new Promise(() => {})),
  cloudOrigin: () => "https://sales.example.com",
  refreshFeatures: jest.fn(),
}));
jest.mock("expo-router", () => ({
  ...jest.requireActual("expo-router"),
  usePathname: () => "/settings",
  useRouter: () => ({ push: jest.fn(), navigate: jest.fn(), replace: jest.fn() }),
  useLocalSearchParams: () => ({}),
}));

const KEY = "sotto.prefs";
let items: Map<string, string>;
const load = (): Mod => {
  let mod: Mod | undefined;
  jest.isolateModules(() => {
    mod = require("../lib/prefs");
  });
  return mod as Mod;
};

beforeEach(() => {
  items = new Map();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => items.set(k, v),
    removeItem: (k: string) => items.delete(k),
  };
});
afterEach(() => {
  delete (globalThis as { localStorage?: unknown }).localStorage;
  (globalThis as { sottoDesktop?: unknown }).sottoDesktop = undefined;
});

describe("mini window pref (UX2-01)", () => {
  it("is off by default on a new device", () => {
    expect(load().prefs().miniWindow).toBe(false);
  });

  it("the migration turns the old default off once, then keeps the person's choice", () => {
    items.set(KEY, JSON.stringify({ theme: "dark", miniWindow: true }));
    const first = load();
    expect(first.prefs()).toMatchObject({ theme: "dark", miniWindow: false });
    // Stored, so the next start does not run it again.
    expect(JSON.parse(items.get(KEY) ?? "{}")).toMatchObject({
      miniWindow: false,
      miniWindowOptInV2: true,
    });
    first.setPrefs({ miniWindow: true });
    expect(load().prefs().miniWindow).toBe(true);
    expect(load().prefs().miniWindow).toBe(true);
  });

  it("a new device that turns it on keeps it on after a restart", () => {
    load().setPrefs({ miniWindow: true });
    expect(load().prefs().miniWindow).toBe(true);
  });
});

describe("Settings › During a call (UX2-01)", () => {
  const wrap = () =>
    render(
      <LocaleProvider initial="en">
        <RoleProvider initial="agent">
          <UIProvider direction="ltr">
            <SettingsScreen />
          </UIProvider>
        </RoleProvider>
      </LocaleProvider>,
    );

  it("shows the mini window switch above Advanced, without opening Advanced", async () => {
    await wrap();
    const group = screen.getByTestId("settings-during-call");
    expect(screen.getByText("During a call")).toBeOnTheScreen();
    expect(
      screen.getByText(/^Show a small always-on-top window with the newest card during calls\./),
    ).toBeOnTheScreen();
    const mini = screen.getByTestId("settings-mini");
    expect(mini).toBeOnTheScreen();
    // Order on the page: the group comes before the Advanced disclosure.
    const ids: string[] = [];
    const walk = (n: unknown) => {
      const node = n as { props?: { testID?: string }; children?: unknown[] } | string;
      if (!node || typeof node === "string") return;
      if (node.props?.testID) ids.push(node.props.testID);
      for (const c of node.children ?? []) walk(c);
    };
    walk(screen.toJSON());
    expect(ids.indexOf("settings-during-call")).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf("settings-during-call")).toBeLessThan(ids.indexOf("settings-advanced"));
    expect(group).toBeOnTheScreen();
  });
});

const CALL = "0b8f3c1e-7a2d-4e6f-8c9b-1d2e3f4a5b6c";
const hello: DemoServerMessage = {
  type: "hello",
  v: 1,
  company_name: "Acme",
  mode: "live",
  scenarios: [],
};

function liveSession(): CallSession {
  const state = [
    hello,
    { type: "call_started", call_id: CALL } as DemoServerMessage,
  ].reduce<SessionState>(
    (s, msg, i) => sessionReducer(s, { type: "server", msg, now: 1000 + i * 100 }),
    initialSessionState,
  );
  return {
    state: { ...state, connection: "open" },
    start: jest.fn(() => true),
    say: jest.fn(() => true),
    end: jest.fn(() => true),
    retry: jest.fn(),
    dismissNotice: jest.fn(),
    mic: "off",
    source: "computer",
    toggleMic: jest.fn(),
    startListening: jest.fn(),
    dismissEnded: jest.fn(),
  };
}

describe("call header and desktop (UX2-01)", () => {
  const showMini = jest.fn();
  const setMiniEnabled = jest.fn();
  beforeEach(() => {
    showMini.mockClear();
    setMiniEnabled.mockClear();
    (globalThis as { sottoDesktop?: unknown }).sottoDesktop = {
      callState: async () => ({ app: null }),
      onCallState: () => () => {},
      sendMini: jest.fn(),
      showMini,
      setMiniEnabled,
    };
  });

  it("hides the header Mini window button when the pref is off", async () => {
    const { setPrefs } = require("../lib/prefs") as Mod;
    setPrefs({ miniWindow: false });
    await render(<CallView session={liveSession()} mock={false} />);
    expect(screen.queryByTestId("mini-window-open")).toBeNull();
  });

  it("shows the header Mini window button when the pref is on", async () => {
    const { setPrefs } = require("../lib/prefs") as Mod;
    setPrefs({ miniWindow: true });
    await render(<CallView session={liveSession()} mock={false} />);
    await fireEvent.press(screen.getByTestId("mini-window-open"));
    expect(showMini).toHaveBeenCalledWith(true);
  });

  it("tells the desktop app the pref and opens nothing on call start when off", async () => {
    const { setPrefs } = require("../lib/prefs") as Mod;
    setPrefs({ miniWindow: false });
    await render(<DesktopBridge session={liveSession()} activate={() => {}} />);
    expect(setMiniEnabled).toHaveBeenLastCalledWith(false);
    expect(showMini).not.toHaveBeenCalled();
    await act(async () => setPrefs({ miniWindow: true }));
    expect(setMiniEnabled).toHaveBeenLastCalledWith(true);
    expect(showMini).toHaveBeenCalledWith(true);
  });
});
