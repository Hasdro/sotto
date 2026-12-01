import { FeatureGate } from "../components/FeatureGate";
import { IntelligenceDashboard } from "../features/intelligence/IntelligenceDashboard";

/** Manager and admin view of aggregated team-wide call intelligence (Slice 7). */
export default function IntelligenceScreen() {
  return (
    <FeatureGate feature="company_intelligence">
      <IntelligenceDashboard />
    </FeatureGate>
  );
}
