'use strict';

/**
 * Trainer Capture — background service worker.
 *
 * Owns the whole capture pipeline: right-click menus, pairing state, capture
 * submission, the offline queue, notifications and the deep links back into
 * the Trainer host.
 *
 * Data-channel discipline: nothing is injected into pages, no cookies or page
 * bodies are read. The worker forwards only what the user explicitly captured
 * ({url, kind, title} or a selected passage) to the local sidecar, which does
 * all fetching, snapshotting and authoritative deduplication. The single
 * destination is the resource library — there is deliberately no "pending
 * learning queue" concept anywhere in this extension.
 *
 * Two capture actions per source: "add to the library" (the base action) and,
 * for PDFs and GitHub repositories, "download into the library"
 * (`download: true` + `target_dir`). Downloads queue offline exactly like
 * library captures and replay with the same client_capture_id.
 */

importScripts('shared.js');

const TrainerCapture = self.TrainerCapture;

const MENU_IDS = {
  ask: 'trainer-ask',
  save: 'trainer-save',
  archive: 'trainer-archive',
  archiveLink: 'trainer-archive-link'
};

const FLUSH_ALARM = 'trainer-capture-flush';
const FLUSH_PERIOD_MINUTES = 1;
const RELAY_ALARM = 'trainer-capture-relay';
const RELAY_PERIOD_MINUTES = 1;
const RELAY_POLL_WAIT_SECONDS = 10;
const RELAY_MAX_TAB_TIMEOUT_MS = 12000;
const RELAY_MAX_EMPTY_POLLS_PER_WAKE = 6;
const RESULT_NOTIFICATION_ID = 'trainer-capture-result';
const NOTIFICATION_LINKS_KEY = 'trainerCapture.notificationLinks';
const BADGE_BACKGROUND = '#4338CA';
const REPO_PAGE_PATTERNS = [
  'https://github.com/*',
  'https://www.github.com/*',
  'https://gitee.com/*',
  'https://www.gitee.com/*',
  'https://gitlab.com/*',
  'https://www.gitlab.com/*'
];
// Match patterns are intentionally loose: the submenu only offers the PDF
// actions, the handler re-validates the real URL before capturing.
const PDF_PATTERNS = ['*://*/*.pdf*'];

// Every queue mutation runs through one serialized critical section.
// Concurrent captures, flushes and capacity checks must never read a stale
// snapshot and overwrite each other (issue T-0006).
let queueMutationChain = Promise.resolve();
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

async function ensureMenus() {
  await chrome.contextMenus.removeAll();
  const copy = dict();
  // Three natural actions, one level deep. "Ask" carries a selection into the
  // side panel; "Save" adds the page or link under the pointer to the library
  // (a PDF is imported, a GitHub repository as README + structure); "Archive"
  // downloads the original of a PDF or repository into the library, so it is
  // offered only where there is one.
  chrome.contextMenus.create({
    id: MENU_IDS.ask,
    title: copy.menuAsk,
    contexts: ['selection']
  });
  chrome.contextMenus.create({
    id: MENU_IDS.save,
    title: copy.menuSave,
    contexts: ['page', 'link']
  });
  // "Archive" has the original of a PDF or a repository, so it is offered only
  // where there is one. A page and a link are two items: Chrome matches target
  // patterns against the link (or media source) under the pointer alone, so a
  // single item carrying them would never show on the page itself.
  chrome.contextMenus.create({
    id: MENU_IDS.archive,
    title: copy.menuArchive,
    contexts: ['page'],
    documentUrlPatterns: [...PDF_PATTERNS, ...REPO_PAGE_PATTERNS]
  });
  chrome.contextMenus.create({
    id: MENU_IDS.archiveLink,
    title: copy.menuArchive,
    contexts: ['link'],
    targetUrlPatterns: [...PDF_PATTERNS, ...REPO_PAGE_PATTERNS]
  });
}

// --------------------------------------------------------- notifications ----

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

const ALLOWED_DEEP_LINK_PROTOCOLS = new Set(['https:', 'http:', 'vscode:', 'vscode-insiders:']);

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

chrome.notifications.onClicked.addListener((notificationId) => {
  void (async () => {
    const links = await readNotificationLinks();
    const target = links[notificationId];
    if (!target) {
      return;
    }
    await openDeepLink(target);
  })();
});

// ---------------------------------------------------------------- badge ----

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
  const sourceUrl = linkUrl || pageUrl;
  if (!TrainerCapture.httpUrlOnly(sourceUrl)) {
    return null;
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
  await TrainerCapture.saveAuth(recoveredBaseUrl, auth.credential);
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
    targetDir: target.targetDir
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
  const dedupKey = trainerDedupKey(normalizedTarget);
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

  const response = await sendCaptureWithRecovery(payload, auth);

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
        await TrainerCapture.saveAuth(recoveredBaseUrl, auth.credential);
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
      await TrainerCapture.clearAuth();
      resetAutoPairCache();
      drafts = TrainerCapture.markDraftAttempt(
        drafts,
        draft.clientDraftId,
        result.message
      );
      lastError = result.message;
      lastStatus = 0;
      stop = true;
      break;
    }
    if (result.status && result.status !== 429 && !TrainerCapture.isRetryableStatus(result.status)) {
      drafts = TrainerCapture.dequeueDraft(drafts, draft.clientDraftId);
      const message = TrainerCapture.formatCopy(copy.coachFailed, { message: result.message });
      await TrainerCapture.recordHistory(
        buildHistoryEntry(
          {
            url: draft.url,
            kind: 'web',
            title: draft.title || draft.selection.slice(0, 60)
          },
          'failed',
          message,
          null
        )
      );
      continue;
    }
    drafts = TrainerCapture.markDraftAttempt(
      drafts,
      draft.clientDraftId,
      result.message
    );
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

let autoPairPromise = null;
let autoPairInFlightRePair = false;
let autoPairInFlightStaleCredential = '';
let lastAutoPairAt = 0;
let lastAutoPairResult = null;
// The sidecar that last answered "pair this extension first", if any.
let lastPairingNeededUrl = '';
/** The sidecar that asked for the code survives worker restarts in storage. */
async function loadPairingNeededUrl() {
  if (lastPairingNeededUrl) {
    return lastPairingNeededUrl;
  }
  const stored = await chrome.storage.local.get({
    [TrainerCapture.STORAGE_KEYS.pairingNeededUrl]: ''
  });
  lastPairingNeededUrl = String(stored[TrainerCapture.STORAGE_KEYS.pairingNeededUrl] || '');
  return lastPairingNeededUrl;
}

async function rememberPairingNeededUrl(baseUrl) {
  lastPairingNeededUrl = String(baseUrl || '');
  await chrome.storage.local.set({
    [TrainerCapture.STORAGE_KEYS.pairingNeededUrl]: lastPairingNeededUrl
  });
}

function resetAutoPairCache() {
  lastAutoPairAt = 0;
  lastAutoPairResult = null;
}

/**
 * Redeem a pre-seeded single-use handshake credential written into the
 * unpacked bundle directory by VS Code (`bootstrap-pair.json`). Once redeemed,
 * the sidecar trusts this extension's origin so all future connections are
 * zero-code via `/browser/auto-pair`.
 */
async function redeemBootstrapSeed(candidateUrls) {
  const seed = await TrainerCapture.readBootstrapPairSeed();
  if (!seed) {
    return null;
  }
  const urls = [
    ...new Set(
      [
        seed.baseUrl,
        ...(Array.isArray(candidateUrls) ? candidateUrls : [])
      ].filter(Boolean)
    )
  ];
  for (const baseUrl of urls) {
    const paired = await TrainerCapture.pairSidecar(baseUrl, seed.code);
    if (paired.ok) {
      await TrainerCapture.markBootstrapSeedConsumed(seed.code);
      const workspaceId = paired.workspaceId || seed.workspaceId;
      const workspaceName = paired.workspaceName || seed.workspaceName;
      const saved = await TrainerCapture.saveAuth(
        paired.baseUrl,
        paired.credential,
        workspaceId,
        Date.now()
      );
      if (workspaceName) {
        await TrainerCapture.saveWorkspaceName(workspaceName);
      }
      await persistPairedSidecarStatus(paired, workspaceId, workspaceName, '');
      await chrome.storage.local.set({
        [TrainerCapture.STORAGE_KEYS.autoPairDisabled]: false
      });
      await recordConnection('ok');
      await rememberPairingNeededUrl('');
      return {
        ok: true,
        auth: Object.assign({}, saved, { workspaceName: workspaceName || '' })
      };
    }
    if (paired.reason === 'rejected' && paired.status !== 404) {
      await TrainerCapture.markBootstrapSeedConsumed(seed.code);
      return null;
    }
  }
  return null;
}

// --------------------------------------------------------------- pin ----

function effectiveRuntimeMode(auth, status) {
  return TrainerCapture.normalizeRuntimeMode((status && status.runtimeMode) || '', {
    baseUrl: auth && auth.baseUrl,
    workspaceId: (auth && auth.workspaceId) || (status && status.workspaceId)
  });
}

function isStandaloneAuth(auth, status) {
  if (!auth || !auth.baseUrl) {
    return false;
  }
  const mode = effectiveRuntimeMode(auth, status);
  if (mode === 'standalone') {
    return true;
  }
  if (mode === 'vscode') {
    return false;
  }
  return !TrainerCapture.isVsCodeManagedBaseUrl(auth.baseUrl);
}

function hasObservedStatus(status) {
  return Boolean(
    status &&
      (status.workspaceId || status.workspaceName || status.sidecarVersion || status.runtimeMode)
  );
}

function versionComparisonForStatus(status) {
  const expected = TrainerCapture.extensionVersion();
  if (!expected) {
    return {
      compatible: true,
      state: 'unknown',
      sidecarVersion: String((status && status.sidecarVersion) || '').trim(),
      expectedVersion: ''
    };
  }
  return TrainerCapture.compareSidecarVersion((status && status.sidecarVersion) || '', expected);
}

function hasLiveVsCodeSidecar(discoveredUrls, ranked) {
  const rankedList = Array.isArray(ranked) ? ranked : [];
  if (rankedList.some((candidate) => !TrainerCapture.isStandaloneCandidate(candidate))) {
    return true;
  }
  const standaloneRankedUrls = new Set(
    rankedList
      .filter((candidate) => TrainerCapture.isStandaloneCandidate(candidate))
      .map((candidate) => candidate.baseUrl)
  );
  return (Array.isArray(discoveredUrls) ? discoveredUrls : []).some(
    (url) => TrainerCapture.isVsCodeManagedBaseUrl(url) && !standaloneRankedUrls.has(url)
  );
}

/**
 * Personal standalone mode (`browser-home.json`) is active only while no live
 * VS Code-hosted sidecar is reachable. Whenever VS Code is running on 8765 or
 * 34891-34911, VS Code takes precedence cleanly; closing VS Code falls back to
 * the personal standalone descriptor.
 */
async function resolveEffectiveBrowserHome() {
  const home = await TrainerCapture.readBrowserHome();
  if (!home) {
    return null;
  }
  const existing = await TrainerCapture.loadAuth();
  const preferredStored =
    existing.baseUrl && TrainerCapture.isVsCodeManagedBaseUrl(existing.baseUrl)
      ? existing.baseUrl
      : '';
  const discovered = await TrainerCapture.discoverSidecar({ storedBaseUrl: preferredStored });
  const managedUrls = (discovered.baseUrls || []).filter((url) =>
    TrainerCapture.isVsCodeManagedBaseUrl(url)
  );
  if (!managedUrls.length) {
    return home;
  }
  const candidates = (
    await Promise.all(managedUrls.map((baseUrl) => TrainerCapture.fetchAutoPairCandidate(baseUrl)))
  ).filter(Boolean);
  return hasLiveVsCodeSidecar(managedUrls, candidates) ? null : home;
}

/**
 * The learner can lock this browser to one Trainer project, so the side panel
 * and every capture stay on it instead of following whichever VS Code window
 * was focused last. Empty means "follow the focused window" (the default).
 */
async function loadPinnedWorkspaceId() {
  if (await resolveEffectiveBrowserHome()) return '';
  const stored = await chrome.storage.local.get({
    [TrainerCapture.STORAGE_KEYS.pinnedWorkspaceId]: ''
  });
  return String(stored[TrainerCapture.STORAGE_KEYS.pinnedWorkspaceId] || '').trim();
}

async function savePinnedWorkspaceId(workspaceId, workspaceName) {
  const value = String(workspaceId || '').trim();
  await chrome.storage.local.set({
    [TrainerCapture.STORAGE_KEYS.pinnedWorkspaceId]: value,
    [TrainerCapture.STORAGE_KEYS.pinnedWorkspaceName]: value ? String(workspaceName || '').trim() : ''
  });
  return value;
}

async function loadPinnedWorkspaceName() {
  const stored = await chrome.storage.local.get({
    [TrainerCapture.STORAGE_KEYS.pinnedWorkspaceName]: ''
  });
  return String(stored[TrainerCapture.STORAGE_KEYS.pinnedWorkspaceName] || '').trim();
}

/**
 * The auth a capture may use. While a project is locked, a pairing with a
 * different project is never used: the capture waits in the queue instead of
 * landing somewhere the learner did not choose.
 */
async function usableAuth(auth) {
  const pinnedWorkspaceId = await loadPinnedWorkspaceId();
  if (!pinnedWorkspaceId || String(auth.workspaceId || '') === pinnedWorkspaceId) {
    return auth;
  }
  return { baseUrl: '', credential: '', workspaceId: pinnedWorkspaceId, workspaceFocusAt: 0 };
}

/** The Trainer windows open right now, most recently focused first. */
async function listProjects() {
  const existing = await TrainerCapture.loadAuth();
  if (await resolveEffectiveBrowserHome()) return { existing, projects: [] };
  const discovered = await TrainerCapture.discoverSidecar({ storedBaseUrl: existing.baseUrl });
  const urls = Array.isArray(discovered.baseUrls) ? discovered.baseUrls : [];
  const candidates = urls.length
    ? (await Promise.all(urls.map((baseUrl) => TrainerCapture.fetchAutoPairCandidate(baseUrl)))).filter(Boolean)
    : [];
  const newestFocus = candidates.reduce((newest, candidate) => Math.max(newest, candidate.focusAt || 0), 0);
  const seen = new Set();
  const projects = [];
  for (const candidate of TrainerCapture.rankAutoPairCandidates(candidates)) {
    if (seen.has(candidate.workspaceId)) {
      continue;
    }
    seen.add(candidate.workspaceId);
    projects.push({
      workspaceId: candidate.workspaceId,
      workspaceName: candidate.workspaceName || candidate.workspaceId,
      focused: newestFocus > 0 && (candidate.focusAt || 0) === newestFocus
    });
  }
  return { existing, projects };
}

let autoReloadInFlight = false;

async function hasOpenExtensionUi() {
  try {
    if (
      typeof chrome === 'undefined' ||
      !chrome.runtime ||
      typeof chrome.runtime.getContexts !== 'function'
    ) {
      return false;
    }
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['SIDE_PANEL', 'POPUP']
    });
    return Array.isArray(contexts) && contexts.length > 0;
  } catch (_error) {
    return false;
  }
}

async function inspectPendingUnpackedUpdate(status) {
  if (!status) {
    return { pending: false, targetVersion: '', reason: 'no_status' };
  }
  const stagedVersion = String(status.stagedExtensionVersion || '').trim();
  const stagedHash = String(status.stagedExtensionHash || '').trim();
  if (!stagedVersion) {
    return { pending: false, targetVersion: '', reason: 'missing_staged' };
  }
  const currentVersion = TrainerCapture.extensionVersion();
  const [installType, ownMarker, lastAttempt] = await Promise.all([
    TrainerCapture.getExtensionInstallType(),
    TrainerCapture.readOwnBundleMarker(),
    TrainerCapture.loadAutoReloadAttempt()
  ]);
  const currentHash = String((ownMarker && ownMarker.contentHash) || '').trim();
  const decision = TrainerCapture.evaluateUnpackedAutoReload({
    installType,
    currentVersion,
    currentHash,
    stagedVersion,
    stagedHash,
    lastAttempt
  });
  return {
    pending: Boolean(decision.shouldReload),
    targetVersion: decision.targetVersion || stagedVersion,
    reason: decision.reason
  };
}

async function maybeAutoReloadUnpackedExtension(status, options) {
  if (!status || autoReloadInFlight) {
    return { reloaded: false, reason: autoReloadInFlight ? 'in_flight' : 'no_status' };
  }
  const stagedVersion = String(status.stagedExtensionVersion || '').trim();
  const stagedHash = String(status.stagedExtensionHash || '').trim();
  if (!stagedVersion) {
    return { reloaded: false, reason: 'missing_staged' };
  }
  const currentVersion = TrainerCapture.extensionVersion();
  const [installType, ownMarker, lastAttempt] = await Promise.all([
    TrainerCapture.getExtensionInstallType(),
    TrainerCapture.readOwnBundleMarker(),
    TrainerCapture.loadAutoReloadAttempt()
  ]);
  const currentHash = String((ownMarker && ownMarker.contentHash) || '').trim();
  const decision = TrainerCapture.evaluateUnpackedAutoReload({
    installType,
    currentVersion,
    currentHash,
    stagedVersion,
    stagedHash,
    lastAttempt
  });
  if (decision.reason === 'up_to_date' && lastAttempt) {
    await TrainerCapture.clearAutoReloadAttempt();
  }
  if (!decision.shouldReload) {
    return { reloaded: false, reason: decision.reason };
  }
  if (options && options.deferIfUiOpen && (await hasOpenExtensionUi())) {
    return {
      reloaded: false,
      reason: 'deferred_ui_open',
      targetVersion: decision.targetVersion
    };
  }
  if (
    typeof chrome === 'undefined' ||
    !chrome.runtime ||
    typeof chrome.runtime.reload !== 'function'
  ) {
    return { reloaded: false, reason: 'reload_unavailable' };
  }
  autoReloadInFlight = true;
  try {
    const persisted = await TrainerCapture.saveAutoReloadAttempt({
      fromVersion: currentVersion,
      fromHash: currentHash,
      targetVersion: decision.targetVersion,
      targetHash: decision.targetHash,
      attemptedAt: Date.now()
    });
    if (!persisted) {
      autoReloadInFlight = false;
      return { reloaded: false, reason: 'attempt_persist_failed' };
    }
    chrome.runtime.reload();
    return {
      reloaded: true,
      reason: decision.reason,
      targetVersion: decision.targetVersion
    };
  } catch (_error) {
    autoReloadInFlight = false;
    return { reloaded: false, reason: 'reload_failed' };
  }
}

async function pollStagedExtensionUpdate() {
  try {
    const auth = await TrainerCapture.loadAuth();
    if (!auth.credential || !auth.baseUrl) {
      return { reloaded: false, reason: 'unpaired' };
    }
    const result = await TrainerCapture.fetchStatus(auth.baseUrl, auth.credential);
    if (!result.ok || !result.status) {
      return { reloaded: false, reason: 'unreachable' };
    }
    const liveStatus = TrainerCapture.normalizeStatusPayload({
      ...result.status,
      runtimeMode: effectiveRuntimeMode(auth, result.status)
    });
    await TrainerCapture.saveStatusCache(liveStatus);
    return await maybeAutoReloadUnpackedExtension(liveStatus, { deferIfUiOpen: true });
  } catch (_error) {
    return { reloaded: false, reason: 'poll_error' };
  }
}

async function persistPairedSidecarStatus(paired, fallbackWorkspaceId, fallbackWorkspaceName, fallbackRuntimeMode) {
  const seeded = TrainerCapture.normalizeStatusPayload({
    workspaceId: paired.workspaceId || fallbackWorkspaceId || '',
    workspaceName: paired.workspaceName || fallbackWorkspaceName || '',
    sidecarVersion: paired.sidecarVersion || '',
    stagedExtensionVersion: paired.stagedExtensionVersion || '',
    stagedExtensionHash: paired.stagedExtensionHash || '',
    runtimeMode: paired.runtimeMode || fallbackRuntimeMode || ''
  });
  await TrainerCapture.saveStatusCache(seeded);
  const versionCheck = versionComparisonForStatus(seeded);
  if (!versionCheck.compatible) {
    await TrainerCapture.saveNotice(TrainerCapture.formatVersionMismatchNotice(versionCheck, dict()));
  } else {
    await TrainerCapture.clearNotice();
  }
  await maybeAutoReloadUnpackedExtension(seeded, { deferIfUiOpen: true });
  return seeded;
}

/**
 * Zero-code connection: discover the loopback sidecar and let it mint a
 * workspace-bound credential. The popup asks for a pair code only when the
 * sidecar answers that it has not authorised this extension yet — once per
 * browser, after which the extension reconnects on its own; it never asks for
 * a port or token. A failed probe is cached for a few seconds so opening the
 * popup does not rescan the whole managed port range twice.
 */
async function ensureAutoPair(options) {
  const forceRePair = Boolean(options && options.forceRePair);
  const force = Boolean(options && (options.force || forceRePair));
  const staleCredential =
    typeof (options && options.staleCredential) === 'string'
      ? options.staleCredential.trim()
      : '';
  if (autoPairPromise) {
    if (
      !forceRePair ||
      (autoPairInFlightRePair && (!staleCredential || autoPairInFlightStaleCredential === staleCredential))
    ) {
      return autoPairPromise;
    }
    const prior = await autoPairPromise.catch(() => null);
    if (staleCredential && prior && prior.ok && prior.auth && prior.auth.credential && prior.auth.credential !== staleCredential) {
      return prior;
    }
  }
  const now = Date.now();
  if (!force && !forceRePair && lastAutoPairResult && now - lastAutoPairAt < 5000) {
    // A cached success is only valid while its credential is still stored: a
    // revoke or a stale-token clear can land between two popup polls.
    const cachedAuth = lastAutoPairResult.ok ? lastAutoPairResult.auth : null;
    if (!cachedAuth) {
      return lastAutoPairResult;
    }
    const cachedStored = await TrainerCapture.loadAuth();
    if (cachedStored.credential && cachedStored.baseUrl === cachedAuth.baseUrl) {
      return lastAutoPairResult;
    }
    resetAutoPairCache();
  }
  autoPairInFlightRePair = forceRePair;
  autoPairInFlightStaleCredential = staleCredential;
  autoPairPromise = (async () => {
    if (forceRePair) {
      // Drop the rejected credential before probing so re-pair always mints a
      // fresh credential (or reports needsPairing) instead of handing back the
      // stale token that just triggered 401. If another recovery already
      // rotated away from staleCredential, preserve the fresh token.
      const beforeClear = await TrainerCapture.loadAuth();
      if (!staleCredential || !beforeClear.credential || beforeClear.credential === staleCredential) {
        await TrainerCapture.clearStaleCredential();
        resetAutoPairCache();
      } else {
        return { ok: true, auth: beforeClear };
      }
    }
    const [existing, cachedStatus, disabled, home] = await Promise.all([
      TrainerCapture.loadAuth(),
      TrainerCapture.loadStatusCache(),
      chrome.storage.local.get({
        [TrainerCapture.STORAGE_KEYS.autoPairDisabled]: false
      }),
      TrainerCapture.readBrowserHome()
    ]);
    const expectedVersion = TrainerCapture.extensionVersion();
    const currentIsStandalone = isStandaloneAuth(existing, cachedStatus);
    const currentVersionMismatch = Boolean(
      expectedVersion && hasObservedStatus(cachedStatus) && !versionComparisonForStatus(cachedStatus).compatible
    );
    if (!force && disabled[TrainerCapture.STORAGE_KEYS.autoPairDisabled]) {
      // Zero-code pairing is off (an explicit revoke set this), but the learner
      // may still pair with a code. Probe without minting so the popup can
      // offer the code form instead of a dead "offline" card.
      const discovered = await TrainerCapture.discoverSidecar({
        storedBaseUrl: existing.baseUrl,
        fallbackBaseUrl: home ? home.baseUrl : ''
      });
      const preferredUrl =
        (discovered.baseUrls || []).find((url) => TrainerCapture.isVsCodeManagedBaseUrl(url)) ||
        discovered.baseUrl ||
        existing.baseUrl ||
        (home ? home.baseUrl : '');
      const needsPairing = Boolean(preferredUrl || discovered.found);
      return {
        ok: false,
        disabled: true,
        needsPairing,
        pairingBaseUrl: preferredUrl
      };
    }
    // The fast path keeps popup polls and periodic flushes cheap for a healthy
    // VS Code pairing. A standalone or version-mismatched pairing still probes
    // (throttled by lastAutoPairAt) so launching VS Code upgrades immediately.
    if (existing.credential && existing.baseUrl && !force && !currentIsStandalone && !currentVersionMismatch) {
      return { ok: true, auth: existing };
    }
    if (!existing.credential) {
      const fastSeeded = await redeemBootstrapSeed([]);
      if (fastSeeded && fastSeeded.ok) {
        return fastSeeded;
      }
    }
    const discovered = await TrainerCapture.discoverSidecar({
      storedBaseUrl: existing.baseUrl || lastPairingNeededUrl,
      fallbackBaseUrl: home ? home.baseUrl : ''
    });
    const discoveredUrls = discovered.baseUrls || [];
    let ranked = [];
    // Several VS Code windows can be open at once. Prefer live VS Code over
    // standalone, matching version over stale, and most recently focused first.
    if (discoveredUrls.length > 0) {
      const candidates = (
        await Promise.all(
          discoveredUrls.map((baseUrl) => TrainerCapture.fetchAutoPairCandidate(baseUrl))
        )
      ).filter(Boolean);
      ranked = TrainerCapture.rankAutoPairCandidates(candidates, { expectedVersion });
    }
    const liveVsCodeAvailable = hasLiveVsCodeSidecar(discoveredUrls, ranked);
    if (home && !liveVsCodeAvailable) {
      if (existing.credential && existing.workspaceId === home.workspaceId && existing.baseUrl === home.baseUrl) {
        return { ok: true, auth: existing };
      }
      let paired = await TrainerCapture.autoPairSidecar(home.baseUrl);
      if (!paired.ok && paired.needsPairing && home.seed) {
        paired = await TrainerCapture.pairSidecar(home.baseUrl, home.seed.code);
      }
      if (!paired.ok || paired.workspaceId !== home.workspaceId) {
        await recordConnection('offline');
        return { ok: false, needsPairing: paired.needsPairing || paired.reason === 'rejected', message: paired.message };
      }
      const saved = await TrainerCapture.saveAuth(home.baseUrl, paired.credential, home.workspaceId);
      await TrainerCapture.saveWorkspaceName(home.workspaceName);
      await persistPairedSidecarStatus(paired, home.workspaceId, home.workspaceName, 'standalone');
      await recordConnection('ok');
      return { ok: true, auth: { ...saved, workspaceName: home.workspaceName } };
    }
    const pinnedWorkspaceId = liveVsCodeAvailable
      ? String((await chrome.storage.local.get({ [TrainerCapture.STORAGE_KEYS.pinnedWorkspaceId]: '' }))[TrainerCapture.STORAGE_KEYS.pinnedWorkspaceId] || '').trim()
      : await loadPinnedWorkspaceId();
    const pinnedCandidates = pinnedWorkspaceId
      ? ranked.filter((candidate) => candidate.workspaceId === pinnedWorkspaceId)
      : [];
    let candidateUrls = discoveredUrls;
    let attemptingVsCodeUpgrade = false;
    if (pinnedWorkspaceId) {
      // Locked: the pinned project's window is the only candidate (the
      // instance this browser already used first). A window that was
      // focused more recently never takes over.
      const alreadyWithPinned = Boolean(
        existing.credential &&
        existing.workspaceId === pinnedWorkspaceId &&
        pinnedCandidates.some((candidate) => candidate.baseUrl === existing.baseUrl)
      );
      if (alreadyWithPinned) {
        // Already paired with the pinned project's sidecar, and it is up:
        // keep that pairing. Every capture asks afresh (force), and pairing
        // again each time minted a new credential per capture — which
        // re-bootstrapped every open panel and reopened its event stream.
        return { ok: true, auth: existing };
      }
      const existingMatchesPinnedReachable = Boolean(
        existing.baseUrl &&
        discoveredUrls.includes(existing.baseUrl) &&
        (!existing.workspaceId || existing.workspaceId === pinnedWorkspaceId)
      );
      candidateUrls = [
        ...(existing.baseUrl &&
        (pinnedCandidates.some((candidate) => candidate.baseUrl === existing.baseUrl) ||
          (pinnedCandidates.length === 0 && existingMatchesPinnedReachable))
          ? [existing.baseUrl]
          : []),
        ...pinnedCandidates.map((candidate) => candidate.baseUrl)
      ].filter((url, index, all) => all.indexOf(url) === index);
    } else if (existing.credential && existing.baseUrl) {
      const existingReachable = discoveredUrls.includes(existing.baseUrl);
      const current = ranked.find((candidate) =>
        candidate.baseUrl === existing.baseUrl && candidate.workspaceId === existing.workspaceId);
      const currentCandidateStandalone = current
        ? TrainerCapture.isStandaloneCandidate(current)
        : currentIsStandalone;
      const currentCandidateVersionOk =
        !expectedVersion ||
        (current
          ? TrainerCapture.compareSidecarVersion(current.sidecarVersion, expectedVersion).compatible
          : !currentVersionMismatch);
      const lastFocus = Math.max(existing.workspaceFocusAt || 0, current?.focusAt || 0);
      const upgradeCandidates = ranked.filter((candidate) => {
        if (candidate.baseUrl === existing.baseUrl) return false;
        const candidateStandalone = TrainerCapture.isStandaloneCandidate(candidate);
        const candidateVersionOk =
          !expectedVersion ||
          TrainerCapture.compareSidecarVersion(candidate.sidecarVersion, expectedVersion).compatible;
        if (currentCandidateStandalone && !candidateStandalone) {
          return true;
        }
        if (!currentCandidateVersionOk && candidateVersionOk && (!candidateStandalone || currentCandidateStandalone)) {
          return true;
        }
        return false;
      });
      const rankedUrlsSet = new Set(ranked.map((candidate) => candidate.baseUrl));
      const unrankedManagedUrls =
        currentCandidateStandalone || !currentCandidateVersionOk
          ? discoveredUrls.filter(
              (url) =>
                url !== existing.baseUrl &&
                TrainerCapture.isVsCodeManagedBaseUrl(url) &&
                !rankedUrlsSet.has(url)
            )
          : [];
      const upgradeUrls = [
        ...upgradeCandidates.map((candidate) => candidate.baseUrl),
        ...unrankedManagedUrls
      ].filter((url, index, all) => all.indexOf(url) === index);
      // A stopped sidecar has no live focus record. Keep its known workspace
      // until it returns or another VS Code workspace gets newer host focus.
      const replacements = ranked.filter((candidate) => {
        if (candidate.workspaceId === existing.workspaceId && candidate.baseUrl !== existing.baseUrl) {
          return true;
        }
        if (candidate.workspaceId === existing.workspaceId) {
          return false;
        }
        if (!currentCandidateStandalone && TrainerCapture.isStandaloneCandidate(candidate)) {
          return false;
        }
        return candidate.focusAt > lastFocus;
      });
      if (upgradeUrls.length > 0) {
        candidateUrls = upgradeUrls;
        attemptingVsCodeUpgrade = currentCandidateStandalone;
      } else if (!existingReachable || !current) {
        const replacementUrls = replacements.map((candidate) => candidate.baseUrl);
        if (replacementUrls.length > 0) {
          candidateUrls = replacementUrls;
        } else if (!existingReachable) {
          // Live VS Code closed: fall back cleanly to any remaining reachable sidecar (including standalone).
          candidateUrls = ranked
            .filter((candidate) => candidate.baseUrl !== existing.baseUrl)
            .map((candidate) => candidate.baseUrl);
        } else {
          candidateUrls = [];
        }
      } else if (replacements.length && replacements[0].focusAt > lastFocus) {
        candidateUrls = [replacements[0].baseUrl];
      } else {
        if (lastFocus > existing.workspaceFocusAt) {
          await TrainerCapture.saveAuth(existing.baseUrl, existing.credential, existing.workspaceId, lastFocus);
          existing.workspaceFocusAt = lastFocus;
        }
        return { ok: true, auth: existing };
      }
    } else if (ranked.length || discoveredUrls.length) {
      const rankedVsCodeUrls = ranked
        .filter((candidate) => !TrainerCapture.isStandaloneCandidate(candidate))
        .map((candidate) => candidate.baseUrl);
      const rankedStandaloneUrls = ranked
        .filter((candidate) => TrainerCapture.isStandaloneCandidate(candidate))
        .map((candidate) => candidate.baseUrl);
      const rankedSet = new Set([...rankedVsCodeUrls, ...rankedStandaloneUrls]);
      const unrankedManagedUrls = discoveredUrls.filter(
        (url) => TrainerCapture.isVsCodeManagedBaseUrl(url) && !rankedSet.has(url)
      );
      const rememberedManaged =
        existing.baseUrl &&
        TrainerCapture.isVsCodeManagedBaseUrl(existing.baseUrl) &&
        !rankedVsCodeUrls.includes(existing.baseUrl) &&
        !unrankedManagedUrls.includes(existing.baseUrl)
          ? [existing.baseUrl]
          : [];
      const remainingUrls = discoveredUrls.filter(
        (url) => !rankedSet.has(url) && !unrankedManagedUrls.includes(url) && !rememberedManaged.includes(url)
      );
      candidateUrls = [
        ...rememberedManaged,
        ...rankedVsCodeUrls,
        ...unrankedManagedUrls,
        ...rankedStandaloneUrls,
        ...remainingUrls
      ];
    }
    let pairingNeededUrl = '';
    for (const baseUrl of candidateUrls) {
      // Do not silently fall back onto a standalone daemon when a live VS Code
      // sidecar already answered and asked for one-time pairing.
      if (
        pairingNeededUrl &&
        TrainerCapture.isVsCodeManagedBaseUrl(pairingNeededUrl) &&
        !TrainerCapture.isVsCodeManagedBaseUrl(baseUrl)
      ) {
        break;
      }
      const paired = await TrainerCapture.autoPairSidecar(baseUrl);
      if (paired.ok) {
        const matchedCandidate = ranked.find(
          (candidate) => candidate.baseUrl === baseUrl && candidate.workspaceId === paired.workspaceId
        );
        const saved = await TrainerCapture.saveAuth(
          paired.baseUrl,
          paired.credential,
          paired.workspaceId,
          matchedCandidate?.focusAt || 0
        );
        await TrainerCapture.saveWorkspaceName(paired.workspaceName);
        await persistPairedSidecarStatus(
          paired,
          paired.workspaceId,
          paired.workspaceName,
          matchedCandidate?.runtimeMode || ''
        );
        await chrome.storage.local.set({
          [TrainerCapture.STORAGE_KEYS.autoPairDisabled]: false
        });
        await recordConnection('ok');
        await rememberPairingNeededUrl('');
        pairingNeededUrl = '';
        return {
          ok: true,
          auth: { ...saved, workspaceName: paired.workspaceName }
        };
      }
      if (paired.needsPairing) {
        // Trainer is running and is waiting for the learner to authorise this
        // extension with a pairing code once; remember where, so the code the
        // learner pastes is redeemed against the window that asked for it.
        pairingNeededUrl = pairingNeededUrl || baseUrl;
      }
    }
    if (pinnedWorkspaceId) {
      // The lock holds even while the pinned project's window is closed:
      // no other window and no bootstrap seed stands in for it.
      if (existing.credential && existing.baseUrl && existing.workspaceId === pinnedWorkspaceId) {
        return { ok: true, auth: existing, pinnedMissing: pinnedCandidates.length === 0 };
      }
      if (pairingNeededUrl) {
        await rememberPairingNeededUrl(pairingNeededUrl);
        return { ok: false, needsPairing: true, pairingBaseUrl: pairingNeededUrl, message: dict().pairCodeHint };
      }
      await recordConnection('offline');
      return { ok: false, message: dict().autoPairFailed, pinnedMissing: true };
    }
    if (pairingNeededUrl && TrainerCapture.isVsCodeManagedBaseUrl(pairingNeededUrl)) {
      const seededVsCode = await redeemBootstrapSeed([pairingNeededUrl, ...candidateUrls]);
      if (seededVsCode && seededVsCode.ok) {
        return seededVsCode;
      }
      await rememberPairingNeededUrl(pairingNeededUrl);
      if (existing.credential && existing.baseUrl) {
        return {
          ok: true,
          auth: existing,
          needsPairing: true,
          preferVsCodeUpgrade: attemptingVsCodeUpgrade || currentIsStandalone,
          pairingBaseUrl: pairingNeededUrl,
          message: dict().pairCodeHint
        };
      }
      await recordConnection('offline');
      return {
        ok: false,
        needsPairing: true,
        pairingBaseUrl: pairingNeededUrl,
        message: dict().pairCodeHint
      };
    }
    if (existing.credential && existing.baseUrl) {
      return { ok: true, auth: existing };
    }
    const seeded = await redeemBootstrapSeed([
      pairingNeededUrl,
      ...candidateUrls,
      ...discoveredUrls
    ]);
    if (seeded && seeded.ok) {
      return seeded;
    }
    await recordConnection('offline');
    if (pairingNeededUrl) {
      await rememberPairingNeededUrl(pairingNeededUrl);
      return {
        ok: false,
        needsPairing: true,
        pairingBaseUrl: pairingNeededUrl,
        message: dict().pairCodeHint
      };
    }
    return { ok: false, message: dict().autoPairFailed };
  })()
    .then((result) => {
      lastAutoPairAt = Date.now();
      lastAutoPairResult = result;
      return result;
    })
    .finally(() => {
      autoPairPromise = null;
      autoPairInFlightRePair = false;
      autoPairInFlightStaleCredential = '';
    });
  return autoPairPromise;
}

/**
 * One-time authorisation: the learner pastes the pairing code Trainer shows,
 * this extension redeems it, and the sidecar remembers this extension's origin
 * so every later connection is zero-code.
 */
async function pairWithCode(rawCode) {
  const secret = TrainerCapture.normalizePairSecret(rawCode);
  if (!secret) {
    return { ok: false, reason: 'invalid_code', message: dict().pairInvalidCode };
  }
  const [auth, home, askedForTheCode] = await Promise.all([
    TrainerCapture.loadAuth(),
    TrainerCapture.readBrowserHome(),
    loadPairingNeededUrl()
  ]);
  // A service worker is torn down whenever it goes idle, so the sidecar that
  // asked for the code is read back from storage. Prefer live VS Code ports
  // ahead of a cached standalone fallback so a VS Code pairing code always
  // reaches VS Code even when `browser-home.json` is installed on disk.
  const discovered = await TrainerCapture.discoverSidecar({
    storedBaseUrl: askedForTheCode || auth.baseUrl,
    fallbackBaseUrl: home ? home.baseUrl : ''
  });
  const discoveredUrls = Array.isArray(discovered.baseUrls) ? discovered.baseUrls : [];
  const managedUrls = discoveredUrls.filter((url) => TrainerCapture.isVsCodeManagedBaseUrl(url));
  const fallbackUrls = discoveredUrls.filter((url) => !TrainerCapture.isVsCodeManagedBaseUrl(url));
  const candidateUrls = [
    ...new Set(
      [
        askedForTheCode,
        auth.baseUrl && TrainerCapture.isVsCodeManagedBaseUrl(auth.baseUrl) ? auth.baseUrl : '',
        ...managedUrls,
        auth.baseUrl,
        home ? home.baseUrl : '',
        ...fallbackUrls,
        discovered.baseUrl
      ].filter(Boolean)
    )
  ];
  for (const baseUrl of candidateUrls) {
    const paired = await TrainerCapture.pairSidecar(baseUrl, secret);
    if (paired.ok) {
      const saved = await TrainerCapture.saveAuth(
        paired.baseUrl,
        paired.credential,
        paired.workspaceId,
        Date.now()
      );
      if (paired.workspaceName) {
        await TrainerCapture.saveWorkspaceName(paired.workspaceName);
      }
      await persistPairedSidecarStatus(paired, paired.workspaceId, paired.workspaceName, '');
      await chrome.storage.local.set({
        [TrainerCapture.STORAGE_KEYS.autoPairDisabled]: false
      });
      await recordConnection('ok');
      await rememberPairingNeededUrl('');
      resetAutoPairCache();
      void startRelayLoop();
      return { ok: true, auth: saved, workspaceName: paired.workspaceName || '' };
    }
    if (paired.reason === 'rejected' && paired.status !== 404) {
      // Expired, locked out or malformed: no other window will take it either.
      return { ok: false, reason: 'rejected', message: paired.message };
    }
  }
  return { ok: false, reason: 'rejected', message: dict().pairCodeRejected };
}

async function buildState() {
  let auth = await TrainerCapture.loadAuth();
  const initialCached = await TrainerCapture.loadStatusCache();
  let auto = null;
  if (!auth.credential || !auth.baseUrl || isStandaloneAuth(auth, initialCached)) {
    auto = await ensureAutoPair();
    if (auto.ok && auto.auth) {
      auth = auto.auth;
    }
  }
  const [cached, queue, drafts, history, targetDir, notice, connection, storedWorkspaceName] =
    await Promise.all([
      TrainerCapture.loadStatusCache(),
      TrainerCapture.loadQueue(),
      TrainerCapture.loadDraftQueue(),
      TrainerCapture.loadHistory(),
      TrainerCapture.loadTargetDir(),
      TrainerCapture.loadNotice(),
      TrainerCapture.loadConnection(),
      TrainerCapture.loadWorkspaceName()
    ]);
  const disabledState = await chrome.storage.local.get({
    [TrainerCapture.STORAGE_KEYS.autoPairDisabled]: false,
    [TrainerCapture.STORAGE_KEYS.openPanelOnActionClick]: false
  });
  const autoPairDisabled = Boolean(
    disabledState[TrainerCapture.STORAGE_KEYS.autoPairDisabled]
  );
  const openPanelOnActionClick = Boolean(
    disabledState[TrainerCapture.STORAGE_KEYS.openPanelOnActionClick]
  );
  const paired = Boolean(auth.credential && auth.baseUrl);
  // Trainer is running but has not authorised this extension yet: the popup
  // offers the one-time pairing code instead of a bare "not running".
  const needsPairing = Boolean(
    auto && auto.needsPairing && (!paired || auto.preferVsCodeUpgrade)
  );
  const runtimeMode = effectiveRuntimeMode(auth, cached);
  const versionCheck = paired && hasObservedStatus(cached) ? versionComparisonForStatus(cached) : null;
  const versionMismatch = Boolean(versionCheck && !versionCheck.compatible);
  const pendingUpdate =
    paired && hasObservedStatus(cached)
      ? await inspectPendingUnpackedUpdate(cached)
      : { pending: false, targetVersion: '' };
  const effectiveNotice =
    notice || (versionMismatch ? TrainerCapture.formatVersionMismatchNotice(versionCheck, dict()) : '');
  const unscopedCount =
    queue.filter((entry) => !entry.workspaceId).length +
    drafts.filter((entry) => !entry.workspaceId).length;
  const fencedCount =
    queue.filter((entry) => !entry.workspaceId || (auth.workspaceId && entry.workspaceId !== auth.workspaceId)).length +
    drafts.filter((entry) => !entry.workspaceId || (auth.workspaceId && entry.workspaceId !== auth.workspaceId)).length;
  return {
    paired,
    needsPairing,
    autoPairDisabled,
    openPanelOnActionClick,
    pinnedWorkspaceId: await loadPinnedWorkspaceId(),
    pinnedWorkspaceName: await loadPinnedWorkspaceName(),
    // 'connected' is only asserted from an actual sidecar answer.
    connected: paired && connection === 'ok',
    offline: !paired || connection === 'offline',
    baseUrl: auth.baseUrl,
    runtimeMode,
    sidecarVersion: (cached && cached.sidecarVersion) || '',
    extensionVersion: TrainerCapture.extensionVersion(),
    versionMismatch,
    versionStatus: versionCheck ? versionCheck.state : 'unknown',
    autoUpdatePending: Boolean(pendingUpdate.pending),
    autoUpdateVersion: pendingUpdate.pending ? pendingUpdate.targetVersion || '' : '',
    workspaceName:
      auth.workspaceName ||
      (cached && cached.workspaceName) ||
      storedWorkspaceName ||
      '',
    libraryCount: cached.libraryCount,
    // The sidecar owns the download target: the library folder that belongs
    // to this project. The popup never types a path.
    downloadTarget: (cached && cached.downloadTarget) || '',
    targetDir: targetDir || TrainerCapture.DEFAULT_TARGET_DIR,
    queueCount: queue.length + drafts.length,
    unscopedCount,
    fencedCount,
    queue: queue.slice(),
    drafts: drafts.slice(),
    history: history.slice(0, TrainerCapture.LIMITS.historyDisplay),
    notice: effectiveNotice
  };
}

/**
 * Find another reachable Trainer window that accepts this extension's stored
 * credential. A second VS Code window answers /health too, but it will reject
 * a credential minted by a sibling instance (401) — switching to it blindly
 * turns a real "Trainer is offline" case into "credential invalid".
 */
async function findPairedBaseUrl(auth) {
  const home = await TrainerCapture.readBrowserHome();
  const rediscovered = await TrainerCapture.discoverSidecar({
    storedBaseUrl: auth.baseUrl,
    fallbackBaseUrl: home ? home.baseUrl : ''
  });
  const candidates = Array.isArray(rediscovered.baseUrls) && rediscovered.baseUrls.length
    ? rediscovered.baseUrls
    : (rediscovered.baseUrl ? [rediscovered.baseUrl] : []);
  for (const baseUrl of candidates) {
    if (!baseUrl || baseUrl === auth.baseUrl) continue;
    const probe = await TrainerCapture.fetchStatus(baseUrl, auth.credential);
    if (probe.ok) return baseUrl;
  }
  return '';
}

async function fetchStatusWithRecovery(auth) {
  let result = await TrainerCapture.fetchStatus(auth.baseUrl, auth.credential);
  if (result.ok) {
    return result;
  }
  // A 401 is "reachable, wrong identity": another window may own this port.
  // Only switching to an instance that validates the credential counts.
  if (result.unauthorized) {
    const recoveredBaseUrl = await findPairedBaseUrl(auth);
    if (recoveredBaseUrl && recoveredBaseUrl !== auth.baseUrl) {
      await TrainerCapture.saveAuth(recoveredBaseUrl, auth.credential);
      return TrainerCapture.fetchStatus(recoveredBaseUrl, auth.credential);
    }
    return result;
  }
  if (!result.transportError) {
    return result;
  }
  const recoveredBaseUrl = await findPairedBaseUrl(auth);
  if (!recoveredBaseUrl) {
    return result;
  }
  await TrainerCapture.saveAuth(recoveredBaseUrl, auth.credential);
  result = await TrainerCapture.fetchStatus(recoveredBaseUrl, auth.credential);
  return result;
}

async function refreshState() {
  let auth = await TrainerCapture.loadAuth();
  const cached = await TrainerCapture.loadStatusCache();
  let triedUpgrade = false;
  const needsUpgradeCheck =
    !auth.credential ||
    !auth.baseUrl ||
    isStandaloneAuth(auth, cached) ||
    (hasObservedStatus(cached) && !versionComparisonForStatus(cached).compatible);
  if (needsUpgradeCheck) {
    triedUpgrade = true;
    const auto = await ensureAutoPair({ force: Boolean(auth.credential && auth.baseUrl) });
    if (auto.ok && auto.auth) {
      auth = auto.auth;
    }
  }
  if (!auth.credential || !auth.baseUrl) {
    await recordConnection('offline');
    await updateBadge();
    return buildState();
  }
  let result = await fetchStatusWithRecovery(auth);
  if (result.ok) {
    const liveStatus = TrainerCapture.normalizeStatusPayload({
      ...result.status,
      runtimeMode: effectiveRuntimeMode(auth, result.status)
    });
    const liveVersionCheck = versionComparisonForStatus(liveStatus);
    if (!triedUpgrade && (isStandaloneAuth(auth, liveStatus) || !liveVersionCheck.compatible)) {
      triedUpgrade = true;
      const upgraded = await ensureAutoPair({ force: true });
      if (upgraded.ok && upgraded.auth && upgraded.auth.baseUrl !== auth.baseUrl) {
        auth = upgraded.auth;
        const switched = await fetchStatusWithRecovery(auth);
        if (switched.ok) {
          result = switched;
        }
      }
    }
  }
  if (result.ok) {
    const finalStatus = TrainerCapture.normalizeStatusPayload({
      ...result.status,
      runtimeMode: effectiveRuntimeMode(auth, result.status)
    });
    await TrainerCapture.saveStatusCache(finalStatus);
    // Keep the pinned identity in sync with the instance that actually
    // accepted the credential (T-0008): a re-pair or migration updates it.
    const authoritativeWorkspaceId = String(finalStatus.workspaceId || '').trim();
    if (authoritativeWorkspaceId && authoritativeWorkspaceId !== auth.workspaceId) {
      await TrainerCapture.saveAuth(auth.baseUrl, auth.credential, authoritativeWorkspaceId);
    }
    const finalVersionCheck = versionComparisonForStatus(finalStatus);
    if (!finalVersionCheck.compatible) {
      await TrainerCapture.saveNotice(
        TrainerCapture.formatVersionMismatchNotice(finalVersionCheck, dict())
      );
    } else {
      await TrainerCapture.clearNotice();
    }
    await recordConnection('ok');
    await maybeAutoReloadUnpackedExtension(finalStatus, { deferIfUiOpen: true });
  } else if (result.unauthorized) {
    // Trainer answered, the credential did not: running, just not usable.
    await TrainerCapture.saveNotice(result.message);
    await recordConnection('ok');
  } else {
    await recordConnection('offline');
  }
  await flushQueue({ notify: true });
  return buildState();
}

// --------------------------------------------------------------- actions ----

async function activeTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs && tabs.length ? tabs[0] : null;
}

async function captureActiveTab(settings) {
  const options = settings || {};
  const copy = dict();
  const tab = await activeTab();
  const url = tab && tab.url ? String(tab.url).trim() : '';
  if (!TrainerCapture.httpUrlOnly(url)) {
    const message = copy.captureNoUrl;
    await notifyResult(copy.notifyFailedTitle, message, '');
    return { status: 'failed', message, deepLink: '' };
  }
  const kind = TrainerCapture.detectKind(url);
  const download = options.download === true;
  if (download && !TrainerCapture.supportsDownload(kind)) {
    const message = copy.downloadUnsupported;
    await notifyResult(copy.notifyFailedTitle, message, '');
    return { status: 'failed', message, deepLink: '' };
  }
  return runCapture({
    url,
    kind,
    title: tab && tab.title ? String(tab.title).trim() : '',
    download,
    targetDir: download ? String(options.targetDir || '') : ''
  });
}

async function revokePairing() {
  const auth = await TrainerCapture.loadAuth();
  let remote = { ok: false };
  if (auth.baseUrl && auth.credential) {
    remote = await TrainerCapture.revokePairing(auth.baseUrl, auth.credential);
  }
  await TrainerCapture.clearAuth();
  resetAutoPairCache();
  await chrome.storage.local.set({
    [TrainerCapture.STORAGE_KEYS.autoPairDisabled]: true
  });
  // Preserve pending captures and drafts across revokePairing(): workspace
  // fencing ensures items captured for workspace A cannot leak into B on
  // re-pair, while re-pairing A resumes delivery without losing learner work.
  await recordConnection('unknown');
  await updateBadge();
  const message = remote.ok ? dict().pairRevokeDone : dict().pairRevokeLocalOnly;
  return { ok: true, remoteOk: remote.ok, message };
}

/** Queue manager: drop one pending capture (task 三). */
async function queueCoachDraft(payload, workspaceId) {
  const copy = dict();
  const item = TrainerCapture.createDraftQueueItem({
    clientDraftId: payload.client_id,
    selection: payload.selection,
    url: payload.url,
    title: payload.title,
    question: payload.question,
    sourceKind: payload.source_kind,
    workspaceId
  });
  const enqueued = await withQueueLock(async () => {
    const fresh = await TrainerCapture.loadDraftQueue();
    const next = TrainerCapture.enqueueDraft(fresh, item, TrainerCapture.LIMITS.queue);
    if (!next.rejectedFull) {
      await TrainerCapture.saveDraftQueue(next.queue);
    }
    return next;
  });
  if (enqueued.rejectedFull) {
    await notifyResult(copy.notifyDraftTitle, copy.coachQueueFull, '');
    await updateBadge();
    return { status: 'failed', message: copy.coachQueueFull };
  }
  const message = TrainerCapture.formatCopy(copy.coachQueued, { count: enqueued.queue.length });
  await notifyResult(copy.notifyDraftTitle, message, '');
  await updateBadge();
  return { status: 'queued', message, queueLength: enqueued.queue.length };
}

/**
 * Ask the coach about a selection: the text is staged as the side panel's
 * pending question and the panel opens on the page it came from. The learner
 * sees it as a reference they can drop, and it is attached to their next
 * message. Where the panel cannot be opened, the selection still reaches the
 * coach through the composer draft.
 */
async function askCoach(info, tab) {
  const copy = dict();
  const selection = String(info.selectionText || '').trim();
  const pageUrl = String(info.pageUrl || (tab && tab.url) || '');
  if (!selection) {
    await notifyResult(copy.notifyDraftTitle, copy.coachEmptySelection, '');
    return { status: 'failed', message: copy.coachEmptySelection };
  }
  const tabId = tab && Number.isInteger(tab.id) ? tab.id : undefined;
  const opened = await stageQuestionAndOpenPanel({
    selection,
    url: pageUrl,
    title: tab && tab.title ? String(tab.title) : '',
    tabId
  });
  if (opened) {
    return { status: 'staged' };
  }
  // The panel could not open, so the question goes out as a draft instead. The
  // staged copy must not wait an hour to resurface as a reference to a
  // question that was already asked.
  await chrome.storage.local.remove(TrainerCapture.pendingQuestionKey(tabId));
  return coachDraft(info, tab);
}

async function ensureSidePanelDefaults() {
  if (!chrome.sidePanel) {
    return;
  }
  try {
    if (typeof chrome.sidePanel.setOptions === 'function') {
      await chrome.sidePanel.setOptions({
        path: 'sidepanel/sidepanel.html',
        enabled: true
      });
    }
    if (typeof chrome.sidePanel.setPanelBehavior === 'function') {
      const stored = await chrome.storage.local.get({
        [TrainerCapture.STORAGE_KEYS.openPanelOnActionClick]: false
      });
      await chrome.sidePanel.setPanelBehavior({
        openPanelOnActionClick: Boolean(
          stored[TrainerCapture.STORAGE_KEYS.openPanelOnActionClick]
        )
      });
    }
  } catch (_error) {
    // Ignore in environments where global sidePanel defaults are unsupported.
  }
}

async function setPanelBehaviorOnActionClick(enabled) {
  const value = Boolean(enabled);
  await chrome.storage.local.set({
    [TrainerCapture.STORAGE_KEYS.openPanelOnActionClick]: value
  });
  if (chrome.sidePanel && typeof chrome.sidePanel.setPanelBehavior === 'function') {
    try {
      await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: value });
    } catch (_error) {
      // Ignore when the runtime omits setPanelBehavior.
    }
  }
  return { ok: true, openPanelOnActionClick: value };
}

function collectCookieDomainCandidates(targetUrl) {
  let hostname = '';
  try {
    hostname = String(new URL(targetUrl).hostname || '').trim().toLowerCase();
  } catch (_error) {
    return { hostname: '', domains: [] };
  }
  if (!hostname) {
    return { hostname: '', domains: [] };
  }
  const domains = [hostname];
  // Include the apex when browsing a www.* host so path-scoped root cookies
  // are captured cleanly without broadening to a public suffix.
  if (hostname.startsWith('www.')) {
    const parent = hostname.slice(4);
    if (parent.includes('.')) {
      domains.push(parent);
    }
  }
  return { hostname, domains };
}

async function importSiteCookies(options = {}) {
  const copy = dict();
  let targetUrl = typeof options.url === 'string' ? options.url.trim() : '';
  if (!targetUrl && Number.isInteger(options.tabId) && chrome.tabs && typeof chrome.tabs.get === 'function') {
    const requestedTab = await chrome.tabs.get(options.tabId).catch(() => undefined);
    targetUrl = requestedTab && requestedTab.url ? String(requestedTab.url).trim() : '';
  }
  if (!targetUrl) {
    const tab = await activeTab();
    targetUrl = tab && tab.url ? String(tab.url).trim() : '';
  }
  if (!TrainerCapture.httpUrlOnly(targetUrl) || !TrainerCapture.isPublicHttpUrl(targetUrl)) {
    return { ok: false, status: 'invalid_url', message: copy.importSiteCookiesNoUrl };
  }

  let auth = await usableAuth(await TrainerCapture.loadAuth());
  if (!auth.baseUrl || !auth.credential) {
    const auto = await ensureAutoPair({ force: true });
    if (auto.ok && auto.auth) {
      auth = auto.auth;
    }
  }
  if (!auth.baseUrl || !auth.credential) {
    return { ok: false, status: 'unpaired', message: copy.importSiteCookiesUnpaired };
  }

  if (!chrome.cookies || typeof chrome.cookies.getAll !== 'function') {
    return {
      ok: false,
      status: 'failed',
      message: TrainerCapture.formatCopy(copy.importSiteCookiesFailed, { message: 'cookies API unavailable' })
    };
  }

  const { hostname, domains } = collectCookieDomainCandidates(targetUrl);
  const queries = [chrome.cookies.getAll({ url: targetUrl })];
  for (const domain of domains) {
    queries.push(chrome.cookies.getAll({ domain }));
  }
  const settled = await Promise.allSettled(queries);
  const deduped = new Map();
  for (const item of settled) {
    if (item.status !== 'fulfilled' || !Array.isArray(item.value)) {
      continue;
    }
    for (const cookie of item.value) {
      if (!cookie || !cookie.name || !cookie.domain) {
        continue;
      }
      const key = `${cookie.domain}|${cookie.path || '/'}|${cookie.name}`;
      if (!deduped.has(key)) {
        const serialized = {
          name: String(cookie.name),
          value: String(cookie.value || ''),
          domain: String(cookie.domain),
          path: String(cookie.path || '/'),
          httpOnly: Boolean(cookie.httpOnly),
          secure: Boolean(cookie.secure),
          hostOnly: Boolean(cookie.hostOnly)
        };
        if (typeof cookie.expirationDate === 'number' && Number.isFinite(cookie.expirationDate)) {
          serialized.expirationDate = cookie.expirationDate;
        }
        if (typeof cookie.sameSite === 'string' && cookie.sameSite) {
          serialized.sameSite = cookie.sameSite;
        }
        deduped.set(key, serialized);
      }
    }
  }

  const cookies = Array.from(deduped.values());
  if (!cookies.length) {
    return {
      ok: false,
      status: 'empty',
      domain: hostname,
      importedCount: 0,
      message: copy.importSiteCookiesEmpty
    };
  }

  const result = await TrainerCapture.importSiteCookies(auth.baseUrl, auth.credential, {
    cookies,
    format: 'chrome'
  });
  if (result.unauthorized) {
    await TrainerCapture.clearStaleCredential();
    resetAutoPairCache();
    return { ok: false, status: 'unpaired', message: copy.importSiteCookiesUnpaired };
  }
  if (!result.ok) {
    const detailMessage =
      (result.body && result.body.detail && result.body.detail.message) ||
      result.transportError ||
      String(result.status || 'failed');
    return {
      ok: false,
      status: 'failed',
      message: TrainerCapture.formatCopy(copy.importSiteCookiesFailed, { message: detailMessage })
    };
  }

  const domainCounts = {};
  for (const c of cookies) {
    const normalizedDom = String(c.domain || '').replace(/^\.+/, '').trim().toLowerCase();
    if (normalizedDom) {
      domainCounts[normalizedDom] = (domainCounts[normalizedDom] || 0) + 1;
    }
  }
  const body = result.body && typeof result.body === 'object' ? result.body : {};
  const importedCount = Number.isFinite(Number(body.imported_count))
    ? Number(body.imported_count)
    : cookies.length;
  return {
    ok: true,
    status: 'ok',
    domain: hostname,
    importedCount,
    totalCount: Number(body.total_count) || importedCount,
    domains: Array.isArray(body.domains) ? body.domains : Object.keys(domainCounts),
    domainCounts,
    cdpSynced: Boolean(body.cdp_synced),
    message: TrainerCapture.formatCopy(copy.importSiteCookiesDone, {
      count: String(importedCount),
      domain: hostname
    })
  };
}

async function stageQuestionAndOpenPanel(question) {
  // Every tab keeps its own staged question: two windows asking at the same
  // time must not hand one window the other's selection.
  const stagedEntry = {
    [TrainerCapture.pendingQuestionKey(question.tabId)]: {
      ...question,
      sourceKind: TrainerCapture.detectKind(question.url),
      stagedAt: Date.now()
    }
  };
  if (!question.tabId || !chrome.sidePanel || typeof chrome.sidePanel.open !== 'function') {
    await chrome.storage.local.set(stagedEntry);
    return false;
  }
  // Call sidePanel.open synchronously on the user-gesture tick before awaiting
  // storage IPC so Chrome MV3 does not drop transient user activation.
  let openPromise;
  try {
    openPromise = chrome.sidePanel.open({ tabId: question.tabId });
  } catch (_error) {
    await chrome.storage.local.set(stagedEntry);
    return false;
  }
  await chrome.storage.local.set(stagedEntry);
  try {
    await openPromise;
    if (typeof chrome.sidePanel.setOptions === 'function') {
      await chrome.sidePanel.setOptions({
        tabId: question.tabId,
        path: 'sidepanel/sidepanel.html',
        enabled: true
      });
    }
    await rememberSidePanelTab(question.tabId);
    return true;
  } catch (_error) {
    // sidePanel.open needs a user gesture; a stale tab or a scripted call
    // lands here and the staged question waits for the next panel open.
    return false;
  }
}

/**
 * The panel takes its own tab's staged question once; a question older than an
 * hour is dropped. Another window's question stays in its own slot.
 */
async function takePendingQuestion(tabId) {
  const key = TrainerCapture.pendingQuestionKey(tabId);
  const stored = await chrome.storage.local.get({ [key]: null });
  const question = stored[key];
  await chrome.storage.local.remove(key);
  if (
    !question ||
    typeof question !== 'object' ||
    (!String(question.selection || '').trim() && question.autoIncludePage !== true)
  ) {
    return null;
  }
  if (!question.stagedAt || Date.now() - Number(question.stagedAt) > 60 * 60 * 1000) {
    return null;
  }
  return question;
}

async function coachDraft(info, tab) {
  const copy = dict();
  const selection = String(info.selectionText || '').trim();
  const question = String(info.question || '').trim();
  if (!selection && info.pageContext !== true) {
    await notifyResult(copy.notifyDraftTitle, copy.coachEmptySelection, '');
    return { status: 'failed', message: copy.coachEmptySelection };
  }
  let auth = await TrainerCapture.loadAuth();
  const auto = await ensureAutoPair({ force: true });
  if (auto.ok) {
    auth = auto.auth;
  }
  auth = await usableAuth(auth);
  const pageUrl = String(info.pageUrl || (tab && tab.url) || '');
  const payload = TrainerCapture.buildCoachDraftPayload({
    selection,
    url: pageUrl,
    title: tab && tab.title ? String(tab.title) : '',
    question,
    // P4: the Ask entry knows when the page is a PDF document or a GitHub repo.
    sourceKind: TrainerCapture.detectKind(pageUrl),
    clientId: TrainerCapture.createCoachDraftId()
  });

  if (!auth.credential || !auth.baseUrl) {
    return queueCoachDraft(payload, auth.workspaceId);
  }

  const result = await TrainerCapture.sendCoachDraft(auth.baseUrl, auth.credential, payload);
  if (result.ok) {
    await notifyResult(copy.notifyDraftTitle, copy.coachSent, TrainerCapture.HOST_DEEP_LINK);
    return { status: 'sent', message: copy.coachSent };
  }

  // Transport failures, 429 (host draft queue full), 5xx and a stale
  // credential are transient: keep the selection locally, drop the credential
  // so the next flush auto-pairs again, and retry on the next alarm/popup.
  const retryable =
    !result.status ||
    result.status === 429 ||
    result.unauthorized ||
    TrainerCapture.isRetryableStatus(result.status);
  if (retryable) {
    if (result.unauthorized) {
      await TrainerCapture.clearAuth();
      resetAutoPairCache();
    }
    return queueCoachDraft(payload, auth.workspaceId);
  }

  const message = TrainerCapture.formatCopy(copy.coachFailed, { message: result.message });
  await notifyResult(copy.notifyDraftTitle, message, '');
  return { status: 'failed', message };
}

async function handleMenuClick(info, tab) {
  const menuId = String(info.menuItemId || '');
  if (menuId === MENU_IDS.ask) {
    await askCoach(info, tab);
    return;
  }
  const target = resolveCaptureTarget(menuId, info, tab);
  if (!target) {
    await notifyResult(dict().notifyFailedTitle, dict().captureNoUrl, '');
    return;
  }
  if (target.invalid === 'github') {
    await notifyResult(dict().notifyFailedTitle, dict().captureGithubNeedsRepo, '');
    return;
  }
  await runCapture(target);
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  void handleMenuClick(info, tab);
});

// -------------------------------------------------------------- messages ----

async function extractTabSelectionOnDemand(tabId, expectedUrl) {
  if (!chrome.scripting || typeof chrome.scripting.executeScript !== 'function') {
    return undefined;
  }
  try {
    const injections = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: (targetUrl) => {
        if (window.location.href !== targetUrl) {
          return null;
        }
        const selection = window.getSelection();
        const text = selection ? selection.toString() : '';
        const common =
          text && selection && selection.rangeCount === 1
            ? selection.getRangeAt(0).commonAncestorContainer
            : null;
        const element = common instanceof Element ? common : common ? common.parentElement : null;
        const anchorElement = element && typeof element.closest === 'function' ? element.closest('[id]') : null;
        const anchor = anchorElement && anchorElement.id ? String(anchorElement.id) : '';
        let content = '';
        try {
          const SKIP_TAGS = new Set([
            'SCRIPT',
            'STYLE',
            'NOSCRIPT',
            'SVG',
            'CANVAS',
            'NAV',
            'FOOTER',
            'HEADER',
            'ASIDE',
            'TEMPLATE',
            'IFRAME',
          ]);
          const BLOCK_TAGS = new Set([
            'ADDRESS',
            'ARTICLE',
            'BLOCKQUOTE',
            'DD',
            'DETAILS',
            'DIALOG',
            'DIV',
            'DL',
            'DT',
            'FIELDSET',
            'FIGCAPTION',
            'FIGURE',
            'H1',
            'H2',
            'H3',
            'H4',
            'H5',
            'H6',
            'HR',
            'LI',
            'MAIN',
            'OL',
            'P',
            'PRE',
            'SECTION',
            'SUMMARY',
            'TABLE',
            'TR',
            'UL',
          ]);
          const extractVisibleText = (rootNode) => {
            const chunks = [];
            let charCount = 0;
            const LIMIT = 28000;
            const push = (piece) => {
              if (!piece || charCount >= LIMIT) return;
              chunks.push(piece);
              charCount += piece.length;
            };
            const walk = (node, inPre) => {
              if (!node || charCount >= LIMIT) return;
              if (node.nodeType === 3) {
                const raw = String(node.nodeValue || '');
                const text = inPre ? raw : raw.replace(/\s+/g, ' ');
                if (text) push(text);
                return;
              }
              if (node.nodeType !== 1) return;
              const tag = node.tagName;
              if (SKIP_TAGS.has(tag)) return;
              if (node.hidden || node.getAttribute('aria-hidden') === 'true') return;
              if (typeof window.getComputedStyle === 'function') {
                const style = window.getComputedStyle(node);
                if (
                  style &&
                  (style.display === 'none' ||
                    style.visibility === 'hidden' ||
                    style.visibility === 'collapse')
                ) {
                  return;
                }
              }
              if (tag === 'BR') {
                push('\n');
                return;
              }
              const isBlock = BLOCK_TAGS.has(tag);
              const isCell = tag === 'TD' || tag === 'TH';
              if (isBlock) push('\n');
              const nextPre = inPre || tag === 'PRE';
              for (let child = node.firstChild; child && charCount < LIMIT; child = child.nextSibling) {
                walk(child, nextPre);
              }
              if (isCell) push('\t');
              else if (isBlock) push('\n');
            };
            walk(rootNode, false);
            return chunks
              .join('')
              .replace(/\r\n/g, '\n')
              .replace(/[ \t]+\n/g, '\n')
              .replace(/\n[ \t]+/g, '\n')
              .replace(/\n{3,}/g, '\n\n')
              .trim();
          };
          const rootCandidate =
            document.querySelector('article') ||
            document.querySelector('main') ||
            document.querySelector('[role="main"]') ||
            document.body;
          if (rootCandidate) {
            const rawText = extractVisibleText(rootCandidate);
            const fallbackBody = document.body
              ? String(document.body.innerText || '')
                  .replace(/\r\n/g, '\n')
                  .replace(/[ \t]+\n/g, '\n')
                  .replace(/\n{3,}/g, '\n\n')
                  .trim()
              : '';
            content = (rawText.length >= 160 ? rawText : fallbackBody || rawText).slice(0, 24000);
          }
        } catch (_domErr) {
          content = '';
        }
        return {
          selection: text,
          anchor: anchor && anchor.length <= 200 ? anchor : undefined,
          content,
        };
      },
      args: [expectedUrl],
    });
    return injections && injections[0] ? injections[0].result || undefined : undefined;
  } catch (_error) {
    // Restricted pages (PDF viewer, chrome://, Web Store) forbid script injection; URL still stages cleanly.
    return undefined;
  }
}

const MESSAGE_HANDLERS = {
  'trainer:state': async () => buildState(),
  'trainer:browser-home': async () => {
    const home = await resolveEffectiveBrowserHome();
    return home ? { workspaceId: home.workspaceId, workspaceName: home.workspaceName, baseUrl: home.baseUrl } : {};
  },
  'trainer:auto-pair': async (message) => {
    const forceRePair = Boolean(message && message.forceRePair);
    const staleCredential =
      typeof (message && message.staleCredential) === 'string'
        ? message.staleCredential.trim()
        : '';
    await chrome.storage.local.set({
      [TrainerCapture.STORAGE_KEYS.autoPairDisabled]: false
    });
    lastAutoPairAt = 0;
    lastAutoPairResult = null;
    const result = await ensureAutoPair({ force: true, forceRePair, staleCredential });
    if (result.ok) {
      void startRelayLoop();
    }
    return { ok: result.ok, needsPairing: result.needsPairing === true, message: result.message || '', state: await buildState() };
  },
  // The learner pasted the one-time pairing code Trainer shows in VS Code.
  'trainer:pair-with-code': async (message) => {
    const result = await pairWithCode(message && message.code);
    return {
      ok: result.ok,
      reason: result.reason || '',
      message: result.message || '',
      state: await buildState()
    };
  },
  'trainer:refresh': async () => ({ ok: true, state: await refreshState() }),
  'trainer:reload-extension': async () => {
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
  },
  // Explicit user action: bind & deliver items queued while unpaired to the
  // currently active paired project so they never stay permanently trapped.
  'trainer:deliver-unscoped': async () => {
    const result = await flushQueue({ notify: false, allowUnscopedBind: true });
    return { ...result, state: await buildState() };
  },
  'trainer:flush-queue': async (message) => {
    const result = await flushQueue({
      notify: false,
      allowUnscopedBind: Boolean(message && message.allowUnscopedBind)
    });
    return { ...result, state: await buildState() };
  },
  'trainer:clear-queue': async (message) => {
    const scope = message && message.scope === 'unscoped' ? 'unscoped' : 'all';
    const cleared = await withQueueLock(async () => {
      const [queue, drafts] = await Promise.all([
        TrainerCapture.loadQueue(),
        TrainerCapture.loadDraftQueue()
      ]);
      const nextQueue = scope === 'unscoped' ? queue.filter((entry) => Boolean(entry.workspaceId)) : TrainerCapture.clearQueue();
      const nextDrafts = scope === 'unscoped' ? drafts.filter((entry) => Boolean(entry.workspaceId)) : [];
      const removed = (queue.length - nextQueue.length) + (drafts.length - nextDrafts.length);
      await TrainerCapture.saveQueue(nextQueue);
      await TrainerCapture.saveDraftQueue(nextDrafts);
      return removed;
    });
    await TrainerCapture.clearNotice();
    await updateBadge();
    return { ok: true, cleared, message: dict().queueCleared, state: await buildState() };
  },
  // The side panel's project list: every Trainer window open right now.
  'trainer:projects': async () => {
    const { existing, projects } = await listProjects();
    const connection = await TrainerCapture.loadConnection();
    return {
      ok: true,
      projects,
      pinnedWorkspaceId: await loadPinnedWorkspaceId(),
      pinnedWorkspaceName: await loadPinnedWorkspaceName(),
      activeWorkspaceId: existing.credential && existing.baseUrl ? existing.workspaceId : '',
      workspaceName: (await TrainerCapture.loadWorkspaceName()) || '',
      connected: Boolean(existing.credential && existing.baseUrl && connection === 'ok'),
      paired: Boolean(existing.credential && existing.baseUrl)
    };
  },
  // Lock this browser to one project ('' goes back to following the focused
  // window). Locking to another project drops that pairing at once, so
  // nothing is sent to the project the learner just left.
  'trainer:pin-project': async (message) => {
    if (await resolveEffectiveBrowserHome()) return { ok: false };
    const workspaceId = String((message && message.workspaceId) || '').trim();
    const existing = await TrainerCapture.loadAuth();
    if (workspaceId && existing.workspaceId !== workspaceId) {
      await TrainerCapture.clearAuth();
      resetAutoPairCache();
    }
    await savePinnedWorkspaceId(
      workspaceId,
      // The name comes from the window list; a lock on the project already
      // paired keeps the name that pairing stored.
      String((message && message.workspaceName) || '') ||
        (existing.workspaceId === workspaceId ? await TrainerCapture.loadWorkspaceName() : '')
    );
    const result = workspaceId ? await ensureAutoPair({ force: true }) : { ok: true };
    return {
      ok: true,
      pairedToPinned: Boolean(workspaceId && result.ok && result.auth && result.auth.workspaceId === workspaceId),
      needsPairing: result.needsPairing === true,
      state: await buildState()
    };
  },
  // Follow the VS Code window that was focused last (the default while no
  // project is locked). The panel asks for this when it opens.
  'trainer:follow-focus': async () => {
    if (await resolveEffectiveBrowserHome()) return { ok: true, changed: false };
    if (await loadPinnedWorkspaceId()) {
      return { ok: true, changed: false, pinned: true };
    }
    const before = await TrainerCapture.loadAuth();
    const result = await ensureAutoPair({ force: true });
    const after = await TrainerCapture.loadAuth();
    return {
      ok: result.ok,
      changed: Boolean(
        (after.workspaceId && after.workspaceId !== before.workspaceId) ||
          (after.baseUrl && after.baseUrl !== before.baseUrl)
      )
    };
  },
  'trainer:extract-tab-context': async (message) => {
    const { tabId, url } = message || {};
    const copy = dict();
    if (!Number.isInteger(tabId) || typeof url !== 'string' || !TrainerCapture.httpUrlOnly(url)) {
      return { ok: false, status: 'failed', message: copy.captureNoUrl };
    }
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    if (!tab?.active || tab.url !== url) {
      return { ok: false, status: 'failed', message: copy.askPanelPageChanged };
    }
    const context = await extractTabSelectionOnDemand(tabId, url);
    const current = await chrome.tabs.get(tabId).catch(() => undefined);
    if (!current?.active || current.url !== url) {
      return { ok: false, status: 'failed', message: copy.askPanelPageChanged };
    }
    const source = new URL(url);
    if (!source.hash && typeof context?.anchor === 'string' && context.anchor) {
      source.hash = encodeURIComponent(context.anchor);
    }
    return {
      ok: true,
      status: 'ok',
      pageContext: {
        url: source.href,
        title: String(current.title || source.href),
        selection: typeof context?.selection === 'string' ? context.selection : '',
        content: typeof context?.content === 'string' ? context.content : '',
      },
    };
  },
  'trainer:live-selection': async (message, sender) => {
    const senderTab = sender && sender.tab ? sender.tab : null;
    const url = message && typeof message.url === 'string' ? message.url.trim() : '';
    if (!senderTab || !Number.isInteger(senderTab.id) || !TrainerCapture.httpUrlOnly(url)) {
      return { ok: false };
    }
    const payload = {
      type: 'trainer:tab-selection-changed',
      tabId: senderTab.id,
      windowId: senderTab.windowId,
      url,
      title: String((message && message.title) || senderTab.title || ''),
      selection: typeof message.selection === 'string' ? message.selection.slice(0, 4000) : '',
      anchor: typeof message.anchor === 'string' ? message.anchor.slice(0, 200) : '',
    };
    try {
      const maybePromise = chrome.runtime.sendMessage(payload);
      if (maybePromise && typeof maybePromise.catch === 'function') {
        maybePromise.catch(() => {});
      }
    } catch (_err) {
      // No open sidepanel listener yet.
    }
    return { ok: true };
  },
  'trainer:open-ask-panel': async (message, sender) => {
    if (!chrome.sidePanel || typeof chrome.sidePanel.open !== 'function') {
      return { ok: false, message: dict().captureNoUrl };
    }
    const senderTabId = sender && sender.tab && Number.isInteger(sender.tab.id) ? sender.tab.id : null;
    const requestedTabId =
      message && Number.isInteger(message.tabId)
        ? message.tabId
        : senderTabId;
    const alreadyOpened = Boolean(message && message.alreadyOpened);
    const explicitUrl = message && typeof message.url === 'string' ? message.url.trim() : '';
    try {
      // Dispatch open on the incoming click, before tab lookup or storage I/O.
      // Stage a PDF question concurrently so the panel can read it on mount.
      const open = alreadyOpened ? undefined : chrome.sidePanel.open(
        requestedTabId !== null ? { tabId: requestedTabId } : { windowId: chrome.windows.WINDOW_ID_CURRENT }
      );
      const stage = TrainerCapture.httpUrlOnly(explicitUrl) ? chrome.storage.local.set({
        [TrainerCapture.pendingQuestionKey(requestedTabId)]: {
          autoIncludePage: true,
          url: explicitUrl,
          title: String(message.title || sender?.tab?.title || ''),
          sourceKind: TrainerCapture.detectKind(explicitUrl),
          stagedAt: Date.now()
        }
      }) : undefined;
      await Promise.all([open, stage]);
    } catch (error) {
      return { ok: false, message: String(error?.message || error) };
    }
    const tab = requestedTabId !== null ? { id: requestedTabId } : await activeTab();
    if (Number.isInteger(tab?.id)) await rememberSidePanelTab(tab.id);
    return { ok: true };
  },
  'trainer:set-panel-behavior': async (message) =>
    setPanelBehaviorOnActionClick(Boolean(message && message.openPanelOnActionClick)),
  'trainer:import-site-cookies': async (message) => importSiteCookies(message || {}),
  'trainer:cookie-status': async () => {
    let auth = await usableAuth(await TrainerCapture.loadAuth());
    if (!auth.baseUrl || !auth.credential) {
      const auto = await ensureAutoPair();
      if (auto.ok && auto.auth) {
        auth = auto.auth;
      }
    }
    if (!auth.baseUrl || !auth.credential) {
      return { ok: true, total_count: 0, domains: [], updated_at: null };
    }
    const res = await TrainerCapture.fetchCookieStatus(auth.baseUrl, auth.credential);
    if (res.ok && res.body && typeof res.body === 'object') {
      return {
        ok: true,
        total_count: Number(res.body.total_count) || 0,
        domains: Array.isArray(res.body.domains) ? res.body.domains : [],
        updated_at: res.body.updated_at || null,
      };
    }
    return { ok: false, total_count: 0, domains: [], updated_at: null };
  },
  'trainer:clear-site-cookies': async (message) => {
    let auth = await usableAuth(await TrainerCapture.loadAuth());
    if (!auth.baseUrl || !auth.credential) {
      const auto = await ensureAutoPair({ force: true });
      if (auto.ok && auto.auth) {
        auth = auto.auth;
      }
    }
    if (!auth.baseUrl || !auth.credential) {
      return { ok: false, cleared_count: 0, remaining_count: 0 };
    }
    const domain = message && typeof message.domain === 'string' ? message.domain.trim() : '';
    const res = await TrainerCapture.clearSiteCookies(auth.baseUrl, auth.credential, domain);
    if (res.ok && res.body && typeof res.body === 'object') {
      return {
        ok: true,
        cleared_count: Number(res.body.cleared_count) || 0,
        remaining_count: Number(res.body.remaining_count) || 0,
        updated_at: res.body.updated_at || null,
      };
    }
    return { ok: false, cleared_count: 0, remaining_count: 0 };
  },
  'trainer:capture-tab': async (message) =>
    captureActiveTab({
      download: message && message.download === true,
      targetDir: message && message.targetDir ? message.targetDir : ''
    }),
  'trainer:capture': async (message) => {
    const kind = message.kind || TrainerCapture.detectKind(message.url);
    const download = message.download === true && TrainerCapture.supportsDownload(kind);
    return runCapture({
      url: message.url,
      kind,
      title: message.title || '',
      captureMode: typeof message.captureMode === 'string' ? message.captureMode : undefined,
      selection: typeof message.selection === 'string' ? message.selection : undefined,
      bindFocusId: typeof message.bindFocusId === 'string' ? message.bindFocusId : undefined,
      bindPlanId: typeof message.bindPlanId === 'string' ? message.bindPlanId : undefined,
      bindPlanRevision: typeof message.bindPlanRevision === 'number' ? message.bindPlanRevision : undefined,
      download,
      targetDir: download ? String(message.targetDir || '') : ''
    });
  },
  'trainer:revoke': async () => revokePairing(),
  // The side panel takes the selection a context menu or shortcut staged.
  'trainer:take-pending-question': async (message) => {
    const question = await takePendingQuestion(message && message.tabId);
    return { ok: true, question };
  },
  'trainer:open': async (message) => ({ ok: await openDeepLink(message && message.url) }),
  'trainer:pdf-capture': async (message) => {
    const targetUrl = message && typeof message.url === 'string' ? message.url.trim() : '';
    if (!TrainerCapture.httpUrlOnly(targetUrl)) {
      return { ok: false, status: 'failed', message: dict().captureNoUrl };
    }
    return runCapture(
      {
        url: targetUrl,
        kind: 'pdf',
        title: (message && message.title) || ''
      },
      { notify: false }
    );
  }
};

const CONTENT_SCRIPT_MESSAGE_TYPES = new Set([
  'trainer:live-selection',
  'trainer:pdf-capture',
  'trainer:open-ask-panel'
]);

function isTrustedExtensionMessageSender(type, sender) {
  const runtimeId =
    typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.id === 'string'
      ? chrome.runtime.id
      : '';
  if (runtimeId && sender && typeof sender.id === 'string' && sender.id && sender.id !== runtimeId) {
    return false;
  }
  if (runtimeId && (!sender || !sender.id) && !(sender && sender.tab)) {
    return false;
  }
  if (sender && sender.tab) {
    if (!CONTENT_SCRIPT_MESSAGE_TYPES.has(type)) {
      return false;
    }
    const tabUrl =
      typeof sender.tab.url === 'string'
        ? sender.tab.url
        : typeof sender.url === 'string'
          ? sender.url
          : '';
    if (tabUrl && !TrainerCapture.httpUrlOnly(tabUrl)) {
      return false;
    }
  }
  return true;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const type = message && message.type ? String(message.type) : '';
  if (!isTrustedExtensionMessageSender(type, sender)) {
    sendResponse({ ok: false, status: 'rejected', message: `Unauthorized Trainer Capture message sender for ${type}` });
    return false;
  }
  const handler = MESSAGE_HANDLERS[type];
  if (!handler) {
    sendResponse({ ok: false, message: `Unknown Trainer Capture message: ${type}` });
    return false;
  }
  // Invoke handler synchronously on the incoming message tick so user-gesture
  // APIs like chrome.sidePanel.open() do not lose transient activation to a
  // preceding microtask hop.
  let pending;
  try {
    pending = handler(message, sender);
  } catch (error) {
    console.warn('Trainer Capture message failed:', error);
    sendResponse({ ok: false, status: 'failed', message: String((error && error.message) || error) });
    return false;
  }
  Promise.resolve(pending)
    .then((result) => sendResponse(result))
    .catch((error) => {
      console.warn('Trainer Capture message failed:', error);
      sendResponse({ ok: false, status: 'failed', message: String((error && error.message) || error) });
    });
  return true;
});

// ------------------------------------------------------- browser relay ------

let relayLoopActive = false;

function canRunRelay() {
  return Boolean(
    typeof chrome !== 'undefined' &&
      chrome.tabs &&
      typeof chrome.tabs.create === 'function' &&
      typeof chrome.tabs.remove === 'function' &&
      chrome.scripting &&
      typeof chrome.scripting.executeScript === 'function'
  );
}

/**
 * Self-contained read-only DOM snapshot extractor executed inside a temporary
 * background tab for Channel A relay tasks. Never clicks, submits forms, or
 * bypasses login/CAPTCHA walls — reports auth gates honestly.
 */
function extractRelayPageSnapshot() {
  const MAX_TEXT = 40000;
  const MAX_LINKS = 25;
  const finalUrl = String(window.location.href || '');
  const title = String(document.title || '').trim();

  const cleanText = (raw) =>
    String(raw || '')
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

  const bodyText = cleanText(document.body ? document.body.innerText : '');
  const mainEl =
    document.querySelector('article') ||
    document.querySelector('main') ||
    document.querySelector('[role="main"]');
  const mainText = mainEl ? cleanText(mainEl.innerText) : '';
  const text = (mainText.length >= 200 ? mainText : bodyText).slice(0, MAX_TEXT);

  let authGate = '';
  const captchaNode = document.querySelector(
    'iframe[src*="recaptcha"],iframe[src*="hcaptcha"],iframe[src*="turnstile"],' +
      '.g-recaptcha,.h-captcha,.cf-turnstile,#challenge-form,#cf-challenge-running,' +
      'form[action*="captcha"]'
  );
  const sampleLower = (title + '\n' + bodyText.slice(0, 2200)).toLowerCase();
  const captchaTextMatch =
    bodyText.length < 3000 &&
    /(verify you are human|are you a robot|unusual traffic|complete the security check|just a moment\.\.\.|checking your browser|human verification|please solve the captcha|\bcaptcha\b)/i.test(
      sampleLower
    );
  if (captchaNode || captchaTextMatch) {
    authGate = 'captcha_required';
  } else {
    let pathname = '';
    try {
      pathname = new URL(finalUrl).pathname.toLowerCase();
    } catch (_err) {
      pathname = '';
    }
    const loginPath = /\/(login|signin|sign-in|log-in|accounts\/login|auth\/login|session\/new)(\b|\/|$)/i.test(
      pathname
    );
    const hasPassword = Boolean(document.querySelector('input[type="password"]'));
    if (loginPath || (hasPassword && text.length < 800)) {
      authGate = 'login_required';
    }
  }

  const links = [];
  const seenUrls = new Set();
  const pushLink = (rawHref, rawTitle, rawSnippet) => {
    if (links.length >= MAX_LINKS) return;
    let href = String(rawHref || '').trim();
    if (!href) return;
    try {
      const parsed = new URL(href, finalUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
      href = parsed.href;
    } catch (_err) {
      return;
    }
    if (seenUrls.has(href)) return;
    const linkTitle = String(rawTitle || '').replace(/\s+/g, ' ').trim().slice(0, 240);
    if (linkTitle.length < 3) return;
    const snippet = String(rawSnippet || '').replace(/\s+/g, ' ').trim().slice(0, 320);
    seenUrls.add(href);
    links.push({ title: linkTitle, url: href, snippet });
  };

  const structuredCards = document.querySelectorAll(
    'article[data-testid="result"], div.result, li.b_algo, div.g, div.snippet[data-type="web"]'
  );
  for (const card of structuredCards) {
    if (links.length >= MAX_LINKS) break;
    const anchor = card.querySelector(
      'h2 a[href], h3 a[href], a[data-testid="result-title-a"][href], a.result__a[href], a.result-link[href], a[href]'
    );
    if (!anchor) continue;
    const snippetEl = card.querySelector(
      '[data-result="snippet"], .result__snippet, .b_caption p, .VwiC3b, .snippet-description, p'
    );
    pushLink(
      anchor.getAttribute('href') || anchor.href,
      anchor.innerText || anchor.textContent || anchor.getAttribute('title') || '',
      snippetEl ? snippetEl.innerText || snippetEl.textContent || '' : ''
    );
  }

  if (links.length < MAX_LINKS) {
    const scope = mainEl || document.body;
    if (scope) {
      for (const anchor of scope.querySelectorAll('a[href]')) {
        if (links.length >= MAX_LINKS) break;
        const linkText = anchor.innerText || anchor.textContent || '';
        const parentText =
          anchor.parentElement && anchor.parentElement.innerText
            ? anchor.parentElement.innerText
            : '';
        const snippet =
          parentText && parentText !== linkText
            ? parentText.replace(linkText, '').trim()
            : '';
        pushLink(anchor.getAttribute('href') || anchor.href, linkText, snippet);
      }
    }
  }

  return {
    final_url: finalUrl,
    title,
    text,
    links,
    auth_gate: authGate
  };
}

function waitForTabComplete(tabId, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const hasListener = Boolean(
      chrome.tabs &&
        chrome.tabs.onUpdated &&
        typeof chrome.tabs.onUpdated.addListener === 'function'
    );

    const finish = (completed) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (hasListener && typeof chrome.tabs.onUpdated.removeListener === 'function') {
        try {
          chrome.tabs.onUpdated.removeListener(onUpdated);
        } catch (_error) {
          /* ignore */
        }
      }
      resolve(completed);
    };

    const onUpdated = (updatedTabId, changeInfo) => {
      if (updatedTabId === tabId && changeInfo && changeInfo.status === 'complete') {
        finish(true);
      }
    };

    if (hasListener) {
      chrome.tabs.onUpdated.addListener(onUpdated);
    }
    timer = setTimeout(() => finish(false), timeoutMs);

    if (chrome.tabs && typeof chrome.tabs.get === 'function') {
      chrome.tabs
        .get(tabId)
        .then((current) => {
          if (current && current.status === 'complete') {
            finish(true);
          }
        })
        .catch(() => {
          /* wait for listener or timeout */
        });
    }
  });
}

async function executeRelayTask(task) {
  const url = String((task && task.url) || '').trim();
  if (!TrainerCapture.isPublicHttpUrl(url)) {
    return { ok: false, url, error: 'blocked_address' };
  }
  const requestedTimeout = Number(task && task.timeout_ms);
  const boundedTimeoutMs = Number.isFinite(requestedTimeout)
    ? Math.max(1500, Math.min(requestedTimeout, RELAY_MAX_TAB_TIMEOUT_MS))
    : 10000;

  let tab = null;
  try {
    tab = await chrome.tabs.create({ url, active: false });
    if (!tab || !Number.isInteger(tab.id)) {
      return { ok: false, url, error: 'tab_create_failed' };
    }
    await waitForTabComplete(tab.id, boundedTimeoutMs);
    await new Promise((resolve) => setTimeout(resolve, 250));

    const injections = await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [0] },
      func: extractRelayPageSnapshot
    });
    const snapshot = injections && injections[0] ? injections[0].result : null;
    if (!snapshot || typeof snapshot !== 'object') {
      return { ok: false, url, error: 'extract_failed' };
    }
    const authGate = String(snapshot.auth_gate || '').trim();
    const finalUrl = String(snapshot.final_url || url).trim() || url;
    if (!TrainerCapture.isPublicHttpUrl(finalUrl)) {
      return { ok: false, url, final_url: finalUrl, error: 'blocked_redirect_target' };
    }
    const text = String(snapshot.text || '');
    const links = Array.isArray(snapshot.links) ? snapshot.links : [];
    return {
      ok: !authGate && (text.length > 0 || links.length > 0),
      url,
      final_url: finalUrl,
      title: String(snapshot.title || ''),
      text,
      links,
      auth_gate: authGate,
      error: authGate ? authGate : text.length > 0 || links.length > 0 ? '' : 'empty_page'
    };
  } catch (error) {
    return {
      ok: false,
      url,
      error: String((error && error.message) || error || 'relay_execution_failed')
    };
  } finally {
    if (tab && Number.isInteger(tab.id)) {
      try {
        await chrome.tabs.remove(tab.id);
      } catch (_error) {
        /* tab may already be closed */
      }
    }
  }
}

async function startRelayLoop() {
  if (!canRunRelay() || relayLoopActive) {
    return;
  }
  relayLoopActive = true;
  try {
    let emptyPolls = 0;
    while (emptyPolls < RELAY_MAX_EMPTY_POLLS_PER_WAKE) {
      const auth = await usableAuth(await TrainerCapture.loadAuth());
      if (!auth.baseUrl || !auth.credential) {
        break;
      }
      const polled = await TrainerCapture.pollRelayNext(
        auth.baseUrl,
        auth.credential,
        RELAY_POLL_WAIT_SECONDS
      );
      if (!polled.ok) {
        break;
      }
      if (!polled.task || !polled.task.task_id) {
        emptyPolls += 1;
        continue;
      }
      emptyPolls = 0;
      const result = await executeRelayTask(polled.task);
      await TrainerCapture.postRelayResult(
        auth.baseUrl,
        auth.credential,
        polled.task.task_id,
        result
      );
    }
  } catch (error) {
    console.warn('Trainer Capture relay loop stopped:', error);
  } finally {
    relayLoopActive = false;
  }
}

// ------------------------------------------------------- lifecycle/alarms ---

async function ensureAlarm() {
  const existing = await chrome.alarms.get(FLUSH_ALARM);
  if (!existing) {
    chrome.alarms.create(FLUSH_ALARM, {
      delayInMinutes: FLUSH_PERIOD_MINUTES,
      periodInMinutes: FLUSH_PERIOD_MINUTES
    });
  }
  if (canRunRelay()) {
    const existingRelay = await chrome.alarms.get(RELAY_ALARM);
    if (!existingRelay) {
      chrome.alarms.create(RELAY_ALARM, {
        delayInMinutes: RELAY_PERIOD_MINUTES,
        periodInMinutes: RELAY_PERIOD_MINUTES
      });
    }
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm && alarm.name === FLUSH_ALARM) {
    void flushQueue({ notify: true });
    void pollStagedExtensionUpdate();
    void startRelayLoop();
  } else if (alarm && alarm.name === RELAY_ALARM) {
    void startRelayLoop();
  }
});

chrome.runtime.onInstalled.addListener(() => {
  void ensureMenus();
  void ensureSidePanelDefaults();
  void ensureAlarm();
  void ensureAutoPair({ force: true })
    .then(() => flushQueue({ notify: true }))
    .then(() => updateBadge())
    .then(() => startRelayLoop());
});

chrome.runtime.onStartup.addListener(() => {
  void ensureMenus();
  void ensureSidePanelDefaults();
  void ensureAlarm();
  // Connect (or re-connect) as soon as the browser starts; a queued capture
  // should not wait for the first alarm tick when Trainer is already open.
  void ensureAutoPair({ force: true })
    .then(() => flushQueue({ notify: true }))
    .then(() => updateBadge())
    .then(() => startRelayLoop());
});

// Cold-start safety: a service worker can spin up long after profile startup,
// so make sure the periodic flush and the badge state exist either way.
void ensureSidePanelDefaults();
void ensureAlarm();
void updateBadge();
void startRelayLoop();

// -------------------------------------------------------------- command ----

/**
 * One shortcut (Alt+Shift+T by default): open the side panel on the page being
 * read, or close it when it is already open. A selection on the page is read
 * on the way in and staged as the pending question, so a highlighted passage
 * is a question the moment the panel appears.
 */
// The tab whose panel this shortcut last opened. It lives in session storage
// so worker restarts and manual side-panel closes stay consistent.
const SIDE_PANEL_TAB_KEY = 'trainerCapture.sidePanelTab';

async function rememberSidePanelTab(tabId) {
  try {
    if (tabId === null) {
      await chrome.storage.session.remove(SIDE_PANEL_TAB_KEY);
    } else {
      await chrome.storage.session.set({ [SIDE_PANEL_TAB_KEY]: tabId });
    }
  } catch (_error) {
    // Unreachable outside a real browser; the panel itself is unaffected.
  }
}

async function recallSidePanelTab() {
  try {
    const stored = await chrome.storage.session.get({ [SIDE_PANEL_TAB_KEY]: null });
    const tabId = stored[SIDE_PANEL_TAB_KEY];
    return Number.isInteger(tabId) ? tabId : null;
  } catch (_error) {
    return null;
  }
}

async function toggleSidePanel(commandTab) {
  const tab = commandTab && Number.isInteger(commandTab.id) ? commandTab : await activeTab();
  if (!tab || !Number.isInteger(tab.id) || !chrome.sidePanel) {
    return;
  }
  const openFor = await recallSidePanelTab();
  if (openFor === tab.id && typeof chrome.sidePanel.close === 'function') {
    let closed = true;
    try {
      await chrome.sidePanel.close({ tabId: tab.id });
    } catch (_error) {
      // The learner closed it by hand since: open it again below.
      closed = false;
    }
    if (closed) {
      await rememberSidePanelTab(null);
      return;
    }
  }
  // Dispatch sidePanel.open synchronously while Chrome's user gesture is still
  // active, then stage any active text selection into storage concurrently.
  let openPromise = null;
  if (typeof chrome.sidePanel.open === 'function') {
    try {
      openPromise = chrome.sidePanel.open({ tabId: tab.id });
    } catch (_error) {
      openPromise = null;
    }
  }
  const url = String(tab.url || '');
  const selection = TrainerCapture.httpUrlOnly(url)
    ? String((await extractTabSelectionOnDemand(tab.id, url))?.selection || '').trim()
    : '';
  if (selection) {
    await chrome.storage.local.set({
      [TrainerCapture.pendingQuestionKey(tab.id)]: {
        selection,
        url,
        title: String(tab.title || ''),
        sourceKind: TrainerCapture.detectKind(url),
        stagedAt: Date.now()
      }
    });
  }
  try {
    if (typeof chrome.sidePanel.setOptions === 'function') {
      await chrome.sidePanel.setOptions({ tabId: tab.id, path: 'sidepanel/sidepanel.html', enabled: true });
    }
    if (openPromise) {
      await openPromise;
    } else if (typeof chrome.sidePanel.open === 'function') {
      await chrome.sidePanel.open({ tabId: tab.id });
    }
    await rememberSidePanelTab(tab.id);
  } catch (_error) {
    // The command may arrive without the gesture Chrome requires; nothing is lost:
    // a staged selection waits for the next panel open.
  }
}

if (chrome.commands && typeof chrome.commands.onCommand !== 'undefined') {
  chrome.commands.onCommand.addListener((command, tab) => {
    if (command === 'toggle-side-panel') {
      void toggleSidePanel(tab);
    }
  });
}
