/** Selling verticals (D-158): the call-start picker (hidden with none, remembers the last pick,
 * feeds the engine) and the editors' form with live character counters. */
import { UIProvider } from "@sotto/ui";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { cleanInput } from "../features/verticals/api";
import {
  resetVerticalSelection,
  selectedVerticalForCall,
  selectVertical,
} from "../features/verticals/selection";
import { VerticalPicker } from "../features/verticals/VerticalPicker";
import { VerticalForm, VerticalsAdmin } from "../features/verticals/VerticalsAdmin";
import { LocaleProvider } from "../lib/locale";
import { canOpen } from "../lib/role";

const mockApi = jest.fn();
let mockCloud: Record<string, unknown> = { status: "signed_out" };
jest.mock("../lib/cloud", () => ({
  cloudApi: (...a: unknown[]) => mockApi(...a),
  cloudState: () => mockCloud,
  refreshCloud: () => Promise.resolve(),
}));
jest.mock("../lib/useCloud", () => ({ useCloud: () => mockCloud }));
jest.mock("expo-router", () => ({ router: { push: jest.fn() } }));

const ZOHO = {
  id: "v-zoho",
  name: "Zoho",
  description: "Zoho CRM and Zoho One.",
  metadata: [{ key: "Who buys", value: "Head of sales" }],
  prompt: "Ask what CRM they use today.",
  archived: false,
  updated_at: 1,
};
const GALLABOX = { ...ZOHO, id: "v-gb", name: "Gallabox", description: "WhatsApp API." };

function signedIn(verticals: unknown[], features: Record<string, unknown> = {}, id = "u1") {
  mockCloud = {
    status: "signed_in",
    me: { user: { id, role: "agent" }, features },
    bundle: { verticals },
  };
}

const wrap = (node: React.ReactNode, locale: "en" | "ar" = "en") =>
  render(
    <LocaleProvider initial={locale}>
      <UIProvider direction={locale === "ar" ? "rtl" : "ltr"}>{node}</UIProvider>
    </LocaleProvider>,
  );

// The jest-native environment has no localStorage: a small in-memory one stands in.
const memory = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (k: string) => memory.get(k) ?? null,
    setItem: (k: string, v: string) => void memory.set(k, v),
    removeItem: (k: string) => void memory.delete(k),
    clear: () => memory.clear(),
  },
});

beforeEach(() => {
  mockApi.mockReset();
  memory.clear();
  mockCloud = { status: "signed_out" };
  resetVerticalSelection();
});

describe("VerticalPicker", () => {
  it("is hidden when the company has no verticals (fresh company) or the feature is off", async () => {
    signedIn([]);
    await wrap(<VerticalPicker />);
    expect(screen.queryByTestId("vertical-picker")).toBeNull();
    signedIn([ZOHO], { call_verticals: { state: "off_by_org" } });
    await wrap(<VerticalPicker />);
    expect(screen.queryByTestId("vertical-picker")).toBeNull();
  });

  it("shows the list, starts at none, and a pick reaches the engine", async () => {
    signedIn([ZOHO, GALLABOX]);
    await wrap(<VerticalPicker />);
    expect(screen.getByTestId("vertical-picker")).toBeTruthy();
    expect(screen.getByText(/No vertical/)).toBeTruthy();
    expect(selectedVerticalForCall()).toBeNull();
    await fireEvent.press(screen.getByTestId("vertical-picker-trigger"));
    await fireEvent.press(await screen.findByTestId("vertical-picker-v-gb"));
    await waitFor(() => expect(selectedVerticalForCall()?.name).toBe("Gallabox"));
  });

  it("remembers the last pick per person and drops an archived one", () => {
    signedIn([ZOHO, GALLABOX]);
    selectVertical("u1", "v-zoho");
    resetVerticalSelection(); // a new app start: read back from storage
    expect(selectedVerticalForCall()?.name).toBe("Zoho");
    signedIn([ZOHO], {}, "u2"); // someone else on this device has their own pick
    expect(selectedVerticalForCall()).toBeNull();
    signedIn([GALLABOX]); // Zoho was archived: the pick reads as none
    expect(selectedVerticalForCall()).toBeNull();
  });

  it("labels itself in Arabic", async () => {
    signedIn([ZOHO]);
    await wrap(<VerticalPicker />, "ar");
    expect(screen.getByText(/بلا قطاع/)).toBeTruthy();
  });
});

describe("Verticals admin", () => {
  it("counts characters live and stops metadata at 12 lines", async () => {
    const onSave = jest.fn(() => Promise.resolve());
    await wrap(
      <VerticalForm
        initial={{ name: "", description: "", metadata: [], prompt: "" }}
        onSave={onSave}
        onCancel={() => {}}
      />,
    );
    expect(screen.getByTestId("vertical-name-count")).toHaveTextContent("0 of 60");
    await fireEvent.changeText(screen.getByTestId("vertical-name"), "Claude Lab");
    expect(screen.getByTestId("vertical-name-count")).toHaveTextContent("10 of 60");
    await fireEvent.changeText(screen.getByTestId("vertical-prompt"), "p".repeat(1200));
    expect(screen.getByTestId("vertical-prompt-count")).toHaveTextContent("1200 of 1200");
    for (let i = 0; i < 12; i++) await fireEvent.press(screen.getByTestId("vertical-add-line"));
    expect(screen.getByTestId("vertical-line-11")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("vertical-add-line"));
    expect(screen.queryByTestId("vertical-line-12")).toBeNull();
    await fireEvent.press(screen.getByTestId("vertical-save"));
    // Blank lines are dropped before the server sees them.
    expect(onSave).toHaveBeenCalledWith({
      name: "Claude Lab",
      description: "",
      metadata: [],
      prompt: "p".repeat(1200),
    });
  });

  it("lists active ones, adds, archives and restores through the API", async () => {
    signedIn([ZOHO]);
    mockApi.mockImplementation((path: string) =>
      Promise.resolve(
        path.endsWith("?all=1") ? { verticals: [ZOHO, { ...GALLABOX, archived: true }] } : ZOHO,
      ),
    );
    await wrap(<VerticalsAdmin />);
    expect(await screen.findByText("Zoho")).toBeTruthy();
    expect(screen.queryByText("Gallabox")).toBeNull();
    // D-163: the archived list is a remembered Collapsible, closed by default.
    expect(screen.getByTestId("vertical-archived-summary")).toHaveTextContent("1 archived");
    await fireEvent.press(screen.getByTestId("vertical-archived-toggle"));
    expect(screen.getByText("Gallabox")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("vertical-restore-v-gb"));
    await waitFor(() =>
      expect(mockApi).toHaveBeenCalledWith("/api/v1/verticals/v-gb", {
        method: "PATCH",
        body: { archived: false },
      }),
    );
    await fireEvent.press(screen.getByTestId("vertical-archive-v-zoho"));
    await waitFor(() =>
      expect(mockApi).toHaveBeenCalledWith("/api/v1/verticals/v-zoho", { method: "DELETE" }),
    );
  });

  it("cleanInput trims fields and drops half-empty lines", () => {
    expect(
      cleanInput({
        name: " Zoho ",
        description: " x ",
        metadata: [
          { key: " a ", value: " b " },
          { key: "k", value: " " },
        ],
        prompt: " p ",
      }),
    ).toEqual({
      name: "Zoho",
      description: "x",
      metadata: [{ key: "a", value: "b" }],
      prompt: "p",
    });
  });

  it("is open to admins and managers, not agents (R3)", () => {
    expect(canOpen("admin", "/verticals")).toBe(true);
    expect(canOpen("manager", "/verticals")).toBe(true);
    expect(canOpen("agent", "/verticals")).toBe(false);
  });
});
