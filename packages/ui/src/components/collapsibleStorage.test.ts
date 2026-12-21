import { afterEach, describe, expect, it } from "vitest";
import {
  collapsibleStorageKey,
  readCollapsibleState,
  resetCollapsibleStorage,
  writeCollapsibleState,
} from "./collapsibleStorage.ts";

function installMockStorage() {
  const map = new Map<string, string>();
  const storage = {
    get length() {
      return map.size;
    },
    key(i: number) {
      return Array.from(map.keys())[i] ?? null;
    },
    getItem(k: string) {
      return map.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      map.set(k, v);
    },
    removeItem(k: string) {
      map.delete(k);
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
    writable: true,
  });
  return { map, storage };
}

const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

afterEach(() => {
  resetCollapsibleStorage();
  if (originalDescriptor) {
    Object.defineProperty(globalThis, "localStorage", originalDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, "localStorage");
  }
});

describe("collapsibleStorage", () => {
  it("builds a deterministic key per user and section, defaulting empty users to anon", () => {
    expect(collapsibleStorageKey("user-42", "audio")).toBe("sotto.collapsible.v1:user-42:audio");
    expect(collapsibleStorageKey("  user-42 ", " audio ")).toBe(
      "sotto.collapsible.v1:user-42:audio",
    );
    expect(collapsibleStorageKey(null, "audio")).toBe("sotto.collapsible.v1:anon:audio");
    expect(collapsibleStorageKey(undefined, "audio")).toBe("sotto.collapsible.v1:anon:audio");
    expect(collapsibleStorageKey("   ", "audio")).toBe("sotto.collapsible.v1:anon:audio");
  });

  it("writes only '1' or '0' to localStorage and reads back per (userId, sectionId)", () => {
    const { map } = installMockStorage();
    expect(readCollapsibleState("u1", "sec-a", false)).toBe(false);
    expect(readCollapsibleState("u1", "sec-a", true)).toBe(true);

    writeCollapsibleState("u1", "sec-a", true);
    expect(map.get("sotto.collapsible.v1:u1:sec-a")).toBe("1");
    expect(readCollapsibleState("u1", "sec-a", false)).toBe(true);
    expect(readCollapsibleState("u2", "sec-a", false)).toBe(false);
    expect(readCollapsibleState("u1", "sec-b", false)).toBe(false);

    writeCollapsibleState("u1", "sec-a", false);
    expect(map.get("sotto.collapsible.v1:u1:sec-a")).toBe("0");
    expect(readCollapsibleState("u1", "sec-a", true)).toBe(false);
  });

  it("falls back to in-memory map when localStorage is unavailable or throws", () => {
    Object.defineProperty(globalThis, "localStorage", {
      get() {
        throw new Error("SecurityError");
      },
      configurable: true,
    });

    expect(readCollapsibleState("u1", "sec", false)).toBe(false);
    writeCollapsibleState("u1", "sec", true);
    expect(readCollapsibleState("u1", "sec", false)).toBe(true);
    resetCollapsibleStorage();
    expect(readCollapsibleState("u1", "sec", false)).toBe(false);
  });

  it("resetCollapsibleStorage removes only sotto.collapsible.v1:* keys", () => {
    const { map } = installMockStorage();
    map.set("unrelated.key", "keep-me");
    writeCollapsibleState("u1", "a", true);
    writeCollapsibleState("u2", "b", false);

    resetCollapsibleStorage();

    expect(map.get("unrelated.key")).toBe("keep-me");
    expect(map.has("sotto.collapsible.v1:u1:a")).toBe(false);
    expect(map.has("sotto.collapsible.v1:u2:b")).toBe(false);
    expect(readCollapsibleState("u1", "a", false)).toBe(false);
  });
});
