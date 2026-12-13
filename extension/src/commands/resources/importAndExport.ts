import * as vscode from "vscode";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { CommandContext } from "../../core/commandContext";
import type { CommandExecutionResult, MarkdownOnlyMigrationSummary } from "../../core/types";
import { mergeMemorySummarySnapshot, mergeResourceRecords } from "../../core/workbenchData";
import { getRuntimeWorkspaceId, withWorkspaceQuery } from "../workspaceContext";
import { basenameFs, looksLikeWindowsAbsolutePath } from "../../core/workspaceRoots";
import type { ComposerLanguage } from "../../../../shared/src/types";
import { hostCommandCopy } from "../hostCommandCopy";
import { sidecarStatusMessage } from "../../core/sidecarStatusCopy";
import { MAX_RESOURCE_UPLOADS, type ResourceSourceMode, RESOURCE_FILTER_EXTENSIONS, SUPPORTED_RESOURCE_EXTENSIONS, RESOURCE_UPLOAD_KINDS, type ResourceUploadKind, type ResourceUploadBatchResult, type ResourceRecordObserver, type InlineResourceUpload, resourceMutationAdmissionBlock, resourceResponseLanguage, typedResourcePathFallback, workspaceImportCopy, normalizeRequestedTargetFolder, RESOURCE_CAPTURE_TIMEOUT_MS, RESOURCE_INDEX_TIMEOUT_MS, libraryCopy, libraryFailure, errorSidecarDetail, refreshResourceLearningState, indexUploadedResources, formatFileCount, formatResourceCount, asRecord, asString, asNumber, asBoolean } from "./shared";

export async function uploadResourceCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const admissionBlock = resourceMutationAdmissionBlock(context);
  if (admissionBlock) {
    return admissionBlock;
  }
  const lang = resourceResponseLanguage(context);

  if (!(await context.trustGuard.ensureTrusted('upload training resources'))) {
    return { ok: false, message: hostCommandCopy(lang, 'trustRequiredUploadResources') };
  }

  const requestedMode =
    payload && typeof payload === 'object' && 'mode' in payload
      ? (payload as { mode?: unknown }).mode
      : undefined;

  const directMode: ResourceSourceMode | undefined =
    requestedMode === 'pdf' ||
    requestedMode === 'files' ||
    requestedMode === 'folder' ||
    requestedMode === 'workspace' ||
    requestedMode === 'url'
      ? requestedMode
      : undefined;
  const fromWebview = Boolean(
    payload &&
    typeof payload === 'object' &&
    (payload as { __fromWebview?: unknown }).__fromWebview === true,
  );
  const requestedFilePaths =
    !fromWebview &&
    payload &&
    typeof payload === 'object' &&
    'filePaths' in payload &&
    Array.isArray((payload as { filePaths?: unknown }).filePaths)
      ? (payload as { filePaths: unknown[] }).filePaths
          .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
          .map((entry) => entry.trim())
      : undefined;
  const inlineUploadResult = parseInlineResourceUploads(payload, lang);
  if (inlineUploadResult.error) {
    return { ok: false, message: inlineUploadResult.error };
  }
  const inlineUploads = inlineUploadResult.uploads;
  const requestedTargetFolder = normalizeRequestedTargetFolder(payload);
  let targetGroupForUploads = requestedTargetFolder;

  const sourceMode:
    | { label: string; value: ResourceSourceMode }
    | undefined = inlineUploads.length > 0
    ? {
        label: hostCommandCopy(lang, 'resourceLabelInline'),
        value: resolveInlineUploadMode(inlineUploads, directMode),
      }
    : directMode
    ? {
        label:
          directMode === 'pdf'
            ? hostCommandCopy(lang, 'resourceLabelPdf')
            : directMode === 'files'
            ? hostCommandCopy(lang, 'resourceLabelLocalFiles')
            : directMode === 'folder'
              ? hostCommandCopy(lang, 'resourceLabelFolder')
              : directMode === 'workspace'
                ? workspaceImportCopy(lang).selectFromWorkspace
                : hostCommandCopy(lang, 'resourceLabelUrl'),
        value: directMode,
      }
    : await vscode.window.showQuickPick(
    [
      {
        label: hostCommandCopy(lang, 'resourceLabelPdf'),
        description: hostCommandCopy(lang, 'resourceDescPdf'),
        value: 'pdf' as const,
      },
      {
        label: hostCommandCopy(lang, 'resourceLabelLocalFiles'),
        description: hostCommandCopy(lang, 'resourceDescLocalFiles'),
        value: 'files' as const,
      },
      {
        label: hostCommandCopy(lang, 'resourceLabelFolder'),
        description: hostCommandCopy(lang, 'resourceDescFolder'),
        value: 'folder' as const,
      },
      {
        label: hostCommandCopy(lang, 'resourceLabelUrl'),
        description: hostCommandCopy(lang, 'resourceDescUrl'),
        value: 'url' as const,
      },
    ],
    {
      title: hostCommandCopy(lang, 'resourceAddMethodTitle'),
      ignoreFocusOut: true,
    },
  );

  if (!sourceMode) {
    return { ok: false, cancelled: true };
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? hostCommandCopy(lang, 'sidecarUnavailable') };
  }

  const uploads: unknown[] = [];
  const workspaceId = getRuntimeWorkspaceId(context);
  let truncated = false;
  let skippedUnsupported = 0;
  let failedUploads = 0;

  const patchResourceRecords = async (records: unknown[]) => {
    if (records.length === 0) {
      return;
    }
    await context.patchWorkbenchData(
      mergeResourceRecords(context.getHostState().bootstrap, records),
    );
  };
  // One visible stage line that advances with the real import work. Each
  // stage is only reported when that work actually starts; failures still
  // surface through the final per-resource result.
  let importStageHandle: { dispose?: () => void } | undefined;
  let lastImportStageAt = 0;
  const showImportStage = async (text: string) => {
    // Keep each real stage visible long enough to be read; the work itself is
    // already done (or about to start), this only paces the disclosure.
    const elapsed = Date.now() - lastImportStageAt;
    if (lastImportStageAt > 0 && elapsed < 450) {
      await new Promise((resolve) => setTimeout(resolve, 450 - elapsed));
    }
    lastImportStageAt = Date.now();
    importStageHandle?.dispose?.();
    if (typeof vscode.window.setStatusBarMessage !== "function") {
      return;
    }
    importStageHandle = vscode.window.setStatusBarMessage(text, 180_000);
  };
  await showImportStage(hostCommandCopy(lang, 'importStageIdentifying'));

  const recordUploaded = async (upload: unknown) => {
    uploads.push(upload);
    await patchResourceRecords([upload]);
  };
  const recordIndexed = async (indexed: unknown) => {
    await patchResourceRecords([indexed]);
  };

  if (inlineUploads.length > 0) {
    truncated = inlineUploads.length > MAX_RESOURCE_UPLOADS;
    const limitedUploads = inlineUploads.slice(0, MAX_RESOURCE_UPLOADS);
    const uploadResult = await uploadInlineResources(
      context,
      status.port,
      workspaceId,
      limitedUploads,
      recordUploaded,
    );
    failedUploads += uploadResult.failedCount;
  } else if (sourceMode.value === 'files' || sourceMode.value === 'pdf') {
    const isPdfMode = sourceMode.value === 'pdf';
    const picks = requestedFilePaths?.length
      ? undefined
      : await vscode.window.showOpenDialog({
          canSelectFiles: true,
          canSelectFolders: false,
          canSelectMany: true,
          openLabel: hostCommandCopy(lang, 'uploadToTrainerLabel'),
          filters: isPdfMode
            ? {
                PDF: ['pdf'],
              }
            : {
                Resources: RESOURCE_FILTER_EXTENSIONS,
                All: ['*'],
              },
        });

    // The native file dialog can be unusable in some window setups (the same
    // environment limitation the workspace-admission lane documents). Offer a
    // typed-path fallback so importing never dead-ends silently.
    const allFiles = requestedFilePaths?.length
      ? requestedFilePaths
      : picks?.length
        ? picks.map((uri) => uri.fsPath)
        : await typedResourcePathFallback('file', lang);
    if (!allFiles?.length) {
      return { ok: false, cancelled: true };
    }
    const supportedFiles = allFiles.filter((filePath) =>
      isPdfMode ? /\.pdf$/i.test(filePath) : isSupportedResourceFile(filePath),
    );
    skippedUnsupported = allFiles.length - supportedFiles.length;
    if (supportedFiles.length === 0) {
      return {
        ok: false,
        message:
          skippedUnsupported > 0
            ? hostCommandCopy(lang, 'skippedUnsupportedFiles', { count: skippedUnsupported })
            : hostCommandCopy(lang, 'noResourcesSelected'),
      };
    }
    truncated = supportedFiles.length > MAX_RESOURCE_UPLOADS;
    const limitedFiles = supportedFiles.slice(0, MAX_RESOURCE_UPLOADS);

    const uploadResult = await uploadLocalFiles(
      context,
      status.port,
      workspaceId,
      limitedFiles,
      undefined,
      recordUploaded,
    );
    failedUploads += uploadResult.failedCount;
  } else if (sourceMode.value === 'folder') {
    const picks = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: hostCommandCopy(lang, 'importFolderToTrainerLabel'),
    });

    const folderPath = picks?.[0]?.fsPath ?? (await typedResourcePathFallback('folder', lang))?.[0];
    if (!folderPath) {
      return { ok: false, cancelled: true };
    }

    const folderImport = await collectImportableFiles(
      folderPath,
      MAX_RESOURCE_UPLOADS,
    );
    const discoveredFiles = folderImport.files;
    truncated = folderImport.truncated;
    skippedUnsupported = folderImport.skippedUnsupported;
    if (discoveredFiles.length === 0) {
      return {
        ok: false,
        message:
          skippedUnsupported > 0
            ? hostCommandCopy(lang, 'folderSkippedUnsupportedFiles', { count: skippedUnsupported })
            : hostCommandCopy(lang, 'folderNoSupportedFiles'),
      };
    }

    const uploadResult = await uploadLocalFiles(
      context,
      status.port,
      workspaceId,
      discoveredFiles,
      folderPath,
      recordUploaded,
      Boolean(requestedTargetFolder),
    );
    if (requestedTargetFolder) {
      const folderName = basenameFs(folderPath).trim();
      targetGroupForUploads = [...requestedTargetFolder.split('/'), ...(folderName ? [folderName] : [])]
        .filter((segment) => segment && segment !== '.' && segment !== '..')
        .slice(0, 3)
        .join('/');
    }
    failedUploads += uploadResult.failedCount;
  } else if (sourceMode.value === 'workspace') {
    const activeEditor = vscode.window.activeTextEditor ?? context.trustGuard?.getLastActiveEditor?.();
    const activeFolder = activeEditor?.document?.uri
      ? vscode.workspace?.getWorkspaceFolder?.(activeEditor.document.uri)
      : undefined;
    const hostRootPath = context.getHostState().workspace.workspaceFolder;
    const matchedHostFolder = hostRootPath
      ? vscode.workspace.workspaceFolders?.find((f) => f.uri.fsPath === hostRootPath)
      : undefined;
    const workspaceFolder = activeFolder ?? matchedHostFolder ?? vscode.workspace.workspaceFolders?.[0];
    const workspaceRoot = workspaceFolder?.uri.fsPath ?? context.getHostState().workspace.activeWorkspaceRoot;
    if (!workspaceRoot) {
      return {
        ok: false,
        message: workspaceImportCopy(lang).noLocalWorkspaceFolder,
      };
    }
    let candidatePaths: string[] = [];
    if (typeof vscode.workspace.findFiles === 'function') {
      const found = await vscode.workspace.findFiles(
        '**/*',
        '{**/node_modules/**,**/.git/**,**/dist/**,**/build/**,**/.venv/**,**/venv/**,**/__pycache__/**,**/.next/**,**/.turbo/**}',
        400,
      );
      candidatePaths = found
        .map((uri) => uri.fsPath)
        .filter((fsPath) => fsPath && isSupportedResourceFile(fsPath));
    }
    if (candidatePaths.length === 0) {
      const scanned = await collectImportableFiles(workspaceRoot, 300);
      candidatePaths = scanned.files;
    }
    const items = candidatePaths
      .map((filePath) => {
        const rel = path.relative(workspaceRoot, filePath).split(path.sep).join('/') || path.basename(filePath);
        const dir = path.posix.dirname(rel);
        return {
          label: path.posix.basename(rel),
          description: dir === '.' ? path.basename(workspaceRoot) : `${path.basename(workspaceRoot)}/${dir}`,
          detail: rel,
          filePath,
        };
      })
      .sort((a, b) => a.detail.localeCompare(b.detail));
    if (items.length === 0) {
      return {
        ok: false,
        message: hostCommandCopy(lang, 'folderNoSupportedFiles'),
      };
    }
    const picked = await vscode.window.showQuickPick(items, {
      canPickMany: true,
      matchOnDescription: true,
      matchOnDetail: true,
      ignoreFocusOut: true,
      title: workspaceImportCopy(lang).pickTitle,
      placeHolder: workspaceImportCopy(lang).pickPlaceholder,
    });
    if (!picked || picked.length === 0) {
      return { ok: false, cancelled: true };
    }
    truncated = picked.length > MAX_RESOURCE_UPLOADS;
    const selectedFiles = picked.slice(0, MAX_RESOURCE_UPLOADS).map((item) => item.filePath);
    const uploadResult = await uploadLocalFiles(
      context,
      status.port,
      workspaceId,
      selectedFiles,
      requestedTargetFolder ? undefined : workspaceRoot,
      recordUploaded,
    );
    failedUploads += uploadResult.failedCount;
  } else {
    const source = await vscode.window.showInputBox({
      title: hostCommandCopy(lang, 'resourceUrlTitle'),
      prompt: hostCommandCopy(lang, 'resourceUrlPrompt'),
      ignoreFocusOut: true,
      validateInput: (value) => validateResourceUrl(value, lang),
    });
    if (!source) {
      return { ok: false, cancelled: true };
    }

    try {
      // A web resource is captured through the same controlled pipeline as the
      // Resources URL form: HTML is read and stored as an indexed Markdown
      // snapshot, never as the raw page. The later index pass is a cheap
      // re-index of that owned Markdown file.
      const capture = await captureResourceCommand(context, {
        url: source,
        title: inferUrlTitle(source),
        kind: captureKindForUrl(source),
      });
      if (!capture.ok) {
        failedUploads += 1;
      } else if (capture.data !== undefined) {
        uploads.push(capture.data);
      }
    } catch {
      failedUploads += 1;
    }
  }

  if (uploads.length === 0) {
    return {
      ok: false,
      message: buildResourceImportMessage({
        uploadsCount: 0,
        indexedCount: 0,
        failedUploads,
        failedIndexes: 0,
        summaryRefreshed: true,
        truncated,
        skippedUnsupported,
        sourceMode: sourceMode.value,
        language: lang,
      }),
      data: [],
    };
  }

  const sidecarPort = status.port;
  if (targetGroupForUploads && uploads.length > 0) {
    for (let index = 0; index < uploads.length; index += 1) {
      const uploadedId = asString(asRecord(uploads[index])?.id);
      if (!uploadedId) {
        continue;
      }
      try {
        const organized = await context.sidecarClient.postJson<unknown>(sidecarPort, '/v1/library/resources/organize', {
          session_id: context.getSessionId(),
          workspace_id: workspaceId,
          resource_id: uploadedId,
          action: 'set_group',
          group: targetGroupForUploads,
        });
        uploads[index] = organized;
        await patchResourceRecords([organized]);
      } catch {
        // Keep the uploaded resource even if automatic folder placement fails.
      }
    }
  }
  const uploadedResourceIds = uploads
    .map((upload) => asString(asRecord(upload)?.id))
    .filter((value): value is string => Boolean(value));
  if (uploadedResourceIds.length > 0) {
    const stageRequest = {
      session_id: context.getSessionId(),
      workspace_id: workspaceId,
      resource_ids: uploadedResourceIds,
    };
    await showImportStage(hostCommandCopy(lang, 'importStageParsingStructure'));
    try {
      await context.sidecarClient.postJson<unknown>(
        sidecarPort,
        '/v1/library/canonicalize/analyze',
        stageRequest,
        { timeoutMs: RESOURCE_INDEX_TIMEOUT_MS },
      );
    } catch {
      // Older sidecars without the staged endpoints still index normally.
    }
    await showImportStage(hostCommandCopy(lang, 'importStageGeneratingMarkdown'));
    let materializedItems: Record<string, unknown>[] = [];
    try {
      const materialized = await context.sidecarClient.postJson<unknown>(
        sidecarPort,
        '/v1/library/canonicalize/materialize',
        stageRequest,
        { timeoutMs: RESOURCE_INDEX_TIMEOUT_MS },
      );
      materializedItems = Array.isArray(asRecord(materialized)?.items)
        ? (asRecord(materialized)?.items as unknown[])
            .map((item) => asRecord(item))
            .filter((item): item is Record<string, unknown> => Boolean(item))
        : [];
    } catch {
      // Fallback: indexing builds the canonical document itself.
    }
    const imageCount = materializedItems.reduce(
      (total, item) => total + (asNumber(item.asset_count) ?? 0),
      0,
    );
    const tableCount = materializedItems.reduce(
      (total, item) => total + (asNumber(item.table_count) ?? 0),
      0,
    );
    if (imageCount > 0 || tableCount > 0) {
      await showImportStage(
        hostCommandCopy(lang, 'importStageExtractedSummary', { images: imageCount, tables: tableCount }),
      );
    }
  }
  await showImportStage(hostCommandCopy(lang, 'importStageBuildingIndex'));
  // Parsing Word/PowerPoint/PDF sources into Markdown and indexing them can
  // take tens of seconds; keep one honest visible stage instead of a silent
  // wait. The final command message still reports the real per-resource result.
  const runIndex = () =>
    indexUploadedResources(
      context,
      sidecarPort,
      workspaceId,
      uploads,
      recordIndexed,
    );
  const indexResult =
    typeof vscode.window.withProgress === 'function' &&
    vscode.ProgressLocation?.Notification !== undefined
      ? await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: hostCommandCopy(lang, 'importStageProgressTitle'),
            cancellable: false,
          },
          runIndex,
        )
      : await runIndex();
  const indexed = indexResult.indexed;
  let summaryRefreshed = true;
  await showImportStage(hostCommandCopy(lang, 'importStageRefreshingLibrary'));
  try {
    const summary = await context.sidecarClient.getJson<unknown>(
      status.port,
      withWorkspaceQuery('/memory/summary', context),
    );
    await context.patchWorkbenchData(
      mergeMemorySummarySnapshot(
        context.getHostState().bootstrap,
        summary,
        getRuntimeWorkspaceId(context),
      ),
    );
  } catch {
    summaryRefreshed = false;
  }

  importStageHandle?.dispose?.();
  const completed = failedUploads === 0 && indexResult.failedCount === 0 && summaryRefreshed;
  return {
    ok: completed,
    message: buildResourceImportMessage({
      uploadsCount: uploads.length,
      indexedCount: indexed.length,
      failedUploads,
      failedIndexes: indexResult.failedCount,
      summaryRefreshed,
      truncated,
      skippedUnsupported,
      sourceMode: sourceMode.value,
      language: lang,
    }),
    data: indexed.length > 0 ? indexed : uploads,
  };
}

export function isResourceCapturePayloadRecord(payload: unknown): Record<string, unknown> {
  return payload && typeof payload === 'object' && !Array.isArray(payload)
    ? (payload as Record<string, unknown>)
    : {};
}

/** Internal bridge: the webview's "add by URL" capture, answered synchronously. */
export async function captureResourceCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const admissionBlock = resourceMutationAdmissionBlock(context);
  if (admissionBlock) {
    return admissionBlock;
  }
  const lang = resourceResponseLanguage(context);

  if (!(await context.trustGuard.ensureTrusted('capture a resource from a URL'))) {
    return { ok: false, message: hostCommandCopy(lang, 'trustRequiredCapture') };
  }

  const request = isResourceCapturePayloadRecord(payload);
  const workspaceId = getRuntimeWorkspaceId(context);
  const sessionId = context.getSessionId();
  const url = asString(request.url)?.trim() ?? '';
  if (!url || !/^https?:\/\//i.test(url)) {
    return libraryFailure('captureInvalidUrl', lang);
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return libraryFailure('captureFetchFailed', lang, sidecarStatusMessage(status, lang) ?? hostCommandCopy(lang, 'sidecarUnavailable'));
  }
  if ((request.workspace_id && request.workspace_id !== workspaceId) || workspaceId !== getRuntimeWorkspaceId(context)) {
    return { ok: false, message: hostCommandCopy(lang, 'projectChangedResubmitCapture') };
  }

  const title = asString(request.title)?.trim();
  const focusId = asString(request.bind_focus_id ?? request.bindFocusId)?.trim();
  const selection = asString(request.selection)?.trim();
  const captureMode = request.capture_mode === 'selection' || request.capture_mode === 'link'
    ? request.capture_mode : undefined;
  const planId = asString(request.bind_plan_id)?.trim();
  const planRevision = request.bind_plan_revision;
  const targetDir = asString(request.target_dir ?? request.targetDir)?.trim();
  const clientCaptureId = asString(request.client_capture_id ?? request.clientCaptureId)?.trim() ||
    `library-capture-${Date.now().toString(36)}`;
  try {
    const captured = await context.sidecarClient.postJson<unknown>(
      status.port,
      '/resources/capture',
      {
        session_id: sessionId,
        workspace_id: workspaceId || asString(request.workspace_id)?.trim() || undefined,
        url,
        kind: asString(request.kind)?.trim() || 'web',
        ...(title ? { title } : {}),
        ...(focusId ? { bind_focus_id: focusId } : {}),
        ...(planId ? { bind_plan_id: planId } : {}),
        ...(typeof planRevision === 'number' && Number.isInteger(planRevision) ? { bind_plan_revision: planRevision } : {}),
        ...(captureMode ? { capture_mode: captureMode } : {}),
        ...(selection ? { selection } : {}),
        ...(request.download === true ? { download: true } : {}),
        ...(targetDir ? { target_dir: targetDir } : {}),
        client_capture_id: clientCaptureId,
      },
      { timeoutMs: RESOURCE_CAPTURE_TIMEOUT_MS },
    );
    const record = asRecord(captured) ?? {};
    const deduped = asBoolean(record.deduped) === true;
    // The response doubles as the refreshed resource record (the sidecar
    // returns the full ResourceRecord shape plus capture extras), so one
    // patch puts it straight into the library snapshot the webview waits on.
    if (workspaceId === getRuntimeWorkspaceId(context) && sessionId === context.getSessionId()) {
      await context.patchWorkbenchData(
        mergeResourceRecords(context.getHostState().bootstrap, [captured]),
      );
    }
    if (captureMode && workspaceId === getRuntimeWorkspaceId(context) && sessionId === context.getSessionId()) {
      // Selection/link saves also update the learning ledger and can change a
      // formal plan. Keep the resource receipt valid if a follow-up read fails.
      try {
        await refreshResourceLearningState(context, status.port);
      } catch {
        context.outputChannel.appendLine('[resources] Could not refresh the learning snapshot after capture.');
      }
    }
    const capturedTitle = asString(record.name ?? record.title)?.trim() || url;
    return {
      ok: true,
      message: deduped
        ? hostCommandCopy(lang, 'captureAlreadyInLibrary', { title: capturedTitle })
        : capturedTitle,
      data: captured,
    };
  } catch (error) {
    const detail = errorSidecarDetail(error);
    return libraryFailure('captureFetchFailed', lang, detail);
  }
}

/** Internal bridge: save one resource's owned snapshot through the OS save flow. */
export async function exportResourceCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const language = resourceResponseLanguage(context);
  if (!(await context.trustGuard.ensureTrusted('export a resource'))) {
    return { ok: false, message: hostCommandCopy(language, 'trustRequiredExport') };
  }

  const request = isResourceCapturePayloadRecord(payload);
  const resourceId = asString(request.resource_id ?? request.resourceId)?.trim();
  const requestedFormat =
    asString(request.format)?.trim().toLowerCase() === 'pdf' ? 'pdf' : 'markdown';
  const resource = resourceId
    ? context.getHostState().bootstrap.resources.find((item) => item.id === resourceId)
    : undefined;
  if (!resource) {
    return libraryFailure('exportNotFound', language);
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return libraryFailure('serviceUnavailable', language);
  }

  const workspaceId = getRuntimeWorkspaceId(context);
  const sessionId = context.getSessionId();
  const query = new URLSearchParams({ resource_id: resource.id });
  if (requestedFormat === 'pdf') {
    query.set('format', 'pdf');
  }
  if (sessionId) {
    query.set('session_id', sessionId);
  }
  if (workspaceId) {
    query.set('workspace_id', workspaceId);
  }

  let bytes: Buffer;
  let filename: string | undefined;
  try {
    const exported = await context.sidecarClient.getBytes(
      status.port,
      `/v1/library/resources/export?${query.toString()}`,
      { timeoutMs: RESOURCE_CAPTURE_TIMEOUT_MS },
    );
    bytes = exported.bytes;
    filename = exported.filename || resource.title.trim() || resource.id;
  } catch (error) {
    const statusCode = (error as { statusCode?: unknown }).statusCode;
    if (statusCode === 404) {
      return libraryFailure('exportNotFound', language);
    }
    if (statusCode === 409) {
      return libraryFailure('exportNoSnapshot', language);
    }
    return libraryFailure('exportSaveFailed', language, errorSidecarDetail(error));
  }

  const sanitize = (value: string) => value.replace(/[\\/:*?"<>|]/g, '_').trim() || 'resource';
  const normalizedFilename =
    requestedFormat === 'pdf' && !sanitize(filename).toLowerCase().endsWith('.pdf')
      ? `${sanitize(filename).replace(/\.md$/i, '')}.pdf`
      : sanitize(filename);
  const defaultUri = vscode.workspace.workspaceFile
    ? vscode.Uri.joinPath(vscode.Uri.file(path.dirname(vscode.workspace.workspaceFile.fsPath)), normalizedFilename)
    : undefined;
  const target = await vscode.window.showSaveDialog({
    defaultUri,
    saveLabel: hostCommandCopy(language, 'exportSaveLabel'),
    filters:
      requestedFormat === 'pdf'
        ? { PDF: ['pdf'] }
        : { Markdown: ['md'] },
  });
  if (!target) {
    // Report the cancellation as a normal outcome (not `cancelled`): a
    // cancelled status would suppress every message and leave the reader
    // waiting on a save flow the user explicitly dismissed.
    return libraryFailure('exportSaveCancelled', language);
  }

  try {
    await vscode.workspace.fs.writeFile(target, bytes);
  } catch (error) {
    return libraryFailure('exportSaveFailed', language, error instanceof Error ? error.message : String(error));
  }
  return { ok: true, message: libraryCopy('exportSucceeded', language, sanitize(filename)), data: { path: target.fsPath } };
}

/**
 * Markdown-only library migration bridge.
 *
 * The webview posts one `command/execute` carrying a per-request
 * `operationId`; the host answers with a `library/migration` message that
 * carries the same id — the same correlation pattern as `library/folders`.
 * The dry-run is the default: the destructive pass only runs when the same
 * surface that showed the preview confirms it once.
 */
export async function markdownOnlyMigrationCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const request = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : undefined;
  const operationId = typeof request?.operationId === 'string' ? request.operationId.trim() : '';
  const dryRun = request?.dryRun !== false;
  const confirm = request?.confirm === true;
  const language = resourceResponseLanguage(context);

  const answer = async (ok: boolean, message: string, summary?: MarkdownOnlyMigrationSummary) => {
    if (!operationId) {
      return;
    }
    await context.workbench.postMessage({
      type: 'library/migration',
      payload: { operationId, ok, message, ...(summary ? { summary } : {}) },
    });
  };

  if (!dryRun && !confirm) {
    // The server refuses an unconfirmed destructive pass. Say so locally
    // instead of asking the sidecar for a pass it will reject.
    const message = libraryCopy('migrationConfirmationRequired', language);
    await answer(false, message);
    return { ok: false, curated: true, message };
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    const message = libraryCopy('serviceUnavailable', language);
    await answer(false, message);
    return { ok: false, curated: true, message };
  }

  const workspaceId = getRuntimeWorkspaceId(context);
  const sessionId = context.getSessionId();
  try {
    const summary = await context.sidecarClient.postJson<MarkdownOnlyMigrationSummary>(
      status.port,
      '/v1/library/migration/markdown-only',
      {
        workspace_id: workspaceId,
        session_id: sessionId,
        dry_run: dryRun,
        confirm,
      },
      { timeoutMs: RESOURCE_CAPTURE_TIMEOUT_MS },
    );
    await answer(true, '', summary);
    return { ok: true, data: summary };
  } catch (error) {
    const message = libraryCopy('migrationFailed', language, errorSidecarDetail(error));
    await answer(false, message);
    return { ok: false, curated: true, message };
  }
}

function validateResourceUrl(value: string, lang: ComposerLanguage = 'en-US'): string | undefined {
  if (!value.trim()) {
    return hostCommandCopy(lang, 'resourceUrlValidateEmpty');
  }
  try {
    const url = new URL(value.trim());
    if (!['http:', 'https:'].includes(url.protocol)) {
      return hostCommandCopy(lang, 'resourceUrlValidateHttp');
    }
  } catch {
    return hostCommandCopy(lang, 'resourceUrlValidateInvalid');
  }
  return undefined;
}

function inferUrlTitle(source: string): string {
  try {
    const url = new URL(source);
    const lastPathSegment = url.pathname.split('/').filter(Boolean).pop();
    return lastPathSegment || url.hostname || source;
  } catch {
    return source;
  }
}

function captureKindForUrl(source: string): 'web' | 'pdf' | 'github_repo' {
  try {
    const url = new URL(source);
    if (
      /^(?:www\.)?github\.com$/i.test(url.hostname) &&
      /^\/[^/]+\/[^/]+/.test(url.pathname)
    ) {
      return 'github_repo';
    }
    if (/\.pdf$/i.test(url.pathname)) {
      return 'pdf';
    }
  } catch {
    // The sidecar performs the real validation; malformed URLs fall back to web.
  }
  return 'web';
}

async function uploadLocalFiles(
  context: CommandContext,
  port: number,
  workspaceId: string,
  filePaths: string[],
  collectionRoot?: string,
  onUploaded?: ResourceRecordObserver,
  skipCollectionMaterialization = false,
): Promise<ResourceUploadBatchResult> {
  const uploads: unknown[] = [];
  let failedCount = 0;
  for (const filePath of filePaths) {
    const collectionPath =
      collectionRoot && !skipCollectionMaterialization
        ? collectionPathForFile(filePath, collectionRoot)
        : undefined;
    let upload: unknown;
    try {
      // These paths come from the native file/folder picker. Import their
      // bytes through the local host so the sidecar never needs broader
      // filesystem access (including when the current project is remote).
      const content = await fs.readFile(filePath);
      upload = await context.sidecarClient.postJson<unknown>(port, '/resource/upload', {
        session_id: context.getSessionId(),
        workspace_id: workspaceId,
        kind: detectResourceKind(filePath),
        name: basenameFs(filePath),
        source: filePath,
        content: content.toString('base64'),
        content_encoding: 'base64',
        tags: [],
        ...(collectionPath
          ? {
              collection_path: collectionPath,
              collection_root: collectionRoot,
            }
          : {}),
      });
    } catch {
      failedCount += 1;
      continue;
    }
    uploads.push(upload);
    await onUploaded?.(upload);
  }
  return { uploads, failedCount };
}

function collectionPathForFile(filePath: string, collectionRoot: string): string | undefined {
  const windowsStyle =
    looksLikeWindowsAbsolutePath(filePath) || looksLikeWindowsAbsolutePath(collectionRoot);
  const root = windowsStyle ? path.win32.normalize(collectionRoot) : path.resolve(collectionRoot);
  const file = windowsStyle ? path.win32.normalize(filePath) : path.resolve(filePath);
  const relativePath = windowsStyle ? path.win32.relative(root, file) : path.relative(root, file);
  const separator = windowsStyle ? '\\' : path.sep;
  if (
    !relativePath ||
    relativePath === '.' ||
    relativePath === '..' ||
    relativePath.startsWith(`..${separator}`) ||
    (windowsStyle ? path.win32.isAbsolute(relativePath) : path.isAbsolute(relativePath))
  ) {
    return undefined;
  }

  const rootName = basenameFs(root).trim();
  const relativeSegments = relativePath
    .split(/[\\/]+/)
    .map((segment) => segment.trim())
    .filter((segment) => segment && segment !== '.' && segment !== '..');
  if (!rootName || relativeSegments.length === 0) {
    return undefined;
  }

  return [rootName, ...relativeSegments].join('/');
}

async function uploadInlineResources(
  context: CommandContext,
  port: number,
  workspaceId: string,
  resources: InlineResourceUpload[],
  onUploaded?: ResourceRecordObserver,
): Promise<ResourceUploadBatchResult> {
  const uploads: unknown[] = [];
  let failedCount = 0;
  for (const resource of resources) {
    let upload: unknown;
    try {
      upload = await context.sidecarClient.postJson<unknown>(port, '/resource/upload', {
        session_id: context.getSessionId(),
        workspace_id: workspaceId,
        kind: resource.kind,
        name: resource.name,
        source: resource.source,
        content: resource.content,
        content_encoding: resource.contentEncoding,
        tags: resource.tags,
        source_type: resource.sourceType,
        source_items: resource.sourceItems,
      });
    } catch {
      failedCount += 1;
      continue;
    }
    uploads.push(upload);
    await onUploaded?.(upload);
  }
  return { uploads, failedCount };
}

async function collectImportableFiles(
  folderPath: string,
  limit: number,
): Promise<{ files: string[]; truncated: boolean; skippedUnsupported: number }> {
  const collected: string[] = [];
  const pending: string[] = [folderPath];
  let truncated = false;
  let skippedUnsupported = 0;

  while (pending.length > 0 && collected.length < limit) {
    const currentPath = pending.shift();
    if (!currentPath) {
      continue;
    }

    const entries = await fs.readdir(currentPath, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));

    for (const entry of entries) {
      if (entry.name.startsWith('.')) {
        continue;
      }

      const absolutePath = path.join(currentPath, entry.name);
      if (entry.isDirectory()) {
        if (shouldSkipDirectory(entry.name)) {
          continue;
        }
        pending.push(absolutePath);
        continue;
      }

      if (!entry.isFile()) {
        continue;
      }

      if (!isSupportedResourceFile(absolutePath)) {
        skippedUnsupported += 1;
        continue;
      }

      collected.push(absolutePath);
      if (collected.length >= limit) {
        truncated = true;
        break;
      }
    }
  }

  return { files: collected, truncated, skippedUnsupported };
}

function buildResourceImportMessage(input: {
  uploadsCount: number;
  indexedCount: number;
  failedUploads: number;
  failedIndexes: number;
  summaryRefreshed: boolean;
  truncated: boolean;
  skippedUnsupported: number;
  sourceMode: ResourceSourceMode;
  language?: ComposerLanguage;
}): string {
  const {
    uploadsCount,
    indexedCount,
    failedUploads,
    failedIndexes,
    summaryRefreshed,
    truncated,
    skippedUnsupported,
    sourceMode,
    language,
  } = input;
  const lang = language ?? 'en-US';
  if (uploadsCount === 0) {
    const failedSummary =
      failedUploads > 0
        ? hostCommandCopy(lang, 'importFailedFilesRetry', {
            count: failedUploads,
            files: formatFileCount(failedUploads),
          })
        : hostCommandCopy(lang, 'importNoneAdded');
    const skippedSummary =
      skippedUnsupported > 0
        ? ` ${hostCommandCopy(lang, 'importSkippedHint', {
            count: skippedUnsupported,
            files: formatFileCount(skippedUnsupported),
          })}`
        : '';
    return `${failedSummary}${skippedSummary}`.trim();
  }
  const importedSummary = truncated
    ? sourceMode === 'folder' || sourceMode === 'workspace'
      ? hostCommandCopy(lang, 'importSummaryTruncatedFolder', { count: uploadsCount })
      : hostCommandCopy(lang, 'importSummaryTruncated', { count: uploadsCount })
    : hostCommandCopy(lang, 'importSummaryDone', { count: uploadsCount });
  const indexedSummary =
    indexedCount > 0
      ? hostCommandCopy(lang, 'importSummaryIndexed', { count: indexedCount })
      : lang === 'zh-CN'
        ? '。'
        : '.';
  const skippedSummary =
    skippedUnsupported > 0
      ? ` ${hostCommandCopy(lang, 'importSummarySkipped', { count: skippedUnsupported })}`
      : '';
  const failedUploadSummary =
    failedUploads > 0
      ? ` ${hostCommandCopy(lang, 'importPartialFailedUploads', {
          count: failedUploads,
          files: formatFileCount(failedUploads),
          importedWord: uploadsCount === 1 ? 'resource' : 'resources',
          otherWord: failedUploads === 1 ? 'file' : 'files',
        })}`
      : '';
  const failedIndexSummary =
    failedIndexes > 0
      ? ` ${hostCommandCopy(lang, 'importPartialFailedIndex', {
          count: failedIndexes,
          resources: formatResourceCount(failedIndexes),
          verb: failedIndexes === 1 ? 'needs' : 'need',
        })}`
      : '';
  const summaryRefreshNotice = summaryRefreshed
    ? ''
    : ` ${hostCommandCopy(lang, 'importSummaryNotRefreshed')}`;
  return `${importedSummary}${indexedSummary}${skippedSummary}${failedUploadSummary}${failedIndexSummary}${summaryRefreshNotice}`.trim();
}

function shouldSkipDirectory(name: string): boolean {
  return [
    'node_modules',
    'dist',
    'build',
    '.git',
    '.next',
    '.nuxt',
    '.turbo',
    'coverage',
    '.venv',
    'venv',
    '__pycache__',
  ].includes(name);
}

function isSupportedResourceFile(filePath: string): boolean {
  return SUPPORTED_RESOURCE_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function detectResourceKind(filePath: string): ResourceUploadKind {
  const extension = path.extname(filePath).toLowerCase();
  if (extension === '.pdf') {
    return 'pdf';
  }
  if (extension === '.epub') {
    return 'epub';
  }
  if (['.docx', '.docm'].includes(extension)) {
    return 'docx';
  }
  if (['.pptx', '.pptm'].includes(extension)) {
    return 'pptx';
  }
  if (['.html', '.htm', '.xhtml'].includes(extension)) {
    return 'html';
  }
  if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg'].includes(extension)) {
    return 'image';
  }
  if (['.md', '.markdown'].includes(extension)) {
    return 'markdown';
  }
  if (
    ['.py', '.ts', '.tsx', '.js', '.jsx', '.json', '.yaml', '.yml', '.toml', '.ipynb'].includes(
      extension,
    )
  ) {
    return 'code';
  }
  if (['.txt', '.rst'].includes(extension)) {
    return 'text';
  }
  if (['.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v'].includes(extension)) {
    return 'video';
  }
  return 'text';
}

function parseInlineResourceUploads(
  payload: unknown,
  lang: ComposerLanguage = 'en-US',
): {
  uploads: InlineResourceUpload[];
  error?: string;
} {
  if (!payload || typeof payload !== 'object' || !('uploads' in payload)) {
    return { uploads: [] };
  }

  const rawUploads = (payload as { uploads?: unknown }).uploads;
  if (!Array.isArray(rawUploads) || rawUploads.length === 0) {
    return { uploads: [], error: hostCommandCopy(lang, 'inlineResourcesEmpty') };
  }

  const uploads: InlineResourceUpload[] = [];
  for (let index = 0; index < rawUploads.length; index += 1) {
    const parsed = parseInlineResourceUpload(rawUploads[index], index, lang);
    if (typeof parsed === 'string') {
      return { uploads: [], error: parsed };
    }
    uploads.push(parsed);
  }

  return { uploads };
}

function parseInlineResourceUpload(
  value: unknown,
  index: number,
  lang: ComposerLanguage = 'en-US',
): InlineResourceUpload | string {
  if (!value || typeof value !== 'object') {
    return hostCommandCopy(lang, 'inlineResourceNotObject', { index: index + 1 });
  }

  const record = value as {
    kind?: unknown;
    name?: unknown;
    source?: unknown;
    content?: unknown;
    contentEncoding?: unknown;
    tags?: unknown;
    sourceType?: unknown;
    sourceItems?: unknown;
  };
  const name = typeof record.name === 'string' ? record.name.trim() : '';
  if (!name) {
    return hostCommandCopy(lang, 'inlineResourceMissingName', { index: index + 1 });
  }
  const source = typeof record.source === 'string' ? record.source.trim() : '';
  if (!source) {
    return hostCommandCopy(lang, 'inlineResourceMissingSource', { index: index + 1 });
  }

  const sourceType =
    record.sourceType === 'file' || record.sourceType === 'folder' || record.sourceType === 'url'
      ? record.sourceType
      : /^https?:\/\//i.test(source)
      ? 'url'
      : 'file';
  const inferredKind = sourceType === 'url' ? 'url' : detectResourceKind(name || source);
  const kind =
    typeof record.kind === 'string' && RESOURCE_UPLOAD_KINDS.has(record.kind as ResourceUploadKind)
      ? (record.kind as ResourceUploadKind)
      : inferredKind;

  if (kind === 'url') {
    const validationError = validateResourceUrl(source, lang);
    if (validationError) {
      return hostCommandCopy(lang, 'inlineResourceInvalidUrl', {
        index: index + 1,
        error: validationError,
      });
    }
  }

  const tags = Array.isArray(record.tags)
    ? record.tags.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];
  const sourceItems = Array.isArray(record.sourceItems)
    ? record.sourceItems.filter(
        (item): item is string => typeof item === 'string' && item.trim().length > 0,
      )
    : [];

  return {
    kind,
    name,
    source,
    content: typeof record.content === 'string' ? record.content : undefined,
    contentEncoding:
      record.contentEncoding === 'utf-8' || record.contentEncoding === 'base64'
        ? record.contentEncoding
        : undefined,
    tags,
    sourceType,
    sourceItems,
  };
}

function resolveInlineUploadMode(
  uploads: InlineResourceUpload[],
  directMode: ResourceSourceMode | undefined,
): ResourceSourceMode {
  if (directMode) {
    return directMode;
  }
  if (uploads.every((upload) => upload.sourceType === 'url' || upload.kind === 'url')) {
    return 'url';
  }
  if (uploads.some((upload) => upload.sourceType === 'folder')) {
    return 'folder';
  }
  return 'files';
}
