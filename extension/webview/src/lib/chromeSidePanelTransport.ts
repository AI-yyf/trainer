import type { TrainerResourceOperationKind } from "../../../../shared/src/protocol";
import type { WebviewSyncEnvelope } from "../../../../shared/src/webviewSync";
import { nonEmptyString, resolveCurrentLanguage } from "./chromeSidePanelHelpers";
import { registerWorkbenchHostTransport, type WorkbenchHostTransport } from "./hostTransport";
import { createSidePanelAutoSyncBridge } from "./sidePanelAutoSyncBridge";
import { createActionDispatcher } from "./sidepanel/actionDispatcher";
import { createSidePanelAuthAndClient } from "./sidepanel/authAndClient";
import { createBootstrapController } from "./sidepanel/bootstrapAndEvents";
import { resolveBridgeCopy } from "./sidepanel/bridgeCopy";
import { createChromeEventListeners } from "./sidepanel/chromeListeners";
import {
  AUTH_KEYS,
  getChromeApi,
  sendRuntimeMessage,
  storageGet,
  storageSet,
  WEBVIEW_STATE_STORAGE_KEY,
  webviewStateStorageKey,
} from "./sidepanel/chromeStorage";
import { createCommandDispatcher } from "./sidepanel/commandDispatcher";
import { createEventStreamManager } from "./sidepanel/eventStreamManager";
import { createHumanCentricSync } from "./sidepanel/humanCentricSync";
import { createSidePanelPageContextManager } from "./sidepanel/pageContextManager";
import { createResourceCommandHandlers } from "./sidepanel/resourceCommandHandlers";
import { createStreamRunner } from "./sidepanel/streamRunner";
import type {
  CreateChromeSidePanelTransportOptions,
  SidePanelCoreServices,
  SidePanelMutableState,
} from "./sidepanel/types";
import type { BootstrapData, HostMessage, PersistedWorkbenchState } from "./types";

export { continueInVsCodeTarget } from "./continueInVsCode";
export { buildExtendedTrainingLaneRequest as buildTrainingLaneRequest } from "./sidePanelCommandRoutes";
export { webviewStateStorageKey };

/**
 * Creates a `WorkbenchHostTransport` that mounts the exact VS Code React
 * sidebar (`extension/webview`) inside the Browser Extension MV3 `sidePanel`.
 */
export function createChromeSidePanelTransport(
  options: CreateChromeSidePanelTransportOptions = {},
): WorkbenchHostTransport {
  const platform = options.platform;
  const subscriptions = new Set<{ listener: (message: unknown) => void }>();
  const state: SidePanelMutableState = {
    persistedState: options.initialPersistedState,
    syncGeneration: 1,
    syncRevision: 0,
    sessionSwitchEpoch: 0,
    activeSessionId: "",
    activeWorkspaceId: nonEmptyString(options.initialWorkspaceId) ?? "browser-workspace",
    currentAuth: null,
    pendingQuestionWhileHidden: false,
    activeTabMeta: null,
    latestBootstrap: undefined,
    activeStreamAbort: null,
    activeStreamId: "",
    eventStreamAbort: null,
    eventStreamKey: "",
    eventStreamRefreshPending: false,
    deferredWorkspaceEventRefresh: false,
    stagedSelection: null,
    liveSelection: null,
    autoIncludePageUrl: null,
    sidePanelProjects: undefined,
    pinnedWorkspaceName: "",
    personalHome: undefined,
    followInFlight: false,
    authRecoveryPromise: null,
    rejectedCredentials: new Set<string>(),
    lastRecoveredCredential: "",
    lastReportedVersionMismatchKey: "",
    sidePanelStatus: {
      connection: "offline",
      workspaceId: "",
      workspaceName: "",
      pinnedWorkspaceId: "",
    },
    eventStreamReconnectTimer: undefined,
    eventStreamReconnectAttempt: 0,
    reconnectTimer: undefined,
    reconnectDelay: 1500,
    attachedChromeApi: undefined,
  };

  const emitHostMessage = (message: HostMessage): void => {
    for (const sub of Array.from(subscriptions)) sub.listener(message);
  };
  const nextSyncEnvelope = (
    workspaceId = state.activeWorkspaceId,
    sessionId = state.activeSessionId,
  ): WebviewSyncEnvelope => {
    const baseRevision = state.syncRevision;
    state.syncRevision += 1;
    return {
      generation: state.syncGeneration,
      revision: state.syncRevision,
      baseRevision,
      messageId: `sidepanel-sync-${state.syncGeneration}-${state.syncRevision}`,
      workspaceId: workspaceId || "browser-workspace",
      sessionId: sessionId || "browser-session",
    };
  };
  const activeBridgeCopy = () => resolveBridgeCopy(resolveCurrentLanguage(state.persistedState));
  const emitOperationStatus: SidePanelCoreServices["emitOperationStatus"] = (tone, message, extra) =>
    emitHostMessage({ type: "operation/status", payload: { tone, message, ...extra } });
  const services: SidePanelCoreServices = {
    platform,
    getFromStorage: platform?.storageGet ?? storageGet,
    setInStorage: platform?.storageSet ?? storageSet,
    sendToRuntime: platform?.sendRuntimeMessage ?? sendRuntimeMessage,
    doFetch: platform?.fetchFn ?? ((input, init) => fetch(input, init)),
    subscriptions,
    shouldConnectEventStream:
      options.enableEventStream === true || (options.enableEventStream !== false && !platform?.fetchFn),
    expectedExtensionVersion: () =>
      nonEmptyString(platform?.extensionVersion ?? getChromeApi()?.runtime?.getManifest?.()?.version) ?? "",
    nextSyncEnvelope,
    emitHostMessage,
    activeBridgeCopy,
    emitOperationStatus,
    emitStatePatch: (payload, workspaceId = state.activeWorkspaceId) =>
      emitHostMessage({
        type: "state/patch",
        sync: nextSyncEnvelope(workspaceId, state.activeSessionId || "default"),
        payload,
      }),
    emitUnsupportedCommandStatus: () =>
      emitOperationStatus("error", activeBridgeCopy().unsupportedActionInBrowser),
    emitResourceOperationResult: (operationKind, operationId, ok, message) => {
      if (!message && !operationId) return;
      emitOperationStatus(
        ok ? "success" : "error",
        message,
        operationId
          ? { resourceOperation: { kind: operationKind as TrainerResourceOperationKind, requestId: operationId } }
          : undefined,
      );
    },
    answerLibraryFolders: (operationId, ok, message, folders) => {
      if (!operationId) return;
      emitHostMessage({
        type: "library/folders",
        payload: { operationId, ok, message, ...(folders === undefined ? {} : { folders: folders as never }) },
      });
    },
  };

  const authClient = createSidePanelAuthAndClient(state, services);
  const pageContext = createSidePanelPageContextManager(state, services);
  const autoSyncBridge = createSidePanelAutoSyncBridge({
    sendRuntimeMessage: services.sendToRuntime,
    flushPersistedState: async () => {
      if (state.persistedState !== undefined) {
        await services.setInStorage({ [webviewStateStorageKey(state.activeWorkspaceId)]: state.persistedState });
      }
    },
  });

  const lateRef: {
    bootstrap?: ReturnType<typeof createBootstrapController>;
    eventStream?: ReturnType<typeof createEventStreamManager>;
    dispatchAction?: (rawMessage: unknown) => Promise<void>;
  } = {};
  const fetchBootstrapSnapshot = (
    requestedSessionId?: string,
    optionsOverride?: { createNewSession?: boolean; follow?: boolean; allowAutoPair?: boolean },
  ): Promise<BootstrapData | undefined> =>
    lateRef.bootstrap!.fetchBootstrapSnapshot(requestedSessionId, optionsOverride);

  const humanSync = createHumanCentricSync(state, services, authClient, fetchBootstrapSnapshot);
  const eventStream = createEventStreamManager(state, services, authClient, {
    autoSyncBridge,
    fetchBootstrapSnapshot,
    emitOfflineBootstrap: (needsPairing, pinnedWorkspaceId) =>
      lateRef.bootstrap!.emitOfflineBootstrap(needsPairing, pinnedWorkspaceId),
  });
  const bootstrap = createBootstrapController(state, services, authClient, pageContext, {
    hydrateHumanCentricUserData: humanSync.hydrateHumanCentricUserData,
    stopWorkspaceEventStream: eventStream.stopWorkspaceEventStream,
    ensureWorkspaceEventStream: eventStream.ensureWorkspaceEventStream,
    scheduleReconnect: eventStream.scheduleReconnect,
    clearReconnect: eventStream.clearReconnect,
  });
  lateRef.bootstrap = bootstrap;
  lateRef.eventStream = eventStream;

  const streamRunner = createStreamRunner(state, services, authClient, pageContext, {
    fetchBootstrapSnapshot,
    syncHumanCentricUserData: humanSync.syncHumanCentricUserData,
  });
  const resourceHandlers = createResourceCommandHandlers(state, services, authClient, fetchBootstrapSnapshot);
  const { handleCommandExecute } = createCommandDispatcher(
    state,
    services,
    authClient,
    humanSync,
    streamRunner,
    resourceHandlers,
    { fetchBootstrapSnapshot, dispatchAction: (msg) => lateRef.dispatchAction!(msg) },
  );
  const dispatchAction = createActionDispatcher(state, services, authClient, pageContext, streamRunner, {
    fetchBootstrapSnapshot,
    refreshSidePanelProjects: bootstrap.refreshSidePanelProjects,
    pinSidePanelProject: bootstrap.pinSidePanelProject,
    handleCommandExecute,
  });
  lateRef.dispatchAction = dispatchAction;

  const listeners = createChromeEventListeners(state, services, pageContext, {
    autoSyncBridge,
    fetchBootstrapSnapshot,
  });

  return {
    id: "chrome-sidepanel",
    surface: "browser-sidepanel",
    isNativeHost: true,
    getState: () => state.persistedState,
    setState: (next) => {
      state.persistedState = next;
      void services.setInStorage({ [webviewStateStorageKey(state.activeWorkspaceId)]: next });
    },
    postMessage: (message) => {
      void dispatchAction(message);
    },
    subscribe: (listener) => {
      const subscription = { listener };
      subscriptions.add(subscription);
      listeners.attachChromeListeners();
      if (state.currentAuth) eventStream.ensureWorkspaceEventStream(state.currentAuth);
      let unsubscribed = false;
      return () => {
        if (unsubscribed) return;
        unsubscribed = true;
        subscriptions.delete(subscription);
        if (subscriptions.size === 0) {
          eventStream.clearReconnect();
          eventStream.stopWorkspaceEventStream();
          listeners.detachChromeListeners();
        }
      };
    },
  };
}

/**
 * Hydrates persisted Side Panel workbench state from `chrome.storage.local` and
 * registers the unified Chrome Side Panel `WorkbenchHostTransport` before the
 * React application mounts.
 */
export async function installChromeSidePanelTransport(): Promise<WorkbenchHostTransport> {
  if (typeof window !== "undefined") {
    window.__TRAINER_SURFACE__ = "browser-sidepanel";
  }
  const stored = await storageGet({ [AUTH_KEYS.workspaceId]: "", [WEBVIEW_STATE_STORAGE_KEY]: null });
  const home = await sendRuntimeMessage({ type: "trainer:browser-home" });
  const workspaceId =
    home.workspaceId === "trainer-browser-personal" ? home.workspaceId : stored[AUTH_KEYS.workspaceId];
  const wsKey = webviewStateStorageKey(String(workspaceId ?? "").trim());
  const rawState =
    wsKey !== WEBVIEW_STATE_STORAGE_KEY
      ? (await storageGet({ [wsKey]: null }))[wsKey]
      : stored[WEBVIEW_STATE_STORAGE_KEY];
  const initialPersistedState =
    rawState && typeof rawState === "object" ? (rawState as PersistedWorkbenchState) : undefined;
  const initialWorkspaceId = String(workspaceId ?? "").trim() || undefined;
  const transport = createChromeSidePanelTransport({ initialPersistedState, initialWorkspaceId });
  registerWorkbenchHostTransport(transport);
  return transport;
}
