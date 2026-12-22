import { buildPdfViewerCaptureScript } from './pdfjsViewerCaptureScript';

/** Client-side continuous-scroll, lazy-rendered PDF.js script for the VS Code reader webview. */
export function buildPdfViewerClientScript(configJson: string): string {
  return `
    const vscode = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : null;
    const config = ${configJson};
    let pdfjs = null;
    let pdfDoc = null;
    let currentPage = Math.max(1, Number(config.initialPage) || 1);
    let scale = 1.25, fitWidthMode = true, basePageWidth = 612, basePageHeight = 792;
    let pageSlots = [], io = null;
    let searchToken = 0, searchQuery = '', searchHitPages = [], searchHitCursor = -1;
    let pageNotifyTimer = null, wheelZoomTimer = null, scrollSettleTimer = null, layoutVersion = 0;
    const pageTextCache = new Map(), renderTasks = new Map(), renderPromises = new Map(), renderedPages = new Set(), pinnedPages = new Set();

    const $ = (id) => document.getElementById(id);
    const viewportEl = $('viewport'), pagesContainer = $('pagesContainer'), statusBanner = $('statusBanner');
    const prevBtn = $('prev'), nextBtn = $('next'), pageInput = $('pageInput'), pageTotal = $('pageTotal');
    const zoomLabel = $('zoomLabel'), fitWidthBtn = $('fitWidth');
    const searchInput = $('searchInput'), searchCount = $('searchCount'), searchPrevBtn = $('searchPrev'), searchNextBtn = $('searchNext');

    function showStatus(message, isError = false) {
      statusBanner.textContent = message;
      statusBanner.classList.toggle('is-error', isError);
      statusBanner.hidden = false;
      if (isError) pagesContainer.hidden = true;
    }
    function hideStatus() { statusBanner.hidden = true; pagesContainer.hidden = false; }
    function notifyHostPage() {
      if (!pdfDoc || !vscode) return;
      clearTimeout(pageNotifyTimer);
      pageNotifyTimer = setTimeout(() => vscode.postMessage({ type: 'pdf/pageChanged', page: currentPage, totalPages: pdfDoc.numPages }), 150);
    }

    function updateControls() {
      const noHits = searchHitPages.length === 0;
      searchPrevBtn.disabled = noHits;
      searchNextBtn.disabled = noHits;
      zoomLabel.textContent = Math.round(scale * 100) + '%';
      if (fitWidthBtn) fitWidthBtn.setAttribute('aria-pressed', fitWidthMode ? 'true' : 'false');
      if (!pdfDoc) { prevBtn.disabled = true; nextBtn.disabled = true; return; }
      prevBtn.disabled = currentPage <= 1;
      nextBtn.disabled = currentPage >= pdfDoc.numPages;
      pageInput.max = String(pdfDoc.numPages);
      pageTotal.textContent = '/ ' + pdfDoc.numPages;
    }

    function setCurrentPage(num, shouldNotify = true) {
      if (!pdfDoc) return;
      const clamped = Math.max(1, Math.min(Math.floor(Number(num) || 1), pdfDoc.numPages));
      if (clamped !== currentPage) {
        currentPage = clamped;
        pageInput.value = String(currentPage);
        updateControls();
        evictDistantPages();
        if (shouldNotify) notifyHostPage();
      } else {
        pageInput.value = String(currentPage);
      }
    }

    function computeFitWidthScale() {
      const available = Math.max(240, (viewportEl.clientWidth || 720) - 48);
      return Math.max(0.5, Math.min(3.0, available / Math.max(100, basePageWidth)));
    }

    function evictDistantPages(keepPageNum) {
      if (renderedPages.size <= 12) return;
      for (const p of Array.from(renderedPages)) {
        if (renderedPages.size <= 12) break;
        if (p !== keepPageNum && !pinnedPages.has(p) && Math.abs(p - currentPage) > 6 && pageSlots[p - 1]) releaseSlot(pageSlots[p - 1]);
      }
    }

    function releaseSlot(slot) {
      const active = renderTasks.get(slot.pageNum);
      if (active) { renderTasks.delete(slot.pageNum); try { active.cancel(); } catch {} }
      renderPromises.delete(slot.pageNum);
      slot.renderVersion += 1;
      slot.canvas.width = 0;
      slot.canvas.height = 0;
      slot.textLayer.innerHTML = '';
      renderedPages.delete(slot.pageNum);
    }

    function renderSlot(slot) {
      if (!pdfDoc || renderedPages.has(slot.pageNum)) return Promise.resolve();
      const inflight = renderPromises.get(slot.pageNum);
      if (inflight) return inflight;
      const version = ++slot.renderVersion;
      const myLayout = layoutVersion;
      const promise = (async () => {
        try {
          const page = await pdfDoc.getPage(slot.pageNum);
          if (version !== slot.renderVersion || myLayout !== layoutVersion) return;
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          const vp = page.getViewport({ scale });
          slot.shell.style.width = vp.width + 'px';
          slot.shell.style.height = vp.height + 'px';
          slot.canvas.width = Math.floor(vp.width * dpr);
          slot.canvas.height = Math.floor(vp.height * dpr);
          slot.canvas.style.width = vp.width + 'px';
          slot.canvas.style.height = vp.height + 'px';
          const ctx = slot.canvas.getContext('2d');
          const transform = dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined;
          const task = page.render({ canvas: slot.canvas, canvasContext: ctx, viewport: vp, transform });
          renderTasks.set(slot.pageNum, task);
          try {
            await task.promise;
          } catch (err) {
            if (err && err.name === 'RenderingCancelledException') return;
            throw err;
          } finally {
            if (renderTasks.get(slot.pageNum) === task) renderTasks.delete(slot.pageNum);
          }
          if (version !== slot.renderVersion || myLayout !== layoutVersion) return;
          renderedPages.add(slot.pageNum);
          evictDistantPages(slot.pageNum);
          slot.textLayer.innerHTML = '';
          slot.textLayer.style.width = vp.width + 'px';
          slot.textLayer.style.height = vp.height + 'px';
          const content = await page.getTextContent();
          if (version !== slot.renderVersion || myLayout !== layoutVersion) return;
          const util = pdfjs && pdfjs.Util;
          const frag = document.createDocumentFragment();
          for (const item of content.items) {
            if (!item.str) continue;
            const span = document.createElement('span');
            span.textContent = item.str;
            const tx = util && typeof util.transform === 'function'
              ? util.transform(vp.transform, item.transform)
              : [item.transform[0] * scale, item.transform[1] * scale, item.transform[2] * scale, item.transform[3] * scale, item.transform[4] * scale, vp.height - item.transform[5] * scale];
            const fontHeight = Math.hypot(tx[2], tx[3]) || Math.abs(item.transform[3] || 12) * scale;
            const angle = Math.atan2(tx[1], tx[0]);
            span.style.left = tx[4] + 'px';
            span.style.top = (tx[5] - fontHeight) + 'px';
            span.style.fontSize = fontHeight + 'px';
            if (Math.abs(angle) > 0.01) span.style.transform = 'rotate(' + angle + 'rad)';
            frag.appendChild(span);
          }
          slot.textLayer.appendChild(frag);
          applyTextHighlights(slot.textLayer);
        } catch {
          renderedPages.delete(slot.pageNum);
        } finally {
          if (renderPromises.get(slot.pageNum) === promise) renderPromises.delete(slot.pageNum);
        }
      })();
      renderPromises.set(slot.pageNum, promise);
      return promise;
    }

    function cancelAllRenders() {
      for (const task of renderTasks.values()) { try { task.cancel(); } catch {} }
      renderTasks.clear();
      renderPromises.clear();
      renderedPages.clear();
    }

    function rebuildSlots(preservePage = currentPage) {
      if (!pdfDoc) return;
      layoutVersion += 1;
      cancelAllRenders();
      if (io) io.disconnect();
      if (fitWidthMode) scale = computeFitWidthScale();
      pagesContainer.innerHTML = '';
      pageSlots = [];
      const estW = Math.max(120, Math.round(basePageWidth * scale));
      const estH = Math.max(120, Math.round(basePageHeight * scale));
      for (let p = 1; p <= pdfDoc.numPages; p += 1) {
        const shell = document.createElement('div');
        shell.className = 'page-shell';
        shell.dataset.page = String(p);
        shell.style.width = estW + 'px';
        shell.style.height = estH + 'px';
        const canvas = document.createElement('canvas');
        const textLayer = document.createElement('div');
        textLayer.className = 'text-layer';
        shell.appendChild(canvas);
        shell.appendChild(textLayer);
        pagesContainer.appendChild(shell);
        pageSlots.push({ pageNum: p, shell, canvas, textLayer, renderVersion: 0 });
      }
      hideStatus();
      updateControls();
      if (typeof IntersectionObserver === 'function') {
        io = new IntersectionObserver((entries) => {
          for (const entry of entries) {
            const p = Number(entry.target.dataset.page || 0);
            const slot = pageSlots[p - 1];
            if (!slot) continue;
            if (entry.isIntersecting) void renderSlot(slot);
            else if (renderedPages.size > 12 && Math.abs(p - currentPage) > 6) releaseSlot(slot);
          }
        }, { root: viewportEl, rootMargin: '600px 0px' });
        for (const slot of pageSlots) io.observe(slot.shell);
      } else {
        for (const slot of pageSlots.slice(0, 6)) void renderSlot(slot);
      }
      scrollToPage(preservePage, false);
    }

    function scrollToPage(num, smooth = false) {
      if (!pdfDoc || !pageSlots.length) {
        currentPage = Math.max(1, Math.floor(Number(num) || 1));
        pageInput.value = String(currentPage);
        return;
      }
      const clamped = Math.max(1, Math.min(Math.floor(Number(num) || 1), pdfDoc.numPages));
      setCurrentPage(clamped, true);
      const slot = pageSlots[clamped - 1];
      if (!slot) return;
      slot.shell.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
      void renderSlot(slot);
      if (pageSlots[clamped]) void renderSlot(pageSlots[clamped]);
    }

    let scrollTick = false;
    viewportEl.addEventListener('scroll', () => {
      if (scrollTick || !pageSlots.length) return;
      scrollTick = true;
      requestAnimationFrame(() => {
        scrollTick = false;
        const centerY = viewportEl.scrollTop + viewportEl.clientHeight * 0.3;
        let best = currentPage;
        for (const slot of pageSlots) {
          const top = slot.shell.offsetTop;
          const bottom = top + slot.shell.offsetHeight;
          if (bottom >= centerY) { best = slot.pageNum; break; }
          best = slot.pageNum;
        }
        setCurrentPage(best, true);
      });
      clearTimeout(scrollSettleTimer);
      scrollSettleTimer = setTimeout(evictDistantPages, 150);
    }, { passive: true });

    async function runSearch(query) {
      const token = ++searchToken;
      searchQuery = String(query || '').trim();
      searchHitPages = [];
      searchHitCursor = -1;
      for (const slot of pageSlots) applyTextHighlights(slot.textLayer);
      if (!pdfDoc || !searchQuery) { searchCount.textContent = ''; updateControls(); return; }
      try {
        const needle = searchQuery.toLowerCase().replace(/\\s+/g, ' ');
        for (let p = 1; p <= pdfDoc.numPages; p += 1) {
          if (token !== searchToken) return;
          let text = pageTextCache.get(p);
          if (text === undefined) {
            let page = null;
            try {
              page = await pdfDoc.getPage(p);
              if (token !== searchToken) return;
              const content = await page.getTextContent();
              if (token !== searchToken) return;
              text = content.items.map((it) => it.str || '').join(' ').toLowerCase().replace(/\\s+/g, ' ');
              pageTextCache.set(p, text);
            } finally {
              if (page && !renderedPages.has(p) && !renderPromises.has(p)) {
                try { page.cleanup?.(); } catch {}
              }
            }
          }
          if (text.includes(needle)) searchHitPages.push(p);
        }
        if (token !== searchToken) return;
        if (!searchHitPages.length) { searchCount.textContent = config.copy.noMatches; updateControls(); return; }
        searchHitCursor = 0;
        searchCount.textContent = '1 / ' + searchHitPages.length;
        updateControls();
        scrollToPage(searchHitPages[0], true);
        for (const slot of pageSlots) if (renderedPages.has(slot.pageNum)) applyTextHighlights(slot.textLayer);
      } catch {
        if (token === searchToken) { searchCount.textContent = config.copy.noMatches; updateControls(); }
      }
    }

    function stepSearch(delta) {
      if (!searchHitPages.length) return;
      searchHitCursor = (searchHitCursor + delta + searchHitPages.length) % searchHitPages.length;
      searchCount.textContent = (searchHitCursor + 1) + ' / ' + searchHitPages.length;
      scrollToPage(searchHitPages[searchHitCursor], true);
    }

    function setManualZoom(nextScale) {
      fitWidthMode = false;
      scale = Math.max(0.5, Math.min(4.0, Math.round(nextScale * 20) / 20));
      rebuildSlots(currentPage);
    }

    prevBtn.addEventListener('click', () => scrollToPage(currentPage - 1, true));
    nextBtn.addEventListener('click', () => scrollToPage(currentPage + 1, true));
    pageInput.addEventListener('change', () => {
      const target = Number.parseInt(pageInput.value, 10);
      if (Number.isFinite(target)) scrollToPage(target, false);
    });
    $('zoomOut').addEventListener('click', () => setManualZoom(scale - 0.25));
    $('zoomIn').addEventListener('click', () => setManualZoom(scale + 0.25));
    fitWidthBtn?.addEventListener('click', () => { fitWidthMode = true; rebuildSlots(currentPage); });
    viewportEl.addEventListener('wheel', (event) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      fitWidthMode = false;
      scale = Math.max(0.5, Math.min(4.0, scale + (event.deltaY < 0 ? 0.15 : -0.15)));
      zoomLabel.textContent = Math.round(scale * 100) + '%';
      clearTimeout(wheelZoomTimer);
      wheelZoomTimer = setTimeout(() => rebuildSlots(currentPage), 120);
    }, { passive: false });
    searchInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      if (searchInput.value.trim() === searchQuery && searchHitPages.length > 0) stepSearch(event.shiftKey ? -1 : 1);
      else void runSearch(searchInput.value);
    });
    const clearSearchIfEmpty = () => {
      if (!searchInput.value.trim() && (searchQuery || searchHitPages.length || searchCount.textContent)) void runSearch('');
    };
    searchInput.addEventListener('input', clearSearchIfEmpty);
    searchInput.addEventListener('search', clearSearchIfEmpty);
    searchPrevBtn.addEventListener('click', () => stepSearch(-1));
    searchNextBtn.addEventListener('click', () => stepSearch(1));
    $('askCoach').addEventListener('click', () => {
      vscode?.postMessage({ type: 'pdf/askCoach', pageNumber: currentPage, selectedText: String(window.getSelection?.() || '').trim() });
    });
    window.addEventListener('keydown', (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        searchInput.focus();
        searchInput.select();
        return;
      }
      if (document.activeElement === searchInput || document.activeElement === pageInput) return;
      if (event.key === 'PageUp') { event.preventDefault(); scrollToPage(currentPage - 1, true); }
      else if (event.key === 'PageDown') { event.preventDefault(); scrollToPage(currentPage + 1, true); }
      else if (event.key === '+' || event.key === '=') { event.preventDefault(); setManualZoom(scale + 0.25); }
      else if (event.key === '-') { event.preventDefault(); setManualZoom(scale - 0.25); }
    });
    let resizeTimer = null;
    window.addEventListener('resize', () => {
      if (!fitWidthMode || !pdfDoc) return;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => rebuildSlots(currentPage), 180);
    });

    function buildDocSource(uri) {
      return { url: uri, ...(config.cMapUrl ? { cMapUrl: config.cMapUrl, cMapPacked: true } : {}), ...(config.standardFontDataUrl ? { standardFontDataUrl: config.standardFontDataUrl } : {}) };
    }

    async function loadDocument(uri, targetPage) {
      if (!pdfjs || !uri) return;
      try {
        cancelAllRenders();
        pageTextCache.clear();
        const prev = pdfDoc;
        pdfDoc = await pdfjs.getDocument(buildDocSource(uri)).promise;
        try { await prev?.destroy?.(); } catch {}
        const firstPage = await pdfDoc.getPage(1);
        const vp = firstPage.getViewport({ scale: 1 });
        basePageWidth = vp.width || 612;
        basePageHeight = vp.height || 792;
        rebuildSlots(targetPage);
        notifyHostPage();
      } catch {
        showStatus(config.copy.loadFailed, true);
      }
    }

    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (msg && msg.type === 'pdf/gotoPage' && Number.isFinite(msg.page)) scrollToPage(Number(msg.page), true);
      else if (msg && msg.type === 'pdf/reload' && typeof msg.pdfUri === 'string') void loadDocument(msg.pdfUri, currentPage);
    });

    updateControls();
    if (config.pdfjsModuleUri) {
      import(config.pdfjsModuleUri).then(async (pdfjsLib) => {
        pdfjs = pdfjsLib;
        if (config.pdfjsWorkerUri && pdfjsLib.GlobalWorkerOptions) {
          pdfjsLib.GlobalWorkerOptions.workerSrc = config.pdfjsWorkerUri;
        }
        await loadDocument(config.pdfUri, currentPage);
      }).catch(() => showStatus(config.copy.loadFailed, true));
    } else {
      showStatus(config.copy.assetsUnavailable, true);
    }
    ${buildPdfViewerCaptureScript()}
  `;
}
