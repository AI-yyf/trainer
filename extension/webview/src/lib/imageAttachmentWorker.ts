import {
  IMAGE_ATTACHMENT_LIMITS as LIMITS,
  imageHeaderDimensions,
  imageMimeType,
  type ImageAttachmentErrorCode,
} from "../../../../shared/src/imageAttachmentPolicy";
import type { MessageAttachment } from "./types";

export interface ImageAttachmentBudget {
  imageBytes: number;
  totalBytes: number;
  minimumResizeScale: number;
  preferCompact?: boolean;
}

export interface ImageAttachmentWorkerRequest {
  files: File[];
  remainingBytes: number;
  budget?: ImageAttachmentBudget;
}

export type ImageAttachmentWorkerReply =
  | { ok: true; attachments: MessageAttachment[] }
  | { ok: false; code: ImageAttachmentErrorCode };

class ImageError extends Error {
  constructor(readonly code: ImageAttachmentErrorCode) {
    super(code);
  }
}

const MIME_ALIASES: Record<string, string> = {
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
  "image/x-png": "image/png",
  "image/x-webp": "image/webp",
};

function normalizeDeclaredMime(raw: string): string {
  const lower = raw.trim().toLowerCase().split(";")[0]?.trim() ?? "";
  return MIME_ALIASES[lower] ?? lower;
}

function uint8ToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

async function renderScaledBlob(
  bitmap: ImageBitmap,
  width: number,
  height: number,
  mime: string,
  quality?: number,
): Promise<Blob> {
  const canvas = new OffscreenCanvas(Math.max(1, width), Math.max(1, height));
  const context = canvas.getContext("2d");
  if (!context) throw new ImageError("unavailable");
  if (mime === "image/jpeg") {
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.convertToBlob(quality === undefined ? { type: mime } : { type: mime, quality });
}

async function encodeWithinBudget(
  bitmap: ImageBitmap,
  initialWidth: number,
  initialHeight: number,
  sourceMime: string,
  budget: ImageAttachmentBudget,
): Promise<{ blob: Blob; mime: string }> {
  const tryCandidates: Array<{ mime: string; quality?: number }> = [];
  if (!budget.preferCompact && sourceMime !== "image/jpeg") {
    tryCandidates.push({ mime: "image/png" });
  }
  tryCandidates.push(
    { mime: "image/webp", quality: 0.9 },
    { mime: "image/jpeg", quality: 0.9 },
    { mime: "image/webp", quality: 0.8 },
    { mime: "image/jpeg", quality: 0.8 },
    { mime: "image/webp", quality: 0.68 },
    { mime: "image/jpeg", quality: 0.68 },
    { mime: "image/jpeg", quality: 0.56 },
  );
  const scaleSteps = budget.preferCompact ? [1, 0.82, 0.66, 0.52, 0.4] : [1];
  let bestBlob: Blob | undefined;
  let bestMime = sourceMime;
  for (const step of scaleSteps) {
    const w = Math.max(1, Math.floor(initialWidth * step));
    const h = Math.max(1, Math.floor(initialHeight * step));
    if (w / bitmap.width < budget.minimumResizeScale && step < 1) break;
    for (const candidate of tryCandidates) {
      let blob: Blob;
      try {
        blob = await renderScaledBlob(bitmap, w, h, candidate.mime, candidate.quality);
      } catch {
        continue;
      }
      const header = new Uint8Array(await blob.slice(0, 64).arrayBuffer());
      const actualMime = imageMimeType(header);
      if (!actualMime) continue;
      if (!bestBlob || blob.size < bestBlob.size) {
        bestBlob = blob;
        bestMime = actualMime;
      }
      if (blob.size <= budget.imageBytes) {
        return { blob, mime: actualMime };
      }
    }
  }
  if (bestBlob && bestBlob.size <= budget.imageBytes) {
    return { blob: bestBlob, mime: bestMime };
  }
  throw new ImageError("size");
}

async function stage(file: File, budget: ImageAttachmentBudget): Promise<MessageAttachment> {
  const header = new Uint8Array(await file.slice(0, 128 * 1024).arrayBuffer());
  const mime = imageMimeType(header);
  const declared = normalizeDeclaredMime(file.type || "");
  if (
    !mime ||
    (declared && declared !== "application/octet-stream" && !declared.startsWith("image/"))
  ) {
    throw new ImageError("type");
  }
  const dimensions = imageHeaderDimensions(header, mime);
  if (!dimensions || dimensions.some((value) => value <= 0)) throw new ImageError("decode");
  const [width, height] = dimensions;
  const maxScale = Math.min(
    1,
    LIMITS.edge / width,
    LIMITS.edge / height,
    Math.sqrt(LIMITS.pixels / (width * height)),
  );
  if (
    maxScale < budget.minimumResizeScale ||
    width * height > LIMITS.pixels / (LIMITS.minimumResizeScale ** 2)
  ) {
    throw new ImageError("dimensions");
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new ImageError("decode");
  }
  let blob: Blob = file;
  let outputMime: string = mime;
  try {
    if (maxScale < 1 || blob.size > budget.imageBytes) {
      if (mime === "image/gif") throw new ImageError("size");
      const targetW = Math.max(1, Math.floor(bitmap.width * maxScale));
      const targetH = Math.max(1, Math.floor(bitmap.height * maxScale));
      const encoded = await encodeWithinBudget(bitmap, targetW, targetH, mime, budget);
      blob = encoded.blob;
      outputMime = encoded.mime;
    }
    if (blob.size > budget.imageBytes) throw new ImageError("size");
    const rawBytes = new Uint8Array(await blob.arrayBuffer());
    const finalMime = imageMimeType(rawBytes.subarray(0, 64)) ?? outputMime;
    return {
      id: crypto.randomUUID(),
      kind: "image",
      mimeType: finalMime,
      dataBase64: uint8ToBase64(rawBytes),
      name: file.name,
      byteSize: rawBytes.byteLength,
    };
  } finally {
    bitmap.close();
  }
}

if (typeof window === "undefined" && typeof self !== "undefined") {
  const port = self as unknown as {
    onmessage: ((event: MessageEvent<ImageAttachmentWorkerRequest>) => void) | null;
    postMessage: (reply: ImageAttachmentWorkerReply) => void;
  };
  port.onmessage = (event) => {
    void (async () => {
      try {
        const budget: ImageAttachmentBudget = event.data.budget ?? {
          imageBytes: LIMITS.imageBytes,
          totalBytes: LIMITS.totalBytes,
          minimumResizeScale: LIMITS.minimumResizeScale,
        };
        const attachments: MessageAttachment[] = [];
        let bytes = 0;
        for (const file of event.data.files) {
          const item = await stage(file, budget);
          bytes += item.byteSize ?? 0;
          if (bytes > event.data.remainingBytes) throw new ImageError("total");
          attachments.push(item);
        }
        port.postMessage({ ok: true, attachments });
      } catch (error) {
        port.postMessage({ ok: false, code: error instanceof ImageError ? error.code : "decode" });
      }
    })();
  };
}
