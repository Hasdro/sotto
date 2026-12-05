/**
 * Every cloud LLM call from this app goes through the server proxy (SEC-01, SEC-06): the bundle
 * carries no vendor keys, so the engine asks for an adapter per stage and this builds it.
 */
import {
  type LLMAdapter,
  type LLMChunk,
  type LLMRequest,
  type ProxyAdapterFactory,
  ProxyLLMAdapter,
} from "@sotto/engine";
import { authHeaders, cloudOrigin, isWebCookieSession } from "./cloud";

export type ProxyFactoryOpts = {
  /** The running call's id, read on every request (the router keeps one adapter per stage). */
  callId?: () => string | undefined;
  /** Resolves when the server accepted the call; a rejection stops the request before it leaves. */
  ready?: () => Promise<void>;
  /** Expo's streaming fetch on phones; the platform default elsewhere. */
  fetchFn?: typeof fetch | undefined;
};

class BoundProxyAdapter implements LLMAdapter {
  readonly provider = "proxy";
  readonly model = "proxy";

  constructor(
    private readonly url: string,
    private readonly stage: string,
    private readonly opts: ProxyFactoryOpts,
  ) {}

  async warm(): Promise<void> {}

  private inner(): ProxyLLMAdapter {
    const { ready, fetchFn } = this.opts;
    const cookie = typeof isWebCookieSession === "function" && isWebCookieSession();
    return new ProxyLLMAdapter({
      url: this.url,
      stage: this.stage,
      callId: this.opts.callId?.(),
      fetchFn,
      credentials: cookie ? "include" : "omit",
      headers: async () => {
        if (ready) await ready();
        const headers = await authHeaders();
        return cookie ? { ...headers, "x-sotto-transport": "cookie" } : headers;
      },
    });
  }

  stream(req: LLMRequest, signal: AbortSignal): AsyncIterable<string> {
    return this.inner().stream(req, signal);
  }

  streamChunks(req: LLMRequest, signal: AbortSignal): AsyncIterable<LLMChunk> {
    return this.inner().streamChunks(req, signal);
  }
}

/** The engine's `proxyFactory`, or undefined on a build with no management server. */
export function makeProxyFactory(opts: ProxyFactoryOpts = {}): ProxyAdapterFactory | undefined {
  const origin = cloudOrigin();
  if (!origin) return undefined;
  const url = `${origin}/api/v1/llm/stream`;
  return (stage) => new BoundProxyAdapter(url, stage, opts);
}
