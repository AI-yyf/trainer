import type { ProviderEndpointSpeedTestResult } from '../../../../shared/src/providerStatus';
import {
  normalizeProviderThinkingConfig,
  type ProviderThinkingConfig,
  updateProviderThinking,
} from '../../../../shared/src/providerThinking';
import type { ComposerLanguage } from '../../../../shared/src/types';
import type { CommandContext } from '../../core/commandContext';
import type { CommandExecutionResult, ProviderConfig } from '../../core/types';
import { applyDerivedHostState } from '../../core/workbenchData';
import {
  providerHostCopy,
  type ProviderHostCopyKey,
  resolveProviderHostLanguage,
} from '../providerHostCopy';
import { providerMemoryHostCopy } from '../providerMemoryHostCopy';
import { resolveProviderResponseLanguage, storedLastTestResult } from './lookupConfigHelpers';
import { runExclusiveProviderConfiguration } from './typesAndState';
import http from 'node:http';
import https from 'node:https';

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
