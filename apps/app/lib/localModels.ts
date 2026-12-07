/**
 * Client API helpers for Local / Offline Models (L6, D-096).
 * Management-server calls route through `cloudApi()` in `lib/cloud.ts`; endpoint
 * reachability/latency probes run directly on the client device (never via the cloud backend).
 */
import type { LocalEndpointStatus } from "../features/settings/LocalModelsSettings";
import { CloudError, cloudApi } from "./cloud";

export type LocalEndpointKind = "text" | "stt" | "tts";

export type LocalCompanyPolicy = {
  company_id: string;
  text_enabled: boolean;
  voice_enabled: boolean;
  allow_cloud_backup: boolean;
};

export type LocalEndpointRow = {
  company_id: string;
  user_id: string;
  kind: LocalEndpointKind;
  base_url: string;
  status: "connected" | "unreachable";
  status_label?: string;
  measured_ms: number | null;
  meets_r1: boolean;
  live_opt_in: boolean;
};

export type LocalModelsResponse = {
  policy: LocalCompanyPolicy;
  endpoints: LocalEndpointRow[];
};

export type LocalTestResponse = LocalEndpointStatus & {
  detail: string;
  status_label?: string;
  measured_ms?: number | null;
  meets_r1?: boolean;
  endpoint: LocalEndpointRow;
};

export type LocalEndpointTelemetry = {
  reachable: boolean;
  measuredMs: number | null;
  detail?: string;
};

const PROBE_TIMEOUT_MS = 5000;
const R1_LIMIT_MS = 1500;
const BLOCKED_METADATA_HOSTS = new Set(["metadata.google.internal", "metadata"]);
const RFC1123_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const NUMERIC_LABEL_RE = /^(?:0x[0-9a-f]+|[0-9]+)$/;
const DECIMAL_OCTET_RE = /^(?:0|[1-9][0-9]{0,2})$/;

function isAllowedIpv4Octets(octets: readonly number[]): boolean {
  const [a, b] = octets;
  if (a === undefined || b === undefined) return false;
  if (a === 127) return true;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function isAllowedIpv6Host(rawIpv6: string): boolean {
  const host = rawIpv6.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host || host === "::" || host === "fd00:ec2::254") return false;
  if (host === "::1") return true;
  if (host.startsWith("::ffff:")) {
    const suffix = host.slice(7);
    const hexParts = suffix.split(":");
    if (hexParts.length === 2) {
      const hi = Number.parseInt(hexParts[0] ?? "", 16);
      const lo = Number.parseInt(hexParts[1] ?? "", 16);
      if (Number.isNaN(hi) || Number.isNaN(lo)) return false;
      return isAllowedIpv4Octets([(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff]);
    }
    return false;
  }
  // Unique-local IPv6 (fc00::/7) excluding link-local fe80::/10 and multicast ff00::/8
  const firstHextet = Number.parseInt(host.split(":")[0] ?? "", 16);
  if (Number.isNaN(firstHextet)) return false;
  return (firstHextet & 0xfe00) === 0xfc00;
}

function validateHostAuthority(rawUrl: string): void {
  const afterScheme = rawUrl.replace(/^https?:\/\//i, "");
  const authority = afterScheme.split(/[/?#]/, 1)[0] ?? "";
  if (!authority || authority.includes("@")) {
    throw new Error("Credentials are not allowed inside the endpoint URL");
  }
  const rawHost = authority.startsWith("[")
    ? authority.slice(1, Math.max(1, authority.indexOf("]"))).toLowerCase()
    : (authority.split(":", 1)[0] ?? "").toLowerCase();
  const host = rawHost.replace(/\.+$/, "");
  if (!host || BLOCKED_METADATA_HOSTS.has(host) || host.startsWith("169.254.")) {
    throw new Error("Cloud metadata and unspecified endpoints are not allowed");
  }
  if (host.includes(":")) return;
  const parts = host.split(".");
  if (parts.length === 4 && parts.every((p) => DECIMAL_OCTET_RE.test(p))) {
    const octets = parts.map((p) => Number(p));
    if (octets.some((n) => n < 0 || n > 255)) {
      throw new Error("Enter a valid local IPv4 address");
    }
    if (!isAllowedIpv4Octets(octets)) {
      throw new Error("Endpoint address is not allowed for local models");
    }
    return;
  }
  if (host === "localhost") return;
  if (host.length > 253 || parts.some((lbl) => !RFC1123_LABEL_RE.test(lbl))) {
    throw new Error("Enter a standard hostname or dotted IP address");
  }
  const lastLabel = parts[parts.length - 1] ?? "";
  if (NUMERIC_LABEL_RE.test(lastLabel) || parts.every((lbl) => NUMERIC_LABEL_RE.test(lbl))) {
    throw new Error("Enter a standard hostname or dotted IP address");
  }
}

/** Validate a local/LAN endpoint URL on the client before issuing any probe request. */
export function validateLocalUrl(url: string): string {
  const cleaned = url.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(cleaned)) {
    throw new Error("Enter a valid http:// or https:// endpoint URL");
  }
  validateHostAuthority(cleaned);
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error("Enter a valid http:// or https:// endpoint URL");
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) {
    throw new Error("Enter a valid http:// or https:// endpoint URL");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Credentials are not allowed inside the endpoint URL");
  }
  if (parsed.search || parsed.hash) {
    throw new Error("Query parameters and fragments are not allowed in endpoint URL");
  }
  if (parsed.hostname.startsWith("[") && !isAllowedIpv6Host(parsed.hostname)) {
    throw new Error("Endpoint address is not allowed for local models");
  }
  const afterScheme = cleaned.replace(/^https?:\/\//i, "");
  const slashIdx = afterScheme.indexOf("/");
  const rawPath = slashIdx === -1 ? "" : (afterScheme.slice(slashIdx).split(/[?#]/, 1)[0] ?? "");
  let decodedPath = rawPath;
  let twiceDecoded = rawPath;
  try {
    decodedPath = decodeURIComponent(rawPath);
    twiceDecoded = decodeURIComponent(decodedPath);
  } catch {
    throw new Error("Invalid path encoding in endpoint URL");
  }
  if (
    rawPath.includes(";") ||
    rawPath.includes("\\") ||
    decodedPath.includes("\\") ||
    twiceDecoded.includes("\\") ||
    [rawPath, decodedPath, twiceDecoded].some((p) =>
      p.split("/").some((seg) => seg === "." || seg === ".."),
    )
  ) {
    throw new Error("Path traversal is not allowed in endpoint URL");
  }
  return cleaned;
}

function readClockMs(): number {
  if (typeof globalThis.performance?.now === "function") {
    return globalThis.performance.now();
  }
  return Date.now();
}

function extractFirstModelId(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "default";
  const data = (payload as { data?: unknown }).data;
  if (!Array.isArray(data) || data.length === 0) return "default";
  const first = data[0];
  if (!first || typeof first !== "object") return "default";
  const id = (first as { id?: unknown }).id;
  return typeof id === "string" && id.trim().length > 0 ? id.trim() : "default";
}

function unreachableStatus(): LocalEndpointStatus {
  return {
    reachable: false,
    statusLabel: "Local model: unreachable",
    measuredMs: null,
    meetsR1: false,
  };
}

async function probeEndpointOnClient(
  kind: LocalEndpointKind,
  cleanedBaseUrl: string,
  fetcher: typeof fetch,
): Promise<LocalEndpointStatus> {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS) : null;
  try {
    if (kind === "text") {
      const modelsRes = await fetcher(`${cleanedBaseUrl}/models`, {
        method: "GET",
        signal: controller?.signal,
      });
      if (!modelsRes.ok) return unreachableStatus();
      let modelId = "default";
      try {
        const modelsJson: unknown = await modelsRes.json();
        modelId = extractFirstModelId(modelsJson);
      } catch {
        modelId = "default";
      }
      const t0 = readClockMs();
      const chatRes = await fetcher(`${cleanedBaseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: modelId,
          messages: [{ role: "user", content: "Reply with OK" }],
          max_tokens: 8,
          temperature: 0,
        }),
        signal: controller?.signal,
      });
      if (!chatRes.ok) return unreachableStatus();
      const measuredMs = Math.max(0, Math.round(readClockMs() - t0));
      return {
        reachable: true,
        statusLabel: "Local model: connected ✓",
        measuredMs,
        meetsR1: measuredMs <= R1_LIMIT_MS,
      };
    }

    const t0 = readClockMs();
    const healthRes = await fetcher(`${cleanedBaseUrl}/health`, {
      method: "GET",
      signal: controller?.signal,
    });
    if (!healthRes.ok) return unreachableStatus();
    const measuredMs = Math.max(0, Math.round(readClockMs() - t0));
    return {
      reachable: true,
      statusLabel: "Local model: connected ✓",
      measuredMs,
      meetsR1: measuredMs <= R1_LIMIT_MS,
    };
  } catch {
    return unreachableStatus();
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/** Fetch the org local-model policy and current user's saved endpoints. */
export function fetchLocalModels(): Promise<LocalModelsResponse> {
  return cloudApi<LocalModelsResponse>("/api/v1/local-models");
}

/** Probe a local model URL directly from the client device and persist its telemetry. */
export async function testLocalEndpoint(
  kind: LocalEndpointKind,
  baseUrl: string,
  liveOptIn: boolean,
  fetcher: typeof fetch = fetch,
): Promise<LocalEndpointStatus> {
  const cleaned = validateLocalUrl(baseUrl);
  const status = await probeEndpointOnClient(kind, cleaned, fetcher);
  try {
    await saveLocalEndpoint(
      kind,
      cleaned,
      liveOptIn,
      { reachable: status.reachable, measuredMs: status.measuredMs },
      fetcher,
    );
  } catch (err) {
    if (!(err instanceof CloudError && err.code === "off")) {
      throw err;
    }
  }
  return status;
}

/** Save updated URL, D-096 slow-opt-in setting, and optional client telemetry. */
export function saveLocalEndpoint(
  kind: LocalEndpointKind,
  baseUrl: string,
  liveOptIn: boolean,
  telemetry?: LocalEndpointTelemetry,
  fetcher: typeof fetch = fetch,
): Promise<{ endpoint: LocalEndpointRow }> {
  const cleaned = validateLocalUrl(baseUrl);
  return cloudApi<{ endpoint: LocalEndpointRow }>(
    "/api/v1/local-models",
    {
      method: "PUT",
      body: {
        kind,
        base_url: cleaned,
        live_opt_in: liveOptIn,
        ...(telemetry !== undefined
          ? {
              reachable: telemetry.reachable,
              measured_ms: telemetry.measuredMs,
              ...(telemetry.detail !== undefined ? { detail: telemetry.detail } : {}),
            }
          : {}),
      },
    },
    fetcher,
  );
}

/** Remove the signed-in user's local endpoint configuration for `kind`. */
export function removeLocalEndpoint(kind: LocalEndpointKind): Promise<{ ok: boolean }> {
  return cloudApi<{ ok: boolean }>(`/api/v1/local-models/${encodeURIComponent(kind)}`, {
    method: "DELETE",
  });
}
