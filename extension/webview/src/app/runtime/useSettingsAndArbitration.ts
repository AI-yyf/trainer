import { useCallback, useEffect, useMemo } from "react";
import type { TrainingPlanBinding } from "../../../../../shared/src/models";
import { analyzeSendIntent } from "../../../../../shared/src/sendIntelligence";
import { filterSidebarControlCommands } from "../../../../../shared/src/sidebarCommands";
import {
  filterTrainerSkills,
  trainerSkillTriggerToken,
} from "../../../../../shared/src/skillCatalog";
import { appUiCopy } from "../../lib/i18n/appUiCopy";
import { type LocalSkillSuggestion, resolveCoachBlockingSurface } from "../appHelpers";
import { useCoachSettingsController } from "../useCoachSettingsController";
import type { AfterTrainingDerivedStage } from "./types";

export function useSettingsAndArbitration(ctx: AfterTrainingDerivedStage) {
  const {
    activityDraftKey,
    data,
    layout,
    setActiveView,
    setComposerDraft,
    setComposerLanguage,
    setComposerAnswerMode,
    setContextDetail,
    setIncludeCurrentFile,
    setIncludeSelection,
    setIncludeDiagnostics,
    setIncludeRelatedFiles,
    setFollowCurrentFile,
    setCoachDefaults,
    operationMessage,
    setOperationMessage,
    setSettingsSectionRequest,
    skillImportText,
    setSkillImportText,
    settingsActionState,
    settingsFeedbackState,
    setSettingsFeedbackState,
    setSettingsActionState,
    workspaceSessionBlocked,
    workspaceSessionBlockMessage,
    openWorkspaceAdmission,
    providerDraft,
    providerDraftHasChanges,
    providerDraftHasUnsavedApiKey,
    providerSavePayload,
    markProviderDraftSaved,
    previewSessionId,
    setPreviewSessionId,
    streaming,
    setOpenMenu,
    selectedCommandIndex,
    setSelectedCommandIndex,
    dismissedComposerDeck,
    setDismissedComposerDeck,
    isBrowserPreview,
    activeView,
    t,
    composerDeckRef,
    requestTrainingCardGeneration,
    applyHostMessage,
    draft,
    composerAttachments,
    normalizedDraft,
    applyPreviewHostMessages,
    providerSendState,
    providerImageInputState,
    capabilityVerdict,
    providerCanCoachNow,
    providerBlockReason,
    blockedComposerGuidance,
    shouldShowNeutralEmptyState,
    activePlanStage,
    recoveredDisplayFacts,
    formalPlanLive,
    livePlanFrozen,
    activityAttachments,
    setActivityDraft,
    trainingComposerEnabled,
    trainingComposerTalkMode,
  } = ctx;
  const activityDraft = layout.activityDrafts?.[activityDraftKey] ?? "";
  const composerUsesTrainingFlow = trainingComposerEnabled && !trainingComposerTalkMode;
  const activeSkillDraft = (composerUsesTrainingFlow ? activityDraft : draft).trim();
  const settings = useCoachSettingsController({
    data,
    layout,
    activeView,
    t,
    isBrowserPreview,
    previewSessionId,
    setPreviewSessionId,
    operationMessage,
    setOperationMessage,
    settingsActionState,
    setSettingsActionState,
    settingsFeedbackState,
    setSettingsFeedbackState,
    setSettingsSectionRequest,
    skillImportText,
    setSkillImportText,
    providerDraft,
    providerDraftHasChanges,
    providerDraftHasUnsavedApiKey,
    providerSavePayload,
    markProviderDraftSaved,
    applyHostMessage,
    applyPreviewHostMessages,
    setActiveView,
    setComposerLanguage,
    setComposerAnswerMode,
    setContextDetail,
    setIncludeCurrentFile,
    setIncludeSelection,
    setIncludeDiagnostics,
    setIncludeRelatedFiles,
    setFollowCurrentFile,
    setCoachDefaults,
    activeSkillDraft,
    composerUsesTrainingFlow,
    setActivityDraft,
    setComposerDraft,
    setDismissedComposerDeck,
    setOpenMenu,
    setSelectedCommandIndex,
  });

  const analyzeComposerDraft = useCallback(
    (text: string) =>
      analyzeSendIntent({
        draft: text,
        activeView,
        activeFile: data.liveContext.activeFile,
        selectionRange: data.liveContext.selectionRange,
        relatedFilesCount: data.liveContext.relatedFiles.length,
        includeCurrentFile: layout.includeCurrentFile,
        includeSelection: layout.includeSelection,
        includeDiagnostics: layout.includeDiagnostics,
        includeRelatedFiles: layout.includeRelatedFiles,
        contextDetail: layout.contextDetail,
        diagnosticErrors: data.liveContext.diagnosticErrors,
        diagnosticWarnings: data.liveContext.diagnosticWarnings,
      }),
    [
      activeView,
      data.liveContext.activeFile,
      data.liveContext.selectionRange,
      data.liveContext.relatedFiles.length,
      layout.includeCurrentFile,
      layout.includeSelection,
      layout.includeDiagnostics,
      layout.includeRelatedFiles,
      layout.contextDetail,
      data.liveContext.diagnosticErrors,
      data.liveContext.diagnosticWarnings,
    ],
  );

  const sendAnalysis = useMemo(() => analyzeComposerDraft(draft), [analyzeComposerDraft, draft]);

  const matchingLocalSkills = useMemo<LocalSkillSuggestion[]>(() => {
    const triggerToken = trainerSkillTriggerToken(activeSkillDraft);
    if (triggerToken === undefined) {
      return [];
    }
    return filterTrainerSkills(
      triggerToken,
      settings.trainerSkillContext,
      triggerToken === "$" ? 6 : 10,
      settings.availableSkillCatalog,
    );
  }, [activeSkillDraft, settings.trainerSkillContext, settings.availableSkillCatalog]);

  const matchingLocalCommands = useMemo(
    () =>
      filterSidebarControlCommands(normalizedDraft)
        .flatMap((commandDefinition) => {
          const suggestion = settings.localCommandMap.get(commandDefinition.id);
          return suggestion ? [suggestion] : [];
        })
        .slice(0, 6),
    [settings.localCommandMap, normalizedDraft],
  );

  useEffect(() => {
    const activeItem = composerDeckRef.current?.querySelector<HTMLElement>(
      ".command-deck__item.is-active, .template-command-palette__entry[aria-selected=true]",
    );
    activeItem?.scrollIntoView({ block: "nearest" });
  }, [activeSkillDraft, dismissedComposerDeck, selectedCommandIndex]);

  const sendBlocked = !providerCanCoachNow || Boolean(providerBlockReason);
  const capabilitySendBlocked = !capabilityVerdict.chat;

  const handleGenerateTrainingCard = useCallback(
    (focusArea?: string, prompt?: string, planBinding?: TrainingPlanBinding) => {
      if (workspaceSessionBlocked) {
        openWorkspaceAdmission();
        setOperationMessage(
          { tone: "info", message: workspaceSessionBlockMessage ?? blockedComposerGuidance },
          "coach",
        );
        return;
      }
      if (!providerCanCoachNow || providerBlockReason) {
        setOperationMessage({ tone: "info", message: blockedComposerGuidance }, "coach");
        return;
      }
      requestTrainingCardGeneration(focusArea, prompt, planBinding);
    },
    [
      blockedComposerGuidance,
      openWorkspaceAdmission,
      providerBlockReason,
      providerCanCoachNow,
      requestTrainingCardGeneration,
      setOperationMessage,
      workspaceSessionBlockMessage,
      workspaceSessionBlocked,
    ],
  );

  const handleNextTrainingCard = useCallback(() => {
    const step = recoveredDisplayFacts.currentStep?.trim();
    if (formalPlanLive && !livePlanFrozen && activePlanStage?.id && data.plan.id && step) {
      handleGenerateTrainingCard(activePlanStage.title, step, {
        planId: data.plan.id,
        stageId: activePlanStage.id,
        step,
        revision: data.plan.revision,
      });
      return;
    }
    handleGenerateTrainingCard();
  }, [
    activePlanStage,
    data.plan.id,
    data.plan.revision,
    formalPlanLive,
    handleGenerateTrainingCard,
    livePlanFrozen,
    recoveredDisplayFacts.currentStep,
  ]);

  const handleGeneratePlanStepCard = useCallback(() => {
    const step = recoveredDisplayFacts.currentStep?.trim();
    if (!formalPlanLive || livePlanFrozen || !activePlanStage?.id || !data.plan.id || !step) {
      return;
    }
    if (workspaceSessionBlocked) {
      openWorkspaceAdmission();
      return;
    }
    if (!providerCanCoachNow || providerBlockReason) {
      setOperationMessage({ tone: "info", message: blockedComposerGuidance }, "coach");
      return;
    }
    setActiveView("coach");
    handleGenerateTrainingCard(activePlanStage.title, step, {
      planId: data.plan.id,
      stageId: activePlanStage.id,
      step,
      revision: data.plan.revision,
    });
  }, [
    activePlanStage,
    blockedComposerGuidance,
    data.plan.id,
    data.plan.revision,
    formalPlanLive,
    handleGenerateTrainingCard,
    livePlanFrozen,
    openWorkspaceAdmission,
    providerBlockReason,
    providerCanCoachNow,
    recoveredDisplayFacts.currentStep,
    setActiveView,
    setOperationMessage,
    workspaceSessionBlocked,
  ]);

  const imageAttachmentSendBlocked =
    (composerUsesTrainingFlow ? activityAttachments : composerAttachments).length > 0 &&
    !providerImageInputState.supported;
  const imageAttachmentBlockedReason = imageAttachmentSendBlocked
    ? providerImageInputState.detail ??
      providerImageInputState.reason ??
      appUiCopy(layout.composerLanguage, "当前连接还不能验证图片。")
    : undefined;
  const showComposerProviderNote =
    !composerUsesTrainingFlow && !sendBlocked && Boolean(providerSendState.warning);
  const coachBlockingSurface = resolveCoachBlockingSurface({
    coachViewActive: activeView === "coach",
    workspaceSessionBlocked,
    neutralSetupTakeover: shouldShowNeutralEmptyState,
    providerSendBlocked: sendBlocked,
    streamRecovering:
      !streaming.isStreaming &&
      (Boolean(streaming.streamError?.trim()) ||
        /interrupted|aborted|failed|timeout|network|error/.test(
          streaming.completionStopReason?.trim().toLowerCase() ?? "",
        )),
  });
  const showComposerBlockingNotice = coachBlockingSurface === "provider-notice";
  const showComposerPresenceBar =
    (coachBlockingSurface === null || coachBlockingSurface === "provider-notice") &&
    (showComposerBlockingNotice || showComposerProviderNote);

  return {
    providerStatus: settings.providerStatus,
    coachDefaultsStatus: settings.coachDefaultsStatus,
    workspaceControlStatus: settings.workspaceControlStatus,
    localCommandMap: settings.localCommandMap,
    trainerSkillContext: settings.trainerSkillContext,
    customSkills: settings.customSkills,
    availableSkillCatalog: settings.availableSkillCatalog,
    composerMenuSkills: settings.composerMenuSkills,
    persistCoachSettings: settings.persistCoachSettings,
    queueCoachSettingsSave: settings.queueCoachSettingsSave,
    selectSkillSuggestion: settings.selectSkillSuggestion,
    installCustomSkillFromPaste: settings.installCustomSkillFromPaste,
    copyCustomSkillShare: settings.copyCustomSkillShare,
    openSkillSettings: settings.openSkillSettings,
    useProviderTemplateByLabel: settings.useProviderTemplateByLabel,
    saveProviderDraft: settings.saveProviderDraft,
    providerSettingsActions: settings.providerSettingsActions,
    cancelProviderTest: settings.cancelProviderTest,
    composerUsesTrainingFlow,
    activeSkillDraft,
    analyzeComposerDraft,
    sendAnalysis,
    matchingLocalSkills,
    matchingLocalCommands,
    sendBlocked,
    capabilitySendBlocked,
    handleGenerateTrainingCard,
    handleNextTrainingCard,
    handleGeneratePlanStepCard,
    imageAttachmentSendBlocked,
    imageAttachmentBlockedReason,
    showComposerProviderNote,
    coachBlockingSurface,
    showComposerBlockingNotice,
    showComposerPresenceBar,
  };
}
