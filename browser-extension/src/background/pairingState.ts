import type { PairedAuth, SidecarStatus } from "../types/capture";
import {
  recordAuthRejected,
  recordAuthSucceeded,
  shouldSkipDeadCredential,
  shouldTriggerRePairForDeadCredential,
  syncBrowserHomeHash,
} from "./authBackoff";
import { ensureAutoPair, persistStatusWithAutoReload } from "./autoPair";
import { getUpdateCoordinatorHooks } from "./autoSync";
import { ensureBackgroundEventStream, stopBackgroundEventStream } from "./autoSyncStream";
import { type CaptureDeps, runCapture } from "./captureRunner";
import { dict, notifyResult, recordConnection, updateBadge } from "./notificationsAndBadge";
import {
  effectiveRuntimeMode,
  hasObservedStatus,
  isStandaloneAuth,
  loadPairingNeededUrl,
  loadPinnedWorkspaceId,
  loadPinnedWorkspaceName,
  rememberPairingNeededUrl,
  resetAutoPairCache,
  usableAuth,
  versionComparisonForStatus,
} from "./pairingHelpers";
import { flushQueue } from "./queueFlush";
import { getTC } from "./state";
import { inspectPendingUnpackedUpdate, maybeAutoReloadUnpackedExtension } from "./updateCoordinator";

export async function findPairedBaseUrl(auth: PairedAuth): Promise<string> {
  const tc = getTC();
  const home = await tc.readBrowserHome();
  const rediscovered = await tc.discoverSidecar({
    storedBaseUrl: auth.baseUrl,
    fallbackBaseUrl: home ? home.baseUrl : "",
  });
  const candidates =
    Array.isArray(rediscovered.baseUrls) && rediscovered.baseUrls.length
      ? rediscovered.baseUrls
      : rediscovered.baseUrl
        ? [rediscovered.baseUrl]
        : [];
  for (const baseUrl of candidates) {
    if (!baseUrl || baseUrl === auth.baseUrl) continue;
    const probe = await tc.fetchStatus(baseUrl, auth.credential);
    if (probe.ok) return baseUrl;
  }
  return "";
}

export function getCaptureDeps(): CaptureDeps {
  return { findPairedBaseUrl, usableAuth, ensureAutoPair, resetAutoPairCache };
}

export async function pairWithCode(rawCode?: unknown) {
  const tc = getTC();
  const secret = tc.normalizePairSecret(String(rawCode || ""));
  if (!secret) return { ok: false, reason: "invalid_code", message: dict().pairInvalidCode };
  const [auth, home, askedForTheCode] = await Promise.all([
    tc.loadAuth(),
    tc.readBrowserHome(),
    loadPairingNeededUrl(),
  ]);
  const discovered = await tc.discoverSidecar({
    storedBaseUrl: askedForTheCode || auth.baseUrl,
    fallbackBaseUrl: home ? home.baseUrl : "",
  });
  const discoveredUrls = Array.isArray(discovered.baseUrls) ? discovered.baseUrls : [];
  const managedUrls = discoveredUrls.filter((url) => tc.isVsCodeManagedBaseUrl(url));
  const fallbackUrls = discoveredUrls.filter((url) => !tc.isVsCodeManagedBaseUrl(url));
  const candidateUrls = [
    ...new Set(
      [
        askedForTheCode,
        auth.baseUrl && tc.isVsCodeManagedBaseUrl(auth.baseUrl) ? auth.baseUrl : "",
        ...managedUrls,
        auth.baseUrl,
        home ? home.baseUrl : "",
        ...fallbackUrls,
        discovered.baseUrl,
      ].filter(Boolean),
    ),
  ];
  for (const baseUrl of candidateUrls) {
    const paired = await tc.pairSidecar(baseUrl, secret);
    if (paired.ok) {
      if (paired.workspaceName) await tc.saveWorkspaceName(paired.workspaceName);
      await chrome.storage!.local.set({ [tc.STORAGE_KEYS.autoPairDisabled]: false });
      await recordConnection("ok");
      await rememberPairingNeededUrl("");
      resetAutoPairCache();
      const saved = await tc.saveAuth(
        paired.baseUrl,
        paired.credential,
        paired.workspaceId,
        Date.now(),
        paired.bindingSecret,
      );
      await persistStatusWithAutoReload(paired, paired.workspaceId, paired.workspaceName, "");
      void ensureBackgroundEventStream({ forceRestart: true });
      return { ok: true, auth: saved, workspaceName: paired.workspaceName || "" };
    }
    if (paired.reason === "rejected" && paired.status !== 404) {
      return { ok: false, reason: "rejected", message: paired.message };
    }
  }
  return { ok: false, reason: "rejected", message: dict().pairCodeRejected };
}

export async function buildState(options?: { skipAutoPair?: boolean }) {
  const tc = getTC();
  const skipAutoPair = Boolean(options && options.skipAutoPair);
  let auth = await tc.loadAuth();
  const initialCached = await tc.loadStatusCache();
  let auto = null;
  if (!skipAutoPair && (!auth.credential || !auth.baseUrl || isStandaloneAuth(auth, initialCached))) {
    auto = await ensureAutoPair();
    if (auto.ok && auto.auth) auth = auto.auth;
  }
  const [cached, queue, drafts, history, targetDir, notice, connection, storedWorkspaceName] =
    await Promise.all([
      tc.loadStatusCache(),
      tc.loadQueue(),
      tc.loadDraftQueue(),
      tc.loadHistory(),
      tc.loadTargetDir(),
      tc.loadNotice(),
      tc.loadConnection(),
      tc.loadWorkspaceName(),
    ]);
  const disabledState = await chrome.storage!.local.get({
    [tc.STORAGE_KEYS.autoPairDisabled]: false,
    [tc.STORAGE_KEYS.openPanelOnActionClick]: false,
  });
  const paired = Boolean(auth.credential && auth.baseUrl);
  const needsPairing = Boolean(auto && auto.needsPairing && (!paired || auto.preferVsCodeUpgrade));
  const runtimeMode = effectiveRuntimeMode(auth, cached);
  const versionCheck = paired && hasObservedStatus(cached) ? versionComparisonForStatus(cached) : null;
  const versionMismatch = Boolean(versionCheck && !versionCheck.compatible);
  const pendingUpdate =
    paired && hasObservedStatus(cached)
      ? await inspectPendingUnpackedUpdate(cached, getUpdateCoordinatorHooks())
      : { pending: false, targetVersion: "" };
  const effectiveNotice =
    notice || (versionMismatch ? tc.formatVersionMismatchNotice(versionCheck, dict()) : "");
  const unscopedCount =
    queue.filter((entry) => !entry.workspaceId).length + drafts.filter((entry) => !entry.workspaceId).length;
  const fencedCount =
    queue.filter((entry) => !entry.workspaceId || (auth.workspaceId && entry.workspaceId !== auth.workspaceId)).length +
    drafts.filter((entry) => !entry.workspaceId || (auth.workspaceId && entry.workspaceId !== auth.workspaceId)).length;
  return {
    paired,
    needsPairing,
    autoPairDisabled: Boolean(disabledState[tc.STORAGE_KEYS.autoPairDisabled]),
    openPanelOnActionClick: Boolean(disabledState[tc.STORAGE_KEYS.openPanelOnActionClick]),
    pinnedWorkspaceId: await loadPinnedWorkspaceId(),
    pinnedWorkspaceName: await loadPinnedWorkspaceName(),
    connected: paired && connection === "ok",
    offline: !paired || connection === "offline",
    baseUrl: auth.baseUrl,
    runtimeMode,
    sidecarVersion: (cached && cached.sidecarVersion) || "",
    extensionVersion: tc.extensionVersion(),
    versionMismatch,
    versionStatus: versionCheck ? versionCheck.state : "unknown",
    autoUpdatePending: Boolean(pendingUpdate.pending),
    autoUpdateVersion: pendingUpdate.pending ? pendingUpdate.targetVersion || "" : "",
    workspaceName: auth.workspaceName || (cached && cached.workspaceName) || storedWorkspaceName || "",
    libraryCount: cached.libraryCount,
    downloadTarget: (cached && cached.downloadTarget) || "",
    targetDir: targetDir || tc.DEFAULT_TARGET_DIR,
    queueCount: queue.length + drafts.length,
    unscopedCount,
    fencedCount,
    queue: queue.slice(),
    drafts: drafts.slice(),
    history: history.slice(0, tc.LIMITS.historyDisplay),
    notice: effectiveNotice,
  };
}

async function fetchStatusWithRecovery(auth: PairedAuth) {
  const tc = getTC();
  const home = await tc.readBrowserHome?.().catch(() => null);
  if (home) syncBrowserHomeHash(JSON.stringify(home));
  if (shouldSkipDeadCredential(auth.baseUrl, auth.credential)) {
    if (shouldTriggerRePairForDeadCredential(auth.baseUrl, auth.credential)) {
      const auto = await ensureAutoPair({ forceRePair: true, staleCredential: auth.credential });
      if (auto.ok && auto.auth && auto.auth.credential !== auth.credential) {
        return tc.fetchStatus(auto.auth.baseUrl, auto.auth.credential);
      }
    }
    return { ok: false, unauthorized: true, status: 401, transportError: false, message: dict().errUnauthorized };
  }
  let result = await tc.fetchStatus(auth.baseUrl, auth.credential);
  if (result.ok) {
    recordAuthSucceeded(auth.baseUrl, auth.credential);
    return result;
  }
  if (result.unauthorized) {
    recordAuthRejected(auth.baseUrl, auth.credential);
    const recoveredBaseUrl = await findPairedBaseUrl(auth);
    if (recoveredBaseUrl && recoveredBaseUrl !== auth.baseUrl) {
      await tc.saveAuth(recoveredBaseUrl, auth.credential, auth.workspaceId);
      return tc.fetchStatus(recoveredBaseUrl, auth.credential);
    }
    return result;
  }
  if (!result.transportError) return result;
  const recoveredBaseUrl = await findPairedBaseUrl(auth);
  if (!recoveredBaseUrl) return result;
  await tc.saveAuth(recoveredBaseUrl, auth.credential, auth.workspaceId);
  result = await tc.fetchStatus(recoveredBaseUrl, auth.credential);
  return result;
}

export async function refreshState() {
  const tc = getTC();
  let auth = await tc.loadAuth();
  const cached = await tc.loadStatusCache();
  let triedUpgrade = false;
  const needsUpgradeCheck =
    !auth.credential ||
    !auth.baseUrl ||
    isStandaloneAuth(auth, cached) ||
    (hasObservedStatus(cached) && !versionComparisonForStatus(cached).compatible);
  if (needsUpgradeCheck) {
    triedUpgrade = true;
    const auto = await ensureAutoPair({ force: Boolean(auth.credential && auth.baseUrl) });
    if (auto.ok && auto.auth) auth = auto.auth;
  }
  if (!auth.credential || !auth.baseUrl) {
    await recordConnection("offline");
    await updateBadge();
    return buildState();
  }
  let result = await fetchStatusWithRecovery(auth);
  if (result.ok && result.status && typeof result.status !== "number") {
    const liveStatus: SidecarStatus = tc.normalizeStatusPayload({
      ...result.status,
      runtimeMode: effectiveRuntimeMode(auth, result.status),
    });
    const liveVersionCheck = versionComparisonForStatus(liveStatus);
    if (!triedUpgrade && (isStandaloneAuth(auth, liveStatus) || !liveVersionCheck.compatible)) {
      triedUpgrade = true;
      const upgraded = await ensureAutoPair({ force: true });
      if (upgraded.ok && upgraded.auth && upgraded.auth.baseUrl !== auth.baseUrl) {
        auth = upgraded.auth;
        const switched = await fetchStatusWithRecovery(auth);
        if (switched.ok) result = switched;
      }
    }
  }
  if (result.ok && result.status && typeof result.status !== "number") {
    const finalStatus: SidecarStatus = tc.normalizeStatusPayload({
      ...result.status,
      runtimeMode: effectiveRuntimeMode(auth, result.status),
    });
    await tc.saveStatusCache(finalStatus);
    const authoritativeWorkspaceId = String(finalStatus.workspaceId || "").trim();
    if (authoritativeWorkspaceId && authoritativeWorkspaceId !== auth.workspaceId) {
      await tc.saveAuth(auth.baseUrl, auth.credential, authoritativeWorkspaceId);
    }
    const finalVersionCheck = versionComparisonForStatus(finalStatus);
    if (!finalVersionCheck.compatible) {
      await tc.saveNotice(tc.formatVersionMismatchNotice(finalVersionCheck, dict()));
    } else {
      await tc.clearNotice();
    }
    await recordConnection("ok");
    await maybeAutoReloadUnpackedExtension(finalStatus, { deferIfUiOpen: true }, getUpdateCoordinatorHooks());
  } else if (result.unauthorized) {
    await tc.clearStaleCredential();
    resetAutoPairCache();
    await tc.saveNotice(result.message || "");
    await recordConnection("offline");
  } else {
    await recordConnection("offline");
  }
  await flushQueue({ notify: true }, getCaptureDeps());
  return buildState();
}

export async function activeTab(): Promise<ChromeTab | null> {
  const tabs = await chrome.tabs!.query({ active: true, currentWindow: true });
  return tabs && tabs.length ? tabs[0] : null;
}

export async function captureActiveTab(settings?: { download?: boolean; targetDir?: string }) {
  const tc = getTC();
  const options = settings || {};
  const copy = dict();
  const tab = await activeTab();
  const url = tab && tab.url ? String(tab.url).trim() : "";
  if (!tc.httpUrlOnly(url)) {
    const message = copy.captureNoUrl;
    await notifyResult(copy.notifyFailedTitle, message, "");
    return { status: "failed", message, deepLink: "" };
  }
  const kind = tc.detectKind(url);
  const download = options.download === true;
  if (download && !tc.supportsDownload(kind)) {
    const message = copy.downloadUnsupported;
    await notifyResult(copy.notifyFailedTitle, message, "");
    return { status: "failed", message, deepLink: "" };
  }
  return runCapture(
    {
      url,
      kind,
      title: tab && tab.title ? String(tab.title).trim() : "",
      download,
      targetDir: download ? String(options.targetDir || "") : "",
    },
    undefined,
    getCaptureDeps(),
  );
}

export async function revokePairing() {
  const tc = getTC();
  const auth = await tc.loadAuth();
  let remote = { ok: false };
  if (auth.baseUrl && auth.credential) {
    remote = await tc.revokePairing(auth.baseUrl, auth.credential);
  }
  stopBackgroundEventStream();
  await tc.clearAuth();
  resetAutoPairCache();
  await chrome.storage!.local.set({ [tc.STORAGE_KEYS.autoPairDisabled]: true });
  await recordConnection("unknown");
  await updateBadge();
  const message = remote.ok ? dict().pairRevokeDone : dict().pairRevokeLocalOnly;
  return { ok: true, remoteOk: remote.ok, message };
}
