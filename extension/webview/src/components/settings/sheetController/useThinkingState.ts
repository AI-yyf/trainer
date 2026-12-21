import { normalizeProviderProtocol } from "../../../../../../shared/src/providerProtocols";
import {
  normalizeProviderThinkingConfig,
  type ProviderThinkingConfig,
} from "../../../../../../shared/src/providerThinking";
import {
  formatCompactTokenLimit,
  inferModelDefaultTokenLimits,
  resolveEffectiveTokenBudgetProfile,
} from "../../../../../../shared/src/smartTokenBudget";
import {
  asRecord,
  asString,
  asStringArray,
  buildSettingsThinkingConfigForPreset,
  comparableThinkingConfig,
  formatCompactThinkingBudgetHint,
  formatTokenValue,
  normalizeProviderBaseUrlDraft,
  requestDefaultsKey,
  resolveSettingsThinkingPreset,
  SETTINGS_THINKING_PRESETS,
  type SettingsThinkingPreset,
  settingsThinkingPresetLabel,
  thinkingBudgetForPreset,
  thinkingProtocolSupportsCustomBudget,
  thinkingProtocolUsesBudget,
} from "../coachSettingsHelpers";
import { settingsText } from "../settingsText";
import type { UseProviderTransportReadinessResult } from "./useProviderTransportReadiness";
import type { UseSettingsCoreBaseResult } from "./useSettingsCoreBase";
import { useCallback, useMemo } from "react";

export function useThinkingState(
  base: UseSettingsCoreBaseResult,
  transport: UseProviderTransportReadinessResult,
) {
  const { language, onProviderDraftChange, provider, providerDraft } = base;
  const {
    draftProtocol,
    normalizedDraftBaseUrl,
    normalizedSavedBaseUrl,
    providerHasDraftChanges,
    savedProtocol,
  } = transport;
  const modelListing = asRecord(provider.modelListing);
  const draftListingProtocol = asString(modelListing?.protocol);
  const draftListingBaseUrl = asString(modelListing?.baseUrl);
  const draftModelListingMatches =
    providerHasDraftChanges &&
    asString(modelListing?.source) === "draft" &&
    Boolean(draftListingProtocol) &&
    Boolean(draftListingBaseUrl) &&
    normalizeProviderProtocol(draftListingProtocol) === draftProtocol &&
    normalizeProviderBaseUrlDraft(draftListingBaseUrl ?? "", draftProtocol) === normalizedDraftBaseUrl;
  const sameDraftTransportAsSaved =
    draftProtocol === savedProtocol && normalizedDraftBaseUrl === normalizedSavedBaseUrl;
  const canUseSavedModelMetadata = !providerHasDraftChanges || sameDraftTransportAsSaved;
  const availableModels = providerHasDraftChanges
    ? draftModelListingMatches
      ? asStringArray(modelListing?.availableModels)
      : sameDraftTransportAsSaved
        ? provider.availableModels ?? []
        : []
    : provider.availableModels ?? [];
  const draftModelTokenLimits = providerDraft.modelTokenLimits;
  const liveModelTokenLimits = canUseSavedModelMetadata ? provider.modelTokenLimits : undefined;
  const draftCatalogModels =
    providerDraft.catalogModels ?? (canUseSavedModelMetadata ? provider.catalogModels ?? [] : []);
  const liveCatalogModels = canUseSavedModelMetadata ? provider.catalogModels ?? [] : [];
  const draftRequestDefaults =
    asRecord(providerDraft.requestDefaults) ?? asRecord(provider.requestDefaults) ?? {};
  const draftRequestDefaultsSignature = requestDefaultsKey(draftRequestDefaults);
  const draftCapabilities = providerDraft.capabilities ?? provider.capabilities;
  const draftActiveModelName = providerDraft.model.trim();
  const inferredDraftLimits = useMemo(
    () =>
      inferModelDefaultTokenLimits({
        model: draftActiveModelName,
        protocol: draftProtocol,
        baseUrl: normalizedDraftBaseUrl,
        providerName: providerDraft.name,
      }),
    [draftActiveModelName, draftProtocol, normalizedDraftBaseUrl, providerDraft.name],
  );
  const smartTokenProfile = useMemo(
    () =>
      resolveEffectiveTokenBudgetProfile({
        model: draftActiveModelName,
        protocol: draftProtocol,
        baseUrl: normalizedDraftBaseUrl,
        providerName: providerDraft.name,
        configuredContextWindowTokens:
          (draftActiveModelName
            ? providerDraft.modelTokenLimits?.[draftActiveModelName]?.contextWindowTokens
            : undefined) ?? providerDraft.contextWindowTokens,
        configuredMaxOutputTokens:
          (draftActiveModelName
            ? providerDraft.modelTokenLimits?.[draftActiveModelName]?.maxOutputTokens
            : undefined) ?? providerDraft.maxOutputTokens,
      }),
    [
      draftActiveModelName,
      draftProtocol,
      normalizedDraftBaseUrl,
      providerDraft.contextWindowTokens,
      providerDraft.maxOutputTokens,
      providerDraft.modelTokenLimits,
      providerDraft.name,
    ],
  );
  const thinkingBudgetMax = smartTokenProfile.thinkingBudget.max;
  const thinkingUsesBudget = thinkingProtocolUsesBudget(draftProtocol);
  const thinkingSupportsCustomBudget = thinkingProtocolSupportsCustomBudget(draftProtocol);
  const draftThinkingConfig = useMemo(
    () =>
      providerDraft.thinkingConfig ??
      normalizeProviderThinkingConfig(draftRequestDefaults, draftProtocol),
    [draftProtocol, draftRequestDefaults, providerDraft.thinkingConfig],
  );
  const activeThinkingPreset = useMemo(
    () => resolveSettingsThinkingPreset(draftThinkingConfig, draftProtocol, thinkingBudgetMax),
    [draftProtocol, draftThinkingConfig, thinkingBudgetMax],
  );
  const draftThinkingBudgetTokens =
    draftThinkingConfig?.mode === "enabled" && typeof draftThinkingConfig.budgetTokens === "number"
      ? draftThinkingConfig.budgetTokens
      : undefined;
  const recommendedThinkingBudgetTokens =
    activeThinkingPreset === "low" ||
    activeThinkingPreset === "medium" ||
    activeThinkingPreset === "high" ||
    activeThinkingPreset === "xhigh"
      ? thinkingBudgetForPreset(activeThinkingPreset, thinkingBudgetMax)
      : thinkingBudgetForPreset("medium", thinkingBudgetMax);
  const showThinkingCustomBudget =
    draftThinkingConfig?.mode === "enabled" && thinkingSupportsCustomBudget;
  const thinkingPresetOptions = useMemo(
    () =>
      SETTINGS_THINKING_PRESETS.map((preset) => {
        const isEffort =
          preset === "low" || preset === "medium" || preset === "high" || preset === "xhigh";
        return {
          preset,
          label: settingsThinkingPresetLabel(preset, language),
          active: activeThinkingPreset === preset,
          budgetHint:
            thinkingUsesBudget && isEffort
              ? formatCompactThinkingBudgetHint(thinkingBudgetForPreset(preset, thinkingBudgetMax))
              : undefined,
        };
      }),
    [activeThinkingPreset, language, thinkingBudgetMax, thinkingUsesBudget],
  );
  const handleThinkingPresetChange = useCallback(
    (preset: SettingsThinkingPreset) => {
      const nextConfig = buildSettingsThinkingConfigForPreset(
        preset,
        draftProtocol,
        thinkingBudgetMax,
      );
      if (
        preset === "auto" &&
        !providerDraft.thinkingConfig &&
        !provider.thinkingConfig &&
        activeThinkingPreset === "auto"
      ) {
        return;
      }
      if (
        JSON.stringify(comparableThinkingConfig(providerDraft.thinkingConfig, draftProtocol)) ===
        JSON.stringify(comparableThinkingConfig(nextConfig, draftProtocol))
      ) {
        return;
      }
      onProviderDraftChange({ thinkingConfig: nextConfig });
    },
    [
      activeThinkingPreset,
      draftProtocol,
      onProviderDraftChange,
      provider.thinkingConfig,
      providerDraft.thinkingConfig,
      thinkingBudgetMax,
    ],
  );
  const handleThinkingBudgetChange = useCallback(
    (budgetTokens: number | undefined) => {
      const preservedEffort = !thinkingUsesBudget
        ? activeThinkingPreset === "low" ||
          activeThinkingPreset === "medium" ||
          activeThinkingPreset === "high" ||
          activeThinkingPreset === "xhigh"
          ? activeThinkingPreset
          : "medium"
        : undefined;
      onProviderDraftChange({
        thinkingConfig: {
          mode: "enabled",
          ...(preservedEffort
            ? {
                reasoningEffort:
                  preservedEffort as ProviderThinkingConfig["reasoningEffort"],
              }
            : {}),
          ...(budgetTokens !== undefined ? { budgetTokens } : {}),
        },
      });
    },
    [activeThinkingPreset, onProviderDraftChange, thinkingUsesBudget],
  );
  const thinkingPolicyNote = useMemo(() => {
    if (activeThinkingPreset === "auto") {
      return settingsText(
        language,
        "自动：不主动发送思考参数，由模型默认策略决定。",
        "Auto: omits thinking fields and lets the model decide.",
      );
    }
    if (activeThinkingPreset === "disabled") {
      return settingsText(
        language,
        "关闭：显式禁用思考模式，直接输出回复。",
        "Off: explicitly disables thinking for direct replies.",
      );
    }
    if (thinkingUsesBudget) {
      const effectiveTokens = draftThinkingBudgetTokens ?? recommendedThinkingBudgetTokens;
      const maxLabel =
        formatCompactTokenLimit(thinkingBudgetMax) || formatTokenValue(thinkingBudgetMax);
      return settingsText(
        language,
        "已开启：发送思考预算 {tokens} tokens（上限 {max}）。",
        "Enabled: sends a thinking budget of {tokens} tokens (max {max}).",
      )
        .replace("{tokens}", () => formatTokenValue(effectiveTokens))
        .replace("{max}", () => maxLabel);
    }
    if (draftThinkingBudgetTokens !== undefined) {
      return settingsText(
        language,
        "已开启：发送自定义思考预算 {tokens} tokens。",
        "Enabled: sends a custom thinking budget of {tokens} tokens.",
      ).replace("{tokens}", () => formatTokenValue(draftThinkingBudgetTokens));
    }
    return settingsText(
      language,
      "已开启：发送推理强度 {effort}。",
      "Enabled: sends reasoning effort {effort}.",
    ).replace("{effort}", () => settingsThinkingPresetLabel(activeThinkingPreset, language));
  }, [
    activeThinkingPreset,
    draftThinkingBudgetTokens,
    language,
    recommendedThinkingBudgetTokens,
    thinkingBudgetMax,
    thinkingUsesBudget,
  ]);

  return {
    activeThinkingPreset,
    availableModels,
    canUseSavedModelMetadata,
    draftCapabilities,
    draftCatalogModels,
    draftModelListingMatches,
    draftModelTokenLimits,
    draftRequestDefaults,
    draftRequestDefaultsSignature,
    draftThinkingBudgetTokens,
    draftThinkingConfig,
    handleThinkingBudgetChange,
    handleThinkingPresetChange,
    inferredDraftLimits,
    liveCatalogModels,
    liveModelTokenLimits,
    recommendedThinkingBudgetTokens,
    showThinkingCustomBudget,
    smartTokenProfile,
    thinkingBudgetMax,
    thinkingPolicyNote,
    thinkingPresetOptions,
    thinkingSupportsCustomBudget,
    thinkingUsesBudget,
  };
}

export type UseThinkingStateResult = ReturnType<typeof useThinkingState>;
