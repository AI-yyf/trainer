import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';

import { looksLikeWindowsAbsolutePath, normalizeFsPath } from './workspaceRoots';

/**
 * Schemes that represent VS Code chrome panels or virtual diffs rather than
 * learner-authored code files. Caching them as `lastActiveEditor` overwrites
 * the learner's real file context whenever they glance at Output or Debug.
 */
const IGNORED_EDITOR_SCHEMES = new Set([
  'output',
  'debug',
  'vscode-userdata',
  'vscode-terminal',
  'search-editor',
  'walkthrough',
  'git',
  'gitlens',
  'vscode-scm',
  'comment',
  'private',
  'extension-output',
  'webview-panel',
  'vscode-notebook-cell-output',
]);

/**
 * True when a TextDocument represents a live, usable learner document rather
 * than a closed tab or VS Code chrome panel (Output / Debug / Git diff).
 */
export function isUsableCodeDocument(document: vscode.TextDocument | undefined): boolean {
  if (!document) {
    return false;
  }
  if (document.isClosed === true) {
    return false;
  }
  const scheme = typeof document.uri?.scheme === 'string'
    ? document.uri.scheme.trim().toLowerCase()
    : '';
  if (scheme && IGNORED_EDITOR_SCHEMES.has(scheme)) {
    return false;
  }
  return true;
}

export function isUsableCodeEditor(editor: vscode.TextEditor | undefined): editor is vscode.TextEditor {
  return Boolean(editor && isUsableCodeDocument(editor.document));
}

export function resolveUsableTextEditor(
  trustGuard?: { getLastActiveEditor?: () => vscode.TextEditor | undefined },
): vscode.TextEditor | undefined {
  const active = vscode.window?.activeTextEditor;
  if (isUsableCodeEditor(active)) {
    return active;
  }
  const remembered = trustGuard?.getLastActiveEditor?.();
  if (isUsableCodeEditor(remembered)) {
    return remembered;
  }
  return undefined;
}

export async function ensureReadySidecarStatus<T extends { lifecycle: string; port?: number }>(
  sidecarManager: { getStatus(): T; ensureRunning?: () => Promise<T> },
): Promise<T> {
  const current = sidecarManager.getStatus();
  if (current.lifecycle === 'ready' && current.port) {
    return current;
  }
  return typeof sidecarManager.ensureRunning === 'function'
    ? await sidecarManager.ensureRunning()
    : current;
}

export function uriMatchesFolder(uri: vscode.Uri, folder: vscode.WorkspaceFolder): boolean {
  const uriScheme = uri.scheme ?? 'file';
  const folderScheme = folder.uri.scheme ?? 'file';
  if (uriScheme !== folderScheme || (uri.authority ?? '') !== (folder.uri.authority ?? '')) {
    return false;
  }
  const filePath = uri.fsPath;
  const folderPath = folder.uri.fsPath;
  if (uriScheme === 'file' && filePath && folderPath) {
    const normFile = normalizeFsPath(filePath);
    const normFolder = normalizeFsPath(folderPath);
    if (looksLikeWindowsAbsolutePath(normFile) || looksLikeWindowsAbsolutePath(normFolder) || process.platform === 'win32') {
      const f = normFile.toLowerCase();
      const r = normFolder.toLowerCase();
      const prefix = r.endsWith('\\') || r.endsWith('/') ? r : `${r}\\`;
      const altPrefix = r.endsWith('\\') || r.endsWith('/') ? r : `${r}/`;
      return f === r || f.startsWith(prefix) || f.startsWith(altPrefix);
    }
    const prefix = normFolder.endsWith(path.sep) ? normFolder : `${normFolder}${path.sep}`;
    return normFile === normFolder || normFile.startsWith(prefix);
  }
  if (typeof uri.path === 'string' && uri.path.length > 0 && typeof folder.uri.path === 'string' && folder.uri.path.length > 0) {
    const isWinFilePath =
      uriScheme === 'file' && (/^\/[a-zA-Z]:(?:\/|$)/.test(uri.path) || /^\/[a-zA-Z]:(?:\/|$)/.test(folder.uri.path));
    const targetPath = isWinFilePath ? uri.path.toLowerCase() : uri.path;
    const rootPath = isWinFilePath ? folder.uri.path.toLowerCase() : folder.uri.path;
    const rel = path.posix.relative(rootPath, targetPath);
    return !rel.startsWith('../') && rel !== '..' && !path.posix.isAbsolute(rel);
  }
  return false;
}

function matchFolderByRootCandidate(
  folders: readonly vscode.WorkspaceFolder[],
  candidate: string | undefined,
): vscode.WorkspaceFolder | undefined {
  const raw = String(candidate ?? '').trim();
  if (!raw) {
    return undefined;
  }
  if (raw.includes('://')) {
    return folders.find((folder) => {
      const serialized = typeof folder.uri.toString === 'function' ? folder.uri.toString() : '';
      return serialized === raw;
    });
  }
  const normalized = normalizeFsPath(raw);
  const lower = normalized.toLowerCase();
  return folders.find((folder) => {
    const folderNorm = normalizeFsPath(folder.uri.fsPath);
    if (looksLikeWindowsAbsolutePath(normalized) || looksLikeWindowsAbsolutePath(folderNorm) || process.platform === 'win32') {
      return folderNorm.toLowerCase() === lower;
    }
    return folderNorm === normalized;
  });
}

type WorkspaceFolderOwnerLike = {
  trustGuard?: { getLastActiveEditor?: () => vscode.TextEditor | undefined };
  getHostState?: () => {
    workspace?: {
      activeWorkspaceRoot?: string;
      workspaceUri?: string;
      workspaceFolder?: string;
    };
  };
};

/**
 * Resolve the active editor and sovereign WorkspaceFolder even when webview
 * focus has cleared `vscode.window.activeTextEditor` (e.g. clicking Send in
 * multi-root workspaces).
 */
export function resolveActiveWorkspaceContextForSnapshot(owner?: object): {
  editor: vscode.TextEditor | undefined;
  folder: vscode.WorkspaceFolder | undefined;
} {
  const folders = vscode.workspace?.workspaceFolders ?? [];
  const contextLike = owner && typeof owner === 'object' ? (owner as WorkspaceFolderOwnerLike) : undefined;
  const editor = resolveUsableTextEditor(contextLike?.trustGuard);
  const fromEditor = editor
    ? folders.find((candidate) => uriMatchesFolder(editor.document.uri, candidate))
    : undefined;
  if (fromEditor) {
    return { editor, folder: fromEditor };
  }
  const workspace = contextLike?.getHostState?.()?.workspace;
  const fromHostState =
    matchFolderByRootCandidate(folders, workspace?.activeWorkspaceRoot) ??
    matchFolderByRootCandidate(folders, workspace?.workspaceUri) ??
    matchFolderByRootCandidate(folders, workspace?.workspaceFolder);
  if (fromHostState) {
    return { editor, folder: fromHostState };
  }
  return { editor, folder: folders[0] };
}

const MAX_IMPORT_SCAN_CHARS = 32_768;
const MAX_IMPORT_SPECIFIERS = 16;

export function extractRelativeImportSpecifiers(content: string, languageId: string): string[] {
  const head = content.length > MAX_IMPORT_SCAN_CHARS
    ? content.slice(0, MAX_IMPORT_SCAN_CHARS)
    : content;
  const results: string[] = [];
  const seen = new Set<string>();
  const push = (specifier: string) => {
    if (!specifier.startsWith('.') || seen.has(specifier) || results.length >= MAX_IMPORT_SPECIFIERS) {
      return;
    }
    seen.add(specifier);
    results.push(specifier);
  };
  if (languageId === 'python') {
    for (const match of head.matchAll(/^\s*from\s+([.\w]+)\s+import\s+/gm)) {
      push(match[1]);
    }
    return results;
  }
  for (const match of head.matchAll(/from\s+["']([^"']+)["']/g)) {
    push(match[1]);
  }
  for (const match of head.matchAll(/import\s*\(\s*["']([^"']+)["']\s*\)/g)) {
    push(match[1]);
  }
  return results;
}

function resolvePythonCandidateBases(baseDir: string, specifier: string): string[] {
  const leadingDots = specifier.match(/^\.+/)?.[0].length ?? 0;
  const remainder = specifier.slice(leadingDots).replace(/\./g, path.sep);
  let resolvedBase = baseDir;
  for (let index = 1; index < leadingDots; index += 1) {
    resolvedBase = path.dirname(resolvedBase);
  }
  return [path.resolve(resolvedBase, remainder)];
}

export async function resolveRelativeImportPathAsync(
  baseDir: string,
  languageId: string,
  specifier: string,
): Promise<string | undefined> {
  const candidateBases =
    languageId === 'python'
      ? resolvePythonCandidateBases(baseDir, specifier)
      : [path.resolve(baseDir, specifier)];
  const extensions =
    languageId === 'python'
      ? ['.py', path.sep + '__init__.py']
      : ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', path.sep + 'index.ts', path.sep + 'index.tsx', path.sep + 'index.js'];
  for (const candidateBase of candidateBases) {
    for (const extension of extensions) {
      const candidatePath = `${candidateBase}${extension}`;
      try {
        const stat = await fs.stat(candidatePath);
        if (stat.isFile()) {
          return candidatePath;
        }
      } catch {
        // Missing or unreadable candidate — skip without blocking.
      }
    }
  }
  return undefined;
}

export async function findFirstExistingFileAsync(
  candidates: ReadonlyArray<string | undefined>,
): Promise<string | undefined> {
  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }
    try {
      const stat = await fs.stat(candidate);
      if (stat.isFile()) {
        return candidate;
      }
    } catch {
      // Missing, broken symlink, or unreadable path — keep scanning.
    }
  }
  return undefined;
}

