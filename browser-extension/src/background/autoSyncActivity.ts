import type { PanelActivitySnapshot } from "../types/capture";
import { getTC } from "./state";

const AUTO_SYNC_HIDDEN_IDLE_MS = 60000;
const AUTO_SYNC_RUNTIME_ACTIVITY_TTL_MS = 90000;
const AUTO_SYNC_RUNTIME_STREAMING_TTL_MS = 300000;

export const connectedUiPorts = new Map<ChromePort, PanelActivitySnapshot>();
export const runtimePanelActivities = new Map<string, PanelActivitySnapshot>();

export function hiddenIdleWindowMs(): number {
  const override = typeof self !== "undefined" ? Number(self.__TRAINER_AUTO_SYNC_HIDDEN_IDLE_MS) : NaN;
  return Number.isFinite(override) && override > 0 ? override : AUTO_SYNC_HIDDEN_IDLE_MS;
}

export function hasSessionStorage(): boolean {
  return Boolean(
    typeof chrome !== "undefined" &&
      chrome.storage?.session &&
      typeof chrome.storage.session.get === "function" &&
      typeof chrome.storage.session.set === "function",
  );
}

export function pruneRuntimePanelActivities(now: number): boolean {
  let changed = false;
  for (const [key, state] of runtimePanelActivities.entries()) {
    const ttl = state.streaming ? AUTO_SYNC_RUNTIME_STREAMING_TTL_MS : AUTO_SYNC_RUNTIME_ACTIVITY_TTL_MS;
    if (now - state.updatedAt > ttl) {
      runtimePanelActivities.delete(key);
      changed = true;
    }
  }
  return changed;
}

/**
 * Persist `runtimePanelActivities` to `chrome.storage.session` so MV3 service
 * worker sleep/wake cycles retain streaming/draft reload guards while Chrome
 * still clears session storage automatically on `chrome.runtime.reload()`.
 */
export function persistRuntimePanelActivities(): void {
  if (!hasSessionStorage()) return;
  const key = getTC().STORAGE_KEYS.runtimePanelActivities;
  const snapshot: Record<string, PanelActivitySnapshot> = {};
  for (const [entryKey, entry] of runtimePanelActivities.entries()) {
    snapshot[entryKey] = { ...entry };
  }
  void chrome.storage!.session!.set({ [key]: snapshot }).catch(() => undefined);
}

export async function hydrateRuntimePanelActivities(): Promise<void> {
  if (!hasSessionStorage()) return;
  try {
    const storageKey = getTC().STORAGE_KEYS.runtimePanelActivities;
    const stored = await chrome.storage!.session!.get({ [storageKey]: null });
    const raw = stored[storageKey];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
    const now = Date.now();
    for (const [entryKey, value] of Object.entries(raw as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const item = value as Partial<PanelActivitySnapshot>;
      const updatedAt = Number(item.updatedAt || 0);
      const streaming = Boolean(item.streaming);
      const ttl = streaming ? AUTO_SYNC_RUNTIME_STREAMING_TTL_MS : AUTO_SYNC_RUNTIME_ACTIVITY_TTL_MS;
      if (!updatedAt || now - updatedAt > ttl) continue;
      const existing = runtimePanelActivities.get(entryKey);
      if (!existing || updatedAt > existing.updatedAt) {
        runtimePanelActivities.set(entryKey, {
          name: String(item.name || "trainer-sidepanel"),
          streaming,
          hasDraft: Boolean(item.hasDraft),
          hidden: Boolean(item.hidden),
          hiddenSince: Number(item.hiddenSince || 0),
          updatedAt,
        });
      }
    }
    if (pruneRuntimePanelActivities(now)) persistRuntimePanelActivities();
  } catch {
    /* ignore transient session storage errors */
  }
}

export function isActivityBlockingReload(state: PanelActivitySnapshot, now: number): boolean {
  if (!state.hidden || state.streaming || state.hasDraft) return true;
  if (!state.hiddenSince) return true;
  return now - state.hiddenSince < hiddenIdleWindowMs();
}

export function remainingHiddenIdleMs(now: number): number | null {
  if (pruneRuntimePanelActivities(now)) persistRuntimePanelActivities();
  let maxRemaining = 0;
  let sawHiddenIdle = false;
  for (const state of [...connectedUiPorts.values(), ...runtimePanelActivities.values()]) {
    if (state.name === "trainer-popup" || !state.hidden || state.streaming || state.hasDraft || !state.hiddenSince) {
      return null;
    }
    sawHiddenIdle = true;
    const rem = Math.max(0, hiddenIdleWindowMs() - (now - state.hiddenSince));
    if (rem > maxRemaining) maxRemaining = rem;
  }
  return sawHiddenIdle ? maxRemaining : null;
}

export function hasVisibleOrBusyUiPort(now = Date.now()): boolean {
  if (pruneRuntimePanelActivities(now)) persistRuntimePanelActivities();
  for (const state of connectedUiPorts.values()) {
    if (isActivityBlockingReload(state, now)) return true;
  }
  for (const state of runtimePanelActivities.values()) {
    if (isActivityBlockingReload(state, now)) return true;
  }
  return false;
}

export function hasHiddenIdleSidePanelOnly(now = Date.now()): boolean {
  if (pruneRuntimePanelActivities(now)) persistRuntimePanelActivities();
  let sawPanel = false;
  for (const state of connectedUiPorts.values()) {
    if (state.name === "trainer-popup" || isActivityBlockingReload(state, now)) return false;
    sawPanel = true;
  }
  for (const state of runtimePanelActivities.values()) {
    if (isActivityBlockingReload(state, now)) return false;
    sawPanel = true;
  }
  return sawPanel;
}

export function runtimeSenderKey(sender?: ChromeMessageSender): string {
  return String(
    sender?.documentId || sender?.url || (sender?.tab?.id !== undefined ? `tab:${sender.tab.id}` : "sidepanel"),
  );
}
