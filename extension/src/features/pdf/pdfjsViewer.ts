/**
 * Local pdfjs-dist PDF Study Viewer (Phase 4 / Wave A Cutover).
 *
 * Replaces the legacy 1,694-line sidecar-rendered `pdfStudyEditorProvider.ts`
 * and backend `server/app/features/library/resources/pdf_viewer.py` with a pure-local, instant
 * `pdfjs-dist` custom editor that opens immediately (including in untrusted
 * workspaces) and supports lightweight selection-to-coach forwarding.
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';

import type { CommandContext } from '../../core/commandContext';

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
}): PdfSelectionAskPayload {
  const cleanedSelection = options.selectedText.trim().slice(0, 4000);
  const pageNumber = Math.max(1, Math.floor(options.pageNumber || 1));
  const fileName = path.basename(options.filePath);
  const question = options.question?.trim() || 'Explain this passage in context.';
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
    const localResourceRoots: vscode.Uri[] = [
      vscode.Uri.file(path.dirname(document.uri.fsPath)),
    ];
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
          });
          await this.context.workbench.show();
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

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildPdfViewerHtml(options: {
  cspSource: string;
  fileName: string;
  pdfUri: string;
  pdfjsModuleUri: string;
  pdfjsWorkerUri: string;
  initialPage: number;
}): string {
  const nonce = crypto.randomBytes(16).toString('hex');
  const configJson = JSON.stringify({
    pdfUri: options.pdfUri,
    pdfjsModuleUri: options.pdfjsModuleUri,
    pdfjsWorkerUri: options.pdfjsWorkerUri,
    initialPage: options.initialPage,
  }).replace(/</g, '\\u003c');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${options.cspSource} data: blob:; script-src 'nonce-${nonce}' ${options.cspSource}; style-src 'unsafe-inline' ${options.cspSource}; connect-src ${options.cspSource} blob: data:; worker-src ${options.cspSource} blob:;" />
  <title>${escapeHtml(options.fileName)}</title>
  <style>
    :root { color-scheme: light dark; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: var(--vscode-font-family, sans-serif); background: var(--vscode-editor-background); color: var(--vscode-editor-foreground); display: flex; flex-direction: column; height: 100vh; overflow: hidden; }
    .toolbar { display: flex; align-items: center; gap: 8px; padding: 6px 12px; border-bottom: 1px solid var(--vscode-panel-border); background: var(--vscode-editorWidget-background); flex-shrink: 0; }
    .toolbar button { border: 1px solid var(--vscode-button-border, transparent); background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border-radius: 4px; padding: 4px 8px; cursor: pointer; font-size: 12px; }
    .toolbar button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
    .toolbar .spacer { flex: 1; }
    .viewport { flex: 1; overflow: auto; display: flex; flex-direction: column; align-items: center; padding: 16px; gap: 16px; }
    .page-shell { position: relative; box-shadow: 0 2px 12px rgba(0,0,0,0.22); background: #fff; }
    canvas { display: block; }
    .text-layer { position: absolute; inset: 0; overflow: hidden; opacity: 0.25; line-height: 1; user-select: text; }
    .text-layer span { color: transparent; position: absolute; white-space: pre; cursor: text; transform-origin: 0% 0%; }
  </style>
</head>
<body>
  <div class="toolbar">
    <button id="prev" type="button">◀</button>
    <span id="pageLabel">1 / 1</span>
    <button id="next" type="button">▶</button>
    <button id="zoomOut" type="button">−</button>
    <span id="zoomLabel">125%</span>
    <button id="zoomIn" type="button">+</button>
    <span class="spacer"></span>
    <button id="askCoach" class="primary" type="button">Ask Coach</button>
  </div>
  <div class="viewport" id="viewport">
    <div class="page-shell" id="pageShell">
      <canvas id="pdfCanvas"></canvas>
      <div class="text-layer" id="textLayer"></div>
    </div>
  </div>
  <script type="module" nonce="${nonce}">
    const vscode = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : null;
    const config = ${configJson};
    let pdfDoc = null;
    let currentPage = Math.max(1, Number(config.initialPage) || 1);
    let scale = 1.25;

    const canvas = document.getElementById('pdfCanvas');
    const textLayer = document.getElementById('textLayer');
    const pageLabel = document.getElementById('pageLabel');
    const zoomLabel = document.getElementById('zoomLabel');

    async function renderPage(num) {
      if (!pdfDoc) return;
      currentPage = Math.max(1, Math.min(num, pdfDoc.numPages));
      pageLabel.textContent = currentPage + ' / ' + pdfDoc.numPages;
      zoomLabel.textContent = Math.round(scale * 100) + '%';
      const page = await pdfDoc.getPage(currentPage);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const viewport = page.getViewport({ scale });
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = viewport.width + 'px';
      canvas.style.height = viewport.height + 'px';
      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      await page.render({ canvasContext: ctx, viewport }).promise;
      textLayer.innerHTML = '';
      textLayer.style.width = viewport.width + 'px';
      textLayer.style.height = viewport.height + 'px';
      const content = await page.getTextContent();
      for (const item of content.items) {
        if (!item.str) continue;
        const span = document.createElement('span');
        span.textContent = item.str;
        const tx = item.transform;
        span.style.left = (tx[4] * scale) + 'px';
        span.style.top = (viewport.height - tx[5] * scale - Math.abs(tx[3] || 12) * scale) + 'px';
        span.style.fontSize = (Math.abs(tx[3] || 12) * scale) + 'px';
        textLayer.appendChild(span);
      }
    }

    document.getElementById('prev').addEventListener('click', () => renderPage(currentPage - 1));
    document.getElementById('next').addEventListener('click', () => renderPage(currentPage + 1));
    document.getElementById('zoomOut').addEventListener('click', () => { scale = Math.max(0.5, scale - 0.25); renderPage(currentPage); });
    document.getElementById('zoomIn').addEventListener('click', () => { scale = Math.min(4.0, scale + 0.25); renderPage(currentPage); });
    document.getElementById('askCoach').addEventListener('click', () => {
      const selectedText = String(window.getSelection?.() || '').trim();
      vscode?.postMessage({ type: 'pdf/askCoach', pageNumber: currentPage, selectedText });
    });
    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (msg && msg.type === 'pdf/gotoPage' && Number.isFinite(msg.page)) {
        renderPage(Number(msg.page));
      }
    });

    if (config.pdfjsModuleUri) {
      import(config.pdfjsModuleUri).then(async (pdfjsLib) => {
        if (config.pdfjsWorkerUri && pdfjsLib.GlobalWorkerOptions) {
          pdfjsLib.GlobalWorkerOptions.workerSrc = config.pdfjsWorkerUri;
        }
        pdfDoc = await pdfjsLib.getDocument(config.pdfUri).promise;
        await renderPage(currentPage);
      }).catch((err) => {
        pageLabel.textContent = String(err?.message || err);
      });
    } else {
      pageLabel.textContent = 'PDF viewer assets unavailable. Please reinstall or rebuild Trainer.';
    }
  </script>
</body>
</html>`;
}
