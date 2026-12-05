import { Redirect } from "expo-router";

/** UX2-07 (D-144): Coaching is the Insights › Coaching tab; old links and bookmarks keep working. */
export default function OldCoachingRoute() {
  return <Redirect href="/reports?tab=coaching" />;
}
