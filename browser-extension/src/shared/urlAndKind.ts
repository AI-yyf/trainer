import type { CaptureKind, CaptureTarget } from "../types/capture";
import {
  CAPTURE_KINDS,
  DEEP_LINK_PREFIX,
  DEFAULT_TARGET_DIR,
  DOWNLOAD_KINDS,
  GITEE_RESERVED_OWNERS,
  GITHUB_RESERVED_OWNERS,
  GITLAB_RESERVED_PREFIXES,
  MAX_TARGET_DIR_CHARS,
  MAX_TARGET_DIR_DEPTH,
  MAX_TARGET_DIR_SEGMENT_CHARS,
  RESERVED_TARGET_DIR_SEGMENTS,
  TRACKING_PARAM_PATTERNS,
  TRACKING_PARAMS,
} from "./constants";

export function isTrackingParam(name?: string): boolean {
  const value = String(name || "");
  if (!value) return false;
  if (TRACKING_PARAM_PATTERNS.some((pattern) => pattern.test(value))) return true;
  return TRACKING_PARAMS.has(value.toLowerCase());
}

export function httpUrlOnly(url?: string): boolean {
  const raw = String(url || "").trim();
  if (!/^https?:\/\//i.test(raw)) return false;
  try {
    const { hostname, pathname } = new URL(raw);
    const host = hostname.toLowerCase();
    const path = pathname.toLowerCase();
    return !(
      host === "chromewebstore.google.com" ||
      host === "addons.mozilla.org" ||
      (host === "chrome.google.com" && path.startsWith("/webstore")) ||
      (host === "microsoftedge.microsoft.com" && path.startsWith("/addons"))
    );
  } catch {
    return false;
  }
}

function isNonPublicIpv4Octets(a: number, b: number): boolean {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function parseIpv6Hextets(host: string): number[] | null {
  let body = String(host || "").toLowerCase();
  if (!body.includes(":")) return null;
  const dotted = body.match(/^(.*:)((?:\d{1,3}\.){3}\d{1,3})$/);
  if (dotted) {
    const octets = dotted[2].split(".").map((part) => Number(part));
    if (octets.some((num) => !Number.isInteger(num) || num < 0 || num > 255)) return null;
    const high = (octets[0] << 8) | octets[1];
    const low = (octets[2] << 8) | octets[3];
    body = `${dotted[1]}${high.toString(16)}:${low.toString(16)}`;
  }
  const halves = body.split("::");
  if (halves.length > 2) return null;
  const readGroup = (group: string) => (/^[0-9a-f]{1,4}$/.test(group) ? parseInt(group, 16) : null);
  const left: number[] = [];
  for (const group of halves[0] ? halves[0].split(":") : []) {
    const value = readGroup(group);
    if (value === null) return null;
    left.push(value);
  }
  const right: number[] = [];
  for (const group of halves.length === 2 && halves[1] ? halves[1].split(":") : []) {
    const value = readGroup(group);
    if (value === null) return null;
    right.push(value);
  }
  if (halves.length === 2) {
    const fill = 8 - left.length - right.length;
    if (fill < 0) return null;
    return [...left, ...new Array<number>(fill).fill(0), ...right];
  }
  return left.length === 8 ? left : null;
}

function embeddedIpv4(hextets: number[]): number[] | null {
  if (!hextets || hextets.length !== 8) return null;
  const [h0, h1, h2, h3, h4, h5, h6, h7] = hextets;
  const low32 = [(h6 >> 8) & 255, h6 & 255, (h7 >> 8) & 255, h7 & 255];
  const leadingZero = h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0;
  if (leadingZero && (h5 === 0xffff || h5 === 0)) return low32;
  if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) return low32;
  if (h0 === 0x2002) return [(h1 >> 8) & 255, h1 & 255, (h2 >> 8) & 255, h2 & 255];
  return null;
}

function isNonPublicIpv6Hextets(hextets: number[]): boolean {
  const h0 = hextets[0];
  if ((h0 & 0xfe00) === 0xfc00) return true;
  if ((h0 & 0xffc0) === 0xfe80) return true;
  if ((h0 & 0xff00) === 0xff00) return true;
  return false;
}

export function isPublicHttpUrl(rawUrl?: string): boolean {
  const input = String(rawUrl || "").trim();
  if (!httpUrlOnly(input)) return false;
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port) {
    const expected = parsed.protocol === "https:" ? "443" : "80";
    if (parsed.port !== expected) return false;
  }
  const host = String(parsed.hostname || "")
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "")
    .toLowerCase();
  if (!host) return false;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return false;
  }
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const octets = ipv4Match.slice(1).map((part) => Number(part));
    if (octets.some((num) => !Number.isInteger(num) || num < 0 || num > 255)) return false;
    return !isNonPublicIpv4Octets(octets[0], octets[1]);
  }
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host)) return false;
  if (host.includes(":")) {
    const hextets = parseIpv6Hextets(host);
    if (!hextets) return false;
    const embedded = embeddedIpv4(hextets);
    if (embedded) return !isNonPublicIpv4Octets(embedded[0], embedded[1]);
    if (isNonPublicIpv6Hextets(hextets)) return false;
  }
  return true;
}

export function normalizeCaptureUrl(rawUrl?: string): string {
  const input = String(rawUrl || "").trim();
  if (!httpUrlOnly(input)) return "";
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    return "";
  }
  parsed.hash = "";
  const kept: Array<[string, string]> = [];
  for (const [name, value] of parsed.searchParams.entries()) {
    if (!isTrackingParam(name)) kept.push([name, value]);
  }
  parsed.search = "";
  for (const [name, value] of kept) parsed.searchParams.append(name, value);
  if (parsed.pathname.length > 1) {
    const collapsed = parsed.pathname.replace(/\/+$/, "");
    parsed.pathname = collapsed || "/";
  }
  return parsed.href;
}

export function normalizeKind(value?: string): CaptureKind {
  const kind = String(value || "").trim().toLowerCase();
  return (CAPTURE_KINDS as readonly string[]).indexOf(kind) >= 0 ? (kind as CaptureKind) : "web";
}

export function supportsDownload(kind?: string): boolean {
  return (DOWNLOAD_KINDS as readonly string[]).indexOf(normalizeKind(kind)) >= 0;
}

export function isDownloadTarget(target?: { download?: boolean; kind?: string } | null): boolean {
  return Boolean(target) && target?.download === true && supportsDownload(target.kind);
}

export function normalizeTargetDir(value?: string | null): string {
  const raw = String(value === null || value === undefined ? "" : value)
    .trim()
    .replace(/\\/g, "/");
  if (!raw) return DEFAULT_TARGET_DIR;
  if (raw.startsWith("/") || raw.startsWith("~") || /^[A-Za-z]:/.test(raw)) return "";
  if (raw.length > MAX_TARGET_DIR_CHARS) return "";
  const segments = raw.split("/").map((segment) => segment.trim()).filter(Boolean);
  if (!segments.length) return DEFAULT_TARGET_DIR;
  if (segments.length > MAX_TARGET_DIR_DEPTH) return "";
  for (const segment of segments) {
    if (segment === "." || segment === ".." || segment.startsWith(".")) return "";
    if (segment.length > MAX_TARGET_DIR_SEGMENT_CHARS) return "";
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f<>:"|?*]/.test(segment)) return "";
    if (RESERVED_TARGET_DIR_SEGMENTS.has(segment.toLowerCase())) return "";
  }
  return `${segments.join("/")}/`;
}

export function targetDirIsValid(value?: string | null): boolean {
  const raw = String(value === null || value === undefined ? "" : value).trim();
  if (!raw) return true;
  return normalizeTargetDir(raw) !== "";
}

export function historySavedPath(entry?: { savedPath?: string } | null): string {
  return String((entry && entry.savedPath) || "").trim();
}

function buildDedupVariant(_kind: CaptureKind, target?: CaptureTarget | null): string {
  const parts: string[] = [];
  if (isDownloadTarget(target)) {
    parts.push("download");
    parts.push(normalizeTargetDir(target && target.targetDir).toLowerCase());
  }
  return parts.length ? parts.join("+") : "base";
}

export function buildDedupKey(target?: CaptureTarget | null): string {
  const normalized = normalizeCaptureUrl(target?.url);
  if (!normalized) return "";
  const kind = normalizeKind(target?.kind);
  const variant = buildDedupVariant(kind, target);
  let canonical = normalized;
  try {
    const parsed = new URL(normalized);
    const sorted = Array.from(parsed.searchParams.entries()).sort((first, second) => {
      if (first[0] !== second[0]) return first[0] < second[0] ? -1 : 1;
      return first[1] < second[1] ? -1 : first[1] > second[1] ? 1 : 0;
    });
    parsed.search = "";
    for (const [name, value] of sorted) parsed.searchParams.append(name, value);
    canonical = parsed.href;
  } catch {
    canonical = normalized;
  }
  const scope = [
    (target && target.workspaceId) || "",
    (target && target.captureMode) || "snapshot",
    (target && target.selection) || "",
  ];
  return `${kind}|${variant}|${canonical}|${JSON.stringify(scope)}`;
}

export function isPdfUrl(url?: string): boolean {
  try {
    const parsed = new URL(String(url || ""));
    return (
      /\.pdf$/i.test(parsed.pathname) ||
      (/^(?:(?:www|export)\.)?arxiv\.org$/i.test(parsed.hostname) &&
        /^\/pdf\/[^/]+(?:\/[^/]+)?\/?$/i.test(parsed.pathname))
    );
  } catch {
    return false;
  }
}

export function isRepoKind(kind?: string): boolean {
  const normalized = normalizeKind(kind);
  return normalized === "github_repo" || normalized === "gitee_repo" || normalized === "gitlab_repo";
}

export function githubRepoLabel(url?: string): string | null {
  const match = String(url || "").match(
    /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?(?:\/|$|[?#])/i,
  );
  if (!match) return null;
  if (GITHUB_RESERVED_OWNERS.has(match[1].toLowerCase())) return null;
  return `${match[1]}/${match[2]}`;
}

export function repoLabel(url?: string): string | null {
  const raw = String(url || "").trim();
  const github = githubRepoLabel(raw);
  if (github) return github;
  const giteeMatch = raw.match(
    /^https?:\/\/(?:www\.)?gitee\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?(?:\/|$|[?#])/i,
  );
  if (giteeMatch) {
    if (GITEE_RESERVED_OWNERS.has(giteeMatch[1].toLowerCase())) return null;
    return `${giteeMatch[1]}/${giteeMatch[2]}`;
  }
  if (!/\/-\//.test(raw) && !isPdfUrl(raw)) {
    const gitlabMatch = raw.match(
      /^https?:\/\/(?:www\.)?gitlab\.com\/([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+?)(?:\.git)?(?:\/?(?:[?#]|$))/i,
    );
    if (gitlabMatch) {
      const first = gitlabMatch[1].split("/")[0].toLowerCase();
      if (GITLAB_RESERVED_PREFIXES.has(first)) return null;
      return gitlabMatch[1];
    }
  }
  return null;
}

export function detectKind(url?: string): CaptureKind {
  const raw = String(url || "").trim();
  if (isPdfUrl(raw)) return "pdf";
  const host = String((raw.match(/^https?:\/\/([^/?#]+)/i) || [])[1] || "").toLowerCase();
  if (host === "github.com" || host === "www.github.com") {
    if (githubRepoLabel(url) && /^https?:\/\/(?:www\.)?github\.com\/[^/?#]+\/[^/?#]+\/?(?:[?#]|$)/i.test(raw)) {
      return "github_repo";
    }
    return "web";
  }
  if (host === "gitee.com" || host === "www.gitee.com") {
    if (repoLabel(url) && /^https?:\/\/(?:www\.)?gitee\.com\/[^/?#]+\/[^/?#]+\/?(?:[?#]|$)/i.test(raw)) {
      return "gitee_repo";
    }
    return "web";
  }
  if (host === "gitlab.com" || host === "www.gitlab.com") {
    if (
      repoLabel(url) &&
      /^https?:\/\/(?:www\.)?gitlab\.com\/[^/?#]+(?:\/[^/?#]+)+\/?(?:[?#]|$)/i.test(raw) &&
      !/\/-\//.test(raw)
    ) {
      return "gitlab_repo";
    }
    return "web";
  }
  return "web";
}

export function buildDeepLink(resourceId?: string): string {
  const id = String(resourceId || "").trim();
  return id ? `${DEEP_LINK_PREFIX}${encodeURIComponent(id)}` : "";
}
