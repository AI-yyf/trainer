import {
  IMAGE_ATTACHMENT_LIMITS as LIMITS,
  imageHeaderDimensions,
  imageMimeType,
  type ImageAttachmentErrorCode,
} from "../../../../shared/src/imageAttachmentPolicy";
import type { ImageAttachmentBudget, ImageAttachmentWorkerReply } from "./imageAttachmentWorker";
import ImageWorker from "./imageAttachmentWorker?worker&inline";
import type { MessageAttachment } from "./types";

const SIDE_PANEL_BUDGET: ImageAttachmentBudget = {
  imageBytes: 175_000,
  totalBytes: 330_000,
  minimumResizeScale: 0.25,
  preferCompact: true,
};
const MIME_ALIASES: Record<string, string> = {
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
  "image/x-png": "image/png",
  "image/x-webp": "image/webp",
};
const DATA_URL_IMAGE_RE = /^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i;
const SAFE_ATTACHMENT_MIME_RE = /^image\/(?:png|jpeg|webp|gif)$/i;

export class ImageAttachmentError extends Error {
  constructor(readonly code: ImageAttachmentErrorCode) {
    super(code);
  }
}

export function normalizeImageMimeType(raw?: string | null): string {
  const lower = String(raw ?? "").trim().toLowerCase().split(";")[0]?.trim() ?? "";
  return MIME_ALIASES[lower] ?? lower;
}

export function stripImageDataUrlPrefix(raw?: string | null): { base64: string; mimeType?: string } {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return { base64: "" };
  const match = DATA_URL_IMAGE_RE.exec(trimmed);
  if (match) return { mimeType: normalizeImageMimeType(match[1]), base64: match[2].replace(/\s+/g, "") };
  return { base64: trimmed.replace(/\s+/g, "") };
}

export function formatImageAttachmentDataUrl(
  attachment: Pick<MessageAttachment, "mimeType" | "dataBase64">,
): string | undefined {
  const { base64, mimeType } = stripImageDataUrlPrefix(attachment.dataBase64);
  if (!base64) return undefined;
  const resolvedMime = normalizeImageMimeType(mimeType || attachment.mimeType || "image/png");
  return SAFE_ATTACHMENT_MIME_RE.test(resolvedMime) ? `data:${resolvedMime};base64,${base64}` : undefined;
}

export function sanitizeImageAttachments(
  attachments: MessageAttachment[] | undefined,
): MessageAttachment[] | undefined {
  if (!Array.isArray(attachments) || attachments.length === 0) return undefined;
  const cleaned: MessageAttachment[] = [];
  for (const item of attachments.slice(0, LIMITS.count)) {
    if (!item || typeof item !== "object") continue;
    if (item.kind !== "image") {
      cleaned.push(item);
      continue;
    }
    const { base64, mimeType: embeddedMime } = stripImageDataUrlPrefix(item.dataBase64);
    const mimeType = normalizeImageMimeType(embeddedMime || item.mimeType || "image/png");
    if (!base64 || !SAFE_ATTACHMENT_MIME_RE.test(mimeType)) continue;
    const byteSize =
      typeof item.byteSize === "number" && Number.isFinite(item.byteSize) && item.byteSize > 0
        ? item.byteSize
        : Math.floor((base64.length * 3) / 4);
    cleaned.push({ ...item, mimeType, dataBase64: base64, byteSize });
  }
  return cleaned.length > 0 ? cleaned : undefined;
}

export function buildOptimisticImagePreviews(
  attachments: MessageAttachment[] | undefined,
): Array<{ id: string; name?: string; mimeType: string; dataUrl: string }> {
  const previews: Array<{ id: string; name?: string; mimeType: string; dataUrl: string }> = [];
  for (const item of sanitizeImageAttachments(attachments) ?? []) {
    if (item.kind !== "image") continue;
    const dataUrl = formatImageAttachmentDataUrl(item);
    if (dataUrl) {
      previews.push({ id: item.id, ...(item.name ? { name: item.name } : {}), mimeType: item.mimeType, dataUrl });
    }
  }
  return previews;
}

export function estimateImageAttachmentBytes(item: Pick<MessageAttachment, "byteSize" | "dataBase64">): number {
  if (typeof item.byteSize === "number" && Number.isFinite(item.byteSize) && item.byteSize > 0) return item.byteSize;
  return Math.floor((stripImageDataUrlPrefix(item.dataBase64).base64.length * 3) / 4);
}

export function isBrowserSidePanelSurface(): boolean {
  if (typeof window === "undefined") return false;
  const surface = (window as unknown as { __TRAINER_SURFACE__?: unknown }).__TRAINER_SURFACE__;
  if (surface === "browser-sidepanel" || surface === "sidepanel") return true;
  return (window.location?.protocol ?? "") === "chrome-extension:" || /\/sidepanel\.html$/i.test(window.location?.pathname ?? "");
}

export function resolveImageAttachmentBudget(compact = isBrowserSidePanelSurface()): ImageAttachmentBudget {
  return compact
    ? { ...SIDE_PANEL_BUDGET }
    : { imageBytes: LIMITS.imageBytes, totalBytes: LIMITS.totalBytes, minimumResizeScale: LIMITS.minimumResizeScale };
}

export function extractClipboardImageFiles(clipboardData: DataTransfer | null | undefined): File[] {
  if (!clipboardData) return [];
  const isImageCandidate = (type: string) =>
    !type || type === "application/octet-stream" || type.toLowerCase().startsWith("image/");
  const fromItems = Array.from(clipboardData.items ?? [])
    .filter((item) => item.type.toLowerCase().startsWith("image/") || (item.kind === "file" && isImageCandidate(item.type)))
    .map((item) => item.getAsFile())
    .filter((file): file is File => Boolean(file));
  if (fromItems.length > 0) return fromItems;
  return Array.from(clipboardData.files ?? []).filter((file) => isImageCandidate(file.type));
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

async function decodeImageSource(file: File): Promise<{
  width: number;
  height: number;
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
  close: () => void;
}> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      return { width: bitmap.width, height: bitmap.height, draw: (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h), close: () => bitmap.close() };
    } catch {
      // Fall through to HTMLImageElement decoder if available.
    }
  }
  if (typeof Image === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    throw new ImageAttachmentError("decode");
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new ImageAttachmentError("decode"));
      el.src = objectUrl;
    });
    return {
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
      close: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (error) {
    URL.revokeObjectURL(objectUrl);
    throw error instanceof ImageAttachmentError ? error : new ImageAttachmentError("decode");
  }
}

async function canvasToBlob(
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
  width: number,
  height: number,
  mime: string,
  quality?: number,
): Promise<Blob> {
  if (typeof document === "undefined") throw new ImageAttachmentError("unavailable");
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, width);
  canvas.height = Math.max(1, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new ImageAttachmentError("unavailable");
  if (mime === "image/jpeg") {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  draw(ctx, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, quality));
  if (!blob) throw new ImageAttachmentError("decode");
  return blob;
}

async function encodeWithinBudgetMainThread(
  decoded: { width: number; height: number; draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void },
  baseW: number,
  baseH: number,
  mime: string,
  budget: ImageAttachmentBudget,
): Promise<{ blob: Blob; mime: string }> {
  const candidates: Array<{ mime: string; quality?: number }> = [
    ...(!budget.preferCompact && mime !== "image/jpeg" ? [{ mime: "image/png" }] : []),
    { mime: "image/webp", quality: 0.9 },
    { mime: "image/jpeg", quality: 0.9 },
    { mime: "image/webp", quality: 0.8 },
    { mime: "image/jpeg", quality: 0.8 },
    { mime: "image/webp", quality: 0.68 },
    { mime: "image/jpeg", quality: 0.68 },
    { mime: "image/jpeg", quality: 0.56 },
  ];
  for (const step of budget.preferCompact ? [1, 0.82, 0.66, 0.52, 0.4] : [1]) {
    const w = Math.max(1, Math.floor(baseW * step));
    const h = Math.max(1, Math.floor(baseH * step));
    if (w / decoded.width < budget.minimumResizeScale && step < 1) break;
    for (const candidate of candidates) {
      let encoded: Blob;
      try {
        encoded = await canvasToBlob(decoded.draw, w, h, candidate.mime, candidate.quality);
      } catch {
        continue;
      }
      const actualMime = imageMimeType(new Uint8Array(await encoded.slice(0, 64).arrayBuffer()));
      if (actualMime && encoded.size <= budget.imageBytes) return { blob: encoded, mime: actualMime };
    }
  }
  throw new ImageAttachmentError("size");
}

async function stageFileOnMainThread(file: File, budget: ImageAttachmentBudget): Promise<MessageAttachment> {
  const header = new Uint8Array(await file.slice(0, 128 * 1024).arrayBuffer());
  const mime = imageMimeType(header);
  const declared = normalizeImageMimeType(file.type || "");
  if (!mime || (declared && declared !== "application/octet-stream" && !declared.startsWith("image/"))) {
    throw new ImageAttachmentError("type");
  }
  const dimensions = imageHeaderDimensions(header, mime);
  if (!dimensions || dimensions.some((value) => value <= 0)) throw new ImageAttachmentError("decode");
  const [width, height] = dimensions;
  const maxScale = Math.min(1, LIMITS.edge / width, LIMITS.edge / height, Math.sqrt(LIMITS.pixels / (width * height)));
  if (maxScale < budget.minimumResizeScale || width * height > LIMITS.pixels / (LIMITS.minimumResizeScale ** 2)) {
    throw new ImageAttachmentError("dimensions");
  }
  const decoded = await decodeImageSource(file);
  let blob: Blob = file;
  let outputMime: string = mime;
  try {
    if (maxScale < 1 || blob.size > budget.imageBytes) {
      if (mime === "image/gif") throw new ImageAttachmentError("size");
      const encoded = await encodeWithinBudgetMainThread(
        decoded,
        Math.max(1, Math.floor(decoded.width * maxScale)),
        Math.max(1, Math.floor(decoded.height * maxScale)),
        mime,
        budget,
      );
      blob = encoded.blob;
      outputMime = encoded.mime;
    }
    if (blob.size > budget.imageBytes) throw new ImageAttachmentError("size");
    const rawBytes = new Uint8Array(await blob.arrayBuffer());
    const finalMime = imageMimeType(rawBytes.subarray(0, 64)) ?? outputMime;
    const id =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `img-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    return { id, kind: "image", mimeType: finalMime, dataBase64: uint8ToBase64(rawBytes), name: file.name, byteSize: rawBytes.byteLength };
  } finally {
    decoded.close();
  }
}

async function stageBatchOnMainThread(
  files: File[],
  remainingBytes: number,
  budget: ImageAttachmentBudget,
  signal?: AbortSignal,
): Promise<MessageAttachment[]> {
  const attachments: MessageAttachment[] = [];
  let bytes = 0;
  for (const file of files) {
    signal?.throwIfAborted();
    const item = await stageFileOnMainThread(file, budget);
    bytes += item.byteSize ?? 0;
    if (bytes > remainingBytes) throw new ImageAttachmentError("total");
    attachments.push(item);
  }
  return attachments;
}

async function stageBatchInWorker(
  files: File[],
  remainingBytes: number,
  budget: ImageAttachmentBudget,
  signal?: AbortSignal,
): Promise<{ fallback: true } | { fallback: false; attachments: MessageAttachment[] }> {
  let worker: Worker;
  try {
    worker = new ImageWorker();
  } catch {
    return { fallback: true };
  }
  return new Promise((resolve, reject) => {
    const finish = () => { clearTimeout(timeout); signal?.removeEventListener("abort", abort); worker.terminate(); };
    const abort = () => { finish(); reject(signal?.reason ?? new DOMException("Attachment staging cancelled", "AbortError")); };
    const timeout = setTimeout(() => { finish(); reject(new ImageAttachmentError("decode")); }, 30_000);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) { abort(); return; }
    worker.onerror = () => { finish(); resolve({ fallback: true }); };
    worker.onmessage = (event: MessageEvent<ImageAttachmentWorkerReply>) => {
      finish();
      if (event.data.ok) resolve({ fallback: false, attachments: event.data.attachments });
      else if (event.data.code === "unavailable") resolve({ fallback: true });
      else reject(new ImageAttachmentError(event.data.code));
    };
    try { worker.postMessage({ files, remainingBytes, budget }); }
    catch { finish(); resolve({ fallback: true }); }
  });
}

/** Entire batches commit atomically; uses a worker when CSP permits, else main thread. */
export async function readImageAttachments(
  files: FileList | File[],
  options: { existing?: MessageAttachment[]; signal?: AbortSignal; compactBudget?: boolean } = {},
): Promise<MessageAttachment[]> {
  options.signal?.throwIfAborted();
  const existing = options.existing ?? [];
  const slots = Math.max(0, LIMITS.count - existing.length);
  if (!slots) throw new ImageAttachmentError("count");
  const allFiles = Array.from(files);
  if (!allFiles.length) return [];
  const candidates = allFiles.filter((file) => {
    const declared = normalizeImageMimeType(file.type || "");
    return !declared || declared === "application/octet-stream" || declared.startsWith("image/");
  });
  if (!candidates.length) throw new ImageAttachmentError("type");
  if (candidates.length > slots) throw new ImageAttachmentError("count");
  if (candidates.some((file) => file.size <= 0 || file.size > LIMITS.sourceBytes)) throw new ImageAttachmentError("size");
  if (candidates.reduce((total, file) => total + file.size, 0) > LIMITS.sourceBytes * 2) throw new ImageAttachmentError("total");
  const budget = resolveImageAttachmentBudget(options.compactBudget);
  const remainingBytes = budget.totalBytes - existing.reduce((total, item) => total + estimateImageAttachmentBytes(item), 0);
  if (remainingBytes <= 0) throw new ImageAttachmentError("total");
  const skipWorker =
    typeof Worker !== "function" ||
    (typeof window !== "undefined" && window.location?.protocol === "chrome-extension:");
  if (!skipWorker) {
    const workerOutcome = await stageBatchInWorker(candidates, remainingBytes, budget, options.signal);
    if (!workerOutcome.fallback) return workerOutcome.attachments;
  }
  return stageBatchOnMainThread(candidates, remainingBytes, budget, options.signal);
}
