/**
 * Pluggable call context source contract (D-138 / Slice 1 & 3).
 *
 * Shared between `@sotto/engine` and `apps/app` so CRM, company DNA, agent notes,
 * prior calls, and future `integration:*` providers normalize into one envelope.
 */
import { z } from "zod";

export const KNOWN_CONTEXT_SOURCE_KINDS = [
  "company_dna",
  "playbook",
  "call_state",
  "agent_note",
  "prior_calls",
  "game_plan",
  "crm:zoho",
] as const;

export type KnownContextSourceKind = (typeof KNOWN_CONTEXT_SOURCE_KINDS)[number];
export type ContextSourceKind = KnownContextSourceKind | `integration:${string}`;

export const ContextSourceKindSchema = z.union([
  z.enum(KNOWN_CONTEXT_SOURCE_KINDS),
  z.templateLiteral(["integration:", z.string().min(1)]),
]);

export const ContextSource = z.strictObject({
  source_id: z.string().min(1),
  kind: ContextSourceKindSchema,
  label: z.string().min(1),
  content: z.string(),
  priority: z.number(),
  updated_at: z.int().nonnegative(),
});

export type ContextSource = z.infer<typeof ContextSource>;

/** Validates and parses an untrusted ContextSource entry. */
export function parseContextSource(input: unknown): ContextSource {
  return ContextSource.parse(input);
}
