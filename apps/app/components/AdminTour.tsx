/**
 * The admin tour (Round 3, D-091): the same dialog as the call tutorial, with five steps
 * over the admin area — People, Connections, AI, Company, bug reports. It auto-plays the
 * first time a person opens the admin area, until they tick "Don't show this again", and
 * replays from Settings › Advanced. Mounted in the admin layout, so it only ever shows
 * inside /admin (behind the RoleGate there). Desktop inherits it: the desktop app shows
 * the same web build.
 */
import { useSyncExternalStore } from "react";
import { setPrefs, usePrefs } from "../lib/prefs";
import { type Step, TutorialDialog } from "./Tutorial";

const ADMIN_STEPS: readonly Step[] = [
  { mascot: "idle", title: "tutorial.admin.1.title", body: "tutorial.admin.1.body" },
  { mascot: "listening", title: "tutorial.admin.2.title", body: "tutorial.admin.2.body" },
  { mascot: "thinking", title: "tutorial.admin.3.title", body: "tutorial.admin.3.body" },
  { mascot: "suggesting", title: "tutorial.admin.4.title", body: "tutorial.admin.4.body" },
  { mascot: "reviewing", title: "tutorial.admin.5.title", body: "tutorial.admin.5.body" },
];

/**
 * UX2-11: "Close" lasts for the rest of the app session. The root layout remounts every screen
 * on a path change (`<SafeBoundary key={pathname}>`), so component state reset on every admin
 * tab and the tour reopened; the dismissal lives here, outside React, instead.
 */
let closedThisSession = false;
const listeners = new Set<() => void>();

function setClosed(value: boolean) {
  closedThisSession = value;
  for (const l of listeners) l();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/** Tests only: a fresh app session. */
export function resetAdminTourSession() {
  setClosed(false);
}

export function AdminTour() {
  const { adminTourRequested, adminTourDone } = usePrefs();
  const closed = useSyncExternalStore(
    subscribe,
    () => closedThisSession,
    () => closedThisSession,
  );
  // "Don't show this again" (adminTourDone) is the persistent opt-out; "Close" holds until the
  // app restarts. An explicit request (Settings › Advanced) replays it even after either.
  const show = adminTourRequested || (!closed && !adminTourDone);
  if (!show) return null;
  return (
    <TutorialDialog
      steps={ADMIN_STEPS}
      testID="admin-tour"
      onClose={(never) => {
        setClosed(true);
        setPrefs({ adminTourRequested: false, ...(never ? { adminTourDone: true } : {}) });
      }}
    />
  );
}
