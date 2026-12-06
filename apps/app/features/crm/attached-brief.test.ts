const mockSave = jest.fn();
jest.mock("./api", () => ({
  ...jest.requireActual("./api"),
  saveCallBrief: (...a: unknown[]) => mockSave(...a),
}));

import { recentEvents } from "../../lib/obs";
import { _setOutboxStorageForTest, clearOutbox, flushOutbox, listOutbox } from "../../lib/outbox";
import { resetCall, saveBriefFor, setPrep } from "./attached";

beforeEach(() => {
  _setOutboxStorageForTest(null);
  clearOutbox();
  resetCall();
  mockSave.mockReset();
});

describe("saveBriefFor retry (REL-04)", () => {
  it("a failing save is logged and queued once, then the sender retries it", async () => {
    setPrep("objective", "close the deal");
    mockSave.mockRejectedValue(new Error("down"));
    await saveBriefFor("call-1");
    await saveBriefFor("call-1");
    expect(recentEvents(50).some((e) => e.stage === "crm.brief" && e.event === "save_failed")).toBe(
      true,
    );
    const items = listOutbox().filter((i) => i.kind === "call_brief");
    expect(items).toHaveLength(1);
    expect(items[0]?.dedupeKey).toBe("brief:call-1");

    const calls = mockSave.mock.calls.length;
    await flushOutbox();
    expect(mockSave.mock.calls.length).toBe(calls + 1);
    expect(mockSave.mock.calls[calls]?.[0]).toBe("call-1");
    expect(listOutbox().filter((i) => i.kind === "call_brief")).toHaveLength(1);

    mockSave.mockResolvedValue({ ok: true });
    await flushOutbox();
    expect(listOutbox().filter((i) => i.kind === "call_brief")).toHaveLength(0);
  });
});
