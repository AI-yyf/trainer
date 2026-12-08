'use strict';

const TrainerCapture = self.TrainerCapture;

const elements = {
  capturePanel: document.getElementById('capture-panel'),
  pageLine: document.getElementById('page-line'),
  destination: document.getElementById('capture-destination'),
  capturePage: document.getElementById('capture-page'),
  captureResult: document.getElementById('capture-result'),
  downloadBlock: document.getElementById('download-block'),
  downloadTarget: document.getElementById('download-target'),
  captureDownload: document.getElementById('capture-download'),
  downloadFeedback: document.getElementById('download-feedback'),
  pairPanel: document.getElementById('pair-panel'),
  pairAuto: document.getElementById('pair-auto'),
  pairForm: document.getElementById('pair-form'),
  pairCode: document.getElementById('pair-code'),
  pairSubmit: document.getElementById('pair-submit'),
  pairFeedback: document.getElementById('pair-feedback'),
  revoke: document.getElementById('revoke'),
  openTrainer: document.getElementById('open-trainer'),
  panelActionToggle: document.getElementById('panel-action-toggle'),
  importCookies: document.getElementById('import-cookies'),
  cookiesResult: document.getElementById('cookies-result'),
  queuePanel: document.getElementById('queue-panel'),
  queueSummary: document.getElementById('queue-summary'),
  queueDeliver: document.getElementById('queue-deliver'),
  queueClear: document.getElementById('queue-clear'),
  queueFeedback: document.getElementById('queue-feedback'),
  updateBanner: document.getElementById('update-banner'),
  updateSummary: document.getElementById('update-summary'),
  reloadExtension: document.getElementById('reload-extension'),
  notice: document.getElementById('notice'),
  moreToggle: document.getElementById('more-toggle'),
  moreOptions: document.getElementById('more-options'),
  close: document.getElementById('popup-close')
};

const copy = TrainerCapture.copyFor(TrainerCapture.browserLocale());
let currentTab = { id: undefined, url: '', title: '', kind: 'web' };
let pendingQueueClearConfirm = false;
let pendingQueueClearTimer = null;
let pendingRevokeConfirm = false;
let pendingRevokeTimer = null;

function disarmQueueClearConfirm() {
  pendingQueueClearConfirm = false;
  if (pendingQueueClearTimer !== null) {
    window.clearTimeout(pendingQueueClearTimer);
    pendingQueueClearTimer = null;
  }
  if (elements.queueClear) {
    elements.queueClear.classList.remove('pill--danger');
    elements.queueClear.setAttribute('aria-pressed', 'false');
  }
}

function disarmRevokeConfirm() {
  pendingRevokeConfirm = false;
  if (pendingRevokeTimer !== null) {
    window.clearTimeout(pendingRevokeTimer);
    pendingRevokeTimer = null;
  }
  if (elements.revoke) {
    elements.revoke.classList.remove('iconbtn--danger');
    elements.revoke.setAttribute('aria-pressed', 'false');
  }
}

function t(key, values) {
  return TrainerCapture.formatCopy(copy[key] || '', values);
}

function applyCopy() {
  document.documentElement.lang = TrainerCapture.resolveLanguageTag(TrainerCapture.browserLocale());
  document.title = t('appTitle');
  for (const node of document.querySelectorAll('[data-copy]')) {
    node.textContent = t(node.getAttribute('data-copy'));
  }
  for (const node of document.querySelectorAll('[data-copy-placeholder]')) {
    node.setAttribute('placeholder', t(node.getAttribute('data-copy-placeholder')));
  }
  // Icon-only controls keep their words in tooltips/accessible names, so the
  // window stays visual instead of wordy.
  for (const node of document.querySelectorAll('[data-copy-title]')) {
    node.setAttribute('title', t(node.getAttribute('data-copy-title')));
  }
  for (const node of document.querySelectorAll('[data-copy-label]')) {
    const label = t(node.getAttribute('data-copy-label'));
    node.setAttribute('aria-label', label);
    node.setAttribute('title', label);
  }
}

function send(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response) => {
      const error = chrome.runtime.lastError;
      if (error) {
        resolve({ ok: false, status: 'failed', message: String(error.message || '') });
        return;
      }
      resolve(response || {});
    });
  });
}

function setFeedback(node, message, tone) {
  node.hidden = false;
  node.textContent = message || '';
  node.classList.remove('feedback--error', 'feedback--warn', 'feedback--success');
  if (tone === 'error') {
    node.classList.add('feedback--error');
  } else if (tone === 'warn') {
    node.classList.add('feedback--warn');
  } else if (tone === 'success') {
    node.classList.add('feedback--success');
  }
}

// ------------------------------------------------------------------ render --

function renderState(state) {
  const paired = Boolean(state && state.paired);

  // The card is capture-only. A capture taken before Trainer is reachable is
  // queued by the worker and delivered automatically, so there is no pairing
  // state to render and no reason to block the primary action.
  elements.capturePanel.hidden = false;
  elements.revoke.hidden = !paired;
  if (!paired) {
    disarmRevokeConfirm();
  }
  if (elements.panelActionToggle) {
    elements.panelActionToggle.checked = Boolean(state && state.openPanelOnActionClick);
  }

  // Trainer is running but has not authorised this browser extension yet.
  // Entering the pairing code once is the only thing the learner has to do;
  // captures taken meanwhile still queue and deliver once paired.
  const needsPairing = Boolean(state && state.needsPairing);
  elements.pairPanel.hidden = !needsPairing;
  elements.pairForm.hidden = !needsPairing;

  // The sidecar owns the destination: the library folder that belongs to this
  // project. The popup only shows it.
  const target = String((state && state.downloadTarget) || '');
  elements.downloadTarget.textContent = target;
  elements.captureDownload.title = target ? t('downloadAction') + ' · ' + target : t('downloadAction');

  // Which project a capture lands in. A locked browser says so, because it
  // will not follow the VS Code window the learner is in right now.
  const pinned = Boolean(state && state.pinnedWorkspaceId);
  const project = String(
    (state && (pinned ? state.pinnedWorkspaceName : state.workspaceName)) || ''
  ).trim();
  elements.destination.hidden = !project;
  elements.destination.textContent = project
    ? t(pinned ? 'captureDestinationLocked' : 'captureDestination', { name: project })
    : '';

  const queueCount = Number((state && state.queueCount) || 0);
  const unscopedCount = Number((state && state.unscopedCount) || 0);
  if (elements.queuePanel) {
    // An already-running worker from an older unpacked install only supports
    // the toolbar badge. Its state has no unscopedCount or queue actions.
    elements.queuePanel.hidden = queueCount <= 0 || typeof state?.unscopedCount !== 'number';
    if (!elements.queuePanel.hidden) {
      if (elements.queueSummary) {
        elements.queueSummary.textContent =
          unscopedCount > 0
            ? t('queueUnscopedSummary', { count: unscopedCount })
            : t('queuePendingSummary', { count: queueCount });
      }
      if (elements.queueDeliver) {
        const canDeliverUnscoped = paired && unscopedCount > 0;
        elements.queueDeliver.hidden = !canDeliverUnscoped;
        if (canDeliverUnscoped) {
          elements.queueDeliver.textContent = project
            ? t('queueDeliverToProject', { name: project })
            : t('queueDeliverCurrent');
        }
      }
    }
  }

  if (elements.updateBanner) {
    const updateReady = Boolean(state && state.autoUpdatePending);
    elements.updateBanner.hidden = !updateReady;
    if (updateReady && elements.updateSummary) {
      const nextVersion = String(state.autoUpdateVersion || state.sidecarVersion || '').trim();
      elements.updateSummary.textContent = t('updateReadySummary', {
        version: nextVersion ? `v${nextVersion}` : ''
      });
    }
    if (elements.reloadExtension) {
      elements.reloadExtension.disabled = !updateReady;
    }
  }

  const versionNotice =
    state && state.versionMismatch
      ? TrainerCapture.formatVersionMismatchNotice(
          {
            compatible: false,
            state: state.versionStatus || (state.sidecarVersion ? 'mismatch' : 'unversioned'),
            sidecarVersion: state.sidecarVersion || '',
            expectedVersion: state.extensionVersion || TrainerCapture.extensionVersion()
          },
          copy
        )
      : '';
  const noticeText = String((state && state.notice) || versionNotice || '').trim();
  if (noticeText) {
    elements.notice.hidden = false;
    elements.notice.textContent = noticeText;
  } else {
    elements.notice.hidden = true;
    elements.notice.textContent = '';
  }
}

// -------------------------------------------------------------------- tab ---

async function renderTabLine() {
  let tab = null;
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    tab = tabs && tabs.length ? tabs[0] : null;
  } catch (_error) {
    tab = null;
  }
  const url = tab && tab.url ? String(tab.url) : '';
  const title = (tab && tab.title) || url;
  const http = TrainerCapture.httpUrlOnly(url);
  currentTab = {
    id: tab?.id,
    url,
    title,
    kind: http ? TrainerCapture.detectKind(url) : 'web'
  };
  elements.pageLine.textContent = http ? title : t('captureNoUrl');
  elements.pageLine.hidden = Boolean(http);
  elements.capturePage.title = elements.pageLine.textContent;
  elements.capturePage.disabled = !http;
  if (elements.importCookies) {
    elements.importCookies.disabled = !http;
  }

  // Download is an additional action for sources that map to files/folders.
  const downloadable = http && TrainerCapture.supportsDownload(currentTab.kind);
  elements.downloadBlock.hidden = !downloadable;
  elements.captureDownload.disabled = !downloadable;
}

// ------------------------------------------------------------------- run --

async function refreshStateFromHost() {
  const refreshed = await send({ type: 'trainer:refresh' });
  renderState((refreshed && refreshed.state) || (await send({ type: 'trainer:state' })));
}

async function capturePage() {
  disarmRevokeConfirm();
  const { url, title } = currentTab;
  elements.capturePage.disabled = true;
  setFeedback(elements.captureResult, t('captureBusy'), '');
  // The primary row means exactly what it says: add this page to the library.
  // Chat lives in the side panel, never behind this capture action.
  const result = await send({
    type: 'trainer:capture',
    url,
    kind: TrainerCapture.detectKind(url),
    title: title || ''
  });
  const failed = result.status === 'failed' || result.status === 'unpaired';
  setFeedback(elements.captureResult, result.message || '', failed ? 'error' : 'success');
  // Re-fetch the sidecar state so the focus binding reflects the capture
  // that just landed instead of the pre-capture cache.
  await refreshStateFromHost();
  await renderTabLine();
}

async function downloadToProject() {
  const target = String(elements.downloadTarget.textContent || '').trim()
    || TrainerCapture.DEFAULT_TARGET_DIR;
  elements.captureDownload.disabled = true;
  setFeedback(elements.downloadFeedback, t('downloadBusy'), '');

  const result = await send({
    type: 'trainer:capture-tab',
    download: true,
    targetDir: target
  });
  const failed = result.status === 'failed' || result.status === 'unpaired';
  setFeedback(elements.downloadFeedback, result.message || '', failed ? 'error' : 'success');
  await refreshStateFromHost();
  await renderTabLine();
}

async function importCurrentSiteCookies() {
  if (!elements.importCookies || !elements.cookiesResult) {
    return;
  }
  elements.importCookies.disabled = true;
  setFeedback(elements.cookiesResult, t('importSiteCookiesBusy'), '');
  const result = await send({
    type: 'trainer:import-site-cookies',
    tabId: currentTab.id,
    url: currentTab.url
  });
  const tone =
    result && result.ok
      ? 'success'
      : result && result.status === 'empty'
        ? 'warn'
        : 'error';
  setFeedback(elements.cookiesResult, (result && result.message) || '', tone);
  elements.importCookies.disabled = !TrainerCapture.httpUrlOnly(currentTab.url);
}

async function deliverUnscopedQueue() {
  if (!elements.queueDeliver || !elements.queueFeedback) {
    return;
  }
  disarmQueueClearConfirm();
  elements.queueDeliver.disabled = true;
  setFeedback(elements.queueFeedback, t('captureBusy'), '');
  const result = await send({ type: 'trainer:deliver-unscoped' });
  elements.queueDeliver.disabled = false;
  const tone = result && result.ok ? 'success' : 'error';
  setFeedback(elements.queueFeedback, (result && result.message) || '', tone);
  renderState((result && result.state) || (await send({ type: 'trainer:state' })));
}

async function clearPendingQueue() {
  if (!elements.queueClear || !elements.queueFeedback) {
    return;
  }
  // Inline two-click confirmation avoids window.confirm(), which steals focus
  // and immediately closes Chrome MV3 extension popups.
  if (!pendingQueueClearConfirm) {
    pendingQueueClearConfirm = true;
    elements.queueClear.classList.add('pill--danger');
    elements.queueClear.setAttribute('aria-pressed', 'true');
    setFeedback(elements.queueFeedback, t('queueClearConfirm'), 'warn');
    pendingQueueClearTimer = window.setTimeout(() => {
      disarmQueueClearConfirm();
    }, 6000);
    return;
  }
  disarmQueueClearConfirm();
  elements.queueClear.disabled = true;
  const result = await send({ type: 'trainer:clear-queue' });
  elements.queueClear.disabled = false;
  setFeedback(elements.queueFeedback, (result && result.message) || t('queueCleared'), 'success');
  renderState((result && result.state) || (await send({ type: 'trainer:state' })));
}

async function disconnectAndRepair() {
  if (!elements.revoke || !elements.captureResult) {
    return;
  }
  // Inline two-click confirmation avoids window.confirm(), which steals focus
  // and immediately closes Chrome MV3 extension popups.
  if (!pendingRevokeConfirm) {
    pendingRevokeConfirm = true;
    elements.revoke.classList.add('iconbtn--danger');
    elements.revoke.setAttribute('aria-pressed', 'true');
    setFeedback(elements.captureResult, t('pairRevokeHint'), 'warn');
    pendingRevokeTimer = window.setTimeout(() => {
      disarmRevokeConfirm();
      if (elements.captureResult && elements.captureResult.textContent === t('pairRevokeHint')) {
        setFeedback(elements.captureResult, '', '');
      }
    }, 6000);
    return;
  }
  disarmRevokeConfirm();
  elements.revoke.disabled = true;
  try {
    const result = await send({ type: 'trainer:revoke' });
    renderState((result && result.state) || (await send({ type: 'trainer:state' })));
    setFeedback(elements.captureResult, (result && result.message) || t('pairRevokeDone'), '');
    await renderTabLine();
  } finally {
    elements.revoke.disabled = false;
  }
}

/**
 * Redeem the one-time pairing code. Trainer shows it in VS Code
 * ("Trainer: Show Browser Pairing Code"); after this the sidecar remembers the
 * extension and connects it without asking again.
 */
async function pairWithCode(event) {
  event.preventDefault();
  const code = TrainerCapture.normalizePairCode(elements.pairCode.value);
  elements.pairSubmit.disabled = true;
  elements.pairCode.setAttribute('aria-invalid', 'false');
  const result = await send({ type: 'trainer:pair-with-code', code });
  const failed = !result || result.ok !== true;
  if (failed) {
    elements.pairCode.setAttribute('aria-invalid', 'true');
    setFeedback(elements.pairFeedback, (result && result.message) || t('pairCodeRejected'), 'error');
  } else {
    elements.pairCode.value = '';
    setFeedback(elements.pairFeedback, t('pairSuccess'), '');
  }
  elements.pairSubmit.disabled = false;
  if (!failed) {
    renderState((result && result.state) || (await send({ type: 'trainer:state' })));
  }
}

// ------------------------------------------------------------------ wiring --

async function init() {
  applyCopy();
  // Do not wait for the auto-pair probe: the card is usable (and queues)
  // immediately, even when Trainer is not running yet.
  elements.capturePanel.hidden = false;
  const [state] = await Promise.all([send({ type: 'trainer:state' }), renderTabLine()]);
  renderState(state);

  if (state && state.paired) {
    const refreshed = await send({ type: 'trainer:refresh' });
    renderState((refreshed && refreshed.state) || state);
  }

  window.setInterval(async () => {
    const next = await send({ type: 'trainer:state' });
    if (next && next.state) {
      renderState(next.state);
    } else if (next && typeof next.paired === 'boolean') {
      renderState(next);
    }
  }, 4000);
}

elements.capturePage.addEventListener('click', () => {
  void capturePage();
});

elements.captureDownload.addEventListener('click', () => {
  void downloadToProject();
});

elements.revoke.addEventListener('click', () => {
  void disconnectAndRepair();
});

if (elements.pairAuto) {
  elements.pairAuto.addEventListener('click', () => {
    void (async () => {
      elements.pairAuto.disabled = true;
      setFeedback(elements.pairFeedback, t('autoConnecting'), '');
      const result = await send({ type: 'trainer:auto-pair' });
      elements.pairAuto.disabled = false;
      if (result && result.ok) {
        setFeedback(elements.pairFeedback, t('pairSuccess'), '');
        renderState(result.state || (await send({ type: 'trainer:state' })));
      } else {
        setFeedback(elements.pairFeedback, (result && result.message) || t('pairCodeHint'), 'warn');
      }
    })();
  });
}

elements.pairForm.addEventListener('submit', (event) => {
  void pairWithCode(event);
});

// Six digits only, however the code was typed or pasted.
elements.pairCode.addEventListener('input', () => {
  const digits = elements.pairCode.value.replace(/[^0-9]/g, '').slice(0, 6);
  if (elements.pairCode.value !== digits) {
    elements.pairCode.value = digits;
  }
});

function setMoreOpen(open) {
  elements.moreOptions.hidden = !open;
  elements.moreToggle.setAttribute('aria-expanded', String(open));
  if (!open && pendingRevokeConfirm) {
    disarmRevokeConfirm();
    if (elements.captureResult.textContent === t('pairRevokeHint')) {
      setFeedback(elements.captureResult, '', '');
    }
  }
}

elements.moreToggle.addEventListener('click', () => {
  setMoreOpen(elements.moreOptions.hidden);
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !elements.moreOptions.hidden) {
    event.preventDefault();
    setMoreOpen(false);
    elements.moreToggle.focus();
  }
});

if (elements.close) {
  elements.close.addEventListener('click', () => window.close());
}

elements.openTrainer.addEventListener('click', async () => {
  // tabs.query may still be pending on the first click. The manifest declares
  // a global panel, so the popup can open its own window immediately.
  const tabId = currentTab.id;
  try {
    if (typeof chrome.sidePanel?.open === 'function') {
      const target = Number.isInteger(tabId) ? { tabId } : { windowId: chrome.windows.WINDOW_ID_CURRENT };
      await chrome.sidePanel.open(target);
      void send({ type: 'trainer:open-ask-panel', tabId, alreadyOpened: true });
    } else {
      const result = await send({ type: 'trainer:open-ask-panel', tabId });
      if (!result?.ok) throw new Error(result?.message || 'Side panel unavailable');
    }
    window.close();
  } catch (error) {
    console.warn('Trainer side panel could not open:', error);
    setFeedback(elements.captureResult, t('openPanelFailed'), 'error');
  }
});

if (elements.panelActionToggle) {
  elements.panelActionToggle.addEventListener('change', () => {
    const enabled = Boolean(elements.panelActionToggle.checked);
    void send({
      type: 'trainer:set-panel-behavior',
      openPanelOnActionClick: enabled
    });
  });
}

if (elements.importCookies) {
  elements.importCookies.addEventListener('click', () => {
    void importCurrentSiteCookies();
  });
}

if (elements.queueDeliver) {
  elements.queueDeliver.addEventListener('click', () => {
    void deliverUnscopedQueue();
  });
}

if (elements.queueClear) {
  elements.queueClear.addEventListener('click', () => {
    void clearPendingQueue();
  });
}

if (elements.reloadExtension) {
  elements.reloadExtension.addEventListener('click', async () => {
    elements.reloadExtension.disabled = true;
    const result = await send({ type: 'trainer:reload-extension' });
    if (result && result.ok) {
      window.close();
    } else {
      elements.reloadExtension.disabled = false;
    }
  });
}

document.addEventListener('DOMContentLoaded', () => {
  void init();
});
