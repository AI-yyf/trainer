import {
  useCallback,
  useEffect,
  useRef,
  useState
} from "react";
import { unifiedComposerCopy } from "../lib/i18n/appUiCopy";

import { trainerCommands } from "../../../../shared/src/commands";
import { trainingPolishCopy } from "../components/training/trainingPolishCopy";
import { canConverseBeforeAdmission } from "../../../../shared/src/workspaceAuthority";
import {
  sanitizeErrorSurfaceText,
  waitingComposerEnqueueFailureText,
} from "../../../../shared/src/errorSurfaceSanitizer";
import type { ResourceVersionCheckResult } from "../../../../shared/src/models";
import { isOperationReliabilityInFlight } from "../../../../shared/src/operationReliabilityGovernance";
import {
  buildRecoveredPlanResumeTurn,
  recoveredPlanResumeMessage,
  type RecoveredPlanResumeTurn
} from "../../../../shared/src/planOrientationGovernance";
import { shouldAttachCurrentFile } from "../../../../shared/src/sendIntelligence";
import {
  findSidebarControlCommand
} from "../../../../shared/src/sidebarCommands";
import {
  resolveTrainerSkillText
} from "../../../../shared/src/skillCatalog";
import { appendDockAnchor,composerDockDraftScope,resolveDockContextAnchor } from "../lib/composerDock";
import { buildOptimisticImagePreviews, sanitizeImageAttachments } from "../lib/imageAttachments";
import {
  appUiCopy
} from "../lib/i18n/appUiCopy";
import {
  applyTrainingCardGrade,
  applyTrainingCardSkip,
  interpretTrainingComposerCardCommand,
} from "../lib/i18n/segments/trainingCardActions";
import {
  recoverableFailureMessage
} from "../lib/operationMessageGovernance";
import type {
  ActiveWorkbenchView,
  BootstrapData,
  MessageAttachment,
  ResourceComposerIntent,
  SuggestedAction
} from "../lib/types";
import { resolveLinkedPracticeSource, resolveUnifiedComposerIntent } from "../lib/unifiedComposerIntent";
import {
  buildGenericImageReviewPrompt,
  buildScratchPaperVerificationPrompt,
  buildTrainingFeedbackPrompt,
  trainingAnswerAssessment,
  type TrainingFeedbackPromptInput,
} from "../lib/universalLearningPrompts";
import {
  isBrowserSidePanelSurface,
  postMessage,
  resourceVersionResultsSchema
} from "../lib/vscode";
import { templateCopy } from "../lib/i18n/appUiCopy";
import { useCoachHistory } from "./useCoachHistory";
import { useComposerActionPreview, useComposerQueue } from "./composerHooks";
import { openWorkbenchReviewQueue, useCoachStore, useSettingsStore, useTrainingStore, useWorkspaceStore } from "../stores";

// ContextMenu type imported from useMenuState
import { RESOURCE_VERSION_CHECK_TIMEOUT_MS } from "./hooks/useAppFoundation";
import type { AfterSettingsStage, AfterSurfacesStage } from "./runtime/types";
import {
  CAPTURE_CONFIRMATION_TIMEOUT_MS,
  LocalCommandSuggestion,
  RESOURCE_COMPOSER_MAX_IDS,
  defaultPromptText,
  describeSidecarFailure,
  focusComposerInput,
  livePlanTaskMintPendingMessage,
  livePlanUpdatePendingMessage,
  normalizeInlineComparisonText,
  requireBrowserPreviewAdapter,
  withPreviewSidecarTokenHeaders,
  resetBootstrapRequestSent,
  skillSectionTargetView,
  trainingGenerateCardPendingMessage,
  trainingPersistenceFailureMessage
} from "./appHelpers";

export function useWorkbenchTurnSenderAndHistory(ctx: AfterSettingsStage) {
  const {
    resolvedPlanComposerMode,
    data,
    layout,
    hasReceivedHostState,
    setActiveView,
    setComposerDraft,
    setOperationMessage,
    trainingPersistencePending,
    trainerWorkspaceAdmission,
    workspaceSessionBlocked,
    workspaceSessionBlockMessage,
    openWorkspaceAdmission,
    clearOptimisticTurns,
    appendOptimisticTurn,
    previewSessionId,
    setPreviewSessionId,
    setLastTurnView,
    streaming,
    setOpenMenu,
    isBrowserPreview,
    activeView,
    streamResumeDraftRef, streamResumeAttachmentsRef,
    sendRecoveredPlanResumeRef,
    goalText,
    composerSessionKey,
    handleSubmitRef,
    sendTurnRef,
    coachComposerFocusRequestRef,
    requestCoachComposerFocus,
    applySessionListRef,
    applyHostMessage,
    showComposerShell,
    draft,
    composerDraftScope,
    composerAttachments,
    setComposerAttachments,
    normalizedDraft,
    providerCanCoachNow,
    providerSupportsFormalPlanTools,
    providerToolsExplicitlyUnsupported,
    agentToolsCapabilityMessage,
    providerBlockReason,
    blockedComposerGuidance,
    planRuntimeStatus,
    openPlanComposerMode,
    composerResourceIdsFor,
    composerUsesTrainingFlow,
    capabilitySendBlocked,
  } = ctx;
  const sendTurn = ({
    text,
    intent,
    intentSource = "explicit",
    goals,
    stream = true,
    activeView: activeViewOverride,
    includeCurrentFile,
    includeDiagnostics,
    contextDetail,
    formalPlanMutation,
    planComposerMode,
    planRuntimeRecovery,
    resourceComposerIntent,
    resourcePreparation,
    resourceIds: resourceIdsOverride,
    attachments,
    goalMode: turnGoalMode,
    goalText: turnGoalText,
    answerMode: answerModeOverride,
    closedBookAssessment,
    assessmentRevealedAnswer,
  }: {
    text: string;
    intent: "coach" | "next_task" | "review" | "plan" | "task";
    /** "direct" asks for the answer itself this turn, whatever the saved mode is. */
    answerMode?: "direct";
    intentSource?: "explicit" | "inferred" | "none";
    goals?: string[];
    stream?: boolean;
    activeView?: ActiveWorkbenchView;
    includeCurrentFile?: boolean;
    includeDiagnostics?: boolean;
    contextDetail?: "focused" | "balanced" | "full";
    formalPlanMutation?: boolean;
    planComposerMode?: "explain" | "generate" | "evidence" | "blocker";
    planRuntimeRecovery?: RecoveredPlanResumeTurn;
    resourceComposerIntent?: ResourceComposerIntent;
    resourcePreparation?: boolean;
    resourceIds?: string[];
    attachments?: MessageAttachment[];
    goalMode?: boolean;
    goalText?: string;
    closedBookAssessment?: boolean;
    assessmentRevealedAnswer?: boolean;
  }) => {
    if (workspaceSessionBlocked && !canConverseBeforeAdmission(trainerWorkspaceAdmission?.status, {
      text, intent, formalPlanMutation, goalMode: turnGoalMode,
      activeView: activeViewOverride ?? activeView, resourceComposerIntent,
    })) {
      openWorkspaceAdmission();
      setOperationMessage({
        tone: "info",
        message: workspaceSessionBlockMessage ?? blockedComposerGuidance,
      });
      return;
    }

    if (!providerCanCoachNow || providerBlockReason || capabilitySendBlocked) {
      useSettingsStore.getState().requestSettingsCategory("connection");
      setActiveView("settings");
      setOperationMessage({
        tone: "info",
        message: blockedComposerGuidance,
      }, "settings");
      return;
    }

    const turnActiveView = activeViewOverride ?? activeView;
    const recoveredResume =
      planRuntimeRecovery?.recovered === true && planRuntimeRecovery.formalPlanMutation === false
        ? planRuntimeRecovery
        : undefined;
    const resolvedFormalPlanMutation = recoveredResume ? false : formalPlanMutation;
    // The four workbench views share one real streaming conversation surface.
    // View context and selected resources ground ordinary discussion, while
    // explicit formal-plan mutations need executable tools.
    const requiresVerifiedAgentTools = Boolean(resolvedFormalPlanMutation);
    if (requiresVerifiedAgentTools && !providerSupportsFormalPlanTools) {
      setOperationMessage({
        tone: "info",
        message: agentToolsCapabilityMessage,
      });
      return;
    }
    const resourceIds = resourceComposerIntent?.resourceIds ?? resourceIdsOverride ?? composerResourceIdsFor(turnActiveView);
    const resolvedResourceComposerIntent = resourceComposerIntent
      ? {
          ...resourceComposerIntent,
          resourceIds: resourceIds.slice(0, RESOURCE_COMPOSER_MAX_IDS),
        }
      : undefined;
    if (
      resourceComposerIntent &&
      resourceIds.length > RESOURCE_COMPOSER_MAX_IDS
    ) {
      setOperationMessage({
        tone: "info",
        message:
          appUiCopy(layout.composerLanguage, "资源上下文最多带入 12 份，已使用前 12 份。"),
      });
    }
    const inSidePanel = isBrowserSidePanelSurface();
    const activeSelectionAttached = !inSidePanel && layout.includeCurrentFile && layout.includeSelection && Boolean(data.liveContext.selectionRange);
    const resolvedIncludeCurrentFile =
      includeCurrentFile ??
      (!inSidePanel &&
        layout.includeCurrentFile &&
        (shouldAttachCurrentFile(text, intent) ||
          /@current-file\b/i.test(text) ||
          activeSelectionAttached));
    const effectiveStream = stream;
    // In the browser side panel, a staged selection is attached to this one
    // message, and the page rides along only while the learner has it on.
    // A side question is asked on a branch of the conversation: the host
    // branches it at the anchored message before this message goes out.
    const branchDraft = useCoachStore.getState().branchDraft;
    const pageContext = useWorkspaceStore.getState().pageContext;
    const stagedSelection = pageContext?.selection?.trim() || "";
    const includePageEnabled = pageContext?.includePage === true;
    const payload = {
      text,
      intent,
      intentSource,
      goals,
      resourceIds,
      resourceComposerIntent: resolvedResourceComposerIntent,
      includeCurrentFile: inSidePanel
        ? (includeCurrentFile ?? includePageEnabled)
        : (resolvedIncludeCurrentFile || includePageEnabled),
      includeSelection:
        (resolvedIncludeCurrentFile && activeSelectionAttached) ||
        Boolean(stagedSelection),
      includeDiagnostics: includeDiagnostics ?? layout.includeDiagnostics,
      includeRelatedFiles: layout.includeRelatedFiles,
      contextDetail: contextDetail ?? layout.contextDetail,
      responseLanguage: layout.composerLanguage,
      answerMode: answerModeOverride ?? layout.composerAnswerMode,
      closedBookAssessment:
        typeof closedBookAssessment === "boolean" ? closedBookAssessment : undefined,
      assessmentRevealedAnswer: assessmentRevealedAnswer === true ? true : undefined,
      goalMode: turnGoalMode === true,
      goalText:
        turnGoalMode === true
          ? (turnGoalText?.trim() || goalText.trim() || normalizedDraft.trim()).slice(0, 240) || undefined
          : undefined,
      teachingStyle: layout.teachingStyle,
      coachDefaults: layout.coachDefaults,
      activeView: turnActiveView,
      formalPlanMutation: resolvedFormalPlanMutation,
      planComposerMode:
        turnActiveView === "plan" ? planComposerMode ?? resolvedPlanComposerMode : undefined,
      planRuntimeRecovery: recoveredResume,
      attachments: sanitizeImageAttachments(attachments),
      // The staged reference is consumed below, before this request is read
      // back by the side panel transport, so it travels with the request.
      ...(branchDraft
        ? { branchFrom: { anchorMessageId: branchDraft.anchorMessageId } }
        : {}),
      ...(stagedSelection
        ? {
            pageContext: {
              selection: stagedSelection,
              ...(pageContext?.url ? { url: pageContext.url } : {}),
              ...(pageContext?.title ? { title: pageContext.title } : {}),
            },
          }
        : {}),
      useAgentLoop: providerToolsExplicitlyUnsupported
        ? false
        : requiresVerifiedAgentTools
          ? true
          : undefined,
      requestId: `coach-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    };
    setLastTurnView(turnActiveView);
    streamResumeDraftRef.current = text; streamResumeAttachmentsRef.current = payload.attachments ?? [];
    // Local echo: the user's turn shows up instantly; the server-confirmed
    // copy lands at the same list position when the snapshot merges.
    // Every reply belongs to the one conversation: the surface only decides
    // where the learner reads it.
    appendOptimisticTurn(text, "coach", buildOptimisticImagePreviews(payload.attachments));
    useCoachStore.getState().beginOptimisticStream();
    if (stagedSelection) {
      // One question, one attachment: the reference is consumed by this turn.
      useWorkspaceStore.getState().clearPageSelection();
    }
    if (branchDraft) {
      // One send, one branch: the banner is consumed by the turn that opened it.
      useCoachStore.getState().cancelBranch();
    }

    if (isBrowserPreview) {
      if (stream) {
        void requireBrowserPreviewAdapter().then((browserPreview) =>
          browserPreview.streamBrowserPreviewMessage(payload, previewSessionId ?? "", {
          onStart: (message) => applyHostMessage(message),
          onChunk: (message) => applyHostMessage(message),
          onComplete: (message, nextSessionId) => {
            setPreviewSessionId(nextSessionId);
            applyHostMessage(message);
          },
          onError: (message) => applyHostMessage(message),
          onCancelled: (message) => applyHostMessage(message),
          }),
        ).catch(() => {
          clearOptimisticTurns();
          useCoachStore.getState().resetStream();
          setOperationMessage({
            tone: "error",
            message: recoverableFailureMessage("send", layout.composerLanguage),
          });
        });
        return;
      }

      void requireBrowserPreviewAdapter()
        .then((browserPreview) => browserPreview.sendBrowserPreviewMessage(payload, previewSessionId))
        .then(({ sessionId, message }) => {
          setPreviewSessionId(sessionId);
          applyHostMessage(message);
          useCoachStore.getState().endStream();
        })
        .catch(() => {
          clearOptimisticTurns();
          useCoachStore.getState().resetStream();
          setOperationMessage({
            tone: "error",
            message: recoverableFailureMessage("send", layout.composerLanguage),
          });
        });
      return;
    }

    postMessage(
      effectiveStream
        ? {
            type: "session/sendStreamMessage",
            payload: {
              ...payload,
              stream: true,
            },
          }
        : {
            type: "session/sendMessage",
            payload,
          },
    );
  };

  sendTurnRef.current = sendTurn;

  sendRecoveredPlanResumeRef.current = (action) => {
    const resume = buildRecoveredPlanResumeTurn(action, {
      recovered: planRuntimeStatus?.recovered === true,
      currentStep: planRuntimeStatus?.currentStep,
      currentStepId: planRuntimeStatus?.currentStageId,
      blockedReason: planRuntimeStatus?.blockedReason,
      whyNow: planRuntimeStatus?.whyNow,
    });
    if (!resume) {
      openPlanComposerMode(action === "clear_blocker" ? "blocker" : "explain");
      return;
    }
    // The plan resume is a Chat turn: the plan card lives in the learning
    // drawer, so the answer belongs to the one conversation.
    setActiveView("coach");
    requestCoachComposerFocus();
    sendTurn({
      text: recoveredPlanResumeMessage(resume, layout.composerLanguage),
      intent: "plan",
      activeView: "coach",
      stream: true,
      formalPlanMutation: false,
      planComposerMode: action === "clear_blocker" ? "blocker" : "explain",
      planRuntimeRecovery: resume,
    });
  };

  const sendTrainingFeedback = (input: TrainingFeedbackPromptInput) => {
    useWorkspaceStore.getState().closeLearningDrawer();
    sendTurn({
      text: buildTrainingFeedbackPrompt(layout.composerLanguage, input),
      intent: "coach",
      activeView: activeView === "resources" ? "resources" : "coach",
      stream: true,
      includeCurrentFile: false,
      includeDiagnostics: false,
      contextDetail: "focused",
    });
  };

  const handleSuggestedAction = (
    action: SuggestedAction["action"],
    options?: Pick<SuggestedAction, "prompt" | "focusArea">,
  ) => {
    const prompt = options?.prompt;
    const focusArea = options?.focusArea;
    // Suggested actions prefill the composer draft; pressing send stays with
    // the learner. Pure navigation actions keep their navigate-only behavior.
    if (action === "hint") {
      setActiveView("coach");
      setComposerDraft(
        prompt ??
          (appUiCopy(layout.composerLanguage, "请继续给我一个更小、更具体的下一步。")),
      );
      requestCoachComposerFocus();
      return;
    }

    if (action === "plan") {
      setActiveView("plan");
      setComposerDraft(
        prompt ??
          (appUiCopy(layout.composerLanguage, "请先和我讨论这条计划的阶段、证据和验证方式；在我明确生成前不要改正式计划。")),
      );
      return;
    }

    if (action === "next_task") {
      setActiveView("coach");
      setComposerDraft(prompt ?? defaultPromptText("next_task", layout.composerLanguage, focusArea));
      requestCoachComposerFocus();
      return;
    }

    if (action === "review" || action === "retry_review") {
      setActiveView("coach");
      setComposerDraft(prompt ?? defaultPromptText("review", layout.composerLanguage, focusArea));
      requestCoachComposerFocus();
      return;
    }

    setActiveView("coach");
    setComposerDraft(prompt ?? defaultPromptText("task", layout.composerLanguage, focusArea));
    requestCoachComposerFocus();
  };

  const { preview: composerActionPreview, setPreview: setComposerActionPreview,
    requestPreview: requestComposerActionPreview, confirmPreview: confirmComposerActionPreview } = useComposerActionPreview();
  const [resourceVersionCheck, setResourceVersionCheck] = useState<{
    scope: string; total: number; phase: "checking" | "done" | "interrupted";
    items: (ResourceVersionCheckResult & { title: string })[];
  }>();
  const [, setLearningFileVerification] = useState<{
    scope: string; report: BootstrapData["evaluation"]; passed: boolean;
  }>();
  const resourceVersionCheckRequest = useRef<AbortController>();
  useEffect(() => () => resourceVersionCheckRequest.current?.abort(), [composerSessionKey]);

  const { items: queuedFollowUps, setItems: setQueuedFollowUps } = useComposerQueue(composerSessionKey,
    streaming.isStreaming || isOperationReliabilityInFlight(streaming.reliabilityPhase) ||
    trainingPersistencePending || Boolean(composerActionPreview), handleSubmitRef);
  // An interjection the running reply could not take is not lost and does not
  // cancel the reply: it waits here and goes out as the next message after it.
  const rejectedSteers = useCoachStore((state) => state.rejectedSteers);
  useEffect(() => {
    if (rejectedSteers.length === 0) {
      return;
    }
    useCoachStore.setState({ rejectedSteers: [] });
    setQueuedFollowUps((current) => [
      ...current,
      ...rejectedSteers.map((text) => ({
        id: `steer-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        text,
        attachments: [],
      })),
    ]);
  }, [rejectedSteers, setQueuedFollowUps]);
  const queueCurrentComposerDraft = useCallback(() => {
    if (composerUsesTrainingFlow) {
      return;
    }
    const textToQueue = draft.trim();
    const attachmentsToQueue = composerAttachments;
    if (!textToQueue && attachmentsToQueue.length === 0) {
      return;
    }
    setQueuedFollowUps((current) => [
      ...current,
      {
        id: `queued-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        text: textToQueue,
        attachments: attachmentsToQueue,
      },
    ]);
    setComposerDraft("", composerDraftScope);
    setComposerAttachments([]);
  }, [composerAttachments, composerDraftScope, composerUsesTrainingFlow, draft, setComposerDraft]);
  const linkingSourceInFlight = useRef(false);
  // Re-arm the bootstrap request guard only on the false -> true transition of
  // host-state reception. In browser preview `hasReceivedHostState` starts
  // true, so an unconditional reset here disarmed the guard on mount and every
  // subsequent `requestBootstrapOnce` call re-posted `request/bootstrap`,
  // driving a continuous POST /memory/settings + GET /memory/summary loop.
  const hostStateReceivedOnceRef = useRef(hasReceivedHostState);
  useEffect(() => {
    if (!hasReceivedHostState) {
      return;
    }
    if (hostStateReceivedOnceRef.current) {
      return;
    }
    hostStateReceivedOnceRef.current = true;
    resetBootstrapRequestSent();
  }, [hasReceivedHostState]);

  useEffect(() => {
    if (!showComposerShell || !coachComposerFocusRequestRef.current) {
      return;
    }
    coachComposerFocusRequestRef.current = false;
    const handle = window.requestAnimationFrame(() => {
      focusComposerInput();
    });

    return () => window.cancelAnimationFrame(handle);
  }, [activeView, hasReceivedHostState, showComposerShell]);

  const runComposerCommand = (command: LocalCommandSuggestion) => {
    command.run();
    setComposerDraft("");
    setOpenMenu(undefined);
    window.requestAnimationFrame(() => {
      focusComposerInput();
    });
  };

  const handleNewChatStart = useCallback(() => {
    clearOptimisticTurns();
    // A side thread is opened on a message of the conversation being left:
    // it does not carry into the new one.
    useCoachStore.getState().cancelBranch();
    useCoachStore.getState().resetStream();
  }, [clearOptimisticTurns]);

  const {
    coachSessions,
    coachSessionsStatus,
    coachSessionsMessage,
    applySessionList,
    requestCoachSessions,
    toggleComposerHistoryMenu,
    activateCoachSession,
    startNewCoachChat,
  } = useCoachHistory({
    isBrowserPreview,
    composerLanguage: layout.composerLanguage,
    previewSessionId,
    conversationCount: data.conversation.length,
    cacheScope: data.workspaceName,
    setOpenMenu,
    setOperationMessage,
    onNewChatStart: handleNewChatStart,
  });
  applySessionListRef.current = (payload: unknown) => applySessionList(payload);
  return {
    coachSessions,
    coachSessionsStatus,
    coachSessionsMessage,
    requestCoachSessions,
    toggleComposerHistoryMenu,
    activateCoachSession,
    startNewCoachChat,
    sendTurn,
    sendTrainingFeedback,
    handleSuggestedAction,
    resourceVersionCheck,
    setResourceVersionCheck,
    setLearningFileVerification,
    resourceVersionCheckRequest,
    composerActionPreview,
    setComposerActionPreview,
    requestComposerActionPreview,
    confirmComposerActionPreview,
    queuedFollowUps,
    setQueuedFollowUps,
    queueCurrentComposerDraft,
    linkingSourceInFlight,
    runComposerCommand,
  };
}

export function createWorkbenchSubmitHandler(ctx: AfterSurfacesStage) {
  const {
    composerActionPreview,
    setComposerActionPreview,
    requestComposerActionPreview,
    data,
    layout,
    syncCursor,
    setActiveView,
    setComposerDraft,
    setOperationMessage,
    trainingComposerFlashMode,
    trainingPersistencePending,
    requestTrainingPersistence,
    pendingPostAdmissionSendRef,
    trainerWorkspaceAdmission,
    canCaptureGoalBeforeWorkspaceSetup,
    canChatBeforeProjectAdmission,
    workspaceSessionBlocked,
    workspaceSessionBlockMessage,
    openWorkspaceAdmission,
    previewSessionId,
    coachPlanContext,
    setCoachPlanContext,
    requestResourceMutation,
    requestResourceTrainingHandoff,
    refreshPreviewResources,
    beginResourceOperationStatusWait,
    captureResourceIntoLibrary,
    organizeLibraryResource,
    streaming,
    appendOptimisticTurn,
    setDismissedComposerDeck,
    isBrowserPreview,
    activeView,
    t,
    goalMode,
    goalText,
    goalPaused,
    startGoal,
    composerSessionKey,
    goalDraftPending,
    handleSubmitRef,
    pendingLivePlanTaskMintRef,
    requestCoachComposerFocus,
    browserPreviewFixture,
    handleTrainingCardStatusTransition,
    draft,
    composerDraftScope,
    browserComposerSource,
    attachmentScope,
    composerAttachments,
    setComposerAttachments,
    setResourcesViewSearchQuery,
    providerImageInputState,
    capabilityVerdict,
    providerCanCoachNow,
    providerCanMutateFormalPlan,
    formalPlanCapabilityMessage,
    providerBlockReason,
    blockedComposerGuidance,
    activePlanStage,
    planRuntimeStatus,
    recoveredRuntime,
    recoveredDisplayFacts,
    formalPlanLive,
    livePlanFrozen,
    liveTrainingTitle,
    liveEvidenceQueue,
    liveResources,
    trainingState,
    trainingCardType,
    activeTrainingCardId,
    activityDraftKey,
    activityDraft,
    setComposerHintLevels,
    composerHintLevel,
    activityAttachments,
    setActivityAttachments,
    setActivityDraft,
    visibleTrainingCardTitle,
    trainingPracticeVerificationMode,
    trainingFilesToTouch,
    activeComposerResourceIds,
    authoritativeVerifyItems,
    trainingHandoffReturnRequired,
    trainingComposerPhase,
    trainingFlashPrompt,
    trainingProblemStatement,
    normalizedTrainingFlashChoices,
    trainingComposerSelectedVerifyItem,
    hasTrainingCard,
    trainingComposerUsesAnswerMode,
    trainingComposerPracticeInputMode,
    trainingComposerManualPracticeMode,
    trainingComposerReflectMode,
    trainingComposerReturnMode,
    inlinePracticeAwaitingComposerSubmission,
    localCommandMap,
    trainerSkillContext,
    availableSkillCatalog,
    composerUsesTrainingFlow,
    analyzeComposerDraft,
    sendTurn,
    sendTrainingFeedback,
    resourceVersionCheck,
    setResourceVersionCheck,
    setLearningFileVerification,
    resourceVersionCheckRequest,
    queueCurrentComposerDraft,
    linkingSourceInFlight,
    handleHintReveal,
    handleSubmitTrainingEvidence,
    selectedResourceNavigationLabel,
    dockStageProgressLabel,
    dockAnchorControl,
    handleVerifyCurrentFileFromCard,
    trainingHintLadderForCard,
    runLearningPrimaryAction,
    closedBookOverride,
  } = ctx;
  const handleSubmit = async (
    confirmedActionKey?: string,
    overrideSubmission?: { text: string; attachments?: MessageAttachment[]; closedBookAssessment?: boolean },
    options?: { steer?: boolean },
  ) => {
    // A question sent from the editor (`steer: false`) is a turn of its own,
    // code and all: while a reply runs it waits for it, as every message did
    // before steering, instead of being poured into the running reply.
    const liveStreaming = useCoachStore.getState().streaming;
    const inFlight =
      streaming.isStreaming ||
      liveStreaming.isStreaming ||
      isOperationReliabilityInFlight(streaming.reliabilityPhase) ||
      isOperationReliabilityInFlight(liveStreaming.reliabilityPhase);
    const maySteer = !overrideSubmission && options?.steer !== false;
    if (inFlight && (!overrideSubmission || options?.steer === false)) {
      if (!trainingPersistencePending && !composerUsesTrainingFlow) {
        if (overrideSubmission) {
          const queuedText = overrideSubmission.text.trim();
          const queuedAttachments = overrideSubmission.attachments ?? [];
          if (queuedText || queuedAttachments.length > 0) {
            ctx.setQueuedFollowUps((current) => [
              ...current,
              {
                id: `queued-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                text: queuedText,
                attachments: queuedAttachments,
              },
            ]);
          }
          return;
        }
        // A reply that runs the agent loop can be steered while it streams: the
        // loop reads the interjection at its next step. Anything else — a plain
        // stream, an attachment, the training flow — is queued for after it.
        const steerText = draft.trim();
        if (maySteer && steerText && streaming.isStreaming && streaming.agentic === true && composerAttachments.length === 0) {
          appendOptimisticTurn(steerText, "coach", undefined, { untilReplyEnds: true });
          const current = useCoachStore.getState();
          const currentDraft = current.composerDraftScope === composerDraftScope
            ? current.composerDraft
            : current.composerDrafts?.[composerDraftScope];
          if ((currentDraft ?? "").trim() === steerText) setComposerDraft("", composerDraftScope);
          if (isBrowserPreview) {
            void requireBrowserPreviewAdapter().then((browserPreview) => browserPreview.steerBrowserPreviewStream(steerText)).catch(() => undefined);
            return;
          }
          postMessage({ type: "session/steerStreamMessage", payload: { text: steerText } });
          return;
        }
        if (maySteer && streaming.isStreaming && streaming.agentic === true && composerAttachments.length > 0) {
          setOperationMessage({ tone: "info", message: appUiCopy(layout.composerLanguage, "附带图片时无法中途插话，已加入发送队列。") });
        }
        queueCurrentComposerDraft();
      } else {
        setOperationMessage({ tone: "info", message: appUiCopy(layout.composerLanguage, "当前回复正在保存中，请稍候再发送。") });
      }
      return;
    }
    if (trainingPersistencePending) return;
    const rawText = overrideSubmission
      ? overrideSubmission.text
      : composerUsesTrainingFlow
        ? activityDraft
        : draft;
    const normalizedDraft = rawText.trim();
    const submissionAnalysis = analyzeComposerDraft(normalizedDraft);
    const submissionAttachments = overrideSubmission
      ? (overrideSubmission.attachments ?? [])
      : composerUsesTrainingFlow
        ? activityAttachments
        : composerAttachments;
    const browserPrefill = browserComposerSource?.prefill;
    const instruction = browserPrefill ? normalizedDraft.replace(browserPrefill, "").trim() : normalizedDraft;
    const startsGoal = activeView === "coach" && goalDraftPending && Boolean(instruction) &&
      !/^[/$]/u.test(instruction);
    const unified = startsGoal
      ? { kind: "message" as const }
      : resolveUnifiedComposerIntent(instruction, activeView, {
          inlineTrainingActive: inlinePracticeAwaitingComposerSubmission,
        });
    const resourceAnalysis = unified.kind === "resource-turn" && unified.mode === "analyze";
    const practiceAfterLink = unified.kind === "resource-link" && unified.practiceAfterLink === true;
    if (confirmedActionKey && (composerActionPreview?.scope !== attachmentScope || composerActionPreview.text !== normalizedDraft)) return;
    const clearSubmission = () => {
      if (overrideSubmission) {
        return;
      }
      const current = useCoachStore.getState();
      if (composerUsesTrainingFlow) {
        if ((current.activityDrafts?.[activityDraftKey] ?? "") === activityDraft) setActivityDraft("");
        setActivityAttachments([]);
      } else {
        const currentDraft = current.composerDraftScope === composerDraftScope
          ? current.composerDraft : current.composerDrafts?.[composerDraftScope];
        if ((currentDraft ?? "") === draft) setComposerDraft("", composerDraftScope);
        setComposerAttachments([]);
      }
    };
    const hasImageAttachments = submissionAttachments.length > 0;
    const allowEmptyTrainingReturnSubmission =
      (composerUsesTrainingFlow || inlinePracticeAwaitingComposerSubmission) &&
      trainingComposerReturnMode &&
      trainingHandoffReturnRequired &&
      Boolean(trainingState?.selectedCardId);
    if (!normalizedDraft && !hasImageAttachments && !allowEmptyTrainingReturnSubmission) {
      return;
    }

    const unboundConversation = !trainerWorkspaceAdmission?.projectPath?.trim() || (
      unified.kind === "message" && !startsGoal &&
      canConverseBeforeAdmission(trainerWorkspaceAdmission?.status, {
        text: normalizedDraft, intent: submissionAnalysis.intent, activeView,
        goalMode: goalMode || goalDraftPending, attachments: submissionAttachments,
      }));
    if (canCaptureGoalBeforeWorkspaceSetup && (normalizedDraft || hasImageAttachments) && !unboundConversation) {
      openWorkspaceAdmission();
      setOperationMessage({
        tone: "info",
        message: t.workspaceAdmissionGoalSaved,
      });
      return;
    }

    if (canChatBeforeProjectAdmission && (normalizedDraft || hasImageAttachments) && !unboundConversation) {
      // Zero-friction cold start: gently bind this project inside <LibraryRoot>
      // (zero writes inside the code repo) while preserving the learner's draft,
      // and auto-send the queued first message as soon as admission finishes.
      const hasResolvedProjectPath = Boolean(trainerWorkspaceAdmission?.projectPath?.trim());
      pendingPostAdmissionSendRef.current = {
        text: normalizedDraft,
        attachments: submissionAttachments,
        draftScope: composerDraftScope,
        goalMode: Boolean(goalMode || goalDraftPending),
        goalText: goalMode || goalDraftPending ? goalText : undefined,
        activeView: activeView === "resources" ? "resources" : "coach",
      };
      if (!isBrowserPreview) {
        postMessage({
          type: "command/execute",
          payload: hasResolvedProjectPath
            ? {
                commandId: trainerCommands.adoptWorkspaceProject,
                payload: { adoptionMode: "managed", responseLanguage: layout.composerLanguage },
              }
            : {
                commandId: trainerCommands.chooseWorkspaceProject,
              },
        });
      }
      setOperationMessage({
        tone: "info",
        message: appUiCopy(
          layout.composerLanguage,
          hasResolvedProjectPath
            ? "正在将当前项目关联到学习文件夹，完成后将自动发送。"
            : "请先选择要关联的项目文件夹，完成后将自动发送。",
        ),
      });
      return;
    }

    if (workspaceSessionBlocked && !unboundConversation) {
      openWorkspaceAdmission();
      setOperationMessage({
        tone: "info",
        message: workspaceSessionBlockMessage ?? blockedComposerGuidance,
      });
      return;
    }

    if (allowEmptyTrainingReturnSubmission && !normalizedDraft && !hasImageAttachments) {
      try {
        await handleSubmitTrainingEvidence("");
      } catch {
        setOperationMessage({
          tone: "error",
          message: trainingPersistenceFailureMessage(layout.composerLanguage),
        });
      }
      return;
    }

    const localCommandDefinition = hasImageAttachments
      ? undefined
      : findSidebarControlCommand(normalizedDraft);
    const localCommand = localCommandDefinition
      ? localCommandMap.get(localCommandDefinition.id)
      : undefined;

    if (localCommand) {
      localCommand.run();
      clearSubmission();
      return;
    }

    const submittedSkillTrigger = normalizedDraft.split(/\s+/, 1)[0] ?? "";
    const submittedSkill =
      submittedSkillTrigger.startsWith("$")
        ? availableSkillCatalog.find((skill) =>
            skill.trigger.toLowerCase() === submittedSkillTrigger.toLowerCase() &&
            (!skill.when || skill.when(trainerSkillContext)),
          )
        : undefined;

    if (submittedSkill) {
      const targetView = skillSectionTargetView(submittedSkill.section);
      const followupText = normalizedDraft.slice(submittedSkillTrigger.length).trim();
      const skillPrompt =
        resolveTrainerSkillText(submittedSkill.prompt, layout.composerLanguage) ||
        resolveTrainerSkillText(submittedSkill.detail, layout.composerLanguage) ||
        resolveTrainerSkillText(submittedSkill.title, layout.composerLanguage);
      const formalPlanSkill = submittedSkill.commandId === trainerCommands.generatePlan;

      if (formalPlanSkill && !providerCanMutateFormalPlan) {
        setOperationMessage({
          tone: "info",
          message: formalPlanCapabilityMessage,
        });
        return;
      }

      if (submittedSkill.commandId === trainerCommands.sendStreamMessage) {
        if (!providerCanCoachNow || providerBlockReason) {
          setOperationMessage({
            tone: "info",
            message: blockedComposerGuidance,
          });
          return;
        }

        const skillMessageText = [skillPrompt, followupText].filter(Boolean).join("\n\n");

        setActiveView(targetView);
        sendTurn({
          text: skillMessageText,
          intent: "coach",
          activeView: targetView,
          stream: true,
          attachments: submissionAttachments,
        });
      } else if (followupText || hasImageAttachments) {
        if (!providerCanCoachNow || providerBlockReason) {
          setOperationMessage({
            tone: "info",
            message: blockedComposerGuidance,
          });
          return;
        }

        const intent =
          submittedSkill.commandId === trainerCommands.evaluateCurrentFile ||
          submittedSkill.commandId === trainerCommands.evaluateSelection
            ? "review"
            : submittedSkill.commandId === trainerCommands.generatePlan
              ? "plan"
              : submittedSkill.commandId === trainerCommands.nextTask
                ? "next_task"
                : submittedSkill.commandId === trainerCommands.taskSpecify ||
                    submittedSkill.commandId === trainerCommands.trainingGenerateCard ||
                    submittedSkill.section === "Training"
                  ? "task"
                  : submittedSkill.section === "Plan"
                    ? "plan"
                    : "coach";
        const skillMessageText = [skillPrompt, followupText].filter(Boolean).join("\n\n");

        setActiveView(targetView);
        sendTurn({
          text: skillMessageText,
          intent,
          activeView: targetView,
          stream: true,
          formalPlanMutation: formalPlanSkill,
          attachments: submissionAttachments,
        });
      } else {
        const isLivePlanTaskMint =
          submittedSkill.commandId === trainerCommands.nextTask ||
          submittedSkill.commandId === trainerCommands.taskSpecify;
        const isGenerateCard = submittedSkill.commandId === trainerCommands.trainingGenerateCard;
        const isPlanUpdate = submittedSkill.commandId === trainerCommands.updatePlan;
        setActiveView(targetView);
        if (isLivePlanTaskMint || isGenerateCard || isPlanUpdate) {
          pendingLivePlanTaskMintRef.current = { commandId: submittedSkill.commandId, scope: composerDraftScope, draft: rawText };
          setOperationMessage({
            tone: "info",
            message: isGenerateCard
              ? trainingGenerateCardPendingMessage(layout.composerLanguage)
              : isPlanUpdate
                ? livePlanUpdatePendingMessage(layout.composerLanguage)
                : livePlanTaskMintPendingMessage(layout.composerLanguage),
          });
        }
        postMessage({
          type: "command/execute",
          payload: {
            commandId: submittedSkill.commandId,
            payload: submittedSkill.payload,
          },
        });
        if (isLivePlanTaskMint || isGenerateCard || isPlanUpdate) {
          // Keep draft until authoritative success/failure ack (intent→pending→ack).
          return;
        }
      }

      setComposerDraft("");
      setComposerAttachments([]);
      setDismissedComposerDeck(undefined);
      return;
    }

    const submissionScope = useWorkspaceStore.getState().syncCursor;
    const inOriginalScope = (view: ActiveWorkbenchView) => {
      const ws = useWorkspaceStore.getState();
      return ws.activeView === view && ws.syncCursor.generation === submissionScope.generation &&
        ws.syncCursor.workspaceId === submissionScope.workspaceId && ws.syncCursor.sessionId === submissionScope.sessionId;
    };
    const startLinkedPractice = async (
      source: { resourceId: string; versionId?: string; contentHash?: string }, stageId: string, planId: string,
    ) => {
      const currentPlan = useTrainingStore.getState().plan;
      const step = recoveredDisplayFacts.currentStep?.trim();
      const { resourceId, versionId, contentHash } = source;
      const result = versionId && contentHash && step && currentPlan.id === planId &&
        currentPlan.currentStageId === stageId && !currentPlan.frozen && currentPlan.revision !== undefined
        ? await requestResourceTrainingHandoff(resourceId, "practice", instruction, {
          expectedResourceVersion: { versionId, contentHash },
          planBinding: { planId, stageId, step, revision: currentPlan.revision },
          filePractice: shouldAttachCurrentFile(instruction),
        }) : undefined;
      if (result?.outcome !== "ready" && inOriginalScope(activeView)) {
        // The learner stays in the conversation while the card is minted, and a
        // plan-surface notice renders only inside the drawer — which is closed.
        // Say it where the learner actually is.
        setOperationMessage({ tone: "info", message: unifiedComposerCopy[layout.composerLanguage].linkedPracticeFailed }, "global");
      }
    };
    const saveCapturedSource = browserComposerSource && !hasImageAttachments &&
      (unified.kind === "resource-link" || /(?:保存|导入|入库|加入|纳入).{0,24}(?:资料库|学习|计划)|\b(?:save|add|import)\b.{0,40}\b(?:library|learning plan|study plan)\b/i.test(instruction));
    if (confirmedActionKey && composerActionPreview?.kind === "browser" && !saveCapturedSource) {
      setComposerActionPreview(undefined);
      setOperationMessage({ tone: "info", message: unifiedComposerCopy[layout.composerLanguage].stale });
      return;
    }
    if (saveCapturedSource && browserComposerSource) {
      if (linkingSourceInFlight.current) return;
      const linkLearning = unified.kind === "resource-link" || /学习|计划|learning plan|study plan/i.test(instruction);
      const wantsPractice = unified.kind === "practice";
      const stage = linkLearning && formalPlanLive && !livePlanFrozen ? activePlanStage : undefined;
      const revision = data.plan?.revision;
      if (linkLearning && (!stage?.id || !data.plan?.id || revision === undefined)) {
        setOperationMessage({ tone: "info", message: templateCopy[layout.composerLanguage].currentLearning });
        setActiveView("plan");
        return;
      }
      if (stage) {
        const key = JSON.stringify([attachmentScope, browserComposerSource.id, stage.id, data.plan.id, revision, normalizedDraft]);
        if (!confirmedActionKey) {
          requestComposerActionPreview({ kind: "browser", key, scope: attachmentScope, text: normalizedDraft,
            detail: [stage.title, browserComposerSource.title || browserComposerSource.url].join(" · ") }, overrideSubmission);
          return;
        }
        setComposerActionPreview(undefined);
        if (confirmedActionKey !== key) {
          setOperationMessage({ tone: "info", message: unifiedComposerCopy[layout.composerLanguage].stale });
          return;
        }
      }
      linkingSourceInFlight.current = true;
      try {
        const outcome = await captureResourceIntoLibrary({
          url: browserComposerSource.url,
          title: browserComposerSource.title,
          browserSource: browserComposerSource,
          focusId: stage?.id,
          planBinding: stage && revision !== undefined ? { planId: data.plan.id, revision } : undefined,
        });
        if (!inOriginalScope(activeView)) return;
        if (!outcome.ok || !outcome.resourceId) {
          setOperationMessage({ tone: "error", message: outcome.message || recoverableFailureMessage("send", layout.composerLanguage) });
          return;
        }
        if (stage && outcome.focusBinding !== "bound" && outcome.focusBinding !== "already_bound") {
          setOperationMessage({ tone: "info", message: unifiedComposerCopy[layout.composerLanguage].stale });
          return;
        }
        const target = stage ? "plan" : "resources";
        const scope = composerDockDraftScope(target, composerSessionKey);
        const resourceId = outcome.resourceId;
        useCoachStore.getState().writeComposerResourceRefs(scope, [resourceId]);
        useCoachStore.getState().clearComposerBrowserSource(composerDraftScope, browserComposerSource.id);
        clearSubmission();
        // A practice is coming: the minted card is a candidate the learner has
        // to see and act on in the conversation. Switching to the legacy plan
        // route would open the modal learning drawer over that very card, and
        // this step completes asynchronously — long after the learner started
        // reading the reply.
        setActiveView(practiceAfterLink && stage ? "coach" : target);
        if (practiceAfterLink && stage) {
          await startLinkedPractice({ ...outcome, resourceId }, stage.id, data.plan.id);
        } else if (wantsPractice) {
          const result = await requestResourceTrainingHandoff(resourceId, "practice", instruction);
          if (result.outcome !== "ready") setOperationMessage({ tone: "info", message: t.trainingEmptyDescription });
        }
      } finally {
        linkingSourceInFlight.current = false;
      }
      return;
    }

    if (!hasImageAttachments && unified.kind === "resource-link") {
      if (linkingSourceInFlight.current) return;
      const targets = data.resources.filter((resource) => activeComposerResourceIds.includes(resource.id));
      const stage = formalPlanLive && !livePlanFrozen ? activePlanStage : undefined;
      const planId = data.plan?.id;
      const revision = data.plan?.revision;
      if (!targets.length || !stage || !planId || revision === undefined) {
        setComposerActionPreview(undefined);
        setOperationMessage({
          tone: "info",
          message: targets.length ? templateCopy[layout.composerLanguage].currentLearning
            : unifiedComposerCopy[layout.composerLanguage].selectResources,
        });
        return;
      }
      const sources = targets.map((resource) => ({
        resource_id: resource.id, version_id: resource.versionId ?? "", content_hash: resource.contentHash ?? "",
      }));
      if (practiceAfterLink && (sources.length !== 1 || !sources[0].version_id || !sources[0].content_hash)) {
        setOperationMessage({ tone: "info", message: unifiedComposerCopy[layout.composerLanguage].selectIndexedSource });
        return;
      }
      const key = JSON.stringify([attachmentScope, stage.id, planId, revision, sources, normalizedDraft]);
      if (!confirmedActionKey) {
        requestComposerActionPreview({ kind: "library", key, scope: attachmentScope, text: normalizedDraft,
          detail: [stage.title, ...targets.map((resource) => resource.title)].join(" · ") }, overrideSubmission);
        return;
      }
      setComposerActionPreview(undefined);
      if (confirmedActionKey !== key) {
        setOperationMessage({ tone: "info", message: unifiedComposerCopy[layout.composerLanguage].stale });
        return;
      }
      const workspaceId = data.memory.workspace?.workspaceId;
      const operation = beginResourceOperationStatusWait("link-learning", CAPTURE_CONFIRMATION_TIMEOUT_MS);
      linkingSourceInFlight.current = true;
      try {
        const payload = { workspace_id: workspaceId, plan_id: planId, expected_revision: revision,
          stage_id: stage.id, sources, __trainerResourceOperationId: operation.requestId };
        if (!isBrowserPreview) {
          postMessage({ type: "command/execute", payload: { commandId: trainerCommands.linkResourceToLearning, payload } });
          await operation.done;
          if (operation.hasTimedOut()) throw new Error(recoverableFailureMessage("send", layout.composerLanguage));
        } else if (!browserPreviewFixture) {
          const browserPreview = await requireBrowserPreviewAdapter();
          const baseUrl = await browserPreview.ensureBrowserPreviewSidecar();
          const response = await fetch(`${baseUrl}/v1/library/resources/action`, {
            method: "POST",
            headers: withPreviewSidecarTokenHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ op: "link_learning", ...payload, session_id: previewSessionId }),
          });
          if (!response.ok) throw new Error(describeSidecarFailure(await response.json()));
          await refreshPreviewResources();
        } else {
          throw new Error(recoverableFailureMessage("send", layout.composerLanguage));
        }
        if (!inOriginalScope(activeView)) return;
        clearSubmission();
        useCoachStore.getState().writeComposerResourceRefs(composerDockDraftScope("plan", composerSessionKey), targets.map((resource) => resource.id));
        // Same rule as the browser-capture lane: a card is about to be minted
        // into this conversation, so the modal drawer must not open over it.
        setActiveView(practiceAfterLink ? "coach" : "plan");
        if (practiceAfterLink) {
          const source = sources[0];
          await startLinkedPractice({ resourceId: source.resource_id, versionId: source.version_id,
            contentHash: source.content_hash }, stage.id, planId);
        }
      } catch (error) {
        if (inOriginalScope(activeView)) {
          setOperationMessage({ tone: "error", message: sanitizeErrorSurfaceText(error instanceof Error ? error.message : String(error), layout.composerLanguage) });
        }
      } finally {
        operation.settle();
        linkingSourceInFlight.current = false;
      }
      return;
    }

    if (!hasImageAttachments && (unified.kind === "resource-delete" || unified.kind === "resource-move")) {
      const ids = activeComposerResourceIds;
      const targets = data.resources.filter((resource) => ids.includes(resource.id));
      if (!targets.length || (unified.kind === "resource-move" && !unified.group)) {
        setOperationMessage({ tone: "info", message: unifiedComposerCopy[layout.composerLanguage].selectResources }, "resources");
        return;
      }
      const key = JSON.stringify([attachmentScope, unified, targets.map((resource) => [resource.id, resource.versionId, resource.contentHash])]);
      if (!confirmedActionKey) {
        requestComposerActionPreview({ kind: "library", key, scope: attachmentScope, text: normalizedDraft,
          detail: targets.map((resource) => resource.title).join(" · ") }, overrideSubmission);
        return;
      }
      setComposerActionPreview(undefined);
      if (confirmedActionKey !== key) {
        setOperationMessage({ tone: "info", message: unifiedComposerCopy[layout.composerLanguage].stale }, "resources");
        return;
      }
      const workspaceBefore = syncCursor.workspaceId;
      try {
        if (unified.kind === "resource-delete") {
          await requestResourceMutation("delete", ids);
        } else {
          for (const target of targets) {
            if (useWorkspaceStore.getState().syncCursor.workspaceId !== workspaceBefore) return;
            const outcome = await organizeLibraryResource(target.id, { action: "set_group", group: unified.group });
            if (!outcome.ok) throw new Error(outcome.message || recoverableFailureMessage("send", layout.composerLanguage));
          }
        }
        if (useWorkspaceStore.getState().syncCursor.workspaceId === workspaceBefore) clearSubmission();
      } catch (error) {
        setOperationMessage({ tone: "error", message: sanitizeErrorSurfaceText(error instanceof Error ? error.message : String(error), layout.composerLanguage) }, "resources");
      }
      return;
    }

    if (!hasImageAttachments && unified.kind === "resource-versions") {
      if (resourceVersionCheck?.scope === composerSessionKey && resourceVersionCheck.phase === "checking") return;
      const targets = liveResources.filter((resource) =>
        !activeComposerResourceIds.length || activeComposerResourceIds.includes(resource.id),
      );
      const initial = {
        scope: composerSessionKey, total: targets.length,
        items: [] as (ResourceVersionCheckResult & { title: string })[],
      };
      setActiveView("resources");
      setResourceVersionCheck({ ...initial, phase: targets.length ? "checking" : "done" });
      clearSubmission();
      if (!targets.length) return;

      const controller = new AbortController();
      resourceVersionCheckRequest.current?.abort();
      resourceVersionCheckRequest.current = controller;
      const workspaceId = data.memory.workspace?.workspaceId;
      const items = [...initial.items];
      try {
        for (let start = 0; start < targets.length && !controller.signal.aborted; start += 4) {
          const batch = targets.slice(start, start + 4);
          const sources = batch.map((resource) => ({
            resource_id: resource.id, version_id: resource.versionId ?? "", content_hash: resource.contentHash ?? "",
          }));
          let results: ResourceVersionCheckResult[] | undefined;
          if (!isBrowserPreview) {
            const operation = beginResourceOperationStatusWait("check-versions", RESOURCE_VERSION_CHECK_TIMEOUT_MS);
            try {
              postMessage({ type: "command/execute", payload: {
                commandId: trainerCommands.checkResourceVersions,
                payload: { workspace_id: workspaceId, sources, __trainerResourceOperationId: operation.requestId },
              } });
              await operation.done;
              results = operation.versionResults();
            } finally {
              operation.settle();
            }
          } else if (!browserPreviewFixture) {
            const preview = await requireBrowserPreviewAdapter();
            const baseUrl = await preview.ensureBrowserPreviewSidecar();
            const response = await fetch(`${baseUrl}/v1/library/resources/action`, {
              method: "POST",
              headers: withPreviewSidecarTokenHeaders({ "Content-Type": "application/json" }),
              body: JSON.stringify({ op: "check_versions", workspace_id: workspaceId, session_id: previewSessionId, sources }),
              signal: AbortSignal.any([controller.signal, AbortSignal.timeout(RESOURCE_VERSION_CHECK_TIMEOUT_MS)]),
            });
            if (response.ok) results = resourceVersionResultsSchema.parse(await response.json());
          }
          if (controller.signal.aborted) return;
          if (!results || results.length !== sources.length) throw new Error("Version check result is incomplete.");
          for (const [index, result] of results.entries()) {
            const expected = sources[index];
            if (result.resource_id !== expected.resource_id || result.version_id !== expected.version_id ||
                result.content_hash !== expected.content_hash) {
              throw new Error("Version check result does not match the requested source.");
            }
            items.push({ ...result, title: batch[index].title });
          }
          setResourceVersionCheck({
            ...initial, items: [...items], phase: items.length === targets.length ? "done" : "checking",
          });
        }
      } catch {
        if (!controller.signal.aborted) setResourceVersionCheck({ ...initial, items: [...items], phase: "interrupted" });
      }
      return;
    }

    if (!hasImageAttachments && unified.kind === "resource-search") {
      // Resource search belongs to the Resources view. Chat no longer owns a
      // separate learning-results disclosure.
      setActiveView("resources");
      if (unified.query) {
        setResourcesViewSearchQuery(unified.query);
        clearSubmission();
      }
      requestCoachComposerFocus();
      return;
    }

    if (!hasImageAttachments && unified.kind === "practice" && !isBrowserPreview) {
      const linkedSource = unified.referencesSource
        ? resolveLinkedPracticeSource(activeComposerResourceIds, data.resources)
        : undefined;
      if (linkedSource) {
        const activeStage = formalPlanLive && !livePlanFrozen ? activePlanStage : undefined;
        if (activeStage?.id && data.plan?.id && data.plan.revision !== undefined && recoveredDisplayFacts.currentStep?.trim()) {
          clearSubmission();
          await startLinkedPractice(linkedSource, activeStage.id, data.plan.id);
          return;
        }
        const result = await requestResourceTrainingHandoff(linkedSource.resourceId, "practice", instruction);
        clearSubmission();
        if (result.outcome !== "ready") {
          setOperationMessage({ tone: "info", message: unifiedComposerCopy[layout.composerLanguage].linkedPracticeFailed });
        }
        return;
      }
      const requestedCardType = /闪记?卡|flash\s*card/iu.test(instruction) ? "flash" : "practice";
      useWorkspaceStore.getState().closeLearningDrawer();
      setOperationMessage({ tone: "info", message: trainingGenerateCardPendingMessage(layout.composerLanguage) });
      void requestTrainingPersistence(trainerCommands.trainingGenerateCard, {
        cardType: requestedCardType, prompt: instruction, contextHint: instruction, responseLanguage: layout.composerLanguage,
      }).catch((error) => {
        setOperationMessage({ tone: "error", message: sanitizeErrorSurfaceText(error instanceof Error ? error.message : String(error), layout.composerLanguage) });
      });
      return;
    }

    if (!hasImageAttachments && unified.kind === "continue") {
      const trainingCardContext = activeView === "training" || inlinePracticeAwaitingComposerSubmission;
      const explicitSlashContinue = /^\//u.test(instruction.trim());
      if (trainingCardContext && trainingComposerPhase === "learn" && activeTrainingCardId) {
        handleTrainingCardStatusTransition(activeTrainingCardId, "active", "start_step");
        clearSubmission();
        return;
      }
      if (trainingCardContext && trainingComposerReturnMode && trainingHandoffReturnRequired) {
        await handleSubmitTrainingEvidence("").catch(() =>
          setOperationMessage({ tone: "error", message: trainingPersistenceFailureMessage(layout.composerLanguage) }, "training"));
        clearSubmission();
        return;
      }
      if (explicitSlashContinue || activeView === "plan" || formalPlanLive) {
        setActiveView("plan");
        runLearningPrimaryAction();
        clearSubmission();
        return;
      }
    }

    if (!hasImageAttachments && unified.kind === "review") {
      openWorkbenchReviewQueue();
      clearSubmission();
      return;
    }

    if (!hasImageAttachments && unified.kind === "verify") {
      const explicitSlashVerify = /^\//u.test(instruction.trim());
      const canVerifyCardFile =
        activeTrainingCardId && hasTrainingCard &&
        (activeView === "training" || (activeView === "coach" && hasTrainingCard)) && trainingCardType === "practice" &&
        (trainingPracticeVerificationMode === "file" || trainingFilesToTouch.length > 0) &&
        (trainingComposerPhase === "try" || trainingComposerPhase === "verify");
      if (canVerifyCardFile) {
        handleVerifyCurrentFileFromCard();
        clearSubmission();
        return;
      }
      if (!isBrowserPreview && (explicitSlashVerify || activeView !== "coach" || Boolean(data.liveContext.activeFile))) {
        if (activeView === "plan" || activeView === "progress") {
          setLearningFileVerification(undefined);
          try {
            const result = await requestTrainingPersistence(trainerCommands.evaluateCurrentFile, {});
            if (inOriginalScope(activeView) && result && typeof result === "object" &&
                "passed" in result && typeof result.passed === "boolean") {
              setLearningFileVerification({ scope: attachmentScope,
                report: useTrainingStore.getState().evaluation, passed: result.passed });
            }
          } catch (error) {
            if (inOriginalScope(activeView)) {
              setOperationMessage({ tone: "error", message: sanitizeErrorSurfaceText(error instanceof Error ? error.message : String(error), layout.composerLanguage) });
            }
            return;
          }
        } else {
          postMessage({ type: "command/execute", payload: { commandId: trainerCommands.evaluateCurrentFile } });
        }
        clearSubmission();
        return;
      }
      if (isBrowserPreview && (explicitSlashVerify || activeView !== "coach")) {
        setOperationMessage({
          tone: "info",
          message: appUiCopy(layout.composerLanguage, "预览不能验证当前文件；真实工作区中将运行验证。"),
        });
        clearSubmission();
        return;
      }
    }

    if (!hasImageAttachments && unified.kind === "hint" && (composerUsesTrainingFlow || inlinePracticeAwaitingComposerSubmission)) {
      const revealed = trainingHintLadderForCard[Math.min(composerHintLevel, trainingHintLadderForCard.length - 1)];
      if (revealed) {
        const level = Math.min(composerHintLevel + 1, trainingHintLadderForCard.length);
        setComposerHintLevels((levels) => ({ ...levels, [activityDraftKey]: level }));
        handleHintReveal(level);
        clearSubmission();
        return;
      }
    }

    const isFlashRetryTextPhase =
      trainingCardType === "flash" && trainingComposerPhase === "learn" && inlinePracticeAwaitingComposerSubmission;
    const isFlashSubmitPhase = trainingComposerUsesAnswerMode || isFlashRetryTextPhase;
    const submitsActivity =
      ((composerUsesTrainingFlow && !trainingComposerReturnMode) || inlinePracticeAwaitingComposerSubmission) &&
      (hasImageAttachments || unified.kind === "blocker" || (unified.kind === "message" &&
        (isFlashSubmitPhase || trainingComposerReflectMode ||
          (composerUsesTrainingFlow ? trainingComposerPracticeInputMode : trainingComposerManualPracticeMode) ||
          Boolean(interpretTrainingComposerCardCommand(normalizedDraft)))));
    if (submitsActivity) {
      if (trainingPersistencePending) {
        return;
      }

      const trainingCardCommand = interpretTrainingComposerCardCommand(normalizedDraft);
      const trainingCardTransition = handleTrainingCardStatusTransition;
      const appliedTrainingCardCommand =
        trainingCardCommand?.kind === "skip"
          ? applyTrainingCardSkip(
              trainingCardTransition,
              activeTrainingCardId,
              layout.composerLanguage,
            )
          : trainingCardCommand?.kind === "grade" && !trainingComposerUsesAnswerMode
            ? applyTrainingCardGrade(
                trainingCardTransition,
                activeTrainingCardId,
                layout.composerLanguage,
                trainingCardCommand.grade,
              )
            : false;
      if (appliedTrainingCardCommand) {
        setActivityDraft("");
        setActivityAttachments([]);
        return;
      }

      if (hasImageAttachments) {
        if (!providerCanCoachNow || providerBlockReason) {
          setOperationMessage({
            tone: "info",
            message: blockedComposerGuidance,
          });
          return;
        }

        if (!providerImageInputState.supported) {
          setOperationMessage({
            tone: "info",
            message:
              providerImageInputState.detail ??
              providerImageInputState.reason ??
              (appUiCopy(layout.composerLanguage, "当前连接还不能验证图片。")),
          });
          return;
        }

        useWorkspaceStore.getState().closeLearningDrawer();
        sendTurn({
          text: buildScratchPaperVerificationPrompt(layout.composerLanguage, {
            cardTitle: visibleTrainingCardTitle ?? liveTrainingTitle,
            learnerNote: normalizedDraft,
            verificationItems: authoritativeVerifyItems,
          }),
          intent: "coach",
          activeView: activeView === "resources" ? "resources" : "coach",
          stream: true,
          includeCurrentFile: false,
          includeDiagnostics: false,
          contextDetail: "focused",
          attachments: submissionAttachments,
        });
        clearSubmission();
        return;
      }

      if (
        (!trainingComposerReflectMode && !trainingComposerReturnMode) &&
        (!providerCanCoachNow || providerBlockReason)
      ) {
        setOperationMessage({
          tone: "info",
          message: blockedComposerGuidance,
        });
        return;
      }

      if (isFlashSubmitPhase) {
        const normalizedAnswer = normalizedDraft;
        const activeFlashCard =
          trainingState?.trainingCardCandidates?.find((c) => c.cardId === activeTrainingCardId) ??
          (trainingState?.activeTrainingCardRouting?.selectedCard?.cardId === activeTrainingCardId
            ? trainingState?.activeTrainingCardRouting?.selectedCard : undefined);
        const rawFlashMode = (activeFlashCard?.answerMode ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
        const isMultiOrStructuredOnly = ["multiple_choice", "multi_choice", "multi_select", "checkbox", "fill_blank", "fill_in_blank", "fill", "cloze", "sorting", "sort", "order", "ordering"].includes(rawFlashMode);
        const selectedOptionIndex =
          trainingComposerFlashMode === "choice"
            ? normalizedTrainingFlashChoices.findIndex(
                (choice) =>
                  normalizeInlineComparisonText(choice) === normalizeInlineComparisonText(normalizedAnswer),
              )
            : -1;
        if (isMultiOrStructuredOnly || (trainingComposerFlashMode === "choice" && normalizedTrainingFlashChoices.length > 0 && selectedOptionIndex < 0)) {
          setOperationMessage({
            tone: "info",
            message: trainingPolishCopy(layout.composerLanguage).useCardControlsHint,
          });
          return;
        }
        let answerResult: unknown;
        try {
          answerResult = await requestTrainingPersistence(
            trainerCommands.trainingFlashcardAnswer,
            {
              cardId: activeTrainingCardId,
              learnerAnswer: normalizedAnswer,
              selectedOptionIndex: selectedOptionIndex >= 0 ? selectedOptionIndex : undefined,
            },
          );
        } catch {
          setOperationMessage({
            tone: "error",
            message: trainingPersistenceFailureMessage(layout.composerLanguage),
          });
          return;
        }
        sendTrainingFeedback({
          phase: "answer",
          assessment: trainingAnswerAssessment(answerResult),
          cardTitle: visibleTrainingCardTitle ?? liveTrainingTitle,
          question: trainingFlashPrompt ?? trainingProblemStatement,
          learnerAnswer: normalizedAnswer,
          evidenceItems: authoritativeVerifyItems,
        });
        clearSubmission();
      } else {
        let shouldStartFeedback = false;
        try {
          shouldStartFeedback = await handleSubmitTrainingEvidence(normalizedDraft, unified.kind === "blocker" ? "blocked" : "result");
        } catch {
          setOperationMessage({
            tone: "error",
            message: trainingPersistenceFailureMessage(layout.composerLanguage),
          });
          return;
        }
        if (!shouldStartFeedback) {
          clearSubmission();
          return;
        }
        sendTrainingFeedback({
          phase: trainingComposerReflectMode ? "reflection" : "evidence",
          cardTitle: visibleTrainingCardTitle ?? liveTrainingTitle,
          question: trainingComposerSelectedVerifyItem ?? trainingProblemStatement,
          learnerAnswer: normalizedDraft,
          evidenceItems: authoritativeVerifyItems,
        });
        clearSubmission();
      }
      return;
    }

    const waitingComposerEvidence = !resourceAnalysis &&
      coachPlanContext === "evidence" &&
      recoveredRuntime &&
      planRuntimeStatus?.resumeState === "waiting" &&
      Boolean(planRuntimeStatus?.currentStep?.trim()) &&
      liveEvidenceQueue.pending.length === 0;
    if (waitingComposerEvidence) {
      const submitted = normalizedDraft.trim();
      if (!submitted || trainingPersistencePending) {
        return;
      }
      try {
        await requestTrainingPersistence(trainerCommands.evidenceEnqueue, {
          waitingComposer: true,
          summary: submitted,
        });
      } catch (error) {
        setOperationMessage({
          tone: "error",
          message: waitingComposerEnqueueFailureText(error, layout.composerLanguage),
        });
        return;
      }
      clearSubmission();
      return;
    }

    if (!providerCanCoachNow || providerBlockReason) {
      setOperationMessage({
        tone: "info",
        message: blockedComposerGuidance,
      });
      return;
    }
    if (hasImageAttachments && !providerImageInputState.supported) {
      setOperationMessage({
        tone: "info",
        message:
          providerImageInputState.detail ??
          providerImageInputState.reason ??
          appUiCopy(layout.composerLanguage, "当前连接还不能验证图片。"),
      });
      return;
    }

    const dockAnchor = activeView === "coach" || activeView === "resources" ? null : resolveDockContextAnchor(
      activeView,
      {
        stageTitle: activePlanStage?.title,
        stageProgress: dockStageProgressLabel,
        resourceLabel: selectedResourceNavigationLabel,
      },
      dockAnchorControl.suppressed,
    );
    const analyzedIntent = composerUsesTrainingFlow || startsGoal ? "coach" :
      submissionAnalysis.intent === "local_command" ? "coach" : submissionAnalysis.intent;
    // The plan composer intent is a state, not a destination: it is set when
    // the learner picks an action on the plan card inside the learning drawer.
    const contextualPlanMode = coachPlanContext;
    const rawFormalPlanIntent = !resourceAnalysis &&
      (unified.kind === "plan" || contextualPlanMode === "generate" || analyzedIntent === "plan");
    const explicitFormalPlanCommand =
      activeView === "plan" || contextualPlanMode === "generate" || /^\/plan\b|^\/计划\b/iu.test(instruction.trim());
    const canExecuteFormalPlanNow =
      (isBrowserPreview && Boolean(window.__TRAINER_BOOTSTRAP__)) ||
      (providerCanMutateFormalPlan && Boolean(capabilityVerdict.formalPlan));
    // When the learner naturally asks for a study plan in Chat before running a
    // Settings tools probe, keep the conversation flowing instead of blocking send.
    const formalPlanGeneration = rawFormalPlanIntent && (explicitFormalPlanCommand || canExecuteFormalPlanNow);
    const planComposerSubmission = !resourceAnalysis &&
      (formalPlanGeneration || contextualPlanMode !== undefined);
    const submittedPlanMode = formalPlanGeneration ? "generate" : contextualPlanMode ?? "explain";
    // Resource questions submitted in Resources stay anchored inside Resources's
    // own stream-first conversation stage with multi-turn RAG context.
    const turnView = planComposerSubmission ? "plan" : activeView === "resources" ? "resources" : "coach";
    const resourceIds = activeComposerResourceIds;
    if (formalPlanGeneration) {
      const key = JSON.stringify([attachmentScope, composerSessionKey, data.plan?.id, data.plan?.revision,
        activeTrainingCardId, normalizedDraft, resourceIds, submissionAttachments.map((item) => item.id)]);
      if (!confirmedActionKey) {
        requestComposerActionPreview({ kind: "plan", key, scope: attachmentScope, text: normalizedDraft, detail: data.plan?.title }, overrideSubmission);
        return;
      }
      setComposerActionPreview(undefined);
      if (confirmedActionKey !== key) {
        setOperationMessage({ tone: "info", message: unifiedComposerCopy[layout.composerLanguage].stale });
        return;
      }
    }
    const previewPlanCandidateGeneration =
      formalPlanGeneration && isBrowserPreview && Boolean(window.__TRAINER_BOOTSTRAP__);
    if (formalPlanGeneration && !previewPlanCandidateGeneration && !providerCanMutateFormalPlan) {
      setOperationMessage({
        tone: "info",
        message: formalPlanCapabilityMessage,
      });
      return;
    }
    if (formalPlanGeneration && !previewPlanCandidateGeneration && !capabilityVerdict.formalPlan) {
      setOperationMessage({
        tone: "info",
        message: formalPlanCapabilityMessage,
      });
      return;
    }
    // Explicit confirmed formal-plan generation opens the learning drawer on
    // the goal section; ordinary discussion turns stay in Chat or Resources so
    // neither view hijacks the learner away from the live streaming reply.
    if (formalPlanGeneration) {
      setActiveView("plan");
    } else if (activeView !== "coach" && activeView !== "training" && activeView !== "resources" && !resourceAnalysis) {
      setActiveView("coach");
    }
    const intent = resourceAnalysis ? "coach" : formalPlanGeneration ? "plan" : analyzedIntent;
    const rawMessageText =
      (composerUsesTrainingFlow || startsGoal ? normalizedDraft : submissionAnalysis.draftBody) ||
      (hasImageAttachments
        ? buildGenericImageReviewPrompt(layout.composerLanguage, normalizedDraft)
        : defaultPromptText(intent, layout.composerLanguage));
    const messageText = appendDockAnchor(rawMessageText, dockAnchor);
    const capturedContext = browserComposerSource && !messageText.includes(browserComposerSource.url)
      ? [browserComposerSource.url, ...browserComposerSource.selection.split(/\r?\n/u).filter(Boolean).map((line) => "> " + line)].join("\n")
      : undefined;
    if (startsGoal && browserPreviewFixture) {
      startGoal(instruction.slice(0, 240));
    }
    const effectiveClosedBookAssessment =
      typeof overrideSubmission?.closedBookAssessment === "boolean"
        ? overrideSubmission.closedBookAssessment
        : closedBookOverride;
    sendTurn({
      text: capturedContext ? messageText + "\n\n" + capturedContext : messageText,
      intent,
      intentSource: formalPlanGeneration || planComposerSubmission ? "explicit" : submissionAnalysis.intentSource,
      goals: formalPlanGeneration ? data.profile.goals : undefined,
      activeView: turnView,
      stream: true,
      formalPlanMutation: formalPlanGeneration && !previewPlanCandidateGeneration,
      planComposerMode: planComposerSubmission ? submittedPlanMode : undefined,
      resourcePreparation: unified.kind === "resource-turn" ? unified.preparation : undefined,
      resourceComposerIntent: unified.kind === "resource-turn"
        ? { mode: unified.mode, resourceIds }
        : unified.kind === "practice" && resourceIds.length > 0
          ? { mode: "analyze", resourceIds }
          : activeView === "resources" ? { mode: "locate", resourceIds } : undefined,
      resourceIds,
      includeDiagnostics: intent === "review" ? true : undefined,
      contextDetail: intent === "review" ? "full" : undefined,
      attachments: submissionAttachments,
      closedBookAssessment: effectiveClosedBookAssessment,
      goalMode: (turnView === "coach" || turnView === "resources") && intent === "coach" ? startsGoal || (goalMode && !goalPaused) : undefined,
      goalText: startsGoal ? instruction : undefined,
    });
    clearSubmission();
    setCoachPlanContext(undefined);
  };

  handleSubmitRef.current = handleSubmit;
  return {
    handleSubmit,
  };
}
