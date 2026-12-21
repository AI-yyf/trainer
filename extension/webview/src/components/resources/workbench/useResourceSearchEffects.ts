import { resolveTreeFocusTarget } from "../../../lib/resourceTreeFocus";
import type { UseResourceCoreStateResult } from "./useResourceCoreState";
import type { UseResourceTreeAndSearchResult } from "./useResourceTreeAndSearch";
import { useEffect } from "react";

export function useResourceSearchEffects(
  core: UseResourceCoreStateResult,
  tree: UseResourceTreeAndSearchResult,
) {
  const {
    deleteConfirmationFocusRef,
    deleteConfirmationResourceIds,
    didRevealFirstResourcePath,
    onRestoreContextChange,
    onSearchResources,
    pendingDeletedResourceIds,
    pendingRestoredResourceIds,
    pendingTreeFocusId,
    resources,
    restoreContext,
    searchProjectOnly,
    searchRefreshRevision,
    searchRequestSequenceRef,
    selectedResourceId,
    setDeleteConfirmationResourceIds,
    setExpandedCollectionIds,
    setMutationResult,
    setPendingDeletedResourceIds,
    setPendingRestoredResourceIds,
    setPendingTreeFocusId,
    setResourceDetail,
    setSearchCollapsedCollectionIds,
    setSearchRequestState,
    setSelectedResourceId,
    setTrashOpen,
    treeRef,
  } = core;
  const {
    firstVisibleResourceAncestorIds,
    hasSearchQuery,
    isDeletePending,
    isRestorePending,
    normalizedQuery,
    renderedTreeItemIds,
    selectedResourceAncestorIds,
    trashSnapshotAvailable,
    trashedResourceIds,
    trimmedQuery,
    visibleResourceTree,
  } = tree;
  useEffect(() => {
    const sequence = ++searchRequestSequenceRef.current;
    if (!hasSearchQuery || !onSearchResources) {
      setSearchRequestState({ phase: "idle" });
      return;
    }
    if (!onSearchResources) {
      return;
    }

    setSearchRequestState({ phase: "debouncing" });
    const requestId = `resource-search-${Date.now().toString(36)}-${sequence}`;
    const timer = window.setTimeout(() => {
      if (sequence !== searchRequestSequenceRef.current) {
        return;
      }
      setSearchRequestState({ phase: "loading", requestId });
      try {
        void Promise.resolve(
          onSearchResources({ query: trimmedQuery, requestId, projectOnly: searchProjectOnly }),
        ).catch(() => {
          if (sequence !== searchRequestSequenceRef.current) {
            return;
          }
          setSearchRequestState({ phase: "failed", requestId });
        });
      } catch {
        setSearchRequestState({ phase: "failed", requestId });
      }
    }, 200);

    return () => window.clearTimeout(timer);
  }, [hasSearchQuery, onSearchResources, searchProjectOnly, searchRefreshRevision, trimmedQuery]);

  useEffect(() => {
    setSearchCollapsedCollectionIds(new Set());
  }, [normalizedQuery]);

  useEffect(() => {
    if (selectedResourceId && !resources.some((resource) => resource.id === selectedResourceId)) {
      setResourceDetail(null);
    }
  }, [onRestoreContextChange, resources, selectedResourceId]);

  useEffect(() => {
    if (restoreContext?.surface !== "detail" || !restoreContext.resourceId) {
      return;
    }
    if (resources.some((resource) => resource.id === restoreContext.resourceId)) {
      setSelectedResourceId(restoreContext.resourceId);
    }
  }, [resources, restoreContext]);

  useEffect(() => {
    if (restoreContext?.surface !== "sandbox") {
      return;
    }
    const path = restoreContext.previewPath ?? restoreContext.sandboxPath;
    const resource = resources.find((item) => item.sandboxPath === path);
    setSelectedResourceId(resource?.id ?? null);
  }, [resources, restoreContext]);

  useEffect(() => {
    if (!deleteConfirmationResourceIds) {
      return;
    }
    const availableIds = new Set(resources.map((resource) => resource.id));
    const remainingResourceIds = deleteConfirmationResourceIds.filter((resourceId) =>
      availableIds.has(resourceId),
    );
    if (remainingResourceIds.length === 0) {
      setDeleteConfirmationResourceIds(null);
    } else if (remainingResourceIds.length !== deleteConfirmationResourceIds.length) {
      setDeleteConfirmationResourceIds(remainingResourceIds);
    }
  }, [deleteConfirmationResourceIds, resources]);

  useEffect(() => {
    if (!deleteConfirmationResourceIds) {
      return;
    }
    const focusFrame = window.requestAnimationFrame(() => deleteConfirmationFocusRef.current?.focus());
    return () => window.cancelAnimationFrame(focusFrame);
  }, [deleteConfirmationResourceIds]);

  useEffect(() => {
    if (didRevealFirstResourcePath.current || visibleResourceTree.length === 0) {
      return;
    }
    setExpandedCollectionIds((current) => {
      const next = new Set(current);
      firstVisibleResourceAncestorIds.forEach((id) => next.add(id));
      return next;
    });
    didRevealFirstResourcePath.current = true;
  }, [firstVisibleResourceAncestorIds, visibleResourceTree.length]);

  useEffect(() => {
    if (!isDeletePending || !trashSnapshotAvailable) {
      return;
    }
    const activeResourceIds = new Set(resources.map((resource) => resource.id));
    const deletionConfirmed = pendingDeletedResourceIds.every(
      (resourceId) => !activeResourceIds.has(resourceId) && trashedResourceIds.has(resourceId),
    );
    if (!deletionConfirmed) {
      return;
    }
    setSelectedResourceId((current) =>
      current && pendingDeletedResourceIds.includes(current) ? null : current,
    );
    setPendingDeletedResourceIds([]);
    setMutationResult({
      kind: "delete",
      resourceIds: pendingDeletedResourceIds,
      status: "succeeded",
    });
    setTrashOpen(true);
  }, [
    isDeletePending,
    pendingDeletedResourceIds,
    resources,
    trashedResourceIds,
    trashSnapshotAvailable,
  ]);

  useEffect(() => {
    if (!isRestorePending || !trashSnapshotAvailable) {
      return;
    }
    const activeResourceIds = new Set(resources.map((resource) => resource.id));
    const restorationConfirmed = pendingRestoredResourceIds.every(
      (resourceId) => activeResourceIds.has(resourceId) && !trashedResourceIds.has(resourceId),
    );
    if (!restorationConfirmed) {
      return;
    }
    setPendingRestoredResourceIds([]);
    setMutationResult({
      kind: "restore",
      resourceIds: pendingRestoredResourceIds,
      status: "succeeded",
    });
  }, [
    isRestorePending,
    pendingRestoredResourceIds,
    resources,
    trashedResourceIds,
    trashSnapshotAvailable,
  ]);

  useEffect(() => {
    if (!selectedResourceId || selectedResourceAncestorIds.length === 0) {
      return;
    }
    setExpandedCollectionIds((current) => {
      const next = new Set(current);
      selectedResourceAncestorIds.forEach((id) => next.add(id));
      return next.size === current.size ? current : next;
    });
  }, [selectedResourceAncestorIds, selectedResourceId]);

  useEffect(() => {
    if (!pendingTreeFocusId) {
      return;
    }
    const treeItems = Array.from(
      treeRef.current?.querySelectorAll<HTMLElement>('[data-resource-tree-item-id]') ?? [],
    );
    const pendingTreeItem = treeItems.find(
      (item) => item.dataset.resourceTreeItemId === pendingTreeFocusId,
    );
    if (pendingTreeItem) {
      // A folder's control is the toggle that opens it; the container around
      // that toggle only carries the folder's name and its state would be
      // announced as a plain group.
      resolveTreeFocusTarget(pendingTreeItem).focus();
    }
    if (pendingTreeItem || !renderedTreeItemIds.includes(pendingTreeFocusId)) {
      setPendingTreeFocusId(null);
    }
  }, [pendingTreeFocusId, renderedTreeItemIds]);

  return {};
}

export type UseResourceSearchEffectsResult = ReturnType<typeof useResourceSearchEffects>;
