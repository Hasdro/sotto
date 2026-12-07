import { themes, UIProvider } from "@sotto/ui";
import { render, screen } from "@testing-library/react-native";
import { LocaleProvider } from "../../../lib/locale";
import { CallHeader } from "./CallHeader";

/** D-156: the live chip says "live with a customer" in green; a practice call is the info family. */
describe("CallHeader live chip (D-156)", () => {
  const header = (practice: boolean, scheme: "light" | "dark") =>
    render(
      <LocaleProvider>
        <UIProvider scheme={scheme}>
          <CallHeader
            title="Call"
            company=""
            phase="live"
            mode="live"
            practice={practice}
            startedAt={null}
            endedAt={null}
            mock={false}
            onEnd={() => {}}
            wide
          />
        </UIProvider>
      </LocaleProvider>,
    );

  it.each(["light", "dark"] as const)("%s: a real call is the success family", async (scheme) => {
    await header(false, scheme);
    const c = themes[scheme].color;
    expect(screen.getByTestId("status-live")).toHaveStyle({ backgroundColor: c.successFill });
    expect(screen.getByTestId("status-live-dot")).toHaveStyle({ backgroundColor: c.success });
    expect(screen.getByText("Live")).toHaveStyle({ color: c.onSuccessFill });
  });

  it.each(["light", "dark"] as const)("%s: a practice call is the info family", async (scheme) => {
    await header(true, scheme);
    const c = themes[scheme].color;
    expect(screen.getByTestId("status-live")).toHaveStyle({ backgroundColor: c.infoFill });
    expect(screen.getByTestId("status-live-dot")).toHaveStyle({ backgroundColor: c.info });
    expect(screen.getByText("Live")).toHaveStyle({ color: c.onInfoFill });
  });
});
