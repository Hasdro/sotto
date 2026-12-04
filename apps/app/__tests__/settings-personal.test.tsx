/** ZC-map-agent (ZC A1, A3, A5): Settings is language/theme, Audio, the person's Zoho, Advanced
 * and About; no "Soon" placeholders; agents get no playbook guide (draft D-050 (backlog)). */
import { UIProvider } from "@sotto/ui";
import { fireEvent, render, screen, within } from "@testing-library/react-native";
import SettingsScreen from "../app/settings";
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
      features: { zoho: { state: "needs_connection", cause: "zoho" } },
    },
    bundle: null,
  };
};

const wrap = (role: ViewRole) =>
  render(
    <LocaleProvider initial="en">
      <RoleProvider initial={role}>
        <UIProvider direction="ltr">
          <SettingsScreen />
        </UIProvider>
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
});
