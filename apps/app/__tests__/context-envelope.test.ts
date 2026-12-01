import { type CompanyProfile, ContextEnvelope, type ContextSource } from "@sotto/engine";
import type { Brief } from "../features/crm/api";
import {
  agentNote,
  attachBrief,
  bindCall,
  buildContextSources,
  clearAttached,
  clearBoundCall,
  crmContextKey,
  matchPriorCalls,
  priorCallsEnabled,
  resetAttached,
  setAgentNote,
  setPriorCallsEnabled,
} from "../features/crm/attached";
import type { DeviceCall } from "../lib/deviceHistory";

function makeCall(overrides: Partial<DeviceCall> = {}): DeviceCall {
  return {
    id: overrides.id ?? "c-1",
    started_at: overrides.started_at ?? 1_700_000_000_000,
    ended_at: overrides.ended_at ?? 1_700_000_120_000,
    title: overrides.title ?? "Layla Mansour",
    company: overrides.company ?? "Oasis Logistics",
    mode: "live",
    cards: 3,
    p50_ms: 600,
    p95_ms: 900,
    transcript: overrides.transcript ?? [],
    notes: overrides.notes ?? "Asked about ERP sync pricing and SOC2",
    ...overrides,
  };
}

function makeBrief(overrides: Partial<Brief> = {}): Brief {
  return {
    person: {
      module: "Leads",
      id: "lead-1",
      name: "Nadia Harb",
      title: "VP Operations",
      email: "nadia@atlas.example",
      phone: "+971500001122",
    },
    account: { name: "Atlas Retail", industry: "Logistics" },
    deals: [
      {
        id: "d-1",
        name: "Q3 Pilot",
        stage: "Qualification",
        amount: "$15k",
        close_date: "2026-09-01",
        owner: "Ali",
      },
    ],
    notes: [{ date: "2026-08-01", title: "Discovery", text: "Interested in multi-branch rollout" }],
    text: "Nadia Harb (VP Operations, Atlas Retail) — Q3 Pilot ($15k, Qualification)",
    ...overrides,
  };
}

function makeCompany(
  dnaOverrides: Partial<NonNullable<CompanyProfile["dna_fields"]>> = {},
): CompanyProfile {
  return {
    name: "Acme",
    tone: "calm",
    call_goal: "Book a meeting",
    holding_line: { en: "One moment" },
    escalation_label: { en: "Checking policy" },
    card_language: "auto",
    ai_answers_allowed: true,
    agent_context: true,
    backup_disabled: [],
    context: "",
    dna_fields: {
      product_offer: "Warehouse analytics suite",
      target_buyer_icp: "",
      differentiators_proof: "",
      pricing_terms_bounds: "",
      never_promise_rules: "Never promise custom hardware",
      default_call_goal: "Book warehouse pilot",
      legacy_migrated_context: "",
      ...dnaOverrides,
    },
  };
}

describe("Pluggable ContextEnvelope preparation", () => {
  beforeEach(() => {
    resetAttached();
  });

  it("auto-attaches company_dna, bridges Zoho CRM, and attaches quick agent_note", () => {
    attachBrief(makeBrief());
    setAgentNote("Focus on Q3 warehouse pilot");

    expect(agentNote()).toBe("Focus on Q3 warehouse pilot");

    const sources = buildContextSources({ priorCalls: [] });
    expect(sources.map((s: ContextSource) => s.kind)).toEqual(["crm:zoho", "agent_note"]);

    const env = new ContextEnvelope({
      company: makeCompany(),
      sources,
    });

    const active = env.activeSources();
    expect(active.find((s) => s.kind === "company_dna")?.content).toContain(
      "Warehouse analytics suite",
    );
    expect(active.some((s) => s.kind === "crm:zoho")).toBe(true);
    expect(active.some((s) => s.kind === "agent_note")).toBe(true);
    expect(env.brief).toContain("Nadia Harb");
    expect(env.brief).toContain("Focus on Q3 warehouse pilot");
  });

  it("matches opt-in local prior_calls against contact/company/phone/title only when enabled", () => {
    const calls = [
      makeCall({ id: "c-match-co", title: "Kickoff", company: "Atlas Retail" }),
      makeCall({ id: "c-other", title: "Other", company: "Unrelated Corp" }),
    ];
    attachBrief(
      makeBrief({
        person: {
          module: "Contacts",
          id: "c-1",
          name: "Tariq",
          title: "Director",
          email: "",
          phone: "",
        },
        account: { name: "Atlas Retail", industry: "" },
        text: "Tariq — Atlas Retail",
      }),
    );

    expect(priorCallsEnabled()).toBe(false);
    expect(
      buildContextSources({ priorCalls: calls }).some(
        (s: ContextSource) => s.kind === "prior_calls",
      ),
    ).toBe(false);

    setPriorCallsEnabled(true);
    const matched = matchPriorCalls(calls, { company: "Atlas Retail" });
    expect(matched).toHaveLength(1);
    expect(matched[0]?.id).toBe("c-match-co");

    const sources = buildContextSources({ priorCalls: calls });
    const prior = sources.find((s: ContextSource) => s.kind === "prior_calls");
    expect(prior).toBeDefined();
    expect(prior?.content).toContain("Kickoff");
    expect(prior?.content).toContain("SOC2");
    expect(prior?.content).not.toContain("Unrelated Corp");

    clearAttached();
    expect(agentNote()).toBe("");
    expect(priorCallsEnabled()).toBe(false);
  });

  it("filters sources by engine_config.context_sources while keeping unknown integrations default-on", () => {
    attachBrief(
      makeBrief({
        account: { name: "RedSea", industry: "" },
        text: "Salma — RedSea",
      }),
    );
    setAgentNote("Verify timeline");
    setPriorCallsEnabled(true);

    const sources = buildContextSources({
      priorCalls: [makeCall({ company: "RedSea" })],
      extraSources: [
        {
          source_id: "ext:calendar",
          kind: "integration:calendar",
          label: "Calendar invite",
          content: "30m discovery meeting",
          priority: 40,
          updated_at: 100,
        },
      ],
      engineConfig: {
        context_sources: {
          "crm:zoho": false,
          prior_calls: false,
          agent_note: true,
        },
      },
    });

    expect(sources.map((s: ContextSource) => s.kind)).toEqual([
      "agent_note",
      "integration:calendar",
    ]);
  });

  it("clearBoundCall preserves pre-call attachments but clears stale bound call attachments", () => {
    attachBrief(makeBrief());
    setAgentNote("Pre-call note");
    setPriorCallsEnabled(true);

    // Pre-call state (`call === null`): preserved across starting a new call.
    clearBoundCall();
    expect(agentNote()).toBe("Pre-call note");
    expect(crmContextKey()).toContain("Nadia Harb");

    // Once bound to a call, ending and restarting from EndedView clears the old call's context.
    bindCall("call-prev");
    clearBoundCall();
    expect(agentNote()).toBe("");
    expect(priorCallsEnabled()).toBe(false);
    expect(buildContextSources({ priorCalls: [] })).toEqual([]);
  });
});
