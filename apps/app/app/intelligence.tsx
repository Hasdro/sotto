import { Redirect } from "expo-router";

/** UX2-07 (D-144): Company Intelligence is the Insights › Patterns tab; old links and bookmarks keep working. */
export default function OldIntelligenceRoute() {
  return <Redirect href="/reports?tab=patterns" />;
}
