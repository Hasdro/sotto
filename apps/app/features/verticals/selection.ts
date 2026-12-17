/**
 * The selling vertical picked for the current call (D-158). One per device and person: the last
 * pick is remembered (localStorage, keyed by user) and offered again at the next call start. The
 * live engine reads `selectedVerticalForCall()` on every customer turn, so a switch mid-call
 * counts from the next card. A pick that is no longer in the bundle (archived) reads as none.
 */
import type { Vertical } from "@sotto/shared";
import { useSyncExternalStore } from "react";
import { cloudState } from "../../lib/cloud";

const KEY_PREFIX = "sotto.vertical.";
const listeners = new Set<() => void>();
let picked: { user: string; id: string | null } | null = null;

function signedInUser(): string | null {
  const s = cloudState();
  return s.status === "signed_in" ? s.me.user.id : null;
}

/** The company's active verticals from the signed-in bundle ([] when none or signed out). */
export function bundleVerticals(): Vertical[] {
  const s = cloudState();
  return s.status === "signed_in" ? (s.bundle?.verticals ?? []) : [];
}

function remembered(user: string): string | null {
  try {
    return globalThis.localStorage?.getItem(KEY_PREFIX + user) ?? null;
  } catch {
    return null;
  }
}

/** The id this person picked (or last picked on this device); null = no vertical. */
export function selectedVerticalId(user: string | null): string | null {
  if (!user) return null;
  if (picked?.user !== user) picked = { user, id: remembered(user) };
  return picked.id;
}

export function selectVertical(user: string | null, id: string | null): void {
  if (!user) return;
  picked = { user, id };
  try {
    if (id) globalThis.localStorage?.setItem(KEY_PREFIX + user, id);
    else globalThis.localStorage?.removeItem(KEY_PREFIX + user);
  } catch {
    // a blocked store still works for this visit
  }
  for (const fn of listeners) fn();
}

/** The chosen vertical as the engine needs it, or null (none, archived, or signed out). */
export function selectedVerticalForCall(): Vertical | null {
  const id = selectedVerticalId(signedInUser());
  if (!id) return null;
  return bundleVerticals().find((v) => v.id === id) ?? null;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useSelectedVerticalId(user: string | null): string | null {
  const read = () => selectedVerticalId(user);
  return useSyncExternalStore(subscribe, read, read);
}

/** Tests only. */
export function resetVerticalSelection(): void {
  picked = null;
  for (const fn of listeners) fn();
}
