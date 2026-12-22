import {
  isNewApiConnectionType,
  parseProviderConnectionPaste,
} from "../../../../../../shared/src/providerGateway";
import { normalizeProviderThinkingConfig } from "../../../../../../shared/src/providerThinking";
import {
  asRecord,
  formatDraftStringList,
  looksLikeProviderApiKeyToken,
  looksLikeProviderServiceAddress,
  providerConnectionLabelFromPaste,
  providerModelDiscoveryCopy,
} from "../coachSettingsHelpers";
import { settingsText } from "../settingsText";
import type { UseModelPickerStateResult } from "./useModelPickerState";
import type { UseProviderHealthAndDefaultsResult } from "./useProviderHealthAndDefaults";
import type { UseProviderLabelsAndCapabilitiesResult } from "./useProviderLabelsAndCapabilities";
import type { UseProviderTransportReadinessResult } from "./useProviderTransportReadiness";
import type { UseSettingsCoreBaseResult } from "./useSettingsCoreBase";
import type { UseSettingsNavigationAndInsightsResult } from "./useSettingsNavigationAndInsights";
import type { UseThinkingStateResult } from "./useThinkingState";
import { useEffect, useRef, useState } from "react";

export function useDraftCatalogAndDiscovery(
  base: UseSettingsCoreBaseResult,
  nav: UseSettingsNavigationAndInsightsResult,
  health: UseProviderHealthAndDefaultsResult,
  transport: UseProviderTransportReadinessResult,
  thinking: UseThinkingStateResult,
  modelPicker: UseModelPickerStateResult,
  capabilities: UseProviderLabelsAndCapabilitiesResult,
) {
  const {
    copy,
    language,
    onProviderDraftChange,
    onRefreshProviderModels,
    provider,
    providerDraft,
  } = base;
  const {
    autoDiscoverAfterPaste,
    modelPickerAutoOpenRef,
    setAutoDiscoverAfterPaste,
    setModelPickerOpen,
  } = nav;
  const {
    lastTest,
    modelListStatus,
    modelSelectionNeedsRecovery,
    providerIsLocalService,
    providerSaved,
    safeProviderFailureHint,
  } = health;
  const {
    draftIsLocalService,
    draftProtocol,
    normalizedDraftBaseUrl,
    providerDraftCanReuseSavedApiKey,
    providerDraftHasApiKey,
    providerDraftReadyForModelDiscovery,
    providerHasDraftChanges,
  } = transport;
  const {
    availableModels,
    draftCatalogModels,
    draftModelListingMatches,
    draftRequestDefaults,
  } = thinking;
  const {
    currentDraftModel,
    currentDraftModelPolicyMessage,
    modelPickerCopy,
    setRequestDefaultsError,
    setRequestDefaultsText,
  } = modelPicker;
  const { localizedRequestDefaultsInvalidJson, localizedRequestDefaultsInvalidShape } = capabilities;
  const draftCredentialMode = providerDraft.credentialMode ?? provider.credentialMode ?? "ui_proxy";
  const draftCatalogSource = providerDraft.catalogSource ?? provider.catalogSource ?? "provider_live";
  const draftCacheTtlSeconds = providerDraft.cacheTtlSeconds;
  const draftEmbeddingModel = providerDraft.embeddingModel ?? "";
  const draftAllowedModelsSource = formatDraftStringList(providerDraft.allowedModels);
  const draftDeniedModelsSource = formatDraftStringList(providerDraft.deniedModels);
  const [allowedModelsText, setAllowedModelsText] = useState(() => draftAllowedModelsSource);
  const allowedModelsFocusedRef = useRef(false);
  useEffect(() => {
    if (!allowedModelsFocusedRef.current) {
      setAllowedModelsText(draftAllowedModelsSource);
    }
  }, [draftAllowedModelsSource]);
  const [deniedModelsText, setDeniedModelsText] = useState(() => draftDeniedModelsSource);
  const deniedModelsFocusedRef = useRef(false);
  useEffect(() => {
    if (!deniedModelsFocusedRef.current) {
      setDeniedModelsText(draftDeniedModelsSource);
    }
  }, [draftDeniedModelsSource]);
  const handleRequestDefaultsTextChange = (value: string) => {
    setRequestDefaultsText(value);
    // Thinking intent only clears when the edit removes markers that were
    // actually there — a marker-free draft (nothing emitted yet) must keep its
    // stored choice instead of snapping back to "auto" on unrelated edits.
    const previousHadMarkers =
      normalizeProviderThinkingConfig(draftRequestDefaults, draftProtocol) !== undefined;
    if (!value.trim()) {
      setRequestDefaultsError(undefined);
      onProviderDraftChange({
        requestDefaults: {},
        ...(previousHadMarkers ? { thinkingConfig: { mode: "auto" } } : {}),
      });
      return;
    }

    try {
      const parsed = JSON.parse(value);
      const normalized = asRecord(parsed);
      if (!normalized) {
        setRequestDefaultsError(localizedRequestDefaultsInvalidShape);
        return;
      }
      setRequestDefaultsError(undefined);
      // Raw edits are the intent: thinking fields are re-derived from the
      // edited defaults; deleting markers that existed means "auto".
      const editedThinking = normalizeProviderThinkingConfig(normalized, draftProtocol);
      onProviderDraftChange({
        requestDefaults: normalized,
        ...(editedThinking
          ? { thinkingConfig: editedThinking }
          : previousHadMarkers
            ? { thinkingConfig: { mode: "auto" } }
            : {}),
      });
    } catch {
      setRequestDefaultsError(localizedRequestDefaultsInvalidJson);
    }
  };
  // 中转站/网关的"复制连接信息"是一整段 JSON。粘贴进任一输入框时识别并
  // 自动拆填到对应字段,而不是把整段 JSON 塞进一个框。
  const applyProviderSmartPaste = (
    value: string,
    field: "baseUrl" | "apiKey",
  ): "blob" | "moved-url" | "moved-key" | null => {
    const text = value.trim();
    if (!text || text === providerDraft[field].trim()) {
      return null;
    }
    const paste = parseProviderConnectionPaste(text);
    if (paste) {
      onProviderDraftChange({
        baseUrl: paste.baseUrl,
        apiKey: paste.apiKey,
        // New API advertises an OpenAI-compatible /v1 surface; the protocol is
        // still verified by the live probe before any capability is credited.
        ...(isNewApiConnectionType(paste.connectionType)
          ? { protocol: "openai_chat_completions_compatible" as const }
          : {}),
        ...(providerDraft.name.trim() || providerDraft.baseUrl.trim()
          ? {}
          : { name: providerConnectionLabelFromPaste(paste) }),
      });
      setAutoDiscoverAfterPaste(true);
      return "blob";
    }
    if (field === "apiKey" && looksLikeProviderServiceAddress(text)) {
      const cleaned = text.replace(/\/+(?:chat\/completions|responses|messages)\/?$/i, "");
      const lower = cleaned.toLowerCase();
      const protocolPatch = lower.includes("generativelanguage.googleapis.com")
        ? { protocol: "gemini_generate_content" as const, baseUrl: cleaned.endsWith("/v1beta") ? cleaned : "https://generativelanguage.googleapis.com/v1beta" }
        : lower.includes("anthropic")
          ? { protocol: "anthropic_messages" as const, baseUrl: cleaned }
          : { baseUrl: cleaned };
      onProviderDraftChange(protocolPatch);
      return "moved-url";
    }
    if (field === "baseUrl" && looksLikeProviderApiKeyToken(text)) {
      const protocolPatch = text.startsWith("sk-ant-")
        ? { apiKey: text, protocol: "anthropic_messages" as const }
        : text.startsWith("AIza")
          ? { apiKey: text, protocol: "gemini_generate_content" as const, ...(!providerDraft.baseUrl.trim() || providerDraft.baseUrl.toLowerCase().includes("googleapis.com") ? { baseUrl: "https://generativelanguage.googleapis.com/v1beta" } : {}) }
          : { apiKey: text };
      onProviderDraftChange(protocolPatch);
      return "moved-key";
    }
    if (field === "apiKey") {
      if (text.startsWith("sk-ant-")) {
        onProviderDraftChange({ apiKey: text, protocol: "anthropic_messages" });
      } else if (text.startsWith("AIza")) {
        const cur = providerDraft.baseUrl.trim();
        onProviderDraftChange({
          apiKey: text,
          protocol: "gemini_generate_content",
          ...(!cur || cur.toLowerCase().includes("googleapis.com") ? { baseUrl: "https://generativelanguage.googleapis.com/v1beta" } : {}),
        });
      }
    }
    if (field === "baseUrl") {
      const stripped = text.replace(/\/+(?:chat\/completions|responses|messages)\/?$/i, "");
      const lower = stripped.toLowerCase();
      if (stripped !== text || lower.includes("anthropic") || lower.includes("generativelanguage.googleapis.com")) {
        onProviderDraftChange({
          baseUrl: lower.includes("generativelanguage.googleapis.com") && !stripped.endsWith("/v1beta") ? "https://generativelanguage.googleapis.com/v1beta" : stripped,
          ...(lower.includes("anthropic") ? { protocol: "anthropic_messages" as const } : {}),
          ...(lower.includes("generativelanguage.googleapis.com") ? { protocol: "gemini_generate_content" as const } : {}),
        });
      }
    }
    return null;
  };
  const providerPasteHintCopy = (outcome: ReturnType<typeof applyProviderSmartPaste>): string => {
    if (outcome === "blob") {
      return settingsText(language, "已识别连接信息:地址和密钥已填入,正在获取模型;保存前可以换一个。", "Connection recognized: address and key filled. Fetching models now; you can switch before saving.");
    }
    if (outcome === "moved-url") {
      return settingsText(language, "这里粘贴的是服务地址,已帮你移到「服务根地址」。密钥请粘到「API 密钥」。", "That looks like a service address — moved it to Base URL. Paste the key into API key.");
    }
    if (outcome === "moved-key") {
      return settingsText(language, "这里粘贴的是密钥,已帮你移到「API 密钥」。服务地址请粘到「服务根地址」。", "That looks like an API key — moved it to API key. Paste the address into Base URL.");
    }
    return "";
  };
  const modelDiscoveryCopy = providerModelDiscoveryCopy(language);
  const modelListingCompletedForDraft = providerHasDraftChanges
    ? draftModelListingMatches && modelListStatus !== "loading"
    : modelListStatus === "ready" || modelListStatus === "error";
  const shouldShowManualModelFallback =
    availableModels.length === 0 &&
    providerDraftReadyForModelDiscovery &&
    (modelListingCompletedForDraft || modelSelectionNeedsRecovery);
  const shouldShowModelDiscoveryGuidance = !currentDraftModel && availableModels.length === 0;
  const modelDiscoveryGuidance = !shouldShowModelDiscoveryGuidance
    ? undefined
    : !normalizedDraftBaseUrl
      ? modelDiscoveryCopy.missingBaseUrl
      : !providerDraftHasApiKey && !providerDraftCanReuseSavedApiKey
        ? modelDiscoveryCopy.missingApiKey
        : modelListStatus === "loading"
          ? copy.modelFetchLoading
          : shouldShowManualModelFallback
            ? modelListStatus === "error"
              ? `${safeProviderFailureHint} ${modelDiscoveryCopy.manualFallback}`
              : modelDiscoveryCopy.manualFallback
            : modelDiscoveryCopy.modelOptional;
  const modelDiscoveryUsesSavedSelection = Boolean(currentDraftModel || availableModels.length > 0);
  const modelDiscoveryActionLabel = modelDiscoveryUsesSavedSelection
    ? copy.refreshModels
    : modelDiscoveryCopy.findModels;
  const modelDiscoveryActionDetail = modelDiscoveryUsesSavedSelection
    ? modelPickerCopy.refreshListDetail
    : modelDiscoveryCopy.findModelsDetail;
  const modelDiscoveryBlockedReason =
    currentDraftModelPolicyMessage ??
    (!normalizedDraftBaseUrl
      ? modelDiscoveryCopy.missingBaseUrl
      : !providerDraftHasApiKey && !providerDraftCanReuseSavedApiKey && !draftIsLocalService
        ? modelDiscoveryCopy.missingApiKey
        : modelListStatus === "loading"
          ? copy.modelFetchLoading
          : modelDiscoveryActionLabel);
  const canRefreshModels = providerDraftReadyForModelDiscovery && modelListStatus !== "loading";
  const autoModelDiscoveryAttemptRef = useRef("");
  const previousAvailableModelCountRef = useRef(availableModels.length);
  useEffect(() => {
    const catalogMissing =
      availableModels.length === 0 && draftCatalogModels.length === 0;
    if (
      !catalogMissing ||
      !providerSaved ||
      (!provider.apiKeyConfigured && !providerIsLocalService) ||
      providerHasDraftChanges ||
      modelListStatus === "loading" ||
      !onRefreshProviderModels
    ) {
      return;
    }
    const key = [
      provider.profileId ?? "",
      provider.baseUrl,
      provider.model,
      lastTest?.checkedAt ?? "",
    ].join("|");
    if (autoModelDiscoveryAttemptRef.current === key) {
      return;
    }
    autoModelDiscoveryAttemptRef.current = key;
    onRefreshProviderModels();
  }, [
    availableModels.length,
    draftCatalogModels.length,
    lastTest?.checkedAt,
    modelListStatus,
    onRefreshProviderModels,
    provider.apiKeyConfigured,
    provider.baseUrl,
    provider.model,
    provider.profileId,
    providerHasDraftChanges,
    providerSaved,
  ]);
  useEffect(() => {
    const previousCount = previousAvailableModelCountRef.current;
    previousAvailableModelCountRef.current = availableModels.length;
    if (
      previousCount === 0 &&
      availableModels.length > 0 &&
      !currentDraftModel &&
      !providerHasDraftChanges
    ) {
      // The list just arrived for an empty model field: show it instead of
      // leaving the learner staring at a plain text input. Selection stays
      // explicit; the first option is visible and keyboard reachable.
      modelPickerAutoOpenRef.current = false;
      setModelPickerOpen(true);
    }
  }, [availableModels.length, currentDraftModel, providerHasDraftChanges]);
  useEffect(() => {
    if (!autoDiscoverAfterPaste || !providerDraftReadyForModelDiscovery) {
      return;
    }
    if (modelListStatus === "loading") {
      return;
    }
    setAutoDiscoverAfterPaste(false);
    if (!(draftModelListingMatches && availableModels.length > 0)) {
      onRefreshProviderModels?.();
    }
  }, [
    autoDiscoverAfterPaste,
    availableModels.length,
    draftModelListingMatches,
    modelListStatus,
    onRefreshProviderModels,
    providerDraftReadyForModelDiscovery,
  ]);
  // Auto-open the model picker once per fetched catalog when no model is chosen yet,
  // without re-opening on manual collapse.
  const autoOpenedCatalogKeyRef = useRef<string>();
  const modelCatalogAutoOpenKey =
    !currentDraftModel && modelListStatus === "ready" && availableModels.length > 0
      ? `${provider.profileId ?? ""}:${availableModels.join("\0")}`
      : "";
  useEffect(() => {
    if (!modelCatalogAutoOpenKey) {
      autoOpenedCatalogKeyRef.current = undefined;
      return;
    }
    if (autoOpenedCatalogKeyRef.current === modelCatalogAutoOpenKey) {
      return;
    }
    autoOpenedCatalogKeyRef.current = modelCatalogAutoOpenKey;
    setModelPickerOpen(true);
  }, [modelCatalogAutoOpenKey]);

  return {
    allowedModelsFocusedRef,
    allowedModelsText,
    applyProviderSmartPaste,
    canRefreshModels,
    deniedModelsFocusedRef,
    deniedModelsText,
    draftAllowedModelsSource,
    draftCacheTtlSeconds,
    draftCatalogSource,
    draftCredentialMode,
    draftDeniedModelsSource,
    draftEmbeddingModel,
    handleRequestDefaultsTextChange,
    modelDiscoveryActionDetail,
    modelDiscoveryActionLabel,
    modelDiscoveryBlockedReason,
    modelDiscoveryGuidance,
    providerPasteHintCopy,
    setAllowedModelsText,
    setDeniedModelsText,
  };
}

export type UseDraftCatalogAndDiscoveryResult = ReturnType<typeof useDraftCatalogAndDiscovery>;
