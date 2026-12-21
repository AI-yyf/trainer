import * as crypto from 'node:crypto';
import type { ComposerLanguage } from '../../../../shared/src/types';
import { resolvePdfViewerCopy, type PdfViewerCopy } from './pdfjsViewerCopy';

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
  initialPage: number;
  language?: ComposerLanguage;
}): string {
  const nonce = crypto.randomBytes(16).toString('hex');
  const copy = resolvePdfViewerCopy(options.language ?? 'en-US');
  const configJson = JSON.stringify({
    pdfUri: options.pdfUri,
    pdfjsModuleUri: options.pdfjsModuleUri,
    pdfjsWorkerUri: options.pdfjsWorkerUri,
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
  <style>
    :root {
      color-scheme: light dark;
      --pdf-chrome-bg: color-mix(in srgb, var(--vscode-editorWidget-background, #1a1c21) 88%, var(--vscode-editor-background, #141518));
      --pdf-stage-bg: color-mix(in srgb, var(--vscode-sideBar-background, #141518) 58%, var(--vscode-editor-background, #141518));
      --pdf-group-bg: color-mix(in srgb, var(--vscode-input-background, #22252c) 76%, transparent);
      --pdf-hover: var(--vscode-list-hoverBackground, rgba(255, 255, 255, 0.08));
      --pdf-line: var(--vscode-panel-border, rgba(255, 255, 255, 0.12));
      --pdf-line-hair: color-mix(in srgb, var(--pdf-line) 54%, transparent);
      --pdf-fg: var(--vscode-editor-foreground, #eceef2);
      --pdf-muted: var(--vscode-descriptionForeground, #8b909c);
      --pdf-focus: var(--vscode-focusBorder, #6e9eff);
      --pdf-shadow: 0 10px 28px rgba(0, 0, 0, 0.34), 0 1px 4px rgba(0, 0, 0, 0.18);
      --pdf-page-ring: rgba(255, 255, 255, 0.08);
      --pdf-hit: rgba(245, 194, 66, 0.90);
    }
    body.vscode-light, body.vscode-high-contrast-light {
      --pdf-chrome-bg: color-mix(in srgb, var(--vscode-editorWidget-background, #f5f6f8) 92%, var(--vscode-editor-background, #fcfcfd));
      --pdf-stage-bg: color-mix(in srgb, var(--vscode-sideBar-background, #ebedf1) 64%, var(--vscode-editor-background, #fcfcfd));
      --pdf-group-bg: color-mix(in srgb, var(--vscode-editor-background, #fcfcfd) 86%, var(--vscode-sideBar-background, #f5f6f8));
      --pdf-hover: var(--vscode-list-hoverBackground, rgba(15, 23, 42, 0.06));
      --pdf-line: var(--vscode-panel-border, rgba(15, 23, 42, 0.12));
      --pdf-muted: var(--vscode-descriptionForeground, #636977);
      --pdf-focus: var(--vscode-focusBorder, #2e59c7);
      --pdf-shadow: 0 8px 24px rgba(15, 23, 42, 0.10), 0 1px 3px rgba(15, 23, 42, 0.06);
      --pdf-page-ring: rgba(15, 23, 42, 0.10);
    }
    body.vscode-high-contrast, body.vscode-high-contrast-light { --pdf-line-hair: var(--vscode-contrastBorder, var(--pdf-line)); --pdf-shadow: none; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", system-ui, sans-serif); background: var(--pdf-stage-bg); color: var(--pdf-fg); display: flex; flex-direction: column; height: 100vh; overflow: hidden; -webkit-font-smoothing: antialiased; }
    .toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-height: 42px; padding: 6px 12px; border-bottom: 1px solid var(--pdf-line-hair); background: var(--pdf-chrome-bg); backdrop-filter: blur(10px); flex-shrink: 0; font-size: 12px; }
    .toolbar-group { display: inline-flex; align-items: center; gap: 2px; padding: 2px; border: 1px solid var(--pdf-line-hair); border-radius: 8px; background: var(--pdf-group-bg); }
    .toolbar-group.search-group { padding-inline-start: 6px; }
    .toolbar-group.search-group:focus-within { border-color: color-mix(in srgb, var(--pdf-focus) 64%, var(--pdf-line)); }
    .toolbar button { display: inline-flex; align-items: center; justify-content: center; min-width: 28px; min-height: 28px; border: 1px solid transparent; background: transparent; color: var(--pdf-fg); border-radius: 6px; padding: 0 7px; cursor: pointer; font: inherit; font-size: 12px; transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease; }
    .toolbar button:hover:not(:disabled) { background: var(--pdf-hover); }
    .toolbar button:focus-visible, .toolbar input:focus-visible { outline: 1.5px solid var(--pdf-focus); outline-offset: 1px; }
    .toolbar button:disabled { opacity: 0.38; cursor: default; }
    .toolbar button.primary { min-height: 28px; padding: 0 12px; border-radius: 9999px; background: var(--vscode-button-background, #2e59c7); color: var(--vscode-button-foreground, #ffffff); border-color: var(--vscode-button-border, transparent); font-weight: 500; }
    .toolbar button.primary:hover:not(:disabled) { background: var(--vscode-button-hoverBackground, color-mix(in srgb, var(--vscode-button-background, #2e59c7) 88%, #ffffff)); }
    .toolbar input { background: transparent; color: var(--vscode-input-foreground, var(--pdf-fg)); border: 1px solid transparent; border-radius: 6px; padding: 3px 6px; min-height: 26px; font: inherit; font-size: 12px; }
    .toolbar input.page-input { width: 46px; text-align: center; font-variant-numeric: tabular-nums; appearance: textfield; }
    .toolbar input.page-input::-webkit-inner-spin-button, .toolbar input.page-input::-webkit-outer-spin-button { -webkit-appearance: none; margin: 0; }
    .toolbar input.search-input { width: 156px; }
    .toolbar .page-total, .toolbar .zoom-label, .toolbar .search-count { color: var(--pdf-muted); font-variant-numeric: tabular-nums; user-select: none; }
    .toolbar .page-total { padding-inline: 2px 6px; }
    .toolbar .zoom-label { min-width: 44px; text-align: center; color: var(--pdf-fg); font-weight: 500; }
    .toolbar .search-count { min-width: 40px; padding-inline: 4px; text-align: center; font-size: 11px; }
    .toolbar .spacer { flex: 1; min-width: 8px; }
    .viewport { flex: 1; overflow: auto; display: flex; flex-direction: column; align-items: center; padding: 24px 20px; gap: 18px; }
    .status-banner { max-width: 480px; width: 100%; padding: 12px 16px; border-radius: 11px; border: 1px solid var(--pdf-line-hair); background: var(--pdf-chrome-bg); color: var(--pdf-muted); font-size: 13px; line-height: 1.5; text-align: center; }
    .status-banner[hidden] { display: none; }
    .status-banner.is-error { border-color: var(--vscode-inputValidation-errorBorder, var(--pdf-line)); color: var(--vscode-errorForeground, var(--pdf-fg)); background: color-mix(in srgb, var(--vscode-errorForeground, #ec6562) 8%, var(--pdf-chrome-bg)); }
    .page-shell { position: relative; border-radius: 4px; border: 1px solid var(--pdf-page-ring); box-shadow: var(--pdf-shadow); background: #fff; overflow: hidden; }
    .page-shell[hidden] { display: none; }
    canvas { display: block; }
    .text-layer { position: absolute; inset: 0; overflow: hidden; opacity: 0.28; line-height: 1; user-select: text; }
    .text-layer span { color: transparent; position: absolute; white-space: pre; cursor: text; transform-origin: 0% 0%; }
    .text-layer span.search-hit { background: var(--pdf-hit); border-radius: 2px; }
    @media (prefers-reduced-motion: reduce) { .toolbar button { transition: none; } }
    @media (forced-colors: active) { .toolbar-group, .page-shell, .status-banner { border-color: CanvasText; box-shadow: none; } .toolbar button:focus-visible, .toolbar input:focus-visible { outline: 2px solid CanvasText; } }
  </style>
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
      <span id="zoomLabel" class="zoom-label">125%</span>
      <button id="zoomIn" type="button" title="${escapeHtml(copy.zoomIn)}" aria-label="${escapeHtml(copy.zoomIn)}">+</button>
    </div>
    <div class="toolbar-group search-group">
      <input id="searchInput" class="search-input" type="search" placeholder="${escapeHtml(copy.searchPlaceholder)}" aria-label="${escapeHtml(copy.searchPlaceholder)}" />
      <span id="searchCount" class="search-count" aria-live="polite"></span>
      <button id="searchPrev" type="button" title="${escapeHtml(copy.prevMatch)}" aria-label="${escapeHtml(copy.prevMatch)}">↑</button>
      <button id="searchNext" type="button" title="${escapeHtml(copy.nextMatch)}" aria-label="${escapeHtml(copy.nextMatch)}">↓</button>
    </div>
    <span class="spacer"></span>
    <button id="askCoach" class="primary" type="button">${escapeHtml(copy.askCoach)}</button>
  </div>
  <div class="viewport" id="viewport">
    <div class="status-banner" id="statusBanner" role="status" aria-live="polite">${escapeHtml(copy.loading)}</div>
    <div class="page-shell" id="pageShell" hidden>
      <canvas id="pdfCanvas"></canvas>
      <div class="text-layer" id="textLayer"></div>
    </div>
  </div>
  <script type="module" nonce="${nonce}">
    const vscode = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : null;
    const config = ${configJson};
    let pdfjs = null;
    let pdfDoc = null;
    let currentPage = Math.max(1, Number(config.initialPage) || 1);
    let scale = 1.25;
    let activeRenderTask = null;
    let renderToken = 0;
    let searchToken = 0;
    let searchQuery = '';
    let searchHitPages = [];
    let searchHitCursor = -1;
    const pageTextCache = new Map();

    const canvas = document.getElementById('pdfCanvas');
    const textLayer = document.getElementById('textLayer');
    const pageShell = document.getElementById('pageShell');
    const statusBanner = document.getElementById('statusBanner');
    const prevBtn = document.getElementById('prev');
    const nextBtn = document.getElementById('next');
    const pageInput = document.getElementById('pageInput');
    const pageTotal = document.getElementById('pageTotal');
    const zoomLabel = document.getElementById('zoomLabel');
    const searchInput = document.getElementById('searchInput');
    const searchCount = document.getElementById('searchCount');

    function showStatus(message, isError = false) {
      statusBanner.textContent = message;
      statusBanner.classList.toggle('is-error', isError);
      statusBanner.hidden = false;
      if (isError) pageShell.hidden = true;
    }

    function hideStatus() {
      statusBanner.hidden = true;
      pageShell.hidden = false;
    }

    function updateNavButtons() {
      if (!pdfDoc) {
        prevBtn.disabled = true;
        nextBtn.disabled = true;
        return;
      }
      prevBtn.disabled = currentPage <= 1;
      nextBtn.disabled = currentPage >= pdfDoc.numPages;
    }

    function applyTextLayerHighlights() {
      const needle = searchQuery.trim().toLowerCase().replace(/\s+/g, ' ');
      const spans = Array.from(textLayer.querySelectorAll('span'));
      for (const span of spans) span.classList.remove('search-hit');
      if (!needle || !spans.length) return;
      const ranges = [];
      let combined = '';
      for (const span of spans) {
        const piece = (span.textContent || '').toLowerCase();
        if (combined && piece) combined += ' ';
        ranges.push({ span, start: combined.length, end: (combined += piece).length });
      }
      for (let cursor = 0; cursor <= combined.length - needle.length; ) {
        const hitStart = combined.indexOf(needle, cursor);
        if (hitStart < 0) break;
        const hitEnd = hitStart + needle.length;
        for (const item of ranges) if (item.end > hitStart && item.start < hitEnd) item.span.classList.add('search-hit');
        cursor = hitStart + Math.max(1, needle.length);
      }
    }

    async function cancelActiveRender() {
      const previous = activeRenderTask;
      if (!previous) return;
      activeRenderTask = null;
      try { previous.cancel(); } catch {}
      try { await previous.promise; } catch {}
    }

    async function renderPage(num) {
      if (!pdfDoc) {
        currentPage = Math.max(1, Math.floor(Number(num) || 1));
        pageInput.value = String(currentPage);
        return;
      }
      const token = ++renderToken;
      await cancelActiveRender();
      if (token !== renderToken) return;

      currentPage = Math.max(1, Math.min(Math.floor(Number(num) || 1), pdfDoc.numPages));
      pageInput.value = String(currentPage);
      pageInput.max = String(pdfDoc.numPages);
      pageTotal.textContent = '/ ' + pdfDoc.numPages;
      zoomLabel.textContent = Math.round(scale * 100) + '%';
      updateNavButtons();

      try {
        const page = await pdfDoc.getPage(currentPage);
        if (token !== renderToken) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = page.getViewport({ scale });
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = viewport.width + 'px';
        canvas.style.height = viewport.height + 'px';
        const ctx = canvas.getContext('2d');
        const transform = dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined;
        // pdfjs-dist v6 resets canvas transforms in beginDrawing(); pass DPR via params.transform.
        const task = page.render({ canvas, canvasContext: ctx, viewport, transform });
        activeRenderTask = task;
        try {
          await task.promise;
        } catch (err) {
          if (err && err.name === 'RenderingCancelledException') return;
          throw err;
        } finally {
          if (activeRenderTask === task) activeRenderTask = null;
        }
        if (token !== renderToken) return;
        hideStatus();

        textLayer.innerHTML = '';
        textLayer.style.width = viewport.width + 'px';
        textLayer.style.height = viewport.height + 'px';
        const content = await page.getTextContent();
        if (token !== renderToken) return;
        const util = pdfjs && pdfjs.Util;
        for (const item of content.items) {
          if (!item.str) continue;
          const span = document.createElement('span');
          span.textContent = item.str;
          const tx = util && typeof util.transform === 'function'
            ? util.transform(viewport.transform, item.transform)
            : [item.transform[0] * scale, item.transform[1] * scale, item.transform[2] * scale, item.transform[3] * scale, item.transform[4] * scale, viewport.height - item.transform[5] * scale];
          const fontHeight = Math.hypot(tx[2], tx[3]) || Math.abs(item.transform[3] || 12) * scale;
          const angle = Math.atan2(tx[1], tx[0]);
          span.style.left = tx[4] + 'px';
          span.style.top = (tx[5] - fontHeight) + 'px';
          span.style.fontSize = fontHeight + 'px';
          if (Math.abs(angle) > 0.01) {
            span.style.transform = 'rotate(' + angle + 'rad)';
          }
          textLayer.appendChild(span);
        }
        applyTextLayerHighlights();
      } catch (err) {
        if (token !== renderToken) return;
        showStatus(config.copy.loadFailed, true);
      }
    }

    async function runSearch(query) {
      const token = ++searchToken;
      searchQuery = String(query || '').trim();
      searchHitPages = [];
      searchHitCursor = -1;
      if (!pdfDoc || !searchQuery) {
        searchCount.textContent = '';
        applyTextLayerHighlights();
        return;
      }
      try {
        const needle = searchQuery.toLowerCase().replace(/\s+/g, ' ');
        for (let p = 1; p <= pdfDoc.numPages; p += 1) {
          if (token !== searchToken) return;
          let text = pageTextCache.get(p);
          if (text === undefined) {
            const page = await pdfDoc.getPage(p);
            if (token !== searchToken) return;
            const content = await page.getTextContent();
            if (token !== searchToken) return;
            text = content.items.map((it) => it.str || '').join(' ').toLowerCase().replace(/\s+/g, ' ');
            pageTextCache.set(p, text);
          }
          if (text.includes(needle)) searchHitPages.push(p);
        }
        if (token !== searchToken) return;
        if (!searchHitPages.length) { searchCount.textContent = config.copy.noMatches; applyTextLayerHighlights(); return; }
        searchHitCursor = 0;
        searchCount.textContent = '1 / ' + searchHitPages.length;
        await renderPage(searchHitPages[0]);
      } catch (_err) {
        if (token === searchToken) { searchCount.textContent = config.copy.noMatches; applyTextLayerHighlights(); }
      }
    }

    async function stepSearch(delta) {
      if (searchHitPages.length === 0) return;
      searchHitCursor = (searchHitCursor + delta + searchHitPages.length) % searchHitPages.length;
      searchCount.textContent = (searchHitCursor + 1) + ' / ' + searchHitPages.length;
      await renderPage(searchHitPages[searchHitCursor]);
    }

    prevBtn.addEventListener('click', () => { void renderPage(currentPage - 1); });
    nextBtn.addEventListener('click', () => { void renderPage(currentPage + 1); });
    pageInput.addEventListener('change', () => {
      const target = Number.parseInt(pageInput.value, 10);
      if (Number.isFinite(target)) void renderPage(target);
    });
    document.getElementById('zoomOut').addEventListener('click', () => { scale = Math.max(0.5, scale - 0.25); void renderPage(currentPage); });
    document.getElementById('zoomIn').addEventListener('click', () => { scale = Math.min(4.0, scale + 0.25); void renderPage(currentPage); });
    searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        if (searchInput.value.trim() === searchQuery && searchHitPages.length > 0) {
          void stepSearch(event.shiftKey ? -1 : 1);
        } else {
          void runSearch(searchInput.value);
        }
      }
    });
    const clearSearchIfEmpty = () => {
      if (!searchInput.value.trim() && (searchQuery || searchHitPages.length > 0 || searchCount.textContent)) {
        void runSearch('');
      }
    };
    searchInput.addEventListener('input', clearSearchIfEmpty);
    searchInput.addEventListener('search', clearSearchIfEmpty);
    document.getElementById('searchPrev').addEventListener('click', () => { void stepSearch(-1); });
    document.getElementById('searchNext').addEventListener('click', () => { void stepSearch(1); });
    document.getElementById('askCoach').addEventListener('click', () => {
      const selectedText = String(window.getSelection?.() || '').trim();
      vscode?.postMessage({ type: 'pdf/askCoach', pageNumber: currentPage, selectedText });
    });
    window.addEventListener('keydown', (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        searchInput.focus();
        searchInput.select();
        return;
      }
      if (document.activeElement === searchInput || document.activeElement === pageInput) return;
      if (event.key === 'ArrowLeft' || event.key === 'PageUp') { event.preventDefault(); void renderPage(currentPage - 1); }
      else if (event.key === 'ArrowRight' || event.key === 'PageDown') { event.preventDefault(); void renderPage(currentPage + 1); }
      else if (event.key === '+' || event.key === '=') { event.preventDefault(); scale = Math.min(4.0, scale + 0.25); void renderPage(currentPage); }
      else if (event.key === '-') { event.preventDefault(); scale = Math.max(0.5, scale - 0.25); void renderPage(currentPage); }
    });
    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (msg && msg.type === 'pdf/gotoPage' && Number.isFinite(msg.page)) {
        void renderPage(Number(msg.page));
      }
    });

    updateNavButtons();
    if (config.pdfjsModuleUri) {
      import(config.pdfjsModuleUri).then(async (pdfjsLib) => {
        pdfjs = pdfjsLib;
        if (config.pdfjsWorkerUri && pdfjsLib.GlobalWorkerOptions) {
          pdfjsLib.GlobalWorkerOptions.workerSrc = config.pdfjsWorkerUri;
        }
        pdfDoc = await pdfjsLib.getDocument(config.pdfUri).promise;
        await renderPage(currentPage);
      }).catch(() => {
        showStatus(config.copy.loadFailed, true);
      });
    } else {
      showStatus(config.copy.assetsUnavailable, true);
    }
  </script>
</body>
</html>`;
}
