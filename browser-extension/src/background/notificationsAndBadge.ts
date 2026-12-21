import {
  ALLOWED_DEEP_LINK_PROTOCOLS,
  BADGE_BACKGROUND,
  bgState,
  getTC,
  NOTIFICATION_LINKS_KEY,
  RESULT_NOTIFICATION_ID,
} from "./state";

export function withQueueLock<T>(task: () => Promise<T>): Promise<T> {
  const run = bgState.queueMutationChain.then(task, task);
  bgState.queueMutationChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export function dict() {
  return getTC().activeCopy();
}

export async function readNotificationLinks(): Promise<Record<string, string>> {
  const stored = await chrome.storage!.local.get({ [NOTIFICATION_LINKS_KEY]: {} });
  const links = stored[NOTIFICATION_LINKS_KEY];
  return links && typeof links === "object" ? (links as Record<string, string>) : {};
}

export async function notifyResult(title: string, message: string, deepLink: string): Promise<void> {
  const options = {
    type: "basic",
    iconUrl: chrome.runtime!.getURL!("icons/icon128.png"),
    title,
    message,
  };
  try {
    await chrome.notifications!.create(RESULT_NOTIFICATION_ID, options);
    const links = await readNotificationLinks();
    if (deepLink) links[RESULT_NOTIFICATION_ID] = deepLink;
    else delete links[RESULT_NOTIFICATION_ID];
    await chrome.storage!.local.set({ [NOTIFICATION_LINKS_KEY]: links });
  } catch (error) {
    console.warn("Trainer Capture notification failed:", error);
  }
}

export function isAllowedDeepLinkUrl(url?: string): boolean {
  const target = String(url || "").trim();
  if (!target) return false;
  try {
    const parsed = new URL(target);
    return ALLOWED_DEEP_LINK_PROTOCOLS.has(parsed.protocol.toLowerCase());
  } catch {
    return false;
  }
}

export async function openDeepLink(url?: string): Promise<boolean> {
  const target = String(url || "").trim();
  if (!isAllowedDeepLinkUrl(target)) return false;
  try {
    await chrome.tabs!.create({ url: target });
    return true;
  } catch (error) {
    console.warn("Trainer Capture could not open deep link:", error);
    return false;
  }
}

export async function updateBadge(): Promise<void> {
  try {
    const tc = getTC();
    const [auth, queue, drafts] = await Promise.all([
      tc.loadAuth(),
      tc.loadQueue(),
      tc.loadDraftQueue(),
    ]);
    const pending = queue.length + drafts.length;
    let text = "";
    if (!auth.credential) text = pending ? String(pending) : "!";
    else if (pending) text = String(pending);
    await chrome.action!.setBadgeText({ text });
    if (text) await chrome.action!.setBadgeBackgroundColor({ color: BADGE_BACKGROUND });
  } catch (error) {
    console.warn("Trainer Capture badge update failed:", error);
  }
}

export async function recordConnection(state: "ok" | "offline" | "unknown"): Promise<void> {
  try {
    await getTC().saveConnection(state);
  } catch (error) {
    console.warn("Trainer Capture could not persist the connection state:", error);
  }
}
