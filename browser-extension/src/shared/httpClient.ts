import type { PairResult, SidecarStatus } from "../types/capture";
import { API, PAIR_TIMEOUT_MS, REQUEST_TIMEOUT_MS, SIDECAR, STATUS_TIMEOUT_MS } from "./constants";
import { activeCopy } from "./copy";
import {
  describeHttpError,
  describeTransportError,
  isRetryableStatus,
  normalizeCaptureResponse,
  normalizeStatusPayload,
} from "./queueAndPayloads";
import {
  buildProbeCandidates,
  normalizeBaseUrl,
  normalizePairSecret,
  normalizeRuntimeMode,
} from "./versionAndDiscovery";

export {
  autoPairSidecar,
  fetchAutoPairCandidate,
  rankAutoPairCandidates,
  readBrowserHome,
} from "./autoPairClient";

export async function requestJson(options: {
  baseUrl: string;
  path: string;
  method?: string;
  credential?: string;
  bindingSecret?: string;
  body?: unknown;
  timeoutMs?: number;
}) {
  const controller = new AbortController();
  const timeoutMs = Number.isFinite(options.timeoutMs) ? (options.timeoutMs as number) : REQUEST_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (options.credential) headers.Authorization = `Bearer ${options.credential}`;
    if (options.bindingSecret) headers["X-Trainer-Binding-Secret"] = options.bindingSecret;
    const response = await fetch(`${options.baseUrl}${options.path}`, {
      method: options.method || "GET",
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      cache: "no-store",
      signal: controller.signal,
    });
    let text = "";
    try {
      text = await response.text();
    } catch {
      text = "";
    }
    let body: Record<string, unknown> | null = null;
    try {
      body = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      body = null;
    }
    return { ok: response.ok, status: response.status, body, transportError: "" };
  } catch (error) {
    const aborted = error && typeof error === "object" && "name" in error && error.name === "AbortError";
    return { ok: false, status: 0, body: null, transportError: aborted ? "timeout" : "network" };
  } finally {
    clearTimeout(timer);
  }
}

async function probeBaseUrl(baseUrl: string, timeoutMs?: number) {
  const result = await requestJson({
    baseUrl,
    path: API.health,
    method: "GET",
    timeoutMs: Number.isFinite(timeoutMs) ? timeoutMs : SIDECAR.probeTimeoutMs,
  });
  if (result.status === 0) return { baseUrl, reachable: false, needsAuth: false };
  return {
    baseUrl,
    reachable: true,
    needsAuth: result.status === 401 || result.status === 403,
    status: result.status,
  };
}

export async function discoverSidecar(options?: Record<string, unknown>) {
  const candidates = buildProbeCandidates(options || {});
  if (!candidates.length) {
    return { found: false, baseUrl: "", baseUrls: [] as string[], needsAuth: false, candidates };
  }
  const fast = candidates.slice(0, 2);
  const slow = candidates.slice(2);
  const hits: Array<{ baseUrl: string; reachable: boolean; needsAuth: boolean }> = [];
  const settle = async (list: string[]) => {
    const results = await Promise.all(list.map((candidate) => probeBaseUrl(candidate)));
    for (const entry of results) {
      if (entry.reachable) hits.push(entry);
    }
    return hits[0] || null;
  };
  await settle(fast);
  if (slow.length) await settle(slow);
  return {
    found: hits.length > 0,
    baseUrl: hits[0] ? hits[0].baseUrl : "",
    baseUrls: hits.map((entry) => entry.baseUrl),
    needsAuth: hits[0] ? hits[0].needsAuth : false,
    candidates,
  };
}

export function buildPairSuccess(base: string, body: Record<string, unknown> | null): PairResult {
  const dict = activeCopy();
  const credential = String((body && body.credential) || "").trim();
  if (!credential) return { ok: false, reason: "empty_credential", message: dict.pairCodeRejected };
  const workspaceId = String((body && body.workspace_id) || "").trim();
  const sidecarVersion = String((body && (body.sidecar_version || body.sidecarVersion)) || "").trim();
  const stagedExtensionVersion = String(
    (body && (body.staged_extension_version || body.stagedExtensionVersion)) || "",
  ).trim();
  const stagedExtensionHash = String(
    (body && (body.staged_extension_hash || body.stagedExtensionHash)) || "",
  ).trim();
  const runtimeMode = normalizeRuntimeMode(String((body && (body.runtime_mode || body.runtimeMode)) || ""), {
    baseUrl: base,
    workspaceId,
  });
  const bindingSecret = String((body && body.binding_secret) || "").trim();
  return {
    ok: true,
    credential,
    baseUrl: base,
    workspaceId,
    workspaceName: String((body && body.workspace_name) || "").trim(),
    ...(bindingSecret ? { bindingSecret } : {}),
    ...(sidecarVersion ? { sidecarVersion } : {}),
    ...(stagedExtensionVersion ? { stagedExtensionVersion } : {}),
    ...(stagedExtensionHash ? { stagedExtensionHash } : {}),
    ...(runtimeMode ? { runtimeMode } : {}),
  };
}

export async function pairSidecar(baseUrl: string, code: string): Promise<PairResult> {
  const dict = activeCopy();
  const normalized = normalizePairSecret(code);
  if (!normalized) return { ok: false, reason: "invalid_code", message: dict.pairInvalidCode };
  const base = normalizeBaseUrl(baseUrl);
  if (!base) return { ok: false, reason: "invalid_base_url", message: dict.pairTransport };
  const result = await requestJson({
    baseUrl: base,
    path: API.pair,
    method: "POST",
    body: { op: "pair", code: normalized },
    timeoutMs: PAIR_TIMEOUT_MS,
  });
  if (!result.ok) {
    if (result.status === 401 || result.status === 403 || result.status === 404 || result.status === 422) {
      return { ok: false, reason: "rejected", status: result.status, message: dict.pairCodeRejected };
    }
    const message = result.transportError
      ? dict.pairTransport
      : describeHttpError(result.status, result.body, dict);
    return { ok: false, reason: result.transportError ? "transport" : "http", status: result.status, message };
  }
  return buildPairSuccess(base, result.body);
}

export async function revokePairing(baseUrl: string, credential: string) {
  const dict = activeCopy();
  const base = normalizeBaseUrl(baseUrl);
  if (!base || !credential) return { ok: false, message: dict.pairRevokeLocalOnly };
  const result = await requestJson({
    baseUrl: base,
    path: API.pair,
    method: "DELETE",
    credential,
    timeoutMs: STATUS_TIMEOUT_MS,
  });
  if (result.ok || result.status === 401 || result.status === 403 || result.status === 404) {
    return { ok: result.ok, message: dict.pairRevokeDone };
  }
  return { ok: false, message: dict.pairRevokeLocalOnly };
}

export async function fetchStatus(baseUrl: string, credential: string) {
  const dict = activeCopy();
  const result = await requestJson({
    baseUrl,
    path: API.status,
    method: "GET",
    credential,
    timeoutMs: STATUS_TIMEOUT_MS,
  });
  if (!result.ok) {
    return {
      ok: false,
      status: result.status,
      unauthorized: result.status === 401 || result.status === 403,
      retryable: isRetryableStatus(result.status, result.transportError),
      transportError: result.transportError,
      message: result.transportError
        ? describeTransportError({ name: result.transportError === "timeout" ? "AbortError" : "" }, dict)
        : describeHttpError(result.status, result.body, dict),
    };
  }
  return { ok: true, status: normalizeStatusPayload(result.body) as SidecarStatus };
}

export async function sendCapture(
  baseUrl: string,
  credential: string,
  payload: Record<string, unknown>,
) {
  const dict = activeCopy();
  const result = await requestJson({
    baseUrl,
    path: API.capture,
    method: "POST",
    credential,
    body: { op: "capture", ...payload },
    timeoutMs: REQUEST_TIMEOUT_MS,
  });
  if (!result.ok) {
    return {
      ok: false,
      status: result.status,
      unauthorized: result.status === 401 || result.status === 403,
      retryable: isRetryableStatus(result.status, result.transportError),
      transportError: result.transportError,
      message: result.transportError
        ? describeTransportError({ name: result.transportError === "timeout" ? "AbortError" : "" }, dict)
        : describeHttpError(result.status, result.body, dict),
    };
  }
  const normalized = normalizeCaptureResponse(result.body);
  return {
    ok: true,
    status: result.status,
    resourceId: normalized.resourceId,
    deduped: normalized.deduped,
    deepLink: normalized.deepLink,
    savedPath: normalized.savedPath,
  };
}

export async function sendCoachDraft(
  baseUrl: string,
  credential: string,
  payload: Record<string, unknown>,
) {
  const dict = activeCopy();
  const result = await requestJson({
    baseUrl,
    path: API.coachDraft,
    method: "POST",
    credential,
    body: { op: "coach_draft", ...payload },
    timeoutMs: STATUS_TIMEOUT_MS,
  });
  if (!result.ok) {
    return {
      ok: false,
      status: result.status,
      unauthorized: result.status === 401 || result.status === 403,
      message: result.transportError
        ? describeTransportError({ name: result.transportError === "timeout" ? "AbortError" : "" }, dict)
        : describeHttpError(result.status, result.body, dict),
    };
  }
  return { ok: true, status: result.status, accepted: !(result.body && result.body.ok === false) };
}
