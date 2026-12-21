import { computeReconnectDelayMs, consumeSseFrames } from "../chromeSidePanelHelpers";
import { extractSseStagedUpdateHint, type SidePanelAutoSyncBridge } from "../sidePanelAutoSyncBridge";
import type { BootstrapData } from "../types";
import type { SidePanelAuthAndClient } from "./authAndClient";
import type { BrowserPairedAuth, SidePanelCoreServices, SidePanelMutableState } from "./types";

export interface SidePanelEventStreamManager {
  stopWorkspaceEventStream: () => void;
  scheduleEventStreamReconnect: (auth: BrowserPairedAuth) => void;
  scheduleReconnect: () => void;
  clearReconnect: () => void;
  ensureWorkspaceEventStream: (auth: BrowserPairedAuth) => void;
}

export function createEventStreamManager(
  state: SidePanelMutableState,
  services: SidePanelCoreServices,
  authClient: SidePanelAuthAndClient,
  deps: {
    autoSyncBridge: SidePanelAutoSyncBridge;
    fetchBootstrapSnapshot: (
      requestedSessionId?: string,
      optionsOverride?: { createNewSession?: boolean; follow?: boolean; allowAutoPair?: boolean },
    ) => Promise<BootstrapData | undefined>;
    emitOfflineBootstrap: (needsPairing: boolean, pinnedWorkspaceId?: string) => Promise<void>;
  },
): SidePanelEventStreamManager {
  const stopWorkspaceEventStream = (): void => {
    clearTimeout(state.eventStreamReconnectTimer);
    state.eventStreamReconnectTimer = undefined;
    state.eventStreamAbort?.abort();
    state.eventStreamAbort = null;
    state.eventStreamKey = "";
    state.eventStreamRefreshPending = false;
  };

  const scheduleEventStreamReconnect = (auth: BrowserPairedAuth): void => {
    if (
      !services.shouldConnectEventStream ||
      services.subscriptions.size === 0 ||
      state.eventStreamReconnectTimer !== undefined
    ) {
      return;
    }
    const delay = computeReconnectDelayMs(state.eventStreamReconnectAttempt);
    state.eventStreamReconnectAttempt += 1;
    state.eventStreamReconnectTimer = setTimeout(() => {
      state.eventStreamReconnectTimer = undefined;
      if (
        services.subscriptions.size > 0 &&
        state.currentAuth &&
        state.currentAuth.credential === auth.credential
      ) {
        ensureWorkspaceEventStream(state.currentAuth);
      }
    }, delay);
  };

  const scheduleReconnect = (): void => {
    if (
      !services.shouldConnectEventStream ||
      !services.subscriptions.size ||
      state.reconnectTimer !== undefined
    ) {
      return;
    }
    state.reconnectTimer = setTimeout(() => {
      state.reconnectTimer = undefined;
      if (services.subscriptions.size) {
        void deps.fetchBootstrapSnapshot(undefined, { follow: false }).catch(scheduleReconnect);
      }
    }, state.reconnectDelay);
    state.reconnectDelay = Math.min(30000, state.reconnectDelay * 2);
  };

  const clearReconnect = (): void => {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = undefined;
    state.reconnectDelay = 1500;
  };

  const ensureWorkspaceEventStream = (auth: BrowserPairedAuth): void => {
    if (
      !services.shouldConnectEventStream ||
      services.subscriptions.size === 0 ||
      !auth.baseUrl ||
      !auth.credential
    ) {
      return;
    }
    const streamKey = `${auth.baseUrl}|${auth.workspaceId}|${auth.credential}`;
    if (state.eventStreamAbort && state.eventStreamKey === streamKey) return;
    stopWorkspaceEventStream();
    const controller = new AbortController();
    state.eventStreamAbort = controller;
    state.eventStreamKey = streamKey;
    void (async () => {
      let unauthorized = false;
      try {
        const response = await authClient.fetchSidecarRaw(auth, "/v1/browser-bridge/events/stream?channel=chat", {
          accept: "text/event-stream",
          cache: "no-store",
          signal: controller.signal,
        });
        if (response.status === 401) {
          unauthorized = true;
          authClient.rememberRejectedCredential(auth.credential);
          const recovered = await authClient.recoverFromUnauthorized(auth.credential);
          if (recovered.ok && recovered.auth && recovered.auth.credential !== auth.credential) {
            state.eventStreamReconnectAttempt = 0;
            void deps.fetchBootstrapSnapshot(state.activeSessionId || undefined, { follow: false });
          } else {
            state.currentAuth = null;
            await deps.emitOfflineBootstrap(true, recovered.pinnedWorkspaceId);
          }
          return;
        }
        if (!response?.ok || !response.body || typeof response.body.getReader !== "function") return;
        state.eventStreamReconnectAttempt = 0;
        await consumeSseFrames(
          response.body,
          (frameText) => {
            const stagedHint = extractSseStagedUpdateHint(frameText);
            if (stagedHint) {
              deps.autoSyncBridge.reportStagedUpdateHint(stagedHint);
              if (stagedHint.kind === "staged-update-event") return;
            }
            if (
              (frameText.includes("event: workspace_event") ||
                frameText.includes("event: learning_state_changed")) &&
              !state.eventStreamRefreshPending
            ) {
              if (state.activeStreamAbort) {
                state.deferredWorkspaceEventRefresh = true;
                return;
              }
              state.eventStreamRefreshPending = true;
              queueMicrotask(() => {
                state.eventStreamRefreshPending = false;
                if (!controller.signal.aborted && !state.activeStreamAbort) {
                  void deps.fetchBootstrapSnapshot(state.activeSessionId || undefined);
                }
              });
            }
          },
          controller.signal,
        );
      } catch {
        // Offline or aborted streams stay silent.
      } finally {
        if (state.eventStreamAbort === controller) {
          state.eventStreamAbort = null;
          state.eventStreamKey = "";
          if (!controller.signal.aborted && !unauthorized) {
            scheduleEventStreamReconnect(auth);
          }
        }
      }
    })();
  };

  return {
    stopWorkspaceEventStream,
    scheduleEventStreamReconnect,
    scheduleReconnect,
    clearReconnect,
    ensureWorkspaceEventStream,
  };
}
