import { resolveCaptureTarget, runCapture } from "./captureRunner";
import { askCoach } from "./coachDraftsAndPanel";
import { dict, notifyResult } from "./notificationsAndBadge";
import { getCaptureDeps } from "./pairingState";
import { CONTENT_SCRIPT_MESSAGE_TYPES, getTC, MENU_IDS, PDF_PATTERNS, REPO_PAGE_PATTERNS } from "./state";

export async function ensureMenus(): Promise<void> {
  await chrome.contextMenus!.removeAll();
  const copy = dict();
  chrome.contextMenus!.create({
    id: MENU_IDS.ask,
    title: copy.menuAsk,
    contexts: ["selection"],
  });
  chrome.contextMenus!.create({
    id: MENU_IDS.save,
    title: copy.menuSave,
    contexts: ["page", "link"],
  });
  chrome.contextMenus!.create({
    id: MENU_IDS.archive,
    title: copy.menuArchive,
    contexts: ["page"],
    documentUrlPatterns: [...PDF_PATTERNS, ...REPO_PAGE_PATTERNS],
  });
  chrome.contextMenus!.create({
    id: MENU_IDS.archiveLink,
    title: copy.menuArchive,
    contexts: ["link"],
    targetUrlPatterns: [...PDF_PATTERNS, ...REPO_PAGE_PATTERNS],
  });
}

export async function handleMenuClick(info: ChromeContextMenuInfo, tab?: ChromeTab): Promise<void> {
  const menuId = String(info.menuItemId || "");
  if (menuId === MENU_IDS.ask) {
    await askCoach(info, tab);
    return;
  }
  const target = resolveCaptureTarget(menuId, info, tab);
  if (!target) {
    await notifyResult(dict().notifyFailedTitle, dict().captureNoUrl, "");
    return;
  }
  if (target.invalid === "github") {
    await notifyResult(dict().notifyFailedTitle, dict().captureGithubNeedsRepo, "");
    return;
  }
  await runCapture(target, undefined, getCaptureDeps());
}

export function isOwnExtensionDocumentTabSender(runtimeId: string, sender?: ChromeMessageSender): boolean {
  if (!runtimeId || !sender || !sender.tab || sender.id !== runtimeId) return false;
  const expectedOrigin = `chrome-extension://${runtimeId}`;
  const expectedPrefix = `${expectedOrigin}/`;
  if (typeof sender.origin === "string" && sender.origin && sender.origin !== expectedOrigin) return false;
  const frameUrl = typeof sender.url === "string" ? sender.url : "";
  if (frameUrl) return frameUrl.startsWith(expectedPrefix);
  const tabUrl = typeof sender.tab.url === "string" ? sender.tab.url : "";
  return sender.origin === expectedOrigin && tabUrl.startsWith(expectedPrefix);
}

export function isTrustedExtensionMessageSender(type: string, sender?: ChromeMessageSender): boolean {
  const tc = getTC();
  const runtimeId =
    typeof chrome !== "undefined" && chrome.runtime && typeof chrome.runtime.id === "string"
      ? chrome.runtime.id
      : "";
  if (runtimeId && sender && typeof sender.id === "string" && sender.id && sender.id !== runtimeId) {
    return false;
  }
  if (runtimeId && (!sender || !sender.id) && !(sender && sender.tab)) return false;
  if (sender && sender.tab && !isOwnExtensionDocumentTabSender(runtimeId, sender)) {
    if (!CONTENT_SCRIPT_MESSAGE_TYPES.has(type)) return false;
    const tabUrl =
      typeof sender.tab.url === "string"
        ? sender.tab.url
        : typeof sender.url === "string"
          ? sender.url
          : "";
    if (!tabUrl || !tc.httpUrlOnly(tabUrl)) return false;
  }
  return true;
}
