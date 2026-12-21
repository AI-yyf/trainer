import * as vscode from 'vscode';
import * as path from 'node:path';
import { detectRemoteWorkspaceTypeFromContext } from '../../../shared/src/remoteWorkspace';
import { getWebviewPreferredLanguage } from '../commands/hostLanguageState';
import {
  isVirtualUntitledDocument,
  looksLikeBinaryText,
  MAX_IMPORT_HEAD_CHARS,
  MAX_LIVE_SELECTION_CHARS,
  readBoundedDocumentHead,
  readBoundedSelectionText,
} from './documentContextSafety';
import {
  extractRelativeImportSpecifiers,
  isUsableCodeDocument,
  isUsableCodeEditor,
  resolveRelativeImportPathAsync,
} from './editorContextHelpers';
import {
  resolveWorkspaceFolderPathForFile,
  resolveWorkspaceFolderPathForKnownFiles,
} from './workspaceRoots';

type WorkspaceTrustLanguage =
  | 'zh-CN'
  | 'en-US'
  | 'es-ES'
  | 'fr-FR'
  | 'de-DE'
  | 'ja-JP'
  | 'ko-KR'
  | 'pt-BR';

/**
 * The trust prompt, in all eight shipped languages.
 *
 * Exported so the i18n completeness gate can verify every locale block: this table
 * used to be a private const, which put it outside every gate and meant a deleted
 * locale would not have been caught.
 */
export const WORKSPACE_TRUST_COPY: Record<
  WorkspaceTrustLanguage,
  { message: string; action: string }
> = {
  'zh-CN': {
    message: '要继续使用 Trainer，请先信任当前工作区。',
    action: '管理工作区信任',
  },
  'en-US': {
    message: 'Trust this workspace before continuing with Trainer.',
    action: 'Manage Workspace Trust',
  },
  'es-ES': {
    message: 'Confia en este espacio de trabajo antes de continuar con Trainer.',
    action: 'Administrar confianza del espacio',
  },
  'fr-FR': {
    message: 'Approuvez cet espace de travail avant de continuer avec Trainer.',
    action: 'Gérer la confiance de l’espace',
  },
  'de-DE': {
    message: 'Vertrauen Sie diesem Arbeitsbereich, bevor Sie mit Trainer fortfahren.',
    action: 'Arbeitsbereichsvertrauen verwalten',
  },
  'ja-JP': {
    message: 'Trainer を続ける前に、このワークスペースを信頼してください。',
    action: 'ワークスペースの信頼を管理',
  },
  'ko-KR': {
    message: 'Trainer를 계속 사용하려면 이 작업 공간을 신뢰하세요.',
    action: '작업 공간 신뢰 관리',
  },
  'pt-BR': {
    message: 'Confie neste espaço de trabalho antes de continuar com o Trainer.',
    action: 'Gerenciar confiança do espaço',
  },
};

/**
 * Pick the trust-prompt language from the VS Code UI locale.
 *
 * An unrecognized locale falls back to English, like every other host copy table.
 * It used to fall back to `zh-CN`, so a learner running VS Code in Italian, Russian
 * or Dutch was shown a Chinese prompt while every other host string was English.
 */
const TRUST_LANGUAGE_PREFIXES: ReadonlyArray<readonly [string, WorkspaceTrustLanguage]> = [
  ['zh', 'zh-CN'], ['en', 'en-US'], ['es', 'es-ES'], ['fr', 'fr-FR'],
  ['de', 'de-DE'], ['ja', 'ja-JP'], ['ko', 'ko-KR'], ['pt', 'pt-BR'],
];

function resolveWorkspaceTrustLanguage(): WorkspaceTrustLanguage {
  const preferred = getWebviewPreferredLanguage();
  if (preferred) return preferred;
  const language = vscode.env?.language?.trim().toLowerCase() ?? '';
  return TRUST_LANGUAGE_PREFIXES.find(([prefix]) => language.startsWith(prefix))?.[1] ?? 'en-US';
}

export class WorkspaceTrustGuard {
  private readonly recentFiles: string[] = [];
  private readonly recentEditedFiles: string[] = [];
  private lastActiveEditor: vscode.TextEditor | undefined;
  private preferredWorkspaceProject: string | undefined;
  private preferredProjectListener?: (project: string | undefined) => void;
  private readonly relatedFilesCache = new Map<string, string[]>();
  private readonly relatedFilesByPath = new Map<string, string[]>();
  private readonly inflightRelatedLookups = new Set<string>();
  private readonly relatedFilesEpoch = new Map<string, number>();
  private relatedFilesSeq = 0;

  onPreferredWorkspaceProjectChange(listener: ((project: string | undefined) => void) | undefined): void {
    this.preferredProjectListener = listener;
  }

  setPreferredWorkspaceProject(projectPathOrUri: string | undefined, options?: { silent?: boolean }): void {
    const cleaned = projectPathOrUri?.trim() || undefined;
    const changed = this.preferredWorkspaceProject !== cleaned;
    this.preferredWorkspaceProject = cleaned;
    if (cleaned && this.lastActiveEditor && !isVirtualUntitledDocument(this.lastActiveEditor.document)) {
      const editorFolder = resolveWorkspaceFolderPathForFile(this.lastActiveEditor.document.uri.fsPath);
      if (editorFolder && editorFolder !== cleaned) this.lastActiveEditor = undefined;
    }
    if (changed && !options?.silent) this.preferredProjectListener?.(cleaned);
  }

  getPreferredWorkspaceProject(): string | undefined {
    return this.preferredWorkspaceProject;
  }

  async ensureTrusted(_reason: string): Promise<boolean> {
    if (vscode.workspace.isTrusted) return true;
    const copy = WORKSPACE_TRUST_COPY[resolveWorkspaceTrustLanguage()];
    const selection = await vscode.window.showWarningMessage(copy.message, copy.action);
    if (!selection) return vscode.workspace.isTrusted;
    await vscode.commands.executeCommand('workbench.trust.manage');
    return vscode.workspace.isTrusted ? true : this.waitForTrust(120_000);
  }

  private waitForTrust(timeoutMs: number): Promise<boolean> {
    const trustChanged = vscode.workspace.onDidGrantWorkspaceTrust;
    if (typeof trustChanged !== 'function') return Promise.resolve(vscode.workspace.isTrusted);
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        subscription.dispose();
        clearTimeout(timeout);
        resolve(vscode.workspace.isTrusted);
      };
      const subscription = trustChanged(() => finish());
      const timeout = setTimeout(finish, timeoutMs);
      timeout.unref?.();
    });
  }

  rememberActiveEditor(editor: vscode.TextEditor | undefined = vscode.window.activeTextEditor): void {
    if (!isUsableCodeEditor(editor)) return;
    const changedEditor = this.lastActiveEditor && this.lastActiveEditor !== editor;
    this.lastActiveEditor = editor;
    const isUntitled = isVirtualUntitledDocument(editor.document);
    const fsPath = isUntitled ? undefined : editor.document.uri.fsPath;
    if (changedEditor && this.preferredWorkspaceProject && fsPath) {
      if (resolveWorkspaceFolderPathForFile(fsPath)) {
        this.preferredWorkspaceProject = undefined;
        this.preferredProjectListener?.(undefined);
      }
    }
    if (fsPath) this.rememberPath(this.recentFiles, fsPath);
  }

  forgetClosedDocument(document: vscode.TextDocument | undefined): void {
    const fsPath = document?.uri?.fsPath;
    if (this.lastActiveEditor && (this.lastActiveEditor.document === document || (fsPath && this.lastActiveEditor.document.uri.fsPath === fsPath))) {
      this.lastActiveEditor = undefined;
    }
    if (fsPath) this.dropRelatedCache(fsPath);
  }

  forgetDeletedPaths(paths: readonly string[]): void {
    for (const raw of paths) {
      const target = raw.trim();
      if (!target) continue;
      if (this.lastActiveEditor?.document.uri.fsPath === target) this.lastActiveEditor = undefined;
      this.removePath(this.recentFiles, target);
      this.removePath(this.recentEditedFiles, target);
      this.dropRelatedCache(target);
    }
  }

  renameTrackedPaths(entries: ReadonlyArray<{ oldPath: string; newPath: string }>): void {
    for (const { oldPath, newPath } of entries) {
      const from = oldPath.trim();
      const to = newPath.trim();
      if (!from || !to || from === to) continue;
      this.replacePath(this.recentFiles, from, to);
      this.replacePath(this.recentEditedFiles, from, to);
      this.dropRelatedCache(from);
    }
  }

  getLastActiveEditor(): vscode.TextEditor | undefined {
    if (this.lastActiveEditor && !isUsableCodeEditor(this.lastActiveEditor)) this.lastActiveEditor = undefined;
    return this.lastActiveEditor;
  }

  rememberDocumentEdit(document: vscode.TextDocument): void {
    if (!isUsableCodeDocument(document) || isVirtualUntitledDocument(document)) return;
    const filePath = document.uri.fsPath;
    if (!filePath) return;
    this.rememberPath(this.recentEditedFiles, filePath);
    this.rememberPath(this.recentFiles, filePath);
  }

  getSnapshot(): {
    trusted: boolean;
    workspaceUri?: string;
    scheme?: string;
    authority?: string;
    displayPath?: string;
    remoteType?: import('../../../shared/src/remoteWorkspace').RemoteWorkspaceType;
    workspaceFolder?: string;
    activeWorkspaceRoot?: string;
    activeFile?: string;
    activeLanguageId?: string;
    remoteName?: string;
    isRemoteWorkspace?: boolean;
    selectionRange?: string;
    selectionText?: string;
    diagnosticErrors?: number;
    diagnosticWarnings?: number;
    documentVersion?: number;
    recentFiles?: string[];
    recentEditedFiles?: string[];
    relatedFiles?: string[];
  } {
    const workspaceFolders = vscode.workspace.workspaceFolders ?? [];
    const activeEditor = isUsableCodeEditor(vscode.window.activeTextEditor)
      ? vscode.window.activeTextEditor
      : undefined;
    const editor = activeEditor ?? this.getLastActiveEditor();
    const document = editor?.document;
    const activeFile = document?.uri.fsPath;
    const isUntitled = isVirtualUntitledDocument(document);
    this.rememberActiveEditor(editor);
    const selection = editor?.selection;
    const rawSelection = document && selection && !selection.isEmpty
      ? readBoundedSelectionText(document, selection, MAX_LIVE_SELECTION_CHARS).text
      : undefined;
    const selectionText = rawSelection && !looksLikeBinaryText(rawSelection) ? rawSelection : undefined;
    const diagnostics = document ? vscode.languages.getDiagnostics(document.uri) : [];
    const diagnosticErrors = diagnostics.filter((item) => item.severity === vscode.DiagnosticSeverity.Error).length;
    const diagnosticWarnings = diagnostics.filter((item) => item.severity === vscode.DiagnosticSeverity.Warning).length;
    const selectionRange = selection && !selection.isEmpty
      ? `${selection.start.line + 1}:${selection.start.character + 1}-${selection.end.line + 1}:${selection.end.character + 1}`
      : undefined;
    const editorWorkspaceRoot = isUntitled ? undefined : resolveWorkspaceFolderPathForFile(activeFile);
    const preferred = this.preferredWorkspaceProject;
    const preferredIsRemoteUri = Boolean(preferred && preferred.includes('://'));
    const matchedPreferredFolder = preferred
      ? workspaceFolders.find((candidate) => {
          const uriStr = typeof candidate.uri.toString === 'function' ? candidate.uri.toString() : undefined;
          return uriStr === preferred || candidate.uri.fsPath === preferred;
        })
      : undefined;
    const matchedEditorFolder = editorWorkspaceRoot
      ? workspaceFolders.find((candidate) => candidate.uri.fsPath === editorWorkspaceRoot)
      : undefined;
    const recentWorkspaceRoot = resolveWorkspaceFolderPathForKnownFiles(this.recentFiles);
    const matchedRecentFolder = recentWorkspaceRoot
      ? workspaceFolders.find((candidate) => candidate.uri.fsPath === recentWorkspaceRoot)
      : undefined;
    const activeWorkspaceRoot =
      editorWorkspaceRoot ??
      (preferred && !preferredIsRemoteUri ? preferred : undefined) ??
      recentWorkspaceRoot;
    const remoteName = vscode.env?.remoteName?.trim() || undefined;
    const folder =
      matchedEditorFolder ??
      matchedPreferredFolder ??
      (workspaceFolders.length === 1 ? workspaceFolders[0] : matchedRecentFolder);
    let folderUri: { scheme?: string; authority?: string; path?: string; fsPath?: string; toString?: () => string } | undefined =
      folder?.uri;
    if (!folderUri && preferredIsRemoteUri && preferred) {
      if (typeof vscode.Uri?.parse === 'function') {
        folderUri = vscode.Uri.parse(preferred);
      } else {
        try {
          const parsed = new URL(preferred);
          folderUri = {
            scheme: parsed.protocol.replace(/:$/, ''),
            authority: parsed.host,
            path: decodeURIComponent(parsed.pathname),
            fsPath: decodeURIComponent(parsed.pathname),
            toString: () => preferred,
          };
        } catch {
          folderUri = undefined;
        }
      }
    }
    const workspaceUri = folderUri && typeof folderUri.toString === 'function'
      ? folderUri.toString()
      : preferredIsRemoteUri
        ? preferred
        : undefined;
    const scheme = folderUri?.scheme?.trim() || undefined;
    const authority = folderUri?.authority?.trim() || undefined;
    const remoteType = detectRemoteWorkspaceTypeFromContext({
      uri: workspaceUri,
      authority,
      remoteName,
    });
    const isRemoteWorkspace = remoteType !== 'local' || Boolean(remoteName);
    const workspaceFolder = activeWorkspaceRoot ?? folderUri?.fsPath;
    const displayPath = isRemoteWorkspace
      ? folderUri?.path || folderUri?.fsPath
      : workspaceFolder;

    return {
      trusted: vscode.workspace.isTrusted,
      workspaceUri,
      scheme,
      authority,
      displayPath,
      remoteType,
      workspaceFolder,
      activeWorkspaceRoot,
      activeFile,
      activeLanguageId: document?.languageId,
      remoteName,
      isRemoteWorkspace,
      selectionRange,
      selectionText,
      diagnosticErrors,
      diagnosticWarnings,
      documentVersion: document?.version,
      recentFiles: [...this.recentFiles],
      recentEditedFiles: [...this.recentEditedFiles],
      relatedFiles: !isRemoteWorkspace && document ? this.resolveRelatedFiles(document) : [],
    };
  }

  private rememberPath(target: string[], item: string): void {
    const next = item.trim();
    if (!next) return;
    const existingIndex = target.indexOf(next);
    if (existingIndex >= 0) target.splice(existingIndex, 1);
    target.unshift(next);
    if (target.length > 5) target.length = 5;
  }

  private removePath(target: string[], item: string): void {
    const index = target.indexOf(item);
    if (index >= 0) target.splice(index, 1);
  }

  private replacePath(target: string[], oldItem: string, newItem: string): void {
    const index = target.indexOf(oldItem);
    if (index >= 0) target[index] = newItem;
  }

  private dropRelatedCache(fsPath: string): void {
    this.relatedFilesEpoch.delete(fsPath);
    this.relatedFilesByPath.delete(fsPath);
    for (const key of this.relatedFilesCache.keys()) {
      if (key.startsWith(`${fsPath}\0`)) this.relatedFilesCache.delete(key);
    }
  }

  private resolveRelatedFiles(document: vscode.TextDocument): string[] {
    const scheme = typeof document.uri?.scheme === 'string' ? document.uri.scheme : 'file';
    const fsPath = document.uri?.fsPath;
    if (!fsPath || (scheme && scheme !== 'file')) return [];
    const content = readBoundedDocumentHead(document, MAX_IMPORT_HEAD_CHARS).text;
    if (!content || looksLikeBinaryText(content)) return [];
    const specifiers = extractRelativeImportSpecifiers(content, document.languageId);
    if (specifiers.length === 0) {
      this.relatedFilesEpoch.delete(fsPath); this.relatedFilesByPath.delete(fsPath); return [];
    }
    const cacheKey = `${fsPath}\0${document.languageId}\0${specifiers.join('\0')}`;
    const cached = this.relatedFilesCache.get(cacheKey);
    if (cached !== undefined) {
      this.relatedFilesCache.delete(cacheKey);
      this.relatedFilesCache.set(cacheKey, cached);
      this.relatedFilesByPath.delete(fsPath);
      this.relatedFilesByPath.set(fsPath, cached);
      return cached;
    }
    if (!this.inflightRelatedLookups.has(cacheKey)) {
      const epoch = ++this.relatedFilesSeq; this.relatedFilesEpoch.set(fsPath, epoch); this.inflightRelatedLookups.add(cacheKey);
      void this.refreshRelatedFilesAsync(fsPath, cacheKey, epoch, path.dirname(fsPath), document.languageId, specifiers);
    }
    return this.relatedFilesByPath.get(fsPath) ?? [];
  }

  private async refreshRelatedFilesAsync(
    fsPath: string, cacheKey: string, epoch: number, baseDir: string, languageId: string, specifiers: string[],
  ): Promise<void> {
    try {
      const matches = new Set<string>();
      for (const specifier of specifiers) {
        if (matches.size >= 4 || this.relatedFilesEpoch.get(fsPath) !== epoch) break;
        const resolved = await resolveRelativeImportPathAsync(baseDir, languageId, specifier);
        if (resolved && resolved !== fsPath) matches.add(resolved);
      }
      if (this.relatedFilesEpoch.get(fsPath) !== epoch) return;
      const result = Array.from(matches).slice(0, 4);
      this.relatedFilesCache.delete(cacheKey);
      while (this.relatedFilesCache.size >= 32) {
        const oldest = this.relatedFilesCache.keys().next().value;
        if (oldest !== undefined) this.relatedFilesCache.delete(oldest); else break;
      }
      this.relatedFilesCache.set(cacheKey, result);
      this.relatedFilesByPath.delete(fsPath);
      while (this.relatedFilesByPath.size >= 64) {
        const oldestPath = this.relatedFilesByPath.keys().next().value;
        if (oldestPath !== undefined) this.relatedFilesByPath.delete(oldestPath); else break;
      }
      this.relatedFilesByPath.set(fsPath, result);
    } catch {
      // Best-effort background enrichment; never block or throw on the host thread.
    } finally {
      this.inflightRelatedLookups.delete(cacheKey);
    }
  }
}
