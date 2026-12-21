'use strict';

/**
 * Trainer Capture — background service worker.
 *
 * Owns the whole capture pipeline: right-click menus, pairing state, capture
 * submission, the offline queue, notifications and the deep links back into
 * the Trainer host.
 *
 * Data-channel discipline: no cookies are read or synced. Content scripts
 * (`content-selection.js`, `pdf-float.js`) provide selection/PDF affordances,
 * and on-demand page text capture runs only when the user explicitly clicks
 * Capture or sends a Side Panel prompt to the local Trainer sidecar.
 *
 * Two capture actions per source: "add to the library" (the base action) and,
 * for PDFs and GitHub repositories, "download into the library"
 * (`download: true` + `target_dir`). Downloads queue offline exactly like
 * library captures and replay with the same client_capture_id.
 */

importScripts(
  'shared.js',
  'background/queueAndCapture.js',
  'background/pairingAndDiscovery.js',
  'background/autoSync.js',
  'background/autoSyncStream.js',
  'background/pageAndCookies.js',
  'background/relayAndCommands.js'
);

const TrainerCapture = self.TrainerCapture;

const MENU_IDS = {
  ask: 'trainer-ask',
  save: 'trainer-save',
  archive: 'trainer-archive',
  archiveLink: 'trainer-archive-link'
};

const FLUSH_ALARM = 'trainer-capture-flush';
const FLUSH_PERIOD_MINUTES = 0.5;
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
const PDF_PATTERNS = [
  '*://*/*.pdf*',
  '*://arxiv.org/pdf/*',
  '*://*.arxiv.org/pdf/*',
  '*://openreview.net/pdf*'
];

// Every queue mutation runs through one serialized critical section.
// Concurrent captures, flushes and capacity checks must never read a stale
// snapshot and overwrite each other (issue T-0006).
let queueMutationChain = Promise.resolve();
const ALLOWED_DEEP_LINK_PROTOCOLS = new Set(['https:', 'http:', 'vscode:', 'vscode-insiders:']);

let autoPairPromise = null;
let autoPairInFlightRePair = false;
let autoPairInFlightStaleCredential = '';
let lastAutoPairAt = 0;
let lastAutoPairResult = null;
// The sidecar that last answered "pair this extension first", if any.
let lastPairingNeededUrl = '';
/** The sidecar that asked for the code survives worker restarts in storage. */
let autoReloadInFlight = false;

const CONTENT_SCRIPT_MESSAGE_TYPES = new Set([
  'trainer:live-selection',
  'trainer:pdf-capture',
  'trainer:open-ask-panel'
]);

const SIDE_PANEL_TAB_KEY = 'trainerCapture.sidePanelTab';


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
    return { ok: result.ok, needsPairing: result.needsPairing === true, message: result.message || '', state: await buildState() };
  },
  // The learner pasted the one-time pairing code Trainer shows in VS Code.
  'trainer:pair-with-code': async (message) => {
    const result = await pairWithCode(message && message.code);
    return {
      ok: result.ok,
      reason: result.reason || '',
      message: result.message || '',
      state: await buildState({ skipAutoPair: result.ok })
    };
  },
  'trainer:refresh': async () => ({ ok: true, state: await refreshState() }),
  'trainer:reload-extension': async () => applyPendingExtensionUpdate(),
  'trainer:apply-update': async () => applyPendingExtensionUpdate(),
  'trainer:staged-update-hint': async (message) => handleStagedExtensionSignal(message),
  'trainer:panel-activity': async (message, sender) => recordRuntimePanelActivity(message, sender),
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
    const url = senderTab && typeof senderTab.url === 'string' ? senderTab.url.trim() : '';
    if (!senderTab || !Number.isInteger(senderTab.id) || !TrainerCapture.httpUrlOnly(url)) {
      return { ok: false };
    }
    const payload = {
      type: 'trainer:tab-selection-changed',
      tabId: senderTab.id,
      windowId: senderTab.windowId,
      url,
      title: String(senderTab.title || (message && message.title) || ''),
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
    const runtimeId =
      typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.id === 'string'
        ? chrome.runtime.id
        : '';
    const isContentScriptSender = Boolean(
      sender && sender.tab && !isOwnExtensionDocumentTabSender(runtimeId, sender)
    );
    const senderTabId = sender && sender.tab && Number.isInteger(sender.tab.id) ? sender.tab.id : null;
    const requestedTabId = isContentScriptSender
      ? senderTabId
      : message && Number.isInteger(message.tabId)
        ? message.tabId
        : senderTabId;
    const alreadyOpened = !isContentScriptSender && Boolean(message && message.alreadyOpened);
    const explicitUrl = isContentScriptSender
      ? (sender && sender.tab && typeof sender.tab.url === 'string' ? sender.tab.url.trim() : '')
      : (message && typeof message.url === 'string' ? message.url.trim() : '');
    const explicitTitle = isContentScriptSender
      ? String((sender && sender.tab && sender.tab.title) || '')
      : String((message && message.title) || (sender?.tab?.title) || '');
    try {
      // Dispatch open on the incoming click, before tab lookup or storage I/O.
      // Stage a web selection/PDF question concurrently so the panel can read it on mount.
      const open = alreadyOpened ? undefined : chrome.sidePanel.open(
        requestedTabId !== null ? { tabId: requestedTabId } : { windowId: chrome.windows.WINDOW_ID_CURRENT }
      );
      const canStageUrl = TrainerCapture.httpUrlOnly(explicitUrl);
      const stage = canStageUrl ? chrome.storage.local.set({
        [TrainerCapture.pendingQuestionKey(requestedTabId)]: {
          autoIncludePage: true,
          url: explicitUrl,
          title: explicitTitle,
          sourceKind: TrainerCapture.detectKind(explicitUrl),
          stagedAt: Date.now()
        }
      }) : undefined;
      await Promise.all([open, stage]);
    } catch (error) {
      return { ok: false, message: String(error?.message || error) };
    }
    const tab = requestedTabId !== null
      ? { id: requestedTabId, windowId: sender?.tab?.windowId }
      : await activeTab();
    if (Number.isInteger(tab?.id)) await rememberSidePanelTab(tab.id, tab.windowId);
    return { ok: true };
  },
  'trainer:set-panel-behavior': async (message) =>
    setPanelBehaviorOnActionClick(Boolean(message && message.openPanelOnActionClick)),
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
  'trainer:pdf-capture': async (message, sender) => {
    const runtimeId =
      typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.id === 'string'
        ? chrome.runtime.id
        : '';
    const isContentScriptSender = Boolean(
      sender && sender.tab && !isOwnExtensionDocumentTabSender(runtimeId, sender)
    );
    const targetUrl = isContentScriptSender
      ? (sender && sender.tab && typeof sender.tab.url === 'string' ? sender.tab.url.trim() : '')
      : (message && typeof message.url === 'string' ? message.url.trim() : '');
    if (!TrainerCapture.httpUrlOnly(targetUrl)) {
      return { ok: false, status: 'failed', message: dict().captureNoUrl };
    }
    return runCapture(
      {
        url: targetUrl,
        kind: 'pdf',
        title: isContentScriptSender
          ? String((sender && sender.tab && sender.tab.title) || '')
          : String((message && message.title) || '')
      },
      { notify: false }
    );
  }
};


function isOwnExtensionDocumentTabSender(runtimeId, sender) {
  if (!runtimeId || !sender || !sender.tab || sender.id !== runtimeId) {
    return false;
  }
  const expectedOrigin = `chrome-extension://${runtimeId}`;
  const expectedPrefix = `${expectedOrigin}/`;
  if (typeof sender.origin === 'string' && sender.origin && sender.origin !== expectedOrigin) {
    return false;
  }
  const frameUrl = typeof sender.url === 'string' ? sender.url : '';
  if (frameUrl) {
    return frameUrl.startsWith(expectedPrefix);
  }
  const tabUrl = typeof sender.tab.url === 'string' ? sender.tab.url : '';
  return sender.origin === expectedOrigin && tabUrl.startsWith(expectedPrefix);
}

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
  if (sender && sender.tab && !isOwnExtensionDocumentTabSender(runtimeId, sender)) {
    if (!CONTENT_SCRIPT_MESSAGE_TYPES.has(type)) {
      return false;
    }
    const tabUrl =
      typeof sender.tab.url === 'string'
        ? sender.tab.url
        : typeof sender.url === 'string'
          ? sender.url
          : '';
    if (!tabUrl || !TrainerCapture.httpUrlOnly(tabUrl)) {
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


async function ensureAlarm() {
  const existing = await chrome.alarms.get(FLUSH_ALARM);
  if (!existing || existing.periodInMinutes !== FLUSH_PERIOD_MINUTES) {
    chrome.alarms.create(FLUSH_ALARM, {
      delayInMinutes: FLUSH_PERIOD_MINUTES,
      periodInMinutes: FLUSH_PERIOD_MINUTES
    });
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm?.name === FLUSH_ALARM) { void flushQueue({ notify: true }); void pollStagedExtensionUpdate(); }
  else if (alarm?.name === AUTO_SYNC_DEFERRED_ALARM) {
    void (async () => {
      if (hasVisibleOrBusyUiPort()) return;
      const cached = await TrainerCapture.loadStatusCache();
      if (cached && (cached.stagedExtensionVersion || cached.stagedExtensionHash)) await maybeAutoReloadUnpackedExtension(cached, { deferIfUiOpen: true });
    })();
  }
});

chrome.runtime.onInstalled.addListener(() => {
  void captureLoadedBundleMarker({ force: true });
  void ensureMenus();
  void ensureSidePanelDefaults();
  void ensureAlarm();
  void ensureAutoPair({ force: true })
    .then(() => flushQueue({ notify: true }))
    .then(() => ensureBackgroundEventStream())
    .then(() => updateBadge());
});

chrome.runtime.onStartup.addListener(() => {
  void captureLoadedBundleMarker({ force: true });
  void ensureMenus();
  void ensureSidePanelDefaults();
  void ensureAlarm();
  // Connect (or re-connect) as soon as the browser starts; a queued capture
  // should not wait for the first alarm tick when Trainer is already open.
  void ensureAutoPair({ force: true })
    .then(() => flushQueue({ notify: true }))
    .then(() => pollStagedExtensionUpdate())
    .then(() => ensureBackgroundEventStream())
    .then(() => updateBadge());
});

chrome.runtime.onConnect?.addListener((port) => registerAutoSyncPort(port));
chrome.windows?.onFocusChanged?.addListener((windowId) => handleBrowserWindowFocused(windowId));

// Cold-start safety: a service worker can spin up long after profile startup,
// so lock the loaded bundle marker and resume background auto-sync cleanly.
void captureLoadedBundleMarker();
void ensureSidePanelDefaults();
void ensureAlarm();
void ensureBackgroundEventStream();
void updateBadge();


if (chrome.commands && typeof chrome.commands.onCommand !== 'undefined') {
  chrome.commands.onCommand.addListener((command, tab) => {
    if (command === 'toggle-side-panel') {
      void toggleSidePanel(tab);
    }
  });
}
