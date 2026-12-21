/// <reference path="../react-dom.d.ts" />
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { Platform, StyleSheet } from "react-native";
import { UIProvider } from "../theme.tsx";
import { size, themes } from "../tokens.ts";
import { Dropdown } from "./Dropdown.tsx";

const portalCalls: Array<{ container: unknown }> = [];
jest.mock("react-dom", () => ({
  createPortal: (node: ReactNode, container: unknown) => {
    portalCalls.push({ container });
    return node;
  },
}));

const options = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ value: `v${i}`, label: `Option ${i}` }));
const key = (k: string) => ({
  nativeEvent: { key: k },
  key: k,
  preventDefault: jest.fn(),
  stopPropagation: jest.fn(),
});

const originalPlatformOS = Platform.OS;
const originalDocumentDescriptor = Object.getOwnPropertyDescriptor(globalThis, "document");

afterEach(() => {
  portalCalls.length = 0;
  jest.restoreAllMocks();
  Object.defineProperty(Platform, "OS", { value: originalPlatformOS, configurable: true });
  if (originalDocumentDescriptor) {
    Object.defineProperty(globalThis, "document", originalDocumentDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, "document");
  }
});

describe("Dropdown on a wide window (UX2-13)", () => {
  it("opens a popover with search and arrow keys on a wide window", async () => {
    const onChange = jest.fn();
    await render(
      <Dropdown
        options={options(9)}
        value="v0"
        onChange={onChange}
        accessibilityLabel="Pick"
        width={1280}
        testID="d"
      />,
    );
    await fireEvent.press(screen.getByTestId("d-trigger"));
    const pop = screen.getByTestId("d-pop-popover");
    expect(pop).toBeOnTheScreen();
    // A popover, not the narrow-window sheet.
    expect(screen.queryByTestId("d-sheet")).toBeNull();
    expect(screen.getByTestId("d-search")).toBeOnTheScreen();
    await fireEvent(pop, "keyDown", key("ArrowDown"));
    await fireEvent(pop, "keyDown", key("ArrowDown"));
    await fireEvent(pop, "keyDown", key("ArrowUp"));
    await fireEvent(pop, "keyDown", key("Enter"));
    expect(onChange).toHaveBeenCalledWith("v1");
    expect(screen.queryByTestId("d-pop-popover")).toBeNull();
  });

  it("supports Home, End, Space, and search input keyboard navigation", async () => {
    const onChange = jest.fn();
    const first = await render(
      <Dropdown
        options={options(5)}
        value="v1"
        onChange={onChange}
        accessibilityLabel="Pick"
        width={1280}
        testID="d"
      />,
    );
    await fireEvent.press(screen.getByTestId("d-trigger"));
    const pop = screen.getByTestId("d-pop-popover");
    await fireEvent(pop, "keyDown", key("End"));
    await fireEvent(pop, "keyDown", key(" "));
    expect(onChange).toHaveBeenLastCalledWith("v4");

    await fireEvent.press(screen.getByTestId("d-trigger"));
    const pop2 = screen.getByTestId("d-pop-popover");
    await fireEvent(pop2, "keyDown", key("Home"));
    await fireEvent(pop2, "keyDown", key("Enter"));
    expect(onChange).toHaveBeenLastCalledWith("v0");
    await first.unmount();

    // Searchable dropdown (> 8 options): arrow keys & Enter work from the search TextField,
    // while Space is not intercepted so users can type spaces.
    const onSearchPick = jest.fn();
    await render(
      <Dropdown
        options={options(10)}
        value="v0"
        onChange={onSearchPick}
        accessibilityLabel="Pick many"
        width={1280}
        testID="ds"
      />,
    );
    await fireEvent.press(screen.getByTestId("ds-trigger"));
    const search = screen.getByTestId("ds-search");
    await fireEvent(search, "keyPress", key(" "));
    expect(onSearchPick).not.toHaveBeenCalled();
    await fireEvent(search, "keyPress", key("ArrowDown"));
    await fireEvent(search, "keyPress", key("ArrowDown"));
    await fireEvent(search, "keyPress", key("Enter"));
    expect(onSearchPick).toHaveBeenCalledWith("v2");
  });

  it("Escape closes without picking and returns focus to trigger on web", async () => {
    const onChange = jest.fn();
    const first = await render(
      <Dropdown
        options={options(3)}
        value="v0"
        onChange={onChange}
        accessibilityLabel="Pick"
        width={1280}
        testID="d"
      />,
    );
    await fireEvent.press(screen.getByTestId("d-trigger"));
    expect(screen.queryByTestId("d-search")).toBeNull();
    await fireEvent(screen.getByTestId("d-pop-popover"), "keyDown", key("Escape"));
    expect(screen.queryByTestId("d-pop-popover")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    await first.unmount();

    // Web path: verify document Escape closes popover and attempts focus return to trigger.
    Object.defineProperty(Platform, "OS", { value: "web", configurable: true });
    const fakeBody = { nodeType: 1 };
    const listeners = new Map<string, Set<(e: unknown) => void>>();
    Object.defineProperty(globalThis, "document", {
      value: {
        body: fakeBody,
        addEventListener: (type: string, fn: (e: unknown) => void) => {
          const set = listeners.get(type) ?? new Set();
          set.add(fn);
          listeners.set(type, set);
        },
        removeEventListener: (type: string, fn: (e: unknown) => void) => {
          listeners.get(type)?.delete(fn);
        },
      },
      configurable: true,
    });

    const onWebChange = jest.fn();
    await render(
      <Dropdown
        options={options(3)}
        value="v0"
        onChange={onWebChange}
        accessibilityLabel="Pick web"
        width={1280}
        testID="dw"
      />,
    );
    await fireEvent.press(screen.getByTestId("dw-trigger"));
    expect(screen.getByTestId("dw-pop-popover")).toBeOnTheScreen();
    expect(screen.getByTestId("dw-v0")).toHaveProp("tabIndex", 0);
    expect(screen.getByTestId("dw-v1")).toHaveProp("tabIndex", -1);

    await fireEvent(screen.getByTestId("dw-pop-popover"), "keyDown", key("ArrowDown"));
    expect(screen.getByTestId("dw-v0")).toHaveProp("tabIndex", -1);
    expect(screen.getByTestId("dw-v1")).toHaveProp("tabIndex", 0);

    const stopPropagation = jest.fn();
    await act(async () => {
      for (const fn of listeners.get("keydown") ?? []) {
        fn({ key: "Escape", stopPropagation });
      }
    });
    expect(stopPropagation).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("dw-pop-popover")).toBeNull();
    expect(onWebChange).not.toHaveBeenCalled();
  });

  it("uses solid surfaceRaised background and high zIndex (>= 1000) for layering, and portals into document.body on web", async () => {
    const first = await render(
      <UIProvider scheme="light">
        <Dropdown
          options={options(3)}
          value="v0"
          onChange={jest.fn()}
          accessibilityLabel="Pick"
          width={1280}
          testID="d"
        />
      </UIProvider>,
    );
    await fireEvent.press(screen.getByTestId("d-trigger"));
    const popStyle = StyleSheet.flatten(screen.getByTestId("d-pop-popover").props.style);
    expect(popStyle.backgroundColor).toBe(themes.light.color.surfaceRaised);
    expect(popStyle.borderColor).toBe(themes.light.color.borderStrong);
    expect(popStyle.zIndex).toBeGreaterThanOrEqual(1000);
    await first.unmount();

    // Web portal path: createPortal renders into document.body with fixed positioning & zIndex >= 1000.
    Object.defineProperty(Platform, "OS", { value: "web", configurable: true });
    const fakeBody = { nodeType: 1 };
    const listeners = new Map<string, Set<(e: unknown) => void>>();
    Object.defineProperty(globalThis, "document", {
      value: {
        body: fakeBody,
        addEventListener: (type: string, fn: (e: unknown) => void) => {
          const set = listeners.get(type) ?? new Set();
          set.add(fn);
          listeners.set(type, set);
        },
        removeEventListener: (type: string, fn: (e: unknown) => void) => {
          listeners.get(type)?.delete(fn);
        },
      },
      configurable: true,
    });

    await render(
      <UIProvider scheme="dark" direction="rtl">
        <Dropdown
          options={options(3)}
          value="v0"
          onChange={jest.fn()}
          accessibilityLabel="Pick web"
          width={1280}
          testID="dw"
        />
      </UIProvider>,
    );
    await fireEvent.press(screen.getByTestId("dw-trigger"));
    expect(portalCalls.length).toBeGreaterThan(0);
    expect(portalCalls[0]?.container).toBe(fakeBody);
    const webPop = screen.getByTestId("dw-pop-popover");
    const webStyle = StyleSheet.flatten(webPop.props.style) as Record<string, unknown>;
    expect(webStyle.position).toBe("fixed");
    expect(webStyle.zIndex).toBeGreaterThanOrEqual(1000);
    expect(webStyle.backgroundColor).toBe(themes.dark.color.surfaceRaised);
    expect(webStyle.direction).toBe("rtl");
  });

  it("ticks the selected option, sets aria-selected without aria-checked on role=option, and renders full multi-line descriptions without numberOfLines truncation", async () => {
    const descA = "The call app's sound is the customer; your microphone is you.";
    const descB = "One microphone near the speaker. It may hear you too.";
    await render(
      <Dropdown
        options={[
          { value: "split", label: "Headset or call app", description: descA },
          { value: "room", label: "Speakerphone in the room", description: descB },
        ]}
        value="room"
        onChange={jest.fn()}
        accessibilityLabel="How you hear the call"
        width={1280}
        testID="d"
      />,
    );
    await fireEvent.press(screen.getByTestId("d-trigger"));

    const splitOpt = screen.getByTestId("d-split");
    const roomOpt = screen.getByTestId("d-room");
    expect(roomOpt).toBeSelected();
    expect(roomOpt).toHaveProp("role", "option");
    expect(roomOpt.props.accessibilityState?.selected).toBe(true);
    // aria-checked must NOT be set on role="option" (WAI-ARIA aria-allowed-attr).
    expect(roomOpt.props["aria-checked"]).toBeUndefined();
    expect(roomOpt.props.accessibilityState?.checked).toBeUndefined();
    expect(splitOpt.props["aria-checked"]).toBeUndefined();
    expect(splitOpt.props.accessibilityState?.checked).toBeUndefined();

    const textA = screen.getByText(descA);
    const textB = screen.getByText(descB);
    expect(textA).toBeOnTheScreen();
    expect(textB).toBeOnTheScreen();
    expect(textA.props.numberOfLines).toBeUndefined();
    expect(textB.props.numberOfLines).toBeUndefined();
    // A described option is named by its content, so the name holds all its text (WCAG 2.5.3).
    expect(roomOpt.props.accessibilityLabel).toBeUndefined();
    expect(roomOpt).toHaveTextContent(`Speakerphone in the room${descB}`);

    // Popover widens to accommodate descriptions cleanly.
    const popStyle = StyleSheet.flatten(screen.getByTestId("d-pop-popover").props.style);
    expect(popStyle.minWidth).toBeGreaterThanOrEqual(340);
  });

  it("names the trigger by its visible text and the list by accessibilityLabel (WCAG 2.5.3)", async () => {
    const { rerender } = await render(
      <Dropdown
        variant="chip"
        prefix="Listening to"
        accessibilityLabel="Change what the app listens to"
        options={[
          { value: "mic", label: "Microphone" },
          { value: "computer", label: "This computer's sound" },
        ]}
        value="mic"
        onChange={jest.fn()}
        width={1280}
        testID="s"
      />,
    );
    expect(screen.getByTestId("s-trigger")).toHaveProp(
      "accessibilityLabel",
      "Listening to: Microphone",
    );
    expect(screen.getByTestId("s-trigger")).toHaveProp(
      "accessibilityHint",
      "Change what the app listens to",
    );
    await fireEvent.press(screen.getByTestId("s-trigger"));
    expect(screen.getByTestId("s-pop-popover")).toHaveProp(
      "accessibilityLabel",
      "Change what the app listens to",
    );
    await rerender(
      <Dropdown
        accessibilityLabel="Vertical"
        options={[{ value: "zoho", label: "Zoho" }]}
        value="zoho"
        onChange={jest.fn()}
        width={1280}
        testID="f"
      />,
    );
    expect(screen.getByTestId("f-trigger")).toHaveProp("accessibilityLabel", "Vertical: Zoho");
  });

  it("exposes a visible focus ring on the trigger on focus and clears on blur", async () => {
    await render(
      <UIProvider scheme="light">
        <Dropdown
          options={options(3)}
          value="v0"
          onChange={jest.fn()}
          accessibilityLabel="Pick"
          width={1280}
          testID="d"
        />
      </UIProvider>,
    );
    const trigger = screen.getByTestId("d-trigger");
    expect(StyleSheet.flatten(trigger.props.style).outlineWidth ?? 0).toBe(0);

    await act(async () => {
      fireEvent(trigger, "focus");
    });
    expect(trigger).toHaveStyle({
      outlineColor: themes.light.color.focus,
      outlineWidth: size.focusRing,
    });

    await act(async () => {
      fireEvent(trigger, "blur");
    });
    expect(StyleSheet.flatten(trigger.props.style).outlineWidth ?? 0).toBe(0);
  });

  it("keeps the sheet on a narrow window with radio checked state and closeLabel", async () => {
    await render(
      <Dropdown
        options={options(3)}
        value="v1"
        onChange={jest.fn()}
        accessibilityLabel="Pick"
        closeLabel="Dismiss"
        width={390}
        testID="d"
      />,
    );
    await fireEvent.press(screen.getByTestId("d-trigger"));
    expect(screen.getByTestId("d-sheet")).toBeOnTheScreen();
    expect(screen.queryByTestId("d-pop-popover")).toBeNull();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeOnTheScreen();
    expect(screen.getByTestId("d-v1")).toBeChecked();
    expect(screen.getByTestId("d-v1").props.accessibilityState?.selected).toBeUndefined();
  });
});
