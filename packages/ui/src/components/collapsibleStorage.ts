/**
 * Per-user persistence for Collapsible open/closed state.
 * Stores only `"1"` (open) or `"0"` (closed) under a deterministic key — never tokens or PII.
 * Uses localStorage when available and falls back to an in-memory map when unavailable or throwing.
 */

const STORAGE_PREFIX = "sotto.collapsible.v1:";

const memory = new Map<string, boolean>();

type StorageLike = {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

function getLocalStorage(): StorageLike | null {
  try {
    const s = (globalThis as { localStorage?: StorageLike }).localStorage;
    if (
      s &&
      typeof s.getItem === "function" &&
      typeof s.setItem === "function" &&
      typeof s.removeItem === "function" &&
      typeof s.key === "function"
    ) {
      return s;
    }
    return null;
  } catch {
    return null;
  }
}

export function collapsibleStorageKey(
  userId: string | null | undefined,
  sectionId: string,
): string {
  const cleanUser = (userId ?? "").trim() || "anon";
  const cleanSection = sectionId.trim();
  return `${STORAGE_PREFIX}${cleanUser}:${cleanSection}`;
}

export function readCollapsibleState(
  userId: string | null | undefined,
  sectionId: string,
  fallback: boolean,
): boolean {
  const key = collapsibleStorageKey(userId, sectionId);
  const storage = getLocalStorage();
  if (storage) {
    try {
      const raw = storage.getItem(key);
      if (raw === "1") return true;
      if (raw === "0") return false;
    } catch {
      // Fall back to in-memory map when localStorage throws.
    }
  }
  return memory.get(key) ?? fallback;
}

export function writeCollapsibleState(
  userId: string | null | undefined,
  sectionId: string,
  open: boolean,
): void {
  const key = collapsibleStorageKey(userId, sectionId);
  memory.set(key, open);
  const storage = getLocalStorage();
  if (storage) {
    try {
      storage.setItem(key, open ? "1" : "0");
    } catch {
      // In-memory map already stores the state.
    }
  }
}

export function resetCollapsibleStorage(): void {
  memory.clear();
  const storage = getLocalStorage();
  if (!storage) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (k?.startsWith(STORAGE_PREFIX)) keys.push(k);
    }
    for (const k of keys) storage.removeItem(k);
  } catch {
    // Ignore storage errors during test reset.
  }
}
