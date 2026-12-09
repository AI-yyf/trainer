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

importScripts(
  'shared.js',
  'background/queueAndCapture.js',
  'background/pairingAndDiscovery.js',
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

let relayLoopActive = false;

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


if (chrome.commands && typeof chrome.commands.onCommand !== 'undefined') {
  chrome.commands.onCommand.addListener((command, tab) => {
    if (command === 'toggle-side-panel') {
      void toggleSidePanel(tab);
    }
  });
}
