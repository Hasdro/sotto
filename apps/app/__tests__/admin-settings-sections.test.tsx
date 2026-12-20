/** D-163: Admin › Company defaults folds into remembered sections, each with a one-line summary
 * while closed; the state is kept per signed-in user and section, never shared between users. */
import { CollapsibleUserProvider, UIProvider } from "@sotto/ui";
import { fireEvent, render, screen } from "@testing-library/react-native";
import SettingsScreen from "../app/admin/settings";
import { LocaleProvider } from "../lib/locale";

const mockApi = jest.fn();
jest.mock("../lib/cloud", () => ({
  cloudApi: (...a: unknown[]) => mockApi(...a),
  cloudOrigin: () => null,
}));
jest.mock("../lib/useCloud", () => ({
  useCloud: () => ({
    status: "signed_in",
    me: { user: { id: "u1", role: "admin" }, features: {} },
    bundle: { company: {} },
  }),
}));
jest.mock("../features/admin/settings", () => ({
  useCompanySettings: () => ({
    settings: { ai_answers_allowed: true, backup_allowed: true, card_language: "en" },
    change: jest.fn(),
  }),
}));

const DEFAULTS = {
  record_calls: "on",
  consent: null,
  vendor_allow_list: [],
  manager: { emails: ["mona@acme.test"], source: "managers" },
};

const wrap = (user: string, locale: "en" | "ar" = "en") =>
  render(
    <LocaleProvider initial={locale}>
      <UIProvider direction={locale === "ar" ? "rtl" : "ltr"}>
        <CollapsibleUserProvider userId={user}>
          <SettingsScreen />
        </CollapsibleUserProvider>
      </UIProvider>
    </LocaleProvider>,
  );

beforeEach(() => {
  mockApi.mockReset();
  mockApi.mockImplementation(async () => DEFAULTS);
});

describe("Admin settings sections (D-163)", () => {
  it("every section is a heading button that names its panel; Company DNA starts closed", async () => {
    await wrap("admin-1");
    for (const id of ["calls", "manager", "vendors", "display"]) {
      const toggle = screen.getByTestId(`settings-section-${id}-toggle`);
      expect(toggle).toBeExpanded();
      expect(toggle.props["aria-controls"]).toBe(`collapsible-admin-settings-${id}-panel`);
    }
    expect(screen.getByTestId("settings-section-dna-toggle")).toBeCollapsed();
    expect(screen.getByTestId("settings-section-dna-summary")).toBeOnTheScreen();
    expect(screen.queryByTestId("admin-settings-open-dna")).toBeNull();
    // The consent list stays open by default: the admin must see who processes the calls.
    expect(await screen.findByTestId("consent-vendors")).toBeOnTheScreen();
  });

  it("a closed section shows its summary and is remembered for that user only", async () => {
    const first = await wrap("admin-1");
    expect(await screen.findByTestId("defaults-record")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("settings-section-calls-toggle"));
    expect(screen.queryByTestId("defaults-record")).toBeNull();
    expect(screen.getByTestId("settings-section-calls-summary")).toHaveTextContent(
      "Record calls: Always",
    );
    await first.unmount();

    const again = await wrap("admin-1");
    expect(screen.getByTestId("settings-section-calls-toggle")).toBeCollapsed();
    await again.unmount();

    await wrap("admin-2");
    expect(screen.getByTestId("settings-section-calls-toggle")).toBeExpanded();
  });

  it("summaries are translated in Arabic", async () => {
    await wrap("admin-3", "ar");
    await fireEvent.press(screen.getByTestId("settings-section-display-toggle"));
    expect(screen.getByTestId("settings-section-display-summary")).toHaveTextContent(/العربية/);
  });
});
