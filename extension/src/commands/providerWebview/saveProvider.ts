import { normalizeProviderConnectionType } from '../../../../shared/src/providerGateway';
import { evaluateProviderModelPolicy } from '../../../../shared/src/providerModelPolicy';
import { resolveProviderModelTokenState } from '../../../../shared/src/providerModelTokenLimits';
import {
  defaultCapabilitiesForProtocol,
  normalizeProviderProtocol,
  OPENAI_COMPATIBLE_PROTOCOL,
} from '../../../../shared/src/providerProtocols';
import { normalizeProviderRequestDefaults } from '../../../../shared/src/providerRequestDefaults';
import { providerBaseUrlIsLocalService } from '../../../../shared/src/providerStatus';
import { normalizeProviderThinkingConfig } from '../../../../shared/src/providerThinking';
import { hasOwn } from '../../../../shared/src/snapshotMapper';
import type { CommandContext } from '../../core/commandContext';
import type { CapabilityFlags, CommandExecutionResult, ProviderConfig } from '../../core/types';
import { applyDerivedHostState } from '../../core/workbenchData';
import { resolveProviderApiKeyRef, sameProviderVendorHost } from '../../provider/providerConfigStore';
import { defaultProviderCredentialMode } from '../../provider/providerProfileRegistry';
import { promoteMatchingDraftProviderState } from '../providerDraftPromotion';
import { providerHostCopy } from '../providerHostCopy';
import { providerMemoryHostCopy } from '../providerMemoryHostCopy';
import { getRuntimeWorkspaceId } from '../workspaceContext';
import { fetchProviderModels } from './fetchProviderModels';
import {
  nextActiveProviderModelLookupGeneration,
  preferPersistedProviderConfig,
  resolveProviderResponseLanguage,
  storedLastTestResult,
} from './lookupConfigHelpers';
import {
  mergeAvailableModels,
  mergeCatalogModels,
  normalizeBaseUrl,
  providerModelPolicyFailure,
} from './modelPolicy';
import { finalizeSavedProviderConnection } from './saveVerification';
import {
  runExclusiveProviderConfiguration,
  trackSaveVerificationForTests,
  type SaveProviderPayload,
} from './typesAndState';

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
