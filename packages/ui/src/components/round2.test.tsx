/// <reference path="../react-dom.d.ts" />
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { createRef, type ReactNode } from "react";
import { Platform, Text as RNText } from "react-native";
import { UIProvider } from "../theme.tsx";
import { ChatComposer, ChatThread } from "./ChatThread.tsx";
import { FilterBar } from "./FilterBar.tsx";
import { Pagination } from "./Pagination.tsx";
import { Popover, placePopover } from "./Popover.tsx";
import { Tabs } from "./Tabs.tsx";

const portalCalls: Array<{ container: unknown }> = [];
jest.mock("react-dom", () => ({
  createPortal: (node: ReactNode, container: unknown) => {
    portalCalls.push({ container });
    return node;
  },
}));

const originalPlatformOS = Platform.OS;
const originalDocumentDescriptor = Object.getOwnPropertyDescriptor(globalThis, "document");

afterEach(() => {
  portalCalls.length = 0;
  Object.defineProperty(Platform, "OS", { value: originalPlatformOS, configurable: true });
  if (originalDocumentDescriptor) {
    Object.defineProperty(globalThis, "document", originalDocumentDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, "document");
  }
});

const key = (k: string) => ({ nativeEvent: { key: k }, preventDefault: jest.fn() });

describe("Popover", () => {
  it("renders its content only while open and closes on Escape", async () => {
    const onClose = jest.fn();
    const { rerender } = await render(
      <Popover
        open={false}
        onClose={onClose}
        trigger={<RNText>T</RNText>}
        accessibilityLabel="Menu"
        testID="p"
      >
        <RNText>Inside</RNText>
      </Popover>,
    );
    expect(screen.queryByText("Inside")).toBeNull();
    await rerender(
      <Popover
        open
        onClose={onClose}
        trigger={<RNText>T</RNText>}
        accessibilityLabel="Menu"
        role="menu"
        testID="p"
      >
        <RNText>Inside</RNText>
      </Popover>,
    );
    expect(screen.getByText("Inside")).toBeOnTheScreen();
    expect(screen.getByTestId("p-popover")).toHaveProp("role", "menu");
    await fireEvent(screen.getByTestId("p-popover"), "keyDown", key("Escape"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("portals on web, ignores clicks inside popRef, and closes on outside click without stealing focus", async () => {
    Object.defineProperty(Platform, "OS", { value: "web", configurable: true });
    const fakeBody = { nodeType: 1 };
    const listeners = new Map<string, Set<(e: unknown) => void>>();
    // The trigger has focus when the popover opens (it was clicked or reached with Tab).
    const triggerFocus = jest.fn();
    Object.defineProperty(globalThis, "document", {
      value: {
        body: fakeBody,
        activeElement: { focus: triggerFocus },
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

    const popRef = createRef<unknown>();
    const onClose = jest.fn();
    const { rerender } = await render(
      <Popover
        open
        onClose={onClose}
        trigger={<RNText>T</RNText>}
        accessibilityLabel="Menu"
        popRef={popRef}
        testID="pw"
      >
        <RNText>Inside</RNText>
      </Popover>,
    );

    expect(portalCalls.length).toBeGreaterThan(0);
    expect(portalCalls[0]?.container).toBe(fakeBody);
    expect(popRef.current).toBeTruthy();

    // Wire mock DOM containment onto the portaled node.
    const insideTarget = { id: "inside-item" };
    const outsideTarget = { id: "outside-page" };
    (popRef.current as { contains?: (t: unknown) => boolean }).contains = (t) => t === insideTarget;

    // Click inside portaled popover must NOT close it.
    await act(async () => {
      for (const fn of listeners.get("mousedown") ?? []) fn({ target: insideTarget });
    });
    expect(onClose).not.toHaveBeenCalled();

    // Click outside BOTH trigger wrapper and portaled popover closes it and suppresses focus return.
    await act(async () => {
      for (const fn of listeners.get("mousedown") ?? []) fn({ target: outsideTarget });
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    await rerender(
      <Popover
        open={false}
        onClose={onClose}
        trigger={<RNText>T</RNText>}
        accessibilityLabel="Menu"
        popRef={popRef}
        testID="pw"
      >
        <RNText>Inside</RNText>
      </Popover>,
    );
    expect(triggerFocus).not.toHaveBeenCalled();

    // Reopen and close via Escape: focus returns to trigger.
    await rerender(
      <Popover
        open
        onClose={onClose}
        trigger={<RNText>T</RNText>}
        accessibilityLabel="Menu"
        popRef={popRef}
        testID="pw"
      >
        <RNText>Inside</RNText>
      </Popover>,
    );
    await act(async () => {
      for (const fn of listeners.get("keydown") ?? []) {
        fn({ key: "Escape", stopPropagation: jest.fn() });
      }
    });
    await rerender(
      <Popover
        open={false}
        onClose={onClose}
        trigger={<RNText>T</RNText>}
        accessibilityLabel="Menu"
        popRef={popRef}
        testID="pw"
      >
        <RNText>Inside</RNText>
      </Popover>,
    );
    expect(triggerFocus).toHaveBeenCalledTimes(1);
  });
});

describe("placePopover (D-164)", () => {
  const vp = { width: 1280, height: 800 };
  const base = { minWidth: 220, maxWidth: 420, estimatedHeight: 320 } as const;
  const rect = (left: number, top: number, width = 180, height = 44) => ({
    left,
    top,
    width,
    right: left + width,
    bottom: top + height,
  });

  it("hangs below the trigger from its start edge, at least as wide as the trigger", () => {
    const p = placePopover(rect(300, 200, 260), vp, { ...base, dir: "ltr", align: "start" });
    expect(p.above).toBe(false);
    expect(p.top).toBe(248);
    expect(p.left).toBe(300);
    expect(p.right).toBeUndefined();
    expect(p.minWidth).toBe(260);
    expect(p.maxWidth).toBe(420);
  });

  it("mirrors in RTL: the start edge is the trigger's right edge", () => {
    const p = placePopover(rect(800, 200), vp, { ...base, dir: "rtl", align: "start" });
    expect(p.left).toBeUndefined();
    expect(p.right).toBe(1280 - 980);
  });

  it("never leaves the viewport: shifts in from the edge and caps the width", () => {
    const p = placePopover(rect(1200, 200, 60), vp, { ...base, dir: "ltr", align: "start" });
    expect(p.left).toBe(1280 - 12 - 220);
    expect((p.left ?? 0) + p.maxWidth).toBeLessThanOrEqual(1280 - 12);
    const phone = placePopover(
      rect(20, 200, 350),
      { width: 390, height: 800 },
      {
        ...base,
        dir: "ltr",
        align: "start",
      },
    );
    expect(phone.minWidth).toBeLessThanOrEqual(390 - 24);
    expect(phone.maxWidth).toBeLessThanOrEqual(390 - 24);
  });

  it("flips above when the room below is short, and limits its height to the room", () => {
    const p = placePopover(rect(300, 700), vp, { ...base, dir: "ltr", align: "start" });
    expect(p.above).toBe(true);
    expect(p.bottom).toBe(800 - 700 + 4);
    expect(p.maxHeight).toBeLessThanOrEqual(360);
    const mid = placePopover(rect(300, 400), vp, { ...base, dir: "ltr", align: "start" });
    expect(mid.above).toBe(false);
    expect(mid.maxHeight).toBe(800 - 444 - 4 - 12);
  });
});

describe("Tabs", () => {
  const tabs = [
    { value: "a", label: "Answers", testID: "t-a" },
    { value: "b", label: "Open questions", count: 3, testID: "t-b" },
    { value: "c", label: "C" },
  ] as const;

  it("is a tablist with a selected tab and a count", async () => {
    await render(
      <Tabs tabs={tabs} value="b" onChange={jest.fn()} accessibilityLabel="Playbook" testID="t" />,
    );
    expect(screen.getByTestId("t")).toHaveProp("role", "tablist");
    expect(screen.getByTestId("t-b")).toBeSelected();
    expect(screen.getByText("3")).toBeOnTheScreen();
    expect(screen.getByTestId("t-b")).toHaveAccessibleName(/Open questions\s*3/);
    expect(screen.getByTestId("t-c")).toBeOnTheScreen();
  });

  it("arrow keys move between tabs and mirror in RTL", async () => {
    const onChange = jest.fn();
    await render(
      <Tabs tabs={tabs} value="a" onChange={onChange} accessibilityLabel="x" testID="t" />,
    );
    await fireEvent(screen.getByTestId("t"), "keyDown", key("ArrowRight"));
    expect(onChange).toHaveBeenLastCalledWith("b");
    await fireEvent(screen.getByTestId("t"), "keyDown", key("ArrowLeft"));
    expect(onChange).toHaveBeenLastCalledWith("c");
    onChange.mockClear();
    await render(
      <UIProvider direction="rtl">
        <Tabs tabs={tabs} value="a" onChange={onChange} accessibilityLabel="x" testID="r" />
      </UIProvider>,
    );
    await fireEvent(screen.getByTestId("r"), "keyDown", key("ArrowLeft"));
    expect(onChange).toHaveBeenLastCalledWith("b");
  });
});

describe("Pagination", () => {
  const labels = {
    previousLabel: "Previous",
    nextLabel: "Next",
    pageLabel: (p: number, n: number) => `Page ${p} of ${n}`,
  };

  it("hides itself with one page", async () => {
    await render(
      <Pagination page={1} pageCount={1} onChange={jest.fn()} {...labels} testID="pg" />,
    );
    expect(screen.queryByTestId("pg")).toBeNull();
  });

  it("disables the ends and moves by one", async () => {
    const onChange = jest.fn();
    await render(<Pagination page={1} pageCount={5} onChange={onChange} {...labels} testID="pg" />);
    expect(screen.getByText("Page 1 of 5")).toBeOnTheScreen();
    expect(screen.getByTestId("pg-prev")).toBeDisabled();
    await fireEvent.press(screen.getByTestId("pg-next"));
    expect(onChange).toHaveBeenCalledWith(2);
  });
});

describe("FilterBar", () => {
  const filters = (date: string) => [
    {
      key: "date",
      label: "Date",
      defaultValue: "all",
      value: date,
      options: [
        { value: "all", label: "All time" },
        { value: "7d", label: "Last 7 days" },
      ],
    },
  ];

  it("shows Clear filters only when a filter is set", async () => {
    const onClear = jest.fn();
    const props = {
      onChange: jest.fn(),
      onClear,
      clearLabel: "Clear filters",
      accessibilityLabel: "Filters",
      testID: "f",
    };
    const { rerender } = await render(<FilterBar filters={filters("all")} {...props} />);
    expect(screen.queryByTestId("f-clear")).toBeNull();
    expect(screen.getByText("Date: All time")).toBeOnTheScreen();
    // The chip's name contains its visible text (axe label-content-name-mismatch).
    expect(screen.getByLabelText("Date: All time")).toBeOnTheScreen();
    await rerender(<FilterBar filters={filters("7d")} {...props} />);
    await fireEvent.press(screen.getByTestId("f-clear"));
    expect(onClear).toHaveBeenCalled();
  });

  it("a chip opens its options and reports the pick", async () => {
    const onChange = jest.fn();
    await render(
      <FilterBar
        filters={filters("all")}
        onChange={onChange}
        onClear={jest.fn()}
        clearLabel="Clear"
        accessibilityLabel="Filters"
        width={1280}
        testID="f"
      />,
    );
    await fireEvent.press(screen.getByTestId("f-date-trigger"));
    await fireEvent.press(screen.getByTestId("f-date-7d"));
    expect(onChange).toHaveBeenCalledWith("date", "7d");
  });
});

describe("Chat", () => {
  it("shows both sides, the thinking row and live-region assistant bubbles", async () => {
    await render(
      <ChatThread
        testID="c"
        thinking
        thinkingLabel="Thinking…"
        messages={[
          { id: "1", role: "assistant", text: "What should I know?" },
          { id: "2", role: "user", text: "Budget 10%" },
        ]}
      />,
    );
    expect(screen.getByText("What should I know?")).toBeOnTheScreen();
    expect(screen.getByTestId("c-msg-1")).toHaveProp("accessibilityLiveRegion", "polite");
    expect(screen.getByTestId("c-msg-2").props.accessibilityLiveRegion).toBeUndefined();
    expect(screen.getByText("Thinking…")).toBeOnTheScreen();
  });

  it("the composer sends trimmed text and not empty text", async () => {
    const onSend = jest.fn();
    const { rerender } = await render(
      <ChatComposer
        value="  "
        onChangeText={jest.fn()}
        onSend={onSend}
        placeholder="Type"
        sendLabel="Send"
        testID="cc"
      />,
    );
    await fireEvent.press(screen.getByTestId("cc-send"));
    expect(onSend).not.toHaveBeenCalled();
    await rerender(
      <ChatComposer
        value=" CFO is Sara "
        onChangeText={jest.fn()}
        onSend={onSend}
        placeholder="Type"
        sendLabel="Send"
        testID="cc"
      />,
    );
    await fireEvent.press(screen.getByTestId("cc-send"));
    expect(onSend).toHaveBeenCalledWith("CFO is Sara");
  });
});
