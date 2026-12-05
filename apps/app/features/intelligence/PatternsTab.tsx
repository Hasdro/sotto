import { FeatureGate } from "../../components/FeatureGate";
import { IntelligenceDashboard } from "./IntelligenceDashboard";

/** Insights › Patterns (UX2-08): team-wide call intelligence for managers and admins (Slice 7). */
export function PatternsTab() {
  return (
    <FeatureGate feature="company_intelligence">
      <IntelligenceDashboard />
    </FeatureGate>
  );
}
