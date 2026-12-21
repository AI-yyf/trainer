import { ensureAutoPair } from "./autoPair";
import { dict, notifyResult, updateBadge, withQueueLock } from "./notificationsAndBadge";
import { resetAutoPairCache, usableAuth } from "./pairingHelpers";
import { rememberSidePanelTab } from "./relayAndCommands";
import { getTC } from "./state";

export async function queueCoachDraft(payload: Record<string, unknown>, workspaceId: string) {
  const tc = getTC();
  const copy = dict();
  const item = tc.createDraftQueueItem({
    clientDraftId: payload.client_id,
    selection: payload.selection,
    url: payload.url,
    title: payload.title,
    question: payload.question,
    sourceKind: payload.source_kind,
    workspaceId,
  });
  const enqueued = await withQueueLock(async () => {
    const fresh = await tc.loadDraftQueue();
    const next = tc.enqueueDraft(fresh, item, tc.LIMITS.queue);
    if (!next.rejectedFull) await tc.saveDraftQueue(next.queue);
    return next;
  });
  if (enqueued.rejectedFull) {
    await notifyResult(copy.notifyDraftTitle, copy.coachQueueFull, "");
    await updateBadge();
    return { status: "failed", message: copy.coachQueueFull };
  }
  const message = tc.formatCopy(copy.coachQueued, { count: enqueued.queue.length });
  await notifyResult(copy.notifyDraftTitle, message, "");
  await updateBadge();
  return { status: "queued", message, queueLength: enqueued.queue.length };
}

export async function ensureSidePanelDefaults(): Promise<void> {
  if (!chrome.sidePanel) return;
  const tc = getTC();
  try {
    if (typeof chrome.sidePanel.setOptions === "function") {
      await chrome.sidePanel.setOptions({ path: "sidepanel/sidepanel.html", enabled: true });
    }
    if (typeof chrome.sidePanel.setPanelBehavior === "function") {
      const stored = await chrome.storage!.local.get({
        [tc.STORAGE_KEYS.openPanelOnActionClick]: false,
      });
      await chrome.sidePanel.setPanelBehavior({
        openPanelOnActionClick: Boolean(stored[tc.STORAGE_KEYS.openPanelOnActionClick]),
      });
    }
  } catch {
    /* unsupported environment */
  }
}

export async function setPanelBehaviorOnActionClick(enabled: boolean) {
  const tc = getTC();
  const value = Boolean(enabled);
  await chrome.storage!.local.set({ [tc.STORAGE_KEYS.openPanelOnActionClick]: value });
  if (chrome.sidePanel && typeof chrome.sidePanel.setPanelBehavior === "function") {
    try {
      await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: value });
    } catch {
      /* ignore */
    }
  }
  return { ok: true, openPanelOnActionClick: value };
}

export async function stageQuestionAndOpenPanel(question: {
  selection: string;
  url: string;
  title: string;
  tabId?: number;
  windowId?: number;
}): Promise<boolean> {
  const tc = getTC();
  const stagedEntry = {
    [tc.pendingQuestionKey(question.tabId)]: {
      ...question,
      sourceKind: tc.detectKind(question.url),
      stagedAt: Date.now(),
    },
  };
  if (!question.tabId || !chrome.sidePanel || typeof chrome.sidePanel.open !== "function") {
    await chrome.storage!.local.set(stagedEntry);
    return false;
  }
  let openPromise: Promise<void>;
  try {
    const openTarget = Number.isInteger(question.windowId)
      ? { tabId: question.tabId, windowId: question.windowId }
      : { tabId: question.tabId };
    openPromise = chrome.sidePanel.open(openTarget);
  } catch {
    await chrome.storage!.local.set(stagedEntry);
    return false;
  }
  await chrome.storage!.local.set(stagedEntry);
  try {
    await openPromise;
    if (typeof chrome.sidePanel.setOptions === "function") {
      await chrome.sidePanel.setOptions({
        tabId: question.tabId,
        path: "sidepanel/sidepanel.html",
        enabled: true,
      });
    }
    await rememberSidePanelTab(question.tabId, question.windowId);
    return true;
  } catch {
    return false;
  }
}

export async function takePendingQuestion(tabId?: number | null): Promise<Record<string, unknown> | null> {
  const tc = getTC();
  const key = tc.pendingQuestionKey(tabId);
  const stored = await chrome.storage!.local.get({ [key]: null });
  const question = stored[key] as Record<string, unknown> | null;
  await chrome.storage!.local.remove(key);
  if (
    !question ||
    typeof question !== "object" ||
    (!String(question.selection || "").trim() && question.autoIncludePage !== true)
  ) {
    return null;
  }
  if (!question.stagedAt || Date.now() - Number(question.stagedAt) > 60 * 60 * 1000) return null;
  return question;
}

export async function coachDraft(
  info: { selectionText?: string; question?: string; pageContext?: boolean; pageUrl?: string },
  tab?: ChromeTab,
) {
  const tc = getTC();
  const copy = dict();
  const selection = String(info.selectionText || "").trim();
  const question = String(info.question || "").trim();
  if (!selection && info.pageContext !== true) {
    await notifyResult(copy.notifyDraftTitle, copy.coachEmptySelection, "");
    return { status: "failed", message: copy.coachEmptySelection };
  }
  let auth = await tc.loadAuth();
  const auto = await ensureAutoPair({ force: true });
  if (auto.ok && auto.auth) auth = auto.auth;
  auth = await usableAuth(auth);
  const pageUrl = String(info.pageUrl || (tab && tab.url) || "");
  const payload =
    tc.buildCoachDraftPayload({
      selection,
      url: pageUrl,
      title: tab && tab.title ? String(tab.title) : "",
      question,
      sourceKind: tc.detectKind(pageUrl),
      clientId: tc.createCoachDraftId(),
    }) || {};
  if (!auth.credential || !auth.baseUrl) return queueCoachDraft(payload, auth.workspaceId);
  const result = await tc.sendCoachDraft(auth.baseUrl, auth.credential, payload);
  if (result.ok) {
    await notifyResult(copy.notifyDraftTitle, copy.coachSent, tc.HOST_DEEP_LINK);
    return { status: "sent", message: copy.coachSent };
  }
  const retryable =
    !result.status ||
    result.status === 429 ||
    result.unauthorized ||
    tc.isRetryableStatus(result.status);
  if (retryable) {
    if (result.unauthorized) {
      await tc.clearStaleCredential();
      resetAutoPairCache();
    }
    return queueCoachDraft(payload, auth.workspaceId);
  }
  const message = tc.formatCopy(copy.coachFailed, { message: result.message });
  await notifyResult(copy.notifyDraftTitle, message, "");
  return { status: "failed", message };
}

export async function askCoach(info: ChromeContextMenuInfo, tab?: ChromeTab) {
  const tc = getTC();
  const copy = dict();
  const selection = String(info.selectionText || "").trim();
  const pageUrl = String(info.pageUrl || (tab && tab.url) || "");
  if (!selection) {
    await notifyResult(copy.notifyDraftTitle, copy.coachEmptySelection, "");
    return { status: "failed", message: copy.coachEmptySelection };
  }
  const tabId = tab && Number.isInteger(tab.id) ? tab.id : undefined;
  const windowId = tab && Number.isInteger(tab.windowId) ? tab.windowId : undefined;
  const opened = await stageQuestionAndOpenPanel({
    selection,
    url: pageUrl,
    title: tab && tab.title ? String(tab.title) : "",
    tabId,
    windowId,
  });
  if (opened) return { status: "staged" };
  await chrome.storage!.local.remove(tc.pendingQuestionKey(tabId));
  return coachDraft(info, tab);
}
