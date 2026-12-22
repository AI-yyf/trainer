import { asRecord, normalizeLatestTokenUsage } from "../../../../../shared/src/snapshotMapper";
import { finalizeBootstrapPayload, nonEmptyString } from "../chromeSidePanelHelpers";
import {
  mapSidecarSnapshotToBootstrapData,
  type RedactedWorkspaceProviderSummary,
} from "../sidecarSnapshotMapper";
import type { BootstrapData, PersistedWorkbenchState } from "../types";
import type { SidePanelAuthAndClient } from "./authAndClient";
import { getChromeApi, webviewStateStorageKey } from "./chromeStorage";
import type { SidePanelPageContextManager } from "./pageContextManager";
import type { BrowserPairedAuth, SidePanelCoreServices, SidePanelMutableState } from "./types";

export interface SidePanelBootstrapController {
  emitOfflineBootstrap: (needsPairing: boolean, pinnedWorkspaceId?: string) => Promise<void>;
  followFocusedProject: () => Promise<void>;
  fetchBootstrapSnapshot: (
    requestedSessionId?: string,
    optionsOverride?: { createNewSession?: boolean; follow?: boolean; allowAutoPair?: boolean },
  ) => Promise<BootstrapData | undefined>;
  loadBootstrapSnapshot: (
    requestedSessionId?: string,
    optionsOverride?: {
      createNewSession?: boolean;
      allowAuthRetry?: boolean;
      allowAutoPair?: boolean;
      allowVersionSwitch?: boolean;
    },
  ) => Promise<BootstrapData | undefined>;
  refreshSidePanelProjects: () => Promise<void>;
  pinSidePanelProject: (workspaceId: string) => Promise<void>;
}

export function createBootstrapController(
  state: SidePanelMutableState,
  services: SidePanelCoreServices,
  authClient: SidePanelAuthAndClient,
  pageContext: SidePanelPageContextManager,
  deps: {
    hydrateHumanCentricUserData: (
      auth: BrowserPairedAuth,
      base: BootstrapData,
    ) => Promise<Partial<BootstrapData>>;
    stopWorkspaceEventStream: () => void;
    ensureWorkspaceEventStream: (auth: BrowserPairedAuth) => void;
    scheduleReconnect: () => void;
    clearReconnect: () => void;
  },
): SidePanelBootstrapController {
  const emitOfflineBootstrap = async (needsPairing: boolean, pinnedWorkspaceId = ""): Promise<void> => {
    if (!needsPairing) deps.scheduleReconnect();
    const tab = await pageContext.readPassiveActiveTab();
    const targetWorkspaceId = state.personalHome?.workspaceId || pinnedWorkspaceId || state.activeWorkspaceId;
    const payload = mapSidecarSnapshotToBootstrapData(
      {},
      {
        workspaceId: targetWorkspaceId,
        workspaceName:
          (pinnedWorkspaceId && authClient.pinnedProjectName(pinnedWorkspaceId)) ||
          state.currentAuth?.workspaceName ||
          "Trainer",
        paired: false,
        needsPairing,
        activeTab: tab,
      },
    );
    // Keep the last confirmed conversation readable during a brief service restart or reload.
    if (!needsPairing && state.latestBootstrap && targetWorkspaceId && targetWorkspaceId === state.activeWorkspaceId) {
      payload.conversation = state.latestBootstrap.conversation;
      payload.sessionLabel = state.latestBootstrap.sessionLabel;
    }
    state.latestBootstrap = payload;
    services.emitHostMessage({
      type: "bootstrap",
      sync: services.nextSyncEnvelope(state.activeWorkspaceId, state.activeSessionId || "offline"),
      payload,
    });
    authClient.emitSidePanelProjects({
      connection: needsPairing ? "needs-pairing" : "offline",
      workspaceId: targetWorkspaceId,
      workspaceName: pinnedWorkspaceId ? authClient.pinnedProjectName(pinnedWorkspaceId) : "",
      pinnedWorkspaceId,
    });
  };

  const followFocusedProject = async (): Promise<void> => {
    if (state.personalHome || state.followInFlight || state.activeStreamAbort) return;
    state.followInFlight = true;
    try {
      const followed = await services.sendToRuntime({ type: "trainer:follow-focus" });
      if (followed.changed === true && !getChromeApi()?.storage?.onChanged) {
        await fetchBootstrapSnapshot(undefined, { follow: false });
      }
    } catch {
      // Following focus is a convenience: failing to look changes nothing.
    } finally {
      state.followInFlight = false;
    }
  };

  const fetchBootstrapSnapshot = async (
    requestedSessionId?: string,
    optionsOverride?: { createNewSession?: boolean; follow?: boolean; allowAutoPair?: boolean },
  ): Promise<BootstrapData | undefined> => {
    const snapshot = await loadBootstrapSnapshot(requestedSessionId, optionsOverride);
    if (snapshot !== undefined && optionsOverride?.follow !== false) void followFocusedProject();
    return snapshot;
  };

  const loadBootstrapSnapshot = async (
    requestedSessionId?: string,
    optionsOverride?: {
      createNewSession?: boolean;
      allowAuthRetry?: boolean;
      allowAutoPair?: boolean;
      allowVersionSwitch?: boolean;
    },
  ): Promise<BootstrapData | undefined> => {
    const switchedSessionExplicitly = Boolean(
      optionsOverride?.createNewSession ||
        (requestedSessionId && state.activeSessionId && requestedSessionId !== state.activeSessionId),
    );
    // Increment synchronously BEFORE awaiting auth/storage so any in-flight stream
    // completion awaiting readPassiveActiveTab() is invalidated immediately.
    if (switchedSessionExplicitly) {
      state.sessionSwitchEpoch += 1;
    }

    const { auth, needsPairing, pinnedWorkspaceId } = await authClient.loadPairedAuth(
      optionsOverride?.allowAutoPair !== false,
    );
    if (!auth) {
      await emitOfflineBootstrap(needsPairing, pinnedWorkspaceId);
      return undefined;
    }

    const workspaceChanged = Boolean(auth.workspaceId && auth.workspaceId !== state.activeWorkspaceId);
    const switchedBetweenRealWorkspaces =
      workspaceChanged && state.activeWorkspaceId !== "" && state.activeWorkspaceId !== "browser-workspace";
    if (switchedBetweenRealWorkspaces && !switchedSessionExplicitly) {
      state.sessionSwitchEpoch += 1;
    }
    if (workspaceChanged) {
      state.syncGeneration += 1;
      state.syncRevision = 0;
      state.activeWorkspaceId = auth.workspaceId;
      state.activeSessionId = "";
      deps.stopWorkspaceEventStream();
      const nextStateKey = webviewStateStorageKey(auth.workspaceId);
      const rawWsState = (await services.getFromStorage({ [nextStateKey]: null }))[nextStateKey];
      if (rawWsState && typeof rawWsState === "object") {
        state.persistedState = rawWsState as PersistedWorkbenchState;
      } else if (switchedBetweenRealWorkspaces) {
        state.persistedState = undefined;
      }
    }

    const tab = await pageContext.readPassiveActiveTab();
    const targetSession = optionsOverride?.createNewSession
      ? ""
      : workspaceChanged
        ? await authClient.loadStoredSessionId(auth.workspaceId)
        : (requestedSessionId ?? state.activeSessionId) || (await authClient.loadStoredSessionId(auth.workspaceId));

    // The epoch this switch owns. A later switch bumps it, and this response
    // is then stale: the newer switch owns the panel.
    const switchEpoch = state.sessionSwitchEpoch;

    try {
      const response = optionsOverride?.createNewSession
        ? await authClient.fetchSidecarRaw(auth, "/v1/coach/sessions/action", {
            method: "POST",
            body: { op: "new" },
            cache: "no-store",
          })
        : await authClient.fetchSidecarRaw(
            auth,
            `/v1/coach/snapshot?view=bootstrap${targetSession ? `&${new URLSearchParams({ session_id: targetSession }).toString()}` : ""}`,
            { cache: "no-store" },
          );

      if (response.status === 401) {
        authClient.rememberRejectedCredential(auth.credential);
        if (optionsOverride?.allowAuthRetry === false) {
          state.currentAuth = null;
          deps.stopWorkspaceEventStream();
          await emitOfflineBootstrap(true, pinnedWorkspaceId);
          return undefined;
        }
        const staleCredential = auth.credential;
        const recovered = await authClient.recoverFromUnauthorized(staleCredential);
        const unchangedOrRejectedCredential = Boolean(
          recovered.auth &&
            (recovered.auth.credential === staleCredential ||
              state.rejectedCredentials.has(recovered.auth.credential)),
        );
        if (!recovered.auth || !recovered.ok || unchangedOrRejectedCredential) {
          state.currentAuth = null;
          deps.stopWorkspaceEventStream();
          await emitOfflineBootstrap(
            recovered.needsPairing || !recovered.auth || unchangedOrRejectedCredential,
            recovered.pinnedWorkspaceId,
          );
          return undefined;
        }
        return loadBootstrapSnapshot(targetSession, {
          ...optionsOverride,
          allowAuthRetry: false,
          allowAutoPair: false,
        });
      }

      if (!response.ok) {
        await emitOfflineBootstrap(false, pinnedWorkspaceId);
        return undefined;
      }

      state.rejectedCredentials.clear();
      state.lastRecoveredCredential = "";

      const snapshot = (await response.json()) as Record<string, unknown>;
      // A newer switch started while this one was in flight; drop the stale response.
      if (state.sessionSwitchEpoch !== switchEpoch) return undefined;
      const expectedVersion = services.expectedExtensionVersion();
      const sidecarVersion = nonEmptyString(snapshot.sidecar_version ?? snapshot.sidecarVersion) ?? "";
      const runtimeMode = (nonEmptyString(snapshot.runtime_mode ?? snapshot.runtimeMode) ?? "").toLowerCase();
      let versionMismatchDetail = "";
      if (expectedVersion && sidecarVersion !== expectedVersion) {
        if (optionsOverride?.allowVersionSwitch !== false && runtimeMode !== "vscode") {
          const switched = await services.sendToRuntime({ type: "trainer:follow-focus" });
          if (switched.changed === true) {
            return loadBootstrapSnapshot(requestedSessionId, {
              ...optionsOverride,
              allowVersionSwitch: false,
            });
          }
        }
        versionMismatchDetail = sidecarVersion ? `${sidecarVersion} / ${expectedVersion}` : expectedVersion;
      } else if (expectedVersion) {
        state.lastReportedVersionMismatchKey = "";
      }
      const resolvedSession = String(snapshot.session_id ?? snapshot.sessionId ?? targetSession ?? "").trim();
      if (resolvedSession && state.activeSessionId && resolvedSession !== state.activeSessionId) {
        state.sessionSwitchEpoch += 1;
        // The conversation scope changed, so the snapshot belongs to a new
        // generation. Without this the webview rejects it: a delta may only
        // extend the exact base it was cut from, and a bootstrap that arrives
        // under the previous generation but a different session id is not
        // applied. The panel would then keep showing the old conversation —
        // and the old conversation's unsent draft.
        state.syncGeneration += 1;
        state.syncRevision = 0;
      }
      if (resolvedSession) await authClient.saveStoredSessionId(resolvedSession);
      const owningEpoch = state.sessionSwitchEpoch;
      const workspaceProviderRecord = asRecord(snapshot.workspace_provider);
      const takenMeta = await pageContext.takeStagedSelection();
      if (state.sessionSwitchEpoch !== owningEpoch) return undefined;
      const activeSel = pageContext.effectiveSelection();
      const basePayload = mapSidecarSnapshotToBootstrapData(snapshot, {
        workspaceId: auth.workspaceId,
        workspaceName: auth.workspaceName,
        paired: true,
        activeTab: activeSel && tab ? { ...tab, selection: activeSel.selection } : tab,
        workspaceProvider: workspaceProviderRecord as RedactedWorkspaceProviderSummary | undefined,
      });
      const userOverlay = await deps
        .hydrateHumanCentricUserData(auth, basePayload)
        .catch((): Partial<BootstrapData> => ({}));
      if (state.sessionSwitchEpoch !== owningEpoch) return undefined;
      const payload = finalizeBootstrapPayload(basePayload, {
        overlay: userOverlay,
        thinkingConfigFallback: workspaceProviderRecord?.thinkingConfig ?? workspaceProviderRecord?.thinking_config,
        latestTokenUsage: normalizeLatestTokenUsage(
          snapshot.latest_token_usage ?? snapshot.latestTokenUsage,
        ),
      });
      // The conversation identity travels with the bootstrap: the workbench
      // scopes an unsent draft by it, so a draft written in one conversation
      // must not follow the learner into the next one.
      if (resolvedSession) {
        payload.sessionLabel = resolvedSession;
      }
      state.latestBootstrap = payload;
      services.emitHostMessage({
        type: "bootstrap",
        sync: services.nextSyncEnvelope(auth.workspaceId, resolvedSession || "default"),
        payload,
      });
      authClient.emitSidePanelProjects({
        connection: "connected",
        workspaceId: auth.workspaceId,
        workspaceName: auth.workspaceName,
        pinnedWorkspaceId,
      });
      if (takenMeta.autoIncludePage) {
        state.autoIncludePageUrl = takenMeta.url ?? tab?.url ?? null;
        pageContext.emitPageContext({ includePage: true });
      } else if (
        state.autoIncludePageUrl &&
        (!tab || pageContext.urlWithoutHash(tab.url) !== pageContext.urlWithoutHash(state.autoIncludePageUrl))
      ) {
        state.autoIncludePageUrl = null;
        pageContext.emitPageContext({ includePage: false });
      } else {
        pageContext.emitPageContext();
      }
      if (takenMeta.autoCaptureScreenshot) {
        void pageContext.captureVisibleScreenshot();
      }
      deps.clearReconnect();
      deps.ensureWorkspaceEventStream(auth);
      if (versionMismatchDetail) {
        const mismatchKey = `${auth.baseUrl}|${sidecarVersion}|${expectedVersion}`;
        if (mismatchKey !== state.lastReportedVersionMismatchKey) {
          state.lastReportedVersionMismatchKey = mismatchKey;
          services.emitOperationStatus(
            "info",
            services.activeBridgeCopy().sidecarVersionMismatch.replace("{detail}", versionMismatchDetail),
          );
        }
      }
      return payload;
    } catch (error) {
      console.warn("[trainer-sidepanel] bootstrap load failed:", error instanceof Error ? error.message : String(error));
      await emitOfflineBootstrap(false, pinnedWorkspaceId);
      return undefined;
    }
  };

  const refreshSidePanelProjects = async (): Promise<void> => {
    const listed = await services.sendToRuntime({ type: "trainer:projects" });
    const raw: unknown[] = Array.isArray(listed.projects) ? listed.projects : [];
    state.sidePanelProjects = raw
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
      .map((item) => ({
        workspaceId: String(item.workspaceId ?? ""),
        workspaceName: String(item.workspaceName || item.workspaceId || ""),
        focused: item.focused === true,
      }))
      .filter((project) => project.workspaceId);
    authClient.emitSidePanelProjects({
      connection: listed.connected === true ? "connected" : state.sidePanelStatus.connection,
      pinnedWorkspaceId: String(listed.pinnedWorkspaceId ?? state.sidePanelStatus.pinnedWorkspaceId),
      workspaceName: String(listed.workspaceName || "") || state.sidePanelStatus.workspaceName,
    });
  };

  const pinSidePanelProject = async (workspaceId: string): Promise<void> => {
    const target = String(workspaceId || "").trim();
    state.sessionSwitchEpoch += 1;
    await services.sendToRuntime({
      type: "trainer:pin-project",
      workspaceId: target,
      workspaceName: state.sidePanelProjects?.find((project) => project.workspaceId === target)?.workspaceName ?? "",
    });
    state.pinnedWorkspaceName = target ? authClient.pinnedProjectName(target) : "";
    authClient.emitSidePanelProjects({
      pinnedWorkspaceId: target,
      ...(target && state.pinnedWorkspaceName
        ? { workspaceId: target, workspaceName: state.pinnedWorkspaceName }
        : {}),
    });
    await fetchBootstrapSnapshot(undefined, { follow: target === "" });
    await refreshSidePanelProjects();
  };

  return {
    emitOfflineBootstrap,
    followFocusedProject,
    fetchBootstrapSnapshot,
    loadBootstrapSnapshot,
    refreshSidePanelProjects,
    pinSidePanelProject,
  };
}
