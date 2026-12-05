/**
 * Routes that render without the app shell, sign-in gate or call session (UX2-02): the desktop
 * mini window shows only the main window's newest card, and the password-reset page is opened
 * signed out from the reset email. Bare routes also never restore a crashed call's route.
 */
const BARE = new Set(["/mini", "/reset-password"]);

export function isBareRoute(pathname: string): boolean {
  return BARE.has(pathname);
}
