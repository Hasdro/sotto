/** History filters, paging (UX2-06) and row titles (UX2-16). */
import { fireEvent, screen, within } from "@testing-library/react-native";
import { renderRouter } from "expo-router/testing-library";
import RootLayout from "../app/_layout";
import HistoryScreen from "../app/history/index";
import {
  applyFilters,
  DEFAULT_FILTERS,
  PAGE_SIZE,
  paginate,
  parseFilters,
  parsePage,
} from "../features/history/filters";
import type { PastCall } from "../features/history/mock";

const NOW = Date.parse("2026-12-04T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

function past(id: string, over: Partial<PastCall> = {}): PastCall {
  return {
    id,
    customer: "",
    company: "",
    startedAt: new Date(NOW - DAY).toISOString(),
    minutes: 3,
    outcome: "live",
    transcript: [],
    cards: [],
    cardCount: 1,
    source: "computer",
    ...over,
  };
}

describe("history filters (pure)", () => {
  it("pages 10 at a time and clamps the page", () => {
    const calls = Array.from({ length: 47 }, (_, i) => i);
    expect(PAGE_SIZE).toBe(10);
    const p2 = paginate(calls, 2);
    expect(p2.items).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    expect([p2.from, p2.to, p2.total, p2.pageCount]).toEqual([11, 20, 47, 5]);
    expect(paginate(calls, 9).page).toBe(5);
    expect(paginate(calls, 5).items).toHaveLength(7);
    expect(paginate([], 3)).toMatchObject({ page: 1, pageCount: 1, from: 0, to: 0, total: 0 });
  });

  it("filters by date, source, result and review score", () => {
    const calls = [
      past("today", { startedAt: new Date(NOW - 60_000).toISOString(), success: 85 }),
      past("week", { startedAt: new Date(NOW - 5 * DAY).toISOString(), source: "mic" }),
      past("month", { startedAt: new Date(NOW - 20 * DAY).toISOString(), cardCount: 0 }),
      past("old", { startedAt: new Date(NOW - 90 * DAY).toISOString(), success: 30 }),
      past("drill", { outcome: "practice", source: "computer", success: 60 }),
      past("zoom", { source: "zoom" }),
      past("pbx", { source: "3cx" }),
      past("meet", { source: "meet" }),
    ];
    const ids = (f: Partial<typeof DEFAULT_FILTERS>) =>
      applyFilters(calls, { ...DEFAULT_FILTERS, ...f }, NOW).map((c) => c.id);
    expect(ids({})).toHaveLength(calls.length);
    expect(ids({ date: "7d" })).not.toContain("month");
    expect(ids({ date: "30d" })).toContain("month");
    expect(ids({ date: "30d" })).not.toContain("old");
    expect(ids({ source: "mic" })).toEqual(["week"]);
    expect(ids({ source: "practice" })).toEqual(["drill"]);
    expect(ids({ source: "phone" })).toEqual(["pbx"]);
    expect(ids({ source: "browser" })).toEqual(["meet"]);
    expect(ids({ source: "computer" })).toEqual(["today", "month", "old", "zoom"]);
    expect(ids({ result: "none" })).toEqual(["month"]);
    expect(ids({ score: "80" })).toEqual(["today"]);
    expect(ids({ score: "50" })).toEqual(["drill"]);
    expect(ids({ score: "low" })).toEqual(["old"]);
    expect(ids({ score: "none" })).not.toContain("today");
  });

  it("reads filters and page from the URL query, ignoring bad values", () => {
    expect(parseFilters({ date: "7d", source: "mic", result: "x", score: ["80"] })).toEqual({
      date: "7d",
      source: "mic",
      result: "all",
      score: "80",
    });
    expect(parsePage("2")).toBe(2);
    expect(parsePage("0")).toBe(1);
    expect(parsePage("abc")).toBe(1);
    expect(parsePage(undefined)).toBe(1);
  });
});

type Summary = {
  id: string;
  started_at: number;
  ended_at: number;
  title: string;
  mode: "fake" | "live";
  cards: number;
  p50_ms: null;
  p95_ms: null;
  source?: string;
  company?: string;
  review?: { success: number };
};

function summary(i: number, over: Partial<Summary> = {}): Summary {
  const started = NOW - i * 60 * 60 * 1000;
  return {
    id: `c-${i}`,
    started_at: started,
    ended_at: started + 120_000,
    title: "",
    mode: "live",
    cards: 2,
    p50_ms: null,
    p95_ms: null,
    source: i % 3 === 0 ? "mic" : "computer",
    ...over,
  };
}

function serve(calls: Summary[]) {
  globalThis.fetch = jest.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ calls }),
  })) as unknown as typeof fetch;
}

const routes = { _layout: RootLayout, "history/index": HistoryScreen };
const rows = () => screen.queryAllByTestId(/^history-row-c-/);

describe("history screen (UX2-06)", () => {
  it("shows 10 calls per page", async () => {
    serve(Array.from({ length: 23 }, (_, i) => summary(i)));
    const r = await renderRouter(routes, { initialUrl: "/history" });
    await screen.findByTestId("history-filters");
    expect(screen.queryByText("Your recent calls with their transcripts and cards.")).toBeNull();
    expect(rows()).toHaveLength(10);
    expect(screen.getByTestId("history-count")).toHaveTextContent("Showing 1–10 of 23 calls");
    expect(screen.getByTestId("history-pager-label")).toHaveTextContent("Page 1 of 3");
    await fireEvent.press(screen.getByTestId("history-pager-next"));
    expect(rows()).toHaveLength(10);
    expect(screen.getByTestId("history-count")).toHaveTextContent("Showing 11–20 of 23 calls");
    expect(screen.getByTestId("history-row-c-10")).toBeOnTheScreen();
    expect(r.getSearchParams()).toEqual({ page: "2" });
    await fireEvent.press(screen.getByTestId("history-pager-next"));
    expect(rows()).toHaveLength(3);
  });

  it("changing a filter returns to page 1", async () => {
    serve(Array.from({ length: 30 }, (_, i) => summary(i)));
    const r = await renderRouter(routes, { initialUrl: "/history?page=2" });
    await screen.findByTestId("history-filters");
    expect(screen.getByTestId("history-pager-label")).toHaveTextContent("Page 2 of 3");
    await fireEvent.press(screen.getByTestId("history-filters-source-trigger"));
    await fireEvent.press(screen.getByTestId("history-filters-source-mic"));
    expect(r.getSearchParams()).toEqual({ source: "mic" });
    // 10 of the 30 calls are microphone calls: one page, so no pager.
    expect(rows()).toHaveLength(10);
    expect(screen.getByTestId("history-count")).toHaveTextContent("Showing 1–10 of 10 calls");
    expect(screen.queryByTestId("history-pager")).toBeNull();
  });

  it("keeps the filters from the URL and offers Clear filters when nothing matches", async () => {
    serve(Array.from({ length: 5 }, (_, i) => summary(i)));
    const r = await renderRouter(routes, { initialUrl: "/history?result=none" });
    expect(await screen.findByText("No calls match these filters")).toBeOnTheScreen();
    expect(rows()).toHaveLength(0);
    await fireEvent.press(within(screen.getByTestId("history-empty")).getByText("Clear filters"));
    expect(rows()).toHaveLength(5);
    expect(r.getSearchParams()).toEqual({});
  });
});

describe("history rows (UX2-16)", () => {
  it("row title uses the contact or company when known", async () => {
    serve([
      summary(1, { title: "Desmond Lee", company: "Acme Trading" }),
      summary(2, { title: "", company: "Gulf Ports" }),
      summary(3, { title: "Call 11/14/2026, 9:46:45 AM" }),
    ]);
    await renderRouter(routes, { initialUrl: "/history" });
    expect(await screen.findByTestId("history-row-title-c-1")).toHaveTextContent("Desmond Lee");
    expect(screen.getByTestId("history-row-title-c-2")).toHaveTextContent("Gulf Ports");
    // No contact and no company: the time-of-day title (09:00 UTC is 13:00 in Dubai).
    expect(screen.getByTestId("history-row-title-c-3")).toHaveTextContent("Afternoon call");
  });

  it("only practice calls carry a badge", async () => {
    serve([summary(1), summary(2, { mode: "fake", source: "practice" })]);
    await renderRouter(routes, { initialUrl: "/history" });
    const live = await screen.findByTestId("history-row-c-1");
    expect(within(live).queryByText("Live call")).toBeNull();
    expect(screen.queryByTestId("history-badge-c-1")).toBeNull();
    expect(screen.getByTestId("history-badge-c-2")).toHaveTextContent("Practice call");
    // The source icon and the chance meter stay.
    expect(within(live).getByLabelText("Computer sound")).toBeOnTheScreen();
  });
});
