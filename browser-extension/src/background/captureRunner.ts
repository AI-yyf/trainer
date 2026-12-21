import type { CaptureTarget, HistoryEntry, PairedAuth } from "../types/capture";
import { dict, notifyResult, recordConnection, updateBadge, withQueueLock } from "./notificationsAndBadge";
import { getTC, MENU_IDS } from "./state";

export interface CaptureDeps {
  findPairedBaseUrl: (auth: PairedAuth) => Promise<string>;
  usableAuth: (auth: PairedAuth) => Promise<PairedAuth>;
  ensureAutoPair: (options?: { force?: boolean; forceRePair?: boolean; staleCredential?: string }) => Promise<{
    ok: boolean;
    auth?: PairedAuth;
  }>;
  resetAutoPairCache: () => void;
}

export function resolveCaptureTarget(
  menuId: string,
  info: ChromeContextMenuInfo,
  tab?: ChromeTab,
): CaptureTarget | null {
  const tc = getTC();
  const pageUrl = String(info.pageUrl || (tab && tab.url) || "").trim();
  const tabTitle = tab && tab.title ? String(tab.title).trim() : "";
  const archive = menuId === MENU_IDS.archive || menuId === MENU_IDS.archiveLink;
  if (menuId !== MENU_IDS.save && !archive) return null;
  const download = archive;
  const linkUrl = String(info.linkUrl || "").trim();
  let sourceUrl = linkUrl || pageUrl;
  if (!tc.httpUrlOnly(sourceUrl)) return null;
  if (download) {
    const label = tc.repoLabel(sourceUrl);
    if (label) {
      try {
        const parsedRepoUrl = new URL(sourceUrl);
        const cleanHost = parsedRepoUrl.hostname.replace(/^www\./i, "").toLowerCase();
        sourceUrl = `https://${cleanHost}/${label}`;
      } catch {
        /* keep original URL */
      }
    }
  }
  const kind = tc.detectKind(sourceUrl);
  const isLink = Boolean(linkUrl);
  const title = isLink ? String(info.linkText || "").trim() || null : tabTitle || null;
  if (tc.isRepoKind(kind)) {
    if (!tc.repoLabel(sourceUrl)) return { invalid: "github" };
    return {
      url: sourceUrl,
      kind,
      title: null,
      download,
      source: isLink ? "menu-link" : kind === "github_repo" ? "menu-github" : "menu-repo",
    };
  }
  return {
    url: sourceUrl,
    kind,
    title,
    download,
    source: isLink ? "menu-link" : "menu-page",
  };
}

export function trainerDedupKey(target: CaptureTarget): string {
  return getTC().buildDedupKey({
    url: target.url,
    kind: target.kind,
    download: target.download,
    targetDir: target.targetDir,
    workspaceId: target.workspaceId,
    captureMode: target.captureMode,
    selection: target.selection,
  });
}

export function buildHistoryEntry(
  target: CaptureTarget,
  status: string,
  message: string,
  response?: { resourceId?: string; deepLink?: string; savedPath?: string } | null,
): HistoryEntry {
  return {
    url: String(target.url || ""),
    kind: getTC().normalizeKind(target.kind),
    title: target.title || "",
    status,
    message,
    resourceId: response && response.resourceId ? response.resourceId : "",
    deepLink: response && response.deepLink ? response.deepLink : "",
    download: target.download === true,
    savedPath: (response && response.savedPath) || "",
    targetDir: target.download === true ? String(target.targetDir || "") : "",
    dedupKey: trainerDedupKey(target),
    at: new Date().toISOString(),
  };
}

export async function sendCaptureWithRecovery(
  payload: Record<string, unknown>,
  auth: PairedAuth,
  findPairedBaseUrl: CaptureDeps["findPairedBaseUrl"],
) {
  const tc = getTC();
  let result = await tc.sendCapture(auth.baseUrl, auth.credential, payload);
  if (!result.transportError || !auth.baseUrl) return result;
  const recoveredBaseUrl = await findPairedBaseUrl(auth);
  if (!recoveredBaseUrl) return result;
  await tc.saveAuth(recoveredBaseUrl, auth.credential, auth.workspaceId);
  result = await tc.sendCapture(recoveredBaseUrl, auth.credential, payload);
  return result;
}

export async function runCapture(
  target: CaptureTarget,
  options: { notify?: boolean } | undefined,
  deps: CaptureDeps,
): Promise<Record<string, unknown>> {
  const tc = getTC();
  const settings = options || {};
  const copy = dict();
  const url = tc.normalizeCaptureUrl(target.url);
  if (!url) {
    const message = copy.captureNoUrl;
    if (settings.notify !== false) await notifyResult(copy.notifyFailedTitle, message, "");
    return { status: "failed", message, deepLink: "" };
  }

  const kind = tc.normalizeKind(target.kind);
  const download = target.download === true && tc.supportsDownload(kind);
  const normalizedTarget: CaptureTarget = {
    url,
    kind,
    title: target.title || "",
    selection: target.selection || "",
    captureMode:
      target.captureMode === "link" || target.captureMode === "selection" ? target.captureMode : undefined,
    bindFocusId: String(target.bindFocusId || target.bind_focus_id || "").trim(),
    bindPlanId: String(target.bindPlanId || target.bind_plan_id || "").trim(),
    bindPlanRevision: typeof target.bindPlanRevision === "number" ? target.bindPlanRevision : undefined,
    download,
    targetDir: download ? String(target.targetDir || "") : "",
  };

  let [auth, , queue, storedTargetDir] = await Promise.all([
    tc.loadAuth(),
    tc.loadHistory(),
    tc.loadQueue(),
    tc.loadTargetDir(),
  ]);
  const auto = await deps.ensureAutoPair({ force: true });
  if (auto.ok && auto.auth) auth = auto.auth;
  auth = await deps.usableAuth(auth);

  if (download && !normalizedTarget.targetDir) {
    normalizedTarget.targetDir = storedTargetDir || tc.DEFAULT_TARGET_DIR;
  }
  const dedupKey = trainerDedupKey({
    ...normalizedTarget,
    workspaceId: auth.workspaceId || "",
  });
  const clientCaptureId = tc.createClientCaptureId();
  const label = tc.captureLabel(normalizedTarget) || url;

  const duplicate = tc.findLocalDuplicate({ history: [], queue }, dedupKey);
  if (duplicate && duplicate.where === "queue") {
    const entry = duplicate.entry;
    const deepLink = String(entry.deepLink || "") || tc.buildDeepLink(String(entry.resourceId || ""));
    const savedPath = String(entry.savedPath || "");
    const message =
      download && savedPath
        ? tc.formatCopy(copy.captureDownloadedDeduped, { path: savedPath })
        : tc.formatCopy(copy.captureDuplicateQueued, { title: label });
    if (settings.notify !== false) {
      await notifyResult(download ? copy.notifyDownloadTitle : copy.notifyLibraryTitle, message, deepLink);
    }
    return { status: "queued", message, deepLink, resourceId: String(entry.resourceId || "") };
  }

  const enqueueAndReport = async (connectionState: "ok" | "offline") => {
    const item = tc.createQueueItem({
      url,
      kind,
      title: normalizedTarget.title,
      selection: normalizedTarget.selection,
      captureMode: normalizedTarget.captureMode,
      bindFocusId: normalizedTarget.bindFocusId,
      bindPlanId: normalizedTarget.bindPlanId,
      bindPlanRevision: normalizedTarget.bindPlanRevision,
      download: normalizedTarget.download,
      targetDir: normalizedTarget.targetDir,
      clientCaptureId,
      workspaceId: auth.workspaceId || "",
    });
    const enqueued = await withQueueLock(async () => {
      const fresh = await tc.loadQueue();
      const next = tc.enqueueCapture(fresh, item, tc.LIMITS.queue);
      if (!next.rejectedFull) await tc.saveQueue(next.queue);
      return next;
    });
    if (enqueued.rejectedFull) {
      const message = tc.formatCopy(copy.captureQueueFull, {});
      if (settings.notify !== false) await notifyResult(copy.notifyFailedTitle, message, "");
      await updateBadge();
      return { status: "failed", message, deepLink: "" };
    }
    const queueMessage = tc.formatCopy(
      download ? copy.captureDownloadQueued : copy.captureQueued,
      { count: enqueued.queue.length },
    );
    await tc.recordHistory(buildHistoryEntry(normalizedTarget, "queued", queueMessage, null));
    await recordConnection(connectionState);
    if (settings.notify !== false) {
      await notifyResult(
        download ? copy.notifyDownloadTitle : copy.notifyQueuedTitle,
        queueMessage,
        "",
      );
    }
    await updateBadge();
    return { status: "queued", message: queueMessage, queueLength: enqueued.queue.length };
  };

  if (!auth.credential || !auth.baseUrl) {
    return enqueueAndReport("offline");
  }

  const payload = tc.buildCapturePayload({
    url,
    kind,
    title: normalizedTarget.title,
    selection: normalizedTarget.selection,
    captureMode: normalizedTarget.captureMode,
    bindFocusId: normalizedTarget.bindFocusId,
    bindPlanId: normalizedTarget.bindPlanId,
    bindPlanRevision: normalizedTarget.bindPlanRevision,
    download: normalizedTarget.download,
    targetDir: normalizedTarget.targetDir,
    clientCaptureId,
    workspaceId: auth.workspaceId,
  });

  if (settings.notify !== false) {
    await notifyResult(
      download ? copy.notifyDownloadTitle : copy.notifyLibraryTitle,
      download ? copy.downloadBusy : copy.notifyPending,
      "",
    );
  }

  let response = await sendCaptureWithRecovery(payload, auth, deps.findPairedBaseUrl);
  if (response.unauthorized) {
    const recoveredBaseUrl = await deps.findPairedBaseUrl(auth);
    if (recoveredBaseUrl && recoveredBaseUrl !== auth.baseUrl) {
      await tc.saveAuth(recoveredBaseUrl, auth.credential, auth.workspaceId);
      auth = { ...auth, baseUrl: recoveredBaseUrl };
      response = await sendCaptureWithRecovery(payload, auth, deps.findPairedBaseUrl);
    }
  }

  if (response.ok) {
    const status = response.deduped ? "duplicated" : "ok";
    const savedPath = response.savedPath || "";
    const message =
      download && savedPath
        ? tc.formatCopy(
            response.deduped ? copy.captureDownloadedDeduped : copy.captureDownloaded,
            { path: savedPath },
          )
        : tc.formatCopy(
            response.deduped ? copy.captureDeduped : copy.captureSuccess,
            { title: label },
          );
    await tc.recordHistory(buildHistoryEntry(normalizedTarget, status, message, response));
    await tc.clearNotice();
    await recordConnection("ok");
    if (settings.notify !== false) {
      const body = download && savedPath ? `${message}\n${copy.openInVsCode}` : message;
      await notifyResult(
        download ? copy.notifyDownloadTitle : copy.notifyLibraryTitle,
        body,
        response.deepLink || "",
      );
    }
    await updateBadge();
    return {
      status,
      message,
      deepLink: response.deepLink,
      resourceId: response.resourceId,
      savedPath,
      deduped: response.deduped,
    };
  }

  if (response.unauthorized) {
    await tc.clearStaleCredential();
    deps.resetAutoPairCache();
  }

  if (!response.retryable && !response.unauthorized) {
    const message = tc.formatCopy(copy.captureFailed, { message: response.message });
    await tc.recordHistory(buildHistoryEntry(normalizedTarget, "failed", message, null));
    await recordConnection("ok");
    if (settings.notify !== false) await notifyResult(copy.notifyFailedTitle, message, "");
    await updateBadge();
    return { status: "failed", message, deepLink: "" };
  }

  return enqueueAndReport(response.status ? "ok" : "offline");
}
