/**
 * Demo bridge protocol v1 (D-013): the Expo app ↔ the local worker over a WebSocket on
 * 127.0.0.1, dev-only. The customer side is typed or scripted instead of STT and telephony;
 * cards are the real card protocol (card.ts). Generated JSON Schema: schema/demo.v1.schema.json.
 */
import { z } from "zod";
import { CardMessage } from "./card.ts";

export const DEMO_PROTOCOL_VERSION = 1 as const;
export const DEMO_DEFAULT_PORT = 8787 as const;

const text = z.string().min(1).max(2000);
const speaker = z.enum(["customer", "agent"]);

export const DemoClientMessage = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("start"), scenario_id: z.string().min(1).nullish() }),
  z.strictObject({ type: z.literal("say"), speaker, text }),
  z.strictObject({ type: z.literal("end") }),
  /** The customer speaks into this device's microphone: binary PCM16 mono frames follow (D-020). */
  z.strictObject({ type: z.literal("audio_start"), sample_rate: z.literal(16000) }),
  z.strictObject({ type: z.literal("audio_stop") }),
  /** D-159: the pace bar, 1 (fast talker) to 5 (lots of pauses); 3 = today's timings. */
  z.strictObject({ type: z.literal("pace"), step: z.int().min(1).max(5) }),
  /** D-159: a different card for the same customer turn as AI card `card_id`. */
  z.strictObject({ type: z.literal("regenerate"), card_id: z.uuid() }),
  /** D-165: the agent ticked "Got it" on a held card, releasing it so the next card may generate. */
  z.strictObject({ type: z.literal("got_it"), card_id: z.uuid() }),
]);
export type DemoClientMessage = z.infer<typeof DemoClientMessage>;

export const DemoScenario = z.strictObject({ id: z.string().min(1), title: z.string().min(1) });

export const DemoServerMessage = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("hello"),
    v: z.literal(DEMO_PROTOCOL_VERSION),
    company_name: z.string().min(1),
    /** "live" when a real model is configured (API key present), else "fake". */
    mode: z.enum(["fake", "live"]),
    scenarios: z.array(DemoScenario),
    /** The speech-to-text vendor for a spoken customer track; null when no STT key is set. */
    stt_vendor: z.string().min(1).nullish(),
  }),
  z.strictObject({ type: z.literal("call_started"), call_id: z.uuid() }),
  z.strictObject({
    type: z.literal("transcript"),
    speaker,
    text,
    /** Milliseconds since call start. */
    at_ms: z.int().nonnegative(),
  }),
  /** The customer finished a turn that may need a card (the R1 clock starts). */
  z.strictObject({
    type: z.literal("turn_end"),
    at_ms: z.int().nonnegative(),
    /** Set when the turn may produce a card; matches CardMessage.turn_id. */
    turn_id: z.uuid().nullish(),
  }),
  /** Words heard so far in the current customer sentence (spoken track only; not final). */
  z.strictObject({ type: z.literal("partial"), speaker, text: z.string().max(2000) }),
  /** Something the agent should know but that is not an error (e.g. switched to backup STT). */
  z.strictObject({ type: z.literal("notice"), message: z.string().min(1).max(500) }),
  z.strictObject({ type: z.literal("card"), card: CardMessage }),
  z.strictObject({ type: z.literal("escalation"), question: text }),
  z.strictObject({ type: z.literal("call_ended"), call_id: z.uuid() }),
  /** D-159: a Regenerate finished: "done" (a new card came), "skip" (no different card),
   * "busy" (one is already running) or "unknown" (not an AI card of this call). */
  z.strictObject({
    type: z.literal("regenerated"),
    card_id: z.uuid(),
    outcome: z.enum(["done", "skip", "busy", "unknown"]),
  }),
  /** D-165: hold state of the current live suggestion card (and whether the customer said more). */
  z.strictObject({
    type: z.literal("card_hold"),
    card_id: z.uuid(),
    held: z.boolean(),
    customer_said_more: z.boolean(),
  }),
  z.strictObject({ type: z.literal("error"), message: z.string().min(1) }),
]);
export type DemoServerMessage = z.infer<typeof DemoServerMessage>;

export function parseDemoServerMessage(input: unknown): DemoServerMessage {
  return DemoServerMessage.parse(input);
}

export function parseDemoClientMessage(input: unknown): DemoClientMessage {
  return DemoClientMessage.parse(input);
}

export function demoJsonSchema(): Record<string, unknown> {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "urn:sotto:schema:demo:v1",
    title: "DemoProtocol",
    $defs: {
      DemoClientMessage: z.toJSONSchema(DemoClientMessage, { target: "draft-2020-12" }),
      DemoServerMessage: z.toJSONSchema(DemoServerMessage, { target: "draft-2020-12" }),
    },
  };
}
