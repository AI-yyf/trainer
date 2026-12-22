import type { BootstrapData } from "./types";
import { nonEmptyString } from "./chromeSidePanelHelpers";

export type BrowserPageKind = "webpage" | "http-pdf" | "local-pdf" | "inline-pdf" | "restricted";

export interface RegisteredInlinePdfMeta {
  blobUrl: string;
  resourceId: string;
  title: string;
  source?: string;
}

const MAX_INLINE_PDF_BLOBS = 6;
const INLINE_PDF_REGISTRY_KEY = Symbol.for("trainer.inlinePdfBlobRegistry");
const INLINE_EXTENSION_BLOB_RE = /^blob:chrome-extension:\/\/[^/\s]+\/.+/i;

function getInlinePdfBlobRegistry(): Map<string, RegisteredInlinePdfMeta> {
  const scope = globalThis as Record<symbol, Map<string, RegisteredInlinePdfMeta> | undefined>;
  let registry = scope[INLINE_PDF_REGISTRY_KEY];
  if (!registry) {
    registry = new Map<string, RegisteredInlinePdfMeta>();
    scope[INLINE_PDF_REGISTRY_KEY] = registry;
  }
  return registry;
}

const defaultRevokeObjectUrl = (url: string): void => {
  if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
    URL.revokeObjectURL(url);
  }
};

function normalizeInlinePdfBlobKey(rawUrl: string | undefined): string {
  const trimmed = nonEmptyString(rawUrl) ?? "";
  if (!trimmed) return "";
  const hashIdx = trimmed.indexOf("#");
  return hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
}

export function registerInlinePdfBlobUrl(
  blobUrl: string,
  meta: Omit<RegisteredInlinePdfMeta, "blobUrl">,
  revokeFn: (url: string) => void = defaultRevokeObjectUrl,
): void {
  const key = normalizeInlinePdfBlobKey(blobUrl);
  if (!key) return;
  const registry = getInlinePdfBlobRegistry();
  if (registry.has(key)) registry.delete(key);
  registry.set(key, { ...meta, blobUrl: key });
  while (registry.size > MAX_INLINE_PDF_BLOBS) {
    const oldestKey = registry.keys().next().value;
    if (oldestKey === undefined) break;
    registry.delete(oldestKey);
    revokeFn(oldestKey);
  }
}

export function lookupInlinePdfBlobMeta(rawUrl: string | undefined): RegisteredInlinePdfMeta | undefined {
  const key = normalizeInlinePdfBlobKey(rawUrl);
  if (!key) return undefined;
  const registry = getInlinePdfBlobRegistry();
  const hit = registry.get(key);
  if (!hit) return undefined;
  registry.delete(key);
  registry.set(key, hit);
  return hit;
}

export function clearInlinePdfBlobRegistry(revokeFn: (url: string) => void = defaultRevokeObjectUrl): void {
  const registry = getInlinePdfBlobRegistry();
  for (const key of Array.from(registry.keys())) {
    registry.delete(key);
    revokeFn(key);
  }
}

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
    if (parsed.protocol === "blob:" && INLINE_EXTENSION_BLOB_RE.test(url)) {
      return { kind: "inline-pdf", readable: true, domReadable: false, capturable: true, url };
    }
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
