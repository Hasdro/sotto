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
  "vertical",
] as const;

export type KnownContextSourceKind = (typeof KNOWN_CONTEXT_SOURCE_KINDS)[number];
export type ContextSourceKind = KnownContextSourceKind | `integration:${string}`;

/**
 * Integration source suffix rule (aligned with `store.py` `_INTEGRATION_SOURCE_RE`):
 * lowercase `[a-z0-9][a-z0-9_.:-]{0,63}` after `integration:`.
 */
export const INTEGRATION_SOURCE_SUFFIX_PATTERN = /^[a-z0-9][a-z0-9_.:-]{0,63}$/;

export const ContextSourceKindSchema = z.union([
  z.enum(KNOWN_CONTEXT_SOURCE_KINDS),
  z.templateLiteral(["integration:", z.string().regex(INTEGRATION_SOURCE_SUFFIX_PATTERN)]),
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

/**
 * Selling verticals (D-158): what the agent is selling on this call. A company keeps a list;
 * the agent picks one at call start and its metadata + prompt reach `{{call.vertical}}`.
 * Limits match the server (`cloud/verticals/store.py`).
 */
export const VERTICAL_LIMITS = {
  name: 60,
  description: 200,
  metadataPairs: 12,
  metadataKey: 40,
  metadataValue: 200,
  prompt: 1200,
} as const;

export const VerticalMetadataPair = z.strictObject({
  key: z.string().trim().min(1).max(VERTICAL_LIMITS.metadataKey),
  value: z.string().trim().min(1).max(VERTICAL_LIMITS.metadataValue),
});

export const Vertical = z.strictObject({
  id: z.string().min(1),
  name: z.string().trim().min(1).max(VERTICAL_LIMITS.name),
  description: z.string().max(VERTICAL_LIMITS.description),
  metadata: z.array(VerticalMetadataPair).max(VERTICAL_LIMITS.metadataPairs),
  prompt: z.string().max(VERTICAL_LIMITS.prompt),
  archived: z.boolean(),
  updated_at: z.int().nonnegative(),
});

export type VerticalMetadataPair = z.infer<typeof VerticalMetadataPair>;
export type Vertical = z.infer<typeof Vertical>;

/** Validates and parses an untrusted Vertical (bundle or API payload). */
export function parseVertical(input: unknown): Vertical {
  return Vertical.parse(input);
}
