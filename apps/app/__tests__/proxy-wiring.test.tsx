/** SEC-01: dna draft, context intake and the stage benchmark build their models on the server
 * proxy factory when the bundle carries no keys (keys {}, llm_proxy, key_status). */
import type { CallBundle } from "@sotto/engine";
import { UIProvider } from "@sotto/ui";
import { render } from "@testing-library/react-native";
import { ContextChat } from "../features/call/components/ContextChat";
import { draftCompanyDna } from "../features/settings/dna";
import { cloudCompat } from "../lib/cloudCompat";
import { LocaleProvider } from "../lib/locale";

const mockBuildArgs: unknown[][] = [];
const mockIntakeArgs: unknown[][] = [];
const mockEmpty = () => ({
  [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }),
});
const mockStageOpts: Record<string, unknown>[] = [];
const route = {
  provider: "openai_compatible",
  model: "m",
  base_url: "https://llm.example.com/v1",
  api_key_env: "EXAMPLE_LLM_KEY",
  settings: {},
};
const mockBundle = {
  company: { name: "Acme", tone: "", call_goal: "", context: "" },
  keys: {},
  llm_proxy: true,
  key_status: { EXAMPLE_LLM_KEY: 1 },
  stages: { summary: route, suggest: route, context_intake: route },
  prompts: {
    suggest: { body: "{{turn.text}}" },
    context_intake: { body: "x" },
    company_dna_draft: { body: "{{bootstrap.material}}" },
  },
  playbook: [],
  scenarios: [{ lines: [{ speaker: "customer", text: "How much is it?" }] }],
  providers: {},
} as unknown as CallBundle;

jest.mock("expo/fetch", () => ({ fetch: jest.fn() }));
jest.mock("../lib/useCloud", () => ({
  useCloud: () => ({ status: "signed_in", bundle: mockBundle }),
}));
jest.mock("../lib/cloud", () => ({
  CloudError: class extends Error {},
  cloudApi: jest.fn(),
  cloudOrigin: () => "https://srv.test",
  authHeaders: async () => ({}),
  cloudState: () => ({ status: "signed_in", bundle: mockBundle }),
  refreshCloud: async () => {},
}));
jest.mock("@sotto/engine", () => ({
  ...jest.requireActual("@sotto/engine"),
  buildRuntime: (...a: unknown[]) => {
    mockBuildArgs.push(a);
    return {
      router: {
        stream: mockEmpty,
      },
    };
  },
  contextIntakeRouter: (...a: unknown[]) => {
    mockIntakeArgs.push(a);
    return null;
  },
  makeStageLLM: (_stage: string, _route: unknown, opts: Record<string, unknown>) => {
    mockStageOpts.push(opts);
    return {
      stream: mockEmpty,
    };
  },
}));

describe("server proxy wiring", () => {
  it("settings DNA draft", async () => {
    await draftCompanyDna({ bundle: mockBundle, source: "paste", text: "We sell widgets." });
    expect(typeof mockBuildArgs.at(-1)?.[3]).toBe("function");
  });

  it("context intake", async () => {
    await render(
      <LocaleProvider initial="en">
        <UIProvider direction="ltr">
          <ContextChat />
        </UIProvider>
      </LocaleProvider>,
    );
    expect(typeof mockIntakeArgs.at(-1)?.[3]).toBe("function");
  });

  it("stage benchmark (cloudCompat measure)", async () => {
    await cloudCompat("/api/stages/suggest/benchmark", { method: "POST" }).catch(() => {});
    const opts = mockStageOpts.at(-1);
    expect(typeof opts?.proxyFactory).toBe("function");
    expect(opts?.proxyEnabled).toBe(true);
    expect(opts?.keys).toEqual({});
  });
});
