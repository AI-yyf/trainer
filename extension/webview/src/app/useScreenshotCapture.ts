import { useCallback, useEffect, useState } from "react";

import type { CapturedScreenshotPayload } from "../components/composer/ScreenshotCropModal";
import {
  isBrowserSidePanelSurface,
  readImageAttachments,
  sanitizeImageAttachments,
} from "../lib/imageAttachments";
import type { MessageAttachment } from "../lib/types";
import { useWorkspaceStore } from "../stores/workspaceStore";

export const SCREENSHOT_CAPTURED_EVENT = "trainer:screenshot-captured";
export const PROMPT_ATTACHMENTS_EVENT = "trainer:coach-prompt-attachments";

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

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onShot = (event: Event) => {
      const detail = (event as CustomEvent<CapturedScreenshotPayload | undefined>).detail;
      if (detail && typeof detail.dataUrl === "string" && detail.dataUrl.startsWith("data:image/")) {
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
        onError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeView, attachments, onAttached, onError, pendingPromptFiles, setAttachments],
  );

  return {
    capturedScreenshot: captured,
    cancelScreenshot: () => setCaptured(null),
    confirmScreenshot,
  };
}
