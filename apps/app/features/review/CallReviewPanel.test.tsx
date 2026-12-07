/** UX-27, INT-07: the review leads with the tip and the mascot's mood, bands the chance to close,
 * labels risk signals AI-estimated, and keeps the scores under Details. */
import type { CallReview } from "@sotto/engine";
import { themes, UIProvider } from "@sotto/ui";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { type DeviceEntry, saveDeviceCall, setDeviceReview } from "../../lib/deviceHistory";
import type { Locale } from "../../lib/i18n";
import { LocaleProvider } from "../../lib/locale";
import { prefs, setPrefs } from "../../lib/prefs";
import { CallReviewPanel } from "./CallReviewPanel";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ router: { push: (href: string) => mockPush(href) } }));

const wrap = (node: React.ReactNode, locale: Locale = "en") =>
  render(
    <LocaleProvider initial={locale}>
      <UIProvider direction={locale === "ar" ? "rtl" : "ltr"}>{node}</UIProvider>
    </LocaleProvider>,
  );

const review = (success: number, extra: Partial<CallReview> = {}): CallReview => ({
  scores: { opening: 7, discovery: 6, listening: 8, objections: 5, clarity: 7, next_step: 6 },
  success,
  sentiment: "neutral",
  summary: "Agreed a demo.",
  tip: "Ask about budget early.",
  strengths: ["warm opening"],
  improve: [],
  ...extra,
});

function withReview(id: string, r: CallReview | null) {
  saveDeviceCall({
    id,
    started_at: 1,
    ended_at: 2,
    title: "Jane",
    mode: "live",
    cards: 0,
    p50_ms: null,
    p95_ms: null,
    transcript: [
      { kind: "line", speaker: "customer", text: "We need it next month please", at_ms: 1 },
      { kind: "line", speaker: "agent", text: "Sure", at_ms: 2 },
    ],
  });
  setDeviceReview(id, r);
}

describe("CallReviewPanel", () => {
  it.each([
    [80, "excellent", "Likely to close"],
    [65, "good", "Likely to close"],
    [50, "mixed", "Unclear"],
    [30, "needs work", "Unlikely to close"],
  ])("score %i: mood %s, band %s, tip first", async (score, mood, band) => {
    withReview(`r${score}`, review(score));
    await wrap(<CallReviewPanel callId={`r${score}`} />);
    const line = screen.getByTestId("review-line");
    expect(line).toHaveTextContent(/Coach's tip.*Ask about budget early\./);
    expect(screen.getByLabelText(`Call result: ${mood}`)).toBeOnTheScreen();
    expect(screen.getByTestId("review-chance")).toHaveTextContent(band);
  });

  it("no review: the no-result mood", async () => {
    withReview("rnone", null);
    await wrap(<CallReviewPanel callId="rnone" />);
    expect(screen.getByLabelText("Call result: no review")).toBeOnTheScreen();
  });

  it("keeps scores and talk time under Details", async () => {
    withReview("rd", review(70));
    await wrap(<CallReviewPanel callId="rd" />);
    expect(screen.queryByTestId("review-success")).toBeNull();
    expect(screen.queryByText("Discovery")).toBeNull();
    await fireEvent.press(screen.getByTestId("review-details-toggle"));
    expect(screen.getByTestId("review-success")).toBeOnTheScreen();
    expect(screen.getByText("Discovery")).toBeOnTheScreen();
    expect(screen.getByTestId("talk-meter")).toBeOnTheScreen();
  });

  it("labels risk signals AI-estimated, with the reason and the customer's words", async () => {
    withReview(
      "rr",
      review(40, { risks: [{ reason: "No budget yet", quote: "we have not set a budget" }] }),
    );
    await wrap(<CallReviewPanel callId="rr" />);
    const risks = screen.getByTestId("review-risks");
    expect(risks).toHaveTextContent(/Deal-risk signals.*AI-estimated/);
    expect(risks).toHaveTextContent(/No budget yet · “we have not set a budget”/);
  });

  it.each([
    [80, "successFill"],
    [50, "cautionFill"],
    [30, "dangerFill"],
  ] as const)(
    "score %i: the chance badge uses the %s status family, not a card colour (D-156)",
    async (score, fill) => {
      withReview(`rc${score}`, review(score));
      await wrap(<CallReviewPanel callId={`rc${score}`} />);
      expect(screen.getByTestId("review-chance-badge")).toHaveStyle({
        backgroundColor: themes.light.color[fill],
      });
    },
  );

  it.each([
    ["positive", "successFill"],
    ["negative", "dangerFill"],
  ] as const)("mood %s uses %s (D-156)", async (sentiment, fill) => {
    withReview(`rm-${sentiment}`, review(60, { sentiment }));
    await wrap(<CallReviewPanel callId={`rm-${sentiment}`} />);
    expect(screen.getByTestId("review-mood")).toHaveStyle({
      backgroundColor: themes.light.color[fill],
    });
  });

  it("risk callout: cautionFill with a 4 px cautionBorder start stripe (D-156)", async () => {
    withReview("rrc", review(40, { risks: [{ reason: "No budget yet", quote: "" }] }));
    await wrap(<CallReviewPanel callId="rrc" />);
    expect(screen.getByTestId("review-risks")).toHaveStyle({
      backgroundColor: themes.light.color.cautionFill,
      borderStartColor: themes.light.color.cautionBorder,
      borderStartWidth: 4,
    });
  });

  it("renders in Arabic", async () => {
    withReview("rar", review(70));
    await wrap(<CallReviewPanel callId="rar" />, "ar");
    expect(screen.getByTestId("review-chance")).toHaveTextContent("مرجّح الإتمام");
  });
});

/** D-155 (ux-audit B.3): the compact, scannable review used by the post-call wizard. */
describe("CallReviewPanel wizard variant", () => {
  const flat = (id: string) => StyleSheet.flatten(screen.getByTestId(id).props.style) ?? {};

  it("has no nested bordered box; the default (History) keeps its box", async () => {
    withReview("w-box", review(70));
    const view = await wrap(<CallReviewPanel callId="w-box" variant="wizard" />);
    expect(flat("review-ready").borderWidth ?? 0).toBe(0);
    await view.unmount();
    await wrap(<CallReviewPanel callId="w-box" />);
    expect(flat("review-ready").borderWidth).toBe(1);
  });

  it("shows chance and mood in the summary, outside the collapsed Details", async () => {
    withReview("w-mood", review(80, { sentiment: "positive" }));
    await wrap(<CallReviewPanel callId="w-mood" variant="wizard" />);
    const summary = screen.getByTestId("review-summary");
    expect(summary).toHaveTextContent(/Chance to close.*Likely to close.*80%/);
    expect(screen.getByTestId("review-mood")).toHaveTextContent("Customer positive");
    expect(screen.queryByTestId("review-success")).toBeNull(); // Details stays collapsed
    expect(screen.getByLabelText("Chance to close: Likely to close (80%)")).toBeOnTheScreen();
  });

  it("puts the wizard's action in the summary column", async () => {
    withReview("w-talk", review(60));
    const { Text } = require("react-native");
    await wrap(
      <CallReviewPanel
        callId="w-talk"
        variant="wizard"
        talkAction={<Text testID="talk-action">Talk it through</Text>}
      />,
    );
    expect(screen.getByTestId("review-summary")).toContainElement(
      screen.getByTestId("talk-action"),
    );
  });

  it("no risks: no risk callout", async () => {
    withReview("w-norisk", review(60, { risks: [] }));
    await wrap(<CallReviewPanel callId="w-norisk" variant="wizard" />);
    expect(screen.queryByTestId("review-risks")).toBeNull();
  });

  it("shows at most 3 risks, the rest under Details", async () => {
    const risks = ["A", "B", "C", "D", "E"].map((r) => ({ reason: `Risk ${r}`, quote: "" }));
    withReview("w-risks", review(30, { risks }));
    await wrap(<CallReviewPanel callId="w-risks" variant="wizard" />);
    const callout = screen.getByTestId("review-risks");
    expect(callout).toHaveTextContent(/Risk A.*Risk B.*Risk C/);
    expect(callout).not.toHaveTextContent(/Risk D/);
    expect(screen.getByTestId("review-risks-more")).toHaveTextContent("+2 more in Details");
    await fireEvent.press(screen.getByTestId("review-details-toggle"));
    expect(screen.getByTestId("review-risks-rest")).toHaveTextContent(/Risk D.*Risk E/);
  });

  it("Details opens the full transcript in History", async () => {
    withReview("w-tr", review(60));
    await wrap(<CallReviewPanel callId="w-tr" variant="wizard" />);
    await fireEvent.press(screen.getByTestId("review-details-toggle"));
    await fireEvent.press(screen.getByTestId("review-open-transcript"));
    expect(mockPush).toHaveBeenCalledWith("/history/w-tr");
  });

  it("two columns from 960 px of available width, one below", async () => {
    withReview("w-cols", review(60));
    const view = await wrap(
      <CallReviewPanel callId="w-cols" variant="wizard" layoutWidth={1100} />,
    );
    expect(flat("review-line").flexDirection).toBe("row");
    await view.unmount();
    await wrap(<CallReviewPanel callId="w-cols" variant="wizard" layoutWidth={700} />);
    expect(flat("review-line").flexDirection ?? "column").toBe("column");
  });

  it("the score knob is placed from the reading-start edge (RTL-safe)", async () => {
    withReview("w-rtl", review(60));
    await wrap(<CallReviewPanel callId="w-rtl" variant="wizard" />, "ar");
    await fireEvent.press(screen.getByTestId("review-details-toggle"));
    const track = screen.getByTestId("review-success");
    const knob = track.children[track.children.length - 1] as unknown as {
      props: { style: unknown };
    };
    const style = StyleSheet.flatten(knob.props.style as never) as Record<string, unknown>;
    expect(style.left).toBeUndefined();
    expect(style.marginLeft).toBeUndefined();
    expect(style.marginStart).toBe(-9);
    expect(style.start).toBeDefined();
  });
});

/** FUNC-002: a call without a review says why, from what this computer kept, and never points
 * at "Admin → Keys & providers" (removed in Round 2, D-078; models are AGN's, D-059). */
describe("no review: the reason, not a removed page (FUNC-002)", () => {
  const heard: DeviceEntry[] = [
    { kind: "line", speaker: "customer", text: "We need it next month please", at_ms: 1 },
  ];
  function saved(id: string, transcript: DeviceEntry[], review?: CallReview | null) {
    saveDeviceCall({
      id,
      started_at: 1,
      ended_at: 2,
      title: "",
      mode: "live",
      cards: 0,
      p50_ms: null,
      p95_ms: null,
      transcript,
      ...(review === undefined ? {} : { review }),
    });
  }
  beforeEach(() => {
    mockPush.mockReset();
    setPrefs({ bugReportRequested: false });
  });

  it("the customer was not heard: nothing to score", async () => {
    saved("n-unheard", [{ kind: "line", speaker: "agent", text: "Hello?", at_ms: 1 }], null);
    await wrap(<CallReviewPanel callId="n-unheard" />);
    expect(screen.getByTestId("review-none-unheard")).toHaveTextContent(
      "No review: the customer was not heard on this call, so there was nothing to score.",
    );
    expect(screen.queryByTestId("review-none-report")).toBeNull();
  });

  it("the review failed: says so and offers to report it", async () => {
    saved("n-failed", heard, null);
    await wrap(<CallReviewPanel callId="n-failed" />);
    expect(screen.getByTestId("review-none-failed")).toHaveTextContent(
      /could not review this call\. New calls are reviewed as usual/,
    );
    await fireEvent.press(screen.getByTestId("review-none-report"));
    expect(prefs().bugReportRequested).toBe(true);
    expect(mockPush).toHaveBeenCalledWith("/settings");
  });

  it("no review ran: says it was not reviewed and when calls are", async () => {
    saved("n-notrun", heard);
    await wrap(<CallReviewPanel callId="n-notrun" />);
    expect(screen.getByTestId("review-none-notRun")).toHaveTextContent(
      /not reviewed\. Calls are reviewed right after they end while Call review is on\./,
    );
  });

  it.each(["en", "ar"] as const)("never names Keys & providers (%s)", async (locale) => {
    for (const [id, transcript, r] of [
      [`k-u-${locale}`, [], null],
      [`k-f-${locale}`, heard, null],
      [`k-n-${locale}`, heard, undefined],
    ] as const) {
      saved(id, [...transcript], r);
      const view = await wrap(<CallReviewPanel callId={id} />, locale);
      expect(screen.getByTestId("review-none")).not.toHaveTextContent(
        /Keys & providers|المفاتيح والمزوّد/,
      );
      await view.unmount();
    }
  });
});
