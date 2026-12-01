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
  it("resolves defaults (350/650/1500) and honors engine_config.timing overrides", () => {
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
    ["", false],
  ])("midThought(%j) -> %s", (text, expected) => {
    expect(midThought(text)).toBe(expected);
  });

  it("excludes ellipsis from SENTENCE_END", () => {
    expect(SENTENCE_END.test("We are ready.")).toBe(true);
    expect(SENTENCE_END.test("We want to look at...")).toBe(false);
    expect(SENTENCE_END.test("Wait..")).toBe(false);
  });

  it("CustomerAudio uses engineConfig timing thresholds", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance", "Date"],
    });
    const sockRef: {
      current: (SocketLike & { emit: (m: unknown) => void; open: () => void }) | null;
    } = { current: null };
    const turns: string[] = [];
    const cfg: EngineConfig = {
      ...(bundle.engine_config as EngineConfig),
      timing: {
        complete_silence_ms: 350,
        mid_thought_silence_ms: 650,
        flush_after_ms: 1500,
        holding_at_ms: 1400,
        late_answer_until_ms: 5000,
      },
    };
    const audio = new CustomerAudio({
      routes: [{ provider: "assemblyai", model: "m" }],
      tokens: async () => ({ token: "t", param: "token" }),
      clock: realClock,
      onTurn: (e) => turns.push(e.text),
      onPartial: () => {},
      onNotice: () => {},
      engineConfig: cfg,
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
        sockRef.current = s;
        return s;
      },
    });
    await audio.start();
    sockRef.current?.open();
    for (const f of [...toneFrames(400), ...silenceFrames(360)]) {
      audio.push(f.buffer as ArrayBuffer);
    }
    sockRef.current?.emit({
      type: "Turn",
      transcript: "أبي الباقة عشان",
      end_of_turn: true,
      turn_is_formatted: true,
      words: [{ start: 0, end: 300 }],
    });
    // Without sentence-ending punctuation, TAIL_WAIT_MS (400 ms) runs before mid-thought hold
    // (650 - 350 = 300 ms), keeping the turn open past 600 ms and releasing at 700 ms.
    await vi.advanceTimersByTimeAsync(400);
    expect(turns).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(turns).toEqual([]);
    await vi.advanceTimersByTimeAsync(150);
    expect(turns).toEqual(["أبي الباقة عشان"]);
    await audio.stop();
  });
});

describe("StickyLanguageDetector in auto mode", () => {
  it("ignores single English tech loanwords/acronyms in Arabic calls and respects ALL-CAPS English", () => {
    const det = new StickyLanguageDetector();
    expect(det.detect("مرحبا، نبحث عن نظام مبيعات لفريقنا.")).toBe("ar");
    expect(det.detect("هل يدعم الربط مع CRM و API و cloud؟")).toBe("ar");
    expect(det.detect("CRM API cloud ERP?")).toBe("ar");

    const enDet = new StickyLanguageDetector();
    expect(enDet.detect("CAN WE SEE THE FLOOR PLAN TODAY?")).toBe("en");
    expect(enDet.detect("...")).toBe("en");
    expect(enDet.detect("مرحبا نبحث عن شقة مناسبة للاستثمار اليوم")).toBe("ar");
    expect(enDet.detect("We really want detailed contract options tomorrow please")).toBe("en");
    expect(enDet.detect("نريد تفاصيل خطة الدفع الكاملة اليوم من فضلك")).toBe("ar");
  });
});
