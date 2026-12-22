import {
  recordAuthRejected,
  recordAuthSucceeded,
  shouldSkipDeadCredential,
  shouldTriggerRePairForDeadCredential,
  syncBrowserHomeHash,
} from "./authBackoff";
import type { CaptureDeps } from "./captureRunner";
import { buildHistoryEntry, sendCaptureWithRecovery } from "./captureRunner";
import { dict, notifyResult, recordConnection, updateBadge, withQueueLock } from "./notificationsAndBadge";
import { getTC } from "./state";

export interface FlushQueueResult {
  ok: boolean;
  flushed: number;
  remaining: number;
  reason?: string;
  message: string;
}

export async function flushQueue(
  options: { notify?: boolean; allowUnscopedBind?: boolean } | undefined,
  deps: CaptureDeps,
): Promise<FlushQueueResult> {
  return withQueueLock(() => flushQueueLocked(options, deps));
}

async function flushQueueLocked(
  options: { notify?: boolean; allowUnscopedBind?: boolean } | undefined,
  deps: CaptureDeps,
): Promise<FlushQueueResult> {
  const tc = getTC();
  const settings = options || {};
  const copy = dict();
  let auth = await deps.usableAuth(await tc.loadAuth());
  const home = await tc.readBrowserHome?.().catch(() => null);
  if (home) syncBrowserHomeHash(JSON.stringify(home));
  if (auth.credential && auth.baseUrl && shouldSkipDeadCredential(auth.baseUrl, auth.credential)) {
    if (shouldTriggerRePairForDeadCredential(auth.baseUrl, auth.credential)) {
      const auto = await deps.ensureAutoPair({ forceRePair: true, staleCredential: auth.credential });
      if (auto.ok && auto.auth) auth = await deps.usableAuth(auto.auth);
    } else {
      return { ok: false, flushed: 0, remaining: (await tc.loadQueue()).length + (await tc.loadDraftQueue()).length, reason: "auth_backoff", message: copy.errUnauthorized };
    }
  }
  if (!auth.credential || !auth.baseUrl) {
    const auto = await deps.ensureAutoPair();
    if (auto.ok && auto.auth) auth = await deps.usableAuth(auto.auth);
  }
  let queue = await tc.loadQueue();
  let drafts = await tc.loadDraftQueue();
  const pending = () => queue.length + drafts.length;

  if (!auth.credential || !auth.baseUrl) {
    return {
      ok: false,
      flushed: 0,
      remaining: pending(),
      reason: "unpaired",
      message: copy.queueUnpaired,
    };
  }
  if (!pending()) {
    await updateBadge();
    return { ok: true, flushed: 0, remaining: 0, message: copy.queueEmpty };
  }

  let flushed = 0;
  let lastError = "";
  let lastStatus = 0;
  let lastErrorWasFence = false;
  let stop = false;
  let capturePasses = queue.length;
  let draftPasses = drafts.length;
  const savedPaths: string[] = [];

  while (queue.length && !stop && capturePasses > 0) {
    capturePasses -= 1;
    const item = tc.takeNextQueueItem(queue);
    if (!item) break;
    const unscopedBlocked = !item.workspaceId && settings.allowUnscopedBind !== true;
    const crossWorkspaceBlocked = Boolean(
      item.workspaceId && auth.workspaceId && item.workspaceId !== auth.workspaceId,
    );
    if (unscopedBlocked || crossWorkspaceBlocked) {
      await tc.saveNotice(copy.queueWorkspaceChanged);
      queue = tc.markQueueAttempt(queue, item.clientCaptureId, copy.queueWorkspaceChanged);
      lastError = copy.queueWorkspaceChanged;
      lastStatus = 0;
      lastErrorWasFence = true;
      queue = tc.rotateQueueItem(queue, item.clientCaptureId);
      continue;
    }
    const effectiveItem =
      !item.workspaceId && settings.allowUnscopedBind === true && auth.workspaceId
        ? Object.assign({}, item, { workspaceId: auth.workspaceId })
        : item;
    if (effectiveItem !== item) {
      queue = queue.map((entry) =>
        entry.clientCaptureId === item.clientCaptureId ? effectiveItem : entry,
      );
    }
    const payload = tc.buildCapturePayload(effectiveItem);
    const response = await sendCaptureWithRecovery(payload, auth, deps.findPairedBaseUrl);

    if (response.ok) {
      recordAuthSucceeded(auth.baseUrl, auth.credential);
      queue = tc.dequeueCapture(queue, item.clientCaptureId);
      flushed += 1;
      const status = response.deduped ? "duplicated" : "ok";
      const itemLabel = tc.captureLabel(item) || item.url;
      const message =
        item.download === true && response.savedPath
          ? tc.formatCopy(
              response.deduped ? copy.captureDownloadedDeduped : copy.captureDownloaded,
              { path: response.savedPath },
            )
          : tc.formatCopy(
              response.deduped ? copy.captureDeduped : copy.captureSuccess,
              { title: itemLabel },
            );
      if (item.download === true && response.savedPath) savedPaths.push(response.savedPath);
      await tc.recordHistory(
        buildHistoryEntry(
          { url: item.url, kind: item.kind, title: item.title, download: item.download, targetDir: item.targetDir },
          status,
          message,
          response,
        ),
      );
      continue;
    }

    if (response.retryable) {
      queue = tc.markQueueAttempt(queue, item.clientCaptureId, response.message);
      lastError = response.message || "";
      lastStatus = Number(response.status) || 0;
      queue = tc.rotateQueueItem(queue, item.clientCaptureId);
      continue;
    }

    if (response.unauthorized) {
      recordAuthRejected(auth.baseUrl, auth.credential);
      const recoveredBaseUrl = await deps.findPairedBaseUrl(auth);
      if (recoveredBaseUrl && recoveredBaseUrl !== auth.baseUrl) {
        await tc.saveAuth(recoveredBaseUrl, auth.credential, auth.workspaceId);
        auth = { ...auth, baseUrl: recoveredBaseUrl };
        queue = tc.markQueueAttempt(queue, item.clientCaptureId, response.message);
        continue;
      }
      await tc.saveNotice(response.message || copy.errUnauthorized);
      await tc.clearStaleCredential();
      deps.resetAutoPairCache();
      await recordConnection("offline");
      queue = tc.markQueueAttempt(queue, item.clientCaptureId, response.message);
      lastError = response.message || "";
      lastStatus = 0;
      stop = true;
      break;
    }

    queue = tc.dequeueCapture(queue, item.clientCaptureId);
    const message = tc.formatCopy(copy.captureFailed, { message: response.message });
    await tc.recordHistory(
      buildHistoryEntry(
        { url: item.url, kind: item.kind, title: item.title, download: item.download, targetDir: item.targetDir },
        "failed",
        message,
        null,
      ),
    );
  }

  while (drafts.length && !stop && draftPasses > 0) {
    draftPasses -= 1;
    const draft = tc.takeNextDraft(drafts);
    if (!draft) break;
    const unscopedDraftBlocked = !draft.workspaceId && settings.allowUnscopedBind !== true;
    const crossWorkspaceDraftBlocked = Boolean(
      draft.workspaceId && auth.workspaceId && draft.workspaceId !== auth.workspaceId,
    );
    if (unscopedDraftBlocked || crossWorkspaceDraftBlocked) {
      await tc.saveNotice(copy.queueWorkspaceChanged);
      drafts = tc.markDraftAttempt(drafts, draft.clientDraftId, copy.queueWorkspaceChanged);
      lastError = copy.queueWorkspaceChanged;
      lastStatus = 0;
      lastErrorWasFence = true;
      drafts = tc.rotateDraft(drafts, draft.clientDraftId);
      continue;
    }
    if (!draft.workspaceId && settings.allowUnscopedBind === true && auth.workspaceId) {
      drafts = drafts.map((entry) =>
        entry.clientDraftId === draft.clientDraftId
          ? Object.assign({}, entry, { workspaceId: auth.workspaceId })
          : entry,
      );
    }
    const payload = tc.buildCoachDraftPayload({
      selection: draft.selection,
      url: draft.url,
      title: draft.title,
      question: draft.question,
      sourceKind: draft.sourceKind,
      clientId: draft.clientDraftId,
    });
    const result = await tc.sendCoachDraft(auth.baseUrl, auth.credential, payload || {});
    if (result.ok) {
      drafts = tc.dequeueDraft(drafts, draft.clientDraftId);
      flushed += 1;
      await tc.recordHistory(
        buildHistoryEntry(
          { url: draft.url, kind: "web", title: draft.title || draft.selection.slice(0, 60) },
          "ok",
          copy.coachSent,
          null,
        ),
      );
      continue;
    }
    if (result.unauthorized) {
      const recoveredBaseUrl = await deps.findPairedBaseUrl(auth);
      if (recoveredBaseUrl && recoveredBaseUrl !== auth.baseUrl) {
        await tc.saveAuth(recoveredBaseUrl, auth.credential, auth.workspaceId);
        auth = { ...auth, baseUrl: recoveredBaseUrl };
        drafts = tc.markDraftAttempt(drafts, draft.clientDraftId, result.message);
        continue;
      }
      await tc.saveNotice(result.message || copy.errUnauthorized);
      await tc.clearStaleCredential();
      deps.resetAutoPairCache();
      await recordConnection("offline");
      drafts = tc.markDraftAttempt(drafts, draft.clientDraftId, result.message);
      lastError = result.message || "";
      lastStatus = 0;
      stop = true;
      break;
    }
    if (result.status && result.status !== 429 && !tc.isRetryableStatus(result.status)) {
      drafts = tc.dequeueDraft(drafts, draft.clientDraftId);
      const message = tc.formatCopy(copy.coachFailed, { message: result.message });
      await tc.recordHistory(
        buildHistoryEntry(
          { url: draft.url, kind: "web", title: draft.title || draft.selection.slice(0, 60) },
          "failed",
          message,
          null,
        ),
      );
      continue;
    }
    drafts = tc.markDraftAttempt(drafts, draft.clientDraftId, result.message);
    lastError = result.message || "";
    lastStatus = Number(result.status) || 0;
    drafts = tc.rotateDraft(drafts, draft.clientDraftId);
  }

  await tc.saveQueue(queue);
  await tc.saveDraftQueue(drafts);
  const remainingFenced =
    queue.some((entry) => !entry.workspaceId || (auth.workspaceId && entry.workspaceId !== auth.workspaceId)) ||
    drafts.some((entry) => !entry.workspaceId || (auth.workspaceId && entry.workspaceId !== auth.workspaceId));
  if (flushed > 0 && !remainingFenced) await tc.clearNotice();
  await updateBadge();

  if (flushed > 0) {
    await recordConnection("ok");
    let message = tc.formatCopy(copy.queueFlushed, { count: flushed });
    if (savedPaths.length === 1) {
      message = `${message}\n${tc.formatCopy(copy.captureDownloaded, { path: savedPaths[0] })}`;
    }
    if (settings.notify !== false) await notifyResult(copy.notifyQueueDoneTitle, message, "");
    return { ok: true, flushed, remaining: pending(), message };
  }
  if (lastError) {
    await recordConnection(lastStatus || lastErrorWasFence ? "ok" : "offline");
    return {
      ok: false,
      flushed: 0,
      remaining: pending(),
      reason: "offline",
      message: lastError || copy.queueOffline,
    };
  }
  return { ok: true, flushed: 0, remaining: pending(), message: copy.queueNothing };
}
