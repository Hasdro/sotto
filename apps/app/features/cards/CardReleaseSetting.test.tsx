import { UIProvider } from "@sotto/ui";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { LocaleProvider } from "../../lib/locale";
import { api } from "../../lib/server";
import { CardReleaseSetting, parseCardReleaseSeconds } from "./CardReleaseSetting";
import { CARDS_TEXT } from "./strings";

jest.mock("../../lib/server", () => ({
  api: jest.fn(),
}));

const mockApi = jest.mocked(api);

const wrap = (locale: "en" | "ar" = "en") =>
  render(
    <LocaleProvider initial={locale}>
      <UIProvider direction={locale === "ar" ? "rtl" : "ltr"}>
        <CardReleaseSetting />
      </UIProvider>
    </LocaleProvider>,
  );

describe("parseCardReleaseSeconds", () => {
  it("accepts whole integers from 10 to 120 and rejects out-of-range or non-integers", () => {
    expect(parseCardReleaseSeconds("10")).toBe(10);
    expect(parseCardReleaseSeconds("45")).toBe(45);
    expect(parseCardReleaseSeconds("120")).toBe(120);
    expect(parseCardReleaseSeconds("  30  ")).toBe(30);
    expect(parseCardReleaseSeconds("٤٥")).toBe(45);

    expect(parseCardReleaseSeconds("9")).toBeNull();
    expect(parseCardReleaseSeconds("0")).toBeNull();
    expect(parseCardReleaseSeconds("-10")).toBeNull();
    expect(parseCardReleaseSeconds("121")).toBeNull();
    expect(parseCardReleaseSeconds("45.5")).toBeNull();
    expect(parseCardReleaseSeconds("abc")).toBeNull();
    expect(parseCardReleaseSeconds("")).toBeNull();
  });
});

describe("CARDS_TEXT copy completeness", () => {
  it("provides non-empty English and Arabic copy for every key", () => {
    for (const locale of ["en", "ar"] as const) {
      for (const k of Object.keys(CARDS_TEXT.en) as (keyof typeof CARDS_TEXT.en)[]) {
        expect(CARDS_TEXT[locale][k].trim()).not.toBe("");
      }
    }
  });
});

describe("CardReleaseSetting", () => {
  beforeEach(() => {
    mockApi.mockReset();
  });

  it("defaults to Wait for Got it and hides the seconds field", async () => {
    mockApi.mockResolvedValueOnce({ settings: {} });
    await wrap();
    expect(screen.getByText("Card release")).toBeOnTheScreen();
    expect(screen.getByTestId("card-release-mode-got_it")).toBeChecked();
    expect(screen.getByTestId("card-release-mode-timeout")).not.toBeChecked();
    expect(screen.getByTestId("card-release-mode-hint")).toHaveTextContent(
      /The card stays until the agent ticks Got it/,
    );
    expect(screen.queryByTestId("card-release-seconds")).toBeNull();
  });

  it("loads existing timeout settings from the server", async () => {
    mockApi.mockResolvedValueOnce({
      settings: { card_release: "timeout", card_release_seconds: 60 },
    });
    await wrap();
    await waitFor(() => expect(screen.getByTestId("card-release-mode-timeout")).toBeChecked());
    expect(screen.getByTestId("card-release-seconds")).toHaveProp("value", "60");
  });

  it("switches to timeout immediately, validates seconds (<10, >120, non-integers), and saves valid seconds", async () => {
    mockApi.mockImplementation(async (_path, init) => {
      if (init?.method === "PUT") {
        return { settings: init.body };
      }
      return { settings: { card_release: "got_it", card_release_seconds: 30 } };
    });

    await wrap();
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith("/api/company/settings"));

    await fireEvent.press(screen.getByTestId("card-release-mode-timeout"));
    await waitFor(() =>
      expect(mockApi).toHaveBeenCalledWith("/api/company/settings", {
        method: "PUT",
        body: { card_release: "timeout" },
      }),
    );
    expect(screen.getByTestId("card-release-seconds")).toBeOnTheScreen();
    expect(screen.getByTestId("card-release-mode-hint")).toHaveTextContent(
      /The card releases automatically after the timer/,
    );

    // Invalid: < 10
    await fireEvent.changeText(screen.getByTestId("card-release-seconds"), "9");
    expect(screen.getByTestId("card-release-seconds-error")).toHaveTextContent(
      "Enter a whole number from 10 to 120.",
    );
    expect(screen.getByTestId("card-release-save")).toBeDisabled();

    // Invalid: > 120
    await fireEvent.changeText(screen.getByTestId("card-release-seconds"), "121");
    expect(screen.getByTestId("card-release-seconds-error")).toBeOnTheScreen();
    expect(screen.getByTestId("card-release-save")).toBeDisabled();

    // Invalid: non-integer
    await fireEvent.changeText(screen.getByTestId("card-release-seconds"), "30.5");
    expect(screen.getByTestId("card-release-seconds-error")).toBeOnTheScreen();
    expect(screen.getByTestId("card-release-save")).toBeDisabled();

    // Invalid: non-numeric
    await fireEvent.changeText(screen.getByTestId("card-release-seconds"), "abc");
    expect(screen.getByTestId("card-release-seconds-error")).toBeOnTheScreen();
    expect(screen.getByTestId("card-release-save")).toBeDisabled();

    // Valid: 45
    await fireEvent.changeText(screen.getByTestId("card-release-seconds"), "45");
    expect(screen.queryByTestId("card-release-seconds-error")).toBeNull();
    expect(screen.getByTestId("card-release-save")).not.toBeDisabled();
    await fireEvent.press(screen.getByTestId("card-release-save"));
    await waitFor(() =>
      expect(mockApi).toHaveBeenCalledWith("/api/company/settings", {
        method: "PUT",
        body: { card_release: "timeout", card_release_seconds: 45 },
      }),
    );
    expect(await screen.findByTestId("card-release-saved")).toHaveTextContent("Saved");

    // Switching back to got_it hides seconds and saves immediately.
    await fireEvent.press(screen.getByTestId("card-release-mode-got_it"));
    await waitFor(() =>
      expect(mockApi).toHaveBeenCalledWith("/api/company/settings", {
        method: "PUT",
        body: { card_release: "got_it" },
      }),
    );
    expect(screen.queryByTestId("card-release-seconds")).toBeNull();
  });

  it("shows a save error if PUT fails", async () => {
    mockApi.mockImplementation(async (_path, init) => {
      if (init?.method === "PUT") throw new Error("server error");
      return { settings: { card_release: "got_it", card_release_seconds: 30 } };
    });
    await wrap();
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith("/api/company/settings"));
    await fireEvent.press(screen.getByTestId("card-release-mode-timeout"));
    expect(await screen.findByTestId("card-release-error")).toHaveTextContent(
      "Could not save card release setting.",
    );
  });

  it("falls back cleanly to local state when offline / no server", async () => {
    mockApi.mockRejectedValue(new Error("offline"));
    await wrap();
    expect(screen.queryByTestId("card-release-error")).toBeNull();
    await fireEvent.press(screen.getByTestId("card-release-mode-timeout"));
    expect(screen.getByTestId("card-release-seconds")).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByTestId("card-release-seconds"), "50");
    await fireEvent.press(screen.getByTestId("card-release-save"));
    expect(screen.getByTestId("card-release-saved")).toHaveTextContent("Saved");
    expect(screen.queryByTestId("card-release-error")).toBeNull();
  });

  it("renders cleanly in Arabic RTL and accepts Arabic digits", async () => {
    mockApi.mockImplementation(async (_path, init) => {
      if (init?.method === "PUT") return { settings: init.body };
      return { settings: { card_release: "got_it", card_release_seconds: 30 } };
    });
    await wrap("ar");
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith("/api/company/settings"));
    expect(screen.getByText("تحديث البطاقة")).toBeOnTheScreen();
    expect(screen.getByText("انتظار «فهمت»")).toBeOnTheScreen();
    expect(screen.getByText("مؤقّت تلقائي")).toBeOnTheScreen();

    await fireEvent.press(screen.getByTestId("card-release-mode-timeout"));
    expect(screen.getByText("التحرير بعد (ثوانٍ)")).toBeOnTheScreen();

    await fireEvent.changeText(screen.getByTestId("card-release-seconds"), "5");
    expect(screen.getByTestId("card-release-seconds-error")).toHaveTextContent(
      "أدخل رقمًا صحيحًا بين 10 و120.",
    );

    await fireEvent.changeText(screen.getByTestId("card-release-seconds"), "٤٥");
    await fireEvent.press(screen.getByTestId("card-release-save"));
    await waitFor(() =>
      expect(mockApi).toHaveBeenCalledWith("/api/company/settings", {
        method: "PUT",
        body: { card_release: "timeout", card_release_seconds: 45 },
      }),
    );
    expect(await screen.findByTestId("card-release-saved")).toHaveTextContent("تم الحفظ");
  });
});
