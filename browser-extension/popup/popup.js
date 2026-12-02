'use strict';

/**
 * Trainer Capture — popup.
 *
 * The background discovers the local sidecar and connects itself, so the card
 * is capture-only — the capture row (page / PDF / GitHub repo), the optional
 * project-folder download, and the library binding. Captures taken while
 * Trainer is unreachable queue automatically (the badge carries the count); no
 * connection status and no import history are shown.
 *
 * The one exception is a browser Trainer has not authorised yet: the sidecar
 * pairs an extension only after the learner enters a pairing code once, so the
 * card shows a small pairing form for that case and nothing else changes.
 *
 * Copy follows the browser locale (zh-CN, en-US, es-ES, fr-FR, de-DE, ja-JP,
 * ko-KR, pt-BR — with English as the fallback). Motion is explanatory only and
 * yields to prefers-reduced-motion via the stylesheet.
 */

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
  notice: document.getElementById('notice'),
  close: document.getElementById('popup-close')
};

const copy = TrainerCapture.copyFor(TrainerCapture.browserLocale());
let currentTab = { id: undefined, url: '', title: '', kind: 'web' };
let lastTabUrl = '';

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

// ------------------------------------------------------------------ motion --

/** Replay the reveal animation for a panel that just became visible. */
function revealPanel(element) {
  if (!element) {
    return;
  }
  element.classList.remove('panel--reveal');
  // Reading offsetWidth restarts the CSS animation on the next paint.
  void element.offsetWidth;
  element.classList.add('panel--reveal');
  // Move focus only when the previously focused control actually sat inside
  // a panel that just became hidden. On popup open the panel is revealed from
  // `hidden`, so focus is left on the primary action instead of cascading.
  const previous = document.activeElement;
  const previousPanel = previous instanceof HTMLElement ? previous.closest('.panel') : null;
  if (previousPanel && previousPanel.hidden) {
    element.setAttribute('tabindex', '-1');
    element.focus({ preventScroll: true });
  }
}

/** One restrained shake for an error that needs attention. */
function shake(element) {
  if (!element) {
    return;
  }
  element.classList.remove('feedback--shake');
  void element.offsetWidth;
  element.classList.add('feedback--shake');
}

/** Draw the success check once, then fade back into the feedback row. */
function drawSuccessCheck() {
  const holder = elements.captureResult;
  if (!holder) {
    return;
  }
  let node = holder.querySelector('.capture-check');
  if (!node) {
    node = document.createElement('span');
    node.className = 'capture-check';
    node.innerHTML =
      '<svg class="icon" aria-hidden="true"><use href="#icon-check"></use></svg>';
    holder.prepend(node);
  }
  node.classList.remove('is-drawn');
  void node.offsetWidth;
  node.classList.add('is-drawn');
  window.setTimeout(() => {
    node.classList.remove('is-drawn');
  }, 900);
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
  if (tone === 'error') {
    shake(node);
  }
}

// ------------------------------------------------------------------ render --

function revealCapturePanel() {
  if (!elements.capturePanel.hidden) {
    return;
  }
  elements.capturePanel.hidden = false;
  revealPanel(elements.capturePanel);
}

function renderState(state) {
  const paired = Boolean(state && state.paired);

  // The card is capture-only. A capture taken before Trainer is reachable is
  // queued by the worker and delivered automatically, so there is no pairing
  // state to render and no reason to block the primary action.
  revealCapturePanel();
  elements.revoke.hidden = !paired;
  if (elements.panelActionToggle) {
    elements.panelActionToggle.checked = Boolean(state && state.openPanelOnActionClick);
  }

  // Trainer is running but has not authorised this browser extension yet.
  // Entering the pairing code once is the only thing the learner has to do;
  // captures taken meanwhile still queue and deliver once paired.
  const needsPairing = Boolean(state && state.needsPairing);
  if (needsPairing) {
    elements.pairForm.hidden = false;
    if (elements.pairPanel.hidden) {
      elements.pairPanel.hidden = false;
      revealPanel(elements.pairPanel);
    }
  } else {
    elements.pairPanel.hidden = true;
    elements.pairForm.hidden = true;
  }

  // The sidecar owns the destination: the library folder that belongs to this
  // project. The popup only shows it.
  elements.downloadTarget.textContent = String((state && state.downloadTarget) || '');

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

  if (state && state.notice) {
    elements.notice.hidden = false;
    elements.notice.textContent = state.notice;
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
  elements.capturePage.disabled = !http;
  if (elements.importCookies) {
    elements.importCookies.disabled = !http;
  }

  // Download is an additional action for sources that map to files/folders.
  const downloadable = http && TrainerCapture.supportsDownload(currentTab.kind);
  elements.downloadBlock.hidden = !downloadable;
  elements.captureDownload.disabled = !downloadable;
  if (downloadable && lastTabUrl !== url) {
    revealPanel(elements.downloadBlock);
  }
  elements.downloadBlock.hidden = !downloadable;
  lastTabUrl = url;
}

// ------------------------------------------------------------------- run --

async function refreshStateFromHost() {
  const refreshed = await send({ type: 'trainer:refresh' });
  renderState((refreshed && refreshed.state) || (await send({ type: 'trainer:state' })));
}

async function capturePage() {
  const { id, url, title } = currentTab;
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
  setFeedback(elements.captureResult, result.message || '', failed ? 'error' : '');
  if (!failed) {
    drawSuccessCheck();
  }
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
  setFeedback(elements.downloadFeedback, result.message || '', failed ? 'error' : '');
  if (!failed) {
    drawSuccessCheck();
  }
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

async function disconnectAndRepair() {
  if (!window.confirm(t('pairRevokeHint'))) {
    return;
  }
  const result = await send({ type: 'trainer:revoke' });
  renderState(await send({ type: 'trainer:state' }));
  setFeedback(elements.captureResult, result.message || t('pairRevokeDone'), '');
  await renderTabLine();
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
  revealCapturePanel();
  const state = await send({ type: 'trainer:state' });
  renderState(state);
  await renderTabLine();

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

if (elements.close) {
  elements.close.addEventListener('click', () => window.close());
}

elements.openTrainer.addEventListener('click', () => {
  // Opens the full conversation side panel synchronously on the user click tick
  // so MV3 never drops transient user activation.
  let openPromise = null;
  if (
    Number.isInteger(currentTab.id) &&
    typeof chrome !== 'undefined' &&
    chrome.sidePanel &&
    typeof chrome.sidePanel.open === 'function'
  ) {
    try {
      openPromise = chrome.sidePanel.open({ tabId: currentTab.id });
    } catch (_error) {
      openPromise = null;
    }
  }
  void (async () => {
    let alreadyOpened = false;
    if (openPromise) {
      try {
        await openPromise;
        alreadyOpened = true;
      } catch (_error) {
        alreadyOpened = false;
      }
    }
    const result = await send({
      type: 'trainer:open-ask-panel',
      tabId: currentTab.id,
      alreadyOpened
    });
    if (result && result.ok === false) {
      setFeedback(elements.captureResult, result.message || '', 'error');
    }
  })();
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

document.addEventListener('DOMContentLoaded', () => {
  void init();
});
