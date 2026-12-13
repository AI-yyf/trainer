'use strict';

/**
 * Real-time unconscious auto-sync controller for unpacked Trainer Capture installs.
 *
 * Bridges four signals into one safe-boundary reload state machine:
 *   1. True loaded bundle hash captured in `chrome.storage.session` (survives MV3
 *      SW idle restarts; automatically wiped by Chrome on `chrome.runtime.reload()`
 *      and browser restart so same-version hash updates never read overwritten disk
 *      markers or loop on stale storage).
 *   2. Live SSE watcher on `/browser/chat/events/stream` while paired & awake.
 *   3. `chrome.runtime.onConnect` UI port registry (`trainer-sidepanel`, `trainer-popup`)
 *      with activity state (`streaming`, `hasDraft`, `hidden`) — never closes a visible
 *      Side Panel/popup silently; reloads immediately once UI disconnects or goes hidden+idle.
 *   4. Throttled `chrome.windows.onFocusChanged` + 30s `chrome.alarms` fallbacks.
 */

const AUTO_SYNC_UI_PORT_NAMES = new Set(['trainer-sidepanel', 'trainer-popup']);
const AUTO_SYNC_FOCUS_THROTTLE_MS = 8000;
const AUTO_SYNC_DISCONNECT_GRACE_MS = 180;
const AUTO_SYNC_SSE_BACKOFF_BASE_MS = 2000;
const AUTO_SYNC_SSE_BACKOFF_MAX_MS = 30000;

let loadedMarkerMemory = null;
let bgEventStreamAbort = null;
let bgEventStreamKey = '';
let bgEventStreamReconnectTimer = null;
let bgEventStreamBackoffMs = AUTO_SYNC_SSE_BACKOFF_BASE_MS;
let deferredReloadTimer = null;
let lastWindowFocusCheckAt = 0;
let pendingUpdateNotice = null;
const connectedUiPorts = new Map();

function unrefIfPossible(timer) {
  if (timer && typeof timer.unref === 'function') timer.unref();
  return timer;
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

function hasVisibleOrBusyUiPort() {
  for (const state of connectedUiPorts.values()) {
    if (!state.hidden || state.streaming || state.hasDraft) return true;
  }
  return false;
}

function hasHiddenIdleSidePanelOnly() {
  return connectedUiPorts.size > 0 && !hasVisibleOrBusyUiPort();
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
}

function scheduleDeferredUpdateCheck(delayMs) {
  if (deferredReloadTimer !== null) {
    clearTimeout(deferredReloadTimer);
    deferredReloadTimer = null;
  }
  if (!pendingUpdateNotice) return;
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
    }, Number.isFinite(delayMs) ? delayMs : AUTO_SYNC_DISCONNECT_GRACE_MS)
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

function updatePortActivity(port, message) {
  const existing = connectedUiPorts.get(port);
  if (!existing || !message || typeof message !== 'object') return;
  if (typeof message.streaming === 'boolean') existing.streaming = message.streaming;
  if (typeof message.hasDraft === 'boolean') existing.hasDraft = message.hasDraft;
  if (typeof message.hidden === 'boolean') existing.hidden = message.hidden;
  existing.updatedAt = Date.now();
  if (pendingUpdateNotice && !hasVisibleOrBusyUiPort()) {
    scheduleDeferredUpdateCheck(AUTO_SYNC_DISCONNECT_GRACE_MS);
  }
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
  connectedUiPorts.set(port, {
    name: String(port.name),
    streaming: false,
    hasDraft: false,
    hidden: false,
    updatedAt: Date.now()
  });
  if (deferredReloadTimer !== null) {
    clearTimeout(deferredReloadTimer);
    deferredReloadTimer = null;
  }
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

function stopBackgroundEventStream() {
  if (bgEventStreamReconnectTimer !== null) {
    clearTimeout(bgEventStreamReconnectTimer);
    bgEventStreamReconnectTimer = null;
  }
  if (bgEventStreamAbort) {
    const controller = bgEventStreamAbort;
    bgEventStreamAbort = null;
    try {
      controller.abort();
    } catch (_error) {
      // Ignore abort errors.
    }
  }
  bgEventStreamKey = '';
}

function scheduleBackgroundEventStreamReconnect(expectedKey) {
  if (bgEventStreamReconnectTimer !== null || !expectedKey) return;
  const delay = bgEventStreamBackoffMs;
  bgEventStreamBackoffMs = Math.min(bgEventStreamBackoffMs * 2, AUTO_SYNC_SSE_BACKOFF_MAX_MS);
  bgEventStreamReconnectTimer = unrefIfPossible(
    setTimeout(() => {
      bgEventStreamReconnectTimer = null;
      void ensureBackgroundEventStream();
    }, delay)
  );
}

function parseSseDataPayload(frameText) {
  const dataLines = [];
  for (const rawLine of String(frameText || '').split(/\r?\n/)) {
    if (rawLine.startsWith('data:')) dataLines.push(rawLine.slice(5).trimStart());
  }
  if (!dataLines.length) return null;
  try {
    const parsed = JSON.parse(dataLines.join('\n'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_error) {
    return null;
  }
}

async function consumeBackgroundSseFrame(frameText) {
  const payload = parseSseDataPayload(frameText);
  if (!payload || (payload.type !== 'snapshot' && payload.kind !== 'staged_extension_updated')) return;
  const stagedVersion = String(payload.staged_extension_version || '').trim();
  const stagedHash = String(payload.staged_extension_hash || '').trim();
  if (stagedVersion || stagedHash) {
    await handleStagedExtensionSignal({
      stagedExtensionVersion: stagedVersion,
      stagedExtensionHash: stagedHash
    });
  }
}

async function ensureBackgroundEventStream(options) {
  if (
    autoReloadInFlight ||
    typeof fetch !== 'function' ||
    typeof AbortController !== 'function' ||
    typeof TextDecoder !== 'function' ||
    typeof chrome === 'undefined' ||
    !chrome.runtime?.onConnect
  ) {
    return;
  }
  const auth = await TrainerCapture.loadAuth();
  if (!auth.baseUrl || !auth.credential) {
    stopBackgroundEventStream();
    return;
  }
  const key = `${auth.baseUrl}|${auth.workspaceId}|${auth.credential}`;
  if (!(options && options.forceRestart) && bgEventStreamAbort && bgEventStreamKey === key) return;
  stopBackgroundEventStream();
  const controller = new AbortController();
  bgEventStreamAbort = controller;
  bgEventStreamKey = key;

  void (async () => {
    let shouldReconnect = false;
    try {
      const response = await fetch(`${auth.baseUrl}${TrainerCapture.API.chatEventsStream}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${auth.credential}`, Accept: 'text/event-stream' },
        cache: 'no-store',
        signal: controller.signal
      });
      if (!response || response.status === 401 || response.status === 403 || response.status === 404) return;
      if (!response.ok || !response.body || typeof response.body.getReader !== 'function') {
        shouldReconnect = response.status >= 500;
        return;
      }
      bgEventStreamBackoffMs = AUTO_SYNC_SSE_BACKOFF_BASE_MS;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (!controller.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) {
          shouldReconnect = !controller.signal.aborted;
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.search(/\r?\n\r?\n/);
        while (boundary !== -1) {
          const frame = buffer.slice(0, boundary);
          const sepLen = buffer.slice(boundary).startsWith('\r\n\r\n') ? 4 : 2;
          buffer = buffer.slice(boundary + sepLen);
          await consumeBackgroundSseFrame(frame);
          boundary = buffer.search(/\r?\n\r?\n/);
        }
      }
    } catch (_error) {
      shouldReconnect = !controller.signal.aborted;
    } finally {
      if (bgEventStreamAbort === controller) {
        bgEventStreamAbort = null;
        bgEventStreamKey = '';
        if (shouldReconnect && !controller.signal.aborted) scheduleBackgroundEventStreamReconnect(key);
      }
    }
  })();
}

function handleBrowserWindowFocused(windowId) {
  if (typeof chrome !== 'undefined' && chrome.windows && windowId === chrome.windows.WINDOW_ID_NONE) return;
  const now = Date.now();
  if (now - lastWindowFocusCheckAt < AUTO_SYNC_FOCUS_THROTTLE_MS) return;
  lastWindowFocusCheckAt = now;
  void ensureBackgroundEventStream();
  void pollStagedExtensionUpdate();
}
