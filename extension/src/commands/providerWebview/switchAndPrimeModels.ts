import { applyOfficialProfileOnModelSwitch } from '../../../../shared/src/officialModelProfile';
import { evaluateProviderModelPolicy } from '../../../../shared/src/providerModelPolicy';
import { resolveProviderModelTokenState } from '../../../../shared/src/providerModelTokenLimits';
import { normalizeProviderProtocol } from '../../../../shared/src/providerProtocols';
import { providerBaseUrlIsLocalService } from '../../../../shared/src/providerStatus';
import { normalizeProviderThinkingConfig } from '../../../../shared/src/providerThinking';
import type { CommandContext } from '../../core/commandContext';
import type { CommandExecutionResult, ProviderConfig } from '../../core/types';
import { applyDerivedHostState } from '../../core/workbenchData';
import { providerHostCopy } from '../providerHostCopy';
import { providerMemoryHostCopy } from '../providerMemoryHostCopy';
import { fetchProviderModels } from './fetchProviderModels';
import {
  activeProviderModelLookupGeneration,
  isCurrentProviderModelLookup,
  nextActiveProviderModelLookupGeneration,
  providerConnectionPatch,
  resolveProviderResponseLanguage,
  storedLastTestResult,
} from './lookupConfigHelpers';
import {
  applyModelLookupToProviderConfig,
  mergeAvailableModels,
  mergeCatalogModels,
  normalizeBaseUrl,
  providerCatalogConfigDiffers,
  providerModelPolicyFailure,
} from './modelPolicy';
import {
  activeProfileIdOf,
  isLatestProviderModelSwitch,
  nextProviderModelSwitchGeneration,
  runExclusiveProviderConfiguration,
  type SwitchProviderModelPayload,
} from './typesAndState';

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
    const profileSwitched = applyOfficialProfileOnModelSwitch(committedBaseConfig, model);
    const nextConfig: ProviderConfig = {
      ...profileSwitched,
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
      profileSwitched.thinkingConfig,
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
