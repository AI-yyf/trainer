/** Client-side drag-to-crop region and full-page screenshot logic for the VS Code PDF reader. */
export function buildPdfViewerCaptureScript(): string {
  return `
    const snapBtn = $('snapAsk');
    let captureMode = false;
    let dragStart = null;
    let dragBox = null;

    function clearDragBox() {
      if (dragBox) { dragBox.remove(); dragBox = null; }
      dragStart = null;
    }

    function setCaptureMode(enabled) {
      captureMode = Boolean(enabled);
      viewportEl.classList.toggle('is-capturing', captureMode);
      if (snapBtn) snapBtn.setAttribute('aria-pressed', captureMode ? 'true' : 'false');
      if (captureMode) showStatus(config.copy.captureHint, false);
      else { clearDragBox(); if (pdfDoc) hideStatus(); }
    }

    function applyTextHighlights(textLayer) {
      const needle = searchQuery.trim().toLowerCase().replace(/\\s+/g, ' ');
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

    function toViewportContentPoint(event) {
      const vpRect = viewportEl.getBoundingClientRect();
      return {
        x: event.clientX - vpRect.left + viewportEl.scrollLeft,
        y: event.clientY - vpRect.top + viewportEl.scrollTop,
      };
    }

    function exportCroppedCanvas(slot, srcX, srcY, srcW, srcH) {
      const cw = slot.canvas.width;
      const ch = slot.canvas.height;
      if (!cw || !ch || srcW < 8 || srcH < 8) return null;
      const maxEdge = 1400;
      const outScale = Math.min(1, maxEdge / Math.max(srcW, srcH));
      const out = document.createElement('canvas');
      out.width = Math.max(1, Math.round(srcW * outScale));
      out.height = Math.max(1, Math.round(srcH * outScale));
      const ctx = out.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, out.width, out.height);
      ctx.drawImage(slot.canvas, srcX, srcY, srcW, srcH, 0, 0, out.width, out.height);
      return out.toDataURL('image/jpeg', 0.88);
    }

    function exportStitchedCanvases(regions) {
      if (!regions.length) return null;
      if (regions.length === 1) {
        const only = regions[0];
        return exportCroppedCanvas(only.slot, only.srcX, only.srcY, only.srcW, only.srcH);
      }
      const unionLeft = Math.min(...regions.map((r) => r.ix1));
      const unionRight = Math.max(...regions.map((r) => r.ix2));
      const pxPerCss = Math.max(...regions.map((r) => r.srcW / Math.max(1, r.ix2 - r.ix1)));
      const rawW = Math.max(1, Math.round((unionRight - unionLeft) * pxPerCss));
      const laidOut = regions.map((r) => ({
        ...r,
        drawX: Math.round((r.ix1 - unionLeft) * pxPerCss),
        drawW: Math.max(1, Math.round((r.ix2 - r.ix1) * pxPerCss)),
        drawH: Math.max(1, Math.round((r.iy2 - r.iy1) * pxPerCss)),
      }));
      const rawH = laidOut.reduce((sum, r) => sum + r.drawH, 0);
      if (rawW < 8 || rawH < 8) return null;
      const outScale = Math.min(1, 1400 / Math.max(rawW, rawH));
      const out = document.createElement('canvas');
      out.width = Math.max(1, Math.round(rawW * outScale));
      out.height = Math.max(1, Math.round(rawH * outScale));
      const ctx = out.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, out.width, out.height);
      let cursorY = 0;
      for (const item of laidOut) {
        ctx.drawImage(
          item.slot.canvas,
          item.srcX,
          item.srcY,
          item.srcW,
          item.srcH,
          Math.round(item.drawX * outScale),
          Math.round(cursorY * outScale),
          Math.max(1, Math.round(item.drawW * outScale)),
          Math.max(1, Math.round(item.drawH * outScale)),
        );
        cursorY += item.drawH;
      }
      return out.toDataURL('image/jpeg', 0.88);
    }

    function sendCapturedImage(pageNum, dataUrl) {
      if (!dataUrl || !vscode) { showStatus(config.copy.captureFailed, true); return; }
      const baseName = String(config.fileName || 'document.pdf').replace(/\\.pdf$/i, '');
      vscode.postMessage({
        type: 'pdf/askCoach',
        pageNumber: pageNum,
        selectedText: '',
        imageDataUrl: dataUrl,
        imageName: baseName + '-p' + pageNum + '.jpg',
        submit: false,
      });
      setCaptureMode(false);
    }

    async function captureFullCurrentPage() {
      if (!pdfDoc || !pageSlots.length) return;
      const slot = pageSlots[Math.max(0, Math.min(currentPage - 1, pageSlots.length - 1))];
      if (!slot) return;
      await renderSlot(slot);
      if (!slot.canvas.width || !slot.canvas.height) { showStatus(config.copy.captureFailed, false); return; }
      sendCapturedImage(slot.pageNum, exportCroppedCanvas(slot, 0, 0, slot.canvas.width, slot.canvas.height));
    }

    snapBtn?.addEventListener('click', (event) => {
      if (event.shiftKey) { void captureFullCurrentPage(); return; }
      setCaptureMode(!captureMode);
    });

    viewportEl.addEventListener('pointerdown', (event) => {
      if (!captureMode || event.button !== 0) return;
      event.preventDefault();
      clearDragBox();
      const pt = toViewportContentPoint(event);
      dragStart = pt;
      dragBox = document.createElement('div');
      dragBox.className = 'snap-selection';
      dragBox.style.left = pt.x + 'px';
      dragBox.style.top = pt.y + 'px';
      dragBox.style.width = '0px';
      dragBox.style.height = '0px';
      viewportEl.appendChild(dragBox);
      viewportEl.setPointerCapture?.(event.pointerId);
    });

    viewportEl.addEventListener('pointermove', (event) => {
      if (!captureMode || !dragStart || !dragBox) return;
      const pt = toViewportContentPoint(event);
      const left = Math.min(dragStart.x, pt.x);
      const top = Math.min(dragStart.y, pt.y);
      dragBox.style.left = left + 'px';
      dragBox.style.top = top + 'px';
      dragBox.style.width = Math.abs(pt.x - dragStart.x) + 'px';
      dragBox.style.height = Math.abs(pt.y - dragStart.y) + 'px';
    });

    viewportEl.addEventListener('pointercancel', clearDragBox);
    window.addEventListener('blur', clearDragBox);

    viewportEl.addEventListener('pointerup', async (event) => {
      if (!captureMode || !dragStart) return;
      const pt = toViewportContentPoint(event);
      const left = Math.min(dragStart.x, pt.x);
      const top = Math.min(dragStart.y, pt.y);
      const right = Math.max(dragStart.x, pt.x);
      const bottom = Math.max(dragStart.y, pt.y);
      clearDragBox();
      if (right - left < 12 || bottom - top < 12) return;
      const vpRect = viewportEl.getBoundingClientRect();
      const intersected = [];
      for (const slot of pageSlots) {
        const r = slot.shell.getBoundingClientRect();
        const sLeft = r.left - vpRect.left + viewportEl.scrollLeft;
        const sTop = r.top - vpRect.top + viewportEl.scrollTop;
        const ix1 = Math.max(left, sLeft);
        const iy1 = Math.max(top, sTop);
        const ix2 = Math.min(right, sLeft + r.width);
        const iy2 = Math.min(bottom, sTop + r.height);
        if (ix2 > ix1 && iy2 > iy1) intersected.push(slot);
      }
      if (!intersected.length) { showStatus(config.copy.captureFailed, false); return; }
      for (const slot of intersected) pinnedPages.add(slot.pageNum);
      try {
        await Promise.all(intersected.map((slot) => renderSlot(slot)));
        const vpRectAfter = viewportEl.getBoundingClientRect();
        const regions = [];
        for (const slot of intersected) {
          if (!slot.canvas.width || !slot.canvas.height) continue;
          const r = slot.canvas.getBoundingClientRect();
          const cLeft = r.left - vpRectAfter.left + viewportEl.scrollLeft;
          const cTop = r.top - vpRectAfter.top + viewportEl.scrollTop;
          const ix1 = Math.max(left, cLeft);
          const iy1 = Math.max(top, cTop);
          const ix2 = Math.min(right, cLeft + r.width);
          const iy2 = Math.min(bottom, cTop + r.height);
          if (ix2 <= ix1 || iy2 <= iy1) continue;
          const srcX = Math.max(0, Math.floor(((ix1 - cLeft) / Math.max(1, r.width)) * slot.canvas.width));
          const srcY = Math.max(0, Math.floor(((iy1 - cTop) / Math.max(1, r.height)) * slot.canvas.height));
          const srcW = Math.min(slot.canvas.width - srcX, Math.ceil(((ix2 - ix1) / Math.max(1, r.width)) * slot.canvas.width));
          const srcH = Math.min(slot.canvas.height - srcY, Math.ceil(((iy2 - iy1) / Math.max(1, r.height)) * slot.canvas.height));
          if (srcW >= 8 && srcH >= 8) regions.push({ slot, ix1, iy1, ix2, iy2, srcX, srcY, srcW, srcH });
        }
        if (!regions.length) { showStatus(config.copy.captureFailed, false); return; }
        regions.sort((a, b) => a.slot.pageNum - b.slot.pageNum);
        let primary = regions[0];
        let bestArea = 0;
        for (const reg of regions) {
          const area = (reg.ix2 - reg.ix1) * (reg.iy2 - reg.iy1);
          if (area > bestArea) { bestArea = area; primary = reg; }
        }
        sendCapturedImage(primary.slot.pageNum, exportStitchedCanvases(regions));
      } finally {
        for (const slot of intersected) pinnedPages.delete(slot.pageNum);
        evictDistantPages();
      }
    });

    window.addEventListener('keydown', (event) => {
      if (!captureMode) return;
      if (event.key === 'Escape') { event.preventDefault(); setCaptureMode(false); }
      else if (event.key === 'Enter') { event.preventDefault(); void captureFullCurrentPage(); }
    });

    window.addEventListener('message', (event) => {
      if (event?.data?.type === 'pdf/enterCaptureMode') setCaptureMode(true);
    });
  `;
}

const DATA_URL_PDF_SNAP_RE = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/i;
const MAX_PDF_SNAP_BYTES = 4 * 1024 * 1024;

export function parsePdfScreenshotAttachment(
  rawDataUrl: unknown,
  rawName: unknown,
  fallbackName: string,
): { id: string; kind: 'image'; mimeType: string; dataBase64: string; byteSize: number; name: string } | undefined {
  if (typeof rawDataUrl !== 'string') return undefined;
  const match = DATA_URL_PDF_SNAP_RE.exec(rawDataUrl.trim());
  if (!match) return undefined;
  const mimeType = match[1].toLowerCase();
  const dataBase64 = match[2].replace(/\s+/g, '');
  if (!dataBase64) return undefined;
  const byteSize = Buffer.from(dataBase64, 'base64').byteLength;
  if (byteSize <= 0 || byteSize > MAX_PDF_SNAP_BYTES) return undefined;
  const name = typeof rawName === 'string' && rawName.trim() ? rawName.trim().slice(0, 120) : fallbackName;
  return {
    id: `pdf-snap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    kind: 'image',
    mimeType,
    dataBase64,
    byteSize,
    name,
  };
}
