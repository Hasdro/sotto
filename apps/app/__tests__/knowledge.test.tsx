import { UIProvider } from "@sotto/ui";
import { fireEvent, render, waitFor } from "@testing-library/react-native";
import type { ReactElement } from "react";

const mockPush = jest.fn();
const mockRefreshCloud = jest.fn(async () => undefined);
const mockCloudApi = jest.fn();
const mockBootstrapMaterial = jest.fn();
const mockBuildRuntime = jest.fn();

let mockScheme: "light" | "dark" = "light";
let mockLocale: "en" | "ar" = "en";
let mockViewportWidth = 1280;

function makeMockCloudState() {
  return {
    status: "signed_in" as const,
    me: {
      user: {
        id: "u1",
        email: "admin@acme.com",
        name: "Admin",
        role: "admin" as "admin" | "agent",
      },
      company: {
        id: "c1",
        name: "Acme",
        plan: "pro",
        status: "active" as const,
        days_left: null,
        seats: 10,
        seats_used: 3,
        minutes_month: 1000,
        minutes_used: 100,
        can_call: true,
        blocked_reason: null,
      },
      features: {
        ai_knowledge: { state: "available" as string },
        playbook_bootstrap: { state: "available" as string },
      },
    },
    bundle: {
      user: { id: "u1", email: "admin@acme.com", name: "Admin", role: "admin" as const },
      company: {
        id: "c1",
        name: "Acme",
        context: "",
        ai_knowledge: true,
        company_dna: "",
        dna_fields: {
          product_offer: "",
          target_buyer_icp: "",
          differentiators_proof: "",
          pricing_terms_bounds: "",
          never_promise_rules: "",
          default_call_goal: "",
          legacy_migrated_context: "",
        },
      },
      providers: [{ id: "openai", enabled: true }],
      routing: { live_suggest: "openai:gpt-4o-mini", summary: "openai:gpt-4o-mini" },
      features: { ai_knowledge: true, playbook_bootstrap: true },
      prompts: {
        company_dna_draft: {
          name: "company_dna_draft",
          version: "1",
          body: "Draft structured Company Sales DNA JSON from {{bootstrap.source}} for {{company.name}}: {{bootstrap.material}}",
        },
      },
    },
  };
}

let mockCloudState = makeMockCloudState();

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

jest.mock("@sotto/engine", () => {
  const actual = jest.requireActual("@sotto/engine");
  return {
    ...actual,
    buildRuntime: (...args: unknown[]) => mockBuildRuntime(...args),
  };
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
    cloudState: () => mockCloudState,
    subscribeCloud: () => () => undefined,
    cloudApi: (...args: unknown[]) => mockCloudApi(...args),
    refreshCloud: () => mockRefreshCloud(),
  };
});

jest.mock("../lib/useCloud", () => ({
  useCloud: () => mockCloudState,
}));

jest.mock("../features/bootstrap/api", () => ({
  bootstrapApi: {
    material: (...args: unknown[]) => mockBootstrapMaterial(...args),
  },
}));

import { Knowledge } from "../features/settings/Knowledge";
import { CloudError } from "../lib/cloud";

function renderEl(el: ReactElement) {
  return render(
    <UIProvider scheme={mockScheme} direction={mockLocale === "ar" ? "rtl" : "ltr"}>
      {el}
    </UIProvider>,
  );
}

const EMPTY_DNA = {
  product_offer: "",
  target_buyer_icp: "",
  differentiators_proof: "",
  pricing_terms_bounds: "",
  never_promise_rules: "",
  default_call_goal: "",
  legacy_migrated_context: "",
};

function makeDnaResponse(overrides: Partial<typeof EMPTY_DNA> = {}) {
  const fields = { ...EMPTY_DNA, ...overrides };
  return {
    ...fields,
    dna_fields: fields,
    dna: "Company DNA",
    ai_knowledge: true,
    ai_knowledge_state: "on",
  };
}

describe("Knowledge (Admin Company Sales DNA)", () => {
  beforeEach(() => {
    mockScheme = "light";
    mockLocale = "en";
    mockViewportWidth = 1280;
    mockPush.mockClear();
    mockRefreshCloud.mockClear();
    mockCloudApi.mockReset();
    mockBootstrapMaterial.mockReset();
    mockBuildRuntime.mockReset();
    mockCloudState = makeMockCloudState();
  });

  it("loads structured DNA fields, shows verified-proof hint, and saves PUT /api/v1/company/dna", async () => {
    mockCloudApi.mockImplementation(
      async (path: string, init?: { method?: string; body?: unknown }) => {
        if (path === "/api/v1/company/dna" && (!init?.method || init.method === "GET")) {
          return makeDnaResponse({
            product_offer: "Managed payroll software for SMBs",
            target_buyer_icp: "Finance directors at 20-200 seat teams",
            differentiators_proof: "99.98% uptime audited in 2025",
            pricing_terms_bounds: "$12/seat/mo, max 10% annual discount",
            never_promise_rules: "Never promise custom ERP builds without engineering sign-off",
            default_call_goal: "Book a 20-minute payroll walkthrough",
          });
        }
        if (path === "/api/v1/company/dna" && init?.method === "PUT") {
          return makeDnaResponse(init.body as Partial<typeof EMPTY_DNA>);
        }
        return {};
      },
    );

    const ui = await renderEl(<Knowledge />);
    await waitFor(() => {
      expect(ui.getByDisplayValue("Managed payroll software for SMBs")).toBeTruthy();
    });

    expect(ui.getByText(/What we sell/)).toBeTruthy();
    expect(ui.getByText(/Ideal customer/)).toBeTruthy();
    expect(ui.getByText(/Differentiators & verified proof/)).toBeTruthy();
    expect(ui.getByText(/Only state verified facts/)).toBeTruthy();
    expect(ui.getByText(/Pricing, plans & negotiation bounds/)).toBeTruthy();
    expect(ui.getByText(/Hard 'Never promise' boundaries/)).toBeTruthy();
    expect(ui.getByText(/Default call goal/)).toBeTruthy();
    expect(ui.queryByTestId("dna-legacy-banner")).toBeNull();

    await fireEvent.changeText(
      ui.getByTestId("dna-field-product_offer"),
      "Managed payroll & tax compliance suite",
    );

    await fireEvent.press(ui.getByTestId("dna-save"));

    await waitFor(() => {
      expect(mockCloudApi).toHaveBeenCalledWith(
        "/api/v1/company/dna",
        expect.objectContaining({
          method: "PUT",
          body: expect.objectContaining({
            product_offer: "Managed payroll & tax compliance suite",
            never_promise_rules: "Never promise custom ERP builds without engineering sign-off",
            default_call_goal: "Book a 20-minute payroll walkthrough",
          }),
        }),
      );
    });
    expect(mockRefreshCloud).toHaveBeenCalled();
  });

  it("renders editable legacy_migrated_context banner and lets admin clear and save it", async () => {
    mockCloudApi.mockImplementation(
      async (path: string, init?: { method?: string; body?: unknown }) => {
        if (path === "/api/v1/company/dna" && (!init?.method || init.method === "GET")) {
          return makeDnaResponse({
            product_offer: "CRM suite",
            legacy_migrated_context: "Old freeform note: mention SOC2 and 14-day pilot.",
          });
        }
        if (path === "/api/v1/company/dna" && init?.method === "PUT") {
          return makeDnaResponse(init.body as Partial<typeof EMPTY_DNA>);
        }
        return {};
      },
    );

    const ui = await renderEl(<Knowledge />);
    await waitFor(() => {
      expect(ui.getByTestId("dna-legacy-banner")).toBeTruthy();
    });
    expect(ui.getByDisplayValue("Old freeform note: mention SOC2 and 14-day pilot.")).toBeTruthy();

    await fireEvent.press(ui.getByTestId("dna-legacy-clear"));
    expect(ui.queryByTestId("dna-legacy-banner")).toBeNull();

    await fireEvent.press(ui.getByTestId("dna-save"));
    await waitFor(() => {
      expect(mockCloudApi).toHaveBeenCalledWith(
        "/api/v1/company/dna",
        expect.objectContaining({
          method: "PUT",
          body: expect.objectContaining({ legacy_migrated_context: "" }),
        }),
      );
    });
  });

  it("previews website/pasted pitch auto-fill before saving PUT /api/v1/company/dna", async () => {
    mockCloudApi.mockImplementation(
      async (path: string, init?: { method?: string; body?: unknown }) => {
        if (path === "/api/v1/company/dna" && (!init?.method || init.method === "GET")) {
          return makeDnaResponse();
        }
        if (path === "/api/v1/company/dna" && init?.method === "PUT") {
          return makeDnaResponse(init.body as Partial<typeof EMPTY_DNA>);
        }
        return {};
      },
    );
    mockBootstrapMaterial.mockResolvedValue({
      source: "website",
      url: "https://acme.example",
      text: "Acme automates fleet maintenance. Starting at $99/mo. Never promise hardware.",
    });
    mockBuildRuntime.mockResolvedValue({
      router: {
        stream: async function* () {
          yield JSON.stringify({
            product_offer: "Fleet maintenance automation SaaS",
            target_buyer_icp: "Fleet operations managers",
            differentiators_proof: "",
            pricing_terms_bounds: "Starting at $99/mo",
            never_promise_rules: "Never promise hardware",
            default_call_goal: "Book a live fleet audit",
          });
        },
      },
    });

    const ui = await renderEl(<Knowledge />);
    await waitFor(() => expect(ui.getByTestId("dna-autofill-open")).toBeTruthy());

    await fireEvent.press(ui.getByTestId("dna-autofill-open"));
    await waitFor(() => expect(ui.getByTestId("dna-autofill-sheet")).toBeTruthy());

    await fireEvent.changeText(ui.getByTestId("dna-autofill-url"), "https://acme.example");
    await fireEvent.press(ui.getByTestId("dna-autofill-generate"));

    await waitFor(() => {
      expect(ui.getByTestId("dna-autofill-preview")).toBeTruthy();
      expect(ui.getByText(/Fleet maintenance automation SaaS/)).toBeTruthy();
    });

    // Must NOT save automatically before Admin explicitly confirms
    expect(
      mockCloudApi.mock.calls.filter(
        ([path, init]) =>
          path === "/api/v1/company/dna" && (init as { method?: string })?.method === "PUT",
      ),
    ).toHaveLength(0);

    await fireEvent.press(ui.getByTestId("dna-autofill-apply"));
    expect(ui.getByDisplayValue("Fleet maintenance automation SaaS")).toBeTruthy();
    expect(
      mockCloudApi.mock.calls.filter(
        ([path, init]) =>
          path === "/api/v1/company/dna" && (init as { method?: string })?.method === "PUT",
      ),
    ).toHaveLength(0);

    await fireEvent.press(ui.getByTestId("dna-save"));
    await waitFor(() => {
      expect(mockCloudApi).toHaveBeenCalledWith(
        "/api/v1/company/dna",
        expect.objectContaining({
          method: "PUT",
          body: expect.objectContaining({
            product_offer: "Fleet maintenance automation SaaS",
            pricing_terms_bounds: "Starting at $99/mo",
          }),
        }),
      );
    });
  });

  it("renders cleanly in Arabic dark mobile (390px) mode", async () => {
    mockLocale = "ar";
    mockScheme = "dark";
    mockViewportWidth = 390;
    mockCloudApi.mockResolvedValue(makeDnaResponse({ product_offer: "نظام الفوترة" }));

    const ui = await renderEl(<Knowledge />);
    await waitFor(() => {
      expect(ui.getByDisplayValue("نظام الفوترة")).toBeTruthy();
    });
    expect(ui.getByText(/ماذا نبيع/)).toBeTruthy();
    expect(ui.getByText(/اذكر حقائق موثّقة فقط/)).toBeTruthy();
  });

  it("supports pasted pitch auto-fill fallback preview without overwriting fields on locale toggle", async () => {
    mockCloudApi.mockResolvedValue(makeDnaResponse({ product_offer: "Original offer" }));
    mockBuildRuntime.mockRejectedValue(new Error("offline model"));

    const ui = await renderEl(<Knowledge />);
    await waitFor(() => {
      expect(ui.getByDisplayValue("Original offer")).toBeTruthy();
    });
    const fetchCount = mockCloudApi.mock.calls.length;

    // Unsaved edits must survive switching EN -> AR without re-fetching /api/v1/company/dna.
    await fireEvent.changeText(ui.getByTestId("dna-field-product_offer"), "Unsaved WIP edit");
    mockLocale = "ar";
    await ui.rerender(
      <UIProvider scheme="light" direction="rtl">
        <Knowledge />
      </UIProvider>,
    );
    expect(ui.getByDisplayValue("Unsaved WIP edit")).toBeTruthy();
    expect(mockCloudApi.mock.calls.length).toBe(fetchCount);

    mockLocale = "en";
    await ui.rerender(
      <UIProvider scheme="light" direction="ltr">
        <Knowledge />
      </UIProvider>,
    );
    await fireEvent.press(ui.getByTestId("dna-autofill-open"));
    await fireEvent.press(ui.getByText("Paste pitch"));
    await fireEvent.changeText(
      ui.getByTestId("dna-autofill-pitch"),
      "Acme manages fleet telemetry. $49/seat monthly. Never promise custom hardware. Book a 15m demo.",
    );
    await fireEvent.press(ui.getByTestId("dna-autofill-generate"));

    await waitFor(() => {
      expect(ui.getByTestId("dna-autofill-preview")).toBeTruthy();
      expect(ui.getByText(/\$49\/seat monthly/)).toBeTruthy();
    });
  });

  it("guards non-admin users, ai_knowledge disabled state, and localizes Arabic CloudError", async () => {
    mockCloudState.me.user.role = "agent";
    const nonAdmin = await renderEl(<Knowledge />);
    expect(nonAdmin.getByTestId("dna-admin-only")).toBeTruthy();
    expect(mockCloudApi).not.toHaveBeenCalled();

    mockCloudState = makeMockCloudState();
    mockCloudState.me.features.ai_knowledge = { state: "off_by_org" };
    const offUi = await renderEl(<Knowledge />);
    expect(offUi.getByTestId("dna-disabled")).toBeTruthy();

    mockCloudState = makeMockCloudState();
    mockLocale = "ar";
    mockCloudApi.mockResolvedValue(makeDnaResponse());
    mockBootstrapMaterial.mockRejectedValue(
      new CloudError(403, "consent_required", "Bootstrap consent required"),
    );

    const ar = await renderEl(<Knowledge />);
    await waitFor(() => expect(ar.getByTestId("dna-autofill-open")).toBeTruthy());
    await fireEvent.press(ar.getByTestId("dna-autofill-open"));
    await fireEvent.changeText(ar.getByTestId("dna-autofill-url"), "https://acme.example");
    await fireEvent.press(ar.getByTestId("dna-autofill-generate"));

    await waitFor(() => {
      expect(ar.getByText(/يتطلب مسح المواقع موافقة المشرف/)).toBeTruthy();
      expect(ar.queryByText(/Bootstrap consent required/)).toBeNull();
    });
  });
});
