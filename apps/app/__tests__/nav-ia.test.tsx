/** UX2-07/08/09 (D-144) & UX3 (D-154): five sidebar sections at most (Home merged into Call),
 * filtered by role; Settings and Account in the profile menu; old routes land on their targets. */
import { UIProvider } from "@sotto/ui";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { Slot } from "expo-router";
import { renderRouter } from "expo-router/testing-library";
import { Text } from "react-native";
import RootLayout from "../app/_layout";
import AdminSettingsScreen from "../app/admin/settings";
import CallScreen from "../app/call";
import CoachingRedirect from "../app/coaching";
import HistoryScreen from "../app/history/index";
import HomeRedirect from "../app/home";
import InboxRedirect from "../app/inbox";
import IndexRedirect from "../app/index";
import IntelligenceRedirect from "../app/intelligence";
import PlaybookScreen from "../app/playbook";
import InsightsScreen from "../app/reports";
import { isSettingsShortcut } from "../components/AppShell";
import { deepCommands } from "../components/CommandPalette";
import type { SocketFactory } from "../features/call/bridge";
import { CallSessionProvider } from "../features/call/CallSessionProvider";
import { t } from "../lib/i18n";
import { LocaleProvider } from "../lib/locale";
import { pickTab } from "../lib/useTabParam";

const SECTIONS = ["call", "history", "playbook", "reports", "admin"] as const;
const GONE = ["home", "coaching", "intelligence", "inbox", "settings", "account"] as const;

async function navFor(role: "agent" | "manager" | "admin") {
  await renderRouter(
    { _layout: RootLayout, "history/index": HistoryScreen },
    { initialUrl: "/history" },
  );
  await fireEvent.press(screen.getByTestId("menu-button"));
  await fireEvent.press(screen.getByTestId(`role-switch-${role}`));
  return SECTIONS.filter((s) => screen.queryByTestId(`nav-${s}`) !== null);
}

describe("sidebar sections by role (UX2-07, D-154)", () => {
  it("agent sees Call, History, Playbook and never Home", async () => {
    expect(await navFor("agent")).toEqual(["call", "history", "playbook"]);
    expect(screen.queryByTestId("nav-home")).toBeNull();
    expect(screen.getByRole("link", { name: /^Playbook/ })).toBeOnTheScreen();
  });

  it("manager sees Call, History, Playbook and Insights and never Home", async () => {
    expect(await navFor("manager")).toEqual(["call", "history", "playbook", "reports"]);
    expect(screen.queryByTestId("nav-home")).toBeNull();
    expect(screen.getByRole("link", { name: /^Insights/ })).toBeOnTheScreen();
  });

  it("admin sees all five and nothing more", async () => {
    expect(await navFor("admin")).toEqual([...SECTIONS]);
    for (const gone of GONE) expect(screen.queryByTestId(`nav-${gone}`)).toBeNull();
  });

  it("the profile button opens its menu without an account too", async () => {
    await navFor("admin");
    await fireEvent.press(screen.getByTestId("profile-open"));
    expect(screen.getByTestId("profile-settings")).toBeOnTheScreen();
    expect(screen.getByTestId("profile-setup")).toBeOnTheScreen();
    expect(screen.queryByTestId("profile-account")).toBeNull(); // no server: no Account
    expect(screen.queryByTestId("profile-signout")).toBeNull();
  });

  it("⌘, and Ctrl+, open Settings; a bare comma does not", () => {
    expect(isSettingsShortcut({ metaKey: true, key: "," })).toBe(true);
    expect(isSettingsShortcut({ ctrlKey: true, key: "," })).toBe(true);
    expect(isSettingsShortcut({ key: "," })).toBe(false);
    expect(isSettingsShortcut({ metaKey: true, key: "k" })).toBe(false);
  });
});

describe("quick search reaches what left the sidebar (UX2-07)", () => {
  const hrefs = (role: "agent" | "manager" | "admin") =>
    deepCommands(role, (k) => t(k, "en"), "en").map((c) => String(c.href));

  it("everyone finds Settings; only roles with Insights find its tabs", () => {
    expect(hrefs("agent")).toContain("/settings");
    expect(hrefs("agent")).not.toContain("/reports?tab=coaching");
    expect(hrefs("agent")).not.toContain("/playbook?tab=questions");
    for (const role of ["manager", "admin"] as const) {
      expect(hrefs(role)).toEqual(
        expect.arrayContaining([
          "/settings",
          "/reports?tab=coaching",
          "/reports?tab=patterns",
          "/playbook?tab=questions",
        ]),
      );
    }
  });
});

describe("old routes redirect to their tabs (UX2-07)", () => {
  const stub = (id: string) => () => <Text testID={id}>{id}</Text>;
  it.each([
    ["/coaching", "/reports", "coaching", { coaching: CoachingRedirect }],
    ["/intelligence", "/reports", "patterns", { intelligence: IntelligenceRedirect }],
    ["/inbox", "/playbook", "questions", { inbox: InboxRedirect }],
  ] as const)("%s redirects to %s?tab=%s", async (from, to, tab, route) => {
    const r = await renderRouter(
      { ...route, reports: stub("reports-page"), playbook: stub("playbook-page") },
      { initialUrl: from },
    );
    expect(await screen.findByTestId(`${to.slice(1)}-page`)).toBeOnTheScreen();
    expect(r.getPathname()).toBe(to);
    expect(r.getSearchParams()).toEqual({ tab });
  });

  it("an unknown or hidden tab falls back to the first", () => {
    expect(pickTab("questions", ["answers", "questions"], "answers")).toBe("questions");
    expect(pickTab("questions", ["answers"], "answers")).toBe("answers");
    expect(pickTab(undefined, ["answers"], "answers")).toBe("answers");
    expect(pickTab(["patterns", "x"], ["overview", "patterns"], "overview")).toBe("patterns");
  });

  it("/ redirects to /call (D-154)", async () => {
    const rRoot = await renderRouter(
      { index: IndexRedirect, call: stub("call-page") },
      { initialUrl: "/" },
    );
    expect(await screen.findByTestId("call-page")).toBeOnTheScreen();
    expect(rRoot.getPathname()).toBe("/call");
  });

  it("/home?step=... redirects to /call preserving step (D-154)", async () => {
    const rHome = await renderRouter(
      { home: HomeRedirect, call: stub("call-page") },
      { initialUrl: "/home?step=abcdef0123456789" },
    );
    expect(await screen.findByTestId("call-page")).toBeOnTheScreen();
    expect(rHome.getPathname()).toBe("/call");
    expect(rHome.getSearchParams()).toEqual({ step: "abcdef0123456789" });
  });

  it("/ opens directly on the Call idle screen (D-154)", async () => {
    jest.useFakeTimers();
    const factory: SocketFactory = () => {
      const sock = {
        readyState: 1,
        onopen: null,
        onclose: null,
        onerror: null,
        onmessage: null as ((ev: { data: unknown }) => void) | null,
        send: () => {},
        close: () => {},
      };
      setTimeout(() => {
        sock.onmessage?.({
          data: JSON.stringify({
            type: "hello",
            v: 1,
            company_name: "Acme",
            mode: "live",
            scenarios: [],
          }),
        });
      });
      return sock;
    };
    const Layout = () => (
      <LocaleProvider initial="en">
        <UIProvider direction="ltr">
          <CallSessionProvider socketFactory={factory}>
            <Slot />
          </CallSessionProvider>
        </UIProvider>
      </LocaleProvider>
    );
    try {
      const r = await renderRouter(
        { _layout: Layout, index: IndexRedirect, call: CallScreen },
        { initialUrl: "/" },
      );
      await act(async () => {
        jest.advanceTimersByTime(10);
      });
      expect(r.getPathname()).toBe("/call");
      expect(await screen.findByTestId("call-live")).toBeOnTheScreen();
      expect(screen.getByTestId("phone-calls-later")).toBeOnTheScreen();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("Insights (UX2-08)", () => {
  const routes = {
    _layout: RootLayout,
    reports: InsightsScreen,
    intelligence: IntelligenceRedirect,
    coaching: CoachingRedirect,
  };

  it("has Overview, Coaching and Patterns tabs, kept in the URL", async () => {
    const r = await renderRouter(routes, { initialUrl: "/reports" });
    expect(screen.getByRole("header", { name: "Insights" })).toBeOnTheScreen();
    expect(screen.getByTestId("insights-tab-overview")).toBeSelected();
    expect(screen.getByTestId("insights-tab-coaching")).toBeOnTheScreen();
    expect(screen.getByTestId("insights-tab-patterns")).toBeOnTheScreen();
    expect(screen.getByTestId("reports")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("insights-tab-coaching"));
    expect(r.getSearchParams()).toEqual({ tab: "coaching" });
    expect(screen.getByTestId("insights-tab-coaching")).toBeSelected();
    expect(screen.getByTestId("coaching-none")).toBeOnTheScreen(); // no account in tests
    await fireEvent.press(screen.getByTestId("insights-tab-overview"));
    expect(r.getSearchParams()).toEqual({});
  });

  it("the old pages open their tab, with no Company Intelligence cross-links left", async () => {
    await renderRouter(routes, { initialUrl: "/intelligence" });
    expect(await screen.findByTestId("intelligence")).toBeOnTheScreen();
    expect(screen.getByTestId("insights-tab-patterns")).toBeSelected();
    expect(screen.queryByTestId("reports-intelligence-link")).toBeNull();
    expect(screen.queryByTestId("coaching-intelligence-link")).toBeNull();
    await renderRouter(routes, { initialUrl: "/coaching" });
    expect(await screen.findByTestId("coaching-none")).toBeOnTheScreen();
    expect(screen.getByTestId("insights-tab-coaching")).toBeSelected();
  });

  it("an agent who opens it by URL gets no Patterns tab", async () => {
    await renderRouter(routes, { initialUrl: "/reports?tab=patterns" });
    await fireEvent.press(screen.getByTestId("menu-button"));
    await fireEvent.press(screen.getByTestId("role-switch-agent"));
    expect(screen.queryByTestId("insights-tab-patterns")).toBeNull();
    expect(screen.getByTestId("insights-tab-overview")).toBeSelected();
  });

  it("reads right to left in Arabic", async () => {
    await renderRouter(
      { ...routes, "admin/settings": AdminSettingsScreen },
      { initialUrl: "/admin/settings" },
    );
    await fireEvent.press(screen.getByTestId("app-language-ar"));
    await fireEvent.press(screen.getByTestId("menu-button"));
    expect(screen.getByRole("link", { name: /^الرؤى/ })).toBeOnTheScreen();
  });
});

describe("Playbook with Open questions (UX2-09)", () => {
  const routes = { _layout: RootLayout, playbook: PlaybookScreen, inbox: InboxRedirect };

  it("has Answers and Open questions tabs; the questions tab shows the open count", async () => {
    const r = await renderRouter(routes, { initialUrl: "/playbook" });
    expect(screen.getByTestId("playbook-tab-answers")).toBeSelected();
    expect(screen.getByTestId("playbook-search")).toBeOnTheScreen();
    const questions = screen.getByTestId("playbook-tab-questions");
    expect(questions).toHaveTextContent(/Open questions\s*2/);
    // Named by its visible text, so the count is in the name without a mismatched override label.
    expect(questions).toHaveAccessibleName(/Open questions\s*2/);
    await fireEvent.press(questions);
    expect(r.getSearchParams()).toEqual({ tab: "questions" });
    expect(screen.getByTestId("inbox-filter")).toBeOnTheScreen();
    expect(screen.queryByTestId("playbook-search")).toBeNull();
  });

  it("the old Inbox keeps every escalation and its actions: filter, answer, add (R2)", async () => {
    await renderRouter(routes, { initialUrl: "/inbox" });
    expect(await screen.findByTestId("playbook-tab-questions")).toBeSelected();
    expect(screen.getByText("Can I pay the deposit in bitcoin?")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("inbox-filter-answered"));
    expect(screen.getByText("Is there a discount for buying two units?")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("inbox-filter-added"));
    expect(screen.getByText("Are pets allowed in the Marina tower?")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("inbox-filter-open"));
    expect(screen.getByTestId("add-q-31")).toBeOnTheScreen();
    expect(screen.getByTestId("save-q-31")).toBeOnTheScreen();
  });

  it("the open-question badge is on the Playbook item, and an agent gets no questions tab", async () => {
    await renderRouter(routes, { initialUrl: "/playbook" });
    await fireEvent.press(screen.getByTestId("menu-button"));
    expect(screen.getByTestId("nav-playbook")).toHaveTextContent(/Playbook\s*2/);
    expect(screen.queryByTestId("nav-inbox")).toBeNull();
    await fireEvent.press(screen.getByTestId("role-switch-agent"));
    expect(screen.getByTestId("nav-playbook")).not.toHaveTextContent(/2/);
    expect(screen.queryByTestId("playbook-tab-questions")).toBeNull();
    expect(screen.queryByTestId("playbook-tab-answers")).toBeNull();
  });

  it("reads right to left in Arabic", async () => {
    await renderRouter(
      { ...routes, "admin/settings": AdminSettingsScreen },
      { initialUrl: "/admin/settings" },
    );
    await fireEvent.press(screen.getByTestId("app-language-ar"));
    await fireEvent.press(screen.getByTestId("menu-button"));
    await fireEvent.press(screen.getByRole("link", { name: /^الدليل/ }));
    expect(await screen.findByTestId("playbook-tab-questions")).toHaveTextContent(/أسئلة مفتوحة/);
  });
});
