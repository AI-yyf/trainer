import { ensureAutoPair } from "./autoPair";
import {
  captureLoadedBundleMarker,
  getUpdateCoordinatorHooks,
  handleDeferredAutoSyncAlarm,
  hydrateRuntimePanelActivities,
  registerAutoSyncPort,
  setAutoSyncStreamStopper,
} from "./autoSync";
import {
  ensureBackgroundEventStream,
  handleBrowserWindowFocused,
  stopBackgroundEventStream,
} from "./autoSyncStream";
import { askCoach, coachDraft, ensureSidePanelDefaults } from "./coachDraftsAndPanel";
import { ensureMenus, handleMenuClick, isTrustedExtensionMessageSender } from "./menusAndSecurity";
import { MESSAGE_HANDLERS } from "./messageHandlers";
import { openDeepLink, readNotificationLinks, updateBadge } from "./notificationsAndBadge";
import { getCaptureDeps, revokePairing } from "./pairingState";
import { flushQueue } from "./queueFlush";
import { toggleSidePanel } from "./relayAndCommands";
import { AUTO_SYNC_DEFERRED_ALARM, FLUSH_ALARM, FLUSH_PERIOD_MINUTES } from "./state";
import { pollStagedExtensionUpdate } from "./updateCoordinator";

setAutoSyncStreamStopper(stopBackgroundEventStream);

async function ensureAlarm(): Promise<void> {
  const existing = await chrome.alarms!.get(FLUSH_ALARM);
  if (!existing || existing.periodInMinutes !== FLUSH_PERIOD_MINUTES) {
    chrome.alarms!.create(FLUSH_ALARM, {
      delayInMinutes: FLUSH_PERIOD_MINUTES,
      periodInMinutes: FLUSH_PERIOD_MINUTES,
    });
  }
}

chrome.notifications?.onClicked.addListener((notificationId) => {
  void (async () => {
    const links = await readNotificationLinks();
    const target = links[notificationId];
    if (!target) return;
    await openDeepLink(target);
  })();
});

chrome.contextMenus?.onClicked.addListener((info, tab) => {
  void handleMenuClick(info, tab);
});

chrome.runtime?.onMessage?.addListener((message, sender, sendResponse) => {
  const type = message && message.type ? String(message.type) : "";
  if (!isTrustedExtensionMessageSender(type, sender)) {
    sendResponse({
      ok: false,
      status: "rejected",
      message: `Unauthorized Trainer Capture message sender for ${type}`,
    });
    return false;
  }
  const handler = MESSAGE_HANDLERS[type];
  if (!handler) {
    sendResponse({ ok: false, message: `Unknown Trainer Capture message: ${type}` });
    return false;
  }
  let pending: Promise<unknown> | unknown;
  try {
    pending = handler(message, sender);
  } catch (error) {
    console.warn("Trainer Capture message failed:", error);
    sendResponse({
      ok: false,
      status: "failed",
      message: String((error as Error)?.message || error),
    });
    return false;
  }
  Promise.resolve(pending)
    .then((result) => sendResponse(result))
    .catch((error) => {
      console.warn("Trainer Capture message failed:", error);
      sendResponse({
        ok: false,
        status: "failed",
        message: String((error as Error)?.message || error),
      });
    });
  return true;
});

chrome.alarms?.onAlarm.addListener((alarm) => {
  if (alarm?.name === FLUSH_ALARM) {
    void flushQueue({ notify: true }, getCaptureDeps());
    void pollStagedExtensionUpdate(getUpdateCoordinatorHooks());
  } else if (alarm?.name === AUTO_SYNC_DEFERRED_ALARM) {
    void handleDeferredAutoSyncAlarm();
  }
});

chrome.runtime?.onInstalled?.addListener(() => {
  void captureLoadedBundleMarker({ force: true });
  void hydrateRuntimePanelActivities();
  void ensureMenus();
  void ensureSidePanelDefaults();
  void ensureAlarm();
  void ensureAutoPair({ force: true })
    .then(() => flushQueue({ notify: true }, getCaptureDeps()))
    .then(() => ensureBackgroundEventStream())
    .then(() => updateBadge());
});

chrome.runtime?.onStartup?.addListener(() => {
  void captureLoadedBundleMarker({ force: true });
  void hydrateRuntimePanelActivities();
  void ensureMenus();
  void ensureSidePanelDefaults();
  void ensureAlarm();
  void ensureAutoPair({ force: true })
    .then(() => flushQueue({ notify: true }, getCaptureDeps()))
    .then(() => pollStagedExtensionUpdate(getUpdateCoordinatorHooks()))
    .then(() => ensureBackgroundEventStream())
    .then(() => updateBadge());
});

chrome.runtime?.onConnect?.addListener((port) => registerAutoSyncPort(port));
chrome.windows?.onFocusChanged?.addListener((windowId) => handleBrowserWindowFocused(windowId));

void captureLoadedBundleMarker();
void hydrateRuntimePanelActivities();
void ensureSidePanelDefaults();
void ensureAlarm();
void ensureBackgroundEventStream();
void updateBadge();

if (chrome.commands && typeof chrome.commands.onCommand !== "undefined") {
  chrome.commands.onCommand.addListener((command, tab) => {
    if (command === "toggle-side-panel") {
      void toggleSidePanel(tab);
    }
  });
}

// Expose selected operations on globalThis for existing Node VM test harnesses.
const globalScope = globalThis as Record<string, unknown>;
globalScope.flushQueue = (options?: { notify?: boolean; allowUnscopedBind?: boolean }) =>
  flushQueue(options, getCaptureDeps());
globalScope.revokePairing = revokePairing;
globalScope.askCoach = askCoach;
globalScope.coachDraft = coachDraft;
