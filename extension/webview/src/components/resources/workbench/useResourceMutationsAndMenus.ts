import {
  focusFirstMenuItem,
  moveMenuItemFocus,
  resolveMenuTrigger,
  restoreMenuTriggerFocus,
} from "../../../lib/menuKeyboard";
import type { ResourceRecord } from "../../../lib/types";
import type { ResourceMutationKind, ResourceOrganizeInput } from "../resourceWorkbenchHelpers";
import type { UseResourceCoreStateResult } from "./useResourceCoreState";
import type { UseResourceTreeAndSearchResult } from "./useResourceTreeAndSearch";
import { type KeyboardEvent, useEffect } from "react";

export function useResourceMutationsAndMenus(
  core: UseResourceCoreStateResult,
  tree: UseResourceTreeAndSearchResult,
) {
  const {
    activeFolderPath,
    canWriteResources,
    deleteConfirmationResourceIds,
    draggedResourceId,
    dropTargetFolderPath,
    folderRowMenu,
    folderRowMenuRef,
    folderRowMenuTriggerRef,
    importMenuRef,
    importMenuTriggerRef,
    indexRefreshInFlightRef,
    isBrowserPreview,
    onDeleteResources,
    onImportFiles,
    onImportFolder,
    onImportToFolder,
    onImportWorkspace,
    onOpenResource,
    onOrganizeResource,
    onRefreshResources,
    onRestoreResources,
    rowMenu,
    rowMenuRef,
    rowMenuTriggerRef,
    selectedResourceId,
    setDeleteConfirmationResourceIds,
    setDraggedResourceId,
    setDropTargetFolderPath,
    setFolderRowMenu,
    setIsImportMenuOpen,
    setMutationResult,
    setPendingDeletedResourceIds,
    setPendingRestoredResourceIds,
    setRowMenu,
    setRowMoveMenuOpen,
    setSearchRefreshRevision,
  } = core;
  const { deleteActionDisabled, hasSearchQuery, isDeletePending, isRestorePending } = tree;
  const runOrganizeAction = (
    action: ResourceOrganizeInput,
    resourceId = selectedResourceId,
  ) => {
    if (!onOrganizeResource || !resourceId) {
      return;
    }
    void Promise.resolve()
      .then(() => onOrganizeResource(resourceId, action))
      .catch(() => undefined);
  };

  const refreshResources = () => {
    if (!canWriteResources || !onRefreshResources || indexRefreshInFlightRef.current) {
      return;
    }
    indexRefreshInFlightRef.current = true;
    void Promise.resolve()
      .then(() => onRefreshResources())
      .catch(() => undefined)
      .finally(() => {
        indexRefreshInFlightRef.current = false;
      });
  };

  const reportMutationFailure = (kind: ResourceMutationKind, resourceIds: string[]) => {
    if (kind === "delete") {
      setPendingDeletedResourceIds([]);
    } else {
      setPendingRestoredResourceIds([]);
    }
    setMutationResult({ kind, resourceIds, status: "failed" });
  };

  /** Per-resource delete: opens the existing confirm dialog for this one resource. */
  const requestResourceDelete = (resourceId: string) => {
    if (!canWriteResources || deleteActionDisabled || !onDeleteResources) {
      return;
    }
    setDeleteConfirmationResourceIds([resourceId]);
  };

  const confirmDeleteSelectedResources = () => {
    const resourceIds = deleteConfirmationResourceIds ?? [];
    if (resourceIds.length === 0 || !canWriteResources || deleteActionDisabled || !onDeleteResources) {
      setDeleteConfirmationResourceIds(null);
      return;
    }
    setDeleteConfirmationResourceIds(null);
    setPendingDeletedResourceIds(resourceIds);
    setMutationResult(null);
    try {
      const deleteRequest = onDeleteResources(resourceIds);
      if (hasSearchQuery && !isBrowserPreview) {
        void Promise.resolve(deleteRequest).then(() => {
          setSearchRefreshRevision((current) => current + 1);
        });
      }
      void Promise.resolve(deleteRequest).catch(() => reportMutationFailure("delete", resourceIds));
    } catch {
      reportMutationFailure("delete", resourceIds);
    }
  };

  const cancelDeleteSelectedResources = () => {
    setDeleteConfirmationResourceIds(null);
  };

  const restoreDeletedResource = (resourceId: string) => {
    if (!canWriteResources || isBrowserPreview || !onRestoreResources || isDeletePending || isRestorePending) {
      return;
    }
    const resourceIds = [resourceId];
    setPendingRestoredResourceIds(resourceIds);
    setMutationResult(null);
    try {
      const restoreRequest = onRestoreResources(resourceIds);
      if (hasSearchQuery && !isBrowserPreview) {
        void Promise.resolve(restoreRequest).then(() => {
          setSearchRefreshRevision((current) => current + 1);
        });
      }
      void Promise.resolve(restoreRequest).catch(() => reportMutationFailure("restore", resourceIds));
    } catch {
      reportMutationFailure("restore", resourceIds);
    }
  };

  const openResourceInVsCode = (
    resource: ResourceRecord,
    options?: { line?: number; openSource?: boolean },
  ) => {
    onOpenResource?.(resource.id, options);
  };

  /**
   * The control focus returns to when a menu closes: whatever holds focus when
   * the menu opens, falling back to the element the event came from for the
   * hosts that do not move focus on a click.
   */
  const menuTriggerFor = (event: React.MouseEvent<HTMLElement>) =>
    resolveMenuTrigger(document.activeElement, event.currentTarget);

  const handlePopupMenuKeyDown = (
    event: React.KeyboardEvent<HTMLDivElement>,
    close: () => void,
  ) => {
    if (event.key === "Tab") {
      // A menu is a closed popup, not a stop on the way somewhere: Tab closes
      // it and hands focus back to the row, the way a native menu does.
      event.preventDefault();
      close();
      return;
    }
    if (moveMenuItemFocus(event.currentTarget, event.key)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const openResourceRowMenu = (
    resource: ResourceRecord,
    event: React.MouseEvent<HTMLElement>,
  ) => {
    const rect = event.currentTarget.getBoundingClientRect?.();
    const x = Math.min(
      Math.max(8, event.clientX || rect?.left || 8),
      Math.max(8, window.innerWidth - 240),
    );
    const y = Math.min(
      Math.max(8, event.clientY || rect?.bottom || 8),
      Math.max(8, window.innerHeight - 280),
    );
    setFolderRowMenu(null);
    setRowMoveMenuOpen(false);
    rowMenuTriggerRef.current = menuTriggerFor(event);
    setRowMenu({ resource, x, y });
    // The items sit at the end of the document; without this a keyboard user
    // would have to tab past the whole tree to reach them.
    window.requestAnimationFrame(() => focusFirstMenuItem(rowMenuRef.current));
  };
  const closeResourceRowMenu = () => {
    const menu = rowMenuRef.current;
    const trigger = rowMenuTriggerRef.current;
    setRowMenu(null);
    setRowMoveMenuOpen(false);
    if (menu) {
      window.requestAnimationFrame(() => restoreMenuTriggerFocus(trigger, menu));
    }
  };
  const openFolderRowMenu = (
    folderPath: string,
    label: string,
    event: React.MouseEvent<HTMLElement>,
  ) => {
    const rect = event.currentTarget.getBoundingClientRect?.();
    const x = Math.min(
      Math.max(8, event.clientX || rect?.left || 8),
      Math.max(8, window.innerWidth - 240),
    );
    const y = Math.min(
      Math.max(8, event.clientY || rect?.bottom || 8),
      Math.max(8, window.innerHeight - 240),
    );
    setRowMenu(null);
    setRowMoveMenuOpen(false);
    folderRowMenuTriggerRef.current = menuTriggerFor(event);
    setFolderRowMenu({ folderPath, label, x, y });
    window.requestAnimationFrame(() => focusFirstMenuItem(folderRowMenuRef.current));
  };
  const closeFolderRowMenu = () => {
    const menu = folderRowMenuRef.current;
    const trigger = folderRowMenuTriggerRef.current;
    setFolderRowMenu(null);
    if (menu) {
      window.requestAnimationFrame(() => restoreMenuTriggerFocus(trigger, menu));
    }
  };
  useEffect(() => {
    if (!rowMenu && !folderRowMenu) {
      return;
    }
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest(".resources-row-menu")) {
        return;
      }
      closeResourceRowMenu();
      closeFolderRowMenu();
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        closeResourceRowMenu();
        closeFolderRowMenu();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [folderRowMenu, rowMenu]);

  const handleResourceDragStart = (
    resource: ResourceRecord,
    event: React.DragEvent<HTMLElement>,
  ) => {
    if (!canWriteResources || !onOrganizeResource) {
      return;
    }
    setDraggedResourceId(resource.id);
    event.dataTransfer.effectAllowed = "move";
    try {
      event.dataTransfer.setData("text/x-trainer-resource-id", resource.id);
      event.dataTransfer.setData("text/plain", resource.id);
    } catch {
      // Some webviews restrict custom MIME writes; local state still tracks draggedResourceId.
    }
  };
  const handleResourceDragEnd = () => {
    setDraggedResourceId(null);
    setDropTargetFolderPath(null);
  };
  const handleFolderDragOver = (folderPath: string, event: React.DragEvent<HTMLElement>) => {
    if (!canWriteResources || !onOrganizeResource || !draggedResourceId) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    if (dropTargetFolderPath !== folderPath) {
      setDropTargetFolderPath(folderPath);
    }
  };
  const handleFolderDragLeave = (folderPath: string) => {
    setDropTargetFolderPath((current) => (current === folderPath ? null : current));
  };
  const handleFolderDrop = (targetFolderPath: string, event: React.DragEvent<HTMLElement>) => {
    if (!canWriteResources || !onOrganizeResource) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const droppedId =
      draggedResourceId ||
      event.dataTransfer.getData("text/x-trainer-resource-id") ||
      event.dataTransfer.getData("text/plain");
    setDraggedResourceId(null);
    setDropTargetFolderPath(null);
    if (!droppedId) {
      return;
    }
    runOrganizeAction({ action: "set_group", group: targetFolderPath }, droppedId);
  };

  const focusFirstImportMenuItem = () => {
    window.requestAnimationFrame(() => {
      importMenuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    });
  };

  const openImportMenu = (focusFirstItem = false) => {
    if (!canWriteResources) {
      return;
    }
    setIsImportMenuOpen(true);
    if (focusFirstItem) {
      focusFirstImportMenuItem();
    }
  };

  const toggleImportMenu = () => {
    if (!canWriteResources) {
      return;
    }
    setIsImportMenuOpen((open) => !open);
  };

  const closeImportMenu = (returnFocus = false) => {
    setIsImportMenuOpen(false);
    if (returnFocus) {
      window.requestAnimationFrame(() => importMenuTriggerRef.current?.focus());
    }
  };

  const handleImportMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape") {
      return;
    }
    event.preventDefault();
    closeImportMenu(true);
  };

  const runImportAction = (action: (() => void) | undefined) => {
    closeImportMenu();
    if (!canWriteResources) {
      return;
    }
    if (activeFolderPath && onImportToFolder && action) {
      if (action === onImportFiles) {
        onImportToFolder("files", activeFolderPath);
        return;
      }
      if (action === onImportFolder) {
        onImportToFolder("folder", activeFolderPath);
        return;
      }
      if (action === onImportWorkspace) {
        onImportToFolder("workspace", activeFolderPath);
        return;
      }
    }
    action?.();
  };

  return {
    cancelDeleteSelectedResources,
    closeFolderRowMenu,
    closeImportMenu,
    closeResourceRowMenu,
    confirmDeleteSelectedResources,
    handleFolderDragLeave,
    handleFolderDragOver,
    handleFolderDrop,
    handleImportMenuKeyDown,
    handlePopupMenuKeyDown,
    handleResourceDragEnd,
    handleResourceDragStart,
    openFolderRowMenu,
    openImportMenu,
    openResourceInVsCode,
    openResourceRowMenu,
    refreshResources,
    requestResourceDelete,
    restoreDeletedResource,
    runImportAction,
    runOrganizeAction,
    toggleImportMenu,
  };
}

export type UseResourceMutationsAndMenusResult = ReturnType<typeof useResourceMutationsAndMenus>;
