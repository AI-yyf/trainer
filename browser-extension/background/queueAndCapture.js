'use strict';

// Capture pipeline: queue lock, notifications, deep links, badge, capture execution & flush.

function withQueueLock(task) {
  const run = queueMutationChain.then(task, task);
  queueMutationChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

function dict() {
  return TrainerCapture.activeCopy();
}

// ---------------------------------------------------------------- menus ----


async function readNotificationLinks() {
  const stored = await chrome.storage.local.get({ [NOTIFICATION_LINKS_KEY]: {} });
  const links = stored[NOTIFICATION_LINKS_KEY];
  return links && typeof links === 'object' ? links : {};
}

async function notifyResult(title, message, deepLink) {
  const options = {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('icons/icon128.png'),
    title,
    message
  };
  try {
    await chrome.notifications.create(RESULT_NOTIFICATION_ID, options);
    const links = await readNotificationLinks();
    if (deepLink) {
      links[RESULT_NOTIFICATION_ID] = deepLink;
    } else {
      delete links[RESULT_NOTIFICATION_ID];
    }
    await chrome.storage.local.set({ [NOTIFICATION_LINKS_KEY]: links });
  } catch (error) {
    console.warn('Trainer Capture notification failed:', error);
  }
}


function isAllowedDeepLinkUrl(url) {
  const target = String(url || '').trim();
  if (!target) {
    return false;
  }
  try {
    const parsed = new URL(target);
    return ALLOWED_DEEP_LINK_PROTOCOLS.has(parsed.protocol.toLowerCase());
  } catch (_error) {
    return false;
  }
}

async function openDeepLink(url) {
  const target = String(url || '').trim();
  if (!isAllowedDeepLinkUrl(target)) {
    return false;
  }
  try {
    await chrome.tabs.create({ url: target });
    return true;
  } catch (error) {
    console.warn('Trainer Capture could not open deep link:', error);
    return false;
  }
}


async function updateBadge() {
  try {
    const [auth, queue, drafts] = await Promise.all([
      TrainerCapture.loadAuth(),
      TrainerCapture.loadQueue(),
      TrainerCapture.loadDraftQueue()
    ]);
    const pending = queue.length + drafts.length;
    let text = '';
    if (!auth.credential) {
      text = pending ? String(pending) : '!';
    } else if (pending) {
      text = String(pending);
    }
    await chrome.action.setBadgeText({ text });
    if (text) {
      await chrome.action.setBadgeBackgroundColor({ color: BADGE_BACKGROUND });
    }
  } catch (error) {
    console.warn('Trainer Capture badge update failed:', error);
  }
}

// --------------------------------------------------------------- targets ----

function resolveCaptureTarget(menuId, info, tab) {
  const pageUrl = String(info.pageUrl || (tab && tab.url) || '').trim();
  const tabTitle = tab && tab.title ? String(tab.title).trim() : '';
  const archive = menuId === MENU_IDS.archive || menuId === MENU_IDS.archiveLink;
  if (menuId !== MENU_IDS.save && !archive) {
    return null;
  }
  const download = archive;

  // A click on a link saves the link; everywhere else the page is the target.
  const linkUrl = String(info.linkUrl || '').trim();
  let sourceUrl = linkUrl || pageUrl;
  if (!TrainerCapture.httpUrlOnly(sourceUrl)) {
    return null;
  }
  if (download) {
    const label = TrainerCapture.repoLabel(sourceUrl);
    if (label) {
      try {
        const parsedRepoUrl = new URL(sourceUrl);
        const cleanHost = parsedRepoUrl.hostname.replace(/^www\./i, '').toLowerCase();
        sourceUrl = `https://${cleanHost}/${label}`;
      } catch (_error) {
        // Keep original URL if parsing fails.
      }
    }
  }
  const kind = TrainerCapture.detectKind(sourceUrl);
  const isLink = Boolean(linkUrl);
  const title = isLink
    ? String(info.linkText || '').trim() || null
    : tabTitle || null;
  if (TrainerCapture.isRepoKind(kind)) {
    if (!TrainerCapture.repoLabel(sourceUrl)) {
      return { invalid: 'github' };
    }
    return {
      url: sourceUrl,
      kind,
      title: null,
      download,
      source: isLink ? 'menu-link' : kind === 'github_repo' ? 'menu-github' : 'menu-repo'
    };
  }
  return {
    url: sourceUrl,
    kind,
    title,
    download,
    source: isLink ? 'menu-link' : 'menu-page'
  };
}

// --------------------------------------------------------------- capture ----

async function sendCaptureWithRecovery(payload, auth) {
  let result = await TrainerCapture.sendCapture(auth.baseUrl, auth.credential, payload);
  if (!result.transportError || !auth.baseUrl) {
    return result;
  }
  // The sidecar may have restarted on another managed port; re-discover once
  // and retry with the same credential (client_capture_id keeps it idempotent).
  // Only switch to an instance that actually accepts the credential.
  const recoveredBaseUrl = await findPairedBaseUrl(auth);
  if (!recoveredBaseUrl) {
    return result;
  }
  await TrainerCapture.saveAuth(recoveredBaseUrl, auth.credential, auth.workspaceId);
  result = await TrainerCapture.sendCapture(recoveredBaseUrl, auth.credential, payload);
  return result;
}

function buildHistoryEntry(target, status, message, response) {
  return {
    url: target.url,
    kind: TrainerCapture.normalizeKind(target.kind),
    title: target.title || '',
    status,
    message,
    resourceId: response && response.resourceId ? response.resourceId : '',
    deepLink: response && response.deepLink ? response.deepLink : '',
    download: target.download === true,
    savedPath: (response && response.savedPath) || '',
    targetDir: target.download === true ? String(target.targetDir || '') : '',
    dedupKey: trainerDedupKey(target),
    at: new Date().toISOString()
  };
}

function trainerDedupKey(target) {
  return TrainerCapture.buildDedupKey({
    url: target.url,
    kind: target.kind,
    download: target.download,
    targetDir: target.targetDir,
    workspaceId: target.workspaceId,
    captureMode: target.captureMode,
    selection: target.selection
  });
}

/** Persist the last observed sidecar reachability for the popup's three states. */
async function recordConnection(state) {
  try {
    await TrainerCapture.saveConnection(state);
  } catch (error) {
    console.warn('Trainer Capture could not persist the connection state:', error);
  }
}

/**
 * Run one capture end to end. Returns a status payload the popup / content
 * script can render:
 *   ok | duplicated | duplicate-local | queued | unpaired | failed
 *
 * A download capture (`target.download`) is the same pipeline with
 * `download: true` + `target_dir` in the payload; the sidecar answers with
 * `saved_path`, which the notification and the history entry carry.
 */
async function runCapture(target, options) {
  const settings = options || {};
  const copy = dict();
  const url = TrainerCapture.normalizeCaptureUrl(target.url);
  if (!url) {
    const message = copy.captureNoUrl;
    if (settings.notify !== false) {
      await notifyResult(copy.notifyFailedTitle, message, '');
    }
    return { status: 'failed', message, deepLink: '' };
  }

  const kind = TrainerCapture.normalizeKind(target.kind);
  const download = target.download === true && TrainerCapture.supportsDownload(kind);
  const normalizedTarget = {
    url,
    kind,
    title: target.title || '',
    selection: target.selection || '',
    // The mode is part of the request: "link only" and "this selection" are
    // different captures, and a queued capture has to keep the one the learner
    // chose.
    captureMode: target.captureMode === 'link' || target.captureMode === 'selection'
      ? target.captureMode
      : undefined,
    bindFocusId: String(target.bindFocusId || target.bind_focus_id || '').trim(),
    bindPlanId: String(target.bindPlanId || target.bind_plan_id || '').trim(),
    bindPlanRevision: typeof target.bindPlanRevision === 'number' ? target.bindPlanRevision : undefined,
    download,
    targetDir: download ? String(target.targetDir || '') : ''
  };

  let [auth, history, queue, storedTargetDir] = await Promise.all([
    TrainerCapture.loadAuth(),
    TrainerCapture.loadHistory(),
    TrainerCapture.loadQueue(),
    TrainerCapture.loadTargetDir()
  ]);
  // A user action must land in the window they are using right now.
  const auto = await ensureAutoPair({ force: true });
  if (auto.ok) {
    auth = auto.auth;
  }
  auth = await usableAuth(auth);

  // A right-click download carries no folder of its own: it uses the folder the
  // popup last saved. Resolve it *before* the dedup key, so a menu download and
  // a popup download of the same file into the same folder share one identity.
  if (download && !normalizedTarget.targetDir) {
    normalizedTarget.targetDir = storedTargetDir || TrainerCapture.DEFAULT_TARGET_DIR;
  }
  const dedupKey = trainerDedupKey({
    ...normalizedTarget,
    workspaceId: auth.workspaceId || ''
  });
  const clientCaptureId = TrainerCapture.createClientCaptureId();

  const label = TrainerCapture.captureLabel(normalizedTarget) || url;
  // Only the pending queue may short-circuit locally: a past SUCCESS record
  // must not impersonate this capture, because the resource may have been
  // deleted or the user may want a fresh download (T-0011). The server owns
  // existence/dedupe and answers with the real result.
  const duplicate = TrainerCapture.findLocalDuplicate({ history: [], queue }, dedupKey);
  if (duplicate && duplicate.where === "queue") {
    const deepLink =
      duplicate.entry.deepLink || TrainerCapture.buildDeepLink(duplicate.entry.resourceId);
    const savedPath = duplicate.entry.savedPath || '';
    let message;
    if (download && savedPath) {
      message = TrainerCapture.formatCopy(copy.captureDownloadedDeduped, { path: savedPath });
    } else if (duplicate.where === 'queue') {
      message = TrainerCapture.formatCopy(copy.captureDuplicateQueued, { title: label });
    } else {
      message = TrainerCapture.formatCopy(copy.captureDuplicateLocal, { title: label });
    }
    if (settings.notify !== false) {
      await notifyResult(download ? copy.notifyDownloadTitle : copy.notifyLibraryTitle, message, deepLink);
    }
    return {
      status: duplicate.where === 'queue' ? 'queued' : 'duplicate-local',
      message,
      deepLink,
      resourceId: duplicate.entry.resourceId || ''
    };
  }

  if (!auth.credential || !auth.baseUrl) {
    // Zero-code onboarding: a capture taken before Trainer is reachable is
    // queued, never rejected. The queue item carries no workspace yet; the
    // sidecar binds it to whichever workspace auto-pairs first.
    const item = TrainerCapture.createQueueItem({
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
      workspaceId: auth.workspaceId || ''
    });
    const enqueued = await withQueueLock(async () => {
      const fresh = await TrainerCapture.loadQueue();
      const next = TrainerCapture.enqueueCapture(fresh, item, TrainerCapture.LIMITS.queue);
      if (!next.rejectedFull) {
        await TrainerCapture.saveQueue(next.queue);
      }
      return next;
    });
    if (enqueued.rejectedFull) {
      const message = TrainerCapture.formatCopy(copy.captureQueueFull, {});
      if (settings.notify !== false) {
        await notifyResult(copy.notifyFailedTitle, message, '');
      }
      await updateBadge();
      return { status: 'failed', message, deepLink: '' };
    }
    const queueMessage = TrainerCapture.formatCopy(
      download ? copy.captureDownloadQueued : copy.captureQueued,
      { count: enqueued.queue.length }
    );
    await TrainerCapture.recordHistory(
      buildHistoryEntry(normalizedTarget, 'queued', queueMessage, null)
    );
    await recordConnection('offline');
    if (settings.notify !== false) {
      await notifyResult(
        download ? copy.notifyDownloadTitle : copy.notifyQueuedTitle,
        queueMessage,
        ''
      );
    }
    await updateBadge();
    return { status: 'queued', message: queueMessage, queueLength: enqueued.queue.length };
  }

  const payload = TrainerCapture.buildCapturePayload({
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
    workspaceId: auth.workspaceId
  });

  if (settings.notify !== false) {
    await notifyResult(
      download ? copy.notifyDownloadTitle : copy.notifyLibraryTitle,
      download ? copy.downloadBusy : copy.notifyPending,
      ''
    );
  }

  let response = await sendCaptureWithRecovery(payload, auth);

  if (response.unauthorized) {
    const recoveredBaseUrl = await findPairedBaseUrl(auth);
    if (recoveredBaseUrl && recoveredBaseUrl !== auth.baseUrl) {
      await TrainerCapture.saveAuth(recoveredBaseUrl, auth.credential, auth.workspaceId);
      auth = { ...auth, baseUrl: recoveredBaseUrl };
      response = await sendCaptureWithRecovery(payload, auth);
    }
  }

  if (response.ok) {
    const status = response.deduped ? 'duplicated' : 'ok';
    const savedPath = response.savedPath || '';
    const message =
      download && savedPath
        ? TrainerCapture.formatCopy(
            response.deduped ? copy.captureDownloadedDeduped : copy.captureDownloaded,
            { path: savedPath }
          )
        : TrainerCapture.formatCopy(
            response.deduped ? copy.captureDeduped : copy.captureSuccess,
            { title: label }
          );
    await TrainerCapture.recordHistory(
      buildHistoryEntry(normalizedTarget, status, message, response)
    );
    await TrainerCapture.clearNotice();
    await recordConnection('ok');
    if (settings.notify !== false) {
      // A completed download names the saved path and offers the deep link
      // back into VS Code (clicking the notification opens it).
      const body = download && savedPath ? `${message}\n${copy.openInVsCode}` : message;
      await notifyResult(download ? copy.notifyDownloadTitle : copy.notifyLibraryTitle, body, response.deepLink);
    }
    await updateBadge();
    return {
      status,
      message,
      deepLink: response.deepLink,
      resourceId: response.resourceId,
      savedPath,
      deduped: response.deduped
    };
  }

  if (response.unauthorized) {
    // The sidecar may have been reset or re-paired while this browser kept the
    // old credential. Drop it (keep the base URL so discovery retries that
    // same Trainer window first) and keep the capture instead of losing it to
    // a stale token.
    await TrainerCapture.clearStaleCredential();
    resetAutoPairCache();
  }

  if (!response.retryable && !response.unauthorized) {
    // Permanent failure (e.g. network-disabled workspace, read-only workspace):
    // record it and never queue it.
    const message = TrainerCapture.formatCopy(copy.captureFailed, { message: response.message });
    await TrainerCapture.recordHistory(buildHistoryEntry(normalizedTarget, 'failed', message, null));
    await recordConnection('ok');
    if (settings.notify !== false) {
      await notifyResult(copy.notifyFailedTitle, message, '');
    }
    await updateBadge();
    return { status: 'failed', message, deepLink: '' };
  }

  // Transient failure (offline / timeout / 5xx): queue for automatic delivery.
  const item = TrainerCapture.createQueueItem({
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
    workspaceId: auth.workspaceId
  });
  // Re-read and persist under the lock: a save after the lock releases lets a
  // concurrent capture/flush read stale state and erase the just-enqueued item.
  const enqueued = await withQueueLock(async () => {
    const fresh = await TrainerCapture.loadQueue();
    const next = TrainerCapture.enqueueCapture(fresh, item, TrainerCapture.LIMITS.queue);
    if (!next.rejectedFull) {
      await TrainerCapture.saveQueue(next.queue);
    }
    return next;
  });
  if (enqueued.rejectedFull) {
    const message = TrainerCapture.formatCopy(copy.captureQueueFull, {});
    if (settings.notify !== false) {
      await notifyResult(copy.notifyFailedTitle, message, '');
    }
    await updateBadge();
    return { status: 'failed', message, deepLink: '' };
  }
  const queueMessage = TrainerCapture.formatCopy(
    download ? copy.captureDownloadQueued : copy.captureQueued,
    { count: enqueued.queue.length }
  );
  await TrainerCapture.recordHistory(
    buildHistoryEntry(normalizedTarget, 'queued', queueMessage, null)
  );
  // A 5xx/timeout means "reachable but did not finish", not "Trainer is gone".
  await recordConnection(response.status ? 'ok' : 'offline');
  await updateBadge();

  if (settings.notify !== false) {
    await notifyResult(
      download ? copy.notifyDownloadTitle : copy.notifyQueuedTitle,
      queueMessage,
      ''
    );
  }
  return { status: 'queued', message: queueMessage, queueLength: enqueued.queue.length };
}

// ------------------------------------------------------------ queue flush --

async function flushQueue(options) {
  // Serialized against captures so items added while a flush runs are never
  // overwritten by the flush's final save.
  return withQueueLock(() => flushQueueLocked(options));
}

async function flushQueueLocked(options) {
  const settings = options || {};
  const copy = dict();
  let auth = await usableAuth(await TrainerCapture.loadAuth());
  if (!auth.credential || !auth.baseUrl) {
    const auto = await ensureAutoPair();
    if (auto.ok) {
      auth = await usableAuth(auto.auth);
    }
  }
  let queue = await TrainerCapture.loadQueue();
  let drafts = await TrainerCapture.loadDraftQueue();
  const pending = () => queue.length + drafts.length;

  if (!auth.credential || !auth.baseUrl) {
    return {
      ok: false,
      flushed: 0,
      remaining: pending(),
      reason: 'unpaired',
      message: copy.queueUnpaired
    };
  }
  if (!pending()) {
    await updateBadge();
    return { ok: true, flushed: 0, remaining: 0, message: copy.queueEmpty };
  }

  let flushed = 0;
  let lastError = '';
  let lastStatus = 0;
  let lastErrorWasFence = false;
  let stop = false;
  let capturePasses = queue.length;
  let draftPasses = drafts.length;
  const savedPaths = [];

  // Captures and downloads first. One pass visits each queued capture at most
  // once: a retryable head item yields its turn instead of wedging the queue.
  while (queue.length && !stop && capturePasses > 0) {
    capturePasses -= 1;
    const item = TrainerCapture.takeNextQueueItem(queue);
    const unscopedBlocked = !item.workspaceId && settings.allowUnscopedBind !== true;
    const crossWorkspaceBlocked = Boolean(
      item.workspaceId && auth.workspaceId && item.workspaceId !== auth.workspaceId
    );
    if (unscopedBlocked || crossWorkspaceBlocked) {
      await TrainerCapture.saveNotice(copy.queueWorkspaceChanged);
      queue = TrainerCapture.markQueueAttempt(
        queue,
        item.clientCaptureId,
        copy.queueWorkspaceChanged
      );
      lastError = copy.queueWorkspaceChanged;
      lastStatus = 0;
      lastErrorWasFence = true;
      // A fenced item must not block work that belongs to the current
      // workspace. Keep it for the workspace it was captured under and try the
      // rest of the queue.
      queue = TrainerCapture.rotateQueueItem(queue, item.clientCaptureId);
      continue;
    }
    const effectiveItem =
      !item.workspaceId && settings.allowUnscopedBind === true && auth.workspaceId
        ? Object.assign({}, item, { workspaceId: auth.workspaceId })
        : item;
    if (effectiveItem !== item) {
      queue = queue.map((entry) =>
        entry.clientCaptureId === item.clientCaptureId ? effectiveItem : entry
      );
    }
    const payload = TrainerCapture.buildCapturePayload(effectiveItem);
    const response = await sendCaptureWithRecovery(payload, auth);

    if (response.ok) {
      queue = TrainerCapture.dequeueCapture(queue, item.clientCaptureId);
      flushed += 1;
      const status = response.deduped ? 'duplicated' : 'ok';
      const itemLabel = TrainerCapture.captureLabel(item) || item.url;
      const message =
        item.download === true && response.savedPath
          ? TrainerCapture.formatCopy(
              response.deduped ? copy.captureDownloadedDeduped : copy.captureDownloaded,
              { path: response.savedPath }
            )
          : TrainerCapture.formatCopy(
              response.deduped ? copy.captureDeduped : copy.captureSuccess,
              { title: itemLabel }
            );
      if (item.download === true && response.savedPath) {
        savedPaths.push(response.savedPath);
      }
      await TrainerCapture.recordHistory(
        buildHistoryEntry(
          {
            url: item.url,
            kind: item.kind,
            title: item.title,
            download: item.download,
            targetDir: item.targetDir
          },
          status,
          message,
          response
        )
      );
      continue;
    }

    if (response.retryable) {
      queue = TrainerCapture.markQueueAttempt(queue, item.clientCaptureId, response.message);
      lastError = response.message;
      lastStatus = Number(response.status) || 0;
      queue = TrainerCapture.rotateQueueItem(queue, item.clientCaptureId);
      continue;
    }

    if (response.unauthorized) {
      const recoveredBaseUrl = await findPairedBaseUrl(auth);
      if (recoveredBaseUrl && recoveredBaseUrl !== auth.baseUrl) {
        await TrainerCapture.saveAuth(recoveredBaseUrl, auth.credential, auth.workspaceId);
        auth = { ...auth, baseUrl: recoveredBaseUrl };
        queue = TrainerCapture.markQueueAttempt(queue, item.clientCaptureId, response.message);
        continue;
      }
      await TrainerCapture.saveNotice(response.message || copy.errUnauthorized);
      // A stale credential must not wedge the queue: drop it (keep the base
      // URL so the next flush pairs with the same Trainer window again) and
      // keep the item for that retry.
      await TrainerCapture.clearStaleCredential();
      resetAutoPairCache();
      await recordConnection('offline');
      queue = TrainerCapture.markQueueAttempt(queue, item.clientCaptureId, response.message);
      lastError = response.message;
      lastStatus = 0;
      stop = true;
      break;
    }

    // Permanent failure: drop the item so the queue cannot wedge forever.
    queue = TrainerCapture.dequeueCapture(queue, item.clientCaptureId);
    const message = TrainerCapture.formatCopy(copy.captureFailed, { message: response.message });
    await TrainerCapture.recordHistory(
      buildHistoryEntry(
        {
          url: item.url,
          kind: item.kind,
          title: item.title,
          download: item.download,
          targetDir: item.targetDir
        },
        'failed',
        message,
        null
      )
    );
  }

  // Coach drafts (selections) follow captures, same workspace fence and
  // one-pass rotation.
  while (drafts.length && !stop && draftPasses > 0) {
    draftPasses -= 1;
    const draft = TrainerCapture.takeNextDraft(drafts);
    const unscopedDraftBlocked = !draft.workspaceId && settings.allowUnscopedBind !== true;
    const crossWorkspaceDraftBlocked = Boolean(
      draft.workspaceId && auth.workspaceId && draft.workspaceId !== auth.workspaceId
    );
    if (unscopedDraftBlocked || crossWorkspaceDraftBlocked) {
      await TrainerCapture.saveNotice(copy.queueWorkspaceChanged);
      drafts = TrainerCapture.markDraftAttempt(
        drafts,
        draft.clientDraftId,
        copy.queueWorkspaceChanged
      );
      lastError = copy.queueWorkspaceChanged;
      lastStatus = 0;
      lastErrorWasFence = true;
      drafts = TrainerCapture.rotateDraft(drafts, draft.clientDraftId);
      continue;
    }
    if (!draft.workspaceId && settings.allowUnscopedBind === true && auth.workspaceId) {
      drafts = drafts.map((entry) =>
        entry.clientDraftId === draft.clientDraftId
          ? Object.assign({}, entry, { workspaceId: auth.workspaceId })
          : entry
      );
    }
    const payload = TrainerCapture.buildCoachDraftPayload({
      selection: draft.selection,
      url: draft.url,
      title: draft.title,
      question: draft.question,
      sourceKind: draft.sourceKind,
      clientId: draft.clientDraftId
    });
    const result = await TrainerCapture.sendCoachDraft(auth.baseUrl, auth.credential, payload);
    if (result.ok) {
      drafts = TrainerCapture.dequeueDraft(drafts, draft.clientDraftId);
      flushed += 1;
      await TrainerCapture.recordHistory(
        buildHistoryEntry(
          {
            url: draft.url,
            kind: 'web',
            title: draft.title || draft.selection.slice(0, 60)
          },
          'ok',
          copy.coachSent,
          null
        )
      );
      continue;
    }
    if (result.unauthorized) {
      const recoveredBaseUrl = await findPairedBaseUrl(auth);
      if (recoveredBaseUrl && recoveredBaseUrl !== auth.baseUrl) {
        await TrainerCapture.saveAuth(recoveredBaseUrl, auth.credential, auth.workspaceId);
        auth = { ...auth, baseUrl: recoveredBaseUrl };
        drafts = TrainerCapture.markDraftAttempt(drafts, draft.clientDraftId, result.message);
        continue;
      }
      await TrainerCapture.saveNotice(result.message || copy.errUnauthorized);
      await TrainerCapture.clearStaleCredential();
      resetAutoPairCache();
      await recordConnection('offline');
      drafts = TrainerCapture.markDraftAttempt(drafts, draft.clientDraftId, result.message);
      lastError = result.message;
      lastStatus = 0;
      stop = true;
      break;
    }
    if (result.status && result.status !== 429 && !TrainerCapture.isRetryableStatus(result.status)) {
      drafts = TrainerCapture.dequeueDraft(drafts, draft.clientDraftId);
      const message = TrainerCapture.formatCopy(copy.coachFailed, { message: result.message });
      await TrainerCapture.recordHistory(
        buildHistoryEntry({ url: draft.url, kind: 'web', title: draft.title || draft.selection.slice(0, 60) }, 'failed', message, null)
      );
      continue;
    }
    drafts = TrainerCapture.markDraftAttempt(drafts, draft.clientDraftId, result.message);
    lastError = result.message;
    lastStatus = Number(result.status) || 0;
    drafts = TrainerCapture.rotateDraft(drafts, draft.clientDraftId);
  }

  await TrainerCapture.saveQueue(queue);
  await TrainerCapture.saveDraftQueue(drafts);
  const remainingFenced =
    queue.some((entry) => !entry.workspaceId || (auth.workspaceId && entry.workspaceId !== auth.workspaceId)) ||
    drafts.some((entry) => !entry.workspaceId || (auth.workspaceId && entry.workspaceId !== auth.workspaceId));
  if (flushed > 0 && !remainingFenced) {
    await TrainerCapture.clearNotice();
  }
  await updateBadge();

  if (flushed > 0) {
    await recordConnection('ok');
    let message = TrainerCapture.formatCopy(copy.queueFlushed, { count: flushed });
    if (savedPaths.length === 1) {
      message = `${message}\n${TrainerCapture.formatCopy(copy.captureDownloaded, { path: savedPaths[0] })}`;
    }
    if (settings.notify !== false) {
      await notifyResult(copy.notifyQueueDoneTitle, message, '');
    }
    return { ok: true, flushed, remaining: pending(), message };
  }
  if (lastError) {
    await recordConnection(lastStatus || lastErrorWasFence ? 'ok' : 'offline');
    return {
      ok: false,
      flushed: 0,
      remaining: pending(),
      reason: 'offline',
      message: lastError || copy.queueOffline
    };
  }
  return { ok: true, flushed: 0, remaining: pending(), message: copy.queueNothing };
}

// ------------------------------------------------------------- state/UI ----

