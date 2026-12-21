import type {
  AutoReloadAttempt,
  BootstrapPairSeed,
  BundleMarker,
  DraftQueueItem,
  HistoryEntry,
  PairedAuth,
  QueueItem,
  SidecarStatus,
} from "../types/capture";
import { BOOTSTRAP_PAIR_FILE, BUNDLE_VERSION_FILE, LIMITS, STORAGE_KEYS } from "./constants";
import { extensionVersion } from "./copy";
import { normalizeStatusPayload } from "./queueAndPayloads";
import { normalizeTargetDir } from "./urlAndKind";
import {
  normalizeBaseUrl,
  normalizePairSecret,
  parseBootstrapPairSeed,
} from "./versionAndDiscovery";

export async function loadAuth(): Promise<PairedAuth> {
  const stored = await chrome.storage!.local.get({
    [STORAGE_KEYS.baseUrl]: "",
    [STORAGE_KEYS.credential]: "",
    [STORAGE_KEYS.bindingSecret]: "",
    [STORAGE_KEYS.bindingSecrets]: {},
    [STORAGE_KEYS.workspaceId]: "",
    [STORAGE_KEYS.workspaceFocusAt]: 0,
  });
  const rawMap = stored[STORAGE_KEYS.bindingSecrets];
  return {
    baseUrl: normalizeBaseUrl(String(stored[STORAGE_KEYS.baseUrl] || "")),
    credential: String(stored[STORAGE_KEYS.credential] || "").trim(),
    bindingSecret: String(stored[STORAGE_KEYS.bindingSecret] || "").trim(),
    bindingSecrets:
      rawMap && typeof rawMap === "object" && !Array.isArray(rawMap)
        ? (rawMap as Record<string, string>)
        : {},
    workspaceId: String(stored[STORAGE_KEYS.workspaceId] || "").trim(),
    workspaceFocusAt: Number(stored[STORAGE_KEYS.workspaceFocusAt]) || 0,
  };
}

export async function saveAuth(
  baseUrl: string,
  credential: string,
  workspaceId?: string,
  workspaceFocusAt?: number,
  bindingSecret?: string,
): Promise<PairedAuth> {
  const normalized = normalizeBaseUrl(baseUrl);
  const token = String(credential || "").trim();
  if (!normalized || !token) return loadAuth();
  const updates: Record<string, unknown> = {
    [STORAGE_KEYS.baseUrl]: normalized,
    [STORAGE_KEYS.credential]: token,
  };
  if (workspaceId !== undefined) updates[STORAGE_KEYS.workspaceId] = String(workspaceId || "").trim();
  if (workspaceFocusAt !== undefined) updates[STORAGE_KEYS.workspaceFocusAt] = Number(workspaceFocusAt) || 0;
  if (bindingSecret) {
    const trimmed = String(bindingSecret).trim();
    const prev = await loadAuth().catch(() => ({ bindingSecrets: {} as Record<string, string> }));
    updates[STORAGE_KEYS.bindingSecret] = trimmed;
    updates[STORAGE_KEYS.bindingSecrets] = { ...(prev.bindingSecrets || {}), [normalized]: trimmed };
  }
  await chrome.storage!.local.set(updates);
  return loadAuth();
}

export async function clearAuth(): Promise<void> {
  await chrome.storage!.local.remove([
    STORAGE_KEYS.baseUrl,
    STORAGE_KEYS.credential,
    STORAGE_KEYS.bindingSecret,
    STORAGE_KEYS.bindingSecrets,
    STORAGE_KEYS.workspaceFocusAt,
    STORAGE_KEYS.connection,
    STORAGE_KEYS.statusCache,
    STORAGE_KEYS.notice,
  ]);
}

export async function clearStaleCredential(): Promise<void> {
  await chrome.storage!.local.remove([
    STORAGE_KEYS.credential,
    STORAGE_KEYS.connection,
    STORAGE_KEYS.statusCache,
    STORAGE_KEYS.notice,
  ]);
}

export async function loadHistory(): Promise<HistoryEntry[]> {
  const stored = await chrome.storage!.local.get({ [STORAGE_KEYS.history]: [] });
  const entries = stored[STORAGE_KEYS.history];
  return Array.isArray(entries) ? (entries as HistoryEntry[]) : [];
}

export async function recordHistory(entry: HistoryEntry, limit?: number): Promise<HistoryEntry[]> {
  const history = await loadHistory();
  const cap = Number.isFinite(limit) ? Math.max(1, Math.trunc(limit as number)) : LIMITS.historyStore;
  const next = [entry, ...history].slice(0, cap);
  await chrome.storage!.local.set({ [STORAGE_KEYS.history]: next });
  return next;
}

async function loadStoredArray<T>(key: string): Promise<T[]> {
  const stored = await chrome.storage!.local.get({ [key]: [] });
  return Array.isArray(stored[key]) ? (stored[key] as T[]) : [];
}

async function saveStoredArray<T>(key: string, items: T[]): Promise<void> {
  await chrome.storage!.local.set({ [key]: Array.isArray(items) ? items : [] });
}

async function loadStoredString(key: string, trim = false): Promise<string> {
  const stored = await chrome.storage!.local.get({ [key]: "" });
  const raw = String(stored[key] || "");
  return trim ? raw.trim() : raw;
}

async function saveStoredString(key: string, value: string, trim = false): Promise<string> {
  const raw = String(value || "");
  const normalized = trim ? raw.trim() : raw;
  await chrome.storage!.local.set({ [key]: normalized });
  return normalized;
}

export function loadQueue(): Promise<QueueItem[]> {
  return loadStoredArray<QueueItem>(STORAGE_KEYS.queue);
}

export function saveQueue(queue: QueueItem[]): Promise<void> {
  return saveStoredArray(STORAGE_KEYS.queue, queue);
}

export function loadDraftQueue(): Promise<DraftQueueItem[]> {
  return loadStoredArray<DraftQueueItem>(STORAGE_KEYS.draftQueue);
}

export function saveDraftQueue(queue: DraftQueueItem[]): Promise<void> {
  return saveStoredArray(STORAGE_KEYS.draftQueue, queue);
}

export function loadWorkspaceName(): Promise<string> {
  return loadStoredString(STORAGE_KEYS.workspaceName, true);
}

export function saveWorkspaceName(name: string): Promise<string> {
  return saveStoredString(STORAGE_KEYS.workspaceName, name, true);
}

export async function loadTargetDir(): Promise<string> {
  return normalizeTargetDir(await loadStoredString(STORAGE_KEYS.targetDir));
}

export async function loadConnection(): Promise<"ok" | "offline" | "unknown"> {
  const value = await loadStoredString(STORAGE_KEYS.connection);
  return value === "ok" || value === "offline" ? value : "unknown";
}

export function saveConnection(state: string): Promise<string> {
  return saveStoredString(STORAGE_KEYS.connection, state === "ok" || state === "offline" ? state : "unknown");
}

export async function loadStatusCache(): Promise<SidecarStatus> {
  const stored = await chrome.storage!.local.get({ [STORAGE_KEYS.statusCache]: null });
  return normalizeStatusPayload(stored[STORAGE_KEYS.statusCache]);
}

export async function saveStatusCache(status: SidecarStatus): Promise<void> {
  await chrome.storage!.local.set({ [STORAGE_KEYS.statusCache]: normalizeStatusPayload(status) });
}

export function loadNotice(): Promise<string> {
  return loadStoredString(STORAGE_KEYS.notice);
}

export function saveNotice(message: string): Promise<string> {
  return saveStoredString(STORAGE_KEYS.notice, message);
}

export function clearNotice(): Promise<string> {
  return saveStoredString(STORAGE_KEYS.notice, "");
}

export async function readBootstrapPairSeed(): Promise<BootstrapPairSeed | null> {
  try {
    if (typeof chrome === "undefined" || !chrome.runtime || typeof chrome.runtime.getURL !== "function") {
      return null;
    }
    const response = await fetch(chrome.runtime.getURL(BOOTSTRAP_PAIR_FILE), { cache: "no-store" });
    if (!response.ok) return null;
    const parsed = parseBootstrapPairSeed(await response.json(), Date.now());
    if (!parsed) return null;
    const stored = await chrome.storage!.local.get({ [STORAGE_KEYS.consumedBootstrapCode]: "" });
    if (String(stored[STORAGE_KEYS.consumedBootstrapCode] || "").trim() === parsed.code) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function markBootstrapSeedConsumed(code: string): Promise<void> {
  const normalized = normalizePairSecret(code);
  if (!normalized) return;
  await chrome.storage!.local.set({ [STORAGE_KEYS.consumedBootstrapCode]: normalized });
}

let ownBundleMarkerCache: BundleMarker | null = null;

export async function readOwnBundleMarker(options?: { bypassCache?: boolean }): Promise<BundleMarker> {
  if (ownBundleMarkerCache && !(options && options.bypassCache)) return ownBundleMarkerCache;
  const fallback: BundleMarker = { version: extensionVersion(), contentHash: "" };
  try {
    if (
      typeof chrome === "undefined" ||
      !chrome.runtime ||
      typeof chrome.runtime.getURL !== "function" ||
      typeof fetch !== "function"
    ) {
      return fallback;
    }
    const response = await fetch(chrome.runtime.getURL(BUNDLE_VERSION_FILE), { cache: "no-store" });
    if (!response || !response.ok) return fallback;
    const parsed = (await response.json()) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return fallback;
    ownBundleMarkerCache = {
      version: String(parsed.version || fallback.version || "").trim(),
      contentHash: String(parsed.contentHash || "").trim(),
    };
    return ownBundleMarkerCache;
  } catch {
    return fallback;
  }
}

export async function getExtensionInstallType(): Promise<string> {
  try {
    if (
      typeof chrome === "undefined" ||
      !chrome.management ||
      typeof chrome.management.getSelf !== "function"
    ) {
      return "";
    }
    const info = await new Promise<{ installType?: string } | null>((resolve) => {
      try {
        let settled = false;
        const finish = (value?: { installType?: string } | null) => {
          if (settled) return;
          settled = true;
          resolve(value || null);
        };
        const maybePromise = chrome.management!.getSelf!(finish);
        if (maybePromise && typeof maybePromise.then === "function") {
          maybePromise.then(finish, () => finish(null));
        }
      } catch {
        resolve(null);
      }
    });
    return String((info && info.installType) || "").trim();
  } catch {
    return "";
  }
}

export async function loadAutoReloadAttempt(): Promise<AutoReloadAttempt | null> {
  try {
    const stored = await chrome.storage!.local.get({ [STORAGE_KEYS.autoReloadAttempt]: null });
    const value = stored[STORAGE_KEYS.autoReloadAttempt];
    return value && typeof value === "object" ? (value as AutoReloadAttempt) : null;
  } catch {
    return null;
  }
}

export async function saveAutoReloadAttempt(attempt: AutoReloadAttempt | null): Promise<boolean> {
  try {
    await chrome.storage!.local.set({ [STORAGE_KEYS.autoReloadAttempt]: attempt || null });
    return true;
  } catch {
    return false;
  }
}

export async function clearAutoReloadAttempt(): Promise<void> {
  try {
    await chrome.storage!.local.remove(STORAGE_KEYS.autoReloadAttempt);
  } catch {
    /* ignore */
  }
}
