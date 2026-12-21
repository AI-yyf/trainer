import * as vscode from "vscode";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { CommandContext } from "../../core/commandContext";
import { attachPreviewAssetUris } from "../../core/previewAssetUris";
import type { BootstrapData, CommandExecutionResult, ResourceDetailRecordView, ResourceRecordView, SidecarStatus } from "../../core/types";
import type { ManagedDataFolderChangeResult } from "../../core/sidecarProcessManager";
import { mergeMemorySummarySnapshot, resetWorkbenchAfterRuntimeDataChange } from "../../core/workbenchData";
import { rehydrateWorkbenchRuntime } from "../../core/runtimeRehydration";
import { sidecarStatusMessage } from "../../core/sidecarStatusCopy";
import { getRuntimeWorkspaceId, withWorkspaceQuery } from "../workspaceContext";
import { basenameFs, normalizeFsPath } from "../../core/workspaceRoots";
import type { ComposerLanguage } from "../../../../shared/src/types";
import { hostCommandCopy } from "../hostCommandCopy";
import { runtimeDataRootUnder } from "../workspaceAdmissionCommands";
import { resourceMutationAdmissionBlock, resourceResponseLanguage, extractSandboxStatePreview, normalizeResourceDetailRecord, normalizeSandboxPreview, normalizeSandboxState, normalizeWorkbenchAssetUri, asRecord, asString } from "./shared";
import { findResourceDetailByPreviewPath } from "./trashAndSearch";

export async function restoreSandboxPathCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const admissionBlock = resourceMutationAdmissionBlock(context);
  if (admissionBlock) {
    return admissionBlock;
  }
  const lang = resourceResponseLanguage(context);

  if (!(await context.trustGuard.ensureTrusted('restore sandbox resources'))) {
    return { ok: false, message: hostCommandCopy(lang, 'trustRequiredSandboxRestore') };
  }

  const sandboxPath =
    payload && typeof payload === 'object' && 'path' in payload
      ? (payload as { path?: unknown }).path
      : undefined;
  if (typeof sandboxPath !== 'string' || !sandboxPath.trim()) {
    return { ok: false, message: hostCommandCopy(lang, 'sandboxNoPathProvided') };
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? hostCommandCopy(lang, 'sidecarUnavailable') };
  }

  const workspace = context.getHostState().workspace;
  const sandboxState = await context.sidecarClient.postJson<unknown>(status.port, '/v1/library/sandbox/action', {
    op: 'restore', session_id: context.getSessionId(),
    workspace_id: getRuntimeWorkspaceId(context),
    path: sandboxPath,
    // Ordinary restore is not organize-confirm; never claim destructive bypass.
    explicit_destructive_policy: false,
    // Host-attested VS Code trust + remote identity (never JSON-omit undefined).
    remote_name: workspace.remoteName ?? '',
    workspace_trusted: Boolean(workspace.trusted),
  });

  await context.patchWorkbenchData({
    memory: {
      ...context.getHostState().bootstrap.memory,
      sandboxState: normalizeSandboxState(sandboxState),
    },
  } as Partial<BootstrapData>);

  return {
    ok: true,
    message: hostCommandCopy(lang, 'sandboxRestoredFromTrash'),
    data: sandboxState,
  };
}

export async function chooseManagedDataFolderCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const admissionBlock = resourceMutationAdmissionBlock(context);
  if (admissionBlock) {
    return admissionBlock;
  }
  const lang = resourceResponseLanguage(context);

  if (!(await context.trustGuard.ensureTrusted('change the Trainer managed data folder'))) {
    return { ok: false, message: hostCommandCopy(lang, 'trustRequiredChangeDataFolder') };
  }

  const workspaceFolder = context.getHostState().workspace.workspaceFolder;
  const currentFolder = context.sidecarManager.getManagedDataFolderSnapshot(workspaceFolder);
  const picks = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    defaultUri: vscode.Uri.file(currentFolder.effectivePath),
    openLabel: hostCommandCopy(lang, 'useThisFolderOpenLabel'),
    title: hostCommandCopy(lang, 'chooseDataFolderTitle'),
  });
  let targetFolder = picks?.[0]?.fsPath;
  if (!targetFolder) {
    // 原生目录对话框被取消/不可用时,允许直接输入路径(不存在则创建),
    // 首次设置永远不会在这里卡死。
    const typed = await vscode.window.showInputBox({
      prompt: hostCommandCopy(lang, 'chooseDataFolderPromptFallback'),
      placeHolder: currentFolder.effectivePath,
      ignoreFocusOut: true,
    });
    targetFolder = typed?.trim();
    if (!targetFolder) {
      return { ok: false, message: hostCommandCopy(lang, 'dataFolderCancelled') };
    }
  }

  let change;
  try {
    change = await context.sidecarManager.configureManagedDataFolder(targetFolder, workspaceFolder);
  } catch (error) {
    // 非空目录是最常见的误选:自动改用它下面一个空的 Trainer 专用子目录。
    const fallbackFolder = path.join(targetFolder, 'Trainer');
    try {
      await fs.mkdir(fallbackFolder, { recursive: true });
      change = await context.sidecarManager.configureManagedDataFolder(
        fallbackFolder,
        workspaceFolder,
      );
    } catch (fallbackError) {
      return {
        ok: false,
        message: hostCommandCopy(lang, 'dataFolderPickFailed', {
          error: error instanceof Error ? error.message : String(error),
          fallbackError: fallbackError instanceof Error ? fallbackError.message : String(fallbackError),
        }),
      };
    }
  }
  return applyManagedDataFolderChange(context, change);
}

export async function resetManagedDataFolderCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const admissionBlock = resourceMutationAdmissionBlock(context);
  if (admissionBlock) {
    return admissionBlock;
  }
  const lang = resourceResponseLanguage(context);

  if (!(await context.trustGuard.ensureTrusted('reset the Trainer managed data folder'))) {
    return { ok: false, message: hostCommandCopy(lang, 'trustRequiredResetDataFolder') };
  }

  const workspaceFolder = context.getHostState().workspace.workspaceFolder;
  const change = await context.sidecarManager.resetManagedDataFolder(workspaceFolder, {
    allowExistingTarget: true,
    copyExistingData: false,
  });
  return applyManagedDataFolderChange(context, change);
}

export async function moveManagedDataUnderRootCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const admissionBlock = resourceMutationAdmissionBlock(context);
  if (admissionBlock) {
    return admissionBlock;
  }
  const lang = resourceResponseLanguage(context);

  if (!(await context.trustGuard.ensureTrusted('move Trainer data under the workspace root'))) {
    return { ok: false, message: hostCommandCopy(lang, 'trustRequiredAdoptDataFolder') };
  }

  // Unified-root model (P0): the recommended data home is the workspace
  // root's `.trainer/runtime` data area. This reuses the exact migration
  // machinery the root-selection flow uses (configureManagedDataFolder), so
  // the move is the same vetted copy/restart path — only the destination is
  // derived from the root instead of asked from the user.
  const rootPath =
    context.getHostState().bootstrap.memory.workspace?.trainerWorkspace?.rootPath?.trim() ||
    context.trainerWorkspace.getRoot();
  if (!rootPath) {
    return {
      ok: false,
      message: hostCommandCopy(lang, 'chooseWorkspaceRootBeforeMove'),
    };
  }

  const workspaceFolder = context.getHostState().workspace.workspaceFolder;
  const targetFolder = runtimeDataRootUnder(rootPath);
  const current = context.sidecarManager.getManagedDataFolderSnapshot(workspaceFolder);
  const samePath = (left: string, right: string): boolean =>
    normalizeFsPath(left).toLowerCase() === normalizeFsPath(right).toLowerCase() ||
    left === right;
  if (samePath(current.effectivePath, targetFolder)) {
    return { ok: true, message: hostCommandCopy(lang, 'dataAlreadyUnderWorkspaceRoot') };
  }

  const change = await context.sidecarManager.configureManagedDataFolder(targetFolder, workspaceFolder, {
    allowExistingTarget: true,
  });
  return applyManagedDataFolderChange(context, change);
}

export async function chooseSandboxRootCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const admissionBlock = resourceMutationAdmissionBlock(context);
  if (admissionBlock) {
    return admissionBlock;
  }
  const lang = resourceResponseLanguage(context);

  if (!(await context.trustGuard.ensureTrusted('change the workspace sandbox root'))) {
    return { ok: false, message: hostCommandCopy(lang, 'trustRequiredChangeSandboxRoot') };
  }

  const current = context.getHostState().bootstrap;
  const defaultPath =
    current.memory.sandboxState?.sandboxRootPath ??
    current.memory.sandboxState?.rootPath ??
    current.memory.sandboxState?.workspaceRootPath ??
    current.memory.sandboxState?.activeWorkspaceRoot;
  const picks = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    defaultUri: defaultPath ? vscode.Uri.file(defaultPath) : undefined,
    openLabel: hostCommandCopy(lang, 'useAsSandboxRootLabel'),
    title: hostCommandCopy(lang, 'chooseSandboxRootTitle'),
  });
  const targetFolder = picks?.[0]?.fsPath;
  if (!targetFolder) {
    return { ok: false, message: hostCommandCopy(lang, 'sandboxRootCancelled') };
  }

  return applySandboxRootChange(context, { rootPath: targetFolder });
}

export async function resetSandboxRootCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const admissionBlock = resourceMutationAdmissionBlock(context);
  if (admissionBlock) {
    return admissionBlock;
  }
  const lang = resourceResponseLanguage(context);

  if (!(await context.trustGuard.ensureTrusted('reset the workspace sandbox root'))) {
    return { ok: false, message: hostCommandCopy(lang, 'trustRequiredResetSandboxRoot') };
  }

  return applySandboxRootChange(context, { clear: true });
}

export async function createSandboxDirectoryCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const admissionBlock = resourceMutationAdmissionBlock(context);
  if (admissionBlock) {
    return admissionBlock;
  }
  const lang = resourceResponseLanguage(context);

  if (!(await context.trustGuard.ensureTrusted('create sandbox directories'))) {
    return { ok: false, message: hostCommandCopy(lang, 'trustRequiredSandboxMkdir') };
  }

  const requestedPath =
    payload && typeof payload === 'object' && 'path' in payload
      ? (payload as { path?: unknown }).path
      : undefined;
  const directoryPath = typeof requestedPath === 'string' ? requestedPath.trim() : '';
  if (!directoryPath) {
    return { ok: false, message: hostCommandCopy(lang, 'sandboxMissingDirPath') };
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? hostCommandCopy(lang, 'sidecarUnavailable') };
  }

  const current = context.getHostState().bootstrap;
  const workspace = context.getHostState().workspace;
  const response = await context.sidecarClient.postJson<unknown>(status.port, '/v1/library/sandbox/action', {
    op: 'mkdir', workspace_id: getRuntimeWorkspaceId(context),
    path: directoryPath,
    // Ordinary mkdir is not organize-confirm; never claim destructive bypass.
    explicit_destructive_policy: false,
    // Host-attested VS Code trust + remote identity (never JSON-omit undefined).
    remote_name: workspace.remoteName ?? '',
    workspace_trusted: Boolean(workspace.trusted),
  });
  const sandboxState = normalizeSandboxState(response);
  const sandboxPreview = extractSandboxStatePreview(response);
  const selectedResourceDetail = resolveSandboxRefreshSelectedResourceDetail(
    current.resources,
    current.memory.selectedResourceDetail,
    sandboxPreview?.path,
    asString(asRecord(response)?.selected_path) ?? asString(asRecord(response)?.selectedPath),
    asString(asRecord(response)?.selected_path) ?? asString(asRecord(response)?.selectedPath),
  );
  const memoryPatch = attachPreviewAssetUris(
    {
      memory: {
        ...(current.memory ?? {}),
        sandboxState,
        sandboxPreview,
        selectedResourceDetail,
      },
    } as Partial<BootstrapData>,
    (filePath) => normalizeWorkbenchAssetUri(context.workbench.resolveWebviewUriForPath?.(filePath)),
  );
  await context.patchWorkbenchData(memoryPatch);

  return {
    ok: true,
    message: hostCommandCopy(lang, 'sandboxCreatedFolder', { path: directoryPath }),
    data: sandboxState,
  };
}

export async function createSandboxFileCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const admissionBlock = resourceMutationAdmissionBlock(context);
  if (admissionBlock) {
    return admissionBlock;
  }
  const lang = resourceResponseLanguage(context);

  if (!(await context.trustGuard.ensureTrusted('create sandbox files'))) {
    return { ok: false, message: hostCommandCopy(lang, 'trustRequiredSandboxWrite') };
  }

  const request = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const requestedPath = typeof request.path === 'string' ? request.path.trim() : '';
  const content = typeof request.content === 'string' ? request.content : '';
  if (!requestedPath) {
    return { ok: false, message: hostCommandCopy(lang, 'sandboxMissingFilePath') };
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? hostCommandCopy(lang, 'sidecarUnavailable') };
  }

  const current = context.getHostState().bootstrap;
  const workspace = context.getHostState().workspace;
  const previewResponse = await context.sidecarClient.postJson<unknown>(status.port, '/v1/library/sandbox/action', {
    op: 'write', workspace_id: getRuntimeWorkspaceId(context),
    path: requestedPath,
    content,
    create: true,
    // Ordinary write is not organize-confirm; never claim destructive bypass.
    explicit_destructive_policy: false,
    // Host-attested VS Code trust + remote identity (never JSON-omit undefined).
    remote_name: workspace.remoteName ?? '',
    workspace_trusted: Boolean(workspace.trusted),
  });
  const sandboxState = await refreshSandboxSelectionFromPreview(
    context,
    status.port,
    current,
    previewResponse,
    requestedPath,
  );

  return {
    ok: true,
    message: hostCommandCopy(lang, 'sandboxCreatedFile', { path: requestedPath }),
    data: sandboxState,
  };
}

export async function renameSandboxPathCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const admissionBlock = resourceMutationAdmissionBlock(context);
  if (admissionBlock) {
    return admissionBlock;
  }
  const lang = resourceResponseLanguage(context);

  if (!(await context.trustGuard.ensureTrusted('rename sandbox paths'))) {
    return { ok: false, message: hostCommandCopy(lang, 'trustRequiredSandboxRename') };
  }

  const request = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const sandboxPath = typeof request.path === 'string' ? request.path.trim() : '';
  const nextPath =
    typeof request.newPath === 'string'
      ? request.newPath.trim()
      : typeof request.nextPath === 'string'
        ? request.nextPath.trim()
        : '';
  if (!sandboxPath) {
    return { ok: false, message: hostCommandCopy(lang, 'sandboxNoPathProvided') };
  }
  if (!nextPath) {
    return { ok: false, message: hostCommandCopy(lang, 'sandboxMissingNextPath') };
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? hostCommandCopy(lang, 'sidecarUnavailable') };
  }

  const current = context.getHostState().bootstrap;
  const workspace = context.getHostState().workspace;
  const previewResponse = await context.sidecarClient.postJson<unknown>(status.port, '/v1/library/sandbox/action', {
    op: 'rename', workspace_id: getRuntimeWorkspaceId(context),
    path: sandboxPath,
    new_path: nextPath,
    // Ordinary rename is not organize-confirm; never claim destructive bypass.
    explicit_destructive_policy: false,
    // Host-attested VS Code trust + remote identity (never JSON-omit undefined).
    remote_name: workspace.remoteName ?? '',
    workspace_trusted: Boolean(workspace.trusted),
  });
  const sandboxState = await refreshSandboxSelectionFromPreview(
    context,
    status.port,
    current,
    previewResponse,
    sandboxPath,
  );

  return {
    ok: true,
    message: hostCommandCopy(lang, 'sandboxRenamedPath', { path: nextPath }),
    data: sandboxState,
  };
}

export async function deleteSandboxPathCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const admissionBlock = resourceMutationAdmissionBlock(context);
  if (admissionBlock) {
    return admissionBlock;
  }
  const lang = resourceResponseLanguage(context);

  if (!(await context.trustGuard.ensureTrusted('delete sandbox paths'))) {
    return { ok: false, message: hostCommandCopy(lang, 'trustRequiredSandboxDelete') };
  }

  const sandboxPath =
    payload && typeof payload === 'object' && 'path' in payload
      ? (payload as { path?: unknown }).path
      : undefined;
  if (typeof sandboxPath !== 'string' || !sandboxPath.trim()) {
    return { ok: false, message: hostCommandCopy(lang, 'sandboxNoPathProvided') };
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? hostCommandCopy(lang, 'sidecarUnavailable') };
  }

  const current = context.getHostState().bootstrap;
  const workspace = context.getHostState().workspace;
  const response = await context.sidecarClient.postJson<unknown>(status.port, '/v1/library/sandbox/action', {
    op: 'delete', workspace_id: getRuntimeWorkspaceId(context),
    path: sandboxPath,
    // Ordinary delete is not organize-confirm; never claim destructive bypass.
    explicit_destructive_policy: false,
    // Host-attested VS Code trust + remote identity (never JSON-omit undefined).
    remote_name: workspace.remoteName ?? '',
    workspace_trusted: Boolean(workspace.trusted),
  });
  const sandboxState = normalizeSandboxState(response);
  const sandboxPreview = extractSandboxStatePreview(response);
  const currentSelected = current.memory.selectedResourceDetail
    ? normalizeResourceDetailRecord(current.memory.selectedResourceDetail)
    : undefined;
  const selectedResourceDetail =
    currentSelected &&
    (currentSelected.sandboxPath === sandboxPath || currentSelected.source === sandboxPath)
      ? undefined
      : current.memory.selectedResourceDetail;
  const memoryPatch = attachPreviewAssetUris(
    {
      memory: {
        ...(current.memory ?? {}),
        sandboxState,
        sandboxPreview,
        selectedResourceDetail,
      },
    } as Partial<BootstrapData>,
    (filePath) => normalizeWorkbenchAssetUri(context.workbench.resolveWebviewUriForPath?.(filePath)),
  );
  await context.patchWorkbenchData(memoryPatch);

  return {
    ok: true,
    message: hostCommandCopy(lang, 'sandboxMovedOneToTrash'),
    data: sandboxState,
  };
}

export async function deleteSandboxPathsCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const lang = resourceResponseLanguage(context);
  const request = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const candidatePaths = Array.isArray(request.paths) ? request.paths : [];
  const paths = candidatePaths
    .map((value) => (typeof value === 'string' ? value.trim() : ''))
    .filter((value, index, items) => value.length > 0 && items.indexOf(value) === index);

  if (paths.length === 0) {
    return { ok: false, message: hostCommandCopy(lang, 'sandboxNoPathsProvided') };
  }

  let lastResult: CommandExecutionResult | undefined;
  for (const sandboxPath of paths) {
    const result = await deleteSandboxPathCommand(context, { path: sandboxPath });
    if (!result.ok) {
      return {
        ok: false,
        message: result.message || hostCommandCopy(lang, 'sandboxDeletePathFailed', { path: sandboxPath }),
        data: result.data,
      };
    }
    lastResult = result;
  }

  return {
    ok: true,
    message:
      paths.length === 1
        ? hostCommandCopy(lang, 'sandboxMovedOneToTrash')
        : hostCommandCopy(lang, 'sandboxMovedManyToTrash', { count: paths.length }),
    data: lastResult?.data,
  };
}

export async function refreshSandboxCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const lang = resourceResponseLanguage(context);
  if (!(await context.trustGuard.ensureTrusted('refresh resource sandbox capability'))) {
    return { ok: false, message: hostCommandCopy(lang, 'trustRequiredSandboxRefresh') };
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? hostCommandCopy(lang, 'sidecarUnavailable') };
  }
  const port = status.port;

  const current = context.getHostState().bootstrap;
  const refreshSelection = resolveSandboxRefreshSelection(current);
  const response = await context.sidecarClient.getJson<unknown>(
    port,
    buildSandboxStateRequestPath(context, refreshSelection),
  );
  const sandboxState = normalizeSandboxState(response);
  const sandboxPreview = extractSandboxStatePreview(response);
  const selectedResourceDetail = resolveSandboxRefreshSelectedResourceDetail(
    current.resources,
    current.memory.selectedResourceDetail,
    sandboxPreview?.path,
    refreshSelection.selectedPath,
    asString(asRecord(response)?.selected_path) ?? asString(asRecord(response)?.selectedPath),
  );
  const memoryPatch = attachPreviewAssetUris(
    {
      memory: {
        ...(current.memory ?? {}),
        sandboxState,
        sandboxPreview,
        selectedResourceDetail,
      },
    } as Partial<BootstrapData>,
    (filePath) => normalizeWorkbenchAssetUri(context.workbench.resolveWebviewUriForPath?.(filePath)),
  );
  await context.patchWorkbenchData(memoryPatch);

  return {
    ok: true,
    message: hostCommandCopy(lang, 'sandboxCapabilityRefreshed'),
    data: sandboxState,
  };
}

export async function revealSandboxPathCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const lang = resourceResponseLanguage(context);
  if (!(await context.trustGuard.ensureTrusted('open sandbox paths in the system file manager'))) {
    return { ok: false, message: hostCommandCopy(lang, 'trustRequiredSandboxOpen') };
  }

  const request = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const requestedPath = typeof request.path === 'string' ? request.path.trim() : '';
  const current = context.getHostState().bootstrap;
  const fallbackRoot =
    current.memory.sandboxState?.sandboxRootPath ??
    current.memory.sandboxState?.rootPath ??
    current.memory.sandboxState?.workspaceRootPath ??
    current.memory.sandboxState?.activeWorkspaceRoot ??
    '';
  const targetPath = requestedPath || fallbackRoot;

  if (!targetPath) {
    return { ok: false, message: hostCommandCopy(lang, 'sandboxNoPathAvailableToOpen') };
  }

  const stateFolder = context.getHostState().workspace.workspaceFolder ?? '';
  const candidateRoots = [
    current.memory.sandboxState?.sandboxRootPath,
    current.memory.sandboxState?.rootPath,
    current.memory.sandboxState?.workspaceRootPath,
    current.memory.sandboxState?.activeWorkspaceRoot,
    stateFolder,
  ]
    .map((entry) => String(entry ?? '').trim())
    .filter(Boolean);

  const resolvedAllowedRoots = await resolveRealPaths(candidateRoots);
  const resolvedTarget = await resolveTargetRealPath(targetPath);
  const normalizedTarget = resolvedTarget || normalizeFsPath(targetPath);
  const allowed = resolvedAllowedRoots.some((root) => isPathContained(normalizedTarget, root));
  if (!allowed) {
    return { ok: false, message: hostCommandCopy(lang, 'sandboxPathUnavailable', { path: targetPath }) };
  }

  try {
    await fs.access(targetPath);
  } catch {
    return { ok: false, message: hostCommandCopy(lang, 'sandboxPathUnavailable', { path: targetPath }) };
  }

  const targetUri = vscode.Uri.file(targetPath);
  const targetLabel = basenameFs(targetPath) || targetPath;
  try {
    await vscode.commands.executeCommand('revealFileInOS', targetUri);
  } catch {
    return { ok: false, message: hostCommandCopy(lang, 'sandboxRevealFailed', { target: targetLabel }) };
  }

  return {
    ok: true,
    message: hostCommandCopy(lang, 'sandboxRevealDone', { target: targetLabel }),
  };
}

async function resolveRealPaths(paths: string[]): Promise<string[]> {
  const results: string[] = [];
  for (const raw of paths) {
    const resolved = await resolveTargetRealPath(raw);
    if (resolved) {
      results.push(resolved);
    } else {
      const normalized = normalizeFsPath(raw);
      if (normalized) {
        results.push(normalized);
      }
    }
  }
  return results;
}

async function resolveTargetRealPath(target: string): Promise<string> {
  try {
    return normalizeFsPath(await fs.realpath(target));
  } catch {
    const parent = path.dirname(target);
    if (!parent || parent === target) {
      return '';
    }
    try {
      const realParent = normalizeFsPath(await fs.realpath(parent));
      return path.join(realParent, path.basename(target));
    } catch {
      return '';
    }
  }
}

function isPathContained(candidate: string, root: string): boolean {
  if (!candidate || !root) {
    return false;
  }
  if (process.platform === 'win32') {
    const c = candidate.toLowerCase();
    const r = root.toLowerCase();
    return c === r || c.startsWith(`${r}\\`) || c.startsWith(`${r}/`);
  }
  return candidate === root || candidate.startsWith(`${root}${path.sep}`);
}

function buildSandboxStateRequestPath(
  context: CommandContext,
  selection: {
    selectedPath?: string;
    previewPath?: string;
  },
): string {
  const params = new URLSearchParams();
  params.set('workspace_id', getRuntimeWorkspaceId(context));
  const sessionId = context.getSessionId();
  if (sessionId) {
    params.set('session_id', sessionId);
  }
  if (selection.selectedPath) {
    params.set('selected_path', selection.selectedPath);
  }
  if (selection.previewPath) {
    params.set('preview_path', selection.previewPath);
  }
  // Host-attested VS Code trust + remote identity so capability summary is not stuck unknown.
  const workspace = context.getHostState().workspace;
  params.set('workspace_trusted', workspace.trusted ? 'true' : 'false');
  params.set('remote_name', workspace.remoteName ?? '');
  return `/v1/library/sandbox?${params.toString()}`;
}

function resolveSandboxRefreshSelection(current: BootstrapData): {
  selectedPath?: string;
  previewPath?: string;
} {
  const currentSandboxState = asRecord(current.memory.sandboxState);
  const previewPath = current.memory.sandboxPreview?.path;
  const selectedPath =
    asString(currentSandboxState?.selectedPath) ??
    asString(currentSandboxState?.selected_path) ??
    previewPath ??
    current.memory.selectedResourceDetail?.sandboxPath ??
    current.memory.selectedResourceDetail?.source;
  return {
    selectedPath,
    previewPath,
  };
}

function extractSandboxSelectedPath(value: unknown): string | undefined {
  return asString(asRecord(value)?.selected_path) ?? asString(asRecord(value)?.selectedPath);
}

function resolveSandboxRefreshSelectedResourceDetail(
  resources: ResourceRecordView[],
  currentSelected: ResourceDetailRecordView | undefined,
  previewPath: string | undefined,
  requestedSelectedPath: string | undefined,
  responseSelectedPath: string | undefined,
): ResourceDetailRecordView | undefined {
  const candidatePaths = [previewPath, responseSelectedPath, requestedSelectedPath].filter(
    (value): value is string => Boolean(value),
  );
  if (candidatePaths.length === 0) {
    return currentSelected;
  }
  const normalizedCurrent = currentSelected ? normalizeResourceDetailRecord(currentSelected) : undefined;
  if (
    normalizedCurrent &&
    candidatePaths.some(
      (candidate) =>
        normalizedCurrent.sandboxPath === candidate || normalizedCurrent.source === candidate,
    )
  ) {
    return normalizedCurrent;
  }
  for (const candidatePath of candidatePaths) {
    const matched = findResourceDetailByPreviewPath(resources, candidatePath);
    if (matched) {
      return matched;
    }
  }
  return undefined;
}

async function refreshSandboxSelectionFromPreview(
  context: CommandContext,
  port: number,
  current: BootstrapData,
  previewResponse: unknown,
  requestedSelectedPath: string | undefined,
): Promise<Record<string, unknown>> {
  const preview = normalizeSandboxPreview(previewResponse);
  const stateResponse = await context.sidecarClient.getJson<unknown>(
    port,
    buildSandboxStateRequestPath(context, {
      selectedPath: preview.path,
      previewPath: preview.path,
    }),
  );
  const sandboxState = normalizeSandboxState(stateResponse);
  const sandboxPreview = extractSandboxStatePreview(stateResponse) ?? preview;
  const selectedResourceDetail = resolveSandboxRefreshSelectedResourceDetail(
    current.resources,
    current.memory.selectedResourceDetail,
    sandboxPreview?.path,
    requestedSelectedPath,
    extractSandboxSelectedPath(stateResponse),
  );
  const memoryPatch = attachPreviewAssetUris(
    {
      memory: {
        ...(current.memory ?? {}),
        sandboxState,
        sandboxPreview,
        selectedResourceDetail,
      },
    } as Partial<BootstrapData>,
    (filePath) => normalizeWorkbenchAssetUri(context.workbench.resolveWebviewUriForPath?.(filePath)),
  );
  await context.patchWorkbenchData(memoryPatch);
  return sandboxState;
}

async function applyManagedDataFolderChange(
  context: CommandContext,
  change: ManagedDataFolderChangeResult,
): Promise<CommandExecutionResult> {
  const lang = resourceResponseLanguage(context);
  if (!change.changed) {
    return {
      ok: true,
      message: hostCommandCopy(
        lang,
        change.next.source === 'custom' ? 'dataFolderAlreadyCustom' : 'dataFolderAlreadyRecommended',
      ),
      data: change.next,
    };
  }

  await context.setSessionId(undefined);
  await context.patchWorkbenchData(
    resetWorkbenchAfterRuntimeDataChange(context.getHostState(), getRuntimeWorkspaceId(context)),
  );
  const status = await context.sidecarManager.restart();
  if (status.lifecycle === 'ready') {
    await rehydrateWorkbenchRuntime(context, {
      ensureSidecar: false,
      syncWorkbench: true,
    });
  }

  return {
    ok: status.lifecycle === 'ready',
    message: buildManagedDataFolderChangeMessage(change, status, lang),
    data: {
      sidecar: status,
      migration: change.migration,
      resourceSandbox: change.next,
    },
  };
}

async function applySandboxRootChange(
  context: CommandContext,
  options: {
    rootPath?: string;
    clear?: boolean;
  },
): Promise<CommandExecutionResult> {
  const lang = resourceResponseLanguage(context);
  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? hostCommandCopy(lang, 'sidecarUnavailable') };
  }
  const port = status.port;
  const current = context.getHostState().bootstrap;
  const workspace = context.getHostState().workspace;
  const response = await context.sidecarClient.postJson<unknown>(port, '/v1/library/sandbox/action', {
    op: 'root', session_id: context.getSessionId(),
    workspace_id: getRuntimeWorkspaceId(context),
    root_path: options.rootPath,
    clear: Boolean(options.clear),
    // Host-attested VS Code trust + remote identity (never JSON-omit undefined).
    remote_name: workspace.remoteName ?? '',
    workspace_trusted: Boolean(workspace.trusted),
  });
  const sandboxState = normalizeSandboxState(response);
  const sandboxPreview = extractSandboxStatePreview(response);
  const summary = await context.sidecarClient.getJson<unknown>(
    port,
    withWorkspaceQuery('/v1/learning/memory?view=summary', context),
  );
  const summaryPatch = mergeMemorySummarySnapshot(
    current,
    summary,
    getRuntimeWorkspaceId(context),
  );
  const nextMemory = {
    ...(summaryPatch.memory ?? current.memory),
    sandboxState,
    sandboxPreview,
  };
  const memoryPatch = attachPreviewAssetUris(
    {
      ...summaryPatch,
      memory: nextMemory,
    } as Partial<BootstrapData>,
    (filePath) => normalizeWorkbenchAssetUri(context.workbench.resolveWebviewUriForPath?.(filePath)),
  );
  await context.patchWorkbenchData(memoryPatch);

  const nextRoot =
    asString(sandboxState['sandboxRootPath']) ??
    asString(sandboxState['rootPath']) ??
    options.rootPath;
  return {
    ok: true,
    message: options.clear
      ? hostCommandCopy(lang, 'sandboxRootResetDone')
      : hostCommandCopy(lang, 'sandboxRootFixedAt', {
          target: basenameFs(nextRoot ?? '') || nextRoot || hostCommandCopy(lang, 'selectedFolderLabel'),
        }),
    data: sandboxState,
  };
}

function buildManagedDataFolderChangeMessage(
  change: ManagedDataFolderChangeResult,
  status: SidecarStatus,
  lang: ComposerLanguage = 'en-US',
): string {
  const changeSummary = hostCommandCopy(
    lang,
    change.next.source === 'custom' ? 'managedFolderUpdatedSummary' : 'managedFolderResetSummary',
  );
  const migrationSummary =
    change.migration === 'copied'
      ? ` ${hostCommandCopy(lang, 'managedMigrationCopied')}`
      : change.migration === 'skipped_nonempty_target'
        ? ` ${hostCommandCopy(lang, 'managedMigrationSkippedNonEmpty')}`
        : change.migration === 'skipped_nested_target'
          ? ` ${hostCommandCopy(lang, 'managedMigrationSkippedNested')}`
          : change.migration === 'source_missing'
            ? ` ${hostCommandCopy(lang, 'managedMigrationSourceMissing')}`
            : '';
  const previousFolderNote = ` ${hostCommandCopy(lang, 'managedFolderPrevUnchanged')}`;
  if (status.lifecycle !== 'ready') {
    const attention = hostCommandCopy(lang, 'managedFolderSidecarAttention', {
      detail: sidecarStatusMessage(status, lang) ?? hostCommandCopy(lang, 'backendUnavailable'),
    });
    return `${changeSummary}${migrationSummary}${previousFolderNote} ${attention}`;
  }
  return `${changeSummary}${migrationSummary}${previousFolderNote} ${hostCommandCopy(lang, 'managedFolderRestartReady')}`;
}
