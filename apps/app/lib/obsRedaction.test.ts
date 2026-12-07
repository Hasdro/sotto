import cases from "../../../packages/shared/schema/redaction-cases.json";
import { redactMeta, redactMultilineText } from "./obs";

// Byte-identity of the generated copies is asserted by the Python, engine and desktop tests
// (this package has no node types).
describe("redaction parity (RED-02)", () => {
  it.each(cases.log)("log profile: $input", ({ input, expected }) => {
    expect(redactMultilineText(input)).toBe(expected);
  });

  it("drops blocked keys and keeps allowed ones", () => {
    const meta: Record<string, string> = {};
    for (const k of [...cases.blocked_keys.blocked, ...cases.blocked_keys.allowed]) meta[k] = "v";
    expect(Object.keys(redactMeta(meta)).sort()).toEqual([...cases.blocked_keys.allowed].sort());
  });
});
