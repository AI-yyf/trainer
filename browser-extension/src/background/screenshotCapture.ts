import { isOwnExtensionDocumentTabSender } from "./menusAndSecurity";
import { activeTab } from "./pairingState";

const RESTRICTED_SCREENSHOT_RE = /^(?:chrome|edge|brave|about|view-source|devtools|chrome-extension):/i;
const WEB_STORE_RE = /^https?:\/\/(?:chrome\.google\.com\/webstore|chromewebstore\.google\.com)\b/i;
const EXTENSION_BLOB_RE = /^blob:chrome-extension:\/\/([^/\s]+)\/.+/i;
const PERMISSION_ERROR_RE = /<all_urls>|activeTab|permission(?:s)?\s+(?:is\s+)?required|permission_required|cannot\s+access\s+contents|host\s+permission/i;

export function originPatternForUrl(rawUrl: string): string | undefined {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    return `${parsed.protocol}//${parsed.hostname}/*`;
  } catch {
    return undefined;
  }
}

export function isInlineExtensionBlobUrl(raw: string, ownRuntimeId = ""): boolean {
  const match = EXTENSION_BLOB_RE.exec(String(raw || "").trim());
  if (!match) return false;
  return !ownRuntimeId || match[1].toLowerCase() === ownRuntimeId.toLowerCase();
}

export function isLocalPdfUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "file:" && parsed.pathname.toLowerCase().endsWith(".pdf");
  } catch {
    return false;
  }
}

export function isPdfRefUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    const p = parsed.pathname.toLowerCase();
    const h = parsed.hostname.toLowerCase();
    return (
      p.endsWith(".pdf") ||
      (h.endsWith("arxiv.org") && p.startsWith("/pdf/")) ||
      (h.endsWith("openreview.net") && (p.startsWith("/pdf") || p.startsWith("/attachment")))
    );
  } catch {
    return false;
  }
}

export function parseHashPage(raw: string): number | undefined {
  try {
    const frag = new URL(raw).hash.replace(/^#/, "");
    const m = /(?:^|&)(?:page|p)=(\d+)(?:&|$)/i.exec(frag) ?? /^(\d+)$/.exec(frag);
    const n = m ? Number.parseInt(m[1], 10) : NaN;
    return Number.isFinite(n) && n >= 1 ? n : undefined;
  } catch {
    return undefined;
  }
}

export function isScreenshotAllowedUrl(rawUrl: string, ownRuntimeId = ""): boolean {
  const url = String(rawUrl || "").trim();
  if (!url) return false;
  if (RESTRICTED_SCREENSHOT_RE.test(url) || WEB_STORE_RE.test(url)) return false;
  return /^https?:\/\//i.test(url) || isLocalPdfUrl(url) || isInlineExtensionBlobUrl(url, ownRuntimeId);
}

export async function handleCaptureVisibleScreenshot(
  message: Record<string, unknown>,
  sender: ChromeMessageSender,
): Promise<Record<string, unknown>> {
  const runtimeId =
    typeof chrome !== "undefined" && chrome.runtime && typeof chrome.runtime.id === "string"
      ? chrome.runtime.id
      : "";
  // Untrusted content scripts may never read pixel buffers of tabs directly.
  if (sender && sender.tab && !isOwnExtensionDocumentTabSender(runtimeId, sender)) {
    return { ok: false, reason: "forbidden_sender", message: "Screenshot capture is restricted to the Trainer extension UI." };
  }
  const tabsApi = chrome.tabs as typeof chrome.tabs & {
    captureVisibleTab?: (
      windowId: number | undefined,
      options: { format: "jpeg" | "png"; quality?: number },
    ) => Promise<string>;
  };
  if (!tabsApi || typeof tabsApi.captureVisibleTab !== "function") {
    return { ok: false, reason: "unsupported", message: "This browser does not expose tabs.captureVisibleTab." };
  }
  const requestedTabId =
    typeof message?.tabId === "number" && Number.isInteger(message.tabId) ? message.tabId : undefined;
  const candidateTab = requestedTabId !== undefined
    ? await chrome.tabs!.get(requestedTabId).catch(() => undefined)
    : undefined;
  const tab = candidateTab?.active === true ? candidateTab : await activeTab();
  if (!tab || typeof tab.id !== "number") {
    return { ok: false, reason: "no_active_tab", message: "No active tab found to capture." };
  }
  const tabUrl = typeof tab.url === "string" ? tab.url : "";
  if (!isScreenshotAllowedUrl(tabUrl, runtimeId)) {
    return {
      ok: false,
      reason: "restricted_page",
      message: "Browser internal pages cannot be captured. Paste a screenshot with Ctrl/Cmd+V instead.",
    };
  }
  try {
    const windowId = typeof tab.windowId === "number" ? tab.windowId : undefined;
    const dataUrl = await tabsApi.captureVisibleTab(windowId, { format: "jpeg", quality: 88 });
    if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/")) {
      return { ok: false, reason: "empty_capture", message: "Browser returned an empty screenshot." };
    }
    return {
      ok: true,
      dataUrl,
      tabId: tab.id,
      url: tabUrl,
      title: String(tab.title || tabUrl),
    };
  } catch (error) {
    const errMsg = String((error as Error)?.message || error || "Screenshot capture failed.");
    if (PERMISSION_ERROR_RE.test(errMsg) && isLocalPdfUrl(tabUrl)) {
      return {
        ok: false,
        reason: "file_access_required",
        tabId: tab.id,
        url: tabUrl,
        title: String(tab.title || tabUrl),
        message: "Allow access to file URLs for Trainer in chrome://extensions to capture local PDFs.",
      };
    }
    const originPattern = originPatternForUrl(tabUrl);
    if (PERMISSION_ERROR_RE.test(errMsg) && originPattern) {
      return {
        ok: false,
        reason: "origin_permission_required",
        originPattern,
        tabId: tab.id,
        url: tabUrl,
        title: String(tab.title || tabUrl),
        message: `Grant screenshot permission for ${originPattern} by clicking Screenshot in the side panel.`,
      };
    }
    return {
      ok: false,
      reason: "capture_failed",
      message: errMsg,
    };
  }
}
