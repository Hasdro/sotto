import { DEFAULT_TIMEOUT_MS, errorMessage, HttpNetworkError, httpFetch, readJson } from "./http";

function reply(status: number, body: unknown = {}): Response {
  return new Response(JSON.stringify(body), { status });
}

async function settle<T>(promise: Promise<T>): Promise<T> {
  await jest.runAllTimersAsync();
  return promise;
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe("httpFetch timeout", () => {
  it("aborts a request that outlives timeoutMs and throws a timed-out network error", async () => {
    let signal: AbortSignal | undefined;
    const fetcher = jest.fn((_url: string, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    }) as unknown as typeof fetch;
    const result = httpFetch("https://x.test/a", { fetcher, timeoutMs: 1000, retryDelaysMs: [] });
    const caught = result.catch((e: unknown) => e);
    await jest.advanceTimersByTimeAsync(1000);
    const err = await caught;
    expect(signal?.aborted).toBe(true);
    expect(err).toBeInstanceOf(HttpNetworkError);
    expect((err as HttpNetworkError).timedOut).toBe(true);
  });

  it("uses a 15 s default and does not abort a fast reply", async () => {
    expect(DEFAULT_TIMEOUT_MS).toBe(15_000);
    const fetcher = jest.fn(async () => reply(200)) as unknown as typeof fetch;
    const r = await httpFetch("https://x.test/a", { fetcher });
    expect(r.status).toBe(200);
  });

  it("reports a plain network failure as not timed out", async () => {
    const fetcher = jest.fn(async () => {
      throw new TypeError("offline");
    }) as unknown as typeof fetch;
    const err = await httpFetch("https://x.test/a", { fetcher, retryDelaysMs: [] }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(HttpNetworkError);
    expect((err as HttpNetworkError).timedOut).toBe(false);
  });
});

describe("httpFetch retry and backoff", () => {
  it.each([429, 502, 503, 504])("retries a GET on %i with the given backoff", async (status) => {
    const fetcher = jest
      .fn()
      .mockResolvedValueOnce(reply(status))
      .mockResolvedValueOnce(reply(status))
      .mockResolvedValueOnce(reply(200, { ok: true })) as unknown as typeof fetch;
    const onRetry = jest.fn();
    const p = httpFetch("https://x.test/a", { fetcher, retryDelaysMs: [300, 900], onRetry });
    await jest.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(299);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(899);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect((await p).status).toBe(200);
    expect(onRetry).toHaveBeenCalledTimes(2);
    expect(onRetry).toHaveBeenNthCalledWith(1, { reason: "status", status, attempt: 1 });
  });

  it("returns the last response when retries run out, and never retries 4xx", async () => {
    const f503 = jest.fn(async () => reply(503)) as unknown as typeof fetch;
    const r = await settle(httpFetch("https://x.test/a", { fetcher: f503, retryDelaysMs: [1, 2] }));
    expect(r.status).toBe(503);
    expect(f503).toHaveBeenCalledTimes(3);
    const f404 = jest.fn(async () => reply(404)) as unknown as typeof fetch;
    await httpFetch("https://x.test/a", { fetcher: f404, retryDelaysMs: [1, 2] });
    expect(f404).toHaveBeenCalledTimes(1);
  });

  it("retries a network failure and then succeeds", async () => {
    const fetcher = jest
      .fn()
      .mockRejectedValueOnce(new TypeError("down"))
      .mockResolvedValueOnce(reply(200)) as unknown as typeof fetch;
    const onRetry = jest.fn();
    const r = await settle(httpFetch("https://x.test/a", { fetcher, retryDelaysMs: [5], onRetry }));
    expect(r.status).toBe(200);
    expect(onRetry).toHaveBeenCalledWith({ reason: "network", timedOut: false, attempt: 1 });
  });

  it("caps retries at two even when more delays are given", async () => {
    const fetcher = jest.fn(async () => reply(502)) as unknown as typeof fetch;
    await settle(httpFetch("https://x.test/a", { fetcher, retryDelaysMs: [1, 1, 1, 1] }));
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});

describe("httpFetch idempotency", () => {
  it("never retries a POST without an idempotency flag, on status or network failure", async () => {
    const f503 = jest.fn(async () => reply(503)) as unknown as typeof fetch;
    const r = await httpFetch("https://x.test/a", { method: "POST", fetcher: f503 });
    expect(r.status).toBe(503);
    expect(f503).toHaveBeenCalledTimes(1);
    const down = jest.fn(async () => {
      throw new TypeError("down");
    }) as unknown as typeof fetch;
    await expect(
      httpFetch("https://x.test/a", { method: "POST", fetcher: down }),
    ).rejects.toBeInstanceOf(HttpNetworkError);
    expect(down).toHaveBeenCalledTimes(1);
  });

  it("retries a POST when the caller marks it idempotent", async () => {
    const fetcher = jest
      .fn()
      .mockResolvedValueOnce(reply(429))
      .mockResolvedValueOnce(reply(200)) as unknown as typeof fetch;
    const r = await settle(
      httpFetch("https://x.test/a", {
        method: "post",
        idempotent: true,
        fetcher,
        retryDelaysMs: [1],
      }),
    );
    expect(r.status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each(["GET", "HEAD", "PUT", "DELETE"])(
    "treats %s as idempotent by default",
    async (method) => {
      const fetcher = jest
        .fn()
        .mockResolvedValueOnce(reply(503))
        .mockResolvedValueOnce(reply(200)) as unknown as typeof fetch;
      await settle(httpFetch("https://x.test/a", { method, fetcher, retryDelaysMs: [1] }));
      expect(fetcher).toHaveBeenCalledTimes(2);
    },
  );

  it("lets a caller mark a GET non-idempotent", async () => {
    const fetcher = jest.fn(async () => reply(503)) as unknown as typeof fetch;
    await httpFetch("https://x.test/a", { idempotent: false, fetcher, retryDelaysMs: [1] });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe("httpFetch request shape", () => {
  it("passes method, credentials, headers, body and a signal to the fetcher", async () => {
    const fetcher = jest.fn(async () => reply(200)) as unknown as jest.MockedFunction<typeof fetch>;
    await httpFetch("https://x.test/a", {
      method: "post",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: "{}",
      fetcher,
    });
    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(url).toBe("https://x.test/a");
    expect(init?.method).toBe("POST");
    expect(init?.credentials).toBe("include");
    expect(init?.headers).toEqual({ "content-type": "application/json" });
    expect(init?.body).toBe("{}");
    expect(init?.signal).toBeDefined();
  });
});

describe("JSON error extraction and typed parsing", () => {
  it("reads a JSON error field", async () => {
    const data = await readJson<{ error: string }>(reply(400, { error: "Name is required" }));
    expect(errorMessage(data)).toBe("Name is required");
  });

  it("stringifies a non-string error field", () => {
    expect(errorMessage({ error: 42 })).toBe("42");
  });

  it("returns undefined when there is no error field", () => {
    expect(errorMessage({})).toBeUndefined();
    expect(errorMessage(null)).toBeUndefined();
    expect(errorMessage("text")).toBeUndefined();
  });

  it("turns a non-JSON body into an empty object", async () => {
    const data = await readJson(new Response("<html>bad gateway</html>", { status: 502 }));
    expect(data).toEqual({});
    expect(errorMessage(data)).toBeUndefined();
  });

  it("parses a typed success body", async () => {
    const data = await readJson<{ id: string }>(reply(200, { id: "a1" }));
    expect(data.id).toBe("a1");
  });
});
