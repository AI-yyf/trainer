import {
  useCallback,
  useEffect,
  useMemo,
} from "react";

import type { TrainingPlanBinding } from "../../../../../shared/src/models";
import { analyzeSendIntent } from "../../../../../shared/src/sendIntelligence";
import { filterSidebarControlCommands } from "../../../../../shared/src/sidebarCommands";
import {
  filterTrainerSkills,
  trainerSkillTriggerToken,
} from "../../../../../shared/src/skillCatalog";
import {
  appUiCopy
} from "../../lib/i18n/appUiCopy";
import {
  useCoachSettingsController,
  useProviderReadinessState,
} from "../useCoachSettingsController";
import { useComposerProviderController } from "../useComposerProviderController";
import {
  useWorkspaceAdmissionFlow,
} from "../useWorkspaceAdmissionController";

// ContextMenu type imported from useMenuState
import {
  LocalSkillSuggestion,
  resolveCoachBlockingSurface,
} from "../appHelpers";
import { useTrainingAttemptAndComposerModes } from "../useTrainingAttemptAndComposerModes";
import { useTrainingWorkbenchDerivedState } from "../useTrainingWorkbenchDerivedState";
import { useWorkbenchHostMessageHandler } from "../useWorkbenchHostMessageHandler";
import { useWorkbenchLifecycleEffects } from "../useWorkbenchLifecycleEffects";
import { useWorkbenchRuntimeDerivedState } from "../useWorkbenchRuntimeDerivedState";
import { useWorkbenchSurfaceRenderers } from "../useWorkbenchSurfaceRenderers";
import {
  createWorkbenchSubmitHandler,
  useWorkbenchTurnSenderAndHistory,
} from "../useWorkbenchTurnSubmissionController";

import { useAppFoundation } from "./useAppFoundation";

export type WorkbenchCtxAfterK0 = ReturnType<typeof useAppFoundation>;
export type WorkbenchCtxAfterE1 = WorkbenchCtxAfterK0 & ReturnType<typeof useWorkbenchHostMessageHandler>;

export function useAppProviderComposerSetup(ctx: WorkbenchCtxAfterE1) {
  const {
    data,
    layout,
    setActiveView,
    setOperationMessage,
    workspaceAuthority,
    previewSessionId,
    setPreviewSessionId,
    setOpenMenu,
    isBrowserPreview,
    activeView,
    composerModelActionDensity,
    applyPreviewHostMessages,
  } = ctx;
  const {
    providerSendState,
    providerImageInputState,
    capabilityVerdict,
    providerCanCoachNow,
    providerSupportsFormalPlanTools,
    providerCanMutateFormalPlan,
    formalPlanCapabilityMessage,
    providerToolsExplicitlyUnsupported,
    agentToolsCapabilityMessage,
    providerBlockReason,
    blockedComposerGuidance,
    providerCoachNotice,
    providerSetupState,
    displayConnectionState,
  } = useProviderReadinessState({
    data,
    composerLanguage: layout.composerLanguage,
    activeView,
    workspaceAuthority,
  });
  // The neutral takeover is reserved for a provider that genuinely cannot run
  // (not configured / blocked) — never for a connecting or offline sidecar.
  const shouldShowNeutralEmptyState =
    data.conversation.length === 0 && (!providerCanCoachNow || Boolean(providerBlockReason));
  const coachWelcomeVisible =
    data.conversation.length === 0 && providerCanCoachNow && !shouldShowNeutralEmptyState;
  const hasDurableCoachContext = Boolean(
    data.memory.activeThread ||
      data.memory.memoryEvidence.length > 0 ||
      data.memory.workspaceUnderstanding ||
      data.plan?.id ||
      data.profile.goals.length > 0 ||
      data.profile.targetProject?.trim() ||
      data.profile.projectContext?.trim() ||
      data.memory.workspace?.projectContext?.trim(),
  );
  // r2-g0-1: the first-run gate is "the learner has not spoken yet", not
  // "the thread is empty" — the capture-ready seed ships one coach greeting,
  // which must not hide the starters.
  const isFirstCoachConversation =
    !data.conversation.some((message) => message.role === "user") &&
    !hasDurableCoachContext;
  const composerProvider = useComposerProviderController({
    providerConfig: data.providerConfig,
    composerLanguage: layout.composerLanguage,
    composerModelActionDensity,
    isBrowserPreview,
    previewSessionId,
    setPreviewSessionId,
    applyPreviewHostMessages,
    setActiveView,
    setOpenMenu,
    setOperationMessage,
  });
  const {
    composerHasSavedProfiles,
    composerProviderCopy,
    composerModelButtonDisplayLabel,
    composerModelButtonTitle,
    composerProviderMenuItems,
    composerModelQuery,
    setComposerModelQuery,
    filteredComposerProviderMenuItems,
    toggleComposerModelMenu,
    refreshComposerProviderModels,
    switchComposerProviderModel,
    switchComposerProviderModelForProfile,
  } = composerProvider;
  // The controller owns this path end to end, browser preview included. A
  // wrapper here used to re-implement it behind a type assertion that claimed
  // the method might be missing — it never is — which left two unreachable
  // fallbacks and a second, differently shaped payload for the same command.
  const { setComposerProviderThinking } = composerProvider;

  return {
    providerSendState,
    providerImageInputState,
    capabilityVerdict,
    providerCanCoachNow,
    providerSupportsFormalPlanTools,
    providerCanMutateFormalPlan,
    formalPlanCapabilityMessage,
    providerToolsExplicitlyUnsupported,
    agentToolsCapabilityMessage,
    providerBlockReason,
    blockedComposerGuidance,
    providerCoachNotice,
    providerSetupState,
    displayConnectionState,
    composerHasSavedProfiles,
    composerProviderCopy,
    composerModelButtonDisplayLabel,
    composerModelButtonTitle,
    composerProviderMenuItems,
    composerModelQuery,
    setComposerModelQuery,
    filteredComposerProviderMenuItems,
    toggleComposerModelMenu,
    refreshComposerProviderModels,
    switchComposerProviderModel,
    switchComposerProviderModelForProfile,
    setComposerProviderThinking,
    shouldShowNeutralEmptyState,
    coachWelcomeVisible,
    isFirstCoachConversation,
  };
}

export type WorkbenchCtxAfterK1 = WorkbenchCtxAfterE1 & ReturnType<typeof useAppProviderComposerSetup>;
export type WorkbenchCtxAfterE2 = WorkbenchCtxAfterK1 & ReturnType<typeof useWorkbenchLifecycleEffects>;
export type WorkbenchCtxAfterE3 = WorkbenchCtxAfterE2 & ReturnType<typeof useWorkbenchRuntimeDerivedState>;
export type WorkbenchCtxAfterE4 = WorkbenchCtxAfterE3 & ReturnType<typeof useTrainingWorkbenchDerivedState>;

export function useAppSettingsAndArbitration(ctx: WorkbenchCtxAfterE4) {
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
  const {
    providerStatus,
    coachDefaultsStatus,
    workspaceControlStatus,
    localCommandMap,
    trainerSkillContext,
    customSkills,
    availableSkillCatalog,
    composerMenuSkills,
    persistCoachSettings,
    queueCoachSettingsSave,
    selectSkillSuggestion,
    installCustomSkillFromPaste,
    copyCustomSkillShare,
    openSkillSettings,
    useProviderTemplateByLabel,
    saveProviderDraft,
    providerSettingsActions,
    cancelProviderTest,
  } = useCoachSettingsController({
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
    // Only the first `$token` selects a skill — text after it is arguments
    // handed to the skill on submit. Filtering on the full draft would drop
    // the resolved skill (and falsely offer to re-create it) once the user
    // starts typing arguments.
    const triggerToken = trainerSkillTriggerToken(activeSkillDraft);
    if (triggerToken === undefined) {
      return [];
    }

    return filterTrainerSkills(triggerToken, trainerSkillContext, triggerToken === "$" ? 6 : 10, availableSkillCatalog);
  }, [
    activeSkillDraft,
    trainerSkillContext,
    availableSkillCatalog,
  ]);
  const matchingLocalCommands = useMemo(
    () =>
      filterSidebarControlCommands(normalizedDraft)
        .flatMap((commandDefinition) => {
          const suggestion = localCommandMap.get(commandDefinition.id);
          return suggestion ? [suggestion] : [];
        })
        .slice(0, 6),
    [localCommandMap, normalizedDraft],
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
        setOperationMessage({
          tone: "info",
          message: workspaceSessionBlockMessage ?? blockedComposerGuidance,
        }, "coach");
        return;
      }

      if (!providerCanCoachNow || providerBlockReason) {
        setOperationMessage({
          tone: "info",
          message: blockedComposerGuidance,
        }, "coach");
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
  // "Next card" is a plan action when a live formal step exists: minting a
  // context-free conversation card here used to replace the learner's plan
  // step with a generic fallback. Bind the live stage only when the plan can
  // still advance (not frozen); otherwise keep the explicit manual request.
  const handleNextTrainingCard = useCallback(() => {
    const step = recoveredDisplayFacts.currentStep?.trim();
    if (
      formalPlanLive &&
      !livePlanFrozen &&
      activePlanStage?.id &&
      data.plan.id &&
      step
    ) {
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
  // Secondary Learning action: mint a card for the live plan step with the
  // plan binding the server requires. The primary "continue" action stays a
  // deliberate discussion; this is the practice path.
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
    // The minted card is inline in the conversation: land on Chat instead of
    // opening the learning drawer over the card the learner is about to use.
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
    setOperationMessage,
    workspaceSessionBlocked,
  ]);
  const imageAttachmentSendBlocked =
    (composerUsesTrainingFlow ? activityAttachments : composerAttachments).length > 0 && !providerImageInputState.supported;
  const imageAttachmentBlockedReason = imageAttachmentSendBlocked
    ? providerImageInputState.detail ??
      providerImageInputState.reason ??
      (appUiCopy(layout.composerLanguage, "当前连接还不能验证图片。"))
    : undefined;
  const showComposerProviderNote =
    !composerUsesTrainingFlow &&
    !sendBlocked &&
    Boolean(
      providerSendState.warning
    );
  // §六: one arbitration result drives both the coach pane takeover and the
  // composer presence bar, so at most one blocking surface is ever visible.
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
    providerStatus,
    coachDefaultsStatus,
    workspaceControlStatus,
    localCommandMap,
    trainerSkillContext,
    customSkills,
    availableSkillCatalog,
    composerMenuSkills,
    persistCoachSettings,
    queueCoachSettingsSave,
    selectSkillSuggestion,
    installCustomSkillFromPaste,
    copyCustomSkillShare,
    openSkillSettings,
    useProviderTemplateByLabel,
    saveProviderDraft,
    providerSettingsActions,
    cancelProviderTest,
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

export type WorkbenchCtxAfterK2 = WorkbenchCtxAfterE4 & ReturnType<typeof useAppSettingsAndArbitration>;
export type WorkbenchCtxAfterE5a = WorkbenchCtxAfterK2 & ReturnType<typeof useWorkbenchTurnSenderAndHistory>;
export type WorkbenchCtxAfterE6 = WorkbenchCtxAfterE5a & ReturnType<typeof useTrainingAttemptAndComposerModes>;

export function useAppAdmissionAndSkillSharing(ctx: WorkbenchCtxAfterE6) {
  const {
    data,
    layout,
    setComposerDraft,
    setOperationMessage,
    skillImportText,
    setSkillImportText,
    settingsActionState,
    setSettingsActionState,
    pendingPostAdmissionSendRef,
    trainerWorkspaceAdmission,
    workspaceSessionBlocked,
    runWorkspaceAdmissionCommand,
    providerDraft,
    setProviderDraft,
    streaming,
    isBrowserPreview,
    handleSubmitRef,
    sendTurnRef,
    openProviderSetup,
    setComposerAttachments,
    providerSendState,
    providerCanCoachNow,
    providerBlockReason,
    providerSetupState,
    firstLookSummary,
    liveSandboxState,
    customSkills,
    installCustomSkillFromPaste,
    copyCustomSkillShare,
    saveProviderDraft,
    capabilitySendBlocked,
  } = ctx;
  const renderSkillSharing = () => <details className="template-disclosure"><summary>{appUiCopy(layout.composerLanguage, "分享")}</summary><div>
    {customSkills.map((skill) => <div className="template-context" key={skill.id}><span>{skill.trigger} · {skill.title}</span><button type="button" className="template-back" onClick={() => void copyCustomSkillShare(skill)}>{appUiCopy(layout.composerLanguage, "复制分享包")}</button></div>)}
    <textarea className="settings-skill-import" value={skillImportText} placeholder={appUiCopy(layout.composerLanguage, "粘贴技能分享包 JSON 进行安装")} aria-label={appUiCopy(layout.composerLanguage, "安装技能")} rows={2} onChange={(event) => setSkillImportText(event.target.value)} />
    <button type="button" className="button button--ghost" disabled={!skillImportText.trim()} onClick={installCustomSkillFromPaste}>{appUiCopy(layout.composerLanguage, "安装技能")}</button>
  </div></details>;
  const providerSetupAction = {
    primary: {
      label: providerSetupState.actionLabel,
    },
  };
  const {
    onboarding,
    onboardingWizard,
    workspaceAdmissionContent,
  } = useWorkspaceAdmissionFlow({
    trainerWorkspaceAdmission,
    workspaceSessionBlocked,
    windowTrusted: data.memory.workspace?.windowTrusted === true,
    liveSandboxCapabilitySummary:
      liveSandboxState?.capabilitySummary as Record<string, unknown> | undefined,
    firstLookSubjectFamily: firstLookSummary?.subjectFamily,
    providerConfig: data.providerConfig,
    providerSendBlocked: providerSendState.blocked,
    providerCanCoachNow,
    providerBlockReason,
    capabilitySendBlocked,
    isStreaming: streaming.isStreaming,
    isBrowserPreview,
    composerLanguage: layout.composerLanguage,
    providerDraft,
    setProviderDraft,
    settingsActionState,
    setSettingsActionState,
    setOperationMessage,
    setComposerDraft,
    setComposerAttachments,
    pendingPostAdmissionSendRef,
    handleSubmitRef,
    sendTurnRef,
    runWorkspaceAdmissionCommand,
    saveProviderDraft,
    openProviderSetup,
  });
  return {
    onboarding,
    onboardingWizard,
    workspaceAdmissionContent,
    renderSkillSharing,
    providerSetupAction,
  };
}

export type WorkbenchCtxAfterK3 = WorkbenchCtxAfterE6 & ReturnType<typeof useAppAdmissionAndSkillSharing>;
export type WorkbenchCtxAfterE7 = WorkbenchCtxAfterK3 & ReturnType<typeof useWorkbenchSurfaceRenderers>;
export type WorkbenchRuntime = WorkbenchCtxAfterE7 & ReturnType<typeof createWorkbenchSubmitHandler>;

export function useWorkbenchAppRuntime(): WorkbenchRuntime {
  const ctx = Object.assign({}, useAppFoundation()) as unknown as WorkbenchRuntime;
  Object.assign(ctx, useWorkbenchHostMessageHandler(ctx));
  Object.assign(ctx, useAppProviderComposerSetup(ctx));
  Object.assign(ctx, useWorkbenchLifecycleEffects(ctx));
  Object.assign(ctx, useWorkbenchRuntimeDerivedState(ctx));
  Object.assign(ctx, useTrainingWorkbenchDerivedState(ctx));
  Object.assign(ctx, useAppSettingsAndArbitration(ctx));
  Object.assign(ctx, useWorkbenchTurnSenderAndHistory(ctx));
  Object.assign(ctx, useTrainingAttemptAndComposerModes(ctx));
  Object.assign(ctx, useAppAdmissionAndSkillSharing(ctx));
  Object.assign(ctx, useWorkbenchSurfaceRenderers(ctx));
  Object.assign(ctx, createWorkbenchSubmitHandler(ctx));
  return ctx;
}

