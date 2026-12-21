import {
  normalizeProviderProtocol,
  providerProtocolFamily,
} from '../../../../shared/src/providerProtocols';
import { providerBaseUrlIsLocalService } from '../../../../shared/src/providerStatus';
import { hasOwn } from '../../../../shared/src/snapshotMapper';
import type { CommandContext } from '../../core/commandContext';
import type { CommandExecutionResult, ProviderConfig } from '../../core/types';
import { applyDerivedHostState } from '../../core/workbenchData';
import { providerMemoryHostCopy } from '../providerMemoryHostCopy';
import { draftModelListing, resolveDraftProviderModelLookup } from './draftModelDiscovery';
import { fetchProviderModels } from './fetchProviderModels';
import {
  activeProviderModelLookupGeneration,
  isCurrentProviderModelLookup,
  isLatestDraftModelLookup,
  nextActiveProviderModelLookupGeneration,
  nextDraftModelLookupGeneration,
  resolveProviderResponseLanguage,
  sameCurrentProviderConfig,
  staleModelLookupResult,
  storedLastTestResult,
} from './lookupConfigHelpers';
import { applyModelLookupToProviderConfig, providerCatalogConfigDiffers } from './modelPolicy';
import type { RefreshProviderModelsPayload } from './typesAndState';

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
