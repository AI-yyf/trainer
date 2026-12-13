import { useEffect } from "react";

interface GlobalShortcutsOptions {
  onFocusComposer: () => void;
  onToggleLearningDrawer: () => void;
  onToggleHistoryDrawer: () => void;
  onToggleContextMenu: () => void;
  canToggleContextMenu?: boolean;
}

function isEditingNonComposerField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  if (target.id === "coach-composer") {
    return false;
  }
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  );
}

/**
 * Window-scoped keyboard shortcuts so Cmd/Ctrl+K (focus composer) and
 * drawer toggles work from anywhere in the webview, not only while the
 * composer textarea already has focus.
 */
export function useGlobalShortcuts({
  onFocusComposer,
  onToggleLearningDrawer,
  onToggleHistoryDrawer,
  onToggleContextMenu,
  canToggleContextMenu = true,
}: GlobalShortcutsOptions): void {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.altKey) {
        return;
      }
      const mod = event.metaKey || event.ctrlKey;
      if (!mod) {
        return;
      }
      const key = event.key.toLowerCase();
      if (!event.shiftKey && key === "k") {
        event.preventDefault();
        onFocusComposer();
        return;
      }
      if (event.shiftKey && key === "l") {
        event.preventDefault();
        onToggleLearningDrawer();
        return;
      }
      if (event.shiftKey && key === "h") {
        event.preventDefault();
        onToggleHistoryDrawer();
        return;
      }
      if (!event.shiftKey && event.key === "/" && canToggleContextMenu && !isEditingNonComposerField(event.target)) {
        event.preventDefault();
        onToggleContextMenu();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [
    canToggleContextMenu,
    onFocusComposer,
    onToggleLearningDrawer,
    onToggleHistoryDrawer,
    onToggleContextMenu,
  ]);
}
