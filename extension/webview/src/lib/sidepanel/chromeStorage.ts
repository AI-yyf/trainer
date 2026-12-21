import type { ChromeExtensionGlobals } from "../chromeExtensionApi";

export const WEBVIEW_STATE_STORAGE_KEY = "trainer:sidepanel:webviewState";
export const SESSION_STORAGE_KEY = "trainer.sidepanel.session";
export const HOST_DEEP_LINK_BASE = "vscode://local.trainer-extension/";
export const GOAL_CONTROL_ACTIONS = new Set(["start", "pause", "resume", "complete", "clear"]);
export const CAPTURE_OK_STATUSES = new Set(["ok", "duplicated", "queued"]);

/**
 * Action types the side panel leaves unanswered on purpose (receipts,
 * diagnostics, UI preferences, and model-list prefetch). Anything else that
 * reaches the end of `dispatchAction` answers with an explicit failure.
 */
export const UNANSWERED_ACTION_TYPES: ReadonlySet<string> = new Set([
  "state/ack",
  "ui/coachDraftPrefillApplied",
  "provider/cancelTest",
  "debug/error",
  "debug/visibleFacts",
  "ui/liveFollow",
  "ui/focus",
  "ui/collapseToSidebar",
  "settings/primeProviderModels",
]);

export const AUTH_KEYS = {
  baseUrl: "trainerCapture.baseUrl",
  credential: "trainerCapture.credential",
  workspaceId: "trainerCapture.workspaceId",
  workspaceName: "trainerCapture.workspaceName",
  pinnedWorkspaceId: "trainerCapture.pinnedWorkspaceId",
  pinnedWorkspaceName: "trainerCapture.pinnedWorkspaceName",
} as const;

/** Where the service worker stages a question sent from a page's context menu. */
export const PENDING_QUESTION_KEY = "trainerCapture.pendingQuestion";

export function scopedStorageKey(prefix: string, workspaceId: string): string {
  const cleaned = String(workspaceId || "").trim();
  return cleaned && cleaned !== "browser-workspace" ? `${prefix}:${cleaned}` : prefix;
}

export function webviewStateStorageKey(workspaceId: string): string {
  return scopedStorageKey(WEBVIEW_STATE_STORAGE_KEY, workspaceId);
}

export function sessionStorageKey(workspaceId: string): string {
  return scopedStorageKey(SESSION_STORAGE_KEY, workspaceId);
}

export const getChromeApi = (): ChromeExtensionGlobals | undefined => {
  const candidate = (globalThis as { chrome?: ChromeExtensionGlobals }).chrome;
  return candidate && typeof candidate === "object" ? candidate : undefined;
};

export function settleChromeAsync<T>(
  invoke: (finish: (value: unknown) => void) => Promise<unknown> | void,
  fallback: () => T,
  transform: (value: unknown) => T,
): Promise<T> {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (value: T) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const finish = (value: unknown) => settle(transform(value));
    try {
      const maybePromise = invoke(finish);
      if (maybePromise && typeof (maybePromise as Promise<unknown>).then === "function") {
        void (maybePromise as Promise<unknown>).then(finish, () => settle(fallback()));
      }
    } catch {
      settle(fallback());
    }
  });
}

export async function storageGet(defaults: Record<string, unknown>): Promise<Record<string, unknown>> {
  const storage = getChromeApi()?.storage?.local;
  if (!storage) return { ...defaults };
  return settleChromeAsync(
    (finish) => storage.get(defaults, finish),
    () => ({ ...defaults }),
    (value) => (value && typeof value === "object" ? { ...defaults, ...(value as Record<string, unknown>) } : { ...defaults }),
  );
}

export async function storageSet(items: Record<string, unknown>): Promise<void> {
  const storage = getChromeApi()?.storage?.local;
  if (!storage) return;
  await settleChromeAsync(
    (finish) => storage.set(items, () => finish(undefined)),
    () => undefined,
    () => undefined,
  );
}

export async function sendRuntimeMessage(message: Record<string, unknown>): Promise<Record<string, unknown>> {
  const runtime = getChromeApi()?.runtime;
  if (!runtime || typeof runtime.sendMessage !== "function") return {};
  return settleChromeAsync(
    (finish) => runtime.sendMessage(message, (res) => finish(getChromeApi()?.runtime?.lastError ? {} : res)),
    () => ({}),
    (value) => (value && typeof value === "object" ? (value as Record<string, unknown>) : {}),
  );
}
