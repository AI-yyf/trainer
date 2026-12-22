/**
 * Local pdfjs-dist PDF Study Viewer (Phase 4 / Wave A Cutover).
 *
 * Replaces the legacy 1,694-line sidecar-rendered `pdfStudyEditorProvider.ts`
 * and backend `server/app/features/library/resources/pdf_viewer.py` with a pure-local, instant
 * `pdfjs-dist` custom editor that opens immediately (including in untrusted
 * workspaces) and supports lightweight selection-to-coach forwarding.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';

import type { ComposerLanguage } from '../../../../shared/src/types';
import type { CommandContext } from '../../core/commandContext';
import { resolveHostCommandLanguage } from '../../commands/hostCommandCopy';
import { resolvePdfViewerCopy } from './pdfjsViewerCopy';
import { parsePdfScreenshotAttachment } from './pdfjsViewerCaptureScript';
import { buildPdfViewerHtml } from './pdfjsViewerHtml';

export const PDF_STUDY_VIEW_TYPE = 'trainer.pdfViewer';

export interface PdfSelectionAskPayload {
  filePath: string;
  fileName: string;
  pageNumber: number;
  selectedText: string;
  prompt: string;
}

export interface ActivePdfContext {
  filePath: string;
  fileName: string;
  pageNumber: number;
  totalPages: number;
  selectionText?: string;
  uri?: string;
}

export function buildActivePdfFilePayload(activePdf: ActivePdfContext | undefined): {
  path: string;
  language_id: string;
  content: string;
  content_excerpt: string;
  page_number: number;
  cursor_line: number;
  selection_text?: string;
} | undefined {
  if (!activePdf) return undefined;
  const pageNumber = Math.max(1, Math.floor(activePdf.pageNumber || 1));
  const pageInfo = activePdf.totalPages > 0 ? `page ${pageNumber}/${activePdf.totalPages}` : `page ${pageNumber}`;
  const selectionText = activePdf.selectionText?.trim();
  return {
    path: activePdf.filePath,
    language_id: 'pdf',
    content: '',
    content_excerpt: `[Active PDF in Trainer PDF Viewer: ${activePdf.fileName}, ${pageInfo}. Use project_read or library_read with page=${pageNumber} to inspect its text.]`,
    page_number: pageNumber,
    cursor_line: pageNumber,
    ...(selectionText ? { selection_text: selectionText.slice(0, 4000) } : {}),
  };
}

export function resolvePdfJsAssets(extensionRoot: string): {
  pdfjsModulePath: string;
  workerPath: string;
  cmapsDir: string;
  standardFontsDir: string;
  available: boolean;
} {
  const candidates = [
    path.join(extensionRoot, 'dist', 'pdfjs'),
    path.join(extensionRoot, 'node_modules', 'pdfjs-dist', 'build'),
    path.join(extensionRoot, '..', 'node_modules', 'pdfjs-dist', 'build'),
  ];
  for (const dir of candidates) {
    const mod = path.join(dir, 'pdf.mjs');
    const worker = path.join(dir, 'pdf.worker.mjs');
    if (fs.existsSync(mod) && fs.existsSync(worker)) {
      const cmapsLocal = path.join(dir, 'cmaps');
      const cmapsPkg = path.join(path.dirname(dir), 'cmaps');
      const fontsLocal = path.join(dir, 'standard_fonts');
      const fontsPkg = path.join(path.dirname(dir), 'standard_fonts');
      return {
        pdfjsModulePath: mod,
        workerPath: worker,
        cmapsDir: fs.existsSync(cmapsLocal) ? cmapsLocal : fs.existsSync(cmapsPkg) ? cmapsPkg : '',
        standardFontsDir: fs.existsSync(fontsLocal) ? fontsLocal : fs.existsSync(fontsPkg) ? fontsPkg : '',
        available: true,
      };
    }
  }
  return {
    pdfjsModulePath: '',
    workerPath: '',
    cmapsDir: '',
    standardFontsDir: '',
    available: false,
  };
}

export function buildPdfSelectionAskPayload(options: {
  filePath: string;
  pageNumber: number;
  selectedText: string;
  question?: string;
  language?: ComposerLanguage;
}): PdfSelectionAskPayload {
  const cleanedSelection = options.selectedText.trim().slice(0, 4000);
  const pageNumber = Math.max(1, Math.floor(options.pageNumber || 1));
  const fileName = path.basename(options.filePath);
  const defaultQuestion = resolvePdfViewerCopy(options.language ?? 'en-US').defaultAskQuestion;
  const question = options.question?.trim() || defaultQuestion;
  const prompt = cleanedSelection
    ? `[PDF ${fileName} p.${pageNumber}]\n> ${cleanedSelection}\n\n${question}`
    : `[PDF ${fileName} p.${pageNumber}]\n${question}`;
  return {
    filePath: options.filePath,
    fileName,
    pageNumber,
    selectedText: cleanedSelection,
    prompt,
  };
}

/**
 * Pure-local pdfjs-dist viewer works regardless of workspace trust status.
 */
export function canOpenPdfLocally(_workspaceTrusted: boolean): boolean {
  return true;
}

/**
 * Normalize a PDF document URI into a stable lookup key across `#page=N`
 * fragments, percent-encoded spaces, and CJK characters.
 */
export function normalizePdfDocKey(uri: vscode.Uri): string {
  const scheme = typeof uri.scheme === 'string' ? uri.scheme.trim().toLowerCase() : 'file';
  if (scheme === 'file' && uri.fsPath) {
    const normalized = path.resolve(uri.fsPath);
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
  }
  const raw = typeof uri.toString === 'function' ? uri.toString(true) : String(uri.path || '');
  const stripped = raw.split('#')[0].split('?')[0];
  try {
    return decodeURIComponent(stripped);
  } catch {
    return stripped;
  }
}

/** Parse a `#page=N` / `#p=N` / `#N` fragment from a PDF URI. */
export function parsePdfFragmentPage(uri: vscode.Uri): number | undefined {
  const rawFragment =
    (typeof uri.fragment === 'string' && uri.fragment.trim()) ||
    (typeof uri.toString === 'function' ? uri.toString().split('#')[1] ?? '' : '');
  const fragment = rawFragment.trim();
  if (!fragment) {
    return undefined;
  }
  const match = /(?:^|&)(?:page|p)=(\d+)(?:&|$)/i.exec(fragment) ?? /^(\d+)$/.exec(fragment);
  if (!match) {
    return undefined;
  }
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : undefined;
}

class PdfStudyDocument implements vscode.CustomDocument {
  constructor(public readonly uri: vscode.Uri) {}
  dispose(): void {}
}

type ActivePanelNavigator = (page: number) => void;

export class PdfStudyEditorProvider
  implements vscode.CustomReadonlyEditorProvider<PdfStudyDocument>
{
  private static readonly pendingInitialPages = new Map<
    string,
    { page: number; expiresAt: number }
  >();
  private static readonly activePanelNavigators = new Map<
    string,
    Set<ActivePanelNavigator>
  >();
  private static activePdfState: ActivePdfContext | undefined;
  private static readonly panelStates = new Map<vscode.WebviewPanel, ActivePdfContext>();

  constructor(private readonly context: CommandContext) {}

  static getActivePdfContext(): ActivePdfContext | undefined {
    return PdfStudyEditorProvider.activePdfState
      ? { ...PdfStudyEditorProvider.activePdfState }
      : undefined;
  }

  static requestOpenAtPage(uri: vscode.Uri, page: number): void {
    const normalizedPage = Math.max(1, Math.floor(page));
    const key = normalizePdfDocKey(uri);
    PdfStudyEditorProvider.pendingInitialPages.set(key, {
      page: normalizedPage,
      expiresAt: Date.now() + 30_000,
    });
    const navigators = PdfStudyEditorProvider.activePanelNavigators.get(key);
    if (navigators) {
      for (const navigate of navigators) {
        navigate(normalizedPage);
      }
    }
  }

  openCustomDocument(uri: vscode.Uri): PdfStudyDocument {
    return new PdfStudyDocument(uri);
  }

  async resolveCustomEditor(
    document: PdfStudyDocument,
    webviewPanel: vscode.WebviewPanel,
  ): Promise<void> {
    const docKey = normalizePdfDocKey(document.uri);
    const extensionRoot = this.context.extensionContext?.extensionPath
      ? this.context.extensionContext.extensionPath
      : path.resolve(__dirname, '..', '..', '..');
    const assets = resolvePdfJsAssets(extensionRoot);
    const documentDirUri =
      document.uri.scheme && document.uri.scheme !== 'file' && typeof vscode.Uri?.joinPath === 'function'
        ? vscode.Uri.joinPath(document.uri, '..')
        : vscode.Uri.file(path.dirname(document.uri.fsPath || document.uri.path));
    const localResourceRoots: vscode.Uri[] = [documentDirUri];
    if (assets.available) {
      localResourceRoots.push(vscode.Uri.file(path.dirname(assets.pdfjsModulePath)));
      if (assets.cmapsDir) localResourceRoots.push(vscode.Uri.file(assets.cmapsDir));
      if (assets.standardFontsDir) localResourceRoots.push(vscode.Uri.file(assets.standardFontsDir));
    }
    if (this.context.extensionContext?.extensionUri) {
      localResourceRoots.push(this.context.extensionContext.extensionUri);
    }

    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots,
    };

    const navigate: ActivePanelNavigator = (page) => {
      void webviewPanel.webview.postMessage({ type: 'pdf/gotoPage', page });
    };
    let navigators = PdfStudyEditorProvider.activePanelNavigators.get(docKey);
    if (!navigators) {
      navigators = new Set();
      PdfStudyEditorProvider.activePanelNavigators.set(docKey, navigators);
    }
    navigators.add(navigate);

    const pending = PdfStudyEditorProvider.pendingInitialPages.get(docKey);
    PdfStudyEditorProvider.pendingInitialPages.delete(docKey);
    const initialPage =
      (pending && pending.expiresAt > Date.now() ? pending.page : undefined) ??
      parsePdfFragmentPage(document.uri) ??
      1;

    const pdfUri = webviewPanel.webview.asWebviewUri(document.uri).toString();
    const pdfjsModuleUri = assets.available
      ? webviewPanel.webview.asWebviewUri(vscode.Uri.file(assets.pdfjsModulePath)).toString()
      : '';
    const ensureTrailingSlash = (uriStr: string) => (uriStr && !uriStr.endsWith('/') ? `${uriStr}/` : uriStr);
    const pdfjsWorkerUri = assets.available
      ? webviewPanel.webview.asWebviewUri(vscode.Uri.file(assets.workerPath)).toString()
      : '';
    const cMapUrl = assets.cmapsDir
      ? ensureTrailingSlash(webviewPanel.webview.asWebviewUri(vscode.Uri.file(assets.cmapsDir)).toString())
      : '';
    const standardFontDataUrl = assets.standardFontsDir
      ? ensureTrailingSlash(webviewPanel.webview.asWebviewUri(vscode.Uri.file(assets.standardFontsDir)).toString())
      : '';
    const filePath = document.uri.fsPath || document.uri.path;
    const fileName = path.basename(filePath);
    const docUriStr = typeof document.uri.toString === 'function' ? document.uri.toString(true) : undefined;
    const panelState: ActivePdfContext = { filePath, fileName, pageNumber: initialPage, totalPages: 0, ...(docUriStr ? { uri: docUriStr } : {}) };
    PdfStudyEditorProvider.panelStates.set(webviewPanel, panelState);
    PdfStudyEditorProvider.activePdfState = panelState;

    webviewPanel.webview.html = buildPdfViewerHtml({
      cspSource: webviewPanel.webview.cspSource,
      fileName,
      pdfUri,
      pdfjsModuleUri,
      pdfjsWorkerUri,
      cMapUrl,
      standardFontDataUrl,
      initialPage,
      language: resolveHostCommandLanguage(this.context),
    });

    let reloadTimer: ReturnType<typeof setTimeout> | undefined;
    let fileWatcher: vscode.FileSystemWatcher | undefined;
    const isLocalFile = !document.uri.scheme || document.uri.scheme === 'file';
    if (
      isLocalFile &&
      document.uri.fsPath &&
      typeof vscode.workspace?.createFileSystemWatcher === 'function' &&
      typeof vscode.RelativePattern === 'function'
    ) {
      const pattern = new vscode.RelativePattern(
        vscode.Uri.file(path.dirname(document.uri.fsPath)),
        path.basename(document.uri.fsPath),
      );
      fileWatcher = vscode.workspace.createFileSystemWatcher(pattern, true, false, true);
      fileWatcher.onDidChange(() => {
        if (reloadTimer) clearTimeout(reloadTimer);
        reloadTimer = setTimeout(() => {
          reloadTimer = undefined;
          const freshUri = webviewPanel.webview.asWebviewUri(document.uri).toString();
          const sep = freshUri.includes('?') ? '&' : '?';
          void webviewPanel.webview.postMessage({
            type: 'pdf/reload',
            pdfUri: `${freshUri}${sep}v=${Date.now()}`,
          });
        }, 250);
      });
    }

    const messageDisposable = webviewPanel.webview.onDidReceiveMessage(
      async (message: unknown) => {
        if (!message || typeof message !== 'object') {
          return;
        }
        const record = message as Record<string, unknown>;
        if (record.type === 'pdf/pageChanged') {
          const page = Math.max(1, Math.floor(Number(record.page ?? 1) || 1));
          const totalPages = Math.max(0, Math.floor(Number(record.totalPages ?? 0) || 0));
          panelState.pageNumber = page;
          if (totalPages > 0) panelState.totalPages = totalPages;
          if (webviewPanel.active !== false) {
            PdfStudyEditorProvider.activePdfState = panelState;
          }
          return;
        }
        if (record.type === 'pdf/askCoach') {
          const lang = resolveHostCommandLanguage(this.context);
          const attachment = parsePdfScreenshotAttachment(
            record.imageDataUrl, record.imageName, `${fileName}-p${Math.max(1, Math.floor(Number(record.pageNumber ?? 1) || 1))}.jpg`,
          );
          const pageNum = Math.max(1, Math.floor(Number(record.pageNumber ?? 1) || 1));
          const selText = typeof record.selectedText === 'string' ? record.selectedText.trim() : '';
          panelState.selectionText = selText || undefined;
          const copy = resolvePdfViewerCopy(lang);
          const promptDraft = attachment
            ? copy.captureDefaultPrompt.replace('{file}', fileName).replace('{page}', String(pageNum))
            : buildPdfSelectionAskPayload({
                filePath: document.uri.fsPath || document.uri.path, pageNumber: pageNum, selectedText: selText,
                question: typeof record.question === 'string' ? record.question : undefined, language: lang,
              }).prompt;
          await (this.context.workbench.revealActiveSurface
            ? this.context.workbench.revealActiveSurface()
            : this.context.workbench.show());
          await this.context.workbench.syncState();
          await this.context.workbench.postMessage({
            type: 'ui/coachPrompt',
            payload: {
              draft: promptDraft, source: 'commandPalette', submit: false, preserveExistingDraft: true,
              ...(attachment ? { attachments: [attachment] } : {}),
            },
          });
        }
      },
    );

    const viewStateDisposable =
      typeof webviewPanel.onDidChangeViewState === 'function'
        ? webviewPanel.onDidChangeViewState((event) => {
            if (event.webviewPanel.active) {
              PdfStudyEditorProvider.activePdfState = panelState;
            }
          })
        : undefined;

    webviewPanel.onDidDispose(() => {
      if (reloadTimer) clearTimeout(reloadTimer);
      fileWatcher?.dispose();
      viewStateDisposable?.dispose();
      messageDisposable.dispose();
      PdfStudyEditorProvider.panelStates.delete(webviewPanel);
      if (PdfStudyEditorProvider.activePdfState === panelState) {
        const next = [...PdfStudyEditorProvider.panelStates.values()].at(-1);
        PdfStudyEditorProvider.activePdfState = next;
      }
      const set = PdfStudyEditorProvider.activePanelNavigators.get(docKey);
      if (set) {
        set.delete(navigate);
        if (set.size === 0) {
          PdfStudyEditorProvider.activePanelNavigators.delete(docKey);
        }
      }
    });
  }
}
