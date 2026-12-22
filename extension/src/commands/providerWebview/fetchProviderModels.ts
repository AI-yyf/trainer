import { sanitizeErrorSurfaceText } from '../../../../shared/src/errorSurfaceSanitizer';
import {
  evaluateProviderModelPolicy,
  filterProviderModelOptions,
} from '../../../../shared/src/providerModelPolicy';
import {
  applyProviderModelCatalog,
  normalizeProviderModelTokenLimits,
} from '../../../../shared/src/providerModelTokenLimits';
import type { ComposerLanguage } from '../../../../shared/src/types';
import type { CommandContext } from '../../core/commandContext';
import { SIDECAR_DEFAULTS } from '../../core/constants';
import { recordModelCatalogRequest } from '../../core/runtimeMetrics';
import { sidecarStatusMessage } from '../../core/sidecarStatusCopy';
import type { ProviderConfig } from '../../core/types';
import { applyDerivedHostState } from '../../core/workbenchData';
import { providerMemoryHostCopy } from '../providerMemoryHostCopy';
import {
  activeProviderModelLookupGeneration,
  isCurrentProviderModelLookup,
  providerModelLookupRequestKey,
  providerModelsRequestBody,
  resolveProviderResponseLanguage,
  storedLastTestResult,
} from './lookupConfigHelpers';
import {
  applyModelLookupToProviderConfig,
  applyProviderModelPolicyToLookup,
  providerCatalogConfigDiffers,
  providerModelPolicyMessage,
} from './modelPolicy';
import { reconcileProviderSuccessState } from './saveVerification';
import {
  inflightModelLookups,
  type ProviderModelLookupResult,
  type ProviderModelsResponse,
} from './typesAndState';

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
        '/v1/providers/action',
        { op: 'models', ...providerModelsRequestBody(context, config, apiKey, options?.responseLanguage) },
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
      const rawModelCapabilities = response.model_capabilities ?? response.modelCapabilities;
      const modelCapabilities =
        rawModelCapabilities && typeof rawModelCapabilities === 'object' && !Array.isArray(rawModelCapabilities)
          ? rawModelCapabilities
          : undefined;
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
        modelCapabilities,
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
