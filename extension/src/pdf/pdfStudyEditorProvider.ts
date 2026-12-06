import * as crypto from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';

import type { CommandContext } from '../core/commandContext';
import { COMMAND_IDS } from '../core/constants';
import { SidecarHttpError } from '../core/httpClient';
import { normalizeFsPath } from '../core/workspaceRoots';
import { hostCommandCopy, resolveHostCommandLanguage } from '../commands/hostCommandCopy';
import { sidecarStatusMessage } from '../core/sidecarStatusCopy';
import { getRuntimeWorkspaceId } from '../commands/workspaceContext';

export const PDF_STUDY_VIEW_TYPE = 'trainer.pdfViewer';

const MAX_CACHED_PAGE_RENDERS = 24;
const MAX_EXCERPT_CHARS = 3600;
const MIN_ZOOM_SCALE = 0.5;
const MAX_ZOOM_SCALE = 3.0;
const MAX_RENDER_SCALE = 4.0;

interface PdfOutlineItem {
  title: string;
  page: number;
  level: number;
}

interface PdfInfoPayload {
  ok: boolean;
  title: string;
  page_count: number;
  outline: PdfOutlineItem[];
  path: string;
  resource_id?: string | null;
  has_markdown?: boolean;
  markdown_path?: string | null;
}

interface PdfTextBlock {
  text: string;
  bbox: [number, number, number, number];
}

interface PdfPageTextPayload {
  ok: boolean;
  page: number;
  width: number;
  height: number;
  text: string;
  blocks: PdfTextBlock[];
}

interface PdfSearchMatch {
  page: number;
  snippet: string;
}

interface PdfSearchPayload {
  ok: boolean;
  query: string;
  matches: PdfSearchMatch[];
}

interface PdfResolvedQueryTarget {
  path?: string;
  resourceId?: string;
}

class PdfStudyDocument implements vscode.CustomDocument {
  constructor(readonly uri: vscode.Uri) {}

  dispose(): void {
    // Readonly document backed by the local PDF file and sidecar APIs.
  }
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function clampScale(value: number): number {
  if (!Number.isFinite(value)) {
    return 1.5;
  }
  return Math.max(MIN_ZOOM_SCALE, Math.min(MAX_ZOOM_SCALE, Math.round(value * 100) / 100));
}

function clampRenderScale(value: number): number {
  if (!Number.isFinite(value)) {
    return 1.5;
  }
  return Math.max(MIN_ZOOM_SCALE, Math.min(MAX_RENDER_SCALE, Math.round(value * 100) / 100));
}

function clampDpr(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 1;
  }
  return Math.max(1, Math.min(2, value));
}

function normalizeMatchCandidate(raw: string | null | undefined): string {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) {
    return '';
  }
  if (/^file:\/\//i.test(trimmed)) {
    try {
      return normalizeFsPath(vscode.Uri.parse(trimmed).fsPath).toLowerCase();
    } catch {
      return trimmed.toLowerCase();
    }
  }
  return normalizeFsPath(trimmed).replace(/\\/g, '/').toLowerCase();
}

export class PdfStudyEditorProvider implements vscode.CustomReadonlyEditorProvider<PdfStudyDocument> {
  private static readonly activePanelNavigators = new Map<string, Set<(page: number) => void>>();
  private static readonly pendingInitialPages = new Map<string, { page: number; expiresAt: number }>();

  static requestOpenAtPage(uri: vscode.Uri, page: number | undefined): void {
    if (typeof page !== 'number' || !Number.isFinite(page) || page < 1) {
      return;
    }
    const targetPage = Math.max(1, Math.floor(page));
    const key = normalizeMatchCandidate(uri.scheme === 'file' ? uri.fsPath : uri.path);
    if (!key) {
      return;
    }
    PdfStudyEditorProvider.pendingInitialPages.set(key, {
      page: targetPage,
      expiresAt: Date.now() + 15_000,
    });
    const navigators = PdfStudyEditorProvider.activePanelNavigators.get(key);
    if (navigators && navigators.size > 0) {
      for (const navigate of navigators) {
        navigate(targetPage);
      }
    }
  }

  constructor(private readonly context: CommandContext) {}

  openCustomDocument(uri: vscode.Uri): PdfStudyDocument {
    return new PdfStudyDocument(uri);
  }

  async resolveCustomEditor(
    document: PdfStudyDocument,
    webviewPanel: vscode.WebviewPanel,
  ): Promise<void> {
    const lang = resolveHostCommandLanguage(this.context);
    const strings = {
      prevPage: hostCommandCopy(lang, 'pdfViewerPrevPage'),
      nextPage: hostCommandCopy(lang, 'pdfViewerNextPage'),
      zoomOut: hostCommandCopy(lang, 'pdfViewerZoomOut'),
      zoomIn: hostCommandCopy(lang, 'pdfViewerZoomIn'),
      fitWidth: hostCommandCopy(lang, 'pdfViewerFitWidth'),
      outline: hostCommandCopy(lang, 'pdfViewerOutline'),
      textSearch: hostCommandCopy(lang, 'pdfViewerTextSearch'),
      askCoachPage: hostCommandCopy(lang, 'pdfViewerAskCoachPage'),
      quoteToCoach: hostCommandCopy(lang, 'pdfViewerQuoteToCoach'),
      askSelection: hostCommandCopy(lang, 'pdfViewerAskSelection'),
      openMarkdown: hostCommandCopy(lang, 'pdfViewerOpenMarkdown'),
      openExternal: hostCommandCopy(lang, 'pdfViewerOpenExternal'),
      retry: hostCommandCopy(lang, 'pdfViewerRetry'),
      importToLibrary: hostCommandCopy(lang, 'pdfViewerImportToLibrary'),
      loading: hostCommandCopy(lang, 'pdfViewerLoading'),
      loadingPage: hostCommandCopy(lang, 'pdfViewerLoadingPage'),
      searchPlaceholder: hostCommandCopy(lang, 'pdfViewerSearchPlaceholder'),
      searchButton: hostCommandCopy(lang, 'pdfViewerSearchButton'),
      pageTextHeading: hostCommandCopy(lang, 'pdfViewerPageTextHeading'),
      searchResultsHeading: hostCommandCopy(lang, 'pdfViewerSearchResultsHeading'),
      noOutline: hostCommandCopy(lang, 'pdfViewerNoOutline'),
      noMatches: hostCommandCopy(lang, 'pdfViewerNoMatches'),
      noPageText: hostCommandCopy(lang, 'pdfViewerNoPageText'),
      copyText: hostCommandCopy(lang, 'pdfViewerCopyText'),
      copied: hostCommandCopy(lang, 'pdfViewerCopied'),
      importing: hostCommandCopy(lang, 'pdfViewerImporting'),
      importFailed: hostCommandCopy(lang, 'pdfViewerImportFailed'),
      pageIndicator: hostCommandCopy(lang, 'pdfViewerPageIndicator'),
    };

    const documentTitle = path.basename(document.uri.fsPath || document.uri.path) || 'document.pdf';
    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [],
    };
    webviewPanel.webview.html = renderPdfViewerHtml(webviewPanel.webview, {
      documentTitle,
      strings,
      canImportFile: document.uri.scheme === 'file',
    });

    let disposed = false;
    let activeInfo: PdfInfoPayload | undefined;
    let activePort: number | undefined;
    let activeTarget: PdfResolvedQueryTarget = this.resolveTargetForUri(document.uri);
    const pageDataCache = new Map<string, { dataUrl: string; pageWidthPts?: number }>();
    const pageTextCache = new Map<number, PdfPageTextPayload>();

    const post = (message: unknown): void => {
      if (disposed) {
        return;
      }
      void webviewPanel.webview.postMessage(message);
    };

    const ensureReadyPort = async (): Promise<number | undefined> => {
      const status = await this.context.sidecarManager.ensureRunning();
      if (status.lifecycle !== 'ready' || !status.port) {
        post({
          type: 'pdf/error',
          payload: {
            code: 'sidecar_unavailable',
            message: sidecarStatusMessage(status, lang) || hostCommandCopy(lang, 'pdfViewerErrorSidecar'),
            canImport: false,
          },
        });
        return undefined;
      }
      activePort = status.port;
      return status.port;
    };

    const buildQuery = (extra: Record<string, string | number | undefined>): string => {
      const params = new URLSearchParams();
      params.set('workspace_id', getRuntimeWorkspaceId(this.context));
      const sessionId = this.context.getSessionId();
      if (sessionId) {
        params.set('session_id', sessionId);
      }
      if (activeTarget.path) {
        params.set('path', activeTarget.path);
      }
      if (activeTarget.resourceId) {
        params.set('resource_id', activeTarget.resourceId);
      }
      for (const [key, val] of Object.entries(extra)) {
        if (val !== undefined && val !== '') {
          params.set(key, String(val));
        }
      }
      return params.toString();
    };

    const reportSidecarError = (error: unknown): void => {
      if (error instanceof SidecarHttpError) {
        if (error.statusCode === 403) {
          post({
            type: 'pdf/error',
            payload: {
              code: 'outside_authorized_roots',
              message: hostCommandCopy(lang, 'pdfViewerErrorOutside'),
              canImport: document.uri.scheme === 'file',
            },
          });
          return;
        }
        if (error.statusCode === 503) {
          post({
            type: 'pdf/error',
            payload: {
              code: 'pymupdf_unavailable',
              message: hostCommandCopy(lang, 'pdfViewerErrorUnavailable'),
              canImport: false,
            },
          });
          return;
        }
        post({
          type: 'pdf/error',
          payload: {
            code: error.metadata.code || 'pdf_error',
            message: error.metadata.detail || error.message,
            canImport: false,
          },
        });
        return;
      }
      const message = error instanceof Error ? error.message : hostCommandCopy(lang, 'pdfViewerErrorSidecar');
      post({
        type: 'pdf/error',
        payload: {
          code: 'pdf_error',
          message,
          canImport: false,
        },
      });
    };

    let lastDpr = 1;

    const fetchPagePng = async (
      port: number,
      page: number,
      scale: number,
      dpr = lastDpr,
    ): Promise<{ dataUrl: string; pageWidthPts?: number } | undefined> => {
      const clampedScale = clampScale(scale);
      const effectiveDpr = clampDpr(dpr);
      const renderScale = clampRenderScale(clampedScale * effectiveDpr);
      const cacheKey = `${page}@${renderScale.toFixed(2)}`;
      const cached = pageDataCache.get(cacheKey);
      if (cached) {
        return cached;
      }
      const query = buildQuery({ page, scale: renderScale });
      const result = await this.context.sidecarClient.getBytes(port, `/resource/pdf/page?${query}`);
      const dataUrl = `data:image/png;base64,${result.bytes.toString('base64')}`;
      const rawWidthHeader = result.headers?.['x-pdf-page-width'];
      const rawWidth = Array.isArray(rawWidthHeader) ? rawWidthHeader[0] : rawWidthHeader;
      const parsedWidth = rawWidth ? Number(rawWidth) : NaN;
      const pageWidthPts = Number.isFinite(parsedWidth) && parsedWidth > 0 ? parsedWidth : undefined;
      const entry = { dataUrl, ...(pageWidthPts !== undefined ? { pageWidthPts } : {}) };
      if (pageDataCache.size >= MAX_CACHED_PAGE_RENDERS) {
        const oldest = pageDataCache.keys().next().value;
        if (typeof oldest === 'string') {
          pageDataCache.delete(oldest);
        }
      }
      pageDataCache.set(cacheKey, entry);
      return entry;
    };

    const fetchPageText = async (port: number, page: number): Promise<PdfPageTextPayload> => {
      const cached = pageTextCache.get(page);
      if (cached) {
        return cached;
      }
      const query = buildQuery({ page });
      const payload = await this.context.sidecarClient.getJson<PdfPageTextPayload>(
        port,
        `/resource/pdf/text?${query}`,
      );
      pageTextCache.set(page, payload);
      return payload;
    };

    const docKey = normalizeMatchCandidate(
      document.uri.scheme === 'file' ? document.uri.fsPath : document.uri.path,
    );

    const navigateActivePanelToPage = (requestedPage: number): void => {
      if (disposed || !activeInfo || activeInfo.page_count < 1) {
        return;
      }
      const clamped = Math.max(1, Math.min(activeInfo.page_count, Math.floor(requestedPage)));
      PdfStudyEditorProvider.pendingInitialPages.delete(docKey);
      post({ type: 'pdf/goToPage', payload: { page: clamped } });
    };

    if (docKey) {
      let set = PdfStudyEditorProvider.activePanelNavigators.get(docKey);
      if (!set) {
        set = new Set();
        PdfStudyEditorProvider.activePanelNavigators.set(docKey, set);
      }
      set.add(navigateActivePanelToPage);
    }

    const consumeInitialPage = (pageCount: number): number => {
      if (!docKey) {
        return 1;
      }
      const pending = PdfStudyEditorProvider.pendingInitialPages.get(docKey);
      PdfStudyEditorProvider.pendingInitialPages.delete(docKey);
      if (!pending || pending.expiresAt < Date.now()) {
        return 1;
      }
      return Math.max(1, Math.min(Math.max(1, pageCount), Math.floor(pending.page)));
    };

    const loadDocumentInfoAndFirstPage = async (initialScale = 1.5, dpr = lastDpr): Promise<void> => {
      lastDpr = clampDpr(dpr);
      pageDataCache.clear();
      pageTextCache.clear();
      activeTarget = this.resolveTargetForUri(document.uri);
      const port = await ensureReadyPort();
      if (!port || disposed) {
        return;
      }
      try {
        const info = await this.context.sidecarClient.getJson<PdfInfoPayload>(
          port,
          `/resource/pdf/info?${buildQuery({})}`,
        );
        if (disposed) {
          return;
        }
        activeInfo = info;
        if (info.resource_id && !activeTarget.resourceId) {
          activeTarget = { ...activeTarget, resourceId: info.resource_id };
        }
        const initialPage = consumeInitialPage(info.page_count);
        post({ type: 'pdf/info', payload: { ...info, initial_page: initialPage } });
        if (info.page_count > 0) {
          await loadAndSendPage(initialPage, initialScale, false, lastDpr);
        }
      } catch (error) {
        if (!disposed) {
          reportSidecarError(error);
        }
      }
    };

    const loadAndSendPage = async (
      page: number,
      scale: number,
      forceText = false,
      dpr = lastDpr,
    ): Promise<void> => {
      lastDpr = clampDpr(dpr);
      const port = activePort ?? (await ensureReadyPort());
      if (!port || disposed) {
        return;
      }
      try {
        const [pageRender, textPayload] = await Promise.all([
          fetchPagePng(port, page, scale, lastDpr),
          forceText || page === 1 || pageTextCache.has(page)
            ? fetchPageText(port, page).catch(() => undefined)
            : Promise.resolve(pageTextCache.get(page)),
        ]);
        if (disposed || !pageRender) {
          return;
        }
        post({
          type: 'pdf/pageData',
          payload: {
            page,
            scale: clampScale(scale),
            dataUrl: pageRender.dataUrl,
            ...(pageRender.pageWidthPts !== undefined
              ? { pageWidthPts: pageRender.pageWidthPts }
              : {}),
          },
        });
        if (textPayload) {
          post({ type: 'pdf/pageText', payload: textPayload });
        }
        // Quietly warm the next page so sequential reading feels instantaneous.
        if (activeInfo && page < activeInfo.page_count) {
          const nextPage = page + 1;
          void fetchPagePng(port, nextPage, scale, lastDpr).catch(() => undefined);
        }
      } catch (error) {
        if (!disposed) {
          reportSidecarError(error);
        }
      }
    };

    const handleAskCoach = async (input: {
      page: number;
      quote?: string;
      submit: boolean;
    }): Promise<void> => {
      const currentLang = resolveHostCommandLanguage(this.context);
      const title = activeInfo?.title || documentTitle;
      const cleanQuote = input.quote?.trim();
      let excerpt = cleanQuote ?? '';
      if (!excerpt) {
        let cachedText = pageTextCache.get(input.page);
        if (!cachedText) {
          const port = activePort ?? (await ensureReadyPort());
          if (port) {
            cachedText = await fetchPageText(port, input.page).catch(() => undefined);
          }
        }
        excerpt = cachedText?.text?.trim() ?? '';
      }
      const truncatedExcerpt =
        excerpt.length > MAX_EXCERPT_CHARS
          ? `${excerpt.slice(0, MAX_EXCERPT_CHARS)}\n…`
          : excerpt || title;

      const draft = cleanQuote
        ? hostCommandCopy(currentLang, 'pdfViewerQuotePromptTemplate', {
            title,
            page: input.page,
            quote: truncatedExcerpt,
          })
        : hostCommandCopy(currentLang, 'pdfViewerAskPromptTemplate', {
            title,
            page: input.page,
            excerpt: truncatedExcerpt,
          });

      await this.context.workbench.show();
      await this.context.workbench.syncState();
      await this.context.workbench.postMessage({
        type: 'ui/coachPrompt',
        payload: {
          draft,
          source: 'commandPalette',
          submit: input.submit,
        },
      });
      if (input.submit && typeof vscode.window.setStatusBarMessage === 'function') {
        vscode.window.setStatusBarMessage(
          hostCommandCopy(currentLang, 'pdfViewerSentToCoach', { title, page: input.page }),
          4_000,
        );
      }
    };

    const subscription = webviewPanel.webview.onDidReceiveMessage((rawMessage: unknown) => {
      if (disposed || !rawMessage || typeof rawMessage !== 'object') {
        return;
      }
      const message = rawMessage as {
        type?: unknown;
        page?: unknown;
        scale?: unknown;
        dpr?: unknown;
        query?: unknown;
        quote?: unknown;
        forceText?: unknown;
      };
      switch (message.type) {
        case 'ready': {
          const initialScale = typeof message.scale === 'number' ? clampScale(message.scale) : 1.5;
          void loadDocumentInfoAndFirstPage(initialScale, clampDpr(message.dpr));
          break;
        }
        case 'retry': {
          const initialScale = typeof message.scale === 'number' ? clampScale(message.scale) : 1.5;
          void loadDocumentInfoAndFirstPage(initialScale, clampDpr(message.dpr));
          break;
        }
        case 'loadPage': {
          const page = typeof message.page === 'number' && Number.isFinite(message.page)
            ? Math.max(1, Math.floor(message.page))
            : 1;
          const scale = typeof message.scale === 'number' ? clampScale(message.scale) : 1.5;
          const forceText = message.forceText === true;
          void loadAndSendPage(page, scale, forceText, clampDpr(message.dpr));
          break;
        }
        case 'loadText': {
          const page = typeof message.page === 'number' && Number.isFinite(message.page)
            ? Math.max(1, Math.floor(message.page))
            : 1;
          void (async () => {
            const port = activePort ?? (await ensureReadyPort());
            if (!port || disposed) {
              return;
            }
            try {
              const payload = await fetchPageText(port, page);
              if (!disposed) {
                post({ type: 'pdf/pageText', payload });
              }
            } catch (error) {
              if (!disposed) {
                reportSidecarError(error);
              }
            }
          })();
          break;
        }
        case 'search': {
          const queryText = typeof message.query === 'string' ? message.query.trim() : '';
          void (async () => {
            if (!queryText) {
              post({ type: 'pdf/searchResults', payload: { ok: true, query: '', matches: [] } });
              return;
            }
            const port = activePort ?? (await ensureReadyPort());
            if (!port || disposed) {
              return;
            }
            try {
              const payload = await this.context.sidecarClient.getJson<PdfSearchPayload>(
                port,
                `/resource/pdf/search?${buildQuery({ q: queryText })}`,
              );
              if (!disposed) {
                post({ type: 'pdf/searchResults', payload });
              }
            } catch (error) {
              if (!disposed) {
                reportSidecarError(error);
              }
            }
          })();
          break;
        }
        case 'askCoach': {
          const page = typeof message.page === 'number' && Number.isFinite(message.page)
            ? Math.max(1, Math.floor(message.page))
            : 1;
          const quote = typeof message.quote === 'string' ? message.quote : undefined;
          void handleAskCoach({ page, quote, submit: true });
          break;
        }
        case 'quoteCoach': {
          const page = typeof message.page === 'number' && Number.isFinite(message.page)
            ? Math.max(1, Math.floor(message.page))
            : 1;
          const quote = typeof message.quote === 'string' ? message.quote : undefined;
          void handleAskCoach({ page, quote, submit: false });
          break;
        }
        case 'openMarkdown': {
          if (activeInfo?.resource_id) {
            void vscode.commands.executeCommand(COMMAND_IDS.openResource, {
              resourceId: activeInfo.resource_id,
              openMarkdown: true,
            });
          }
          break;
        }
        case 'openExternal': {
          void vscode.env.openExternal(document.uri);
          break;
        }
        case 'importToLibrary': {
          if (document.uri.scheme !== 'file') {
            return;
          }
          void (async () => {
            post({ type: 'pdf/importing', payload: { active: true } });
            try {
              const result = (await vscode.commands.executeCommand(COMMAND_IDS.uploadResource, {
                mode: 'pdf',
                filePaths: [document.uri.fsPath],
              })) as { ok?: boolean } | undefined;
              if (disposed) {
                return;
              }
              if (result && result.ok === false) {
                post({
                  type: 'pdf/error',
                  payload: {
                    code: 'import_failed',
                    message: strings.importFailed,
                    canImport: true,
                  },
                });
                return;
              }
              await loadDocumentInfoAndFirstPage(1.5);
            } catch {
              if (!disposed) {
                post({
                  type: 'pdf/error',
                  payload: {
                    code: 'import_failed',
                    message: strings.importFailed,
                    canImport: true,
                  },
                });
              }
            }
          })();
          break;
        }
        default:
          break;
      }
    });

    webviewPanel.onDidDispose(() => {
      disposed = true;
      if (docKey) {
        const set = PdfStudyEditorProvider.activePanelNavigators.get(docKey);
        if (set) {
          set.delete(navigateActivePanelToPage);
          if (set.size === 0) {
            PdfStudyEditorProvider.activePanelNavigators.delete(docKey);
          }
        }
      }
      pageDataCache.clear();
      pageTextCache.clear();
      subscription.dispose();
    });
  }

  private resolveTargetForUri(uri: vscode.Uri): PdfResolvedQueryTarget {
    const rawPath = uri.scheme === 'file' ? uri.fsPath : uri.path;
    const normalizedPath = normalizeMatchCandidate(rawPath);
    const resources = this.context.getHostState().bootstrap.resources;
    for (const resource of resources) {
      const candidates = [
        resource.canonicalOriginalPath,
        resource.sandboxPath,
        resource.source,
      ];
      for (const cand of candidates) {
        const normalizedCandidate = normalizeMatchCandidate(cand);
        if (!normalizedCandidate) {
          continue;
        }
        if (
          normalizedPath === normalizedCandidate ||
          (normalizedCandidate.includes('/') && normalizedPath.endsWith(`/${normalizedCandidate.replace(/^\/+/, '')}`))
        ) {
          return {
            path: rawPath,
            resourceId: resource.id,
          };
        }
      }
    }
    return { path: rawPath };
  }
}

interface PdfViewerTemplateData {
  documentTitle: string;
  canImportFile: boolean;
  strings: Record<string, string>;
}

function renderPdfViewerHtml(webview: vscode.Webview, data: PdfViewerTemplateData): string {
  const nonce = crypto.randomBytes(16).toString('hex');
  const csp = [
    "default-src 'none'",
    `img-src ${webview.cspSource} data:`,
    `style-src 'nonce-${nonce}'`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ');
  const bootstrapJson = safeJsonForScript(data);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(data.documentTitle)}</title>
  <style nonce="${nonce}">
    :root {
      color-scheme: light dark;
    }
    * {
      box-sizing: border-box;
    }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      overflow: hidden;
      background: var(--vscode-editor-background);
      color: var(--vscode-editor-foreground);
      font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, sans-serif);
      font-size: 13px;
    }
    .pdf-app {
      display: flex;
      flex-direction: column;
      height: 100vh;
      width: 100%;
    }
    .pdf-toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 12px;
      background: var(--vscode-editorGroupHeader-tabsBackground, var(--vscode-sideBar-background));
      border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.22));
      z-index: 10;
    }
    .pdf-toolbar-group {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }
    .pdf-title {
      font-weight: 600;
      max-width: 240px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      padding: 0 4px;
    }
    .pdf-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      height: 28px;
      padding: 0 10px;
      border-radius: 6px;
      border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.25));
      background: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.14));
      color: var(--vscode-button-secondaryForeground, var(--vscode-editor-foreground));
      font: inherit;
      font-size: 12px;
      cursor: pointer;
      white-space: nowrap;
      transition: background 120ms ease, border-color 120ms ease;
    }
    .pdf-btn:hover:not(:disabled) {
      background: var(--vscode-button-secondaryHoverBackground, rgba(128,128,128,0.24));
    }
    .pdf-btn:focus-visible,
    .pdf-input:focus-visible {
      outline: 1px solid var(--vscode-focusBorder);
      outline-offset: 1px;
    }
    .pdf-btn:disabled {
      opacity: 0.45;
      cursor: default;
    }
    .pdf-btn.is-active {
      border-color: var(--vscode-focusBorder);
      background: color-mix(in srgb, var(--vscode-focusBorder) 18%, transparent);
    }
    .pdf-btn.is-primary {
      border-color: transparent;
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      font-weight: 500;
    }
    .pdf-btn.is-primary:hover:not(:disabled) {
      background: var(--vscode-button-hoverBackground);
    }
    .pdf-btn-icon {
      min-width: 28px;
      padding: 0 7px;
    }
    .pdf-page-box {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-variant-numeric: tabular-nums;
      font-size: 12px;
    }
    .pdf-input {
      height: 26px;
      border-radius: 5px;
      border: 1px solid var(--vscode-input-border, rgba(128,128,128,0.35));
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      padding: 0 7px;
      font: inherit;
      font-size: 12px;
    }
    .pdf-page-input {
      width: 52px;
      text-align: center;
      font-variant-numeric: tabular-nums;
    }
    .pdf-zoom-label {
      min-width: 44px;
      text-align: center;
      font-variant-numeric: tabular-nums;
      font-size: 12px;
      color: var(--vscode-descriptionForeground);
    }
    .pdf-workspace {
      flex: 1 1 auto;
      display: flex;
      min-height: 0;
      width: 100%;
      overflow: hidden;
    }
    .pdf-drawer {
      width: 260px;
      max-width: 36vw;
      display: flex;
      flex-direction: column;
      background: var(--vscode-sideBar-background);
      border-right: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.22));
      overflow: hidden;
    }
    .pdf-drawer.is-right {
      width: 330px;
      border-right: none;
      border-left: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.22));
    }
    .pdf-drawer[hidden] {
      display: none;
    }
    .pdf-drawer-header {
      padding: 10px 12px;
      font-size: 12px;
      font-weight: 600;
      border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.18));
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .pdf-drawer-body {
      flex: 1 1 auto;
      overflow-y: auto;
      padding: 10px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .pdf-outline-item {
      width: 100%;
      text-align: left;
      border: none;
      background: transparent;
      color: var(--vscode-foreground);
      padding: 6px 8px;
      border-radius: 5px;
      cursor: pointer;
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 8px;
      font: inherit;
      font-size: 12px;
      line-height: 1.4;
    }
    .pdf-outline-item:hover {
      background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.14));
    }
    .pdf-outline-item.is-current {
      background: var(--vscode-list-activeSelectionBackground, rgba(128,128,128,0.24));
      color: var(--vscode-list-activeSelectionForeground, inherit);
    }
    .pdf-outline-page {
      color: var(--vscode-descriptionForeground);
      font-size: 11px;
      font-variant-numeric: tabular-nums;
      flex-shrink: 0;
    }
    .pdf-stage {
      flex: 1 1 auto;
      overflow: auto;
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      padding: 20px 24px 36px;
      position: relative;
      background: color-mix(in srgb, var(--vscode-editor-background) 88%, var(--vscode-sideBar-background));
    }
    .pdf-page-frame {
      position: relative;
      display: inline-flex;
      justify-content: center;
      align-items: flex-start;
      flex: 0 0 auto;
      margin: 0 auto;
    }
    .pdf-page-img {
      display: block;
      height: auto;
      background: #ffffff;
      border-radius: 6px;
      box-shadow: 0 8px 28px rgba(0, 0, 0, 0.22);
    }
    .pdf-state-card {
      margin: auto;
      max-width: 460px;
      padding: 22px 24px;
      border-radius: 10px;
      background: var(--vscode-editorWidget-background, var(--vscode-sideBar-background));
      border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.28));
      display: flex;
      flex-direction: column;
      gap: 12px;
      text-align: left;
    }
    .pdf-state-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .pdf-status-pill {
      position: sticky;
      top: 8px;
      align-self: center;
      padding: 4px 10px;
      border-radius: 999px;
      background: var(--vscode-editorWidget-background);
      border: 1px solid var(--vscode-panel-border);
      font-size: 12px;
      color: var(--vscode-descriptionForeground);
      z-index: 4;
      margin-bottom: 10px;
    }
    .pdf-search-form {
      display: flex;
      gap: 6px;
    }
    .pdf-search-form .pdf-input {
      flex: 1 1 auto;
      min-width: 0;
    }
    .pdf-section-label {
      font-size: 11px;
      font-weight: 600;
      color: var(--vscode-descriptionForeground);
      margin-top: 4px;
    }
    .pdf-match-item {
      width: 100%;
      text-align: left;
      padding: 8px;
      border-radius: 6px;
      border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.22));
      background: var(--vscode-editor-background);
      color: var(--vscode-editor-foreground);
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 3px;
      font: inherit;
      font-size: 12px;
    }
    .pdf-match-item:hover {
      border-color: var(--vscode-focusBorder);
    }
    .pdf-block-card {
      padding: 8px 10px;
      border-radius: 6px;
      border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.2));
      background: var(--vscode-editor-background);
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .pdf-block-text {
      margin: 0;
      white-space: pre-wrap;
      word-break: break-word;
      user-select: text;
      line-height: 1.5;
      font-size: 12.5px;
    }
    .pdf-block-actions {
      display: flex;
      justify-content: flex-end;
    }
    .pdf-empty-note {
      color: var(--vscode-descriptionForeground);
      font-size: 12px;
      line-height: 1.5;
      margin: 4px 0;
    }
    @media (prefers-reduced-motion: reduce) {
      .pdf-btn {
        transition: none;
      }
    }
  </style>
</head>
<body>
  <div class="pdf-app">
    <header class="pdf-toolbar">
      <div class="pdf-toolbar-group">
        <button id="toggleOutlineBtn" class="pdf-btn" type="button"></button>
        <button id="toggleTextBtn" class="pdf-btn" type="button"></button>
        <span id="docTitle" class="pdf-title"></span>
      </div>
      <div class="pdf-toolbar-group">
        <button id="prevPageBtn" class="pdf-btn pdf-btn-icon" type="button" aria-label="prev">&lsaquo;</button>
        <label class="pdf-page-box">
          <input id="pageInput" class="pdf-input pdf-page-input" type="number" min="1" value="1" />
          <span id="pageTotalLabel">/ 1</span>
        </label>
        <button id="nextPageBtn" class="pdf-btn pdf-btn-icon" type="button" aria-label="next">&rsaquo;</button>
        <button id="zoomOutBtn" class="pdf-btn pdf-btn-icon" type="button">-</button>
        <span id="zoomLabel" class="pdf-zoom-label">150%</span>
        <button id="zoomInBtn" class="pdf-btn pdf-btn-icon" type="button">+</button>
        <button id="fitWidthBtn" class="pdf-btn" type="button"></button>
      </div>
      <div class="pdf-toolbar-group">
        <button id="askCoachBtn" class="pdf-btn is-primary" type="button"></button>
        <button id="openMarkdownBtn" class="pdf-btn" type="button" hidden></button>
        <button id="openExternalBtn" class="pdf-btn" type="button"></button>
      </div>
    </header>
    <main class="pdf-workspace">
      <aside id="outlineDrawer" class="pdf-drawer" hidden>
        <div class="pdf-drawer-header">
          <span id="outlineHeading"></span>
        </div>
        <div id="outlineBody" class="pdf-drawer-body"></div>
      </aside>
      <section id="stage" class="pdf-stage">
        <div id="loadingBanner" class="pdf-status-pill"></div>
        <div id="errorCard" class="pdf-state-card" hidden>
          <div id="errorMessage"></div>
          <div class="pdf-state-actions">
            <button id="retryBtn" class="pdf-btn is-primary" type="button"></button>
            <button id="importBtn" class="pdf-btn" type="button" hidden></button>
            <button id="errorExternalBtn" class="pdf-btn" type="button"></button>
          </div>
        </div>
        <div id="pageFrame" class="pdf-page-frame" hidden>
          <img id="pageImage" class="pdf-page-img" alt="" />
        </div>
      </section>
      <aside id="textDrawer" class="pdf-drawer is-right" hidden>
        <div class="pdf-drawer-header">
          <span id="textDrawerHeading"></span>
          <button id="copyTextBtn" class="pdf-btn" type="button"></button>
        </div>
        <div class="pdf-drawer-body">
          <form id="searchForm" class="pdf-search-form">
            <input id="searchInput" class="pdf-input" type="search" />
            <button id="searchBtn" class="pdf-btn" type="submit"></button>
          </form>
          <button id="askSelectionBtn" class="pdf-btn is-primary" type="button" hidden></button>
          <div id="searchSection" hidden>
            <div id="searchHeading" class="pdf-section-label"></div>
            <div id="searchResults"></div>
          </div>
          <div id="pageTextHeading" class="pdf-section-label"></div>
          <div id="pageTextBlocks"></div>
        </div>
      </aside>
    </main>
  </div>
  <script nonce="${nonce}">
    (() => {
      const vscode = acquireVsCodeApi();
      const bootstrap = ${bootstrapJson};
      const strings = bootstrap.strings;

      const state = {
        info: null,
        page: 1,
        scale: 1.5,
        pageWidthPts: 612,
        textByPage: new Map(),
        outlineOpen: false,
        textOpen: false,
        loading: true,
        lastSearch: null,
      };

      const el = {
        docTitle: document.getElementById('docTitle'),
        toggleOutlineBtn: document.getElementById('toggleOutlineBtn'),
        toggleTextBtn: document.getElementById('toggleTextBtn'),
        prevPageBtn: document.getElementById('prevPageBtn'),
        nextPageBtn: document.getElementById('nextPageBtn'),
        pageInput: document.getElementById('pageInput'),
        pageTotalLabel: document.getElementById('pageTotalLabel'),
        zoomOutBtn: document.getElementById('zoomOutBtn'),
        zoomInBtn: document.getElementById('zoomInBtn'),
        zoomLabel: document.getElementById('zoomLabel'),
        fitWidthBtn: document.getElementById('fitWidthBtn'),
        askCoachBtn: document.getElementById('askCoachBtn'),
        openMarkdownBtn: document.getElementById('openMarkdownBtn'),
        openExternalBtn: document.getElementById('openExternalBtn'),
        outlineDrawer: document.getElementById('outlineDrawer'),
        outlineHeading: document.getElementById('outlineHeading'),
        outlineBody: document.getElementById('outlineBody'),
        stage: document.getElementById('stage'),
        loadingBanner: document.getElementById('loadingBanner'),
        errorCard: document.getElementById('errorCard'),
        errorMessage: document.getElementById('errorMessage'),
        retryBtn: document.getElementById('retryBtn'),
        importBtn: document.getElementById('importBtn'),
        errorExternalBtn: document.getElementById('errorExternalBtn'),
        pageFrame: document.getElementById('pageFrame'),
        pageImage: document.getElementById('pageImage'),
        textDrawer: document.getElementById('textDrawer'),
        textDrawerHeading: document.getElementById('textDrawerHeading'),
        copyTextBtn: document.getElementById('copyTextBtn'),
        searchForm: document.getElementById('searchForm'),
        searchInput: document.getElementById('searchInput'),
        searchBtn: document.getElementById('searchBtn'),
        askSelectionBtn: document.getElementById('askSelectionBtn'),
        searchSection: document.getElementById('searchSection'),
        searchHeading: document.getElementById('searchHeading'),
        searchResults: document.getElementById('searchResults'),
        pageTextHeading: document.getElementById('pageTextHeading'),
        pageTextBlocks: document.getElementById('pageTextBlocks'),
      };

      el.docTitle.textContent = bootstrap.documentTitle;
      el.toggleOutlineBtn.textContent = strings.outline;
      el.toggleTextBtn.textContent = strings.textSearch;
      el.prevPageBtn.title = strings.prevPage;
      el.nextPageBtn.title = strings.nextPage;
      el.zoomOutBtn.title = strings.zoomOut;
      el.zoomInBtn.title = strings.zoomIn;
      el.fitWidthBtn.textContent = strings.fitWidth;
      el.askCoachBtn.textContent = strings.askCoachPage;
      el.openMarkdownBtn.textContent = strings.openMarkdown;
      el.openExternalBtn.textContent = strings.openExternal;
      el.outlineHeading.textContent = strings.outline;
      el.textDrawerHeading.textContent = strings.textSearch;
      el.copyTextBtn.textContent = strings.copyText;
      el.searchInput.placeholder = strings.searchPlaceholder;
      el.searchBtn.textContent = strings.searchButton;
      el.searchHeading.textContent = strings.searchResultsHeading;
      el.pageTextHeading.textContent = strings.pageTextHeading;
      el.askSelectionBtn.textContent = strings.askSelection;
      el.retryBtn.textContent = strings.retry;
      el.importBtn.textContent = strings.importToLibrary;
      el.errorExternalBtn.textContent = strings.openExternal;
      el.loadingBanner.textContent = strings.loading;

      function formatTpl(template, params) {
        let out = String(template || '');
        for (const [key, value] of Object.entries(params)) {
          out = out.split('{' + key + '}').join(String(value));
        }
        return out;
      }

      function updateToolbarState() {
        const total = state.info ? Math.max(1, state.info.page_count) : 1;
        el.pageInput.value = String(state.page);
        el.pageInput.max = String(total);
        el.pageTotalLabel.textContent = '/ ' + total;
        el.prevPageBtn.disabled = !state.info || state.page <= 1;
        el.nextPageBtn.disabled = !state.info || state.page >= total;
        el.zoomLabel.textContent = Math.round(state.scale * 100) + '%';
        el.toggleOutlineBtn.classList.toggle('is-active', state.outlineOpen);
        el.toggleTextBtn.classList.toggle('is-active', state.textOpen);
        el.outlineDrawer.hidden = !state.outlineOpen;
        el.textDrawer.hidden = !state.textOpen;
        const hasMarkdown = Boolean(state.info && state.info.has_markdown && state.info.resource_id);
        el.openMarkdownBtn.hidden = !hasMarkdown;
        el.askCoachBtn.disabled = !state.info;
      }

      let zoomRenderTimer = null;

      function goToPage(nextPage, options) {
        if (!state.info || state.info.page_count < 1) {
          return;
        }
        if (zoomRenderTimer !== null) {
          clearTimeout(zoomRenderTimer);
          zoomRenderTimer = null;
        }
        const total = state.info.page_count;
        const clamped = Math.max(1, Math.min(total, Math.floor(nextPage)));
        const forceReload = Boolean(options && options.force);
        const preserveScroll = Boolean(options && options.preserveScroll);
        if (clamped === state.page && !forceReload && !el.pageFrame.hidden) {
          return;
        }
        state.page = clamped;
        state.loading = true;
        el.errorCard.hidden = true;
        if (!preserveScroll || el.pageFrame.hidden) {
          el.loadingBanner.textContent = formatTpl(strings.loadingPage, { page: clamped });
          el.loadingBanner.hidden = false;
        }
        updateToolbarState();
        renderOutline();
        renderPageText();
        if (!preserveScroll) {
          el.stage.scrollTop = 0;
        }
        vscode.postMessage({
          type: 'loadPage',
          page: clamped,
          scale: state.scale,
          dpr: Math.max(1, Math.min(2, Number(window.devicePixelRatio) || 1)),
          forceText: state.textOpen,
        });
      }

      function setScale(nextScale, options) {
        const clamped = Math.max(0.5, Math.min(3.0, Math.round(nextScale * 100) / 100));
        if (clamped === state.scale && !el.pageFrame.hidden) {
          return;
        }
        const prevScale = state.scale || 1;
        state.scale = clamped;
        updateToolbarState();
        if (!el.pageFrame.hidden && state.pageWidthPts > 0) {
          const ratio = clamped / prevScale;
          const displayWidthPx = Math.max(120, Math.round(state.pageWidthPts * clamped));
          el.pageImage.style.width = displayWidthPx + 'px';
          el.stage.scrollTop = Math.max(0, Math.round(el.stage.scrollTop * ratio));
          el.stage.scrollLeft = Math.max(0, Math.round(el.stage.scrollLeft * ratio));
        }
        if (zoomRenderTimer !== null) {
          clearTimeout(zoomRenderTimer);
          zoomRenderTimer = null;
        }
        const debounceMs = options && typeof options.debounceMs === 'number' ? options.debounceMs : 0;
        if (debounceMs > 0) {
          zoomRenderTimer = setTimeout(() => {
            zoomRenderTimer = null;
            goToPage(state.page, { force: true, preserveScroll: true });
          }, debounceMs);
        } else {
          goToPage(state.page, { force: true, preserveScroll: true });
        }
      }

      function renderOutline() {
        el.outlineBody.textContent = '';
        const items = state.info && Array.isArray(state.info.outline) ? state.info.outline : [];
        if (items.length === 0) {
          const empty = document.createElement('p');
          empty.className = 'pdf-empty-note';
          empty.textContent = strings.noOutline;
          el.outlineBody.appendChild(empty);
          return;
        }
        let activeIdx = -1;
        for (let i = 0; i < items.length; i++) {
          if (items[i].page <= state.page) {
            activeIdx = i;
          }
        }
        items.forEach((item, idx) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'pdf-outline-item' + (idx === activeIdx ? ' is-current' : '');
          btn.style.paddingLeft = Math.min(36, 8 + Math.max(0, (item.level || 1) - 1) * 12) + 'px';
          const titleSpan = document.createElement('span');
          titleSpan.textContent = item.title;
          const pageSpan = document.createElement('span');
          pageSpan.className = 'pdf-outline-page';
          pageSpan.textContent = String(item.page);
          btn.appendChild(titleSpan);
          btn.appendChild(pageSpan);
          btn.addEventListener('click', () => goToPage(item.page));
          el.outlineBody.appendChild(btn);
        });
      }

      function renderPageText() {
        el.pageTextBlocks.textContent = '';
        const payload = state.textByPage.get(state.page);
        if (!payload) {
          if (state.textOpen && state.info) {
            vscode.postMessage({ type: 'loadText', page: state.page });
          }
          return;
        }
        const blocks = Array.isArray(payload.blocks) ? payload.blocks : [];
        if (blocks.length === 0 && (!payload.text || !payload.text.trim())) {
          const empty = document.createElement('p');
          empty.className = 'pdf-empty-note';
          empty.textContent = strings.noPageText;
          el.pageTextBlocks.appendChild(empty);
          return;
        }
        const list = blocks.length > 0 ? blocks : [{ text: payload.text }];
        list.forEach((block) => {
          const card = document.createElement('div');
          card.className = 'pdf-block-card';
          const p = document.createElement('p');
          p.className = 'pdf-block-text';
          p.textContent = block.text;
          const actions = document.createElement('div');
          actions.className = 'pdf-block-actions';
          const quoteBtn = document.createElement('button');
          quoteBtn.type = 'button';
          quoteBtn.className = 'pdf-btn';
          quoteBtn.textContent = strings.quoteToCoach;
          quoteBtn.addEventListener('click', () => {
            vscode.postMessage({ type: 'quoteCoach', page: state.page, quote: block.text });
          });
          actions.appendChild(quoteBtn);
          card.appendChild(p);
          card.appendChild(actions);
          el.pageTextBlocks.appendChild(card);
        });
      }

      function renderSearchResults(payload) {
        state.lastSearch = payload;
        el.searchResults.textContent = '';
        if (!payload || !payload.query) {
          el.searchSection.hidden = true;
          return;
        }
        el.searchSection.hidden = false;
        const matches = Array.isArray(payload.matches) ? payload.matches : [];
        if (matches.length === 0) {
          const empty = document.createElement('p');
          empty.className = 'pdf-empty-note';
          empty.textContent = strings.noMatches;
          el.searchResults.appendChild(empty);
          return;
        }
        matches.forEach((match) => {
          const item = document.createElement('button');
          item.type = 'button';
          item.className = 'pdf-match-item';
          const badge = document.createElement('span');
          badge.className = 'pdf-outline-page';
          badge.textContent = formatTpl(strings.pageIndicator, {
            page: match.page,
            total: state.info ? state.info.page_count : match.page,
          });
          const snippet = document.createElement('span');
          snippet.textContent = match.snippet;
          item.appendChild(badge);
          item.appendChild(snippet);
          item.addEventListener('click', () => goToPage(match.page));
          el.searchResults.appendChild(item);
        });
      }

      function selectedDrawerText() {
        const selection = window.getSelection();
        if (!selection) {
          return '';
        }
        const selected = selection.toString().trim();
        if (!selected) {
          return '';
        }
        return selected;
      }

      document.addEventListener('selectionchange', () => {
        const chosen = selectedDrawerText();
        el.askSelectionBtn.hidden = !state.textOpen || !chosen;
      });

      el.askSelectionBtn.addEventListener('click', () => {
        const chosen = selectedDrawerText();
        if (chosen) {
          vscode.postMessage({ type: 'quoteCoach', page: state.page, quote: chosen });
        }
      });

      el.toggleOutlineBtn.addEventListener('click', () => {
        state.outlineOpen = !state.outlineOpen;
        updateToolbarState();
      });

      el.toggleTextBtn.addEventListener('click', () => {
        state.textOpen = !state.textOpen;
        updateToolbarState();
        if (state.textOpen) {
          renderPageText();
        }
      });

      el.prevPageBtn.addEventListener('click', () => goToPage(state.page - 1));
      el.nextPageBtn.addEventListener('click', () => goToPage(state.page + 1));

      el.pageInput.addEventListener('change', () => {
        const parsed = Number(el.pageInput.value);
        if (Number.isFinite(parsed)) {
          goToPage(parsed);
        } else {
          updateToolbarState();
        }
      });

      el.zoomOutBtn.addEventListener('click', () => setScale(state.scale - 0.25));
      el.zoomInBtn.addEventListener('click', () => setScale(state.scale + 0.25));
      el.fitWidthBtn.addEventListener('click', () => {
        const available = Math.max(320, el.stage.clientWidth - 48);
        const fit = available / Math.max(300, state.pageWidthPts);
        setScale(fit);
      });
      el.stage.addEventListener(
        'wheel',
        (event) => {
          if (event.ctrlKey || event.metaKey) {
            event.preventDefault();
            if (!event.deltaY) {
              return;
            }
            const step = Math.max(0.02, Math.min(0.15, Math.abs(event.deltaY) * 0.004));
            setScale(state.scale + (event.deltaY < 0 ? step : -step), { debounceMs: 110 });
          }
        },
        { passive: false },
      );

      el.askCoachBtn.addEventListener('click', () => {
        vscode.postMessage({ type: 'askCoach', page: state.page });
      });
      el.openMarkdownBtn.addEventListener('click', () => {
        vscode.postMessage({ type: 'openMarkdown' });
      });
      el.openExternalBtn.addEventListener('click', () => {
        vscode.postMessage({ type: 'openExternal' });
      });
      el.errorExternalBtn.addEventListener('click', () => {
        vscode.postMessage({ type: 'openExternal' });
      });
      el.retryBtn.addEventListener('click', () => {
        el.errorCard.hidden = true;
        el.loadingBanner.textContent = strings.loading;
        el.loadingBanner.hidden = false;
        vscode.postMessage({
          type: 'retry',
          scale: state.scale,
          dpr: Math.max(1, Math.min(2, Number(window.devicePixelRatio) || 1)),
        });
      });
      el.importBtn.addEventListener('click', () => {
        vscode.postMessage({ type: 'importToLibrary' });
      });

      el.copyTextBtn.addEventListener('click', async () => {
        const payload = state.textByPage.get(state.page);
        if (!payload || !payload.text) {
          return;
        }
        try {
          await navigator.clipboard.writeText(payload.text);
          el.copyTextBtn.textContent = strings.copied;
          setTimeout(() => {
            el.copyTextBtn.textContent = strings.copyText;
          }, 1500);
        } catch {
          // Ignore clipboard denial.
        }
      });

      el.searchForm.addEventListener('submit', (event) => {
        event.preventDefault();
        vscode.postMessage({ type: 'search', query: el.searchInput.value });
      });

      window.addEventListener('keydown', (event) => {
        const activeTag = document.activeElement && document.activeElement.tagName;
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
          event.preventDefault();
          state.textOpen = true;
          updateToolbarState();
          renderPageText();
          el.searchInput.focus();
          return;
        }
        if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') {
          return;
        }
        if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
          event.preventDefault();
          goToPage(state.page - 1);
        } else if (event.key === 'ArrowRight' || event.key === 'PageDown') {
          event.preventDefault();
          goToPage(state.page + 1);
        } else if (event.key === '=' || event.key === '+') {
          event.preventDefault();
          setScale(state.scale + 0.25);
        } else if (event.key === '-') {
          event.preventDefault();
          setScale(state.scale - 0.25);
        } else if (event.key === '0') {
          event.preventDefault();
          const available = Math.max(320, el.stage.clientWidth - 48);
          setScale(available / Math.max(300, state.pageWidthPts));
        }
      });

      window.addEventListener('message', (event) => {
        const msg = event.data;
        if (!msg || typeof msg !== 'object') {
          return;
        }
        if (msg.type === 'pdf/info') {
          state.info = msg.payload;
          const initialPage =
            typeof msg.payload.initial_page === 'number' && Number.isFinite(msg.payload.initial_page)
              ? Math.max(1, Math.min(Math.max(1, msg.payload.page_count || 1), Math.floor(msg.payload.initial_page)))
              : 1;
          state.page = initialPage;
          el.docTitle.textContent = msg.payload.title || bootstrap.documentTitle;
          el.errorCard.hidden = true;
          if (!state.outlineOpen && Array.isArray(msg.payload.outline) && msg.payload.outline.length > 0) {
            state.outlineOpen = window.innerWidth >= 900;
          }
          renderOutline();
          updateToolbarState();
          return;
        }
        if (msg.type === 'pdf/goToPage') {
          if (msg.payload && typeof msg.payload.page === 'number' && Number.isFinite(msg.payload.page)) {
            goToPage(msg.payload.page);
          }
          return;
        }
        if (msg.type === 'pdf/pageData') {
          const scaleMatches =
            typeof msg.payload.scale !== 'number' ||
            Math.abs(msg.payload.scale - state.scale) < 0.005;
          if (msg.payload.page === state.page && scaleMatches) {
            if (typeof msg.payload.pageWidthPts === 'number' && msg.payload.pageWidthPts > 0) {
              state.pageWidthPts = msg.payload.pageWidthPts;
            }
            const displayWidthPx = Math.max(120, Math.round(state.pageWidthPts * state.scale));
            state.loading = false;
            el.loadingBanner.hidden = true;
            el.errorCard.hidden = true;
            el.pageImage.style.width = displayWidthPx + 'px';
            el.pageImage.style.height = 'auto';
            el.pageImage.src = msg.payload.dataUrl;
            el.pageImage.alt = formatTpl(strings.pageIndicator, {
              page: msg.payload.page,
              total: state.info ? state.info.page_count : msg.payload.page,
            });
            el.pageFrame.hidden = false;
            updateToolbarState();
          }
          return;
        }
        if (msg.type === 'pdf/pageText') {
          const payload = msg.payload;
          if (payload && typeof payload.page === 'number') {
            if (typeof payload.width === 'number' && payload.width > 0) {
              state.pageWidthPts = payload.width;
            }
            state.textByPage.set(payload.page, payload);
            if (payload.page === state.page) {
              renderPageText();
            }
          }
          return;
        }
        if (msg.type === 'pdf/searchResults') {
          renderSearchResults(msg.payload);
          return;
        }
        if (msg.type === 'pdf/importing') {
          el.errorCard.hidden = true;
          el.loadingBanner.textContent = strings.importing;
          el.loadingBanner.hidden = false;
          return;
        }
        if (msg.type === 'pdf/error') {
          state.loading = false;
          el.loadingBanner.hidden = true;
          el.pageFrame.hidden = true;
          el.errorMessage.textContent = (msg.payload && msg.payload.message) || '';
          el.importBtn.hidden = !(msg.payload && msg.payload.canImport && bootstrap.canImportFile);
          el.errorCard.hidden = false;
        }
      });

      updateToolbarState();
      vscode.postMessage({
        type: 'ready',
        scale: state.scale,
        dpr: Math.max(1, Math.min(2, Number(window.devicePixelRatio) || 1)),
      });
    })();
  </script>
</body>
</html>`;
}
