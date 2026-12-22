import { useRef, useState } from "react";

import { useModalFocus } from "../../lib/modalFocus";
import type { ComposerLanguage } from "../../lib/types";

interface CropCopy {
  title: string;
  hint: string;
  attachCrop: string;
  useFull: string;
  cancel: string;
  failed: string;
}

const SCREENSHOT_CROP_COPY: Record<ComposerLanguage, CropCopy> = {
  "zh-CN": {
    title: "截取页面图像",
    hint: "拖动框选公式、图表或段落，或直接附上整页截图。",
    attachCrop: "附上选区",
    useFull: "使用整页",
    cancel: "取消",
    failed: "裁剪失败，请重试或直接使用整页截图。",
  },
  "en-US": {
    title: "Attach screenshot",
    hint: "Drag to crop a figure, formula, or section, or attach the full screenshot.",
    attachCrop: "Attach selection",
    useFull: "Use full page",
    cancel: "Cancel",
    failed: "Could not crop that selection. Try again or attach the full page.",
  },
  "es-ES": {
    title: "Adjuntar captura",
    hint: "Arrastra para recortar un gráfico, fórmula o sección, o usa la página completa.",
    attachCrop: "Adjuntar recorte",
    useFull: "Página completa",
    cancel: "Cancelar",
    failed: "No se pudo recortar la selección. Usa la página completa.",
  },
  "fr-FR": {
    title: "Joindre une capture",
    hint: "Faites glisser pour recadrer une figure ou une formule, ou utilisez la page entière.",
    attachCrop: "Joindre la zone",
    useFull: "Page entière",
    cancel: "Annuler",
    failed: "Recadrage impossible. Essayez avec la page entière.",
  },
  "de-DE": {
    title: "Screenshot anhängen",
    hint: "Bereich für eine Grafik oder Formel aufziehen oder die ganze Seite anhängen.",
    attachCrop: "Auswahl anhängen",
    useFull: "Ganze Seite",
    cancel: "Abbrechen",
    failed: "Ausschnitt fehlgeschlagen. Bitte ganze Seite verwenden.",
  },
  "ja-JP": {
    title: "スクリーンショットを添付",
    hint: "ドラッグで図や数式を切り抜くか、ページ全体を添付してください。",
    attachCrop: "選択範囲を添付",
    useFull: "ページ全体を使用",
    cancel: "キャンセル",
    failed: "切り抜きに失敗しました。ページ全体をお試しください。",
  },
  "ko-KR": {
    title: "스크린샷 첨부",
    hint: "드래그하여 그림이나 수식을 자르거나 전체 페이지를 첨부하세요.",
    attachCrop: "선택 영역 첨부",
    useFull: "전체 페이지 사용",
    cancel: "취소",
    failed: "자르기에 실패했습니다. 전체 페이지를 사용해 보세요.",
  },
  "pt-BR": {
    title: "Anexar captura",
    hint: "Arraste para recortar uma figura, fórmula ou seção, ou use a página inteira.",
    attachCrop: "Anexar seleção",
    useFull: "Usar página inteira",
    cancel: "Cancelar",
    failed: "Não foi possível recortar a seleção. Use a página inteira.",
  },
};

interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CapturedScreenshotPayload {
  dataUrl: string;
  title?: string;
  url?: string;
  directAttach?: boolean;
}

function safeFileStem(title?: string): string {
  const base = String(title || "screenshot")
    .trim()
    .replace(/\.pdf$/i, "")
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `${base || "screenshot"}.jpg`;
}

async function exportRegionToFile(
  imgEl: HTMLImageElement,
  rect: CropRect | null,
  fileName: string,
): Promise<File | null> {
  if (!imgEl.complete || !imgEl.naturalWidth) {
    if (typeof imgEl.decode === "function") {
      await imgEl.decode().catch(() => undefined);
    }
  }
  const natW = imgEl.naturalWidth;
  const natH = imgEl.naturalHeight;
  if (!natW || !natH) return null;
  let sx = 0;
  let sy = 0;
  let sw = natW;
  let sh = natH;
  if (rect) {
    const disp = imgEl.getBoundingClientRect();
    if (!disp.width || !disp.height) return null;
    sx = Math.max(0, Math.floor((rect.x / disp.width) * natW));
    sy = Math.max(0, Math.floor((rect.y / disp.height) * natH));
    sw = Math.max(1, Math.min(natW - sx, Math.ceil((rect.w / disp.width) * natW)));
    sh = Math.max(1, Math.min(natH - sy, Math.ceil((rect.h / disp.height) * natH)));
  }
  const maxEdge = 1400;
  const scale = Math.min(1, maxEdge / Math.max(sw, sh));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(sw * scale));
  canvas.height = Math.max(1, Math.round(sh * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(imgEl, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.88));
  if (!blob) return null;
  return new File([blob], fileName, { type: "image/jpeg" });
}

export function ScreenshotCropModal({
  language,
  screenshot,
  onCancel,
  onConfirm,
}: {
  language: ComposerLanguage;
  screenshot: CapturedScreenshotPayload;
  onCancel: () => void;
  onConfirm: (file: File) => void | Promise<void>;
}) {
  const copy = SCREENSHOT_CROP_COPY[language] ?? SCREENSHOT_CROP_COPY["en-US"];
  const dialogRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const dragOriginRef = useRef<{ x: number; y: number } | null>(null);
  const [selection, setSelection] = useState<CropRect | null>(null);
  const [selectionOffset, setSelectionOffset] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | undefined>();

  useModalFocus({
    containerRef: dialogRef,
    active: true,
    onEscape: () => {
      if (!busy) onCancel();
    },
    resolveInitialFocus: (container) => container,
  });

  const measureImageAndOffset = () => {
    const imgBounds = imgRef.current?.getBoundingClientRect();
    const stageBounds = stageRef.current?.getBoundingClientRect();
    const bounds = imgBounds ?? stageBounds;
    const offset =
      imgBounds && stageBounds
        ? { left: imgBounds.left - stageBounds.left, top: imgBounds.top - stageBounds.top }
        : { left: 0, top: 0 };
    return { bounds, offset };
  };

  const localPoint = (event: React.PointerEvent<HTMLDivElement>) => {
    const { bounds, offset } = measureImageAndOffset();
    if (!bounds) return { x: 0, y: 0, offset };
    return {
      x: Math.max(0, Math.min(event.clientX - bounds.left, bounds.width)),
      y: Math.max(0, Math.min(event.clientY - bounds.top, bounds.height)),
      offset,
    };
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || busy) return;
    event.preventDefault();
    const origin = localPoint(event);
    dragOriginRef.current = { x: origin.x, y: origin.y };
    setSelectionOffset(origin.offset);
    setSelection({ x: origin.x, y: origin.y, w: 0, h: 0 });
    setErrorText(undefined);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    if (!origin) return;
    const pt = localPoint(event);
    setSelectionOffset(pt.offset);
    setSelection({
      x: Math.min(origin.x, pt.x),
      y: Math.min(origin.y, pt.y),
      w: Math.abs(pt.x - origin.x),
      h: Math.abs(pt.y - origin.y),
    });
  };

  const handlePointerUp = () => {
    dragOriginRef.current = null;
    setSelection((prev) => (prev && prev.w >= 12 && prev.h >= 12 ? prev : null));
  };

  const commit = async (useCrop: boolean) => {
    if (!imgRef.current || busy) return;
    setBusy(true);
    setErrorText(undefined);
    try {
      const file = await exportRegionToFile(
        imgRef.current,
        useCrop && selection ? selection : null,
        safeFileStem(screenshot.title),
      );
      if (!file) {
        setErrorText(copy.failed);
        setBusy(false);
        return;
      }
      await onConfirm(file);
    } catch {
      setErrorText(copy.failed);
      setBusy(false);
    }
  };

  const handleDialogKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" || busy) return;
    if ((event.target as HTMLElement | null)?.closest("button")) return;
    event.preventDefault();
    void commit(Boolean(selection));
  };

  return (
    <div className="screenshot-crop-modal" role="dialog" aria-modal="true" aria-label={copy.title}>
      <div className="screenshot-crop-modal__dialog" ref={dialogRef} tabIndex={-1} onKeyDown={handleDialogKeyDown}>
        <div className="screenshot-crop-modal__header">
          <h2 className="screenshot-crop-modal__title">{copy.title}</h2>
          <button
            type="button"
            className="screenshot-crop-modal__btn"
            onClick={onCancel}
            disabled={busy}
          >
            {copy.cancel}
          </button>
        </div>
        <p className="screenshot-crop-modal__hint">{errorText || copy.hint}</p>
        <div
          ref={stageRef}
          className="screenshot-crop-modal__stage"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
        >
          <img
            ref={imgRef}
            className="screenshot-crop-modal__img"
            src={screenshot.dataUrl}
            alt={copy.title}
            draggable={false}
          />
          {selection && selection.w >= 4 && selection.h >= 4 ? (
            <div
              className="screenshot-crop-modal__selection"
              style={{
                left: selectionOffset.left + selection.x,
                top: selectionOffset.top + selection.y,
                width: selection.w,
                height: selection.h,
              }}
            />
          ) : null}
        </div>
        <div className="screenshot-crop-modal__actions">
          <button
            type="button"
            className="screenshot-crop-modal__btn"
            disabled={busy}
            onClick={() => void commit(false)}
          >
            {copy.useFull}
          </button>
          <button
            type="button"
            className="screenshot-crop-modal__btn screenshot-crop-modal__btn--primary"
            disabled={busy || !selection}
            onClick={() => void commit(true)}
          >
            {copy.attachCrop}
          </button>
        </div>
      </div>
    </div>
  );
}
