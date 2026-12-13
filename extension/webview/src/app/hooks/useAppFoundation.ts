import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { researchBriefResourceIds,upsertResearchBrief } from "../../../../../shared/src/researchBrief";

import { useShallow } from "zustand/react/shallow";
import { trainerCommands } from "../../../../../shared/src/commands";
import {
  sanitizeErrorSurfaceText
} from "../../../../../shared/src/errorSurfaceSanitizer";
import {
  type RecoveredPlanResumeTurn
} from "../../../../../shared/src/planOrientationGovernance";
import { type CoachMessageAction } from "../../components/coach/CoachMessageBubble";
import { useClosedBookOverride } from "./useClosedBookOverride";
import { isBrowserPreviewFixtureMode } from "../../lib/browserPreviewMode";
import {
  appUiCopy
} from "../../lib/i18n/appUiCopy";
import { resolveCopy as resolveWorkbenchCopy } from "../../lib/i18n/copy";
import { resolvePlanViewCopy } from "../../lib/i18n/planViewCopy";
import { GOAL_MODE_COPY } from "../../lib/i18n/segments/coachInlineText";
import {
  coachReplyMarkdown,
  runBrowserPreviewChatExport,
  sanitizeExportFilename,
} from "../../lib/shareUtils";
import type {
  ActiveWorkbenchView,
  ConversationMessage,
  HostMessage,
  MessageAttachment,
  ResourceComposerIntent,
} from "../../lib/types";
import {
  normalizeSidebarView,
} from "../../lib/types";
import {
  getWorkbenchSurface,
  inVsCodeWebview,
  isBrowserSidePanelSurface,
  postMessage,
} from "../../lib/vscode";
import { buildContinueTurnPrompt, buildRetryTurnPlan } from "../coachRetryHelpers";
import { useCoachConversationController } from "../useCoachConversationController";
import {
  useCoachSettingsState,
} from "../useCoachSettingsController";
import { useLearningPlanController, useMenuState } from "../composerHooks";
import { useLibraryResourceController } from "../useLibraryResourceController";
import { useOperationStatusController } from "../useOperationStatusController";
import { useProviderConnectionController } from "../useProviderConnectionController";
import { useTrainingCardController } from "../useTrainingCardController";
import { composerSessionKeyFor,useWorkbenchState } from "../useWorkbenchState";
import {
  useWorkspaceAdmissionState,
} from "../useWorkspaceAdmissionController";

// ContextMenu type imported from useMenuState
import {
  COACH_REPLY_BODY_MAX_CHARS,
  ComposerDeckKind,
  focusComposerInput,
  goalTitleFromConversation,
  inBrowserPreviewEnvironment,
  requireBrowserPreviewAdapter,
  resolveTheme
} from "../appHelpers";


export const RESOURCE_VERSION_CHECK_TIMEOUT_MS = 125_000;

interface WorkbenchSendTurnInput {
  text: string;
  intent: "coach" | "next_task" | "review" | "plan" | "task";
  intentSource?: "explicit" | "inferred" | "none";
  goals?: string[];
  stream?: boolean;
  activeView?: ActiveWorkbenchView;
  includeCurrentFile?: boolean;
  includeDiagnostics?: boolean;
  answerMode?: "direct";
  contextDetail?: "focused" | "balanced" | "full";
  formalPlanMutation?: boolean;
  planComposerMode?: "explain" | "generate" | "evidence" | "blocker";
  planRuntimeRecovery?: RecoveredPlanResumeTurn;
  resourceComposerIntent?: ResourceComposerIntent;
  resourceIds?: string[];
  attachments?: MessageAttachment[];
  goalMode?: boolean;
  goalText?: string;
  closedBookAssessment?: boolean;
  assessmentRevealedAnswer?: boolean;
}

export function useAppFoundation() {
  useEffect(() => {
    performance.mark("trainer:app-mounted");
  }, []);
  // §三 R3: App subscribes to a shallow summary of the store. Per-chunk
  // streaming content is deliberately NOT selected — CoachConversationView
  // subscribes to it itself — so a streaming reply no longer re-renders the
  // whole workbench on every chunk.
  const {
    data,
    layout,
    resourceOrganizationPending,
    resourceRestoreContext,
    trainingRestoreContext,
    trainingReviewQueueRequested,
    beginTrainingReview,
    hasReceivedHostState,
    syncStatus,
    syncCursor,
    setActiveView,
    openLearningDrawer,
    closeLearningDrawer,
    setLearningSection,
    setResourceRestoreContext,
    setComposerDraft,
    clearDockReturnNotice,
    setComposerLanguage,
    setComposerAnswerMode,
    setContextDetail,
    setIncludeCurrentFile,
    setIncludeSelection,
    setIncludeDiagnostics,
    setIncludeRelatedFiles,
    setFollowCurrentFile,
    setCoachDefaults,
    applyHostMessage: applyRawHostMessage,
    streamingIsStreaming,
    streamingStreamMessageId,
    streamingStreamError,
    streamingCompletionStopReason,
    streamingReliabilityPhase,
    streamingReliabilityOutcome,
    streamingCompletionNextStepRequiresConfirmation,
    streamingAgentic,
  } = useWorkbenchState(
    useShallow((state) => ({
      data: state.data,
      layout: state.layout,
      resourceOrganizationPending: state.resourceOrganizationPending,
      resourceRestoreContext: state.resourceRestoreContext,
      trainingRestoreContext: state.trainingRestoreContext,
      trainingReviewQueueRequested: state.trainingReviewQueueRequested,
      beginTrainingReview: state.beginTrainingReview,
      hasReceivedHostState: state.hasReceivedHostState,
      syncStatus: state.syncStatus,
      syncCursor: state.syncCursor,
      setActiveView: state.setActiveView,
      openLearningDrawer: state.openLearningDrawer,
      closeLearningDrawer: state.closeLearningDrawer,
      setLearningSection: state.setLearningSection,
      setResourceRestoreContext: state.setResourceRestoreContext,
      setComposerDraft: state.setComposerDraft,
      setComposerSendPreference: state.setComposerSendPreference,
      clearDockReturnNotice: state.clearDockReturnNotice,
      dockReturnNotice: state.dockReturnNotice,
      setComposerLanguage: state.setComposerLanguage,
      setComposerAnswerMode: state.setComposerAnswerMode,
      setTeachingStyle: state.setTeachingStyle,
      setContextDetail: state.setContextDetail,
      setIncludeCurrentFile: state.setIncludeCurrentFile,
      setIncludeSelection: state.setIncludeSelection,
      setIncludeDiagnostics: state.setIncludeDiagnostics,
      setIncludeRelatedFiles: state.setIncludeRelatedFiles,
      setFollowCurrentFile: state.setFollowCurrentFile,
      setCoachDefaults: state.setCoachDefaults,
      setThemePreference: state.setThemePreference,
      setLearningSurfaceAlignment: state.setLearningSurfaceAlignment,
      applyHostMessage: state.applyHostMessage,
      streamingIsStreaming: state.streaming.isStreaming,
      streamingStreamMessageId: state.streaming.streamMessageId,
      streamingStreamError: state.streaming.streamError,
      streamingCompletionStopReason: state.streaming.completionStopReason,
      streamingReliabilityPhase: state.streaming.reliabilityPhase,
      streamingReliabilityOutcome: state.streaming.reliabilityOutcome,
      streamingCompletionNextStepRequiresConfirmation:
        state.streaming.completionNextStepRequiresConfirmation === true,
      // True only while the running turn is an agent loop, which can be steered.
      streamingAgentic: state.streaming.agentic === true,
    })),
  );
  // App only needs the streaming fields it acts on; content stays out.
  const streaming = useMemo(
    () => ({
      isStreaming: streamingIsStreaming,
      streamMessageId: streamingStreamMessageId,
      streamError: streamingStreamError,
      completionStopReason: streamingCompletionStopReason,
      reliabilityPhase: streamingReliabilityPhase,
      reliabilityOutcome: streamingReliabilityOutcome,
      completionNextStepRequiresConfirmation: streamingCompletionNextStepRequiresConfirmation,
      agentic: streamingAgentic,
    }),
    [
      streamingCompletionNextStepRequiresConfirmation,
      streamingCompletionStopReason,
      streamingAgentic,
      streamingIsStreaming,
      streamingReliabilityOutcome,
      streamingReliabilityPhase,
      streamingStreamError,
      streamingStreamMessageId,
    ],
  );
  const syncIdentity = syncCursor.generation > 0 ? syncCursor : undefined;

  // §三/§四十四: the operation-status controller owns the single banner channel
  // (message + surface), its visibility and its dismiss lifecycle.
  const {
    operationMessage,
    operationMessageVisible,
    operationMessageSurface,
    setOperationMessage,
    dismissOperationMessage,
  } = useOperationStatusController();

  // Training-card controller pilot (DESIGN.md §3): the training domain owns its
  // interaction state and host interception; App only routes and assembles.
  const {
    trainingComposerFlashMode,
    setTrainingComposerFlashMode,
    trainingComposerVerifyIndex,
    setTrainingComposerVerifyIndex,
    trainingComposerPracticeReturnMode,
    setTrainingComposerPracticeReturnMode,
    setTrainingComposerRoute,
    trainingVerifyNotice,
    setTrainingVerifyNotice,
    remoteVerification,
    displayedTrainingCardIdRef,
    beginRemoteVerification,
    stopRemoteVerification,
    resetRemoteVerification,
    handleRemoteVerificationHostMessage,
    handleRemoteVerificationCommandFailure,
    trainingPersistencePending,
    requestTrainingPersistence,
    resolveTrainingPersistenceAck,
  } = useTrainingCardController();

  const { openMenu, setOpenMenu } = useMenuState();
  const [selectedCommandIndex, setSelectedCommandIndex] = useState(0);
  const [dismissedComposerDeck, setDismissedComposerDeck] = useState<ComposerDeckKind>();
  const isBrowserPreview = inBrowserPreviewEnvironment();
  const activeView = normalizeSidebarView(layout.activeView);
  const t = resolveWorkbenchCopy(layout.composerLanguage);
  const workspaceRootId = data.memory.workspace?.workspaceId ?? "";
  const isRemoteWorkspace =
    workspaceRootId.startsWith("vscode-remote://") ||
    workspaceRootId.startsWith("ssh://") ||
    Boolean((data.memory.workspace as { remoteName?: string } | undefined)?.remoteName?.trim());
  const {
    settingsSectionRequest,
    setSettingsSectionRequest,
    skillImportText,
    setSkillImportText,
    settingsActionState,
    settingsFeedbackState,
    setSettingsFeedbackState,
    settingsScopeKey,
    settingsActionScopeRef,
    setSettingsActionState,
    companionInstallState,
    setCompanionInstallState,
  } = useCoachSettingsState({
    syncCursor,
    activeView,
    isBrowserPreview,
    isRemoteWorkspace,
    setOperationMessage,
  });
  const {
    pendingPostAdmissionSendRef,
    trainerWorkspaceAdmission,
    canCaptureGoalBeforeWorkspaceSetup,
    canChatBeforeProjectAdmission,
    workspaceAuthority,
    resourceWriteAccess,
    workspaceSessionBlocked,
    workspaceSessionBlockTitle,
    workspaceSessionBlockMessage,
    openWorkspaceAdmission,
    runWorkspaceAdmissionCommand,
  } = useWorkspaceAdmissionState({
    data,
    composerLanguage: layout.composerLanguage,
    t,
    setActiveView,
  });
  const composerDeckRef = useRef<HTMLDivElement | null>(null);
  const streamResumeDraftRef = useRef("");
  const sendRecoveredPlanResumeRef = useRef<
    (action: "continue_step" | "clear_blocker") => void
  >(() => undefined);
  // Goal mode: one small goal; the learner attempts first, the coach corrects.
  // Store-backed so a pane remount never drops the mode mid-conversation.
  const goalMode = useWorkbenchState((state) => state.goalMode);
  const goalText = useWorkbenchState((state) => state.goalText);
  const goalPaused = useWorkbenchState((state) => state.goalPaused);
  const startGoal = useWorkbenchState((state) => state.startGoal);
  const pauseGoal = useWorkbenchState((state) => state.pauseGoal);
  const resumeGoal = useWorkbenchState((state) => state.resumeGoal);
  const clearGoal = useWorkbenchState((state) => state.clearGoal);
  const restoreGoalForSession = useWorkbenchState((state) => state.restoreGoalForSession);
  const applyServerGoal = useWorkbenchState((state) => state.applyServerGoal);
  const goalModeCopy = GOAL_MODE_COPY[layout.composerLanguage] ?? GOAL_MODE_COPY["en-US"];
  const [composerModelActionDensity, setComposerModelActionDensity] = useState<"compact" | "default">("default");
  // §三: the provider-connection controller owns the editable draft (derived
  // from the single ProviderFacts record), its save payload, the endpoint
  // speed test and the API-key focus request. The instance is published to the
  // tree through ProviderConnectionContext, so Settings reads the same draft
  // and focus/speed-test state without loose props (an unmounted Settings
  // still cannot lose an unsaved draft — the state lives here in App).
  const providerConnection = useProviderConnectionController({
    facts: data.providerConfig,
    settingsActionKind: settingsActionState?.kind,
    settingsScopeKey,
    settingsActionScopeRef,
  });
  const {
    providerDraft,
    setProviderDraft,
    providerDraftHasChanges,
    providerDraftHasUnsavedApiKey,
    providerSavePayload,
    markProviderDraftSaved,
    handleProviderSpeedTestMessage,
    requestProviderApiKeyFocus,
  } = providerConnection;
  const composerSessionKey = composerSessionKeyFor(data, syncIdentity?.sessionId);
  const { closedBookOverride, setClosedBookOverride } = useClosedBookOverride(
    composerSessionKey,
    data.teachingDecision?.closedBookAssessment,
  );
  const [pendingGoalScope, setPendingGoalScope] = useState<string>();
  const goalDraftPending = !goalMode && pendingGoalScope === composerSessionKey;
  useEffect(() => {
    setPendingGoalScope((scope) => goalMode || scope !== composerSessionKey ? undefined : scope);
  }, [composerSessionKey, goalMode]);
  const [resourceSelectionBySession, setResourceSelectionBySession] = useState<Record<string, string[]>>({});
  const [inlinePracticeCollapsed, setInlinePracticeCollapsed] = useState(false);
  const [researchBriefToOpen, setResearchBriefToOpen] = useState<{ id: string; workspaceId?: string }>();
  const selectedResourceContextIds = resourceSelectionBySession[composerSessionKey] ?? [];
  const setSelectedResourceContextIds = useCallback((ids: string[]) => {
    setResourceSelectionBySession((sessions) => ({ ...sessions, [composerSessionKey]: ids }));
  }, [composerSessionKey]);
  const resourceConversationContextIds = layout.composerResourceRefs?.[composerSessionKey] ?? [];
  const setResourceConversationContextIds = (ids: string[]) => {
    useWorkbenchState.getState().writeComposerResourceRefs(composerSessionKey, ids, "replace");
  };
  const hostMessageSequenceRef = useRef(0);
  const handleSubmitRef = useRef<
    ((
      confirmedActionKey?: string,
      overrideSubmission?: { text: string; attachments?: MessageAttachment[]; closedBookAssessment?: boolean },
      options?: { steer?: boolean },
    ) => Promise<void>) | null
  >(null);
  const sendTurnRef = useRef<(input: WorkbenchSendTurnInput) => void>(() => undefined);
  // The composer's 「直接看答案」 button sends a direct-answer turn. That ends the
  // running closed-book assessment, and the server records the learner's open
  // attempt as demonstrated — it can never be counted as independent work.
  const revealClosedBookAnswer = useCallback(() => {
    const language = useWorkbenchState.getState().layout.composerLanguage;
    setClosedBookOverride(undefined);
    sendTurnRef.current({
      text: appUiCopy(language, "直接看答案"),
      intent: "coach",
      activeView: "coach",
      stream: true,
      includeCurrentFile: false,
      answerMode: "direct",
      closedBookAssessment: false,
      assessmentRevealedAnswer: true,
    });
  }, [setClosedBookOverride]);
  const coachRuntimeContextSignatureRef = useRef<string | undefined>(undefined);
  const composerModelSearchRef = useRef<HTMLInputElement | null>(null);
  const viewContentRef = useRef<HTMLElement | null>(null);
  const uploadFilesInputRef = useRef<HTMLInputElement | null>(null);
  const uploadFolderInputRef = useRef<HTMLInputElement | null>(null);
  const applyHostMessageRef = useRef<(message: HostMessage, isProviderActionOverride?: boolean) => void>(
    () => undefined,
  );
  const coachAutoScrollPinnedRef = useRef(true);
  const pinCoachScrollToBottom = useCallback(() => {
    coachAutoScrollPinnedRef.current = true;
  }, []);
  // §三: the conversation domain owns its local interaction state (echoes,
  // pending reply action, preview session id, last-turn view, transition).
  const {
    optimisticTurns,
    clearOptimisticTurns,
    dropOptimisticTurn,
    appendOptimisticTurn,
    pendingMessageAction,
    beginPendingMessageAction,
    finishPendingMessageAction,
    clearPendingMessageActionUnless,
    previewSessionId,
    setPreviewSessionId,
    lastTurnView,
    setLastTurnView,
    coachContextTransition,
    setCoachContextTransition,
  } = useCoachConversationController({
    conversation: data.conversation,
    replyInFlight: streaming.isStreaming,
    onOptimisticTurnAppended: pinCoachScrollToBottom,
  });
  // A new chat / restored session replaces the conversation identity. The
  // server snapshot is authoritative; unsettled optimistic echoes from the
  // previous session must not survive as orphan user chips.
  const coachSessionIdentityRef = useRef<string | undefined>(syncCursor.sessionId);
  useEffect(() => {
    const nextSessionId = syncCursor.sessionId;
    const previous = coachSessionIdentityRef.current;
    if (previous !== undefined && previous !== nextSessionId) {
      clearOptimisticTurns();
      // A side thread is opened on one conversation's message. In another
      // conversation that message is not here to branch from, so the next
      // send there is an ordinary turn, not a failed fork.
      useWorkbenchState.getState().cancelBranch();
    }
    coachSessionIdentityRef.current = nextSessionId;
    if (nextSessionId) {
      if (inVsCodeWebview() || isBrowserSidePanelSurface()) {
        applyServerGoal(data.goal);
      } else {
        restoreGoalForSession(nextSessionId);
      }
    }
  }, [applyServerGoal, clearOptimisticTurns, data.goal, restoreGoalForSession, syncCursor.sessionId]);
  // The server snapshot owns goal truth in VS Code and Browser Side Panel.
  // Browser preview keeps its local fixture goal because no sidecar snapshot exists there.
  useEffect(() => {
    if (inVsCodeWebview() || isBrowserSidePanelSurface()) {
      applyServerGoal(data.goal);
    }
  }, [applyServerGoal, data.goal]);
  const requestGoalControl = useCallback(
    (action: "start" | "pause" | "resume" | "complete", title?: string) => {
      postMessage({
        type: "command/execute",
        payload: {
          commandId: trainerCommands.goalControl,
          payload: { action, ...(title ? { title } : {}) },
        },
      });
    },
    [],
  );
  // §三: the plan-composer domain owns its composer mode/context/draft state.
  const {
    planComposerMode,
    setPlanComposerMode,
    coachPlanContext,
    setCoachPlanContext,
    pendingPlanComposerDraftReplacement,
    setPendingPlanComposerDraftReplacement,
  } = useLearningPlanController();
  const injectedPreviewBootstrapHydratedRef = useRef(false);
  const browserPreviewLocationOverridesAppliedRef = useRef(false);
  const pendingTrainingHandoffSubmissionRef = useRef<
    { phase: "reflect" | "return"; cardId: string } | undefined
  >();
  const pendingLivePlanTaskMintRef = useRef<{ commandId: string; scope?: string; draft?: string } | undefined>();
  // Composer focus follows explicit coach intent only (deep-link prompts,
  // artifact/handoff bridges, suggested-action prefill). Plain navigation to
  // the coach tab must not steal focus from whatever the learner was doing.
  const coachComposerFocusRequestRef = useRef(false);
  const requestCoachComposerFocus = useCallback(() => {
    coachComposerFocusRequestRef.current = true;
    // Same-view handoffs focus right away; if the view is still switching,
    // the composer-shell effect below completes the request after commit.
    window.requestAnimationFrame(() => {
      if (!coachComposerFocusRequestRef.current) {
        return;
      }
      coachComposerFocusRequestRef.current = false;
      focusComposerInput();
    });
  }, []);
  const resolvedTheme = useMemo(() => resolveTheme(layout.themePreference), [layout.themePreference]);
  const browserPreviewFixture = isBrowserPreviewFixtureMode();
  // The same bundle runs in the sidebar view and in the full-width editor
  // panel; only the sidebar offers "open in editor", and only the panel offers
  // "back to sidebar".
  const editorPanelSurface = getWorkbenchSurface() === "editor";
  const canOpenInEditor = !editorPanelSurface && !isBrowserPreview && !isBrowserSidePanelSurface();
  const openViewInEditor = useCallback((view: "plan" | "resources") => {
    postMessage({
      type: "command/execute",
      payload: { commandId: trainerCommands.openViewInEditor, payload: { view } },
    });
  }, []);
  const expandToEditorLabel = appUiCopy(layout.composerLanguage, "在编辑器中打开");
  const openProviderSetup = useCallback(() => {
    // Deep link: Settings retains its surfaces, so pin the connection category
    // instead of landing on whatever detail was visited last.
    useWorkbenchState.getState().requestSettingsCategory("connection");
    setActiveView("settings");
    if (!data.providerConfig.apiKeyConfigured) {
      requestProviderApiKeyFocus();
    }
  }, [data.providerConfig.apiKeyConfigured, requestProviderApiKeyFocus, setActiveView]);
  const localizedResourceOperationFallback = t.stageDone;
  const planText = resolvePlanViewCopy(layout.composerLanguage);
  const handleResourceSelectionChange = setSelectedResourceContextIds;
  const {
    resolveResourceOperationStatus,
    resolveResourceTrainingHandoffMessage,
    resolveLibraryFolderOperation,
    resolveLibraryMigrationOperation,
    requestResourceMutation,
    requestResourceIndex,
    requestCoachReplyUpload,
    requestCoachResearchBrief,
    requestResourceSearch,
    requestBrowserPreviewResourceSearch,
    requestResourceTrainingHandoff,
    handleBrowserUploads,
    handleBrowserUrlImport,
    resourceCaptureFocusOptions,
    refreshPreviewResources,
    beginResourceOperationStatusWait,
    captureResourceIntoLibrary,
    requestLibraryMigration,
    listLibraryFolders,
    createLibraryFolder,
    renameLibraryFolder,
    deleteLibraryFolder,
    revealLibraryPath,
    organizeLibraryResource,
    exportLibraryResource,
  } = useLibraryResourceController({
    resources: data.resources,
    planStages: data.plan?.stages,
    workspaceId: data.memory.workspace?.workspaceId,
    composerLanguage: layout.composerLanguage,
    resourceSearchMode: layout.resourceSearchMode,
    localizedResourceOperationFallback,
    isBrowserPreview,
    browserPreviewFixture,
    previewSessionId,
    setPreviewSessionId,
    setActiveView,
    setOperationMessage,
    applyRawHostMessage,
    applyHostMessageRef,
  });
  const handleCoachMessageAction = useCallback(
    async (action: CoachMessageAction, message: ConversationMessage) => {
      if (action === "open-research-brief") {
        if (message.researchPreparation?.status === "saved") {
          const workspaceId = useWorkbenchState.getState().data.memory.workspace?.workspaceId;
          setResearchBriefToOpen({ id: message.researchPreparation.assetId, workspaceId });
          setResourceRestoreContext(undefined);
          setActiveView("resources");
        }
        return;
      }
      if (action === "set-goal") {
        // The learner's preceding turn is the goal; the assistant reply is the
        // evidence/answer, not the thing to pursue. Fall back to the reply only
        // when the thread has no prior user turn.
        const conversation = useWorkbenchState.getState().data.conversation;
        const title = goalTitleFromConversation(conversation, message.id);
        startGoal(title);
        requestGoalControl("start", title);
        setActiveView("coach");
        requestCoachComposerFocus();
        return;
      }
      if (action === "continue" || action === "retry") {
        if (streaming.isStreaming) return;
        if (action === "continue") {
          sendTurnRef.current({ text: buildContinueTurnPrompt(layout.composerLanguage), intent: "coach", activeView: message.sourceView ?? "coach", stream: true });
          return;
        }
        const storeState = useWorkbenchState.getState();
        const plan = buildRetryTurnPlan(storeState.data.conversation, message.id);
        if (!plan) return;
        if (plan.branchAnchor) storeState.startBranchFrom(plan.branchAnchor);
        const att = plan.attachments.length > 0 ? { attachments: plan.attachments } : {};
        if (handleSubmitRef.current) { void handleSubmitRef.current(undefined, { text: plan.prompt, ...att }, { steer: false }); return; }
        sendTurnRef.current({ text: plan.prompt, intent: "coach", activeView: plan.activeView, stream: true, ...att });
        return;
      }
      const replyDoc = coachReplyMarkdown(message, layout.composerLanguage);
      if (action === "share" || action === "copy") {
        const text = action === "copy" ? message.body : replyDoc.markdown;
        let copied = false;
        try {
          await navigator.clipboard.writeText(text);
          copied = true;
        } catch {
          // webview iframe 可能没有 clipboard-write 权限——回落 execCommand
          try {
            const ta = document.createElement("textarea");
            ta.value = text;
            ta.style.cssText = "position:fixed;opacity:0;pointer-events:none";
            document.body.appendChild(ta);
            ta.select();
            copied = document.execCommand("copy");
            document.body.removeChild(ta);
          } catch {
            copied = false;
          }
        }
        setOperationMessage({
          tone: copied ? "success" : "error",
          message: copied
            ? appUiCopy(
                layout.composerLanguage,
                message.role === "user" ? "已复制到剪贴板。" : "这条教练回复已复制到剪贴板。",
              )
            : appUiCopy(layout.composerLanguage, "复制失败,请重试。"),
        }, "coach");
        return;
      }
      if (action === "export-markdown" || action === "export-pdf") {
        const format = action === "export-pdf" ? "pdf" : "markdown";
        const fileName = sanitizeExportFilename(replyDoc.title, format === "pdf" ? "pdf" : "md");
        if (isBrowserPreview) {
          setOperationMessage(
            await runBrowserPreviewChatExport({
              format,
              title: replyDoc.title,
              markdown: replyDoc.markdown,
              fileName,
              language: layout.composerLanguage,
              fixtureMode: isBrowserPreviewFixtureMode(),
              renderPdfBlob: async (payload) =>
                (await requireBrowserPreviewAdapter()).renderBrowserPreviewExportPdf(payload),
            }),
            "coach",
          );
          return;
        }
        postMessage({
          type: "command/execute",
          payload: {
            commandId: trainerCommands.exportChat,
            payload: {
              format,
              scope: "message",
              messageId: message.id,
              title: replyDoc.title,
              filename: fileName,
              markdown: replyDoc.markdown,
              language: layout.composerLanguage,
            },
          },
        });
        return;
      }
      if (!beginPendingMessageAction(`${message.id}:${action}`)) return;
      if (action === "save-resource") {
        try {
          if (isBrowserPreview) {
            const browserPreview = await requireBrowserPreviewAdapter();
            const result = await browserPreview.uploadBrowserPreviewResources(
              [
                {
                  kind: "markdown",
                  name: replyDoc.title,
                  source: "coach-reply",
                  content: replyDoc.markdown,
                  contentEncoding: "utf-8",
                  tags: ["coach-reply"],
                },
              ],
              previewSessionId,
            );
            setPreviewSessionId(result.sessionId);
            useWorkbenchState.getState().patchData(result.patch);
            setOperationMessage({
              tone: result.failedUploadCount > 0 ? "error" : "success",
              message:
                result.failedUploadCount > 0
                  ? appUiCopy(layout.composerLanguage, "这条回复没有存进资料库,请重试。")
                  : appUiCopy(layout.composerLanguage, "已把这条回复存入资料库。"),
            }, "coach");
          } else {
            await requestCoachReplyUpload(message);
            setOperationMessage({
              tone: "success",
              message: appUiCopy(layout.composerLanguage, "已把这条回复存入资料库。"),
            }, "coach");
          }
        } catch (error) {
          setOperationMessage({
            tone: "error",
            message: `${appUiCopy(layout.composerLanguage, "这条回复没有存进资料库,请重试。")} ${sanitizeErrorSurfaceText(error instanceof Error ? error.message : String(error), layout.composerLanguage)}`,
          }, "coach");
        } finally {
          finishPendingMessageAction();
        }
        return;
      }
      if (action === "save-research-brief") {
        const scope = useWorkbenchState.getState();
        const currentScope = () => {
          const current = useWorkbenchState.getState();
          return current.syncCursor.workspaceId === scope.syncCursor.workspaceId &&
            current.syncCursor.sessionId === scope.syncCursor.sessionId &&
            current.data.runtimeDataGeneration === scope.data.runtimeDataGeneration;
        };
        try {
          if (isBrowserPreview) {
            const browserPreview = await requireBrowserPreviewAdapter();
            if (!currentScope()) return;
            const researchGoal = goalTitleFromConversation(scope.data.conversation, message.id);
            const brief = await browserPreview.saveBrowserPreviewResearchBrief({
              researchGoal: researchGoal.slice(0, 300),
              reply: message.body.slice(0, 12000),
              resourceIds: researchBriefResourceIds(message),
              contextId: scope.data.memory.workspace?.workspaceId,
            }, previewSessionId);
            if (!currentScope()) return;
            const current = useWorkbenchState.getState();
            const memory = current.data.memory;
            current.patchData({ memory: { ...memory, researchBriefs: upsertResearchBrief(memory.researchBriefs, brief) } });
          } else {
            await requestCoachResearchBrief(message);
          }
          if (currentScope()) setOperationMessage({
            tone: "success",
            message: appUiCopy(layout.composerLanguage, "备课简报已存入资料库。"),
          }, "coach");
        } catch (error) {
          if (currentScope()) setOperationMessage({
            tone: "error",
            message: `${appUiCopy(layout.composerLanguage, "这份回复没有生成备课简报。")} ${sanitizeErrorSurfaceText(error instanceof Error ? error.message : String(error), layout.composerLanguage)}`,
          }, "coach");
        } finally {
          finishPendingMessageAction();
        }
        return;
      }
      const excerpt =
        message.body.trim().length > COACH_REPLY_BODY_MAX_CHARS
          ? `${message.body.trim().slice(0, COACH_REPLY_BODY_MAX_CHARS)}…`
          : message.body.trim();
      const scope = useWorkbenchState.getState();
      // A flash card (闪记) is the same evidence pipeline in a recall shape:
      // the learner answers inside the card, exactly like a practice card.
      const flashCard = action === "flash-card";
      try {
        await requestTrainingPersistence(trainerCommands.trainingGenerateCard, {
          source: "conversation_gap",
          cardType: flashCard ? "flash" : "practice",
          submode: flashCard ? "flash" : "practice",
          prompt: excerpt,
          contextHint: excerpt,
          focusArea: replyDoc.title,
        });
        const current = useWorkbenchState.getState();
        if (scope.syncCursor.workspaceId === current.syncCursor.workspaceId &&
          scope.syncCursor.sessionId === current.syncCursor.sessionId &&
          scope.layout.activeView === current.layout.activeView) {
          // The minted card renders inline in the conversation. A legacy
          // training route would open the learning drawer on top of it, so the
          // learner stays on Chat where the card itself is actionable.
          setActiveView("coach");
        }
      } catch (error) {
        setOperationMessage({
          tone: "error",
          message: sanitizeErrorSurfaceText(error instanceof Error ? error.message : String(error), layout.composerLanguage),
        }, "coach");
      } finally {
        finishPendingMessageAction();
      }
    },
    [
      finishPendingMessageAction,
      isBrowserPreview,
      layout.composerLanguage,
      previewSessionId,
      requestCoachResearchBrief,
      requestCoachReplyUpload,
      requestTrainingPersistence,
      setActiveView,
      setOperationMessage,
      setResourceRestoreContext,
      streaming.isStreaming,
    ],
  );

  return {
    data,
    layout,
    resourceOrganizationPending,
    resourceRestoreContext,
    trainingRestoreContext,
    trainingReviewQueueRequested,
    beginTrainingReview,
    hasReceivedHostState,
    syncStatus,
    syncCursor,
    setActiveView,
    openLearningDrawer,
    closeLearningDrawer,
    setLearningSection,
    setResourceRestoreContext,
    setComposerDraft,
    clearDockReturnNotice,
    setComposerLanguage,
    setComposerAnswerMode,
    setContextDetail,
    setIncludeCurrentFile,
    setIncludeSelection,
    setIncludeDiagnostics,
    setIncludeRelatedFiles,
    setFollowCurrentFile,
    setCoachDefaults,
    applyRawHostMessage,
    operationMessage,
    operationMessageVisible,
    operationMessageSurface,
    setOperationMessage,
    dismissOperationMessage,
    trainingComposerFlashMode,
    setTrainingComposerFlashMode,
    trainingComposerVerifyIndex,
    setTrainingComposerVerifyIndex,
    trainingComposerPracticeReturnMode,
    setTrainingComposerPracticeReturnMode,
    setTrainingComposerRoute,
    trainingVerifyNotice,
    setTrainingVerifyNotice,
    remoteVerification,
    displayedTrainingCardIdRef,
    beginRemoteVerification,
    stopRemoteVerification,
    resetRemoteVerification,
    handleRemoteVerificationHostMessage,
    handleRemoteVerificationCommandFailure,
    trainingPersistencePending,
    requestTrainingPersistence,
    resolveTrainingPersistenceAck,
    settingsSectionRequest,
    setSettingsSectionRequest,
    skillImportText,
    setSkillImportText,
    settingsActionState,
    settingsFeedbackState,
    setSettingsFeedbackState,
    setSettingsActionState,
    companionInstallState,
    setCompanionInstallState,
    pendingPostAdmissionSendRef,
    trainerWorkspaceAdmission,
    canCaptureGoalBeforeWorkspaceSetup,
    canChatBeforeProjectAdmission,
    workspaceAuthority,
    resourceWriteAccess,
    workspaceSessionBlocked,
    workspaceSessionBlockTitle,
    workspaceSessionBlockMessage,
    openWorkspaceAdmission,
    runWorkspaceAdmissionCommand,
    providerDraft,
    setProviderDraft,
    providerDraftHasChanges,
    providerDraftHasUnsavedApiKey,
    providerSavePayload,
    markProviderDraftSaved,
    handleProviderSpeedTestMessage,
    requestProviderApiKeyFocus,
    optimisticTurns,
    clearOptimisticTurns,
    dropOptimisticTurn,
    appendOptimisticTurn,
    pendingMessageAction,
    clearPendingMessageActionUnless,
    previewSessionId,
    setPreviewSessionId,
    lastTurnView,
    setLastTurnView,
    coachContextTransition,
    setCoachContextTransition,
    planComposerMode,
    setPlanComposerMode,
    coachPlanContext,
    setCoachPlanContext,
    pendingPlanComposerDraftReplacement,
    setPendingPlanComposerDraftReplacement,
    resolveResourceOperationStatus,
    resolveResourceTrainingHandoffMessage,
    resolveLibraryFolderOperation,
    resolveLibraryMigrationOperation,
    requestResourceMutation,
    requestResourceIndex,
    requestResourceSearch,
    requestBrowserPreviewResourceSearch,
    requestResourceTrainingHandoff,
    handleBrowserUploads,
    handleBrowserUrlImport,
    resourceCaptureFocusOptions,
    refreshPreviewResources,
    beginResourceOperationStatusWait,
    captureResourceIntoLibrary,
    requestLibraryMigration,
    listLibraryFolders,
    createLibraryFolder,
    renameLibraryFolder,
    deleteLibraryFolder,
    revealLibraryPath,
    organizeLibraryResource,
    exportLibraryResource,
    streaming,
    syncIdentity,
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
    sendRecoveredPlanResumeRef,
    goalMode,
    goalText,
    goalPaused,
    startGoal,
    pauseGoal,
    resumeGoal,
    clearGoal,
    goalModeCopy,
    composerModelActionDensity,
    setComposerModelActionDensity,
    providerConnection,
    composerSessionKey,
    closedBookOverride,
    setClosedBookOverride,
    setPendingGoalScope,
    goalDraftPending,
    inlinePracticeCollapsed,
    setInlinePracticeCollapsed,
    researchBriefToOpen,
    selectedResourceContextIds,
    setSelectedResourceContextIds,
    resourceConversationContextIds,
    setResourceConversationContextIds,
    hostMessageSequenceRef,
    handleSubmitRef,
    sendTurnRef,
    revealClosedBookAnswer,
    coachRuntimeContextSignatureRef,
    composerModelSearchRef,
    viewContentRef,
    uploadFilesInputRef,
    uploadFolderInputRef,
    applyHostMessageRef,
    coachAutoScrollPinnedRef,
    requestGoalControl,
    injectedPreviewBootstrapHydratedRef,
    browserPreviewLocationOverridesAppliedRef,
    pendingTrainingHandoffSubmissionRef,
    pendingLivePlanTaskMintRef,
    coachComposerFocusRequestRef,
    requestCoachComposerFocus,
    resolvedTheme,
    browserPreviewFixture,
    editorPanelSurface,
    canOpenInEditor,
    openViewInEditor,
    expandToEditorLabel,
    openProviderSetup,
    localizedResourceOperationFallback,
    planText,
    handleResourceSelectionChange,
    handleCoachMessageAction,
  };
}

