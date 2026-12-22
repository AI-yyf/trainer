import { isOwnExtensionDocumentTabSender } from "./menusAndSecurity";
import { activeTab } from "./pairingState";

const RESTRICTED_SCREENSHOT_RE = /^(?:chrome|edge|brave|about|view-source|devtools|chrome-extension):/i;
const WEB_STORE_RE = /^https?:\/\/(?:chrome\.google\.com\/webstore|chromewebstore\.google\.com)\b/i;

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

export function isScreenshotAllowedUrl(rawUrl: string): boolean {
  const url = String(rawUrl || "").trim();
  if (!url) return false;
  if (RESTRICTED_SCREENSHOT_RE.test(url) || WEB_STORE_RE.test(url)) return false;
  return /^https?:\/\//i.test(url) || isLocalPdfUrl(url);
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
  const tab = requestedTabId !== undefined
    ? await chrome.tabs!.get(requestedTabId).catch(() => undefined)
    : await activeTab();
  if (!tab || typeof tab.id !== "number") {
    return { ok: false, reason: "no_active_tab", message: "No active tab found to capture." };
  }
  const tabUrl = typeof tab.url === "string" ? tab.url : "";
  if (!isScreenshotAllowedUrl(tabUrl)) {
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
    return {
      ok: false,
      reason: "capture_failed",
      message: String((error as Error)?.message || error || "Screenshot capture failed."),
    };
  }
}
