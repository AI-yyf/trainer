import * as vscode from 'vscode';

import type { CommandContext } from '../core/commandContext';
import { recordProviderHttpRequest } from '../core/runtimeMetrics';
import { SIDECAR_DEFAULTS } from '../core/constants';
import { normalizeProviderRequestDefaults } from '../../../shared/src/providerRequestDefaults';
import type {
  CapabilityFlags,
  CommandExecutionResult,
  ProviderConfig,
  ProviderConfigView,
  ProviderCredentialMode,
  ProviderLastTestResult,
  ProviderProbeUsage,
  ProviderProtocol,
} from '../core/types';
import { applyDerivedHostState } from '../core/workbenchData';
import { getRuntimeWorkspaceId, withWorkspaceQuery } from './workspaceContext';
import {
  activeProfileId as currentActiveProfileId,
  activeProfileStillMatches,
  fetchProviderModels,
  mergeCatalogModels,
  preferPersistedProviderConfig,
  providerConnectionPatch,
  providerModelPolicyFailure,
  resolveProviderResponseLanguage,
  sameProviderModelLookupTarget,
} from './providerWebviewCommands';
import { rememberDraftProviderTestResult } from './providerDraftPromotion';
import {
  asBoolean as toBoolean,
  asNumber as toOptionalNumber,
  asRawStringArray,
  asRecord,
  asRecordArray,
  asString as toOptionalString,
  hasOwn,
} from '../../../shared/src/snapshotMapper';
import {
  createProviderApiKeyRef,
  providerConnectionMatches,
  resolveProviderApiKeyRef,
  sameProviderVendorHost,
} from '../provider/providerConfigStore';
import { defaultProviderCredentialMode, PROVIDER_PROFILE_TEMPLATES } from '../provider/providerProfileRegistry';
import {
  ensureTrialProviderServer,
  TRIAL_PROVIDER_MODEL_ID,
  TRIAL_PROVIDER_TEMPLATE_INDEX,
} from '../provider/trialProviderServer';
import {
  defaultCapabilitiesForProtocol,
  normalizeProviderBaseUrl,
  normalizeProviderProtocol,
  OPENAI_COMPATIBLE_PROTOCOL,
  providerProtocolFamily,
} from '../../../shared/src/providerProtocols';
import { providerBaseUrlIsLocalService } from '../../../shared/src/providerStatus';
import {
  providerHostCopy,
  type ProviderHostCopyKey,
} from './providerHostCopy';
import { providerMemoryHostCopy } from './providerMemoryHostCopy';
import { sidecarStatusMessage } from '../core/sidecarStatusCopy';
import {
  applyProviderModelCatalog,
  resolveProviderModelTokenState,
} from '../../../shared/src/providerModelTokenLimits';
import {
  evaluateProviderModelPolicy,
  filterProviderModelOptions,
  type ProviderModelPolicyEvaluation,
} from '../../../shared/src/providerModelPolicy';
import { normalizeProviderThinkingConfig } from '../../../shared/src/providerThinking';
import { normalizeProviderCapabilityTruth } from '../../../shared/src/providerTest';
import { stripHostLastTestSecrets } from '../../../shared/src/hostLastTestGovernance';
import { sanitizeErrorSurfaceText } from '../../../shared/src/errorSurfaceSanitizer';
import type { ComposerLanguage } from '../../../shared/src/types';

const capabilityOrder: Array<keyof CapabilityFlags> = [
  'chat',
  'responses',
  'vision',
  'embeddings',
  'tools',
  'jsonSchema',
  'structuredOutput',
  'streaming',
];

const DEFAULT_PROVIDER_PROTOCOL: ProviderProtocol = OPENAI_COMPATIBLE_PROTOCOL;

type CreateProviderProfileFromDraftPayload = {
  name?: string;
  protocol?: string;
  connectionType?: string;
  mode?: ProviderConfig['mode'];
  baseUrl?: string;
  model?: string;
  contextWindowTokens?: number | null;
  maxOutputTokens?: number | null;
  modelTokenLimits?: ProviderConfig['modelTokenLimits'];
  catalogModels?: string[];
  allowedModels?: string[];
  deniedModels?: string[];
  embeddingModel?: string | null;
  catalogSource?: ProviderConfig['catalogSource'];
  cacheTtlSeconds?: number | null;
  apiKey?: string;
  credentialMode?: ProviderCredentialMode;
  ignoreSystemProxy?: boolean;
  capabilities?: Partial<CapabilityFlags>;
  requestDefaults?: Record<string, unknown>;
  thinkingConfig?: unknown;
  profileLabel?: string;
  reason?: string;
};

type ProviderDraftTestInput = {
  name?: string;
  protocol?: string;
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
  capabilities?: Partial<CapabilityFlags>;
  requestDefaults?: Record<string, unknown>;
  thinkingConfig?: unknown;
};

/**
 * `draft` probes an unsaved Settings form without changing the active
 * provider, its SecretStorage entry, its cache, or its test history.
 */
type ProviderTestCommandPayload = {
  protocol?: string;
  responseLanguage?: ComposerLanguage;
  draft?: ProviderDraftTestInput;
  /** Webview-issued id used by the explicit Cancel action. */
  requestId?: string;
};

const activeProviderTests = new Map<string, AbortController>();
const providerCheckGenerations = new WeakMap<object, number>();

function beginProviderCheck(context: object): number {
  const generation = (providerCheckGenerations.get(context) ?? 0) + 1;
  providerCheckGenerations.set(context, generation);
  return generation;
}

function staleProviderCheck(context: CommandContext, language?: ComposerLanguage): CommandExecutionResult {
  return { ok: false, cancelled: true, data: { stale: true },
    message: providerHostCopy(resolveProviderResponseLanguage(context, language), 'testContextChanged') };
}

async function providerCheckIsCurrent(context: CommandContext, config: ProviderConfig,
  apiKey: string | undefined, workspaceId: string, generation: number): Promise<boolean> {
  return providerCheckGenerations.get(context) === generation &&
    getRuntimeWorkspaceId(context) === workspaceId &&
    await isCurrentProviderProfileModelLookup(context, config, apiKey ?? '') &&
    getRuntimeWorkspaceId(context) === workspaceId && providerCheckGenerations.get(context) === generation;
}

export function cancelProviderTest(requestId: string): boolean {
  const id = String(requestId || "").trim();
  const controller = id ? activeProviderTests.get(id) : undefined;
  if (!controller) {
    return false;
  }
  controller.abort();
  activeProviderTests.delete(id);
  return true;
}

type ProviderTestResponse = {
  ok?: boolean;
  configured?: boolean;
  api_key_supplied?: boolean;
  reachable?: boolean;
  success?: boolean;
  status?: string;
  provider_name?: string;
  detail?: string;
  diagnostics?: string[];
  error_category?: string;
  retryable?: boolean;
  status_code?: number;
  capability_evidence?: unknown;
  capabilityEvidence?: unknown;
  tools_ready?: boolean;
  toolsReady?: boolean;
  tool_probe_status?: unknown;
  toolProbeStatus?: unknown;
  streaming_ready?: boolean;
  streamingReady?: boolean;
  stream_probe_status?: unknown;
  streamProbeStatus?: unknown;
  vision_ready?: boolean;
  visionReady?: boolean;
  vision_probe_status?: unknown;
  visionProbeStatus?: unknown;
  probe_usage?: unknown;
  probeUsage?: unknown;
};

const toStringArray = (value: unknown): string[] => asRawStringArray(value) ?? [];
const toRecordArray = (value: unknown): Array<Record<string, unknown>> => asRecordArray(value) ?? [];

/**
 * §二十一: normalize the provider-reported probe usage (snake_case or camelCase).
 * Only fields the provider actually reported are kept — nothing is estimated.
 */
function normalizeProviderProbeUsage(value: unknown): ProviderProbeUsage | undefined {
  const response = asRecord(value);
  const record = asRecord(response?.probe_usage ?? response?.probeUsage);
  if (!record) {
    return undefined;
  }
  const normalized: ProviderProbeUsage = {
    inputTokens: toOptionalNumber(record.input_tokens ?? record.inputTokens) ?? null,
    outputTokens: toOptionalNumber(record.output_tokens ?? record.outputTokens) ?? null,
    totalTokens: toOptionalNumber(record.total_tokens ?? record.totalTokens) ?? null,
    inputCost: toOptionalNumber(record.input_cost ?? record.inputCost) ?? null,
    outputCost: toOptionalNumber(record.output_cost ?? record.outputCost) ?? null,
    totalCost: toOptionalNumber(record.total_cost ?? record.totalCost) ?? null,
  };
  const hasReportedField = Object.values(normalized).some((entry) => typeof entry === 'number');
  return hasReportedField ? normalized : undefined;
}

function resolveProviderName(value: unknown, fallback?: string): string {
  return toOptionalString(value) ?? toOptionalString(fallback) ?? 'custom-openai-compatible';
}

function toTaskBindingDiagnostics(value: unknown): Array<Record<string, unknown>> {
  return toRecordArray(value).map((record) => {
    const normalized: Record<string, unknown> = { ...record };
    const taskBindingKey = toOptionalString(record.task_binding_key) ?? toOptionalString(record.taskBindingKey);
    const resolvedModel = toOptionalString(record.resolved_model) ?? toOptionalString(record.resolvedModel);
    const fallbackAliases = toStringArray(record.fallback_aliases ?? record.fallbackAliases);
    const requiredCapabilities = toStringArray(record.required_capabilities ?? record.requiredCapabilities);
    const missingCapabilities = toStringArray(record.missing_capabilities ?? record.missingCapabilities);

    if (taskBindingKey) {
      normalized.taskBindingKey = taskBindingKey;
    }
    if (resolvedModel) {
      normalized.resolvedModel = resolvedModel;
    }
    if (fallbackAliases.length > 0) {
      normalized.fallbackAliases = fallbackAliases;
    }
    if (requiredCapabilities.length > 0) {
      normalized.requiredCapabilities = requiredCapabilities;
    }
    if (missingCapabilities.length > 0) {
      normalized.missingCapabilities = missingCapabilities;
    }
    return normalized;
  });
}

function toModelDiagnostics(value: unknown): Array<Record<string, unknown>> {
  return toRecordArray(value).map((record) => {
    const normalized: Record<string, unknown> = { ...record };
    const taskBindings = toStringArray(record.task_bindings ?? record.taskBindings);
    const missingCapabilities = toStringArray(record.missing_capabilities ?? record.missingCapabilities);

    if (taskBindings.length > 0) {
      normalized.taskBindings = taskBindings;
    }
    if (missingCapabilities.length > 0) {
      normalized.missingCapabilities = missingCapabilities;
    }
    return normalized;
  });
}

function sanitizeProviderSurfaceDetail(value: unknown): string | undefined {
  const text = toOptionalString(value);
  return text ? sanitizeErrorSurfaceText(text) : undefined;
}

function redactProviderSurfaceDetailFields(record: Record<string, unknown>): Record<string, unknown> {
  for (const key of ['detail', 'diagnosticsSummary', 'diagnostics_summary'] as const) {
    if (typeof record[key] === 'string') {
      record[key] = sanitizeErrorSurfaceText(record[key]);
    }
  }
  return record;
}

function toProviderModelTest(value: unknown): Record<string, unknown> | undefined {
  const record = asRecord(value);
  if (!record) {
    return undefined;
  }

  const normalized: Record<string, unknown> = { ...record };
  const resolvedModel = toOptionalString(record.resolved_model) ?? toOptionalString(record.resolvedModel);
  const taskBindingKey = toOptionalString(record.task_binding_key) ?? toOptionalString(record.taskBindingKey);
  const taskBindingSupported = toBoolean(record.task_binding_supported ?? record.taskBindingSupported);
  const modelCapabilities = asRecord(record.model_capabilities) ?? asRecord(record.modelCapabilities);
  const diagnosticsSummary = sanitizeProviderSurfaceDetail(
    toOptionalString(record.diagnostics_summary) ?? toOptionalString(record.diagnosticsSummary),
  );
  const protocolFamily = toOptionalString(record.protocol_family) ?? toOptionalString(record.protocolFamily);
  const providerReachable = toBoolean(record.provider_reachable ?? record.providerReachable);
  const modelSupported = toBoolean(record.model_supported ?? record.modelSupported);

  if (resolvedModel) {
    normalized.resolvedModel = resolvedModel;
  }
  if (taskBindingKey) {
    normalized.taskBindingKey = taskBindingKey;
  }
  if (taskBindingSupported !== undefined) {
    normalized.taskBindingSupported = taskBindingSupported;
  }
  if (modelCapabilities) {
    normalized.modelCapabilities = modelCapabilities;
  }
  if (diagnosticsSummary) {
    normalized.diagnosticsSummary = diagnosticsSummary;
    normalized.diagnostics_summary = diagnosticsSummary;
  }
  if (protocolFamily) {
    normalized.protocolFamily = protocolFamily;
  }
  if (providerReachable !== undefined) {
    normalized.providerReachable = providerReachable;
  }
  if (modelSupported !== undefined) {
    normalized.modelSupported = modelSupported;
  }
  return redactProviderSurfaceDetailFields(normalized);
}

function toProviderModelListing(value: unknown): Record<string, unknown> | undefined {
  const record = asRecord(value);
  if (!record) {
    return undefined;
  }

  const normalized: Record<string, unknown> = { ...record };
  const resolvedModel = toOptionalString(record.resolved_model) ?? toOptionalString(record.resolvedModel);
  const taskBindingKey = toOptionalString(record.task_binding_key) ?? toOptionalString(record.taskBindingKey);
  const modelCapabilities = asRecord(record.model_capabilities) ?? asRecord(record.modelCapabilities);
  const diagnosticsSummary = sanitizeProviderSurfaceDetail(
    toOptionalString(record.diagnostics_summary) ?? toOptionalString(record.diagnosticsSummary),
  );
  const protocolFamily = toOptionalString(record.protocol_family) ?? toOptionalString(record.protocolFamily);

  if (resolvedModel) {
    normalized.resolvedModel = resolvedModel;
  }
  if (taskBindingKey) {
    normalized.taskBindingKey = taskBindingKey;
  }
  if (modelCapabilities) {
    normalized.modelCapabilities = modelCapabilities;
  }
  if (diagnosticsSummary) {
    normalized.diagnosticsSummary = diagnosticsSummary;
    normalized.diagnostics_summary = diagnosticsSummary;
  }
  if (protocolFamily) {
    normalized.protocolFamily = protocolFamily;
  }
  return redactProviderSurfaceDetailFields(normalized);
}

function toProviderDiagnostics(value: unknown): Array<Record<string, unknown>> {
  return toRecordArray(value).map((record) => {
    const normalized: Record<string, unknown> = { ...record };
    const providerFingerprint = toOptionalString(record.provider_fingerprint) ?? toOptionalString(record.providerFingerprint);
    const providerName = toOptionalString(record.provider_name) ?? toOptionalString(record.providerName);
    const protocolFamily = toOptionalString(record.protocol_family) ?? toOptionalString(record.protocolFamily);
    const credentialMode = toOptionalString(record.credential_mode) ?? toOptionalString(record.credentialMode);
    const workspaceSecretConfigured = toBoolean(record.workspace_secret_configured ?? record.workspaceSecretConfigured);
    const capabilitySummary = toStringArray(record.capability_summary ?? record.capabilitySummary);
    const taskBindingSummary = toStringArray(record.task_binding_summary ?? record.taskBindingSummary);
    const checkedAt = toOptionalString(record.checked_at) ?? toOptionalString(record.checkedAt);

    if (providerFingerprint) {
      normalized.providerFingerprint = providerFingerprint;
    }
    if (providerName) {
      normalized.providerName = providerName;
    }
    if (protocolFamily) {
      normalized.protocolFamily = protocolFamily;
    }
    if (credentialMode) {
      normalized.credentialMode = credentialMode;
    }
    if (workspaceSecretConfigured !== undefined) {
      normalized.workspaceSecretConfigured = workspaceSecretConfigured;
    }
    if (capabilitySummary.length > 0) {
      normalized.capabilitySummary = capabilitySummary;
    }
    if (taskBindingSummary.length > 0) {
      normalized.taskBindingSummary = taskBindingSummary;
    }
    if (checkedAt) {
      normalized.checkedAt = checkedAt;
    }
    return normalized;
  });
}

async function resolveProviderApiKey(
  context: CommandContext,
  config: ProviderConfig & { apiKey?: string },
): Promise<string | undefined> {
  const inlineApiKey = toOptionalString(config.apiKey);
  if (inlineApiKey) {
    return inlineApiKey;
  }
  const store = context.providerStore as typeof context.providerStore & {
    getApiKey?: () => Promise<string | undefined> | string | undefined;
  };
  return toOptionalString(await Promise.resolve(store.getApiKey?.()));
}

function buildDraftTestConfig(
  context: CommandContext,
  input: ProviderDraftTestInput,
  existing: ProviderConfig | undefined,
): ProviderConfig | undefined {
  const name = resolveProviderName(input.name, existing?.name);
  const model = (input.model ?? existing?.model ?? '').trim();

  const rawProtocol = input.protocol ?? existing?.protocol ?? DEFAULT_PROVIDER_PROTOCOL;
  const protocol = normalizeProviderProtocol(rawProtocol);
  if (!protocol) {
    return undefined;
  }
  const baseUrl = normalizeBaseUrl(input.baseUrl ?? existing?.baseUrl ?? '', protocol);
  if (!baseUrl || !model) {
    return undefined;
  }

  const sameConnection = providerConnectionMatches(existing, { baseUrl, protocol });
  const protocolChanged = normalizeProviderProtocol(existing?.protocol) !== protocol;
  const hasEmbeddingModel = hasOwn(input, 'embeddingModel');
  const hasCacheTtlSeconds = hasOwn(input, 'cacheTtlSeconds');
  const draftRequestDefaults =
    input.requestDefaults ?? (sameConnection ? existing?.requestDefaults ?? {} : {});
  const tokenState = resolveProviderModelTokenState(sameConnection ? existing : undefined, model, {
    modelTokenLimits: input.modelTokenLimits,
    hasModelTokenLimits: hasOwn(input, 'modelTokenLimits'),
    contextWindowTokens: input.contextWindowTokens,
    maxOutputTokens: input.maxOutputTokens,
    hasContextWindowTokens: hasOwn(input, 'contextWindowTokens'),
    hasMaxOutputTokens: hasOwn(input, 'maxOutputTokens'),
  });

  const baseCapabilities = protocolChanged
    ? defaultCapabilitiesForProtocol(protocol)
    : {
        ...defaultCapabilitiesForProtocol(protocol),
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

  return {
    name,
    baseUrl,
    model,
    protocol,
    apiKeyRef: resolveProviderApiKeyRef(existing, { baseUrl, protocol }),
    contextWindowTokens: tokenState.contextWindowTokens,
    maxOutputTokens: tokenState.maxOutputTokens,
    modelTokenLimits: tokenState.modelTokenLimits,
    credentialMode:
      input.credentialMode ??
      existing?.credentialMode ??
      defaultProviderCredentialMode(context.getHostState().workspace),
    ignoreSystemProxy:
      typeof input.ignoreSystemProxy === 'boolean'
        ? input.ignoreSystemProxy
        : Boolean(existing?.ignoreSystemProxy),
    capabilities,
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
        protocol,
        capabilities,
        modelCapabilities: sameConnection ? existing?.modelCapabilities?.[model] : undefined,
      },
      draftRequestDefaults,
    ),
    thinkingConfig:
      normalizeProviderThinkingConfig(input.thinkingConfig, protocol) ??
      normalizeProviderThinkingConfig(draftRequestDefaults, protocol) ??
      (sameConnection ? existing?.thinkingConfig : undefined),
  };
}

async function resolveDraftTestApiKey(
  context: CommandContext,
  input: ProviderDraftTestInput,
  draft: ProviderConfig,
  existing: ProviderConfig | undefined,
): Promise<string | undefined> {
  const inlineApiKey = toOptionalString(input.apiKey);
  if (inlineApiKey) {
    return inlineApiKey;
  }

  if (!providerConnectionMatches(existing, draft) && !sameProviderVendorHost(existing, draft)) {
    return undefined;
  }

  return existing ? resolveProviderApiKey(context, existing as ProviderConfig & { apiKey?: string }) : undefined;
}

export async function configureProviderCommand(
  context: CommandContext,
): Promise<CommandExecutionResult<ProviderConfig>> {
  const existing = context.providerStore.getConfig();
  const protocol = normalizeProviderProtocol(existing?.protocol);
  const language = resolveProviderResponseLanguage(context);

  const name = await prompt(
    providerMemoryHostCopy(language, 'providerNameTitle'),
    existing?.name ?? 'custom-openai-compatible',
  );
  if (!name) {
    return { ok: false, message: providerMemoryHostCopy(language, 'providerConfigCancelled') };
  }

  const baseUrl = await prompt(
    providerMemoryHostCopy(language, 'baseUrlTitle'),
    existing?.baseUrl ?? 'http://localhost:1234/v1',
  );
  if (!baseUrl) {
    return { ok: false, message: providerMemoryHostCopy(language, 'providerConfigCancelled') };
  }

  // P0: no silent placeholder. The model must come from the user — picked
  // from the known list or typed as a model ID — never pre-filled.
  const model = await prompt(
    providerMemoryHostCopy(language, 'chatModelTitle'),
    existing?.model ?? '',
  );
  if (!model) {
    return {
      ok: false,
      message: providerMemoryHostCopy(language, 'modelRequired'),
    };
  }

  const capabilities = await promptCapabilities(
    existing?.capabilities,
    providerMemoryHostCopy(language, 'providerCapabilitiesTitle'),
    protocol,
  );
  if (!capabilities) {
    return { ok: false, message: providerMemoryHostCopy(language, 'providerConfigCancelled') };
  }

  const apiKey = await prompt(
    providerMemoryHostCopy(language, 'apiKeyPromptTitle'),
    '',
    true,
    providerMemoryHostCopy(language, 'pasteProviderApiKeyPrompt'),
  );
  if (apiKey === undefined) {
    return { ok: false, message: providerMemoryHostCopy(language, 'providerConfigCancelled') };
  }

  const normalizedBaseUrl = normalizeBaseUrl(baseUrl, protocol);
  const sameConnection = providerConnectionMatches(existing, {
    baseUrl: normalizedBaseUrl,
    protocol,
  });
  const config: ProviderConfig = {
    name: name.trim(),
    baseUrl: normalizedBaseUrl,
    model: model.trim(),
    protocol,
    apiKeyRef: resolveProviderApiKeyRef(existing, {
      baseUrl: normalizedBaseUrl,
      protocol,
      profileId: existing?.profileId,
    }),
    capabilities,
    allowedModels: sameConnection ? existing?.allowedModels ?? [] : [],
    deniedModels: sameConnection ? existing?.deniedModels ?? [] : [],
    requestDefaults: normalizeProviderRequestDefaults(
      {
        name: name.trim(),
        baseUrl: normalizedBaseUrl,
        model: model.trim(),
        protocol,
        capabilities,
        modelCapabilities: sameConnection ? existing?.modelCapabilities?.[model.trim()] : undefined,
      },
      sameConnection ? existing?.requestDefaults ?? {} : {},
    ),
    // Durable thinking intent survives a reconfigure of the same connection but
    // never leaks onto a different provider.
    thinkingConfig: sameConnection ? existing?.thinkingConfig : undefined,
  };

  const modelPolicy = evaluateProviderModelPolicy(config.model, config);
  if (!modelPolicy.allowed) {
    return providerModelPolicyFailure(
      modelPolicy,
      providerMemoryHostCopy(language, 'providerModelPolicySavedConnectionUnchanged'),
      language ?? 'en-US',
    );
  }

  // A blank accept returns '' from showInputBox, and the store treats '' as an
  // explicit clear (it deletes the stored secret). The prompt promises "leave
  // blank to keep current", so pass undefined instead; a first-time connection
  // then simply ends up without a key, exactly as before.
  await context.providerStore.saveConfig(config, apiKey || undefined);
  const savedConfig = preferPersistedProviderConfig(context.providerStore.getConfig(), config);
  const storedApiKey = await context.providerStore.getApiKey();
  await context.patchWorkbenchData(
    applyDerivedHostState(
      context.getHostState().bootstrap,
      savedConfig,
      context.getHostState().sidecar,
      context.getHostState().workspace,
      context.getSessionId(),
      Boolean(storedApiKey?.trim()),
    ),
  );
  await context.workbench.syncState();

  vscode.window?.showInformationMessage?.(
    providerMemoryHostCopy(language, 'providerConfigSavedToast'),
  );
  return {
    ok: true,
    message: providerMemoryHostCopy(language, 'providerConfigSaved'),
    data: savedConfig,
  };
}

export async function clearProviderCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const existing = context.providerStore.getConfig();
  if (!existing) {
    return { ok: true, message: providerHostCopy(resolveProviderResponseLanguage(context), 'clearNothingToClear') };
  }

  const decision = await vscode.window.showWarningMessage(
    providerMemoryHostCopy(
      resolveProviderResponseLanguage(context),
      'clearProviderConfirm',
      { name: existing.name },
    ),
    { modal: true },
    providerMemoryHostCopy(resolveProviderResponseLanguage(context), 'clearProviderConfirmButton'),
  );
  if (!decision) {
    return { ok: false, message: providerHostCopy(resolveProviderResponseLanguage(context), 'clearCancelled') };
  }

  await context.providerStore.clear();
  const clearedBootstrap = applyDerivedHostState(
    context.getHostState().bootstrap,
    undefined,
    context.getHostState().sidecar,
    context.getHostState().workspace,
    context.getSessionId(),
    false,
  );
  const registrySnapshot =
    typeof context.providerStore.getProfileRegistrySnapshot === 'function'
      ? context.providerStore.getProfileRegistrySnapshot()
      : undefined;
  const remainingProfiles = Array.isArray(registrySnapshot?.profiles)
    ? registrySnapshot.profiles
    : [];
  const remainingHistory = Array.isArray(registrySnapshot?.switchHistory)
    ? registrySnapshot.switchHistory
    : [];
  await context.patchWorkbenchData({
    ...clearedBootstrap,
    providerConfig: {
      ...clearedBootstrap.providerConfig,
      profileCount: remainingProfiles.length,
      providerProfiles: remainingProfiles.map((profile) => ({ ...profile })),
      profileHistory: remainingHistory.map((entry) => ({ ...entry })),
    },
  });
  await context.workbench.syncState();
  return { ok: true, message: providerHostCopy(resolveProviderResponseLanguage(context), 'clearDone') };
}

export async function testProviderCommand(
  context: CommandContext,
  payload?: ProviderTestCommandPayload,
): Promise<CommandExecutionResult> {
  const checkGeneration = beginProviderCheck(context);
  const savedConfig = await context.providerStore.getResolvedConfig();
  const draftInput = payload?.draft;
  const draftConfig = draftInput ? buildDraftTestConfig(context, draftInput, savedConfig) : undefined;
  const resolvedConfig = draftInput ? draftConfig : savedConfig;
  const language = resolveProviderResponseLanguage(context, payload?.responseLanguage);

  if (draftInput && !draftConfig) {
    const hasTarget = Boolean(
      (draftInput.baseUrl ?? savedConfig?.baseUrl)?.trim() && (draftInput.model ?? savedConfig?.model)?.trim(),
    );
    return {
      ok: false,
      message: hasTarget
        ? providerMemoryHostCopy(language, 'protocolRequiredBeforeTestDraft')
        : providerMemoryHostCopy(language, 'draftNeedsRootAndModel'),
    };
  }

  if (!resolvedConfig) {
    vscode.window.showWarningMessage(
      providerMemoryHostCopy(language, 'configureProviderBeforeTest'),
    );
    return { ok: false, message: providerMemoryHostCopy(language, 'providerNotConfigured') };
  }

  const requestedProtocol = normalizeProviderProtocol(payload?.protocol ?? resolvedConfig.protocol);
  if (!requestedProtocol) {
    return {
      ok: false,
      message: providerMemoryHostCopy(language, 'protocolRequiredBeforeTest'),
    };
  }
  const testConfig: ProviderConfig = {
    ...resolvedConfig,
    protocol: requestedProtocol,
    capabilities:
      resolvedConfig.capabilities ?? defaultCapabilitiesForProtocol(requestedProtocol),
  };
  const modelPolicy = evaluateProviderModelPolicy(testConfig.model, testConfig);
  if (!modelPolicy.allowed) {
    return providerModelPolicyFailure(
      modelPolicy,
      draftInput
        ? providerMemoryHostCopy(language, 'providerModelPolicyYourConnectionUnchanged')
        : providerMemoryHostCopy(language, 'providerModelPolicyNoConnectionCheck'),
      language ?? 'en-US',
    );
  }
  const apiKey = draftInput
    ? await resolveDraftTestApiKey(context, draftInput, testConfig, savedConfig)
    : await resolveProviderApiKey(context, testConfig);
  if (draftInput && !apiKey && !isLocalDraftService(draftInput.baseUrl ?? testConfig.baseUrl)) {
    const message = providerMemoryHostCopy(language, 'draftApiKeyRequired');
    vscode.window.showWarningMessage(message);
    return { ok: false, message };
  }

  if (!(await context.trustGuard.ensureTrusted('test the provider'))) {
    return {
      ok: false,
      message: draftInput
        ? providerMemoryHostCopy(language, 'trustRequiredTestProviderDraft')
        : providerMemoryHostCopy(language, 'trustRequiredTestProvider'),
    };
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return {
      ok: false,
      message: sidecarStatusMessage(status, language ?? 'en-US') ?? providerMemoryHostCopy(language, 'sidecarUnavailableProviderTest'),
    };
  }

  const responseLanguage = resolveProviderResponseLanguage(context, payload?.responseLanguage);
  const shouldPersistResult =
    !draftInput &&
    (!payload?.protocol ||
      normalizeProviderProtocol(payload.protocol) === normalizeProviderProtocol(resolvedConfig.protocol));
  const checkWorkspaceId = getRuntimeWorkspaceId(context);
  let response: ProviderTestResponse;
  // Network boundary counter (P0): an explicit "test connection" is a real
  // upstream attempt — it is the only /provider/test entry on this path.
  const testRequestStartedAt = Date.now();
  const requestId = String(payload?.requestId || "").trim();
  const controller = requestId ? new AbortController() : undefined;
  if (controller && requestId) {
    activeProviderTests.set(requestId, controller);
  }
  try {
    response = await context.sidecarClient.postJson<ProviderTestResponse>(
      status.port,
      '/v1/providers/action',
      { op: 'test', ...buildProviderTestRequestBody(context, testConfig, apiKey, responseLanguage) },
      {
        timeoutMs: SIDECAR_DEFAULTS.providerRequestTimeoutMs,
        ...(controller ? { signal: controller.signal } : {}),
      },
    );
    recordProviderHttpRequest(Date.now() - testRequestStartedAt);
  } catch (error) {
    recordProviderHttpRequest(Date.now() - testRequestStartedAt);
    if (controller?.signal.aborted) {
      return {
        ok: false,
        cancelled: true,
        message: providerMemoryHostCopy(language, 'providerTestCancelled'),
      };
    }
    response = {
      ok: false,
      configured: true,
      reachable: false,
      success: false,
      status: 'sidecar_unavailable',
      provider_name: testConfig.name,
      detail: providerMemoryHostCopy(language, 'providerCheckInterruptedDetail'),
      error_category: 'sidecar_unavailable',
      retryable: true,
    };
  } finally {
    if (controller && requestId) {
      activeProviderTests.delete(requestId);
    }
  }

  if (shouldPersistResult && !await providerCheckIsCurrent(context, testConfig, apiKey, checkWorkspaceId, checkGeneration)) {
    return staleProviderCheck(context, responseLanguage);
  }
  const baseMessage = formatProviderTestMessage(response, testConfig.name, responseLanguage);
  // Fail-closed: never toast/persist raw key-shaped strings from provider detail.
  const message = sanitizeErrorSurfaceText(
    draftInput
      ? `${baseMessage} ${providerMemoryHostCopy(responseLanguage, 'providerTestSavedConnectionUnchanged')}`
      : baseMessage,
  );
  const ok = Boolean(response.ok);
  const capabilityTruth = normalizeProviderCapabilityTruth(response);
  const buildLastTestResult = (detailText: string): ProviderLastTestResult => ({
    ok,
    status: response.status ?? (ok ? 'connected' : 'failed'),
    detail: detailText,
    checkedAt: new Date().toISOString(),
    workspaceId: checkWorkspaceId,
    profileId: testConfig.profileId,
    providerName: testConfig.name,
    baseUrl: testConfig.baseUrl,
    model: testConfig.model,
    protocol: requestedProtocol,
    protocolFamily: providerProtocolFamily(requestedProtocol),
    errorCategory: response.error_category,
    retryable: response.retryable,
    statusCode: response.status_code,
    responseLanguage,
    probeUsage: normalizeProviderProbeUsage(response),
    capabilityEvidence: capabilityTruth.capabilityEvidence,
    toolsReady: capabilityTruth.toolsReady,
    toolProbeStatus: capabilityTruth.toolProbeStatus,
    streamingReady: capabilityTruth.streamingReady,
    streamProbeStatus: capabilityTruth.streamProbeStatus,
    visionReady: capabilityTruth.visionReady,
    visionProbeStatus: capabilityTruth.visionProbeStatus,
    thinkingReady: capabilityTruth.thinkingReady,
    thinkingProbeStatus: capabilityTruth.thinkingProbeStatus,
  });
  if (shouldPersistResult) {
    const lastTestResult = buildLastTestResult(message);
    await context.providerStore.saveLastTestResult(testConfig, lastTestResult, {
      workspaceId: checkWorkspaceId,
    });
    if (!await providerCheckIsCurrent(context, testConfig, apiKey, checkWorkspaceId, checkGeneration)) {
      return staleProviderCheck(context, responseLanguage);
    }
    await context.patchWorkbenchData({
      providerConfig: {
        ...context.getHostState().bootstrap.providerConfig,
        lastTestResult: stripHostLastTestSecrets({
          ...(lastTestResult as unknown as Record<string, unknown>),
        }) as unknown as typeof lastTestResult,
      },
    });
    await context.workbench.syncState();
  } else if (draftInput && ok) {
    rememberDraftProviderTestResult(
      context,
      testConfig,
      apiKey,
      checkWorkspaceId,
      buildLastTestResult(sanitizeErrorSurfaceText(baseMessage)),
    );
  }

  if (response.status === 'connected' || response.success) {
    vscode.window.showInformationMessage(message);
  } else if (
    response.status === 'scaffold' ||
    response.status === 'incomplete' ||
    response.error_category === 'sidecar_unavailable'
  ) {
    vscode.window.showWarningMessage(message);
  } else {
    vscode.window.showErrorMessage(message);
  }

  return {
    ok,
    message,
    data: response,
    providerTest: {
      ok,
      errorCategory: response.error_category,
      statusCode: response.status_code,
      retryable: response.retryable,
    },
  };
}

function buildProviderTestRequestBody(
  context: CommandContext,
  config: ProviderConfig & { apiKey?: string },
  apiKey?: string,
  responseLanguage?: string,
): Record<string, unknown> {
  const provider = providerTransportConfig(config);
  return {
    // The sidecar receives the transient key only in the dedicated field. Keeping it
    // out of the provider record prevents accidental logging or future persistence.
    provider,
    workspace_id: getRuntimeWorkspaceId(context),
    api_key_ref: config.apiKeyRef,
    apiKey,
    response_language: responseLanguage,
  };
}

function providerTransportConfig(
  config: ProviderConfig & { apiKey?: string },
): ProviderConfig {
  const { apiKey: _resolvedApiKey, ...provider } = config;
  return provider;
}

async function resolveProviderConfig(context: CommandContext): Promise<ProviderConfig | undefined> {
  const store = context.providerStore as typeof context.providerStore & {
    getActiveProfileConfig?: () => ProviderConfig | undefined | Promise<ProviderConfig | undefined>;
    getActiveProfile?: () => ProviderConfig | undefined | Promise<ProviderConfig | undefined>;
    getResolvedConfig?: () => ProviderConfig | undefined | Promise<ProviderConfig | undefined>;
    getConfig?: () => ProviderConfig | undefined;
  };
  const candidates: Array<() => ProviderConfig | undefined | Promise<ProviderConfig | undefined>> = [
    () => store.getActiveProfileConfig?.(),
    () => store.getActiveProfile?.(),
    () => store.getResolvedConfig?.(),
    () => store.getConfig?.(),
  ];
  for (const candidate of candidates) {
    const resolved = await Promise.resolve(candidate());
    if (resolved) {
      return resolved;
    }
  }
  return undefined;
}

function resolveProfileIdentifier(config: ProviderConfig | undefined): string | undefined {
  if (!config) {
    return undefined;
  }
  const record = asRecord(config as unknown);
  if (!record) {
    return undefined;
  }
  for (const key of ['profileId', 'id', 'profile_id', 'apiKeyRef', 'name'] as const) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
}

async function isCurrentProviderProfileModelLookup(
  context: CommandContext,
  config: ProviderConfig,
  apiKey: string,
): Promise<boolean> {
  if (!activeProfileStillMatches(context, config)) {
    return false;
  }

  try {
    const currentConfig = await resolveProviderConfig(context);
    if (!currentConfig || !sameProviderModelLookupTarget(config, currentConfig)) {
      return false;
    }
    const store = context.providerStore as typeof context.providerStore & {
      getApiKey?: () => Promise<string | undefined> | string | undefined;
    };
    const currentApiKey = await Promise.resolve(store.getApiKey?.());
    return (
      activeProfileStillMatches(context, config) &&
      (currentApiKey?.trim() ?? '') === apiKey.trim() &&
      sameProviderModelLookupTarget(config, context.providerStore.getConfig() ?? currentConfig)
    );
  } catch {
    return false;
  }
}

async function staleProviderProfileModelLookupResult(
  context: CommandContext,
  fallback: ProviderConfig,
): Promise<CommandExecutionResult<ProviderConfig>> {
  const currentConfig = await resolveProviderConfig(context);
  const { apiKey: _apiKey, ...currentConfigWithoutApiKey } = (currentConfig ?? {}) as ProviderConfig & {
    apiKey?: string;
  };
  return {
    ok: true,
    message: providerMemoryHostCopy(
      resolveProviderResponseLanguage(context),
      'connectionChangedWhileRefreshing',
    ),
    data: currentConfig ? currentConfigWithoutApiKey : fallback,
  };
}

function buildProviderDiagnosticsPatch(
  context: CommandContext,
  config: ProviderConfig,
  response: Record<string, unknown>,
): ProviderConfigView {
  const bootstrapProvider = context.getHostState().bootstrap.providerConfig;
  const protocol = normalizeProviderProtocol(
    (response.protocol as string | undefined) ?? config.protocol ?? DEFAULT_PROVIDER_PROTOCOL,
  );
  const configRecord = asRecord(config) ?? {};
  const protocolDiagnostic = asRecord(response.protocol_diagnostic);
  const modelTest = asRecord(response.model_test);
  const modelListing = asRecord(response.model_listing);
  const normalizedModelTest = toProviderModelTest(modelTest);
  const normalizedModelListing = toProviderModelListing(modelListing);
  const responseResolvedModel = toOptionalString(response.resolved_model);
  const resolvedModel =
    responseResolvedModel && evaluateProviderModelPolicy(responseResolvedModel, config).allowed
      ? responseResolvedModel
      : config.model;
  const taskBindingDiagnostics = hasOwn(response, 'task_binding_diagnostics')
    ? toTaskBindingDiagnostics(response.task_binding_diagnostics)
    : bootstrapProvider.taskBindingDiagnostics ?? [];
  const modelDiagnostics = hasOwn(response, 'model_diagnostics')
    ? toModelDiagnostics(response.model_diagnostics)
    : bootstrapProvider.modelDiagnostics ?? [];
  const responseModels = hasOwn(response, 'available_models')
    ? toStringArray(response.available_models)
    : [];
  const availableModels = filterProviderModelOptions(
    responseModels.length > 0
      ? responseModels
      : (bootstrapProvider.availableModels?.length
          ? bootstrapProvider.availableModels
          : config.availableModels ?? config.catalogModels ?? []),
    config,
    {
      retainModels: [config.model],
    },
  );
  const diagnostics = hasOwn(response, 'diagnostics')
    ? toStringArray(response.diagnostics)
    : bootstrapProvider.diagnostics ?? [];
  const warnings = hasOwn(response, 'warnings')
    ? toStringArray(response.warnings)
    : bootstrapProvider.warnings ?? [];
  const modelCapabilities =
    (hasOwn(response, 'model_capabilities') ? asRecord(response.model_capabilities) : undefined) ??
    bootstrapProvider.modelCapabilities ??
    config.modelCapabilities ??
    {};
  // Fail-closed: never persist/UI raw key-shaped strings from provider detail.
  const safeDetail = sanitizeProviderSurfaceDetail(response.detail) ?? '';

  return {
    ...bootstrapProvider,
    configured: toBoolean(response.configured) ?? true,
    name: (response.provider_name as string | undefined)?.trim() || config.name,
    baseUrl: (response.base_url as string | undefined)?.trim() || config.baseUrl,
    model: resolvedModel,
    protocol,
    protocolFamily: (response.protocol_family as string | undefined) ?? providerProtocolFamily(protocol),
    profileId:
      (response.profile_id as string | undefined)?.trim() ||
      (typeof configRecord.profileId === 'string' ? configRecord.profileId.trim() : undefined) ||
      (typeof configRecord.id === 'string' ? configRecord.id.trim() : undefined),
    profileLabel:
      (response.profile_label as string | undefined)?.trim() ||
      config.profileLabel ||
      config.name,
    profileMode:
      (response.profile_mode as string | undefined)?.trim() ||
      config.profileMode ||
      config.mode,
    credentialMode: (response.credential_mode as ProviderConfig['credentialMode'] | undefined) ?? config.credentialMode,
    workspaceSecretConfigured: toBoolean(response.workspace_secret_configured),
    apiKeyConfigured: toBoolean(response.api_key_supplied) ?? Boolean((config as { apiKey?: string }).apiKey),
    availableModels,
    resolvedModel,
    modelCapabilities: modelCapabilities as Record<string, CapabilityFlags>,
    protocolDiagnostic:
      protocolDiagnostic ??
      ({
        protocol,
        protocol_family: response.protocol_family,
        base_url: response.base_url ?? config.baseUrl,
        endpoint_hint: response.endpoint_hint,
        supported: response.supported,
        notes: diagnostics,
      } as Record<string, unknown>),
    taskBindingDiagnostics,
    modelDiagnostics,
    modelTest:
      normalizedModelTest ??
      ({
        ok: response.ok,
        detail: safeDetail,
        providerReachable: response.reachable ?? response.ok,
        provider_reachable: response.reachable ?? response.ok,
        modelSupported: response.model_supported,
        model_supported: response.model_supported,
        protocol,
        protocolFamily: response.protocol_family,
        protocol_family: response.protocol_family,
        resolvedModel,
        resolved_model: resolvedModel,
        taskBindingKey: toOptionalString(response.task_binding_key),
        task_binding_key: response.task_binding_key,
        taskBindingSupported: response.task_binding_supported,
        task_binding_supported: response.task_binding_supported,
        modelCapabilities: response.model_capabilities ?? {},
        model_capabilities: response.model_capabilities ?? {},
        diagnosticsSummary: safeDetail,
        diagnostics_summary: safeDetail,
      } as Record<string, unknown>),
    modelListing:
      normalizedModelListing ??
      ({
        ok: response.ok,
        detail: safeDetail,
        available_models: availableModels,
        resolvedModel,
        resolved_model: resolvedModel,
        listed: availableModels.length > 0,
        protocol,
        protocolFamily: response.protocol_family,
        protocol_family: response.protocol_family,
        modelCapabilities: response.model_capabilities ?? {},
        model_capabilities: response.model_capabilities ?? {},
        taskBindingKey: toOptionalString(response.task_binding_key),
        task_binding_key: response.task_binding_key,
        diagnosticsSummary: safeDetail,
        diagnostics_summary: safeDetail,
      } as Record<string, unknown>),
    diagnostics,
    warnings,
  };
}

async function switchActiveProfileCompat(
  context: CommandContext,
  profileId: string,
  reason: string,
): Promise<boolean> {
  const store = context.providerStore as typeof context.providerStore & {
    switchActiveProfile?: (profileId: string, reason: string) => Promise<boolean> | boolean;
    switchToProfile?: (profileId: string, reason?: string) => Promise<boolean> | boolean;
  };
  return Boolean(
    (await Promise.resolve(store.switchActiveProfile?.(profileId, reason))) ??
      (await Promise.resolve(store.switchToProfile?.(profileId, reason))),
  );
}

const profileActivationTails = new WeakMap<object, Promise<void>>();

async function withProfileActivationLock<T>(
  context: CommandContext,
  operation: () => Promise<T>,
): Promise<T> {
  const previous = profileActivationTails.get(context) ?? Promise.resolve();
  let releaseCurrent!: () => void;
  const current = new Promise<void>((resolve) => {
    releaseCurrent = resolve;
  });
  profileActivationTails.set(context, current);
  await previous.catch(() => undefined);

  try {
    return await operation();
  } finally {
    releaseCurrent();
    if (profileActivationTails.get(context) === current) {
      profileActivationTails.delete(context);
    }
  }
}

type ProfileSwitchPreparation = {
  previousProfileId?: string;
  targetModelPolicy?: ProviderModelPolicyEvaluation;
};

function prepareProfileSwitch(
  context: CommandContext,
  profileId: string,
): ProfileSwitchPreparation {
  const store = context.providerStore as typeof context.providerStore & {
    getProfileRegistrySnapshot?: () => { activeProfileId?: unknown; profiles?: unknown[] };
  };
  const snapshot = store.getProfileRegistrySnapshot?.();
  const profile = toRecordArray(snapshot?.profiles).find(
    (entry) => toOptionalString(entry.id) === profileId,
  );
  const model = toOptionalString(profile?.model);
  if (!model) {
    return { previousProfileId: toOptionalString(snapshot?.activeProfileId) };
  }
  return {
    previousProfileId: toOptionalString(snapshot?.activeProfileId),
    targetModelPolicy: evaluateProviderModelPolicy(model, {
      allowedModels: toStringArray(profile?.allowedModels),
      deniedModels: toStringArray(profile?.deniedModels),
    }),
  };
}

async function restorePreviousProfileIfStillCurrent(
  context: CommandContext,
  targetProfileId: string,
  previousProfileId: string | undefined,
): Promise<'restored' | 'newer_choice' | 'unavailable'> {
  if (!previousProfileId || previousProfileId === targetProfileId) {
    return 'unavailable';
  }
  if (currentActiveProfileId(context) !== targetProfileId) {
    return 'newer_choice';
  }

  const restored = await switchActiveProfileCompat(context, previousProfileId, 'policy_rejected');
  if (!restored) {
    return 'unavailable';
  }
  return currentActiveProfileId(context) === previousProfileId ? 'restored' : 'newer_choice';
}

type ProfileActivationOutcome =
  | { result: CommandExecutionResult }
  | { syncConfig: ProviderConfig };

async function activateProviderProfile(
  context: CommandContext,
  profileId: string,
  reason: string,
): Promise<ProfileActivationOutcome> {
  return withProfileActivationLock(context, async () => {
    const switchPreparation = prepareProfileSwitch(context, profileId);
    if (switchPreparation.targetModelPolicy && !switchPreparation.targetModelPolicy.allowed) {
      return {
        result: providerModelPolicyFailure(
          switchPreparation.targetModelPolicy,
          providerMemoryHostCopy(
            resolveProviderResponseLanguage(context),
            'providerModelPolicyKeptConnectionActive',
          ),
          resolveProviderResponseLanguage(context) ?? 'en-US',
        ),
      };
    }

    const switched = await switchActiveProfileCompat(context, profileId, reason);
    if (!switched) {
      return {
        result: {
          ok: false,
          message: providerMemoryHostCopy(
            resolveProviderResponseLanguage(context),
            'profileActivateFailed',
            { name: profileId },
          ),
        },
      };
    }

    const activeProfileId = currentActiveProfileId(context);
    if (activeProfileId !== undefined && activeProfileId !== profileId) {
      const currentConfig = await resolveProviderConfig(context);
      if (currentConfig) {
        return { result: await staleProviderProfileModelLookupResult(context, currentConfig) };
      }
      return {
        result: {
          ok: true,
          message: providerMemoryHostCopy(
            resolveProviderResponseLanguage(context),
            'connectionChangedWhileSwitching',
          ),
        },
      };
    }

    const activeConfig = await resolveProviderConfig(context);
    const { apiKey: _apiKey, ...activeConfigWithoutApiKey } = (activeConfig ?? {}) as ProviderConfig & {
      apiKey?: string;
    };
    const syncConfig: ProviderConfig = {
      ...activeConfigWithoutApiKey,
      profileId,
    };
    const activeModelPolicy = evaluateProviderModelPolicy(syncConfig.model, syncConfig);
    if (activeModelPolicy.allowed) {
      return { syncConfig };
    }

    const recovery = await restorePreviousProfileIfStillCurrent(
      context,
      profileId,
      switchPreparation.previousProfileId,
    );
    if (recovery === 'newer_choice') {
      return { result: await staleProviderProfileModelLookupResult(context, syncConfig) };
    }
    return {
      result: providerModelPolicyFailure(
        activeModelPolicy,
        recovery === 'restored'
          ? providerMemoryHostCopy(
              resolveProviderResponseLanguage(context),
              'providerModelPolicyRestoredPreviousConnection',
            )
          : providerMemoryHostCopy(
              resolveProviderResponseLanguage(context),
              'providerModelPolicySwitchIncomplete',
            ),
        resolveProviderResponseLanguage(context) ?? 'en-US',
      ),
    };
  });
}

export async function diagnoseProviderCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const checkGeneration = beginProviderCheck(context);
  const config = await resolveProviderConfig(context);
  if (!config) {
    return { ok: false, message: providerMemoryHostCopy(resolveProviderResponseLanguage(context), 'providerNotConfigured') };
  }

  const modelPolicy = evaluateProviderModelPolicy(config.model, config);
  if (!modelPolicy.allowed) {
    return providerModelPolicyFailure(
      modelPolicy,
      providerMemoryHostCopy(
        resolveProviderResponseLanguage(context),
        'providerModelPolicyNoDiagnostics',
      ),
      resolveProviderResponseLanguage(context) ?? 'en-US',
    );
  }

  if (!(await context.trustGuard.ensureTrusted('diagnose the provider'))) {
    return {
      ok: false,
      message: providerMemoryHostCopy(
        resolveProviderResponseLanguage(context),
        'trustRequiredDiagnoseProvider',
      ),
    };
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return {
      ok: false,
      message: sidecarStatusMessage(status, resolveProviderResponseLanguage(context) ?? 'en-US') ?? providerMemoryHostCopy(
        resolveProviderResponseLanguage(context),
        'sidecarUnavailableProviderDiagnostics',
      ),
    };
  }

  const apiKey = await resolveProviderApiKey(context, config);

  // Network boundary counter (P0): explicit diagnostics — never a hidden call.
  const diagnosticsRequestStartedAt = Date.now();
  const checkWorkspaceId = getRuntimeWorkspaceId(context);
  let response: Record<string, unknown>;
  try {
    response = await context.sidecarClient.postJson<Record<string, unknown>>(
      status.port,
      '/v1/providers/action',
      { op: 'test', ...buildProviderTestRequestBody(context, config, apiKey, resolveProviderResponseLanguage(context)) },
      { timeoutMs: SIDECAR_DEFAULTS.providerRequestTimeoutMs },
    );
  } finally {
    recordProviderHttpRequest(Date.now() - diagnosticsRequestStartedAt);
  }

  if (!await providerCheckIsCurrent(context, config, apiKey, checkWorkspaceId, checkGeneration)) {
    return staleProviderCheck(context);
  }
  const providerConfigPatch = buildProviderDiagnosticsPatch(context, config, response);
  await context.patchWorkbenchData({
    providerConfig: providerConfigPatch,
  });

  if (status.port) {
    const memoryResponse = await context.sidecarClient.getJson<Record<string, unknown>>(
      status.port,
      withWorkspaceQuery('/v1/learning/memory?view=summary', context),
    );
    const memoryRecord = (memoryResponse.memory as Record<string, unknown> | undefined) ?? {};
    if (!await providerCheckIsCurrent(context, config, apiKey, checkWorkspaceId, checkGeneration)) {
      return staleProviderCheck(context);
    }
    const providerDiagnostics = toProviderDiagnostics(memoryRecord.provider_diagnostics ?? memoryRecord.providerDiagnostics);
    await context.patchWorkbenchData({
      memory: {
        ...context.getHostState().bootstrap.memory,
        providerDiagnostics,
      },
    });
  }
  await context.workbench.syncState();

  return {
    ok: Boolean(response.ok ?? true),
    // Fail-closed: diagnose message must not carry key-shaped detail to toast/UI.
    message: sanitizeErrorSurfaceText(
      String(response.detail ?? providerMemoryHostCopy(
        resolveProviderResponseLanguage(context),
        'providerDiagnosticsComplete',
      )),
    ),
    data: response,
  };
}

export async function switchProviderProfileCommand(
  context: CommandContext,
  payload?: { profileId?: string; reason?: string },
): Promise<CommandExecutionResult> {
  const profileId = payload?.profileId?.trim();
  if (!profileId) {
    return {
      ok: false,
      message: providerMemoryHostCopy(
        resolveProviderResponseLanguage(context),
        'profileIdRequired',
      ),
    };
  }

  const reason = payload?.reason?.trim() || 'manual_switch';
  const activation = await activateProviderProfile(context, profileId, reason);
  if ('result' in activation) {
    return activation.result;
  }
  const syncConfig = activation.syncConfig;
  const store = context.providerStore as typeof context.providerStore & {
    syncWorkspaceProviderOverride?: (config: ProviderConfig | undefined) => Promise<void> | void;
    getApiKey?: () => Promise<string | undefined> | string | undefined;
    getLastTestResult?: (
      config?: ProviderConfig,
      scope?: { workspaceId?: string },
    ) => ProviderLastTestResult | undefined;
    saveConfig?: (config: ProviderConfig, apiKey?: string) => Promise<void> | void;
  };
  if (store.syncWorkspaceProviderOverride) {
    await store.syncWorkspaceProviderOverride(syncConfig);
  }

  const apiKey = await Promise.resolve(store.getApiKey?.());
  let finalConfig = syncConfig;
  let modelLookupMessage: string | undefined;
  let modelPatch: Partial<ProviderConfigView> = {};
  if (apiKey?.trim()) {
    const modelLookup = await fetchProviderModels(context, syncConfig, apiKey.trim(), {
      preferCache: true,
      backgroundRefresh: true,
    });
    if (!(await isCurrentProviderProfileModelLookup(context, syncConfig, apiKey.trim()))) {
      return staleProviderProfileModelLookupResult(context, syncConfig);
    }
    if (modelLookup) {
      modelLookupMessage = modelLookup.detail;
      const resolvedModel =
        modelLookup.resolvedModel && evaluateProviderModelPolicy(modelLookup.resolvedModel, syncConfig).allowed
          ? modelLookup.resolvedModel
          : syncConfig.model;
      const catalogConfig = {
        ...applyProviderModelCatalog(syncConfig, {
          resolvedModel,
          modelTokenLimits: modelLookup.modelTokenLimits,
        }),
        catalogModels: mergeCatalogModels(
          syncConfig.catalogModels,
          syncConfig.model,
          resolvedModel,
        ),
        availableModels: Array.from(
          new Set(
            [
              ...modelLookup.availableModels.map((entry) => entry.trim()).filter(Boolean),
              ...(syncConfig.availableModels ?? []).map((entry) => entry.trim()).filter(Boolean),
            ],
          ),
        ),
      };
      const needsCatalogSave =
        syncConfig.model !== catalogConfig.model ||
        syncConfig.contextWindowTokens !== catalogConfig.contextWindowTokens ||
        syncConfig.maxOutputTokens !== catalogConfig.maxOutputTokens ||
        JSON.stringify(syncConfig.catalogModels ?? []) !== JSON.stringify(catalogConfig.catalogModels ?? []) ||
        JSON.stringify(syncConfig.availableModels ?? []) !== JSON.stringify(catalogConfig.availableModels ?? []) ||
        JSON.stringify(syncConfig.modelTokenLimits ?? {}) !== JSON.stringify(catalogConfig.modelTokenLimits ?? {});
      if (needsCatalogSave) {
        finalConfig = catalogConfig;
        await Promise.resolve(store.saveConfig?.(finalConfig));
        const persistedConfig = await resolveProviderConfig(context);
        if (persistedConfig && !sameProviderModelLookupTarget(catalogConfig, persistedConfig)) {
          return staleProviderProfileModelLookupResult(context, catalogConfig);
        }
        finalConfig = persistedConfig ?? finalConfig;
        if (!(await isCurrentProviderProfileModelLookup(context, finalConfig, apiKey.trim()))) {
          return staleProviderProfileModelLookupResult(context, finalConfig);
        }
        if (store.syncWorkspaceProviderOverride) {
          await store.syncWorkspaceProviderOverride(finalConfig);
        }
      }
      modelPatch = {
        availableModels: modelLookup.availableModels,
        resolvedModel,
        modelListStatus: modelLookup.ok ? 'ready' : 'error',
        modelListDetail: modelLookup.detail,
        cacheFetchedAt: modelLookup.fetchedAt,
        cacheExpiresAt: modelLookup.expiresAt,
        cacheSource: modelLookup.source,
        modelErrorCategory: modelLookup.errorCategory,
        modelStatusCode: modelLookup.statusCode,
        modelRetryable: modelLookup.retryable,
      };
    }
  }

  if (apiKey?.trim() && !(await isCurrentProviderProfileModelLookup(context, finalConfig, apiKey.trim()))) {
    return staleProviderProfileModelLookupResult(context, finalConfig);
  }

  await context.patchWorkbenchData({
    providerConfig: {
      ...applyDerivedHostState(
        context.getHostState().bootstrap,
        finalConfig,
        context.getHostState().sidecar,
        context.getHostState().workspace,
        context.getSessionId(),
        Boolean(apiKey?.trim()),
      ).providerConfig,
      ...finalConfig,
      ...modelPatch,
      lastTestResult: store.getLastTestResult?.(finalConfig, {
        workspaceId: getRuntimeWorkspaceId(context),
      }),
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

  return {
    ok: true,
    message:
      modelLookupMessage ??
      providerMemoryHostCopy(
        resolveProviderResponseLanguage(context),
        'switchedToProfile',
        { name: profileId },
      ),
    data: finalConfig,
  };
}

export async function createProviderProfileFromDraftCommand(
  context: CommandContext,
  payload?: CreateProviderProfileFromDraftPayload,
): Promise<CommandExecutionResult<ProviderConfig>> {
  const input = (payload ?? {}) as CreateProviderProfileFromDraftPayload;
  const existing = await resolveProviderConfig(context);

  const rawProtocol = input.protocol ?? existing?.protocol;
  const protocol = normalizeProviderProtocol(rawProtocol) ?? (rawProtocol ? undefined : DEFAULT_PROVIDER_PROTOCOL);
  if (!protocol) {
    return {
      ok: false,
      message: providerMemoryHostCopy(
        resolveProviderResponseLanguage(context),
        'protocolRequiredBeforeSave',
      ),
    };
  }
  const name = resolveProviderName(input.name, existing?.name);
  const baseUrl = normalizeBaseUrl(input.baseUrl ?? existing?.baseUrl ?? '', protocol);
  const model = (input.model ?? existing?.model ?? '').trim();
  if (!baseUrl || !model) {
    return {
      ok: false,
      message: providerMemoryHostCopy(
        resolveProviderResponseLanguage(context),
        'baseUrlAndModelRequiredForProfile',
      ),
    };
  }
  const sameConnection =
    Boolean(existing) &&
    normalizeProviderProtocol(existing?.protocol) === protocol &&
    normalizeBaseUrl(existing?.baseUrl ?? '', normalizeProviderProtocol(existing?.protocol)) === baseUrl;
  const profileLabel = input.profileLabel?.trim() || name;
  const allowedModels = input.allowedModels ?? (sameConnection ? existing?.allowedModels ?? [] : []);
  const deniedModels = input.deniedModels ?? (sameConnection ? existing?.deniedModels ?? [] : []);
  const modelPolicy = evaluateProviderModelPolicy(model, { allowedModels, deniedModels });
  if (!modelPolicy.allowed) {
    return providerModelPolicyFailure(
      modelPolicy,
      providerMemoryHostCopy(
        resolveProviderResponseLanguage(context),
        'providerModelPolicyNoNewConnection',
      ),
      resolveProviderResponseLanguage(context) ?? 'en-US',
    );
  }
  const fallbackApiKey =
    existing && sameConnection
      ? await resolveProviderApiKey(context, existing as ProviderConfig & { apiKey?: string })
      : undefined;
  const copiedApiKey = toOptionalString(input.apiKey) ?? fallbackApiKey;
  const credentialMode =
    input.credentialMode ??
    existing?.credentialMode ??
    defaultProviderCredentialMode(context.getHostState().workspace);
  const capabilities: CapabilityFlags = {
    ...defaultCapabilitiesForProtocol(protocol),
    ...(sameConnection ? existing?.capabilities ?? {} : {}),
    ...(input.capabilities ?? {}),
  };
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
  const hasEmbeddingModel = hasOwn(input, 'embeddingModel');
  const hasCacheTtlSeconds = hasOwn(input, 'cacheTtlSeconds');
  const config: ProviderConfig = {
    name,
    label: profileLabel,
    profileLabel,
    baseUrl,
    model,
    protocol,
    connectionType: input.connectionType ?? (sameConnection ? existing?.connectionType : undefined),
    apiKeyRef: createProviderApiKeyRef(),
    mode: input.mode ?? (sameConnection ? existing?.mode : 'direct'),
    credentialMode,
    ignoreSystemProxy:
      typeof input.ignoreSystemProxy === 'boolean'
        ? input.ignoreSystemProxy
        : Boolean(existing?.ignoreSystemProxy),
    capabilities,
    requestDefaults: normalizeProviderRequestDefaults(
      {
        name,
        baseUrl,
        model,
        protocol,
        capabilities,
        modelCapabilities: sameConnection ? existing?.modelCapabilities?.[model] : undefined,
      },
      requestDefaultsInput,
    ),
    // Same precedence as the webview save: explicit draft intent, then wire
    // markers in the submitted defaults, then the stored intent — but only on
    // the same connection.
    thinkingConfig:
      hasOwn(input, 'thinkingConfig') && input.thinkingConfig === null
        ? undefined
        : normalizeProviderThinkingConfig(input.thinkingConfig, protocol) ??
          normalizeProviderThinkingConfig(requestDefaultsInput, protocol) ??
          (hasOwn(input, 'requestDefaults')
            ? undefined
            : sameConnection
              ? existing?.thinkingConfig
              : undefined),
    availableModels: sameConnection ? existing?.availableModels ?? [] : [],
    catalogModels: mergeCatalogModels(
      input.catalogModels,
      sameConnection ? existing?.catalogModels ?? [] : [],
      sameConnection ? existing?.model : undefined,
      model,
    ),
    allowedModels,
    deniedModels,
    modelAliases: sameConnection ? existing?.modelAliases ?? {} : {},
    modelCapabilities: sameConnection ? existing?.modelCapabilities ?? {} : {},
    modelTokenLimits: tokenState.modelTokenLimits,
    taskBindings: sameConnection ? existing?.taskBindings ?? {} : {},
    contextWindowTokens: tokenState.contextWindowTokens,
    maxOutputTokens: tokenState.maxOutputTokens,
    embeddingModel: hasEmbeddingModel
      ? (typeof input.embeddingModel === 'string' && input.embeddingModel.trim()
          ? input.embeddingModel.trim()
          : undefined)
      : sameConnection
        ? existing?.embeddingModel
        : undefined,
    catalogSource:
      input.catalogSource ?? (sameConnection ? existing?.catalogSource : undefined) ?? 'provider_live',
    cacheTtlSeconds: hasCacheTtlSeconds
      ? (typeof input.cacheTtlSeconds === 'number' &&
        Number.isFinite(input.cacheTtlSeconds) &&
        input.cacheTtlSeconds > 0
          ? Math.round(input.cacheTtlSeconds)
          : undefined)
      : sameConnection
        ? existing?.cacheTtlSeconds
        : undefined,
  };

  const store = context.providerStore as typeof context.providerStore & {
    createProfileFromConfig?: (
      config: ProviderConfig,
      apiKey?: string,
      reason?: string,
    ) => Promise<ProviderConfig | undefined>;
    getApiKey?: () => Promise<string | undefined> | string | undefined;
    getLastTestResult?: (
      config?: ProviderConfig,
      scope?: { workspaceId?: string },
    ) => ProviderLastTestResult | undefined;
  };
  const createdConfig = await store.createProfileFromConfig?.(
    config,
    copiedApiKey,
    input.reason?.trim() || 'manual_create_from_draft',
  );
  if (!createdConfig) {
    return {
      ok: false,
      message: providerMemoryHostCopy(
        resolveProviderResponseLanguage(context),
        'draftSaveAsProfileFailed',
      ),
    };
  }

  const hasApiKey = Boolean((await Promise.resolve(store.getApiKey?.()))?.trim());
  await context.patchWorkbenchData({
    providerConfig: {
      ...applyDerivedHostState(
        context.getHostState().bootstrap,
        createdConfig,
        context.getHostState().sidecar,
        context.getHostState().workspace,
        context.getSessionId(),
        hasApiKey,
      ).providerConfig,
      ...createdConfig,
      lastTestResult: store.getLastTestResult?.(createdConfig, {
        workspaceId: getRuntimeWorkspaceId(context),
      }),
    },
    connection: {
      ...context.getHostState().bootstrap.connection,
      provider: {
        ...context.getHostState().bootstrap.connection.provider,
        ...providerConnectionPatch(createdConfig),
      },
    },
  });
  await context.workbench.syncState();

  return {
    ok: true,
    message: providerMemoryHostCopy(
      resolveProviderResponseLanguage(context),
      'draftSavedAsProfile',
      { name: createdConfig.profileLabel ?? createdConfig.name },
    ),
    data: createdConfig,
  };
}

export async function createProviderProfileFromTemplateCommand(
  context: CommandContext,
  payload?: { templateIndex?: number; templateLabel?: string; skipPicker?: boolean; apiKey?: string },
): Promise<CommandExecutionResult> {
  const language = resolveProviderResponseLanguage(context);
  const templateItems = PROVIDER_PROFILE_TEMPLATES.map((template, templateIndex) => ({
    label: template.label,
    description: providerMemoryHostCopy(language, 'providerTemplateDescription'),
    detail: providerMemoryHostCopy(language, 'providerTemplateDetail'),
    templateIndex,
  }));

  const directTemplate =
    typeof payload?.templateIndex === 'number'
      ? templateItems.find((item) => item.templateIndex === payload.templateIndex)
      : payload?.templateLabel?.trim()
        ? templateItems.find((item) => item.label === payload.templateLabel?.trim())
        : undefined;
  const picked =
    directTemplate && payload?.skipPicker
       ? directTemplate
       : await vscode.window.showQuickPick(templateItems, {
          title: providerMemoryHostCopy(language, 'chooseProviderTemplateTitle'),
          placeHolder: providerMemoryHostCopy(language, 'chooseProviderTemplatePlaceholder'),
          canPickMany: false,
          ignoreFocusOut: true,
        });
  if (!picked) {
    return { ok: false, cancelled: true };
  }

  const useWebviewKeyEntry = Boolean(directTemplate && payload?.skipPicker && payload.apiKey === undefined);
  const apiKey =
    payload?.apiKey ??
    (useWebviewKeyEntry
      ? ''
      : await vscode.window.showInputBox({
          title: providerMemoryHostCopy(language, 'addApiKeyForTemplateTitle', { name: picked.label }),
          prompt: providerMemoryHostCopy(language, 'pasteApiKeyPrompt'),
          password: true,
          ignoreFocusOut: true,
        }));
  if (apiKey === undefined) {
    return { ok: false, cancelled: true };
  }

  const store = context.providerStore as typeof context.providerStore & {
    createProfileFromTemplate?: (templateIndex: number, apiKey?: string) => Promise<ProviderConfig | undefined>;
    createFromTemplate?: (templateIndex: number, apiKey?: string) => Promise<ProviderConfig | undefined>;
    syncWorkspaceProviderOverride?: (config: ProviderConfig | undefined) => Promise<void> | void;
    getApiKey?: () => Promise<string | undefined> | string | undefined;
  };
  const createdProfile =
    (await store.createProfileFromTemplate?.(picked.templateIndex, apiKey)) ??
    (await store.createFromTemplate?.(picked.templateIndex, apiKey));
  if (!createdProfile) {
    return {
      ok: false,
      message: providerMemoryHostCopy(language, 'templateProfileCreateFailed'),
    };
  }

  const profileId = resolveProfileIdentifier(createdProfile) ?? `template-${picked.templateIndex}`;
  const switched = await switchActiveProfileCompat(context, profileId, 'template_create');
  if (!switched) {
    return { ok: false, message: providerMemoryHostCopy(language, 'templateActivateFailed') };
  }

  const activeConfig = await resolveProviderConfig(context);
  const sourceConfig = activeConfig ?? createdProfile;
  const { apiKey: _apiKey, ...sourceConfigWithoutApiKey } = (sourceConfig ?? {}) as ProviderConfig & {
    apiKey?: string;
  };
  const syncConfig: ProviderConfig = {
    ...sourceConfigWithoutApiKey,
    profileId,
    profileLabel: (createdProfile as { label?: string }).label ?? createdProfile.name,
    profileMode: (createdProfile as { mode?: string }).mode,
  };
  if (store.syncWorkspaceProviderOverride) {
    await store.syncWorkspaceProviderOverride(syncConfig);
  }

  await context.patchWorkbenchData({
    providerConfig: {
      ...applyDerivedHostState(
        context.getHostState().bootstrap,
        syncConfig,
        context.getHostState().sidecar,
        context.getHostState().workspace,
        context.getSessionId(),
        Boolean((await Promise.resolve(store.getApiKey?.()))?.trim()),
      ).providerConfig,
      ...syncConfig,
    },
  });
  await context.workbench.syncState();

  return {
    ok: true,
    message: providerMemoryHostCopy(
      resolveProviderResponseLanguage(context),
      'createdProfileFromTemplate',
      { name: picked.label },
    ),
    data: syncConfig,
    ui: !apiKey?.trim() && directTemplate && payload?.skipPicker
      ? { focusProviderApiKey: true }
      : undefined,
  };
}

/**
 * Zero-config trial: start the bundled loopback practice service, derive a
 * profile from the local-compatible template, activate it, and verify the
 * connection so the composer unblocks without the learner ever pasting a key.
 */
export async function startProviderTrialCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const language = resolveProviderResponseLanguage(context);
  let trialBaseUrl: string;
  let trialApiKey: string;
  try {
    const server = await ensureTrialProviderServer();
    trialBaseUrl = server.baseUrl;
    trialApiKey = server.secretApiKey;
  } catch (error) {
    return {
      ok: false,
      message: providerMemoryHostCopy(language, 'localPracticeStartFailed', {
        error: error instanceof Error ? error.message : String(error),
      }),
    };
  }

  const store = context.providerStore as typeof context.providerStore & {
    createProfileFromTemplate?: (
      templateIndex: number,
      apiKey?: string,
      overrides?: {
        label: string;
        baseUrl: string;
        model: string;
        apiKeyRef: string;
        catalogSource: 'provider_live' | 'cached' | 'manual';
        availableModels: string[];
        catalogModels?: string[];
        modelAliases: Record<string, string>;
      },
    ) => Promise<ProviderConfig | undefined>;
    syncWorkspaceProviderOverride?: (config: ProviderConfig | undefined) => Promise<void> | void;
    getApiKey?: () => Promise<string | undefined> | string | undefined;
  };
  const createdProfile = await store.createProfileFromTemplate?.(
    TRIAL_PROVIDER_TEMPLATE_INDEX,
    trialApiKey,
    {
      label: providerMemoryHostCopy(language, 'practiceProfileLabel'),
      baseUrl: trialBaseUrl,
      model: TRIAL_PROVIDER_MODEL_ID,
      catalogSource: 'manual',
      availableModels: [TRIAL_PROVIDER_MODEL_ID],
      catalogModels: [TRIAL_PROVIDER_MODEL_ID],
      modelAliases: {
        'coach-fast': TRIAL_PROVIDER_MODEL_ID,
        'coach-deep': TRIAL_PROVIDER_MODEL_ID,
      },
    },
  );
  if (!createdProfile) {
    return {
      ok: false,
      message: providerMemoryHostCopy(language, 'localPracticeProfileFailed'),
    };
  }

  const profileId = resolveProfileIdentifier(createdProfile) ?? 'trainer-practice-local';
  const switched = await switchActiveProfileCompat(context, profileId, 'zero_config_trial');
  if (!switched) {
    return {
      ok: false,
      message: providerMemoryHostCopy(language, 'localPracticeActivateFailed'),
    };
  }

  const activeConfig = await resolveProviderConfig(context);
  const sourceConfig = activeConfig ?? createdProfile;
  if (store.syncWorkspaceProviderOverride) {
    await store.syncWorkspaceProviderOverride(sourceConfig);
  }
  await context.patchWorkbenchData({
    providerConfig: {
      ...applyDerivedHostState(
        context.getHostState().bootstrap,
        sourceConfig,
        context.getHostState().sidecar,
        context.getHostState().workspace,
        context.getSessionId(),
        Boolean((await Promise.resolve(store.getApiKey?.()))?.trim()),
      ).providerConfig,
      ...sourceConfig,
    },
  });

  const verification = await testProviderCommand(context, {});
  await context.workbench.syncState();

  return {
    ok: verification.ok,
    message: verification.ok
      ? providerMemoryHostCopy(language, 'practiceModeReady', { url: trialBaseUrl })
      : providerMemoryHostCopy(language, 'practiceModeTestFailed', {
        url: trialBaseUrl,
        error: String(verification.message),
      }),
    data: { profileId, trialBaseUrl, verification: verification.data },
  };
}

async function prompt(
  title: string,
  value: string,
  password = false,
  promptText?: string,
): Promise<string | undefined> {
  return vscode.window.showInputBox({
    title,
    value,
    password,
    ignoreFocusOut: true,
    prompt: promptText ?? title,
  });
}

async function promptCapabilities(
  existing: CapabilityFlags | undefined,
  title: string,
  _protocol: string = DEFAULT_PROVIDER_PROTOCOL,
): Promise<CapabilityFlags | undefined> {
  // Fail-closed: do not seed protocol-default chips as ready. Only pre-pick
  // previously saved capabilities; readiness itself stays last-test-only.
  const defaults: CapabilityFlags = existing ?? {
    chat: false,
    responses: false,
    vision: false,
    embeddings: false,
    tools: false,
    jsonSchema: false,
    structuredOutput: false,
    streaming: false,
  };

  const items = capabilityOrder.map((capability) => ({
    label: capability,
    picked: Boolean(defaults[capability]),
  }));

  const picked = await vscode.window.showQuickPick(items, {
    title,
    canPickMany: true,
    ignoreFocusOut: true,
  });

  if (!picked) {
    return undefined;
  }

  const selected = new Set(picked.map((item) => item.label as keyof CapabilityFlags));
  return capabilityOrder.reduce(
    (accumulator, capability) => {
      accumulator[capability] = selected.has(capability);
      return accumulator;
    },
    {} as CapabilityFlags,
  );
}

function normalizeBaseUrl(baseUrl: string, protocol?: ProviderProtocol): string {
  // Delegate to the shared protocol-aware canonicalizer so a draft test and
  // the saved connection see the same base URL (paste-full endpoints like
  // "…/v1/chat/completions" collapse to the service root).
  return normalizeProviderBaseUrl(baseUrl, protocol ?? DEFAULT_PROVIDER_PROTOCOL);
}

function isLocalDraftService(baseUrl: string | undefined): boolean {
  return providerBaseUrlIsLocalService(baseUrl);
}

function formatProviderTestMessage(
  response: ProviderTestResponse,
  fallbackName: string,
  language: ComposerLanguage | undefined,
): string {
  const providerName = response.provider_name?.trim() || fallbackName;
  const detailRaw = response.detail?.trim();
  // Pattern-match on raw detail for routing; never embed unsanitized detail in output.
  const detail = detailRaw ? sanitizeErrorSurfaceText(detailRaw) : undefined;
  const copy = (key: ProviderHostCopyKey) => providerHostCopy(language, key, { name: providerName });

  if (response.status === 'connected' || response.success) {
    // One short sentence only: toasts render on a single line, so any appended
    // probe detail ("… 虽然 …") is cut mid-sentence. The Settings panel already
    // carries the full readiness state.
    return sanitizeErrorSurfaceText(copy('testConnected'));
  }

  if (response.status === 'missing_api_key' || response.status === 'scaffold') {
    return copy('testMissingKey');
  }

  if (response.error_category === 'sidecar_unavailable') {
    return detail ?? copy('testCheckInterrupted');
  }

  if (response.status === 'incomplete' || response.configured === false) {
    return detail ?? copy('testIncomplete');
  }

  if (
    response.status === 'empty_response' ||
    response.error_category === 'empty_response' ||
    (detailRaw && /empty content|empty response|reply was unusable/i.test(detailRaw))
  ) {
    return sanitizeErrorSurfaceText(`${copy('testEmptyReply')} ${detail ?? ''}`.trim());
  }

  if (detail && response.reachable) {
    return sanitizeErrorSurfaceText(`${copy('testRespondedUnusable')} ${detail}`);
  }

  if (detail) {
    return sanitizeErrorSurfaceText(`${copy('testUnreachable')} ${detail}`);
  }

  return sanitizeErrorSurfaceText(`${copy('testUnreachable')} ${copy('testUnreachableAdvice')}`);
}
