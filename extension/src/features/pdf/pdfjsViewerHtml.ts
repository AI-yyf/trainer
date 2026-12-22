import * as crypto from 'node:crypto';
import type { ComposerLanguage } from '../../../../shared/src/types';
import { resolvePdfViewerCopy, type PdfViewerCopy } from './pdfjsViewerCopy';
import { buildPdfViewerClientScript } from './pdfjsViewerScript';
import { PDF_VIEWER_STYLES } from './pdfjsViewerStyles';

export { resolvePdfViewerCopy, type PdfViewerCopy };

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildPdfViewerHtml(options: {
  cspSource: string;
  fileName: string;
  pdfUri: string;
  pdfjsModuleUri: string;
  pdfjsWorkerUri: string;
  cMapUrl?: string;
  standardFontDataUrl?: string;
  initialPage: number;
  language?: ComposerLanguage;
}): string {
  const nonce = crypto.randomBytes(16).toString('hex');
  const copy = resolvePdfViewerCopy(options.language ?? 'en-US');
  const configJson = JSON.stringify({
    fileName: options.fileName,
    pdfUri: options.pdfUri,
    pdfjsModuleUri: options.pdfjsModuleUri,
    pdfjsWorkerUri: options.pdfjsWorkerUri,
    cMapUrl: options.cMapUrl ?? '',
    standardFontDataUrl: options.standardFontDataUrl ?? '',
    initialPage: options.initialPage,
    copy,
  }).replace(/</g, '\\u003c');

  return `<!DOCTYPE html>
<html lang="${escapeHtml(options.language ?? 'en-US')}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${options.cspSource} data: blob:; font-src ${options.cspSource} data: blob:; script-src 'nonce-${nonce}' ${options.cspSource}; style-src 'unsafe-inline' ${options.cspSource}; connect-src ${options.cspSource} blob: data:; worker-src ${options.cspSource} blob:;" />
  <title>${escapeHtml(options.fileName)}</title>
  <style>${PDF_VIEWER_STYLES}</style>
</head>
<body>
  <div class="toolbar" role="toolbar">
    <div class="toolbar-group">
      <button id="prev" type="button" title="${escapeHtml(copy.prevPage)}" aria-label="${escapeHtml(copy.prevPage)}">◀</button>
      <input id="pageInput" class="page-input" type="number" min="1" value="${Math.max(1, Math.floor(options.initialPage || 1))}" aria-label="${escapeHtml(copy.pageNumber)}" />
      <span id="pageTotal" class="page-total">/ 1</span>
      <button id="next" type="button" title="${escapeHtml(copy.nextPage)}" aria-label="${escapeHtml(copy.nextPage)}">▶</button>
    </div>
    <div class="toolbar-group">
      <button id="zoomOut" type="button" title="${escapeHtml(copy.zoomOut)}" aria-label="${escapeHtml(copy.zoomOut)}">−</button>
      <span id="zoomLabel" class="zoom-label">100%</span>
      <button id="zoomIn" type="button" title="${escapeHtml(copy.zoomIn)}" aria-label="${escapeHtml(copy.zoomIn)}">+</button>
      <button id="fitWidth" type="button" title="${escapeHtml(copy.fitWidth)}" aria-label="${escapeHtml(copy.fitWidth)}" aria-pressed="true">↔</button>
    </div>
    <div class="toolbar-group search-group">
      <input id="searchInput" class="search-input" type="search" placeholder="${escapeHtml(copy.searchPlaceholder)}" aria-label="${escapeHtml(copy.searchPlaceholder)}" />
      <span id="searchCount" class="search-count" aria-live="polite"></span>
      <button id="searchPrev" type="button" title="${escapeHtml(copy.prevMatch)}" aria-label="${escapeHtml(copy.prevMatch)}">↑</button>
      <button id="searchNext" type="button" title="${escapeHtml(copy.nextMatch)}" aria-label="${escapeHtml(copy.nextMatch)}">↓</button>
    </div>
    <span class="spacer"></span>
    <button id="snapAsk" type="button" title="${escapeHtml(copy.captureRegion)}" aria-label="${escapeHtml(copy.captureRegion)}" aria-pressed="false">${escapeHtml(copy.captureRegion)}</button>
    <button id="askCoach" class="primary" type="button">${escapeHtml(copy.askCoach)}</button>
  </div>
  <div class="viewport" id="viewport">
    <div class="status-banner" id="statusBanner" role="status" aria-live="polite">${escapeHtml(copy.loading)}</div>
    <div class="pages-container" id="pagesContainer" hidden></div>
  </div>
  <script type="module" nonce="${nonce}">${buildPdfViewerClientScript(configJson)}</script>
</body>
</html>`;
}
