/**
 * The one fetch helper for the app's HTTP callers (cloud.ts, server.ts, the owner calls in
 * features/support/api.ts): a timeout through AbortController, bounded retry with backoff on
 * 429/502/503/504 and network failures, the idempotency rule, and JSON body / error reading.
 * Auth, cookies and error types stay with the callers; they pass them in as options.
 */

export const DEFAULT_TIMEOUT_MS = 15_000;
export const RETRY_DELAYS_MS: readonly number[] = [300, 900];
const MAX_RETRIES = 2;
const IDEMPOTENT_METHODS = new Set(["GET", "HEAD", "PUT", "DELETE", "OPTIONS"]);
const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);

export type RetryInfo =
  | { reason: "status"; status: number; attempt: number }
  | { reason: "network"; timedOut: boolean; attempt: number };

export type HttpOptions = {
  method?: string;
  headers?: Record<string, string>;
  body?: BodyInit | null;
  credentials?: RequestCredentials;
  /** Per attempt; 0 or less means no timeout. */
  timeoutMs?: number;
  /** Overrides the method rule: true allows retries (the caller sends an idempotency key). */
  idempotent?: boolean;
  /** Waits before retry 1 and 2; only the first two are used. */
  retryDelaysMs?: readonly number[];
  fetcher?: typeof fetch;
  onRetry?: (info: RetryInfo) => void;
};

/** The request never produced a response (offline, DNS, reset) or ran out of time. */
export class HttpNetworkError extends Error {
  constructor(
    readonly timedOut: boolean,
    /** What the fetcher threw on the last attempt. */
    readonly original?: unknown,
  ) {
    super(timedOut ? "request timed out" : "network error");
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * One request with timeout and, for idempotent requests, retry. Resolves with the last
 * response (also a non-2xx one, after retries run out) and throws HttpNetworkError when no
 * response could be had. A POST without `idempotent: true` is sent exactly once.
 */
export async function httpFetch(url: string, opts: HttpOptions = {}): Promise<Response> {
  const fetcher = opts.fetcher ?? fetch;
  const method = (opts.method ?? "GET").toUpperCase();
  const canRetry = opts.idempotent ?? IDEMPOTENT_METHODS.has(method);
  const delays = canRetry ? (opts.retryDelaysMs ?? RETRY_DELAYS_MS).slice(0, MAX_RETRIES) : [];
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  for (let attempt = 0; ; attempt += 1) {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    let timedOut = false;
    const timer =
      controller && timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            controller.abort();
          }, timeoutMs)
        : null;
    let response: Response;
    try {
      response = await fetcher(url, {
        method,
        credentials: opts.credentials,
        headers: opts.headers,
        body: opts.body,
        signal: controller?.signal,
      });
    } catch (err) {
      if (timer) clearTimeout(timer);
      if (attempt < delays.length) {
        opts.onRetry?.({ reason: "network", timedOut, attempt: attempt + 1 });
        await sleep(delays[attempt] ?? 0);
        continue;
      }
      throw new HttpNetworkError(timedOut, err);
    }
    if (timer) clearTimeout(timer);
    if (!response.ok && attempt < delays.length && RETRYABLE_STATUS.has(response.status)) {
      opts.onRetry?.({ reason: "status", status: response.status, attempt: attempt + 1 });
      await sleep(delays[attempt] ?? 0);
      continue;
    }
    return response;
  }
}

/** The JSON body typed as T; an empty or non-JSON body gives `{}`. */
export async function readJson<T = unknown>(response: Response): Promise<T> {
  return (await response.json().catch(() => ({}))) as T;
}

/** The server's `error` field as text, or undefined when the body has none. */
export function errorMessage(data: unknown): string | undefined {
  return typeof data === "object" && data !== null && "error" in data
    ? String((data as { error: unknown }).error)
    : undefined;
}
