/** ZC-map-agent (ZC A1, A3, A5): Settings is language/theme, Audio, the person's Zoho, Advanced
 * and About; no "Soon" placeholders; agents get no playbook guide (draft D-050 (backlog)).
 * UX2-12: no company knowledge (it is Admin › AI), a loading state instead of a blank first
 * paint, and an in-page index on wide windows. */
import { UIProvider } from "@sotto/ui";
import { fireEvent, render, screen, within } from "@testing-library/react-native";
import * as ReactNative from "react-native";
import AdminKnowledgeRoute from "../app/admin/knowledge";
import SettingsScreen from "../app/settings";
import { ADMIN_GROUPS } from "../features/admin/pages";
import { t } from "../lib/i18n";
import { LocaleProvider } from "../lib/locale";
import { RoleProvider, type ViewRole } from "../lib/role";

let mockCloud: unknown = { status: "off" };
jest.mock("../lib/useCloud", () => ({ useCloud: () => mockCloud }));
jest.mock("../lib/cloud", () => ({
  APP_VERSION: "0.0.0-test",
  CloudError: class extends Error {},
  cloudApi: jest.fn(() => new Promise(() => {})),
  cloudOrigin: () => "https://sales.example.com",
  refreshFeatures: jest.fn(),
}));
jest.mock("../features/crm/useZoho", () => ({
  useZoho: () => ({
    status: { connected: false, feature: { state: "needs_connection" } },
    connect: jest.fn(),
  }),
  onReturn: () => () => {},
}));
jest.mock("../features/call/mic", () => ({ computerAudioAvailable: () => true }));
jest.mock("../features/settings/Knowledge", () => ({
  Knowledge: () => {
    const { Text } = require("react-native");
    return <Text testID="settings-knowledge">Company Sales DNA</Text>;
  },
}));
const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  usePathname: () => "/settings",
  router: { push: (h: string) => mockPush(h) },
  useRouter: () => ({ push: (h: string) => mockPush(h) }),
}));

const signedIn = (role: ViewRole) => {
  mockCloud = {
    status: "signed_in",
    me: {
      user: { id: "u", role, name: "Sara" },
      company: null,
      features: {
        zoho: { state: "needs_connection", cause: "zoho" },
        ai_knowledge: { state: "available" },
      },
    },
    bundle: null,
  };
};

const wrap = (
  role: ViewRole,
  locale: "en" | "ar" = "en",
  ui: React.ReactNode = <SettingsScreen />,
) =>
  render(
    <LocaleProvider initial={locale}>
      <RoleProvider initial={role}>
        <UIProvider direction={locale === "ar" ? "rtl" : "ltr"}>{ui}</UIProvider>
      </RoleProvider>
    </LocaleProvider>,
  );

describe("personal Settings", () => {
  it("an agent sees Appearance, Audio, Zoho, Advanced and About, and no Soon badges", async () => {
    signedIn("agent");
    await wrap("agent");
    for (const id of ["settings-audio", "settings-zoho", "settings-advanced"])
      expect(screen.getByTestId(id)).toBeOnTheScreen();
    expect(screen.queryByText(/Coming next|Soon/i)).toBeNull();
    expect(screen.queryByTestId("settings-integrations")).toBeNull();
    expect(screen.queryByText("Playbook guide")).toBeNull();
    expect(screen.queryByTestId("settings-health")).toBeNull();
  });

  it("Audio re-runs the check on the call screen, and says Audio once (UI-013)", async () => {
    signedIn("agent");
    await wrap("agent");
    expect(within(screen.getByTestId("settings-audio")).getAllByText("Audio")).toHaveLength(1);
    await fireEvent.press(screen.getByTestId("settings-audio-check"));
    expect(mockPush).toHaveBeenCalledWith("/call?check=audio");
  });

  it("Advanced folds sounds and auto pick-up; the mini window switch stays visible (UX2-01)", async () => {
    signedIn("agent");
    await wrap("agent");
    expect(screen.getByTestId("settings-mini")).toBeOnTheScreen();
    expect(screen.queryByTestId("settings-autopickup")).toBeNull();
    await fireEvent.press(screen.getByText("Advanced"));
    expect(screen.getByTestId("settings-autopickup")).toBeOnTheScreen();
    expect(screen.getByText("Sounds")).toBeOnTheScreen();
  });

  it("a manager also gets the playbook guide", async () => {
    signedIn("manager");
    await wrap("manager");
    await fireEvent.press(screen.getByText("Advanced"));
    expect(screen.getByText("Playbook guide")).toBeOnTheScreen();
  });

  it("shows the company's recording policy as a read-only line (D-049)", async () => {
    const { cloudApi } = jest.requireMock("../lib/cloud") as { cloudApi: jest.Mock };
    cloudApi.mockImplementation(async (path: string) =>
      path === "/api/v1/company/defaults" ? { record_calls: "on" } : new Promise(() => {}),
    );
    signedIn("agent");
    await wrap("agent");
    await fireEvent.press(screen.getByText("Advanced"));
    expect(await screen.findByTestId("settings-record-policy")).toHaveTextContent("Always on");
    expect(screen.getByText("Your company records every call.")).toBeOnTheScreen();
    expect(screen.queryByTestId("settings-record")).toBeNull();
    cloudApi.mockImplementation(() => new Promise(() => {}));
  });

  it("keeps the personal recording switch while each person chooses", async () => {
    signedIn("agent");
    await wrap("agent");
    await fireEvent.press(screen.getByText("Advanced"));
    expect(screen.getByTestId("settings-record")).toBeOnTheScreen();
  });

  it("replays the tutorial on /call and localizes local models in EN and AR (D-154)", async () => {
    signedIn("agent");
    mockPush.mockReset();
    await wrap("agent");
    await fireEvent.press(screen.getByText("Advanced"));
    await fireEvent.press(screen.getByTestId("settings-tutorial"));
    expect(mockPush).toHaveBeenCalledWith("/call");
    expect(t("settings.localModels", "en")).toBe("Local & offline models");
    expect(t("settings.localModels", "ar")).toBe("النماذج المحلية ودون إنترنت");
  });
});

describe("Settings is personal; no blank page (UX2-12)", () => {
  afterEach(() => jest.restoreAllMocks());

  it("settings shows a loading state instead of a blank page", async () => {
    mockCloud = { status: "loading" };
    await wrap("admin");
    expect(screen.getByTestId("settings")).toBeOnTheScreen();
    expect(screen.getByText("Settings")).toBeOnTheScreen();
    expect(screen.getByTestId("settings-loading")).toHaveTextContent("Loading your settings…");
    expect(screen.queryByTestId("settings-audio")).toBeNull();
  });

  it("the loading line is in Arabic too", async () => {
    mockCloud = { status: "loading" };
    await wrap("agent", "ar");
    expect(screen.getByTestId("settings-loading")).toHaveTextContent("جارٍ تحميل إعداداتك…");
  });

  it("no company knowledge in Settings, even for an admin", async () => {
    signedIn("admin");
    await wrap("admin");
    expect(screen.getByTestId("settings-audio")).toBeOnTheScreen();
    expect(screen.queryByTestId("settings-knowledge")).toBeNull();
    expect(screen.queryByText("AI knowledge")).toBeNull();
  });

  it("Admin › AI lists AI knowledge, and that page renders the company knowledge", async () => {
    const ai = ADMIN_GROUPS.find((g) => g.id === "ai");
    expect(ai?.pages.map((p) => p.href)).toContain("/admin/knowledge");
    signedIn("admin");
    await wrap("admin", "en", <AdminKnowledgeRoute />);
    expect(screen.getByTestId("settings-knowledge")).toBeOnTheScreen();
  });

  it("a wide window gets an in-page index that jumps to each group", async () => {
    signedIn("admin");
    const os = ReactNative.Platform.OS;
    ReactNative.Platform.OS = "web";
    jest
      .spyOn(ReactNative.Dimensions, "get")
      .mockReturnValue({ width: 1280, height: 800, scale: 1, fontScale: 1 });
    const scrollIntoView = jest.fn();
    const getElementById = jest.fn(() => ({ scrollIntoView }));
    (globalThis as { document?: unknown }).document = {
      getElementById,
      documentElement: {},
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    };
    try {
      await wrap("admin");
      expect(screen.getByTestId("settings-index")).toBeOnTheScreen();
      for (const id of [
        "appearance",
        "audio",
        "zoho",
        "during-call",
        "advanced",
        "health",
        "about",
      ])
        expect(screen.getByTestId(`settings-index-${id}`)).toBeOnTheScreen();
      await fireEvent.press(screen.getByTestId("settings-index-advanced"));
      expect(getElementById).toHaveBeenCalledWith("advanced");
      expect(scrollIntoView).toHaveBeenCalled();
    } finally {
      ReactNative.Platform.OS = os;
      delete (globalThis as { document?: unknown }).document;
    }
  });

  it("a narrow window has no index", async () => {
    signedIn("agent");
    await wrap("agent");
    expect(screen.queryByTestId("settings-index")).toBeNull();
  });
});
