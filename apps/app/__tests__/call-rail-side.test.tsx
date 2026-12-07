/** UX2-03: the Context toggle and the Context panel sit on the same (start) side of a wide
 * window: left in English, right in Arabic. A flex row follows the layout direction, so "first
 * child of the row" is the start edge in both. */
import type { DemoServerMessage } from "@sotto/shared";
import { UIProvider } from "@sotto/ui";
import { fireEvent, render, screen, within } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { CallView } from "../app/call";
import { initialSessionState, type SessionState, sessionReducer } from "../features/call/session";
import type { CallSession } from "../features/call/useCallSession";
import { LocaleProvider } from "../lib/locale";

jest.mock("../lib/responsive", () => ({ useIsWide: () => true }));
jest.mock("../features/call/devGate", () => ({ demoEnabled: () => true }));
jest.mock("../lib/useCloud", () => ({ useCloud: () => ({ status: "off" }) }));
jest.mock("../lib/cloud", () => ({
  ...jest.requireActual("../lib/cloud"),
  APP_VERSION: "0.0.0-test",
  cloudApi: jest.fn(() => new Promise(() => {})),
  cloudOrigin: () => "https://sales.example.com",
  refreshFeatures: jest.fn(),
}));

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
    { type: "call_started", call_id: "0b8f3c1e-7a2d-4e6f-8c9b-1d2e3f4a5b6c" } as DemoServerMessage,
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

type Node = { props?: { testID?: string }; children?: (Node | string)[] | null };
/** testIDs of the host children of a node, in render order. */
function childIds(node: Node): string[] {
  return (node.children ?? []).map((c) => (typeof c === "string" ? "" : (c.props?.testID ?? "")));
}
function ids(node: Node | string, out: string[] = []): string[] {
  if (typeof node === "string" || !node) return out;
  if (node.props?.testID) out.push(node.props.testID);
  for (const c of node.children ?? []) ids(c, out);
  return out;
}

describe("Context panel side (UX2-03)", () => {
  it.each(["ltr", "rtl"] as const)(
    "panel opens on the same side as its toggle (%s)",
    async (dir) => {
      await render(
        <LocaleProvider initial={dir === "rtl" ? "ar" : "en"}>
          <UIProvider direction={dir}>
            <CallView session={liveSession()} mock={false} />
          </UIProvider>
        </LocaleProvider>,
      );
      expect(screen.queryByTestId("call-rail")).toBeNull();
      await fireEvent.press(screen.getByTestId("rail-toggle"));
      const rail = screen.getByTestId("call-rail");
      const row = screen.getByTestId("call-live").toJSON() as unknown as Node;
      // The panel is the first child of the row: the start edge (left in LTR, right in RTL).
      expect(childIds(row)[0]).toBe("call-rail");
      // The toggle is the first control of the header in the main column: the start edge too.
      const order = ids(row);
      expect(order.indexOf("call-rail")).toBeLessThan(order.indexOf("rail-toggle"));
      const header = within(screen.getByTestId("call-header")).getAllByRole("button")[0];
      expect(header?.props.testID).toBe("rail-toggle");
      // The divider is on the panel's end edge, facing the main column.
      const style = StyleSheet.flatten(rail.props.style);
      expect(style.borderEndWidth).toBe(1);
      expect(style.borderStartWidth).toBeUndefined();
      expect(style.width).toBe(360);
    },
  );
});
