import { cloudApi } from "../../lib/cloud";

export type IntelligenceClusterKind =
  | "objection_cluster"
  | "recurring_question"
  | "missed_opportunity"
  | "playbook_gap";

export type IntelligenceCluster = {
  id: string;
  kind: IntelligenceClusterKind;
  topic_key: string;
  canonical_title: string;
  sample_phrases: string[];
  calls_count: number;
  distinct_agents_count: number;
  confidence_avg: number;
  confidence_max: number;
  confirmed_count: number;
  verified: boolean;
  signal_type: "verified" | "inference";
  linked_playbook_id: string | null;
  covered_in_playbook: boolean;
  status: "open" | "covered" | "dismissed" | string;
  is_early_signal: boolean;
  first_seen_at: number;
  last_seen_at: number;
};

export type IntelligenceSummary = {
  confirmed_trends_count: number;
  early_signals_count: number;
  objections_count: number;
  recurring_questions_count: number;
  playbook_gaps_count: number;
  missed_opportunities_count: number;
  calls_analyzed: number;
};

export type IntelligenceResponse = {
  days: number;
  min_calls: number;
  min_confidence: number;
  include_early: boolean;
  ranking: false;
  summary: IntelligenceSummary;
  objections: IntelligenceCluster[];
  recurring_questions: IntelligenceCluster[];
  playbook_gaps: IntelligenceCluster[];
  missed_opportunities: IntelligenceCluster[];
  early_signals: IntelligenceCluster[];
};

export type AddToPlaybookBody = {
  question: string;
  answer: string;
  details?: string;
  follow_up?: string;
  kind?: "answer" | "objection" | "policy";
  tags?: string[];
};

const enc = (id: string) => encodeURIComponent(id);

export const intelligenceApi = {
  fetch: (days = 30, includeEarly = false) =>
    cloudApi<IntelligenceResponse>(
      `/api/v1/intelligence?days=${days}&include_early=${includeEarly ? "true" : "false"}`,
    ),
  addToPlaybook: (clusterId: string, body: AddToPlaybookBody) =>
    cloudApi<{ cluster_id: string; playbook_id: string; status: string }>(
      `/api/v1/intelligence/clusters/${enc(clusterId)}/add-to-playbook`,
      { method: "POST", body },
    ),
  dismiss: (clusterId: string) =>
    cloudApi<{ cluster_id: string; status: string }>(
      `/api/v1/intelligence/clusters/${enc(clusterId)}/dismiss`,
      { method: "POST", body: {} },
    ),
};
