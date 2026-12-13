import { useEffect } from "react";

interface GlobalShortcutsOptions {
  onFocusComposer: () => void;
  onToggleLearningDrawer: () => void;
  onToggleHistoryDrawer: () => void;
  onToggleContextMenu: () => void;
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
      if (!event.shiftKey && event.key === "/") {
        event.preventDefault();
        onToggleContextMenu();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [
    onFocusComposer,
    onToggleLearningDrawer,
    onToggleHistoryDrawer,
    onToggleContextMenu,
  ]);
}
