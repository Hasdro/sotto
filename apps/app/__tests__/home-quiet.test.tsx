/** UX2-10 Quiet Home: at most four blocks, five recent calls, and review rows titled by the
 * contact or company and date, never by the call's id. */
import { UIProvider } from "@sotto/ui";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import type { ReactNode } from "react";
import * as ReactNative from "react-native";
import { ReviewQueueCard } from "../features/coach/ReviewQueueCard";
import { HomeScreen } from "../features/home/HomeScreen";
import { LocaleProvider } from "../lib/locale";
import { DEFAULT_PREFS, setPrefs } from "../lib/prefs";
import { RoleProvider, type ViewRole } from "../lib/role";

const CALL_ID = "3f2a9c1e-7b4d-4e8a-9f10-2c6d8e5b1a77";

let mockFeatures: Record<string, { state: string }> = {};
let mockCloud: unknown = { status: "off" };
jest.mock("../lib/useCloud", () => ({ useCloud: () => mockCloud }));
const mockApi = jest.fn();
jest.mock("../lib/cloud", () => ({
  CloudError: class extends Error {},
  cloudActive: () => true,
  cloudApi: (...args: unknown[]) => mockApi(...args),
  cloudOrigin: () => "https://sales.example.com",
  refreshFeatures: jest.fn(),
}));
jest.mock("../features/crm/useZoho", () => ({
  useZoho: () => ({ status: { connected: true } }),
  onReturn: () => () => {},
}));
const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();
jest.mock("../features/crm/api", () => ({
  ...jest.requireActual("../features/crm/api"),
  zohoMeetings: jest.fn(async () => ({
    meetings: [{ id: "m1", title: "Acme renewal", start: inAnHour(), end: inAnHour() }],
    more: false,
    page: 1,
  })),
}));
let mockCalls: unknown[] = [];
jest.mock("../lib/deviceHistory", () => ({
  deviceCalls: () => mockCalls,
  allDeviceCalls: () => mockCalls,
}));
const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  router: { push: (h: string) => mockPush(h) },
  useRouter: () => ({ push: (h: string) => mockPush(h), navigate: (h: string) => mockPush(h) }),
  Link: ({ children }: { children: ReactNode }) => children,
  useLocalSearchParams: () => ({}),
}));

function signedIn(role: ViewRole) {
  mockCloud = {
    status: "signed_in",
    me: {
      user: { id: "u1", name: "Sara Khalil", email: "sara@acme.test", role },
      company: null,
      features: mockFeatures,
    },
    bundle: { playbook: [], stages: {}, providers: {}, stage_slots: {}, scenarios: [] },
  };
}

const call = (i: number, over: Record<string, unknown> = {}) => ({
  id: `c${i}`,
  started_at: Date.now() - (i + 1) * 3_600_000,
  ended_at: Date.now() - (i + 1) * 3_600_000 + 60_000,
  title: `Customer ${i}`,
  cards: 1,
  p95_ms: 900,
  transcript: [],
  ...over,
});

const wrap = (ui: ReactNode, role: ViewRole = "agent") =>
  render(
    <LocaleProvider initial="en">
      <RoleProvider initial={role}>
        <UIProvider direction="ltr">{ui}</UIProvider>
      </RoleProvider>
    </LocaleProvider>,
  );

beforeEach(() => {
  mockApi.mockReset();
  mockApi.mockImplementation(() => new Promise(() => {}));
  mockPush.mockReset();
  mockCalls = [];
  mockFeatures = {
    zoho: { state: "available" },
    call_review: { state: "available" },
    voice_coach: { state: "off_by_org" },
    morning_brief: { state: "off_by_org" },
    email_send: { state: "off_by_org" },
    whatsapp: { state: "off_by_org" },
  };
  // The first-run checklist sits above the blocks until done; these tests start after it.
  setPrefs({ ...DEFAULT_PREFS, audioChecked: true, setupDone: ["zoho", "practice"] });
});

/** The rendered direct children of a host view, by testID. */
function childIds(testID: string): string[] {
  const find = (node: unknown): unknown => {
    if (!node || typeof node !== "object") return null;
    if (Array.isArray(node)) {
      for (const n of node) {
        const hit = find(n);
        if (hit) return hit;
      }
      return null;
    }
    const n = node as { props?: { testID?: string }; children?: unknown[] | null };
    if (n.props?.testID === testID) return n;
    return find(n.children ?? []);
  };
  const host = find(screen.toJSON()) as { children?: { props?: { testID?: string } }[] } | null;
  return (host?.children ?? []).map((c) => c.props?.testID ?? "?");
}

describe("Quiet Home (UX2-10)", () => {
  it("home shows at most four blocks", async () => {
    signedIn("admin");
    mockCalls = [call(0)];
    await wrap(<HomeScreen today={() => <ReactNative.View testID="needs-you" />} />, "admin");
    await waitFor(() => expect(screen.getByTestId("home-next-meeting")).toBeOnTheScreen());
    const blocks = ["home-header", ...childIds("home-blocks")];
    expect(blocks).toEqual(["home-header", "home-next-meeting", "home-needs-slot", "home-recent"]);
    expect(blocks.length).toBeLessThanOrEqual(4);
    for (const gone of [
      "home-stat-calls",
      "home-last-tip",
      "home-company",
      "home-playbook",
      "home-my-questions",
    ])
      expect(screen.queryByTestId(gone)).toBeNull();
    expect(screen.getByTestId("home-start")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("home-next-meeting-prepare"));
  });

  it("recent calls shows at most 5", async () => {
    signedIn("agent");
    mockCalls = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => call(i));
    await wrap(<HomeScreen />);
    const rows = childIds("home-recent").filter((id) => /^home-(last-call|recent-)/.test(id));
    expect(rows).toHaveLength(5);
    expect(screen.getByTestId("home-see-all")).toBeOnTheScreen();
  });

  it("a meeting more than 24 hours away is not shown as the next meeting", async () => {
    const api = jest.requireMock("../features/crm/api") as { zohoMeetings: jest.Mock };
    const later = new Date(Date.now() + 30 * 3_600_000).toISOString();
    api.zohoMeetings.mockResolvedValueOnce({
      meetings: [{ id: "m2", title: "Later", start: later, end: later }],
      more: false,
      page: 1,
    });
    signedIn("agent");
    await wrap(<HomeScreen />);
    await waitFor(() => expect(api.zohoMeetings).toHaveBeenCalled());
    expect(screen.queryByTestId("home-next-meeting")).toBeNull();
  });
});

describe("Needs you rows (UX2-10)", () => {
  const review = {
    id: "rev_1",
    call_id: CALL_ID,
    user_id: "u1",
    call_duration_s: 120,
    status: "pending",
    snoozed_until: null,
    reminded_at: null,
    expires_at: Date.now() + 86_400_000,
    feedback_note: null,
    created_at: Date.parse("2026-12-03T06:00:00Z"),
    updated_at: Date.parse("2026-12-03T06:00:00Z"),
  };

  beforeEach(() => {
    mockApi.mockImplementation(async (path: string) =>
      path === "/api/v1/coach/reviews"
        ? {
            reviews: [review, { ...review, id: "rev_2" }, { ...review, id: "rev_3" }],
            pending_count: 3,
          }
        : { review: { ...review, status: "dismissed" } },
    );
    signedIn("agent");
  });

  it("review row shows contact name, not id", async () => {
    mockCalls = [
      call(0, {
        id: CALL_ID,
        title: "Layla Haddad",
        company: "Gulf Foods",
        started_at: Date.parse("2026-12-03T06:00:00Z"),
      }),
    ];
    await wrap(<ReviewQueueCard />);
    await waitFor(() => expect(screen.getByTestId("review-item-rev_1")).toBeOnTheScreen());
    const row = screen.getByTestId("review-item-rev_1");
    expect(row).toHaveTextContent(/Layla Haddad/);
    expect(row).toHaveTextContent(/3 Dec, 10:00/);
    expect(JSON.stringify(screen.toJSON())).not.toContain(CALL_ID);
    expect(screen.queryByTestId("morning-brief-card")).toBeNull();
    expect(screen.queryByTestId("morning-brief-toggle")).toBeNull();
    expect(mockApi).not.toHaveBeenCalledWith("/api/v1/coach/morning-brief");
  });

  it("a call not on this device reads 'Call review' with its date, never the id", async () => {
    await wrap(<ReviewQueueCard />);
    await waitFor(() => expect(screen.getByTestId("review-item-rev_1")).toBeOnTheScreen());
    expect(screen.getByTestId("review-title-rev_1")).toHaveTextContent(/Call review/);
    expect(JSON.stringify(screen.toJSON())).not.toContain(CALL_ID);
  });

  it("one Review action per row; the ⋯ menu holds the snooze choices and Dismiss", async () => {
    await wrap(<ReviewQueueCard />);
    await waitFor(() => expect(screen.getByTestId("review-item-rev_1")).toBeOnTheScreen());
    expect(screen.queryByTestId("review-dismiss-rev_1")).toBeNull();
    await fireEvent.press(screen.getByTestId("review-more-rev_1"));
    for (const id of ["snooze-1h", "snooze-tomorrow", "snooze-custom", "dismiss"])
      expect(screen.getByTestId(`review-${id}-rev_1`)).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("review-dismiss-rev_1"));
    await waitFor(() =>
      expect(mockApi).toHaveBeenCalledWith(
        "/api/v1/coach/reviews/rev_1/dismiss",
        expect.objectContaining({ method: "POST" }),
      ),
    );
  });

  it("shows at most three rows, reviews before questions", async () => {
    await wrap(
      <ReviewQueueCard
        questions={[{ id: "q1", title: "Do you integrate with SAP?", detail: "Sent" }]}
      />,
    );
    await waitFor(() => expect(screen.getByTestId("review-item-rev_3")).toBeOnTheScreen());
    expect(screen.queryByTestId("needs-question-q1")).toBeNull();
  });
});
