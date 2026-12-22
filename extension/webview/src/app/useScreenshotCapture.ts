import { useCallback, useEffect, useRef, useState } from "react";

import type { CapturedScreenshotPayload } from "../components/composer/ScreenshotCropModal";
import {
  isBrowserSidePanelSurface,
  readImageAttachments,
  sanitizeImageAttachments,
  stripImageDataUrlPrefix,
} from "../lib/imageAttachments";
import type { MessageAttachment } from "../lib/types";
import { describeImageAttachmentError } from "../lib/useImageAttachmentStaging";
import { useSettingsStore } from "../stores/settingsStore";
import { useWorkspaceStore } from "../stores/workspaceStore";

export const SCREENSHOT_CAPTURED_EVENT = "trainer:screenshot-captured";
export const PROMPT_ATTACHMENTS_EVENT = "trainer:coach-prompt-attachments";

function dataUrlToFile(dataUrl: string, rawTitle?: string): File | null {
  const { base64, mimeType } = stripImageDataUrlPrefix(dataUrl);
  if (!base64) return null;
  const resolvedMime = mimeType || "image/jpeg";
  const ext = resolvedMime.includes("png") ? "png" : resolvedMime.includes("webp") ? "webp" : "jpg";
  const stem =
    String(rawTitle || "screenshot")
      .trim()
      .replace(/\.[^.]+$/, "")
      .replace(/[^\p{L}\p{N}_-]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "screenshot";
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new File([bytes], `${stem}.${ext}`, { type: resolvedMime });
  } catch {
    return null;
  }
}

export async function normalizeDirectScreenshotToFile(
  dataUrl: string,
  rawTitle?: string,
  options?: { decodeTimeoutMs?: number },
): Promise<File | null> {
  const rawFile = dataUrlToFile(dataUrl, rawTitle);
  if (!rawFile) return null;
  if (typeof Image !== "function" || typeof document === "undefined") return rawFile;
  try {
    const img = new Image();
    let decoded = false;
    if (typeof img.decode === "function") {
      try {
        img.src = dataUrl;
        await img.decode();
        decoded = true;
      } catch {
        decoded = false;
      }
    }
    if (!decoded) {
      const timeoutMs = options?.decodeTimeoutMs ?? 5000;
      const loaded = await new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (ok: boolean) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          img.onload = null;
          img.onerror = null;
          resolve(ok);
        };
        const timer = setTimeout(() => finish(false), timeoutMs);
        img.onload = () => finish(true);
        img.onerror = () => finish(false);
        if (!img.src) {
          img.src = dataUrl;
        } else if (img.complete) {
          finish(Boolean(img.naturalWidth && img.naturalHeight));
        }
      });
      if (!loaded) return rawFile;
    }
    const natW = img.naturalWidth;
    const natH = img.naturalHeight;
    if (!natW || !natH || (Math.max(natW, natH) <= 1600 && rawFile.type === "image/jpeg")) return rawFile;
    const scale = Math.min(1, 1600 / Math.max(natW, natH));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(natW * scale));
    canvas.height = Math.max(1, Math.round(natH * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return rawFile;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.88));
    if (!blob) return rawFile;
    const stem = rawFile.name.replace(/\.[^.]+$/, "") || "screenshot";
    return new File([blob], `${stem}.jpg`, { type: "image/jpeg" });
  } catch {
    return rawFile;
  }
}

export function useScreenshotCapture({
  activeView,
  attachments,
  setAttachments,
  onError,
  onAttached,
}: {
  activeView: string;
  attachments: MessageAttachment[];
  setAttachments: (next: MessageAttachment[]) => void;
  onError: (message: string) => void;
  onAttached: () => void;
}) {
  const [captured, setCaptured] = useState<CapturedScreenshotPayload | null>(null);
  const [pendingPromptFiles, setPendingPromptFiles] = useState<MessageAttachment[]>([]);
  const confirmRef = useRef<(file: File) => void | Promise<void>>(async () => {});

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onShot = (event: Event) => {
      const detail = (event as CustomEvent<CapturedScreenshotPayload | undefined>).detail;
      if (detail && typeof detail.dataUrl === "string" && detail.dataUrl.startsWith("data:image/")) {
        if (detail.directAttach === true) {
          void normalizeDirectScreenshotToFile(detail.dataUrl, detail.title).then((file) => {
            if (file) void confirmRef.current(file);
          });
          return;
        }
        setCaptured(detail);
      }
    };
    const onPromptFiles = (event: Event) => {
      const incoming = sanitizeImageAttachments((event as CustomEvent<MessageAttachment[] | undefined>).detail);
      if (incoming?.length) {
        setPendingPromptFiles((prev) => [...prev, ...incoming].slice(0, 4));
      }
    };
    window.addEventListener(SCREENSHOT_CAPTURED_EVENT, onShot);
    window.addEventListener(PROMPT_ATTACHMENTS_EVENT, onPromptFiles);
    return () => {
      window.removeEventListener(SCREENSHOT_CAPTURED_EVENT, onShot);
      window.removeEventListener(PROMPT_ATTACHMENTS_EVENT, onPromptFiles);
    };
  }, []);

  useEffect(() => {
    if (activeView !== "coach" || pendingPromptFiles.length === 0) return;
    setAttachments([...attachments, ...pendingPromptFiles].slice(0, 4));
    setPendingPromptFiles([]);
    onAttached();
  }, [activeView, attachments, onAttached, pendingPromptFiles, setAttachments]);

  const confirmScreenshot = useCallback(
    async (file: File) => {
      try {
        const added = await readImageAttachments([file], {
          existing: activeView === "coach" ? attachments : pendingPromptFiles,
          compactBudget: isBrowserSidePanelSurface(),
        });
        if (added.length > 0) {
          if (activeView !== "coach") {
            setPendingPromptFiles((prev) => [...prev, ...added].slice(0, 4));
            useWorkspaceStore.getState().setActiveView("coach");
          } else {
            setAttachments([...attachments, ...added].slice(0, 4));
            onAttached();
          }
        }
        setCaptured(null);
      } catch (err) {
        setCaptured(null);
        onError(describeImageAttachmentError(err, useSettingsStore.getState().composerLanguage));
      }
    },
    [activeView, attachments, onAttached, onError, pendingPromptFiles, setAttachments],
  );
  confirmRef.current = confirmScreenshot;

  return {
    capturedScreenshot: captured,
    cancelScreenshot: () => setCaptured(null),
    confirmScreenshot,
  };
}
