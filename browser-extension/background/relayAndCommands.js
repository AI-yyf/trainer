'use strict';

// Live browser relay loop and side-panel shortcut command controller.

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

