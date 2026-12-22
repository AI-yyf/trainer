import { sanitizeErrorSurfaceText } from '../../../../shared/src/errorSurfaceSanitizer';
import {
  evaluateProviderModelPolicy,
  filterProviderModelOptions,
  type ProviderModelPolicyEvaluation,
} from '../../../../shared/src/providerModelPolicy';
import {
  applyProviderModelCatalog,
  providerModelTokenLimitsKey,
} from '../../../../shared/src/providerModelTokenLimits';
import {
  defaultCapabilitiesForProtocol,
  normalizeProviderBaseUrl,
  normalizeProviderProtocol,
} from '../../../../shared/src/providerProtocols';
import type { ComposerLanguage } from '../../../../shared/src/types';
import type { CapabilityFlags, CommandExecutionResult, ProviderConfig } from '../../core/types';
import { providerMemoryHostCopy } from '../providerMemoryHostCopy';
import type { ProviderModelLookupResult } from './typesAndState';

/**
 * The learner-facing base sentence of a model-policy rejection.
 *
 * The wording is the shipped English text, localized per locale; `{model}` is
 * the model the policy rejected. The language argument is last so existing
 * callers stay valid.
 */
export function providerModelPolicyMessage(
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

export function applyProviderModelPolicyToLookup(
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

export function mergeAvailableModels(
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

function mergeCatalogModelCapabilities(
  existing: ProviderConfig['modelCapabilities'],
  incoming: Record<string, Partial<CapabilityFlags>> | undefined,
  protocol: ProviderConfig['protocol'],
): ProviderConfig['modelCapabilities'] {
  if (!incoming || Object.keys(incoming).length === 0) {
    return existing;
  }
  const baseDefaults = defaultCapabilitiesForProtocol(normalizeProviderProtocol(protocol));
  const merged: Record<string, CapabilityFlags> = { ...(existing ?? {}) };
  for (const [rawModel, rawFlags] of Object.entries(incoming)) {
    const model = rawModel.trim();
    if (!model || !rawFlags || typeof rawFlags !== 'object') {
      continue;
    }
    const prior = merged[model];
    const next: CapabilityFlags = prior ? { ...prior } : { ...baseDefaults };
    if (rawFlags.vision === true) {
      next.vision = true;
    }
    if (rawFlags.tools === true) {
      next.tools = true;
    }
    if (rawFlags.thinking === true) {
      next.thinking = true;
    }
    merged[model] = next;
  }
  return merged;
}

export function applyModelLookupToProviderConfig(
  config: ProviderConfig,
  lookup: Pick<
    ProviderModelLookupResult,
    'ok' | 'availableModels' | 'resolvedModel' | 'modelTokenLimits' | 'modelCapabilities'
  >,
): ProviderConfig {
  const resolvedModel = allowedResolvedModel(config, lookup.resolvedModel) ?? config.model;
  const nextCatalogConfig = applyProviderModelCatalog(config, {
    resolvedModel,
    modelTokenLimits: lookup.modelTokenLimits,
  });

  return {
    ...nextCatalogConfig,
    modelCapabilities: mergeCatalogModelCapabilities(
      config.modelCapabilities,
      lookup.modelCapabilities,
      config.protocol,
    ),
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

export function providerCatalogConfigDiffers(left: ProviderConfig, right: ProviderConfig): boolean {
  return (
    left.model !== right.model ||
    left.contextWindowTokens !== right.contextWindowTokens ||
    left.maxOutputTokens !== right.maxOutputTokens ||
    providerModelTokenLimitsKey(left.modelTokenLimits) !== providerModelTokenLimitsKey(right.modelTokenLimits) ||
    JSON.stringify(left.modelCapabilities ?? {}) !== JSON.stringify(right.modelCapabilities ?? {}) ||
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

export function providerModelLookupTarget(config: ProviderConfig): ProviderModelLookupTarget {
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

export function normalizeBaseUrl(
  baseUrl: string,
  protocol: ProviderConfig['protocol'] = 'openai_chat_completions_compatible',
): string {
  // Shared canonicalizer: draft tests and saved connections must agree on the
  // base URL (paste-full endpoints collapse to the service root).
  return normalizeProviderBaseUrl(baseUrl, protocol);
}
