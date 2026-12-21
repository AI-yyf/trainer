import { resourceLibraryText as localize } from "../../../lib/i18n/segments/resourcesInlineText";
import {
  flattenLibraryFolders,
  libraryFolderTreeFromResources,
  mergeLibraryFolderTrees,
  normalizeLibraryFolderPath,
} from "../../../lib/libraryFolders";
import type { ResourceRecord } from "../../../lib/types";
import { deletedResourceId } from "../ResourcesTrashPanel";
import {
  buildResourceTree,
  collectionIds,
  collectionLabel,
  filterResourceTree,
  findResourceAncestorCollectionIds,
  findTreeNodeByFolderPath,
  firstResourceAncestorCollectionIds,
  localizeCount,
  normalizeSearchText,
  sourceChain,
  visibleTreeItemIds,
} from "../resourceWorkbenchHelpers";
import type { UseResourceCoreStateResult } from "./useResourceCoreState";
import { useEffect, useMemo, useRef } from "react";

export function useResourceTreeAndSearch(
  core: UseResourceCoreStateResult,
) {
  const {
    activeFolderPath,
    activeTreeItemId,
    anchoredResourceIds,
    canWriteResources,
    deletedResources,
    expandedCollectionIds,
    importMenuRef,
    importMenuTriggerRef,
    initialResourceContextIds,
    isBrowserPreview,
    isImportMenuOpen,
    isStreamFirst,
    language,
    libraryFolders,
    localSearchQuery,
    mutationResult,
    onAnchoredResourceIdsChange,
    onClearSearch,
    onDeleteResources,
    onResourceSelectionChange,
    onSearchQueryChange,
    onSearchResources,
    pendingDeletedResourceIds,
    pendingRestoredResourceIds,
    resourceSearch,
    resources,
    sandboxState,
    searchCollapsedCollectionIds,
    searchRequestState,
    selectedResourceId,
    setActiveFolderPath,
    setDeleteConfirmationResourceIds,
    setIsImportMenuOpen,
    setLocalSearchQuery,
    submittedSearchQuery,
  } = core;
  const effectiveSearchQuery = onSearchQueryChange ? submittedSearchQuery : localSearchQuery;
  const handleSearchQueryChange = (nextQuery: string) => {
    setLocalSearchQuery(nextQuery);
    onSearchQueryChange?.(nextQuery);
  };
  const handleClearSearch = () => {
    setLocalSearchQuery("");
    onSearchQueryChange?.("");
    onClearSearch?.();
  };
  const trimmedQuery = effectiveSearchQuery.trim();
  const normalizedQuery = normalizeSearchText(trimmedQuery);
  const hasSearchQuery = Boolean(normalizedQuery);
  const trashSnapshotAvailable = deletedResources !== undefined;
  const trashedResources = deletedResources ?? [];
  const activeSearchRequestId = searchRequestState.requestId;
  const usesRemoteSearch = !isBrowserPreview || Boolean(onSearchResources);
  const currentServerSearch = useMemo(() => {
    if (
      !usesRemoteSearch ||
      !activeSearchRequestId ||
      !resourceSearch ||
      resourceSearch.requestId !== activeSearchRequestId ||
      normalizeSearchText(resourceSearch.query) !== normalizedQuery
    ) {
      return undefined;
    }
    return resourceSearch;
  }, [activeSearchRequestId, normalizedQuery, resourceSearch, usesRemoteSearch]);

  const visibleResources = useMemo(() => {
    if (!hasSearchQuery) {
      return resources;
    }
    if (usesRemoteSearch) {
      return currentServerSearch?.hits ?? [];
    }
    return resources.filter((resource) =>
      [resource.title, resource.summary, ...sourceChain(resource), ...(resource.qualityFlags ?? [])]
        .map(normalizeSearchText)
        .some((value) => value.includes(normalizedQuery)),
    );
  }, [currentServerSearch, hasSearchQuery, normalizedQuery, resources, usesRemoteSearch]);

  const resourceTreeResources = useMemo(() => {
    if (!hasSearchQuery || !usesRemoteSearch) {
      return resources;
    }
    return currentServerSearch?.hits ?? [];
  }, [currentServerSearch, hasSearchQuery, resources, usesRemoteSearch]);

  const derivedLibraryFolders = useMemo(
    () => libraryFolderTreeFromResources(resources),
    [resources],
  );
  const libraryFolderTree = useMemo(
    () => mergeLibraryFolderTrees(libraryFolders ?? [], derivedLibraryFolders),
    [derivedLibraryFolders, libraryFolders],
  );
  const libraryFolderEntries = useMemo(
    () => flattenLibraryFolders(libraryFolderTree),
    [libraryFolderTree],
  );

  const resourceTree = useMemo(
    () =>
      buildResourceTree(
        resourceTreeResources,
        sandboxState,
        language,
        hasSearchQuery ? [] : libraryFolderTree,
      ),
    [hasSearchQuery, language, libraryFolderTree, resourceTreeResources, sandboxState],
  );

  const selectedResource = useMemo(
    () => resources.find((resource) => resource.id === selectedResourceId),
    [resources, selectedResourceId],
  );
  const selectedResourceContextIds = useMemo(
    () => (selectedResourceId ? [selectedResourceId] : []),
    [selectedResourceId],
  );
  const effectiveAnchoredIds = anchoredResourceIds ?? initialResourceContextIds ?? selectedResourceContextIds;
  const anchoredResources = useMemo(
    () =>
      effectiveAnchoredIds
        .map((id) => resources.find((item) => item.id === id))
        .filter((item): item is ResourceRecord => Boolean(item)),
    [effectiveAnchoredIds, resources],
  );
  const updateAnchoredIds = (nextIds: string[]) => {
    const deduped = Array.from(new Set(nextIds.filter(Boolean)));
    if (onAnchoredResourceIdsChange) {
      onAnchoredResourceIdsChange(deduped);
    } else {
      onResourceSelectionChange?.(deduped, "selection");
    }
  };

  const didSyncInitialSelectionRef = useRef(false);
  useEffect(() => {
    if (isStreamFirst) {
      return;
    }
    if (!didSyncInitialSelectionRef.current) {
      didSyncInitialSelectionRef.current = true;
      if (!selectedResourceId && (initialResourceContextIds?.length ?? 0) > 0) {
        return;
      }
    }
    onResourceSelectionChange?.(selectedResourceContextIds, "selection");
  }, [initialResourceContextIds, isStreamFirst, onResourceSelectionChange, selectedResourceContextIds, selectedResourceId]);

  useEffect(() => {
    if (!isImportMenuOpen) {
      return;
    }
    const closeWhenPointerLeavesMenu = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) {
        return;
      }
      if (
        importMenuRef.current?.contains(event.target) ||
        importMenuTriggerRef.current?.contains(event.target)
      ) {
        return;
      }
      setIsImportMenuOpen(false);
    };
    document.addEventListener("pointerdown", closeWhenPointerLeavesMenu);
    return () => document.removeEventListener("pointerdown", closeWhenPointerLeavesMenu);
  }, [isImportMenuOpen]);

  const trashedResourceIds = useMemo(
    () => new Set(trashedResources.map(deletedResourceId).filter((resourceId): resourceId is string => Boolean(resourceId))),
    [trashedResources],
  );
  const isDeletePending = pendingDeletedResourceIds.length > 0;
  const isRestorePending = pendingRestoredResourceIds.length > 0;

  useEffect(() => {
    if (canWriteResources) {
      return;
    }
    setIsImportMenuOpen(false);
    setDeleteConfirmationResourceIds(null);
  }, [canWriteResources]);
  const deleteActionDisabled =
    !canWriteResources || isBrowserPreview || !onDeleteResources || isDeletePending || isRestorePending;
  const mutationStatus = isDeletePending
    ? { tone: "pending", label: localizeCount(language, "deletePending", pendingDeletedResourceIds.length) }
    : isRestorePending
      ? { tone: "pending", label: localizeCount(language, "restorePending", pendingRestoredResourceIds.length) }
      : mutationResult
        ? {
            tone: mutationResult.status,
            label:
              mutationResult.status === "succeeded"
                ? localizeCount(
                    language,
                    mutationResult.kind === "delete" ? "deleteSucceeded" : "restoreSucceeded",
                    mutationResult.resourceIds.length,
                  )
                : localize(language, "mutationFailed"),
          }
        : undefined;
  const searchFailure = searchRequestState.phase === "failed" ? searchRequestState : undefined;
  const isServerSearchPending =
    hasSearchQuery && usesRemoteSearch && !currentServerSearch && !searchFailure;
  const searchStatus = !hasSearchQuery
    ? undefined
    : !usesRemoteSearch
      ? undefined
      : searchFailure
        ? {
            tone: "failed",
            label: localize(language, "searchFailed"),
          }
        : isServerSearchPending
          ? { tone: "pending", label: localize(language, "searching") }
          : undefined;
  const shouldShowNoMatches =
    hasSearchQuery && !isServerSearchPending && !searchFailure && visibleResources.length === 0;
  const visibleResourceIds = useMemo(
    () => new Set(visibleResources.map((resource) => resource.id)),
    [visibleResources],
  );
  const visibleResourceTree = useMemo(
    () => filterResourceTree(resourceTree, visibleResourceIds),
    [resourceTree, visibleResourceIds],
  );
  const activeFolderNode = useMemo(
    () =>
      !hasSearchQuery && activeFolderPath
        ? findTreeNodeByFolderPath(visibleResourceTree, activeFolderPath)
        : undefined,
    [activeFolderPath, hasSearchQuery, visibleResourceTree],
  );
  const displayedResourceTree = activeFolderNode ? activeFolderNode.children : visibleResourceTree;
  const activeFolderBreadcrumbs = useMemo(() => {
    const normalized = normalizeLibraryFolderPath(activeFolderPath);
    if (!normalized) {
      return [];
    }
    const parts = normalized.split("/");
    return parts.map((name, index) => ({
      name: collectionLabel(name, language),
      path: parts.slice(0, index + 1).join("/"),
    }));
  }, [activeFolderPath, language]);
  useEffect(() => {
    if (activeFolderPath && !hasSearchQuery && !findTreeNodeByFolderPath(resourceTree, activeFolderPath)) {
      setActiveFolderPath("");
    }
  }, [activeFolderPath, hasSearchQuery, resourceTree]);
  const firstRowMarkedRef = useRef(false);
  useEffect(() => {
    if (!firstRowMarkedRef.current && displayedResourceTree.length > 0) {
      firstRowMarkedRef.current = true;
      performance.mark("trainer:resources-first-row");
    }
  }, [displayedResourceTree.length]);

  const selectedResourceAncestorIds = useMemo(
    () =>
      selectedResourceId
        ? findResourceAncestorCollectionIds(resourceTree, selectedResourceId) ?? []
        : [],
    [resourceTree, selectedResourceId],
  );
  const firstVisibleResourceAncestorIds = useMemo(
    () => firstResourceAncestorCollectionIds(visibleResourceTree) ?? [],
    [visibleResourceTree],
  );
  const renderedExpandedCollectionIds = useMemo(() => {
    if (!hasSearchQuery) {
      return expandedCollectionIds;
    }
    return new Set(
      collectionIds(visibleResourceTree).filter((id) => !searchCollapsedCollectionIds.has(id)),
    );
  }, [expandedCollectionIds, hasSearchQuery, searchCollapsedCollectionIds, visibleResourceTree]);
  const renderedTreeItemIds = useMemo(
    () => visibleTreeItemIds(displayedResourceTree, renderedExpandedCollectionIds),
    [displayedResourceTree, renderedExpandedCollectionIds],
  );
  // The tree is one tab stop, so exactly one node carries it: the one the
  // learner last stood on while it is still on screen, otherwise the first
  // node that is. Folders count — a collapsed collection is a node too.
  const resolvedActiveTreeItemId =
    activeTreeItemId && renderedTreeItemIds.includes(activeTreeItemId)
      ? activeTreeItemId
      : renderedTreeItemIds[0] ?? null;

  return {
    activeFolderBreadcrumbs,
    activeFolderNode,
    anchoredResources,
    deleteActionDisabled,
    displayedResourceTree,
    effectiveAnchoredIds,
    effectiveSearchQuery,
    firstVisibleResourceAncestorIds,
    handleClearSearch,
    handleSearchQueryChange,
    hasSearchQuery,
    isDeletePending,
    isRestorePending,
    libraryFolderEntries,
    libraryFolderTree,
    mutationStatus,
    normalizedQuery,
    renderedExpandedCollectionIds,
    renderedTreeItemIds,
    resolvedActiveTreeItemId,
    resourceTree,
    searchStatus,
    selectedResource,
    selectedResourceAncestorIds,
    shouldShowNoMatches,
    trashSnapshotAvailable,
    trashedResourceIds,
    trashedResources,
    trimmedQuery,
    updateAnchoredIds,
    visibleResourceIds,
    visibleResourceTree,
  };
}

export type UseResourceTreeAndSearchResult = ReturnType<typeof useResourceTreeAndSearch>;
