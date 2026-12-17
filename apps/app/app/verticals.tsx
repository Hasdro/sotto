/**
 * Verticals (D-158): the company's selling verticals, for admins and sales managers (R3). Linked
 * from Admin › AI and from the Playbook page, outside /admin so managers can reach it too.
 */
import { FeatureGate } from "../components/FeatureGate";
import { RoleGate } from "../components/RoleGate";
import { SafeBoundary } from "../components/SafeBoundary";
import { VerticalsAdmin } from "../features/verticals/VerticalsAdmin";

export default function VerticalsRoute() {
  return (
    <RoleGate area="/verticals">
      <FeatureGate feature="call_verticals">
        <SafeBoundary name="verticals">
          <VerticalsAdmin />
        </SafeBoundary>
      </FeatureGate>
    </RoleGate>
  );
}
