import { coachOrientationTone } from "../../../../../../shared/src/coachOrientationGovernance";
import { resourceLibraryText as localize } from "../../../lib/i18n/segments/resourcesInlineText";
import { resolveTreeFocusTarget } from "../../../lib/resourceTreeFocus";
import { orientationStateLabel } from "../resourceWorkbenchHelpers";
import type { UseResourceCoreStateResult } from "./useResourceCoreState";
import type { UseResourceTreeAndSearchResult } from "./useResourceTreeAndSearch";
import { useEffect } from "react";

export function useResourceTreeKeyboard(
  core: UseResourceCoreStateResult,
  tree: UseResourceTreeAndSearchResult,
) {
  const {
    canWriteResources,
    folderDeletePath,
    folderPrompt,
    isStreamFirst,
    language,
    leftoverNote,
    onDebugVisibleFacts,
    onOrientationAction,
    orientation,
    resourceWriteAccess,
    resources,
    restoreContext,
    sandboxState,
    selectedResourceId,
    setActiveTreeItemId,
    setExpandedCollectionIds,
    setExportState,
    setPendingTreeFocusId,
    setResourceDetail,
    setSearchCollapsedCollectionIds,
    shelfExpanded,
  } = core;
  const { hasSearchQuery, selectedResource } = tree;
  useEffect(() => {
    setExportState(undefined);
  }, [selectedResource?.id, selectedResource?.title]);

  const toggleCollection = (id: string) => {
    if (hasSearchQuery) {
      setSearchCollapsedCollectionIds((current) => {
        const next = new Set(current);
        if (next.has(id)) {
          next.delete(id);
        } else {
          next.add(id);
        }
        return next;
      });
      return;
    }

    setExpandedCollectionIds((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const moveTreeFocus = (id: string) => {
    setActiveTreeItemId(id);
    setPendingTreeFocusId(id);
  };

  const focusTreeItem = (item: HTMLElement | undefined) => {
    // A folder node is a container; the control a keyboard user needs inside it
    // is the toggle that opens it.
    if (item) {
      resolveTreeFocusTarget(item).focus();
    }
  };

  const handleTreeKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && selectedResourceId) {
      event.preventDefault();
      setResourceDetail(null);
      return;
    }

    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      return;
    }

    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('[data-resource-tree-item-id]'),
    );
    if (items.length === 0) {
      return;
    }
    event.preventDefault();
    if (event.key === "Home") {
      focusTreeItem(items[0]);
      return;
    }
    if (event.key === "End") {
      focusTreeItem(items[items.length - 1]);
      return;
    }
    const currentItem = (event.target as HTMLElement).closest<HTMLElement>(
      '[data-resource-tree-item-id]',
    );
    const currentIndex = currentItem ? items.indexOf(currentItem) : -1;
    if (currentIndex < 0 || items.length < 2) {
      return;
    }
    const delta = event.key === "ArrowDown" ? 1 : -1;
    const nextIndex = Math.min(Math.max(currentIndex + delta, 0), items.length - 1);
    focusTreeItem(items[nextIndex]);
  };

  const sandboxRoot = sandboxState?.sandboxRootPath ?? sandboxState?.rootPath;
  const leftoverStoredNote = leftoverNote?.trim() || "";
  const omitLeftoverLibrary = Boolean(leftoverStoredNote) && resources.length === 0
    && resourceWriteAccess?.allowed !== true;
  const orientationTone = orientation ? coachOrientationTone(orientation.state) : undefined;
  const orientationState = orientation
    ? orientationStateLabel(orientation.state, language)
    : undefined;
  const orientationCanAct = Boolean(
    orientation &&
      onOrientationAction &&
      orientation.primaryActionLabel &&
      orientation.primaryAction !== "wait" &&
      orientation.primaryAction !== "wait_index" &&
      orientation.primaryAction !== "select_resource",
  );
  // The orientation card owns the import CTA only when the library is
  // read-only; a writable library keeps the toolbar add icon so there is
  // exactly one primary action.
  const orientationOwnsImportCta = Boolean(orientationState) && !canWriteResources;

  useEffect(() => {
    const activeSurface =
      restoreContext?.surface === "sandbox"
        ? "sandbox"
        : selectedResource
          ? "detail"
          : "library";
    onDebugVisibleFacts?.({
      surface: "resources",
      activeView: "resources",
      activeSurface,
      visibleTitle: orientation?.objectLabel ?? selectedResource?.title ?? localize(language, "title"),
      visibleSummary: orientation?.why ?? selectedResource?.summary,
      resourceDetailVisible: false,
      resourceDetailId: undefined,
      resourceDetailTitle: undefined,
      selectedResourceId: selectedResource?.id,
      selectedSandboxPath: restoreContext?.sandboxPath ?? sandboxRoot,
      previewPath: restoreContext?.previewPath,
      singleWorkbenchSurface: true,
      compactMode: true,
      modebarHiddenInCompact: true,
      detailPaneVisible: false,
      // Sandbox restore is a logical scope; no sandbox content pane exists.
      sandboxPaneVisible: false,
      previewPaneVisible: false,
    });
  }, [language, onDebugVisibleFacts, orientation, restoreContext, sandboxRoot, selectedResource]);

  const isZhLocale = language === "zh-CN";
  const shelfOpen =
    !isStreamFirst ||
    shelfExpanded ||
    hasSearchQuery ||
    Boolean(folderPrompt) ||
    Boolean(folderDeletePath) ||
    resources.length === 0;

  return {
    handleTreeKeyDown,
    isZhLocale,
    leftoverStoredNote,
    moveTreeFocus,
    omitLeftoverLibrary,
    orientationCanAct,
    orientationOwnsImportCta,
    orientationState,
    orientationTone,
    shelfOpen,
    toggleCollection,
  };
}

export type UseResourceTreeKeyboardResult = ReturnType<typeof useResourceTreeKeyboard>;
