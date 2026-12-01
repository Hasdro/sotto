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

export function hasCredentials(route: StageRoute, keys: Record<string, string>): boolean {
  if (route.provider === "fake") return true;
  const name = keyEnvOf(route);
  return name === null || Boolean(keys[name]);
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

/** Parses an SSE byte stream into `data:` payloads (one per event). */
export async function* sseData(body: ReadableStream<Uint8Array>): AsyncIterable<string> {
  const reader = body.getReader();
  const decoder = makeDecoder();
  let buffer = "";
  let data: string[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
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

function rejectsStreamOptions(err: ProviderHttpError): boolean {
  const msg = `${err.message} ${err.bodyDetail}`.toLowerCase();
  if (msg.includes("stream_options")) return true;
  return ["unknown field", "unrecognized", "extra inputs", "additional properties"].some((h) =>
    msg.includes(h),
  );
}

type RawOpenAIUsage = {
  prompt_tokens?: unknown;
  completion_tokens?: unknown;
  cached_tokens?: unknown;
  prompt_tokens_details?: { cached_tokens?: unknown } | null;
};

function extractOpenAIUsage(raw: RawOpenAIUsage | null | undefined): LLMUsage | null {
  if (!raw || typeof raw !== "object") return null;
  const promptTokens = Number(raw.prompt_tokens ?? 0) || 0;
  const completionTokens = Number(raw.completion_tokens ?? 0) || 0;
  const cachedTokens =
    Number(raw.prompt_tokens_details?.cached_tokens ?? raw.cached_tokens ?? 0) || 0;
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
    if (req.settings.reasoning_effort != null)
      body.reasoning_effort = req.settings.reasoning_effort;
    let res = await this.fetchFn(this.url, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) {
      const err = await failure(res, this.provider);
      if (
        "stream_options" in body &&
        (err.statusCode === 400 || err.statusCode === 422) &&
        rejectsStreamOptions(err)
      ) {
        this.supportsStreamOptions = false;
        delete body.stream_options;
        res = await this.fetchFn(this.url, {
          method: "POST",
          headers: this.headers(),
          body: JSON.stringify(body),
          signal,
        });
        if (!res.ok || !res.body) throw await failure(res, this.provider);
      } else {
        throw err;
      }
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
      // The key belongs to the company's own account and is used from its agents' devices (D-022).
      "anthropic-dangerous-direct-browser-access": "true",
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
        ? "ANSWER: أفهمك تماماً. ما الذي يجعل هذا القرار مريحاً لك؟"
        : "ANSWER: I hear you. What would make this feel like the right decision for you?"
      : "NO_SAFE_ANSWER";
    const words = text.split(" ");
    for (let i = 0; i < words.length; i++) {
      if (i) await this.clock.sleep(this.chunkMs, signal);
      if (signal.aborted) return;
      yield i === 0 ? (words[i] as string) : ` ${words[i]}`;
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
