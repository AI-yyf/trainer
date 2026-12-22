import { defaultCapabilitiesForProtocol } from '../../../../shared/src/providerProtocols';
import type { ComposerLanguage } from '../../../../shared/src/types';
import type { CommandContext } from '../../core/commandContext';
import type { CapabilityFlags, ProviderConfig, ProviderCredentialMode } from '../../core/types';

export type SaveProviderPayload = {
  name?: string;
  protocol?: string;
  connectionType?: string;
  mode?: ProviderConfig['mode'];
  baseUrl?: string;
  model?: string;
  contextWindowTokens?: number | null;
  maxOutputTokens?: number | null;
  modelTokenLimits?: ProviderConfig['modelTokenLimits'];
  credentialMode?: ProviderCredentialMode;
  ignoreSystemProxy?: boolean;
  catalogModels?: string[];
  allowedModels?: string[];
  deniedModels?: string[];
  embeddingModel?: string | null;
  catalogSource?: ProviderConfig['catalogSource'];
  cacheTtlSeconds?: number | null;
  apiKey?: string;
  replaceApiKey?: boolean;
  responseLanguage?: ComposerLanguage;
  capabilities?: Partial<CapabilityFlags>;
  requestDefaults?: Record<string, unknown>;
  thinkingConfig?: unknown;
};

type ProviderModelDiscoveryDraft = {
  name?: string;
  protocol?: string;
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  credentialMode?: ProviderCredentialMode;
  ignoreSystemProxy?: boolean;
  allowedModels?: string[];
  deniedModels?: string[];
  capabilities?: Partial<CapabilityFlags>;
  requestDefaults?: Record<string, unknown>;
};

export type RefreshProviderModelsPayload = {
  draft?: ProviderModelDiscoveryDraft;
};

export type SwitchProviderModelPayload = {
  model?: string;
  /** Optional explicit profile half of the {profileId, modelId} selection identity. */
  profileId?: string;
  reason?: string;
};

export type ProviderModelsResponse = {
  ok?: boolean;
  detail?: string;
  available_models?: string[];
  resolved_model?: string | null;
  model_token_limits?: ProviderConfig['modelTokenLimits'];
  modelTokenLimits?: ProviderConfig['modelTokenLimits'];
  model_capabilities?: Record<string, Partial<CapabilityFlags>>;
  modelCapabilities?: Record<string, Partial<CapabilityFlags>>;
  resolved_from_input?: boolean;
  listed?: boolean;
  error_category?: string;
  retryable?: boolean;
  status_code?: number;
  diagnostics?: string[];
  incomplete?: boolean;
};


export type ProviderModelLookupResult = {
  ok: boolean;
  detail?: string;
  availableModels: string[];
  resolvedModel?: string;
  modelTokenLimits?: ProviderConfig['modelTokenLimits'];
  modelCapabilities?: Record<string, Partial<CapabilityFlags>>;
  source: 'live' | 'cache';
  fetchedAt?: string;
  expiresAt?: string;
  errorCategory?: string;
  retryable?: boolean;
  statusCode?: number;
};

export type DraftProviderModelLookup = {
  config?: ProviderConfig;
  apiKey?: string;
  message?: string;
};

export type ProviderDashboardSnapshot = Record<string, unknown>;

export const inflightModelLookups = new Map<string, Promise<ProviderModelLookupResult>>();
export const draftModelLookupGenerations = new WeakMap<object, number>();
export const activeProviderModelLookupGenerations = new WeakMap<object, number>();
// Model generations discard superseded switches. Configuration mutations share
// one context queue: save, model switch and thinking edits must read their base
// only after the preceding mutation has committed.
const providerModelSwitchGenerations = new WeakMap<object, number>();
const providerConfigurationQueues = new WeakMap<object, Promise<unknown>>();

export function nextProviderModelSwitchGeneration(context: object): number {
  const next = (providerModelSwitchGenerations.get(context) ?? 0) + 1;
  providerModelSwitchGenerations.set(context, next);
  return next;
}

export function isLatestProviderModelSwitch(context: object, generation: number): boolean {
  return providerModelSwitchGenerations.get(context) === generation;
}

export function runExclusiveProviderConfiguration<T>(
  context: object,
  task: () => Promise<T>,
): Promise<T> {
  const previous = providerConfigurationQueues.get(context) ?? Promise.resolve();
  const run = previous.then(task, task);
  providerConfigurationQueues.set(
    context,
    run.then(
      () => undefined,
      () => undefined,
    ),
  );
  return run;
}

export function activeProfileIdOf(context: CommandContext): string | undefined {
  const store = context.providerStore as typeof context.providerStore & {
    getProfileRegistrySnapshot?: () => { activeProfileId?: unknown };
  };
  const value = store.getProfileRegistrySnapshot?.().activeProfileId;
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

export const defaultCapabilities: CapabilityFlags = defaultCapabilitiesForProtocol(
  'openai_chat_completions_compatible',
);

const inflightSaveVerifications = new Set<Promise<void>>();

export function trackSaveVerificationForTests(promise: Promise<void>): void {
  inflightSaveVerifications.add(promise);
  void promise.finally(() => {
    inflightSaveVerifications.delete(promise);
  });
}

/**
 * Test hook: resolves once every detached save verification has settled, so
 * behavior tests can assert on background outcomes deterministically.
 */
export async function settleProviderSaveVerificationForTests(): Promise<void> {
  for (let guard = 0; guard < 50 && inflightSaveVerifications.size > 0; guard += 1) {
    await Promise.allSettled([...inflightSaveVerifications]);
  }
}
