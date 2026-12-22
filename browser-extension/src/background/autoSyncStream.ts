import {
  recordAuthRejected,
  recordAuthSucceeded,
  shouldSkipDeadCredential,
  shouldTriggerRePairForDeadCredential,
  syncBrowserHomeHash,
} from "./authBackoff";
import { getUpdateCoordinatorHooks, handleStagedExtensionSignal, unrefIfPossible } from "./autoSync";
import { bgState, getTC } from "./state";
import { pollStagedExtensionUpdate } from "./updateCoordinator";

const AUTO_SYNC_FOCUS_THROTTLE_MS = 8000;
const AUTO_SYNC_SSE_BACKOFF_BASE_MS = 2000;
const AUTO_SYNC_SSE_BACKOFF_MAX_MS = 30000;

let bgEventStreamAbort: AbortController | null = null;
let bgEventStreamKey = "";
let bgEventStreamReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let bgEventStreamBackoffMs = AUTO_SYNC_SSE_BACKOFF_BASE_MS;
let lastWindowFocusCheckAt = 0;

export function stopBackgroundEventStream(): void {
  if (bgEventStreamReconnectTimer !== null) {
    clearTimeout(bgEventStreamReconnectTimer);
    bgEventStreamReconnectTimer = null;
  }
  if (bgEventStreamAbort) {
    const controller = bgEventStreamAbort;
    bgEventStreamAbort = null;
    try {
      controller.abort();
    } catch {
      /* ignore */
    }
  }
  bgEventStreamKey = "";
}

function scheduleBackgroundEventStreamReconnect(expectedKey: string): void {
  if (bgEventStreamReconnectTimer !== null || !expectedKey) return;
  const delay = bgEventStreamBackoffMs;
  bgEventStreamBackoffMs = Math.min(bgEventStreamBackoffMs * 2, AUTO_SYNC_SSE_BACKOFF_MAX_MS);
  bgEventStreamReconnectTimer = unrefIfPossible(
    setTimeout(() => {
      bgEventStreamReconnectTimer = null;
      void ensureBackgroundEventStream();
    }, delay),
  );
}

function parseSseDataPayload(frameText: string): Record<string, unknown> | null {
  const dataLines: string[] = [];
  for (const rawLine of String(frameText || "").split(/\r?\n/)) {
    if (rawLine.startsWith("data:")) dataLines.push(rawLine.slice(5).trimStart());
  }
  if (!dataLines.length) return null;
  try {
    const parsed = JSON.parse(dataLines.join("\n")) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function consumeBackgroundSseFrame(frameText: string): Promise<void> {
  const payload = parseSseDataPayload(frameText);
  if (!payload || (payload.type !== "snapshot" && payload.kind !== "staged_extension_updated")) return;
  const stagedVersion = String(payload.staged_extension_version || "").trim();
  const stagedHash = String(payload.staged_extension_hash || "").trim();
  if (stagedVersion || stagedHash) {
    await handleStagedExtensionSignal({
      stagedExtensionVersion: stagedVersion,
      stagedExtensionHash: stagedHash,
    });
  }
}

export async function ensureBackgroundEventStream(options?: { forceRestart?: boolean }): Promise<void> {
  const tc = getTC();
  if (
    bgState.autoReloadInFlight ||
    typeof fetch !== "function" ||
    typeof AbortController !== "function" ||
    typeof TextDecoder !== "function" ||
    typeof chrome === "undefined" ||
    !chrome.runtime?.onConnect
  ) {
    return;
  }
  const auth = await tc.loadAuth();
  if (!auth.baseUrl || !auth.credential) {
    stopBackgroundEventStream();
    return;
  }
  const home = await tc.readBrowserHome?.().catch(() => null);
  if (home) {
    syncBrowserHomeHash(JSON.stringify(home));
  }
  if (shouldSkipDeadCredential(auth.baseUrl, auth.credential)) {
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
      const response = await fetch(`${auth.baseUrl}${tc.API.chatEventsStream}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${auth.credential}`, Accept: "text/event-stream" },
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response || response.status === 401 || response.status === 403) {
        recordAuthRejected(auth.baseUrl, auth.credential);
        if (shouldTriggerRePairForDeadCredential(auth.baseUrl, auth.credential)) {
          const { ensureAutoPair } = await import("./autoPair");
          void ensureAutoPair({ forceRePair: true, staleCredential: auth.credential });
        }
        return;
      }
      if (response.status === 404) return;
      if (!response.ok || !response.body || typeof response.body.getReader !== "function") {
        shouldReconnect = response.status >= 500;
        return;
      }
      recordAuthSucceeded(auth.baseUrl, auth.credential);
      bgEventStreamBackoffMs = AUTO_SYNC_SSE_BACKOFF_BASE_MS;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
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
          const sepLen = buffer.slice(boundary).startsWith("\r\n\r\n") ? 4 : 2;
          buffer = buffer.slice(boundary + sepLen);
          await consumeBackgroundSseFrame(frame);
          boundary = buffer.search(/\r?\n\r?\n/);
        }
      }
    } catch {
      shouldReconnect = !controller.signal.aborted;
    } finally {
      if (bgEventStreamAbort === controller) {
        bgEventStreamAbort = null;
        bgEventStreamKey = "";
        if (shouldReconnect && !controller.signal.aborted) scheduleBackgroundEventStreamReconnect(key);
      }
    }
  })();
}

export function handleBrowserWindowFocused(windowId: number): void {
  if (typeof chrome !== "undefined" && chrome.windows && windowId === chrome.windows.WINDOW_ID_NONE) return;
  const now = Date.now();
  if (now - lastWindowFocusCheckAt < AUTO_SYNC_FOCUS_THROTTLE_MS) return;
  lastWindowFocusCheckAt = now;
  void ensureBackgroundEventStream();
  void pollStagedExtensionUpdate(getUpdateCoordinatorHooks());
}
