import { act, renderHook } from "@testing-library/react-native";
import { selectCards } from "../cards/reducer";
import { triggerCardRelease } from "../cards/releaseChannel";
import type { SocketFactory } from "./bridge";
import { demoEnabled } from "./devGate";
import { RETRY_MS, useCallSession } from "./useCallSession";

jest.mock("./devGate", () => ({ demoEnabled: jest.fn(() => true) }));

let mockCloud: { status: "signed_in"; bundle: { id: number } } | { status: "signed_out" } = {
  status: "signed_out",
};
const mockClose = jest.fn();
const mockConnectLocal = jest.fn(() => ({ send: () => {}, close: mockClose, reconnect: () => {} }));
jest.mock("../../lib/useCloud", () => ({ useCloud: () => mockCloud }));
jest.mock("./local", () => ({ connectLocal: () => mockConnectLocal() }));

describe("useCallSession", () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    jest.useFakeTimers();
    warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    jest.useRealTimers();
    warn.mockRestore();
    jest.mocked(demoEnabled).mockReturnValue(true);
  });

  it("keeps retrying every RETRY_MS for as long as the bridge stays offline", async () => {
    const failing = jest.fn<ReturnType<SocketFactory>, [string]>(() => {
      throw new Error("ECONNREFUSED");
    });
    const { result } = await renderHook(() =>
      useCallSession({ mock: false, locale: "en", socketFactory: failing }),
    );
    expect(result.current.state.connection).toBe("offline");
    expect(failing).toHaveBeenCalledTimes(1);
    for (let i = 2; i <= 5; i++) {
      await act(async () => {
        jest.advanceTimersByTime(RETRY_MS);
      });
      expect(failing).toHaveBeenCalledTimes(i);
    }
    expect(result.current.state.connection).toBe("offline");
  });

  it("stops retrying once the bridge greets", async () => {
    let calls = 0;
    const factory: SocketFactory = () => {
      calls += 1;
      if (calls === 1) throw new Error("not yet");
      const sock = {
        readyState: 1,
        onopen: null,
        onclose: null,
        onerror: null,
        onmessage: null as ((ev: { data: unknown }) => void) | null,
        send: () => {},
        close: () => {},
      };
      setTimeout(() =>
        sock.onmessage?.({
          data: JSON.stringify({
            type: "hello",
            v: 1,
            company_name: "Demo",
            mode: "fake",
            scenarios: [],
          }),
        }),
      );
      return sock;
    };
    const { result } = await renderHook(() =>
      useCallSession({ mock: false, locale: "en", socketFactory: factory }),
    );
    await act(async () => {
      jest.advanceTimersByTime(RETRY_MS); // second attempt connects
    });
    await act(async () => {
      jest.advanceTimersByTime(1); // its hello arrives
    });
    expect(result.current.state.connection).toBe("open");
    await act(async () => {
      jest.advanceTimersByTime(RETRY_MS * 3);
    });
    expect(calls).toBe(2);
  });

  it("a production build never opens the demo socket or the mock stream", async () => {
    jest.mocked(demoEnabled).mockReturnValue(false);
    const factory = jest.fn<ReturnType<SocketFactory>, [string]>();
    const { result } = await renderHook(() =>
      useCallSession({ mock: true, locale: "en", socketFactory: factory }),
    );
    await act(async () => {
      jest.advanceTimersByTime(RETRY_MS * 3);
    });
    expect(factory).not.toHaveBeenCalled();
    expect(result.current.state.hello).toBeNull();
  });
});

describe("useCallSession end (UX-007)", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("marks the end the moment it is sent, so the clock stops there", async () => {
    let sock: {
      readyState: number;
      onopen: null;
      onclose: null;
      onerror: null;
      onmessage: ((ev: { data: unknown }) => void) | null;
      send: jest.Mock;
      close: () => void;
    } | null = null;
    const factory: SocketFactory = () => {
      sock = {
        readyState: 1,
        onopen: null,
        onclose: null,
        onerror: null,
        onmessage: null,
        send: jest.fn(),
        close: () => {},
      };
      return sock;
    };
    const say = (msg: object) => sock?.onmessage?.({ data: JSON.stringify(msg) });
    const CALL = "0b8f3c1e-7a2d-4e6f-8c9b-1d2e3f4a5b6c";
    jest.setSystemTime(1_000);
    const { result } = await renderHook(() =>
      useCallSession({ mock: false, locale: "en", socketFactory: factory }),
    );
    await act(async () => {
      say({ type: "hello", v: 1, company_name: "Demo", mode: "fake", scenarios: [] });
      say({ type: "call_started", call_id: CALL });
    });
    jest.setSystemTime(23_000);
    await act(async () => {
      result.current.end();
    });
    expect(result.current.state.endRequestedAt).toBe(23_000);
    expect(result.current.state.phase).toBe("live");
    jest.setSystemTime(31_000);
    await act(async () => say({ type: "call_ended", call_id: CALL }));
    expect(result.current.state.endedAt).toBe(23_000);
  });
});

describe("useCallSession gotIt and releaseChannel (D-165)", () => {
  it("sends got_it over the bridge, updates card state, and registers/cleans up releaseChannel", async () => {
    const sent: object[] = [];
    let sock: {
      readyState: number;
      onopen: null;
      onclose: null;
      onerror: null;
      onmessage: ((ev: { data: unknown }) => void) | null;
      send: (d: string | ArrayBuffer) => void;
      close: () => void;
    } | null = null;
    const factory: SocketFactory = () => {
      sock = {
        readyState: 1,
        onopen: null,
        onclose: null,
        onerror: null,
        onmessage: null,
        send: (d) => {
          if (typeof d === "string") sent.push(JSON.parse(d));
        },
        close: () => {},
      };
      return sock;
    };
    const emit = (msg: object) => sock?.onmessage?.({ data: JSON.stringify(msg) });
    const CALL = "0b8f3c1e-7a2d-4e6f-8c9b-1d2e3f4a5b6c";
    const CARD = "6f1c2a52-3b7e-4d0a-9a51-0c3f8e2b7d11";
    const { result, unmount } = await renderHook(() =>
      useCallSession({ mock: false, locale: "en", socketFactory: factory }),
    );
    await act(async () => {
      emit({ type: "hello", v: 1, company_name: "Demo", mode: "fake", scenarios: [] });
      emit({ type: "call_started", call_id: CALL });
      emit({
        type: "card",
        card: {
          v: 1,
          card_id: CARD,
          call_id: CALL,
          seq: 0,
          type: "answer",
          source: "playbook",
          delta: "Offer a viewing.",
          done: true,
        },
      });
      emit({ type: "card_hold", card_id: CARD, held: true, customer_said_more: true });
    });
    expect(selectCards(result.current.state.cards)[0]).toMatchObject({
      id: CARD,
      held: true,
      customerSaidMore: true,
      acknowledged: false,
    });

    let triggered = false;
    await act(async () => {
      triggered = triggerCardRelease(CALL, CARD);
    });
    expect(triggered).toBe(true);
    expect(sent).toContainEqual({ type: "got_it", card_id: CARD });
    expect(selectCards(result.current.state.cards)[0]).toMatchObject({
      id: CARD,
      held: false,
      customerSaidMore: false,
      acknowledged: true,
    });

    await act(async () => {
      emit({ type: "call_ended", call_id: CALL });
    });
    expect(triggerCardRelease(CALL, CARD)).toBe(false);
    await unmount();
  });
});

describe("useCallSession bundle refresh (QUAL-07)", () => {
  beforeEach(() => {
    mockClose.mockReset();
    mockConnectLocal.mockClear();
    mockCloud = { status: "signed_in", bundle: { id: 1 } };
  });
  afterEach(() => {
    mockCloud = { status: "signed_out" };
  });

  it("a refreshed bundle does not close the live session; sign-out does", async () => {
    const factory: SocketFactory = () => ({
      readyState: 0,
      onopen: null,
      onclose: null,
      onerror: null,
      onmessage: null,
      send: () => {},
      close: () => {},
    });
    const view = await renderHook(() =>
      useCallSession({ mock: false, locale: "en", socketFactory: factory }),
    );
    expect(mockConnectLocal).toHaveBeenCalledTimes(1);
    mockCloud = { status: "signed_in", bundle: { id: 2 } };
    await view.rerender({});
    expect(mockClose).not.toHaveBeenCalled();
    expect(mockConnectLocal).toHaveBeenCalledTimes(1);
    mockCloud = { status: "signed_out" };
    await view.rerender({});
    expect(mockClose).toHaveBeenCalledTimes(1);
  });
});
