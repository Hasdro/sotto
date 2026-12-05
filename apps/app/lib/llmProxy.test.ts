import { makeProxyFactory } from "./llmProxy";

jest.mock("./cloud", () => ({
  cloudOrigin: () => "https://srv.test",
  authHeaders: async () => ({ authorization: "Bearer tok", "x-sotto-platform": "web" }),
}));

const route = { provider: "openai", model: "m" } as never;
const req = {
  system: "s",
  messages: [{ role: "user" as const, content: "hi" }],
  max_tokens: 50,
  temperature: 0.2,
  settings: {},
};

function sse(): Response {
  const body = new ReadableStream({
    start(c) {
      const enc = new TextEncoder();
      c.enqueue(enc.encode('data: {"text":"ok"}\n\ndata: [DONE]\n\n'));
      c.close();
    },
  });
  return new Response(body, { status: 200 });
}

function must<T>(v: T | undefined): T {
  if (v === undefined) throw new Error("no factory");
  return v;
}

async function drain(it: AsyncIterable<string>) {
  let out = "";
  for await (const t of it) out += t;
  return out;
}

describe("makeProxyFactory", () => {
  it("posts to the proxy with auth headers and the current call_id", async () => {
    const fetchFn = jest.fn(async () => sse());
    let id: string | undefined;
    const factory = makeProxyFactory({ callId: () => id, fetchFn: fetchFn as never });
    const llm = must(factory)("suggest", route);
    id = "call-1";
    expect(await drain(llm.stream(req, new AbortController().signal))).toBe("ok");
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://srv.test/api/v1/llm/stream");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer tok");
    const body = JSON.parse(init.body as string);
    expect(body.stage).toBe("suggest");
    expect(body.call_id).toBe("call-1");
    id = "call-2";
    await drain(llm.stream(req, new AbortController().signal));
    const second = JSON.parse(
      (fetchFn.mock.calls[1] as unknown as [string, RequestInit])[1].body as string,
    );
    expect(second.call_id).toBe("call-2");
  });

  it("omits call_id when no call is running", async () => {
    const fetchFn = jest.fn(async () => sse());
    const llm = must(makeProxyFactory({ fetchFn: fetchFn as never }))("summary", route);
    await drain(llm.stream(req, new AbortController().signal));
    const body = JSON.parse(
      (fetchFn.mock.calls[0] as unknown as [string, RequestInit])[1].body as string,
    );
    expect("call_id" in body).toBe(false);
  });

  it("sends nothing when the start gate rejects", async () => {
    const fetchFn = jest.fn(async () => sse());
    const llm = must(
      makeProxyFactory({
        fetchFn: fetchFn as never,
        ready: async () => {
          throw new Error("refused");
        },
      }),
    )("suggest", route);
    await expect(drain(llm.stream(req, new AbortController().signal))).rejects.toThrow("refused");
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
