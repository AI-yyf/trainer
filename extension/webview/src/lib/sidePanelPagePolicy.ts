import type { BootstrapData } from "./types";
import { nonEmptyString } from "./chromeSidePanelHelpers";

export type BrowserPageKind = "webpage" | "http-pdf" | "local-pdf" | "restricted";

export interface BrowserPageClassification {
  kind: BrowserPageKind;
  readable: boolean;
  domReadable: boolean;
  capturable: boolean;
  url: string;
}

const RESTRICTED_HOSTS = new Set([
  "chromewebstore.google.com",
  "addons.mozilla.org",
]);

function isRestrictedWebStore(parsed: URL): boolean {
  const host = parsed.hostname.toLowerCase();
  if (RESTRICTED_HOSTS.has(host)) return true;
  if (host === "chrome.google.com" && parsed.pathname.toLowerCase().startsWith("/webstore")) return true;
  if (host === "microsoftedge.microsoft.com" && parsed.pathname.toLowerCase().startsWith("/addons")) return true;
  return false;
}

export function isPdfUrl(parsed: URL): boolean {
  const path = parsed.pathname.toLowerCase();
  const host = parsed.hostname.toLowerCase();
  if (path.endsWith(".pdf")) return true;
  if (host.endsWith("arxiv.org") && path.startsWith("/pdf/")) return true;
  if (host.endsWith("openreview.net") && (path.startsWith("/pdf") || path.startsWith("/attachment"))) return true;
  return false;
}

/**
 * Classify a browser tab URL so the Side Panel enables seamless Coach reading
 * for webpages, HTTP PDFs, and workspace-scoped local PDFs while avoiding DOM
 * extraction on Chrome's built-in PDF viewer `<embed>`.
 */
export function classifyBrowserPageUrl(rawUrl: string | undefined): BrowserPageClassification {
  const url = nonEmptyString(rawUrl) ?? "";
  if (!url) {
    return { kind: "restricted", readable: false, domReadable: false, capturable: false, url: "" };
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "file:") {
      if (parsed.pathname.toLowerCase().endsWith(".pdf")) {
        return { kind: "local-pdf", readable: true, domReadable: false, capturable: false, url };
      }
      return { kind: "restricted", readable: false, domReadable: false, capturable: false, url };
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { kind: "restricted", readable: false, domReadable: false, capturable: false, url };
    }
    if (isRestrictedWebStore(parsed)) {
      return { kind: "restricted", readable: false, domReadable: false, capturable: false, url };
    }
    if (isPdfUrl(parsed)) {
      return { kind: "http-pdf", readable: true, domReadable: false, capturable: true, url };
    }
    return { kind: "webpage", readable: true, domReadable: true, capturable: true, url };
  } catch {
    return { kind: "restricted", readable: false, domReadable: false, capturable: false, url: "" };
  }
}

export function isReadableWebPageUrl(url: string | undefined): url is string {
  return classifyBrowserPageUrl(url).readable;
}

export function isDisplayableBrowserPageUrl(url: string | undefined): url is string {
  return classifyBrowserPageUrl(url).kind !== "restricted";
}

/**
 * Preserve human-centric fields (global profile, personal memory, SOUL/identity
 * files, cross-domain capability, and sessionLabel) when an inline stream
 * completion snapshot replaces `latestBootstrap`.
 */
export function buildPreservedHumanCentricOverlay(
  previous: BootstrapData | null | undefined,
  incoming: BootstrapData,
): Partial<BootstrapData> | undefined {
  if (!previous) return undefined;
  const overlay: Partial<BootstrapData> = {};
  if (!incoming.sessionLabel && previous.sessionLabel) {
    overlay.sessionLabel = previous.sessionLabel;
  }
  if (!incoming.globalUserProfile && previous.globalUserProfile) {
    overlay.globalUserProfile = previous.globalUserProfile;
  }
  if (incoming.telemetryOptIn === undefined && previous.telemetryOptIn !== undefined) {
    overlay.telemetryOptIn = previous.telemetryOptIn;
  }
  const prevMem = previous.memory;
  const incMem = incoming.memory;
  if (prevMem) {
    const memPatch: Partial<BootstrapData["memory"]> = {};
    if (!incMem?.globalUserProfile && prevMem.globalUserProfile) memPatch.globalUserProfile = prevMem.globalUserProfile;
    if (!incMem?.globalMemory && prevMem.globalMemory) memPatch.globalMemory = prevMem.globalMemory;
    if (!incMem?.personalMemoryItems && prevMem.personalMemoryItems) memPatch.personalMemoryItems = prevMem.personalMemoryItems;
    if (!incMem?.identityFiles && prevMem.identityFiles) memPatch.identityFiles = prevMem.identityFiles;
    if (!incMem?.userRelationshipMaturity && prevMem.userRelationshipMaturity) {
      memPatch.userRelationshipMaturity = prevMem.userRelationshipMaturity;
    }
    if (Object.keys(memPatch).length > 0) {
      overlay.memory = { ...incMem, ...memPatch };
    }
  }
  return Object.keys(overlay).length > 0 ? overlay : undefined;
}
