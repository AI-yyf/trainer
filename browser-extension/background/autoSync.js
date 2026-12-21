'use strict';

/**
 * Real-time unconscious auto-sync controller for unpacked Trainer Capture installs.
 * Locks the loaded hash in `chrome.storage.session`, watches `/browser/chat/events/stream`
 * SSE, tracks UI ports + `runtime.sendMessage` panel activity (180ms reload on port
 * disconnect; 60s continuous hidden+idle window so tab switches never kill the Side Panel),
 * and pairs with throttled window-focus + 30s alarm fallbacks.
 */

const AUTO_SYNC_UI_PORT_NAMES = new Set(['trainer-sidepanel', 'trainer-popup']);
const AUTO_SYNC_DISCONNECT_GRACE_MS = 180;
const AUTO_SYNC_HIDDEN_IDLE_MS = 60000;
const AUTO_SYNC_RUNTIME_ACTIVITY_TTL_MS = 90000;
const AUTO_SYNC_RUNTIME_STREAMING_TTL_MS = 300000;

let loadedMarkerMemory = null;
let deferredReloadTimer = null;
let pendingUpdateNotice = null;
const connectedUiPorts = new Map();
const runtimePanelActivities = new Map();

function hiddenIdleWindowMs() {
  const override = typeof self !== 'undefined' ? Number(self.__TRAINER_AUTO_SYNC_HIDDEN_IDLE_MS) : NaN;
  return Number.isFinite(override) && override > 0 ? override : AUTO_SYNC_HIDDEN_IDLE_MS;
}

function unrefIfPossible(timer) {
  if (timer && typeof timer.unref === 'function') timer.unref();
  return timer;
}

const AUTO_SYNC_DEFERRED_ALARM = 'trainer-auto-sync-deferred';

function clearDeferredReloadTimer() {
  if (deferredReloadTimer !== null) {
    clearTimeout(deferredReloadTimer);
    deferredReloadTimer = null;
  }
  if (typeof chrome !== 'undefined' && chrome.alarms?.clear) {
    void chrome.alarms.clear(AUTO_SYNC_DEFERRED_ALARM).catch?.(() => undefined);
  }
}

function hasSessionStorage() {
  return Boolean(
    typeof chrome !== 'undefined' &&
      chrome.storage?.session &&
      typeof chrome.storage.session.get === 'function' &&
      typeof chrome.storage.session.set === 'function'
  );
}

/**
 * Capture the bundle marker Chrome actually loaded into this runtime.
 * `chrome.storage.session` survives MV3 SW idle restarts and is automatically
 * cleared by Chrome on `chrome.runtime.reload()`.
 */
async function captureLoadedBundleMarker(options) {
  const force = Boolean(options && options.force);
  const currentVersion = TrainerCapture.extensionVersion();
  const storageKey = TrainerCapture.STORAGE_KEYS.loadedBundleMarker;

  if (!force) {
    if (loadedMarkerMemory && loadedMarkerMemory.version === currentVersion && loadedMarkerMemory.contentHash) {
      return loadedMarkerMemory;
    }
    if (hasSessionStorage()) {
      try {
        const stored = await chrome.storage.session.get({ [storageKey]: null });
        const saved = stored && stored[storageKey];
        const savedVersion = saved && typeof saved === 'object' ? String(saved.version || '').trim() : '';
        const savedHash = saved && typeof saved === 'object' ? String(saved.contentHash || '').trim() : '';
        if (savedVersion === currentVersion && savedHash) {
          loadedMarkerMemory = { version: savedVersion, contentHash: savedHash };
          return loadedMarkerMemory;
        }
      } catch (_error) {
        // Fall through to reading our own bundle marker directly.
      }
    }
  }

  const marker = await TrainerCapture.readOwnBundleMarker({ bypassCache: force });
  const normalized = {
    version: String((marker && marker.version) || currentVersion || '').trim(),
    contentHash: String((marker && marker.contentHash) || '').trim()
  };
  if (normalized.contentHash) {
    loadedMarkerMemory = normalized;
    if (hasSessionStorage()) {
      try {
        await chrome.storage.session.set({ [storageKey]: { ...normalized, capturedAt: Date.now() } });
      } catch (_error) {
        // Ignore session storage errors in constrained test harnesses.
      }
    }
  }
  return normalized;
}

function pruneRuntimePanelActivities(now) {
  for (const [key, state] of runtimePanelActivities.entries()) {
    const ttl = state.streaming ? AUTO_SYNC_RUNTIME_STREAMING_TTL_MS : AUTO_SYNC_RUNTIME_ACTIVITY_TTL_MS;
    if (now - state.updatedAt > ttl) runtimePanelActivities.delete(key);
  }
}

function isActivityBlockingReload(state, now) {
  if (!state.hidden || state.streaming || state.hasDraft) return true;
  if (!state.hiddenSince) return true;
  return now - state.hiddenSince < hiddenIdleWindowMs();
}

function remainingHiddenIdleMs(now) {
  pruneRuntimePanelActivities(now);
  let maxRemaining = 0;
  let sawHiddenIdle = false;
  for (const state of [...connectedUiPorts.values(), ...runtimePanelActivities.values()]) {
    if (state.name === 'trainer-popup' || !state.hidden || state.streaming || state.hasDraft || !state.hiddenSince) {
      return null;
    }
    sawHiddenIdle = true;
    const rem = Math.max(0, hiddenIdleWindowMs() - (now - state.hiddenSince));
    if (rem > maxRemaining) maxRemaining = rem;
  }
  return sawHiddenIdle ? maxRemaining : null;
}

function hasVisibleOrBusyUiPort(now = Date.now()) {
  pruneRuntimePanelActivities(now);
  for (const state of connectedUiPorts.values()) {
    if (isActivityBlockingReload(state, now)) return true;
  }
  for (const state of runtimePanelActivities.values()) {
    if (isActivityBlockingReload(state, now)) return true;
  }
  return false;
}

function hasHiddenIdleSidePanelOnly(now = Date.now()) {
  pruneRuntimePanelActivities(now);
  let sawPanel = false;
  for (const state of connectedUiPorts.values()) {
    if (state.name === 'trainer-popup' || isActivityBlockingReload(state, now)) return false;
    sawPanel = true;
  }
  for (const state of runtimePanelActivities.values()) {
    if (isActivityBlockingReload(state, now)) return false;
    sawPanel = true;
  }
  return sawPanel;
}

function notifyUiPortsUpdateState(pending) {
  const next =
    pending && pending.pending
      ? { version: String(pending.targetVersion || '').trim(), hash: String(pending.targetHash || '').trim() }
      : null;
  pendingUpdateNotice = next;
  const payload = next
    ? { type: 'trainer:update-ready', version: next.version, hash: next.hash }
    : { type: 'trainer:update-cleared' };
  for (const port of connectedUiPorts.keys()) {
    try {
      port.postMessage(payload);
    } catch (_error) {
      // Port already closed; onDisconnect cleans it up.
    }
  }
  if (next) {
    const waitMs = remainingHiddenIdleMs(Date.now());
    if (waitMs !== null) scheduleDeferredUpdateCheck(Math.max(50, waitMs));
  }
}

function scheduleDeferredUpdateCheck(delayMs) {
  clearDeferredReloadTimer();
  if (!pendingUpdateNotice) return;
  const resolvedMs = Number.isFinite(delayMs) ? Math.max(50, delayMs) : AUTO_SYNC_DISCONNECT_GRACE_MS;
  if (typeof chrome !== 'undefined' && chrome.alarms?.create && resolvedMs >= 5000) {
    try {
      chrome.alarms.create(AUTO_SYNC_DEFERRED_ALARM, { when: Date.now() + resolvedMs });
    } catch (_error) {
      // Ignore alarms API errors in constrained test harnesses.
    }
  }
  deferredReloadTimer = unrefIfPossible(
    setTimeout(() => {
      deferredReloadTimer = null;
      void (async () => {
        if (!pendingUpdateNotice || hasVisibleOrBusyUiPort()) return;
        const cached = await TrainerCapture.loadStatusCache();
        if (cached && (cached.stagedExtensionVersion || cached.stagedExtensionHash)) {
          await maybeAutoReloadUnpackedExtension(cached, { deferIfUiOpen: true });
        }
      })();
    }, resolvedMs)
  );
}

async function handleStagedExtensionSignal(signal) {
  const source = signal && typeof signal === 'object' ? signal : {};
  const stagedVersion = String(
    source.stagedExtensionVersion || source.staged_extension_version || source.version || ''
  ).trim();
  const stagedHash = String(
    source.stagedExtensionHash || source.staged_extension_hash || source.contentHash || source.content_hash || ''
  ).trim();
  if (!stagedVersion && !stagedHash) return { reloaded: false, reason: 'empty_signal' };
  const cached = await TrainerCapture.loadStatusCache();
  const merged = TrainerCapture.normalizeStatusPayload({
    ...cached,
    stagedExtensionVersion: stagedVersion || cached.stagedExtensionVersion || TrainerCapture.extensionVersion(),
    stagedExtensionHash: stagedHash || cached.stagedExtensionHash || ''
  });
  await TrainerCapture.saveStatusCache(merged);
  return await maybeAutoReloadUnpackedExtension(merged, { deferIfUiOpen: true });
}

function applyActivitySnapshot(state, message, now) {
  if (typeof message.streaming === 'boolean') state.streaming = message.streaming;
  if (typeof message.hasDraft === 'boolean') state.hasDraft = message.hasDraft;
  if (typeof message.hidden === 'boolean') state.hidden = message.hidden;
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
    else void hydratePendingUpdateNotice().then((notice) => {
      const latestWait = notice ? remainingHiddenIdleMs(Date.now()) : null;
      if (latestWait !== null) scheduleDeferredUpdateCheck(Math.max(50, latestWait));
    });
  }
}

function updatePortActivity(port, message) {
  const existing = connectedUiPorts.get(port);
  if (!existing || !message || typeof message !== 'object') return;
  applyActivitySnapshot(existing, message, Date.now());
}

function runtimeSenderKey(sender) {
  return String(
    sender?.documentId || sender?.url || (sender?.tab?.id !== undefined ? `tab:${sender.tab.id}` : 'sidepanel')
  );
}

function recordRuntimePanelActivity(message, sender) {
  if (!message || typeof message !== 'object') return { ok: false };
  const key = runtimeSenderKey(sender);
  const now = Date.now();
  const existing = runtimePanelActivities.get(key) || {
    name: 'trainer-sidepanel',
    streaming: false,
    hasDraft: false,
    hidden: false,
    hiddenSince: 0,
    updatedAt: now
  };
  runtimePanelActivities.set(key, existing);
  applyActivitySnapshot(existing, message, now);
  return { ok: true };
}

async function hydratePendingUpdateNotice() {
  if (pendingUpdateNotice) return pendingUpdateNotice;
  try {
    const cached = await TrainerCapture.loadStatusCache();
    if (!cached || (!cached.stagedExtensionVersion && !cached.stagedExtensionHash)) return null;
    const inspected = await inspectPendingUnpackedUpdate(cached);
    if (inspected && inspected.pending) {
      pendingUpdateNotice = {
        version: String(inspected.targetVersion || '').trim(),
        hash: String(inspected.targetHash || '').trim()
      };
    }
  } catch (_error) {
    // Ignore transient storage errors.
  }
  return pendingUpdateNotice;
}

function registerAutoSyncPort(port) {
  if (!port || !AUTO_SYNC_UI_PORT_NAMES.has(String(port.name || ''))) return false;
  if (port.sender) runtimePanelActivities.delete(runtimeSenderKey(port.sender));
  if (String(port.name) === 'trainer-sidepanel') runtimePanelActivities.delete('sidepanel');
  connectedUiPorts.set(port, {
    name: String(port.name),
    streaming: false,
    hasDraft: false,
    hidden: false,
    hiddenSince: 0,
    updatedAt: Date.now()
  });
  clearDeferredReloadTimer();
  const postNotice = (notice) => {
    if (!notice || !connectedUiPorts.has(port)) return;
    try {
      port.postMessage({ type: 'trainer:update-ready', version: notice.version, hash: notice.hash });
    } catch (_error) {
      // Ignore closed port.
    }
  };
  if (pendingUpdateNotice) postNotice(pendingUpdateNotice);
  else void hydratePendingUpdateNotice().then(postNotice);
  port.onMessage?.addListener((message) => {
    const type = message && message.type ? String(message.type) : '';
    if (type === 'trainer:panel-activity') updatePortActivity(port, message);
    else if (type === 'trainer:staged-update-hint') void handleStagedExtensionSignal(message);
    else if (type === 'trainer:apply-update' || type === 'trainer:reload-extension') {
      void applyPendingExtensionUpdate();
    }
  });
  port.onDisconnect?.addListener(() => {
    connectedUiPorts.delete(port);
    if (port.sender) runtimePanelActivities.delete(runtimeSenderKey(port.sender));
    if (String(port.name) === 'trainer-sidepanel') runtimePanelActivities.delete('sidepanel');
    pruneRuntimePanelActivities(Date.now());
    if (!hasVisibleOrBusyUiPort()) {
      void hydratePendingUpdateNotice().then((notice) => {
        if (notice && !hasVisibleOrBusyUiPort()) scheduleDeferredUpdateCheck(AUTO_SYNC_DISCONNECT_GRACE_MS);
      });
    }
  });
  return true;
}

async function applyPendingExtensionUpdate() {
  let status = await TrainerCapture.loadStatusCache();
  const auth = await TrainerCapture.loadAuth();
  if (auth.credential && auth.baseUrl) {
    const fresh = await TrainerCapture.fetchStatus(auth.baseUrl, auth.credential);
    if (fresh.ok && fresh.status) {
      status = TrainerCapture.normalizeStatusPayload({
        ...fresh.status,
        runtimeMode: effectiveRuntimeMode(auth, fresh.status)
      });
      await TrainerCapture.saveStatusCache(status);
    }
  }
  const result = await maybeAutoReloadUnpackedExtension(status, { deferIfUiOpen: false });
  return {
    ok: Boolean(result && result.reloaded),
    reason: (result && result.reason) || '',
    targetVersion: (result && result.targetVersion) || ''
  };
}
