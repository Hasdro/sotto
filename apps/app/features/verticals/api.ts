/** Selling verticals API (D-158): every role reads; admin + manager write (server-enforced). */
import type { Vertical, VerticalMetadataPair } from "@sotto/shared";
import { cloudApi } from "../../lib/cloud";

export type VerticalInput = {
  name: string;
  description: string;
  metadata: VerticalMetadataPair[];
  prompt: string;
};

const API = "/api/v1/verticals";

export const verticalsApi = {
  /** Active and archived, for the editors' screen. */
  all: () => cloudApi<{ verticals: Vertical[] }>(`${API}?all=1`).then((r) => r.verticals),
  create: (input: VerticalInput) => cloudApi<Vertical>(API, { method: "POST", body: input }),
  update: (id: string, input: Partial<VerticalInput> | { archived: false }) =>
    cloudApi<Vertical>(`${API}/${encodeURIComponent(id)}`, { method: "PATCH", body: input }),
  archive: (id: string) =>
    cloudApi<Vertical>(`${API}/${encodeURIComponent(id)}`, { method: "DELETE" }),
};

/** Drops blank metadata lines and trims every field, as the server will. */
export function cleanInput(input: VerticalInput): VerticalInput {
  return {
    name: input.name.trim(),
    description: input.description.trim(),
    metadata: input.metadata
      .map((m) => ({ key: m.key.trim(), value: m.value.trim() }))
      .filter((m) => m.key && m.value),
    prompt: input.prompt.trim(),
  };
}
