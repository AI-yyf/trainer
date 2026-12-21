import { sidecarRestartCopy } from "../../../lib/i18n/segments/providerSettingsCopy";
import { DoneIcon, ReloadIcon } from "../../icons/inline";
import { SettingsPreferencesIcon, SettingsSkillsIcon } from "../../icons/navigation/settingsNav";
import { formatTokenValue, settingsPhrase, settingsStatusPhrase } from "../coachSettingsHelpers";
import { settingsText } from "../settingsText";
import type { UseAvailabilitySetupStateResult } from "./useAvailabilitySetupState";
import type { UseDraftCatalogAndDiscoveryResult } from "./useDraftCatalogAndDiscovery";
import type { UseModelPickerStateResult } from "./useModelPickerState";
import type { UseProviderHealthAndDefaultsResult } from "./useProviderHealthAndDefaults";
import type { UseProviderLabelsAndCapabilitiesResult } from "./useProviderLabelsAndCapabilities";
import type { UseProviderSetupChecksResult } from "./useProviderSetupChecks";
import type { UseProviderTransportReadinessResult } from "./useProviderTransportReadiness";
import type { UseSettingsCoreBaseResult } from "./useSettingsCoreBase";
import type { UseSettingsNavigationAndInsightsResult } from "./useSettingsNavigationAndInsights";
import type { ReactNode } from "react";

export function useAvailabilityCtaState(
  base: UseSettingsCoreBaseResult,
  nav: UseSettingsNavigationAndInsightsResult,
  health: UseProviderHealthAndDefaultsResult,
  transport: UseProviderTransportReadinessResult,
  modelPicker: UseModelPickerStateResult,
  capabilities: UseProviderLabelsAndCapabilitiesResult,
  discovery: UseDraftCatalogAndDiscoveryResult,
  setupChecks: UseProviderSetupChecksResult,
  availability: UseAvailabilitySetupStateResult,
) {
  const {
    copy,
    language,
    onRefreshProviderModels,
    onRestartSidecar,
    onSaveProvider,
    onTestProvider,
    onUseProviderTemplateLabel,
    provider,
    providerDraft,
  } = base;
  const {
    connectionView,
    modelPickerRef,
    modelSearchInputRef,
    modelSelectRef,
    setConnectionView,
    setModelPickerOpen,
    setProviderTemplatesFocusRequested,
  } = nav;
  const {
    backendRecovery,
    backendStarting,
    canRestartSidecar,
    lastTestDetail,
    lastTestFailure,
    providerCoachReady,
    providerIsLocalService,
    providerNeedsApiKey,
    providerSaved,
    providerTestPassed,
    providerTestPending,
    providerTestTransportFailed,
    safeProviderFailureHint,
  } = health;
  const { providerHasDraftChanges } = transport;
  const { currentDraftModelPolicyMessage, showModelSearchInput } = modelPicker;
  const { canSaveProviderProfile, providerProfiles } = capabilities;
  const {
    modelDiscoveryActionDetail,
    modelDiscoveryActionLabel,
    modelDiscoveryBlockedReason,
  } = discovery;
  const {
    availabilityMode,
    canFindDraftModels,
    canRetestProvider,
    canSaveProviderConnection,
    hasDiscoveredDraftModels,
    providerNeedsRetest,
    saveProviderConnectionLabel,
    shouldCompleteDraftSetup,
    shouldFocusDraftApiKey,
    shouldOfferRecommendedProviderTemplate,
    shouldOpenProviderDetails,
    shouldRepairDraftModelPolicy,
    shouldRepairProviderCredentials,
    shouldRoutePrimaryToSavedProfiles,
    shouldWaitForProviderTest,
  } = setupChecks;
  const {
    localizedResolvedAvailabilityDetail,
    localizedResolvedAvailabilityHeadline,
    openProviderApiKey,
    openSavedProviderProfiles,
    providerSetupReason,
    workspaceRootMissing,
  } = availability;
  const showConnectionForm = providerSaved
    ? providerHasDraftChanges || connectionView === "edit"
    : connectionView === "edit";
  // The compact summary owns the auto view. The moment the form opens, the
  // profile directory must return so "Save as connection" can still mint a
  // second profile from the current draft.
  const providerIdentityListVisible =
    showConnectionForm ||
    providerProfiles.length > 1 ||
    (!providerSaved && canSaveProviderProfile);
  const showConnectionSummary =
    providerSaved && !providerHasDraftChanges && connectionView === "auto" && !providerIdentityListVisible;
  const showProviderTemplates = Boolean(onUseProviderTemplateLabel) && connectionView === "add";
  const showQuickSetup = !providerSaved && connectionView === "auto";
  const showAvailabilityStrip =
    !showConnectionSummary &&
    providerSetupReason !== "workspace_untrusted" &&
    (Boolean(backendRecovery) ||
      ((!providerCoachReady || Boolean(lastTestFailure) || providerTestTransportFailed) && showConnectionForm));
  const connectionHost = (provider.baseUrl || providerDraft.baseUrl || "")
    .replace(/^https?:\/\//i, "")
    .split("/")[0];
  const focusProviderTemplatePicker = () => {
    setConnectionView("add");
    setProviderTemplatesFocusRequested(true);
  };
  const focusDraftModelPicker = () => {
    setConnectionView("edit");
    setModelPickerOpen(true);
    window.requestAnimationFrame(() => {
      const picker = modelPickerRef.current;
      if (!picker) {
        return;
      }
      picker.scrollIntoView({ block: "nearest" });
      if (showModelSearchInput) {
        modelSearchInputRef.current?.focus();
        return;
      }
      modelSelectRef.current?.focus();
    });
  };
  const displayAvailabilityHeadline = backendRecovery ? backendRecovery.title : shouldOfferRecommendedProviderTemplate
    ? settingsPhrase(language, "chooseProviderTemplate")
    : shouldRoutePrimaryToSavedProfiles
      ? settingsText(language, "先应用一个已保存的 profile", "Apply a saved profile first")
      : localizedResolvedAvailabilityHeadline;
  const workspaceRootReminder = settingsText(language, "先选择学习文件夹，否则对话和训练无法使用。", "Choose a learning folder first — Coach and Training cannot work without it.");
  const displayAvailabilityDetail = (
    workspaceRootMissing
      ? `${workspaceRootReminder} `
      : ""
  ) + (backendRecovery
    ? backendStarting ? backendRecovery.detail : sidecarRestartCopy(language).detail
    : shouldOfferRecommendedProviderTemplate
    ? settingsPhrase(language, "chooseProviderTemplateDetail")
    : shouldRoutePrimaryToSavedProfiles
      ? settingsText(language, "当前工作区还没有启用中的 provider，但下面已经有可复用的 profiles。", "This workspace has no active provider yet, but reusable profiles are already available below.")
      : localizedResolvedAvailabilityDetail);
  const showAvailabilityPrimaryAction =
    Boolean(backendRecovery) || workspaceRootMissing || availabilityMode !== "ready" || Boolean(onTestProvider);
  const resolvedAvailabilityPrimaryLabel = canFindDraftModels
    ? modelDiscoveryActionLabel
    : hasDiscoveredDraftModels
      ? settingsPhrase(language, "chooseModel")
      : shouldRepairDraftModelPolicy
        ? settingsPhrase(language, "chooseModel")
      : shouldFocusDraftApiKey
        ? settingsPhrase(language, "addApiKey")
      : shouldCompleteDraftSetup
      ? settingsPhrase(language, "connectionFieldsAndKey")
      : shouldWaitForProviderTest
        ? settingsStatusPhrase(language, "checking")
        : shouldRepairProviderCredentials
          ? settingsPhrase(language, "addApiKey")
        : providerHasDraftChanges && canSaveProviderConnection
          ? saveProviderConnectionLabel
          : providerHasDraftChanges
          ? settingsPhrase(language, "testDraftConnection")
          : providerNeedsRetest
                ? copy.test
                : shouldRoutePrimaryToSavedProfiles
                  ? settingsText(language, "\u6253\u5F00 profiles", "Open profiles")
                  : canRetestProvider
                    ? settingsPhrase(language, "testAgain")
                    : providerSaved && providerNeedsApiKey
                      ? settingsPhrase(language, "addApiKey")
                      : shouldOpenProviderDetails
                        ? settingsPhrase(language, "connectionFieldsAndKey")
                        : copy.setupAction;
  const resolvedAvailabilityPrimaryDetail = canFindDraftModels
    ? modelDiscoveryActionDetail
    : hasDiscoveredDraftModels
      ? settingsPhrase(language, "chooseModelDetail")
      : shouldRepairDraftModelPolicy
        ? currentDraftModelPolicyMessage ?? modelDiscoveryBlockedReason
      : shouldFocusDraftApiKey
        ? settingsPhrase(language, "addApiKeyDetail")
      : shouldCompleteDraftSetup
      ? modelDiscoveryBlockedReason
      : shouldWaitForProviderTest
        ? settingsStatusPhrase(language, "checking")
        : shouldRepairProviderCredentials
          ? settingsPhrase(language, "addApiKeyDetail")
        : providerHasDraftChanges && canSaveProviderConnection
          ? settingsPhrase(language, "saveToApply")
          : providerHasDraftChanges
          ? settingsPhrase(language, "testDraftConnectionDetail")
          : providerNeedsRetest
            ? settingsPhrase(language, "verifyConnectionDetail")
            : canRetestProvider
              ? settingsPhrase(language, "testCurrentConnection")
              : shouldRoutePrimaryToSavedProfiles
                ? settingsText(language, "\u76F4\u63A5\u6253\u5F00\u4E0B\u65B9\u7684 profiles\u3002", "Open the saved profiles below.")
                : shouldOpenProviderDetails
                  ? copy.modelHint
                  : settingsPhrase(language, "saveToApply");
  const resolvedAvailabilityPrimaryIcon =
    canFindDraftModels
      ? <ReloadIcon size={14} />
      : hasDiscoveredDraftModels
        ? <DoneIcon size={14} />
        : shouldRepairDraftModelPolicy
          ? <SettingsPreferencesIcon size={14} />
        : shouldFocusDraftApiKey
          ? <SettingsPreferencesIcon size={14} />
        : shouldCompleteDraftSetup
        ? <SettingsPreferencesIcon size={14} />
        : shouldWaitForProviderTest
          ? <ReloadIcon size={14} />
          : shouldRepairProviderCredentials
            ? <SettingsPreferencesIcon size={14} />
          : canRetestProvider
              ? <ReloadIcon size={14} />
              : shouldOpenProviderDetails
                ? <SettingsPreferencesIcon size={14} />
                : <DoneIcon size={14} />;
  const resolvedAvailabilityPrimaryAction =
    canFindDraftModels
      ? onRefreshProviderModels
      : hasDiscoveredDraftModels
        ? focusDraftModelPicker
        : shouldRepairDraftModelPolicy
          ? focusDraftModelPicker
        : shouldFocusDraftApiKey
          ? openProviderApiKey
        : shouldCompleteDraftSetup
        ? () => setConnectionView("edit")
        : shouldWaitForProviderTest
          ? undefined
          : shouldRepairProviderCredentials
            ? openProviderApiKey
          : shouldRoutePrimaryToSavedProfiles
              ? openSavedProviderProfiles
              : providerHasDraftChanges && canSaveProviderConnection
                ? onSaveProvider
              : canRetestProvider
                ? onTestProvider
                : shouldOpenProviderDetails
                  ? () => setConnectionView("edit")
                  : onSaveProvider;
  const effectiveAvailabilityPrimaryCta: {
    label: string;
    detail: string;
    icon: ReactNode;
    action?: (() => void) | undefined;
  } =
    backendStarting
      ? { label: backendRecovery?.title ?? "", detail: backendRecovery?.detail ?? "", icon: <ReloadIcon size={14} /> }
      : canRestartSidecar
        ? {
            ...sidecarRestartCopy(language),
            icon: <ReloadIcon size={14} />,
            action: onRestartSidecar,
          }
      : shouldOfferRecommendedProviderTemplate
      ? {
          label: settingsPhrase(language, "chooseProviderTemplate"),
          detail: settingsPhrase(language, "chooseProviderTemplateDetail"),
          icon: <SettingsSkillsIcon size={14} />,
          action: focusProviderTemplatePicker,
        }
        : shouldRepairProviderCredentials
              ? {
                  label: settingsPhrase(language, "addApiKey"),
                  detail: settingsPhrase(language, "addApiKeyDetail"),
                  icon: <SettingsPreferencesIcon size={14} />,
                  action: openProviderApiKey,
                }
              : providerSaved && providerNeedsApiKey && !providerHasDraftChanges
                  ? {
                      label: settingsPhrase(language, "addApiKey"),
                      detail: settingsPhrase(language, "addApiKeyDetail"),
                      icon: <DoneIcon size={14} />,
                      action: openProviderApiKey,
                    }
                  : {
                      label: resolvedAvailabilityPrimaryLabel,
                      detail: resolvedAvailabilityPrimaryDetail,
                      icon: resolvedAvailabilityPrimaryIcon,
                      action: resolvedAvailabilityPrimaryAction,
                    };
  const effectiveAvailabilityPrimaryTone: "accent" | "ghost" =
    availabilityMode === "ready" && !providerHasDraftChanges ? "ghost" : "accent";
  const connectionTestFailed = Boolean(lastTestFailure) || providerTestTransportFailed;
  const connectionReadyForUse =
    providerSaved &&
    !providerHasDraftChanges &&
    provider.configured &&
    (Boolean(provider.apiKeyConfigured) || providerIsLocalService) &&
    !connectionTestFailed;
  const connectionModelFull = provider.model || providerDraft.model || copy.notConfigured;
  const connectionModelLimitSummary = [
    provider.contextWindowTokens ? `ctx ${formatTokenValue(provider.contextWindowTokens)}` : null,
    provider.maxOutputTokens ? `out ${formatTokenValue(provider.maxOutputTokens)}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const connectionModelSummary =
    (provider.model || providerDraft.model || "").replace(/^MiniMax-/i, "") || copy.notConfigured;
  const connectionSummaryStatusLabel = providerTestPending
    ? settingsText(language, "检查中", "Checking")
    : providerTestPassed
      ? settingsText(language, "已就绪", "Ready")
      : connectionTestFailed
        ? copy.lastTestFailed
        : providerSaved
          ? settingsText(language, "未实测", "Not tested")
          : settingsText(language, "未配置", "Not set");
  const connectionSummaryNote = providerTestPassed
    ? lastTestDetail
    : connectionTestFailed
      ? lastTestDetail ?? safeProviderFailureHint
      : providerSaved
        ? settingsText(
            language,
            "可直接使用；测试可选。",
            "Ready to use; testing is optional.",
          )
        : lastTestDetail;

  return {
    connectionHost,
    connectionModelFull,
    connectionModelLimitSummary,
    connectionModelSummary,
    connectionReadyForUse,
    connectionSummaryNote,
    connectionSummaryStatusLabel,
    connectionTestFailed,
    displayAvailabilityDetail,
    displayAvailabilityHeadline,
    effectiveAvailabilityPrimaryCta,
    effectiveAvailabilityPrimaryTone,
    focusDraftModelPicker,
    providerIdentityListVisible,
    showAvailabilityPrimaryAction,
    showAvailabilityStrip,
    showConnectionForm,
    showConnectionSummary,
    showProviderTemplates,
    showQuickSetup,
  };
}

export type UseAvailabilityCtaStateResult = ReturnType<typeof useAvailabilityCtaState>;
