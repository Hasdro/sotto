/** Tests for configurable bilingual VAD thresholds, EN/AR midThought, and sticky auto language. */
import { afterEach, describe, expect, it, vi } from "vitest";
import fixture from "./__tests__/bundle.json" with { type: "json" };
import type { SocketLike } from "./adapters/stt.ts";
import {
  CustomerAudio,
  DEFAULT_COMPLETE_SILENCE_MS,
  DEFAULT_FLUSH_AFTER_MS,
  DEFAULT_MID_THOUGHT_SILENCE_MS,
  EndOfTurnVAD,
  FRAME_MS,
  languageFor,
  midThought,
  SENTENCE_END,
  StickyLanguageDetector,
  vadThresholdsFromEngineConfig,
} from "./spoken.ts";
import { type CallBundle, type EngineConfig, realClock } from "./types.ts";

const bundle = fixture.bundle as unknown as CallBundle;

function toneFrames(ms: number, amp = 4000): Int16Array[] {
  const count = Math.floor(ms / FRAME_MS);
  return Array.from({ length: count }, () => new Int16Array(320).fill(amp));
}

function silenceFrames(ms: number): Int16Array[] {
  const count = Math.floor(ms / FRAME_MS);
  return Array.from({ length: count }, () => new Int16Array(320));
}

afterEach(() => {
  vi.useRealTimers();
});

describe("configurable bilingual VAD & midThought (Slice 5)", () => {
  it("resolves defaults (350/650/1500), honors overrides, and guards non-finite values", () => {
    expect(vadThresholdsFromEngineConfig(null)).toEqual({
      completeSilenceMs: DEFAULT_COMPLETE_SILENCE_MS,
      midThoughtSilenceMs: DEFAULT_MID_THOUGHT_SILENCE_MS,
      flushAfterMs: DEFAULT_FLUSH_AFTER_MS,
    });
    expect(vadThresholdsFromEngineConfig(undefined)).toEqual({
      completeSilenceMs: 350,
      midThoughtSilenceMs: 650,
      flushAfterMs: 1500,
    });
    // Non-finite, null, empty, and sub-frame values fall back or clamp cleanly
    expect(
      vadThresholdsFromEngineConfig({
        timing: {
          complete_silence_ms: Number.NaN,
          mid_thought_silence_ms: Number.POSITIVE_INFINITY,
          flush_after_ms: 5,
        },
      }),
    ).toEqual({
      completeSilenceMs: 350,
      midThoughtSilenceMs: 650,
      flushAfterMs: FRAME_MS,
    });
    expect(
      vadThresholdsFromEngineConfig({
        timing: {
          complete_silence_ms: null as unknown as number,
          mid_thought_silence_ms: "" as unknown as number,
        },
      }),
    ).toEqual({
      completeSilenceMs: 350,
      midThoughtSilenceMs: 650,
      flushAfterMs: 1500,
    });

    const cfg: EngineConfig = {
      ...(bundle.engine_config as EngineConfig),
      timing: {
        complete_silence_ms: 420,
        mid_thought_silence_ms: 780,
        flush_after_ms: 1800,
        holding_at_ms: 1400,
        late_answer_until_ms: 5000,
      },
    };
    expect(vadThresholdsFromEngineConfig(cfg)).toEqual({
      completeSilenceMs: 420,
      midThoughtSilenceMs: 780,
      flushAfterMs: 1800,
    });

    const vad = EndOfTurnVAD.fromEngineConfig(cfg);
    const changes = [...silenceFrames(100), ...toneFrames(400), ...silenceFrames(500)].map((f) =>
      vad.feed(f),
    );
    expect(changes.filter((c) => c === "start")).toHaveLength(1);
    expect(changes.filter((c) => c === "end")).toHaveLength(1);
    const endAtMs = changes.indexOf("end") * FRAME_MS;
    expect(endAtMs).toBeGreaterThanOrEqual(500 + 400);
    expect(endAtMs).toBeLessThanOrEqual(500 + 440);
  });

  it.each([
    ["My wife worries about the", true],
    ["We need something fast,", true],
    ["We want to look at...", true],
    ["Wait...", true],
    ["Is parking included with the.", true],
    ["أبي النظام عشان", true],
    ["السعر مناسب بس", true],
    ["نبي الربط يعني", true],
    ["لو سمحت عشن", true],
    ["عندنا فريق مبيعات و", true],
    ["ممكن الشهر الجاي أو", true],
    ["بصراحة مهم لأن", true],
    ["نقدر نبدأ لو", true],
    ["ننتظر الموافقة حتى", true],
    ["نوقع العقد إذا", true],
    ["نحتاج دعم فني، علاوة", true],
    ["السعر غالي شوي،", true],
    ["كم سعر الباقة السنوية؟", false],
    ["تم الإرسال.", false],
    ["We are ready.", false],
    ["...", true],
    ["!!!", false],
    ["", false],
  ])("midThought(%j) -> %s", (text, expected) => {
    expect(midThought(text)).toBe(expected);
  });

  it("excludes ellipsis from SENTENCE_END", () => {
    expect(SENTENCE_END.test("We are ready.")).toBe(true);
    expect(SENTENCE_END.test("We want to look at...")).toBe(false);
    expect(SENTENCE_END.test("Wait..")).toBe(false);
  });

  it("CustomerAudio honors engineConfig/timing, speech resume, unsent buffer cap, and STT failover", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance", "Date"],
    });
    const sockRef: {
      current:
        | (SocketLike & { emit: (m: unknown) => void; open: () => void; closeErr?: () => void })
        | null;
    } = { current: null };
    const turns: string[] = [];
    const notices: string[] = [];
    const audio = new CustomerAudio({
      routes: [
        { provider: "assemblyai", model: "m" },
        { provider: "speechmatics", model: "m" },
      ],
      tokens: async () => ({ token: "t", param: "token" }),
      clock: realClock,
      onTurn: (e) => turns.push(e.text),
      onPartial: () => {},
      onNotice: (m) => notices.push(m),
      timing: {
        complete_silence_ms: 350,
        mid_thought_silence_ms: 650,
        flush_after_ms: 1500,
      },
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
        sockRef.current = s;
        return s;
      },
    });
    // Buffer > MAX_UNSENT_FRAMES (500) before socket opens -> oldest dropped cleanly
    const startP = audio.start();
    for (let i = 0; i < 510; i += 1) {
      audio.push(new Int16Array(320).buffer);
    }
    await startP;
    sockRef.current?.open();

    // First turn: mid-thought holds, then customer resumes speaking -> merged into one turn
    for (const f of [...toneFrames(400), ...silenceFrames(360)]) {
      audio.push(f.buffer as ArrayBuffer);
    }
    sockRef.current?.emit({
      type: "Turn",
      transcript: "أبي الباقة عشان",
      end_of_turn: true,
      turn_is_formatted: true,
      words: [{ start: 10_100, end: 10_400 }],
    });
    await vi.advanceTimersByTimeAsync(450); // enters mid-thought hold (this.hold = true)
    expect(turns).toEqual([]);
    // Customer resumes speaking during hold -> clears closing & continues same turn
    for (const f of [...toneFrames(200), ...silenceFrames(360)]) {
      audio.push(f.buffer as ArrayBuffer);
    }
    sockRef.current?.emit({
      type: "Turn",
      transcript: "فريقنا كبير.",
      end_of_turn: true,
      turn_is_formatted: true,
      words: [{ start: 10_500, end: 10_800 }],
    });
    expect(turns).toEqual(["أبي الباقة عشان فريقنا كبير."]);

    // Primary STT socket drops -> fails over to backup STT route with notice
    sockRef.current?.onclose?.({ code: 4000, reason: "drop" });
    await vi.advanceTimersByTimeAsync(0);
    expect(notices.some((n) => n.includes("switching to the backup vendor"))).toBe(true);

    // Late pending turn flushed on stop()
    sockRef.current?.open();
    sockRef.current?.emit({ message: "RecognitionStarted" });
    sockRef.current?.emit({
      message: "AddTranscript",
      metadata: { transcript: "Last words", start_time: 12, end_time: 12.5 },
    });
    const stopP = audio.stop();
    await vi.advanceTimersByTimeAsync(2500);
    await stopP;
    expect(turns).toContain("Last words");
  });
});

describe("StickyLanguageDetector in auto mode", () => {
  it("ignores URLs and single English tech loanwords/acronyms, and respects explicit card_language", () => {
    expect(languageFor({ card_language: "ar" }, "Hello world")).toBe("ar");
    expect(languageFor({ card_language: "en" }, "مرحبا")).toBe("en");

    const det = new StickyLanguageDetector();
    expect(det.detect("مرحبا، نبحث عن نظام مبيعات لفريقنا.")).toBe("ar");
    expect(det.detect("هل يدعم الربط مع CRM و API و cloud؟")).toBe("ar");
    expect(det.detect("https://docs.example.com/api-guide CRM API cloud ERP?")).toBe("ar");
    expect(det.detect("Demo")).toBe("ar"); // single English word never flips Arabic call

    const enDet = new StickyLanguageDetector();
    expect(enDet.detect("CAN WE SEE THE FLOOR PLAN TODAY?")).toBe("en");
    expect(enDet.detect("...")).toBe("en");
    expect(enDet.detect("مرحبا نبحث عن شقة مناسبة للاستثمار اليوم")).toBe("ar");
    expect(enDet.detect("We really want detailed contract options tomorrow please")).toBe("en");
    expect(enDet.detect("نريد تفاصيل خطة الدفع الكاملة اليوم من فضلك")).toBe("ar");
  });
});

describe("CustomerAudio odd-length PCM chunks", () => {
  it("carries a trailing odd byte into the next chunk instead of throwing", () => {
    const audio = new CustomerAudio({
      routes: [{ provider: "assemblyai", model: "m" }],
      tokens: async () => ({ token: "t", param: "token" }),
      clock: realClock,
      onTurn: () => {},
      onPartial: () => {},
      onNotice: () => {},
    });
    expect(() => audio.push(new ArrayBuffer(3))).not.toThrow();
    expect(() => audio.push(new ArrayBuffer(5))).not.toThrow();
    const carry = (audio as unknown as { carry: Int16Array }).carry;
    expect(carry.length).toBe(4);
  });
});
