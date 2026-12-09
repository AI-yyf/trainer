'use strict';

// Coach drafts, cookie import, active page context & on-demand selection extraction.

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

