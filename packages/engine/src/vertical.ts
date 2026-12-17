/**
 * Selling vertical (D-158): the product line the agent picked for this call, rendered for
 * `{{call.vertical}}` in the static (prefix-cached) part of `suggest.md`. The Python worker's
 * `sotto_worker/vertical.py` renders the same text; both are untrusted data in the prompt and
 * rank below the playbook and company DNA.
 */
import type { Vertical } from "@sotto/shared";
import { stripTurnMarker } from "./prompts.ts";

export type VerticalContext = Pick<Vertical, "name" | "description" | "metadata" | "prompt">;

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** Name, description, metadata lines and the steering prompt; `(none)` when nothing is chosen. */
export function formatVertical(v: VerticalContext | null | undefined): string {
  const name = v ? oneLine(v.name) : "";
  if (!v || !name) return "(none)";
  const lines = [`Vertical: ${name}`];
  const about = oneLine(v.description);
  if (about) lines.push(`About: ${about}`);
  for (const m of v.metadata) {
    const key = oneLine(m.key);
    const value = oneLine(m.value);
    if (key && value) lines.push(`- ${key}: ${value}`);
  }
  const steer = oneLine(v.prompt);
  if (steer) lines.push(`How to steer: ${steer}`);
  return stripTurnMarker(lines.join("\n"));
}
