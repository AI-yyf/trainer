import * as vscode from "vscode";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { formatSearchHitTeachingSummary, normalizeResourceSearchMode, resourceSearchModeRequest } from "../../../../shared/src/resourceSearch";
import { isPdfPreviewPath, resolveResourceOpenTarget, resolveResourceReadCandidates } from "../../../../shared/src/resourceOpen";
import { PDF_STUDY_VIEW_TYPE, PdfStudyEditorProvider } from "../../features/pdf/pdfjsViewer";
import { resolveResearchCitationLine } from "../../../../shared/src/researchBrief";
import type { CommandContext } from "../../core/commandContext";
import type { BootstrapData, CommandExecutionResult, ResourceDetailRecordView, ResourceRecordView } from "../../core/types";
import { mergeMemorySummarySnapshot, mergeResourceRecords } from "../../core/workbenchData";
import { getRuntimeWorkspaceId, isRemoteWorkspaceSnapshot, withWorkspaceQuery } from "../workspaceContext";
import { looksLikeWindowsAbsolutePath, normalizeFsPath } from "../../core/workspaceRoots";
import type { ComposerLanguage } from "../../../../shared/src/types";
import { hostCommandCopy } from "../hostCommandCopy";
import { sidecarStatusMessage } from "../../core/sidecarStatusCopy";
import * as resShared from "./shared";

export async function openResourceCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const payloadRecord = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : undefined;
  const resourceId = payloadRecord?.resourceId;
  const researchCitation = resShared.asRecord(payloadRecord?.researchCitation);
  const openSource = payloadRecord?.openSource === true;
  const openMarkdown = payloadRecord?.openMarkdown === true;
  const requestedLine =
    typeof payloadRecord?.line === 'number' && Number.isFinite(payloadRecord.line)
      ? Math.max(1, Math.floor(payloadRecord.line))
      : undefined;
  const requestedPage =
    typeof payloadRecord?.page === 'number' && Number.isFinite(payloadRecord.page) && payloadRecord.page >= 1
      ? Math.max(1, Math.floor(payloadRecord.page))
      : undefined;
  const language = resShared.resourceResponseLanguage(context);

  if (typeof resourceId !== 'string') {
    return { ok: false, message: hostCommandCopy(language, 'noSingleResourceSelected') };
  }

  const resource = context.getHostState().bootstrap.resources.find((item) => item.id === resourceId);
  if (!resource) {
    return { ok: false, message: hostCommandCopy(language, 'selectedResourceMissing') };
  }
  const unavailablePin = () => ({ ok: false, message: hostCommandCopy(language, 'unavailablePinLocation') });
  if (researchCitation && (!requestedLine || !resource.versionId || !resource.contentHash ||
    resource.versionId !== researchCitation.versionId || resource.contentHash !== researchCitation.contentHash)) {
    return unavailablePin();
  }

  // Citations with an explicit PDF page open the preserved PDF directly in the
  // interactive reader even when the indexed chunk also carries a Markdown line;
  // research-brief pins, explicit Markdown requests, and non-PDF line citations
  // open the canonical Markdown note.
  const preferPdfPage =
    isPdfResourceTarget(resource) &&
    requestedPage !== undefined &&
    !openMarkdown &&
    !researchCitation;
  const preferMarkdown =
    !preferPdfPage &&
    (openMarkdown || Boolean(researchCitation) || requestedLine !== undefined);
  const target = resolveResourceOpenTarget(resource, { openMarkdown: preferMarkdown });
  if (target.kind === 'unavailable') {
    if (researchCitation) return unavailablePin();
    return resShared.libraryFailure(
      target.reason === 'missing_source' ? 'openMissingSource' : 'openCaptureRequired',
      language,
    );
  }

  let targetUri = await resolveExistingResourceUri(
    context,
    resolveResourceReadCandidates(resource, { openMarkdown: preferMarkdown }),
    resource,
  );
  if (!targetUri && !preferMarkdown && isPdfResourceTarget(resource)) {
    targetUri = await resolveExistingResourceUri(
      context,
      resolveResourceReadCandidates(resource, { openMarkdown: true }),
      resource,
    );
  }
  if (!targetUri) {
    if (researchCitation) return unavailablePin();
    return resShared.libraryFailure('openMissingFile', language);
  }

  let line = requestedLine;
  if (researchCitation && requestedLine) {
    if (typeof researchCitation.excerpt !== 'string' || typeof researchCitation.lineEnd !== 'number') {
      return unavailablePin();
    }
    try {
      const document = await vscode.workspace.openTextDocument(targetUri);
      const canonical = resource.canonicalMarkdownPath?.replace(/\\/g, '/');
      const isCanonicalFile = Boolean(canonical && targetUri.path.toLowerCase().endsWith(`/${canonical.replace(/^\/+/, '').toLowerCase()}`));
      line = resolveResearchCitationLine(document.getText(), requestedLine, {
        excerpt: researchCitation.excerpt, lineEnd: researchCitation.lineEnd,
      }, isCanonicalFile);
      if (line === undefined) return unavailablePin();
    } catch {
      return unavailablePin();
    }
  }
  const startLine = line ? line - 1 : 0;
  const isPdfDocument = isPdfPreviewPath(targetUri.fsPath) || isPdfPreviewPath(targetUri.path);
  if (isPdfDocument && !openMarkdown && (preferPdfPage || line === undefined)) {
    try {
      if (requestedPage !== undefined) {
        PdfStudyEditorProvider.requestOpenAtPage(targetUri, requestedPage);
      }
      await vscode.commands.executeCommand('vscode.openWith', targetUri, PDF_STUDY_VIEW_TYPE, {
        preview: false,
        preserveFocus: false,
      });
      return {
        ok: true,
        message: hostCommandCopy(language, 'openedPdfViewer', { title: resource.title }),
      };
    } catch {
      // Fall back to default VS Code opener if custom editor execution fails in a test/host shim.
    }
  }
  const isMarkdownDocument = /\.(?:md|markdown)$/i.test(targetUri.path);
  if (isMarkdownDocument && !openSource && line === undefined) {
    try {
      await vscode.commands.executeCommand('markdown.showPreview', targetUri);
      return {
        ok: true,
        message: hostCommandCopy(language, 'openedPreview', { title: resource.title }),
      };
    } catch {
      // Fall back to opening the source document if Markdown preview is unavailable.
    }
  }
  await vscode.commands.executeCommand('vscode.open', targetUri, {
    preview: false,
    preserveFocus: false,
    selection: new vscode.Range(startLine, 0, startLine, 0),
  });
  return {
    ok: true,
    message: hostCommandCopy(language, 'openedResource', { title: resource.title }),
  };
}

function isPdfResourceTarget(resource: ResourceRecordView): boolean {
  return (
    resource.kind === 'pdf' ||
    isPdfPreviewPath(resource.canonicalOriginalPath ?? undefined) ||
    isPdfPreviewPath(resource.sandboxPath) ||
    isPdfPreviewPath(resource.source)
  );
}


function expandResourceHomePath(value: string): string {
  if (value === '~') {
    return os.homedir();
  }
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(os.homedir(), value.slice(2));
  }
  return value;
}

/**
 * Roots a relative resource source may be relative to. The workspace folder
 * is the common case; the admission roots cover resources imported before the
 * project was adopted, and the sandbox roots cover managed library copies.
 */
function resourceOpenRoots(context: CommandContext): string[] {
  const state = context.getHostState();
  const isRemote = isRemoteWorkspaceSnapshot(state.workspace);
  const admission = state.bootstrap.memory?.workspace?.trainerWorkspace;
  const sandbox = state.bootstrap.memory?.sandboxState;
  const roots = new Set<string>();
  const add = (value: string | undefined) => {
    const trimmed = value?.trim();
    if (!trimmed) return;
    if (!looksLikeWindowsAbsolutePath(trimmed) && !path.isAbsolute(trimmed)) return;
    roots.add(normalizeFsPath(trimmed));
  };
  add(context.trainerWorkspace?.getRoot());
  add(admission?.rootPath);
  if (!isRemote) {
    add(state.workspace.activeWorkspaceRoot);
    add(state.workspace.workspaceFolder);
    add(admission?.projectPath);
    add(admission?.canonicalProjectPath);
  }
  add(sandbox?.rootPath);
  add(sandbox?.sandboxRootPath);
  if (!isRemote) {
    add(sandbox?.workspaceRootPath);
    add(sandbox?.activeWorkspaceRoot);
  }
  if (sandbox?.sandboxRootPath && (looksLikeWindowsAbsolutePath(sandbox.sandboxRootPath) || path.isAbsolute(sandbox.sandboxRootPath))) {
    const slug = getRuntimeWorkspaceId(context).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'workspace';
    add(path.resolve(sandbox.sandboxRootPath, '..', '..', 'canonical-resources', slug));
    add(path.resolve(sandbox.sandboxRootPath, '..', 'canonical-resources', slug));
  }
  for (const folder of vscode.workspace?.workspaceFolders ?? []) {
    if (folder.uri.scheme === 'file') {
      add(folder.uri.fsPath);
    }
  }
  return [...roots];
}

async function localResourceFileExists(targetPath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(targetPath);
    return stat.isFile();
  } catch {
    return false;
  }
}

async function resolveLocalResourceUri(
  context: CommandContext,
  candidates: string[],
): Promise<vscode.Uri | undefined> {
  const roots = resourceOpenRoots(context);
  for (const candidate of candidates) {
    const expanded = expandResourceHomePath(candidate);
    if (/^file:\/\//i.test(expanded)) {
      try {
        const uri = vscode.Uri.parse(expanded);
        if (uri.scheme === 'file' && (await localResourceFileExists(uri.fsPath))) {
          return uri;
        }
      } catch {
        // A malformed file URI is not a reason to stop trying the next source
        // candidate; the final failure stays honest either way.
      }
      continue;
    }
    if (looksLikeWindowsAbsolutePath(expanded)) {
      if (process.platform !== 'win32') {
        // A Windows identifier cannot name a readable file on a POSIX host;
        // opening it would only produce the same broken tab we are fixing.
        continue;
      }
      const normalized = normalizeFsPath(expanded);
      if (await localResourceFileExists(normalized)) {
        return vscode.Uri.file(normalized);
      }
      continue;
    }
    if (path.isAbsolute(expanded)) {
      const normalized = normalizeFsPath(expanded);
      if (await localResourceFileExists(normalized)) {
        return vscode.Uri.file(normalized);
      }
      continue;
    }
    for (const root of roots) {
      const resolved = path.resolve(root, expanded);
      if (await localResourceFileExists(resolved)) {
        return vscode.Uri.file(resolved);
      }
    }
  }
  return undefined;
}

async function resolveRemoteResourceUri(
  context: CommandContext,
  candidates: string[],
): Promise<vscode.Uri | undefined> {
  const folders = (vscode.workspace?.workspaceFolders ?? []).filter(
    (folder) => folder.uri.scheme !== 'file',
  );
  if (folders.length === 0) {
    return undefined;
  }
  for (const candidate of candidates) {
    const trimmed = candidate.trim();
    if (!trimmed || /^file:\/\//i.test(trimmed) || trimmed === '~' || trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
      continue;
    }
    for (const folder of folders) {
      let uri: vscode.Uri | undefined;
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
        try {
          const parsed = vscode.Uri.parse(trimmed, true);
          if (parsed.scheme === folder.uri.scheme && parsed.authority === folder.uri.authority) {
            uri = parsed;
          }
        } catch {
          uri = undefined;
        }
      } else if (!looksLikeWindowsAbsolutePath(trimmed) && path.isAbsolute(trimmed)) {
        uri = folder.uri.with({ path: trimmed });
      } else if (!looksLikeWindowsAbsolutePath(trimmed)) {
        uri = vscode.Uri.joinPath(folder.uri, trimmed.replace(/\\/g, '/'));
      }
      if (!uri) {
        continue;
      }
      try {
        const stat = await context.workspaceGateway.stat(uri);
        if ((stat.type & 1) === 1) {
          return uri;
        }
      } catch {
        // Keep looking: a missing remote path is not an error until every
        // candidate and root has been tried.
      }
    }
  }
  return undefined;
}

function isPathUnderLocalRoot(expandedPath: string, localRoots: string[]): boolean {
  if (!looksLikeWindowsAbsolutePath(expandedPath) && !path.isAbsolute(expandedPath)) {
    return false;
  }
  const normalizedCandidate = normalizeFsPath(expandedPath);
  return localRoots.some((root) => {
    const rel = path.relative(root, normalizedCandidate);
    return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
  });
}

async function resolveExistingResourceUri(
  context: CommandContext,
  candidates: string[],
  resource?: ResourceRecordView,
): Promise<vscode.Uri | undefined> {
  if (candidates.length === 0) {
    return undefined;
  }
  if (!isRemoteWorkspaceSnapshot(context.getHostState().workspace)) {
    return resolveLocalResourceUri(context, candidates);
  }
  // In Remote-SSH workspaces, <ProjectRoot> lives on the remote machine
  // (`vscode-remote://`) while <LibraryRoot> (canonical Markdown, preserved
  // PDFs, sandbox files) lives on the local UI host (`file://`). Prefer local
  // resolution for library-managed fields and paths under local library roots
  // so local resources never trigger failing remote stat RPCs or collide with
  // identically named files in the remote project.
  const libraryOwnedCandidates = new Set(
    [
      resource?.canonicalMarkdownPath,
      resource?.canonicalOriginalPath,
      resource?.sandboxPath,
      resource?.extractedArtifactPath,
    ]
      .map((value) => (typeof value === 'string' ? value.trim() : ''))
      .filter(Boolean),
  );
  const localRoots = resourceOpenRoots(context);
  for (const candidate of candidates) {
    const trimmed = candidate.trim();
    const expanded = expandResourceHomePath(trimmed);
    if (/^file:\/\//i.test(expanded) || looksLikeWindowsAbsolutePath(expanded)) {
      const localUri = await resolveLocalResourceUri(context, [candidate]);
      if (localUri) {
        return localUri;
      }
      continue;
    }
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(expanded)) {
      const remoteUri = await resolveRemoteResourceUri(context, [candidate]);
      if (remoteUri) {
        return remoteUri;
      }
      continue;
    }
    const preferLocal =
      libraryOwnedCandidates.has(trimmed) ||
      trimmed === '~' ||
      trimmed.startsWith('~/') ||
      trimmed.startsWith('~\\') ||
      isPathUnderLocalRoot(expanded, localRoots);
    if (preferLocal) {
      const localUri = await resolveLocalResourceUri(context, [candidate]);
      if (localUri) {
        return localUri;
      }
      const remoteUri = await resolveRemoteResourceUri(context, [candidate]);
      if (remoteUri) {
        return remoteUri;
      }
      continue;
    }
    const remoteUri = await resolveRemoteResourceUri(context, [candidate]);
    if (remoteUri) {
      return remoteUri;
    }
    const localUri = await resolveLocalResourceUri(context, [candidate]);
    if (localUri) {
      return localUri;
    }
  }
  return undefined;
}

export function deleteResourceCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const previousDeletion = resShared.resourceDeletionQueues.get(context) ?? Promise.resolve();
  const operation = previousDeletion
    .catch(() => undefined)
    .then(() => executeDeleteResourceCommand(context, payload));

  resShared.resourceDeletionQueues.set(
    context,
    operation.then(
      () => undefined,
      () => undefined,
    ),
  );
  return operation;
}

async function executeDeleteResourceCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const admissionBlock = resShared.resourceMutationAdmissionBlock(context);
  if (admissionBlock) {
    return admissionBlock;
  }
  const lang = resShared.resourceResponseLanguage(context);

  if (!(await context.trustGuard.ensureTrusted('delete training resources'))) {
    return { ok: false, message: hostCommandCopy(lang, 'trustRequiredDeleteResources') };
  }

  const deletionRequest = extractResourceDeletionRequest(payload);
  if (deletionRequest.resourceIds.length === 0) {
    return { ok: false, message: hostCommandCopy(lang, 'noResourcesSelected') };
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? hostCommandCopy(lang, 'sidecarUnavailable') };
  }

  const deletionSnapshot = context.getHostState().bootstrap;
  const resourcesById = new Map(deletionSnapshot.resources.map((resource) => [resource.id, resource]));
  const deletedResourceIds: string[] = [];
  const failedDeletions: resShared.ResourceDeletionFailure[] = [];
  const deletionResponses: unknown[] = [];

  // Keep trash/checkpoint operations ordered so the server can preserve its workspace ledger.
  for (const resourceId of deletionRequest.resourceIds) {
    try {
      const response = await context.sidecarClient.postJson<unknown>(status.port, '/v1/library/resources/delete', {
        session_id: context.getSessionId(),
        workspace_id: getRuntimeWorkspaceId(context),
        resource_id: resourceId,
      });
      if (!wasResourceDeletionConfirmed(response)) {
        failedDeletions.push({ resourceId, reason: 'not_confirmed' });
        continue;
      }
      deletedResourceIds.push(resourceId);
      deletionResponses.push(response);
    } catch {
      // The user-facing result deliberately avoids raw sidecar errors, which can include local paths.
      failedDeletions.push({ resourceId, reason: 'request_failed' });
    }
  }

  let summaryRefreshed = true;
  let trashSnapshotConfirmed = false;
  if (deletedResourceIds.length > 0) {
    let summaryPatch: Partial<BootstrapData> = {};
    let latestSnapshot = context.getHostState().bootstrap;
    try {
      const summary = await context.sidecarClient.getJson<unknown>(
        status.port,
        withWorkspaceQuery('/v1/learning/memory?view=summary', context),
      );
      latestSnapshot = context.getHostState().bootstrap;
      summaryPatch = mergeMemorySummarySnapshot(
        latestSnapshot,
        summary,
        getRuntimeWorkspaceId(context),
      );
    } catch {
      // The local deletion snapshot remains authoritative for confirmed deletions.
      summaryRefreshed = false;
      latestSnapshot = context.getHostState().bootstrap;
    }

    let refreshedDeletedResources: BootstrapData['deletedResources'];
    try {
      refreshedDeletedResources = await loadDeletedResources(context, status.port);
      trashSnapshotConfirmed = true;
    } catch {
      // Keep the last known Trash state when a successful delete cannot refresh its recovery list.
    }

    const deletedResourceIdSet = new Set(deletedResourceIds);
    const deletedResources = deletedResourceIds
      .map((resourceId) => resourcesById.get(resourceId))
      .filter((resource): resource is ResourceRecordView => resource !== undefined);
    try {
      await context.patchWorkbenchData({
        ...summaryPatch,
        resources: (summaryPatch.resources ?? latestSnapshot.resources).filter(
          (resource) => !deletedResourceIdSet.has(resource.id),
        ),
        ...(refreshedDeletedResources ? { deletedResources: refreshedDeletedResources } : {}),
        // A paged search result cannot truthfully adjust its total from only the loaded hits.
        resourceSearch: undefined,
        memory: {
          ...(summaryPatch.memory ?? latestSnapshot.memory),
          selectedResourceDetail: shouldClearSelectedResources(latestSnapshot, deletedResourceIdSet)
            ? undefined
            : latestSnapshot.memory.selectedResourceDetail,
          sandboxPreview: clearDeletedResourcePreviews(latestSnapshot, deletedResources),
        },
      } as Partial<BootstrapData>);
    } catch {
      return {
        ok: false,
        message: hostCommandCopy(lang, 'resourcesDeletedRefreshFailed'),
        data: buildResourceDeletionBatchResult(
          deletionRequest.resourceIds,
          deletedResourceIds,
          failedDeletions,
          summaryRefreshed,
        ),
      };
    }
  }

  const batchResult = buildResourceDeletionBatchResult(
    deletionRequest.resourceIds,
    deletedResourceIds,
    failedDeletions,
    summaryRefreshed,
  );
  const fullySucceeded =
    deletedResourceIds.length > 0 && failedDeletions.length === 0 && trashSnapshotConfirmed;

  return {
    ok: fullySucceeded,
    ...(!fullySucceeded ? { curated: true } : {}),
    message: buildResourceDeletionResultMessage(
      deletionRequest,
      deletionResponses,
      batchResult,
      trashSnapshotConfirmed,
      resShared.resourceResponseLanguage(context),
    ),
    data:
      !deletionRequest.isBatch && fullySucceeded && summaryRefreshed
        ? deletionResponses[0]
        : batchResult,
  };
}

export function restoreResourceCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const previousMutation = resShared.resourceDeletionQueues.get(context) ?? Promise.resolve();
  const operation = previousMutation
    .catch(() => undefined)
    .then(() => executeRestoreResourceCommand(context, payload));

  resShared.resourceDeletionQueues.set(
    context,
    operation.then(
      () => undefined,
      () => undefined,
    ),
  );
  return operation;
}

export function refreshResourceTrashCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const previousMutation = resShared.resourceDeletionQueues.get(context) ?? Promise.resolve();
  const operation = previousMutation
    .catch(() => undefined)
    .then(() => executeRefreshResourceTrashCommand(context));

  resShared.resourceDeletionQueues.set(
    context,
    operation.then(
      () => undefined,
      () => undefined,
    ),
  );
  return operation;
}

async function executeRefreshResourceTrashCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const lang = resShared.resourceResponseLanguage(context);
  const admissionBlock = resShared.resourceMutationAdmissionBlock(context);
  if (admissionBlock) {
    return {
      ...admissionBlock,
      message: `${admissionBlock.message ?? hostCommandCopy(lang, 'trashRefreshBlockDefault')} ${resShared.preservedTrashListMessage(context)}`,
    };
  }

  if (!(await context.trustGuard.ensureTrusted('refresh the resource Trash'))) {
    return {
      ok: false,
      message: hostCommandCopy(lang, 'trustRequiredRefreshTrash'),
    };
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? hostCommandCopy(lang, 'sidecarUnavailable') };
  }

  try {
    const deletedResources = await loadDeletedResources(context, status.port);
    await context.patchWorkbenchData({ deletedResources });
    return {
      ok: true,
      message:
        deletedResources.length > 0
          ? hostCommandCopy(lang, 'trashRefreshedCount', { count: deletedResources.length })
          : hostCommandCopy(lang, 'trashRefreshedEmpty'),
      data: deletedResources,
    };
  } catch {
    return {
      ok: false,
      message: hostCommandCopy(lang, 'trashRefreshFailed'),
    };
  }
}

async function executeRestoreResourceCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const admissionBlock = resShared.resourceMutationAdmissionBlock(context);
  if (admissionBlock) {
    return admissionBlock;
  }
  const lang = resShared.resourceResponseLanguage(context);

  if (!(await context.trustGuard.ensureTrusted('restore training resources'))) {
    return { ok: false, message: hostCommandCopy(lang, 'trustRequiredRestoreResources') };
  }

  const restorationRequest = extractResourceDeletionRequest(payload);
  if (restorationRequest.resourceIds.length === 0) {
    return { ok: false, message: hostCommandCopy(lang, 'noDeletedResourcesSelected') };
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? hostCommandCopy(lang, 'sidecarUnavailable') };
  }

  const restoredResourceIds: string[] = [];
  const failedRestorations: resShared.ResourceRestorationFailure[] = [];
  const restorationResponses: unknown[] = [];

  for (const resourceId of restorationRequest.resourceIds) {
    try {
      const response = await context.sidecarClient.postJson<unknown>(status.port, '/v1/library/resources/restore', {
        session_id: context.getSessionId(),
        workspace_id: getRuntimeWorkspaceId(context),
        resource_id: resourceId,
      });
      if (!wasResourceRestorationConfirmed(response)) {
        failedRestorations.push({ resourceId, reason: 'not_confirmed' });
        continue;
      }
      restoredResourceIds.push(resourceId);
      restorationResponses.push(response);
    } catch {
      // The workbench result stays path-safe even when a stale Trash item cannot be restored.
      failedRestorations.push({ resourceId, reason: 'request_failed' });
    }
  }

  let summaryRefreshed = true;
  let trashSnapshotConfirmed = false;
  if (restoredResourceIds.length > 0) {
    let summaryPatch: Partial<BootstrapData> = {};
    let latestSnapshot = context.getHostState().bootstrap;
    try {
      const summary = await context.sidecarClient.getJson<unknown>(
        status.port,
        withWorkspaceQuery('/v1/learning/memory?view=summary', context),
      );
      latestSnapshot = context.getHostState().bootstrap;
      summaryPatch = mergeMemorySummarySnapshot(
        latestSnapshot,
        summary,
        getRuntimeWorkspaceId(context),
      );
    } catch {
      summaryRefreshed = false;
      latestSnapshot = context.getHostState().bootstrap;
    }

    let refreshedDeletedResources: BootstrapData['deletedResources'];
    try {
      refreshedDeletedResources = await loadDeletedResources(context, status.port);
      trashSnapshotConfirmed = true;
    } catch {
      // Keep the last known Trash state when a successful restore cannot refresh its recovery list.
    }

    const restoredRecords = restorationResponses
      .map((response) => resShared.asRecord(response)?.resource)
      .filter((resource): resource is Record<string, unknown> => resource !== undefined);
    const resourcePatch = mergeResourceRecords(
      { ...latestSnapshot, ...summaryPatch } as BootstrapData,
      restoredRecords,
    );
    const latestSandboxState = restorationResponses
      .map((response) => resShared.asRecord(response)?.sandbox_state ?? resShared.asRecord(response)?.sandboxState)
      .find((value) => value !== undefined);

    try {
      await context.patchWorkbenchData({
        ...summaryPatch,
        ...resourcePatch,
        ...(refreshedDeletedResources ? { deletedResources: refreshedDeletedResources } : {}),
        resourceSearch: undefined,
        memory: {
          ...(summaryPatch.memory ?? latestSnapshot.memory),
          sandboxState: latestSandboxState
            ? resShared.normalizeSandboxState(latestSandboxState)
            : latestSnapshot.memory.sandboxState,
          selectedResourceDetail: undefined,
          sandboxPreview: undefined,
        },
      } as Partial<BootstrapData>);
    } catch {
      return {
        ok: false,
        message: hostCommandCopy(lang, 'resourcesRestoredRefreshFailed'),
        data: buildResourceRestorationBatchResult(
          restorationRequest.resourceIds,
          restoredResourceIds,
          failedRestorations,
          summaryRefreshed,
        ),
      };
    }
  }

  const batchResult = buildResourceRestorationBatchResult(
    restorationRequest.resourceIds,
    restoredResourceIds,
    failedRestorations,
    summaryRefreshed,
  );
  const fullySucceeded =
    restoredResourceIds.length > 0 && failedRestorations.length === 0 && trashSnapshotConfirmed;
  return {
    ok: fullySucceeded,
    ...(!fullySucceeded ? { curated: true } : {}),
    message: buildResourceRestorationResultMessage(
      batchResult,
      trashSnapshotConfirmed,
      resShared.resourceResponseLanguage(context),
    ),
    data: batchResult,
  };
}

export async function searchResourcesCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const lang = resShared.resourceResponseLanguage(context);
  const request = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const query = typeof request.query === 'string' ? request.query.trim() : '';
  const requestId = normalizeResourceSearchRequestId(request);
  const requestOwner = Symbol('resource-search');
  resShared.resourceSearchRequestOwners.set(context, requestOwner);
  if (!query) {
    return { ok: false, message: hostCommandCopy(lang, 'searchQueryRequired') };
  }

  if (!(await context.trustGuard.ensureTrusted('search training resources'))) {
    return { ok: false, message: hostCommandCopy(lang, 'trustRequiredSearch') };
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? hostCommandCopy(lang, 'sidecarUnavailable') };
  }

  const projectOnly = request.projectOnly === true || request.workspaceOnly === true;
  const runtimeProjectId =
    context.getHostState().bootstrap.memory?.workspace?.trainerWorkspace?.projectId ??
    getRuntimeWorkspaceId(context);
  const body: Record<string, unknown> = {
    session_id: context.getSessionId(),
    workspace_id: getRuntimeWorkspaceId(context),
    workspace_only: projectOnly,
    ...(projectOnly && runtimeProjectId ? { project_id: runtimeProjectId } : {}),
    query,
  };
  const searchMode = normalizeResourceSearchMode(request.mode ?? request.resourceSearchMode);
  const modeRequest = resourceSearchModeRequest(searchMode);
  appendOptionalSearchField(body, 'top_k', request.topK);
  appendOptionalSearchField(body, 'project_scope', request.projectScope);
  appendOptionalSearchField(body, 'trust_state', modeRequest.trustState ?? request.trustState);
  appendOptionalSearchField(body, 'file_type', request.fileType);
  appendOptionalSearchField(body, 'source_type', request.sourceType);
  appendOptionalSearchField(body, 'kind', request.kind);
  appendOptionalSearchField(body, 'index_state', modeRequest.indexState ?? request.indexState);

  const response = await context.sidecarClient.postJson<unknown>(status.port, '/v1/library/search', body);
  const normalized = normalizeResourceSearchResult(response, query, requestId);

  if (resShared.resourceSearchRequestOwners.get(context) === requestOwner) {
    await context.patchWorkbenchData({
      resourceSearch: normalized,
    } as Partial<BootstrapData>);
  }

  return {
    ok: true,
    message: buildResourceSearchMessage(normalized, lang),
    data: normalized,
  };
}

function appendOptionalSearchField(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed) {
      target[key] = trimmed;
    }
    return;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    target[key] = value;
    return;
  }
  if (typeof value === 'boolean') {
    target[key] = value;
  }
}

function normalizeResourceSearchRequestId(request: Record<string, unknown>): string | undefined {
  const candidates = [request.requestId, request.__trainerResourceOperationId];
  for (const candidate of candidates) {
    const requestId = typeof candidate === 'string' ? candidate.trim() : '';
    if (resShared.RESOURCE_SEARCH_REQUEST_ID_PATTERN.test(requestId)) {
      return requestId;
    }
  }
  return undefined;
}

function normalizeResourceSearchResult(
  value: unknown,
  fallbackQuery: string,
  requestId?: string,
): BootstrapData['resourceSearch'] {
  const record = resShared.asRecord(value);
  const rawHits = Array.isArray(record?.hits)
    ? record.hits
    : Array.isArray(record?.results)
      ? record.results
      : [];
  const hits = rawHits
    .map((item) => resShared.normalizeResourceDetailRecord(item))
    .filter((item): item is ResourceDetailRecordView => item !== undefined);
  return {
    ...(requestId ? { requestId } : {}),
    workspaceId:
      resShared.asString(record?.workspace_id) ??
      resShared.asString(record?.workspaceId) ??
      undefined,
    query: resShared.asString(record?.query) ?? fallbackQuery,
    total: resShared.asNumber(record?.total) ?? hits.length,
    rankingStrategy: 'lexical_first',
    filters: resShared.normalizeStringRecord(record?.filters),
    hits,
  };
}

async function loadDeletedResources(
  context: CommandContext,
  port: number,
): Promise<NonNullable<BootstrapData['deletedResources']>> {
  const response = await context.sidecarClient.getJson<unknown>(
    port,
    withWorkspaceQuery('/v1/library/trash', context),
  );
  return resShared.normalizeDeletedResources(response, getRuntimeWorkspaceId(context));
}

function extractResourceDeletionRequest(payload: unknown): resShared.ResourceDeletionRequest {
  const record = resShared.asRecord(payload);
  const batchPayload = record?.resourceIds;
  const isBatch = Array.isArray(batchPayload);
  const batchResourceIds = isBatch ? uniqueResourceIds(batchPayload) : [];
  const singleResourceId = normalizeResourceId(record?.resourceId);

  return {
    resourceIds: batchResourceIds.length > 0 ? batchResourceIds : singleResourceId ? [singleResourceId] : [],
    isBatch,
  };
}

function uniqueResourceIds(values: unknown[]): string[] {
  const resourceIds: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const resourceId = normalizeResourceId(value);
    if (resourceId && !seen.has(resourceId)) {
      seen.add(resourceId);
      resourceIds.push(resourceId);
    }
  }
  return resourceIds;
}

function normalizeResourceId(value: unknown): string | undefined {
  const resourceId = resShared.asString(value)?.trim();
  return resourceId || undefined;
}

function wasResourceDeletionConfirmed(value: unknown): boolean {
  return resShared.asBoolean(resShared.asRecord(value)?.removed) === true;
}

function wasResourceRestorationConfirmed(value: unknown): boolean {
  return resShared.asBoolean(resShared.asRecord(value)?.restored) === true;
}

function buildResourceDeletionBatchResult(
  requestedResourceIds: string[],
  deletedResourceIds: string[],
  failures: resShared.ResourceDeletionFailure[],
  summaryRefreshed: boolean,
): resShared.ResourceDeletionBatchResult {
  return {
    requestedResourceIds,
    deletedResourceIds,
    failedResourceIds: failures.map((failure) => failure.resourceId),
    failures,
    summaryRefreshed,
  };
}

function buildResourceDeletionResultMessage(
  request: resShared.ResourceDeletionRequest,
  responses: unknown[],
  result: resShared.ResourceDeletionBatchResult,
  trashSnapshotConfirmed: boolean,
  language?: ComposerLanguage,
): string {
  const lang = language ?? 'en-US';
  if (
    !request.isBatch &&
    result.deletedResourceIds.length === 1 &&
    result.failures.length === 0 &&
    result.summaryRefreshed &&
    trashSnapshotConfirmed
  ) {
    return buildDeleteResourceMessage(responses[0], lang);
  }

  const parts: string[] = [];
  if (result.deletedResourceIds.length > 0) {
    parts.push(
      hostCommandCopy(lang, 'deleteDeletedCount', {
        count: result.deletedResourceIds.length,
        resources: resShared.formatResourceCount(result.deletedResourceIds.length),
      }),
    );
  } else {
    parts.push(hostCommandCopy(lang, 'deleteNoneDeleted'));
  }
  if (result.failures.length > 0) {
    parts.push(
      hostCommandCopy(lang, 'deleteFailedCount', {
        count: result.failures.length,
        resources: resShared.formatResourceCount(result.failures.length),
      }),
    );
  }
  if (!result.summaryRefreshed && result.deletedResourceIds.length > 0) {
    parts.push(hostCommandCopy(lang, 'deleteSummaryRefreshFailed'));
  }
  if (!trashSnapshotConfirmed && result.deletedResourceIds.length > 0) {
    parts.push(hostCommandCopy(lang, 'deleteTrashUnconfirmed'));
  }
  return parts.join(lang === 'zh-CN' ? '' : ' ');
}

function buildResourceRestorationBatchResult(
  requestedResourceIds: string[],
  restoredResourceIds: string[],
  failures: resShared.ResourceRestorationFailure[],
  summaryRefreshed: boolean,
): resShared.ResourceRestorationBatchResult {
  return {
    requestedResourceIds,
    restoredResourceIds,
    failedResourceIds: failures.map((failure) => failure.resourceId),
    failures,
    summaryRefreshed,
  };
}

function buildResourceRestorationResultMessage(
  result: resShared.ResourceRestorationBatchResult,
  trashSnapshotConfirmed: boolean,
  language?: ComposerLanguage,
): string {
  const lang = language ?? 'en-US';
  const parts: string[] = [];
  if (result.restoredResourceIds.length > 0) {
    parts.push(
      hostCommandCopy(lang, 'restoreRestoredCount', {
        count: result.restoredResourceIds.length,
        resources: resShared.formatResourceCount(result.restoredResourceIds.length),
      }),
    );
  } else {
    parts.push(hostCommandCopy(lang, 'restoreNoneRestored'));
  }
  if (result.failures.length > 0) {
    parts.push(
      hostCommandCopy(lang, 'restoreFailedCount', {
        count: result.failures.length,
        resources: resShared.formatResourceCount(result.failures.length),
      }),
    );
  }
  if (!result.summaryRefreshed && result.restoredResourceIds.length > 0) {
    parts.push(hostCommandCopy(lang, 'deleteSummaryRefreshFailed'));
  }
  if (!trashSnapshotConfirmed && result.restoredResourceIds.length > 0) {
    parts.push(hostCommandCopy(lang, 'deleteTrashUnconfirmed'));
  }
  return parts.join(lang === 'zh-CN' ? '' : ' ');
}

function buildDeleteResourceMessage(value: unknown, lang: ComposerLanguage = 'en-US'): string {
  const record = resShared.asRecord(value) ?? {};
  const detail = resShared.asString(record.detail) ?? hostCommandCopy(lang, 'deleteDefaultDetail');
  const checkpointId = resShared.asString(record.checkpoint_id) ?? resShared.asString(record.checkpointId);
  const ledgerEntryId = resShared.asString(record.ledger_entry_id) ?? resShared.asString(record.ledgerEntryId);
  const patchSteps = Array.isArray(record.patch) ? record.patch.length : 0;
  const parts = [detail];
  if (checkpointId) {
    parts.push(hostCommandCopy(lang, 'deleteCheckpointPart', { id: checkpointId }));
  }
  if (ledgerEntryId) {
    parts.push(hostCommandCopy(lang, 'deleteLedgerPart', { id: ledgerEntryId }));
  }
  if (patchSteps > 0) {
    parts.push(
      hostCommandCopy(lang, 'deletePatchStepCount', {
        count: patchSteps,
        steps: `${patchSteps} patch step${patchSteps === 1 ? '' : 's'}`,
      }),
    );
  }
  return parts.join(' ');
}

function buildResourceSearchMessage(
  search: BootstrapData['resourceSearch'],
  lang: ComposerLanguage = 'en-US',
): string {
  if (!search) {
    return hostCommandCopy(lang, 'resourceSearchZeroSummary');
  }
  const topHitSummary = search.hits[0]
    ? formatSearchHitTeachingSummary(search.hits[0], lang === 'zh-CN' ? 'zh' : 'en')
    : undefined;
  const summary = hostCommandCopy(lang, 'resourceSearchManySummary', { total: search.total });
  return topHitSummary ? `${summary} ${topHitSummary}` : summary;
}

function clearDeletedResourcePreviews(
  current: BootstrapData,
  resources: ResourceRecordView[],
): BootstrapData['memory']['sandboxPreview'] {
  const preview = current.memory.sandboxPreview;
  if (!preview) {
    return undefined;
  }
  if (resources.some((resource) => preview.path === resource.sandboxPath || preview.path === resource.source)) {
    return undefined;
  }
  return preview;
}

function shouldClearSelectedResources(
  current: BootstrapData,
  resourceIds: ReadonlySet<string>,
): boolean {
  const selectedResourceId = current.memory.selectedResourceDetail?.id;
  return selectedResourceId ? resourceIds.has(selectedResourceId) : false;
}

export function findResourceDetailByPreviewPath(
  resources: ResourceRecordView[],
  previewPath: string,
): ResourceDetailRecordView | undefined {
  return resources
    .map((item) => resShared.normalizeResourceDetailRecord(item))
    .find(
      (item) =>
        item !== undefined &&
        (item.sandboxPath === previewPath || item.source === previewPath),
    );
}
