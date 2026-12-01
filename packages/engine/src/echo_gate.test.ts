/** Tests for client EchoGate port (Slice 5) and LocalCall agentStart wiring. */
import { describe, expect, it } from "vitest";
import fixture from "./__tests__/bundle.json" with { type: "json" };
import type { SocketLike } from "./adapters/stt.ts";
import { buildRuntime, LocalCallBridge } from "./call.ts";
import { EchoGate } from "./echo_gate.ts";
import type { CallBundle } from "./types.ts";

const bundle = fixture.bundle as unknown as CallBundle;

describe("EchoGate", () => {
  it("suppresses overlapping or text-matching agent voice segments", () => {
    const gate = new EchoGate();
    gate.agentVoice(1000, 2200, "Our premium plan starts at fifty dollars a month.");

    // Strong temporal overlap (>= 0.6) within 400ms echo tail.
    expect(
      gate.isEcho({
        startMs: 1100,
        endMs: 2400,
        text: "muffled audio",
      }),
    ).toBe(true);

    // Partial temporal overlap with high text overlap (>= 0.7).
    expect(
      gate.isEcho({
        startMs: 2450,
        endMs: 3600,
        text: "premium plan starts at fifty dollars",
      }),
    ).toBe(true);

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

  it("wires LocalCall.agentStart() into EchoGate so leaked agent speech triggers zero customer cards", async () => {
    const socks: (SocketLike & { emit: (m: unknown) => void; open: () => void })[] = [];
    const msgs: { type: string }[] = [];
    const runtime = buildRuntime({
      ...bundle,
      keys: { GROQ_API_KEY: "k" },
      key_status: { ASSEMBLYAI_API_KEY: 1 },
    });
    const bridge = new LocalCallBridge({
      runtime,
      send: (m) => msgs.push(m),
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
    await new Promise((r) => setTimeout(r, 0));
    expect(socks).toHaveLength(2);
    const custSock = socks[0];
    const agentSock = socks[1];
    custSock?.open();
    agentSock?.open();

    // Agent speaks via agent STT track, leaking into customer STT track right at the same time.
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
    await new Promise((r) => setTimeout(r, 10));
    custSock?.emit({
      type: "Turn",
      transcript: "What's the payment plan?",
      end_of_turn: true,
      turn_is_formatted: true,
      words: [{ start: 20, end: 320 }],
    });
    await new Promise((r) => setTimeout(r, 40));
    expect(msgs.some((m) => m.type === "card")).toBe(false);
    bridge.handle({ type: "end" });
    await new Promise((r) => setTimeout(r, 20));
  });
});
