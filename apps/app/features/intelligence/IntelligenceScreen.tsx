import { FeatureGate } from "../../components/FeatureGate";
import { IntelligenceDashboard } from "./IntelligenceDashboard";

/** Manager and admin view of aggregated team-wide call intelligence (Slice 7). */
export function IntelligenceScreen() {
  return (
    <FeatureGate feature="company_intelligence">
      <IntelligenceDashboard />
    </FeatureGate>
  );
}
