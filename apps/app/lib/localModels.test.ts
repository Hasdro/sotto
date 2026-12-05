import { Platform } from "react-native";

type LocalModelsMod = typeof import("./localModels");

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response;
}

describe("client-side local model probing (SEC-02)", () => {
  const savedServer = process.env.EXPO_PUBLIC_SOTTO_SERVER;
  const realFetch = globalThis.fetch;
  let localModels: LocalModelsMod;

  beforeEach(() => {
    process.env.EXPO_PUBLIC_SOTTO_SERVER = "https://cloud.example.test";
    jest.replaceProperty(Platform, "OS", "web");
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    };
    jest.isolateModules(() => {
      localModels = require("./localModels");
    });
  });

  afterEach(() => {
    process.env.EXPO_PUBLIC_SOTTO_SERVER = savedServer;
    globalThis.fetch = realFetch;
    delete (globalThis as { localStorage?: unknown }).localStorage;
    jest.restoreAllMocks();
  });

  it("probes text endpoint directly and persists reachable <= 1500 ms telemetry", async () => {
    let clock = 1000;
    jest.spyOn(performance, "now").mockImplementation(() => clock);

    const calls: { url: string; init?: RequestInit }[] = [];
    globalThis.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url === "http://127.0.0.1:11434/v1/models") {
        return jsonResponse({ data: [{ id: "local-model-1" }] });
      }
      if (url === "http://127.0.0.1:11434/v1/chat/completions") {
        clock += 420;
        return jsonResponse({ choices: [{ message: { content: "OK" } }] });
      }
      if (url === "https://cloud.example.test/api/v1/local-models") {
        return jsonResponse({ endpoint: { kind: "text", status: "connected" } });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const status = await localModels.testLocalEndpoint("text", "http://127.0.0.1:11434/v1/", false);

    expect(status).toEqual({
      reachable: true,
      measuredMs: 420,
      meetsR1: true,
      statusLabel: "Local model: connected ✓",
    });
    expect(calls.map((c) => `${c.init?.method ?? "GET"} ${c.url}`)).toEqual([
      "GET http://127.0.0.1:11434/v1/models",
      "POST http://127.0.0.1:11434/v1/chat/completions",
      "PUT https://cloud.example.test/api/v1/local-models",
    ]);
    const chatBody = JSON.parse(String(calls[1]?.init?.body));
    expect(chatBody).toEqual({
      model: "local-model-1",
      messages: [{ role: "user", content: "Reply with OK" }],
      max_tokens: 8,
      temperature: 0,
    });
    const putBody = JSON.parse(String(calls[2]?.init?.body));
    expect(putBody).toEqual({
      kind: "text",
      base_url: "http://127.0.0.1:11434/v1",
      live_opt_in: false,
      reachable: true,
      measured_ms: 420,
    });
  });

  it("marks reachable > 1500 ms as slow (meetsR1 = false) and falls back to default model", async () => {
    let clock = 500;
    jest.spyOn(performance, "now").mockImplementation(() => clock);

    const calls: { url: string; init?: RequestInit }[] = [];
    globalThis.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url === "http://10.0.0.5:8080/v1/models") {
        return jsonResponse({ data: [] });
      }
      if (url === "http://10.0.0.5:8080/v1/chat/completions") {
        clock += 2150;
        return jsonResponse({ choices: [{ message: { content: "OK" } }] });
      }
      if (url === "https://cloud.example.test/api/v1/local-models") {
        return jsonResponse({ endpoint: { kind: "text", status: "connected" } });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const status = await localModels.testLocalEndpoint("text", "http://10.0.0.5:8080/v1", true);

    expect(status).toEqual({
      reachable: true,
      measuredMs: 2150,
      meetsR1: false,
      statusLabel: "Local model: connected ✓",
    });
    const chatBody = JSON.parse(String(calls[1]?.init?.body));
    expect(chatBody.model).toBe("default");
    const putBody = JSON.parse(String(calls[2]?.init?.body));
    expect(putBody).toEqual({
      kind: "text",
      base_url: "http://10.0.0.5:8080/v1",
      live_opt_in: true,
      reachable: true,
      measured_ms: 2150,
    });
  });

  it("reports unreachable on network error and persists reachable=false", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    globalThis.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url === "http://127.0.0.1:11434/v1/models") {
        throw new TypeError("Network request failed");
      }
      if (url === "https://cloud.example.test/api/v1/local-models") {
        return jsonResponse({ endpoint: { kind: "text", status: "unreachable" } });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const status = await localModels.testLocalEndpoint("text", "http://127.0.0.1:11434/v1", false);

    expect(status).toEqual({
      reachable: false,
      measuredMs: null,
      meetsR1: false,
      statusLabel: "Local model: unreachable",
    });
    expect(calls.map((c) => `${c.init?.method ?? "GET"} ${c.url}`)).toEqual([
      "GET http://127.0.0.1:11434/v1/models",
      "PUT https://cloud.example.test/api/v1/local-models",
    ]);
    const putBody = JSON.parse(String(calls[1]?.init?.body));
    expect(putBody).toEqual({
      kind: "text",
      base_url: "http://127.0.0.1:11434/v1",
      live_opt_in: false,
      reachable: false,
      measured_ms: null,
    });
  });

  it("probes GET /health for stt and tts endpoints", async () => {
    let clock = 200;
    jest.spyOn(performance, "now").mockImplementation(() => clock);

    const calls: { url: string; init?: RequestInit }[] = [];
    globalThis.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url === "http://127.0.0.1:8000/health") {
        clock += 180;
        return jsonResponse({ ok: true });
      }
      if (url === "https://cloud.example.test/api/v1/local-models") {
        return jsonResponse({ endpoint: { kind: "stt", status: "connected" } });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const status = await localModels.testLocalEndpoint("stt", "http://127.0.0.1:8000", false);

    expect(status).toEqual({
      reachable: true,
      measuredMs: 180,
      meetsR1: true,
      statusLabel: "Local model: connected ✓",
    });
    expect(calls.map((c) => `${c.init?.method ?? "GET"} ${c.url}`)).toEqual([
      "GET http://127.0.0.1:8000/health",
      "PUT https://cloud.example.test/api/v1/local-models",
    ]);
  });

  it("reports unreachable when local endpoint returns HTTP >= 400", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    globalThis.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url === "http://127.0.0.1:11434/v1/models") {
        return jsonResponse({ error: "unavailable" }, 503);
      }
      if (url === "https://cloud.example.test/api/v1/local-models") {
        return jsonResponse({ endpoint: { kind: "text", status: "unreachable" } });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const status = await localModels.testLocalEndpoint("text", "http://127.0.0.1:11434/v1", false);
    expect(status).toEqual({
      reachable: false,
      measuredMs: null,
      meetsR1: false,
      statusLabel: "Local model: unreachable",
    });
    expect(calls.map((c) => `${c.init?.method ?? "GET"} ${c.url}`)).toEqual([
      "GET http://127.0.0.1:11434/v1/models",
      "PUT https://cloud.example.test/api/v1/local-models",
    ]);
  });

  it("rejects forbidden or malformed URLs on the client without issuing fetch", async () => {
    const fetchMock = jest.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    for (const badUrl of [
      "http://169.254.169.254/latest/meta-data",
      "http://0177.0.0.1/",
      "http://2130706433/",
      "https://8.8.8.8/v1",
      "ftp://127.0.0.1:11434",
      "http://user:pass@127.0.0.1:11434/v1",
      "http://127.0.0.1:11434/v1/../admin",
      "http://127.0.0.1:11434/v1/%2e%2e/admin",
    ]) {
      await expect(localModels.testLocalEndpoint("text", badUrl, false)).rejects.toThrow();
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
