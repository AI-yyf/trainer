import {
  describeProviderSendState,
  describeProviderTestReadiness,
  hasSavedProviderProfiles,
  PROVIDER_TEST_FRESHNESS_WINDOW_MS,
  providerBaseUrlIsLocalService,
  providerErrorHint,
} from "../../../../../../shared/src/providerStatus";
import { selectScopedSettingsLastTest } from "../../../../../../shared/src/settingsCapabilityGovernance";
import {
  describeWorkspaceTrustState,
  normalizeWorkspaceTrustState,
} from "../../../../../../shared/src/workspaceTrustState";
import { providerRecoveryLocale } from "../../../app/providerRecoveryCopy";
import { providerFailureCopy } from "../../../lib/i18n/segments/providerSettingsCopy";
import type { WorkspaceMemoryToggles } from "../../../lib/types";
import {
  compactSummaryValue,
  describeProbeUsageDetail,
  formatTimestamp,
  normalizeComparablePath,
  settingsStatusPhrase,
  settingsSupportPhrase,
  streamingProbeIsVerified,
  stringifyNode,
} from "../coachSettingsHelpers";
import { settingsText } from "../settingsText";
import type { UseSettingsCoreBaseResult } from "./useSettingsCoreBase";
import type { UseSettingsNavigationAndInsightsResult } from "./useSettingsNavigationAndInsights";
import { useEffect, useState } from "react";

export function useProviderHealthAndDefaults(
  base: UseSettingsCoreBaseResult,
  nav: UseSettingsNavigationAndInsightsResult,
) {
  const {
    backendConnectionState,
    coachDefaults,
    coachSignal,
    coachStateSummary,
    copy,
    includeCurrentFile,
    includeDiagnostics,
    includeRelatedFiles,
    includeSelection,
    language,
    longTermMemoryStateLabel,
    onCoachDefaultsChange,
    onIncludeCurrentFileChange,
    onIncludeDiagnosticsChange,
    onIncludeRelatedFilesChange,
    onIncludeSelectionChange,
    onRestartSidecar,
    provider,
    providerStatus,
    resourceSandbox,
    reviewRhythmSummary,
    trainerProjects,
    trainerWorkspace,
    workspaceId,
    workspaceTrustState,
  } = base;
  const { tuneAdvancedContextKnob } = nav;
  const scopedLastTest = selectScopedSettingsLastTest(provider.lastTestResult, {
    workspaceId, providerProfileId: provider.profileId, baseUrl: provider.baseUrl, protocol: provider.protocol,
  });
  const scopedProvider = {
    ...provider,
    lastTestResult: scopedLastTest,
  };
  const providerTestCheckedAt = scopedLastTest?.checkedAt;
  const [providerTestClock, setProviderTestClock] = useState(() => Date.now());
  useEffect(() => {
    const checkedAtMs = Date.parse(providerTestCheckedAt ?? "");
    if (!Number.isFinite(checkedAtMs)) {
      return;
    }

    const now = Date.now();
    setProviderTestClock(now);
    const expiresAt = checkedAtMs + PROVIDER_TEST_FRESHNESS_WINDOW_MS;
    if (expiresAt <= now) {
      return;
    }

    const timeoutId = window.setTimeout(() => setProviderTestClock(Date.now()), expiresAt - now + 1);
    return () => window.clearTimeout(timeoutId);
  }, [providerTestCheckedAt]);
  const { memoryScope, workingSetMode, reviewCadence, reviewReminderMode, workspaceMemoryToggles } =
    coachDefaults;
  const managedDataSourceLabel =
    resourceSandbox?.source === "custom"
      ? copy.managedDataFolderCustom
      : copy.managedDataFolderRecommended;
  const managedDataEffectivePathKey = normalizeComparablePath(resourceSandbox?.effectivePath);
  const managedDataDefaultPathKey = normalizeComparablePath(resourceSandbox?.defaultPath);
  const managedDataConfiguredPathKey = normalizeComparablePath(resourceSandbox?.configuredPath);
  const showManagedDataRecommendedCard = Boolean(
    resourceSandbox?.defaultPath &&
      managedDataDefaultPathKey &&
      managedDataDefaultPathKey !== managedDataEffectivePathKey,
  );
  const showManagedDataCustomCard = Boolean(
    resourceSandbox?.configuredPath &&
      managedDataConfiguredPathKey &&
      managedDataConfiguredPathKey !== managedDataEffectivePathKey &&
      managedDataConfiguredPathKey !== managedDataDefaultPathKey,
  );
  const showManagedDataFallbackNote = Boolean(
    resourceSandbox?.configuredPath &&
      managedDataConfiguredPathKey &&
      managedDataConfiguredPathKey !== managedDataDefaultPathKey,
  );
  // Unified-root model (P0): data "at home" means the effective data directory
  // lives inside the workspace root (its .trainer/ data area). Anything else —
  // the app (globalStorage) default or an arbitrary custom folder — surfaces
  // the one-click move-under-root action.
  const managedDataUnderRoot = Boolean(
    resourceSandbox?.effectivePath &&
      trainerWorkspace?.rootPath &&
      managedDataEffectivePathKey?.startsWith(
        normalizeComparablePath(trainerWorkspace.rootPath) ?? "\u0000",
      ),
  );
  // Settings "added projects" rows (reference-only removal; host confirms).
  const addedProjectRows = trainerProjects?.projects ?? [];

  const memoryScopeLabel =
    memoryScope === "project"
      ? copy.memoryScopeProject
      : memoryScope === "personal"
        ? copy.memoryScopePersonal
        : copy.memoryScopeSession;
  const workingSetLabel =
    workingSetMode === "focused"
      ? copy.workingSetFocused
      : workingSetMode === "broad"
        ? copy.workingSetBroad
         : copy.workingSetBalanced;
  const lastTest = scopedLastTest;
  const providerTestReadiness = describeProviderTestReadiness(scopedProvider, language, providerTestClock);
  const providerTestFreshness = providerTestReadiness.freshness;
  const providerTestFeedback =
    providerStatus?.feedback?.actionKind === "test-provider" ? providerStatus.feedback : undefined;
  const providerTestPending = providerTestFeedback?.tone === "pending";
  const providerTestTransportFailed = providerTestFeedback?.tone === "fail";
  const providerTestPassed =
    providerTestReadiness.ready && !providerTestPending && !providerTestTransportFailed;
  const coachSendState = describeProviderSendState(scopedProvider, language, providerTestClock);
  // Keep the normalized catalog state alongside the provider facts so every
  // downstream readiness branch reads an initialized value.
  const modelListStatus = provider.modelListStatus ?? "idle";
  const resolvedWorkspaceTrustState = normalizeWorkspaceTrustState(workspaceTrustState);
  const workspaceTrustSentence = describeWorkspaceTrustState(resolvedWorkspaceTrustState, language);
  const providerSaved = provider.configured;
  const savedProviderProfilesAvailable = hasSavedProviderProfiles(provider);
  const providerStreamingReady = streamingProbeIsVerified(lastTest);
  // Send readiness is configuration completeness only (P0 save-and-go): a
  // passing test and a verified streaming probe stay as diagnostic facts below,
  // never as a send gate.
  const providerIsLocalService = providerBaseUrlIsLocalService(provider.baseUrl);
  const providerCoachReady = !coachSendState.blocked;
  const providerNeedsApiKey =
    providerSaved && !provider.apiKeyConfigured && !providerIsLocalService;
  const providerCoachBlockReason = coachSendState.blocked
    ? coachSendState.reason
    : undefined;
  const reviewSummary = reviewRhythmSummary ?? copy.off;
  const teachingStyleItems = [
    { label: copy.auto, value: "auto" as const },
    { label: copy.teachingGuided, value: "guided" as const },
    { label: copy.teachingConceptFirst, value: "concept-first" as const },
    { label: copy.teachingHandsOn, value: "hands-on" as const },
    { label: copy.teachingChallenging, value: "challenging" as const },
  ];
  const lastTestFailure =
    lastTest?.ok === false && providerTestFreshness === "fresh" ? lastTest : undefined;
  const providerFailureCategory =
    lastTestFailure?.errorCategory ??
    (lastTestFailure?.status === "failed" ? "test_failed" : lastTestFailure?.status) ??
    provider.modelErrorCategory ??
    (providerTestTransportFailed ? "test_failed" : undefined);
  // Starting is not a user-visible preparation state: Settings renders the
  // saved connection immediately and the sidecar catches up underneath.
  const backendStarting = false;
  const backendUnavailable = backendConnectionState === "offline" ||
    (backendConnectionState === undefined && providerFailureCategory === "sidecar_unavailable");
  const backendRecovery = backendStarting || backendUnavailable
    ? providerRecoveryLocale(language).summary[backendStarting ? "starting" : "offline"]
    : undefined;
  const canRestartSidecar = backendUnavailable && Boolean(onRestartSidecar);
  const modelSelectionNeedsRecovery =
    provider.modelListStatus === "error" ||
    providerFailureCategory === "model_not_found" ||
    providerFailureCategory === "model_not_supported" ||
    providerFailureCategory === "model_unsupported";
  const providerCredentialsRejected =
    providerFailureCategory === "invalid_key_or_permission" ||
    providerFailureCategory === "invalid_api_key" ||
    providerFailureCategory === "authentication_failed";
  const providerFailureState = providerFailureCopy(providerFailureCategory, language);

  const safeProviderFailureHint =
    providerErrorHint({ modelErrorCategory: providerFailureCategory }, language) ??
    (settingsText(language, "请检查连接设置后重试。", "Check the connection settings and try again."));
  const lastTestLabel = providerTestPending
    ? settingsStatusPhrase(language, "checking")
    : providerTestTransportFailed
      ? copy.lastTestFailed
      : lastTest
        ? providerTestPassed
          ? copy.lastTestPassed
          : lastTest.ok || providerTestFreshness !== "fresh"
            ? settingsStatusPhrase(language, "connectionNeedsTest")
            : lastTest.status === "missing_api_key" || lastTest.status === "incomplete"
              ? copy.lastTestNeedsSetup
              : copy.lastTestFailed
        : copy.lastTestNever;
  const probeUsageDetail = describeProbeUsageDetail(lastTest?.probeUsage, language);
  const lastTestDetail = lastTest
    ? `${formatTimestamp(lastTest.checkedAt, language)} · ${
        providerTestPassed
          ? settingsSupportPhrase(language, "connectionVerified")
          : lastTest.ok || providerTestFreshness !== "fresh"
            ? settingsStatusPhrase(language, "connectionSavedNeedsTest")
            : safeProviderFailureHint
      }${probeUsageDetail ? ` · ${probeUsageDetail}` : ""}`
    : undefined;
  const localizedLastTestDetail = lastTestDetail;
  const rawCoachStateText = stringifyNode(coachStateSummary) ?? (coachStateSummary ? settingsStatusPhrase(language, "available") : undefined);
  const localizedCoachStateText = rawCoachStateText && (language === "en-US" || !/^Current coaching focus:/i.test(rawCoachStateText.trim())) ? rawCoachStateText : undefined;
  const runtimeSummary = compactSummaryValue(
    [longTermMemoryStateLabel, reviewSummary !== copy.off ? reviewSummary : null, coachSignal].filter(
      Boolean,
    ) as string[],
    longTermMemoryStateLabel ?? copy.off,
  );
  const memoryScopeRuntimeSummary =
    memoryScope === "personal"
      ? copy.memoryScopeRuntimePersonal
      : memoryScope === "session"
        ? copy.memoryScopeRuntimeSession
        : copy.memoryScopeRuntimeProject;
  const reviewCadenceItems = [
    { label: settingsText(language, "轻", "Light"), value: "light" as const },
    { label: settingsText(language, "标准", "Standard"), value: "steady" as const },
    { label: settingsText(language, "积极", "Active"), value: "active" as const },
  ];
  const reviewReminderItems = [
    { label: settingsText(language, "到期时", "Due"), value: "due" as const },
    { label: settingsText(language, "提前", "Ahead"), value: "ahead" as const },
    { label: settingsText(language, "合并", "Digest"), value: "digest" as const },
  ];

  const updateWorkspaceMemoryToggles = (patch: Partial<WorkspaceMemoryToggles>) => {
    onCoachDefaultsChange?.({
      workspaceMemoryToggles: {
        ...workspaceMemoryToggles,
        ...patch,
      },
    });
  };

  const contextRows = [
    {
      label: copy.currentFile,
      enabled: includeCurrentFile,
      detail: copy.contextCurrentFileHint,
      onToggle: () => tuneAdvancedContextKnob(() => onIncludeCurrentFileChange?.(!includeCurrentFile)),
    },
    {
      label: copy.selection,
      enabled: includeSelection,
      detail: copy.contextSelectionHint,
      onToggle: () => tuneAdvancedContextKnob(() => onIncludeSelectionChange?.(!includeSelection)),
    },
    {
      label: copy.diagnostics,
      enabled: includeDiagnostics,
      detail: copy.contextDiagnosticsHint,
      onToggle: () => tuneAdvancedContextKnob(() => onIncludeDiagnosticsChange?.(!includeDiagnostics)),
    },
    {
      label: copy.relatedFiles,
      enabled: includeRelatedFiles,
      detail: copy.contextRelatedFilesHint,
      onToggle: () => tuneAdvancedContextKnob(() => onIncludeRelatedFilesChange?.(!includeRelatedFiles)),
    },
  ];
  const attachedContextSummary = compactSummaryValue(
    contextRows.filter((row) => row.enabled).map((row) => row.label),
    copy.off,
  );

  return {
    addedProjectRows,
    attachedContextSummary,
    backendRecovery,
    backendStarting,
    backendUnavailable,
    canRestartSidecar,
    coachSendState,
    contextRows,
    lastTest,
    lastTestDetail,
    lastTestFailure,
    lastTestLabel,
    localizedCoachStateText,
    localizedLastTestDetail,
    managedDataSourceLabel,
    managedDataUnderRoot,
    memoryScope,
    memoryScopeLabel,
    memoryScopeRuntimeSummary,
    modelListStatus,
    modelSelectionNeedsRecovery,
    providerCoachBlockReason,
    providerCoachReady,
    providerCredentialsRejected,
    providerFailureState,
    providerIsLocalService,
    providerNeedsApiKey,
    providerSaved,
    providerStreamingReady,
    providerTestFeedback,
    providerTestFreshness,
    providerTestPassed,
    providerTestPending,
    providerTestReadiness,
    providerTestTransportFailed,
    resolvedWorkspaceTrustState,
    reviewCadence,
    reviewCadenceItems,
    reviewReminderItems,
    reviewReminderMode,
    runtimeSummary,
    safeProviderFailureHint,
    savedProviderProfilesAvailable,
    showManagedDataCustomCard,
    showManagedDataFallbackNote,
    showManagedDataRecommendedCard,
    teachingStyleItems,
    updateWorkspaceMemoryToggles,
    workingSetLabel,
    workingSetMode,
    workspaceMemoryToggles,
    workspaceTrustSentence,
  };
}

export type UseProviderHealthAndDefaultsResult = ReturnType<typeof useProviderHealthAndDefaults>;
