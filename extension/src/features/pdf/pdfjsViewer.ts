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
import { buildPdfViewerHtml } from './pdfjsViewerHtml';

export const PDF_STUDY_VIEW_TYPE = 'trainer.pdfViewer';

export interface PdfSelectionAskPayload {
  filePath: string;
  fileName: string;
  pageNumber: number;
  selectedText: string;
  prompt: string;
}

export function resolvePdfJsAssets(extensionRoot: string): {
  pdfjsModulePath: string;
  workerPath: string;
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
      return {
        pdfjsModulePath: mod,
        workerPath: worker,
        available: true,
      };
    }
  }
  return {
    pdfjsModulePath: '',
    workerPath: '',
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

  constructor(private readonly context: CommandContext) {}

  static requestOpenAtPage(uri: vscode.Uri, page: number): void {
    const normalizedPage = Math.max(1, Math.floor(page));
    const key = uri.toString();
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
    const docKey = document.uri.toString();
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
      pending && pending.expiresAt > Date.now() ? pending.page : 1;

    const pdfUri = webviewPanel.webview.asWebviewUri(document.uri).toString();
    const pdfjsModuleUri = assets.available
      ? webviewPanel.webview.asWebviewUri(vscode.Uri.file(assets.pdfjsModulePath)).toString()
      : '';
    const pdfjsWorkerUri = assets.available
      ? webviewPanel.webview.asWebviewUri(vscode.Uri.file(assets.workerPath)).toString()
      : '';

    webviewPanel.webview.html = buildPdfViewerHtml({
      cspSource: webviewPanel.webview.cspSource,
      fileName: path.basename(document.uri.fsPath || document.uri.path),
      pdfUri,
      pdfjsModuleUri,
      pdfjsWorkerUri,
      initialPage,
      language: resolveHostCommandLanguage(this.context),
    });

    const messageDisposable = webviewPanel.webview.onDidReceiveMessage(
      async (message: unknown) => {
        if (!message || typeof message !== 'object') {
          return;
        }
        const record = message as Record<string, unknown>;
        if (record.type === 'pdf/askCoach') {
          const payload = buildPdfSelectionAskPayload({
            filePath: document.uri.fsPath || document.uri.path,
            pageNumber: Number(record.pageNumber ?? 1),
            selectedText: String(record.selectedText ?? ''),
            question: typeof record.question === 'string' ? record.question : undefined,
            language: resolveHostCommandLanguage(this.context),
          });
          await (this.context.workbench.revealActiveSurface
            ? this.context.workbench.revealActiveSurface()
            : this.context.workbench.show());
          await this.context.workbench.postMessage({
            type: 'ui/coachPrompt',
            payload: {
              draft: payload.prompt,
              source: 'commandPalette',
              submit: false,
            },
          });
        }
      },
    );

    webviewPanel.onDidDispose(() => {
      messageDisposable.dispose();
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
