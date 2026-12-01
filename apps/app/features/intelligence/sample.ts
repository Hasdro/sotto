import type { Locale } from "../../lib/i18n";
import type { IntelligenceResponse } from "./api";

export function sampleIntelligence(locale: Locale, includeEarly: boolean): IntelligenceResponse {
  const ar = locale === "ar";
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
      calls_analyzed: 14,
    },
    objections: [
      {
        id: "sample-obj-1",
        kind: "objection_cluster",
        topic_key: "annual_lock_in",
        canonical_title: ar
          ? "تفضيل الفوترة ربع السنوية على الالتزام السنوي"
          : "Quarterly billing preferred over annual commitment",
        sample_phrases: [
          ar
            ? "هل يمكننا البدء باشتراك ربع سنوي للتجربة أولاً؟"
            : "Can we start with quarterly billing for the first 90 days?",
        ],
        calls_count: 5,
        distinct_agents_count: 3,
        confidence_avg: 0.87,
        confidence_max: 0.92,
        confirmed_count: 3,
        verified: true,
        signal_type: "verified",
        linked_playbook_id: null,
        covered_in_playbook: false,
        status: "open",
        is_early_signal: false,
        first_seen_at: 1_700_000_000,
        last_seen_at: 1_700_100_000,
      },
    ],
    missed_opportunities: [
      {
        id: "sample-miss-1",
        kind: "missed_opportunity",
        topic_key: "unasked_timeline",
        canonical_title: "Unasked Timeline",
        sample_phrases: [
          ar
            ? "ذكر المشتري موعد الإطلاق دون تثبيت خطوة متابعة"
            : "Buyer mentioned target launch window without locking a follow-up date.",
        ],
        calls_count: 4,
        distinct_agents_count: 2,
        confidence_avg: 0.82,
        confidence_max: 0.88,
        confirmed_count: 2,
        verified: true,
        signal_type: "verified",
        linked_playbook_id: null,
        covered_in_playbook: false,
        status: "open",
        is_early_signal: false,
        first_seen_at: 1_700_000_000,
        last_seen_at: 1_700_100_000,
      },
    ],
    recurring_questions: [
      {
        id: "sample-rq-1",
        kind: "recurring_question",
        topic_key: "soc2_report",
        canonical_title: ar ? "هل يتوفر تقرير SOC2 Type II؟" : "Do you provide SOC2 Type II?",
        sample_phrases: [
          ar ? "طلب فريق الأمن مراجعة شهادة SOC2" : "Security review requested SOC2 attestation.",
        ],
        calls_count: 6,
        distinct_agents_count: 4,
        confidence_avg: 0.91,
        confidence_max: 0.95,
        confirmed_count: 5,
        verified: true,
        signal_type: "verified",
        linked_playbook_id: "pb-sample-1",
        covered_in_playbook: true,
        status: "covered",
        is_early_signal: false,
        first_seen_at: 1_700_000_000,
        last_seen_at: 1_700_100_000,
      },
    ],
    playbook_gaps: [
      {
        id: "sample-gap-1",
        kind: "playbook_gap",
        topic_key: "erp_sync",
        canonical_title: ar ? "مدة تفعيل الربط مع نظام ERP" : "ERP connector onboarding SLA",
        sample_phrases: [
          ar
            ? "كم يستغرق الربط الثنائي مع نظام المحاسبة؟"
            : "How long does two-way ERP setup take?",
        ],
        calls_count: 4,
        distinct_agents_count: 2,
        confidence_avg: 0.78,
        confidence_max: 0.84,
        confirmed_count: 1,
        verified: false,
        signal_type: "inference",
        linked_playbook_id: null,
        covered_in_playbook: false,
        status: "open",
        is_early_signal: false,
        first_seen_at: 1_700_000_000,
        last_seen_at: 1_700_100_000,
      },
    ],
    early_signals: includeEarly
      ? [
          {
            id: "sample-early-1",
            kind: "playbook_gap",
            topic_key: "sso_saml",
            canonical_title: ar ? "دعم تسجيل الدخول الموحد SAML" : "SAML SSO role mapping",
            sample_phrases: [
              ar ? "هل يدعم ربط الصلاحيات عبر Okta؟" : "Can groups map automatically from Okta?",
            ],
            calls_count: 2,
            distinct_agents_count: 1,
            confidence_avg: 0.66,
            confidence_max: 0.7,
            confirmed_count: 0,
            verified: false,
            signal_type: "inference",
            linked_playbook_id: null,
            covered_in_playbook: false,
            status: "open",
            is_early_signal: true,
            first_seen_at: 1_700_000_000,
            last_seen_at: 1_700_100_000,
          },
        ]
      : [],
  };
}
