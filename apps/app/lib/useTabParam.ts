/**
 * The selected page tab, kept in the URL as `?tab=` (UX2-07) so a link, the quick search, the
 * old routes' redirects and the back button land on the same tab. A missing or unknown value
 * (or one this role may not see) falls back to the first tab, which is left out of the URL.
 */
import { router, useLocalSearchParams } from "expo-router";
import { useCallback } from "react";

export function pickTab<V extends string>(
  raw: string | string[] | undefined,
  allowed: readonly V[],
  fallback: V,
): V {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return allowed.find((v) => v === value) ?? fallback;
}

export function useTabParam<V extends string>(
  allowed: readonly V[],
  fallback: V,
): [V, (next: V) => void] {
  const { tab } = useLocalSearchParams<{ tab?: string | string[] }>();
  const value = pickTab(tab, allowed, fallback);
  const set = useCallback(
    (next: V) => router.setParams({ tab: next === fallback ? undefined : next }),
    [fallback],
  );
  return [value, set];
}
