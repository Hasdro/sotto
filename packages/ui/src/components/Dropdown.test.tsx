import { fireEvent, render, screen } from "@testing-library/react-native";
import { Dropdown } from "./Dropdown.tsx";

const options = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ value: `v${i}`, label: `Option ${i}` }));
const key = (k: string) => ({ nativeEvent: { key: k }, preventDefault: jest.fn() });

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

  it("Escape closes without picking", async () => {
    const onChange = jest.fn();
    await render(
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
  });

  it("ticks the selected option and shows its description", async () => {
    await render(
      <Dropdown
        options={[
          { value: "a", label: "A", description: "First" },
          { value: "b", label: "B" },
        ]}
        value="b"
        onChange={jest.fn()}
        accessibilityLabel="Pick"
        width={1280}
        testID="d"
      />,
    );
    await fireEvent.press(screen.getByTestId("d-trigger"));
    expect(screen.getByText("First")).toBeOnTheScreen();
    expect(screen.getByTestId("d-b")).toBeSelected();
  });

  it("keeps the sheet on a narrow window", async () => {
    await render(
      <Dropdown
        options={options(3)}
        value="v0"
        onChange={jest.fn()}
        accessibilityLabel="Pick"
        width={390}
        testID="d"
      />,
    );
    await fireEvent.press(screen.getByTestId("d-trigger"));
    expect(screen.getByTestId("d-sheet")).toBeOnTheScreen();
    expect(screen.queryByTestId("d-pop-popover")).toBeNull();
  });
});
