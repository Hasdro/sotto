/**
 * Model adapters for the client engine (D-022), over plain `fetch` + server-sent events, no SDK:
 * OpenAI Chat Completions (also any OpenAI-compatible endpoint: Groq, Gemini's OpenAI endpoint,
 * OpenRouter, Ollama…), Anthropic Messages, and the offline demo model.
 *
 * Each key only ever goes to its own vendor's host over https (D-016), checked before sending.
 * Docs: platform.openai.com/docs/api-reference/chat/create (stream), docs.claude.com streaming.
 */
import type { Clock, LLMAdapter, LLMChunk, LLMRequest, LLMUsage, StageRoute } from "../types.ts";

/** The one host each platform key may be sent to (sotto_worker/adapters/factory.py). */
export const KEY_HOSTS: Record<string, string> = {
  GROQ_API_KEY: "api.groq.com",
  GEMINI_API_KEY: "generativelanguage.googleapis.com",
  OPENROUTER_API_KEY: "openrouter.ai",
  OPENAI_API_KEY: "api.openai.com",
  ANTHROPIC_API_KEY: "api.anthropic.com",
  DEEPSEEK_API_KEY: "api.deepseek.com",
  CEREBRAS_API_KEY: "api.cerebras.ai",
};
/** A custom provider's key (D-084): ENDPOINT_<SLUG>_KEY, bound to the endpoint the server
 * registered it with — the route's own base_url host is the allowed host. */
const ENDPOINT_KEY = /^ENDPOINT_[A-Z0-9]+_KEY$/;
const OPENAI_BASE = "https://api.openai.com/v1";
const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";

export type Fetch = typeof fetch;

export class MissingKey extends Error {}

export function checkKeyHost(keyEnv: string, url: string): void {
  const u = new URL(url);
  if (u.username || u.password) throw new Error(`${keyEnv}: the address must not carry user info`);
  if (u.protocol !== "https:") throw new Error(`${keyEnv} may only be sent over https`);
  if (ENDPOINT_KEY.test(keyEnv)) {
    // A custom provider's key only goes to the endpoint the server registered it with,
    // which is the route's own base_url — the server is the authority for that address.
    if (!u.hostname) throw new Error(`${keyEnv}: the address has no host`);
    return;
  }
  const host = KEY_HOSTS[keyEnv];
  if (!host) throw new Error(`${keyEnv} is not a known provider key`);
  if (u.hostname !== host) throw new Error(`${keyEnv} may only be sent to ${host}`);
}

/** The env name a route needs, or null when it needs no secret (local endpoint, fake). */
export function keyEnvOf(route: StageRoute): string | null {
  if (route.provider === "openai_compatible") return route.api_key_env ?? null;
  if (route.provider === "openai") return "OPENAI_API_KEY";
  if (route.provider === "anthropic") return "ANTHROPIC_API_KEY";
  return null;
}

export function hasCredentials(
  route: StageRoute,
  keys: Record<string, string>,
  keyStatus?: Record<string, number>,
  proxyEnabled?: boolean,
): boolean {
  if (route.provider === "fake") return true;
  const name = keyEnvOf(route);
  if (name === null) return true;
  if (keys[name]) return true;
  return Boolean(proxyEnabled && keyStatus?.[name]);
}

const LOCAL_HOST_RE =
  /^(?:localhost|::1|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|.+\.local)$/;

export type ProxyAdapterFactory = (stage: string, route: StageRoute) => LLMAdapter;

/** True when `route` targets a local/LAN OpenAI-compatible server rather than a cloud vendor. */
export function isLocalEndpoint(route: StageRoute): boolean {
  if (route.provider !== "openai_compatible") return false;
  if (!route.api_key_env) return true;
  if (!route.base_url) return false;
  try {
    const u = new URL(route.base_url);
    const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    return u.protocol === "http:" || LOCAL_HOST_RE.test(host);
  } catch {
    return false;
  }
}

/** True when `stage` should route through `proxyFactory` instead of direct vendor HTTP. */
export function shouldUseProxy(
  route: StageRoute,
  keys: Record<string, string>,
  proxyFactory?: ProxyAdapterFactory,
  proxyEnabled = true,
): boolean {
  if (!proxyFactory || !proxyEnabled || route.provider === "fake" || isLocalEndpoint(route)) {
    return false;
  }
  const keyEnv = keyEnvOf(route);
  return keyEnv !== null && !keys[keyEnv];
}

/** Resolves an adapter for `stage`, preferring `proxyFactory` for server-backed cloud routes. */
export function makeStageLLM(
  stage: string,
  route: StageRoute,
  opts: {
    keys: Record<string, string>;
    clock: Clock;
    fetchFn?: Fetch | undefined;
    proxyFactory?: ProxyAdapterFactory | undefined;
    proxyEnabled?: boolean | undefined;
  },
): LLMAdapter {
  if (shouldUseProxy(route, opts.keys, opts.proxyFactory, opts.proxyEnabled) && opts.proxyFactory) {
    return opts.proxyFactory(stage, route);
  }
  return makeLLM(route, opts.keys, opts.clock, opts.fetchFn);
}

type Decoder = { decode(bytes?: Uint8Array, opts?: { stream?: boolean }): string };

/** TextDecoder where the runtime has one; a small streaming UTF-8 decoder otherwise. */
export function makeDecoder(): Decoder {
  const Native = (globalThis as { TextDecoder?: new () => Decoder }).TextDecoder;
  if (Native) return new Native();
  let pending: number[] = [];
  return {
    decode(bytes) {
      const all = [...pending, ...(bytes ?? [])];
      let out = "";
      let i = 0;
      while (i < all.length) {
        const b = all[i] as number;
        const len = b < 0x80 ? 1 : b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1;
        if (i + len > all.length) break; // the rest arrives in the next chunk
        let cp = len === 1 ? b : b & (0xff >> (len + 1));
        for (let k = 1; k < len; k++) cp = (cp << 6) | ((all[i + k] as number) & 0x3f);
        out += String.fromCodePoint(cp);
        i += len;
      }
      pending = all.slice(i);
      return out;
    },
  };
}

function abortReasonError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  const err = new Error(typeof signal.reason === "string" ? signal.reason : "Aborted");
  err.name = "AbortError";
  return err;
}

/** Parses an SSE byte stream into `data:` payloads (one per event). */
export async function* sseData(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncIterable<string> {
  if (signal?.aborted) throw abortReasonError(signal);
  const reader = body.getReader();
  const onAbort = () => {
    void reader.cancel(signal?.reason).catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  const decoder = makeDecoder();
  let buffer = "";
  let data: string[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (signal?.aborted) throw abortReasonError(signal);
      buffer += done ? "\n" : decoder.decode(value, { stream: true });
      let nl = buffer.indexOf("\n");
      while (nl >= 0) {
        const line = buffer.slice(0, nl).replace(/\r$/, "");
        buffer = buffer.slice(nl + 1);
        if (line === "") {
          if (data.length) yield data.join("\n");
          data = [];
        } else if (line.startsWith("data:")) {
          data.push(line.slice(5).replace(/^ /, ""));
        }
        nl = buffer.indexOf("\n");
      }
      if (done) {
        if (data.length) yield data.join("\n");
        return;
      }
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }
}

export class ProviderHttpError extends Error {
  readonly statusCode: number;
  readonly retryAfterMs: number | undefined;
  readonly bodyDetail: string;

  constructor(message: string, statusCode: number, bodyDetail = "", retryAfterMs?: number) {
    super(message);
    this.name = "ProviderHttpError";
    this.statusCode = statusCode;
    this.bodyDetail = bodyDetail;
    this.retryAfterMs = retryAfterMs;
  }
}

function parseRetryAfterHeader(res: Response): number | undefined {
  const raw = res.headers?.get?.("retry-after");
  if (!raw) return undefined;
  const seconds = Number(raw.trim());
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
  return Math.max(1000, Math.round(seconds * 1000));
}

async function failure(res: Response, vendor: string): Promise<ProviderHttpError> {
  let detail = "";
  try {
    const text = await res.text();
    detail = text.slice(0, 200);
  } catch {
    /* body unreadable */
  }
  const message = `${vendor} answered ${res.status}${detail ? `: ${detail}` : ""}`;
  return new ProviderHttpError(message, res.status, detail, parseRetryAfterHeader(res));
}

function rejectsUnknownField(err: ProviderHttpError): boolean {
  const msg = `${err.message} ${err.bodyDetail}`.toLowerCase();
  return ["unknown field", "unrecognized", "extra inputs", "additional properties"].some((h) =>
    msg.includes(h),
  );
}

function rejectsStreamOptions(err: ProviderHttpError): boolean {
  const msg = `${err.message} ${err.bodyDetail}`.toLowerCase();
  if (msg.includes("stream_options")) return true;
  return rejectsUnknownField(err);
}

function rejectsReasoningEffort(err: ProviderHttpError): boolean {
  const msg = `${err.message} ${err.bodyDetail}`.toLowerCase();
  return msg.includes("reasoning_effort");
}

type RawOpenAIUsage = {
  prompt_tokens?: unknown;
  completion_tokens?: unknown;
  cached_tokens?: unknown;
  prompt_cache_hit_tokens?: unknown;
  prompt_tokens_details?: { cached_tokens?: unknown } | null;
};

function extractOpenAIUsage(raw: RawOpenAIUsage | null | undefined): LLMUsage | null {
  if (!raw || typeof raw !== "object") return null;
  const promptTokens = Number(raw.prompt_tokens ?? 0) || 0;
  const completionTokens = Number(raw.completion_tokens ?? 0) || 0;
  const cachedTokens =
    Number(
      raw.prompt_tokens_details?.cached_tokens ||
        raw.prompt_cache_hit_tokens ||
        raw.cached_tokens ||
        0,
    ) || 0;
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    cached_tokens: cachedTokens,
  };
}

export class OpenAIChat implements LLMAdapter {
  private readonly url: string;
  private readonly modelsUrl: string;

  readonly provider: string;

  readonly model: string;

  private readonly key: string | null;

  private readonly fetchFn: Fetch;

  private supportsStreamOptions = true;

  private supportsReasoningEffort = true;

  constructor(
    provider: string,
    model: string,
    baseUrl: string,
    key: string | null,
    fetchFn: Fetch = (...a) => fetch(...a),
  ) {
    this.provider = provider;

    this.model = model;

    this.key = key;

    this.fetchFn = fetchFn;
    const base = baseUrl.replace(/\/+$/, "");
    this.url = `${base}/chat/completions`;
    this.modelsUrl = `${base}/models`;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { "content-type": "application/json" };
    if (this.key) h.authorization = `Bearer ${this.key}`;
    return h;
  }

  async warm(): Promise<void> {
    try {
      await this.fetchFn(this.modelsUrl, { headers: this.headers() });
    } catch {
      /* warming is best effort */
    }
  }

  async *stream(req: LLMRequest, signal: AbortSignal): AsyncIterable<string> {
    for await (const chunk of this.streamChunks(req, signal)) {
      if (chunk.text) yield chunk.text;
    }
  }

  async *streamChunks(req: LLMRequest, signal: AbortSignal): AsyncIterable<LLMChunk> {
    const messages = [
      ...(req.system ? [{ role: "system", content: req.system }] : []),
      ...req.messages,
    ];
    const body: Record<string, unknown> = { model: this.model, messages, stream: true };
    if (this.supportsStreamOptions) body.stream_options = { include_usage: true };
    if (this.provider === "openai") body.max_completion_tokens = req.max_tokens;
    else {
      body.max_tokens = req.max_tokens;
      body.temperature = req.temperature;
    }
    if (this.supportsReasoningEffort && req.settings.reasoning_effort != null)
      body.reasoning_effort = req.settings.reasoning_effort;
    let res: Response;
    for (;;) {
      res = await this.fetchFn(this.url, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(body),
        signal,
      });
      if (res.ok) break;
      const err = await failure(res, this.provider);
      if (err.statusCode !== 400 && err.statusCode !== 422) throw err;
      if ("reasoning_effort" in body && rejectsReasoningEffort(err)) {
        this.supportsReasoningEffort = false;
        delete body.reasoning_effort;
        continue;
      }
      if ("stream_options" in body && rejectsStreamOptions(err)) {
        this.supportsStreamOptions = false;
        delete body.stream_options;
        continue;
      }
      if ("reasoning_effort" in body && rejectsUnknownField(err)) {
        this.supportsReasoningEffort = false;
        delete body.reasoning_effort;
        continue;
      }
      throw err;
    }
    if (!res.body) throw await failure(res, this.provider);
    for await (const data of sseData(res.body)) {
      if (data === "[DONE]") return;
      let parsed: {
        choices?: { delta?: { content?: string | null } }[];
        usage?: RawOpenAIUsage | null;
      };
      try {
        parsed = JSON.parse(data);
      } catch {
        continue;
      }
      const text = parsed.choices?.[0]?.delta?.content ?? "";
      const usage = extractOpenAIUsage(parsed.usage);
      if (text) yield { text, ...(usage ? { usage } : {}) };
      else if (usage) yield { text: "", usage };
    }
  }
}

function anthropicSystemBlocks(req: LLMRequest): Array<Record<string, unknown>> | undefined {
  if (!req.system) return undefined;
  const prefix = req.cacheable_prefix;
  if (prefix && req.system.startsWith(prefix)) {
    const blocks: Array<Record<string, unknown>> = [
      { type: "text", text: prefix, cache_control: { type: "ephemeral" } },
    ];
    const rest = req.system.slice(prefix.length);
    if (rest) blocks.push({ type: "text", text: rest });
    return blocks;
  }
  return [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }];
}

export class AnthropicChat implements LLMAdapter {
  readonly provider = "anthropic";

  readonly model: string;

  private readonly key: string;

  private readonly fetchFn: Fetch;

  constructor(model: string, key: string, fetchFn: Fetch = (...a) => fetch(...a)) {
    this.model = model;

    this.key = key;

    this.fetchFn = fetchFn;
  }

  private headers(): Record<string, string> {
    return {
      "content-type": "application/json",
      "x-api-key": this.key,
      "anthropic-version": ANTHROPIC_VERSION,
    };
  }

  async warm(): Promise<void> {
    try {
      await this.fetchFn("https://api.anthropic.com/v1/models", { headers: this.headers() });
    } catch {
      /* best effort */
    }
  }

  async *stream(req: LLMRequest, signal: AbortSignal): AsyncIterable<string> {
    for await (const chunk of this.streamChunks(req, signal)) {
      if (chunk.text) yield chunk.text;
    }
  }

  async *streamChunks(req: LLMRequest, signal: AbortSignal): AsyncIterable<LLMChunk> {
    const body: Record<string, unknown> = {
      model: this.model,
      max_tokens: req.max_tokens,
      stream: true,
      messages: req.messages,
    };
    const systemBlocks = anthropicSystemBlocks(req);
    if (systemBlocks) body.system = systemBlocks;
    if ("thinking" in req.settings) body.thinking = req.settings.thinking;
    const res = await this.fetchFn(ANTHROPIC_URL, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok || !res.body) throw await failure(res, "anthropic");

    let hasUsage = false;
    let usageEmitted = false;
    let inputTokens = 0;
    let cacheRead = 0;
    let cacheCreation = 0;
    let outputTokens = 0;

    const buildUsage = (): LLMUsage => ({
      prompt_tokens: inputTokens + cacheRead + cacheCreation,
      completion_tokens: outputTokens,
      cached_tokens: cacheRead,
      cache_read_input_tokens: cacheRead,
      cache_creation_input_tokens: cacheCreation,
    });

    for await (const data of sseData(res.body)) {
      let parsed: {
        type?: string;
        delta?: { type?: string; text?: string };
        message?: { usage?: Record<string, unknown> };
        usage?: Record<string, unknown>;
        error?: unknown;
      };
      try {
        parsed = JSON.parse(data);
      } catch {
        continue;
      }
      if (parsed.type === "error") throw new Error("anthropic stream error");
      if (parsed.type === "message_start" && parsed.message?.usage) {
        const u = parsed.message.usage;
        hasUsage = true;
        inputTokens = Number(u.input_tokens ?? 0) || 0;
        cacheRead = Number(u.cache_read_input_tokens ?? 0) || 0;
        cacheCreation = Number(u.cache_creation_input_tokens ?? 0) || 0;
        outputTokens = Number(u.output_tokens ?? 0) || 0;
      } else if (parsed.type === "content_block_delta" && parsed.delta?.type === "text_delta") {
        if (parsed.delta.text) yield { text: parsed.delta.text };
      } else if (parsed.type === "message_delta" && parsed.usage) {
        const u = parsed.usage;
        hasUsage = true;
        if (u.input_tokens !== undefined) inputTokens = Number(u.input_tokens) || 0;
        if (u.cache_read_input_tokens !== undefined) {
          cacheRead = Number(u.cache_read_input_tokens) || 0;
        }
        if (u.cache_creation_input_tokens !== undefined) {
          cacheCreation = Number(u.cache_creation_input_tokens) || 0;
        }
        outputTokens = Number(u.output_tokens ?? outputTokens) || 0;
        usageEmitted = true;
        yield { text: "", usage: buildUsage() };
      } else if (parsed.type === "message_stop") {
        if (hasUsage && !usageEmitted) {
          usageEmitted = true;
          yield { text: "", usage: buildUsage() };
        }
        return;
      }
    }
    if (hasUsage && !usageEmitted) {
      yield { text: "", usage: buildUsage() };
    }
  }
}

/** Offline demo model (as sotto_worker demo_fake_text): objections get a generic coaching line;
 * factual questions without a playbook entry get NO_SAFE_ANSWER → holding line + inbox (R2). */
export class DemoModel implements LLMAdapter {
  readonly provider = "fake";
  readonly model = "demo";

  private readonly clock: Clock;
  private readonly firstTokenMs: number;
  private readonly chunkMs: number;

  constructor(clock: Clock, firstTokenMs = 350, chunkMs = 45) {
    this.clock = clock;
    this.firstTokenMs = firstTokenMs;
    this.chunkMs = chunkMs;
  }

  async warm(): Promise<void> {}

  async *stream(req: LLMRequest, signal: AbortSignal): AsyncIterable<string> {
    await this.clock.sleep(this.firstTokenMs, signal);
    if (signal.aborted) return;
    const prompt = `${req.messages.at(-1)?.content ?? ""}\n${req.system}`;
    const isObjection = /\b(?:Turn kind|Kind of turn):\s*objection\b/i.test(prompt);
    const isArabic = /\b(?:Target language:\s*Arabic|in Arabic)\b/i.test(prompt);
    const text = isObjection
      ? isArabic
        ? "SAY: أفهمك تماماً. ما الذي يجعل هذا القرار مريحاً لك؟"
        : "SAY: I hear you. What would make this feel like the right decision for you?"
      : "NO_SAFE_ANSWER";
    const words = text.split(" ");
    for (let i = 0; i < words.length; i++) {
      if (i) await this.clock.sleep(this.chunkMs, signal);
      if (signal.aborted) return;
      yield i === 0 ? (words[i] as string) : ` ${words[i]}`;
    }
  }
}

export class ProxyHttpError extends ProviderHttpError {
  readonly status: number;
  readonly code: string | undefined;

  constructor(
    message: string,
    status: number,
    code?: string,
    bodyDetail = "",
    retryAfterMs?: number,
  ) {
    super(message, status, bodyDetail, retryAfterMs);
    this.name = "ProxyHttpError";
    this.status = status;
    this.code = code;
  }
}

export class ProxyStreamError extends Error {
  readonly code: string;

  constructor(code: string, message?: string) {
    super(message ?? `proxy stream error: ${code}`);
    this.name = "ProxyStreamError";
    this.code = code;
  }
}

export type ProxyLLMAdapterOptions = {
  url: string;
  stage: string;
  callId?: string | undefined;
  fetchFn?: Fetch | undefined;
  headers?: (() => Record<string, string> | Promise<Record<string, string>>) | undefined;
  credentials?: NonNullable<RequestInit["credentials"]> | undefined;
};

type RawProxyUsage = {
  input_tokens?: unknown;
  output_tokens?: unknown;
  cached_tokens?: unknown;
  cache_read_input_tokens?: unknown;
  cache_creation_input_tokens?: unknown;
};

function extractProxyUsage(raw: RawProxyUsage | null | undefined): LLMUsage | null {
  if (!raw || typeof raw !== "object") return null;
  const promptTokens = Number(raw.input_tokens ?? 0) || 0;
  const completionTokens = Number(raw.output_tokens ?? 0) || 0;
  const cacheRead =
    raw.cache_read_input_tokens !== undefined
      ? Number(raw.cache_read_input_tokens) || 0
      : undefined;
  const cacheCreation =
    raw.cache_creation_input_tokens !== undefined
      ? Number(raw.cache_creation_input_tokens) || 0
      : undefined;
  const cachedTokens = Number(raw.cached_tokens ?? cacheRead ?? 0) || 0;
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    cached_tokens: cachedTokens,
    ...(cacheRead !== undefined ? { cache_read_input_tokens: cacheRead } : {}),
    ...(cacheCreation !== undefined ? { cache_creation_input_tokens: cacheCreation } : {}),
  };
}

function proxySettings(raw: Record<string, unknown>): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  if (raw.thinking != null) out.thinking = raw.thinking;
  if (raw.reasoning_effort != null) out.reasoning_effort = raw.reasoning_effort;
  return Object.keys(out).length > 0 ? out : undefined;
}

async function proxyFailure(res: Response): Promise<ProxyHttpError> {
  let raw = "";
  try {
    raw = await res.text();
  } catch {
    /* body unreadable */
  }
  let code: string | undefined;
  let detail = raw.slice(0, 200);
  try {
    const parsed = JSON.parse(raw) as { error?: unknown; code?: unknown } | null;
    if (parsed && typeof parsed === "object") {
      if (typeof parsed.code === "string" && parsed.code) code = parsed.code;
      if (typeof parsed.error === "string" && parsed.error) detail = parsed.error.slice(0, 200);
    }
  } catch {
    /* non-JSON error body */
  }
  const label = code ? `${res.status} (${code})` : `${res.status}`;
  const message = `proxy answered ${label}${detail ? `: ${detail}` : ""}`;
  return new ProxyHttpError(message, res.status, code, detail, parseRetryAfterHeader(res));
}

/** Streams completions through the server's `POST /api/v1/llm/stream` proxy (no client keys). */
export class ProxyLLMAdapter implements LLMAdapter {
  readonly provider = "proxy";
  readonly model = "proxy";

  private readonly url: string;
  private readonly stage: string;
  private readonly callId: string | undefined;
  private readonly fetchFn: Fetch;
  private readonly getHeaders:
    | (() => Record<string, string> | Promise<Record<string, string>>)
    | undefined;
  private readonly credentials: NonNullable<RequestInit["credentials"]> | undefined;

  constructor(opts: ProxyLLMAdapterOptions) {
    this.url = opts.url;
    this.stage = opts.stage;
    this.callId = opts.callId;
    this.fetchFn = opts.fetchFn ?? ((...a) => fetch(...a));
    this.getHeaders = opts.headers;
    this.credentials = opts.credentials;
  }

  async warm(): Promise<void> {}

  async *stream(req: LLMRequest, signal: AbortSignal): AsyncIterable<string> {
    for await (const chunk of this.streamChunks(req, signal)) {
      if (chunk.text) yield chunk.text;
    }
  }

  async *streamChunks(req: LLMRequest, signal: AbortSignal): AsyncIterable<LLMChunk> {
    if (signal.aborted) throw abortReasonError(signal);
    const extraHeaders = this.getHeaders ? await this.getHeaders() : undefined;
    if (signal.aborted) throw abortReasonError(signal);
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...extraHeaders,
    };
    const settings = proxySettings(req.settings);
    const body: Record<string, unknown> = {
      stage: this.stage,
      ...(this.callId !== undefined ? { call_id: this.callId } : {}),
      system: req.system,
      messages: req.messages.map((m) => ({ role: m.role, content: m.content })),
      max_tokens: req.max_tokens,
      temperature: req.temperature,
      ...(req.cacheable_prefix !== undefined ? { cacheable_prefix: req.cacheable_prefix } : {}),
      ...(settings ? { settings } : {}),
    };
    const init: RequestInit = {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal,
      ...(this.credentials !== undefined ? { credentials: this.credentials } : {}),
    };
    const res = await this.fetchFn(this.url, init);
    if (!res.ok) throw await proxyFailure(res);
    if (!res.body) throw new ProxyHttpError(`proxy answered ${res.status}: empty body`, res.status);

    for await (const data of sseData(res.body, signal)) {
      if (data === "[DONE]") return;
      let parsed: {
        text?: unknown;
        usage?: RawProxyUsage | null;
        error?: unknown;
      } | null;
      try {
        parsed = JSON.parse(data) as {
          text?: unknown;
          usage?: RawProxyUsage | null;
          error?: unknown;
        } | null;
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== "object") continue;
      if (typeof parsed.error === "string" && parsed.error) {
        throw new ProxyStreamError(parsed.error);
      }
      const text = typeof parsed.text === "string" ? parsed.text : "";
      const usage = extractProxyUsage(parsed.usage);
      if (text) yield { text, ...(usage ? { usage } : {}) };
      else if (usage) yield { text: "", usage };
    }
  }
}

/** The adapter for a route, with the key checked against its host (D-016). */
export function makeLLM(
  route: StageRoute,
  keys: Record<string, string>,
  clock: Clock,
  fetchFn?: Fetch,
): LLMAdapter {
  if (route.provider === "fake") return new DemoModel(clock);
  if (route.provider === "anthropic") {
    const key = keys.ANTHROPIC_API_KEY;
    if (!key) throw new MissingKey("ANTHROPIC_API_KEY is not set");
    return new AnthropicChat(route.model, key, fetchFn);
  }
  if (route.provider === "openai") {
    const key = keys.OPENAI_API_KEY;
    if (!key) throw new MissingKey("OPENAI_API_KEY is not set");
    const base = route.base_url ?? OPENAI_BASE;
    checkKeyHost("OPENAI_API_KEY", base);
    return new OpenAIChat("openai", route.model, base, key, fetchFn);
  }
  if (route.provider === "openai_compatible") {
    if (!route.base_url) throw new Error("an OpenAI-compatible route needs base_url");
    let key: string | null = null;
    if (route.api_key_env) {
      key = keys[route.api_key_env] ?? null;
      if (!key) throw new MissingKey(`${route.api_key_env} is not set`);
      checkKeyHost(route.api_key_env, route.base_url);
    }
    return new OpenAIChat("openai_compatible", route.model, route.base_url, key, fetchFn);
  }
  throw new Error(`unknown provider ${route.provider}`);
}
