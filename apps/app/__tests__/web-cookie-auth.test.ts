/**
 * Web cookie auth (SEC-03): plain web browser sessions authenticate via HttpOnly cookies
 * (credentials: "include" + x-sotto-transport: cookie), keep ZERO sa_/sr_ tokens in
 * localStorage, retain only non-secret me + access_expires_at in sotto.session_hint, and
 * recover sessions on 401 via single-flight cookie refresh.
 */
import { Platform } from "react-native";

const mockWipe = { calls: 0, recordings: 0, outbox: 0 };
jest.mock("../lib/deviceHistory", () => ({
  clearDeviceCalls: () => {
    mockWipe.calls += 1;
  },
  setDeviceOwner: () => {},
}));
jest.mock("../lib/recordings", () => ({
  clearRecordings: async () => {
    mockWipe.recordings += 1;
  },
}));
jest.mock("../lib/outbox", () => ({
  clearOutbox: () => {
    mockWipe.outbox += 1;
  },
  flushOutbox: async () => ({ sent: 0, remaining: 0 }),
  setOutboxOwner: () => {},
}));

type Cloud = typeof import("../lib/cloud");
type LlmProxy = typeof import("../lib/llmProxy");
type RecordedCall = {
  method: string;
  path: string;
  headers: Record<string, string>;
  credentials: RequestCredentials | undefined;
  body: unknown;
};
type Reply = { status: number; body?: unknown } | "network";

class MemoryStorage implements Storage {
  private readonly items = new Map<string, string>();
  get length(): number {
    return this.items.size;
  }
  clear(): void {
    this.items.clear();
  }
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.items.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
  entries(): [string, string][] {
    return [...this.items.entries()];
  }
}

const ME = {
  user: {
    id: "u-1",
    email: "agent@acme.test",
    name: "Sara",
    role: "agent",
    must_change_password: false,
  },
  company: {
    id: "co-1",
    name: "Acme",
    plan: "team",
    status: "active",
    days_left: null,
    seats: 5,
    seats_used: 1,
    minutes_month: 500,
    minutes_used: 10,
    can_call: true,
    blocked_reason: null,
  },
  features: { reports: { state: "available" } },
};
const BUNDLE = {
  v: 1,
  company: { name: "Acme", tone: "helpful", call_goal: "close" },
  keys: {},
  llm_proxy: true,
  stages: {},
  providers: {},
  stage_slots: {},
  prompts: {},
  playbook: [],
  scenarios: [],
};

function serve(routes: Record<string, Reply | Reply[]>) {
  const calls: RecordedCall[] = [];
  const fetcher = jest.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    const method = init?.method ?? "GET";
    const headers = Object.fromEntries(
      Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [
        k.toLowerCase(),
        v,
      ]),
    );
    calls.push({
      method,
      path,
      headers,
      credentials: init?.credentials,
      body: init?.body ? JSON.parse(String(init.body)) : null,
    });
    const entry = routes[`${method} ${path}`];
    const reply = Array.isArray(entry) ? (entry.length > 1 ? entry.shift() : entry[0]) : entry;
    if (reply === "network") throw new TypeError("Failed to fetch");
    if (!reply) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status });
  });
  globalThis.fetch = fetcher as unknown as typeof fetch;
  return { calls, fetcher };
}

function loadModules(): { cloud: Cloud; llmProxy: LlmProxy } {
  let cloud: Cloud | undefined;
  let llmProxy: LlmProxy | undefined;
  jest.isolateModules(() => {
    cloud = require("../lib/cloud");
    llmProxy = require("../lib/llmProxy");
  });
  if (!cloud || !llmProxy) throw new Error("modules did not load");
  return { cloud, llmProxy };
}

function allStorageText(storage: MemoryStorage): string {
  return storage
    .entries()
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
}

function mockSseFetch(text: string) {
  return jest.fn(async () => {
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(
          new TextEncoder().encode(`data: ${JSON.stringify({ text })}\n\ndata: [DONE]\n\n`),
        );
        c.close();
      },
    });
    return new Response(stream, { status: 200 });
  });
}

async function runProxyStream(llmProxy: LlmProxy, fetchFn: jest.Mock): Promise<string> {
  const factory = llmProxy.makeProxyFactory({ fetchFn: fetchFn as never });
  const adapter = factory?.("suggest", { provider: "openai", model: "m" } as never);
  expect(adapter).toBeDefined();
  let out = "";
  if (adapter) {
    for await (const t of adapter.stream(
      {
        system: "s",
        messages: [{ role: "user", content: "q" }],
        max_tokens: 16,
        temperature: 0,
        settings: {},
      },
      new AbortController().signal,
    )) {
      out += t;
    }
  }
  return out;
}

describe("web cookie auth (SEC-03)", () => {
  const realFetch = globalThis.fetch;
  const savedServer = process.env.EXPO_PUBLIC_SOTTO_SERVER;
  let storage: MemoryStorage;

  beforeEach(() => {
    process.env.EXPO_PUBLIC_SOTTO_SERVER = "https://cloud.example.test";
    jest.replaceProperty(Platform, "OS", "web");
    delete (globalThis as { sottoDesktop?: unknown }).sottoDesktop;
    delete (globalThis as { location?: unknown }).location;
    delete (globalThis as { navigator?: unknown }).navigator;
    storage = new MemoryStorage();
    (globalThis as { localStorage?: Storage }).localStorage = storage;
    mockWipe.calls = 0;
    mockWipe.recordings = 0;
    mockWipe.outbox = 0;
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    process.env.EXPO_PUBLIC_SOTTO_SERVER = savedServer;
    delete (globalThis as { localStorage?: unknown }).localStorage;
    delete (globalThis as { sottoDesktop?: unknown }).sottoDesktop;
    delete (globalThis as { location?: unknown }).location;
    delete (globalThis as { navigator?: unknown }).navigator;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("detects plain web browser only when secureStore, desktopSecure and extension/Electron are absent", () => {
    const { cloud } = loadModules();
    expect(cloud.devicePlatform()).toBe("web");
    expect(cloud.isWebCookieSession()).toBe(true);

    (globalThis as { location?: { protocol: string } }).location = {
      protocol: "chrome-extension:",
    };
    expect(cloud.devicePlatform()).toBe("extension");
    expect(cloud.isWebCookieSession()).toBe(false);
    delete (globalThis as { location?: unknown }).location;

    (globalThis as { navigator?: { userAgent: string } }).navigator = {
      userAgent: "Mozilla/5.0 Electron/31.0.0",
    };
    expect(cloud.isWebCookieSession()).toBe(false);
    delete (globalThis as { navigator?: unknown }).navigator;

    (globalThis as { sottoDesktop?: unknown }).sottoDesktop = {
      secureStore: {
        get: async () => null,
        set: async () => true,
        delete: async () => {},
      },
    };
    expect(cloud.isWebCookieSession()).toBe(false);
  });

  it("signIn stores zero sa_/sr_ tokens in localStorage, keeps session hint, and sends cookie transport", async () => {
    const expiresAt = Date.now() + 3_600_000;
    const { calls } = serve({
      "POST /api/v1/auth/login": {
        status: 200,
        body: {
          access_expires_at: expiresAt,
          user: ME.user,
          company: ME.company,
          features: ME.features,
        },
      },
      "GET /api/v1/me": { status: 200, body: ME },
      "GET /api/v1/bundle": { status: 200, body: BUNDLE },
      "GET /api/v1/team": { status: 200, body: { users: [] } },
    });

    const { cloud } = loadModules();
    await cloud.signIn("agent@acme.test", "secret-pw");
    await cloud.cloudApi("/api/v1/team");

    expect(cloud.cloudState().status).toBe("signed_in");
    expect(storage.getItem("sotto.session")).toBeNull();
    expect(storage.getItem("sotto.token")).toBeNull();

    const dumped = allStorageText(storage);
    expect(dumped).not.toMatch(/sa_|sr_/);

    const hintRaw = storage.getItem("sotto.session_hint");
    expect(hintRaw).not.toBeNull();
    expect(JSON.parse(hintRaw ?? "{}")).toEqual({ me: ME, access_expires_at: expiresAt });

    for (const c of calls) {
      expect(c.credentials).toBe("include");
      expect(c.headers["x-sotto-transport"]).toBe("cookie");
      expect(c.headers.authorization).toBeUndefined();
    }
  });

  it("refuses writing or reading sa_/sr_ tokens in localStorage even if server returns tokens", async () => {
    const expiresAt = Date.now() + 3_600_000;
    storage.setItem(
      "sotto.session",
      JSON.stringify({ access: "sa_stale", refresh: "sr_stale", access_expires_at: expiresAt }),
    );
    const { calls } = serve({
      "POST /api/v1/auth/signup": {
        status: 201,
        body: { token: "sa_leaked", refresh_token: "sr_leaked", access_expires_at: expiresAt },
      },
      "GET /api/v1/me": { status: 200, body: ME },
      "GET /api/v1/bundle": { status: 200, body: BUNDLE },
    });

    const { cloud } = loadModules();
    await cloud.signUp({
      company: "Acme",
      name: "Sara",
      email: "agent@acme.test",
      password: "secret-pw",
    });

    expect(storage.getItem("sotto.session")).toBeNull();
    expect(allStorageText(storage)).not.toMatch(/sa_|sr_/);
    expect(calls.every((c) => c.headers.authorization === undefined)).toBe(true);
  });

  it("cloudBlob, authHeaders, and ProxyLLMAdapter send cookie credentials and transport header", async () => {
    const expiresAt = Date.now() + 3_600_000;
    serve({
      "POST /api/v1/auth/login": { status: 200, body: { access_expires_at: expiresAt } },
      "GET /api/v1/me": { status: 200, body: ME },
      "GET /api/v1/bundle": { status: 200, body: BUNDLE },
    });
    const { cloud, llmProxy } = loadModules();
    await cloud.signIn("agent@acme.test", "secret-pw");

    const blobFetch = jest.fn(async () => new Response("RIFF", { status: 200 }));
    const blob = await cloud.cloudBlob("/api/v1/recordings/c1", blobFetch as never);
    expect(await blob?.text()).toBe("RIFF");
    const [, blobInit] = blobFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(blobInit.credentials).toBe("include");
    expect((blobInit.headers as Record<string, string>)["x-sotto-transport"]).toBe("cookie");
    expect((blobInit.headers as Record<string, string>).authorization).toBeUndefined();

    const headers = await cloud.authHeaders();
    expect(headers["x-sotto-transport"]).toBe("cookie");
    expect(headers.authorization).toBeUndefined();

    const sseFetch = mockSseFetch("hi");
    expect(await runProxyStream(llmProxy, sseFetch)).toBe("hi");
    const [, sseInit] = sseFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(sseInit.credentials).toBe("include");
    expect((sseInit.headers as Record<string, string>)["x-sotto-transport"]).toBe("cookie");
    expect((sseInit.headers as Record<string, string>).authorization).toBeUndefined();
  });

  it("Chrome extension uses bearer tokens with credentials: omit in requests and ProxyLLMAdapter", async () => {
    (globalThis as { location?: { protocol: string } }).location = {
      protocol: "chrome-extension:",
    };
    const expiresAt = Date.now() + 3_600_000;
    const { calls } = serve({
      "POST /api/v1/auth/login": {
        status: 200,
        body: { token: "sa_ext_1", refresh_token: "sr_ext_1", access_expires_at: expiresAt },
      },
      "GET /api/v1/me": { status: 200, body: ME },
      "GET /api/v1/bundle": { status: 200, body: BUNDLE },
    });

    const { cloud, llmProxy } = loadModules();
    expect(cloud.isWebCookieSession()).toBe(false);
    await cloud.signIn("agent@acme.test", "secret-pw");

    const meCall = calls.find((c) => c.path === "/api/v1/me");
    expect(meCall?.credentials).toBe("omit");
    expect(meCall?.headers.authorization).toBe("Bearer sa_ext_1");
    expect(meCall?.headers["x-sotto-transport"]).toBeUndefined();

    const sseFetch = mockSseFetch("ok");
    expect(await runProxyStream(llmProxy, sseFetch)).toBe("ok");
    const [, sseInit] = sseFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(sseInit.credentials).toBe("omit");
    expect((sseInit.headers as Record<string, string>).authorization).toBe("Bearer sa_ext_1");
    expect((sseInit.headers as Record<string, string>)["x-sotto-transport"]).toBeUndefined();
  });

  it("startCloud recovers a cookie session across concurrent 401s with a single refresh", async () => {
    const newExpiry = Date.now() + 3_600_000;
    const { calls } = serve({
      "GET /api/v1/me": [
        { status: 401, body: { code: "signed_out" } },
        { status: 200, body: ME },
      ],
      "GET /api/v1/bundle": [
        { status: 401, body: { code: "signed_out" } },
        { status: 200, body: BUNDLE },
      ],
      "POST /api/v1/auth/refresh": {
        status: 200,
        body: { access_expires_at: newExpiry },
      },
    });

    const { cloud } = loadModules();
    await cloud.startCloud();

    expect(cloud.cloudState()).toEqual({ status: "signed_in", me: ME, bundle: BUNDLE });
    const refreshes = calls.filter((c) => c.path === "/api/v1/auth/refresh");
    expect(refreshes).toHaveLength(1);
    expect(refreshes[0]?.credentials).toBe("include");
    expect(refreshes[0]?.headers["x-sotto-transport"]).toBe("cookie");
    expect(refreshes[0]?.body).toEqual({});
    expect(allStorageText(storage)).not.toMatch(/sa_|sr_/);
    expect(JSON.parse(storage.getItem("sotto.session_hint") ?? "{}")).toEqual({
      me: ME,
      access_expires_at: newExpiry,
    });
  });

  it("startCloud falls back to signed_out on server 401 and clears hint", async () => {
    storage.setItem(
      "sotto.session_hint",
      JSON.stringify({ me: ME, access_expires_at: Date.now() + 3_600_000 }),
    );
    serve({
      "GET /api/v1/me": { status: 401, body: { code: "signed_out" } },
      "GET /api/v1/bundle": { status: 401, body: { code: "signed_out" } },
      "POST /api/v1/auth/refresh": { status: 401, body: { code: "device_removed" } },
    });

    const { cloud } = loadModules();
    await cloud.startCloud();

    expect(cloud.cloudState()).toEqual({ status: "signed_out" });
    expect(storage.getItem("sotto.session_hint")).toBeNull();
    expect(mockWipe).toEqual({ calls: 1, recordings: 1, outbox: 1 });
  });

  it("startCloud preserves offline me hint when server is unreachable or 5xx", async () => {
    storage.setItem(
      "sotto.session_hint",
      JSON.stringify({ me: ME, access_expires_at: Date.now() + 3_600_000 }),
    );
    serve({
      "GET /api/v1/me": "network",
      "GET /api/v1/bundle": "network",
    });

    const { cloud } = loadModules();
    const starting = cloud.startCloud();
    await jest.advanceTimersByTimeAsync(5000);
    await starting;

    expect(cloud.cloudState()).toEqual({
      status: "signed_in",
      me: ME,
      bundle: null,
      offline: true,
    });
    expect(storage.getItem("sotto.session_hint")).not.toBeNull();

    serve({
      "GET /api/v1/me": { status: 200, body: ME },
      "GET /api/v1/bundle": { status: 200, body: BUNDLE },
    });
    await cloud.refreshFeatures();
    expect(cloud.cloudState()).toEqual({ status: "signed_in", me: ME, bundle: BUNDLE });
  });

  it("renews proactively via cookie before access_expires_at and clears hint on signOut", async () => {
    const soon = Date.now() + 30_000;
    const renewedAt = Date.now() + 3_600_000;
    const { calls } = serve({
      "POST /api/v1/auth/login": { status: 200, body: { access_expires_at: soon } },
      "GET /api/v1/me": { status: 200, body: ME },
      "GET /api/v1/bundle": { status: 200, body: BUNDLE },
      "POST /api/v1/auth/refresh": { status: 200, body: { access_expires_at: renewedAt } },
      "GET /api/v1/team": { status: 200, body: { users: [] } },
      "GET /api/v1/devices": { status: 200, body: { devices: [] } },
      "POST /api/v1/auth/logout": { status: 200, body: { ok: true } },
    });

    const { cloud } = loadModules();
    await cloud.signIn("agent@acme.test", "secret-pw");
    await Promise.all([cloud.cloudApi("/api/v1/team"), cloud.cloudApi("/api/v1/devices")]);

    const refreshes = calls.filter((c) => c.path === "/api/v1/auth/refresh");
    expect(refreshes).toHaveLength(1);
    expect(JSON.parse(storage.getItem("sotto.session_hint") ?? "{}").access_expires_at).toBe(
      renewedAt,
    );

    await cloud.signOut();
    const logout = calls.find((c) => c.path === "/api/v1/auth/logout");
    expect(logout?.credentials).toBe("include");
    expect(logout?.headers["x-sotto-transport"]).toBe("cookie");
    expect(storage.getItem("sotto.session_hint")).toBeNull();
    expect(cloud.cloudState()).toEqual({ status: "signed_out" });
  });
});
