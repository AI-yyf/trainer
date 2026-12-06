import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef
} from "react";
import { readTrainingCardList,readTrainingCardText } from "../lib/boundTrainingCardFacts";
import { CommandDeck } from "../components/composer/CommandDeck";
import { CommandPalette } from "../components/composer/CommandPalette";

import { trainerCommands } from "../../../../shared/src/commands";
import {
  resolveTrainerSkillText,
  trainerSkillTriggerToken
} from "../../../../shared/src/skillCatalog";
import {
  composeTrainingCoachBridgeDraft
} from "../../../../shared/src/trainingCoachBridge";
import { ComposerContextMenu } from "../components/composer/ComposerContextMenu";
import { ComposerModelMenu } from "../components/composer/ComposerModelMenu";
import { ComposerResourcesMenu } from "../components/composer/ComposerResourcesMenu";
import {
  SkillCubeIcon
} from "../components/icons";
import { appUiCopy } from "../lib/i18n/appUiCopy";
import { activeDeckIndex, activeDeckOptionId } from "../lib/composerDeckPopup";
import { isCommandDeckVisible, isSkillDeckVisible } from "../lib/composerDeckVisibility";
import { isComposerPanel, type ComposerPanelProps } from "../lib/composerPanel";
import { firstEnabledInput, useModalFocus } from "../lib/modalFocus";
import { resolvePlanComposerCopy } from "../lib/i18n/planComposerCopy";
import { PLAN_COPY } from "../lib/i18n/segments/planInlineText";
import { unifiedComposerCommands } from "../lib/unifiedComposerIntent";
import {
  postMessage
} from "../lib/vscode";
import { type PlanComposerMode, useComposerDockAnchor } from "./composerHooks";
import { useTrainingAttemptLifecycle } from "./useTrainingCommands";

// ContextMenu type imported from useMenuState
import {
  type WorkbenchCtxAfterE5a
} from "./App";
import {
  COMPOSER_MODEL_PICKER_INITIAL_OPTION_LIMIT,
  RESOURCE_UPLOAD_LIMIT,
  UtilityComposerModeOption,
  focusComposerInput,
  sendContextShortSummary,
  trainingPersistenceFailureMessage,
  triggerResourceUpload,
  truncateInlineText
} from "./appHelpers";

export function useTrainingAttemptAndComposerModes(ctx: WorkbenchCtxAfterE5a) {
  const {
    planIsFrozen,
    resolvedPlanComposerMode,
    data,
    layout,
    setActiveView,
    setComposerDraft,
    setContextDetail,
    setIncludeRelatedFiles,
    setFollowCurrentFile,
    setOperationMessage,
    trainingComposerPracticeReturnMode,
    setTrainingComposerRoute,
    setTrainingVerifyNotice,
    requestTrainingPersistence,
    streaming,
    openMenu,
    setOpenMenu,
    selectedCommandIndex,
    setSelectedCommandIndex,
    dismissedComposerDeck,
    setDismissedComposerDeck,
    isBrowserPreview,
    activeView,
    t,
    composerDeckRef,
    streamResumeDraftRef,
    composerModelSearchRef,
    uploadFilesInputRef,
    uploadFolderInputRef,
    pendingTrainingHandoffSubmissionRef,
    requestCoachComposerFocus,
    draft,
    composerDraftScope,
    composerHasSavedProfiles,
    composerProviderCopy,
    composerProviderMenuItems,
    composerModelQuery,
    setComposerModelQuery,
    filteredComposerProviderMenuItems,
    refreshComposerProviderModels,
    switchComposerProviderModel,
    switchComposerProviderModelForProfile,
    setComposerProviderThinking,
    hasFormalPlan,
    activePlanStage,
    resolvedCoachFocus,
    resolvedCoachStage,
    recoveredDisplayFacts,
    formalPlanLive,
    livePlanTitle,
    livePlanSummary,
    liveSandboxState,
    trainingState,
    selectedTrainingCardCandidate,
    reviewArtifactForeground,
    trainingCardType,
    activeTrainingCardId,
    selectedTrainingRouteCard,
    activityDraft,
    setActivityDraft,
    visibleTrainingCardTitle,
    trainingFilesToTouch,
    trainingDeliverables,
    authoritativeVerifyItems,
    trainingNextAfterCompletionText,
    trainingFallbackActionText,
    trainingHandoffReflectionRequired,
    trainingHandoffReturnRequired,
    trainingHandoffId,
    practiceExpectedSymbols,
    trainingCardVerified,
    trainingCardBlocked,
    trainingComposerReflectReason,
    trainingComposerStudyMode,
    trainingCoachBridge,
    trainingComposerSelectedVerifyItem,
    boundTrainingCardFacts,
    trainingComposerManualPracticeMode,
    trainingComposerFilePracticeMode,
    trainingComposerReflectMode,
    trainingComposerReturnMode,
    customSkills,
    availableSkillCatalog,
    selectSkillSuggestion,
    openSkillSettings,
    composerUsesTrainingFlow,
    activeSkillDraft,
    companionInstallState,
    matchingLocalSkills,
    matchingLocalCommands,
    runComposerCommand,
  } = ctx;
  // Phase-D training attempt lifecycle: entering a formal card starts/resumes
  // an attempt; the Try draft is throttled into attempt updates; hints bump
  // the assistance level; return closes the lifecycle. Identity fields are
  // derived server-side from the persisted attempt.
  // Rules of Hooks: call the hook at top level. It returns a stable identity
  // (internal useMemo), so the dependent effects below do not re-fire per render.
  const attemptLifecycle = useTrainingAttemptLifecycle();
  // The start/recover effect reads the active file as a snapshot only; keeping
  // it in a ref avoids making a file switch restart the attempt.
  const attemptStartFilePathRef = useRef<string | undefined>(data.liveContext?.activeFile);
  attemptStartFilePathRef.current = data.liveContext?.activeFile;

  // When a formal training card becomes active, start or resume its attempt.
  useEffect(() => {
    if (activeView !== "training" || !activeTrainingCardId || isBrowserPreview || trainingComposerReturnMode || reviewArtifactForeground) {
      return;
    }
    attemptLifecycle.startOrRecover(activeTrainingCardId, {
      filePath: attemptStartFilePathRef.current ?? undefined,
    });
  }, [activeView, activeTrainingCardId, attemptLifecycle, isBrowserPreview, trainingComposerReturnMode, reviewArtifactForeground]);

  const handleHintReveal = useCallback(
    (hintLevel: number) => {
      if (!activeTrainingCardId || isBrowserPreview) {
        return;
      }
      const clamped = Math.min(3, Math.max(1, hintLevel));
      attemptLifecycle.updateAssistance(activeTrainingCardId, `hint_level_${clamped}`);
    },
    [activeTrainingCardId, attemptLifecycle, isBrowserPreview],
  );

  const checkRemoteRunnerBoundary = useCallback((): string | null => {
    // TR-100: remote workspace without a runner must not silently verify.
    const wsRoot = data.memory.workspace?.workspaceId ?? "";
    const remoteName = (data.memory.workspace as { remoteName?: string } | undefined)?.remoteName;
    const isRemote =
      wsRoot.startsWith("vscode-remote://") ||
      wsRoot.startsWith("ssh://") ||
      Boolean(remoteName?.trim());
    if (!isRemote) return null;
    if (companionInstallState === "ready") return null;
    return appUiCopy(
      layout.composerLanguage,
      "检测到远程工作区，但尚未就绪远程验证伴侣扩展（Remote Companion）。请先在设置页安装并启用远程支持后再验证。",
    );
  }, [
    companionInstallState,
    data.memory.workspace,
    layout.composerLanguage,
  ]);

  const handleVerifyTrainingFromIde = useCallback(() => {
    const boundaryNotice = checkRemoteRunnerBoundary();
    if (boundaryNotice) {
      // The card owns this notice; the surface is no longer pre-set — the
      // following verify failure carries the training marker and scopes itself.
      setTrainingVerifyNotice(boundaryNotice);
      return;
    }
    if (isBrowserPreview || !activeTrainingCardId) {
      const notice = !activeTrainingCardId
        ? appUiCopy(layout.composerLanguage, "没有可验证的当前文件。")
        : appUiCopy(layout.composerLanguage, "预览不能验真实工作区文件。请回 VS Code 打开文件后再验证。");
      setTrainingVerifyNotice(notice);
      return;
    }
    postMessage({
      type: "command/execute",
      payload: {
        commandId: trainerCommands.evaluateCurrentFile,
        payload: {
          source: "training",
          trainingPhase: "verify",
          cardId: activeTrainingCardId,
          cardTitle: readTrainingCardText(boundTrainingCardFacts, "title", () => visibleTrainingCardTitle),
          acceptanceCriteria: boundTrainingCardFacts
            ? boundTrainingCardFacts.lists.acceptanceCriteria ?? boundTrainingCardFacts.lists.verificationSteps ?? []
            : selectedTrainingCardCandidate?.acceptanceCriteria?.length
              ? selectedTrainingCardCandidate.acceptanceCriteria
              : selectedTrainingRouteCard?.acceptanceCriteria?.length
                ? selectedTrainingRouteCard.acceptanceCriteria
                : authoritativeVerifyItems,
          learnerDeliverables: readTrainingCardList(boundTrainingCardFacts, "learnerDeliverables", () => trainingDeliverables),
          expectedSymbols: trainingCardType === "practice" ? readTrainingCardList(boundTrainingCardFacts, "expectedSymbols", () => practiceExpectedSymbols) : [],
          filesToTouch: readTrainingCardList(boundTrainingCardFacts, "filesToTouch", () => trainingFilesToTouch),
        },
      },
    });
  }, [
    activeTrainingCardId,
    boundTrainingCardFacts,
    authoritativeVerifyItems,
    selectedTrainingCardCandidate?.acceptanceCriteria,
    selectedTrainingRouteCard?.acceptanceCriteria,
    isBrowserPreview,
    layout.composerLanguage,
    trainingFilesToTouch,
    practiceExpectedSymbols,
    setOperationMessage,
    trainingCardType,
    trainingDeliverables,
    visibleTrainingCardTitle,
  ]);

  const handleSubmitTrainingEvidence = useCallback(async (evidence: string, returnMode = trainingComposerPracticeReturnMode): Promise<boolean> => {
    const normalizedEvidence = evidence.trim();
    if (reviewArtifactForeground && trainingState?.reviewArtifact?.id) {
      if (!normalizedEvidence) {
        return false;
      }
      await requestTrainingPersistence(trainerCommands.trainingReviewArtifactAction, {
        reviewArtifactId: trainingState.reviewArtifact.id,
        action: "resolved",
        note: normalizedEvidence,
      });
      return true;
    }
    const shouldSubmitTrainingHandoffReturn =
      trainingComposerReturnMode &&
      trainingHandoffReturnRequired &&
      Boolean(activeTrainingCardId);
    if (shouldSubmitTrainingHandoffReturn && activeTrainingCardId) {
      pendingTrainingHandoffSubmissionRef.current = {
        phase: "return",
        cardId: activeTrainingCardId,
      };
      try {
        await requestTrainingPersistence(trainerCommands.trainingReturn, {
          cardId: activeTrainingCardId,
          handoffId: trainingHandoffId ?? "",
        });
      } catch (error) {
        pendingTrainingHandoffSubmissionRef.current = undefined;
        throw error;
      }
      return false;
    }

    if (!normalizedEvidence) {
      return false;
    }

    const practiceResultMode = returnMode === "result";
    const practiceBlockedMode = returnMode === "blocked";

    const shouldSubmitTrainingHandoffReflection =
      trainingComposerReflectMode &&
      trainingHandoffReflectionRequired &&
      Boolean(activeTrainingCardId);
    if (shouldSubmitTrainingHandoffReflection && activeTrainingCardId) {
      pendingTrainingHandoffSubmissionRef.current = {
        phase: "reflect",
        cardId: activeTrainingCardId,
      };
      try {
        await requestTrainingPersistence(trainerCommands.trainingReflect, {
          cardId: activeTrainingCardId,
          handoffId: trainingHandoffId ?? "",
          reflection: normalizedEvidence,
        });
      } catch (error) {
        pendingTrainingHandoffSubmissionRef.current = undefined;
        throw error;
      }
      return false;
    }

    if (trainingComposerStudyMode && activeTrainingCardId) {
      await requestTrainingPersistence(trainerCommands.trainingCardStatusTransition, {
        cardId: activeTrainingCardId,
        newStatus: "active",
        reason: "study_note_submitted",
      });
    }

    const shouldReviewAnsweredFlash =
      trainingComposerReflectMode &&
      trainingComposerReflectReason === "flash_answered" &&
      activeTrainingCardId;

    if (shouldReviewAnsweredFlash && activeTrainingCardId) {
      await requestTrainingPersistence(trainerCommands.trainingCardStatusTransition, {
        cardId: activeTrainingCardId,
        newStatus: "reviewed",
        reason: "flash_reflection_submitted",
      });
    }

    const shouldSubmitManualPracticeReturn =
      trainingComposerManualPracticeMode && activeTrainingCardId;
    const shouldSubmitBlockedFilePracticeReturn =
      trainingComposerFilePracticeMode && practiceBlockedMode && activeTrainingCardId;

    let authoritativePracticeStatus: string | undefined;
    if ((shouldSubmitManualPracticeReturn || shouldSubmitBlockedFilePracticeReturn) && activeTrainingCardId) {
      const passed = Boolean(shouldSubmitManualPracticeReturn && practiceResultMode);
      // commandId: trainerCommands.trainingPracticeReturn — persist the single-card practice return.
      const response = await requestTrainingPersistence(trainerCommands.trainingPracticeReturn, {
        cardId: activeTrainingCardId,
        passed,
        summary: normalizedEvidence,
        nextStep: passed
          ? (trainingNextAfterCompletionText ?? trainingState?.latestLearningFollowup ?? "")
          : (trainingFallbackActionText ?? trainingState?.latestLearningFollowup ?? ""),
        focusArea:
          trainingState?.latestLearningFocusArea ??
          selectedTrainingCardCandidate?.focusArea ??
          selectedTrainingRouteCard?.focusArea ??
          resolvedCoachFocus ??
          "",
        failedChecks:
          passed || !trainingComposerSelectedVerifyItem
            ? []
            : [trainingComposerSelectedVerifyItem],
        evidenceSource: "learner_return",
      });
      const workspace =
        response && typeof response === "object" && !Array.isArray(response)
          ? (response as { workspace?: unknown }).workspace
          : undefined;
      const selectedCardStatus =
        workspace && typeof workspace === "object" && !Array.isArray(workspace)
          ? (workspace as { selected_card_status?: unknown }).selected_card_status
          : undefined;
      authoritativePracticeStatus =
        typeof selectedCardStatus === "string" ? selectedCardStatus : undefined;
    }

    const manualPracticeBlocked =
      trainingComposerManualPracticeMode && practiceBlockedMode;
    const filePracticeBlocked = trainingComposerFilePracticeMode && practiceBlockedMode;
    const trainingFailureOutcome =
      manualPracticeBlocked ||
      filePracticeBlocked ||
      trainingCardBlocked ||
      authoritativePracticeStatus === "blocked";
    const trainingPassOutcome =
      authoritativePracticeStatus === "active" ||
      (!authoritativePracticeStatus && trainingCardVerified);

    await requestTrainingPersistence(trainerCommands.evidenceEnqueue, {
      source: "learning_signal",
      summary: normalizedEvidence,
      concepts: [
        trainingState?.latestLearningFocusArea,
        selectedTrainingCardCandidate?.focusArea,
        resolvedCoachFocus,
      ].filter((value): value is string => Boolean(value?.trim())),
      outcome: trainingFailureOutcome ? "fail" : trainingPassOutcome ? "pass" : "note",
      sourceCardId: activeTrainingCardId,
      targetPlanStageId: activePlanStage?.id,
      confidence: trainingPassOutcome ? 0.86 : trainingFailureOutcome ? 0.52 : 0.68,
    });
    return true;
  }, [
    activePlanStage?.id,
    activeTrainingCardId,
    requestTrainingPersistence,
    reviewArtifactForeground,
    resolvedCoachFocus,
    selectedTrainingCardCandidate?.focusArea,
    selectedTrainingRouteCard?.focusArea,
    trainingComposerFilePracticeMode,
    trainingComposerReflectMode,
    trainingComposerReflectReason,
    trainingComposerReturnMode,
    trainingCardBlocked,
    trainingComposerManualPracticeMode,
    trainingComposerPracticeReturnMode,
    trainingComposerSelectedVerifyItem,
    trainingComposerStudyMode,
    trainingCardVerified,
    trainingFallbackActionText,
    trainingHandoffReflectionRequired,
    trainingHandoffReturnRequired,
    trainingHandoffId,
    trainingNextAfterCompletionText,
    trainingState?.latestLearningFocusArea,
    trainingState?.latestLearningFollowup,
    trainingState?.reviewArtifact?.id,
  ]);

  const handleResumeTrainingInCoach = useCallback(() => {
    if (reviewArtifactForeground && trainingState?.reviewArtifact?.status === "resolved") {
      const title = trainingState.reviewArtifact.title ?? trainingState.reviewArtifact.focusArea ?? "review";
      const result = trainingState.reviewArtifact.verifiedResult ?? trainingState.reviewArtifact.summary ?? "";
      setActiveView("coach");
      setComposerDraft(
        appUiCopy(layout.composerLanguage, "我完成了“{t}”的回顾。结论：{r}\n\n请帮我安排下一步。")
          .replace("{t}", () => title)
          .replace("{r}", () => result),
      );
      requestCoachComposerFocus();
      return;
    }

    if (trainingHandoffReflectionRequired) {
      setTrainingComposerRoute("card");
      setActivityDraft("");
      window.requestAnimationFrame(() => {
        focusComposerInput();
      });
      return;
    }

    if (trainingHandoffReturnRequired && trainingState?.selectedCardId) {
      void handleSubmitTrainingEvidence("").catch(() => {
        setOperationMessage({
          tone: "error",
          message: trainingPersistenceFailureMessage(layout.composerLanguage),
        });
      });
      return;
    }

    setActiveView("coach");
    setComposerDraft(composeTrainingCoachBridgeDraft(trainingCoachBridge));
    requestCoachComposerFocus();
  }, [
    handleSubmitTrainingEvidence,
    layout.composerLanguage,
    requestCoachComposerFocus,
    reviewArtifactForeground,
    setActiveView,
    setComposerDraft,
    setOperationMessage,
    trainingCoachBridge,
    trainingHandoffReflectionRequired,
    trainingHandoffReturnRequired,
    trainingState?.reviewArtifact?.focusArea,
    trainingState?.reviewArtifact?.status,
    trainingState?.reviewArtifact?.summary,
    trainingState?.reviewArtifact?.title,
    trainingState?.reviewArtifact?.verifiedResult,
    trainingState?.selectedCardId,
  ]);


  const selectedResourceNavigationLabel =
    truncateInlineText(
      data.memory.selectedResourceDetail?.title ??
        data.memory.selectedResourceDetail?.sandboxPath ??
        liveSandboxState?.selectedPath,
      layout.composerLanguage === "zh-CN" ? 22 : 46,
    ) ??
    truncateInlineText(
      data.memory.selectedResourceDetail?.source,
      layout.composerLanguage === "zh-CN" ? 22 : 46,
    );
  const dockStageProgressLabel = hasFormalPlan && activePlanStage
    ? PLAN_COPY[layout.composerLanguage].stageProgress
        .replace(
          "{index}",
          String(
            data.plan.stages.findIndex((stage) => stage.id === activePlanStage.id) + 1,
          ),
        )
        .replace("{total}", String(data.plan.stages.length))
    : null;
  const dockAnchorControl = useComposerDockAnchor(
    activeView,
    activePlanStage?.title,
    dockStageProgressLabel,
    selectedResourceNavigationLabel,
  );
  const planComposerModes = useMemo<UtilityComposerModeOption<PlanComposerMode>[]>(() => {
    const planComposerText = resolvePlanComposerCopy(layout.composerLanguage);
    const isZh = layout.composerLanguage === "zh-CN";
    const stageLabel =
      truncateInlineText(
        formalPlanLive
          ? activePlanStage?.title ?? resolvedCoachStage ?? resolvedCoachFocus ?? livePlanSummary
          : recoveredDisplayFacts.currentStep || livePlanTitle,
        isZh ? 22 : 48,
      ) ?? planComposerText.currentThread;
    const explainMode = planComposerText.modes.explain;
    const generateMode = planComposerText.modes.generate;
    const evidenceMode = planComposerText.modes.evidence;
    const blockerMode = planComposerText.modes.blocker;
    const modes: UtilityComposerModeOption<PlanComposerMode>[] = [
      {
        id: "explain",
        label: explainMode.label,
        header: stageLabel,
        summary: `${planComposerText.planLabel} · ${explainMode.label}`,
        hint: explainMode.hint,
        placeholder: explainMode.placeholder,
        accessibilityLabel: explainMode.accessibilityLabel,
        prompts: [
          {
            id: "plan-explain-stage",
            label: explainMode.primaryPrompt.label,
            prompt: explainMode.primaryPrompt.prompt,
          },
          {
            id: "plan-why-now",
            label: explainMode.secondaryPrompt.label,
            prompt: explainMode.secondaryPrompt.prompt,
          },
        ],
      },
      {
        id: "generate",
        label: generateMode.label,
        header: generateMode.header,
        summary: `${planComposerText.planLabel} · ${generateMode.label}`,
        hint: generateMode.hint,
        placeholder: generateMode.placeholder,
        accessibilityLabel: generateMode.accessibilityLabel,
        prompts: [
          {
            id: "plan-generate",
            label: generateMode.primaryPrompt.label,
            prompt: generateMode.primaryPrompt.prompt,
          },
          {
            id: "plan-restructure",
            label: generateMode.secondaryPrompt.label,
            prompt: generateMode.secondaryPrompt.prompt,
          },
        ],
      },
      {
        id: "evidence",
        label: evidenceMode.label,
        header: evidenceMode.header,
        summary: `${planComposerText.planLabel} · ${evidenceMode.label}`,
        hint: evidenceMode.hint,
        placeholder: evidenceMode.placeholder,
        accessibilityLabel: evidenceMode.accessibilityLabel,
        prompts: [
          {
            id: "plan-evidence-note",
            label: evidenceMode.primaryPrompt.label,
            prompt: evidenceMode.primaryPrompt.prompt,
          },
          {
            id: "plan-adoption-gap",
            label: evidenceMode.secondaryPrompt.label,
            prompt: evidenceMode.secondaryPrompt.prompt,
          },
        ],
      },
      {
        id: "blocker",
        label: blockerMode.label,
        header: blockerMode.header,
        summary: `${planComposerText.planLabel} · ${blockerMode.label}`,
        hint: blockerMode.hint,
        placeholder: blockerMode.placeholder,
        accessibilityLabel: blockerMode.accessibilityLabel,
        prompts: [
          {
            id: "plan-shrink-next",
            label: blockerMode.primaryPrompt.label,
            prompt: blockerMode.primaryPrompt.prompt,
          },
          {
            id: "plan-blocker",
            label: blockerMode.secondaryPrompt.label,
            prompt: blockerMode.secondaryPrompt.prompt,
          },
        ],
      },
    ];
    return planIsFrozen ? modes.filter((mode) => mode.id !== "generate") : modes;
  }, [
    activePlanStage?.title,
    data.plan.stages.length,
    formalPlanLive,
    livePlanSummary,
    livePlanTitle,
    layout.composerLanguage,
    recoveredDisplayFacts.currentStep,
    resolvedCoachFocus,
    resolvedCoachStage,
  ]);
  const activePlanComposerMode =
    planComposerModes.find((mode) => mode.id === resolvedPlanComposerMode) ??
    planComposerModes[0];

  const handleCancelStream = useCallback((options?: { restoreDraft?: boolean }) => {
    if (!streaming.isStreaming) {
      return;
    }
    const shouldRestoreDraft =
      options && typeof options === "object" && "restoreDraft" in options
        ? options.restoreDraft !== false
        : true;
    const resumeDraft = streamResumeDraftRef.current;
    if (shouldRestoreDraft && resumeDraft.trim() && !draft.trim()) {
      // Restore the sent text only when the learner has not already started
      // editing a new draft while the reply was in flight.
      setComposerDraft(resumeDraft);
    }
    postMessage({
      type: "session/cancelStreamMessage",
      payload: streaming.streamMessageId ? { messageId: streaming.streamMessageId } : undefined,
    });
  }, [draft, setComposerDraft, streaming.isStreaming, streaming.streamMessageId]);

  const streamWasActiveRef = useRef(streaming.isStreaming);
  // §3.7 red line 5 (stay mode): the store owns the stay-send marker and the
  // returnToSurface notice (raised inside the stream/complete reducer, so a
  // batched fixture completion still closes the loop); the App only navigates
  // or dismisses.
  useEffect(() => {
    if (!openMenu) {
      return;
    }
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpenMenu(undefined);
      }
    };
    document.addEventListener("keydown", dismiss, true);
    return () => document.removeEventListener("keydown", dismiss, true);
  }, [openMenu, setOpenMenu]);

  useEffect(() => {
    const wasActive = streamWasActiveRef.current;
    streamWasActiveRef.current = streaming.isStreaming;
    if (wasActive && !streaming.isStreaming && streaming.completionStopReason !== "cancelled") {
      streamResumeDraftRef.current = "";
    }
  }, [streaming.completionStopReason, streaming.isStreaming]);

  // A composer panel is a dialog: opening it moves focus inside, Tab stays
  // inside, and closing hands focus back to whatever opened it. Escape is
  // already closed by the capture listener above, so this owns focus only.
  // "history" is an overlay of its own and never a composer panel.
  const composerPanelRef = useRef<HTMLElement>(null);
  const composerPanelId = useId();
  const composerPanelOpen = isComposerPanel(openMenu);
  useModalFocus({
    containerRef: composerPanelRef,
    active: composerPanelOpen,
    // The model panel is a search field first; every other panel starts at its
    // first control.
    resolveInitialFocus: openMenu === "model" ? firstEnabledInput : undefined,
    // One panel replacing another is a new surface, not the same one: focus
    // belongs in the panel that is now open.
    reopenKey: openMenu,
  });

  const renderComposerAccessory = () => {
    if (!composerPanelOpen) {
      return null;
    }

    const panel: ComposerPanelProps = {
      panelId: composerPanelId,
      panelRef: composerPanelRef,
      panelLabel:
        openMenu === "resources"
          ? t.resourcesMenu
          : openMenu === "model"
            ? composerProviderCopy.menu.chooseModel
            : t.currentContext,
    };

    if (openMenu === "resources") {
      return (
        <ComposerResourcesMenu
          copy={t}
          panel={panel}
          composerLanguage={layout.composerLanguage}
          localize={appUiCopy}
          resources={data.resources}
          isBrowserPreview={isBrowserPreview}
          uploadInputRefs={{ filesInputRef: uploadFilesInputRef, folderInputRef: uploadFolderInputRef }}
          uploadLimit={RESOURCE_UPLOAD_LIMIT}
          onTriggerUpload={triggerResourceUpload}
        />
      );
    }

    if (openMenu === "model") {
      const modelMenuProps = {
        copy: t,
        panel,
        providerCopy: composerProviderCopy,
        composerLanguage: layout.composerLanguage,
        localize: appUiCopy,
        providerConfig: data.providerConfig,
        menuItems: composerProviderMenuItems,
        filteredMenuItems: filteredComposerProviderMenuItems,
        hasSavedProfiles: composerHasSavedProfiles,
        modelQuery: composerModelQuery,
        onModelQueryChange: setComposerModelQuery,
        modelSearchRef: composerModelSearchRef,
        onRefreshModels: refreshComposerProviderModels,
        onSwitchModel: switchComposerProviderModel,
        onSwitchProviderModel: switchComposerProviderModelForProfile,
        onSetThinking: setComposerProviderThinking,
        initialOptionLimit: COMPOSER_MODEL_PICKER_INITIAL_OPTION_LIMIT,
      };
      return <ComposerModelMenu {...modelMenuProps} />;
    }

    return (
      <ComposerContextMenu
        copy={t}
        panel={panel}
        contextSummary={sendContextShortSummary(data, layout, t) ?? ""}
        relatedFilesCount={data.liveContext.relatedFiles.length}
        includeRelatedFiles={layout.includeRelatedFiles}
        followCurrentFile={layout.followCurrentFile}
        contextDetail={layout.contextDetail}
        onToggleRelatedFiles={() => setIncludeRelatedFiles(!layout.includeRelatedFiles)}
        onToggleFollowCurrentFile={() => setFollowCurrentFile(!layout.followCurrentFile)}
        onContextDetailChange={setContextDetail}
      />
    );
  };

  const unifiedCommandSuggestions = unifiedComposerCommands(composerUsesTrainingFlow ? activityDraft : draft, layout.composerLanguage);
  const selectUnifiedCommand = (command: string) => {
    const value = command + " ";
    if (composerUsesTrainingFlow) setActivityDraft(value);
    else setComposerDraft(value, composerDraftScope);
    setDismissedComposerDeck("command");
    requestCoachComposerFocus();
  };

  // One predicate decides both what renders and what the keyboard acts on, so
  // the deck a learner sees can never be the deck the arrow keys ignore.
  const skillDeckId = useId();
  const commandDeckId = useId();
  const skillDeckVisible = isSkillDeckVisible({
    dismissedDeck: dismissedComposerDeck,
    draft: activeSkillDraft,
  });
  const commandDeckVisible = isCommandDeckVisible({
    dismissedDeck: dismissedComposerDeck,
    draft: composerUsesTrainingFlow ? activityDraft : draft,
    usesTrainingFlow: composerUsesTrainingFlow,
    suggestionCount: unifiedCommandSuggestions.length,
    localCommandCount: matchingLocalCommands.length,
  });
  // The command deck is one row space: completions first, then local commands.
  const commandDeckCommands = composerUsesTrainingFlow ? [] : matchingLocalCommands;
  const commandDeckRowCount = unifiedCommandSuggestions.length + commandDeckCommands.length;
  // The row the keyboard acts on, clamped the way the mention menu clamps its
  // own highlight: the lists shrink on the render that follows a keystroke.
  const skillDeckActiveIndex = skillDeckVisible
    ? activeDeckIndex(selectedCommandIndex, matchingLocalSkills.length)
    : -1;
  const commandDeckActiveIndex = commandDeckVisible
    ? activeDeckIndex(selectedCommandIndex, commandDeckRowCount)
    : -1;
  const skillDeckActiveOptionId = skillDeckVisible
    ? activeDeckOptionId(skillDeckId, selectedCommandIndex, matchingLocalSkills.length)
    : undefined;
  const commandDeckActiveOptionId = commandDeckVisible
    ? activeDeckOptionId(commandDeckId, selectedCommandIndex, commandDeckRowCount)
    : undefined;

  // The highlight belongs to the deck the visible draft opened, so it is
  // clamped against that deck's rows — the training composer types into the
  // activity draft, not the coach one.
  useEffect(() => {
    const rowCount = skillDeckVisible
      ? matchingLocalSkills.length
      : commandDeckVisible
        ? commandDeckRowCount
        : 0;
    if (rowCount === 0) {
      setSelectedCommandIndex(0);
      return;
    }
    setSelectedCommandIndex((current) => (current >= rowCount ? rowCount - 1 : current));
  }, [
    commandDeckRowCount,
    commandDeckVisible,
    matchingLocalSkills.length,
    setSelectedCommandIndex,
    skillDeckVisible,
  ]);

  const renderCommandDeck = () => {
    if (!commandDeckVisible) return null;

    return (
      <CommandDeck
        containerRef={composerDeckRef}
        id={commandDeckId}
        label={t.slashCommands}
        hint={appUiCopy(layout.composerLanguage, "Enter 执行，Tab 补全。")}
        suggestions={unifiedCommandSuggestions}
        commands={commandDeckCommands}
        activeIndex={commandDeckActiveIndex}
        onHighlight={setSelectedCommandIndex}
        onPickSuggestion={selectUnifiedCommand}
        onRunCommand={runComposerCommand}
      />
    );
  };

  const renderSkillDeck = () => {
    if (!skillDeckVisible) return null;
    const draftTriggerToken = trainerSkillTriggerToken(activeSkillDraft) ?? "$";
    const creatableTrigger = draftTriggerToken.length > 1 && !availableSkillCatalog.some((skill) => skill.trigger.toLowerCase() === draftTriggerToken.toLowerCase()) ? draftTriggerToken : undefined;
    const customSkillIds = new Set(customSkills.map((skill) => skill.id));
    return <CommandPalette containerRef={composerDeckRef} id={skillDeckId} label={appUiCopy(layout.composerLanguage, "技能")}
      groupLabel={appUiCopy(layout.composerLanguage, "技能")}
      empty={appUiCopy(layout.composerLanguage, "没有匹配到 skill。继续输入，或者直接当作普通消息发送。")}
      moreLabel={appUiCopy(layout.composerLanguage, "↓ 还有 {n} 条")}
      selectedIndex={skillDeckActiveIndex} onHighlight={setSelectedCommandIndex}
      entries={matchingLocalSkills.map((skill) => ({ id: skill.id, trigger: skill.trigger,
        title: resolveTrainerSkillText(skill.title, layout.composerLanguage),
        detail: resolveTrainerSkillText(skill.detail, layout.composerLanguage),
        icon: <SkillCubeIcon size={16} />,
        tag: customSkillIds.has(skill.id) ? appUiCopy(layout.composerLanguage, "个人") : undefined,
        onSelect: () => selectSkillSuggestion(skill) }))}
      footer={<><button type="button" className="template-back" onClick={() => openSkillSettings(creatableTrigger)}>{creatableTrigger ? appUiCopy(layout.composerLanguage, "创建技能 {v}").replace("{v}", creatableTrigger) : appUiCopy(layout.composerLanguage, "管理技能")}</button></>} />;
  };

  // What the composer input points at while a deck is open. A deck that names
  // no active row still expands: the popup is there, the keyboard just has
  // nothing to move.
  const composerAccessoryPopup = skillDeckVisible
    ? { id: skillDeckId, activeOptionId: skillDeckActiveOptionId }
    : commandDeckVisible
      ? { id: commandDeckId, activeOptionId: commandDeckActiveOptionId }
      : undefined;

  return {
    attemptLifecycle,
    handleHintReveal,
    handleVerifyTrainingFromIde,
    handleSubmitTrainingEvidence,
    handleResumeTrainingInCoach,
    selectedResourceNavigationLabel,
    dockStageProgressLabel,
    dockAnchorControl,
    activePlanComposerMode,
    handleCancelStream,
    composerPanelId,
    renderComposerAccessory,
    unifiedCommandSuggestions,
    selectUnifiedCommand,
    skillDeckVisible,
    commandDeckVisible,
    commandDeckCommands,
    composerAccessoryPopup,
    renderCommandDeck,
    renderSkillDeck,
  };
}
