/** UX2-14: the call start screen has one primary action; the source is a chip with a Dropdown,
 * Test audio and practice are a quieter row, and every string comes from i18n. */
import { themes, UIProvider } from "@sotto/ui";
import { fireEvent, render, screen, within } from "@testing-library/react-native";
import * as ReactNative from "react-native";
import { ListenStart } from "../features/call/components/ListenStart";
import { LocaleProvider } from "../lib/locale";
import { DEFAULT_PREFS, setPrefs } from "../lib/prefs";

jest.mock("../lib/useCloud", () => ({ useCloud: () => ({ status: "off" }) }));

const wrap = (node: React.ReactNode, locale: "en" | "ar" = "en") =>
  render(
    <LocaleProvider initial={locale}>
      <UIProvider direction={locale === "ar" ? "rtl" : "ltr"}>{node}</UIProvider>
    </LocaleProvider>,
  );

const primaryButtons = () =>
  screen.getAllByRole("button").filter((b) => {
    const style = ReactNative.StyleSheet.flatten(b.props.style) ?? {};
    return style.backgroundColor === themes.light.color.primary;
  });

beforeEach(() => setPrefs({ ...DEFAULT_PREFS }));
afterEach(() => jest.restoreAllMocks());

describe("call start screen (UX2-14, D-154)", () => {
  it("shows one primary Start call button and a ghost quick-actions row", async () => {
    const onOpenContext = jest.fn();
    await wrap(
      <ListenStart
        computer
        callApp={null}
        onStart={() => {}}
        onCheck={() => {}}
        onPractice={() => {}}
        onOpenContext={onOpenContext}
      />,
    );
    expect(screen.getAllByRole("button", { name: "Start call" })).toHaveLength(1);
    expect(primaryButtons()).toHaveLength(1);
    expect(primaryButtons()[0]).toBe(screen.getByTestId("start-call"));
    expect(screen.queryByText(/Start listening to this computer's sound/)).toBeNull();
    expect(screen.queryByText(/microphone instead/)).toBeNull();
    const tools = screen.getByTestId("start-tools");
    expect(within(tools).getByText("Practice call")).toBeOnTheScreen();
    expect(within(tools).getByText("Test audio")).toBeOnTheScreen();
    expect(within(tools).getByText("Context")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("idle-context-open"));
    expect(onOpenContext).toHaveBeenCalledTimes(1);
  });

  it("the source chip names the call app and opens a list to change it", async () => {
    const onStart = jest.fn();
    await wrap(<ListenStart computer callApp="com.microsoft.teams2" onStart={onStart} />);
    const chip = screen.getByTestId("start-source-trigger");
    expect(chip).toHaveTextContent(/^Listening to: /);
    expect(chip).toHaveProp("accessibilityLabel", "Change what Sales Shield listens to");
    await fireEvent.press(chip);
    expect(screen.getByTestId("start-source-mic")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("start-source-mic"));
    await fireEvent.press(screen.getByTestId("start-call"));
    expect(onStart).toHaveBeenCalledWith("mic");
  });

  it("without the computer's sound there is nothing to change: a plain 'Listening to' line", async () => {
    await wrap(<ListenStart computer={false} callApp={null} onStart={() => {}} />);
    expect(screen.queryByTestId("start-source-trigger")).toBeNull();
    expect(screen.getByTestId("start-source-fixed")).toHaveTextContent("Listening to: Microphone");
  });

  it("keeps 'Watching for Zoom, Teams…' while auto pick-up waits", async () => {
    setPrefs({ autoPickup: true });
    await wrap(<ListenStart computer callApp={null} onStart={() => {}} />);
    expect(screen.getByText(/Watching for Zoom, Teams/)).toBeOnTheScreen();
  });

  it("reads in Arabic, from i18n, with prior-calls inside the Who disclosure", async () => {
    await wrap(<ListenStart computer callApp={null} onStart={() => {}} />, "ar");
    expect(screen.getByTestId("start-call")).toHaveTextContent("ابدأ مكالمة");
    expect(screen.getByTestId("start-source-trigger")).toHaveTextContent("يستمع إلى: الميكروفون");
    expect(screen.queryByTestId("prior-calls-toggle")).toBeNull();
    await fireEvent.press(screen.getByTestId("start-who-toggle"));
    expect(screen.getByText("ربط المكالمات السابقة محلياً")).toBeOnTheScreen();
    expect(
      screen.getByText("استخدم ملخصات المكالمات المحفوظة على هذا الجهاز عند وجود تطابق"),
    ).toBeOnTheScreen();
  });
});
