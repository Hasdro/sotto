/**
 * This person's settings on this device (owner, 21 Oct): theme, sounds, call pick-up, recording,
 * the microphone, and whether the tutorial was dismissed. Kept in localStorage; a blocked store
 * still works for the visit. React reads it through usePrefs().
 */
import { useSyncExternalStore } from "react";

export type Prefs = {
  theme: "system" | "light" | "dark";
  sounds: boolean;
  autoPickup: boolean;
  /** Desktop: open the floating mini window when a call starts (owner, 22 Oct); opt-in (UX2-01). */
  miniWindow: boolean;
  /** UX2-01: the one-time migration that turned the old `miniWindow: true` default off has run. */
  miniWindowOptInV2: boolean;
  record: boolean;
  micId: string | null;
  tutorialDone: boolean;
  /** D-091: the tutorial auto-plays on first sign-in; an explicit request opens it. */
  tutorialRequested: boolean;
  /** D-091: the admin tour (Admin › People / Connections / Company), same rule as the tutorial. */
  adminTourDone: boolean;
  adminTourRequested: boolean;
  /** Round 3: ⌘K "Report a bug" opens the bug form in Settings. */
  bugReportRequested: boolean;
  playbookHelpSeen: boolean;
  /** UX-10: the audio check passed once on this device (set by the call screen's check). */
  audioChecked: boolean;
  /** UX-10: first-run steps this person marked done by hand (step ids). */
  setupDone: string[];
  /** D-159: the in-call pace bar's last step (1 fast talker … 5 lots of pauses; 3 = normal). */
  callPace: number;
};

export const DEFAULT_PREFS: Prefs = {
  theme: "system",
  sounds: true,
  autoPickup: true,
  miniWindow: false,
  miniWindowOptInV2: true,
  record: true,
  micId: null,
  tutorialDone: false,
  tutorialRequested: false,
  adminTourDone: false,
  adminTourRequested: false,
  bugReportRequested: false,
  playbookHelpSeen: false,
  audioChecked: false,
  setupDone: [],
  callPace: 3,
};

const KEY = "sotto.prefs";
const listeners = new Set<() => void>();

function read(): Prefs {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    if (!raw) return DEFAULT_PREFS;
    const saved = JSON.parse(raw) as Partial<Prefs>;
    if (saved.miniWindowOptInV2) return { ...DEFAULT_PREFS, ...saved };
    // UX2-01: prefs saved before the mini window became opt-in still carry the old default
    // (on). Turn it off once and remember that, so a later "on" from Settings stays on.
    const migrated: Prefs = {
      ...DEFAULT_PREFS,
      ...saved,
      miniWindow: false,
      miniWindowOptInV2: true,
    };
    try {
      globalThis.localStorage?.setItem(KEY, JSON.stringify(migrated));
    } catch {
      /* storage blocked: the migration applies for this visit */
    }
    return migrated;
  } catch {
    return DEFAULT_PREFS;
  }
}

let current: Prefs = read();

export function prefs(): Prefs {
  return current;
}

export function setPrefs(patch: Partial<Prefs>): void {
  current = { ...current, ...patch };
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(current));
  } catch {
    /* storage blocked: the change still applies for this visit */
  }
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function usePrefs(): Prefs {
  return useSyncExternalStore(subscribe, prefs, prefs);
}
