import type { AutoPairCandidate, BrowserHomeDescriptor, PairResult } from "../types/capture";
import { API, PAIR_TIMEOUT_MS, SIDECAR } from "./constants";
import { activeCopy, extensionVersion } from "./copy";
import { buildPairSuccess, requestJson } from "./httpClient";
import { describeHttpError } from "./queueAndPayloads";
import { loadAuth } from "./storage";
import {
  compareSidecarVersion,
  isStandaloneCandidate,
  normalizeBaseUrl,
  normalizeRuntimeMode,
  parseBootstrapPairSeed,
} from "./versionAndDiscovery";

export async function fetchAutoPairCandidate(
  baseUrl: string,
  options?: Record<string, unknown>,
): Promise<AutoPairCandidate | null> {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) return null;
  const existingAuth =
    options && options.credential && options.bindingSecret
      ? null
      : await loadAuth().catch(() => null);
  const credential = String((options && options.credential) || (existingAuth && existingAuth.credential) || "").trim();
  const bindingSecret = String(
    (options && options.bindingSecret) ||
      (existingAuth && existingAuth.bindingSecrets && existingAuth.bindingSecrets[base]) ||
      (existingAuth && existingAuth.bindingSecret) ||
      "",
  ).trim();
  const result = await requestJson({
    baseUrl: base,
    path: API.autoPairCandidates,
    method: "POST",
    credential,
    bindingSecret,
    body: { op: "auto_pair_candidates" },
    timeoutMs: SIDECAR.probeTimeoutMs,
  });
  if (!result.ok || !result.body || typeof result.body !== "object") return null;
  const body = result.body;
  const workspaceId = String(body.workspace_id || "").trim();
  if (!workspaceId) return null;
  const focusAt = Date.parse(String(body.last_host_focus_at || ""));
  const sidecarVersion = String(body.sidecar_version || body.sidecarVersion || "").trim();
  const runtimeMode = normalizeRuntimeMode(String(body.runtime_mode || body.runtimeMode || ""), {
    baseUrl: base,
    workspaceId,
  });
  return {
    baseUrl: base,
    workspaceId,
    workspaceName: String(body.workspace_name || "").trim(),
    hasSession: body.has_session === true,
    lastHostFocusAt: String(body.last_host_focus_at || ""),
    focusAt: Number.isFinite(focusAt) ? focusAt : 0,
    ...(sidecarVersion ? { sidecarVersion } : {}),
    ...(runtimeMode ? { runtimeMode } : {}),
  };
}

export function rankAutoPairCandidates(
  candidates: AutoPairCandidate[],
  options?: { expectedVersion?: string },
): AutoPairCandidate[] {
  const opts = options || {};
  const expected = String(opts.expectedVersion !== undefined ? opts.expectedVersion : extensionVersion()).trim();
  return (Array.isArray(candidates) ? candidates : [])
    .map((candidate, index) => ({ candidate, index }))
    .sort((left, right) => {
      const runtimeDelta =
        Number(!isStandaloneCandidate(right.candidate)) - Number(!isStandaloneCandidate(left.candidate));
      if (runtimeDelta !== 0) return runtimeDelta;
      if (expected) {
        const versionDelta =
          Number(compareSidecarVersion(right.candidate.sidecarVersion, expected).compatible) -
          Number(compareSidecarVersion(left.candidate.sidecarVersion, expected).compatible);
        if (versionDelta !== 0) return versionDelta;
      }
      const sessionDelta =
        Number(right.candidate.hasSession === true) - Number(left.candidate.hasSession === true);
      if (sessionDelta !== 0) return sessionDelta;
      const focusDelta = (right.candidate.focusAt || 0) - (left.candidate.focusAt || 0);
      if (focusDelta !== 0) return focusDelta;
      return left.index - right.index;
    })
    .map((entry) => entry.candidate);
}

export async function autoPairSidecar(
  baseUrl: string,
  options?: Record<string, unknown>,
): Promise<PairResult> {
  const dict = activeCopy();
  const base = normalizeBaseUrl(baseUrl);
  if (!base) return { ok: false, reason: "invalid_base_url", message: dict.pairTransport };
  const existingAuth =
    options && options.credential && options.bindingSecret
      ? null
      : await loadAuth().catch(() => null);
  const existingCredential = String(
    (options && options.credential) || (existingAuth && existingAuth.credential) || "",
  ).trim();
  const bindingSecret = String(
    (options && options.bindingSecret) ||
      (existingAuth && existingAuth.bindingSecrets && existingAuth.bindingSecrets[base]) ||
      (existingAuth && existingAuth.bindingSecret) ||
      "",
  ).trim();
  const result = await requestJson({
    baseUrl: base,
    path: API.autoPair,
    method: "POST",
    credential: existingCredential,
    bindingSecret,
    body: { op: "auto_pair" },
    timeoutMs: PAIR_TIMEOUT_MS,
  });
  if (!result.ok) {
    const detail = result.body && typeof result.body === "object" ? result.body.detail : null;
    const code = detail && typeof detail === "object" ? String((detail as Record<string, unknown>).code || "") : "";
    const message = result.transportError
      ? dict.pairTransport
      : describeHttpError(result.status, result.body, dict);
    return {
      ok: false,
      reason: result.transportError ? "transport" : "http",
      status: result.status,
      code,
      needsPairing:
        result.status === 403 &&
        (code === "extension_not_paired" || code === "extension_credential_required"),
      message,
    };
  }
  return buildPairSuccess(base, result.body);
}

let homeLookup: Promise<BrowserHomeDescriptor | null> | undefined;
let homeLookupAt = 0;

export function readBrowserHome(): Promise<BrowserHomeDescriptor | null> {
  if (homeLookup && Date.now() - homeLookupAt < 3000) return homeLookup;
  homeLookupAt = Date.now();
  homeLookup = (async () => {
    try {
      if (typeof chrome === "undefined" || !chrome.runtime?.getURL) return null;
      const response = await fetch(chrome.runtime.getURL("browser-home.json"), { cache: "no-store" });
      if (!response.ok) return null;
      const raw = (await response.json()) as Record<string, unknown>;
      const url = new URL(String(raw.baseUrl || ""));
      if (
        !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname) ||
        url.protocol !== "http:" ||
        raw.workspaceId !== "trainer-browser-personal" ||
        url.origin !== raw.baseUrl
      ) {
        return null;
      }
      return {
        baseUrl: url.origin,
        workspaceId: String(raw.workspaceId),
        workspaceName: String(raw.workspaceName || "Trainer"),
        seed: parseBootstrapPairSeed(raw, Date.now()),
      };
    } catch {
      return null;
    }
  })();
  return homeLookup;
}
