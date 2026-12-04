import { UIProvider } from "@sotto/ui";
import { fireEvent, render, waitFor } from "@testing-library/react-native";
import type { ReactElement } from "react";

const mockPush = jest.fn();
const mockCloudApi = jest.fn();

let mockLocale: "en" | "ar" = "en";
let mockScheme: "light" | "dark" = "light";
let mockViewportWidth = 1280;
let mockFeatureState: { state: string; reason?: string } = { state: "available" };
let mockRole: "admin" | "manager" | "agent" = "manager";

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn() }),
}));

jest.mock("react-native", () => {
  const rn = jest.requireActual("react-native");
  rn.useWindowDimensions = () => ({
    width: mockViewportWidth,
    height: 800,
    scale: 1,
    fontScale: 1,
  });
  return rn;
});

jest.mock("../lib/locale", () => {
  const i18n = jest.requireActual("../lib/i18n");
  return {
    useI18n: () => ({
      locale: mockLocale,
      direction: mockLocale === "ar" ? "rtl" : "ltr",
      t: (key: string, vars?: Record<string, string | number>) => i18n.t(key, mockLocale, vars),
      setLocale: jest.fn(),
    }),
  };
});

jest.mock("../lib/cloud", () => {
  const actual = jest.requireActual("../lib/cloud");
  return {
    ...actual,
    cloudActive: () => true,
    cloudApi: (...args: unknown[]) => mockCloudApi(...args),
    sampleDataAllowed: () => false,
  };
});

jest.mock("../lib/role", () => {
  const actual = jest.requireActual("../lib/role");
  return {
    ...actual,
    useRole: () => mockRole,
  };
});

jest.mock("../components/FeatureGate", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    useFeature: () => mockFeatureState,
    FeatureGate: ({ children }: { children: ReactElement }) =>
      mockFeatureState.state === "available"
        ? children
        : React.createElement(View, { testID: "intel-feature-off" }),
  };
});

import { type IntelligenceResponse, intelligenceApi } from "../features/intelligence/api";
import { PatternsTab as IntelligenceScreen } from "../features/intelligence/PatternsTab";
import { CloudError } from "../lib/cloud";

function renderEl(el: ReactElement) {
  return render(
    <UIProvider scheme={mockScheme} direction={mockLocale === "ar" ? "rtl" : "ltr"}>
      {el}
    </UIProvider>,
  );
}

function makePayload(includeEarly = false): IntelligenceResponse {
  return {
    days: 30,
    min_calls: 3,
    min_confidence: 0.6,
    include_early: includeEarly,
    ranking: false,
    summary: {
      confirmed_trends_count: 4,
      early_signals_count: 1,
      objections_count: 1,
      recurring_questions_count: 2,
      playbook_gaps_count: 1,
      missed_opportunities_count: 1,
      calls_analyzed: 12,
    },
    objections: [
      {
        id: "obj-1",
        kind: "objection",
        topic_key: "pricing_tier",
        canonical_title: "Annual contract too rigid",
        sample_phrases: ["Can we start quarterly instead of yearly?"],
        calls_count: 5,
        distinct_agents_count: 3,
        confidence_avg: 0.88,
        confidence_max: 0.94,
        confirmed_count: 3,
        verified: true,
        signal_type: "verified",
        linked_playbook_id: null,
        covered_in_playbook: false,
        status: "open",
        is_early_signal: false,
        first_seen_at: 1700000000,
        last_seen_at: 1700050000,
      },
    ],
    missed_opportunities: [
      {
        id: "miss-1",
        kind: "missed_opportunity",
        topic_key: "unasked_timeline",
        canonical_title: "Unasked Timeline",
        sample_phrases: ["Buyer mentioned Q3 budget without follow-up date check"],
        calls_count: 4,
        distinct_agents_count: 2,
        confidence_avg: 0.81,
        confidence_max: 0.86,
        confirmed_count: 2,
        verified: true,
        signal_type: "verified",
        linked_playbook_id: null,
        covered_in_playbook: false,
        status: "open",
        is_early_signal: false,
        first_seen_at: 1700000000,
        last_seen_at: 1700050000,
      },
    ],
    recurring_questions: [
      {
        id: "rq-1",
        kind: "recurring_question",
        topic_key: "soc2_report",
        canonical_title: "Do you have SOC2 Type II?",
        sample_phrases: ["Security asked for SOC2 report"],
        calls_count: 6,
        distinct_agents_count: 4,
        confidence_avg: 0.9,
        confidence_max: 0.95,
        confirmed_count: 5,
        verified: true,
        signal_type: "verified",
        linked_playbook_id: "pb-soc2",
        covered_in_playbook: true,
        status: "covered",
        is_early_signal: false,
        first_seen_at: 1700000000,
        last_seen_at: 1700050000,
      },
      {
        id: "rq-2",
        kind: "recurring_question",
        topic_key: "erp_sync",
        canonical_title: "Does it sync with Odoo?",
        sample_phrases: ["Need two-way Odoo sync"],
        calls_count: 4,
        distinct_agents_count: 2,
        confidence_avg: 0.72,
        confidence_max: 0.8,
        confirmed_count: 0,
        verified: false,
        signal_type: "inference",
        linked_playbook_id: null,
        covered_in_playbook: false,
        status: "open",
        is_early_signal: false,
        first_seen_at: 1700000000,
        last_seen_at: 1700050000,
      },
    ],
    playbook_gaps: [
      {
        id: "gap-1",
        kind: "playbook_gap",
        topic_key: "sap_connector",
        canonical_title: "SAP B1 connector SLA",
        sample_phrases: ["What is the SLA on SAP B1 sync?"],
        calls_count: 4,
        distinct_agents_count: 2,
        confidence_avg: 0.87,
        confidence_max: 0.91,
        confirmed_count: 2,
        verified: true,
        signal_type: "verified",
        linked_playbook_id: null,
        covered_in_playbook: false,
        status: "open",
        is_early_signal: false,
        first_seen_at: 1700000000,
        last_seen_at: 1700050000,
      },
    ],
    early_signals: includeEarly
      ? [
          {
            id: "early-1",
            kind: "playbook_gap",
            topic_key: "arabic_invoice",
            canonical_title: "ZATCA Phase 2 e-invoicing",
            sample_phrases: ["Does it issue ZATCA XML?"],
            calls_count: 2,
            distinct_agents_count: 1,
            confidence_avg: 0.68,
            confidence_max: 0.7,
            confirmed_count: 0,
            verified: false,
            signal_type: "inference",
            linked_playbook_id: null,
            covered_in_playbook: false,
            status: "open",
            is_early_signal: true,
            first_seen_at: 1700000000,
            last_seen_at: 1700050000,
          },
        ]
      : [],
  };
}

describe("Company Intelligence Dashboard (/intelligence)", () => {
  beforeEach(() => {
    mockLocale = "en";
    mockScheme = "light";
    mockViewportWidth = 1280;
    mockFeatureState = { state: "available" };
    mockRole = "manager";
    mockPush.mockClear();
    mockCloudApi.mockReset();
  });

  it("renders all 4 intelligence sections, confidence/coverage badges, and no per-rep rankings", async () => {
    mockCloudApi.mockResolvedValue(makePayload(false));

    const ui = await renderEl(<IntelligenceScreen />);
    await waitFor(() => {
      expect(ui.getByText("Annual contract too rigid")).toBeTruthy();
    });

    expect(ui.getByTestId("intel-section-objections")).toBeTruthy();
    expect(ui.getByTestId("intel-section-missed")).toBeTruthy();
    expect(ui.getByTestId("intel-section-questions")).toBeTruthy();
    expect(ui.getByTestId("intel-section-gaps")).toBeTruthy();

    expect(ui.getByText("Unasked Timeline")).toBeTruthy();
    expect(ui.getByText("Do you have SOC2 Type II?")).toBeTruthy();
    expect(ui.getByText("Does it sync with Odoo?")).toBeTruthy();
    expect(ui.getByText("SAP B1 connector SLA")).toBeTruthy();

    expect(ui.getByText(/Covered in Playbook/)).toBeTruthy();
    expect(ui.getAllByText(/Uncovered/).length).toBeGreaterThanOrEqual(1);
    expect(ui.getAllByText(/High confidence/).length).toBeGreaterThanOrEqual(1);
    expect(ui.getAllByText(/Early AI inference/).length).toBeGreaterThanOrEqual(1);
    expect(ui.queryByText("ZATCA Phase 2 e-invoicing")).toBeNull();
    expect(ui.queryByText(/leaderboard|top reps/i)).toBeNull();
    expect(ui.getByText(/no individual rep scores or rankings/i)).toBeTruthy();
  });

  it("toggles include_early=true to show early < 3 calls signals cleanly separated", async () => {
    mockCloudApi.mockImplementation(async (path: string) => {
      const early = path.includes("include_early=true");
      return makePayload(early);
    });

    const ui = await renderEl(<IntelligenceScreen />);
    await waitFor(() => expect(ui.getByTestId("intel-early-toggle")).toBeTruthy());

    await fireEvent(ui.getByTestId("intel-early-toggle"), "valueChange", true);
    await waitFor(() => {
      expect(mockCloudApi).toHaveBeenCalledWith(expect.stringContaining("include_early=true"));
      expect(ui.getByTestId("intel-section-early")).toBeTruthy();
      expect(ui.getByText("ZATCA Phase 2 e-invoicing")).toBeTruthy();
    });
  });

  it("supports 1-click Add to Playbook modal and Dismiss action on playbook gaps", async () => {
    let dismissed = false;
    let added = false;
    mockCloudApi.mockImplementation(
      async (path: string, init?: { method?: string; body?: unknown }) => {
        if (
          path.startsWith("/api/v1/intelligence/clusters/gap-1/add-to-playbook") &&
          init?.method === "POST"
        ) {
          added = true;
          return { cluster_id: "gap-1", playbook_id: "pb-new", status: "added" };
        }
        if (
          path.startsWith("/api/v1/intelligence/clusters/obj-1/add-to-playbook") &&
          init?.method === "POST"
        ) {
          return { cluster_id: "obj-1", playbook_id: "pb-obj", status: "added" };
        }
        if (
          path.startsWith("/api/v1/intelligence/clusters/gap-1/dismiss") &&
          init?.method === "POST"
        ) {
          dismissed = true;
          return { cluster_id: "gap-1", status: "dismissed" };
        }
        const data = makePayload(false);
        const firstGap = data.playbook_gaps[0];
        if (added && firstGap) {
          data.playbook_gaps[0] = {
            ...firstGap,
            covered_in_playbook: true,
            linked_playbook_id: "pb-new",
            status: "covered",
          };
        }
        if (dismissed) {
          data.playbook_gaps = [];
        }
        return data;
      },
    );

    const ui = await renderEl(<IntelligenceScreen />);
    await waitFor(() => expect(ui.getByTestId("intel-add-gap-1")).toBeTruthy());

    await fireEvent.press(ui.getByTestId("intel-add-gap-1"));
    await waitFor(() => expect(ui.getByTestId("intel-add-sheet")).toBeTruthy());

    await fireEvent.changeText(
      ui.getByTestId("intel-add-answer"),
      "Standard SAP B1 sync runs every 15 minutes with 99.9% SLA.",
    );
    await fireEvent.press(ui.getByTestId("intel-add-submit"));

    await waitFor(() => {
      expect(mockCloudApi).toHaveBeenCalledWith(
        "/api/v1/intelligence/clusters/gap-1/add-to-playbook",
        expect.objectContaining({
          method: "POST",
          body: expect.objectContaining({
            question: "SAP B1 connector SLA",
            answer: "Standard SAP B1 sync runs every 15 minutes with 99.9% SLA.",
            kind: "faq",
          }),
        }),
      );
    });

    await fireEvent.press(ui.getByTestId("intel-add-obj-1"));
    await waitFor(() => expect(ui.getByTestId("intel-add-sheet")).toBeTruthy());
    await fireEvent.changeText(
      ui.getByTestId("intel-add-answer"),
      "Offer the quarterly pilot before annual commitment.",
    );
    await fireEvent.press(ui.getByTestId("intel-add-submit"));
    await waitFor(() => {
      expect(mockCloudApi).toHaveBeenCalledWith(
        "/api/v1/intelligence/clusters/obj-1/add-to-playbook",
        expect.objectContaining({
          method: "POST",
          body: expect.objectContaining({ kind: "objection" }),
        }),
      );
    });

    await fireEvent.press(ui.getByTestId("intel-dismiss-gap-1"));
    await waitFor(() => {
      expect(mockCloudApi).toHaveBeenCalledWith(
        "/api/v1/intelligence/clusters/gap-1/dismiss",
        expect.objectContaining({ method: "POST" }),
      );
      expect(ui.queryByText("SAP B1 connector SLA")).toBeNull();
    });
  });

  it("blocks agent role / missing company_intelligence permission and renders Arabic dark 390px cleanly", async () => {
    mockRole = "agent";
    mockFeatureState = { state: "no_permission" };
    const blocked = await renderEl(<IntelligenceScreen />);
    expect(blocked.getByTestId("intel-feature-off")).toBeTruthy();

    mockRole = "admin";
    mockFeatureState = { state: "available" };
    mockLocale = "ar";
    mockScheme = "dark";
    mockViewportWidth = 390;
    mockCloudApi.mockResolvedValue(makePayload(false));

    const ar = await renderEl(<IntelligenceScreen />);
    await waitFor(() => {
      // UX2-08: the page title is Insights' now; the tab opens with its Arabic summary line.
      expect(ar.getByText(/^ملخص موحّد/)).toBeTruthy();
      expect(ar.getByText(/أكثر الاعتراضات شيوعاً/)).toBeTruthy();
    });
  });

  it("renders loading spinner, fetch error, empty state, and validates 40-word & server errors", async () => {
    let resolveFetch!: (val: IntelligenceResponse) => void;
    mockCloudApi.mockImplementationOnce(
      () =>
        new Promise<IntelligenceResponse>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    const loadingUi = await renderEl(<IntelligenceScreen />);
    expect(loadingUi.getByTestId("intel-loading")).toBeTruthy();
    resolveFetch({
      ...makePayload(false),
      objections: [],
      missed_opportunities: [],
      recurring_questions: [],
      playbook_gaps: [],
      early_signals: [],
    });
    await waitFor(() => expect(loadingUi.getByTestId("intel-empty")).toBeTruthy());

    mockCloudApi.mockRejectedValueOnce(new Error("network down"));
    const errUi = await renderEl(<IntelligenceScreen />);
    await waitFor(() => expect(errUi.getByTestId("intel-error")).toBeTruthy());

    mockCloudApi.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path.includes("/add-to-playbook") && init?.method === "POST") {
        throw new CloudError(400, "invalid_body", "Answer already exists in playbook");
      }
      if (path.includes("/dismiss") && init?.method === "POST") {
        throw new CloudError(500, "server_error", "Dismiss temporarily failed");
      }
      return makePayload(false);
    });

    const ui = await renderEl(<IntelligenceScreen />);
    await waitFor(() => expect(ui.getByTestId("intel-add-gap-1")).toBeTruthy());

    await fireEvent.press(ui.getByTestId("intel-add-gap-1"));
    await fireEvent.press(ui.getByTestId("intel-add-submit"));
    expect(ui.getByTestId("intel-sheet-error").props.children).toMatch(/Enter an approved answer/);

    const fortyOneWords = Array.from({ length: 41 }, (_, i) => `word${i}`).join(" ");
    await fireEvent.changeText(ui.getByTestId("intel-add-answer"), fortyOneWords);
    await fireEvent.press(ui.getByTestId("intel-add-submit"));
    expect(ui.getByTestId("intel-sheet-error").props.children).toMatch(/40 words/);

    await fireEvent.changeText(ui.getByTestId("intel-add-answer"), "Short valid answer.");
    await fireEvent.press(ui.getByTestId("intel-add-submit"));
    await waitFor(() => {
      expect(ui.getByTestId("intel-sheet-error").props.children).toBe(
        "Answer already exists in playbook",
      );
    });

    await fireEvent.press(ui.getByTestId("intel-dismiss-gap-1"));
    await waitFor(() => {
      expect(ui.getByTestId("intel-action-error").props.children).toBe(
        "Dismiss temporarily failed",
      );
    });
  });

  it("derives modeForKind for objection early_signals and passes minCalls/minConfidence params", async () => {
    const payload = makePayload(true);
    const firstEarly = payload.early_signals[0];
    if (!firstEarly) throw new Error("expected fixture early_signals[0]");
    payload.early_signals = [
      {
        ...firstEarly,
        id: "early-obj-1",
        kind: "objection",
        canonical_title: "Multi-region latency worry",
      },
    ];
    mockCloudApi.mockResolvedValue(payload);

    await intelligenceApi.fetch({
      days: 30,
      includeEarly: false,
      minCalls: 4,
      minConfidence: 0.75,
    });
    expect(mockCloudApi).toHaveBeenCalledWith(
      "/api/v1/intelligence?days=30&include_early=false&min_calls=4&min_confidence=0.75",
    );

    const ui = await renderEl(<IntelligenceScreen />);
    await waitFor(() => expect(ui.getByTestId("intel-early-toggle")).toBeTruthy());
    await fireEvent(ui.getByTestId("intel-early-toggle"), "valueChange", true);
    await waitFor(() => {
      expect(ui.getByText("Multi-region latency worry")).toBeTruthy();
      expect(ui.getByTestId("intel-add-early-obj-1")).toBeTruthy();
    });
  });
});
