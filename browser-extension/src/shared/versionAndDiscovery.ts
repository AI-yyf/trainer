import type {
  AutoPairCandidate,
  AutoReloadDecision,
  BootstrapPairSeed,
  CopyDictionary,
  VersionComparison,
} from "../types/capture";
import { SIDECAR } from "./constants";
import { COPY, formatCopy } from "./copy";

export function normalizeBaseUrl(value?: string): string {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return "";
  }
  if (!parsed.hostname || !parsed.host) return "";
  const path = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.protocol}//${parsed.host}${path}`;
}

export function isVsCodeManagedBaseUrl(baseUrl?: string): boolean {
  const normalized = normalizeBaseUrl(baseUrl);
  if (!normalized) return false;
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:") return false;
  const host = String(parsed.hostname || "").replace(/^\[|\]$/g, "").toLowerCase();
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") return false;
  const port = Number(parsed.port || 80);
  if (!Number.isInteger(port)) return false;
  let defaultPort = 8765;
  try {
    const parsedDefault = new URL(SIDECAR.defaultBaseUrl);
    const num = Number(parsedDefault.port || 80);
    if (Number.isInteger(num)) defaultPort = num;
  } catch {
    /* keep 8765 */
  }
  return port === defaultPort || (port >= SIDECAR.managedPortStart && port <= SIDECAR.managedPortEnd);
}

export function normalizeRuntimeMode(
  value?: string,
  options?: { baseUrl?: string; workspaceId?: string; standaloneBaseUrl?: string },
): string {
  const raw = String(value || "").trim().toLowerCase();
  if (raw === "vscode" || raw === "standalone") return raw;
  const opts = options || {};
  if (String(opts.workspaceId || "").trim() === "trainer-browser-personal") return "standalone";
  const base = normalizeBaseUrl(opts.baseUrl);
  if (base) {
    const standaloneBase = normalizeBaseUrl(opts.standaloneBaseUrl);
    if (standaloneBase && base === standaloneBase) return "standalone";
    try {
      const port = Number(new URL(base).port || 80);
      if (port === SIDECAR.standalonePersonalPort) return "standalone";
    } catch {
      /* ignore */
    }
  }
  return "";
}

export function isStandaloneCandidate(candidate?: Record<string, unknown> | AutoPairCandidate | null): boolean {
  if (!candidate || typeof candidate !== "object") return false;
  const record = candidate as Record<string, unknown>;
  const baseUrl = String(record.baseUrl || "");
  const workspaceId = String(record.workspaceId || "");
  const mode = normalizeRuntimeMode(String(record.runtimeMode || record.runtime_mode || ""), {
    baseUrl,
    workspaceId,
  });
  if (mode === "standalone") return true;
  if (mode === "vscode") return false;
  return Boolean(baseUrl && !isVsCodeManagedBaseUrl(baseUrl));
}

function parseSemverParts(version: string) {
  const match = String(version || "").trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] || "",
  };
}

export function compareSidecarVersion(
  sidecarVersion?: string,
  expectedVersion?: string,
): VersionComparison {
  const sidecar = String(sidecarVersion || "").trim();
  const expected = String(expectedVersion || "").trim();
  if (!expected) return { compatible: true, state: "unknown", sidecarVersion: sidecar, expectedVersion: "" };
  if (!sidecar) return { compatible: false, state: "unversioned", sidecarVersion: "", expectedVersion: expected };
  if (sidecar === expected) return { compatible: true, state: "match", sidecarVersion: sidecar, expectedVersion: expected };
  const left = parseSemverParts(sidecar);
  const right = parseSemverParts(expected);
  if (left && right) {
    for (const part of ["major", "minor", "patch"] as const) {
      if (left[part] !== right[part]) {
        return {
          compatible: false,
          state: left[part] < right[part] ? "outdated" : "newer",
          sidecarVersion: sidecar,
          expectedVersion: expected,
        };
      }
    }
  }
  return { compatible: false, state: "mismatch", sidecarVersion: sidecar, expectedVersion: expected };
}

export function formatVersionMismatchNotice(
  comparison?: VersionComparison | null,
  copy?: CopyDictionary,
): string {
  if (!comparison || comparison.compatible) return "";
  const dict = copy || COPY.en;
  if (comparison.state === "unversioned" || !comparison.sidecarVersion) {
    return formatCopy(dict.sidecarVersionUnknown, { extension: comparison.expectedVersion });
  }
  return formatCopy(dict.sidecarVersionMismatch, {
    sidecar: comparison.sidecarVersion,
    extension: comparison.expectedVersion,
  });
}

export function evaluateUnpackedAutoReload(input?: Record<string, unknown>): AutoReloadDecision {
  const source = input && typeof input === "object" ? input : {};
  const installType = String(source.installType || "").trim();
  const currentVersion = String(source.currentVersion || "").trim();
  const currentHash = String(source.currentHash || "").trim();
  const stagedVersion = String(source.stagedVersion || "").trim();
  const stagedHash = String(source.stagedHash || "").trim();
  const lastAttempt =
    source.lastAttempt && typeof source.lastAttempt === "object"
      ? (source.lastAttempt as Record<string, unknown>)
      : null;
  const nowMs = Number.isFinite(source.nowMs) ? Number(source.nowMs) : Date.now();
  const decide = (shouldReload: boolean, reason: string): AutoReloadDecision => ({
    shouldReload,
    reason,
    targetVersion: stagedVersion,
    targetHash: stagedHash,
  });
  if (installType !== "development") return decide(false, "not_unpacked");
  if (!currentVersion || !stagedVersion) return decide(false, "missing_version");
  const comparison = compareSidecarVersion(stagedVersion, currentVersion);
  const versionNewer = comparison.state === "newer";
  const hashUpdated =
    comparison.state === "match" && Boolean(currentHash && stagedHash && currentHash !== stagedHash);
  if (!versionNewer && !hashUpdated) return decide(false, "up_to_date");
  if (
    lastAttempt &&
    String(lastAttempt.fromVersion || "").trim() === currentVersion &&
    String(lastAttempt.targetVersion || "").trim() === stagedVersion &&
    String(lastAttempt.fromHash || "").trim() === currentHash &&
    String(lastAttempt.targetHash || "").trim() === stagedHash
  ) {
    return decide(false, "already_attempted");
  }
  if (lastAttempt) {
    const attemptCount = Number(lastAttempt.attemptCount || 1);
    const attemptedAt = Number(lastAttempt.attemptedAt || 0);
    if (attemptCount >= 3 && attemptedAt > 0 && nowMs - attemptedAt < 60000) {
      return decide(false, "cooldown");
    }
  }
  return decide(true, versionNewer ? "newer_version" : "updated_bundle_hash");
}

export function buildProbeCandidates(options?: Record<string, unknown>): string[] {
  const opts = options || {};
  const host = String(opts.host || SIDECAR.host).trim() || SIDECAR.host;
  const defaultBaseUrl = normalizeBaseUrl(String(opts.defaultBaseUrl || SIDECAR.defaultBaseUrl));
  const rawStart = Number(opts.portStart);
  const rawEnd = Number(opts.portEnd);
  const start = Number.isFinite(rawStart) ? Math.trunc(rawStart) : SIDECAR.managedPortStart;
  const end = Number.isFinite(rawEnd) ? Math.trunc(rawEnd) : SIDECAR.managedPortEnd;
  const candidates: string[] = [];
  const push = (value: unknown) => {
    const normalized = normalizeBaseUrl(typeof value === "string" ? value : "");
    if (normalized && candidates.indexOf(normalized) < 0) candidates.push(normalized);
  };
  const stored = normalizeBaseUrl(typeof opts.storedBaseUrl === "string" ? opts.storedBaseUrl : "");
  const storedIsManaged = Boolean(stored && isVsCodeManagedBaseUrl(stored));
  if (storedIsManaged) push(stored);
  push(defaultBaseUrl);
  const low = Math.min(start, end);
  const high = Math.max(start, end);
  for (let port = low; port <= high; port += 1) push(`http://${host}:${port}`);
  if (stored && !storedIsManaged) push(stored);
  push(opts.fallbackBaseUrl);
  return candidates;
}

let clientIdCounter = 0;

function createClientId(prefix: string, now?: number, random?: () => number): string {
  clientIdCounter = (clientIdCounter + 1) % 46656;
  const time = Number.isFinite(now) ? (now as number) : Date.now();
  const sample = typeof random === "function" ? random() : Math.random();
  const bounded = Math.max(0, Math.min(0.999999, Number(sample) || 0));
  const entropy = Math.floor(bounded * 36 ** 4).toString(36).padStart(4, "0");
  return `${prefix}-${time.toString(36)}-${clientIdCounter.toString(36).padStart(3, "0")}-${entropy}`;
}

export function createClientCaptureId(now?: number, random?: () => number): string {
  return createClientId("bc", now, random);
}

export function createCoachDraftId(now?: number, random?: () => number): string {
  return createClientId("bd", now, random);
}

export function normalizePairCode(value?: string): string {
  const digits = String(value || "").replace(/[^0-9]/g, "");
  return digits.length === 6 ? digits : "";
}

export function isValidPairCode(value?: string): boolean {
  return normalizePairCode(value).length === 6;
}

export function isValidBootstrapToken(value?: string): boolean {
  return /^trbp-[0-9a-f]{24,64}$/.test(String(value || "").trim());
}

export function normalizePairSecret(value?: string): string {
  const trimmed = String(value || "").trim();
  const lowered = trimmed.toLowerCase();
  if (isValidBootstrapToken(lowered)) return lowered;
  return normalizePairCode(trimmed);
}

export function parseBootstrapPairSeed(raw: unknown, nowMs?: number): BootstrapPairSeed | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const code = normalizePairSecret(String(record.code || ""));
  if (!code) return null;
  const baseUrl = normalizeBaseUrl(String(record.baseUrl || record.base_url || ""));
  const expiresAt = Number(record.expiresAt !== undefined ? record.expiresAt : record.expires_at);
  const now = Number.isFinite(nowMs) ? (nowMs as number) : Date.now();
  if (Number.isFinite(expiresAt) && expiresAt > 0 && expiresAt <= now) return null;
  return {
    code,
    baseUrl,
    workspaceId: String(record.workspaceId || record.workspace_id || "").trim(),
    workspaceName: String(record.workspaceName || record.workspace_name || "").trim(),
    expiresAt: Number.isFinite(expiresAt) && expiresAt > 0 ? expiresAt : 0,
  };
}
