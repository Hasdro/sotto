/** The local call bridge's edges: scenarios, audio, ids (T-042). */
import { DemoServerMessage } from "@sotto/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import fixture from "./__tests__/bundle.json" with { type: "json" };
import type { SocketLike } from "./adapters/stt.ts";
import { buildRuntime, type CallSummary, LocalCall, LocalCallBridge } from "./call.ts";
import { type CallBundle, newId } from "./types.ts";

const bundle = fixture.bundle as unknown as CallBundle;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function bridge(over: Partial<ConstructorParameters<typeof LocalCallBridge>[0]> = {}) {
  const msgs: DemoServerMessage[] = [];
  let summary: CallSummary | null = null;
  const b = new LocalCallBridge({
    runtime: buildRuntime(bundle),
    send: (m) => msgs.push(DemoServerMessage.parse(m)),
    onEnded: (s) => {
      summary = s;
    },
    ...over,
  });
  return { b, msgs, summary: () => summary };
}

describe("local call bridge", () => {
  it("says so when asked for a scenario it does not have", () => {
    const { b, msgs } = bridge();
    b.handle({ type: "start", scenario_id: "nope" });
    expect(msgs.filter((m) => m.type === "error").map((m) => m.message)).toEqual([
      "unknown scenario",
    ]);
    b.close();
  });

  it("plays a scenario's lines in order, and a new start ends the previous call", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const scenario = bundle.scenarios[0];
    if (!scenario) throw new Error("fixture has a scenario");
    const { b, msgs } = bridge({ speed: 0.01 });
    b.handle({ type: "start", scenario_id: scenario.id });
    await vi.advanceTimersByTimeAsync(5000);
    const said = msgs.filter((m) => m.type === "transcript").map((m) => m.text);
    expect(said.slice(0, 2)).toEqual(scenario.lines.slice(0, 2).map((l) => l.text));
    b.handle({ type: "start", scenario_id: null });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(msgs.filter((m) => m.type === "call_ended")).toHaveLength(1);
    expect(msgs.filter((m) => m.type === "call_started")).toHaveLength(2);
    b.handle({ type: "end" });
    await vi.advanceTimersByTimeAsync(10_000);
  });

  it("ignores stop and end when no call is running", () => {
    const { b, msgs } = bridge();
    b.handle({ type: "audio_stop" });
    b.handle({ type: "end" });
    b.audio(new ArrayBuffer(640));
    expect(msgs.map((m) => m.type)).toEqual(["hello", "notice"]);
  });

  it("hears the customer through the speech vendor and names it in the summary", async () => {
    let sock: (SocketLike & { emit: (m: unknown) => void }) | null = null;
    const runtime = buildRuntime({
      ...bundle,
      keys: { GROQ_API_KEY: "k" },
      key_status: { ASSEMBLYAI_API_KEY: 1 },
    });
    const { b, msgs, summary } = bridge({
      runtime,
      tokens: async () => ({ token: "t", param: "token" }),
      socketFactory: () => {
        const s = {
          readyState: 0,
          binaryType: "",
          onopen: null as ((ev: unknown) => void) | null,
          onclose: null as ((ev: { code?: number; reason?: string }) => void) | null,
          onerror: null,
          onmessage: null as ((ev: { data: unknown }) => void) | null,
          send(d: string | ArrayBuffer) {
            if (typeof d === "string" && d.includes("Terminate")) s.emit({ type: "Termination" });
          },
          close() {},
          emit(m: unknown) {
            s.onmessage?.({ data: JSON.stringify(m) });
          },
        };
        sock = s;
        return s;
      },
    });
    b.handle({ type: "audio_start", sample_rate: 16000 });
    await new Promise((r) => setTimeout(r, 0));
    const s = sock as unknown as { readyState: number; onopen: (e: unknown) => void } & {
      emit: (m: unknown) => void;
    };
    s.readyState = 1;
    s.onopen({});
    b.audio(new Int16Array(320).buffer);
    s.emit({ type: "Turn", transcript: "is there", end_of_turn: false, words: [] });
    expect(msgs.filter((m) => m.type === "partial").map((m) => m.text)).toEqual(["is there"]);
    b.handle({ type: "audio_stop" });
    b.handle({ type: "end" });
    await new Promise((r) => setTimeout(r, 20));
    expect(summary()?.stt_vendor).toBe("assemblyai");
  });
  it("hears the agent as context: an agent line is transcribed but never asks for a card", async () => {
    const socks: (SocketLike & { emit: (m: unknown) => void; open: () => void })[] = [];
    const runtime = buildRuntime({
      ...bundle,
      keys: { GROQ_API_KEY: "k" },
      key_status: { ASSEMBLYAI_API_KEY: 1 },
    });
    const { b, msgs } = bridge({
      runtime,
      tokens: async () => ({ token: "t", param: "token" }),
      socketFactory: () => {
        const s = {
          readyState: 0,
          binaryType: "",
          onopen: null as ((ev: unknown) => void) | null,
          onclose: null as ((ev: { code?: number; reason?: string }) => void) | null,
          onerror: null,
          onmessage: null as ((ev: { data: unknown }) => void) | null,
          send(d: string | ArrayBuffer) {
            if (typeof d === "string" && d.includes("Terminate")) s.emit({ type: "Termination" });
          },
          close() {},
          emit(m: unknown) {
            s.onmessage?.({ data: JSON.stringify(m) });
          },
          open() {
            s.readyState = 1;
            s.onopen?.({});
          },
        };
        socks.push(s);
        return s;
      },
    });
    b.handle({ type: "audio_start", sample_rate: 16000 });
    b.agentStart();
    await new Promise((r) => setTimeout(r, 0));
    expect(socks).toHaveLength(2); // one stream per side
    const agent = socks[1] as (typeof socks)[number];
    agent.open();
    b.agentAudio(new Int16Array(320).buffer);
    agent.emit({
      type: "Turn",
      transcript: "Our premium plan is ninety dollars a month.",
      end_of_turn: true,
      turn_is_formatted: true,
      words: [{ start: 0, end: 900 }],
    });
    b.agentStop();
    await new Promise((r) => setTimeout(r, 20));
    const lines = msgs.filter((m) => m.type === "transcript");
    expect(lines.map((m) => [m.speaker, m.text])).toEqual([
      ["agent", "Our premium plan is ninety dollars a month."],
    ]);
    expect(msgs.some((m) => m.type === "turn_end" || m.type === "card")).toBe(false);
    b.handle({ type: "end" });
    await new Promise((r) => setTimeout(r, 20));
  });

  it("wires contextSources and onCallState updates through LocalCall", async () => {
    const seenRequests: { system: string; user: string }[] = [];
    const fetchFn = (async (_url: string, init: RequestInit) => {
      const parsed = JSON.parse(String(init.body)) as {
        messages: { role: string; content: string }[];
      };
      const sys = parsed.messages.find((m) => m.role === "system")?.content ?? "";
      const usr = parsed.messages.find((m) => m.role === "user")?.content ?? "";
      seenRequests.push({ system: sys, user: usr });
      const payload = usr.includes("<previous_state>")
        ? "Stage: Discovery\nCustomer Need & Pain: [Confirmed] Needs annual terms."
        : "TIP: Ask about their target go-live date.";
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(
            new TextEncoder().encode(
              `data: ${JSON.stringify({ choices: [{ delta: { content: payload } }] })}\n\ndata: [DONE]\n\n`,
            ),
          );
          c.close();
        },
      });
      return new Response(stream, { status: 200 });
    }) as unknown as typeof fetch;

    const runtime = buildRuntime(
      {
        ...bundle,
        keys: { GROQ_API_KEY: "k" },
      },
      undefined,
      fetchFn,
    );
    const states: string[] = [];
    const cards: { presentation?: string | null | undefined; delta: string }[] = [];
    const call = new LocalCall({
      runtime,
      send: (m) => {
        if (m.type === "card" && m.card.seq === 0) cards.push(m.card);
      },
      onCallState: (st) => states.push(st),
      contextSources: [
        {
          source_id: "note-1",
          kind: "agent_note",
          label: "Agent Note",
          content: "CFO prefers annual billing.",
          priority: 90,
          updated_at: 10,
        },
      ],
    });
    call.begin();
    call.say("customer", "Can we discuss billing flexibility?");
    await call.end();
    expect(cards.some((c) => c.presentation === "tip")).toBe(true);
    expect(call.callState).toContain("[Confirmed] Needs annual terms.");
    expect(states.at(-1)).toBe(call.callState);
    expect(seenRequests.some((r) => r.system.includes("CFO prefers annual billing."))).toBe(true);
  });
});

describe("ids", () => {
  it("makes v4 UUIDs without randomUUID, and without crypto at all", () => {
    vi.stubGlobal("crypto", { getRandomValues: (a: Uint8Array) => a.fill(7) });
    expect(newId()).toMatch(UUID);
    vi.stubGlobal("crypto", undefined);
    expect(newId()).toMatch(UUID);
  });
});
