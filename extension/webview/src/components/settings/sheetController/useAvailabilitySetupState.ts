import {
  deriveProviderSetupState,
  type ProviderSetupReason,
} from "../../../../../../shared/src/providerSetupState";
import { providerRecoveryLocale } from "../../../app/providerRecoveryCopy";
import { settingsPhrase, settingsStatusPhrase } from "../coachSettingsHelpers";
import { settingsText } from "../settingsText";
import type { UseDraftCatalogAndDiscoveryResult } from "./useDraftCatalogAndDiscovery";
import type { UseModelPickerStateResult } from "./useModelPickerState";
import type { UseProviderHealthAndDefaultsResult } from "./useProviderHealthAndDefaults";
import type { UseProviderLabelsAndCapabilitiesResult } from "./useProviderLabelsAndCapabilities";
import type { UseProviderSetupChecksResult } from "./useProviderSetupChecks";
import type { UseProviderTransportReadinessResult } from "./useProviderTransportReadiness";
import type { UseSettingsCoreBaseResult } from "./useSettingsCoreBase";
import type { UseSettingsNavigationAndInsightsResult } from "./useSettingsNavigationAndInsights";
import { useEffect } from "react";

export function useAvailabilitySetupState(
  base: UseSettingsCoreBaseResult,
  nav: UseSettingsNavigationAndInsightsResult,
  health: UseProviderHealthAndDefaultsResult,
  transport: UseProviderTransportReadinessResult,
  modelPicker: UseModelPickerStateResult,
  capabilities: UseProviderLabelsAndCapabilitiesResult,
  discovery: UseDraftCatalogAndDiscoveryResult,
  setupChecks: UseProviderSetupChecksResult,
) {
  const { copy, language, trainerWorkspace } = base;
  const {
    apiKeyInputRef,
    providerApiKeyFocusRequested,
    providerDirectoryRef,
    providerProfilesFocusRequested,
    providerTemplatesFocusRequested,
    providerTemplatesRef,
    setConnectionView,
    setProviderApiKeyFocusRequested,
    setProviderProfilesFocusRequested,
    setProviderTemplatesFocusRequested,
  } = nav;
  const {
    backendRecovery,
    backendStarting,
    backendUnavailable,
    providerCredentialsRejected,
    providerFailureState,
    providerNeedsApiKey,
    providerTestPending,
  } = health;
  const { providerRequirementNote } = transport;
  const {
    availabilityFailureHint,
    currentDraftModelPolicyMessage,
    providerDraftReadyForTest,
  } = modelPicker;
  const { providerProfiles } = capabilities;
  const { modelDiscoveryBlockedReason } = discovery;
  const {
    availabilityMode,
    canFindDraftModels,
    draftNeedsModelChoice,
    hasDiscoveredDraftModels,
    providerNeedsRetest,
    providerPrimaryAction,
    shouldFocusDraftApiKey,
    shouldRepairDraftModelPolicy,
  } = setupChecks;
  const workspaceRootMissing =
    !trainerWorkspace?.rootPath?.trim() || trainerWorkspace?.status === "root-missing";

  // Explicit provider setup state machine (replaces the nested availability
  // ternaries). `providerConnectionSetup` ignores the workspace gates so the
  // connection-specific copy survives under a root/trust headline.
  const providerConnectionSetup = deriveProviderSetupState({
    workspaceRootMissing: false,
    workspaceTrusted: true,
    availabilityMode,
    draftNeedsModelChoice,
    draftModelDiscoveryPossible: canFindDraftModels,
    draftHasDiscoveredModels: hasDiscoveredDraftModels,
    draftModelBlockedByPolicy: shouldRepairDraftModelPolicy,
    draftNeedsApiKey: shouldFocusDraftApiKey,
    draftReadyForTest: providerDraftReadyForTest,
    draftTestPending: providerTestPending,
    savedNeedsKey: providerNeedsApiKey,
    savedCredentialsRejected: providerCredentialsRejected,
    savedNeedsTest: providerNeedsRetest,
  });
  const providerSetupStateInfo = deriveProviderSetupState({
    workspaceRootMissing,
    // Trust keeps its dedicated always-visible row below (workspace trust
    // sentence), so the availability verdict stays on the connection state.
    workspaceTrusted: true,
    availabilityMode,
    draftNeedsModelChoice,
    draftModelDiscoveryPossible: canFindDraftModels,
    draftHasDiscoveredModels: hasDiscoveredDraftModels,
    draftModelBlockedByPolicy: shouldRepairDraftModelPolicy,
    draftNeedsApiKey: shouldFocusDraftApiKey,
    draftReadyForTest: providerDraftReadyForTest,
    draftTestPending: providerTestPending,
    savedNeedsKey: providerNeedsApiKey,
    savedCredentialsRejected: providerCredentialsRejected,
    savedNeedsTest: providerNeedsRetest,
  });
  const providerSetupReason = providerSetupStateInfo.reason;
  const providerConnectionReason = providerConnectionSetup.reason;
  const PROVIDER_SETUP_STRIP_TONE: Record<ProviderSetupReason, "connected" | "pending" | "warn" | "offline"> = {
    workspace_root_missing: "warn",
    workspace_untrusted: "warn",
    draft_model_search: "pending",
    draft_model_pick: "pending",
    draft_model_policy: "warn",
    draft_needs_key: "pending",
    draft_incomplete: "pending",
    draft_await_test: "pending",
    draft_ready: "pending",
    saved_needs_key: "warn",
    credentials_rejected: "warn",
    saved_needs_test: "warn",
    provider_failure: "warn",
    checking: "pending",
    refreshing: "pending",
    fresh_setup: "offline",
    ready: "connected",
  };
  const resolvedAvailabilityTone: "connected" | "pending" | "warn" | "offline" =
    backendStarting ? "pending" : backendUnavailable ? "offline" : PROVIDER_SETUP_STRIP_TONE[providerSetupReason];
  const PROVIDER_SETUP_STATUS_COPY: Record<ProviderSetupReason, string> = {
    workspace_root_missing: settingsText(language, "待选目录", "No folder yet"),
    workspace_untrusted: settingsText(language, "待信任", "Trust needed"),
    draft_model_search: settingsStatusPhrase(language, "draftNotApplied"),
    draft_model_pick: settingsStatusPhrase(language, "draftNotApplied"),
    draft_model_policy: settingsStatusPhrase(language, "draftNotApplied"),
    draft_needs_key: settingsStatusPhrase(language, "draftNotApplied"),
    draft_incomplete: settingsStatusPhrase(language, "draftNotApplied"),
    draft_await_test: settingsStatusPhrase(language, "draftNotApplied"),
    draft_ready: settingsStatusPhrase(language, "draftNotApplied"),
    saved_needs_key: settingsPhrase(language, "addApiKey"),
    credentials_rejected: providerFailureState.statusLabel,
    saved_needs_test: settingsStatusPhrase(language, "needsAttention"),
    provider_failure: providerFailureState.statusLabel,
    checking: settingsStatusPhrase(language, "checking"),
    refreshing: settingsStatusPhrase(language, "refreshing"),
    fresh_setup: settingsStatusPhrase(language, "setup"),
    ready: settingsStatusPhrase(language, "ready"),
  };
  const PROVIDER_SETUP_HEADLINE_COPY: Record<ProviderSetupReason, string> = {
    workspace_root_missing: settingsText(language, "先选择工作区根目录", "Choose a workspace root first"),
    workspace_untrusted: settingsText(language, "先信任此窗口", "Trust this window first"),
    draft_model_search: settingsStatusPhrase(language, "connectionDraftNotSaved"),
    draft_model_pick: settingsStatusPhrase(language, "connectionDraftNotSaved"),
    draft_model_policy: settingsPhrase(language, "chooseModel"),
    draft_needs_key: settingsStatusPhrase(language, "connectionDraftNotSaved"),
    draft_incomplete: settingsStatusPhrase(language, "connectionDraftNotSaved"),
    draft_await_test: settingsStatusPhrase(language, "connectionDraftNotSaved"),
    draft_ready: settingsStatusPhrase(language, "connectionDraftNotSaved"),
    saved_needs_key: settingsStatusPhrase(language, "apiKeyRequired"),
    credentials_rejected: providerFailureState.headline,
    saved_needs_test: settingsStatusPhrase(language, "connectionNeedsTest"),
    provider_failure: providerFailureState.headline,
    checking: settingsStatusPhrase(language, "checking"),
    refreshing: settingsStatusPhrase(language, "refreshing"),
    fresh_setup: settingsStatusPhrase(language, "setupModelAccess"),
    ready: settingsStatusPhrase(language, "modelReady"),
  };
  const localizedResolvedAvailabilityStatusLabel =
    backendRecovery
      ? providerRecoveryLocale(language).status[backendStarting ? "starting" : "offline"]
      : PROVIDER_SETUP_STATUS_COPY[providerSetupReason];
  const localizedResolvedAvailabilityHeadline =
    PROVIDER_SETUP_HEADLINE_COPY[providerSetupReason];
  const readyAvailabilityScopeDetail = `${copy.currentWorkspace} \u00b7 ${settingsStatusPhrase(
    language,
    "chatPlanTrainingUseThisConnection",
  )}`;
  const PROVIDER_CONNECTION_DETAIL: Record<ProviderSetupReason, string> = {
    workspace_root_missing: "",
    workspace_untrusted: "",
    draft_model_search: providerDraftReadyForTest
      ? settingsText(language, "当前草稿已经可以测试。保存后会成为当前连接。", "This draft can be tested now. Save when you want to apply it.")
      : settingsStatusPhrase(language, "saveBeforeTesting"),
    draft_model_pick: providerDraftReadyForTest
      ? settingsText(language, "当前草稿已经可以测试。保存后会成为当前连接。", "This draft can be tested now. Save when you want to apply it.")
      : settingsStatusPhrase(language, "saveBeforeTesting"),
    draft_model_policy: currentDraftModelPolicyMessage ?? modelDiscoveryBlockedReason,
    draft_needs_key: providerDraftReadyForTest
      ? settingsText(language, "当前草稿已经可以测试。保存后会成为当前连接。", "This draft can be tested now. Save when you want to apply it.")
      : settingsStatusPhrase(language, "saveBeforeTesting"),
    draft_incomplete: providerDraftReadyForTest
      ? settingsText(language, "当前草稿已经可以测试。保存后会成为当前连接。", "This draft can be tested now. Save when you want to apply it.")
      : settingsStatusPhrase(language, "saveBeforeTesting"),
    draft_await_test: providerDraftReadyForTest
      ? settingsText(language, "当前草稿已经可以测试。保存后会成为当前连接。", "This draft can be tested now. Save when you want to apply it.")
      : settingsStatusPhrase(language, "saveBeforeTesting"),
    draft_ready: providerDraftReadyForTest
      ? settingsText(language, "当前草稿已经可以测试。保存后会成为当前连接。", "This draft can be tested now. Save when you want to apply it.")
      : settingsStatusPhrase(language, "saveBeforeTesting"),
    saved_needs_key: providerRequirementNote ?? settingsStatusPhrase(language, "connectionSavedApiKeyMissing"),
    credentials_rejected: availabilityFailureHint ?? providerPrimaryAction,
    saved_needs_test: settingsStatusPhrase(language, "connectionSavedNeedsTest"),
    provider_failure:
      availabilityFailureHint
      ?? providerPrimaryAction,
    checking: settingsStatusPhrase(language, "checking"),
    refreshing: settingsStatusPhrase(language, "refreshing"),
    fresh_setup: providerRequirementNote ?? settingsStatusPhrase(language, "fillProviderFields"),
    ready: readyAvailabilityScopeDetail,
  };
  const PROVIDER_SETUP_DETAIL_COPY: Record<ProviderSetupReason, string> = {
    ...PROVIDER_CONNECTION_DETAIL,
    workspace_root_missing: PROVIDER_CONNECTION_DETAIL[providerConnectionReason],
    workspace_untrusted: PROVIDER_CONNECTION_DETAIL[providerConnectionReason],
  };
  const localizedResolvedAvailabilityDetail = PROVIDER_SETUP_DETAIL_COPY[providerSetupReason];
  useEffect(() => {
    if (!providerProfilesFocusRequested) {
      return;
    }

    const frameId = window.requestAnimationFrame(() => {
      const directory = providerDirectoryRef.current;
      if (!directory) {
        return;
      }

      directory.scrollIntoView({ block: "nearest" });
      const nextButton = directory.querySelector<HTMLButtonElement>(
        ".settings-provider-profile:not(:disabled)",
      );
      nextButton?.focus();
      setProviderProfilesFocusRequested(false);
    });

    return () => window.cancelAnimationFrame(frameId);
  }, [providerProfiles.length, providerProfilesFocusRequested]);

  useEffect(() => {
    if (!providerTemplatesFocusRequested) {
      return;
    }

    const frameId = window.requestAnimationFrame(() => {
      const templates = providerTemplatesRef.current;
      if (!templates) {
        return;
      }

      templates.scrollIntoView({ block: "nearest" });
      templates
        .querySelector<HTMLButtonElement>(".settings-provider-directory__item")
        ?.focus();
      setProviderTemplatesFocusRequested(false);
    });

    return () => window.cancelAnimationFrame(frameId);
  }, [providerTemplatesFocusRequested]);

  const openSavedProviderProfiles = () => {
    setProviderProfilesFocusRequested(true);
  };

  useEffect(() => {
    if (!providerApiKeyFocusRequested) {
      return;
    }

    const frameId = window.requestAnimationFrame(() => {
      const apiKeyInput = apiKeyInputRef.current;
      apiKeyInput?.scrollIntoView({ block: "center" });
      apiKeyInput?.focus({ preventScroll: true });
      setProviderApiKeyFocusRequested(false);
    });

    return () => window.cancelAnimationFrame(frameId);
  }, [providerApiKeyFocusRequested]);

  const openProviderApiKey = () => {
    setConnectionView("edit");
    setProviderApiKeyFocusRequested(true);
  };

  return {
    localizedResolvedAvailabilityDetail,
    localizedResolvedAvailabilityHeadline,
    localizedResolvedAvailabilityStatusLabel,
    openProviderApiKey,
    openSavedProviderProfiles,
    providerSetupReason,
    resolvedAvailabilityTone,
    workspaceRootMissing,
  };
}

export type UseAvailabilitySetupStateResult = ReturnType<typeof useAvailabilitySetupState>;
