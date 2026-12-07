/** The model adapters' edges: key hosts, request shapes, stream parsing, errors (T-042). */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AnthropicChat,
  checkKeyHost,
  DemoModel,
  hasCredentials,
  isLocalEndpoint,
  keyEnvOf,
  MissingKey,
  makeLLM,
  makeStageLLM,
  OpenAIChat,
  ProxyHttpError,
  ProxyLLMAdapter,
  ProxyStreamError,
  shouldUseProxy,
  sseData,
} from "./adapters/llm.ts";
import { isRateLimitError } from "./quota.ts";
import { ModelRouter, type RouteResult } from "./router.ts";
import type { LLMChunk, LLMRequest, StageRoute } from "./types.ts";
import { realClock } from "./types.ts";

const REQ: LLMRequest = {
  system: "Be brief.",
  messages: [{ role: "user", content: "hi" }],
  max_tokens: 50,
  temperature: 0.2,
  settings: {},
};

function sse(events: string[], status = 200): Response {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new TextEncoder().encode(events.map((e) => `data: ${e}\n\n`).join("")));
      c.close();
    },
  });
  return new Response(body, { status });
}

type Sent = { url: string; init: RequestInit };
function recorder(response: () => Response) {
  const sent: Sent[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return response();
  }) as unknown as typeof fetch;
  return { sent, fetchFn };
}

const headersOf = (s: Sent | undefined) => (s?.init.headers ?? {}) as Record<string, string>;

async function collect(it: AsyncIterable<string>): Promise<string> {
  let out = "";
  for await (const t of it) out += t;
  return out;
}

async function collectChunks(it: AsyncIterable<LLMChunk>): Promise<LLMChunk[]> {
  const out: LLMChunk[] = [];
  for await (const c of it) out.push(c);
  return out;
}

describe("key hosts", () => {
  it("refuses unknown keys, user info in the address, and plain http", () => {
    expect(() => checkKeyHost("NOPE_API_KEY", "https://api.groq.com/v1")).toThrow(/not a known/);
    expect(() => checkKeyHost("GROQ_API_KEY", "https://u:p@api.groq.com/v1")).toThrow(/user info/);
    expect(() => checkKeyHost("GROQ_API_KEY", "http://api.groq.com/v1")).toThrow(/https/);
    expect(() => checkKeyHost("GROQ_API_KEY", "https://api.groq.com/openai/v1")).not.toThrow();
    expect(() => checkKeyHost("DEEPSEEK_API_KEY", "https://api.deepseek.com/v1")).not.toThrow();
    expect(() => checkKeyHost("DEEPSEEK_API_KEY", "https://evil.test/v1")).toThrow(
      /api\.deepseek\.com/,
    );
  });
  it("names the key each route needs, and whether it is there", () => {
    expect(keyEnvOf({ provider: "openai", model: "m" })).toBe("OPENAI_API_KEY");
    expect(keyEnvOf({ provider: "anthropic", model: "m" })).toBe("ANTHROPIC_API_KEY");
    expect(keyEnvOf({ provider: "openai_compatible", model: "m" })).toBeNull();
    expect(keyEnvOf({ provider: "fake", model: "m" })).toBeNull();
    expect(hasCredentials({ provider: "fake", model: "m" }, {})).toBe(true);
    expect(hasCredentials({ provider: "openai_compatible", model: "m" }, {})).toBe(true);
    expect(hasCredentials({ provider: "openai", model: "m" }, {})).toBe(false);
    expect(hasCredentials({ provider: "openai", model: "m" }, { OPENAI_API_KEY: "k" })).toBe(true);
    const groqRoute: StageRoute = {
      provider: "openai_compatible",
      model: "m",
      base_url: "https://api.groq.com/openai/v1",
      api_key_env: "GROQ_API_KEY",
    };
    expect(hasCredentials(groqRoute, {}, { GROQ_API_KEY: 1 })).toBe(false);
    expect(hasCredentials(groqRoute, {}, { GROQ_API_KEY: 1 }, false)).toBe(false);
    expect(hasCredentials(groqRoute, {}, { GROQ_API_KEY: 1 }, true)).toBe(true);
    expect(hasCredentials(groqRoute, {}, { GEMINI_API_KEY: 1 }, true)).toBe(false);
    expect(hasCredentials(groqRoute, {}, undefined, true)).toBe(false);
    expect(
      hasCredentials({ provider: "anthropic", model: "m" }, {}, { ANTHROPIC_API_KEY: 1 }, true),
    ).toBe(true);
  });

  it("distinguishes local endpoints from cloud routes for proxy routing", () => {
    const groqRoute: StageRoute = {
      provider: "openai_compatible",
      model: "m",
      base_url: "https://api.groq.com/openai/v1",
      api_key_env: "GROQ_API_KEY",
    };
    expect(isLocalEndpoint(groqRoute)).toBe(false);
    expect(isLocalEndpoint({ provider: "fake", model: "demo" })).toBe(false);
    expect(isLocalEndpoint({ provider: "openai", model: "m" })).toBe(false);
    expect(isLocalEndpoint({ provider: "openai_compatible", model: "m" })).toBe(true);
    expect(
      isLocalEndpoint({
        provider: "openai_compatible",
        model: "m",
        base_url: "http://127.0.0.1:11434/v1",
      }),
    ).toBe(true);
    expect(
      isLocalEndpoint({
        provider: "openai_compatible",
        model: "m",
        base_url: "https://localhost:8443/v1",
        api_key_env: "GROQ_API_KEY",
      }),
    ).toBe(true);
    expect(
      isLocalEndpoint({
        provider: "openai_compatible",
        model: "m",
        base_url: "https://192.168.1.25:8443/v1",
        api_key_env: "GROQ_API_KEY",
      }),
    ).toBe(true);
    expect(
      isLocalEndpoint({
        provider: "openai_compatible",
        model: "m",
        base_url: "https://10.0.0.5:8443/v1",
        api_key_env: "GROQ_API_KEY",
      }),
    ).toBe(true);
    expect(
      isLocalEndpoint({
        provider: "openai_compatible",
        model: "m",
        base_url: "https://172.16.0.5:8443/v1",
        api_key_env: "GROQ_API_KEY",
      }),
    ).toBe(true);
    expect(
      isLocalEndpoint({
        provider: "openai_compatible",
        model: "m",
        base_url: "https://[::1]:8443/v1",
        api_key_env: "GROQ_API_KEY",
      }),
    ).toBe(true);
    expect(
      isLocalEndpoint({
        provider: "openai_compatible",
        model: "m",
        base_url: "https://ollama.local:8443/v1",
        api_key_env: "GROQ_API_KEY",
      }),
    ).toBe(true);
    expect(
      isLocalEndpoint({
        provider: "openai_compatible",
        model: "m",
        api_key_env: "GROQ_API_KEY",
      }),
    ).toBe(false);
    expect(
      isLocalEndpoint({
        provider: "openai_compatible",
        model: "m",
        base_url: "not a url",
        api_key_env: "GROQ_API_KEY",
      }),
    ).toBe(false);

    const proxy = new ProxyLLMAdapter({
      url: "https://api.sotto.test/api/v1/llm/stream",
      stage: "suggest",
    });
    const proxyFactory = () => proxy;
    expect(shouldUseProxy(groqRoute, {}, undefined, true)).toBe(false);
    expect(shouldUseProxy(groqRoute, {}, proxyFactory, false)).toBe(false);
    expect(shouldUseProxy({ provider: "fake", model: "demo" }, {}, proxyFactory, true)).toBe(false);
    expect(
      shouldUseProxy(
        { provider: "openai_compatible", model: "m", base_url: "http://127.0.0.1:11434/v1" },
        {},
        proxyFactory,
        true,
      ),
    ).toBe(false);
    expect(shouldUseProxy(groqRoute, { GROQ_API_KEY: "k" }, proxyFactory, true)).toBe(false);
    expect(shouldUseProxy(groqRoute, {}, proxyFactory, true)).toBe(true);
    expect(
      makeStageLLM("suggest", groqRoute, {
        keys: {},
        clock: realClock,
        proxyFactory,
        proxyEnabled: true,
      }),
    ).toBe(proxy);
    expect(
      makeStageLLM("suggest", groqRoute, {
        keys: { GROQ_API_KEY: "k" },
        clock: realClock,
        proxyFactory,
        proxyEnabled: true,
      }),
    ).toBeInstanceOf(OpenAIChat);
  });
});

describe("OpenAI-compatible chat", () => {
  it("streams deltas, skips junk lines and stops at [DONE]", async () => {
    const { sent, fetchFn } = recorder(() =>
      sse([
        "not json",
        JSON.stringify({ choices: [{ delta: { content: "Hel" } }] }),
        JSON.stringify({ choices: [{ delta: { content: null } }] }),
        JSON.stringify({ choices: [{ delta: { content: "lo" } }] }),
        "[DONE]",
        JSON.stringify({ choices: [{ delta: { content: "never" } }] }),
      ]),
    );
    const chat = new OpenAIChat("openai_compatible", "m", "https://api.groq.com/v1/", "k", fetchFn);
    const req = { ...REQ, settings: { reasoning_effort: "low" } };
    expect(await collect(chat.stream(req, new AbortController().signal))).toBe("Hello");
    const body = JSON.parse(String(sent[0]?.init.body));
    expect(sent[0]?.url).toBe("https://api.groq.com/v1/chat/completions");
    expect(body.messages[0]).toEqual({ role: "system", content: "Be brief." });
    expect(body).toMatchObject({ max_tokens: 50, temperature: 0.2, reasoning_effort: "low" });
    expect(headersOf(sent[0]).authorization).toBe("Bearer k");

    // Undefined/null reasoning_effort must NOT be serialized into payload
    await collect(
      chat.stream(
        { ...REQ, settings: { reasoning_effort: undefined } },
        new AbortController().signal,
      ),
    );
    expect("reasoning_effort" in JSON.parse(String(sent[1]?.init.body))).toBe(false);
  });
  it("uses max_completion_tokens for OpenAI itself and sends no key header without a key", async () => {
    const { sent, fetchFn } = recorder(() => sse(["[DONE]"]));
    const openai = new OpenAIChat("openai", "m", "https://api.openai.com/v1", "k", fetchFn);
    await collect(openai.stream({ ...REQ, system: "" }, new AbortController().signal));
    const body = JSON.parse(String(sent[0]?.init.body));
    expect(body.max_completion_tokens).toBe(50);
    expect(body.max_tokens).toBeUndefined();
    expect(body.messages).toEqual(REQ.messages);
    const local = new OpenAIChat(
      "openai_compatible",
      "m",
      "http://127.0.0.1:11434/v1",
      null,
      fetchFn,
    );
    await collect(local.stream(REQ, new AbortController().signal));
    expect(headersOf(sent[1]).authorization).toBeUndefined();
  });
  it("reports the vendor's status and a short detail on failure", async () => {
    const { fetchFn } = recorder(() => new Response("rate limited", { status: 429 }));
    const chat = new OpenAIChat("openai_compatible", "m", "https://api.groq.com/v1", "k", fetchFn);
    await expect(collect(chat.stream(REQ, new AbortController().signal))).rejects.toThrow(
      "openai_compatible answered 429: rate limited",
    );
  });
  it("warms the connection and never throws doing so", async () => {
    const { sent, fetchFn } = recorder(() => new Response("{}"));
    await new OpenAIChat("p", "m", "https://api.groq.com/v1", "k", fetchFn).warm();
    expect(sent[0]?.url).toBe("https://api.groq.com/v1/models");
    const broken = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    await expect(new OpenAIChat("p", "m", "https://x.test/v1", null, broken).warm()).resolves.toBe(
      undefined,
    );
  });

  it("requests stream_options usage, parses cached_tokens, and caches 400/422 fallback", async () => {
    const bodies: Record<string, unknown>[] = [];
    const fetchFn = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      bodies.push(body);
      if ("stream_options" in body) {
        return new Response(
          JSON.stringify({ error: { message: "Extra inputs are not permitted: stream_options" } }),
          { status: 422 },
        );
      }
      return sse([
        JSON.stringify({ choices: [{ delta: { content: "SAY: Yes." } }] }),
        JSON.stringify({
          choices: [],
          usage: {
            prompt_tokens: 100,
            completion_tokens: 12,
            prompt_tokens_details: { cached_tokens: 60 },
          },
        }),
        "[DONE]",
      ]);
    }) as unknown as typeof fetch;

    const chat = new OpenAIChat(
      "openai_compatible",
      "m",
      "http://127.0.0.1:11434/v1",
      null,
      fetchFn,
    );
    const chunks1 = await collectChunks(chat.streamChunks(REQ, new AbortController().signal));
    expect(chunks1.map((c) => c.text).join("")).toBe("SAY: Yes.");
    expect(chunks1.find((c) => c.usage)?.usage).toEqual({
      prompt_tokens: 100,
      completion_tokens: 12,
      cached_tokens: 60,
    });
    expect(bodies).toHaveLength(2);
    expect("stream_options" in (bodies[0] ?? {})).toBe(true);
    expect("stream_options" in (bodies[1] ?? {})).toBe(false);

    // Next turn never sends stream_options again (0 extra RTT).
    await collectChunks(chat.streamChunks(REQ, new AbortController().signal));
    expect(bodies).toHaveLength(3);
    expect("stream_options" in (bodies[2] ?? {})).toBe(false);

    // Unrelated 400 re-throws without retrying.
    let badCalls = 0;
    const badFetch = (async () => {
      badCalls += 1;
      return new Response(JSON.stringify({ error: { message: "bad model name" } }), {
        status: 400,
      });
    }) as unknown as typeof fetch;
    const bad = new OpenAIChat(
      "openai_compatible",
      "bad",
      "http://127.0.0.1:11434/v1",
      null,
      badFetch,
    );
    await expect(collect(bad.stream(REQ, new AbortController().signal))).rejects.toThrow(
      "bad model name",
    );
    expect(badCalls).toBe(1);

    // Retry fails after stripping stream_options -> throws retry HTTP status cleanly
    const retryFail = new OpenAIChat(
      "openai_compatible",
      "m",
      "http://127.0.0.1:11434/v1",
      null,
      (async (_u: string, init: RequestInit) => {
        const b = JSON.parse(String(init.body)) as Record<string, unknown>;
        if ("stream_options" in b) return new Response("stream_options invalid", { status: 400 });
        return new Response("upstream crash", { status: 500 });
      }) as unknown as typeof fetch,
    );
    await expect(collect(retryFail.stream(REQ, new AbortController().signal))).rejects.toThrow(
      "answered 500: upstream crash",
    );

    // Same SSE chunk carrying BOTH text delta and usage object
    const combined = new OpenAIChat(
      "openai_compatible",
      "m",
      "http://127.0.0.1:11434/v1",
      null,
      (async () =>
        sse([
          JSON.stringify({
            choices: [{ delta: { content: "Hi" } }],
            usage: { prompt_tokens: 10, completion_tokens: 2, cached_tokens: 4 },
          }),
          "[DONE]",
        ])) as unknown as typeof fetch,
    );
    const combChunks = await collectChunks(
      combined.streamChunks(REQ, new AbortController().signal),
    );
    expect(combChunks).toEqual([
      { text: "Hi", usage: { prompt_tokens: 10, completion_tokens: 2, cached_tokens: 4 } },
    ]);
  });

  it("propagates 429 statusCode and Retry-After header ms", async () => {
    const fetchFn = (async () =>
      new Response("rate limit", {
        status: 429,
        headers: { "Retry-After": "4" },
      })) as unknown as typeof fetch;
    const chat = new OpenAIChat("openai_compatible", "m", "https://api.groq.com/v1", "k", fetchFn);
    let caught: unknown;
    try {
      await collect(chat.stream(REQ, new AbortController().signal));
    } catch (e) {
      caught = e;
    }
    expect((caught as { statusCode?: number; retryAfterMs?: number }).statusCode).toBe(429);
    expect((caught as { statusCode?: number; retryAfterMs?: number }).retryAfterMs).toBe(4000);
  });

  it("drops DeepSeek reasoning_content, parses prompt_cache_hit_tokens, and caches reasoning_effort 400/422 fallback", async () => {
    const dsSent: Sent[] = [];
    const dsFetch = (async (url: string, init: RequestInit) => {
      dsSent.push({ url, init });
      return sse([
        JSON.stringify({
          choices: [{ delta: { reasoning_content: "Hidden thought" } }],
        }),
        JSON.stringify({
          choices: [{ delta: { content: "SAY: Ten percent." } }],
        }),
        JSON.stringify({
          choices: [],
          usage: {
            prompt_tokens: 200,
            completion_tokens: 6,
            prompt_cache_hit_tokens: 150,
            prompt_cache_miss_tokens: 50,
          },
        }),
        "[DONE]",
      ]);
    }) as unknown as typeof fetch;

    const ds = new OpenAIChat(
      "openai_compatible",
      "deepseek-flash",
      "https://api.deepseek.com/v1",
      "ds-key",
      dsFetch,
    );
    const dsChunks = await collectChunks(
      ds.streamChunks(
        { ...REQ, settings: { reasoning_effort: "none" } },
        new AbortController().signal,
      ),
    );
    expect(dsChunks.map((c) => c.text).join("")).toBe("SAY: Ten percent.");
    expect(dsChunks.find((c) => c.usage)?.usage).toEqual({
      prompt_tokens: 200,
      completion_tokens: 6,
      cached_tokens: 150,
    });
    expect(dsSent[0]?.url).toBe("https://api.deepseek.com/v1/chat/completions");
    expect(JSON.parse(String(dsSent[0]?.init.body))).toMatchObject({
      model: "deepseek-flash",
      reasoning_effort: "none",
      stream_options: { include_usage: true },
    });

    // Cached fallback when an endpoint rejects reasoning_effort (and/or generic extra inputs)
    const bodies: Record<string, unknown>[] = [];
    const fallbackFetch = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      bodies.push(body);
      if ("reasoning_effort" in body) {
        return new Response(
          JSON.stringify({ error: { message: "Unknown field: reasoning_effort" } }),
          { status: 400 },
        );
      }
      return sse([JSON.stringify({ choices: [{ delta: { content: "Ok" } }] }), "[DONE]"]);
    }) as unknown as typeof fetch;

    const compat = new OpenAIChat(
      "openai_compatible",
      "m",
      "http://127.0.0.1:11434/v1",
      null,
      fallbackFetch,
    );
    const req = { ...REQ, settings: { reasoning_effort: "none" } };
    expect(await collect(compat.stream(req, new AbortController().signal))).toBe("Ok");
    expect(bodies).toHaveLength(2);
    expect("reasoning_effort" in (bodies[0] ?? {})).toBe(true);
    expect("reasoning_effort" in (bodies[1] ?? {})).toBe(false);

    // Subsequent request remembers reasoning_effort is unsupported (0 extra RTT)
    expect(await collect(compat.stream(req, new AbortController().signal))).toBe("Ok");
    expect(bodies).toHaveLength(3);
    expect("reasoning_effort" in (bodies[2] ?? {})).toBe(false);

    // Generic unknown-field rejection strips stream_options first, then reasoning_effort
    const genericBodies: Record<string, unknown>[] = [];
    const genericChat = new OpenAIChat(
      "openai_compatible",
      "m",
      "http://127.0.0.1:11434/v1",
      null,
      (async (_u: string, init: RequestInit) => {
        const b = JSON.parse(String(init.body)) as Record<string, unknown>;
        genericBodies.push(b);
        if ("stream_options" in b || "reasoning_effort" in b) {
          return new Response(
            JSON.stringify({ error: { message: "Additional properties are not allowed" } }),
            { status: 422 },
          );
        }
        return sse([JSON.stringify({ choices: [{ delta: { content: "Ok" } }] }), "[DONE]"]);
      }) as unknown as typeof fetch,
    );
    expect(await collect(genericChat.stream(req, new AbortController().signal))).toBe("Ok");
    expect(genericBodies).toHaveLength(3);
    expect("stream_options" in (genericBodies[2] ?? {})).toBe(false);
    expect("reasoning_effort" in (genericBodies[2] ?? {})).toBe(false);
  });
});

describe("Anthropic chat", () => {
  it("streams text deltas, caches the system prompt and passes thinking settings", async () => {
    const { sent, fetchFn } = recorder(() =>
      sse([
        "{bad",
        JSON.stringify({ type: "message_start" }),
        JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "Hi" } }),
        JSON.stringify({ type: "content_block_delta", delta: { type: "input_json_delta" } }),
        JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "" } }),
        JSON.stringify({ type: "message_stop" }),
        JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "x" } }),
      ]),
    );
    const chat = new AnthropicChat("claude-model", "k", fetchFn);
    const req = { ...REQ, settings: { thinking: { type: "disabled" } } };
    expect(await collect(chat.stream(req, new AbortController().signal))).toBe("Hi");
    const body = JSON.parse(String(sent[0]?.init.body));
    expect(body.system[0]).toMatchObject({
      text: "Be brief.",
      cache_control: { type: "ephemeral" },
    });
    expect(body.thinking).toEqual({ type: "disabled" });
    expect(headersOf(sent[0])["x-api-key"]).toBe("k");
    expect(headersOf(sent[0])["anthropic-dangerous-direct-browser-access"]).toBeUndefined();
  });
  it("sends no system block when there is none, and fails on an error event or status", async () => {
    const { sent, fetchFn } = recorder(() => sse([JSON.stringify({ type: "error" })]));
    const chat = new AnthropicChat("m", "k", fetchFn);
    await expect(
      collect(chat.stream({ ...REQ, system: "" }, new AbortController().signal)),
    ).rejects.toThrow("anthropic stream error");
    expect(JSON.parse(String(sent[0]?.init.body)).system).toBeUndefined();
    const down = recorder(() => new Response("", { status: 529 }));
    await expect(
      collect(new AnthropicChat("m", "k", down.fetchFn).stream(REQ, new AbortController().signal)),
    ).rejects.toThrow("anthropic answered 529");
  });
  it("warms without throwing", async () => {
    const broken = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    await expect(new AnthropicChat("m", "k", broken).warm()).resolves.toBe(undefined);
    const ok = recorder(() => new Response("{}"));
    await new AnthropicChat("m", "k", ok.fetchFn).warm();
    expect(ok.sent[0]?.url).toBe("https://api.anthropic.com/v1/models");
  });

  it("parses cache_read_input_tokens and cache_creation_input_tokens across message_start and message_delta", async () => {
    const { sent, fetchFn } = recorder(() =>
      sse([
        JSON.stringify({
          type: "message_start",
          message: {
            usage: {
              input_tokens: 50,
              cache_creation_input_tokens: 50,
              cache_read_input_tokens: 300,
              output_tokens: 1,
            },
          },
        }),
        JSON.stringify({
          type: "content_block_delta",
          delta: { type: "text_delta", text: "SAY: Paid upfront." },
        }),
        JSON.stringify({
          type: "message_delta",
          usage: { output_tokens: 15 },
        }),
        JSON.stringify({ type: "message_stop" }),
      ]),
    );
    const chat = new AnthropicChat("claude-test", "k", fetchFn);
    const req: LLMRequest = {
      ...REQ,
      system: "Static prefix.\nDynamic suffix.",
      cacheable_prefix: "Static prefix.",
    };
    const chunks = await collectChunks(chat.streamChunks(req, new AbortController().signal));
    expect(chunks.map((c) => c.text).join("")).toBe("SAY: Paid upfront.");
    expect(chunks.find((c) => c.usage)?.usage).toEqual({
      prompt_tokens: 400,
      completion_tokens: 15,
      cached_tokens: 300,
      cache_read_input_tokens: 300,
      cache_creation_input_tokens: 50,
    });
    const body = JSON.parse(String(sent[0]?.init.body));
    expect(body.system).toEqual([
      { type: "text", text: "Static prefix.", cache_control: { type: "ephemeral" } },
      { type: "text", text: "\nDynamic suffix." },
    ]);

    // Prefix mismatch falls back to single ephemeral block; message_stop emits message_start usage
    const { sent: missSent, fetchFn: missFetch } = recorder(() =>
      sse([
        JSON.stringify({
          type: "message_start",
          message: {
            usage: {
              input_tokens: 25,
              cache_creation_input_tokens: 5,
              cache_read_input_tokens: 10,
            },
          },
        }),
        JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "Ok" } }),
        JSON.stringify({ type: "message_stop" }),
      ]),
    );
    const missChunks = await collectChunks(
      new AnthropicChat("claude-test", "k", missFetch).streamChunks(
        { ...REQ, system: "Full prompt", cacheable_prefix: "Different" },
        new AbortController().signal,
      ),
    );
    expect(JSON.parse(String(missSent[0]?.init.body)).system).toEqual([
      { type: "text", text: "Full prompt", cache_control: { type: "ephemeral" } },
    ]);
    expect(missChunks.at(-1)?.usage).toMatchObject({
      prompt_tokens: 40,
      cached_tokens: 10,
      cache_creation_input_tokens: 5,
    });
  });
});

describe("demo model", () => {
  afterEach(() => vi.useRealTimers());

  it("coaches an Arabic objection in Arabic and stops cleanly on mid-stream abort", async () => {
    const instantClock = { now: () => 0, sleep: async () => {} };
    const m = new DemoModel(instantClock, 0, 0);
    const ar = {
      ...REQ,
      messages: [{ role: "user" as const, content: "Kind of turn: objection in Arabic" }],
    };
    expect(await collect(m.stream(ar, new AbortController().signal))).toMatch(/^SAY: أفهمك/);
    const v6 = {
      ...REQ,
      messages: [
        {
          role: "user" as const,
          content: "Turn kind: objection | Target language: Arabic | Allowed verdicts: SAY",
        },
      ],
    };
    expect(await collect(m.stream(v6, new AbortController().signal))).toMatch(/^SAY: أفهمك/);
    const ctrl = new AbortController();
    ctrl.abort();
    expect(await collect(m.stream(REQ, ctrl.signal))).toBe("");

    // Abort mid-stream between words
    const slow = new DemoModel(instantClock, 0, 20);
    const midCtrl = new AbortController();
    const got: string[] = [];
    for await (const ch of slow.stream(ar, midCtrl.signal)) {
      got.push(ch);
      midCtrl.abort();
    }
    expect(got).toHaveLength(1);
    await expect(m.warm()).resolves.toBe(undefined);
  });
});

describe("makeLLM", () => {
  const route = (provider: string, extra: Record<string, unknown> = {}) => ({
    provider,
    model: "m",
    ...extra,
  });
  it("builds each vendor's adapter only with its key, on its own host", () => {
    expect(makeLLM(route("fake"), {}, realClock)).toBeInstanceOf(DemoModel);
    expect(() => makeLLM(route("anthropic"), {}, realClock)).toThrow(MissingKey);
    expect(makeLLM(route("anthropic"), { ANTHROPIC_API_KEY: "k" }, realClock)).toBeInstanceOf(
      AnthropicChat,
    );
    expect(() => makeLLM(route("openai"), {}, realClock)).toThrow(MissingKey);
    expect(makeLLM(route("openai"), { OPENAI_API_KEY: "k" }, realClock)).toBeInstanceOf(OpenAIChat);
    expect(() =>
      makeLLM(
        route("openai", { base_url: "https://evil.test/v1" }),
        { OPENAI_API_KEY: "k" },
        realClock,
      ),
    ).toThrow(/may only be sent/);
    expect(() => makeLLM(route("openai_compatible"), {}, realClock)).toThrow(/base_url/);
    const groq = route("openai_compatible", {
      base_url: "https://api.groq.com/openai/v1",
      api_key_env: "GROQ_API_KEY",
    });
    expect(() => makeLLM(groq, {}, realClock)).toThrow(MissingKey);
    expect(makeLLM(groq, { GROQ_API_KEY: "k" }, realClock)).toBeInstanceOf(OpenAIChat);
    const ollama = route("openai_compatible", { base_url: "http://127.0.0.1:11434/v1" });
    expect(makeLLM(ollama, {}, realClock)).toBeInstanceOf(OpenAIChat);
    expect(() => makeLLM(route("mystery"), {}, realClock)).toThrow(/unknown provider/);
  });
});

function rawSse(chunks: string[], status = 200): Response {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      const enc = new TextEncoder();
      for (const ch of chunks) c.enqueue(enc.encode(ch));
      c.close();
    },
  });
  return new Response(body, { status });
}

describe("ProxyLLMAdapter", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("sends allowlisted request fields without model/base_url/api_key and streams text + usage", async () => {
    const sent: Sent[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      sent.push({ url, init });
      return rawSse([
        "data: not-json\n\n",
        "data: null\n\n",
        'data: {"te',
        'xt":"Hel"}\n\n',
        'data: {"text":""}\n\n',
        'data: {"text":"lo',
        '"}\n\n',
        'data: {"usage":{"input_tokens":120,"output_tokens":35,"cache_read_input_tokens":40,"cache_creation_input_tokens":10}}\n\n',
        "data: [DONE]\n\n",
        'data: {"text":"never"}\n\n',
      ]);
    }) as unknown as typeof fetch;

    const adapter = new ProxyLLMAdapter({
      url: "https://api.sotto.test/api/v1/llm/stream",
      stage: "suggest",
      callId: "call-123",
      fetchFn,
      headers: async () => ({ authorization: "Bearer tok", "x-sotto-transport": "bearer" }),
      credentials: "include",
    });

    await expect(adapter.warm()).resolves.toBeUndefined();
    const req: LLMRequest = {
      system: "System prompt",
      messages: [{ role: "user", content: "hi" }],
      max_tokens: 250,
      temperature: 0.3,
      cacheable_prefix: "System",
      settings: {
        thinking: { type: "disabled" },
        reasoning_effort: "low",
        model: "evil-model",
        base_url: "https://evil.test",
        api_key: "sk-evil",
        max_tokens: 9999,
      },
    };
    const chunks = await collectChunks(adapter.streamChunks(req, new AbortController().signal));
    expect(chunks).toEqual([
      { text: "Hel" },
      { text: "lo" },
      {
        text: "",
        usage: {
          prompt_tokens: 120,
          completion_tokens: 35,
          cached_tokens: 40,
          cache_read_input_tokens: 40,
          cache_creation_input_tokens: 10,
        },
      },
    ]);

    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe("https://api.sotto.test/api/v1/llm/stream");
    expect(sent[0]?.init.method).toBe("POST");
    expect(sent[0]?.init.credentials).toBe("include");
    expect(headersOf(sent[0])).toEqual({
      "content-type": "application/json",
      authorization: "Bearer tok",
      "x-sotto-transport": "bearer",
    });
    const body = JSON.parse(String(sent[0]?.init.body)) as Record<string, unknown>;
    expect(body).toEqual({
      stage: "suggest",
      call_id: "call-123",
      system: "System prompt",
      messages: [{ role: "user", content: "hi" }],
      max_tokens: 250,
      temperature: 0.3,
      cacheable_prefix: "System",
      settings: {
        thinking: { type: "disabled" },
        reasoning_effort: "low",
      },
    });
    expect("model" in body).toBe(false);
    expect("base_url" in body).toBe(false);
    expect("api_key" in body).toBe(false);

    // Optional fields omitted when absent, and stream() yields plain text chunks
    expect(
      await collect(
        adapter.stream(
          { ...REQ, settings: { reasoning_effort: undefined } },
          new AbortController().signal,
        ),
      ),
    ).toBe("Hello");
    const body2 = JSON.parse(String(sent[1]?.init.body)) as Record<string, unknown>;
    expect("cacheable_prefix" in body2).toBe(false);
    expect("settings" in body2).toBe(false);

    const minimal = new ProxyLLMAdapter({
      url: "https://api.sotto.test/api/v1/llm/stream",
      stage: "summary",
      fetchFn: (async (u: string, init: RequestInit) => {
        sent.push({ url: u, init });
        return rawSse([
          'data: {"text":"Ok","usage":{"input_tokens":10,"output_tokens":2}}\n\n',
          "data: [DONE]\n\n",
        ]);
      }) as unknown as typeof fetch,
    });
    const minChunks = await collectChunks(minimal.streamChunks(REQ, new AbortController().signal));
    expect(minChunks).toEqual([
      { text: "Ok", usage: { prompt_tokens: 10, completion_tokens: 2, cached_tokens: 0 } },
    ]);
    const minReq = sent[2];
    expect(minReq?.init.credentials).toBeUndefined();
    expect("call_id" in JSON.parse(String(minReq?.init.body))).toBe(false);

    // Zero/missing usage subfields and global fetch fallback
    vi.stubGlobal("fetch", (async () =>
      rawSse([
        'data: {"usage":{"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}\n\n',
        "data: [DONE]\n\n",
      ])) as unknown as typeof fetch);
    const defaultFetchAdapter = new ProxyLLMAdapter({
      url: "https://api.sotto.test/api/v1/llm/stream",
      stage: "summary",
    });
    expect(
      await collectChunks(defaultFetchAdapter.streamChunks(REQ, new AbortController().signal)),
    ).toEqual([
      {
        text: "",
        usage: {
          prompt_tokens: 0,
          completion_tokens: 0,
          cached_tokens: 0,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      },
    ]);
  });

  it("throws ProxyStreamError on mid-stream error events and ProxyHttpError on empty body", async () => {
    const adapter = new ProxyLLMAdapter({
      url: "https://api.sotto.test/api/v1/llm/stream",
      stage: "suggest",
      fetchFn: (async () =>
        rawSse([
          'data: {"text":"part"}\n\n',
          'data: {"error":"upstream_failed"}\n\n',
        ])) as unknown as typeof fetch,
    });
    let caught: unknown;
    try {
      await collect(adapter.stream(REQ, new AbortController().signal));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ProxyStreamError);
    expect((caught as ProxyStreamError).code).toBe("upstream_failed");

    const emptyBody = new ProxyLLMAdapter({
      url: "https://api.sotto.test/api/v1/llm/stream",
      stage: "suggest",
      fetchFn: (async () => new Response(null, { status: 200 })) as unknown as typeof fetch,
    });
    await expect(
      collect(emptyBody.stream(REQ, new AbortController().signal)),
    ).rejects.toBeInstanceOf(ProxyHttpError);
  });

  it.each([
    [402, "plan_blocked", "Plan limit reached", undefined],
    [403, "feature_unavailable", "Feature unavailable", undefined],
    [403, "forbidden", "Forbidden", undefined],
    [404, "not_found", "Not found", undefined],
    [400, "no_key", "Missing key", undefined],
    [400, "invalid", "Invalid payload", undefined],
    [429, "rate_limited", "Too many requests", "5"],
  ] as const)(
    "maps non-200 JSON error %i (%s) onto ProxyHttpError with status and code",
    async (status, code, message, retryAfter) => {
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (retryAfter) headers["retry-after"] = retryAfter;
      const adapter = new ProxyLLMAdapter({
        url: "https://api.sotto.test/api/v1/llm/stream",
        stage: "suggest",
        fetchFn: (async () =>
          new Response(JSON.stringify({ error: message, code }), {
            status,
            headers,
          })) as unknown as typeof fetch,
      });
      let caught: unknown;
      try {
        await collect(adapter.stream(REQ, new AbortController().signal));
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ProxyHttpError);
      const httpErr = caught as ProxyHttpError;
      expect(httpErr.status).toBe(status);
      expect(httpErr.statusCode).toBe(status);
      expect(httpErr.code).toBe(code);
      expect(httpErr.message).toContain(message);
      if (status === 429) {
        expect(isRateLimitError(httpErr)).toBe(true);
        expect(httpErr.retryAfterMs).toBe(5000);
      }
    },
  );

  it("handles non-JSON, empty, and unreadable error responses cleanly", async () => {
    const adapter = new ProxyLLMAdapter({
      url: "https://api.sotto.test/api/v1/llm/stream",
      stage: "suggest",
      fetchFn: (async () =>
        new Response("Bad Gateway", { status: 502 })) as unknown as typeof fetch,
    });
    let caught: unknown;
    try {
      await collect(adapter.stream(REQ, new AbortController().signal));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ProxyHttpError);
    expect((caught as ProxyHttpError).status).toBe(502);
    expect((caught as ProxyHttpError).code).toBeUndefined();
    expect((caught as ProxyHttpError).message).toContain("Bad Gateway");

    const emptyErr = new ProxyLLMAdapter({
      url: "https://api.sotto.test/api/v1/llm/stream",
      stage: "suggest",
      fetchFn: (async () => new Response("", { status: 500 })) as unknown as typeof fetch,
    });
    await expect(collect(emptyErr.stream(REQ, new AbortController().signal))).rejects.toThrow(
      "proxy answered 500",
    );

    const jsonWithoutCode = new ProxyLLMAdapter({
      url: "https://api.sotto.test/api/v1/llm/stream",
      stage: "suggest",
      fetchFn: (async () =>
        new Response(JSON.stringify({ detail: "ignored" }), {
          status: 400,
        })) as unknown as typeof fetch,
    });
    await expect(
      collect(jsonWithoutCode.stream(REQ, new AbortController().signal)),
    ).rejects.toMatchObject({ status: 400, code: undefined });

    const unreadableErr = new ProxyLLMAdapter({
      url: "https://api.sotto.test/api/v1/llm/stream",
      stage: "suggest",
      fetchFn: (async () =>
        ({
          ok: false,
          status: 503,
          text: async () => {
            throw new Error("boom");
          },
        }) as unknown as Response) as unknown as typeof fetch,
    });
    await expect(
      collect(unreadableErr.stream(REQ, new AbortController().signal)),
    ).rejects.toMatchObject({ status: 503, code: undefined });
  });

  it("honours abort signals before fetch, during headers(), and mid-stream for backup failover", async () => {
    let called = false;
    const preAborted = new AbortController();
    preAborted.abort("cancelled-by-caller");
    const directStream = new ReadableStream<Uint8Array>({ start() {} });
    await expect(
      (async () => {
        for await (const _ of sseData(directStream, preAborted.signal)) {
          /* unreachable */
        }
      })(),
    ).rejects.toThrow("cancelled-by-caller");
    const nonStringAbort = new AbortController();
    nonStringAbort.abort(42);
    await expect(
      collect(
        new ProxyLLMAdapter({
          url: "https://api.sotto.test/api/v1/llm/stream",
          stage: "suggest",
        }).stream(REQ, nonStringAbort.signal),
      ),
    ).rejects.toThrow("Aborted");
    const adapter = new ProxyLLMAdapter({
      url: "https://api.sotto.test/api/v1/llm/stream",
      stage: "suggest",
      fetchFn: (async () => {
        called = true;
        return rawSse(["data: [DONE]\n\n"]);
      }) as unknown as typeof fetch,
    });
    await expect(collect(adapter.stream(REQ, preAborted.signal))).rejects.toThrow();
    expect(called).toBe(false);

    // Abort while async headers() resolves
    const headerAbort = new AbortController();
    const headerAdapter = new ProxyLLMAdapter({
      url: "https://api.sotto.test/api/v1/llm/stream",
      stage: "suggest",
      headers: async () => {
        headerAbort.abort();
        return { authorization: "Bearer x" };
      },
      fetchFn: (async () => {
        called = true;
        return rawSse(["data: [DONE]\n\n"]);
      }) as unknown as typeof fetch,
    });
    await expect(collect(headerAdapter.stream(REQ, headerAbort.signal))).rejects.toThrow();
    expect(called).toBe(false);

    // Mid-stream abort unblocks a hanging ReadableStream immediately
    const midAbort = new AbortController();
    const hanging = new ProxyLLMAdapter({
      url: "https://api.sotto.test/api/v1/llm/stream",
      stage: "suggest",
      fetchFn: (async () => {
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new TextEncoder().encode('data: {"text":"first"}\n\n'));
            // Intentionally never closes unless aborted/cancelled
          },
        });
        return new Response(body, { status: 200 });
      }) as unknown as typeof fetch,
    });
    const seen: string[] = [];
    await expect(
      (async () => {
        for await (const chunk of hanging.stream(REQ, midAbort.signal)) {
          seen.push(chunk);
          midAbort.abort();
        }
      })(),
    ).rejects.toThrow();
    expect(seen).toEqual(["first"]);

    // Router backup failover: primary stalls past first_token_ms and gets aborted when backup wins
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
    const primarySignals: AbortSignal[] = [];
    const primaryProxy = new ProxyLLMAdapter({
      url: "https://api.sotto.test/api/v1/llm/stream",
      stage: "suggest",
      fetchFn: (async (_u: string, init: RequestInit) => {
        if (init.signal) primarySignals.push(init.signal);
        return new Response(new ReadableStream<Uint8Array>({ start() {} }), { status: 200 });
      }) as unknown as typeof fetch,
    });
    const backupProxy = new ProxyLLMAdapter({
      url: "https://api.sotto.test/api/v1/llm/stream",
      stage: "suggest_backup",
      fetchFn: (async () =>
        rawSse([
          'data: {"text":"Backup won"}\n\n',
          'data: {"usage":{"input_tokens":50,"output_tokens":10}}\n\n',
          "data: [DONE]\n\n",
        ])) as unknown as typeof fetch,
    });
    const router = new ModelRouter(
      {
        suggest: {
          provider: "openai_compatible",
          model: "p",
          first_token_ms: 50,
          api_key_env: "GROQ_API_KEY",
        },
        suggest_backup: {
          provider: "openai_compatible",
          model: "b",
          api_key_env: "GEMINI_API_KEY",
        },
      },
      (r) => (r.model === "p" ? primaryProxy : backupProxy),
      realClock,
    );
    const result: RouteResult = {};
    const outPromise = collect(router.stream("suggest", REQ, { t0: realClock.now(), result }));
    await vi.advanceTimersByTimeAsync(100);
    expect(await outPromise).toBe("Backup won");
    expect(result.winner).toBe("backup");
    expect(result.fallbackReason).toBe("timeout");
    expect(result.promptTokens).toBe(50);
    expect(result.completionTokens).toBe(10);
    expect(primarySignals[0]?.aborted).toBe(true);
    vi.useRealTimers();
  });
});
