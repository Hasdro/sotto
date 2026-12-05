/**
 * Admin › AI › AI knowledge (UX2-12): the company's Sales DNA, moved out of personal Settings.
 * The admin area is behind its RoleGate, so agents never reach it.
 */
import { FeatureGate } from "../../components/FeatureGate";
import { SafeBoundary } from "../../components/SafeBoundary";
import { Knowledge } from "../../features/settings/Knowledge";

export default function AdminKnowledgeRoute() {
  return (
    <FeatureGate feature="ai_knowledge">
      <SafeBoundary name="admin.knowledge">
        <Knowledge />
      </SafeBoundary>
    </FeatureGate>
  );
}
