import {
  normalizeProviderProtocol,
  providerProtocolFamily,
} from '../../../../shared/src/providerProtocols';
import { providerBaseUrlIsLocalService } from '../../../../shared/src/providerStatus';
import type { ComposerLanguage } from '../../../../shared/src/types';
import type { CommandContext } from '../../core/commandContext';
import type { CommandExecutionResult, ProviderConfig } from '../../core/types';
import { resolveProviderHostLanguage } from '../providerHostCopy';
import { providerMemoryHostCopy } from '../providerMemoryHostCopy';
import { getRuntimeWorkspaceId } from '../workspaceContext';
import { providerModelLookupTarget, sameProviderModelLookupTarget } from './modelPolicy';
import { activeProviderModelLookupGenerations, draftModelLookupGenerations } from './typesAndState';
import { createHash } from 'node:crypto';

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

export function nextActiveProviderModelLookupGeneration(context: CommandContext): number {
  const next = (activeProviderModelLookupGenerations.get(context) ?? 0) + 1;
  activeProviderModelLookupGenerations.set(context, next);
  return next;
}

export function activeProviderModelLookupGeneration(context: CommandContext): number {
  return activeProviderModelLookupGenerations.get(context) ?? 0;
}

export async function isCurrentProviderModelLookup(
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

export function sameCurrentProviderConfig(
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

export function nextDraftModelLookupGeneration(context: CommandContext): number {
  const next = (draftModelLookupGenerations.get(context) ?? 0) + 1;
  draftModelLookupGenerations.set(context, next);
  return next;
}

export function isLatestDraftModelLookup(context: CommandContext, generation: number): boolean {
  return draftModelLookupGenerations.get(context) === generation;
}

export function staleModelLookupResult(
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

export function providerModelLookupRequestKey(config: ProviderConfig, apiKey: string): string {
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

export function providerModelsRequestBody(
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


export function isHardBlockingProviderError(category?: string): boolean {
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

export function storedLastTestResult(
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
