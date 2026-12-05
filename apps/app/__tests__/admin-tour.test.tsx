/** UX2-11: the admin tour's "Close" holds for the app session. The root layout remounts each
 * screen on a path change (`<SafeBoundary key={pathname}>`), which reopened the tour on every
 * admin tab while the dismissal was component state. */
import { UIProvider } from "@sotto/ui";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Fragment } from "react";
import { AdminTour, resetAdminTourSession } from "../components/AdminTour";
import { LocaleProvider } from "../lib/locale";
import { DEFAULT_PREFS, prefs, setPrefs } from "../lib/prefs";

/** The admin area as the root layout mounts it: keyed by the path, so a tab change remounts. */
const Admin = ({ path }: { path: string }) => (
  <LocaleProvider initial="en">
    <UIProvider direction="ltr">
      <Fragment key={path}>
        <AdminTour />
      </Fragment>
    </UIProvider>
  </LocaleProvider>
);

beforeEach(() => {
  resetAdminTourSession();
  setPrefs({ ...DEFAULT_PREFS });
});

describe("admin tour (UX2-11)", () => {
  it("closing the tour keeps it closed across admin tabs", async () => {
    const view = await render(<Admin path="/admin/people" />);
    expect(screen.getByTestId("admin-tour")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("tutorial-close"));
    expect(screen.queryByTestId("admin-tour")).toBeNull();
    for (const path of ["/admin/integrations", "/admin/instructions", "/admin/people"]) {
      await view.rerender(<Admin path={path} />);
      expect(screen.queryByTestId("admin-tour")).toBeNull();
    }
    // "Close" is not "Don't show this again": nothing persistent was written.
    expect(prefs().adminTourDone).toBe(false);
  });

  it("closing it in one mount keeps a fresh mount of the admin layout closed too", async () => {
    const first = await render(<Admin path="/admin/people" />);
    await fireEvent.press(screen.getByTestId("tutorial-close"));
    await first.unmount();
    await render(<Admin path="/admin/billing" />);
    expect(screen.queryByTestId("admin-tour")).toBeNull();
  });

  it("Settings › Replay tour still opens it after a close", async () => {
    await render(<Admin path="/admin/people" />);
    await fireEvent.press(screen.getByTestId("tutorial-close"));
    expect(screen.queryByTestId("admin-tour")).toBeNull();
    await act(async () => setPrefs({ adminTourDone: false, adminTourRequested: true }));
    expect(screen.getByTestId("admin-tour")).toBeOnTheScreen();
  });

  it("a new app session shows it again unless 'Don't show this again' was ticked", async () => {
    const view = await render(<Admin path="/admin/people" />);
    await fireEvent.press(screen.getByTestId("tutorial-close"));
    resetAdminTourSession();
    await view.rerender(<Admin path="/admin/billing" />);
    expect(screen.getByTestId("admin-tour")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("tutorial-never"));
    await fireEvent.press(screen.getByTestId("tutorial-close"));
    resetAdminTourSession();
    await view.rerender(<Admin path="/admin/people" />);
    expect(screen.queryByTestId("admin-tour")).toBeNull();
  });
});
