/** UX2-07/08/09 (D-144): six sidebar sections at most, filtered by role; Settings and Account in
 * the profile menu; the old Coaching, Intelligence and Inbox routes land on their new tabs. */
import { fireEvent, screen } from "@testing-library/react-native";
import { renderRouter } from "expo-router/testing-library";
import { Text } from "react-native";
import RootLayout from "../app/_layout";
import CoachingRedirect from "../app/coaching";
import HistoryScreen from "../app/history/index";
import InboxRedirect from "../app/inbox";
import IntelligenceRedirect from "../app/intelligence";
import { isSettingsShortcut } from "../components/AppShell";
import { deepCommands } from "../components/CommandPalette";
import { t } from "../lib/i18n";
import { pickTab } from "../lib/useTabParam";

const SECTIONS = ["home", "call", "history", "playbook", "reports", "admin"] as const;
const GONE = ["coaching", "intelligence", "inbox", "settings", "account"] as const;

async function navFor(role: "agent" | "manager" | "admin") {
  await renderRouter(
    { _layout: RootLayout, "history/index": HistoryScreen },
    { initialUrl: "/history" },
  );
  await fireEvent.press(screen.getByTestId("menu-button"));
  await fireEvent.press(screen.getByTestId(`role-switch-${role}`));
  return SECTIONS.filter((s) => screen.queryByTestId(`nav-${s}`) !== null);
}

describe("sidebar sections by role (UX2-07)", () => {
  it("agent sees Home, Call, History, Playbook", async () => {
    expect(await navFor("agent")).toEqual(["home", "call", "history", "playbook"]);
    expect(screen.getByRole("link", { name: /^Playbook/ })).toBeOnTheScreen();
  });

  it("manager sees Home, Call, History, Playbook and Insights", async () => {
    expect(await navFor("manager")).toEqual(["home", "call", "history", "playbook", "reports"]);
    expect(screen.getByRole("link", { name: /^Insights/ })).toBeOnTheScreen();
  });

  it("admin sees all six and nothing more", async () => {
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
});
