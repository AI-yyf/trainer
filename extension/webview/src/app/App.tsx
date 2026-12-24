import {
  Suspense,
  useCallback,
  useMemo,
} from "react";
import { ErrorBoundary } from "../components/common/ErrorBoundary";
import { SidePanelProjectChip } from "../components/common/SidePanelProjectChip";
import { LearningDrawer } from "../components/learning/LearningDrawer";
import { useLearningDrawerSections } from "../components/learning/useLearningDrawerSections";
import { SystemState, WorkbenchSurfaceButton } from "../components/common/WorkbenchStateBlocks";

import { trainerCommands } from "../../../../shared/src/commands";
import { isOperationReliabilityInFlight } from "../../../../shared/src/operationReliabilityGovernance";
import {
  resolveTrainerSkillText,
} from "../../../../shared/src/skillCatalog";
import { CoachHistoryDrawer } from "../components/coach/CoachHistoryDrawer";
import { CoachComposer, COMPOSER_CLOSED_BOOK_COPY, type ComposerContextChipItem } from "../components/composer/CoachComposer";
import { ScreenshotCropModal } from "../components/composer/ScreenshotCropModal";
import { useScreenshotCapture } from "./useScreenshotCapture";
import { ComposerModelSwitchButton } from "../components/composer/ComposerContextRing";
import {
  CheckMarkIcon,
  ChevronRightIcon,
  ResourcesIcon,
  SkillCubeIcon,
  TargetIcon,
  WarningIcon
} from "../components/icons";
import { isBrowserPreviewFixtureMode } from "../lib/browserPreviewMode";
import { composerDockDraftScope } from "../lib/composerDock";
import { resolveCommandDeckKey, resolveSkillDeckKey } from "../lib/composerDeckKeys";
import type { FileReference } from "../../../../shared/src/fileReference";
import { FileReferenceOpenContext } from "../components/coach/MessageRichContent";
import {
  appUiCopy
} from "../lib/i18n/appUiCopy";
import { I18nProvider } from "../lib/i18n/context";
import { composerAddCopy, composerLocaleCopy } from "../lib/i18n/segments/coachInlineText";
import { recoverableFailureMessage } from "../lib/operationMessageGovernance";
import {
  coachConversationMarkdown,
  runBrowserPreviewChatExport,
  sanitizeExportFilename,
} from "../lib/shareUtils";
import type {
  ActiveWorkbenchView,
  CoachSessionSummary,
  ComposerLanguage,
} from "../lib/types";
import { viewLabels } from "../lib/viewLabels";
import {
  getInjectedBootstrapState,
  isBrowserSidePanelSurface,
  postMessage,
  requestCollapseToSidebar
} from "../lib/vscode";
import { AppShell, UtilityOverlay } from "./AppShell";
import { GlobalOperationBanner } from "./GlobalOperationBanner";
import { templateCopy } from "../lib/i18n/appUiCopy";
import { WorkbenchSurfaces } from "./WorkbenchSurfaces";
import { ProviderConnectionContext } from "./useProviderConnectionController";
import {
  openWorkbenchReviewQueue,
  useCoachStore,
  useSettingsStore,
  useWorkspaceStore,
} from "../stores";

// ContextMenu type imported from useMenuState
import {
  CoachSettingsView,
  DirectoryInput,
  ViewFallback,
  composerShortcutHint,
  focusComposerInput,
  requireBrowserPreviewAdapter,
} from "./appHelpers";

import { RESOURCE_VERSION_CHECK_TIMEOUT_MS } from "./hooks/useAppFoundation";
import { useGlobalShortcuts } from "./hooks/useGlobalShortcuts";
import { useWorkbenchRuntime } from "./runtime/useWorkbenchRuntime";

const injectedBootstrapAvailable = Boolean(getInjectedBootstrapState());

export { RESOURCE_VERSION_CHECK_TIMEOUT_MS };

const QUEUED_BANNER_COPY: Record<
  ComposerLanguage,
  {
    regionLabel: string;
    summary: (count: number) => string;
    imagePlaceholder: string;
    sendNow: string;
    edit: string;
    remove: string;
  }
> = {
  "zh-CN": {
    regionLabel: "待发送消息队列",
    summary: (count) => `已排队（${count} 条 · 回复完成后自动发送）`,
    imagePlaceholder: "[图片消息]",
    sendNow: "立即切换",
    edit: "编辑",
    remove: "取消排队",
  },
  "en-US": {
    regionLabel: "Queued messages",
    summary: (count) => `Queued (${count} · sends when current reply finishes)`,
    imagePlaceholder: "[Image message]",
    sendNow: "Send now",
    edit: "Edit",
    remove: "Remove queued message",
  },
  "es-ES": {
    regionLabel: "Mensajes en cola",
    summary: (count) => `En cola (${count} · se envía al terminar la respuesta)`,
    imagePlaceholder: "[Mensaje de imagen]",
    sendNow: "Enviar ahora",
    edit: "Editar",
    remove: "Quitar de la cola",
  },
  "fr-FR": {
    regionLabel: "Messages en file d'attente",
    summary: (count) => `En file (${count} · envoi automatique après la réponse)`,
    imagePlaceholder: "[Message image]",
    sendNow: "Envoyer maintenant",
    edit: "Modifier",
    remove: "Retirer de la file",
  },
  "de-DE": {
    regionLabel: "Nachrichten-Warteschlange",
    summary: (count) => `In Warteschlange (${count} · sendet nach Antwortende)`,
    imagePlaceholder: "[Bildnachricht]",
    sendNow: "Jetzt senden",
    edit: "Bearbeiten",
    remove: "Aus Warteschlange entfernen",
  },
  "ja-JP": {
    regionLabel: "送信待ちキュー",
    summary: (count) => `キュー済み（${count} 件 · 返信完了後に自動送信）`,
    imagePlaceholder: "[画像メッセージ]",
    sendNow: "今すぐ切替",
    edit: "編集",
    remove: "キューから削除",
  },
  "ko-KR": {
    regionLabel: "전송 대기열",
    summary: (count) => `대기열 (${count}건 · 답변 완료 후 자동 전송)`,
    imagePlaceholder: "[이미지 메시지]",
    sendNow: "지금 전환",
    edit: "편집",
    remove: "대기열에서 제거",
  },
  "pt-BR": {
    regionLabel: "Mensagens na fila",
    summary: (count) => `Na fila (${count} · envia ao concluir a resposta)`,
    imagePlaceholder: "[Mensagem com imagem]",
    sendNow: "Enviar agora",
    edit: "Editar",
    remove: "Remover da fila",
  },
};


export function App() {
  // Browser side panel: the page and staged selection the next message can carry.
  const pageContext = useWorkspaceStore((state) => state.pageContext);
  // Top level, like every selector: a hook called only from the composer's
  // JSX would change the hook count whenever another view replaces it.
  const branchDraft = useCoachStore((state) => state.branchDraft);
  const cancelBranch = useCoachStore((state) => state.cancelBranch);
  // Browser side panel only; null on every other surface.
  const sidePanelProjects = useWorkspaceStore((state) => state.sidePanelProjects);
  const requestSidePanelProjects = useWorkspaceStore((state) => state.requestSidePanelProjects);
  const pinSidePanelProject = useWorkspaceStore((state) => state.pinSidePanelProject);
  const rt = useWorkbenchRuntime();
  const {
    composerActionPreview,
    setComposerActionPreview,
    confirmComposerActionPreview,
    data,
    layout,
    hasReceivedHostState,
    setActiveView,
    openLearningDrawer,
    closeLearningDrawer,
    setLearningSection,
    setComposerDraft,
    operationMessage,
    operationMessageVisible,
    operationMessageSurface,
    setOperationMessage,
    dismissOperationMessage,
    trainingPersistencePending,
    settingsSectionRequest,
    settingsActionState,
    companionInstallState,
    workspaceSessionBlocked,
    workspaceSessionBlockTitle,
    openWorkspaceAdmission,
    handleBrowserUploads,
    streaming,
    openMenu,
    setOpenMenu,
    selectedCommandIndex,
    setSelectedCommandIndex,
    setDismissedComposerDeck,
    isBrowserPreview,
    activeView,
    t,
    goalMode,
    goalText,
    goalPaused,
    pauseGoal,
    resumeGoal,
    clearGoal,
    goalModeCopy,
    composerModelActionDensity,
    providerConnection,
    composerSessionKey,
    setPendingGoalScope,
    goalDraftPending,
    viewContentRef,
    uploadFilesInputRef,
    uploadFolderInputRef,
    requestGoalControl,
    requestCoachComposerFocus,
    applySessionListRef,
    editorPanelSurface,
    handleReviewQueueAction,
    showComposerShell,
    composerShellRef,
    draft,
    surfaceInstanceKey,
    composerDraftScope,
    attachmentScope,
    composerAttachments,
    setComposerAttachments,
    normalizedDraft,
    navigateComposerHistory,
    handleComposerDraftChange,
    uiDirection,
    providerSendState,
    providerImageInputState,
    capabilityVerdict,
    providerCanCoachNow,
    providerBlockReason,
    providerSetupState,
    composerModelButtonDisplayLabel,
    composerModelButtonTitle,
    toggleComposerModelMenu,
    resolvedCoachReview,
    planReviewItems,
    resolvedCoachStateSummary,
    activityDraftKey,
    activityDraft,
    activityAttachments,
    setActivityAttachments,
    setActivityDraft,
    composerMentionItems,
    handleComposerMentionSelect,
    trainingComposerPhase,
    trainingComposerTalkMode,
    trainingComposerReflectMode,
    inlinePracticeAwaitingComposerSubmission,
    providerStatus,
    coachDefaultsStatus,
    workspaceControlStatus,
    composerMenuSkills,
    persistCoachSettings,
    queueCoachSettingsSave,
    selectSkillSuggestion,
    openSkillSettings,
    useProviderTemplateByLabel,
    saveProviderDraft,
    providerSettingsActions,
    cancelProviderTest,
    composerUsesTrainingFlow,
    revealClosedBookAnswer,
    closedBookOverride,
    setClosedBookOverride,
    matchingLocalSkills,
    imageAttachmentSendBlocked,
    imageAttachmentBlockedReason,
    showComposerProviderNote,
    showComposerBlockingNotice,
    showComposerPresenceBar,
    coachSessions,
    coachSessionsStatus,
    coachSessionsMessage,
    requestCoachSessions,
    toggleComposerHistoryMenu,
    activateCoachSession,
    startNewCoachChat,
    queuedFollowUps,
    setQueuedFollowUps,
    queueCurrentComposerDraft,
    runComposerCommand,
    handleVerifyTrainingFromIde,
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
    renderSkillSharing,
    renderContextualResultRail,
    renderDockedView,
    renderCoachRootView,
    composerSurfaceHint,
    blockedComposerFallback,
    blockedComposerPresenceCopy,
    unifiedCopy,
    trainingFilePracticeTextCopy,
    trainingHandoffComposerTextCopy,
    resolvedTrainingComposerPlaceholder,
    resolvedCompactUtilityComposerPlaceholder,
    localizedTrainingComposerAccessibilityLabel,
    localizedTrainingComposerSubmitAriaLabel,
    localizedTrainingComposerSummary,
    allowEmptyTrainingReturnSubmission,
    trainingVerifyFileVisible,
    showComposerTrainingVerify,
    renderResourcesView,
    learningPrimaryAction,
    renderPlanView,
    learningSummary,
    handleSubmit,
  } = rt;
  const { capturedScreenshot, cancelScreenshot, confirmScreenshot } = useScreenshotCapture({
    activeView,
    attachments: composerAttachments,
    setAttachments: setComposerAttachments,
    onError: (msg) => setOperationMessage({ tone: "error", message: msg }),
    onAttached: requestCoachComposerFocus,
  });

  const settingsProps = useMemo(
    () => ({
      sectionRequest: settingsSectionRequest,
      skillSharing: renderSkillSharing(),
      companionInstallState,
      capabilityVerdict,
      providerImageInputState,
      providerStatus,
      coachDefaultsStatus,
      workspaceControlStatus,
      coachStateSummary: resolvedCoachStateSummary,
      reviewRhythmSummary: resolvedCoachReview,
      onCoachSettingsMutated: queueCoachSettingsSave,
      onSaveCoachSettings: () => persistCoachSettings(),
      onSaveProvider: saveProviderDraft,
      onUseProviderTemplateLabel: useProviderTemplateByLabel,
      providerSaveBusy: settingsActionState?.kind === "save-provider",
      ...providerSettingsActions,
      onCancelProviderTest: cancelProviderTest,
    }),
    [
      settingsSectionRequest,
      renderSkillSharing,
      companionInstallState,
      capabilityVerdict,
      providerImageInputState,
      providerStatus,
      coachDefaultsStatus,
      workspaceControlStatus,
      resolvedCoachStateSummary,
      resolvedCoachReview,
      queueCoachSettingsSave,
      persistCoachSettings,
      saveProviderDraft,
      useProviderTemplateByLabel,
      settingsActionState?.kind,
      providerSettingsActions,
      cancelProviderTest,
    ],
  );

  const renderSettingsView = useCallback(
    () => (
      <section className="settings-view">
        <Suspense fallback={<ViewFallback label={t.settings} language={layout.composerLanguage} />}>
          <CoachSettingsView {...settingsProps} />
        </Suspense>
        {renderContextualResultRail("settings")}
      </section>
    ),
    [layout.composerLanguage, t.settings, settingsProps, renderContextualResultRail],
  );

  const renderWorkbenchSurface = useCallback(
    (view: ActiveWorkbenchView) => {
      switch (view) {
        case "resources": return renderDockedView("resources", renderResourcesView());
        case "settings": return renderDockedView("settings", renderSettingsView());
        default: return renderCoachRootView();
      }
    },
    [renderDockedView, renderResourcesView, renderSettingsView, renderCoachRootView],
  );

  const composerSecondaryActions = useMemo(
    () => [
      {
        id: "model-switch",
        compact: composerModelActionDensity === "compact",
        label: composerModelButtonDisplayLabel,
        tone: "ghost" as const,
        render: (actionDisabled: boolean) => (
          <ComposerModelSwitchButton
            key="model-switch"
            compact={composerModelActionDensity === "compact"}
            disabled={actionDisabled}
            label={composerModelButtonDisplayLabel}
            baseTitle={composerModelButtonTitle}
            language={layout.composerLanguage}
            expanded={openMenu === "model"}
            controlsId={composerPanelId}
            onClick={toggleComposerModelMenu}
          />
        ),
      },
    ],
    [
      composerModelActionDensity,
      composerModelButtonDisplayLabel,
      composerModelButtonTitle,
      composerPanelId,
      layout.composerLanguage,
      openMenu,
      toggleComposerModelMenu,
    ],
  );

  const handleRenameCoachSession = useCallback(
    (sessionId: string, title: string) => {
      const trimmedId = sessionId.trim();
      const trimmedTitle = title.trim();
      if (!trimmedId || !trimmedTitle) {
        return;
      }
      if (isBrowserPreview) {
        void requireBrowserPreviewAdapter()
          .then((browserPreview) =>
            browserPreview.renameBrowserPreviewSession(trimmedId, trimmedTitle),
          )
          .then((result) => {
            if (result.ok) {
              applySessionListRef.current?.({ ok: true, sessions: result.sessions });
            }
          })
          .catch(() => {
            setOperationMessage({
              tone: "error",
              message: recoverableFailureMessage("operation", layout.composerLanguage),
            }, "coach");
          });
        return;
      }
      const renameCommandId =
        (trainerCommands as Record<string, string>).renameSession ?? "trainer.session.rename";
      postMessage({
        type: "command/execute",
        payload: {
          commandId: renameCommandId,
          payload: { sessionId: trimmedId, title: trimmedTitle, summary: trimmedTitle },
        },
      });
    },
    [applySessionListRef, isBrowserPreview, layout.composerLanguage, setOperationMessage],
  );

  const handleDeleteCoachSession = useCallback(
    (sessionId: string) => {
      const trimmedId = sessionId.trim();
      if (!trimmedId) {
        return;
      }
      if (isBrowserPreview) {
        void requireBrowserPreviewAdapter()
          .then((browserPreview) => browserPreview.deleteBrowserPreviewSession(trimmedId))
          .then((result) => {
            if (result.ok) {
              applySessionListRef.current?.({ ok: true, sessions: result.sessions });
            }
          })
          .catch(() => {
            setOperationMessage({
              tone: "error",
              message: recoverableFailureMessage("operation", layout.composerLanguage),
            }, "coach");
          });
        return;
      }
      const deleteCommandId =
        (trainerCommands as Record<string, string>).deleteSession ?? "trainer.session.delete";
      postMessage({
        type: "command/execute",
        payload: {
          commandId: deleteCommandId,
          payload: { sessionId: trimmedId },
        },
      });
    },
    [applySessionListRef, isBrowserPreview, layout.composerLanguage, setOperationMessage],
  );

  const handleExportCoachSession = useCallback(
    (session: CoachSessionSummary, format: "markdown" | "pdf") => {
      const trimmedId = session.session_id.trim();
      if (!trimmedId) {
        return;
      }
      const built =
        session.is_active && data.conversation.length > 0
          ? coachConversationMarkdown(data.conversation, session.summary, layout.composerLanguage)
          : undefined;
      const rawTitle =
        built?.title ??
        session.summary?.trim() ??
        session.latest_user_message?.trim() ??
        "trainer-session";
      const fileName = sanitizeExportFilename(rawTitle, format === "pdf" ? "pdf" : "md");
      if (isBrowserPreview) {
        void runBrowserPreviewChatExport({
          format,
          title: built?.title ?? rawTitle,
          markdown: built?.markdown ?? "",
          fileName,
          language: layout.composerLanguage,
          fixtureMode: isBrowserPreviewFixtureMode(),
          resolveMarkdown: !built?.markdown
            ? async () => {
                const adapter = await requireBrowserPreviewAdapter();
                const messages = await adapter.fetchBrowserPreviewSessionConversation(trimmedId);
                if (messages.length === 0) {
                  return undefined;
                }
                return coachConversationMarkdown(
                  messages,
                  session.summary ?? rawTitle,
                  layout.composerLanguage,
                );
              }
            : undefined,
          renderPdfBlob: async (payload) =>
            (await requireBrowserPreviewAdapter()).renderBrowserPreviewExportPdf(payload),
        }).then(setOperationMessage);
        return;
      }
      postMessage({
        type: "command/execute",
        payload: {
          commandId: trainerCommands.exportChat,
          payload: {
            format,
            scope: "session",
            sessionId: trimmedId,
            title: rawTitle,
            filename: fileName,
            language: layout.composerLanguage,
            ...(built?.markdown ? { markdown: built.markdown } : {}),
          },
        },
      });
    },
    [data.conversation, isBrowserPreview, layout.composerLanguage, setOperationMessage],
  );

  useGlobalShortcuts({
    onFocusComposer: () => {
      closeLearningDrawer();
      setOpenMenu(undefined);
      if (!showComposerShell) { setActiveView("coach"); requestCoachComposerFocus(); }
      else focusComposerInput();
    },
    onToggleLearningDrawer: () => {
      setOpenMenu(undefined);
      if (layout.learningDrawerOpen) closeLearningDrawer();
      else openLearningDrawer(layout.learningSection ?? "goal");
    },
    onToggleHistoryDrawer: () => { closeLearningDrawer(); toggleComposerHistoryMenu(); },
    onToggleContextMenu: () => setOpenMenu(openMenu === "context" ? undefined : "context"),
    canToggleContextMenu: showComposerShell && !isBrowserSidePanelSurface(),
  });

  const historyDrawerProps = {
    zh: layout.composerLanguage === "zh-CN",
    language: layout.composerLanguage,
    sessions: coachSessions,
    status: coachSessionsStatus,
    statusMessage: coachSessionsMessage,
    onActivate: activateCoachSession,
    onRefresh: requestCoachSessions,
    onNewChat: () => {
      clearGoal();
      // A new conversation belongs to the Chat destination even when
      // the drawer was opened from Resources; the host snapshot may
      // still carry the previous active view.
      setActiveView("coach");
      startNewCoachChat();
    },
    onClose: () => setOpenMenu(undefined),
    onRenameSession: handleRenameCoachSession,
    onDeleteSession: handleDeleteCoachSession,
    onExportSession: handleExportCoachSession,
  };

  // The learning drawer's content is assembled outside App: the shell file
  // wires the workbench, the drawer owns its own cards.
  const learningDrawerSections = useLearningDrawerSections({
    language: layout.composerLanguage,
    summary: learningSummary,
    goalActionTitle: learningPrimaryAction.title,
    planDetail: renderPlanView(),
    operationMessage,
    operationMessageSurface,
    goal: {
      active: Boolean(goalMode || goalText.trim()),
      paused: goalPaused,
      onPause: () => {
        pauseGoal();
        requestGoalControl("pause");
      },
      onResume: () => {
        resumeGoal();
        requestGoalControl("resume");
      },
      onClear: () => {
        clearGoal();
        requestGoalControl("complete");
      },
    },
    reviewItems: planReviewItems,
    dueReviews: data.memory.dueReviews,
    onReviewQueueStart: handleReviewQueueAction,
    onOpenReviewQueue: () => {
      openWorkbenchReviewQueue();
      closeLearningDrawer();
    },
  });

  const workbenchShell = (
      <AppShell
        language={layout.composerLanguage}
        direction={uiDirection}
        activeView={activeView}
        context={data.workspaceName}
        contextControl={
          sidePanelProjects ? (
            <SidePanelProjectChip
              language={layout.composerLanguage}
              status={sidePanelProjects}
              onRequestProjects={requestSidePanelProjects}
              onPinProject={pinSidePanelProject}
              onOpenInVsCode={() => postMessage({ type: "ui/openInVsCode", payload: { target: "coach" } })}
            />
          ) : undefined
        }
        historyOpen={openMenu === "history"}
        onHistory={() => {
          // One utility surface at a time: the history drawer and the learning
          // drawer are both overlays, and two open overlays cover each other.
          closeLearningDrawer();
          toggleComposerHistoryMenu();
        }}
        learningOpen={layout.learningDrawerOpen === true}
        onLearning={() => {
          setOpenMenu(undefined);
          if (layout.learningDrawerOpen) {
            closeLearningDrawer();
          } else {
            openLearningDrawer(layout.learningSection ?? "goal");
          }
        }}
        onNavigate={(nextView) => {
          setOpenMenu(undefined);
          closeLearningDrawer();
          setActiveView(nextView);
        }}
        surfaceControl={
          editorPanelSurface ? (
            <WorkbenchSurfaceButton
              mode="collapse"
              label={appUiCopy(layout.composerLanguage, "收起回侧边栏")}
              onClick={requestCollapseToSidebar}
            />
          ) : undefined
        }
      >
      <input
        ref={uploadFilesInputRef}
        aria-hidden="true"
        className="sr-only"
        hidden
        multiple
        tabIndex={-1}
        type="file"
        onChange={(event) => {
          const nextFiles = Array.from(event.currentTarget.files ?? []);
          void handleBrowserUploads(nextFiles);
          event.currentTarget.value = "";
        }}
      />
      <DirectoryInput
        ref={uploadFolderInputRef}
        aria-hidden="true"
        className="sr-only"
        hidden
        multiple
        tabIndex={-1}
        type="file"
        webkitdirectory=""
        onChange={(event) => {
          const nextFiles = Array.from(event.currentTarget.files ?? []);
          void handleBrowserUploads(nextFiles);
          event.currentTarget.value = "";
        }}
      />
      <UtilityOverlay
        open={openMenu === "history"}
        label={appUiCopy(layout.composerLanguage, "历史会话")}
        closeLabel={appUiCopy(layout.composerLanguage, "关闭")}
        onClose={() => setOpenMenu(undefined)}
      >
        <ErrorBoundary surfaceName="history-drawer">
          <CoachHistoryDrawer {...historyDrawerProps} />
        </ErrorBoundary>
      </UtilityOverlay>

      <GlobalOperationBanner
        language={layout.composerLanguage}
        activeView={activeView}
        isStreaming={streaming.isStreaming}
        hasDraft={Boolean(draft.trim())}
        streamError={streaming.streamError}
        providerConfigured={Boolean(data.providerConfig.configured)}
        canRetry={Boolean(rt.streamResumeDraftRef.current.trim() || rt.streamResumeAttachmentsRef.current.length > 0 || data.conversation.some((m) => m.role === "user" && m.body.trim()))}
        operationMessage={operationMessage}
        operationMessageVisible={operationMessageVisible}
        operationMessageSurface={operationMessageSurface}
        onDismiss={dismissOperationMessage}
        onRetryStream={() => {
          const text = rt.streamResumeDraftRef.current.trim() || [...data.conversation].reverse().find((m) => m.role === "user" && m.body.trim())?.body.trim() || "";
          const attachments = rt.streamResumeAttachmentsRef.current.length > 0 ? rt.streamResumeAttachmentsRef.current : undefined;
          if (!text && !attachments) return;
          dismissOperationMessage();
          setActiveView("coach");
          void handleSubmit(undefined, { text, ...(attachments ? { attachments } : {}) });
        }}
        onSwitchModel={() => { dismissOperationMessage(); closeLearningDrawer(); setActiveView("coach"); setOpenMenu("model"); }}
        onOpenConnectionSettings={() => { dismissOperationMessage(); closeLearningDrawer(); rt.openProviderSetup(); }}
      />

      {/* One positioned body under the header: the conversation and the
          composer share it, so the learning modal can cover both. */}
      <div className="trainer-body">
      <main
        className={`view-content${activeView === "coach" ? "" : " view-content--docked"}`}
        ref={viewContentRef}
      >
      {hasReceivedHostState || isBrowserPreview || injectedBootstrapAvailable ? (
        <WorkbenchSurfaces key={surfaceInstanceKey} activeView={activeView} render={renderWorkbenchSurface} />
      ) : (
        <SystemState kind="loading" title={appUiCopy(layout.composerLanguage, "正在加载{v}…").replace("{v}", "Trainer")} />
      )}
        {composerActionPreview?.scope === attachmentScope && !streaming.isStreaming ? (
          <div className="unified-composer-preview" data-unified-action-preview={composerActionPreview.kind} role="group" aria-label={unifiedCopy.actionPreview}>
            <strong>{unifiedCopy.actionPreview}</strong>
            {composerActionPreview.detail ? <span className="template-metadata">{composerActionPreview.detail}</span> : null}
            <p>{composerActionPreview.text}</p>
            <div className="unified-composer-preview__actions">
              <button className="button button--accent" type="button" onClick={() => confirmComposerActionPreview(handleSubmit)}>{unifiedCopy.confirm}</button>
              <button className="button button--ghost" type="button" onClick={() => setComposerActionPreview(undefined)}>{unifiedCopy.cancel}</button>
            </div>
          </div>
        ) : null}
        <UtilityOverlay
          open={layout.learningDrawerOpen === true}
          label={viewLabels[layout.composerLanguage].plan}
          closeLabel={appUiCopy(layout.composerLanguage, "关闭")}
          overlay="learning"
          panelClassName="learning-drawer-panel"
          onClose={closeLearningDrawer}
        >
          <ErrorBoundary surfaceName="learning-drawer">
            <LearningDrawer
              language={layout.composerLanguage}
              section={layout.learningSection ?? "goal"}
              onSectionChange={setLearningSection}
              onAdjustInChat={() => {
                closeLearningDrawer();
                setActiveView("coach");
                requestCoachComposerFocus();
              }}
              goal={learningDrawerSections.goal}
              practice={learningDrawerSections.practice}
              progress={learningDrawerSections.progress}
            />
          </ErrorBoundary>
        </UtilityOverlay>
      </main>

      {/* The composer stays mounted under the learning modal: the sheet covers
          it while the drawer is open, so the draft and the focus survive. */}
      {showComposerShell ? (
      <footer
        className="composer-shell composer-shell--quiet"
      >
          <div ref={composerShellRef}>
            {showComposerPresenceBar ? (
              <div className="composer-presencebar">
                {showComposerProviderNote ? (
                  <div className="composer-presencebar__context">
                    <div className="composer-presencebar__copy">
                      <span>{providerSendState.warning}</span>
                    </div>
                  </div>
                ) : null}
                {showComposerBlockingNotice ? (
                  <button
                    className="composer-presencebar__blocked"
                    type="button"
                    aria-label={`${workspaceSessionBlocked ? (workspaceSessionBlockTitle ?? t.openSettings) : t.openSettings}: ${blockedComposerPresenceCopy}`}
                    onClick={() => {
                      if (workspaceSessionBlocked) {
                        openWorkspaceAdmission();
                      } else {
                        useSettingsStore.getState().requestSettingsCategory("connection");
                        setActiveView("settings");
                      }
                    }}
                  >
                    <span className="composer-presencebar__blocked-icon" aria-hidden="true">
                      <WarningIcon size={14} />
                    </span>
                    <span className="composer-presencebar__blocked-copy">
                      <strong>{workspaceSessionBlocked ? (workspaceSessionBlockTitle ?? providerSetupState.actionLabel) : providerSetupState.actionLabel}</strong>
                      <span>{blockedComposerPresenceCopy}</span>
                    </span>
                    <ChevronRightIcon
                      size={12}
                      className="composer-presencebar__blocked-chevron"
                      aria-hidden="true"
                    />
                  </button>
                ) : null}
              </div>
            ) : null}

            <CoachComposer
              attachmentScope={composerUsesTrainingFlow ? `${attachmentScope}\u0000${activityDraftKey}\u0000${trainingComposerPhase}` : attachmentScope}
              density={composerModelActionDensity}
              value={composerUsesTrainingFlow ? activityDraft : draft}
              onChange={(value) => {
                setComposerActionPreview(undefined);
                if (composerUsesTrainingFlow) {
                  setDismissedComposerDeck(undefined);
                  setActivityDraft(value);
                } else {
                  handleComposerDraftChange(value);
                }
              }}
              onSubmit={() => { void handleSubmit(); }}
              onQueueSubmit={composerUsesTrainingFlow ? undefined : queueCurrentComposerDraft}
              queueBanner={
                queuedFollowUps.length > 0 ? (() => {
                  const queueCopy = QUEUED_BANNER_COPY[layout.composerLanguage] ?? QUEUED_BANNER_COPY["en-US"];
                  return (
                  <div className="composer__queue-banner" role="region" aria-label={queueCopy.regionLabel}>
                    <div className="composer__queue-banner__header" role="status">
                      <span>{queueCopy.summary(queuedFollowUps.length)}</span>
                    </div>
                    {queuedFollowUps.map((item, idx) => (
                      <div key={item.id} className="composer__queue-banner__row">
                        <span className="composer__queue-banner__text" title={item.text}>
                          {item.text || queueCopy.imagePlaceholder}
                        </span>
                        <span className="composer__queue-banner__actions">
                          {idx === 0 ? (
                            <button
                              type="button"
                              className="button button--ghost button--compact"
                              onClick={() => handleCancelStream({ restoreDraft: false })}
                            >
                              {queueCopy.sendNow}
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="button button--ghost button--compact"
                            onClick={() => {
                              setQueuedFollowUps((current) => current.filter((entry) => entry.id !== item.id));
                              if (!composerUsesTrainingFlow) {
                                if (item.text) {
                                  setComposerDraft(draft.trim() ? `${draft.trim()}\n${item.text}` : item.text, composerDraftScope);
                                }
                                if (item.attachments?.length) {
                                  setComposerAttachments([...composerAttachments, ...item.attachments]);
                                }
                                requestCoachComposerFocus();
                              }
                            }}
                          >
                            {queueCopy.edit}
                          </button>
                          <button
                            type="button"
                            className="button button--ghost button--compact"
                            aria-label={queueCopy.remove}
                            onClick={() =>
                              setQueuedFollowUps((current) => current.filter((entry) => entry.id !== item.id))
                            }
                          >
                            ×
                          </button>
                        </span>
                      </div>
                    ))}
                  </div>
                  );
                })() : undefined
              }
              onCancel={handleCancelStream}
              mentionItems={composerMentionItems}
              onMentionSelect={handleComposerMentionSelect}
              onNavigateHistory={composerUsesTrainingFlow ? undefined : navigateComposerHistory}
              placeholder={
                (composerUsesTrainingFlow || inlinePracticeAwaitingComposerSubmission) && !workspaceSessionBlocked
                  ? resolvedTrainingComposerPlaceholder
                  : activeView !== "coach" && !normalizedDraft
                    ? resolvedCompactUtilityComposerPlaceholder
                    : goalDraftPending
                      ? goalModeCopy.placeholder
                      : blockedComposerFallback
              }
              // A missing provider or an un-admitted workspace must not freeze the
              // composer: personal coaching stays open and project-only actions
              // prompt on submission, so an unsupported image input is the only
              // thing that can block the send button.
              disabled={false}
              submitDisabled={imageAttachmentSendBlocked}
              submitBlockedReason={imageAttachmentBlockedReason}
              busy={
                streaming.isStreaming ||
                isOperationReliabilityInFlight(streaming.reliabilityPhase) ||
                trainingPersistencePending
              }
              steerable={streaming.isStreaming && streaming.agentic === true && !trainingPersistencePending}
              contextChips={
                composerUsesTrainingFlow
                  ? undefined
                  : (() => {
                      const chips: ComposerContextChipItem[] = [];
                      const pinnedIds =
                        activeView === "resources"
                          ? rt.activeComposerResourceIds
                          : rt.activeComposerResourceIds.length > 0
                            ? rt.activeComposerResourceIds
                            : rt.selectedResourceContextIds;
                      for (const resId of pinnedIds) {
                        const res = data.resources.find((item) => item.id === resId);
                        if (res) {
                          chips.push({
                            id: `resource:${res.id}`,
                            kind: "resource",
                            label: res.title,
                            title: res.collectionPath || res.source,
                            onRemove: () => {
                              const next = pinnedIds.filter((id: string) => id !== res.id);
                              rt.setSelectedResourceContextIds(next);
                              rt.setResourceConversationContextIds(next);
                              useCoachStore.getState().writeComposerResourceRefs(
                                composerDockDraftScope("resources", composerSessionKey),
                                next,
                                "replace",
                              );
                            },
                          });
                        }
                      }
                      if (
                        !isBrowserSidePanelSurface() &&
                        layout.includeCurrentFile &&
                        layout.includeSelection &&
                        data.liveContext.activeFile &&
                        data.liveContext.selectionRange
                      ) {
                        const fileLabel =
                          data.liveContext.activeFile.split(/[\\/]/).pop() ||
                          data.liveContext.activeFile;
                        chips.push({
                          id: "selection:active",
                          kind: "file",
                          label: `${fileLabel}:${data.liveContext.selectionRange}`,
                          title: data.liveContext.activeFile,
                          onRemove: () => rt.setIncludeSelection(false),
                        });
                      }
                      return chips.length > 0 ? chips : undefined;
                    })()
              }
              pageContextCapsule={
                isBrowserSidePanelSurface()
                  ? {
                      selection: pageContext?.selection, pageTitle: pageContext?.title || data.liveContext.activeFile, url: pageContext?.url,
                      includePage: pageContext?.includePage === true,
                      onTogglePage: () =>
                        useWorkspaceStore.setState((state) => ({
                          pageContext: { ...(state.pageContext ?? {}), includePage: !(state.pageContext?.includePage ?? false) },
                        })),
                      onDismissSelection: () => useWorkspaceStore.getState().clearPageSelection(),
                      onCapturePdf: () => postMessage({ type: "command/execute", payload: { commandId: "trainer.browserCapture.captureActiveTab", payload: { url: pageContext?.url, title: pageContext?.title } } }),
                      onCaptureScreenshot: () => postMessage({ type: "ui/captureScreenshot" }),
                      screenshotDisabledReason: !providerImageInputState.supported ? (providerImageInputState.detail ?? composerLocaleCopy[layout.composerLanguage].imageUnavailable) : undefined,
                    }
                  : undefined
              }
              closedBook={
                !composerUsesTrainingFlow &&
                (closedBookOverride ?? (data.teachingDecision?.closedBookAssessment ?? false) === true)
              }
              onRevealAnswer={revealClosedBookAnswer}
              branchDraft={branchDraft}
              onCancelBranch={cancelBranch}
              busyLabel={
                trainingPersistencePending
                  ? appUiCopy(layout.composerLanguage, "保存中")
                  : t.streaming
              }
              submitLabel=""
              accessibilityLabel={localizedTrainingComposerAccessibilityLabel}
              submitAriaLabel={
                (composerUsesTrainingFlow || inlinePracticeAwaitingComposerSubmission) && trainingComposerReflectMode
                  ? templateCopy[layout.composerLanguage].recordReflection
                  : localizedTrainingComposerSubmitAriaLabel
              }
              emptySubmitAriaLabel={
                !trainingComposerTalkMode && (composerUsesTrainingFlow || inlinePracticeAwaitingComposerSubmission) && trainingComposerReflectMode
                  ? trainingHandoffComposerTextCopy.reflectEmptySubmitAriaLabel
                  : undefined
              }
              allowEmptySubmit={allowEmptyTrainingReturnSubmission}
              language={layout.composerLanguage}
              minRows={1}
              summary={activeView === "coach" || allowEmptyTrainingReturnSubmission ? localizedTrainingComposerSummary : undefined}
              hintText={activeView === "coach" && providerCanCoachNow && !providerBlockReason ? composerSurfaceHint() : undefined}
              shortcutHint={activeView === "coach" ? composerShortcutHint({
                language: layout.composerLanguage,
                // The same predicates the decks themselves render on: a hint
                // that re-derives them claims a deck that is not there and
                // stays silent about one that is.
                hasCommandDeck: commandDeckVisible,
                hasSkillDeck: skillDeckVisible,
                hasContextMenu: openMenu === "context",
              }) : undefined}
              accessoryPopup={composerAccessoryPopup}
              accessory={
                <>
                  {openMenu ? (
                    // Click-anywhere-outside to close: a transparent layer
                    // under the panel that swallows the first outside click.
                    <div
                      className="composer-menu-backdrop"
                      onClick={() => setOpenMenu(undefined)}
                      aria-hidden="true"
                    />
                  ) : null}
                  {renderComposerAccessory()}
                  {renderSkillDeck()}
                  {renderCommandDeck()}
                </>
              }
              attachments={composerUsesTrainingFlow ? activityAttachments : composerAttachments}
              onAttachmentsChange={composerUsesTrainingFlow ? setActivityAttachments : setComposerAttachments}
              attachmentsAvailable={providerImageInputState.supported && !(composerUsesTrainingFlow && trainingComposerReflectMode)}
              attachmentsUnavailableReason={
                providerImageInputState.detail ?? providerImageInputState.reason
              }
              onCaptureScreenshot={() => postMessage({ type: "ui/captureScreenshot" })}
              secondaryActions={composerSecondaryActions}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) {
                  return;
                }

                // The deck that renders and the deck the keys drive are the
                // same predicate, and what a key does with the highlighted row
                // is decided by the tested deck contracts rather than
                // re-derived here. "submit" and "ignore" fall through to the
                // composer's own handlers.
                if (skillDeckVisible && matchingLocalSkills.length > 0) {
                  const action = resolveSkillDeckKey({
                    key: event.key,
                    shiftKey: event.shiftKey,
                    metaKey: event.metaKey,
                    ctrlKey: event.ctrlKey,
                    altKey: event.altKey,
                    skills: matchingLocalSkills,
                    activeIndex: selectedCommandIndex,
                    draft: (composerUsesTrainingFlow ? activityDraft : draft).trim(),
                  });
                  if (action.kind === "highlight") {
                    event.preventDefault();
                    setSelectedCommandIndex(action.index);
                    return;
                  }
                  if (action.kind === "select") {
                    event.preventDefault();
                    selectSkillSuggestion(action.skill);
                    return;
                  }
                  if (action.kind === "dismiss") {
                    event.preventDefault();
                    setDismissedComposerDeck("skill");
                    setSelectedCommandIndex(0);
                    return;
                  }
                }

                if (commandDeckVisible) {
                  const action = resolveCommandDeckKey({
                    key: event.key,
                    shiftKey: event.shiftKey,
                    metaKey: event.metaKey,
                    ctrlKey: event.ctrlKey,
                    altKey: event.altKey,
                    suggestions: unifiedCommandSuggestions,
                    commands: commandDeckCommands,
                    activeIndex: selectedCommandIndex,
                    draft: (composerUsesTrainingFlow ? activityDraft : draft).trim(),
                  });
                  if (action.kind === "highlight") {
                    event.preventDefault();
                    setSelectedCommandIndex(action.index);
                    return;
                  }
                  if (action.kind === "complete") {
                    event.preventDefault();
                    if (action.row.kind === "suggestion") {
                      selectUnifiedCommand(action.row.command);
                    } else {
                      setComposerDraft(`${action.row.command.command} `);
                      setDismissedComposerDeck("command");
                    }
                    return;
                  }
                  if (action.kind === "run") {
                    event.preventDefault();
                    runComposerCommand(action.command);
                    return;
                  }
                  if (action.kind === "dismiss") {
                    event.preventDefault();
                    setDismissedComposerDeck("command");
                    setSelectedCommandIndex(0);
                    return;
                  }
                }

                if (event.key === "Escape" && openMenu) {
                  event.preventDefault();
                  setOpenMenu(undefined);
                  return;
                }

                if (event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
                  event.preventDefault();
                  handleSubmit();
                  return;
                }

                if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                  event.preventDefault();
                  handleSubmit();
                }
              }}
              leadingActions={[
                // The current-file context toggle lives in Settings (advanced
                // context); the composer keeps only the resources entry here.
                ...(activeView === "resources"
                  ? []
                  : [
                      {
                        id: "resources",
                        label: t.resourcesMenu,
                        icon: <ResourcesIcon size={16} />,
                        active: openMenu === "resources",
                        // The panel takes focus and gives it back here when it
                        // closes, so this row must not pull focus anywhere.
                        opensSurface: true,
                        onClick: () => {
                          setOpenMenu(openMenu === "resources" ? undefined : "resources");
                        },
                      },
                    ]),
                {
                  id: "composer-goal-mode",
                  label: goalPaused ? goalModeCopy.resume : goalModeCopy.enter,
                  icon: <TargetIcon size={16} />,
                  active: !goalMode ? goalDraftPending : undefined,
                  focusComposer: true,
                  onClick: () => {
                    setActiveView("coach");
                    if (goalPaused) {
                      resumeGoal();
                      requestGoalControl("resume");
                    } else if (!goalMode) {
                      setPendingGoalScope(goalDraftPending ? undefined : composerSessionKey);
                    }
                    requestCoachComposerFocus();
                  },
                },
                ...(() => {
                  const closedBookCopy =
                    COMPOSER_CLOSED_BOOK_COPY[layout.composerLanguage] ??
                    COMPOSER_CLOSED_BOOK_COPY["en-US"];
                  const serverClosedBook = data.teachingDecision?.closedBookAssessment === true;
                  const active = closedBookOverride ?? serverClosedBook;
                  return [
                    {
                      id: "composer-closed-book",
                      label: active ? closedBookCopy.exit : closedBookCopy.toggle,
                      icon: <SkillCubeIcon size={16} />,
                      active,
                      focusComposer: true,
                      onClick: () => {
                        setActiveView("coach");
                        if (active) {
                          setClosedBookOverride(serverClosedBook ? false : undefined);
                        } else {
                          setClosedBookOverride(true);
                        }
                        requestCoachComposerFocus();
                      },
                    },
                  ];
                })(),
                {
                  id: "create-skill",
                  label: appUiCopy(layout.composerLanguage, "创建技能"),
                  icon: <SkillCubeIcon size={16} />,
                  group: composerAddCopy[layout.composerLanguage].skills,
                  onClick: () => {
                    setOpenMenu(undefined);
                    openSkillSettings();
                  },
                },
                ...composerMenuSkills.map((skill) => ({
                  id: `composer-skill-${skill.id}`,
                  label: resolveTrainerSkillText(skill.title, layout.composerLanguage) || skill.trigger,
                  description: resolveTrainerSkillText(skill.detail, layout.composerLanguage),
                  group: composerAddCopy[layout.composerLanguage].skills,
                  icon: <SkillCubeIcon size={16} />,
                  focusComposer: true,
                  onClick: () => selectSkillSuggestion(skill, true),
                })),
                ...(showComposerTrainingVerify && !trainingVerifyFileVisible
                  ? [
                      {
                        id: "composer-verify-file",
                        label: trainingFilePracticeTextCopy.verifyCurrentFile,
                        icon: <CheckMarkIcon size={16} />,
                        onClick: handleVerifyTrainingFromIde,
                      },
                    ]
                  : []),
              ]}
              onAddMenuOpen={() => setOpenMenu(undefined)}
            />
          </div>
        </footer>
      ) : null}
      </div>
      </AppShell>
  );

  // A file the coach names opens read-only across VS Code Sidebar, full-width
  // Editor Panel, Browser Side Panel (via vscode:// deep-link), and Preview.
  const openFileReference = useCallback((reference: FileReference) => {
    if (isBrowserPreview) {
      // No editor here: the preview records the jump so a reference can be checked.
      const holder = window as typeof window & { __TRAINER_PREVIEW_FILE_OPENS__?: FileReference[] };
      (holder.__TRAINER_PREVIEW_FILE_OPENS__ ??= []).push(reference);
      return;
    }
    postMessage({ type: "workspace/openFile", payload: reference });
  }, [isBrowserPreview]);
  return (
    <I18nProvider language={layout.composerLanguage} direction={uiDirection}>
      <FileReferenceOpenContext.Provider value={rt.canOpenInEditor || editorPanelSurface || isBrowserSidePanelSurface() || isBrowserPreview ? openFileReference : undefined}>
      <ProviderConnectionContext.Provider value={providerConnection}>
        {isBrowserPreview ? (
          <div className="trainer-preview-workbench" data-preview-frame="sidebar">
            <div className="trainer-preview-sidebar">{workbenchShell}</div>
            <div className="trainer-preview-editor" aria-hidden="true">
              <div className="trainer-preview-editor__chrome" />
              <div className="trainer-preview-editor__canvas" />
            </div>
          </div>
        ) : (
          workbenchShell
        )}
        {capturedScreenshot ? (
          <ScreenshotCropModal language={layout.composerLanguage} screenshot={capturedScreenshot} onCancel={cancelScreenshot} onConfirm={confirmScreenshot} />
        ) : null}
      </ProviderConnectionContext.Provider>
      </FileReferenceOpenContext.Provider>
    </I18nProvider>
  );
}
