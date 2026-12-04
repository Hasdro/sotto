import { fireEvent, render, screen } from "@testing-library/react-native";
import { Text as RNText } from "react-native";
import { UIProvider } from "../theme.tsx";
import { ChatComposer, ChatThread } from "./ChatThread.tsx";
import { FilterBar } from "./FilterBar.tsx";
import { Pagination } from "./Pagination.tsx";
import { Popover } from "./Popover.tsx";
import { Tabs } from "./Tabs.tsx";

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
