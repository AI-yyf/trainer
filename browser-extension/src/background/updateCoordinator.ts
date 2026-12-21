import type { SidecarStatus } from "../types/capture";
import { effectiveRuntimeMode } from "./pairingHelpers";
import { bgState, getTC } from "./state";

export interface UpdateCoordinatorHooks {
  captureLoadedBundleMarker: (options?: { force?: boolean }) => Promise<{ version: string; contentHash: string }>;
  hasVisibleOrBusyUiPort: () => boolean;
  hasHiddenIdleSidePanelOnly: () => boolean;
  notifyUiPortsUpdateState: (
    pending: { pending: boolean; targetVersion?: string; targetHash?: string } | null,
  ) => void;
  stopBackgroundEventStream: () => void;
}

export async function hasOpenExtensionUi(hooks: UpdateCoordinatorHooks): Promise<boolean> {
  if (hooks.hasVisibleOrBusyUiPort()) return true;
  const hiddenIdleOnly = hooks.hasHiddenIdleSidePanelOnly();
  try {
    if (
      typeof chrome === "undefined" ||
      !chrome.runtime ||
      typeof chrome.runtime.getContexts !== "function"
    ) {
      return false;
    }
    const contexts = await chrome.runtime.getContexts({
      contextTypes: hiddenIdleOnly ? ["POPUP"] : ["SIDE_PANEL", "POPUP"],
    });
    return Array.isArray(contexts) && contexts.length > 0;
  } catch {
    return false;
  }
}

export async function inspectPendingUnpackedUpdate(
  status: SidecarStatus | null | undefined,
  hooks: UpdateCoordinatorHooks,
) {
  const tc = getTC();
  if (!status) return { pending: false, targetVersion: "", targetHash: "", reason: "no_status" };
  const stagedVersion = String(status.stagedExtensionVersion || "").trim();
  const stagedHash = String(status.stagedExtensionHash || "").trim();
  if (!stagedVersion) return { pending: false, targetVersion: "", targetHash: "", reason: "missing_staged" };
  const currentVersion = tc.extensionVersion();
  const [installType, ownMarker, lastAttempt] = await Promise.all([
    tc.getExtensionInstallType(),
    hooks.captureLoadedBundleMarker(),
    tc.loadAutoReloadAttempt(),
  ]);
  const currentHash = String((ownMarker && ownMarker.contentHash) || "").trim();
  const decision = tc.evaluateUnpackedAutoReload({
    installType,
    currentVersion,
    currentHash,
    stagedVersion,
    stagedHash,
    lastAttempt,
  });
  return {
    pending: Boolean(decision.shouldReload),
    targetVersion: decision.targetVersion || stagedVersion,
    targetHash: decision.targetHash || stagedHash,
    reason: decision.reason,
  };
}

export async function maybeAutoReloadUnpackedExtension(
  status: SidecarStatus | null | undefined,
  options: { deferIfUiOpen?: boolean } | undefined,
  hooks: UpdateCoordinatorHooks,
) {
  const tc = getTC();
  if (!status || bgState.autoReloadInFlight) {
    return { reloaded: false, reason: bgState.autoReloadInFlight ? "in_flight" : "no_status" };
  }
  const stagedVersion = String(status.stagedExtensionVersion || "").trim();
  const stagedHash = String(status.stagedExtensionHash || "").trim();
  if (!stagedVersion) return { reloaded: false, reason: "missing_staged" };
  const currentVersion = tc.extensionVersion();
  const [installType, ownMarker, lastAttempt] = await Promise.all([
    tc.getExtensionInstallType(),
    hooks.captureLoadedBundleMarker(),
    tc.loadAutoReloadAttempt(),
  ]);
  const currentHash = String((ownMarker && ownMarker.contentHash) || "").trim();
  const nowMs = Date.now();
  const decision = tc.evaluateUnpackedAutoReload({
    installType,
    currentVersion,
    currentHash,
    stagedVersion,
    stagedHash,
    lastAttempt,
    nowMs,
  });
  if (decision.reason === "up_to_date") {
    if (lastAttempt) await tc.clearAutoReloadAttempt();
    hooks.notifyUiPortsUpdateState(null);
  }
  if (!decision.shouldReload) return { reloaded: false, reason: decision.reason };
  if (options && options.deferIfUiOpen && (await hasOpenExtensionUi(hooks))) {
    hooks.notifyUiPortsUpdateState({
      pending: true,
      targetVersion: decision.targetVersion,
      targetHash: decision.targetHash,
    });
    return { reloaded: false, reason: "deferred_ui_open", targetVersion: decision.targetVersion };
  }
  if (typeof chrome === "undefined" || !chrome.runtime || typeof chrome.runtime.reload !== "function") {
    return { reloaded: false, reason: "reload_unavailable" };
  }
  bgState.autoReloadInFlight = true;
  try {
    const recentAttempt =
      lastAttempt && Number(lastAttempt.attemptedAt || 0) > 0 && nowMs - Number(lastAttempt.attemptedAt) < 60000;
    const persisted = await tc.saveAutoReloadAttempt({
      fromVersion: currentVersion,
      fromHash: currentHash,
      targetVersion: decision.targetVersion,
      targetHash: decision.targetHash,
      attemptedAt: nowMs,
      attemptCount: recentAttempt ? Number(lastAttempt.attemptCount || 1) + 1 : 1,
    });
    if (!persisted) {
      bgState.autoReloadInFlight = false;
      return { reloaded: false, reason: "attempt_persist_failed" };
    }
    hooks.stopBackgroundEventStream();
    chrome.runtime.reload();
    return { reloaded: true, reason: decision.reason, targetVersion: decision.targetVersion };
  } catch {
    bgState.autoReloadInFlight = false;
    return { reloaded: false, reason: "reload_failed" };
  }
}

export async function pollStagedExtensionUpdate(hooks: UpdateCoordinatorHooks) {
  const tc = getTC();
  try {
    const auth = await tc.loadAuth();
    if (!auth.credential || !auth.baseUrl) return { reloaded: false, reason: "unpaired" };
    const result = await tc.fetchStatus(auth.baseUrl, auth.credential);
    if (!result.ok || !result.status || typeof result.status === "number") {
      return { reloaded: false, reason: "unreachable" };
    }
    const liveStatus = tc.normalizeStatusPayload({
      ...result.status,
      runtimeMode: effectiveRuntimeMode(auth, result.status),
    });
    await tc.saveStatusCache(liveStatus);
    return await maybeAutoReloadUnpackedExtension(liveStatus, { deferIfUiOpen: true }, hooks);
  } catch {
    return { reloaded: false, reason: "poll_error" };
  }
}
