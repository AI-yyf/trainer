import { extractTabSelectionOnDemand } from "./pageExtraction";
import { activeTab } from "./pairingState";
import { getTC, SIDE_PANEL_TAB_KEY } from "./state";

const openSidePanelTabsByWindow = new Map<string, number>();

function sidePanelTabStorageKey(windowId?: number): string {
  return Number.isInteger(windowId) ? `${SIDE_PANEL_TAB_KEY}:${windowId}` : SIDE_PANEL_TAB_KEY;
}

export async function rememberSidePanelTab(tabId: number | null, windowId?: number): Promise<void> {
  const key = sidePanelTabStorageKey(windowId);
  if (tabId === null) openSidePanelTabsByWindow.delete(key);
  else openSidePanelTabsByWindow.set(key, tabId);
  try {
    if (tabId === null) {
      await chrome.storage!.session?.remove(key);
    } else {
      await chrome.storage!.session?.set({ [key]: tabId });
    }
  } catch {
    /* unreachable outside a real browser */
  }
}

async function recallSidePanelTab(windowId?: number): Promise<number | null> {
  const key = sidePanelTabStorageKey(windowId);
  if (openSidePanelTabsByWindow.has(key)) return openSidePanelTabsByWindow.get(key) ?? null;
  try {
    const stored = await chrome.storage!.session?.get({ [key]: null });
    const tabId = stored?.[key];
    if (Number.isInteger(tabId)) {
      openSidePanelTabsByWindow.set(key, tabId as number);
      return tabId as number;
    }
    return null;
  } catch {
    return null;
  }
}

export async function toggleSidePanel(commandTab?: ChromeTab): Promise<void> {
  const tc = getTC();
  const tab = commandTab && Number.isInteger(commandTab.id) ? commandTab : await activeTab();
  if (!tab || !Number.isInteger(tab.id) || !chrome.sidePanel) return;
  const tabId = tab.id as number;
  const key = sidePanelTabStorageKey(tab.windowId);
  const cachedOpenFor = openSidePanelTabsByWindow.get(key);
  const openFor =
    cachedOpenFor !== undefined
      ? cachedOpenFor
      : typeof chrome.sidePanel.close === "function"
        ? await recallSidePanelTab(tab.windowId)
        : null;
  if (openFor === tabId && typeof chrome.sidePanel.close === "function") {
    let closed = true;
    try {
      await chrome.sidePanel.close({ tabId });
    } catch {
      closed = false;
    }
    if (closed) {
      await rememberSidePanelTab(null, tab.windowId);
      return;
    }
  }
  let openPromise: Promise<void> | null = null;
  if (typeof chrome.sidePanel.open === "function") {
    try {
      openPromise = chrome.sidePanel.open({ tabId });
    } catch {
      openPromise = null;
    }
  }
  const url = String(tab.url || "");
  const selection = tc.httpUrlOnly(url)
    ? String((await extractTabSelectionOnDemand(tabId, url))?.selection || "").trim()
    : "";
  if (selection) {
    await chrome.storage!.local.set({
      [tc.pendingQuestionKey(tabId)]: {
        selection,
        url,
        title: String(tab.title || ""),
        sourceKind: tc.detectKind(url),
        stagedAt: Date.now(),
      },
    });
  }
  try {
    if (typeof chrome.sidePanel.setOptions === "function") {
      await chrome.sidePanel.setOptions({ tabId, path: "sidepanel/sidepanel.html", enabled: true });
    }
    if (openPromise) await openPromise;
    else if (typeof chrome.sidePanel.open === "function") await chrome.sidePanel.open({ tabId });
    await rememberSidePanelTab(tabId, tab.windowId);
  } catch {
    /* staged selection waits for the next panel open */
  }
}
