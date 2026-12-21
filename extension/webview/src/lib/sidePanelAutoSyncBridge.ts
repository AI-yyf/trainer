/**
 * Coordinates seamless, zero-disruption extension auto-sync between the Chrome
 * Side Panel webview and `browser-extension/background.js` (via `@browser-sync`
 * contract):
 * - Opens a persistent `chrome.runtime.connect({ name: "trainer-sidepanel" })`
 *   port so the background worker knows exact panel lifecycle.
 * - Reports `{ type: "trainer:panel-activity", streaming, hasDraft, hidden }`
 *   on state transitions so auto-reload never interrupts streaming or typing.
 * - Forwards SSE `staged_extension_updated` hints to the background worker.
 * - Surfaces `{ type: "trainer:update-ready", version, hash }` to the UI for an
 *   honest, unobtrusive reload pill and flushes persisted state before sending
 *   `{ type: "trainer:apply-update" }`.
 */

export interface SidePanelUpdateReadyState {
  version: string;
  hash: string;
}

export interface SidePanelActivityState {
  streaming: boolean;
  hasDraft: boolean;
  hidden: boolean;
}

export interface StagedExtensionHint {
  stagedExtensionVersion: string;
  stagedExtensionHash: string;
}

export interface SseStagedUpdateHint extends StagedExtensionHint {
  kind: "snapshot-hint" | "staged-update-event";
}

interface ChromePortLike {
  name?: string;
  postMessage(message: Record<string, unknown>): void;
  disconnect(): void;
  onMessage?: {
    addListener(listener: (message: Record<string, unknown>) => void): void;
    removeListener(listener: (message: Record<string, unknown>) => void): void;
  };
  onDisconnect?: {
    addListener(listener: () => void): void;
    removeListener(listener: () => void): void;
  };
}

interface ChromeRuntimeLike {
  connect?(connectInfo?: { name?: string }): ChromePortLike;
  sendMessage?(message: Record<string, unknown>, callback?: (res: unknown) => void): Promise<unknown> | void;
}

type UpdateListener = (state: SidePanelUpdateReadyState | null) => void;

const updateListeners = new Set<UpdateListener>();
let currentUpdateReady: SidePanelUpdateReadyState | null = null;
let activeBridgeApplyHandler: (() => Promise<void>) | null = null;
let activeBridgeActivityHandler: ((activity: SidePanelActivityState) => void) | null = null;
let latestUiActivity: SidePanelActivityState = {
  streaming: false,
  hasDraft: false,
  hidden: typeof document !== "undefined" ? document.visibilityState !== "visible" : false,
};

function setCurrentUpdateReady(next: SidePanelUpdateReadyState | null): void {
  if (
    currentUpdateReady?.version === next?.version &&
    currentUpdateReady?.hash === next?.hash
  ) {
    return;
  }
  currentUpdateReady = next;
  for (const listener of Array.from(updateListeners)) {
    listener(next);
  }
}

export function getSidePanelUpdateReadyState(): SidePanelUpdateReadyState | null {
  return currentUpdateReady;
}

export function subscribeSidePanelUpdateReady(listener: UpdateListener): () => void {
  updateListeners.add(listener);
  listener(currentUpdateReady);
  return () => {
    updateListeners.delete(listener);
  };
}

export function reportSidePanelUiActivity(patch: Partial<SidePanelActivityState>): void {
  const next: SidePanelActivityState = {
    streaming: patch.streaming ?? latestUiActivity.streaming,
    hasDraft: patch.hasDraft ?? latestUiActivity.hasDraft,
    hidden: patch.hidden ?? latestUiActivity.hidden,
  };
  if (
    next.streaming === latestUiActivity.streaming &&
    next.hasDraft === latestUiActivity.hasDraft &&
    next.hidden === latestUiActivity.hidden
  ) {
    return;
  }
  latestUiActivity = next;
  activeBridgeActivityHandler?.(next);
}

export async function triggerSidePanelApplyUpdate(): Promise<void> {
  if (activeBridgeApplyHandler) {
    await activeBridgeApplyHandler();
    return;
  }
  const runtime = (globalThis as { chrome?: { runtime?: ChromeRuntimeLike } }).chrome?.runtime;
  try {
    runtime?.sendMessage?.({ type: "trainer:apply-update" });
  } catch {
    // Ignore when runtime is unavailable (tests / invalidated context).
  }
}

function nonEmpty(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Extracts staged extension metadata from an SSE frame on
 * `/v1/browser-bridge/events/stream?channel=chat` without triggering unnecessary bootstrap reloads.
 */
export function extractSseStagedUpdateHint(frameText: string): SseStagedUpdateHint | null {
  let eventName = "";
  let dataText = "";
  for (const line of frameText.split("\n")) {
    if (line.startsWith("event:")) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataText += (dataText ? "\n" : "") + line.slice(5).trim();
    }
  }
  if (!dataText) {
    return null;
  }
  let parsed: Record<string, unknown>;
  try {
    const raw = JSON.parse(dataText);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return null;
    }
    parsed = raw as Record<string, unknown>;
  } catch {
    return null;
  }
  const payload =
    parsed.payload && typeof parsed.payload === "object" && !Array.isArray(parsed.payload)
      ? (parsed.payload as Record<string, unknown>)
      : undefined;
  const version = nonEmpty(
    parsed.staged_extension_version ??
      parsed.stagedExtensionVersion ??
      payload?.staged_extension_version ??
      payload?.stagedExtensionVersion,
  );
  const hash = nonEmpty(
    parsed.staged_extension_hash ??
      parsed.stagedExtensionHash ??
      payload?.staged_extension_hash ??
      payload?.stagedExtensionHash,
  );
  const frameKind = nonEmpty(parsed.kind ?? parsed.type ?? payload?.kind);
  if (eventName === "staged_extension_updated" || frameKind === "staged_extension_updated") {
    return {
      kind: "staged-update-event",
      stagedExtensionVersion: version,
      stagedExtensionHash: hash,
    };
  }
  if (eventName === "snapshot" && (version || hash)) {
    return {
      kind: "snapshot-hint",
      stagedExtensionVersion: version,
      stagedExtensionHash: hash,
    };
  }
  return null;
}

export interface SidePanelAutoSyncBridge {
  start(): void;
  stop(): void;
  sendPanelActivity(activity: SidePanelActivityState): void;
  reportStagedUpdateHint(hint: StagedExtensionHint): void;
  applyUpdate(): Promise<void>;
}

export function createSidePanelAutoSyncBridge(options: {
  sendRuntimeMessage: (message: Record<string, unknown>) => Promise<Record<string, unknown>>;
  flushPersistedState: () => Promise<void>;
  getChromeRuntime?: () => ChromeRuntimeLike | undefined;
}): SidePanelAutoSyncBridge {
  const resolveRuntime =
    options.getChromeRuntime ??
    (() => (globalThis as { chrome?: { runtime?: ChromeRuntimeLike } }).chrome?.runtime);

  let port: ChromePortLike | null = null;
  let active = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let lastSentActivityKey = "";

  const postToBackground = (message: Record<string, unknown>): void => {
    if (port) {
      try {
        port.postMessage(message);
        return;
      } catch {
        port = null;
      }
    }
    void options.sendRuntimeMessage(message).catch(() => undefined);
  };

  const handlePortMessage = (message: Record<string, unknown>): void => {
    if (!message || typeof message !== "object") {
      return;
    }
    if (message.type === "trainer:update-ready") {
      const version = nonEmpty(message.version ?? message.stagedExtensionVersion);
      const hash = nonEmpty(message.hash ?? message.stagedExtensionHash);
      setCurrentUpdateReady({ version, hash });
    } else if (message.type === "trainer:update-cleared") {
      setCurrentUpdateReady(null);
    }
  };

  const handlePortDisconnect = (): void => {
    port = null;
    if (!active || reconnectTimer !== undefined) {
      return;
    }
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      if (active) {
        connectPort();
      }
    }, 1500);
  };

  const connectPort = (): void => {
    if (!active || port) {
      return;
    }
    const runtime = resolveRuntime();
    if (!runtime || typeof runtime.connect !== "function") {
      return;
    }
    try {
      const nextPort = runtime.connect({ name: "trainer-sidepanel" });
      port = nextPort;
      nextPort.onMessage?.addListener(handlePortMessage);
      nextPort.onDisconnect?.addListener(handlePortDisconnect);
      lastSentActivityKey = "";
      sendPanelActivity(latestUiActivity);
    } catch {
      port = null;
    }
  };

  const sendPanelActivity = (activity: SidePanelActivityState): void => {
    const key = `${activity.streaming ? 1 : 0}:${activity.hasDraft ? 1 : 0}:${activity.hidden ? 1 : 0}`;
    if (key === lastSentActivityKey) {
      return;
    }
    lastSentActivityKey = key;
    postToBackground({
      type: "trainer:panel-activity",
      streaming: activity.streaming,
      hasDraft: activity.hasDraft,
      hidden: activity.hidden,
    });
  };

  const reportStagedUpdateHint = (hint: StagedExtensionHint): void => {
    if (!hint.stagedExtensionVersion && !hint.stagedExtensionHash) {
      return;
    }
    postToBackground({
      type: "trainer:staged-update-hint",
      stagedExtensionVersion: hint.stagedExtensionVersion,
      stagedExtensionHash: hint.stagedExtensionHash,
    });
  };

  const applyUpdate = async (): Promise<void> => {
    await options.flushPersistedState().catch(() => undefined);
    setCurrentUpdateReady(null);
    postToBackground({ type: "trainer:apply-update" });
  };

  return {
    start() {
      if (active) {
        return;
      }
      active = true;
      activeBridgeApplyHandler = applyUpdate;
      activeBridgeActivityHandler = sendPanelActivity;
      connectPort();
    },
    stop() {
      active = false;
      if (activeBridgeApplyHandler === applyUpdate) {
        activeBridgeApplyHandler = null;
      }
      if (activeBridgeActivityHandler === sendPanelActivity) {
        activeBridgeActivityHandler = null;
      }
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
      if (port) {
        try {
          port.onMessage?.removeListener(handlePortMessage);
          port.onDisconnect?.removeListener(handlePortDisconnect);
          port.disconnect();
        } catch {
          // Ignore teardown errors when runtime already invalidated.
        }
        port = null;
      }
      lastSentActivityKey = "";
    },
    sendPanelActivity,
    reportStagedUpdateHint,
    applyUpdate,
  };
}
