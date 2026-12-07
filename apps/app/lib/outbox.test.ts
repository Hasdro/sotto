import { logEvent } from "./obs";
import { _clearOutboxForTest, _setOutboxStorageForTest, listOutbox } from "./outbox";

beforeEach(() => {
  _setOutboxStorageForTest(null);
  _clearOutboxForTest();
});

describe("outbox slots (QUAL-04)", () => {
  it("a critical log entry no longer lands in the outbox", () => {
    logEvent("stt", "boom", { level: "error" });
    expect(listOutbox().filter((i) => i.kind === "safety_error")).toHaveLength(0);
    expect(listOutbox()).toHaveLength(0);
  });
});
