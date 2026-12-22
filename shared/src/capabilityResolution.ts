import { officialCapability } from "./modelSpecs";

export type ResolvedCapabilityName = "vision" | "tools";

export type CapabilityResolutionSource =
  | "override_false"
  | "observed_unsupported"
  | "override_true"
  | "verified_probe"
  | "catalog"
  | "official_spec"
  | "none";

export interface CapabilityResolutionInput {
  model?: string;
  capability: ResolvedCapabilityName;
  override?: boolean;
  observedState?: string;
  catalogCapability?: boolean;
  attachmentsSupported?: boolean;
}

export interface CapabilityResolutionResult {
  enabled: boolean;
  source: CapabilityResolutionSource;
}

/**
 * Single canonical capability resolution rule shared across webview and host:
 * 1. Explicit Override === false
 * 2. Live observed "unsupported" / "disabled"
 * 3. Explicit Override === true
 * 4. Verified live probe ("verified")
 * 5. Catalog modelCapabilities[model] === true
 * 6. Official model spec with confidence === "official"
 * 7. Off (false)
 *
 * Vision additionally requires the protocol to support image attachments.
 */
export function resolveCapability(input: CapabilityResolutionInput): CapabilityResolutionResult {
  if (input.capability === "vision" && input.attachmentsSupported === false) {
    return { enabled: false, source: "none" };
  }
  if (input.override === false) {
    return { enabled: false, source: "override_false" };
  }
  const state = String(input.observedState ?? "").trim().toLowerCase();
  if (state === "unsupported" || state === "disabled") {
    return { enabled: false, source: "observed_unsupported" };
  }
  if (input.override === true) {
    return { enabled: true, source: "override_true" };
  }
  if (state === "verified") {
    return { enabled: true, source: "verified_probe" };
  }
  if (input.catalogCapability === true) {
    return { enabled: true, source: "catalog" };
  }
  const verdict = officialCapability(input.model);
  if (verdict.confidence === "official" && verdict[input.capability] === true) {
    return { enabled: true, source: "official_spec" };
  }
  return { enabled: false, source: "none" };
}
