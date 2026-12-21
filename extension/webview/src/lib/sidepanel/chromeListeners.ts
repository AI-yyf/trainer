import type { ChromeTabLike } from "../chromeExtensionApi";
import { formatActiveTabLabel, nonEmptyString } from "../chromeSidePanelHelpers";
import type { SidePanelAutoSyncBridge } from "../sidePanelAutoSyncBridge";
import type { BootstrapData } from "../types";
import { AUTH_KEYS, getChromeApi, PENDING_QUESTION_KEY } from "./chromeStorage";
import type { SidePanelPageContextManager } from "./pageContextManager";
import type { SidePanelCoreServices, SidePanelMutableState } from "./types";

export function createChromeEventListeners(
  state: SidePanelMutableState,
  services: SidePanelCoreServices,
  pageContext: SidePanelPageContextManager,
  deps: {
    autoSyncBridge: SidePanelAutoSyncBridge;
    fetchBootstrapSnapshot: (
      requestedSessionId?: string,
      optionsOverride?: { createNewSession?: boolean; follow?: boolean; allowAutoPair?: boolean },
    ) => Promise<BootstrapData | undefined>;
  },
) {
  const { emitPageContext, readPassiveActiveTab, urlWithoutHash } = pageContext;

  const handleTabSwitch = (): void => {
    const previousTabId = state.activeTabMeta?.id;
    void readPassiveActiveTab().then((tab) => {
      const switchedTabId =
        previousTabId !== undefined && tab?.id !== undefined && previousTabId !== tab.id;
      if (
        state.stagedSelection &&
        (!tab || switchedTabId || (state.stagedSelection.url && state.stagedSelection.url !== tab.url))
      ) {
        state.stagedSelection = null;
      }
      if (
        state.liveSelection &&
        (!tab || switchedTabId || (state.liveSelection.url && state.liveSelection.url !== tab.url))
      ) {
        state.liveSelection = null;
      }
      let resetAutoInclude = false;
      if (
        state.autoIncludePageUrl &&
        (!tab || urlWithoutHash(tab.url) !== urlWithoutHash(state.autoIncludePageUrl))
      ) {
        state.autoIncludePageUrl = null;
        resetAutoInclude = true;
      }
      emitPageContext(resetAutoInclude ? { includePage: false } : undefined);
      if (!state.latestBootstrap) return;
      services.emitStatePatch({
        liveContext: {
          ...state.latestBootstrap.liveContext,
          activeFile: tab ? formatActiveTabLabel(tab) : undefined,
          recentFiles: tab?.url ? [tab.url] : [],
        },
      });
    });
  };

  const handleWindowFocusChanged = (windowId: number): void => {
    if (windowId !== (getChromeApi()?.windows?.WINDOW_ID_NONE ?? -1)) handleTabSwitch();
  };

  const handleTabUpdated = (
    _tabId: number,
    changeInfo: Record<string, unknown>,
    tab: ChromeTabLike,
  ): void => {
    if (tab?.active && (changeInfo.status === "complete" || changeInfo.title || changeInfo.url)) {
      handleTabSwitch();
    }
  };

  const handleStorageChanged = (
    changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
    areaName: string,
  ): void => {
    if (areaName !== "local") return;
    if (
      Object.entries(changes).some(
        ([key, delta]) =>
          (key === PENDING_QUESTION_KEY || key.startsWith(`${PENDING_QUESTION_KEY}:`)) &&
          Boolean(delta?.newValue),
      )
    ) {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        state.pendingQuestionWhileHidden = false;
        void deps.fetchBootstrapSnapshot(undefined, { follow: false });
      } else {
        state.pendingQuestionWhileHidden = true;
      }
      return;
    }
    if (changes[AUTH_KEYS.credential] || changes[AUTH_KEYS.baseUrl] || changes[AUTH_KEYS.workspaceId]) {
      if (state.authRecoveryPromise) return;
      const nextCredential = nonEmptyString(changes[AUTH_KEYS.credential]?.newValue);
      if (changes[AUTH_KEYS.credential] && nextCredential) {
        if (state.rejectedCredentials.has(nextCredential)) return;
        if (nextCredential === state.lastRecoveredCredential) {
          state.lastRecoveredCredential = "";
          return;
        }
      }
      const credentialCleared = Boolean(changes[AUTH_KEYS.credential]) && !nextCredential;
      void deps.fetchBootstrapSnapshot(undefined, {
        follow: !credentialCleared,
        allowAutoPair: !credentialCleared,
      });
    }
  };

  const handleRuntimeMessage = (msg: Record<string, unknown>): void => {
    if (!msg || msg.type !== "trainer:tab-selection-changed") return;
    const msgTabId = typeof msg.tabId === "number" ? msg.tabId : undefined;
    const msgWindowId = typeof msg.windowId === "number" ? msg.windowId : undefined;
    if (state.activeTabMeta?.id !== undefined && msgTabId !== undefined && state.activeTabMeta.id !== msgTabId) {
      return;
    }
    if (
      state.activeTabMeta?.windowId !== undefined &&
      msgWindowId !== undefined &&
      state.activeTabMeta.windowId !== msgWindowId
    ) {
      return;
    }
    const msgUrl = typeof msg.url === "string" ? msg.url.trim() : "";
    if (state.activeTabMeta?.url && msgUrl && state.activeTabMeta.url !== msgUrl) return;
    const sel = typeof msg.selection === "string" ? msg.selection.trim() : "";
    state.liveSelection = sel
      ? {
          selection: sel,
          url: msgUrl || state.activeTabMeta?.url,
          title:
            typeof msg.title === "string" && msg.title.trim() ? msg.title.trim() : state.activeTabMeta?.title,
          ...(typeof msg.anchor === "string" && msg.anchor.trim() ? { anchor: msg.anchor.trim() } : {}),
        }
      : null;
    emitPageContext();
  };

  const handleVisibilityChange = (): void => {
    if (typeof document === "undefined" || document.visibilityState !== "visible") return;
    if (state.pendingQuestionWhileHidden) {
      state.pendingQuestionWhileHidden = false;
      void deps.fetchBootstrapSnapshot(undefined, { follow: false });
    } else if (!state.currentAuth && state.sidePanelStatus.connection === "offline") {
      void deps.fetchBootstrapSnapshot(undefined, { follow: false });
    }
  };

  const attachChromeListeners = (): void => {
    deps.autoSyncBridge.start();
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }
    if (state.attachedChromeApi) return;
    const chromeApi = getChromeApi();
    if (!chromeApi) return;
    state.attachedChromeApi = chromeApi;
    chromeApi.tabs?.onActivated?.addListener(handleTabSwitch);
    chromeApi.tabs?.onUpdated?.addListener(handleTabUpdated);
    chromeApi.windows?.onFocusChanged?.addListener(handleWindowFocusChanged);
    chromeApi.storage?.onChanged?.addListener(handleStorageChanged);
    chromeApi.runtime?.onMessage?.addListener(handleRuntimeMessage);
  };

  const detachChromeListeners = (): void => {
    deps.autoSyncBridge.stop();
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    }
    if (!state.attachedChromeApi) return;
    const chromeApi = state.attachedChromeApi;
    state.attachedChromeApi = undefined;
    chromeApi.tabs?.onActivated?.removeListener(handleTabSwitch);
    chromeApi.tabs?.onUpdated?.removeListener(handleTabUpdated);
    chromeApi.windows?.onFocusChanged?.removeListener(handleWindowFocusChanged);
    chromeApi.storage?.onChanged?.removeListener(handleStorageChanged);
    chromeApi.runtime?.onMessage?.removeListener(handleRuntimeMessage);
  };

  return { attachChromeListeners, detachChromeListeners };
}
