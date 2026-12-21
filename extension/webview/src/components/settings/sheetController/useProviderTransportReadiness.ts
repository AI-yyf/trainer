import { providerModelTokenLimitsKey } from "../../../../../../shared/src/providerModelTokenLimits";
import {
  normalizeProviderProtocol,
  providerProtocolEndpointHint,
  SUPPORTED_PROVIDER_PROTOCOLS,
} from "../../../../../../shared/src/providerProtocols";
import { providerBaseUrlIsLocalService } from "../../../../../../shared/src/providerStatus";
import {
  compactSummaryValue,
  comparableThinkingConfig,
  formatTokenValue,
  normalizeProviderBaseUrlDraft,
  protocolChoiceLabel,
  providerBaseUrlGuidance,
  providerCapabilitiesKey,
  providerDetailLabel,
  requestDefaultsKey,
  settingsStatusPhrase,
  shortenSummary,
  stringArrayKey,
} from "../coachSettingsHelpers";
import { settingsText } from "../settingsText";
import type { UseProviderHealthAndDefaultsResult } from "./useProviderHealthAndDefaults";
import type { UseSettingsCoreBaseResult } from "./useSettingsCoreBase";

export function useProviderTransportReadiness(
  base: UseSettingsCoreBaseResult,
  health: UseProviderHealthAndDefaultsResult,
) {
  const { copy, language, provider, providerDraft } = base;
  const {
    attachedContextSummary,
    localizedCoachStateText,
    memoryScopeLabel,
    providerCoachBlockReason,
    providerNeedsApiKey,
    providerSaved,
    reviewCadence,
    reviewCadenceItems,
    reviewReminderItems,
    reviewReminderMode,
    runtimeSummary,
    savedProviderProfilesAvailable,
    workingSetLabel,
  } = health;
  const savedProtocol = normalizeProviderProtocol(provider.protocol);
  const draftProtocol = normalizeProviderProtocol(providerDraft.protocol);
  const selectedProtocol = draftProtocol;
  const localizedSelectedProtocolLabel = protocolChoiceLabel(selectedProtocol, language);
  const selectedProtocolEndpoint = providerProtocolEndpointHint(selectedProtocol);
  const providerBaseUrlLabel = providerDetailLabel(language, "baseUrl");
  const providerBaseUrlHint = providerBaseUrlGuidance(
    language,
    selectedProtocol,
    selectedProtocolEndpoint,
  );
  const protocolItems = SUPPORTED_PROVIDER_PROTOCOLS.map((protocol) => ({
    label: protocolChoiceLabel(protocol, language),
    value: protocol,
  }));
  const providerSummary = compactSummaryValue(
    [
      providerSaved ? provider.profileLabel || provider.name || provider.profileId || null : null,
      providerSaved ? protocolChoiceLabel(savedProtocol, language) : null,
      providerSaved ? provider.model || null : null,
      providerSaved && provider.contextWindowTokens ? `ctx ${formatTokenValue(provider.contextWindowTokens)}` : null,
      providerSaved && provider.maxOutputTokens ? `out ${formatTokenValue(provider.maxOutputTokens)}` : null,
    ].filter(Boolean) as string[],
    copy.notConfigured,
  );
  const advancedSummary = compactSummaryValue(
    [
      memoryScopeLabel,
      workingSetLabel,
      reviewCadenceItems.find((item) => item.value === reviewCadence)?.label,
      reviewReminderItems.find((item) => item.value === reviewReminderMode)?.label,
    ].filter(Boolean) as string[],
    copy.off,
  );
  const expectedDraftName = provider.configured ? provider.name : "";
  const providerHasDraftChanges =
    providerDraft.name !== expectedDraftName ||
    draftProtocol !== savedProtocol ||
    providerDraft.baseUrl !== provider.baseUrl ||
    providerDraft.model !== provider.model ||
    providerDraft.contextWindowTokens !== provider.contextWindowTokens ||
    providerDraft.maxOutputTokens !== provider.maxOutputTokens ||
    providerModelTokenLimitsKey(providerDraft.modelTokenLimits) !==
      providerModelTokenLimitsKey(provider.modelTokenLimits) ||
    (providerDraft.credentialMode ?? provider.credentialMode ?? "ui_proxy") !==
      (provider.credentialMode ?? "ui_proxy") ||
    Boolean(providerDraft.ignoreSystemProxy) !== Boolean(provider.ignoreSystemProxy) ||
    stringArrayKey(providerDraft.catalogModels ?? provider.catalogModels) !==
      stringArrayKey(provider.catalogModels) ||
    stringArrayKey(providerDraft.allowedModels ?? provider.allowedModels) !==
      stringArrayKey(provider.allowedModels) ||
    stringArrayKey(providerDraft.deniedModels ?? provider.deniedModels) !==
      stringArrayKey(provider.deniedModels) ||
    (providerDraft.embeddingModel ?? provider.embeddingModel ?? "") !==
      (provider.embeddingModel ?? "") ||
    (providerDraft.catalogSource ?? provider.catalogSource ?? "provider_live") !==
      (provider.catalogSource ?? "provider_live") ||
    providerDraft.cacheTtlSeconds !== provider.cacheTtlSeconds ||
    requestDefaultsKey(providerDraft.requestDefaults ?? provider.requestDefaults) !==
      requestDefaultsKey(provider.requestDefaults) ||
    // thinkingConfig is durable intent: on wires that cannot emit thinking
    // markers a mode change leaves requestDefaults untouched, so it must count
    // as dirty on its own or the save action stays unreachable. Compare the
    // normalized forms so key order and protocol-inapplicable fields (budget on
    // OpenAI, effort on Anthropic) never register as phantom changes.
    JSON.stringify(
      comparableThinkingConfig(providerDraft.thinkingConfig, draftProtocol),
    ) !==
      JSON.stringify(
        comparableThinkingConfig(provider.thinkingConfig, savedProtocol),
      ) ||
    providerCapabilitiesKey(providerDraft.capabilities ?? provider.capabilities) !==
      providerCapabilitiesKey(provider.capabilities) ||
    providerDraft.apiKey.trim().length > 0;
  const normalizedDraftBaseUrl = normalizeProviderBaseUrlDraft(providerDraft.baseUrl, draftProtocol);
  const normalizedSavedBaseUrl = normalizeProviderBaseUrlDraft(provider.baseUrl, savedProtocol);
  const providerDraftHasApiKey = providerDraft.apiKey.trim().length > 0;
  // Saving no longer requires a model: the host auto-adopts a live model from
  // the fetched list when the draft names none (CC-Switch-style one-shot).
  const providerDraftFieldsReady = Boolean(providerDraft.baseUrl.trim());
  // The draft connection test still probes a concrete model.
  const providerDraftTestReady = Boolean(
    providerDraft.baseUrl.trim() && providerDraft.model.trim(),
  );
  const draftIsLocalService = providerBaseUrlIsLocalService(providerDraft.baseUrl);
  const sameDraftVendorHost = (() => {
    if (!normalizedDraftBaseUrl || !normalizedSavedBaseUrl) {
      return false;
    }
    try {
      const draftHost = new URL(normalizedDraftBaseUrl).hostname.toLowerCase();
      const savedHost = new URL(normalizedSavedBaseUrl).hostname.toLowerCase();
      return Boolean(draftHost && savedHost && draftHost === savedHost);
    } catch {
      return normalizedDraftBaseUrl === normalizedSavedBaseUrl;
    }
  })();
  const providerDraftCanReuseSavedApiKey =
    providerSaved &&
    provider.apiKeyConfigured &&
    ((draftProtocol === savedProtocol && normalizedDraftBaseUrl === normalizedSavedBaseUrl) ||
      sameDraftVendorHost);
  const providerApiKeyDraftStatus = providerDraftHasApiKey
    ? {
        value: settingsText(language, "新 API key", "New API key"),
        state: "warn" as const,
      }
    : providerDraftCanReuseSavedApiKey
      ? {
          value: copy.apiKeySaved,
          state: "ok" as const,
        }
      : draftIsLocalService
        ? {
            value: settingsText(language, "本地免密钥", "Local (no key needed)"),
            state: "ok" as const,
          }
      : provider.apiKeyConfigured
        ? {
            value: settingsStatusPhrase(language, "connectionSavedApiKeyMissing"),
            state: "warn" as const,
          }
        : {
            value: copy.apiKeyMissing,
            state: "missing" as const,
          };
  const providerDraftReadyForModelDiscovery = Boolean(
    normalizedDraftBaseUrl &&
      (providerDraftHasApiKey || providerDraftCanReuseSavedApiKey || draftIsLocalService),
  );
  const providerDraftReadyForTestBase =
    providerDraftTestReady &&
    (providerDraftHasApiKey || providerDraftCanReuseSavedApiKey || draftIsLocalService);
  const attachedContextSummaryText = shortenSummary(attachedContextSummary, 54);
  const providerSummaryText = shortenSummary(providerSummary, 62);
  const advancedSummaryText = shortenSummary(advancedSummary, 82);
  const runtimeSummaryText = shortenSummary(runtimeSummary, 72);
  const coachStateSummaryText = localizedCoachStateText ? shortenSummary(localizedCoachStateText, 88) : undefined;
  const providerRequirementNote = providerNeedsApiKey
    ? settingsText(language, "连接已保存，还需要 API key。", "Connection saved; API key missing.")
    : !providerSaved && savedProviderProfilesAvailable
      ? settingsText(language, "这个工作区还没有启用连接。下方有可以直接使用的连接配置。", "There is no active provider applied yet. Reusable profiles are still available below.")
      : providerCoachBlockReason ?? null;

  return {
    advancedSummaryText,
    attachedContextSummaryText,
    coachStateSummaryText,
    draftIsLocalService,
    draftProtocol,
    localizedSelectedProtocolLabel,
    normalizedDraftBaseUrl,
    normalizedSavedBaseUrl,
    protocolItems,
    providerApiKeyDraftStatus,
    providerBaseUrlHint,
    providerBaseUrlLabel,
    providerDraftCanReuseSavedApiKey,
    providerDraftFieldsReady,
    providerDraftHasApiKey,
    providerDraftReadyForModelDiscovery,
    providerDraftReadyForTestBase,
    providerHasDraftChanges,
    providerRequirementNote,
    providerSummary,
    providerSummaryText,
    runtimeSummaryText,
    savedProtocol,
  };
}

export type UseProviderTransportReadinessResult = ReturnType<typeof useProviderTransportReadiness>;
