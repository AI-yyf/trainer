import * as vscode from 'vscode';

import { registerCommands } from './commands';
import { hostCommandCopy, resolveHostCommandLanguage } from './commands/hostCommandCopy';
import { sidecarStatusMessage } from './core/sidecarStatusCopy';
import {
  flushPendingCaptureStagedNotice,
  maybePromptCaptureOnboarding,
  syncInstalledCaptureBundleOnStartup,
} from './commands/browserCaptureCommands';
import { createBrowserCaptureRuntime } from './browserCapture/runtime';
import { evaluatePublishedFileCommand } from './commands/evaluationCommands';
import { invalidateActiveTrainerStreams } from './commands/sessionCommands';
import { getRuntimeWorkspaceContext } from './commands/workspaceContext';
import { COMMAND_IDS, CONTEXT_KEYS, OUTPUT_CHANNEL_NAME, TRAINER_SIDEBAR_VIEW_ID, WORKBENCH_VIEW_TYPE } from './core/constants';
import type { CommandContext } from './core/commandContext';
import { BootstrapSnapshotCache } from './core/bootstrapSnapshotCache';
import { CodingGapTracker } from './core/codingGapTracker';
import { CoachStatusBar } from './core/coachStatusBar';
import { SidecarHttpClient } from './core/httpClient';
import { SidecarProcessManager } from './core/sidecarProcessManager';
import type { TrainerHostState } from './core/types';
import { WorkbenchEditorPanel, WorkbenchSidebarController } from './host/webviewHostController';
import {
  applyDerivedHostState,
  createDefaultBootstrapData,
  patchHostState,
  toLiveContext,
} from './core/workbenchData';
import { providerBaseUrlIsLocalService } from '../../shared/src/providerStatus';
import { WorkspaceTrustGuard } from './core/workspaceTrust';
import { TrainerWorkspaceService } from './core/trainerWorkspaceService';
import { resolveTrainerWorkspaceAdmission, resolveTrainerProjectsList } from './core/trainerWorkspaceAdmission';
import { createBrowserProviderMirror } from './provider/browserProviderMirror';
import { ProviderConfigStore } from './provider/providerConfigStore';
import { disposeTrialProviderServer } from './provider/trialProviderServer';
import { TrainerTestController } from './testing/testController';
import {
  attachPreferredWorkspaceProjectPersistence,
  createDocumentLifecycleDisposables,
  createUnexpectedSidecarExitRecovery,
  resolvePersistedSessionStorageKey,
} from './host/sidecarAutoRecovery';
import {
  buildTrainerRuntimeStatus,
  rehydrateWorkbenchRuntime,
  shouldAutoStartSidecar,
} from './core/runtimeRehydration';
import { createEmptyTrainerStreamingState } from '../../shared/src/protocol';
import { LocalWorkspaceGateway } from './workspace/localWorkspaceGateway';
import { RemoteWorkspaceGateway } from './workspace/remoteWorkspaceGateway';
import type { WorkspaceGateway } from './workspace/workspaceGateway';
import { PDF_STUDY_VIEW_TYPE, PdfStudyEditorProvider } from './features/pdf/pdfjsViewer';
import { createReadinessTransitionWatcher } from './host/sidecarManager';
import { WorkspaceTrustAndRootsCoordinator } from './host/workspaceTrustAndRoots';
import {
  createComposedWorkbenchHost,
  createSerializedAsyncUpdater,
} from './host/workbenchSurfaceRouter';

let sidecarManagerRef: SidecarProcessManager | undefined;
let bootstrapCacheRef: BootstrapSnapshotCache | undefined;

type TrainerExtensionDebugApi = {
  getDebugState: () => {
    sessionId?: string;
    sidecar: TrainerHostState['sidecar'];
    workspace: TrainerHostState['workspace'];
    streamingState: TrainerHostState['streamingState'];
    bootstrap: TrainerHostState['bootstrap'];
    /** Last stale-while-revalidate snapshot persisted for this workspace. */
    cachedBootstrap?: TrainerHostState['bootstrap'];
    hostState: TrainerHostState;
    workbench: ReturnType<WorkbenchSidebarController['getDebugSnapshot']>;
    isActivelyTyping?: boolean;
  };
};

export async function activate(
  extensionContext: vscode.ExtensionContext,
): Promise<TrainerExtensionDebugApi> {
  const outputChannel = vscode.window.createOutputChannel(OUTPUT_CHANNEL_NAME);
  // Silent unless a practice waits to be verified or reviews are due.
  const coachStatusBar = new CoachStatusBar();
  extensionContext.subscriptions.push(coachStatusBar);
  const providerStore = new ProviderConfigStore(extensionContext);
  const sidecarClient = new SidecarHttpClient();
  const sidecarManager = new SidecarProcessManager(extensionContext, outputChannel);
  sidecarClient.setInstanceTokenProvider(() => sidecarManager.getInstanceToken());
  const trustGuard = new WorkspaceTrustGuard();
  attachPreferredWorkspaceProjectPersistence(extensionContext, trustGuard);
  const codingGapTracker = new CodingGapTracker();
  const trainerWorkspace = new TrainerWorkspaceService(extensionContext);
  const bootstrapCache = new BootstrapSnapshotCache(extensionContext);
  bootstrapCacheRef = bootstrapCache;
  trustGuard.rememberActiveEditor();
  const tests = new TrainerTestController();

  sidecarManagerRef = sidecarManager;

  // Keyring reads are bounded and non-fatal, but they still cost up to the
  // timeout. Do not let them gate view registration: the configured flag is
  // patched as soon as the read settles (issue T-0001).
  const initialApiKeyReady = providerStore.getApiKey().then((value) => ({ value }));
  const initialWorkspace = trustGuard.getSnapshot();
  let workspaceGateway: WorkspaceGateway = initialWorkspace.isRemoteWorkspace
    ? new RemoteWorkspaceGateway(initialWorkspace.remoteName)
    : new LocalWorkspaceGateway();
  const initialTrainerWorkspaceAdmission = await resolveTrainerWorkspaceAdmission(
    trainerWorkspace,
    initialWorkspace,
  );
  const initialTrainerProjectsList = await resolveTrainerProjectsList(
    trainerWorkspace,
    initialWorkspace,
  );
  sidecarClient.setTrainerAdmissionMode(initialTrainerWorkspaceAdmission?.status);
  const persistedInitialSessionId = getPersistedWorkspaceSessionId(
    extensionContext,
    initialWorkspace.workspaceFolder,
    initialTrainerWorkspaceAdmission?.contextId ?? 'workspace-default',
  );
  let hostState: TrainerHostState = withTrainerWorkspaceSnapshot(
    {
      provider: providerStore.getConfig(),
      providerApiKeyConfigured: false,
      sidecar: sidecarManager.getStatus(),
      workspace: initialWorkspace,
      sessionId: persistedInitialSessionId,
      streamingState: createEmptyTrainerStreamingState(),
      bootstrap: createDefaultBootstrapData(
        initialWorkspace,
        providerStore.getConfig(),
        sidecarManager.getStatus(),
        resolveHostCommandLanguage(null),
      ),
    },
    initialTrainerWorkspaceAdmission,
    initialTrainerProjectsList,
  );
  const initialRuntimeWorkspace = await applyManagedDataRootScope(
    sidecarManager,
    hostState,
    trainerWorkspace.getRoot(),
  );
  hostState = withManagedDataFolderSnapshot(
    hostState,
    sidecarManager,
    initialRuntimeWorkspace.legacyWorkspaceId,
  );
  // Lazy sidecar startup: keep activation non-blocking and avoid spawning the
  // Python engine until the learner actually opens a Trainer surface, runs a
  // Trainer command, or opens a PDF study document.
  const getHostState = (): TrainerHostState => hostState;
  const syncProviderLastTestScope = (): string => {
    const workspaceId = getRuntimeWorkspaceContext({ getHostState }).workspaceId;
    providerStore.setActiveWorkspaceId(workspaceId);
    return workspaceId;
  };
  syncProviderLastTestScope();
  // Stale-while-revalidate: seed the last known bootstrap before the view
  // provider is registered, so even the very first resolve already carries the
  // restored thread. The sidecar's cold start no longer gates first paint; the
  // authoritative snapshot from rehydration replaces this when it lands.
  const cacheEntry = bootstrapCache.load(
    getRuntimeWorkspaceContext({ getHostState }).workspaceId,
  );
  if (cacheEntry) {
    // A cached thread is only seeded when it belongs to the session this
    // window is about to restore (or when either side is still unknown). A
    // mismatch means the cache is from a discarded session: drop it instead
    // of flashing someone else's thread (issue T-0005).
    const sessionMatches =
      !cacheEntry.sessionId ||
      !hostState.sessionId ||
      cacheEntry.sessionId === hostState.sessionId;
    if (!sessionMatches) {
      await bootstrapCache.clear(getRuntimeWorkspaceContext({ getHostState }).workspaceId);
      outputChannel.appendLine('[activation] dropped cached bootstrap from a different session');
    } else {
      hostState = {
        ...hostState,
        bootstrap: {
          ...cacheEntry.bootstrap,
          connection: hostState.bootstrap.connection,
          streamingState: hostState.bootstrap.streamingState,
          memory: {
            ...cacheEntry.bootstrap.memory,
            workspace: {
              ...(cacheEntry.bootstrap.memory?.workspace ?? {}),
              trainerWorkspace: hostState.bootstrap.memory?.workspace?.trainerWorkspace,
              trainerProjects: hostState.bootstrap.memory?.workspace?.trainerProjects,
              resourceSandbox: hostState.bootstrap.memory?.workspace?.resourceSandbox,
            },
          },
        },
      };
      outputChannel.appendLine('[activation] seeded cached bootstrap (stale-while-revalidate)');
    }
  }
  const updateDerivedHostState = createSerializedAsyncUpdater(async (): Promise<void> => {
    syncProviderLastTestScope();
    const apiKey = await providerStore.getApiKey();
    const workspace = trustGuard.getSnapshot();
    const trainerWorkspaceAdmission = await resolveTrainerWorkspaceAdmission(
      trainerWorkspace,
      workspace,
    );
    const trainerProjectsList = await resolveTrainerProjectsList(trainerWorkspace, workspace);
    sidecarClient.setTrainerAdmissionMode(trainerWorkspaceAdmission?.status);
    const scopeProbeState = withTrainerWorkspaceSnapshot(
      { ...hostState, workspace },
      trainerWorkspaceAdmission,
      trainerProjectsList,
    );
    const runtimeWorkspace = await applyManagedDataRootScope(
      sidecarManager,
      scopeProbeState,
      trainerWorkspace.getRoot(),
    );
    // Re-read hostState synchronously after awaits so concurrent streaming,
    // session, or patch updates are never overwritten by a stale snapshot.
    const latest = hostState;
    const streamingState = latest.streamingState ?? latest.bootstrap.streamingState;
    const providerConfig = providerStore.getConfig();
    const sidecarStatus = sidecarManager.getStatus();
    const derivedState = withTrainerWorkspaceSnapshot(
      {
        ...latest,
        provider: providerConfig,
        providerApiKeyConfigured: Boolean(apiKey?.trim()),
        sidecar: sidecarStatus,
        workspace,
        streamingState,
        bootstrap: applyDerivedHostState(
          latest.bootstrap,
          providerConfig,
          sidecarStatus,
          workspace,
          latest.sessionId,
          Boolean(apiKey?.trim()),
        ),
      },
      trainerWorkspaceAdmission,
      trainerProjectsList,
    );
    hostState = withManagedDataFolderSnapshot(
      derivedState,
      sidecarManager,
      runtimeWorkspace.legacyWorkspaceId,
    );
    hostState.bootstrap = { ...hostState.bootstrap, streamingState };
    if (sidecarStatus.lifecycle === 'ready' && hostState.sessionId) {
      bootstrapCache.schedulePersist(
        getRuntimeWorkspaceContext({ getHostState }).workspaceId,
        hostState.bootstrap,
        hostState.sessionId,
      );
    }
    coachStatusBar.refresh(hostState.bootstrap);
  });

  const restoreProviderModelCache = async (): Promise<void> => {
    // P0 startup semantics: activation only restores configuration, the key
    // reference, and the historical model-catalog cache. Historical failures
    // (invalid_key_or_permission / model_unsupported / model_not_found) stay
    // diagnostic history — they are attached for the diagnostics UI but are
    // never restored as a current blocker, and nothing here probes the
    // network.
    const provider = providerStore.getConfig();
    const apiKey = await providerStore.getApiKey();
    const lastTestResult = providerStore.getLastTestResult(provider, {
      workspaceId: syncProviderLastTestScope(),
    });
    const baseBootstrap = applyDerivedHostState(
      hostState.bootstrap,
      provider,
      sidecarManager.getStatus(),
      trustGuard.getSnapshot(),
      hostState.sessionId,
      Boolean(apiKey?.trim()),
    );

    if (!provider || (!apiKey?.trim() && !providerBaseUrlIsLocalService(provider.baseUrl))) {
      hostState = {
        ...hostState,
        bootstrap: {
          ...baseBootstrap,
          providerConfig: {
            ...baseBootstrap.providerConfig,
            lastTestResult,
          },
        },
      };
      return;
    }

    // The cached catalog is restored regardless of TTL freshness: a known
    // model list is still the user's catalog (picker refresh stays explicit),
    // and a stale list never blocks anything.
    const cache = providerStore.getModelCache(provider);
    const restoredModels = cache?.availableModels ?? [];

    hostState = {
      ...hostState,
      bootstrap: {
        ...baseBootstrap,
        providerConfig: {
          ...baseBootstrap.providerConfig,
          availableModels: restoredModels,
          resolvedModel: cache?.resolvedModel,
          modelListStatus: restoredModels.length > 0 ? 'ready' : 'idle',
          modelListDetail:
            restoredModels.length > 0
              ? cache?.lastError ||
                `Trainer restored ${restoredModels.length} known model${restoredModels.length === 1 ? '' : 's'} for this connection.`
              : baseBootstrap.providerConfig.modelListDetail,
          cacheFetchedAt: cache?.fetchedAt,
          cacheExpiresAt: cache?.expiresAt,
          cacheSource: cache ? 'cache' : undefined,
          // Diagnostic history only — modelListStatus stays non-error.
          modelErrorCategory: cache?.lastErrorCategory,
          modelStatusCode: cache?.lastStatusCode,
          modelRetryable: cache?.retryable,
          lastTestResult,
        },
      },
    };
  };

  const bootstrapContext = {
    extensionContext,
    outputChannel,
    providerStore,
    sidecarClient,
    sidecarManager,
    trustGuard,
    trainerWorkspace,
    workspaceGateway,
    tests,
    getHostState,
  };

  const placeholderWorkbench = {
    show: async () => undefined,
    syncState: async () => undefined,
    postMessage: async () => undefined,
    setRefreshHandler: () => undefined,
  };
  const registry = registerCommands(extensionContext, {
    ...bootstrapContext,
    patchWorkbenchData: async () => undefined,
    getStreamingState: () => hostState.streamingState,
    setStreamingState: async () => undefined,
    getSessionId: () => hostState.sessionId,
    setSessionId: async () => undefined,
    workbench: placeholderWorkbench,
  });

  const trustAndRoots = new WorkspaceTrustAndRootsCoordinator();

  const ensureSidecarOnSurfaceOpen = (surface: string): void => {
    trustAndRoots.markSurfaceOpened();
    if (!vscode.workspace.isTrusted) {
      return;
    }
    const currentStatus = sidecarManager.getStatus();
    if (!shouldAutoStartSidecar(currentStatus)) {
      return;
    }
    outputChannel.appendLine(`[sidecar] lazy startup triggered by ${surface}`);
    void sidecarManager.ensureRunning().catch((error) => {
      outputChannel.appendLine(
        `[sidecar] lazy startup failed (${surface}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    });
  };

  const workbench = new WorkbenchSidebarController(
    extensionContext,
    registry,
    getHostState,
    outputChannel,
    () => ensureSidecarOnSurfaceOpen('sidebar'),
  );
  const editorPanel = new WorkbenchEditorPanel(
    extensionContext,
    registry,
    getHostState,
    outputChannel,
    () => workbench.show(),
    () => ensureSidecarOnSurfaceOpen('editorPanel'),
    () => workbench.syncState(),
  );
  // One host facade for commands: keeps state & streams synchronized across
  // sidebar + editor panel while routing single-consumer prompts to one surface.
  const workbenchHost: CommandContext['workbench'] = createComposedWorkbenchHost(
    workbench,
    editorPanel,
  );
  let liveContextSyncTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleSyncLiveContext = (refreshLiveContext: () => void): void => {
    if (liveContextSyncTimer) clearTimeout(liveContextSyncTimer);
    liveContextSyncTimer = setTimeout(() => {
      liveContextSyncTimer = undefined;
      refreshLiveContext();
      void workbench.syncLiveContext();
      void editorPanel.syncLiveContext();
    }, 250);
  };
  extensionContext.subscriptions.push({
    dispose: () => {
      if (liveContextSyncTimer) {
        clearTimeout(liveContextSyncTimer);
        liveContextSyncTimer = undefined;
      }
    },
  });

  const commandContext: CommandContext = {
    ...bootstrapContext,
    workbench: workbenchHost,
    patchWorkbenchData: async (patch) => {
      hostState = patchHostState(hostState, patch);
      await updateDerivedHostState();
    },
    getStreamingState: () => hostState.streamingState,
    setStreamingState: async (streamingState) => {
      hostState = {
        ...hostState,
        streamingState,
        bootstrap: {
          ...hostState.bootstrap,
          streamingState,
        },
      };
    },
    getSessionId: () => hostState.sessionId,
    setSessionId: async (sessionId) => {
      hostState = { ...hostState, sessionId };
      await persistWorkspaceSessionId(extensionContext, trustGuard.getSnapshot().workspaceFolder, sessionId, getRuntimeWorkspaceContext({ getHostState }).workspaceId);
      await updateDerivedHostState();
    },
    clearBootstrapCache: async () => {
      await bootstrapCache.clear(getRuntimeWorkspaceContext({ getHostState }).workspaceId);
    },
  };
  registry.setContext(commandContext);

  const browserCapture = createBrowserCaptureRuntime({
    sidecarClient,
    refreshLibrary: async () => {
      const result = await registry.execute(COMMAND_IDS.refreshMemory, { silent: true });
      if (!result.ok) throw new Error(result.message || 'Trainer memory refresh failed.');
    },
    refreshLearningState: async () => {
      await registry.execute(COMMAND_IDS.refreshMemory, { silent: true });
    },
    getWorkspaceId: () => getRuntimeWorkspaceContext({ getHostState }).workspaceId,
    getSidecarStatus: () => {
      const status = sidecarManager.getStatus();
      return { lifecycle: status.lifecycle, port: status.port };
    },
    ensureSidecarPort: async () => {
      const status = await sidecarManager.ensureRunning();
      if (status.lifecycle !== 'ready' || !status.port) {
        const language = resolveHostCommandLanguage(commandContext);
        throw new Error(
          sidecarStatusMessage(status, language) ?? hostCommandCopy(language, 'sidecarUnavailable'),
        );
      }
      return status.port;
    },
    workbench: workbenchHost,
    outputChannel,
    // A deep link may name the file a practice touches (see deepLink.ts). The
    // command reports a file it cannot open; the link's log note needs it thrown.
    openFile: async (target) => {
      const opened = await registry.execute(COMMAND_IDS.openWorkspaceFile, target);
      if (opened && opened.ok === false) {
        throw new Error(opened.message ?? 'the command could not open it');
      }
    },
    openResource: async (target) => {
      let opened = await registry.execute(COMMAND_IDS.openResource, target);
      if (opened && opened.ok === false) {
        await registry.execute(COMMAND_IDS.refreshMemory, { silent: true });
        opened = await registry.execute(COMMAND_IDS.openResource, target);
      }
      if (opened && opened.ok === false) {
        throw new Error(opened.message ?? 'the command could not open it');
      }
    },
  });
  commandContext.browserCapture = browserCapture;
  // A forwarded draft is acknowledged to the sidecar only after the workbench
  // confirms the prefill was applied; both surfaces report the same receipt.
  const handleDraftPrefillReceipt = (draftId: string): void => {
    browserCapture.notifyDraftApplied(draftId);
  };
  workbench.setDraftPrefillReceiptHandler(handleDraftPrefillReceipt);
  editorPanel.setDraftPrefillReceiptHandler(handleDraftPrefillReceipt);
  browserCapture.events.start();
  browserCapture.drafts.start();
  browserCapture.library.start();
  extensionContext.subscriptions.push(
    browserCapture,
    vscode.window.registerUriHandler(browserCapture.uriHandler),
  );

  tests.setVerificationRuntime({
    evaluateFile: uri => evaluatePublishedFileCommand(commandContext, uri),
    outputChannel,
  });
  // Reviews become due with time, not only with activity: re-read the state
  // now and then so the status bar does not wait for the next keystroke.
  const coachStatusBarRefreshTimer = setInterval(() => {
    void updateDerivedHostState();
  }, 30 * 60_000);
  extensionContext.subscriptions.push({ dispose: () => clearInterval(coachStatusBarRefreshTimer) });

  workbenchHost.setRefreshHandler(async () => {
    browserCapture.events.wake();
    await syncExtensionState(commandContext);
  });

  extensionContext.subscriptions.push(
    vscode.window.registerWebviewViewProvider(TRAINER_SIDEBAR_VIEW_ID, workbench, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    ...(typeof vscode.window.registerWebviewPanelSerializer === 'function'
      ? [vscode.window.registerWebviewPanelSerializer(WORKBENCH_VIEW_TYPE, {
          deserializeWebviewPanel: (panel, state) => editorPanel.revive(panel, state),
        })]
      : []),
    vscode.window.registerCustomEditorProvider(PDF_STUDY_VIEW_TYPE, new PdfStudyEditorProvider(commandContext), {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: true,
    }),
  );

  // Browser auto-pair ranks sidecars by the window that last had focus. Post
  // this window's focus to its own sidecar; the browser never sees a token.
  let hostFocusTimer: ReturnType<typeof setTimeout> | undefined;
  const postHostFocus = async (): Promise<void> => {
    const status = sidecarManager.getStatus();
    if (status.lifecycle !== 'ready' || !status.port) {
      return;
    }
    const workspaceId = getRuntimeWorkspaceContext({ getHostState }).workspaceId;
    if (!workspaceId) {
      return;
    }
    try {
      await sidecarClient.postJson(
        status.port,
        '/v1/browser-bridge/action',
        { op: 'host_focus', workspace_id: workspaceId },
        { timeoutMs: 2_000 },
      );
    } catch (error) {
      outputChannel.appendLine(
        `[browser-capture] host focus was not recorded: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  };
  const scheduleHostFocus = (): void => {
    if (hostFocusTimer) {
      clearTimeout(hostFocusTimer);
    }
    hostFocusTimer = setTimeout(() => void postHostFocus(), 80);
  };

  extensionContext.subscriptions.push(
    outputChannel,
    providerStore,
    sidecarManager,
    tests,
    workbench,
    editorPanel,
    bootstrapCache,
    (() => {
      const mirror = createBrowserProviderMirror({ getResolvedConfig: () => providerStore.getResolvedConfig(), getFollowEnabled: () => vscode.workspace.getConfiguration('trainer.browser').get('followVsCodeModel', true), log: (line) => outputChannel.appendLine(line) });
      const sub = providerStore.onDidChange(() => { mirror.schedule(); void syncExtensionState(commandContext); });
      return new vscode.Disposable(() => { sub.dispose(); mirror.dispose(); });
    })(),
    (() => {
      const unexpectedExitRecovery = createUnexpectedSidecarExitRecovery({
        isTrusted: () => vscode.workspace.isTrusted,
        isSurfaceVisible: () => Boolean(workbenchHost.isVisible?.()),
        ensureRunning: () => sidecarManager.ensureRunning(),
        onLog: (line) => outputChannel.appendLine(line),
      });
      const readinessWatcher = createReadinessTransitionWatcher({
        onBecameReady: async () => {
          flushPendingCaptureStagedNotice(commandContext);
          await rehydrateWorkbenchRuntime(commandContext, { ensureSidecar: false, syncWorkbench: true });
          scheduleHostFocus();
        },
        onOtherStatus: async () => { await syncExtensionState(commandContext); },
        onError: (error) => {
          outputChannel.appendLine(`[sidecar] readiness rehydration failed: ${error instanceof Error ? error.message : String(error)}`);
          void syncExtensionState(commandContext);
        },
      });
      const statusSub = sidecarManager.onDidChangeStatus((status) => {
        browserCapture.events.wake();
        readinessWatcher.handleStatus(status);
        unexpectedExitRecovery.handleStatus(status);
      });
      return { dispose: () => { unexpectedExitRecovery.dispose(); statusSub.dispose(); } };
    })(),
    vscode.workspace.onDidGrantWorkspaceTrust?.(() => {
      void (async () => {
        await updateDerivedHostState();
        const activeSidecarLifecycle = sidecarManager.getStatus().lifecycle;
        const shouldEnsureSidecar = trustAndRoots.shouldWakeSidecarOnTrustGrant({
          isVisible: Boolean(workbenchHost.isVisible?.()),
          sidecarLifecycle: activeSidecarLifecycle,
        });
        await rehydrateWorkbenchRuntime(commandContext, {
          ensureSidecar: shouldEnsureSidecar,
          syncWorkbench: true,
        });
        await syncExtensionState(commandContext);
      })().catch((error: unknown) => {
        outputChannel.appendLine(
          `[trust] workspace trust update failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
    }),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      const previousWorkspaceFolder = hostState.workspace.workspaceFolder;
      const previousSessionId = hostState.sessionId;
      trustGuard.rememberActiveEditor(editor);
      const immediateWorkspace = trustGuard.getSnapshot();
      if (
        immediateWorkspace.workspaceFolder &&
        immediateWorkspace.workspaceFolder !== previousWorkspaceFolder
      ) {
        void invalidateActiveTrainerStreams(commandContext).catch(() => {});
        const nextFolder = immediateWorkspace.workspaceFolder;
        hostState = {
          ...hostState,
          workspace: immediateWorkspace,
          sessionId: undefined,
          streamingState: createEmptyTrainerStreamingState(),
          bootstrap: createDefaultBootstrapData(
            immediateWorkspace,
            providerStore.getConfig(),
            sidecarManager.getStatus(),
            resolveHostCommandLanguage(commandContext),
          ),
        };
        syncProviderLastTestScope();
        void trustAndRoots.enqueueRootSwitch(async ({ isStale }) => {
          await bootstrapCache.flush();
          if (previousSessionId) {
            await persistWorkspaceSessionId(extensionContext, previousWorkspaceFolder, previousSessionId);
          }
          if (isStale()) {
            return;
          }
          const restoredSessionId = getPersistedWorkspaceSessionId(extensionContext, nextFolder);
          if (restoredSessionId && !isStale()) {
            hostState = { ...hostState, sessionId: restoredSessionId };
          }
          await updateDerivedHostState();
          if (isStale()) {
            return;
          }
          const activeLifecycle = sidecarManager.getStatus().lifecycle;
          await rehydrateWorkbenchRuntime(commandContext, {
            ensureSidecar: Boolean(workbenchHost.isVisible?.()) || activeLifecycle === 'ready',
            syncWorkbench: true,
          });
          if (!isStale()) {
            await workbench.syncLiveContext();
            if (editorPanel.isVisible()) await editorPanel.syncState();
          }
        }).catch((error: unknown) => {
          outputChannel.appendLine(
            `[workspace] root switch failed: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        });
        return;
      }
      scheduleSyncLiveContext(() => {
        const nextWorkspace = trustGuard.getSnapshot();
        hostState = {
          ...hostState,
          workspace: nextWorkspace,
          bootstrap: {
            ...hostState.bootstrap,
            liveContext: toLiveContext(nextWorkspace),
          },
        };
      });
    }),
    vscode.window.onDidChangeTextEditorSelection(() => {
      scheduleSyncLiveContext(() => {
        const nextWorkspace = trustGuard.getSnapshot();
        hostState = {
          ...hostState,
          workspace: nextWorkspace,
          bootstrap: {
            ...hostState.bootstrap,
            liveContext: toLiveContext(nextWorkspace),
          },
        };
      });
    }),
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.contentChanges.length > 0) {
        codingGapTracker.recordEdit();
      }
      trustGuard.rememberDocumentEdit(event.document);
      scheduleSyncLiveContext(() => {
        const nextWorkspace = trustGuard.getSnapshot();
        hostState = {
          ...hostState,
          workspace: nextWorkspace,
          bootstrap: {
            ...hostState.bootstrap,
            liveContext: toLiveContext(nextWorkspace),
          },
        };
      });
    }),
    ...createDocumentLifecycleDisposables(trustGuard, () => {
      scheduleSyncLiveContext(() => {
        const nextWorkspace = trustGuard.getSnapshot();
        hostState = {
          ...hostState,
          workspace: nextWorkspace,
          bootstrap: { ...hostState.bootstrap, liveContext: toLiveContext(nextWorkspace) },
        };
      });
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      const previousWorkspaceFolder = hostState.workspace.workspaceFolder;
      const previousWorkspaceId = getRuntimeWorkspaceContext({ getHostState }).workspaceId;
      const previousSessionId = hostState.sessionId;
      const nextWorkspace = trustGuard.getSnapshot();
      workspaceGateway = nextWorkspace.isRemoteWorkspace
        ? new RemoteWorkspaceGateway(nextWorkspace.remoteName)
        : new LocalWorkspaceGateway();
      commandContext.workspaceGateway = workspaceGateway;

      if (previousWorkspaceFolder === nextWorkspace.workspaceFolder) {
        hostState = {
          ...hostState,
          workspace: nextWorkspace,
          bootstrap: { ...hostState.bootstrap, liveContext: toLiveContext(nextWorkspace) },
        };
        void workbench.syncLiveContext();
        void editorPanel.syncLiveContext();
        return;
      }

      // Invalidate before resetting host state. The call synchronously aborts
      // local stream readers and marks their buffered events stale; its remote
      // cancellation request intentionally finishes in the background.
      void invalidateActiveTrainerStreams(commandContext).catch((error) => {
        outputChannel.appendLine(
          `[workspace] active stream invalidation failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });

      // Clear session-scoped state synchronously so a command sent during the
      // asynchronous workspace refresh cannot carry the previous workspace's
      // session or conversation into the new workspace.
      hostState = {
        ...hostState,
        workspace: nextWorkspace,
        sessionId: undefined,
        streamingState: createEmptyTrainerStreamingState(),
        bootstrap: createDefaultBootstrapData(
          nextWorkspace,
          providerStore.getConfig(),
          sidecarManager.getStatus(),
          resolveHostCommandLanguage(commandContext),
        ),
      };
      syncProviderLastTestScope();
      browserCapture.events.wake();

      void trustAndRoots.enqueueRootSwitch(async ({ isStale }) => {
        await bootstrapCache.flush();
        await persistWorkspaceSessionId(extensionContext, previousWorkspaceFolder, previousSessionId, previousWorkspaceId);
        if (isStale()) return;
        await updateDerivedHostState();
        const restoredSessionId = getPersistedWorkspaceSessionId(
          extensionContext,
          trustGuard.getSnapshot().workspaceFolder,
          getRuntimeWorkspaceContext({ getHostState }).workspaceId,
        );
        if (restoredSessionId && !isStale()) {
          hostState = { ...hostState, sessionId: restoredSessionId };
          await updateDerivedHostState();
        }
        if (isStale()) return;
        const activeSidecarLifecycle = sidecarManager.getStatus().lifecycle;
        const shouldEnsureSidecarOnWorkspaceChange =
          Boolean(workbenchHost.isVisible?.()) ||
          activeSidecarLifecycle === 'ready' ||
          activeSidecarLifecycle === 'starting';
        await rehydrateWorkbenchRuntime(commandContext, {
          ensureSidecar: shouldEnsureSidecarOnWorkspaceChange,
          syncWorkbench: true,
        });
        if (!isStale()) {
          await workbench.syncLiveContext();
          if (editorPanel.isVisible()) await editorPanel.syncState();
        }
      }).catch((error) => {
        outputChannel.appendLine(
          `[workspace] session rehydration failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        void syncExtensionState(commandContext);
      });
    }),
  );

  outputChannel.appendLine('[activation] Trainer extension host activated');
  // Keep an already-staged `~/.trainer/browser-capture` directory synced with
  // the running VSIX in the background so unpacked Chromium installs auto-update
  // without re-dragging a ZIP on every Trainer upgrade.
  const captureAutoSyncTimer = setTimeout(() => {
    try {
      syncInstalledCaptureBundleOnStartup(commandContext);
    } catch (error: unknown) {
      outputChannel.appendLine(`[browser-capture] startup auto-sync failed: ${String(error)}`);
    }
  }, 1_500);
  // Defer browser-capture prompt so fresh learners finish model setup first.
  const captureOnboardingTimer = setTimeout(() => {
    const readyForCapturePrompt =
      hostState.providerApiKeyConfigured || Boolean(hostState.provider?.baseUrl && hostState.provider?.model);
    if (!readyForCapturePrompt) return;
    void maybePromptCaptureOnboarding(commandContext).catch((error: unknown) => {
      outputChannel.appendLine(`[browser-capture] onboarding failed: ${String(error)}`);
    });
  }, 15_000);
  extensionContext.subscriptions.push({
    dispose: () => {
      clearTimeout(captureAutoSyncTimer);
      clearTimeout(captureOnboardingTimer);
    },
  });
  const restoredSessionId = getPersistedWorkspaceSessionId(
    extensionContext,
    trustGuard.getSnapshot().workspaceFolder,
    getRuntimeWorkspaceContext({ getHostState }).workspaceId,
  );
  if (restoredSessionId) {
    hostState = { ...hostState, sessionId: restoredSessionId };
    await updateDerivedHostState();
  }
  const { value: initialApiKey } = await initialApiKeyReady;
  hostState = { ...hostState, providerApiKeyConfigured: Boolean(initialApiKey?.trim()) };
  await updateDerivedHostState();
  await restoreProviderModelCache();
  await syncExtensionState(commandContext);

  const windowFocusSubscription = vscode.window.onDidChangeWindowState((state) => {
    if (state.focused) {
      scheduleHostFocus();
    }
  });
  extensionContext.subscriptions.push(windowFocusSubscription, {
    dispose: () => {
      if (hostFocusTimer) {
        clearTimeout(hostFocusTimer);
      }
    },
  });
  // Do not spawn the sidecar eagerly during activate(); when the sidecar
  // later becomes ready (via sidebar open, editor panel, PDF viewer, or
  // command), sidecarManager.onDidChangeStatus rehydrates the runtime and
  // surfaces any runtime error banner.
  if (vscode.workspace.isTrusted) {
    const status = sidecarManager.getStatus();
    if (status.lifecycle === 'ready') {
      void rehydrateWorkbenchRuntime(commandContext, {
        ensureSidecar: false,
        syncWorkbench: true,
      }).then(
        async () => {
          void postHostFocus();
          const runtimeStatus = buildTrainerRuntimeStatus(commandContext);
          if (runtimeStatus.tone === 'error') {
            await workbenchHost.postMessage({
              type: 'operation/status',
              payload: { tone: runtimeStatus.tone, message: runtimeStatus.message },
            });
          }
        },
        async (error) => {
          outputChannel.appendLine(
            `[activation] runtime rehydration failed: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
          await syncExtensionState(commandContext);
        },
      );
    }
  }

  return {
    getDebugState: () => {
      const snapshot = structuredClone(getHostState());
      const workbenchSnapshot = workbench.getDebugSnapshot();
      return {
        sessionId: snapshot.sessionId,
        sidecar: snapshot.sidecar,
        workspace: snapshot.workspace,
        streamingState: snapshot.streamingState,
        bootstrap: snapshot.bootstrap,
        cachedBootstrap: bootstrapCache.load(
          getRuntimeWorkspaceContext({ getHostState }).workspaceId,
        )?.bootstrap,
        visibleFacts: workbenchSnapshot.lastVisibleFactsPayload,
        hostState: snapshot,
        workbench: workbenchSnapshot,
        isActivelyTyping: codingGapTracker.isActivelyTyping(),
      };
    },
  };
}

export async function deactivate(): Promise<void> {
  // Flush the deferred bootstrap write before the host goes away; otherwise a
  // debounce armed during the last streaming burst is lost with the process.
  if (bootstrapCacheRef) {
    await bootstrapCacheRef.flush();
    bootstrapCacheRef = undefined;
  }
  if (sidecarManagerRef) {
    await sidecarManagerRef.stop();
    sidecarManagerRef = undefined;
  }
  await disposeTrialProviderServer();
}

function withManagedDataFolderSnapshot(
  state: TrainerHostState,
  sidecarManager: SidecarProcessManager,
  workspaceFolder: string | undefined,
): TrainerHostState {
  const resourceSandbox = sidecarManager.getManagedDataFolderSnapshot(workspaceFolder);
  return {
    ...state,
    bootstrap: {
      ...state.bootstrap,
      memory: {
        ...state.bootstrap.memory,
        workspace: {
          ...(state.bootstrap.memory.workspace ?? {}),
          resourceSandbox,
        },
      },
    },
  };
}

async function applyManagedDataRootScope(
  sidecarManager: SidecarProcessManager,
  state: TrainerHostState,
  configuredRootPath?: string,
) {
  const runtimeWorkspace = getRuntimeWorkspaceContext({
    getHostState: () => state,
  });
  const rootPath =
    configuredRootPath ?? state.bootstrap.memory?.workspace?.trainerWorkspace?.rootPath;
  await sidecarManager.setManagedDataRootScope({
    rootId: runtimeWorkspace.rootId,
    rootPath,
    legacyWorkspaceFolder: runtimeWorkspace.legacyWorkspaceId,
  });
  return runtimeWorkspace;
}

function withTrainerWorkspaceSnapshot(
  state: TrainerHostState,
  trainerWorkspace: NonNullable<TrainerHostState['bootstrap']['memory']['workspace']>['trainerWorkspace'],
  trainerProjects?: NonNullable<TrainerHostState['bootstrap']['memory']['workspace']>['trainerProjects'],
): TrainerHostState {
  return {
    ...state,
    bootstrap: {
      ...state.bootstrap,
      memory: {
        ...state.bootstrap.memory,
        workspace: {
          ...(state.bootstrap.memory.workspace ?? {}),
          trainerWorkspace,
          trainerProjects,
        },
      },
    },
  };
}

async function syncExtensionState(context: CommandContext): Promise<void> {
  await context.patchWorkbenchData({});
  const state = context.getHostState();
  await Promise.all([
    vscode.commands.executeCommand('setContext', CONTEXT_KEYS.providerConfigured, Boolean(state.provider)),
    vscode.commands.executeCommand('setContext', CONTEXT_KEYS.workspaceTrusted, state.workspace.trusted),
    vscode.commands.executeCommand('setContext', CONTEXT_KEYS.sidecarReady, state.sidecar.lifecycle === 'ready'),
    context.workbench.syncState(),
  ]);
}

function getPersistedWorkspaceSessionId(
  extensionContext: vscode.ExtensionContext,
  workspaceFolder: string | undefined,
  fallbackWorkspaceId?: string,
): string | undefined {
  const storageKey = resolvePersistedSessionStorageKey(workspaceFolder, fallbackWorkspaceId);
  return storageKey ? extensionContext.workspaceState.get<string>(storageKey) : undefined;
}

async function persistWorkspaceSessionId(
  extensionContext: vscode.ExtensionContext,
  workspaceFolder: string | undefined,
  sessionId: string | undefined,
  fallbackWorkspaceId?: string,
): Promise<void> {
  const storageKey = resolvePersistedSessionStorageKey(workspaceFolder, fallbackWorkspaceId);
  if (!storageKey) return;
  await extensionContext.workspaceState.update(storageKey, sessionId);
}
