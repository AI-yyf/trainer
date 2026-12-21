import type { BundleMarker, PanelActivitySnapshot, PendingUpdateNotice, SidecarStatus } from "../types/capture";
import {
  connectedUiPorts,
  hasHiddenIdleSidePanelOnly,
  hasSessionStorage,
  hasVisibleOrBusyUiPort,
  hydrateRuntimePanelActivities,
  persistRuntimePanelActivities,
  pruneRuntimePanelActivities,
  remainingHiddenIdleMs,
  runtimePanelActivities,
  runtimeSenderKey,
} from "./autoSyncActivity";
import { effectiveRuntimeMode } from "./pairingHelpers";
import { AUTO_SYNC_DEFERRED_ALARM, getTC } from "./state";
import {
  inspectPendingUnpackedUpdate,
  maybeAutoReloadUnpackedExtension,
  type UpdateCoordinatorHooks,
} from "./updateCoordinator";

export { hasHiddenIdleSidePanelOnly, hasVisibleOrBusyUiPort, hydrateRuntimePanelActivities };

const AUTO_SYNC_UI_PORT_NAMES = new Set(["trainer-sidepanel", "trainer-popup"]);
const AUTO_SYNC_DISCONNECT_GRACE_MS = 180;

let loadedMarkerMemory: BundleMarker | null = null;
let deferredReloadTimer: ReturnType<typeof setTimeout> | null = null;
let pendingUpdateNotice: PendingUpdateNotice | null = null;
let stopStreamRef: () => void = () => {};

export function setAutoSyncStreamStopper(stopper: () => void): void {
  stopStreamRef = stopper;
}

export function unrefIfPossible<T>(timer: T): T {
  if (timer && typeof timer === "object" && "unref" in timer && typeof (timer as { unref?: () => void }).unref === "function") {
    (timer as { unref: () => void }).unref();
  }
  return timer;
}

function clearDeferredReloadTimer(): void {
  if (deferredReloadTimer !== null) {
    clearTimeout(deferredReloadTimer);
    deferredReloadTimer = null;
  }
  if (typeof chrome !== "undefined" && chrome.alarms?.clear) {
    const res = chrome.alarms.clear(AUTO_SYNC_DEFERRED_ALARM);
    if (res && typeof res.catch === "function") void res.catch(() => undefined);
  }
}

export async function captureLoadedBundleMarker(options?: { force?: boolean }): Promise<BundleMarker> {
  const tc = getTC();
  const force = Boolean(options && options.force);
  const currentVersion = tc.extensionVersion();
  const storageKey = tc.STORAGE_KEYS.loadedBundleMarker;

  if (!force) {
    if (loadedMarkerMemory && loadedMarkerMemory.version === currentVersion && loadedMarkerMemory.contentHash) {
      return loadedMarkerMemory;
    }
    if (hasSessionStorage()) {
      try {
        const stored = await chrome.storage!.session!.get({ [storageKey]: null });
        const saved = stored && stored[storageKey];
        const savedRecord = saved && typeof saved === "object" ? (saved as Record<string, unknown>) : null;
        const savedVersion = savedRecord ? String(savedRecord.version || "").trim() : "";
        const savedHash = savedRecord ? String(savedRecord.contentHash || "").trim() : "";
        if (savedVersion === currentVersion && savedHash) {
          loadedMarkerMemory = { version: savedVersion, contentHash: savedHash };
          return loadedMarkerMemory;
        }
      } catch {
        /* fall through */
      }
    }
  }

  const marker = await tc.readOwnBundleMarker({ bypassCache: force });
  const normalized: BundleMarker = {
    version: String((marker && marker.version) || currentVersion || "").trim(),
    contentHash: String((marker && marker.contentHash) || "").trim(),
  };
  if (normalized.contentHash) {
    loadedMarkerMemory = normalized;
    if (hasSessionStorage()) {
      try {
        await chrome.storage!.session!.set({ [storageKey]: { ...normalized, capturedAt: Date.now() } });
      } catch {
        /* ignore in constrained harnesses */
      }
    }
  }
  return normalized;
}

export function notifyUiPortsUpdateState(
  pending: { pending: boolean; targetVersion?: string; targetHash?: string } | null,
): void {
  const next =
    pending && pending.pending
      ? { version: String(pending.targetVersion || "").trim(), hash: String(pending.targetHash || "").trim() }
      : null;
  pendingUpdateNotice = next;
  const payload = next
    ? { type: "trainer:update-ready", version: next.version, hash: next.hash }
    : { type: "trainer:update-cleared" };
  for (const port of connectedUiPorts.keys()) {
    try {
      port.postMessage(payload);
    } catch {
      /* closed port */
    }
  }
  if (next) {
    const waitMs = remainingHiddenIdleMs(Date.now());
    if (waitMs !== null) scheduleDeferredUpdateCheck(Math.max(50, waitMs));
  }
}

export function getUpdateCoordinatorHooks(): UpdateCoordinatorHooks {
  return {
    captureLoadedBundleMarker,
    hasVisibleOrBusyUiPort,
    hasHiddenIdleSidePanelOnly,
    notifyUiPortsUpdateState,
    stopBackgroundEventStream: () => stopStreamRef(),
  };
}

function scheduleDeferredUpdateCheck(delayMs: number): void {
  clearDeferredReloadTimer();
  if (!pendingUpdateNotice) return;
  const resolvedMs = Number.isFinite(delayMs) ? Math.max(50, delayMs) : AUTO_SYNC_DISCONNECT_GRACE_MS;
  if (typeof chrome !== "undefined" && chrome.alarms?.create && resolvedMs >= 5000) {
    try {
      chrome.alarms.create(AUTO_SYNC_DEFERRED_ALARM, { when: Date.now() + resolvedMs });
    } catch {
      /* ignore */
    }
  }
  deferredReloadTimer = unrefIfPossible(
    setTimeout(() => {
      deferredReloadTimer = null;
      void (async () => {
        if (!pendingUpdateNotice) return;
        if (hasVisibleOrBusyUiPort()) {
          const waitMs = remainingHiddenIdleMs(Date.now());
          if (waitMs !== null && waitMs > 0) scheduleDeferredUpdateCheck(Math.max(50, waitMs));
          return;
        }
        const cached = await getTC().loadStatusCache();
        if (cached && (cached.stagedExtensionVersion || cached.stagedExtensionHash)) {
          await maybeAutoReloadUnpackedExtension(cached, { deferIfUiOpen: true }, getUpdateCoordinatorHooks());
        }
      })();
    }, resolvedMs),
  );
}

export async function handleDeferredAutoSyncAlarm(): Promise<void> {
  await hydrateRuntimePanelActivities();
  await hydratePendingUpdateNotice();
  if (hasVisibleOrBusyUiPort()) {
    const waitMs = remainingHiddenIdleMs(Date.now());
    if (waitMs !== null && waitMs > 0) scheduleDeferredUpdateCheck(Math.max(50, waitMs));
    return;
  }
  const cached = await getTC().loadStatusCache();
  if (cached && (cached.stagedExtensionVersion || cached.stagedExtensionHash)) {
    await maybeAutoReloadUnpackedExtension(cached, { deferIfUiOpen: true }, getUpdateCoordinatorHooks());
  }
}

export async function handleStagedExtensionSignal(signal?: Record<string, unknown>) {
  const tc = getTC();
  const source = signal && typeof signal === "object" ? signal : {};
  const stagedVersion = String(
    source.stagedExtensionVersion || source.staged_extension_version || source.version || "",
  ).trim();
  const stagedHash = String(
    source.stagedExtensionHash || source.staged_extension_hash || source.contentHash || source.content_hash || "",
  ).trim();
  if (!stagedVersion && !stagedHash) return { reloaded: false, reason: "empty_signal" };
  const cached = await tc.loadStatusCache();
  const merged: SidecarStatus = tc.normalizeStatusPayload({
    ...cached,
    stagedExtensionVersion: stagedVersion || cached.stagedExtensionVersion || tc.extensionVersion(),
    stagedExtensionHash: stagedHash || cached.stagedExtensionHash || "",
  });
  await tc.saveStatusCache(merged);
  return await maybeAutoReloadUnpackedExtension(merged, { deferIfUiOpen: true }, getUpdateCoordinatorHooks());
}

function applyActivitySnapshot(state: PanelActivitySnapshot, message: Record<string, unknown>, now: number): void {
  if (typeof message.streaming === "boolean") state.streaming = message.streaming;
  if (typeof message.hasDraft === "boolean") state.hasDraft = message.hasDraft;
  if (typeof message.hidden === "boolean") state.hidden = message.hidden;
  state.updatedAt = now;
  if (!state.hidden || state.streaming || state.hasDraft) {
    state.hiddenSince = 0;
    clearDeferredReloadTimer();
    return;
  }
  if (!state.hiddenSince) state.hiddenSince = now;
  const waitMs = remainingHiddenIdleMs(now);
  if (waitMs !== null) {
    if (pendingUpdateNotice) scheduleDeferredUpdateCheck(Math.max(50, waitMs));
    else {
      void hydratePendingUpdateNotice().then((notice) => {
        const latestWait = notice ? remainingHiddenIdleMs(Date.now()) : null;
        if (latestWait !== null) scheduleDeferredUpdateCheck(Math.max(50, latestWait));
      });
    }
  }
}

export function recordRuntimePanelActivity(message?: Record<string, unknown>, sender?: ChromeMessageSender) {
  if (!message || typeof message !== "object") return { ok: false };
  const key = runtimeSenderKey(sender);
  const now = Date.now();
  const existing = runtimePanelActivities.get(key) || {
    name: "trainer-sidepanel",
    streaming: false,
    hasDraft: false,
    hidden: false,
    hiddenSince: 0,
    updatedAt: now,
  };
  runtimePanelActivities.set(key, existing);
  applyActivitySnapshot(existing, message, now);
  persistRuntimePanelActivities();
  return { ok: true };
}

export async function hydratePendingUpdateNotice(): Promise<PendingUpdateNotice | null> {
  if (pendingUpdateNotice) return pendingUpdateNotice;
  try {
    const cached = await getTC().loadStatusCache();
    if (!cached || (!cached.stagedExtensionVersion && !cached.stagedExtensionHash)) return null;
    const inspected = await inspectPendingUnpackedUpdate(cached, getUpdateCoordinatorHooks());
    if (inspected && inspected.pending) {
      pendingUpdateNotice = {
        version: String(inspected.targetVersion || "").trim(),
        hash: String(inspected.targetHash || "").trim(),
      };
    }
  } catch {
    /* ignore */
  }
  return pendingUpdateNotice;
}

export function registerAutoSyncPort(port: ChromePort): boolean {
  if (!port || !AUTO_SYNC_UI_PORT_NAMES.has(String(port.name || ""))) return false;
  let removed = false;
  if (port.sender) removed = runtimePanelActivities.delete(runtimeSenderKey(port.sender)) || removed;
  if (String(port.name) === "trainer-sidepanel") removed = runtimePanelActivities.delete("sidepanel") || removed;
  if (removed) persistRuntimePanelActivities();
  connectedUiPorts.set(port, {
    name: String(port.name),
    streaming: false,
    hasDraft: false,
    hidden: false,
    hiddenSince: 0,
    updatedAt: Date.now(),
  });
  clearDeferredReloadTimer();
  const postNotice = (notice: PendingUpdateNotice | null) => {
    if (!notice || !connectedUiPorts.has(port)) return;
    try {
      port.postMessage({ type: "trainer:update-ready", version: notice.version, hash: notice.hash });
    } catch {
      /* closed port */
    }
  };
  if (pendingUpdateNotice) postNotice(pendingUpdateNotice);
  else void hydratePendingUpdateNotice().then(postNotice);
  port.onMessage?.addListener((message) => {
    const type = message && message.type ? String(message.type) : "";
    if (type === "trainer:panel-activity") {
      const existing = connectedUiPorts.get(port);
      if (existing && message && typeof message === "object") applyActivitySnapshot(existing, message, Date.now());
    } else if (type === "trainer:staged-update-hint") {
      void handleStagedExtensionSignal(message);
    } else if (type === "trainer:apply-update" || type === "trainer:reload-extension") {
      void applyPendingExtensionUpdate();
    }
  });
  port.onDisconnect?.addListener(() => {
    connectedUiPorts.delete(port);
    let dropped = false;
    if (port.sender) dropped = runtimePanelActivities.delete(runtimeSenderKey(port.sender)) || dropped;
    if (String(port.name) === "trainer-sidepanel") dropped = runtimePanelActivities.delete("sidepanel") || dropped;
    if (dropped || pruneRuntimePanelActivities(Date.now())) persistRuntimePanelActivities();
    if (!hasVisibleOrBusyUiPort()) {
      void hydratePendingUpdateNotice().then((notice) => {
        if (notice && !hasVisibleOrBusyUiPort()) scheduleDeferredUpdateCheck(AUTO_SYNC_DISCONNECT_GRACE_MS);
      });
    }
  });
  return true;
}

export async function applyPendingExtensionUpdate() {
  const tc = getTC();
  let status = await tc.loadStatusCache();
  const auth = await tc.loadAuth();
  if (auth.credential && auth.baseUrl) {
    const fresh = await tc.fetchStatus(auth.baseUrl, auth.credential);
    if (fresh.ok && fresh.status && typeof fresh.status !== "number") {
      status = tc.normalizeStatusPayload({
        ...fresh.status,
        runtimeMode: effectiveRuntimeMode(auth, fresh.status),
      });
      await tc.saveStatusCache(status);
    }
  }
  const result = await maybeAutoReloadUnpackedExtension(status, { deferIfUiOpen: false }, getUpdateCoordinatorHooks());
  return {
    ok: Boolean(result && result.reloaded),
    reason: (result && result.reason) || "",
    targetVersion: (result && result.targetVersion) || "",
  };
}
