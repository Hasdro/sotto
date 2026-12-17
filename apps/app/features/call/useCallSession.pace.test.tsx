/** D-159 / M-006: the pace step goes to the engine before every start and on each change, is
 * remembered on this device, and Regenerate is single-flight until the engine answers. */
import { act, renderHook } from "@testing-library/react-native";
import { prefs, setPrefs } from "../../lib/prefs";
import type { SocketFactory } from "./bridge";
import { REGENERATE_TIMEOUT_MS, useCallSession } from "./useCallSession";

jest.mock("./devGate", () => ({ demoEnabled: jest.fn(() => true) }));

const CALL = "0b8f3c1e-7a2d-4e6f-8c9b-1d2e3f4a5b6c";
const CARD = "6f1c2a52-3b7e-4d0a-9a51-0c3f8e2b7d11";

function socket() {
  const sent: { type: string; [k: string]: unknown }[] = [];
  const sock = {
    readyState: 1,
    onopen: null,
    onclose: null,
    onerror: null,
    onmessage: null as ((ev: { data: unknown }) => void) | null,
    send: (d: string | ArrayBuffer) => {
      if (typeof d === "string") sent.push(JSON.parse(d));
    },
    close: () => {},
  };
  const factory: SocketFactory = () => sock;
  const emit = (msg: object) => sock.onmessage?.({ data: JSON.stringify(msg) });
  return { factory, sent, emit };
}

async function open() {
  const s = socket();
  const hook = await renderHook(() =>
    useCallSession({ mock: false, locale: "en", socketFactory: s.factory }),
  );
  await act(async () => {
    s.emit({ type: "hello", v: 1, company_name: "Demo", mode: "fake", scenarios: [] });
  });
  return { ...s, ...hook };
}

afterEach(() => {
  setPrefs({ callPace: 3 });
  jest.useRealTimers();
});

describe("pace bar (D-159)", () => {
  it("sends the remembered step before the call starts and each change after", async () => {
    setPrefs({ callPace: 5 });
    const { result, sent } = await open();
    expect(result.current.pace).toBe(5);
    await act(async () => {
      result.current.start(null);
    });
    expect(sent.map((m) => m.type)).toEqual(["pace", "start"]);
    expect(sent[0]).toEqual({ type: "pace", step: 5 });
    await act(async () => result.current.setPace?.(2));
    expect(sent.at(-1)).toEqual({ type: "pace", step: 2 });
    expect(prefs().callPace).toBe(2);
    expect(result.current.pace).toBe(2);
    await act(async () => result.current.setPace?.(9));
    expect(sent.at(-1)).toEqual({ type: "pace", step: 5 }); // clamped to the bar's range
  });
});

describe("Regenerate (D-159)", () => {
  it("is single-flight until the engine answers, and says when nothing different came", async () => {
    const { result, sent, emit } = await open();
    await act(async () => {
      emit({ type: "call_started", call_id: CALL });
    });
    let first = false;
    let second = true;
    await act(async () => {
      first = result.current.regenerate?.(CARD) ?? false;
    });
    await act(async () => {
      second = result.current.regenerate?.(CARD) ?? true;
    });
    expect([first, second]).toEqual([true, false]);
    expect(sent.filter((m) => m.type === "regenerate")).toEqual([
      { type: "regenerate", card_id: CARD },
    ]);
    expect(result.current.state.regenerate).toEqual({ cardId: CARD, status: "running" });
    await act(async () => {
      emit({ type: "regenerated", card_id: CARD, outcome: "skip" });
    });
    expect(result.current.state.regenerate).toEqual({ cardId: CARD, status: "none" });
    await act(async () => {
      result.current.regenerate?.(CARD);
    });
    await act(async () => {
      emit({ type: "regenerated", card_id: CARD, outcome: "done" });
    });
    expect(result.current.state.regenerate).toBeNull();
  });

  it("releases the button when no answer comes", async () => {
    jest.useFakeTimers();
    const { result, emit } = await open();
    await act(async () => {
      emit({ type: "call_started", call_id: CALL });
    });
    await act(async () => {
      result.current.regenerate?.(CARD);
    });
    expect(result.current.state.regenerate?.status).toBe("running");
    await act(async () => {
      jest.advanceTimersByTime(REGENERATE_TIMEOUT_MS);
    });
    expect(result.current.state.regenerate).toBeNull();
  });
});
