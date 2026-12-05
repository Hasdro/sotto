/** Tests for client EchoGate port (Slice 5) and LocalCall agentStart wiring. */
import { afterEach, describe, expect, it, vi } from "vitest";
import fixture from "./__tests__/bundle.json" with { type: "json" };
import type { SocketLike } from "./adapters/stt.ts";
import { buildRuntime, LocalCallBridge } from "./call.ts";
import { EchoGate, lineSimilarity } from "./echo_gate.ts";
import type { CallBundle } from "./types.ts";

const bundle = fixture.bundle as unknown as CallBundle;

afterEach(() => {
  vi.useRealTimers();
});

describe("EchoGate", () => {
  it("suppresses overlapping or text-matching segments and allows barge-ins or empty text", () => {
    const gate = new EchoGate();
    gate.agentVoice(1000, 1600, "Our premium plan starts at fifty dollars a month.");

    // Strong temporal overlap (>= 0.6) within 400ms echo tail.
    expect(
      gate.isEcho({
        startMs: 1100,
        endMs: 1900,
        text: "muffled audio",
      }),
    ).toBe(true);

    // Partial temporal overlap (< 0.6) with high text overlap (>= 0.7).
    expect(
      gate.isEcho({
        startMs: 1700,
        endMs: 3000,
        text: "premium plan starts at fifty dollars",
      }),
    ).toBe(true);

    // Partial temporal overlap (< 0.6) with low word overlap (< 0.7) -> real customer barge-in passes.
    expect(
      gate.isEcho({
        startMs: 1700,
        endMs: 3000,
        text: "Wait what about mobile enterprise security compliance?",
      }),
    ).toBe(false);

    // Empty / punctuation-only text with low temporal overlap -> not treated as echo.
    expect(gate.isEcho({ startMs: 1700, endMs: 3000, text: "... !!" })).toBe(false);

    // Distinct customer speech after echo window passes through.
    expect(
      gate.isEcho({
        startMs: 3000,
        endMs: 4200,
        text: "What about annual billing?",
      }),
    ).toBe(false);
  });

  it("caps buffered agent voice segments to 50", () => {
    const gate = new EchoGate();
    for (let i = 0; i < 60; i += 1) {
      gate.agentVoice(i * 1000, i * 1000 + 500, `line ${i}`);
    }
    expect(gate.isEcho({ startMs: 0, endMs: 500, text: "line 0" })).toBe(false);
    expect(gate.isEcho({ startMs: 59_000, endMs: 59_500, text: "line 59" })).toBe(true);
  });

  it("wires LocalCall.agentStart() into EchoGate, suppresses echo, and resumes on distinct customer turns", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "Date"],
    });
    const socks: (SocketLike & { emit: (m: unknown) => void; open: () => void })[] = [];
    const msgs: { type: string; card?: { source: string; delta: string; done: boolean } }[] = [];
    const runtime = buildRuntime({
      ...bundle,
      keys: { GROQ_API_KEY: "k" },
      key_status: { ASSEMBLYAI_API_KEY: 1 },
    });
    const bridge = new LocalCallBridge({
      runtime,
      send: (m) => msgs.push(m as (typeof msgs)[number]),
      tokens: async () => ({ token: "t", param: "token" }),
      socketFactory: () => {
        const s = {
          readyState: 0,
          binaryType: "",
          onopen: null as ((ev: unknown) => void) | null,
          onclose: null,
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
    bridge.handle({ type: "audio_start", sample_rate: 16000 });
    bridge.agentStart();
    await vi.advanceTimersByTimeAsync(0);
    expect(socks).toHaveLength(2);
    const custSock = socks[0];
    const agentSock = socks[1];
    custSock?.open();
    agentSock?.open();

    // Agent speaks via agent STT track, leaking into customer STT track at the same timestamp.
    const loud = new Int16Array(320).fill(3000).buffer;
    const quiet = new Int16Array(320).buffer;
    for (let i = 0; i < 12; i += 1) {
      bridge.agentAudio(loud);
      bridge.audio(loud);
    }
    for (let i = 0; i < 20; i += 1) {
      bridge.agentAudio(quiet);
      bridge.audio(quiet);
    }
    agentSock?.emit({
      type: "Turn",
      transcript: "What's the payment plan?",
      end_of_turn: true,
      turn_is_formatted: true,
      words: [{ start: 0, end: 300 }],
    });
    await vi.advanceTimersByTimeAsync(10);
    custSock?.emit({
      type: "Turn",
      transcript: "What's the payment plan?",
      end_of_turn: true,
      turn_is_formatted: true,
      words: [{ start: 20, end: 320 }],
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(msgs.some((m) => m.type === "card")).toBe(false);

    // Subsequent distinct customer turn after echo window produces a card normally.
    await vi.advanceTimersByTimeAsync(1500);
    for (let i = 0; i < 12; i += 1) bridge.audio(loud);
    for (let i = 0; i < 20; i += 1) bridge.audio(quiet);
    custSock?.emit({
      type: "Turn",
      transcript: "What's the payment plan?",
      end_of_turn: true,
      turn_is_formatted: true,
      words: [{ start: 1800, end: 2300 }],
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(msgs.some((m) => m.type === "card" && m.card?.done)).toBe(true);

    bridge.handle({ type: "end" });
    await vi.advanceTimersByTimeAsync(50);
  });
});

describe("agent echo of the customer (UX2-15)", () => {
  const customer = "But to be honest prices seems a little bit.";

  it("drops an agent line that echoes the customer", () => {
    const gate = new EchoGate();
    gate.customerVoice(50_000, 51_000, customer);
    // The owner's screenshot: the mic heard the customer from the speakers, ~same time.
    expect(
      gate.isAgentEcho({
        startMs: 50_200,
        endMs: 51_300,
        text: "But to be honest prices seems a little bit high.",
      }),
    ).toBe(true);
    // Up to 2.5 s apart either way, and case/punctuation do not matter.
    expect(
      gate.isAgentEcho({
        startMs: 53_400,
        endMs: 54_000,
        text: "BUT TO BE HONEST, PRICES SEEMS A LITTLE BIT",
      }),
    ).toBe(true);
    expect(
      gate.isAgentEcho({
        startMs: 47_000,
        endMs: 47_600,
        text: "but to be honest prices seems a little bit",
      }),
    ).toBe(true);
    // Arabic: harakat and tatweel do not hide an echo.
    gate.customerVoice(60_000, 61_000, "السعر مرتفع قليلاً بصراحة");
    expect(
      gate.isAgentEcho({ startMs: 60_100, endMs: 61_100, text: "السعـر مُرتفع قليلاً بصراحة" }),
    ).toBe(true);
  });

  it("keeps a genuine agent reply, a short reply and a repeat outside 2.5 s", () => {
    const gate = new EchoGate();
    gate.customerVoice(50_000, 51_000, customer);
    // A real answer that reuses some of the customer's words.
    expect(
      gate.isAgentEcho({
        startMs: 51_500,
        endMs: 54_000,
        text: "I hear you, the price is a little bit higher because support is included.",
      }),
    ).toBe(false);
    // Too short to tell an echo from a reply.
    expect(gate.isAgentEcho({ startMs: 51_100, endMs: 51_400, text: "A little bit." })).toBe(false);
    // The same words long after: the agent quoting the customer, not an echo.
    expect(gate.isAgentEcho({ startMs: 54_000, endMs: 55_000, text: customer })).toBe(false);
  });

  it("measures similarity on normalised words, with repeats", () => {
    expect(lineSimilarity("a b c d e", "a b c d e")).toBe(1);
    expect(lineSimilarity("a b c d", "a b c d e")).toBeCloseTo(0.8);
    expect(lineSimilarity("yes yes yes", "yes")).toBeCloseTo(1 / 3);
    expect(lineSimilarity("", "")).toBe(0);
  });

  it("LocalCall drops the echo from the transcript and keeps a genuine agent reply", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "Date"],
    });
    const msgs: { type: string; speaker?: string; text?: string }[] = [];
    const runtime = buildRuntime({
      ...bundle,
      keys: { GROQ_API_KEY: "k" },
      key_status: { ASSEMBLYAI_API_KEY: 1 },
    });
    const bridge = new LocalCallBridge({
      runtime,
      send: (m) => msgs.push(m as (typeof msgs)[number]),
    });
    bridge.handle({ type: "audio_start", sample_rate: 16000 });
    await vi.advanceTimersByTimeAsync(0);
    const call = (bridge as unknown as { call: { say: (s: string, t: string) => void } }).call;
    call.say("customer", customer);
    call.say("agent", "But to be honest prices seems a little bit high.");
    await vi.advanceTimersByTimeAsync(3000);
    call.say("agent", "Let me show you the annual plan, it brings the price down.");
    const lines = msgs.filter((m) => m.type === "transcript");
    expect(lines.map((m) => m.speaker)).toEqual(["customer", "agent"]);
    expect(lines[1]?.text).toMatch(/annual plan/);
    bridge.handle({ type: "end" });
    await vi.advanceTimersByTimeAsync(50);
  });
});
