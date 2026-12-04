/** UX2-15: every transcript bubble, the first one included, carries its speaker and time. The
 * owner's screenshot showed a first bubble without them; the pane renders both for every line,
 * so that bubble was the top line cut by the scrolled-to-the-end list, not a missing label. */
import { UIProvider } from "@sotto/ui";
import { render, screen } from "@testing-library/react-native";
import { TranscriptPane } from "../features/call/components/TranscriptPane";
import type { TranscriptEntry } from "../features/call/session";
import { LocaleProvider } from "../lib/locale";

const lines: TranscriptEntry[] = [
  { id: 1, speaker: "customer", text: "Hi, thanks for calling.", atMs: 2_000 },
  { id: 2, speaker: "agent", text: "Happy to help.", atMs: 4_000 },
  { id: 3, speaker: "customer", text: "But to be honest prices seems a little bit.", atMs: 51_000 },
];

const wrap = (locale: "en" | "ar") =>
  render(
    <LocaleProvider initial={locale}>
      <UIProvider direction={locale === "ar" ? "rtl" : "ltr"}>
        <TranscriptPane lines={lines} scroll={false} hideTalkMeter />
      </UIProvider>
    </LocaleProvider>,
  );

describe("transcript bubbles (UX2-15)", () => {
  it.each([
    ["en", ["Customer", "You", "Customer"]],
    ["ar", ["العميل", "أنت", "العميل"]],
  ] as const)("the first bubble has a speaker and a time (%s)", async (locale, speakers) => {
    await wrap(locale);
    const json = JSON.stringify(screen.toJSON());
    expect(screen.getAllByText(speakers[0])).toHaveLength(2);
    expect(screen.getByText(speakers[1])).toBeOnTheScreen();
    for (const time of ["00:02", "00:04", "00:51"]) expect(json).toContain(time);
    // The first label comes before the first line's text.
    expect(json.indexOf(speakers[0])).toBeLessThan(json.indexOf("Hi, thanks for calling."));
    expect(json.indexOf("00:02")).toBeLessThan(json.indexOf("Hi, thanks for calling."));
  });
});
