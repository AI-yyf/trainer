import type { ResourceOrganizeInput } from "../../components/resources/ResourcesWorkbenchView";
import { postMessage } from "../../lib/vscode";
import { useLibraryStore } from "../../stores";
import type { WorkbenchDataSnapshot } from "./typesAndConstants";

/** Which capture kind the URL implies; the sidecar still validates for real. */
export function captureTargetKind(
  url: string,
): "pdf" | "github_repo" | "gitee_repo" | "gitlab_repo" | "web" {
  try {
    const parsed = new URL(url.trim());
    // GitHub, Gitee and GitLab share the owner/repo shape, so one lane covers
    // every forge the learner adds from a URL.
    const repoHost = /^(?:www\.)?(github|gitee|gitlab)\.com$/i.exec(parsed.hostname);
    if (repoHost && /^\/[^/]+\/[^/]+\/?$/.test(parsed.pathname)) {
      if (repoHost[1].toLowerCase() === "gitee") return "gitee_repo";
      if (repoHost[1].toLowerCase() === "gitlab") return "gitlab_repo";
      return "github_repo";
    }
    if (/\.pdf$/i.test(parsed.pathname) ||
        (/^(?:(?:www|export)\.)?arxiv\.org$/i.test(parsed.hostname) &&
          /^\/pdf\/[^/]+(?:\/[^/]+)?\/?$/i.test(parsed.pathname))) {
      return "pdf";
    }
  } catch {
    // Invalid URLs fall through to `web`; the sidecar performs the real check.
  }
  return "web";
}

/** Pull the display-safe message out of a sidecar error payload. */
export function describeSidecarFailure(body: unknown): string {
  if (!body || typeof body !== "object") {
    return "";
  }
  const detail = (body as { detail?: unknown }).detail;
  if (typeof detail === "string") {
    return detail.trim();
  }
  if (detail && typeof detail === "object") {
    const message = (detail as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) {
      return message.trim();
    }
  }
  const message = (body as { message?: unknown }).message;
  return typeof message === "string" ? message.trim() : "";
}

/** Read the attachment filename a sidecar export response chose. */
export function exportDownloadName(headers: Headers): string | undefined {
  const disposition = headers.get("content-disposition") ?? "";
  const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim());
    } catch {
      return utf8Match[1].trim();
    }
  }
  const plainMatch = /filename="?([^";]+)"?/i.exec(disposition);
  return plainMatch?.[1]?.trim() || undefined;
}

/** Save an exported blob through the browser's own download path. */
export function triggerLocalDownload(blob: Blob, filename: string): void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return;
  }
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename || "resource";
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

/** Poll cadence while waiting for a host-side library write to land. */
const HOST_WRITE_POLL_MS = 500;
/** A deep link can land before the capture reaches this webview's snapshot. */
export const OPEN_RESOURCE_SYNC_TIMEOUT_MS = 4_000;
/** A capture fetches, cleans and indexes: keep its bounded window generous. */
export const CAPTURE_CONFIRMATION_TIMEOUT_MS = 30_000;
/** Rename/tag/group writes are a single sidecar call. */
export const ORGANIZE_CONFIRMATION_TIMEOUT_MS = 15_000;
/** Folder list/create/rename/delete answers ride one host round-trip. */
export const LIBRARY_FOLDER_OPERATION_TIMEOUT_MS = 8_000;

/**
 * The Markdown-only migration talks to the sidecar and may convert a whole
 * library, so it gets a wider window than a folder write.
 */
export const LIBRARY_MIGRATION_TIMEOUT_MS = 120_000;

function delayHostWritePoll(): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, HOST_WRITE_POLL_MS);
  });
}

/**
 * Bounded wait for a resource to appear in the synced workbench snapshot.
 * A `vscode://.../library/<id>` deep link can reach the webview before the
 * capture that minted the id has been synced; the landing point opens the
 * reader once it arrives, and reports honestly only after the wait expires.
 */
export async function waitForResourceInSnapshot(
  resourceId: string,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (useLibraryStore.getState().resources.some((resource) => resource.id === resourceId)) {
      return true;
    }
    if (Date.now() >= deadline) {
      return false;
    }
    await delayHostWritePoll();
  }
}

/**
 * Wait (bounded) for the host-driven capture to appear in the library snapshot.
 *
 * Inside VS Code the webview cannot reach the sidecar itself, so a posted
 * capture command is only confirmed by the refreshed snapshot. Matching rides
 * the same identity the sidecar records (`captured-from:<url>` tag), so a
 * capture that never lands is reported as unconfirmed instead of a false
 * "added to the library".
 */
export async function waitForCapturedResource(
  url: string,
  beforeIds: ReadonlySet<string>,
  timeoutMs: number = CAPTURE_CONFIRMATION_TIMEOUT_MS,
): Promise<
  | { deduped: boolean; title: string; resourceId: string; savedPath?: string }
  | undefined
> {
  const tag = `captured-from:${url}`;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const resources = useLibraryStore.getState().resources;
    const match = resources.find(
      (resource) =>
        (resource.tags ?? []).includes(tag) ||
        (!beforeIds.has(resource.id) &&
          (resource.source === url || resource.canonicalSource === url)),
    );
    if (match) {
      return {
        deduped: beforeIds.has(match.id),
        title: match.title?.trim() || match.id,
        resourceId: match.id,
        savedPath: resourceSavedPath(match),
      };
    }
    if (Date.now() >= deadline) {
      return undefined;
    }
    await delayHostWritePoll();
  }
}

/**
 * Read the download landing path a captured record may carry once the sidecar
 * has written the original bytes into the library's folder space. Tolerant by
 * design: the field is optional in the snapshot contract, so an absent path is
 * reported as "not confirmed" rather than guessed at.
 */
function resourceSavedPath(resource: WorkbenchDataSnapshot["resources"][number]): string | undefined {
  const record = resource as unknown as Record<string, unknown>;
  for (const key of ["saved_path", "savedPath", "downloaded_path", "download_path"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
}

/** True when the refreshed record already reflects the requested organize action. */
function organizeOutcomeMatches(
  resource: WorkbenchDataSnapshot["resources"][number],
  request: ResourceOrganizeInput,
  beforeCollectionPath: string,
): boolean {
  if (request.action === "rename") {
    return resource.title.trim() === (request.title ?? "").trim();
  }
  if (request.action === "set_tags") {
    const normalize = (values: string[] | undefined) =>
      new Set(
        (values ?? [])
          .map((value) => value.trim().slice(0, 40).toLowerCase())
          .filter(Boolean),
      );
    const wanted = normalize(request.tags);
    const current = normalize(resource.tags);
    return (
      wanted.size === current.size && [...wanted].every((tag) => current.has(tag))
    );
  }
  const group = (request.group ?? "").trim();
  const currentPath = (resource.collectionPath ?? "").trim();
  if (!group) {
    return currentPath === "";
  }
  return currentPath !== "" && currentPath !== beforeCollectionPath;
}

/** Wait (bounded) for the host-driven organize write to show in the snapshot. */
export async function waitForOrganizedResource(
  resourceId: string,
  request: ResourceOrganizeInput,
  beforeCollectionPath: string,
): Promise<boolean> {
  const deadline = Date.now() + ORGANIZE_CONFIRMATION_TIMEOUT_MS;
  for (;;) {
    const resource = useLibraryStore
      .getState()
      .resources.find((item) => item.id === resourceId);
    if (resource && organizeOutcomeMatches(resource, request, beforeCollectionPath)) {
      return true;
    }
    if (Date.now() >= deadline) {
      return false;
    }
    await delayHostWritePoll();
  }
}

export function triggerResourceUpload({
  browserPreview,
  payloadMode,
  folder,
  targetFolder,
  filesInputRef,
  folderInputRef,
}: {
  browserPreview: boolean;
  payloadMode?: "files" | "folder" | "workspace" | "url";
  folder?: boolean;
  targetFolder?: string;
  filesInputRef: { current: HTMLInputElement | null };
  folderInputRef: { current: HTMLInputElement | null };
}) {
  if (browserPreview) {
    if (payloadMode === "url") {
      return;
    }
    if (folder) {
      folderInputRef.current?.click();
      return;
    }
    filesInputRef.current?.click();
    return;
  }

  const operationId = `resource-upload-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const normalizedTarget = typeof targetFolder === "string" ? targetFolder.trim() : "";
  postMessage({
    type: "resource/upload",
    payload: {
      ...(payloadMode ? { mode: payloadMode } : {}),
      ...(normalizedTarget ? { targetFolder: normalizedTarget } : {}),
      __trainerResourceOperationId: operationId,
    },
  });
}
