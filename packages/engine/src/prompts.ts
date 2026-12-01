/**
 * Prompt rendering, `---turn---` prefix-cache splitting, and company addendum resolution,
 * ported from sotto_worker/prompts/registry.py and pipeline/session.py.
 */
import type { EngineConfig } from "./types.ts";

export const TURN_MARKER = "---turn---";
const VARIABLE = /{{\s*([a-z0-9_.]+)\s*}}/g;

/** Replace any occurrence of `---turn---` inside untrusted variable values with a space. */
export function stripTurnMarker(value: string): string {
  return value.replaceAll(TURN_MARKER, " ");
}

/** Prompt template render ({{name}}), throwing on missing variables. */
export function renderPrompt(body: string, variables: Record<string, string>): string {
  const missing = new Set<string>();
  for (const m of body.matchAll(VARIABLE)) {
    const name = m[1] as string;
    if (!(name in variables)) missing.add(name);
  }
  if (missing.size) {
    throw new Error(`missing prompt variable(s): ${[...missing].sort().join(", ")}`);
  }
  return body.replace(VARIABLE, (_m, name: string) => variables[name] ?? "");
}

/** Split a rendered prompt on `---turn---` into `{ system, user }` (prefix cache boundary). */
export function splitTurn(rendered: string): { system: string; user: string } {
  const at = rendered.indexOf(TURN_MARKER);
  if (at < 0) return { system: "", user: rendered.trim() };
  return {
    system: rendered.slice(0, at).trim(),
    user: stripTurnMarker(rendered.slice(at + TURN_MARKER.length)).trim(),
  };
}

/** Resolve company addendum text for `key` honoring `engine_config.prompt_mode` (D-140). */
export function resolveCompanyAddendum(opts: {
  key: string;
  engineConfig?: EngineConfig | undefined;
  companyAddendum?: Record<string, string> | undefined;
}): string {
  const modes = opts.engineConfig?.prompt_mode ?? {};
  const mode = modes[opts.key];
  const text = (opts.companyAddendum?.[opts.key] ?? "").trim();
  if (mode === "addendum" || (!Object.hasOwn(modes, opts.key) && Boolean(text))) {
    return text;
  }
  return "";
}
