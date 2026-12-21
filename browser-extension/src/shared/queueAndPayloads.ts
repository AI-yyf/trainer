import type {
  CaptureMode,
  CaptureTarget,
  CopyDictionary,
  DraftQueueItem,
  QueueItem,
  SidecarStatus,
} from "../types/capture";
import { DRAFT_SOURCE_KINDS, LIMITS } from "./constants";
import { COPY, formatCopy } from "./copy";
import {
  buildDeepLink,
  buildDedupKey,
  httpUrlOnly,
  isDownloadTarget,
  normalizeCaptureUrl,
  normalizeKind,
  normalizeTargetDir,
} from "./urlAndKind";
import { createClientCaptureId, createCoachDraftId, normalizeRuntimeMode } from "./versionAndDiscovery";

export function createQueueItem(input?: CaptureTarget): QueueItem {
  const source = input || {};
  const url = normalizeCaptureUrl(source.url);
  const kind = normalizeKind(source.kind);
  const download = isDownloadTarget({ download: source.download, kind });
  const captureMode: CaptureMode =
    source.captureMode === "link" || source.captureMode === "selection" ? source.captureMode : "snapshot";
  return {
    clientCaptureId: String(source.clientCaptureId || createClientCaptureId()),
    dedupKey: String(
      source.dedupKey ||
        buildDedupKey({
          ...source,
          url,
          kind,
          download,
          targetDir: source.targetDir,
        }),
    ),
    url,
    kind,
    workspaceId: String(source.workspaceId || "").trim(),
    workspaceName: String(source.workspaceName || "").trim(),
    captureMode,
    title: source.title ? String(source.title).trim() : "",
    selection: source.selection ? String(source.selection) : "",
    bindFocusId: String(source.bindFocusId || source.bind_focus_id || "").trim(),
    bindPlanId: String(source.bindPlanId || source.bind_plan_id || "").trim(),
    bindPlanRevision: typeof source.bindPlanRevision === "number" ? source.bindPlanRevision : undefined,
    download,
    targetDir: download ? normalizeTargetDir(source.targetDir) : "",
    createdAt: String(source.createdAt || new Date().toISOString()),
    attempts: Number.isFinite(source.attempts) ? Math.trunc(source.attempts as number) : 0,
    lastError: "",
    lastAttemptAt: "",
  };
}

export function enqueueCapture(
  queue: QueueItem[],
  item: QueueItem,
  limit?: number,
): { queue: QueueItem[]; added: boolean; dropped: QueueItem[]; rejectedFull: boolean } {
  const cap = Number.isFinite(limit) ? Math.max(1, Math.trunc(limit as number)) : LIMITS.queue;
  const list = Array.isArray(queue) ? queue.slice() : [];
  const next = Object.assign({}, item);
  if (!next.dedupKey) next.dedupKey = buildDedupKey(next);
  if (!next.clientCaptureId) next.clientCaptureId = createClientCaptureId();
  if (!next.createdAt) next.createdAt = new Date().toISOString();
  if (!Number.isFinite(next.attempts)) next.attempts = 0;
  if (next.workspaceId === undefined) next.workspaceId = "";
  const alreadyQueued = list.some(
    (entry) =>
      entry.clientCaptureId === next.clientCaptureId ||
      (entry.dedupKey && entry.dedupKey === next.dedupKey),
  );
  if (alreadyQueued) return { queue: list, added: false, dropped: [], rejectedFull: false };
  if (list.length >= cap) return { queue: list, added: false, dropped: [], rejectedFull: true };
  list.push(next);
  return { queue: list, added: true, dropped: [], rejectedFull: false };
}

function filterById<T extends Record<string, unknown>>(queue: T[], idKey: keyof T, id: string): T[] {
  return (Array.isArray(queue) ? queue : []).filter((entry) => entry[idKey] !== id);
}

function markAttemptById<T extends { attempts?: number; lastAttemptAt?: string; lastError?: string }>(
  queue: T[],
  idKey: keyof T,
  id: string,
  error?: string,
  at?: string,
): T[] {
  const stamp = String(at || new Date().toISOString());
  return (Array.isArray(queue) ? queue : []).map((entry) => {
    if (entry[idKey] !== id) return entry;
    return Object.assign({}, entry, {
      attempts: (Number.isFinite(entry.attempts) ? (entry.attempts as number) : 0) + 1,
      lastAttemptAt: stamp,
      lastError: error ? String(error) : "",
    });
  });
}

function takeNextItem<T>(queue: T[]): T | null {
  return Array.isArray(queue) && queue.length ? queue[0] : null;
}

function rotateById<T extends Record<string, unknown>>(queue: T[], idKey: keyof T, id: string): T[] {
  const list = Array.isArray(queue) ? queue.slice() : [];
  const index = list.findIndex((entry) => entry[idKey] === id);
  if (index < 0 || index === list.length - 1) return list;
  const [item] = list.splice(index, 1);
  list.push(item);
  return list;
}

export function dequeueCapture(queue: QueueItem[], clientCaptureId: string): QueueItem[] {
  return filterById(queue as unknown as Array<Record<string, unknown>>, "clientCaptureId", clientCaptureId) as unknown as QueueItem[];
}

export function removeQueueItem(queue: QueueItem[], clientCaptureId: string): QueueItem[] {
  return dequeueCapture(queue, clientCaptureId);
}

export function clearQueue(): QueueItem[] {
  return [];
}

export function markQueueAttempt(queue: QueueItem[], clientCaptureId: string, error?: string, at?: string): QueueItem[] {
  return markAttemptById(queue, "clientCaptureId", clientCaptureId, error, at);
}

export function takeNextQueueItem(queue: QueueItem[]): QueueItem | null {
  return takeNextItem(queue);
}

export function summarizeQueue(queue: QueueItem[]): { count: number; next: QueueItem | null } {
  const list = Array.isArray(queue) ? queue : [];
  return { count: list.length, next: list.length ? list[0] : null };
}

export function rotateQueueItem(queue: QueueItem[], clientCaptureId: string): QueueItem[] {
  return rotateById(queue as unknown as Array<Record<string, unknown>>, "clientCaptureId", clientCaptureId) as unknown as QueueItem[];
}

export function createDraftQueueItem(input?: Record<string, unknown>): DraftQueueItem | null {
  const source = input || {};
  const selection = String(source.selection || "").trim();
  const url = String(source.url || "").trim();
  if (!selection && !httpUrlOnly(url)) return null;
  const queuedKind = String(source.sourceKind || "").trim();
  return {
    clientDraftId: String(source.clientDraftId || createCoachDraftId()),
    selection,
    url,
    title: String(source.title || "").trim(),
    question: String(source.question || "").trim().slice(0, LIMITS.askQuestion),
    sourceKind: DRAFT_SOURCE_KINDS.has(queuedKind) ? queuedKind : "",
    workspaceId: String(source.workspaceId || "").trim(),
    createdAt: String(source.createdAt || new Date().toISOString()),
    attempts: Number.isFinite(source.attempts) ? Math.trunc(source.attempts as number) : 0,
    lastError: "",
    lastAttemptAt: "",
  };
}

export function enqueueDraft(
  queue: DraftQueueItem[],
  item: DraftQueueItem | null,
  limit?: number,
): { queue: DraftQueueItem[]; added: boolean; rejectedFull: boolean } {
  const cap = Number.isFinite(limit) ? Math.max(1, Math.trunc(limit as number)) : LIMITS.queue;
  const list = Array.isArray(queue) ? queue.slice() : [];
  if (!item) return { queue: list, added: false, rejectedFull: false };
  if (list.some((entry) => entry.clientDraftId === item.clientDraftId)) {
    return { queue: list, added: false, rejectedFull: false };
  }
  if (list.length >= cap) return { queue: list, added: false, rejectedFull: true };
  list.push(item);
  return { queue: list, added: true, rejectedFull: false };
}

export function dequeueDraft(queue: DraftQueueItem[], clientDraftId: string): DraftQueueItem[] {
  return filterById(queue as unknown as Array<Record<string, unknown>>, "clientDraftId", clientDraftId) as unknown as DraftQueueItem[];
}

export function markDraftAttempt(queue: DraftQueueItem[], clientDraftId: string, error?: string, at?: string): DraftQueueItem[] {
  return markAttemptById(queue, "clientDraftId", clientDraftId, error, at);
}

export function takeNextDraft(queue: DraftQueueItem[]): DraftQueueItem | null {
  return takeNextItem(queue);
}

export function rotateDraft(queue: DraftQueueItem[], clientDraftId: string): DraftQueueItem[] {
  return rotateById(queue as unknown as Array<Record<string, unknown>>, "clientDraftId", clientDraftId) as unknown as DraftQueueItem[];
}

export function findLocalDuplicate(
  sources: { queue?: Array<{ dedupKey?: string }>; history?: Array<{ dedupKey?: string; status?: string }> } | null,
  dedupKey?: string,
): { where: "queue" | "history"; entry: Record<string, unknown> } | null {
  const key = String(dedupKey || "");
  if (!key) return null;
  const queue = sources && Array.isArray(sources.queue) ? sources.queue : [];
  const queued = queue.find((entry) => entry && entry.dedupKey === key);
  if (queued) return { where: "queue", entry: queued as unknown as Record<string, unknown> };
  const history = sources && Array.isArray(sources.history) ? sources.history : [];
  const recorded = history.find(
    (entry) => entry && entry.dedupKey === key && (entry.status === "ok" || entry.status === "duplicated"),
  );
  if (recorded) return { where: "history", entry: recorded as unknown as Record<string, unknown> };
  return null;
}

export function buildCapturePayload(input?: CaptureTarget | QueueItem): Record<string, unknown> {
  const source = (input || {}) as CaptureTarget;
  const url = normalizeCaptureUrl(source.url);
  const kind = normalizeKind(source.kind);
  const payload: Record<string, unknown> = {
    url,
    kind,
    client_capture_id: String(source.clientCaptureId || ""),
  };
  const workspaceId = String(source.workspaceId || "").trim();
  if (workspaceId) payload.workspace_id = workspaceId;
  if (source.captureMode === "link" || source.captureMode === "selection") {
    payload.capture_mode = source.captureMode;
  }
  const title = String(source.title || "").trim();
  if (title) payload.title = title;
  const selection = String(source.selection || "");
  if (selection) payload.selection = selection;
  const focusId = String(source.bindFocusId || source.bind_focus_id || "").trim();
  if (focusId) payload.bind_focus_id = focusId;
  const planId = String(source.bindPlanId || source.bind_plan_id || "").trim();
  if (planId) payload.bind_plan_id = planId;
  if (typeof source.bindPlanRevision === "number" && Number.isInteger(source.bindPlanRevision)) {
    payload.bind_plan_revision = source.bindPlanRevision;
  }
  if (isDownloadTarget({ download: source.download, kind })) {
    payload.download = true;
    payload.target_dir = normalizeTargetDir(source.targetDir);
  }
  return payload;
}

export function buildCoachDraftPayload(input?: Record<string, unknown>): Record<string, unknown> | null {
  const source = input || {};
  const selection = String(source.selection || "").trim();
  const url = String(source.url || "").trim();
  if (!selection && !httpUrlOnly(url)) return null;
  const question = String(source.question || "").trim().slice(0, LIMITS.askQuestion);
  const kind = String(source.sourceKind || "").trim();
  return {
    selection,
    url,
    title: String(source.title || "").trim(),
    client_id: String(source.clientId || createCoachDraftId()),
    ...(question ? { question } : {}),
    ...(DRAFT_SOURCE_KINDS.has(kind) ? { source_kind: kind } : {}),
  };
}

export function normalizeCaptureResponse(body: unknown) {
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const resourceId = record.resource_id ? String(record.resource_id) : "";
  const deepLink = String(record.deep_link || "").trim() || buildDeepLink(resourceId);
  const savedPath = String(record.saved_path || record.savedPath || "").trim();
  return { resourceId, deduped: record.deduped === true, deepLink, savedPath };
}

export function normalizeStatusPayload(body: unknown): SidecarStatus {
  const source = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const rawCount = source.library_count !== undefined ? source.library_count : source.libraryCount;
  const count = Number(rawCount);
  const workspaceId = String(source.workspace_id || source.workspaceId || "").trim();
  const sidecarVersion = String(source.sidecar_version || source.sidecarVersion || "").trim();
  const stagedExtensionVersion = String(
    source.staged_extension_version || source.stagedExtensionVersion || "",
  ).trim();
  const stagedExtensionHash = String(
    source.staged_extension_hash || source.stagedExtensionHash || "",
  ).trim();
  const runtimeMode = normalizeRuntimeMode(String(source.runtime_mode || source.runtimeMode || ""), {
    workspaceId,
  });
  return {
    workspaceId,
    workspaceName: String(source.workspace_name || source.workspaceName || "").trim(),
    downloadTarget: String(source.download_target || source.downloadTarget || "").trim(),
    libraryCount: Number.isFinite(count) ? count : 0,
    ...(sidecarVersion ? { sidecarVersion } : {}),
    ...(stagedExtensionVersion ? { stagedExtensionVersion } : {}),
    ...(stagedExtensionHash ? { stagedExtensionHash } : {}),
    ...(runtimeMode ? { runtimeMode } : {}),
  };
}

export function captureLabel(target?: { title?: string | null; url?: string } | null): string {
  const source = target || {};
  const title = String(source.title || "").trim();
  return title || String(source.url || "").trim();
}

export function kindCopyKey(kind?: string): string {
  if (kind === "pdf") return "kindPdf";
  if (kind === "github_repo") return "kindGithub";
  if (kind === "gitee_repo") return "kindGitee";
  if (kind === "gitlab_repo") return "kindGitlab";
  if (kind === "web") return "kindWeb";
  return "kindUnknown";
}

export function statusCopyKey(status?: string): string {
  if (status === "ok") return "statusOk";
  if (status === "duplicated") return "statusDuplicated";
  if (status === "queued") return "statusQueued";
  return "statusFailed";
}

export function describeHttpError(status: number, body: unknown, copy?: CopyDictionary): string {
  const dict = copy || COPY.en;
  const detail =
    body && typeof body === "object" ? (body as Record<string, unknown>).detail : null;
  const detailObj = detail && typeof detail === "object" ? (detail as Record<string, unknown>) : null;
  const code = detailObj ? String(detailObj.code || "") : "";
  const message = detailObj ? String(detailObj.message || "") : typeof detail === "string" ? detail : "";
  if (status === 401 || status === 403) return dict.errUnauthorized;
  if (status === 409 && code === "network_disabled") return dict.errNetworkDisabled;
  if (status === 409 && code === "browse_only_persistence_blocked") return dict.errBrowseOnly;
  if (status === 404 && code === "readme_not_found") return message || dict.errReadmeNotFound;
  if (message) return formatCopy(dict.errServerMessage, { status, message });
  return formatCopy(dict.errServerStatus, { status });
}

export function describeTransportError(error: unknown, copy?: CopyDictionary): string {
  const dict = copy || COPY.en;
  const name = error && typeof error === "object" && "name" in error ? String(error.name) : "";
  return name === "AbortError" ? dict.errTimeout : dict.errUnreachable;
}

export function formatTimestamp(value: string | number | Date): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function isRetryableStatus(status: number, transportError?: string): boolean {
  if (transportError) return true;
  return status === 408 || status === 429 || status >= 500;
}
