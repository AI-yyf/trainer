import {
  defaultCapabilitiesForProtocol,
  normalizeProviderProtocol,
  providerProtocolFamily,
} from '../../../../shared/src/providerProtocols';
import { normalizeProviderRequestDefaults } from '../../../../shared/src/providerRequestDefaults';
import { providerBaseUrlIsLocalService } from '../../../../shared/src/providerStatus';
import { normalizeProviderThinkingConfig } from '../../../../shared/src/providerThinking';
import { asRecord, asString, hasOwn } from '../../../../shared/src/snapshotMapper';
import type { CommandContext } from '../../core/commandContext';
import type { CapabilityFlags, ProviderConfig } from '../../core/types';
import { sameProviderVendorHost } from '../../provider/providerConfigStore';
import { defaultProviderCredentialMode } from '../../provider/providerProfileRegistry';
import { providerMemoryHostCopy } from '../providerMemoryHostCopy';
import { resolveProviderResponseLanguage } from './lookupConfigHelpers';
import { normalizeBaseUrl } from './modelPolicy';
import { asStringArray } from './profileNormalizers';
import type { DraftProviderModelLookup, ProviderModelLookupResult } from './typesAndState';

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

export async function resolveDraftProviderModelLookup(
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

export function draftModelListing(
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
