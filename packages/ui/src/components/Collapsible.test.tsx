import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import type { ReactElement } from "react";
import { AccessibilityInfo, Platform, StyleSheet } from "react-native";
import { type Direction, UIProvider } from "../theme.tsx";
import { easing, motion, size, type ThemeName, themes } from "../tokens.ts";
import { Badge } from "./Badge.tsx";
import { Collapsible, CollapsibleUserProvider } from "./Collapsible.tsx";
import { collapsibleStorageKey, resetCollapsibleStorage } from "./collapsibleStorage.ts";
import { Text } from "./Text.tsx";

const ui = (el: ReactElement, opts: { scheme?: ThemeName; direction?: Direction } = {}) =>
  render(
    <UIProvider scheme={opts.scheme ?? "light"} direction={opts.direction ?? "ltr"}>
      {el}
    </UIProvider>,
  );

const key = (k: string) => ({ nativeEvent: { key: k }, key: k, preventDefault: jest.fn() });

function installMockLocalStorage() {
  const store = new Map<string, string>();
  const storage = {
    get length() {
      return store.size;
    },
    key(i: number) {
      return Array.from(store.keys())[i] ?? null;
    },
    getItem(k: string) {
      return store.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      store.set(k, v);
    },
    removeItem(k: string) {
      store.delete(k);
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
    writable: true,
  });
  return store;
}

const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const originalPlatformOS = Platform.OS;

afterEach(() => {
  resetCollapsibleStorage();
  jest.restoreAllMocks();
  Object.defineProperty(Platform, "OS", { value: originalPlatformOS, configurable: true });
  if (originalLocalStorage) {
    Object.defineProperty(globalThis, "localStorage", originalLocalStorage);
  } else {
    Reflect.deleteProperty(globalThis, "localStorage");
  }
});

describe("Collapsible", () => {
  it("renders closed by default, shows one-line summary while closed and hides summary when opened", async () => {
    await ui(
      <Collapsible
        title="Audio setup"
        summary="Headphones + built-in mic"
        sectionId="audio-setup"
        testID="c"
      >
        <Text>Audio controls</Text>
      </Collapsible>,
    );

    const toggle = screen.getByRole("button", { name: "Audio setup" });
    expect(toggle).not.toBeExpanded();
    expect(toggle).toHaveProp("accessibilityState", { expanded: false });
    expect(screen.getByTestId("c-summary")).toHaveTextContent("Headphones + built-in mic");
    expect(screen.getByTestId("c-summary")).toHaveProp("numberOfLines", 1);
    expect(screen.queryByText("Audio controls")).toBeNull();

    await fireEvent.press(toggle);

    expect(toggle).toBeExpanded();
    expect(toggle).toHaveProp("accessibilityState", { expanded: true });
    expect(screen.queryByTestId("c-summary")).toBeNull();
    expect(screen.getByText("Audio controls")).toBeOnTheScreen();
  });

  it("keeps summary visible when open if showSummaryWhenOpen is true", async () => {
    await ui(
      <Collapsible
        title="Audio setup"
        summary="Headphones"
        showSummaryWhenOpen
        defaultOpen
        testID="c"
      >
        <Text>Body</Text>
      </Collapsible>,
    );
    expect(screen.getByTestId("c-summary")).toHaveTextContent("Headphones");
    expect(screen.getByText("Body")).toBeOnTheScreen();
  });

  it("keeps panel mounted with matching aria-controls / nativeID in both closed and open states", async () => {
    await ui(
      <Collapsible title="Details" sectionId="call-details" testID="c">
        <Text>Inside</Text>
      </Collapsible>,
    );

    const toggle = screen.getByTestId("c-toggle");
    expect(toggle).not.toBeExpanded();
    expect(toggle).toHaveProp("aria-controls", "collapsible-call-details-panel");

    const closedPanel = screen.getByTestId("c-panel", { includeHiddenElements: true });
    expect(closedPanel).toHaveProp("nativeID", "collapsible-call-details-panel");
    expect(closedPanel).toHaveProp("aria-hidden", true);
    expect(StyleSheet.flatten(closedPanel.props.style)).toMatchObject({ display: "none" });
    expect(screen.queryByText("Inside")).toBeNull();

    await fireEvent.press(toggle);

    expect(toggle).toBeExpanded();
    const openPanel = screen.getByTestId("c-panel");
    expect(openPanel).toHaveProp("nativeID", "collapsible-call-details-panel");
    expect(openPanel).toHaveProp("aria-hidden", false);
    expect(screen.getByText("Inside")).toBeOnTheScreen();
  });

  it("supports keyboard Enter and Space to toggle and Escape to close", async () => {
    await ui(
      <Collapsible title="Notes" testID="c">
        <Text>Note body</Text>
      </Collapsible>,
    );
    const toggle = screen.getByTestId("c-toggle");
    await fireEvent(toggle, "keyDown", key("Enter"));
    expect(screen.getByText("Note body")).toBeOnTheScreen();

    await fireEvent(toggle, "keyDown", key("Escape"));
    expect(screen.queryByText("Note body")).toBeNull();

    await fireEvent(toggle, "keyDown", key(" "));
    expect(screen.getByText("Note body")).toBeOnTheScreen();

    await fireEvent(toggle, "keyDown", key("Enter"));
    expect(screen.queryByText("Note body")).toBeNull();
  });

  it("remembers open/closed state per (userId, sectionId) across remounts and isolates users & sections", async () => {
    const store = installMockLocalStorage();

    // User A opens section-1; section-2 stays closed.
    const first = await ui(
      <>
        <Collapsible title="Section 1" sectionId="section-1" userId="user-a" testID="s1">
          <Text>Body 1</Text>
        </Collapsible>
        <Collapsible title="Section 2" sectionId="section-2" userId="user-a" testID="s2">
          <Text>Body 2</Text>
        </Collapsible>
      </>,
    );

    await fireEvent.press(screen.getByTestId("s1-toggle"));
    expect(screen.getByText("Body 1")).toBeOnTheScreen();
    expect(screen.queryByText("Body 2")).toBeNull();

    const expectedKey = collapsibleStorageKey("user-a", "section-1");
    expect(expectedKey).toContain("user-a");
    expect(expectedKey).toContain("section-1");
    expect(store.get(expectedKey)).toBe("1");

    // Remount for User A: section-1 starts open, section-2 starts closed.
    await first.unmount();
    const second = await ui(
      <>
        <Collapsible title="Section 1" sectionId="section-1" userId="user-a" testID="s1">
          <Text>Body 1</Text>
        </Collapsible>
        <Collapsible title="Section 2" sectionId="section-2" userId="user-a" testID="s2">
          <Text>Body 2</Text>
        </Collapsible>
      </>,
    );
    expect(screen.getByText("Body 1")).toBeOnTheScreen();
    expect(screen.queryByText("Body 2")).toBeNull();

    // Switching userId after mount re-reads independent state for User B (closed).
    await second.rerender(
      <UIProvider scheme="light" direction="ltr">
        <Collapsible title="Section 1" sectionId="section-1" userId="user-b" testID="s1">
          <Text>Body 1</Text>
        </Collapsible>
        <Collapsible title="Section 2" sectionId="section-2" userId="user-b" testID="s2">
          <Text>Body 2</Text>
        </Collapsible>
      </UIProvider>,
    );
    expect(screen.queryByText("Body 1")).toBeNull();

    // Switching back to User A restores open state; closing stores "0".
    await second.rerender(
      <UIProvider scheme="light" direction="ltr">
        <Collapsible title="Section 1" sectionId="section-1" userId="user-a" testID="s1">
          <Text>Body 1</Text>
        </Collapsible>
      </UIProvider>,
    );
    expect(screen.getByText("Body 1")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("s1-toggle"));
    expect(store.get(expectedKey)).toBe("0");
    expect(screen.queryByText("Body 1")).toBeNull();
  });

  it("mirrors chevron rotation in RTL and rotates to 0deg when open", async () => {
    const ltrView = await ui(
      <Collapsible title="Details" testID="c">
        <Text>Body</Text>
      </Collapsible>,
      { direction: "ltr" },
    );
    expect(StyleSheet.flatten(screen.getByTestId("c-chevron").props.style).transform).toEqual([
      { rotate: "-90deg" },
    ]);
    await fireEvent.press(screen.getByTestId("c-toggle"));
    expect(StyleSheet.flatten(screen.getByTestId("c-chevron").props.style).transform).toEqual([
      { rotate: "0deg" },
    ]);
    await ltrView.unmount();

    await ui(
      <Collapsible title="تفاصيل" testID="r">
        <Text>محتوى</Text>
      </Collapsible>,
      { direction: "rtl" },
    );
    expect(StyleSheet.flatten(screen.getByTestId("r-chevron").props.style).transform).toEqual([
      { rotate: "90deg" },
    ]);
    await fireEvent.press(screen.getByTestId("r-toggle"));
    expect(StyleSheet.flatten(screen.getByTestId("r-chevron").props.style).transform).toEqual([
      { rotate: "0deg" },
    ]);
  });

  it("shows a visible focus ring on header focus and clears it on blur", async () => {
    await ui(<Collapsible title="Details" testID="c" />);
    const toggle = screen.getByTestId("c-toggle");
    expect(StyleSheet.flatten(toggle.props.style).outlineWidth ?? 0).toBe(0);

    await act(async () => {
      fireEvent(toggle, "focus");
    });
    expect(toggle).toHaveStyle({
      outlineColor: themes.light.color.focus,
      outlineWidth: size.focusRing,
    });

    await act(async () => {
      fireEvent(toggle, "blur");
    });
    expect(StyleSheet.flatten(toggle.props.style).outlineWidth ?? 0).toBe(0);
  });

  it("respects reduced motion on web via AccessibilityInfo.isReduceMotionEnabled", async () => {
    Object.defineProperty(Platform, "OS", { value: "web", configurable: true });
    jest.spyOn(AccessibilityInfo, "addEventListener").mockReturnValue({
      remove: jest.fn(),
    } as never);

    // Motion allowed: chevron receives transition.
    const spy = jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(false);
    const first = await ui(<Collapsible title="Motion" testID="m" />);
    await waitFor(() => {
      const style = StyleSheet.flatten(screen.getByTestId("m-chevron").props.style) as Record<
        string,
        unknown
      >;
      expect(style.transition).toBe(`transform ${motion.base}ms ${easing.standard}`);
    });
    await first.unmount();

    // Reduced motion enabled: chevron omits transition.
    spy.mockResolvedValue(true);
    await ui(<Collapsible title="No motion" testID="nm" />);
    await waitFor(() => {
      const style = StyleSheet.flatten(screen.getByTestId("nm-chevron").props.style) as Record<
        string,
        unknown
      >;
      expect(style.transition).toBeUndefined();
    });
  });

  it("renders the section variant as an outlined card with overflow visible, heading role, icon and badge", async () => {
    await ui(
      <Collapsible
        variant="section"
        title="Recordings"
        icon="mic"
        summary="Stored 30 days"
        badge={<Badge label="On" tone="success" />}
        nativeID="section-recordings"
        sectionId="recordings"
        headingLevel={3}
        testID="sec"
      >
        <Text>Retention settings</Text>
      </Collapsible>,
    );

    const card = screen.getByTestId("sec");
    expect(card).toHaveProp("nativeID", "section-recordings");
    expect(card).toHaveStyle({
      backgroundColor: themes.light.color.surface,
      borderColor: themes.light.color.border,
      borderWidth: 1,
      overflow: "visible",
    });
    // WAI-ARIA accordion: the header button sits inside the heading, never a heading in a button.
    const heading = screen.getByTestId("sec-heading");
    expect(heading).toHaveProp("accessibilityRole", "header");
    expect(heading).toHaveProp("aria-level", 3);
    expect(within(heading).getByRole("button", { name: "Recordings" })).toBeOnTheScreen();
    expect(screen.getByTestId("icon-mic", { includeHiddenElements: true })).toBeTruthy();
    expect(screen.getByText("On")).toBeOnTheScreen();
    expect(screen.getByTestId("sec-summary")).toHaveTextContent("Stored 30 days");

    await fireEvent.press(screen.getByTestId("sec-toggle"));
    expect(screen.getByText("Retention settings")).toBeOnTheScreen();
    expect(screen.getByTestId("sec-panel")).toHaveStyle({
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: themes.light.color.border,
    });
  });
  it("names the summary as the header's description while closed", async () => {
    await ui(
      <Collapsible title="Recordings" summary="Stored 30 days" sectionId="rec" testID="d">
        <Text>Body</Text>
      </Collapsible>,
    );
    const toggle = screen.getByTestId("d-toggle");
    expect(toggle).toHaveProp("aria-describedby", "collapsible-rec-summary");
    expect(screen.getByTestId("d-summary")).toHaveProp("nativeID", "collapsible-rec-summary");
    await fireEvent.press(toggle);
    expect(toggle).not.toHaveProp("aria-describedby");
  });

  it("takes the user from CollapsibleUserProvider, so each signed-in user keeps their own layout", async () => {
    const store = installMockLocalStorage();
    const tree = (user: string | null) => (
      <UIProvider scheme="light" direction="ltr">
        <CollapsibleUserProvider userId={user}>
          <Collapsible title="Calls" sectionId="admin.settings.calls" testID="s">
            <Text>Call settings</Text>
          </Collapsible>
        </CollapsibleUserProvider>
      </UIProvider>
    );
    const view = await render(tree("u-1"));
    await fireEvent.press(screen.getByTestId("s-toggle"));
    expect(store.get("sotto.collapsible.v1:u-1:admin.settings.calls")).toBe("1");
    await view.rerender(tree("u-2"));
    expect(screen.queryByText("Call settings")).toBeNull();
    await view.rerender(tree("u-1"));
    expect(screen.getByText("Call settings")).toBeOnTheScreen();
    // Nothing but "1"/"0" is ever stored: no tokens, no names.
    expect([...store.values()].every((v) => v === "1" || v === "0")).toBe(true);
  });

  it("does not remember a controlled Collapsible", async () => {
    const store = installMockLocalStorage();
    const onToggle = jest.fn();
    await ui(
      <Collapsible title="Details" sectionId="ctl" open={false} onToggle={onToggle} testID="k">
        <Text>Inside</Text>
      </Collapsible>,
    );
    await fireEvent.press(screen.getByTestId("k-toggle"));
    expect(onToggle).toHaveBeenCalledWith(true);
    expect(store.size).toBe(0);
    expect(screen.queryByText("Inside")).toBeNull();
  });
});

describe("Collapsible bodyStyle", () => {
  it("merges into the open body only", async () => {
    await render(
      <UIProvider>
        <Collapsible title="Calls" variant="section" defaultOpen bodyStyle={{ gap: 0 }} testID="b">
          <Text>Body</Text>
        </Collapsible>
      </UIProvider>,
    );
    expect(StyleSheet.flatten(screen.getByTestId("b-panel").props.style)).toMatchObject({ gap: 0 });
    await fireEvent.press(screen.getByTestId("b-toggle"));
    const closed = screen.getByTestId("b-panel", { includeHiddenElements: true });
    expect(StyleSheet.flatten(closed.props.style)).toEqual({ display: "none" });
  });
});
