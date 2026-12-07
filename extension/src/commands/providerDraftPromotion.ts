import { createHash } from 'node:crypto';

import type { CommandContext } from '../core/commandContext';
import type { ProviderConfig, ProviderLastTestResult } from '../core/types';
import { normalizeProviderModelTokenLimits } from '../../../shared/src/providerModelTokenLimits';
import { normalizeProviderBaseUrl, normalizeProviderProtocol } from '../../../shared/src/providerProtocols';
import { asRecord, asString, asStringArray } from '../../../shared/src/snapshotMapper';

const DRAFT_TEST_RESULT_TTL_MS = 15 * 60 * 1000;
const DRAFT_TEST_CACHE_SYMBOL = Symbol.for('trainer.draftProviderTestResults.v1');

type DraftTestBucket = Map<string, { expiresAt: number; result: ProviderLastTestResult }>;

function draftTestStore(): WeakMap<CommandContext, DraftTestBucket> {
  const host = globalThis as Record<symbol, unknown>;
  let store = host[DRAFT_TEST_CACHE_SYMBOL] as WeakMap<CommandContext, DraftTestBucket> | undefined;
  if (!store) {
    store = new WeakMap<CommandContext, DraftTestBucket>();
    host[DRAFT_TEST_CACHE_SYMBOL] = store;
  }
  return store;
}

function draftProviderTestKey(
  workspaceId: string | undefined,
  config: Pick<ProviderConfig, 'protocol' | 'baseUrl' | 'model'>,
  apiKey: string | undefined,
): string {
  const protocol = normalizeProviderProtocol(config.protocol) ?? '';
  const baseUrl = normalizeProviderBaseUrl(config.baseUrl, protocol || undefined);
  return createHash('sha256')
    .update([workspaceId ?? '', protocol, baseUrl, config.model.trim().toLowerCase(), (apiKey ?? '').trim()].join('\0'))
    .digest('hex');
}

export function rememberDraftProviderTestResult(
  context: CommandContext,
  config: Pick<ProviderConfig, 'protocol' | 'baseUrl' | 'model'>,
  apiKey: string | undefined,
  workspaceId: string | undefined,
  result: ProviderLastTestResult,
): void {
  const store = draftTestStore();
  let bucket = store.get(context);
  if (!bucket) {
    bucket = new Map();
    store.set(context, bucket);
  }
  const key = draftProviderTestKey(workspaceId, config, apiKey);
  bucket.delete(key);
  bucket.set(key, { expiresAt: Date.now() + DRAFT_TEST_RESULT_TTL_MS, result });
  while (bucket.size > 16) {
    const oldest = bucket.keys().next().value;
    if (oldest === undefined) break;
    bucket.delete(oldest);
  }
}

export async function promoteMatchingDraftProviderState(
  context: CommandContext,
  savedConfig: ProviderConfig,
  apiKey: string | undefined,
  workspaceId: string | undefined,
): Promise<{
  cachedModels: ReturnType<CommandContext['providerStore']['getModelCache']>;
  draftListedModels: string[];
}> {
  const bucket = draftTestStore().get(context);
  if (bucket) {
    const key = draftProviderTestKey(workspaceId, savedConfig, apiKey);
    const entry = bucket.get(key);
    if (entry) {
      bucket.delete(key);
      if (entry.expiresAt >= Date.now() && typeof context.providerStore.saveLastTestResult === 'function') {
        await context.providerStore.saveLastTestResult(
          savedConfig,
          {
            ...entry.result,
            workspaceId,
            profileId: savedConfig.profileId,
            providerName: savedConfig.name,
          },
          { workspaceId },
        );
      }
    }
  }

  let cachedModels = context.providerStore.getModelCache(savedConfig);
  const prevListing = asRecord(context.getHostState().bootstrap.providerConfig.modelListing);
  const prevProtocol = normalizeProviderProtocol(asString(prevListing?.protocol));
  const savedProtocol = normalizeProviderProtocol(savedConfig.protocol);
  const matchesSaved =
    asString(prevListing?.source) === 'draft' &&
    Boolean(prevProtocol) &&
    prevProtocol === savedProtocol &&
    normalizeProviderBaseUrl(asString(prevListing?.baseUrl) ?? '', savedProtocol) ===
      normalizeProviderBaseUrl(savedConfig.baseUrl, savedProtocol);
  const draftListedModels = matchesSaved ? (asStringArray(prevListing?.availableModels) ?? []) : [];
  if (
    draftListedModels.length > 0 &&
    (cachedModels?.availableModels?.length ?? 0) === 0 &&
    typeof context.providerStore.saveModelCache === 'function'
  ) {
    cachedModels = await context.providerStore.saveModelCache(savedConfig, {
      availableModels: draftListedModels,
      resolvedModel: asString(prevListing?.resolvedModel) ?? savedConfig.model,
      modelTokenLimits: normalizeProviderModelTokenLimits(prevListing?.modelTokenLimits),
      fetchedAt: asString(prevListing?.fetchedAt) ?? new Date().toISOString(),
      source: 'live',
      apiKey: apiKey ?? undefined,
    });
  }
  return { cachedModels, draftListedModels };
}
