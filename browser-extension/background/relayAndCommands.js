'use strict';

// Side-panel shortcut command controller.

const openSidePanelTabsByWindow = new Map();

function sidePanelTabStorageKey(windowId) {
  return Number.isInteger(windowId) ? `${SIDE_PANEL_TAB_KEY}:${windowId}` : SIDE_PANEL_TAB_KEY;
}

async function rememberSidePanelTab(tabId, windowId) {
  const key = sidePanelTabStorageKey(windowId);
  if (tabId === null) openSidePanelTabsByWindow.delete(key);
  else openSidePanelTabsByWindow.set(key, tabId);
  try {
    if (tabId === null) {
      await chrome.storage.session.remove(key);
    } else {
      await chrome.storage.session.set({ [key]: tabId });
    }
  } catch (_error) {
    // Unreachable outside a real browser; the panel itself is unaffected.
  }
}

async function recallSidePanelTab(windowId) {
  const key = sidePanelTabStorageKey(windowId);
  if (openSidePanelTabsByWindow.has(key)) {
    return openSidePanelTabsByWindow.get(key);
  }
  try {
    const stored = await chrome.storage.session.get({ [key]: null });
    const tabId = stored[key];
    if (Number.isInteger(tabId)) {
      openSidePanelTabsByWindow.set(key, tabId);
      return tabId;
    }
    return null;
  } catch (_error) {
    return null;
  }
}

async function toggleSidePanel(commandTab) {
  const tab = commandTab && Number.isInteger(commandTab.id) ? commandTab : await activeTab();
  if (!tab || !Number.isInteger(tab.id) || !chrome.sidePanel) {
    return;
  }
  const key = sidePanelTabStorageKey(tab.windowId);
  const cachedOpenFor = openSidePanelTabsByWindow.get(key);
  // Only check async session storage for closing when in-memory state knows
  // the panel might already be open; otherwise dispatch sidePanel.open
  // synchronously on the first tick so Chrome's MV3 user gesture is preserved.
  const openFor = cachedOpenFor !== undefined ? cachedOpenFor : (typeof chrome.sidePanel.close === 'function' ? await recallSidePanelTab(tab.windowId) : null);
  if (openFor === tab.id && typeof chrome.sidePanel.close === 'function') {
    let closed = true;
    try {
      await chrome.sidePanel.close({ tabId: tab.id });
    } catch (_error) {
      // The learner closed it by hand since: open it again below.
      closed = false;
    }
    if (closed) {
      await rememberSidePanelTab(null, tab.windowId);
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
    await rememberSidePanelTab(tab.id, tab.windowId);
  } catch (_error) {
    // The command may arrive without the gesture Chrome requires; nothing is lost:
    // a staged selection waits for the next panel open.
  }
}

