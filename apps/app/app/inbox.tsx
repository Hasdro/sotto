import { Redirect } from "expo-router";

/** UX2-07 (D-144): The Inbox is the Playbook › Open questions tab; old links and bookmarks keep working. */
export default function OldInboxRoute() {
  return <Redirect href="/playbook?tab=questions" />;
}
