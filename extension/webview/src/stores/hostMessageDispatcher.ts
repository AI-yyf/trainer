import {
  decideWebviewSync,
  operationMatchesWebviewScope,
  webviewOperationTargetKey,
} from "../../../../shared/src/webviewSync";
import { setRemoteImageLanguageResolver } from "../lib/remoteImages";
import type { HostMessage } from "../lib/types";
import {
  adoptHostSyncScope,
  getInjectedBootstrapState,
  inVsCodeWebview,
  postMessage,
} from "../lib/vscode";
import { buildNeutralBootstrapData, normalizeBootstrapData } from "./bootstrapNormalizer";
import { createInitialCoachSlice, useCoachStore } from "./coachStore";
import {
  handleBootstrapMessage,
  handleOperationLifecycleMessage,
  handleOperationStatusMessage,
  handleStageMaterialsSettled,
  handleStatePatchMessage,
} from "./hostMessageBootstrapHandler";
import { handleStreamHostMessage } from "./hostMessageStreamHandler";
import {
  applyCoachDraftPrefillMessage,
  applyCoachPromptMessage,
  applyOpenResourceMessage,
  applyRestoreViewMessage,
} from "./hostMessageUiActions";
import {
  hydrateSurfaceScrollPositions,
  persistCurrentLayoutSnapshot,
  readPersistedLayoutSafe,
  registerLayoutSnapshotReader,
  resetSurfaceScrollPositions,
  setLiveActiveView,
} from "./layoutPersistence";
import { createInitialLibrarySlice, useLibraryStore } from "./libraryStore";
import { createInitialSettingsSlice, useSettingsStore } from "./settingsStore";
import {
  applyBootstrapSnapshotToStores,
  applyLayoutToStores,
  composePersistedLayout,
} from "./snapshotBridge";
import {
  deriveRecoveredStreamingOperationMessage,
  lastTranscriptAssistant,
  normalizeWorkbenchStreamingState,
  operationBannerState,
} from "./streamingMerge";
import { createInitialTrainingSlice, useTrainingStore } from "./trainingStore";
import type { ApplyHostMessageOptions, WorkbenchBootstrapInput } from "./types";
import { createInitialWorkspaceSlice, useWorkspaceStore } from "./workspaceStore";

let remoteResolverInstalled = false;

export function ensureLayoutSnapshotReader(): void {
  registerLayoutSnapshotReader(composePersistedLayout);
}

/** Explicit startup hydration — never executed at module import time. */
export function hydrateWorkbenchStores(): void {
  ensureLayoutSnapshotReader();
  const initialLayout = readPersistedLayoutSafe();
  hydrateSurfaceScrollPositions(initialLayout.surfaceScrollPositions);
  setLiveActiveView(initialLayout.activeView);
  const injectedBootstrap =
    getInjectedBootstrapState<WorkbenchBootstrapInput>() ?? buildNeutralBootstrapData();
  const initialData = normalizeBootstrapData(injectedBootstrap);
  const initialStreaming = normalizeWorkbenchStreamingState(initialData.streamingState);
  if (initialStreaming.isStreaming) {
    initialStreaming.previousAssistantId =
      lastTranscriptAssistant(initialData.conversation)?.id ?? null;
  }
  const initialBanner = operationBannerState(
    deriveRecoveredStreamingOperationMessage(initialLayout.composerLanguage, initialStreaming),
  );
  applyLayoutToStores(initialLayout);
  applyBootstrapSnapshotToStores(initialData);
  useCoachStore.setState({ streaming: initialStreaming });
  useTrainingStore.setState({
    stageMaterials: initialData.stageMaterials ?? {},
    stageMaterialGenerating: {},
  });
  useWorkspaceStore.setState({
    ...initialBanner,
    syncStatus: inVsCodeWebview() && !initialData.plan?.id ? "recovering" : "current",
    hasReceivedHostState: !inVsCodeWebview(),
  });
  if (!remoteResolverInstalled) {
    setRemoteImageLanguageResolver(() => useSettingsStore.getState().composerLanguage);
    remoteResolverInstalled = true;
  }
}

export function resetAllWorkbenchStores(): void {
  ensureLayoutSnapshotReader();
  resetSurfaceScrollPositions();
  setLiveActiveView("coach");
  useWorkspaceStore.setState(createInitialWorkspaceSlice());
  useCoachStore.setState(createInitialCoachSlice());
  useTrainingStore.setState(createInitialTrainingSlice());
  useLibraryStore.setState(createInitialLibrarySlice());
  useSettingsStore.setState(createInitialSettingsSlice());
}

export function applyHostMessageToStores(
  message: HostMessage,
  options?: ApplyHostMessageOptions,
): void {
  ensureLayoutSnapshotReader();
  performance.mark("trainer:host-state-message");
  const versionedState =
    message.type === "bootstrap" || message.type === "state/patch" ? message.sync : undefined;
  const ws = useWorkspaceStore.getState();

  if (
    message.scope &&
    ws.syncCursor.generation > 0 &&
    (message.scope.generation !== ws.syncCursor.generation ||
      message.scope.workspaceId !== ws.syncCursor.workspaceId ||
      message.scope.sessionId !== ws.syncCursor.sessionId)
  ) {
    return;
  }
  if (
    message.operation &&
    ws.syncCursor.generation > 0 &&
    !operationMatchesWebviewScope(message.operation, ws.syncCursor)
  ) {
    return;
  }
  if (message.operation && message.type === "operation/status") {
    const latest = ws.latestOperationRequests[webviewOperationTargetKey(message.operation)];
    if (latest && latest !== message.operation.requestId) return;
  }
  if (versionedState) {
    postMessage({
      type: "state/ack",
      payload: { ...versionedState, status: "received", appliedRevision: ws.syncCursor.revision },
    });
    const decision = decideWebviewSync(ws.syncCursor, versionedState);
    if (decision !== "apply") {
      if (decision === "recover") useWorkspaceStore.setState({ syncStatus: "recovering" });
      postMessage({
        type: "state/ack",
        payload: {
          ...versionedState,
          status: decision === "duplicate" ? "duplicate" : "rejected",
          appliedRevision: ws.syncCursor.revision,
        },
      });
      return;
    }
  } else if (
    (message.type === "bootstrap" || message.type === "state/patch") &&
    ws.syncCursor.generation > 0 &&
    inVsCodeWebview()
  ) {
    return;
  }

  if (message.type === "ui/coachDraftPrefill") {
    applyCoachDraftPrefillMessage(message);
    return;
  }
  if (handleStreamHostMessage(message)) return;

  if (message.type === "operation/lifecycle") {
    handleOperationLifecycleMessage(message);
  } else if (message.type === "state/syncStatus") {
    if (message.payload.generation >= ws.syncCursor.generation) {
      useWorkspaceStore.setState({ syncStatus: message.payload.status });
    }
  } else if (message.type === "bootstrap") {
    handleBootstrapMessage(message, versionedState);
  } else if (message.type === "state/patch") {
    handleStatePatchMessage(message, versionedState);
  } else if (message.type === "stageMaterials/settled") {
    handleStageMaterialsSettled(message);
  } else if (message.type === "resourceOrganization/pending") {
    useLibraryStore.setState({
      resourceOrganizationPending: message.payload.pending
        ? {
            pending: true as const,
            operationCount:
              typeof message.payload.operationCount === "number"
                ? message.payload.operationCount
                : undefined,
          }
        : undefined,
    });
  } else if (message.type === "operation/status") {
    handleOperationStatusMessage(message, options);
  } else if (message.type === "ui/restoreView") {
    applyRestoreViewMessage(message);
  } else if (message.type === "ui/coachPrompt") {
    applyCoachPromptMessage(message);
  } else if (message.type === "ui/pageContext") {
    const selection = message.payload.selection?.trim() || undefined;
    useWorkspaceStore.setState({
      pageContext: {
        ...(ws.pageContext ?? { includePage: false }),
        selection,
        ...(typeof message.payload.includePage === "boolean"
          ? { includePage: message.payload.includePage }
          : {}),
        title:
          typeof message.payload.title === "string"
            ? message.payload.title.trim() || undefined
            : ws.pageContext?.title,
        url:
          typeof message.payload.url === "string"
            ? message.payload.url.trim() || undefined
            : ws.pageContext?.url,
      },
    });
  } else if (message.type === "ui/sessionForked") {
    const { sessionId, parentSessionId, anchorMessageId } = message.payload;
    const coach = useCoachStore.getState();
    useCoachStore.setState({
      branchDraft: null,
      branchLinks: {
        ...coach.branchLinks,
        [sessionId]: { parentSessionId, ...(anchorMessageId ? { anchorMessageId } : {}) },
      },
    });
  } else if (message.type === "ui/sidePanelProjects") {
    useWorkspaceStore.setState({
      sidePanelProjects: {
        ...message.payload,
        projects: message.payload.projects ?? ws.sidePanelProjects?.projects,
      },
    });
  } else if (message.type === "ui/openReviewQueue") {
    useTrainingStore.getState().openTrainingReviewQueue(() => {
      setLiveActiveView("coach");
      applyLayoutToStores(
        persistCurrentLayoutSnapshot({
          activeView: "coach",
          learningDrawerOpen: true,
          learningSection: "practice",
        }),
      );
    });
  } else if (message.type === "ui/openResource") {
    applyOpenResourceMessage(message);
  }

  if (versionedState) {
    const cursor = useWorkspaceStore.getState().syncCursor;
    adoptHostSyncScope(cursor);
    postMessage({
      type: "state/ack",
      payload: { ...versionedState, status: "applied", appliedRevision: cursor.revision },
    });
  }
}
