import * as vscode from 'vscode';
import { RemoteWorkspaceGateway } from '../workspace/remoteWorkspaceGateway';
import type { WorkspaceGateway } from '../workspace/workspaceGateway';
import { isBinarySnapshotPath, isRemoteSnapshotUriWithinRoot, mapRemoteSnapshotContentEntry, readExplicitBinarySnapshotEntry, resolveActiveRemotePdfUri, type WorkspaceSnapshotContentEntry } from '../commands/session/remoteBinarySnapshot';
import { MAX_WORKSPACE_SNAPSHOT_FILE_BYTES } from './documentContextSafety';
import { resolveActiveWorkspaceContextForSnapshot, uriMatchesFolder } from './editorContextHelpers';

export type WorkspaceFileSnapshot = {
  is_remote: boolean;
  root_uri: string;
  files: Array<{ path: string; size?: number }>;
  contents: Record<string, WorkspaceSnapshotContentEntry>;
};

const LIST_LIMIT_LOCAL = 300;
const LIST_LIMIT_REMOTE = 400;
const CONTENT_FILE_LIMIT_LOCAL = 10;
const CONTENT_FILE_LIMIT_REMOTE = 48;
const CONTENT_CHAR_LIMIT_LOCAL = 80_000;
const CONTENT_CHAR_LIMIT_REMOTE = 400_000;
const PER_FILE_CHAR_LIMIT = 24_000;
const EXCLUDE_GLOB =
  '{**/node_modules/**,**/.git/**,**/dist/**,**/build/**,**/.venv/**,**/venv/**,**/__pycache__/**,**/.next/**,**/.turbo/**,**/target/**,**/.pytest_cache/**,**/.mypy_cache/**,**/.ruff_cache/**}';
const INCLUDE_GLOB = '**/*';
const PRIORITY_BASENAMES = new Set([
  'readme.md',
  'readme',
  'setup.py',
  'pyproject.toml',
  'requirements.txt',
  'package.json',
  'cargo.toml',
  'go.mod',
  'cmakelists.txt',
  'environment.yml',
]);

const pendingExtraPaths = new WeakMap<object, string[]>();

export function rememberRequestedWorkspaceFiles(
  owner: object,
  paths: Iterable<unknown> | undefined,
): void {
  const next = [...(pendingExtraPaths.get(owner) ?? [])];
  for (const value of paths ?? []) {
    const cleaned = String(value ?? '')
      .replace(/\\/g, '/')
      .replace(/^\.\//, '')
      .trim();
    if (cleaned && !next.includes(cleaned)) {
      next.push(cleaned);
    }
  }
  if (next.length) {
    pendingExtraPaths.set(owner, next);
  }
}

export function consumeRequestedWorkspaceFiles(owner: object): string[] {
  const paths = pendingExtraPaths.get(owner) ?? [];
  pendingExtraPaths.delete(owner);
  return paths;
}

export function noteRequestedWorkspaceFileToolResult(
  owner: object,
  toolName: unknown,
  result: unknown,
): void {
  const name = String(toolName ?? '').trim();
  if (
    name !== 'project_read' &&
    name !== 'library_write' &&
    name !== 'library_organize' &&
    name !== 'read_workspace_file' &&
    name !== 'import_workspace_file'
  ) {
    return;
  }
  if (!result || typeof result !== 'object') {
    return;
  }
  const record = result as {
    error?: unknown;
    path?: unknown;
    paths?: unknown;
    listed?: unknown;
  };
  if (String(record.error ?? '') !== 'snapshot_content_unavailable') {
    return;
  }
  rememberRequestedWorkspaceFiles(owner, [
    record.path,
    ...(Array.isArray(record.paths) ? record.paths : []),
  ]);
}

export function noteRequestedWorkspaceFilesFromSessionResponse(
  owner: object,
  response: unknown,
): void {
  if (!response || typeof response !== 'object') {
    return;
  }
  const record = response as {
    requestedWorkspaceFiles?: unknown;
    requested_workspace_files?: unknown;
  };
  const listed = record.requestedWorkspaceFiles ?? record.requested_workspace_files;
  if (Array.isArray(listed)) {
    rememberRequestedWorkspaceFiles(owner, listed);
  }
}

export async function buildWorkspaceFileSnapshot(
  owner?: object,
): Promise<WorkspaceFileSnapshot | undefined> {
  const { editor, folder } = resolveActiveWorkspaceContextForSnapshot(owner);
  if (!folder) {
    return undefined;
  }
  const extraPaths = owner ? consumeRequestedWorkspaceFiles(owner) : [];
  const isRemote =
    Boolean(vscode.env?.remoteName?.trim()) || folder.uri.scheme === 'vscode-remote';
  const listLimit = isRemote ? LIST_LIMIT_REMOTE : LIST_LIMIT_LOCAL;
  const contentFileLimit = isRemote ? CONTENT_FILE_LIMIT_REMOTE : CONTENT_FILE_LIMIT_LOCAL;
  const contentCharLimit = isRemote ? CONTENT_CHAR_LIMIT_REMOTE : CONTENT_CHAR_LIMIT_LOCAL;
  const gateway = isRemote ? remoteSnapshotGateway(owner) : undefined;

  const validExtraPaths = extraPaths.filter(
    (extra) =>
      Boolean(extra) &&
      !extra.startsWith('/') &&
      !extra.split('/').some((part) => part === '..' || part === '.'),
  );
  const extraUris = validExtraPaths.map((relative) =>
    vscode.Uri.joinPath(folder.uri, ...relative.split('/').filter(Boolean)),
  );
  const activePdfUri = isRemote && typeof vscode.Uri?.parse === 'function'
    ? resolveActiveRemotePdfUri((await import('../features/pdf/pdfjsViewer')).PdfStudyEditorProvider.getActivePdfContext(), folder.uri)
    : undefined;
  if (activePdfUri && !extraUris.some((uri) => uri.toString() === activePdfUri.toString())) {
    extraUris.push(activePdfUri);
  }

  // Fast single-RPC path for Remote-SSH / WSL / Dev Containers when the
  // protocol-v2 Companion supports batch `snapshot` (reduces ~897 serial SSH
  // round-trips down to 1 single companion request).
  if (gateway) {
    let caps;
    try {
      caps = await gateway.capabilities();
      if (!caps.companionAvailable || caps.protocolVersion !== 2) {
        throw new Error('Remote Companion is unavailable.');
      }
    } catch (error) {
      reportRemoteSnapshotFailure('find', error);
      return { is_remote: true, root_uri: folder.uri.toString(), files: [], contents: {} };
    }

    if (typeof gateway.snapshot === 'function') {
      try {
        const activeUri =
          editor && remoteUriWithinRoot(editor.document.uri, folder.uri)
            ? editor.document.uri.toString(true)
            : undefined;
        const batch = await gateway.snapshot({
          pattern: INCLUDE_GLOB,
          exclude: EXCLUDE_GLOB,
          list_limit: listLimit,
          content_file_limit: contentFileLimit,
          content_char_limit: contentCharLimit,
          per_file_char_limit: PER_FILE_CHAR_LIMIT,
          extra_uris: extraUris.map((uri) => uri.toString(true)),
          active_uri: activeUri,
        });
        const batchFiles: Array<{ path: string; size?: number }> = [];
        const seenPaths = new Set<string>();
        for (const item of batch.files) {
          const parsed = vscode.Uri.parse(item.uri, true);
          if (!remoteUriWithinRoot(parsed, folder.uri)) continue;
          const relative = vscode.workspace.asRelativePath(parsed, false).replace(/\\/g, '/');
          if (!relative || relative === parsed.fsPath || seenPaths.has(relative)) continue;
          seenPaths.add(relative);
          batchFiles.push({ path: relative, size: Number(item.size) });
        }
        const batchContents: Record<string, WorkspaceSnapshotContentEntry> = {};
        for (const entry of batch.contents) {
          const parsed = vscode.Uri.parse(entry.uri, true);
          if (!isRemoteSnapshotUriWithinRoot(parsed, folder.uri)) continue;
          const relative = vscode.workspace.asRelativePath(parsed, false).replace(/\\/g, '/');
          if (!relative || batchContents[relative]) continue;
          const languageId = editor?.document.uri.toString() === parsed.toString() ? editor.document.languageId : languageHint(relative);
          const mapped = mapRemoteSnapshotContentEntry(entry, languageId);
          if (mapped) batchContents[relative] = mapped;
        }
        return {
          is_remote: true,
          root_uri: folder.uri.toString(),
          files: batchFiles,
          contents: batchContents,
        };
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        if (!/unsupported remote operation/i.test(detail)) {
          reportRemoteSnapshotFailure('snapshot', error);
          return { is_remote: true, root_uri: folder.uri.toString(), files: [], contents: {} };
        }
      }
    }
  }

  let listed: vscode.Uri[];
  if (gateway) {
    try {
      listed = await gateway.findFiles({ pattern: INCLUDE_GLOB, exclude: EXCLUDE_GLOB, max_results: listLimit });
    } catch (error) {
      reportRemoteSnapshotFailure('find', error);
      return { is_remote: true, root_uri: folder.uri.toString(), files: [], contents: {} };
    }
  } else {
    const pattern =
      typeof vscode.RelativePattern === 'function'
        ? new vscode.RelativePattern(folder, INCLUDE_GLOB)
        : INCLUDE_GLOB;
    listed = await vscode.workspace.findFiles(pattern, EXCLUDE_GLOB, listLimit);
  }

  const files: Array<{ path: string; size?: number }> = [];
  const seen = new Set<string>();
  const STAT_CONCURRENCY = gateway ? 8 : 16;
  const candidateListed = listed.filter((uri) => !isRemote || remoteUriWithinRoot(uri, folder.uri));
  for (let offset = 0; offset < candidateListed.length; offset += STAT_CONCURRENCY) {
    const batch = candidateListed.slice(offset, offset + STAT_CONCURRENCY);
    const resolvedBatch = await Promise.all(
      batch.map(async (uri) => {
        const relative = vscode.workspace.asRelativePath(uri, false);
        if (!relative || relative === uri.fsPath) {
          return undefined;
        }
        const normalized = relative.replace(/\\/g, '/');
        try {
          const size = Number((await (gateway ? gateway.stat(uri) : vscode.workspace.fs.stat(uri))).size);
          return { path: normalized, size };
        } catch (error) {
          if (gateway) {
            reportRemoteSnapshotFailure('stat', error);
            return undefined;
          }
          return { path: normalized, size: undefined };
        }
      }),
    );
    for (const item of resolvedBatch) {
      if (item && !seen.has(item.path)) {
        files.push(item);
        seen.add(item.path);
      }
    }
  }
  for (const extra of validExtraPaths) {
    if (!seen.has(extra)) {
      let size: number | undefined;
      if (gateway) {
        try { size = (await gateway.stat(vscode.Uri.joinPath(folder.uri, ...extra.split('/')))).size; }
        catch (error) { reportRemoteSnapshotFailure('stat', error); continue; }
      }
      files.push({ path: extra, ...(size !== undefined ? { size } : {}) });
      seen.add(extra);
    }
  }

  const contents: Record<string, WorkspaceSnapshotContentEntry> = {};
  const explicitUriSet = new Set([...extraUris.map((u) => u.toString()), ...(activePdfUri ? [activePdfUri.toString()] : [])]);
  let usedChars = 0, usedBinaryBytes = 0;
  const ranked = [...listed].sort((left, right) => {
    const leftPath = vscode.workspace.asRelativePath(left, false).replace(/\\/g, '/');
    const rightPath = vscode.workspace.asRelativePath(right, false).replace(/\\/g, '/');
    return contentPriority(leftPath) - contentPriority(rightPath);
  });
  const prioritized: vscode.Uri[] = [...extraUris];
  if (editor && uriMatchesFolder(editor.document.uri, folder)) {
    prioritized.push(editor.document.uri);
  }
  for (const uri of ranked) {
    if (prioritized.length >= contentFileLimit + extraUris.length) {
      break;
    }
    if (!prioritized.some((item) => item.toString() === uri.toString())) {
      prioritized.push(uri);
    }
  }

  const sizeByPath = new Map(files.map((item) => [item.path, item.size]));
  for (const uri of prioritized) {
    const isExplicit = explicitUriSet.has(uri.toString());
    if (!isExplicit && usedChars >= contentCharLimit) break;
    if (isRemote && !isRemoteSnapshotUriWithinRoot(uri, folder.uri)) continue;
    const relative = vscode.workspace.asRelativePath(uri, false).replace(/\\/g, '/');
    const knownSize = sizeByPath.get(relative);
    if (!relative || contents[relative]) continue;
    const languageId = editor?.document.uri.toString() === uri.toString() ? editor.document.languageId : languageHint(relative);
    if (isExplicit && isBinarySnapshotPath(relative)) {
      const bin = await readExplicitBinarySnapshotEntry(uri, gateway, usedBinaryBytes, languageId);
      if (bin) { contents[relative] = bin.entry; usedBinaryBytes += bin.byteLength; }
      continue;
    }
    if (typeof knownSize === 'number' && knownSize > MAX_WORKSPACE_SNAPSHOT_FILE_BYTES) continue;
    const text = await readWorkspaceText(uri, PER_FILE_CHAR_LIMIT, gateway);
    if (text === undefined || usedChars >= contentCharLimit) continue;
    contents[relative] = { content: text, language_id: languageId };
    usedChars += text.length;
  }

  return {
    is_remote: isRemote,
    root_uri: folder.uri.toString(),
    files,
    contents,
  };
}

function contentPriority(relativePath: string): number {
  const lower = relativePath.toLowerCase();
  const base = lower.split('/').pop() || lower;
  const depth = relativePath.split('/').filter(Boolean).length;
  if (PRIORITY_BASENAMES.has(base)) {
    return depth;
  }
  if (lower.endsWith('.md')) {
    return 10 + depth;
  }
  if (/\.(?:py|ts|tsx|js|jsx|go|rs|c|cc|cpp|h|hpp|java|kt|swift)$/.test(lower)) {
    return 20 + depth;
  }
  return 40 + depth;
}

function remoteUriWithinRoot(uri: vscode.Uri, root: vscode.Uri): boolean {
  return isRemoteSnapshotUriWithinRoot(uri, root);
}

function remoteSnapshotGateway(owner?: object): WorkspaceGateway {
  const candidate = owner && 'workspaceGateway' in owner ? owner.workspaceGateway : undefined;
  if (candidate && typeof candidate === 'object' &&
      'capabilities' in candidate && typeof candidate.capabilities === 'function' &&
      'findFiles' in candidate && typeof candidate.findFiles === 'function' &&
      'stat' in candidate && typeof candidate.stat === 'function' &&
      'readFile' in candidate && typeof candidate.readFile === 'function') return candidate as WorkspaceGateway;
  return new RemoteWorkspaceGateway(vscode.env.remoteName);
}

function reportRemoteSnapshotFailure(operation: string, error: unknown): void {
  console.warn(`[workspace-snapshot] remote ${operation} unavailable (${error instanceof Error ? error.name : 'Request failed'})`);
}

async function readWorkspaceText(uri: vscode.Uri, maxChars: number, gateway?: WorkspaceGateway): Promise<string | undefined> {
  try {
    const bytes = await (gateway ? gateway.readFile(uri) : vscode.workspace.fs.readFile(uri));
    if (bytes.byteLength > MAX_WORKSPACE_SNAPSHOT_FILE_BYTES || bytes.includes(0)) {
      return undefined;
    }
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    if (!text.trim()) {
      return undefined;
    }
    return text.length > maxChars ? text.slice(0, maxChars) : text;
  } catch (error) {
    if (gateway) reportRemoteSnapshotFailure('read', error);
    return undefined;
  }
}

function languageHint(relativePath: string): string | undefined {
  const extension = relativePath.split('.').pop()?.toLowerCase();
  const map: Record<string, string> = {
    py: 'python',
    ts: 'typescript',
    tsx: 'typescriptreact',
    js: 'javascript',
    jsx: 'javascriptreact',
    go: 'go',
    rs: 'rust',
    md: 'markdown',
    json: 'json',
  };
  return extension ? map[extension] : undefined;
}
