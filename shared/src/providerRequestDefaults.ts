import type { ProviderProtocol } from './models';
import { sanitizeRequestDefaultsForModel } from './modelSpecs';
import { normalizeProviderThinking } from './providerThinking';

interface ProviderRequestDefaultsIdentity {
  name?: string;
  baseUrl?: string;
  model?: string;
  protocol?: ProviderProtocol | string;
  knownModels?: readonly string[];
  thinkingSupported?: boolean;
  /** Persisted profile-level capability flags — evidence, not invention. */
  capabilities?: { thinking?: boolean };
  /** Persisted per-model capability flags for `model`. */
  modelCapabilities?: { thinking?: boolean };
  /** Thinking capability observed by the stored live probe result. */
  liveEvidence?: boolean;
  /** Raw capability evidence from the stored probe result. */
  capabilityEvidence?: readonly { name?: unknown; observed?: unknown; state?: unknown }[];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function cloneRequestDefaults(value: Record<string, unknown>): Record<string, unknown> {
  const cloned: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    const record = asRecord(entry);
    cloned[key] = record ? cloneRequestDefaults(record) : entry;
  }
  return cloned;
}

export function mergeProviderRequestDefaults(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> {
  const merged = cloneRequestDefaults(base);
  for (const [key, value] of Object.entries(override)) {
    const baseRecord = asRecord(merged[key]);
    const overrideRecord = asRecord(value);
    if (baseRecord && overrideRecord) {
      merged[key] = mergeProviderRequestDefaults(baseRecord, overrideRecord);
      continue;
    }
    merged[key] = overrideRecord ? cloneRequestDefaults(overrideRecord) : value;
  }
  return merged;
}

export function normalizeProviderRequestDefaults(
  identity: ProviderRequestDefaultsIdentity,
  requestDefaults: unknown,
): Record<string, unknown> {
  const normalized = asRecord(requestDefaults) ?? {};
  const thinking = normalizeProviderThinking(normalized, {
    protocol: identity.protocol,
    model: identity.model,
    providerName: identity.name,
    baseUrl: identity.baseUrl,
    knownModels: identity.knownModels,
    supported: identity.thinkingSupported,
    liveEvidence: identity.liveEvidence,
    capabilityEvidence: identity.capabilityEvidence,
    modelCapabilities: identity.modelCapabilities,
    profileCapabilities: identity.capabilities,
  });
  // Whatever the profile declared is what reaches the wire. Nothing is added
  // for a vendor or model name, so an undeclared profile sends no thinking
  // field and the model's own default applies.
  if (!identity.protocol) {
    return sanitizeRequestDefaultsForModel(cloneRequestDefaults(normalized), identity.model);
  }
  return sanitizeRequestDefaultsForModel(thinking.requestDefaults, identity.model);
}
