import * as crypto from 'node:crypto';
import type { ComposerLanguage } from '../../../../shared/src/types';

export interface PdfViewerCopy {
  askCoach: string;
  searchPlaceholder: string;
  prevPage: string;
  nextPage: string;
  zoomOut: string;
  zoomIn: string;
  prevMatch: string;
  nextMatch: string;
  noMatches: string;
  assetsUnavailable: string;
}

const PDF_VIEWER_COPY: Record<ComposerLanguage, PdfViewerCopy> = {
  'zh-CN': {
    askCoach: '问教练',
    searchPlaceholder: '搜索 PDF 正文…',
    prevPage: '上一页',
    nextPage: '下一页',
    zoomOut: '缩小',
    zoomIn: '放大',
    prevMatch: '上一处匹配',
    nextMatch: '下一处匹配',
    noMatches: '无匹配',
    assetsUnavailable: 'PDF 渲染资源不可用，请重新安装或构建 Trainer。',
  },
  'en-US': {
    askCoach: 'Ask Coach',
    searchPlaceholder: 'Search PDF text…',
    prevPage: 'Previous page',
    nextPage: 'Next page',
    zoomOut: 'Zoom out',
    zoomIn: 'Zoom in',
    prevMatch: 'Previous match',
    nextMatch: 'Next match',
    noMatches: 'No matches',
    assetsUnavailable: 'PDF viewer assets unavailable. Please reinstall or rebuild Trainer.',
  },
  'es-ES': {
    askCoach: 'Preguntar al tutor',
    searchPlaceholder: 'Buscar texto en el PDF…',
    prevPage: 'Página anterior',
    nextPage: 'Página siguiente',
    zoomOut: 'Alejar',
    zoomIn: 'Acercar',
    prevMatch: 'Coincidencia anterior',
    nextMatch: 'Siguiente coincidencia',
    noMatches: 'Sin resultados',
    assetsUnavailable: 'Los recursos del visor PDF no están disponibles. Reinstala o recompila Trainer.',
  },
  'fr-FR': {
    askCoach: 'Demander au coach',
    searchPlaceholder: 'Rechercher dans le PDF…',
    prevPage: 'Page précédente',
    nextPage: 'Page suivante',
    zoomOut: 'Zoom arrière',
    zoomIn: 'Zoom avant',
    prevMatch: 'Résultat précédent',
    nextMatch: 'Résultat suivant',
    noMatches: 'Aucun résultat',
    assetsUnavailable: 'Les ressources du lecteur PDF sont indisponibles. Réinstallez ou reconstruisez Trainer.',
  },
  'de-DE': {
    askCoach: 'Coach fragen',
    searchPlaceholder: 'Im PDF suchen…',
    prevPage: 'Vorherige Seite',
    nextPage: 'Nächste Seite',
    zoomOut: 'Verkleinern',
    zoomIn: 'Vergrößern',
    prevMatch: 'Vorheriger Treffer',
    nextMatch: 'Nächster Treffer',
    noMatches: 'Keine Treffer',
    assetsUnavailable: 'PDF-Viewer-Dateien fehlen. Bitte Trainer neu installieren oder bauen.',
  },
  'ja-JP': {
    askCoach: 'コーチに質問',
    searchPlaceholder: 'PDF内を検索…',
    prevPage: '前のページ',
    nextPage: '次のページ',
    zoomOut: '縮小',
    zoomIn: '拡大',
    prevMatch: '前の一致',
    nextMatch: '次の一致',
    noMatches: '一致なし',
    assetsUnavailable: 'PDF ビューアーのアセットが見つかりません。Trainer を再インストールしてください。',
  },
  'ko-KR': {
    askCoach: '코치에게 질문',
    searchPlaceholder: 'PDF 텍스트 검색…',
    prevPage: '이전 페이지',
    nextPage: '다음 페이지',
    zoomOut: '축소',
    zoomIn: '확대',
    prevMatch: '이전 결과',
    nextMatch: '다음 결과',
    noMatches: '결과 없음',
    assetsUnavailable: 'PDF 뷰어 리소스를 찾을 수 없습니다. Trainer를 다시 설치하거나 빌드하세요.',
  },
  'pt-BR': {
    askCoach: 'Perguntar ao coach',
    searchPlaceholder: 'Buscar texto no PDF…',
    prevPage: 'Página anterior',
    nextPage: 'Próxima página',
    zoomOut: 'Diminuir zoom',
    zoomIn: 'Aumentar zoom',
    prevMatch: 'Resultado anterior',
    nextMatch: 'Próximo resultado',
    noMatches: 'Sem resultados',
    assetsUnavailable: 'Recursos do visualizador PDF indisponíveis. Reinstale ou recompile o Trainer.',
  },
};

export function resolvePdfViewerCopy(language: ComposerLanguage): PdfViewerCopy {
  return PDF_VIEWER_COPY[language] ?? PDF_VIEWER_COPY['en-US'];
}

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
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${options.cspSource} data: blob:; script-src 'nonce-${nonce}' ${options.cspSource}; style-src 'unsafe-inline' ${options.cspSource}; connect-src ${options.cspSource} blob: data:; worker-src ${options.cspSource} blob:;" />
  <title>${escapeHtml(options.fileName)}</title>
  <style>
    :root { color-scheme: light dark; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: var(--vscode-font-family, sans-serif); background: var(--vscode-editor-background); color: var(--vscode-editor-foreground); display: flex; flex-direction: column; height: 100vh; overflow: hidden; }
    .toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 6px 12px; border-bottom: 1px solid var(--vscode-panel-border); background: var(--vscode-editorWidget-background); flex-shrink: 0; font-size: 12px; }
    .toolbar button { border: 1px solid var(--vscode-button-border, transparent); background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border-radius: 4px; padding: 3px 8px; cursor: pointer; font-size: 12px; }
    .toolbar button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
    .toolbar input { background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, var(--vscode-panel-border)); border-radius: 4px; padding: 3px 6px; font-size: 12px; }
    .toolbar input.page-input { width: 52px; text-align: center; }
    .toolbar input.search-input { width: 150px; }
    .toolbar .search-count { opacity: 0.78; min-width: 44px; text-align: center; }
    .toolbar .spacer { flex: 1; }
    .viewport { flex: 1; overflow: auto; display: flex; flex-direction: column; align-items: center; padding: 16px; gap: 16px; }
    .page-shell { position: relative; box-shadow: 0 2px 12px rgba(0,0,0,0.22); background: #fff; }
    canvas { display: block; }
    .text-layer { position: absolute; inset: 0; overflow: hidden; opacity: 0.25; line-height: 1; user-select: text; }
    .text-layer span { color: transparent; position: absolute; white-space: pre; cursor: text; transform-origin: 0% 0%; }
    .text-layer span.search-hit { background: rgba(255, 213, 0, 0.75); border-radius: 2px; }
  </style>
</head>
<body>
  <div class="toolbar">
    <button id="prev" type="button" title="${escapeHtml(copy.prevPage)}">◀</button>
    <input id="pageInput" class="page-input" type="number" min="1" value="${Math.max(1, Math.floor(options.initialPage || 1))}" aria-label="${escapeHtml(copy.prevPage)}" />
    <span id="pageTotal">/ 1</span>
    <button id="next" type="button" title="${escapeHtml(copy.nextPage)}">▶</button>
    <button id="zoomOut" type="button" title="${escapeHtml(copy.zoomOut)}">−</button>
    <span id="zoomLabel">125%</span>
    <button id="zoomIn" type="button" title="${escapeHtml(copy.zoomIn)}">+</button>
    <input id="searchInput" class="search-input" type="search" placeholder="${escapeHtml(copy.searchPlaceholder)}" />
    <button id="searchPrev" type="button" title="${escapeHtml(copy.prevMatch)}">↑</button>
    <button id="searchNext" type="button" title="${escapeHtml(copy.nextMatch)}">↓</button>
    <span id="searchCount" class="search-count"></span>
    <span class="spacer"></span>
    <button id="askCoach" class="primary" type="button">${escapeHtml(copy.askCoach)}</button>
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
    let pdfjs = null;
    let pdfDoc = null;
    let currentPage = Math.max(1, Number(config.initialPage) || 1);
    let scale = 1.25;
    let activeRenderTask = null;
    let renderToken = 0;
    let searchQuery = '';
    let searchHitPages = [];
    let searchHitCursor = -1;
    const pageTextCache = new Map();

    const canvas = document.getElementById('pdfCanvas');
    const textLayer = document.getElementById('textLayer');
    const pageInput = document.getElementById('pageInput');
    const pageTotal = document.getElementById('pageTotal');
    const zoomLabel = document.getElementById('zoomLabel');
    const searchInput = document.getElementById('searchInput');
    const searchCount = document.getElementById('searchCount');

    function applyTextLayerHighlights() {
      const needle = searchQuery.trim().toLowerCase();
      for (const span of textLayer.querySelectorAll('span')) {
        const hit = Boolean(needle && (span.textContent || '').toLowerCase().includes(needle));
        span.classList.toggle('search-hit', hit);
      }
    }

    async function renderPage(num) {
      if (!pdfDoc) return;
      const token = ++renderToken;
      if (activeRenderTask) {
        try { activeRenderTask.cancel(); } catch {}
        activeRenderTask = null;
      }
      currentPage = Math.max(1, Math.min(num, pdfDoc.numPages));
      pageInput.value = String(currentPage);
      pageInput.max = String(pdfDoc.numPages);
      pageTotal.textContent = '/ ' + pdfDoc.numPages;
      zoomLabel.textContent = Math.round(scale * 100) + '%';

      const page = await pdfDoc.getPage(currentPage);
      if (token !== renderToken) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const viewport = page.getViewport({ scale });
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = viewport.width + 'px';
      canvas.style.height = viewport.height + 'px';
      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const task = page.render({ canvasContext: ctx, viewport });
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
    }

    async function runSearch(query) {
      searchQuery = String(query || '').trim();
      searchHitPages = [];
      searchHitCursor = -1;
      if (!pdfDoc || !searchQuery) {
        searchCount.textContent = '';
        applyTextLayerHighlights();
        return;
      }
      const needle = searchQuery.toLowerCase();
      for (let p = 1; p <= pdfDoc.numPages; p += 1) {
        let text = pageTextCache.get(p);
        if (text === undefined) {
          const page = await pdfDoc.getPage(p);
          const content = await page.getTextContent();
          text = content.items.map((it) => it.str || '').join(' ').toLowerCase();
          pageTextCache.set(p, text);
        }
        if (text.includes(needle)) searchHitPages.push(p);
      }
      if (searchHitPages.length === 0) {
        searchCount.textContent = config.copy.noMatches;
        applyTextLayerHighlights();
        return;
      }
      searchHitCursor = 0;
      searchCount.textContent = '1 / ' + searchHitPages.length;
      await renderPage(searchHitPages[0]);
    }

    async function stepSearch(delta) {
      if (searchHitPages.length === 0) return;
      searchHitCursor = (searchHitCursor + delta + searchHitPages.length) % searchHitPages.length;
      searchCount.textContent = (searchHitCursor + 1) + ' / ' + searchHitPages.length;
      await renderPage(searchHitPages[searchHitCursor]);
    }

    document.getElementById('prev').addEventListener('click', () => renderPage(currentPage - 1));
    document.getElementById('next').addEventListener('click', () => renderPage(currentPage + 1));
    pageInput.addEventListener('change', () => {
      const target = Number.parseInt(pageInput.value, 10);
      if (Number.isFinite(target)) renderPage(target);
    });
    document.getElementById('zoomOut').addEventListener('click', () => { scale = Math.max(0.5, scale - 0.25); renderPage(currentPage); });
    document.getElementById('zoomIn').addEventListener('click', () => { scale = Math.min(4.0, scale + 0.25); renderPage(currentPage); });
    searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        if (searchInput.value.trim() === searchQuery && searchHitPages.length > 0) {
          stepSearch(event.shiftKey ? -1 : 1);
        } else {
          runSearch(searchInput.value);
        }
      }
    });
    document.getElementById('searchPrev').addEventListener('click', () => stepSearch(-1));
    document.getElementById('searchNext').addEventListener('click', () => stepSearch(1));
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
      if (event.key === 'ArrowLeft' || event.key === 'PageUp') { event.preventDefault(); renderPage(currentPage - 1); }
      else if (event.key === 'ArrowRight' || event.key === 'PageDown') { event.preventDefault(); renderPage(currentPage + 1); }
      else if (event.key === '+' || event.key === '=') { event.preventDefault(); scale = Math.min(4.0, scale + 0.25); renderPage(currentPage); }
      else if (event.key === '-') { event.preventDefault(); scale = Math.max(0.5, scale - 0.25); renderPage(currentPage); }
    });
    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (msg && msg.type === 'pdf/gotoPage' && Number.isFinite(msg.page)) {
        renderPage(Number(msg.page));
      }
    });

    if (config.pdfjsModuleUri) {
      import(config.pdfjsModuleUri).then(async (pdfjsLib) => {
        pdfjs = pdfjsLib;
        if (config.pdfjsWorkerUri && pdfjsLib.GlobalWorkerOptions) {
          pdfjsLib.GlobalWorkerOptions.workerSrc = config.pdfjsWorkerUri;
        }
        pdfDoc = await pdfjsLib.getDocument(config.pdfUri).promise;
        await renderPage(currentPage);
      }).catch((err) => {
        pageTotal.textContent = String(err?.message || err);
      });
    } else {
      pageTotal.textContent = config.copy.assetsUnavailable;
    }
  </script>
</body>
</html>`;
}
