import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import * as path from 'node:path';

import * as vscode from 'vscode';

import type { CommandContext } from '../core/commandContext';
import { SIDECAR_DEFAULTS } from '../core/constants';
import { TrainerFileStore } from '../core/trainerFileStore';
import type {
  CapabilityFlags,
  CommandExecutionResult,
  ProviderConfig,
  ProviderCredentialMode,
} from '../core/types';
import { promoteMatchingDraftProviderState } from './providerDraftPromotion';
import { normalizeProviderRequestDefaults } from '../../../shared/src/providerRequestDefaults';
import { defaultProviderCredentialMode } from '../provider/providerProfileRegistry';
import { recordModelCatalogRequest } from '../core/runtimeMetrics';
import { toOperationStatus } from '../core/workbenchData';
import { resolveProviderApiKeyRef, sameProviderVendorHost } from '../provider/providerConfigStore';
import { applyDerivedHostState } from '../core/workbenchData';
import { getRuntimeWorkspaceId } from './workspaceContext';
import { normalizeProviderConnectionType } from '../../../shared/src/providerGateway';
import {
  defaultCapabilitiesForProtocol,
  normalizeProviderBaseUrl,
  normalizeProviderProtocol,
  OPENAI_COMPATIBLE_PROTOCOL,
  providerProtocolFamily,
} from '../../../shared/src/providerProtocols';
import {
  applyProviderModelCatalog,
  normalizeProviderModelTokenLimits,
  providerModelTokenLimitsKey,
  resolveProviderModelTokenState,
} from '../../../shared/src/providerModelTokenLimits';
import {
  evaluateProviderModelPolicy,
  filterProviderModelOptions,
  type ProviderModelPolicyEvaluation,
} from '../../../shared/src/providerModelPolicy';
import {
  providerBaseUrlIsLocalService,
  providerTransportIsConfigured,
  type ProviderEndpointSpeedTestResult,
} from '../../../shared/src/providerStatus';
import {
  providerHostCopy,
  resolveProviderHostLanguage,
  type ProviderHostCopyKey,
} from './providerHostCopy';
import { providerMemoryHostCopy } from './providerMemoryHostCopy';
import { sidecarStatusMessage } from '../core/sidecarStatusCopy';
import {
  asNumber,
  asRecord,
  asString,
  asStringArray as asOptionalStringArray,
  hasOwn,
} from '../../../shared/src/snapshotMapper';
import { normalizeProviderThinkingConfig, updateProviderThinking } from '../../../shared/src/providerThinking';
import type { ProviderThinkingConfig } from '../../../shared/src/providerThinking';
import { sanitizeErrorSurfaceText } from '../../../shared/src/errorSurfaceSanitizer';
import type { ComposerLanguage } from '../../../shared/src/types';

type SaveProviderPayload = {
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

type RefreshProviderModelsPayload = {
  draft?: ProviderModelDiscoveryDraft;
};

type SwitchProviderModelPayload = {
  model?: string;
  /** Optional explicit profile half of the {profileId, modelId} selection identity. */
  profileId?: string;
  reason?: string;
};

type ProviderModelsResponse = {
  ok?: boolean;
  detail?: string;
  available_models?: string[];
  resolved_model?: string | null;
  model_token_limits?: ProviderConfig['modelTokenLimits'];
  modelTokenLimits?: ProviderConfig['modelTokenLimits'];
  resolved_from_input?: boolean;
  listed?: boolean;
  error_category?: string;
  retryable?: boolean;
  status_code?: number;
  diagnostics?: string[];
  incomplete?: boolean;
};


type ProviderModelLookupResult = {
  ok: boolean;
  detail?: string;
  availableModels: string[];
  resolvedModel?: string;
  modelTokenLimits?: ProviderConfig['modelTokenLimits'];
  source: 'live' | 'cache';
  fetchedAt?: string;
  expiresAt?: string;
  errorCategory?: string;
  retryable?: boolean;
  statusCode?: number;
};

type DraftProviderModelLookup = {
  config?: ProviderConfig;
  apiKey?: string;
  message?: string;
};

type ProviderDashboardSnapshot = Record<string, unknown>;

const inflightModelLookups = new Map<string, Promise<ProviderModelLookupResult>>();
const draftModelLookupGenerations = new WeakMap<object, number>();
const activeProviderModelLookupGenerations = new WeakMap<object, number>();
// Model generations discard superseded switches. Configuration mutations share
// one context queue: save, model switch and thinking edits must read their base
// only after the preceding mutation has committed.
const providerModelSwitchGenerations = new WeakMap<object, number>();
const providerConfigurationQueues = new WeakMap<object, Promise<unknown>>();

function nextProviderModelSwitchGeneration(context: object): number {
  const next = (providerModelSwitchGenerations.get(context) ?? 0) + 1;
  providerModelSwitchGenerations.set(context, next);
  return next;
}

function isLatestProviderModelSwitch(context: object, generation: number): boolean {
  return providerModelSwitchGenerations.get(context) === generation;
}

function runExclusiveProviderConfiguration<T>(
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

function activeProfileIdOf(context: CommandContext): string | undefined {
  const store = context.providerStore as typeof context.providerStore & {
    getProfileRegistrySnapshot?: () => { activeProfileId?: unknown };
  };
  const value = store.getProfileRegistrySnapshot?.().activeProfileId;
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

const defaultCapabilities: CapabilityFlags = defaultCapabilitiesForProtocol(
  'openai_chat_completions_compatible',
);

/**
 * The learner-facing base sentence of a model-policy rejection.
 *
 * The wording is the shipped English text, localized per locale; `{model}` is
 * the model the policy rejected. The language argument is last so existing
 * callers stay valid.
 */
function providerModelPolicyMessage(
  evaluation: ProviderModelPolicyEvaluation,
  language?: ComposerLanguage,
): string {
  if (evaluation.reason === 'denied') {
    return providerMemoryHostCopy(language, 'providerModelPolicyBlocked', { model: evaluation.model });
  }
  if (evaluation.reason === 'not_allowed') {
    return providerMemoryHostCopy(language, 'providerModelPolicyNotEnabled', { model: evaluation.model });
  }
  return providerMemoryHostCopy(language, 'providerModelPolicyChooseModel');
}

/**
 * Build the failure result for a model-policy rejection.
 *
 * `unchangedSuffix` is the localized sentence that explains what stayed
 * unchanged; it is appended to the localized base sentence. The language
 * argument is last and defaults to `en-US` so existing callers stay valid.
 */
export function providerModelPolicyFailure<T>(
  evaluation: ProviderModelPolicyEvaluation,
  unchangedSuffix?: string,
  language: ComposerLanguage = 'en-US',
): CommandExecutionResult<T> {
  return {
    ok: false,
    message: `${providerModelPolicyMessage(evaluation, language)}${unchangedSuffix ? ` ${unchangedSuffix}` : ''}`,
  };
}

function allowedResolvedModel(config: ProviderConfig, resolvedModel: string | undefined): string | undefined {
  if (!resolvedModel?.trim()) {
    return undefined;
  }
  const evaluation = evaluateProviderModelPolicy(resolvedModel, config);
  return evaluation.allowed ? evaluation.model : undefined;
}

function applyProviderModelPolicyToLookup(
  config: ProviderConfig,
  lookup: ProviderModelLookupResult,
  language?: ComposerLanguage,
): ProviderModelLookupResult {
  const resolvedModel = allowedResolvedModel(config, lookup.resolvedModel);
  const resolvedModelWasRejected = Boolean(lookup.resolvedModel?.trim()) && !resolvedModel;
  const resolutionMessage = resolvedModelWasRejected
    ? `${providerModelPolicyMessage(evaluateProviderModelPolicy(lookup.resolvedModel, config), language)} ${providerMemoryHostCopy(language, 'providerModelPolicyKeptCurrentModelShort')}`
    : undefined;
  const detail = resolutionMessage
    ? [lookup.detail?.trim(), resolutionMessage].filter(Boolean).join(' ')
    : lookup.detail;
  const safeDetail = detail?.trim() ? sanitizeErrorSurfaceText(detail) : detail;

  return {
    ...lookup,
    availableModels: filterProviderModelOptions(lookup.availableModels, config, {
      retainModels: [config.model],
    }),
    resolvedModel,
    detail: safeDetail,
  };
}

function mergeAvailableModels(
  current: string[] | undefined,
  incoming: string[],
): string[] {
  return Array.from(
    new Set(
      [
        ...incoming.map((value) => value.trim()).filter(Boolean),
        ...(current ?? []).map((value) => value.trim()).filter(Boolean),
      ],
    ),
  );
}

export function mergeCatalogModels(...groups: Array<string[] | string | undefined>): string[] {
  const next: string[] = [];
  const seen = new Set<string>();

  for (const group of groups) {
    const values = Array.isArray(group) ? group : [group];
    for (const rawValue of values) {
      const value = typeof rawValue === 'string' ? rawValue.trim() : '';
      if (!value) {
        continue;
      }
      const key = value.toLowerCase();
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      next.push(value);
    }
  }

  return next;
}

function applyModelLookupToProviderConfig(
  config: ProviderConfig,
  lookup: Pick<
    ProviderModelLookupResult,
    'ok' | 'availableModels' | 'resolvedModel' | 'modelTokenLimits'
  >,
): ProviderConfig {
  const resolvedModel = allowedResolvedModel(config, lookup.resolvedModel) ?? config.model;
  const nextCatalogConfig = applyProviderModelCatalog(config, {
    resolvedModel,
    modelTokenLimits: lookup.modelTokenLimits,
  });

  return {
    ...nextCatalogConfig,
    availableModels: lookup.ok
      ? mergeAvailableModels(undefined, lookup.availableModels)
      : config.availableModels ?? [],
    catalogModels: mergeCatalogModels(
      config.catalogModels,
      nextCatalogConfig.catalogModels,
      config.model,
      resolvedModel,
    ),
  };
}

function providerCatalogConfigDiffers(left: ProviderConfig, right: ProviderConfig): boolean {
  return (
    left.model !== right.model ||
    left.contextWindowTokens !== right.contextWindowTokens ||
    left.maxOutputTokens !== right.maxOutputTokens ||
    providerModelTokenLimitsKey(left.modelTokenLimits) !== providerModelTokenLimitsKey(right.modelTokenLimits) ||
    JSON.stringify(left.catalogModels ?? []) !== JSON.stringify(right.catalogModels ?? []) ||
    JSON.stringify(left.availableModels ?? []) !== JSON.stringify(right.availableModels ?? [])
  );
}

type ProviderModelLookupTarget = {
  name: string;
  baseUrl: string;
  protocol: string;
  model: string;
  apiKeyRef: string;
  profileId: string;
};

function providerModelLookupTarget(config: ProviderConfig): ProviderModelLookupTarget {
  const protocol = normalizeProviderProtocol(config.protocol);
  return {
    name: config.name.trim().toLowerCase(),
    baseUrl: normalizeBaseUrl(config.baseUrl, protocol),
    protocol: protocol ?? '',
    model: config.model.trim(),
    apiKeyRef: config.apiKeyRef.trim(),
    profileId: config.profileId?.trim() ?? '',
  };
}

export function sameProviderModelLookupTarget(left: ProviderConfig, right: ProviderConfig): boolean {
  const expected = providerModelLookupTarget(left);
  const current = providerModelLookupTarget(right);
  return (
    expected.name === current.name &&
    expected.baseUrl === current.baseUrl &&
    expected.protocol === current.protocol &&
    expected.model === current.model &&
    expected.apiKeyRef === current.apiKeyRef &&
    expected.profileId === current.profileId
  );
}

export function activeProfileId(context: CommandContext): string | undefined {
  const store = context.providerStore as typeof context.providerStore & {
    getProfileRegistrySnapshot?: () => { activeProfileId?: unknown };
  };
  const value = store.getProfileRegistrySnapshot?.().activeProfileId;
  return typeof value === 'string' ? value.trim() : undefined;
}

export function activeProfileStillMatches(context: CommandContext, config: ProviderConfig): boolean {
  const expectedProfileId = config.profileId?.trim();
  if (!expectedProfileId) {
    return true;
  }
  const currentProfileId = activeProfileId(context);
  return currentProfileId === undefined || currentProfileId === expectedProfileId;
}

function nextActiveProviderModelLookupGeneration(context: CommandContext): number {
  const next = (activeProviderModelLookupGenerations.get(context) ?? 0) + 1;
  activeProviderModelLookupGenerations.set(context, next);
  return next;
}

function activeProviderModelLookupGeneration(context: CommandContext): number {
  return activeProviderModelLookupGenerations.get(context) ?? 0;
}

async function isCurrentProviderModelLookup(
  context: CommandContext,
  config: ProviderConfig,
  apiKey: string,
  generation?: number,
): Promise<boolean> {
  if (
    (generation !== undefined && generation !== activeProviderModelLookupGeneration(context)) ||
    !activeProfileStillMatches(context, config)
  ) {
    return false;
  }
  const currentConfig = context.providerStore.getConfig();
  if (!currentConfig || !sameProviderModelLookupTarget(config, currentConfig)) {
    return false;
  }

  try {
    const currentApiKey = await context.providerStore.getApiKey();
    const normalizedCurrentApiKey = currentApiKey?.trim() ?? '';
    const expectedApiKey = apiKey.trim();
    const keylessLocal = !expectedApiKey && providerBaseUrlIsLocalService(config.baseUrl);
    return (
      (generation === undefined || generation === activeProviderModelLookupGeneration(context)) &&
      activeProfileStillMatches(context, config) &&
      (keylessLocal || Boolean(normalizedCurrentApiKey)) &&
      normalizedCurrentApiKey === expectedApiKey
    );
  } catch {
    return false;
  }
}

function sameCurrentProviderConfig(
  context: CommandContext,
  expectedConfig: ProviderConfig | undefined,
): boolean {
  const currentConfig = context.providerStore.getConfig();
  if (!expectedConfig) {
    return !currentConfig;
  }
  return Boolean(
    currentConfig &&
      activeProfileStillMatches(context, expectedConfig) &&
      sameProviderModelLookupTarget(expectedConfig, currentConfig),
  );
}

function nextDraftModelLookupGeneration(context: CommandContext): number {
  const next = (draftModelLookupGenerations.get(context) ?? 0) + 1;
  draftModelLookupGenerations.set(context, next);
  return next;
}

function isLatestDraftModelLookup(context: CommandContext, generation: number): boolean {
  return draftModelLookupGenerations.get(context) === generation;
}

function staleModelLookupResult(
  context: CommandContext,
  fallback: ProviderConfig,
): CommandExecutionResult<ProviderConfig> {
  return {
    ok: true,
    message: providerMemoryHostCopy(
      resolveProviderResponseLanguage(context),
      'connectionChangedWhileRefreshing',
    ),
    data: context.providerStore.getConfig() ?? fallback,
  };
}

function providerModelLookupRequestKey(config: ProviderConfig, apiKey: string): string {
  const target = providerModelLookupTarget(config);
  const apiKeyFingerprint = createHash('sha256').update(apiKey).digest('hex');
  return [
    target.name,
    target.baseUrl,
    target.protocol,
    target.model,
    target.apiKeyRef,
    target.profileId,
    apiKeyFingerprint,
  ].join('::');
}

function providerModelsRequestBody(
  context: CommandContext,
  config: ProviderConfig & { apiKey?: string },
  apiKey: string,
  responseLanguage = resolveProviderResponseLanguage(context),
): Record<string, unknown> {
  const { apiKey: _embeddedApiKey, ...provider } = config;
  return {
    provider,
    workspace_id: getRuntimeWorkspaceId(context),
    api_key_ref: config.apiKeyRef,
    apiKey,
    response_language: responseLanguage,
  };
}


function isHardBlockingProviderError(category?: string): boolean {
  return (
    category === 'invalid_key_or_permission' ||
    category === 'model_unsupported' ||
    category === 'model_not_found'
  );
}

export function resolveProviderResponseLanguage(
  context: CommandContext,
  requestedLanguage?: ComposerLanguage,
): ComposerLanguage | undefined {
  return resolveProviderHostLanguage(
    requestedLanguage,
    context.getHostState()?.bootstrap?.memory?.workspace?.responseLanguage,
  );
}

export function preferPersistedProviderConfig(
  persisted: ProviderConfig | undefined,
  requested: ProviderConfig,
): ProviderConfig {
  if (!persisted) {
    return requested;
  }

  const sameProvider =
    persisted.name.trim() === requested.name.trim() &&
    persisted.baseUrl.trim() === requested.baseUrl.trim() &&
    persisted.model.trim() === requested.model.trim() &&
    normalizeProviderProtocol(persisted.protocol) === normalizeProviderProtocol(requested.protocol);

  return sameProvider ? persisted : requested;
}

function storedLastTestResult(
  context: CommandContext,
  config: ProviderConfig | undefined,
) {
  return context.providerStore.getLastTestResult(config, {
    workspaceId: getRuntimeWorkspaceId(context),
  });
}

function protocolPatch(config: Pick<ProviderConfig, 'protocol'>): {
  protocol?: ProviderConfig['protocol'];
  protocolFamily?: string;
} {
  const protocol = normalizeProviderProtocol(config.protocol);
  return {
    protocol,
    protocolFamily: providerProtocolFamily(protocol),
  };
}

export function providerConnectionPatch(config: ProviderConfig) {
  return {
    name: config.name,
    model: config.model,
    capabilities: config.capabilities,
    ...protocolPatch(config),
  };
}

async function reconcileProviderSuccessState(
  context: CommandContext,
  config: ProviderConfig,
  apiKey: string,
  generation?: number,
): Promise<void> {
  if (!(await isCurrentProviderModelLookup(context, config, apiKey, generation))) {
    return;
  }

  const lastTestResult = context.providerStore.getLastTestResult(config, {
    workspaceId: getRuntimeWorkspaceId(context),
  });
  if (!lastTestResult || lastTestResult.ok || !isHardBlockingProviderError(lastTestResult.errorCategory)) {
    return;
  }

  await context.providerStore.clearLastTestResult(config, {
    workspaceId: getRuntimeWorkspaceId(context),
  });

  const currentView = context.getHostState().bootstrap.providerConfig;
  if (
    currentView.name !== config.name ||
    currentView.baseUrl !== config.baseUrl ||
    normalizeProviderProtocol(currentView.protocol) !== normalizeProviderProtocol(config.protocol)
  ) {
    return;
  }

  await context.patchWorkbenchData({
    providerConfig: {
      ...currentView,
      lastTestResult: undefined,
    },
  });
}

export async function saveProviderFromWebviewCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult<ProviderConfig>> {
  return runExclusiveProviderConfiguration(context, () => saveProviderFromWebviewExclusive(context, payload));
}

async function saveProviderFromWebviewExclusive(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult<ProviderConfig>> {
  const input = (payload ?? {}) as SaveProviderPayload;
  const existing = context.providerStore.getConfig();
  const language = resolveProviderResponseLanguage(context, input.responseLanguage);

  const name = input.name?.trim() || existing?.name?.trim() || 'custom-openai-compatible';
  const protocol = normalizeProviderProtocol(input.protocol ?? existing?.protocol);
  if (input.protocol && !protocol) {
    return {
      ok: false,
      message: providerMemoryHostCopy(language, 'protocolRequiredBeforeSave'),
    };
  }
  const resolvedProtocol = protocol ?? OPENAI_COMPATIBLE_PROTOCOL;
  const baseUrl = normalizeBaseUrl(
    input.baseUrl ?? existing?.baseUrl ?? 'http://localhost:1234/v1',
    resolvedProtocol,
  );
  const previousProtocol = normalizeProviderProtocol(existing?.protocol);
  const protocolChanged = resolvedProtocol !== previousProtocol;
  const sameConnection =
    Boolean(existing) &&
    previousProtocol === resolvedProtocol &&
    normalizeBaseUrl(existing?.baseUrl ?? '', previousProtocol) === baseUrl;
  // P0: no silent placeholder defaults. When a draft names a service root
  // without a model, auto-discover live models and adopt the first policy-
  // allowed entry; only fail cleanly when no live model can be discovered.
  const hasModelField = hasOwn(input, 'model');
  let model = hasModelField
    ? (input.model?.trim() ?? '')
    : sameConnection
      ? (existing?.model?.trim() ?? '')
      : '';

  if (baseUrl && !model) {
    const inlineKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
    const reusableSavedKey =
      !inlineKey &&
      existing &&
      (sameConnection || sameProviderVendorHost(existing, { baseUrl }))
        ? (await context.providerStore.getApiKey())?.trim() ?? ''
        : '';
    const discoveryApiKey = inlineKey || reusableSavedKey;
    const canDiscoverWithoutKey = providerBaseUrlIsLocalService(baseUrl);
    if (discoveryApiKey || canDiscoverWithoutKey) {
      const discoveryConfig: ProviderConfig = {
        name,
        baseUrl,
        model: '',
        protocol: resolvedProtocol,
        apiKeyRef: existing?.apiKeyRef ?? 'trainer.draft.discovery',
        credentialMode:
          input.credentialMode ??
          existing?.credentialMode ??
          defaultProviderCredentialMode(context.getHostState().workspace),
        ignoreSystemProxy:
          typeof input.ignoreSystemProxy === 'boolean'
            ? input.ignoreSystemProxy
            : Boolean(existing?.ignoreSystemProxy),
        capabilities: defaultCapabilitiesForProtocol(resolvedProtocol),
        allowedModels: input.allowedModels ?? (sameConnection ? existing?.allowedModels ?? [] : []),
        deniedModels: input.deniedModels ?? (sameConnection ? existing?.deniedModels ?? [] : []),
        requestDefaults: {},
      };
      const discovered = await fetchProviderModels(context, discoveryConfig, discoveryApiKey, {
        forceRefresh: true,
        transient: true,
        responseLanguage: input.responseLanguage,
      });
      const candidateModel =
        discovered?.resolvedModel?.trim() ||
        discovered?.availableModels.find((item) => item.trim().length > 0)?.trim() ||
        '';
      if (candidateModel) {
        model = candidateModel;
      }
    }
  }

  if (!baseUrl || !model) {
    const responseLanguage = resolveProviderResponseLanguage(context, input.responseLanguage);
    return {
      ok: false,
      message: !model
        ? providerHostCopy(responseLanguage, 'saveMissingModel')
        : providerMemoryHostCopy(responseLanguage, 'saveNeedsRootAndModel'),
    };
  }

  const baseCapabilities = protocolChanged
    ? defaultCapabilitiesForProtocol(resolvedProtocol)
    : {
        ...defaultCapabilitiesForProtocol(resolvedProtocol),
        ...(existing?.capabilities ?? {}),
      };
  const hasExplicitCapabilityEdits =
    Boolean(input.capabilities) &&
    (!protocolChanged ||
      !existing?.capabilities ||
      JSON.stringify(input.capabilities) !== JSON.stringify(existing.capabilities));
  const capabilities: CapabilityFlags = hasExplicitCapabilityEdits
    ? {
        ...baseCapabilities,
        ...(input.capabilities ?? {}),
      }
    : baseCapabilities;
  const credentialMode =
    input.credentialMode ??
    existing?.credentialMode ??
    defaultProviderCredentialMode(context.getHostState().workspace);
  const hasEmbeddingModel = hasOwn(input, 'embeddingModel');
  const hasCacheTtlSeconds = hasOwn(input, 'cacheTtlSeconds');
  const tokenState = resolveProviderModelTokenState(sameConnection ? existing : undefined, model, {
    modelTokenLimits: input.modelTokenLimits,
    hasModelTokenLimits: hasOwn(input, 'modelTokenLimits'),
    contextWindowTokens: input.contextWindowTokens,
    maxOutputTokens: input.maxOutputTokens,
    hasContextWindowTokens: hasOwn(input, 'contextWindowTokens'),
    hasMaxOutputTokens: hasOwn(input, 'maxOutputTokens'),
  });

  const requestDefaultsInput =
    input.requestDefaults ?? (sameConnection ? existing?.requestDefaults ?? {} : {});

  const config: ProviderConfig = {
    name,
    label: name,
    profileLabel: name,
    baseUrl,
    model,
    contextWindowTokens: tokenState.contextWindowTokens,
    maxOutputTokens: tokenState.maxOutputTokens,
    modelTokenLimits: tokenState.modelTokenLimits,
    protocol: resolvedProtocol,
    connectionType: normalizeProviderConnectionType(input.connectionType ?? existing?.connectionType),
    mode: input.mode ?? existing?.mode,
    apiKeyRef: resolveProviderApiKeyRef(existing, {
      baseUrl,
      protocol: resolvedProtocol,
      profileId: existing?.profileId,
    }),
    capabilities,
    credentialMode,
    ignoreSystemProxy:
      typeof input.ignoreSystemProxy === 'boolean'
        ? input.ignoreSystemProxy
        : Boolean(existing?.ignoreSystemProxy),
    catalogModels: mergeCatalogModels(
      input.catalogModels,
      sameConnection ? existing?.catalogModels : undefined,
      sameConnection ? existing?.model : undefined,
      model,
    ),
    allowedModels: input.allowedModels ?? (sameConnection ? existing?.allowedModels ?? [] : []),
    deniedModels: input.deniedModels ?? (sameConnection ? existing?.deniedModels ?? [] : []),
    embeddingModel: hasEmbeddingModel
      ? (typeof input.embeddingModel === 'string' && input.embeddingModel.trim()
          ? input.embeddingModel.trim()
          : undefined)
      : sameConnection
        ? existing?.embeddingModel
        : undefined,
    catalogSource: input.catalogSource ?? (sameConnection ? existing?.catalogSource : undefined) ?? 'provider_live',
    cacheTtlSeconds: hasCacheTtlSeconds
      ? (typeof input.cacheTtlSeconds === 'number' &&
        Number.isFinite(input.cacheTtlSeconds) &&
        input.cacheTtlSeconds > 0
          ? Math.round(input.cacheTtlSeconds)
          : undefined)
      : sameConnection
        ? existing?.cacheTtlSeconds
        : undefined,
    requestDefaults: normalizeProviderRequestDefaults(
      {
        name,
        baseUrl,
        model,
        protocol: resolvedProtocol,
        capabilities,
        modelCapabilities: sameConnection ? existing?.modelCapabilities?.[model] : undefined,
      },
      requestDefaultsInput,
    ),
    // Explicit draft intent wins (including explicit null to clear); wire
    // fields in the edited defaults come next; only then does the stored
    // intent carry over — and only on the same connection, so an unrelated
    // save can't silently erase the choice while a different provider never
    // inherits it.
    thinkingConfig:
      hasOwn(input, 'thinkingConfig') && input.thinkingConfig === null
        ? undefined
        : normalizeProviderThinkingConfig(input.thinkingConfig, resolvedProtocol) ??
          normalizeProviderThinkingConfig(requestDefaultsInput, resolvedProtocol) ??
          (sameConnection ? existing?.thinkingConfig : undefined),
  };

  const modelPolicy = evaluateProviderModelPolicy(config.model, config);
  if (!modelPolicy.allowed) {
    return providerModelPolicyFailure(
      modelPolicy,
      providerMemoryHostCopy(language, 'providerModelPolicyConnectionNotSaved'),
      language ?? 'en-US',
    );
  }

  const providerChangeGeneration = nextActiveProviderModelLookupGeneration(context);

  const shouldReplaceApiKey = input.replaceApiKey === true || !existing || existing.apiKeyRef !== config.apiKeyRef;
  if (
    existing &&
    existing.apiKeyRef !== config.apiKeyRef &&
    typeof context.providerStore.clearModelCache === 'function'
  ) {
    await context.providerStore.clearModelCache(existing);
  }
  await context.providerStore.saveConfig(config, shouldReplaceApiKey ? input.apiKey : undefined);
  const savedConfig = preferPersistedProviderConfig(context.providerStore.getConfig(), config);
  const apiKey = await context.providerStore.getApiKey();
  const hasApiKey = Boolean(apiKey?.trim());
  // P0 save-and-go: promote matching draft test truth & fetched model list locally
  // with zero extra network traffic; live discovery stays an explicit refresh action.
  const { cachedModels, draftListedModels } = await promoteMatchingDraftProviderState(
    context,
    savedConfig,
    apiKey ?? '',
    getRuntimeWorkspaceId(context),
  );
  const catalogModels = Array.isArray(savedConfig.availableModels)
    ? savedConfig.availableModels
    : [];
  const knownModels = mergeAvailableModels(
    catalogModels.length > 0 ? catalogModels : cachedModels?.availableModels ?? draftListedModels,
    cachedModels?.availableModels ?? draftListedModels,
  );
  await context.patchWorkbenchData({
    providerConfig: {
      ...applyDerivedHostState(
        context.getHostState().bootstrap,
        savedConfig,
        context.getHostState().sidecar,
        context.getHostState().workspace,
        context.getSessionId(),
        hasApiKey,
      ).providerConfig,
      availableModels: knownModels,
      resolvedModel: savedConfig.model,
      modelListStatus: knownModels.length > 0 ? 'ready' : 'idle',
      modelListDetail:
        knownModels.length > 0
          ? providerMemoryHostCopy(
            language,
            knownModels.length === 1 ? 'knownModelRestoredOne' : 'knownModelsRestoredMany',
            { count: knownModels.length },
          )
          : providerMemoryHostCopy(language, 'connectionSavedUseRefresh'),
      cacheFetchedAt: cachedModels?.fetchedAt,
      cacheExpiresAt: cachedModels?.expiresAt,
      cacheSource: knownModels.length > 0 ? 'cache' : undefined,
      modelErrorCategory: undefined,
      modelStatusCode: undefined,
      modelRetryable: undefined,
      lastTestResult: storedLastTestResult(context, savedConfig),
    },
  });
  await context.workbench.syncState();

  const responseLanguage = resolveProviderResponseLanguage(context, input.responseLanguage);
  const message = providerBaseUrlIsLocalService(baseUrl)
    ? providerHostCopy(responseLanguage, 'saveLocalNoKey')
    : hasApiKey
      ? providerHostCopy(responseLanguage, 'saveApplied')
      : providerHostCopy(responseLanguage, 'saveNoKey');

  // P0: saving never touches the network. The detached finalize only syncs the
  // locally-known catalog into host state (kept for test determinism).
  const finalize = finalizeSavedProviderConnection(context, {
    savedConfig,
    providerChangeGeneration,
    responseLanguage,
  }).catch((error) => {
    const detail = error instanceof Error ? error.stack ?? error.message : String(error);
    context.outputChannel?.appendLine(
      `[provider] background save finalization failed: ${detail}`,
    );
  });
  trackSaveVerificationForTests(finalize);

  return {
    ok: true,
    message,
    data: savedConfig,
  };
}

const inflightSaveVerifications = new Set<Promise<void>>();

function trackSaveVerificationForTests(promise: Promise<void>): void {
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

async function finalizeSavedProviderConnection(
  context: CommandContext,
  inputs: {
    savedConfig: ProviderConfig;
    providerChangeGeneration: number;
    responseLanguage?: ComposerLanguage;
  },
): Promise<void> {
  const { savedConfig, providerChangeGeneration, responseLanguage } = inputs;

  // P0 save-and-go: the save already persisted and applied itself above. This
  // The detached tail only acknowledges the local save. It never re-emits a
  // provider snapshot or contacts /provider/models or /provider/test. If a
  // newer save superseded this one, it owns the outcome.
  if (activeProviderModelLookupGeneration(context) !== providerChangeGeneration) {
    return;
  }
  if (!sameCurrentProviderConfig(context, savedConfig)) return;
  // saveProviderFromWebviewExclusive already emitted the saved snapshot.
  // A detached duplicate can overwrite a newer UI draft with the same data.
  if (typeof context.workbench.postMessage !== 'function') {
    return;
  }
  await context.workbench.postMessage(
    toOperationStatus(true, providerHostCopy(responseLanguage, 'saveApplied')),
  );
}


export async function openWorkspaceConfigCommand(
  context: CommandContext,
): Promise<CommandExecutionResult<{ path: string }>> {
  const workspaceRootUri =
    vscode.workspace.workspaceFolders?.[0]?.uri ??
    resolveWorkspaceRootUri(context);
  if (!workspaceRootUri) {
    return {
      ok: false,
      message: providerMemoryHostCopy(
        resolveProviderResponseLanguage(context),
        'openWorkspaceBeforeConfig',
      ),
    };
  }

  const providerStoreWithPath = context.providerStore as unknown as {
    getManagedWorkspaceConfigPath?: (rootPath?: string) => string | undefined;
  };
  let managedPath = providerStoreWithPath.getManagedWorkspaceConfigPath?.(workspaceRootUri.fsPath);
  if (!managedPath) {
    const resolvedRoot = path.resolve(workspaceRootUri.fsPath);
    const hash = createHash('sha256').update(resolvedRoot).digest('hex').slice(0, 16);
    managedPath = path.join(new TrainerFileStore().root, 'workspaces', `${hash}.trainer.json`);
  }
  const configUri = vscode.Uri.file(managedPath);

  try {
    await vscode.workspace.fs.createDirectory(vscode.Uri.file(path.dirname(managedPath)));
  } catch {
    // Directory may already exist.
  }

  try {
    await vscode.workspace.fs.stat(configUri);
  } catch {
    let seededFromLegacy: string | undefined;
    if (vscode.workspace.isTrusted !== false) {
      const legacyPath = path.join(workspaceRootUri.fsPath, '.vscode', 'trainer.json');
      try {
        if (fs.existsSync(legacyPath)) {
          const rawLegacy = fs.readFileSync(legacyPath, 'utf8');
          const parsedLegacy = JSON.parse(rawLegacy) as Record<string, unknown>;
          if (parsedLegacy && typeof parsedLegacy === 'object' && Object.keys(parsedLegacy).length > 0) {
            seededFromLegacy = `${JSON.stringify(parsedLegacy, null, 2)}\n`;
          }
        }
      } catch {
        // Ignore unreadable legacy workspace file and fall back to fresh defaults.
      }
    }
    const provider = context.providerStore.getConfig();
    const initialConfig = JSON.stringify(
      {
        provider: provider
          ? {
              name: provider.name,
              protocol: normalizeProviderProtocol(provider.protocol) ?? OPENAI_COMPATIBLE_PROTOCOL,
              baseUrl: provider.baseUrl,
              model: provider.model,
              capabilities: provider.capabilities,
              requestDefaults: normalizeProviderRequestDefaults(
                {
                  name: provider.name,
                  baseUrl: provider.baseUrl,
                  model: provider.model,
                  protocol: normalizeProviderProtocol(provider.protocol) ?? OPENAI_COMPATIBLE_PROTOCOL,
                  capabilities: provider.capabilities,
                  modelCapabilities: provider.modelCapabilities?.[provider.model],
                },
                provider.requestDefaults ?? {},
              ),
              thinkingConfig: provider.thinkingConfig,
            }
          : {
              name: 'custom-openai-compatible',
              protocol: OPENAI_COMPATIBLE_PROTOCOL,
              baseUrl: 'http://localhost:1234/v1',
              // P0: no placeholder model. The user fills the model in this
              // file (or in Settings) — Trainer never assumes one.
              model: '',
              capabilities: defaultCapabilities,
              requestDefaults: {},
            },
        behavior: {
          answerMode: 'auto',
          contextDetail: 'balanced',
          includeCurrentFile: true,
          includeSelection: true,
          includeDiagnostics: true,
          includeRelatedFiles: true,
          followCurrentFile: true,
          language: 'zh-CN',
        },
      },
      null,
      2,
    );
    await vscode.workspace.fs.writeFile(
      configUri,
      Buffer.from(seededFromLegacy ?? `${initialConfig}\n`, 'utf8'),
    );
  }

  const document = await vscode.workspace.openTextDocument(configUri);
  await vscode.window.showTextDocument(document, { preview: false });

  return {
    ok: true,
    message: providerMemoryHostCopy(
      resolveProviderResponseLanguage(context),
      'workspaceConfigOpened',
    ),
    data: { path: configUri.fsPath },
  };
}

export async function refreshProviderProfilesCommand(
  context: CommandContext,
): Promise<CommandExecutionResult<ProviderDashboardSnapshot>> {
  const providerStore = context.providerStore as typeof context.providerStore & {
    getProfileRegistrySnapshot?: () => {
      activeProfileId?: string;
      profiles?: unknown[];
      switchHistory?: unknown[];
    };
    getApiKey?: () => Promise<string | undefined>;
  };
  const currentConfig = context.providerStore.getConfig() as (ProviderConfig & Record<string, unknown>) | undefined;
  const localRegistry = providerStore.getProfileRegistrySnapshot?.();
  const profiles = localRegistry?.profiles ?? currentConfig?.providerProfiles ?? [];
  const switchHistory = localRegistry?.switchHistory ?? currentConfig?.profileHistory ?? [];
  const dashboard: ProviderDashboardSnapshot = {
    active_profile_id: localRegistry?.activeProfileId ?? currentConfig?.profileId,
    profiles,
    switch_history: switchHistory,
    profile_count: Array.isArray(profiles) ? profiles.length : 0,
  };
  const currentProfile = resolveCurrentProfileSnapshot(dashboard);
  const storedApiKey = providerStore.getApiKey ? await providerStore.getApiKey() : undefined;
  const currentView = context.getHostState().bootstrap.providerConfig;
  const providerConfigured = providerTransportIsConfigured({
    name: currentConfig?.name ?? asString(currentProfile?.name) ?? currentView.name,
    baseUrl: currentConfig?.baseUrl ?? asString(currentProfile?.baseUrl) ?? currentView.baseUrl,
    model: currentConfig?.model ?? asString(currentProfile?.model) ?? currentView.model,
  });
  const currentProtocol = normalizeProviderProtocol(
    currentConfig?.protocol ?? currentView.protocol ?? asString(currentProfile?.protocol),
  );
  const providerPatch = {
    ...currentView,
    configured: providerConfigured,
    name: currentConfig?.name ?? currentView.name,
    baseUrl: currentConfig?.baseUrl ?? currentView.baseUrl,
    model: currentConfig?.model ?? currentView.model,
    protocol: currentProtocol,
    protocolFamily: providerProtocolFamily(currentProtocol),
    apiKeyConfigured: providerConfigured && Boolean(storedApiKey?.trim() || currentView.apiKeyConfigured),
    capabilities: currentConfig?.capabilities ?? currentView.capabilities,
    requestDefaults: normalizeProviderRequestDefaults(
      {
        name: currentConfig?.name ?? currentView.name,
        baseUrl: currentConfig?.baseUrl ?? currentView.baseUrl,
        model: currentConfig?.model ?? currentView.model,
        protocol: currentProtocol,
        capabilities: currentConfig?.capabilities ?? currentView.capabilities,
        modelCapabilities:
          currentConfig?.modelCapabilities?.[currentConfig?.model ?? currentView.model] ??
          currentView.modelCapabilities?.[currentConfig?.model ?? currentView.model],
      },
      currentConfig?.requestDefaults ?? currentView.requestDefaults ?? {},
    ),
    thinkingConfig: currentConfig?.thinkingConfig ?? currentView.thinkingConfig,
    availableModels:
      Array.isArray(currentConfig?.availableModels)
        ? (currentConfig.availableModels as string[])
        : currentView.availableModels,
    resolvedModel: currentConfig?.model ?? currentView.resolvedModel,
    modelListStatus: providerConfigured ? currentView.modelListStatus ?? 'idle' : 'idle',
    profileId:
      asString(currentConfig?.profileId) ??
      asString(dashboard.active_profile_id) ??
      asString(currentProfile?.id),
    profileLabel:
      asString(currentConfig?.profileLabel) ??
      asString(currentProfile?.label),
    profileMode:
      asString(currentConfig?.profileMode) ??
      asString(currentProfile?.mode),
    profileCount:
      asNumber(currentConfig?.profileCount) ??
      asNumber(dashboard.profile_count) ??
      (Array.isArray(dashboard.profiles) ? dashboard.profiles.length : 0),
    providerProfiles:
      currentConfig?.providerProfiles ??
      normalizeProviderProfilesList(dashboard.profiles),
    profileHistory:
      currentConfig?.profileHistory ??
      normalizeProfileHistory(dashboard.switch_history),
    providerDashboard: {
      currentProfile,
      templateCount:
        asNumber(dashboard.template_count) ??
        (Array.isArray(dashboard.templates) ? dashboard.templates.length : 0),
      taskBindingCount:
        asNumber(dashboard.task_binding_count) ??
        (Array.isArray(dashboard.task_binding_resolutions)
          ? dashboard.task_binding_resolutions.length
          : 0),
      protocolCatalog: normalizeProtocolCatalog(dashboard.protocol_catalog),
      diagnostics: dashboard.diagnostics ?? undefined,
    },
  };

  await context.patchWorkbenchData({
    providerConfig: providerPatch as unknown as ReturnType<typeof applyDerivedHostState>['providerConfig'],
  });
  await context.workbench.syncState();

  return {
    ok: true,
    message: providerMemoryHostCopy(
      resolveProviderResponseLanguage(context),
      'providerProfilesRefreshed',
    ),
    data: dashboard,
  };
}

function normalizeBaseUrl(
  baseUrl: string,
  protocol: ProviderConfig['protocol'] = 'openai_chat_completions_compatible',
): string {
  // Shared canonicalizer: draft tests and saved connections must agree on the
  // base URL (paste-full endpoints collapse to the service root).
  return normalizeProviderBaseUrl(baseUrl, protocol);
}

function resolveWorkspaceRootUri(context: CommandContext): vscode.Uri | undefined {
  const workspaceRoot =
    context.getHostState().workspace.activeWorkspaceRoot ??
    context.getHostState().workspace.workspaceFolder;
  if (!workspaceRoot) {
    return undefined;
  }
  if (typeof vscode.Uri?.file === "function") {
    return vscode.Uri.file(workspaceRoot);
  }
  return { fsPath: workspaceRoot } as vscode.Uri;
}

function resolveCurrentProfileSnapshot(
  dashboard: ProviderDashboardSnapshot,
): Record<string, unknown> | undefined {
  const currentProfile = asRecord(dashboard.current_profile);
  if (currentProfile) {
    return normalizeProviderProfileEntry(currentProfile);
  }

  const activeProfileId = asString(dashboard.active_profile_id);
  const profiles = Array.isArray(dashboard.profiles) ? dashboard.profiles : [];
  const matchedProfile = profiles.find((profile) => {
    const record = asRecord(profile);
    return record && asString(record.id) === activeProfileId;
  });
  return normalizeProviderProfileEntry(asRecord(matchedProfile));
}

function normalizeProviderProfilesList(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map((entry) => normalizeProviderProfileEntry(asRecord(entry)))
    .filter((entry): entry is Record<string, unknown> => Boolean(entry));
}

function normalizeProviderProfileEntry(
  profile: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!profile) {
    return undefined;
  }

  return {
    ...profile,
    id: asString(profile.id),
    label: asString(profile.label),
    protocol: asString(profile.protocol),
    mode: asString(profile.mode),
    credentialMode: asString(profile.credentialMode),
    baseUrl: asString(profile.baseUrl),
    apiKeyRef: asString(profile.apiKeyRef),
    model: asString(profile.model),
    requestDefaults: normalizeProviderRequestDefaults(
      {
        name: asString(profile.label) ?? asString(profile.name),
        baseUrl: asString(profile.baseUrl),
        model: asString(profile.model),
        protocol: normalizeProviderProtocol(asString(profile.protocol)),
        capabilities: asRecord(profile.capabilities) as { thinking?: boolean } | undefined,
        modelCapabilities: asRecord(asRecord(profile.modelCapabilities)?.[asString(profile.model) ?? '']) as
          | { thinking?: boolean }
          | undefined,
      },
      profile.requestDefaults ?? profile.request_defaults,
    ),
  };
}

function normalizeProfileHistory(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) {
    return [];
  }
  const normalized: Array<Record<string, unknown>> = [];
  for (const entry of value) {
    const record = asRecord(entry);
    if (!record) {
      continue;
    }
    normalized.push({
      ...record,
      entryId: asString(record.entryId),
      fromProfileId: asString(record.fromProfileId),
      toProfileId: asString(record.toProfileId),
      reason: asString(record.reason),
      timestamp: asString(record.timestamp),
    });
  }
  return normalized;
}

function normalizeProtocolCatalog(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) {
    return [];
  }
  const normalized: Array<Record<string, unknown>> = [];
  for (const entry of value) {
    const record = asRecord(entry);
    if (!record) {
      continue;
    }
    normalized.push({
      ...record,
      protocol: asString(record.protocol),
      protocolFamily: asString(record.protocol_family),
      clientKind: asString(record.client_kind),
      completionLabel: asString(record.completion_label),
      endpointHint: asString(record.endpoint_hint),
      testMode: asString(record.test_mode),
    });
  }
  return normalized;
}

const asStringArray = (value: unknown): string[] => asOptionalStringArray(value) ?? [];

function draftCapabilities(
  protocol: ProviderConfig['protocol'] | undefined,
  value: unknown,
): CapabilityFlags {
  const defaults = defaultCapabilitiesForProtocol(protocol);
  const supplied = asRecord(value);
  for (const capability of Object.keys(defaults) as Array<keyof CapabilityFlags>) {
    if (typeof supplied?.[capability] === 'boolean') {
      defaults[capability] = supplied[capability] as boolean;
    }
  }
  if (typeof supplied?.toolsOverride === 'boolean') {
    defaults.toolsOverride = supplied.toolsOverride;
  }
  if (typeof supplied?.visionOverride === 'boolean') {
    defaults.visionOverride = supplied.visionOverride;
  }
  return defaults;
}

async function resolveDraftProviderModelLookup(
  context: CommandContext,
  payload: unknown,
): Promise<DraftProviderModelLookup> {
  const input = asRecord(payload);
  const language = resolveProviderResponseLanguage(context);
  const protocolRaw = asString(input?.protocol);
  const protocol = normalizeProviderProtocol(protocolRaw);
  if (protocolRaw && !protocol) {
    return {
      message: providerMemoryHostCopy(language, 'protocolRequiredBeforeFindModels'),
    };
  }
  const baseUrl = normalizeBaseUrl(asString(input?.baseUrl) ?? '', protocol);
  if (!baseUrl) {
    return { message: providerMemoryHostCopy(language, 'addServiceRootBeforeFindModels') };
  }

  const name = asString(input?.name) ?? 'custom-openai-compatible';
  const model = asString(input?.model) ?? '';
  const credentialMode =
    input?.credentialMode === 'workspace_secret' || input?.credentialMode === 'ui_proxy'
      ? input.credentialMode
      : defaultProviderCredentialMode(context.getHostState().workspace);
  const config: ProviderConfig = {
    name,
    baseUrl,
    model,
    protocol,
    apiKeyRef: 'trainer.provider.draft',
    credentialMode,
    ignoreSystemProxy: Boolean(input?.ignoreSystemProxy),
    allowedModels: asStringArray(input?.allowedModels),
    deniedModels: asStringArray(input?.deniedModels),
    capabilities: draftCapabilities(protocol, input?.capabilities),
    requestDefaults: normalizeProviderRequestDefaults(
      {
        name,
        baseUrl,
        model,
        protocol,
        capabilities: draftCapabilities(protocol, input?.capabilities),
      },
      asRecord(input?.requestDefaults) ?? {},
    ),
    thinkingConfig: normalizeProviderThinkingConfig(
      input?.thinkingConfig ?? input?.requestDefaults,
      protocol,
    ),
  };

  const suppliedApiKey = asString(input?.apiKey);
  if (suppliedApiKey) {
    return { config, apiKey: suppliedApiKey };
  }

  // An omitted key can safely reuse the active secret for the same service root
  // or same vendor host (matching save-time key preservation on protocol switch).
  if (!hasOwn(input, 'apiKey')) {
    const saved = context.providerStore.getConfig();
    if (
      saved &&
      ((normalizeProviderProtocol(saved.protocol) === protocol &&
        normalizeBaseUrl(saved.baseUrl, saved.protocol) === baseUrl) ||
        sameProviderVendorHost(saved, { baseUrl }))
    ) {
      const storedApiKey = await context.providerStore.getApiKey();
      if (storedApiKey?.trim()) {
        return { config, apiKey: storedApiKey.trim() };
      }
    }
  }

  if (providerBaseUrlIsLocalService(baseUrl)) {
    return { config, apiKey: '' };
  }

  return { config, message: providerMemoryHostCopy(language, 'addApiKeyBeforeFindModels') };
}

function draftModelListing(
  config: ProviderConfig,
  result: ProviderModelLookupResult,
): Record<string, unknown> {
  return {
    source: 'draft',
    name: config.name,
    baseUrl: config.baseUrl,
    protocol: normalizeProviderProtocol(config.protocol),
    protocolFamily: providerProtocolFamily(normalizeProviderProtocol(config.protocol)),
    model: config.model,
    availableModels: result.availableModels,
    resolvedModel: result.resolvedModel,
    modelTokenLimits: result.modelTokenLimits,
    fetchedAt: result.fetchedAt,
    errorCategory: result.errorCategory,
    retryable: result.retryable,
    statusCode: result.statusCode,
  };
}

export async function fetchProviderModels(
  context: CommandContext,
  config: ProviderConfig,
  apiKey: string,
  options?: {
    preferCache?: boolean;
    backgroundRefresh?: boolean;
    forceRefresh?: boolean;
    /** Serve the model cache regardless of freshness; never contact /models. */
    cacheOnly?: boolean;
    transient?: boolean;
    responseLanguage?: ComposerLanguage;
    generation?: number;
  },
): Promise<
  | ProviderModelLookupResult
  | undefined
> {
  const language = resolveProviderResponseLanguage(context, options?.responseLanguage);
  if (config.model.trim()) {
    const modelPolicy = evaluateProviderModelPolicy(config.model, config);
    if (!modelPolicy.allowed) {
      return {
        ok: false,
        detail: `${providerModelPolicyMessage(modelPolicy, language)} ${providerMemoryHostCopy(language, 'providerModelPolicyProviderNotContacted')}`,
        availableModels: filterProviderModelOptions(config.availableModels ?? [], config, {
          retainModels: [config.model],
        }),
        source: options?.transient ? 'live' : 'cache',
        errorCategory: `model_${modelPolicy.reason}`,
        retryable: false,
      };
    }
  }

  if (!options?.transient) {
    const cache = context.providerStore.getModelCache(config);
    const cacheFresh =
      context.providerStore.isModelCacheFresh(cache) &&
      context.providerStore.isModelCacheCompatible(config, cache, apiKey);
    if (options?.preferCache && (cacheFresh || options?.cacheOnly) && !options?.forceRefresh) {
      const cachedEntry = cache;
      if (!cachedEntry) {
        return undefined;
      }
      if (options.cacheOnly && !cacheFresh) {
        // Stale cache without a refresh trigger: hand back what we have so
        // Settings renders immediately; the picker decides when to go live.
        const staleResult: ProviderModelLookupResult = {
          ok: cachedEntry.availableModels.length > 0,
          detail: sanitizeErrorSurfaceText(
            cachedEntry.lastError ||
              providerMemoryHostCopy(language, 'cachedModelListExpired', {
                time: cachedEntry.fetchedAt,
              }),
          ),
          availableModels: cachedEntry.availableModels,
          resolvedModel: cachedEntry.resolvedModel,
          modelTokenLimits: cachedEntry.modelTokenLimits,
          source: 'cache',
          fetchedAt: cachedEntry.fetchedAt,
          expiresAt: cachedEntry.expiresAt,
          errorCategory: cachedEntry.lastErrorCategory,
          retryable: cachedEntry.retryable,
          statusCode: cachedEntry.lastStatusCode,
        };
        return applyProviderModelPolicyToLookup(config, staleResult, language);
      }
      const cachedResult: ProviderModelLookupResult = {
        ok: cachedEntry.availableModels.length > 0,
        detail: sanitizeErrorSurfaceText(
          cachedEntry.lastError ||
            providerMemoryHostCopy(language, 'cachedModelList', { time: cachedEntry.fetchedAt }),
        ),
        availableModels: cachedEntry.availableModels,
        resolvedModel: cachedEntry.resolvedModel,
        modelTokenLimits: cachedEntry.modelTokenLimits,
        source: 'cache',
        fetchedAt: cachedEntry.fetchedAt,
        expiresAt: cachedEntry.expiresAt,
        errorCategory: cachedEntry.lastErrorCategory,
        retryable: cachedEntry.retryable,
        statusCode: cachedEntry.lastStatusCode,
      };

      if (options.backgroundRefresh) {
        void refreshProviderModelsInBackground(
          context,
          config,
          apiKey,
          options.generation ?? activeProviderModelLookupGeneration(context),
        );
      }
      return applyProviderModelPolicyToLookup(config, cachedResult, language);
    }
  }

  if (!(await context.trustGuard.ensureTrusted('fetch provider models'))) {
    return {
      ok: false,
      detail: providerMemoryHostCopy(language, 'trustRequiredFetchModels'),
      availableModels: [],
      source: options?.transient ? 'live' : 'cache',
      errorCategory: 'workspace_trust',
      retryable: false,
    };
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return {
      ok: false,
      detail: sidecarStatusMessage(status, language ?? 'en-US') ?? providerMemoryHostCopy(language, 'sidecarUnavailableFetchModels'),
      availableModels: [],
      source: options?.transient ? 'live' : 'cache',
      errorCategory: 'sidecar_unavailable',
      retryable: true,
    };
  }
  const port = status.port;

  const requestKey = options?.transient
    ? undefined
    : providerModelLookupRequestKey(config, apiKey);
  if (requestKey) {
    const existingLookup = inflightModelLookups.get(requestKey);
    if (existingLookup) {
      return existingLookup;
    }
  }

  const lookupPromise = (async (): Promise<ProviderModelLookupResult> => {
    const fetchedAt = new Date().toISOString();
    // Phase-A metric: a catalog request is metadata traffic — visibility
    // and restore paths must keep this counter at zero.
    let catalogRequestStartedAt = 0;
    try {
      catalogRequestStartedAt = Date.now();
      const response = await context.sidecarClient.postJson<ProviderModelsResponse>(
        port,
        '/provider/models',
        providerModelsRequestBody(context, config, apiKey, options?.responseLanguage),
        { timeoutMs: SIDECAR_DEFAULTS.providerRequestTimeoutMs },
      );
      recordModelCatalogRequest(Date.now() - catalogRequestStartedAt);

      const availableModels = Array.isArray(response.available_models) ? response.available_models : [];
      const resolvedModel =
        typeof response.resolved_model === 'string' && response.resolved_model.trim()
          ? response.resolved_model.trim()
          : undefined;
      const modelTokenLimits = normalizeProviderModelTokenLimits(
        response.model_token_limits ?? response.modelTokenLimits,
      );
      // Fail-closed: never persist/UI key-shaped model-list detail.
      const safeDetail = response.detail?.trim()
        ? sanitizeErrorSurfaceText(response.detail)
        : undefined;
      const lookup = applyProviderModelPolicyToLookup(config, {
        ok: Boolean(response.ok),
        detail: safeDetail,
        availableModels,
        resolvedModel,
        modelTokenLimits,
        source: 'live',
        fetchedAt,
        errorCategory: response.error_category,
        retryable: response.retryable,
        statusCode: response.status_code,
      }, language);
      if (options?.transient) {
        return lookup;
      }

      const effectiveCacheConfig = applyProviderModelCatalog(config, {
        resolvedModel: lookup.resolvedModel ?? config.model,
        modelTokenLimits: lookup.modelTokenLimits,
      });
      const savedCache = await context.providerStore.saveModelCache(effectiveCacheConfig, {
        availableModels: lookup.availableModels,
        resolvedModel: lookup.resolvedModel,
        modelTokenLimits: lookup.modelTokenLimits,
        lastError: response.ok ? undefined : safeDetail ?? lookup.detail,
        lastErrorCategory: response.error_category,
        lastStatusCode: response.status_code,
        retryable: response.retryable,
        fetchedAt,
        source: 'live',
        apiKey,
      });
      if (response.ok) {
        await reconcileProviderSuccessState(context, config, apiKey, options?.generation);
      }

      // A failed refresh must not blank the picker: the store preserves the
      // previous catalog when the fresh list is empty, and the UI consumes
      // this return value directly.
      const visibleModels =
        lookup.availableModels.length > 0 ? lookup.availableModels : savedCache.availableModels;
      return {
        ...lookup,
        availableModels: visibleModels,
        fetchedAt: savedCache.fetchedAt,
        expiresAt: savedCache.expiresAt,
      };
    } catch {
      recordModelCatalogRequest(Date.now() - catalogRequestStartedAt);
      if (options?.transient) {
        return {
          ok: false,
          detail: providerMemoryHostCopy(language, 'modelListUnavailable'),
          availableModels: [],
          source: 'live',
          fetchedAt,
          errorCategory: 'sidecar_request_failed',
          retryable: true,
        };
      }
      const savedCache = await context.providerStore.saveModelCache(config, {
        availableModels: [],
        // Persisted cache state stays in the source language so a later reader
        // in another UI language still gets a readable sentence.
        lastError: 'Trainer could not get the model list right now. The saved model can still be tested.',
        lastErrorCategory: 'sidecar_request_failed',
        retryable: true,
        fetchedAt,
        source: 'live',
        apiKey,
      });
      return {
        ok: false,
        detail: providerMemoryHostCopy(language, 'modelListUnavailableSavedModel'),
        // Transport failure keeps the last known catalog selectable instead of
        // wiping the picker; savedCache carries the preserved models.
        availableModels: savedCache.availableModels,
        source: 'live',
        fetchedAt: savedCache.fetchedAt,
        expiresAt: savedCache.expiresAt,
        errorCategory: 'sidecar_request_failed',
        retryable: true,
      };
    }
  })();

  if (requestKey) {
    inflightModelLookups.set(requestKey, lookupPromise);
  }
  try {
    return await lookupPromise;
  } finally {
    if (requestKey) {
      inflightModelLookups.delete(requestKey);
    }
  }
}

async function refreshProviderModelsInBackground(
  context: CommandContext,
  config: ProviderConfig,
  apiKey: string,
  generation: number,
): Promise<void> {
  const result = await fetchProviderModels(context, config, apiKey, {
    preferCache: false,
    backgroundRefresh: false,
    forceRefresh: true,
    generation,
  });
  if (!result) {
    return;
  }

  if (!(await isCurrentProviderModelLookup(context, config, apiKey, generation))) {
    return;
  }

  let finalConfig = config;
  const nextConfig = applyModelLookupToProviderConfig(config, result);
  if (providerCatalogConfigDiffers(config, nextConfig)) {
    await context.providerStore.saveConfig(nextConfig, undefined);
    finalConfig = context.providerStore.getConfig() ?? nextConfig;
    if (finalConfig.model !== config.model) {
      await context.providerStore.saveModelCache(finalConfig, {
        availableModels: result.availableModels,
        resolvedModel: result.resolvedModel,
        modelTokenLimits: result.modelTokenLimits,
        lastError: result.ok ? undefined : result.detail,
        lastErrorCategory: result.errorCategory,
        lastStatusCode: result.statusCode,
        retryable: result.retryable,
        fetchedAt: result.fetchedAt,
        source: 'live',
        apiKey,
      });
    }
  } else {
    finalConfig = nextConfig;
  }

  const finalViewState = applyDerivedHostState(
    context.getHostState().bootstrap,
    finalConfig,
    context.getHostState().sidecar,
    context.getHostState().workspace,
    context.getSessionId(),
    true,
  ).providerConfig;

  await context.patchWorkbenchData({
    providerConfig: {
      ...finalViewState,
      availableModels: result.availableModels,
      resolvedModel: result.resolvedModel,
      modelListStatus: result.ok ? 'ready' : 'error',
      modelListDetail: result.detail,
      cacheFetchedAt: result.fetchedAt,
      cacheExpiresAt: result.expiresAt,
      cacheSource: result.source,
      modelErrorCategory: result.errorCategory,
      modelStatusCode: result.statusCode,
      modelRetryable: result.retryable,
      lastTestResult: storedLastTestResult(context, finalConfig),
    },
  });
  await context.workbench.syncState();
}

async function refreshDraftProviderModelsCommand(
  context: CommandContext,
  draftPayload: unknown,
): Promise<CommandExecutionResult<ProviderConfig>> {
  const language = resolveProviderResponseLanguage(context);
  const draft = await resolveDraftProviderModelLookup(context, draftPayload);
  const draftIsKeylessLocal = Boolean(draft.config && providerBaseUrlIsLocalService(draft.config.baseUrl));
  if (!draft.config || (draft.apiKey === undefined) || (!draft.apiKey && !draftIsKeylessLocal)) {
    return {
      ok: false,
      message: draft.message ?? providerMemoryHostCopy(language, 'addServiceRootAndApiKeyBeforeFindModels'),
    };
  }

  const config = draft.config;
  const draftGeneration = nextDraftModelLookupGeneration(context);
  const activeModelLookupGeneration = activeProviderModelLookupGeneration(context);
  const activeConfigAtStart = context.providerStore.getConfig();
  const currentView = context.getHostState().bootstrap.providerConfig;
  await context.patchWorkbenchData({
    providerConfig: {
      ...currentView,
      modelListStatus: 'loading',
      modelListDetail: providerMemoryHostCopy(language, 'draftModelListChecking'),
      modelListing: {
        source: 'draft',
        name: config.name,
        baseUrl: config.baseUrl,
        protocol: normalizeProviderProtocol(config.protocol),
        protocolFamily: providerProtocolFamily(normalizeProviderProtocol(config.protocol)),
        model: config.model,
        status: 'loading',
      },
    },
  });
  await context.workbench.syncState();

  const result = await fetchProviderModels(context, config, draft.apiKey, {
    forceRefresh: true,
    transient: true,
  });
  if (!result) {
    return {
      ok: false,
      message: providerMemoryHostCopy(language, 'draftModelsNotFound'),
    };
  }

  if (
    !isLatestDraftModelLookup(context, draftGeneration) ||
    activeModelLookupGeneration !== activeProviderModelLookupGeneration(context) ||
    !sameCurrentProviderConfig(context, activeConfigAtStart)
  ) {
    return staleModelLookupResult(context, config);
  }

  await context.patchWorkbenchData({
    providerConfig: {
      ...context.getHostState().bootstrap.providerConfig,
      modelListStatus: result.ok ? 'ready' : 'error',
      modelListDetail: result.detail,
      cacheFetchedAt: result.fetchedAt,
      cacheExpiresAt: undefined,
      cacheSource: result.source,
      modelErrorCategory: result.errorCategory,
      modelStatusCode: result.statusCode,
      modelRetryable: result.retryable,
      modelListing: draftModelListing(config, result),
    },
  });
  await context.workbench.syncState();

  return {
    ok: result.ok,
    message:
      result.detail ??
      (result.ok
        ? providerMemoryHostCopy(language, 'draftModelListRefreshed')
        : providerMemoryHostCopy(language, 'draftModelsNotFound')),
    data: config,
  };
}

export async function refreshProviderModelsCommand(
  context: CommandContext,
  payload?: RefreshProviderModelsPayload,
): Promise<CommandExecutionResult<ProviderConfig>> {
  if (hasOwn(payload, 'draft')) {
    return refreshDraftProviderModelsCommand(context, payload?.draft);
  }

  const language = resolveProviderResponseLanguage(context);
  const modelLookupGeneration = nextActiveProviderModelLookupGeneration(context);
  const config = context.providerStore.getConfig();
  if (!config) {
    return {
      ok: false,
      message: providerMemoryHostCopy(language, 'saveProviderBeforeRefreshModels'),
    };
  }

  const apiKey = (await context.providerStore.getApiKey())?.trim() ?? '';
  if (!apiKey && !providerBaseUrlIsLocalService(config.baseUrl)) {
    return {
      ok: false,
      message: providerMemoryHostCopy(language, 'addApiKeyBeforeRefreshLiveModels'),
    };
  }

  await context.patchWorkbenchData({
    providerConfig: {
      ...context.getHostState().bootstrap.providerConfig,
      modelListStatus: 'loading',
      modelListDetail: providerMemoryHostCopy(language, 'modelListRefreshing'),
      lastTestResult: storedLastTestResult(context, config),
    },
  });
  await context.workbench.syncState();

  const result = await fetchProviderModels(context, config, apiKey, {
    preferCache: false,
    backgroundRefresh: false,
    forceRefresh: true,
    generation: modelLookupGeneration,
  });

  if (!result) {
    return {
      ok: false,
      message: providerMemoryHostCopy(language, 'modelListRefreshFailed'),
    };
  }

  if (!(await isCurrentProviderModelLookup(context, config, apiKey, modelLookupGeneration))) {
    return staleModelLookupResult(context, config);
  }

  const nextConfig = applyModelLookupToProviderConfig(config, result);
  let effectiveConfig = config;
  if (providerCatalogConfigDiffers(config, nextConfig)) {
    await context.providerStore.saveConfig(nextConfig, undefined);
    effectiveConfig = context.providerStore.getConfig() ?? nextConfig;
    if (effectiveConfig.model !== config.model) {
      await context.providerStore.saveModelCache(
        effectiveConfig,
        {
          availableModels: result.availableModels,
          resolvedModel: result.resolvedModel,
          modelTokenLimits: result.modelTokenLimits,
          lastError: result.ok ? undefined : result.detail,
          lastErrorCategory: result.errorCategory,
          lastStatusCode: result.statusCode,
          retryable: result.retryable,
          fetchedAt: result.fetchedAt,
          source: 'live',
          apiKey,
        },
      );
    }
  } else {
    effectiveConfig = nextConfig;
  }

  const finalViewState = applyDerivedHostState(
    context.getHostState().bootstrap,
    effectiveConfig,
    context.getHostState().sidecar,
    context.getHostState().workspace,
    context.getSessionId(),
    true,
  ).providerConfig;

  await context.patchWorkbenchData({
    providerConfig: {
      ...finalViewState,
      availableModels: result.availableModels,
      resolvedModel: result.resolvedModel,
      modelListStatus: result.ok ? 'ready' : 'error',
      modelListDetail: result.detail,
      cacheFetchedAt: result.fetchedAt,
      cacheExpiresAt: result.expiresAt,
      cacheSource: result.source,
      modelErrorCategory: result.errorCategory,
      modelStatusCode: result.statusCode,
      modelRetryable: result.retryable,
      lastTestResult: storedLastTestResult(context, effectiveConfig),
    },
  });
  await context.workbench.syncState();

  return {
    ok: result.ok,
    message:
      result.detail ??
      (result.ok
        ? providerMemoryHostCopy(language, 'liveModelListRefreshed')
        : providerMemoryHostCopy(language, 'providerModelListRefreshFailed')),
    data: effectiveConfig,
  };
}

export async function switchProviderModelCommand(
  context: CommandContext,
  payload?: SwitchProviderModelPayload,
): Promise<CommandExecutionResult<ProviderConfig>> {
  const language = resolveProviderResponseLanguage(context);
  const model = payload?.model?.trim();
  if (!model) {
    return {
      ok: false,
      message: providerMemoryHostCopy(language, 'modelIdRequired'),
    };
  }

  // P0 race guard: every switch takes a module-level generation number and
  // runs its read-modify-write exclusively per context. A→B→C issued quickly
  // therefore always lands on C: B and A can neither interleave their saves
  // nor write stale host state after C.
  const switchGeneration = nextProviderModelSwitchGeneration(context);
  return runExclusiveProviderConfiguration(context, async () => {
    const config = context.providerStore.getConfig();
    if (!config) {
      return {
        ok: false,
        message: providerMemoryHostCopy(language, 'saveProviderBeforeSwitchModels'),
      };
    }

    // Selection identity is {profileId, modelId}. Validate the *target*
    // profile first: a failed model check must never leave the connection
    // already switched (the old order persisted the profile switch before
    // validating the model, then claimed nothing had changed).
    const requestedProfileId = payload?.profileId?.trim();
    const validationConfig = requestedProfileId
      ? context.providerStore.getProfileConfigForValidation(requestedProfileId)
      : (context.providerStore.getConfig() ?? config);
    if (requestedProfileId && !validationConfig) {
      return {
        ok: false,
        message: providerHostCopy(
          resolveProviderResponseLanguage(context),
          'switchModelNotAllowed',
          { model },
        ),
      };
    }
    const effectiveCurrent = validationConfig ?? config;
    const modelPolicy = evaluateProviderModelPolicy(model, effectiveCurrent);
    if (!modelPolicy.allowed) {
      return providerModelPolicyFailure(
        modelPolicy,
        providerMemoryHostCopy(language, 'providerModelPolicyKeptCurrentModel'),
        language ?? 'en-US',
      );
    }

    if (activeProviderModelLookupGeneration(context) > 0) {
      // Any in-flight discovery/save from an older generation no longer owns
      // the connection: bump the lookup generation so its late results drop.
      nextActiveProviderModelLookupGeneration(context);
    }

    const hostProviderView = context.getHostState().bootstrap.providerConfig;
    // The view still describes the active connection while validating a
    // different profile. Its catalog must never authorize models on that target.
    const viewMatchesTarget =
      (effectiveCurrent.profileId?.trim() || activeProfileIdOf(context) || '') ===
        (hostProviderView.profileId?.trim() || activeProfileIdOf(context) || '') &&
      normalizeBaseUrl(effectiveCurrent.baseUrl, effectiveCurrent.protocol) ===
        normalizeBaseUrl(hostProviderView.baseUrl ?? '', hostProviderView.protocol) &&
      normalizeProviderProtocol(effectiveCurrent.protocol) === normalizeProviderProtocol(hostProviderView.protocol);
    const currentView = viewMatchesTarget ? hostProviderView : effectiveCurrent;
    const availableModels = Array.from(
      new Set(
        [
          ...(Array.isArray(effectiveCurrent.availableModels) ? effectiveCurrent.availableModels : []),
          ...(Array.isArray(currentView.availableModels) ? currentView.availableModels : []),
        ]
          .map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
          .filter(Boolean),
      ),
    );
    const configuredModelCatalog = Array.from(
      new Set(
        [
          ...(Array.isArray(effectiveCurrent.catalogModels) ? effectiveCurrent.catalogModels : []),
          ...(Array.isArray(currentView.catalogModels) ? currentView.catalogModels : []),
          ...Object.keys(effectiveCurrent.modelTokenLimits ?? {}),
          ...Object.keys(currentView.modelTokenLimits ?? {}),
        ]
          .map((entry) => entry.trim())
          .filter(Boolean),
      ),
    );
    const selectableModels = Array.from(new Set([...availableModels, ...configuredModelCatalog]));
    if (
      selectableModels.length > 0 &&
      !selectableModels.some((entry) => entry.toLowerCase() === model.toLowerCase())
    ) {
      return {
        ok: false,
        message: providerHostCopy(
          resolveProviderResponseLanguage(context),
          'switchModelNotAllowed',
          { model },
        ),
      };
    }

    const currentModel = effectiveCurrent.model?.trim() || currentView.model?.trim();
    const activeProfileMatches =
      !requestedProfileId ||
      activeProfileIdOf(context) === requestedProfileId;
    if (activeProfileMatches && currentModel?.toLowerCase() === model.toLowerCase()) {
      return {
        ok: true,
        message: providerHostCopy(resolveProviderResponseLanguage(context), 'switchAlreadyActive', { model }),
        data: effectiveCurrent,
      };
    }

    // All validations passed: only now may the connection move. The profile
    // switch and the model write below are one logical commit.
    if (requestedProfileId) {
      const activeProfileId = activeProfileIdOf(context);
      if (activeProfileId !== requestedProfileId) {
        const switched = await context.providerStore.switchActiveProfile?.(requestedProfileId, 'model_switch');
        if (switched === false) {
          return {
            ok: false,
            message: providerHostCopy(
              resolveProviderResponseLanguage(context),
              'switchModelNotAllowed',
              { model },
            ),
          };
        }
      }
    }
    const committedBaseConfig = context.providerStore.getConfig() ?? effectiveCurrent;

    const tokenState = resolveProviderModelTokenState(committedBaseConfig, model, {
      hasContextWindowTokens: false,
      hasMaxOutputTokens: false,
      hasModelTokenLimits: false,
    });
    const nextConfig: ProviderConfig = {
      ...committedBaseConfig,
      model,
      contextWindowTokens: tokenState.contextWindowTokens,
      maxOutputTokens: tokenState.maxOutputTokens,
      modelTokenLimits: tokenState.modelTokenLimits,
      catalogModels: mergeCatalogModels(
        committedBaseConfig.catalogModels,
        currentView.catalogModels,
        committedBaseConfig.model,
        currentView.model,
        model,
      ),
      availableModels: availableModels.length > 0 ? availableModels : committedBaseConfig.availableModels,
    };
    nextConfig.thinkingConfig = normalizeProviderThinkingConfig(
      committedBaseConfig.thinkingConfig,
      committedBaseConfig.protocol,
    );
    // Atomic persistence: only the newest generation may write. If a newer
    // switch started while this awaited, skip both the save and the state
    // write — the newer switch owns the outcome.
    if (!isLatestProviderModelSwitch(context, switchGeneration)) {
      return {
        ok: true,
        message: providerHostCopy(resolveProviderResponseLanguage(context), 'switchAlreadyActive', {
          model: context.providerStore.getConfig()?.model ?? model,
        }),
        data: context.providerStore.getConfig() ?? nextConfig,
      };
    }
    await context.providerStore.saveConfig(nextConfig);
    if (!isLatestProviderModelSwitch(context, switchGeneration)) {
      return {
        ok: true,
        data: context.providerStore.getConfig() ?? nextConfig,
      };
    }

    const apiKey = await context.providerStore.getApiKey();
    const savedEffectiveConfig = context.providerStore.getConfig() ?? nextConfig;
    const knownModels = Array.isArray(savedEffectiveConfig.availableModels)
      ? savedEffectiveConfig.availableModels
      : [];
    const catalogModels = Array.isArray(savedEffectiveConfig.catalogModels)
      ? savedEffectiveConfig.catalogModels
      : [];
    const nextSelectableModels = mergeAvailableModels(
      knownModels.length > 0 ? knownModels : catalogModels,
      knownModels,
    );
    const nextViewState = applyDerivedHostState(
      context.getHostState().bootstrap,
      savedEffectiveConfig,
      context.getHostState().sidecar,
      context.getHostState().workspace,
      context.getSessionId(),
      Boolean(apiKey?.trim()),
    ).providerConfig;

    await context.patchWorkbenchData({
      providerConfig: {
        ...nextViewState,
        ...savedEffectiveConfig,
        availableModels: nextSelectableModels.length > 0 ? nextSelectableModels : nextViewState.availableModels,
        resolvedModel: model,
        modelListStatus: nextSelectableModels.length > 0 ? 'ready' : nextViewState.modelListStatus ?? 'idle',
        modelListDetail: providerHostCopy(
          resolveProviderResponseLanguage(context),
          'switchAppliedDetail',
          { model },
        ),
        modelErrorCategory: undefined,
        modelStatusCode: undefined,
        modelRetryable: undefined,
        lastTestResult: storedLastTestResult(context, savedEffectiveConfig),
      },
      connection: {
        ...context.getHostState().bootstrap.connection,
        provider: {
          ...context.getHostState().bootstrap.connection.provider,
          ...providerConnectionPatch({
            ...savedEffectiveConfig,
            model,
          }),
        },
      },
    });
    await context.workbench.syncState();

    return {
      ok: true,
      message: providerHostCopy(resolveProviderResponseLanguage(context), 'switchApplied', { model }),
      data: savedEffectiveConfig,
    };
  });
}


export async function primeProviderModelsState(context: CommandContext): Promise<void> {
  const modelLookupGeneration = activeProviderModelLookupGeneration(context);
  const config = context.providerStore.getConfig();
  const apiKey = (await context.providerStore.getApiKey())?.trim() ?? '';

  if (!config || (!apiKey && !providerBaseUrlIsLocalService(config.baseUrl))) {
    return;
  }

  // Priming is a cache sync, not discovery: it must never touch /models.
  // Live refresh belongs to the picker (stale cache), the explicit refresh
  // command, provider changes, and model_not_found recovery.
  const result = await fetchProviderModels(context, config, apiKey, {
    preferCache: true,
    cacheOnly: true,
    generation: modelLookupGeneration,
  });

  if (!result) {
    return;
  }

  if (!(await isCurrentProviderModelLookup(context, config, apiKey, modelLookupGeneration))) {
    return;
  }

  let finalConfig = config;
  const nextConfig = applyModelLookupToProviderConfig(config, result);
  if (providerCatalogConfigDiffers(config, nextConfig)) {
    await context.providerStore.saveConfig(nextConfig, undefined);
    finalConfig = context.providerStore.getConfig() ?? nextConfig;
    if (finalConfig.model !== config.model) {
      await context.providerStore.saveModelCache(finalConfig, {
        availableModels: result.availableModels,
        resolvedModel: result.resolvedModel,
        modelTokenLimits: result.modelTokenLimits,
        lastError: result.ok ? undefined : result.detail,
        lastErrorCategory: result.errorCategory,
        lastStatusCode: result.statusCode,
        retryable: result.retryable,
        fetchedAt: result.fetchedAt,
        source: result.source,
        apiKey,
      });
    }
  } else {
    finalConfig = nextConfig;
  }

  const finalViewState = applyDerivedHostState(
    context.getHostState().bootstrap,
    finalConfig,
    context.getHostState().sidecar,
    context.getHostState().workspace,
    context.getSessionId(),
    true,
  ).providerConfig;

  await context.patchWorkbenchData({
    providerConfig: {
      ...finalViewState,
      availableModels: result.availableModels,
      resolvedModel: result.resolvedModel,
      modelListStatus: result.ok ? 'ready' : 'error',
      modelListDetail: result.detail,
      cacheFetchedAt: result.fetchedAt,
      cacheExpiresAt: result.expiresAt,
      cacheSource: result.source,
      modelErrorCategory: result.errorCategory,
      modelStatusCode: result.statusCode,
      modelRetryable: result.retryable,
      lastTestResult: storedLastTestResult(context, finalConfig),
    },
    connection: {
      ...context.getHostState().bootstrap.connection,
      provider: {
        ...context.getHostState().bootstrap.connection.provider,
        ...providerConnectionPatch(finalConfig),
      },
    },
  });
  await context.workbench.syncState();
}

const SPEED_TEST_TIMEOUT_MS = 8_000;
const SPEED_TEST_MAX_URLS = 8;

function normalizeSpeedTestUrls(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const urls = raw
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return [...new Set(urls)].slice(0, SPEED_TEST_MAX_URLS);
}

function classifySpeedTestErrorKey(error: Error): ProviderHostCopyKey {
  if (/timeout|aborted|ETIMEDOUT/i.test(error.message)) {
    return 'speedTestTimedOut';
  }
  if (/ECONNREFUSED|EAI_AGAIN|ENOTFOUND|connect/i.test(error.message)) {
    return 'speedTestConnectFailed';
  }
  return 'speedTestRequestFailed';
}

function speedTestOneEndpoint(
  url: string,
  responseLanguage: ComposerLanguage | undefined,
): Promise<ProviderEndpointSpeedTestResult> {
  const speedTestInvalidUrlCopy = providerHostCopy(responseLanguage, 'speedTestInvalidUrl');
  return new Promise((resolve) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      resolve({ url, latencyMs: null, status: null, error: speedTestInvalidUrlCopy });
      return;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      resolve({ url, latencyMs: null, status: null, error: speedTestInvalidUrlCopy });
      return;
    }

    const requestOnce = () =>
      new Promise<{ latencyMs: number; status: number | null }>((resolveOne, rejectOne) => {
        const startedAt = Date.now();
        const transport = parsed.protocol === 'https:' ? https : http;
        const request = transport.request(
          { method: 'GET', hostname: parsed.hostname, port: parsed.port || undefined, path: parsed.pathname + parsed.search, protocol: parsed.protocol, timeout: SPEED_TEST_TIMEOUT_MS },
          (incoming) => {
            incoming.resume();
            incoming.once('end', () => resolveOne({ latencyMs: Date.now() - startedAt, status: incoming.statusCode ?? null }));
            incoming.once('error', rejectOne);
          },
        );
        request.on('timeout', () => {
          request.destroy(new Error('timeout'));
        });
        request.once('error', rejectOne);
        request.end();
      });

    void (async () => {
      // CC Switch 端点测速同款:先发一次热身请求消除首包惩罚,再对第二次请求计时。
      try {
        await requestOnce();
      } catch {
        // 热身失败不代表不可用,交给计时请求给出结论。
      }
      try {
        const { latencyMs, status } = await requestOnce();
        resolve({ url, latencyMs, status, error: null });
      } catch (error) {
        resolve({
          url,
          latencyMs: null,
          status: null,
          error: providerHostCopy(
            responseLanguage,
            classifySpeedTestErrorKey(error instanceof Error ? error : new Error(String(error))),
          ),
        });
      }
    })();
  });
}

export async function providerSpeedTestCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult<{ results: ProviderEndpointSpeedTestResult[] }>> {
  const responseLanguage = resolveProviderHostLanguage(
    undefined,
    context.getHostState().bootstrap.memory.workspace?.responseLanguage,
  );
  if (!(await context.trustGuard.ensureTrusted('run the endpoint speed test'))) {
    return { ok: false, message: providerHostCopy(responseLanguage, 'speedTestUntrusted') };
  }
  const input = (payload ?? {}) as { urls?: unknown };
  const urls = normalizeSpeedTestUrls(input.urls);
  if (urls.length === 0) {
    return { ok: false, message: providerHostCopy(responseLanguage, 'speedTestNoUrls') };
  }
  const results = await Promise.all(urls.map((url) => speedTestOneEndpoint(url, responseLanguage)));
  return { ok: true, data: { results } };
}

interface SetProviderThinkingPayload {
  mode?: unknown;
  budgetTokens?: unknown;
  reasoningEffort?: unknown;
  thinking?: unknown;
}

function normalizeThinkingPayload(payload?: SetProviderThinkingPayload): ProviderThinkingConfig | undefined {
  const source = (payload?.thinking && typeof payload.thinking === 'object'
    ? payload.thinking
    : payload) as Record<string, unknown> | undefined;
  if (!source) {
    return undefined;
  }
  const mode = source.mode;
  if (mode !== 'enabled' && mode !== 'disabled' && mode !== 'auto') {
    return undefined;
  }
  const config: ProviderThinkingConfig = { mode };
  const budget = source.budgetTokens;
  if (budget === 'auto') {
    config.budgetTokens = 'auto';
  } else if (typeof budget === 'number' && Number.isInteger(budget) && budget > 0) {
    config.budgetTokens = budget;
  }
  const effort = typeof source.reasoningEffort === 'string'
    ? source.reasoningEffort.trim().toLowerCase()
    : undefined;
  if (effort === 'low' || effort === 'medium' || effort === 'high' || effort === 'xhigh') {
    config.reasoningEffort = effort;
  } else if (effort === 'extra_high' || effort === 'extra-high') {
    config.reasoningEffort = 'xhigh';
  }
  return config;
}

function thinkingCapabilityEvidence(
  context: CommandContext,
  config: ProviderConfig | undefined,
): {
  liveEvidence: boolean;
  capabilityEvidence?: Array<{ name?: unknown; observed?: unknown; state?: unknown }>;
} {
  const lastTest = storedLastTestResult(context, config) as
    | { capabilityEvidence?: Array<{ name?: unknown; observed?: unknown; state?: unknown }> }
    | undefined;
  const evidence = Array.isArray(lastTest?.capabilityEvidence) ? lastTest.capabilityEvidence : [];
  return {
    liveEvidence: evidence.some(
      (entry) =>
        typeof entry?.name === 'string' &&
        entry.name.trim().toLowerCase() === 'thinking' &&
        entry.state === 'verified' &&
        entry.observed === true,
    ),
    capabilityEvidence: evidence.length > 0 ? evidence : undefined,
  };
}

export async function setProviderThinkingCommand(
  context: CommandContext,
  payload?: SetProviderThinkingPayload,
): Promise<CommandExecutionResult<ProviderConfig>> {
  return runExclusiveProviderConfiguration(context, () => setProviderThinkingExclusive(context, payload));
}

async function setProviderThinkingExclusive(
  context: CommandContext,
  payload?: SetProviderThinkingPayload,
): Promise<CommandExecutionResult<ProviderConfig>> {
  const thinking = normalizeThinkingPayload(payload);
  const language = resolveProviderResponseLanguage(context);
  if (!thinking) {
    return { ok: false, message: providerMemoryHostCopy(language, 'thinkingModeRequired') };
  }
  const config = context.providerStore.getConfig();
  if (!config) {
    return { ok: false, message: providerMemoryHostCopy(language, 'saveProviderBeforeThinking') };
  }

  const thinkingEvidence = thinkingCapabilityEvidence(context, config);
  const nextRequestDefaults = updateProviderThinking(
    {
      protocol: config.protocol,
      model: config.model,
      providerName: config.name,
      baseUrl: config.baseUrl,
      liveEvidence: thinkingEvidence.liveEvidence,
      capabilityEvidence: thinkingEvidence.capabilityEvidence,
      modelCapabilities: config.modelCapabilities?.[config.model],
      profileCapabilities: config.capabilities,
    },
    config.requestDefaults,
    thinking,
  );

  // Persist the explicit intent, not the emitted projection — when the wire
  // can't carry the choice yet (no capability evidence), the emitted defaults
  // contain nothing to parse and the intent would be silently dropped. The
  // per-model map is the durable store; the flat config mirrors this model.
  const normalizedThinking = normalizeProviderThinkingConfig(thinking, config.protocol);
  const nextConfig: ProviderConfig = {
    ...config,
    requestDefaults: nextRequestDefaults,
    thinkingConfig: normalizedThinking,
  };
  await context.providerStore.saveConfig(nextConfig);

  const apiKey = await context.providerStore.getApiKey();
  const effectiveConfig = context.providerStore.getConfig() ?? nextConfig;
  const nextViewState = applyDerivedHostState(
    context.getHostState().bootstrap,
    effectiveConfig,
    context.getHostState().sidecar,
    context.getHostState().workspace,
    context.getSessionId(),
    Boolean(apiKey?.trim()),
  ).providerConfig;

  await context.patchWorkbenchData({
    providerConfig: {
      ...nextViewState,
      requestDefaults: effectiveConfig.requestDefaults,
      thinkingConfig: effectiveConfig.thinkingConfig,
      lastTestResult: storedLastTestResult(context, effectiveConfig),
    },
  });
  await context.workbench.syncState();

  return { ok: true, data: effectiveConfig };
}
