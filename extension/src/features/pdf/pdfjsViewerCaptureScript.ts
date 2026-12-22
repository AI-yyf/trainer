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
      dragStart = { x: event.clientX, y: event.clientY };
      dragBox = document.createElement('div');
      dragBox.className = 'snap-selection';
      dragBox.style.left = event.clientX + 'px';
      dragBox.style.top = event.clientY + 'px';
      dragBox.style.width = '0px';
      dragBox.style.height = '0px';
      document.body.appendChild(dragBox);
      viewportEl.setPointerCapture?.(event.pointerId);
    });

    viewportEl.addEventListener('pointermove', (event) => {
      if (!captureMode || !dragStart || !dragBox) return;
      const left = Math.min(dragStart.x, event.clientX);
      const top = Math.min(dragStart.y, event.clientY);
      dragBox.style.left = left + 'px';
      dragBox.style.top = top + 'px';
      dragBox.style.width = Math.abs(event.clientX - dragStart.x) + 'px';
      dragBox.style.height = Math.abs(event.clientY - dragStart.y) + 'px';
    });

    viewportEl.addEventListener('pointerup', (event) => {
      if (!captureMode || !dragStart) return;
      const left = Math.min(dragStart.x, event.clientX);
      const top = Math.min(dragStart.y, event.clientY);
      const right = Math.max(dragStart.x, event.clientX);
      const bottom = Math.max(dragStart.y, event.clientY);
      clearDragBox();
      if (right - left < 12 || bottom - top < 12) return;
      let targetSlot = null;
      let bestArea = 0;
      let cropRect = null;
      for (const slot of pageSlots) {
        if (!slot.canvas.width || !slot.canvas.height) continue;
        const r = slot.canvas.getBoundingClientRect();
        const ix1 = Math.max(left, r.left);
        const iy1 = Math.max(top, r.top);
        const ix2 = Math.min(right, r.right);
        const iy2 = Math.min(bottom, r.bottom);
        const area = Math.max(0, ix2 - ix1) * Math.max(0, iy2 - iy1);
        if (area > bestArea) {
          bestArea = area;
          targetSlot = slot;
          cropRect = {
            x: ((ix1 - r.left) / Math.max(1, r.width)) * slot.canvas.width,
            y: ((iy1 - r.top) / Math.max(1, r.height)) * slot.canvas.height,
            w: ((ix2 - ix1) / Math.max(1, r.width)) * slot.canvas.width,
            h: ((iy2 - iy1) / Math.max(1, r.height)) * slot.canvas.height,
          };
        }
      }
      if (!targetSlot || !cropRect) { showStatus(config.copy.captureFailed, false); return; }
      sendCapturedImage(
        targetSlot.pageNum,
        exportCroppedCanvas(targetSlot, Math.floor(cropRect.x), Math.floor(cropRect.y), Math.ceil(cropRect.w), Math.ceil(cropRect.h)),
      );
    });

    window.addEventListener('keydown', (event) => {
      if (!captureMode) return;
      if (event.key === 'Escape') { event.preventDefault(); setCaptureMode(false); }
      else if (event.key === 'Enter') { event.preventDefault(); void captureFullCurrentPage(); }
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
