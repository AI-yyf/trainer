import {
  appliedWebviewSyncCursor,
  type WebviewSyncEnvelope,
} from "../../../../shared/src/webviewSync";
import type { HostMessage } from "../lib/types";
import {
  clearStageMaterialGenerating,
  computeLayoutFromBootstrap,
  mergeBootstrapPatch,
  normalizeBootstrapData,
  reconcilePendingComposerLanguage,
  workspaceIdentityChanged,
} from "./bootstrapNormalizer";
import { useCoachStore } from "./coachStore";
import { persistLayout } from "./layoutPersistence";
import { useLibraryStore } from "./libraryStore";
import { useSettingsStore } from "./settingsStore";
import {
  applyBootstrapSnapshotToStores,
  applyLayoutToStores,
  composeBootstrapData,
  composePersistedLayout,
} from "./snapshotBridge";
import {
  adoptRecoveredStreamingOperationMessage,
  normalizeWorkbenchStreamingState,
  operationBannerState,
  resolvePatchedStreamingState,
} from "./streamingMerge";
import { useTrainingStore } from "./trainingStore";
import type { StreamingState, WorkbenchBootstrapInput } from "./types";
import { useWorkspaceStore } from "./workspaceStore";

export {
  handleOperationLifecycleMessage,
  handleOperationStatusMessage,
  patchWorkbenchData,
} from "./hostMessageOperationHandler";

export function handleBootstrapMessage(
  message: Extract<HostMessage, { type: "bootstrap" }>,
  versionedState: WebviewSyncEnvelope | undefined,
): void {
  const prevData = composeBootstrapData();
  const prevLayout = composePersistedLayout();
  const prevWs = useWorkspaceStore.getState();
  const prevCoach = useCoachStore.getState();
  const prevTraining = useTrainingStore.getState();
  const prevLibrary = useLibraryStore.getState();
  const prevSettings = useSettingsStore.getState();

  const nextData = normalizeBootstrapData(message.payload as WorkbenchBootstrapInput);
  const runtimeDataChanged = nextData.runtimeDataGeneration !== prevData.runtimeDataGeneration;
  const previousWorkspaceId = prevData.memory.workspace?.workspaceId;
  const incomingWorkspaceId = nextData.memory.workspace?.workspaceId;
  const effectiveWorkspaceId = incomingWorkspaceId ?? previousWorkspaceId;
  const scopedPendingLanguage =
    runtimeDataChanged || workspaceIdentityChanged(effectiveWorkspaceId, previousWorkspaceId)
      ? undefined
      : prevSettings.pendingComposerLanguage;
  const nextLayout = persistLayout(
    computeLayoutFromBootstrap(
      prevLayout,
      nextData,
      runtimeDataChanged ? undefined : previousWorkspaceId,
      scopedPendingLanguage,
    ),
  );
  const nextPendingLanguage = reconcilePendingComposerLanguage(
    scopedPendingLanguage,
    nextData.memory.workspace?.responseLanguage,
  );
  const restoredNextHop =
    prevTraining.trainingRestoreContext?.target === "next_hop"
      ? prevData.workspaceTrainingState?.latestTrainingNextHop
      : undefined;
  const restoredTargetId = restoredNextHop?.targetId ?? restoredNextHop?.candidateId;
  const incomingTrainingState = nextData.workspaceTrainingState;
  const incomingTrainingCleared = Boolean(
    incomingTrainingState &&
      !incomingTrainingState.selectedCardId &&
      (!Array.isArray(incomingTrainingState.trainingCardCandidates) ||
        !incomingTrainingState.trainingCardCandidates.length),
  );
  const practiceSurfaceActive =
    nextLayout.activeView === "training" ||
    (nextLayout.activeView === "coach" &&
      nextLayout.learningDrawerOpen === true &&
      nextLayout.learningSection === "practice");
  const shouldPreserveRestoredNextHop = Boolean(
    !runtimeDataChanged &&
      !incomingTrainingCleared &&
      practiceSurfaceActive &&
      restoredNextHop &&
      !incomingTrainingState?.latestTrainingNextHop &&
      (!incomingTrainingState?.selectedCardId ||
        !restoredTargetId ||
        incomingTrainingState.selectedCardId === restoredTargetId),
  );
  const resolvedData = shouldPreserveRestoredNextHop
    ? normalizeBootstrapData({
        ...nextData,
        workspaceTrainingState: {
          ...(incomingTrainingState ?? {}),
          latestTrainingNextHop: restoredNextHop,
          selectedCardId:
            restoredTargetId ??
            incomingTrainingState?.selectedCardId ??
            prevData.workspaceTrainingState?.selectedCardId,
          selectedCardType:
            restoredNextHop?.cardType ??
            incomingTrainingState?.selectedCardType ??
            prevData.workspaceTrainingState?.selectedCardType,
          selectedCardTitle:
            restoredNextHop?.cardTitle ??
            restoredNextHop?.title ??
            incomingTrainingState?.selectedCardTitle ??
            prevData.workspaceTrainingState?.selectedCardTitle,
          selectedCardStatus:
            incomingTrainingState?.selectedCardStatus ??
            prevData.workspaceTrainingState?.selectedCardStatus,
        },
      })
    : nextData;
  const incomingStreaming = normalizeWorkbenchStreamingState(resolvedData.streamingState);
  const bootstrapWorkspaceChanged =
    runtimeDataChanged ||
    workspaceIdentityChanged(effectiveWorkspaceId, previousWorkspaceId) ||
    Boolean(
      versionedState &&
        prevWs.syncCursor.workspaceId &&
        versionedState.workspaceId !== prevWs.syncCursor.workspaceId,
    );
  const bootstrapSessionChanged = versionedState
    ? Boolean(prevWs.syncCursor.sessionId && versionedState.sessionId !== prevWs.syncCursor.sessionId)
    : Boolean(
        !prevCoach.streaming.isStreaming &&
          prevData.sessionLabel &&
          resolvedData.sessionLabel &&
          prevData.sessionLabel !== resolvedData.sessionLabel,
      );
  const nextStreaming: StreamingState = resolvePatchedStreamingState({
    prevStreaming: prevCoach.streaming,
    incomingStreaming,
    prevConversation: prevData.conversation,
    nextConversation: resolvedData.conversation,
    streamScopeChanged: bootstrapWorkspaceChanged || bootstrapSessionChanged,
  });

  applyBootstrapSnapshotToStores(resolvedData);
  applyLayoutToStores(nextLayout);
  useSettingsStore.setState({ pendingComposerLanguage: nextPendingLanguage });
  useCoachStore.setState({ streaming: nextStreaming });
  useTrainingStore.setState({
    stageMaterials: resolvedData.stageMaterials ?? {},
    stageMaterialGenerating: {},
    trainingRestoreContext:
      runtimeDataChanged || incomingTrainingCleared ? undefined : prevTraining.trainingRestoreContext,
    trainingReviewQueueRequested:
      runtimeDataChanged || resolvedData.memory.dueReviews.length === 0
        ? false
        : prevTraining.trainingReviewQueueRequested,
  });
  useLibraryStore.setState({
    resourceRestoreContext: runtimeDataChanged ? undefined : prevLibrary.resourceRestoreContext,
  });
  useWorkspaceStore.setState({
    ...(runtimeDataChanged
      ? operationBannerState(undefined)
      : operationBannerState(
          adoptRecoveredStreamingOperationMessage(
            nextLayout.composerLanguage,
            nextStreaming,
            prevWs.operationMessage,
            prevCoach.streaming,
          ),
        )),
    latestOperationRequests:
      versionedState && versionedState.generation !== prevWs.syncCursor.generation
        ? {}
        : prevWs.latestOperationRequests,
    operations:
      versionedState && versionedState.generation !== prevWs.syncCursor.generation
        ? {}
        : prevWs.operations,
    syncCursor: versionedState ? appliedWebviewSyncCursor(versionedState) : prevWs.syncCursor,
    syncStatus: "current" as const,
    hasReceivedHostState: true,
  });
}

export function handleStatePatchMessage(
  message: Extract<HostMessage, { type: "state/patch" }>,
  versionedState: WebviewSyncEnvelope | undefined,
): void {
  const prevData = composeBootstrapData();
  const prevLayout = composePersistedLayout();
  const prevWs = useWorkspaceStore.getState();
  const prevCoach = useCoachStore.getState();
  const prevTraining = useTrainingStore.getState();
  const prevLibrary = useLibraryStore.getState();
  const prevSettings = useSettingsStore.getState();

  const nextData = normalizeBootstrapData(
    mergeBootstrapPatch(prevData, message.payload as WorkbenchBootstrapInput),
  );
  const previousWorkspaceId = prevData.memory.workspace?.workspaceId;
  const incomingWorkspaceId = nextData.memory.workspace?.workspaceId;
  const effectiveWorkspaceId = incomingWorkspaceId ?? previousWorkspaceId;
  const previousEpoch = prevData.workspaceProjection?.workspaceEpoch ?? 0;
  const incomingEpoch = nextData.workspaceProjection?.workspaceEpoch ?? previousEpoch;
  const workspaceEpochBumped = Boolean(
    nextData.workspaceProjection && prevData.workspaceProjection && incomingEpoch > previousEpoch,
  );
  const workspaceChanged =
    workspaceIdentityChanged(effectiveWorkspaceId, previousWorkspaceId) || workspaceEpochBumped;
  const scopedPendingLanguage = workspaceChanged ? undefined : prevSettings.pendingComposerLanguage;
  const nextLayout = persistLayout(
    computeLayoutFromBootstrap(prevLayout, nextData, previousWorkspaceId, scopedPendingLanguage),
  );
  const nextPendingLanguage = reconcilePendingComposerLanguage(
    scopedPendingLanguage,
    nextData.memory.workspace?.responseLanguage,
  );
  const incomingStreaming =
    message.payload.streamingState !== undefined
      ? normalizeWorkbenchStreamingState(message.payload.streamingState)
      : undefined;
  const patchWorkspaceChanged =
    workspaceChanged ||
    Boolean(
      versionedState &&
        prevWs.syncCursor.workspaceId &&
        versionedState.workspaceId !== prevWs.syncCursor.workspaceId,
    );
  const patchSessionChanged = versionedState
    ? Boolean(prevWs.syncCursor.sessionId && versionedState.sessionId !== prevWs.syncCursor.sessionId)
    : Boolean(
        !prevCoach.streaming.isStreaming &&
          prevData.sessionLabel &&
          nextData.sessionLabel &&
          prevData.sessionLabel !== nextData.sessionLabel,
      );
  const nextStreaming: StreamingState = resolvePatchedStreamingState({
    prevStreaming: prevCoach.streaming,
    incomingStreaming,
    prevConversation: prevData.conversation,
    nextConversation: nextData.conversation,
    streamScopeChanged: patchWorkspaceChanged || patchSessionChanged,
    resetOnWorkspaceChange: patchWorkspaceChanged,
  });
  const patchedStageMaterials = message.payload.stageMaterials;
  const stageScopeChanged = workspaceChanged || nextData.plan.id !== prevData.plan.id;

  applyBootstrapSnapshotToStores(nextData);
  applyLayoutToStores(nextLayout);
  useSettingsStore.setState({ pendingComposerLanguage: nextPendingLanguage });
  useCoachStore.setState({ streaming: nextStreaming });
  useTrainingStore.setState({
    stageMaterials: stageScopeChanged
      ? patchedStageMaterials ?? {}
      : patchedStageMaterials ?? prevTraining.stageMaterials,
    stageMaterialGenerating: stageScopeChanged ? {} : prevTraining.stageMaterialGenerating,
    trainingRestoreContext:
      workspaceEpochBumped ||
      (prevTraining.trainingRestoreContext &&
        nextData.workspaceTrainingState?.selectedCardId !==
          prevData.workspaceTrainingState?.selectedCardId)
        ? undefined
        : prevTraining.trainingRestoreContext,
    trainingReviewQueueRequested:
      workspaceEpochBumped || nextData.memory.dueReviews.length === 0
        ? false
        : prevTraining.trainingReviewQueueRequested,
  });
  useLibraryStore.setState({
    resourceRestoreContext: workspaceEpochBumped ? undefined : prevLibrary.resourceRestoreContext,
  });
  useWorkspaceStore.setState({
    ...operationBannerState(
      adoptRecoveredStreamingOperationMessage(
        nextLayout.composerLanguage,
        nextStreaming,
        prevWs.operationMessage,
        prevCoach.streaming,
      ),
    ),
    latestOperationRequests:
      versionedState && versionedState.generation !== prevWs.syncCursor.generation
        ? {}
        : prevWs.latestOperationRequests,
    operations:
      versionedState && versionedState.generation !== prevWs.syncCursor.generation
        ? {}
        : prevWs.operations,
    syncCursor: versionedState ? appliedWebviewSyncCursor(versionedState) : prevWs.syncCursor,
    syncStatus: "current" as const,
    hasReceivedHostState: true,
  });
}

export function handleStageMaterialsSettled(
  message: Extract<HostMessage, { type: "stageMaterials/settled" }>,
): void {
  const ws = useWorkspaceStore.getState();
  const training = useTrainingStore.getState();
  if (
    message.payload.workspaceId !== ws.memory.workspace?.workspaceId ||
    message.payload.planId !== training.plan.id
  ) {
    return;
  }
  useTrainingStore.setState({
    stageMaterialGenerating: clearStageMaterialGenerating(
      training.stageMaterialGenerating,
      new Set([message.payload.stageId]),
    ),
  });
}
