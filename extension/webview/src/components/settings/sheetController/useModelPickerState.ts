import { buildModelAdaptationDraftPatch } from "../../../../../../shared/src/officialModelProfile";
import {
  evaluateProviderModelPolicy,
  filterProviderModelOptions,
} from "../../../../../../shared/src/providerModelPolicy";
import {
  formatRequestDefaultsDraft,
  mergeDraftStringList,
  MODEL_PICKER_DEFENSIVE_OPTION_LIMIT,
  modelPolicyHint,
  providerModelPickerCopy,
  requestDefaultsKey,
  settingsPhrase,
  settingsStatusPhrase,
} from "../coachSettingsHelpers";
import type { UseProviderHealthAndDefaultsResult } from "./useProviderHealthAndDefaults";
import type { UseProviderTransportReadinessResult } from "./useProviderTransportReadiness";
import type { UseSettingsCoreBaseResult } from "./useSettingsCoreBase";
import type { UseThinkingStateResult } from "./useThinkingState";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export function useModelPickerState(
  base: UseSettingsCoreBaseResult,
  health: UseProviderHealthAndDefaultsResult,
  transport: UseProviderTransportReadinessResult,
  thinking: UseThinkingStateResult,
) {
  const { copy, language, onProviderDraftChange, provider, providerDraft } = base;
  const {
    localizedLastTestDetail,
    modelListStatus,
    modelSelectionNeedsRecovery,
    providerSaved,
    providerTestFeedback,
    safeProviderFailureHint,
  } = health;
  const {
    draftProtocol,
    normalizedDraftBaseUrl,
    providerDraftCanReuseSavedApiKey,
    providerDraftFieldsReady,
    providerDraftHasApiKey,
    providerDraftReadyForTestBase,
    providerHasDraftChanges,
  } = transport;
  const {
    availableModels,
    canUseSavedModelMetadata,
    draftCatalogModels,
    draftModelTokenLimits,
    draftRequestDefaults,
    draftRequestDefaultsSignature,
    liveCatalogModels,
    liveModelTokenLimits,
  } = thinking;
  const currentDraftModel = providerDraft.model.trim();
  const currentLiveModel = canUseSavedModelMetadata ? provider.model.trim() : "";
  // Picking a model only seeds the capability flags a model family is known
  // for. Thinking is never set from a model name: the profile keeps whatever the
  // learner declared, and an undeclared profile sends no thinking field.
  const applyModelAdaptation = useCallback(
    (modelName: string) => {
      onProviderDraftChange(
        buildModelAdaptationDraftPatch({
          modelName,
          currentDraftModel,
          protocol: draftProtocol,
          baseUrl: normalizedDraftBaseUrl,
          providerName: providerDraft.name,
          currentCapabilities: providerDraft.capabilities ?? provider.capabilities,
          currentRequestDefaults: providerDraft.requestDefaults,
          currentThinkingConfig: providerDraft.thinkingConfig,
        }),
      );
    },
    [
      currentDraftModel,
      draftProtocol,
      normalizedDraftBaseUrl,
      onProviderDraftChange,
      provider.capabilities,
      providerDraft.capabilities,
      providerDraft.name,
    ],
  );
  const draftModelPolicy = {
    allowedModels: providerDraft.allowedModels ?? provider.allowedModels ?? [],
    deniedModels: providerDraft.deniedModels ?? provider.deniedModels ?? [],
  };
  const currentDraftModelPolicy = evaluateProviderModelPolicy(currentDraftModel, draftModelPolicy);
  const currentDraftModelPolicyMessage =
    currentDraftModel && !currentDraftModelPolicy.allowed
      ? modelPolicyHint(
          language,
          currentDraftModelPolicy.reason === "denied" ? "denied" : "not_allowed",
        )
      : undefined;
  const currentDraftModelBlockedByPolicy = Boolean(currentDraftModelPolicyMessage);
  const selectableModelOptions = filterProviderModelOptions(
    mergeDraftStringList(
      currentDraftModel,
      draftCatalogModels,
      liveCatalogModels,
      availableModels,
    ),
    draftModelPolicy,
    { retainModels: currentDraftModel ? [currentDraftModel] : [] },
  );
  const modelPickerHasOverflow = selectableModelOptions.length > MODEL_PICKER_DEFENSIVE_OPTION_LIMIT;
  const [modelSearchQuery, setModelSearchQuery] = useState("");
  const [manualModelEntryOpen, setManualModelEntryOpen] = useState(false);
  const resetModelPickerSearch = () => {
    setModelSearchQuery("");
    setManualModelEntryOpen(false);
  };
  useEffect(() => {
    setModelSearchQuery("");
    setManualModelEntryOpen(false);
  }, [provider.profileId]);
  const normalizedModelSearchQuery = modelSearchQuery.trim().toLowerCase();
  const matchingModelOptions = useMemo(
    () =>
      selectableModelOptions.filter((modelName) =>
        modelName.toLowerCase().includes(normalizedModelSearchQuery),
      ),
    [normalizedModelSearchQuery, selectableModelOptions],
  );
  const visibleModelOptions = useMemo(() => {
    if (normalizedModelSearchQuery) {
      // Search filters but never truncates the matching data.
      return matchingModelOptions;
    }

    return selectableModelOptions.slice(0, MODEL_PICKER_DEFENSIVE_OPTION_LIMIT);
  }, [
    matchingModelOptions,
    normalizedModelSearchQuery,
    selectableModelOptions,
  ]);
  const currentDraftModelIsVisible = visibleModelOptions.some(
    (modelName) => modelName.toLowerCase() === currentDraftModel.toLowerCase(),
  );
  const visibleModelSelection =
    normalizedModelSearchQuery && !currentDraftModelIsVisible ? "" : providerDraft.model;
  const showModelSearchInput = modelPickerHasOverflow || manualModelEntryOpen;
  const showManualModelEntryAction =
    !showModelSearchInput &&
    (selectableModelOptions.length === 0 || modelSelectionNeedsRecovery);
  const exactMatchingModel = selectableModelOptions.find(
    (modelName) => modelName.toLowerCase() === normalizedModelSearchQuery,
  );
  const exactMatchingModelIsVisible = Boolean(
    exactMatchingModel &&
      visibleModelOptions.some(
        (modelName) => modelName.toLowerCase() === exactMatchingModel.toLowerCase(),
      ),
  );
  const typedModelPolicy = evaluateProviderModelPolicy(modelSearchQuery, draftModelPolicy);
  const canUseTypedModel =
    Boolean(normalizedModelSearchQuery) &&
    typedModelPolicy.allowed;
  const showTypedModelAction =
    canUseTypedModel && (!exactMatchingModel || !exactMatchingModelIsVisible);
  const hiddenMatchingModelCount = Math.max(
    0,
    matchingModelOptions.length - visibleModelOptions.length,
  );
  const modelLimitNames = filterProviderModelOptions(
    Array.from(
      new Set(
        [
          currentDraftModel,
          currentLiveModel,
          canUseSavedModelMetadata ? provider.resolvedModel?.trim() ?? "" : "",
          ...availableModels,
          ...draftCatalogModels,
          ...liveCatalogModels,
          ...Object.keys(draftModelTokenLimits ?? {}),
          ...Object.keys(liveModelTokenLimits ?? {}),
        ]
          .map((value) => value.trim())
          .filter(Boolean),
      ),
    ).sort((left, right) => {
      if (left === currentDraftModel) {
        return -1;
      }
      if (right === currentDraftModel) {
        return 1;
      }
      return left.localeCompare(right, undefined, { sensitivity: "base" });
    }),
    draftModelPolicy,
    { retainModels: currentDraftModel ? [currentDraftModel] : [] },
  );
  const [manualModelDraft, setManualModelDraft] = useState("");
  const [requestDefaultsText, setRequestDefaultsText] = useState(() =>
    formatRequestDefaultsDraft(draftRequestDefaults),
  );
  const [requestDefaultsError, setRequestDefaultsError] = useState<string>();
  const requestDefaultsFocusedRef = useRef(false);
  useEffect(() => {
    if (!requestDefaultsFocusedRef.current) {
      setRequestDefaultsText(formatRequestDefaultsDraft(draftRequestDefaults));
      setRequestDefaultsError(undefined);
    }
  }, [draftProtocol, normalizedDraftBaseUrl, draftRequestDefaults, draftRequestDefaultsSignature]);
  const normalizedManualModelDraft = manualModelDraft.trim();
  const manualModelPolicy = evaluateProviderModelPolicy(
    normalizedManualModelDraft,
    draftModelPolicy,
  );
  const manualModelBlockedByPolicy =
    Boolean(normalizedManualModelDraft) && !manualModelPolicy.allowed;
  const modelPickerCopy = providerModelPickerCopy(language);
  // Nothing discovered yet: a plain always-visible model input beats the
  // disclosure picker (first-run users cannot pick from an empty list).
  const modelCatalogIsEmpty =
    availableModels.length === 0 &&
    draftCatalogModels.length === 0 &&
    liveCatalogModels.length === 0;
  const providerDraftEditorBlocked = Boolean(requestDefaultsError);
  const requestDefaultsTextHasDrift = useMemo(() => {
    if (requestDefaultsError) {
      return true;
    }
    if (!requestDefaultsFocusedRef.current) {
      return false;
    }
    const trimmed = requestDefaultsText.trim();
    const expectedKey = requestDefaultsKey(draftRequestDefaults);
    if (!trimmed) {
      return expectedKey !== "{}";
    }
    try {
      return requestDefaultsKey(JSON.parse(trimmed)) !== expectedKey;
    } catch {
      return true;
    }
  }, [draftRequestDefaults, requestDefaultsError, requestDefaultsText]);
  const providerDraftReadyForTest =
    providerDraftReadyForTestBase &&
    !currentDraftModelBlockedByPolicy &&
    !providerDraftEditorBlocked;
  const providerTestRecoveryDetail =
    providerTestFeedback?.actionKind === "test-provider" && providerTestFeedback.tone === "fail"
      ? !providerDraftFieldsReady
        ? settingsStatusPhrase(language, "fillProviderFields")
        : !providerDraftHasApiKey && !providerDraftCanReuseSavedApiKey
          ? settingsStatusPhrase(language, "connectionSavedApiKeyMissing")
          : providerHasDraftChanges
            ? settingsStatusPhrase(language, "saveBeforeTesting")
            : providerSaved
              ? safeProviderFailureHint
              : settingsPhrase(language, "verifyConnectionDetail")
      : undefined;
  const discoveredModelSet = useMemo(
    () => new Set(availableModels.map((value) => value.trim().toLowerCase()).filter(Boolean)),
    [availableModels],
  );
  const modelLimitKeySet = useMemo(
    () => new Set(modelLimitNames.map((value) => value.trim().toLowerCase()).filter(Boolean)),
    [modelLimitNames],
  );
  const canAddManualModel =
    normalizedManualModelDraft.length > 0 &&
    manualModelPolicy.allowed &&
    !modelLimitKeySet.has(normalizedManualModelDraft.toLowerCase());
  const liveContextWindowTokens = provider.contextWindowTokens;
  const liveMaxOutputTokens = provider.maxOutputTokens;
  const draftContextWindowTokens = providerDraft.contextWindowTokens;
  const draftMaxOutputTokens = providerDraft.maxOutputTokens;
  const availabilityFailureHint =
    providerTestRecoveryDetail ?? safeProviderFailureHint;
  const localizedLastTestDetailText = providerTestRecoveryDetail ?? localizedLastTestDetail;
  const cacheSourceLabel =
    provider.cacheSource === "live"
      ? copy.modelCacheSourceLive
      : provider.cacheSource === "cache"
        ? copy.modelCacheSourceCache
        : settingsPhrase(language, "notRecorded");
  const cacheExpiryMs = provider.cacheExpiresAt ? Date.parse(provider.cacheExpiresAt) : Number.NaN;
  const cacheIsExpired = Number.isFinite(cacheExpiryMs) ? cacheExpiryMs <= Date.now() : false;
  const modelCacheStatusLabel =
    modelListStatus === "loading"
      ? copy.modelCacheStatusLoading
      : modelListStatus === "error"
        ? copy.modelCacheStatusError
        : Number.isFinite(cacheExpiryMs)
          ? cacheIsExpired
            ? copy.modelCacheStatusExpired
            : copy.modelCacheStatusFresh
          : copy.modelCacheStatusUnknown;
  const modelCacheTone: "pending" | "fail" | "warn" | "pass" =
    modelListStatus === "loading"
      ? "pending"
      : modelListStatus === "error"
        ? "fail"
        : Number.isFinite(cacheExpiryMs)
          ? cacheIsExpired
            ? "warn"
            : "pass"
          : "pending";

  return {
    applyModelAdaptation,
    availabilityFailureHint,
    cacheSourceLabel,
    canAddManualModel,
    canUseTypedModel,
    currentDraftModel,
    currentDraftModelBlockedByPolicy,
    currentDraftModelPolicy,
    currentDraftModelPolicyMessage,
    currentLiveModel,
    discoveredModelSet,
    draftContextWindowTokens,
    draftMaxOutputTokens,
    draftModelPolicy,
    exactMatchingModel,
    hiddenMatchingModelCount,
    liveContextWindowTokens,
    liveMaxOutputTokens,
    localizedLastTestDetailText,
    manualModelBlockedByPolicy,
    manualModelDraft,
    manualModelPolicy,
    matchingModelOptions,
    modelCacheStatusLabel,
    modelCacheTone,
    modelCatalogIsEmpty,
    modelLimitKeySet,
    modelLimitNames,
    modelPickerCopy,
    modelSearchQuery,
    normalizedModelSearchQuery,
    providerDraftEditorBlocked,
    providerDraftReadyForTest,
    requestDefaultsError,
    requestDefaultsFocusedRef,
    requestDefaultsText,
    requestDefaultsTextHasDrift,
    resetModelPickerSearch,
    setManualModelDraft,
    setManualModelEntryOpen,
    setModelSearchQuery,
    setRequestDefaultsError,
    setRequestDefaultsText,
    showManualModelEntryAction,
    showModelSearchInput,
    showTypedModelAction,
    visibleModelOptions,
    visibleModelSelection,
  };
}

export type UseModelPickerStateResult = ReturnType<typeof useModelPickerState>;
