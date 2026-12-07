/** The cloud benchmark must supply every variable the production suggest prompt uses (QUAL-03b). */
import { Platform } from "react-native";
import fixture from "../../../packages/engine/src/__tests__/bundle.json";

type Cloud = typeof import("../lib/cloud");
type Compat = typeof import("../lib/cloudCompat");

const realBundle = (fixture as { bundle: Record<string, unknown> }).bundle;

describe("cloudCompat benchmark with the real suggest prompt", () => {
  const saved = process.env.EXPO_PUBLIC_SOTTO_SERVER;
  const realFetch = globalThis.fetch;
  let cloud: Cloud;
  let compat: Compat;

  beforeEach(() => {
    process.env.EXPO_PUBLIC_SOTTO_SERVER = "https://cloud.example.test";
    jest.replaceProperty(Platform, "OS", "web");
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    };
    jest.isolateModules(() => {
      cloud = require("../lib/cloud");
      compat = require("../lib/cloudCompat");
    });
  });
  afterEach(() => {
    process.env.EXPO_PUBLIC_SOTTO_SERVER = saved;
    globalThis.fetch = realFetch;
    delete (globalThis as { localStorage?: unknown }).localStorage;
    jest.restoreAllMocks();
  });

  it("renders the prompt without a missing variable", async () => {
    globalThis.fetch = jest.fn(async (url: string) => {
      const path = new URL(url).pathname;
      const body = path.endsWith("/auth/login")
        ? { token: "t" }
        : path.endsWith("/me")
          ? {
              user: { id: "u", email: "u@a.test", name: "U", role: "admin" },
              company: { id: "co", name: "Co" },
            }
          : path.endsWith("/bundle")
            ? realBundle
            : {};
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    await cloud.signIn("u@a.test", "pw");
    let error: unknown = null;
    try {
      await compat.cloudCompat("/api/stages/suggest/benchmark", { method: "POST" });
    } catch (e) {
      error = e;
    }
    expect(String((error as Error | null)?.message ?? "")).not.toMatch(/missing prompt variable/);
  });
});
