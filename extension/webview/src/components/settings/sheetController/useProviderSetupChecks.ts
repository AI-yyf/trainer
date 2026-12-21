import type { ProviderSendStateStatus } from "../../../../../../shared/src/providerStatus";
import { settingsSupportPhrase } from "../coachSettingsHelpers";
import { settingsText } from "../settingsText";
import type { UseDraftCatalogAndDiscoveryResult } from "./useDraftCatalogAndDiscovery";
import type { UseModelPickerStateResult } from "./useModelPickerState";
import type { UseProviderHealthAndDefaultsResult } from "./useProviderHealthAndDefaults";
import type { UseProviderLabelsAndCapabilitiesResult } from "./useProviderLabelsAndCapabilities";
import type { UseProviderTransportReadinessResult } from "./useProviderTransportReadiness";
import type { UseSettingsCoreBaseResult } from "./useSettingsCoreBase";
import type { UseThinkingStateResult } from "./useThinkingState";

export function useProviderSetupChecks(
  base: UseSettingsCoreBaseResult,
  health: UseProviderHealthAndDefaultsResult,
  transport: UseProviderTransportReadinessResult,
  thinking: UseThinkingStateResult,
  modelPicker: UseModelPickerStateResult,
  capabilities: UseProviderLabelsAndCapabilitiesResult,
  discovery: UseDraftCatalogAndDiscoveryResult,
) {
  const {
    copy,
    language,
    onSaveProvider,
    onUseProviderTemplateLabel,
    provider,
    providerDraft,
    providerSaveBusy,
  } = base;
  const {
    coachSendState,
    lastTest,
    lastTestFailure,
    lastTestLabel,
    providerCoachReady,
    providerCredentialsRejected,
    providerNeedsApiKey,
    providerSaved,
    providerStreamingReady,
    providerTestFreshness,
    providerTestPassed,
    providerTestPending,
    providerTestReadiness,
    providerTestTransportFailed,
    savedProviderProfilesAvailable,
  } = health;
  const {
    draftIsLocalService,
    draftProtocol,
    localizedSelectedProtocolLabel,
    normalizedDraftBaseUrl,
    normalizedSavedBaseUrl,
    providerApiKeyDraftStatus,
    providerDraftCanReuseSavedApiKey,
    providerDraftFieldsReady,
    providerDraftHasApiKey,
    providerHasDraftChanges,
    savedProtocol,
  } = transport;
  const { availableModels } = thinking;
  const {
    currentDraftModel,
    currentDraftModelBlockedByPolicy,
    currentDraftModelPolicyMessage,
    modelPickerCopy,
    providerDraftEditorBlocked,
    providerDraftReadyForTest,
    requestDefaultsTextHasDrift,
  } = modelPicker;
  const { localizedRequestDefaultsInvalidJson } = capabilities;
  const { canRefreshModels } = discovery;
  const canSaveProviderConnection = Boolean(
    onSaveProvider &&
    !providerSaveBusy &&
    providerDraftFieldsReady &&
      !currentDraftModelBlockedByPolicy &&
      !providerDraftEditorBlocked &&
      !requestDefaultsTextHasDrift &&
      (providerHasDraftChanges || !providerSaved),
  );
  // r3 settings dedup: the model name already shows in the chip and the
  // picker; the save button states the connection-level action instead of
  // repeating the model string a third and fourth time on one screen.
  const saveProviderConnectionLabel = modelPickerCopy.saveAndUseConnection;
  const saveProviderConnectionTitle = canSaveProviderConnection
    ? modelPickerCopy.saveAndUseConnection
    : providerDraftEditorBlocked || requestDefaultsTextHasDrift
      ? localizedRequestDefaultsInvalidJson
    : currentDraftModelPolicyMessage
      ? currentDraftModelPolicyMessage
    : !providerDraftFieldsReady
      ? settingsText(language, "\u5148\u586b\u5199\u670d\u52a1\u6839\u5730\u5740\u548c\u6a21\u578b\uff0c\u518d\u4fdd\u5b58\u8fde\u63a5\u3002", "Add the service root and model before saving the connection.")
      : providerSaved
        ? settingsText(language, "\u5F53\u524D\u8FDE\u63A5\u5DF2\u4FDD\u5B58\u3002", "This connection is already saved.")
        : copy.setupAction;
  const shouldSurfaceRecentTestFailure =
    (providerTestTransportFailed || Boolean(lastTestFailure)) &&
    providerSaved &&
    !providerHasDraftChanges;
  const localizedCalmIntro =
    copy.intro && copy.intro !== "Only the most common coach settings here."
      ? copy.intro
      : settingsSupportPhrase(language, "commonIntro");
  const providerPrimaryAction = providerCoachReady
    ? settingsText(language, "已可发送。", "Ready to send.")
    : providerNeedsApiKey
      ? settingsText(language, "缺少 API key。", "Missing API key.")
      : providerSaved
        ? settingsText(language, "连接已保存，等待测试通过。", "Connection saved; test still needs to pass.")
        : savedProviderProfilesAvailable
          ? settingsText(language, "先应用一个保存的连接。", "Apply a saved profile first.")
          : settingsText(language, "填写 provider、protocol、模型和 API key。", "Fill provider, protocol, base URL, model, and API key.");
  const draftConnectionFactsChanged =
    providerHasDraftChanges &&
    (draftProtocol !== savedProtocol ||
      normalizedDraftBaseUrl !== normalizedSavedBaseUrl ||
      providerDraft.model.trim() !== provider.model.trim() ||
      providerDraftHasApiKey);
  const providerSetupChecks = [
    {
      id: "provider",
      label: copy.provider,
      value: provider.name || providerDraft.name || copy.notConfigured,
      state: provider.name || providerDraft.name ? "ok" : "missing",
    },
    {
      id: "protocol",
      label: settingsSupportPhrase(language, "protocol"),
      value: localizedSelectedProtocolLabel,
      state: draftProtocol === savedProtocol ? "ok" : "warn",
    },
    {
      id: "model",
      label: copy.model,
      value: providerHasDraftChanges
        ? providerDraft.model || copy.notConfigured
        : provider.model || copy.notConfigured,
      state: providerHasDraftChanges
        ? providerDraft.model
          ? "ok"
          : "missing"
        : provider.model
          ? "ok"
          : "missing",
    },
    {
      id: "key",
      label: copy.apiKey,
      value: providerApiKeyDraftStatus.value,
      state: providerApiKeyDraftStatus.state,
    },
    {
      id: "test",
      label: copy.lastTest,
      value: draftConnectionFactsChanged
        ? settingsText(language, "草稿尚未测试", "Draft not tested")
        : lastTestLabel,
      state: providerTestPending ? "warn" : draftConnectionFactsChanged ? "warn" : providerTestPassed ? "ok" : provider.configured ? "warn" : "missing",
    },
  ];
  const canRetestProvider = providerDraftReadyForTest && !providerTestPending;
  const providerNeedsFirstTest =
    providerSaved && provider.apiKeyConfigured && !providerHasDraftChanges && !lastTest?.checkedAt;
  const providerNeedsRetest =
    providerSaved &&
    provider.apiKeyConfigured &&
    !providerHasDraftChanges &&
    !shouldSurfaceRecentTestFailure &&
    (providerNeedsFirstTest ||
      providerTestFreshness !== "fresh" ||
      (lastTest?.ok === true && (!providerTestReadiness.ready || !providerStreamingReady)));
  const availabilityMode: ProviderSendStateStatus | "draft" | "recent_failure" | "needs_test" | "warming" = providerHasDraftChanges
    ? "draft"
    : providerTestPending
      ? "warming"
      : shouldSurfaceRecentTestFailure
        ? "recent_failure"
        : providerNeedsRetest
          ? "needs_test"
          : coachSendState.status;
  const shouldRoutePrimaryToSavedProfiles =
    !providerHasDraftChanges && !providerSaved && savedProviderProfilesAvailable;
  const shouldOfferRecommendedProviderTemplate =
    Boolean(onUseProviderTemplateLabel) &&
    !providerSaved &&
    !providerHasDraftChanges &&
    !savedProviderProfilesAvailable;
  const shouldOpenProviderDetails =
    !providerHasDraftChanges &&
    !providerSaved &&
    !shouldRoutePrimaryToSavedProfiles &&
    !shouldOfferRecommendedProviderTemplate;
  const draftNeedsModelChoice = providerHasDraftChanges && !currentDraftModel;
  const hasDiscoveredDraftModels = draftNeedsModelChoice && availableModels.length > 0;
  const canFindDraftModels = draftNeedsModelChoice && !hasDiscoveredDraftModels && canRefreshModels;
  const modelDiscoveryGuidanceActive = canFindDraftModels || hasDiscoveredDraftModels;
  const showSecondaryModelDiscoveryAction = !canFindDraftModels;
  const showProviderDetailActions =
    !modelDiscoveryGuidanceActive || showSecondaryModelDiscoveryAction;
  const shouldRepairDraftModelPolicy =
    providerHasDraftChanges && currentDraftModelBlockedByPolicy;
  const shouldFocusDraftApiKey =
    providerHasDraftChanges &&
    providerDraftFieldsReady &&
    !providerDraftHasApiKey &&
    !providerDraftCanReuseSavedApiKey &&
    !draftIsLocalService;
  const shouldCompleteDraftSetup =
    providerHasDraftChanges &&
    !providerDraftReadyForTest &&
    !canFindDraftModels &&
    !hasDiscoveredDraftModels;
  const shouldWaitForProviderTest = providerTestPending;
  const shouldRepairProviderCredentials =
    providerCredentialsRejected && !providerHasDraftChanges && !providerTestPassed;

  return {
    availabilityMode,
    canFindDraftModels,
    canRetestProvider,
    canSaveProviderConnection,
    draftNeedsModelChoice,
    hasDiscoveredDraftModels,
    localizedCalmIntro,
    providerNeedsRetest,
    providerPrimaryAction,
    providerSetupChecks,
    saveProviderConnectionLabel,
    saveProviderConnectionTitle,
    shouldCompleteDraftSetup,
    shouldFocusDraftApiKey,
    shouldOfferRecommendedProviderTemplate,
    shouldOpenProviderDetails,
    shouldRepairDraftModelPolicy,
    shouldRepairProviderCredentials,
    shouldRoutePrimaryToSavedProfiles,
    shouldWaitForProviderTest,
    showProviderDetailActions,
  };
}

export type UseProviderSetupChecksResult = ReturnType<typeof useProviderSetupChecks>;
