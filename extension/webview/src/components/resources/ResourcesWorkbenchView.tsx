import { memo, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { SystemState, WorkbenchSurfaceButton } from "../common/WorkbenchStateBlocks";
import { templateCopy } from "../../lib/i18n/appUiCopy";
import { coachOrientationTone } from "../../../../../shared/src/coachOrientationGovernance";
import { trainerCommands } from "../../../../../shared/src/commands";
import { resolveResourceOpenTarget } from "../../../../../shared/src/resourceOpen";
import { resolveResourceOrganizationConfirmCopy } from "../../lib/i18n/resourceComposerCopy";
import { useTranslation } from "../../lib/i18n/context";
import { isBrowserSidePanelSurface, postMessage } from "../../lib/vscode";
import { LibraryBoundaryNote, resourceSurfaceCopy } from "./LibraryBoundaryNote";
import { addLibraryFolderPath, flattenLibraryFolders, libraryFolderName, libraryFolderParentPath, libraryFolderTreeFromResources, mergeLibraryFolderTrees, normalizeLibraryFolderPath, removeLibraryFolderPath, renameLibraryFolderPath, type LibraryFolderNode } from "../../lib/libraryFolders";
import type { LibraryMigrationSummary, ResourceRecord } from "../../lib/types";
import { CheckMarkIcon, EditRenameIcon, FolderIcon, LinkIcon, PageIcon, PlusIcon, RefreshIcon, TrashIcon, UploadIcon, XMarkIcon } from "../icons";
import { ResourceCaptureDialog } from "./ResourceCaptureDialog";
import { compactResourceSearchPlaceholder, resourceImportPdfLabel, resourceLibraryText as localize, resourceRowOpenMarkdownNotesLabel, resourceRowOpenPdfReaderLabel, resourceRowOpenPreviewLabel, resourceRowOpenSourceLabel } from "../../lib/i18n/segments/resourcesInlineText";
import { deletedResourceId, ResourcesTrashPanel } from "./ResourcesTrashPanel";
import { type ResourcesWorkbenchViewProps, type ResourceOrganizeInput, type ResourceMutationOutcome, RESOURCE_SEARCH_SCOPE_LABELS, resourceReadOnlyNotice, localizeCount, localizeValue, localizeTemplate, thrownReasonText, readPersistedExpandedCollectionIds, normalizeSearchText, sourceChain, resourceCanStartTraining, type ResourceMutationKind, type ResourceMutationResult, type ResourceSearchRequestState, collectionLabel, buildResourceTree, findTreeNodeByFolderPath, filterResourceTree, findResourceAncestorCollectionIds, firstResourceAncestorCollectionIds, collectionIds, visibleTreeItemIds, formatLibraryResourceTitle, isPdfLibraryResource, resourceCurrentFolderPath, orientationStateLabel, directoryCollectionNodeId } from "./resourceWorkbenchHelpers";
import { selectRenameInputText, ResourceTreeItem } from "./ResourceTreeItem";
import { resolveTreeFocusTarget } from "../../lib/resourceTreeFocus";
import { focusFirstMenuItem, moveMenuItemFocus, resolveMenuTrigger, restoreMenuTriggerFocus } from "../../lib/menuKeyboard";
export type { ResourceCaptureInput, ResourceCaptureFocusOption, ResourceOrganizeInput, ResourceMutationOutcome, ResourceSearchRequest } from "./resourceWorkbenchHelpers";

export const ResourcesWorkbenchView = memo(function ResourcesWorkbenchView({
  language,
  resources,
  resourceSearch,
  deletedResources,
  sandboxState,
  restoreContext,
  isBrowserPreview = false,
  isLiveBrowserPreview = false,
  onSearchResources,
  submittedSearchQuery = "",
  onSearchQueryChange,
  onClearSearch,
  onImportFiles,
  onImportFolder,
  onImportWorkspace,
  onImportToFolder,
  onImportUrl: onImportUrlAction,
  onCaptureResource,
  captureFocusOptions,
  onOrganizeResource,
  onExportResource,
  onMigrateLibrary,
  onListLibraryFolders,
  onCreateLibraryFolder,
  onRenameLibraryFolder,
  onDeleteLibraryFolder,
  onRevealSavedPath,
  onOpenResource,
  onStartTrainingFromResource,
  onOpenTraining,
  onRefreshResources,
  onDeleteResources,
  onRestoreResources,
  onRefreshDeletedResources,
  initialResourceContextIds,
  onResourceSelectionChange,
  onRestoreContextChange,
  resourceWriteAccess,
  deleteUnavailableReason,
  restoreUnavailableReason,
  orientation,
  leftoverNote,
  onOrientationAction,
  onAskCoach,
  onJoinLearning,
  onDebugVisibleFacts,
  organizationConfirm,
  onExpandToEditor,
  expandToEditorLabel,
  anchoredResourceIds,
  onAnchoredResourceIdsChange,
  conversationSlot,
}: ResourcesWorkbenchViewProps) {
  const { t } = useTranslation();
  const treeRef = useRef<HTMLDivElement>(null);
  const deleteConfirmationFocusRef = useRef<HTMLButtonElement>(null);
  const importMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const importMenuRef = useRef<HTMLDivElement>(null);
  const rowMenuRef = useRef<HTMLDivElement>(null);
  const folderRowMenuRef = useRef<HTMLDivElement>(null);
  const rowMenuTriggerRef = useRef<HTMLElement | null>(null);
  const folderRowMenuTriggerRef = useRef<HTMLElement | null>(null);
  const importMenuId = useId();
  const shelfRegionId = useId();
  const rowMoveMenuId = useId();
  const [isImportMenuOpen, setIsImportMenuOpen] = useState(false);
  const [urlImportOpen, setUrlImportOpen] = useState(false);
  const [captureDialogOpen, setCaptureDialogOpen] = useState(false);
  const [captureDialogBusy, setCaptureDialogBusy] = useState(false);
  const [captureDialogMessage, setCaptureDialogMessage] = useState<string | undefined>(undefined);
  const [urlImportValue, setUrlImportValue] = useState("");
  const [urlImportFocusId, setUrlImportFocusId] = useState("");
  const [localSearchQuery, setLocalSearchQuery] = useState(submittedSearchQuery);
  useEffect(() => {
    setLocalSearchQuery(submittedSearchQuery);
  }, [submittedSearchQuery]);
  const [urlImportState, setUrlImportState] = useState<
    {
      phase: "idle" | "busy" | "ok" | "failed";
      message?: string;
      /** Capture succeeded but the download target could not be confirmed. */
      downloadUnconfirmed?: boolean;
      /** A concrete `saved_path` the pipeline reported. */
      savedPath?: string;
      /** Resource the capture landed on, for "open file". */
      resourceId?: string;
    } | undefined
  >(undefined);
  const [exportState, setExportState] = useState<
    { phase: "busy" | "ok" | "failed"; message: string } | undefined
  >(undefined);
  // The Markdown-only migration is a two-step flow: preview, then one
  // confirmation. The view keeps the preview so the confirmation always
  // follows the numbers the learner just read.
  const [migrationState, setMigrationState] = useState<
    | {
        phase: "preview" | "running" | "done" | "failed";
        summary?: LibraryMigrationSummary;
        message?: string;
      }
    | undefined
  >(undefined);
  const [libraryFolders, setLibraryFolders] = useState<LibraryFolderNode[] | undefined>(undefined);
  const [, setLibraryFoldersState] = useState<
    { phase: "idle" | "loading" | "ready" | "failed"; message?: string }
  >({ phase: "idle" });
  const [activeFolderPath, setActiveFolderPath] = useState<string>("");
  const [draggedResourceId, setDraggedResourceId] = useState<string | null>(null);
  const [dropTargetFolderPath, setDropTargetFolderPath] = useState<string | null>(null);
  const [, setExpandedFolderPaths] = useState<string[]>([]);
  const [, setSelectedFolderPath] = useState<string | null>(null);
  const [folderRowMenu, setFolderRowMenu] = useState<{
    folderPath: string;
    label: string;
    x: number;
    y: number;
  } | null>(null);
  const [rowMoveMenuOpen, setRowMoveMenuOpen] = useState(false);
  const [folderPrompt, setFolderPrompt] = useState<
    | {
        mode: "create" | "subfolder" | "rename" | "rename-resource";
        parentPath: string;
        path?: string;
        value: string;
        /** When set, a successful create also moves this resource into the new folder. */
        moveResourceId?: string;
        /** When mode is `rename-resource`, target resource id. */
        resourceId?: string;
      }
    | undefined
  >(undefined);
  const [folderPromptState, setFolderPromptState] = useState<
    { phase: "busy" | "failed"; message: string } | undefined
  >(undefined);
  const [folderDeletePath, setFolderDeletePath] = useState<string | null>(null);
  const [folderDeleteBusy, setFolderDeleteBusy] = useState(false);
  const [folderMutationState, setFolderMutationState] = useState<
    { phase: "ok" | "failed"; message: string } | undefined
  >(undefined);
  const folderListInFlightRef = useRef(false);
  const isStreamFirst = conversationSlot !== undefined;
  const [shelfExpanded, setShelfExpanded] = useState<boolean>(() => Boolean(submittedSearchQuery.trim()));
  const [selectedResourceId, setSelectedResourceId] = useState<string | null>(
    () =>
      restoreContext?.surface === "detail"
        ? restoreContext.resourceId ?? null
        : initialResourceContextIds?.[0] ?? null,
  );
  const [rowMenu, setRowMenu] = useState<{
    resource: ResourceRecord;
    x: number;
    y: number;
  } | null>(null);

  const [deleteConfirmationResourceIds, setDeleteConfirmationResourceIds] = useState<string[] | null>(
    null,
  );
  const [pendingDeletedResourceIds, setPendingDeletedResourceIds] = useState<string[]>([]);
  const [pendingRestoredResourceIds, setPendingRestoredResourceIds] = useState<string[]>([]);
  const [mutationResult, setMutationResult] = useState<ResourceMutationResult | null>(null);
  const [trashOpen, setTrashOpen] = useState(false);
  const [expandedCollectionIds, setExpandedCollectionIds] = useState<Set<string>>(
    readPersistedExpandedCollectionIds,
  );
  const [searchCollapsedCollectionIds, setSearchCollapsedCollectionIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [activeTreeItemId, setActiveTreeItemId] = useState<string | null>(null);
  const [pendingTreeFocusId, setPendingTreeFocusId] = useState<string | null>(null);
  const [searchRequestState, setSearchRequestState] = useState<ResourceSearchRequestState>({
    phase: "idle",
  });
  const [searchRefreshRevision, setSearchRefreshRevision] = useState(0);
  const [searchProjectOnly, setSearchProjectOnly] = useState(false);
  const didRevealFirstResourcePath = useRef(false);
  const searchRequestSequenceRef = useRef(0);
  const indexRefreshInFlightRef = useRef(false);
  const canWriteResources = resourceWriteAccess?.allowed !== false;
  const resourceWriteBlockedReason = !canWriteResources
    ? resourceWriteAccess?.reason?.trim() || resourceReadOnlyNotice(language)
    : undefined;

  const setResourceDetail = (resourceId: string | null) => {
    setSelectedResourceId(resourceId);
    onRestoreContextChange?.(
      resourceId
        ? {
            surface: "detail",
            resourceId,
          }
        : undefined,
    );
  };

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

  /** One click opens the resource in the reader; the reader replaces the list. */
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

  const openUrlImportForm = () => {
    if (!canWriteResources) {
      return;
    }
    setUrlImportState(undefined);
    setUrlImportOpen(true);
  };

  /**
   * The menu's URL action: with a capture lane it opens the paste-and-file form
   * (fetch → clean → Markdown snapshot → index); without one (a fixture
   * preview) it keeps the legacy host prompt. Shadowing the prop keeps the
   * menu's single URL entry point intact for keyboard/name guards.
   */
  const onImportUrl = onCaptureResource ? openUrlImportForm : onImportUrlAction;

  const closeUrlImportForm = () => {
    setUrlImportOpen(false);
    setUrlImportState(undefined);
    setUrlImportValue("");
    setUrlImportFocusId("");
  };

  const submitUrlImport = () => {
    if (!onCaptureResource || urlImportState?.phase === "busy") {
      return;
    }
    const url = urlImportValue.trim();
    if (!/^https?:\/\/\S+$/i.test(url)) {
      setUrlImportState({ phase: "failed", message: localize(language, "addUrlInvalid") });
      return;
    }
    setUrlImportState({
      phase: "busy",
      message: localize(language, "addUrlBusy"),
    });
    void Promise.resolve()
      .then(() =>
        onCaptureResource({
          url,
          focusId: urlImportFocusId || undefined,
          download: false,
        }),
      )
      .then((outcome) => {
        if (outcome.ok) {
          if (outcome.resourceId && activeFolderPath && onOrganizeResource) {
            void Promise.resolve(
              onOrganizeResource(outcome.resourceId, {
                action: "set_group",
                group: activeFolderPath,
              }),
            ).catch(() => undefined);
          }
          const captured = outcome.deduped
            ? localizeValue(language, "addUrlDeduped", outcome.message)
            : localizeValue(language, "addUrlSucceeded", outcome.message);
          setUrlImportState({
            phase: "ok",
            message: captured,
            resourceId: outcome.resourceId,
          });
          setUrlImportValue("");
          setUrlImportFocusId("");
          return;
        }
        setUrlImportState({
          phase: "failed",
          message: outcome.unconfirmed
            ? localize(language, "addUrlUnconfirmed")
            : localizeValue(language, "addUrlFailed", outcome.message),
        });
      })
      .catch((error: unknown) => {
        setUrlImportState({
          phase: "failed",
          message: localizeValue(
            language,
            "addUrlFailed",
            thrownReasonText(error),
          ),
        });
      });
  };

  // ------------------------------------------------------ real library folders
  // Finder logic: `/v1/library/groups` folders merge seamlessly into the single
  // resource tree above, quiet-loading on mount so empty folders and nested
  // subfolders behave natively without a separate folder drawer or blocking error.
  const loadLibraryFolders = (options?: { quiet?: boolean }) => {
    if (!onListLibraryFolders || folderListInFlightRef.current) {
      return;
    }
    const quiet = options?.quiet === true;
    folderListInFlightRef.current = true;
    if (!quiet) {
      setLibraryFoldersState({ phase: "loading" });
    }
    void Promise.resolve()
      .then(() => onListLibraryFolders())
      .then((result) => {
        if (result.ok) {
          setLibraryFolders(result.folders);
          setLibraryFoldersState({ phase: "ready" });
          return;
        }
        if (quiet) {
          setLibraryFoldersState((current) =>
            current.phase === "ready"
              ? current
              : { phase: result.folders.length > 0 ? "ready" : "idle", message: result.message },
          );
          return;
        }
        setLibraryFoldersState({
          phase: result.folders.length > 0 ? "ready" : "failed",
          message: result.message,
        });
      })
      .catch((error: unknown) => {
        if (quiet) {
          return;
        }
        setLibraryFoldersState({ phase: "failed", message: thrownReasonText(error) });
      })
      .finally(() => {
        folderListInFlightRef.current = false;
      });
  };

  useEffect(() => {
    if (
      onListLibraryFolders &&
      libraryFolders === undefined &&
      !folderListInFlightRef.current
    ) {
      loadLibraryFolders({ quiet: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- initial and recovery silent Finder sync
  }, [onListLibraryFolders, libraryFolders, sandboxState?.sandboxRootPath, sandboxState?.rootPath, resources.length]);

  const openFolderCreatePrompt = (
    parentPath = activeFolderPath,
    moveResourceId?: string,
  ) => {
    if (!canWriteResources || !onCreateLibraryFolder) {
      return;
    }
    setFolderPromptState(undefined);
    setFolderPrompt({
      mode: parentPath ? "subfolder" : "create",
      parentPath: normalizeLibraryFolderPath(parentPath),
      value: "",
      moveResourceId,
    });
  };

  const openResourceRenamePrompt = (resource: ResourceRecord) => {
    if (!canWriteResources || !onOrganizeResource) {
      return;
    }
    setFolderPromptState(undefined);
    setFolderPrompt({
      mode: "rename-resource",
      parentPath: "",
      resourceId: resource.id,
      value: resource.title,
    });
  };

  const submitFolderPrompt = () => {
    const prompt = folderPrompt;
    if (!prompt || folderPromptState?.phase === "busy") {
      return;
    }
    if (prompt.mode === "rename-resource") {
      const nextTitle = prompt.value.trim();
      if (!nextTitle) {
        setFolderPromptState({ phase: "failed", message: localize(language, "folderPromptInvalid") });
        return;
      }
      const targetResourceId = prompt.resourceId;
      setPendingTreeFocusId(activeTreeItemId);
      setFolderPrompt(undefined);
      setFolderPromptState(undefined);
      if (targetResourceId) {
        runOrganizeAction({ action: "rename", title: nextTitle }, targetResourceId);
      }
      return;
    }
    const name = prompt.value.trim().replace(/^\/+|\/+$/g, "");
    if (!name || name.includes("..")) {
      setFolderPromptState({ phase: "failed", message: localize(language, "folderPromptInvalid") });
      return;
    }
    const normalizedParent = normalizeLibraryFolderPath(prompt.parentPath);
    const targetPath =
      prompt.mode === "rename"
        ? normalizeLibraryFolderPath(`${libraryFolderParentPath(prompt.path ?? "")}/${name}`)
        : normalizeLibraryFolderPath(`${normalizedParent}/${name}`);
    if (!targetPath) {
      setFolderPromptState({ phase: "failed", message: localize(language, "folderPromptInvalid") });
      return;
    }
    const rename = prompt.mode === "rename";
    if (rename ? !onRenameLibraryFolder : !onCreateLibraryFolder) {
      setFolderPromptState({
        phase: "failed",
        message: localizeValue(
          language,
          "folderFailed",
          localize(language, "foldersUnavailable"),
        ),
      });
      return;
    }
    setFolderPromptState({ phase: "busy", message: localize(language, rename ? "folderRenameBusy" : "folderCreateBusy") });
    const previousFolders = libraryFolders;
    const rollback = () => setLibraryFolders(previousFolders);
    const runFolderWrite = (): Promise<ResourceMutationOutcome> => {
      if (rename) {
        return onRenameLibraryFolder
          ? onRenameLibraryFolder(prompt.path ?? "", targetPath)
          : Promise.resolve({ ok: false, message: "" });
      }
      return onCreateLibraryFolder
        ? onCreateLibraryFolder(targetPath)
        : Promise.resolve({ ok: false, message: "" });
    };
  void Promise.resolve()
    .then(() => runFolderWrite())
    .then((outcome) => {
      if (!outcome.ok) {
        if (outcome.unconfirmed) {
          // The write may still have landed: reconcile with the host instead
          // of leaving a tree the user must refresh by hand.
          loadLibraryFolders({ quiet: true });
        } else {
          rollback();
        }
        setFolderPromptState({
          phase: "failed",
          message: outcome.unconfirmed
            ? localize(language, "folderUnconfirmed")
            : localizeValue(language, "folderFailed", outcome.message),
        });
        return;
      }
        // Immediate, local application: the folder is in the tree before any
        // refresh — a refresh only confirms the same fact.
        setLibraryFolders((current) =>
          prompt.mode === "rename"
            ? renameLibraryFolderPath(current ?? libraryFolderTree, prompt.path ?? "", targetPath)
            : addLibraryFolderPath(current ?? libraryFolderTree, targetPath),
        );
        if (prompt.mode === "rename") {
          setSelectedFolderPath(targetPath);
          setActiveFolderPath((current) =>
            current === prompt.path || current.startsWith(`${prompt.path}/`)
              ? `${targetPath}${current.slice((prompt.path ?? "").length)}`
              : current,
          );
          setExpandedFolderPaths((current) =>
            current.map((path) =>
              path === prompt.path || path.startsWith(`${prompt.path}/`)
                ? `${targetPath}${path.slice((prompt.path ?? "").length)}`
                : path,
            ),
          );
          const sourcePrefix = `collection:directory:${(prompt.path ?? "")
            .split("/")
            .map((segment) => encodeURIComponent(segment))
            .join("/")}`;
          const targetPrefix = `collection:directory:${targetPath
            .split("/")
            .map((segment) => encodeURIComponent(segment))
            .join("/")}`;
          setExpandedCollectionIds((current) => {
            const next = new Set<string>();
            for (const id of current) {
              if (id === sourcePrefix || id.startsWith(`${sourcePrefix}/`)) {
                next.add(`${targetPrefix}${id.slice(sourcePrefix.length)}`);
              } else {
                next.add(id);
              }
            }
            return next;
          });
        } else {
          setSelectedFolderPath(targetPath);
          if (normalizedParent) {
            setExpandedFolderPaths((current) =>
              current.includes(normalizedParent) ? current : [...current, normalizedParent],
            );
            setExpandedCollectionIds((current) => {
              const parentNode = findTreeNodeByFolderPath(resourceTree, normalizedParent);
              if (!parentNode) {
                return current;
              }
              const next = new Set(current);
              next.add(parentNode.id);
              return next;
            });
          }
        }
        setFolderMutationState({
          phase: "ok",
          message: localizeValue(
            language,
            prompt.mode === "rename" ? "folderRenamed" : "folderCreated",
            targetPath,
          ),
        });
        setPendingTreeFocusId(directoryCollectionNodeId(targetPath));
        setFolderPrompt(undefined);
        setFolderPromptState(undefined);
        if (prompt.mode === "rename") {
          // A rename moves the resources inside the folder: refresh through the
          // Library's existing index action so their paths follow, and confirm
          // the folder listing in the background.
          refreshResources();
          loadLibraryFolders({ quiet: true });
        }
        if (prompt.moveResourceId) {
          runOrganizeAction({ action: "set_group", group: targetPath }, prompt.moveResourceId);
        }
      })
      .catch((error: unknown) => {
        rollback();
        setFolderPromptState({
          phase: "failed",
          message: localizeValue(language, "folderFailed", thrownReasonText(error)),
        });
      });
  };

  const openFolderRenamePrompt = (folderPath: string) => {
    if (!canWriteResources || !onRenameLibraryFolder) {
      return;
    }
    const normalized = normalizeLibraryFolderPath(folderPath);
    if (!normalized) {
      return;
    }
    setSelectedFolderPath(normalized);
    setFolderPromptState(undefined);
    setFolderPrompt({
      mode: "rename",
      parentPath: libraryFolderParentPath(normalized),
      path: normalized,
      value: libraryFolderName(normalized) || normalized,
    });
  };

  const requestFolderDelete = (path: string) => {
    if (!canWriteResources || !onDeleteLibraryFolder) {
      return;
    }
    setFolderDeletePath(path);
  };

  const confirmFolderDelete = () => {
    const path = folderDeletePath;
    if (!path || !onDeleteLibraryFolder || folderDeleteBusy) {
      return;
    }
    setFolderDeleteBusy(true);
    void Promise.resolve()
      .then(() => onDeleteLibraryFolder(path))
      .then((outcome) => {
        if (!outcome.ok) {
          setFolderMutationState({
            phase: "failed",
            message: outcome.unconfirmed
              ? localize(language, "folderUnconfirmed")
              : localizeValue(language, "folderFailed", outcome.message),
          });
          return;
        }
        // Trash semantics: the folder (and the resources inside it) left the
        // library; the local tree drops the subtree immediately and the
        // existing index refresh brings the moved records into the snapshot.
        setLibraryFolders((current) => removeLibraryFolderPath(current ?? libraryFolderTree, path));
        setSelectedFolderPath((current) => (current === path ? null : current));
        setActiveFolderPath((current) =>
          current === path || current.startsWith(`${path}/`)
            ? libraryFolderParentPath(path)
            : current,
        );
        setExpandedFolderPaths((current) => current.filter((entry) => entry !== path));
        setFolderMutationState({
          phase: "ok",
          message: localizeValue(language, "folderDeleted", path),
        });
        setFolderDeletePath(null);
        onRefreshDeletedResources?.();
        loadLibraryFolders({ quiet: true });
      })
      .catch((error: unknown) => {
        setFolderMutationState({
          phase: "failed",
          message: localizeValue(language, "folderFailed", thrownReasonText(error)),
        });
      })
      .finally(() => {
        setFolderDeleteBusy(false);
      });
  };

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

  const migrationBusy = migrationState?.phase === "running";
  const migrationSummaryText = (summary?: LibraryMigrationSummary) =>
    localizeTemplate(language, "migrateLibrarySummary", {
      resources: String(summary?.resources ?? 0),
      originals: String(summary?.originals_to_delete ?? 0),
      records: String(summary?.records_to_mark ?? 0),
      // Originals without a canonical Markdown behind them are kept: the
      // preview says so instead of promising a deletion it will not do.
      kept: String(summary?.originals_kept ?? 0),
    });
  const previewLibraryMigration = () => {
    if (!onMigrateLibrary || migrationBusy) {
      return;
    }
    setMigrationState({ phase: "running" });
    void Promise.resolve()
      .then(() => onMigrateLibrary({ dryRun: true, confirm: false }))
      .then((answer) => {
        if (answer.unconfirmed) {
          setMigrationState({
            phase: "failed",
            message: localize(language, "migrateLibraryUnconfirmed"),
          });
          return;
        }
        if (!answer.ok) {
          setMigrationState({
            phase: "failed",
            message: answer.message || localize(language, "migrateLibraryUnconfirmed"),
          });
          return;
        }
        setMigrationState({ phase: "preview", summary: answer.summary });
      })
      .catch(() => {
        setMigrationState({
          phase: "failed",
          message: localize(language, "migrateLibraryUnconfirmed"),
        });
      });
  };
  const confirmLibraryMigration = () => {
    if (!onMigrateLibrary || migrationBusy) {
      return;
    }
    setMigrationState({ phase: "running", summary: migrationState?.summary });
    void Promise.resolve()
      .then(() => onMigrateLibrary({ dryRun: false, confirm: true }))
      .then((answer) => {
        if (answer.unconfirmed) {
          setMigrationState({
            phase: "failed",
            message: localize(language, "migrateLibraryUnconfirmed"),
          });
          return;
        }
        if (!answer.ok) {
          setMigrationState({
            phase: "failed",
            message: answer.message || localize(language, "migrateLibraryUnconfirmed"),
          });
          return;
        }
        const summary = answer.summary;
        const failures = summary?.failures?.length ?? 0;
        setMigrationState({
          phase: "done",
          summary,
          message: failures > 0
            ? localizeTemplate(language, "migrateLibraryFailed", { n: String(failures) })
            : localizeTemplate(language, "migrateLibraryDone", {
                originals: String(summary?.originals_to_delete ?? 0),
                records: String(summary?.records_to_mark ?? 0),
              }),
        });
      })
      .catch(() => {
        setMigrationState({
          phase: "failed",
          message: localize(language, "migrateLibraryUnconfirmed"),
        });
      });
  };
  const cancelLibraryMigration = () => {
    setMigrationState(undefined);
  };

  const exportSelectedResource = (
    resourceId: string,
    title?: string,
    format: "markdown" | "pdf" = "markdown",
  ) => {
    if (!onExportResource || exportState?.phase === "busy") {
      return;
    }
    setExportState({ phase: "busy", message: localize(language, "exportBusy") });
    void Promise.resolve()
      .then(() => onExportResource(resourceId, format))
      .then((outcome) => {
        setExportState({
          phase: outcome.ok ? "ok" : "failed",
          message: outcome.ok
            ? outcome.requested
              ? outcome.message ||
                localizeValue(
                  language,
                  "exportRequested",
                  title ?? selectedResource?.title ?? resourceId,
                )
              : localizeValue(language, "exportSucceeded", outcome.message)
            : localizeValue(language, "exportFailed", outcome.message),
        });
      })
      .catch((error: unknown) => {
        setExportState({
          phase: "failed",
          message: localizeValue(
            language,
            "exportFailed",
            thrownReasonText(error),
          ),
        });
      });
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

  return (
    <section
      className={`workbench-pane resources-pane resources-pane--library resources-knowledge resources-knowledge--workspace-tree${isStreamFirst ? ` resources-pane--stream-first ${shelfOpen ? "is-shelf-open" : "is-shelf-collapsed"}` : ""}`}
      data-resource-library-container="true"
      aria-label={localize(language, "title")}
      data-resources-leftover-not-live={leftoverStoredNote ? "true" : undefined}
    >
      <div className="workbench-pane__heading resources-knowledge__heading sr-only">
        <h2>{localize(language, "title")}</h2>
      </div>
      {/* The orientation card owns the only import CTA on an empty library, so
          the search/expand toolbar would be dead chrome until content exists. */}
      <section className="template-library" data-template="Library" data-resource-library-shell="true"><div>{omitLeftoverLibrary ? null : (
      <div className="resources-source-shelf">
      <div className="resources-knowledge__toolbar">
        <div className="resources-knowledge__search">
          <input
            type="search"
            className="resources-knowledge__search-input"
            data-resource-search-input="true"
            value={effectiveSearchQuery}
            onChange={(event) => handleSearchQueryChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && effectiveSearchQuery) {
                event.preventDefault();
                handleClearSearch();
              }
            }}
            placeholder={compactResourceSearchPlaceholder[language]}
            aria-label={localize(language, "searchPlaceholder")}
          />
          {hasSearchQuery ? (
            <button
              type="button"
              className="template-back resources-knowledge__search-clear"
              data-clear-resource-search
              onClick={handleClearSearch}
              title={localize(language, "searchPlaceholder")}
            >
              <span className="sr-only">{trimmedQuery}</span>
              <span aria-hidden="true">×</span>
            </button>
          ) : null}
        </div>
        <div className="resources-knowledge__actions" aria-label={localize(language, "title")}>
          <button
            type="button"
            className={`button button--ghost button--compact resources-shelf-scope${searchProjectOnly ? " is-active" : ""}`}
            data-resource-search-scope={searchProjectOnly ? "project" : "all"}
            aria-pressed={searchProjectOnly}
            title={(RESOURCE_SEARCH_SCOPE_LABELS[language] ?? RESOURCE_SEARCH_SCOPE_LABELS["en-US"]).title}
            onClick={() => setSearchProjectOnly((current) => !current)}
          >
            <span>
              {searchProjectOnly
                ? (RESOURCE_SEARCH_SCOPE_LABELS[language] ?? RESOURCE_SEARCH_SCOPE_LABELS["en-US"]).project
                : (RESOURCE_SEARCH_SCOPE_LABELS[language] ?? RESOURCE_SEARCH_SCOPE_LABELS["en-US"]).all}
            </span>
          </button>
          {isStreamFirst && resources.length > 0 ? (
            <button
              type="button"
              className={`button button--ghost button--compact resources-shelf-toggle${shelfOpen ? " is-open" : ""}`}
              data-resources-shelf-toggle="true"
              aria-expanded={shelfOpen}
              aria-controls={shelfRegionId}
              onClick={() => setShelfExpanded((open) => !open)}
            >
              <span>{isZhLocale ? `目录 (${resources.length})` : `Files (${resources.length})`}</span>
              <span aria-hidden="true">{shelfOpen ? "▴" : "▾"}</span>
            </button>
          ) : null}
          {/* One primary action per viewport: when the empty-state orientation
              card already carries the import CTA, the toolbar repeats it. */}
          {orientationOwnsImportCta ? null : (
          <div className="resources-knowledge__import-menu-wrap">
            <button
              ref={importMenuTriggerRef}
              className={`button ${orientationCanAct ? "button--ghost" : "button--accent"} button--compact resources-knowledge__add-resource resources-knowledge__add-resource--icon${canWriteResources && isImportMenuOpen ? " is-open" : ""}`}
              type="button"
              aria-haspopup="menu"
              aria-expanded={canWriteResources && isImportMenuOpen}
              aria-controls={canWriteResources && isImportMenuOpen ? importMenuId : undefined}
              disabled={!canWriteResources}
              aria-label={localize(language, "addResource")}
              title={resourceWriteBlockedReason ?? localize(language, "addResource")}
              onClick={toggleImportMenu}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  openImportMenu(true);
                } else if (event.key === "Escape" && isImportMenuOpen) {
                  event.preventDefault();
                  closeImportMenu();
                }
              }}
            >
              <PlusIcon size={14} aria-hidden="true" />
            </button>
          </div>
          )}
          {!orientationOwnsImportCta && canWriteResources && onCreateLibraryFolder ? (
            <button
              className="button button--ghost button--compact resources-knowledge__new-folder"
              type="button"
              aria-label={localize(language, "foldersNew")}
              title={localize(language, "foldersNew")}
              onClick={() => {
                if (isStreamFirst) {
                  setShelfExpanded(true);
                }
                openFolderCreatePrompt(activeFolderPath);
              }}
            >
              <FolderIcon size={14} aria-hidden="true" />
            </button>
          ) : null}
          {onExpandToEditor && expandToEditorLabel ? (
            <WorkbenchSurfaceButton
              mode="expand"
              label={expandToEditorLabel}
              onClick={onExpandToEditor}
            />
          ) : null}
        </div>
      </div>
      {isStreamFirst && anchoredResources.length > 0 ? (
        <div className="resources-source-shelf__bar" data-resources-shelf-bar="true">
          <div className="resources-anchored-chips" role="list" aria-label={isZhLocale ? "已锁定资料" : "Anchored sources"}>
            {anchoredResources.map((item) => (
              <span key={item.id} className="resources-anchored-chip" role="listitem">
                <span className="resources-anchored-chip__label" title={item.title}>{formatLibraryResourceTitle(item)}</span>
                <button type="button" className="resources-anchored-chip__remove" aria-label={`${isZhLocale ? "移除" : "Remove"} ${item.title}`} onClick={() => updateAnchoredIds(effectiveAnchoredIds.filter((id) => id !== item.id))}>
                  <XMarkIcon size={12} aria-hidden="true" />
                </button>
              </span>
            ))}
          </div>
        </div>
      ) : null}
      <LibraryBoundaryNote language={language} />
      </div>
      )}</div><div>

      {migrationState ? (
        <section
          className="resources-knowledge__migration"
          aria-label={localize(language, "migrateLibraryTitle")}
          data-library-migration={migrationState.phase}
        >
          <strong>{localize(language, "migrateLibraryTitle")}</strong>
          {migrationState.phase === "running" ? (
            <p className="resources-knowledge__migration-note">{localize(language, "migrateLibraryRunning")}</p>
          ) : (
            <p className="resources-knowledge__migration-summary">
              {migrationSummaryText(migrationState.summary)}
            </p>
          )}
          <p className="resources-knowledge__migration-note">
            {localize(language, "migrateLibraryBackupNote")}
          </p>
          {migrationState.message ? (
            <p className="resources-knowledge__migration-message" role="status">
              {migrationState.message}
            </p>
          ) : null}
          {migrationState.phase === "preview" ? (
            <div className="resources-knowledge__migration-actions">
              <button
                className="button button--accent button--compact"
                type="button"
                onClick={confirmLibraryMigration}
                disabled={migrationBusy}
              >
                {localize(language, "migrateLibraryConfirm")}
              </button>
              <button
                className="button button--ghost button--compact"
                type="button"
                onClick={cancelLibraryMigration}
              >
                {localize(language, "migrateLibraryCancel")}
              </button>
            </div>
          ) : null}
        </section>
      ) : null}

      {leftoverStoredNote ? (
        <p
          className="sr-only"
          data-resources-leftover-note="true"
          role="status"
          aria-live="polite"
        >
          {leftoverStoredNote}
        </p>
      ) : null}

      {orientationState && (orientation?.state === "needs_setup" || orientationTone === "blocker" || (!canWriteResources && resources.length === 0)) ? (
        <SystemState kind={orientation?.state === "needs_setup" ? "empty" : orientationTone === "blocker" ? "recoverable-error" : "read-only"}
          title={orientationState}
          // Binding a learning folder names its own reason; the empty-library text would hide it.
          detail={orientation?.state === "needs_setup" && orientation.primaryAction !== "bind_learning_folder"
            ? localize(language, "emptyBody")
            : orientation?.why}
          // While the workspace is not admitted the binding step is the one action, whatever the
          // write flag says: the toolbar import cannot succeed until the step is done.
          action={orientation && orientationCanAct && (orientation.primaryAction === "bind_learning_folder" || !(orientation.state === "needs_setup" && canWriteResources))
            ? { label: orientation.primaryActionLabel, onClick: () => onOrientationAction?.(orientation.primaryAction) }
            : undefined} />
      ) : null}

      {isImportMenuOpen && canWriteResources ? (
        <div
          ref={importMenuRef}
          id={importMenuId}
          className="resources-knowledge__import-menu menu-list is-compact"
          role="menu"
          aria-label={localize(language, "addResource")}
          onKeyDown={handleImportMenuKeyDown}
        >
          {isBrowserSidePanelSurface() ? (
            <button
              className="menu-list__item"
              type="button"
              role="menuitem"
              data-testid="resources-import-current-page"
              onClick={() => {
                closeImportMenu();
                postMessage({ type: "command/execute", payload: { commandId: "trainer.browserCapture.captureActiveTab" } });
              }}
            >
              <span className="menu-list__icon" aria-hidden="true"><PageIcon size={14} /></span>
              <span className="menu-list__body"><strong>{resourceSurfaceCopy(language).captureActiveTab}</strong></span>
            </button>
          ) : (
            <>
              {onImportWorkspace ? (
                <button className="menu-list__item" type="button" role="menuitem" onClick={() => runImportAction(onImportWorkspace)}>
                  <span className="menu-list__icon" aria-hidden="true"><FolderIcon size={14} /></span>
                  <span className="menu-list__body"><strong>{localize(language, "importWorkspace")}</strong></span>
                </button>
              ) : null}
              <button
                className="menu-list__item"
                type="button"
                role="menuitem"
                data-import-pdf-entry="true"
                onClick={() => {
                  closeImportMenu();
                  if (!canWriteResources) return;
                  postMessage({
                    type: "command/execute",
                    payload: { commandId: trainerCommands.uploadResource, payload: { mode: "pdf", ...(activeFolderPath ? { targetFolder: activeFolderPath } : {}) } },
                  });
                }}
              >
                <span className="menu-list__icon" aria-hidden="true"><PageIcon size={14} /></span>
                <span className="menu-list__body"><strong>{resourceImportPdfLabel[language]}</strong></span>
              </button>
              <button
                className="menu-list__item"
                type="button"
                role="menuitem"
                onClick={() => runImportAction(onImportFiles)}
              >
                <span className="menu-list__icon" aria-hidden="true">
                  <UploadIcon size={14} />
                </span>
                <span className="menu-list__body">
                  <strong>{t("addFiles")}</strong>
                </span>
              </button>
              <button
                className="menu-list__item"
                type="button"
                role="menuitem"
                onClick={() => runImportAction(onImportFolder)}
              >
                <span className="menu-list__icon" aria-hidden="true">
                  <FolderIcon size={14} />
                </span>
                <span className="menu-list__body">
                  <strong>{t("addFolder")}</strong>
                </span>
              </button>
            </>
          )}
          <button
            className="menu-list__item"
            type="button"
            role="menuitem"
            onClick={() => runImportAction(onImportUrl)}
            disabled={isBrowserPreview && !isLiveBrowserPreview}
            aria-label={
              isBrowserPreview && !isLiveBrowserPreview
                ? localize(language, "browserPreviewMutationNotice")
                : localize(language, "captureWebSnapshot")
            }
            title={
              isBrowserPreview && !isLiveBrowserPreview
                ? localize(language, "browserPreviewMutationNotice")
                : localize(language, "captureWebSnapshot")
            }
          >
            <span className="menu-list__icon" aria-hidden="true">
              <LinkIcon size={14} />
            </span>
            <span className="menu-list__body">
              <strong>{localize(language, "captureWebSnapshot")}</strong>
            </span>
          </button>
          <button
            className="menu-list__item"
            type="button"
            role="menuitem"
            data-capture-entry="true"
            onClick={() => {
              closeImportMenu();
              setCaptureDialogMessage(undefined);
              setCaptureDialogOpen(true);
            }}
          >
            <span className="menu-list__icon" aria-hidden="true">
              <PlusIcon size={14} />
            </span>
            <span className="menu-list__body">
              <strong>{localize(language, "captureToLibrary")}</strong>
            </span>
          </button>
          {(canWriteResources && onCreateLibraryFolder) || onMigrateLibrary ? (
            <div className="resources-import-menu__divider" role="separator" />
          ) : null}
          {canWriteResources && onCreateLibraryFolder ? (
            <button
              className="menu-list__item"
              type="button"
              role="menuitem"
              onClick={() => {
                closeImportMenu();
                openFolderCreatePrompt(activeFolderPath);
              }}
            >
              <span className="menu-list__icon" aria-hidden="true">
                <FolderIcon size={14} />
              </span>
              <span className="menu-list__body">
                <strong>{localize(language, "foldersNew")}</strong>
              </span>
            </button>
          ) : null}
          {onMigrateLibrary ? (
            <button
              className="menu-list__item"
              type="button"
              role="menuitem"
              data-migrate-entry="true"
              onClick={() => {
                closeImportMenu();
                setMigrationState(undefined);
                previewLibraryMigration();
              }}
            >
              <span className="menu-list__icon" aria-hidden="true">
                <RefreshIcon size={14} />
              </span>
              <span className="menu-list__body">
                <strong>{localize(language, "migrateLibrary")}</strong>
              </span>
            </button>
          ) : null}
        </div>
      ) : null}

      {captureDialogOpen && onCaptureResource && canWriteResources ? (
        <ResourceCaptureDialog
          language={language}
          knowledgeBases={libraryFolders ?? []}
          busy={captureDialogBusy}
          message={captureDialogMessage}
          onClose={() => {
            if (!captureDialogBusy) {
              setCaptureDialogOpen(false);
              setCaptureDialogMessage(undefined);
            }
          }}
          onSubmit={async (request) => {
            setCaptureDialogBusy(true);
            setCaptureDialogMessage(undefined);
            try {
              const outcome = await onCaptureResource({
                url: request.url,
                kind: request.kind,
                title: request.title,
                download: request.download,
                targetDir: request.targetDir || undefined,
              });
              if (outcome.ok) {
                setCaptureDialogOpen(false);
                setCaptureDialogMessage(undefined);
                return;
              }
              setCaptureDialogMessage(outcome.message || undefined);
            } finally {
              setCaptureDialogBusy(false);
            }
          }}
        />
      ) : null}

      {urlImportOpen && onCaptureResource && canWriteResources ? (
        <form
          className="resources-knowledge__url-import"
          role="group"
          aria-label={localize(language, "addUrlTitle")}
          onSubmit={(event) => {
            event.preventDefault();
            submitUrlImport();
          }}
        >
          <label className="resources-knowledge__url-import-field">
            <span>{localize(language, "addUrlTitle")}</span>
            <input
              type="url"
              inputMode="url"
              autoFocus
              value={urlImportValue}
              onChange={(event) => setUrlImportValue(event.target.value)}
              placeholder={localize(language, "addUrlPlaceholder")}
              aria-label={localize(language, "addUrlPlaceholder")}
              disabled={urlImportState?.phase === "busy"}
            />
          </label>
          {captureFocusOptions && captureFocusOptions.length > 0 ? (
            <label className="resources-knowledge__url-import-field">
              <span>{localize(language, "addUrlFocusLabel")}</span>
              <select
                value={urlImportFocusId}
                onChange={(event) => setUrlImportFocusId(event.target.value)}
                aria-label={localize(language, "addUrlFocusLabel")}
                disabled={urlImportState?.phase === "busy"}
              >
                <option value="">{localize(language, "addUrlFocusNone")}</option>
                {captureFocusOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <div className="resources-knowledge__url-import-actions">
            <button
              className="button button--accent button--compact"
              type="submit"
              disabled={urlImportState?.phase === "busy" || !urlImportValue.trim()}
              aria-busy={urlImportState?.phase === "busy"}
            >
              {localize(language, "addUrlSubmit")}
            </button>
            <button
              className="button button--ghost button--compact"
              type="button"
              onClick={closeUrlImportForm}
              disabled={urlImportState?.phase === "busy"}
            >
              {t("cancel")}
            </button>
            {urlImportState?.message ? (
              <span
                className="resources-knowledge__url-import-status"
                data-url-import-phase={urlImportState.phase}
                role="status"
                aria-live="polite"
              >
                {urlImportState.phase === "busy" ? (
                  <span className="trainer-spinner" aria-hidden="true" />
                ) : null}
                {urlImportState.message}
                {/* A requested download with no reported path states that
                    honestly instead of pointing at a guess. */}
                {urlImportState.downloadUnconfirmed ? (
                  <em className="resources-knowledge__url-import-note">
                    {localize(language, "addUrlDownloadPending")}
                  </em>
                ) : null}
              </span>
            ) : null}
            {/* A confirmed download offers the host's existing open/reveal
                actions outside the live region, so the status stays text. */}
            {urlImportState?.savedPath ? (
              <>
                {urlImportState.resourceId && onOpenResource ? (
                  <button
                    className="button button--ghost button--compact"
                    type="button"
                    onClick={() => onOpenResource(urlImportState.resourceId!)}
                  >
                    {localize(language, "addUrlOpenFile")}
                  </button>
                ) : null}
                {onRevealSavedPath ? (
                  <button
                    className="button button--ghost button--compact"
                    type="button"
                    onClick={() => onRevealSavedPath(urlImportState.savedPath!)}
                  >
                    {localize(language, "addUrlRevealFile")}
                  </button>
                ) : null}
              </>
            ) : null}
          </div>
        </form>
      ) : null}

      {searchStatus ? <SystemState kind={searchStatus.tone === "failed" ? "recoverable-error" : searchStatus.tone === "pending" ? "processing" : "information"} title={searchStatus.label} /> : null}

      {organizationConfirm ? (
        <div
          className="resources-knowledge__organization-confirmation"
          role="group"
          aria-labelledby="resources-organization-confirmation-message"
        >
          {(() => {
            const organizationCopy = resolveResourceOrganizationConfirmCopy(language);
            const message =
              typeof organizationConfirm.operationCount === "number" &&
              organizationConfirm.operationCount > 0
                ? organizationCopy.messageWithCount.replace(
                    "{count}",
                    String(organizationConfirm.operationCount),
                  )
                : organizationCopy.message;
            return (
              <>
                <span id="resources-organization-confirmation-message">{message}</span>
                <div className="resources-knowledge__organization-confirmation-actions">
                  <button
                    className="button button--compact"
                    type="button"
                    aria-label={organizationCopy.cancel}
                    onClick={organizationConfirm.onCancel}
                  >
                    <span>{organizationCopy.cancel}</span>
                  </button>
                  <button
                    className="button button--primary button--compact resources-knowledge__confirm-organization-action"
                    type="button"
                    autoFocus
                    aria-label={organizationCopy.confirm}
                    onClick={organizationConfirm.onConfirm}
                  >
                    <span>{organizationCopy.confirm}</span>
                  </button>
                </div>
              </>
            );
          })()}
        </div>
      ) : null}

      {mutationStatus ? <SystemState kind={mutationStatus.tone === "failed" ? "recoverable-error" : mutationStatus.tone === "pending" ? "processing" : "success"} title={mutationStatus.label}
        action={mutationStatus.tone === "failed" && onRefreshDeletedResources ? { label: localize(language, "refreshTrash"), onClick: onRefreshDeletedResources } : undefined} /> : null}

      {omitLeftoverLibrary ? null : (
      <div className="resources-library-shell" id={shelfRegionId} hidden={!shelfOpen}>
      {!hasSearchQuery && activeFolderPath ? (
        <nav className="resources-finder-bar" aria-label={localize(language, "finderRoot")}>
          <div className="resources-finder-bar__crumbs">
            <button
              className="resources-finder-bar__back"
              type="button"
              aria-label={localize(language, "finderBack")}
              title={localize(language, "finderBack")}
              onClick={() => setActiveFolderPath(libraryFolderParentPath(activeFolderPath))}
            >
              ‹
            </button>
            <button
              className={`resources-finder-crumb${dropTargetFolderPath === "" ? " is-drop-target" : ""}`}
              type="button"
              onClick={() => setActiveFolderPath("")}
              onDragOver={(event) => handleFolderDragOver("", event)}
              onDragLeave={() => handleFolderDragLeave("")}
              onDrop={(event) => handleFolderDrop("", event)}
            >
              {localize(language, "finderRoot")}
            </button>
            {activeFolderBreadcrumbs.map((crumb, index) => {
              const isCurrent = index === activeFolderBreadcrumbs.length - 1;
              const isRenamingCurrent =
                isCurrent &&
                folderPrompt?.mode === "rename" &&
                folderPrompt.path === crumb.path;
              return (
                <span key={crumb.path} className="resources-finder-crumb-group">
                  <span className="resources-finder-sep" aria-hidden="true">/</span>
                  {isRenamingCurrent ? (
                    <form
                      className="resources-inline-rename"
                      data-inline-rename="breadcrumb"
                      onSubmit={(event) => {
                        event.preventDefault();
                        submitFolderPrompt();
                      }}
                      onKeyDown={(event) => {
                        if (!event.nativeEvent.isComposing && event.keyCode !== 229 && event.key === "Escape") {
                          event.preventDefault();
                          setFolderPrompt(undefined);
                          setFolderPromptState(undefined);
                        }
                      }}
                    >
                      <input
                        type="text"
                        className="resources-inline-rename__input"
                        autoFocus
                        value={folderPrompt.value}
                        aria-label={localize(language, "folderNamePlaceholder")}
                        disabled={folderPromptState?.phase === "busy"}
                        onFocus={(event) => selectRenameInputText(event.currentTarget, false)}
                        onChange={(event) =>
                          setFolderPrompt((current) =>
                            current ? { ...current, value: event.target.value } : current,
                          )
                        }
                      />
                      <button
                        type="submit"
                        className="resources-inline-rename__btn resources-inline-rename__btn--confirm"
                        aria-label={localize(language, "folderRenameConfirm")}
                        disabled={folderPromptState?.phase === "busy" || !folderPrompt.value.trim()}
                      >
                        <CheckMarkIcon size={12} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="resources-inline-rename__btn"
                        aria-label={t("cancel")}
                        onClick={() => {
                          setFolderPrompt(undefined);
                          setFolderPromptState(undefined);
                        }}
                        disabled={folderPromptState?.phase === "busy"}
                      >
                        <XMarkIcon size={12} aria-hidden="true" />
                      </button>
                    </form>
                  ) : (
                    <button
                      className={`resources-finder-crumb${isCurrent ? " is-current" : ""}${dropTargetFolderPath === crumb.path ? " is-drop-target" : ""}`}
                      type="button"
                      onClick={() => setActiveFolderPath(crumb.path)}
                      onDoubleClick={
                        isCurrent && canWriteResources && onRenameLibraryFolder
                          ? () => openFolderRenamePrompt(crumb.path)
                          : undefined
                      }
                      onDragOver={(event) => handleFolderDragOver(crumb.path, event)}
                      onDragLeave={() => handleFolderDragLeave(crumb.path)}
                      onDrop={(event) => handleFolderDrop(crumb.path, event)}
                    >
                      {crumb.name}
                    </button>
                  )}
                </span>
              );
            })}
          </div>
          <div className="resources-finder-bar__actions">
            {canWriteResources && onRenameLibraryFolder ? (
              <button
                className="resources-finder-bar__action"
                type="button"
                data-finder-rename-current="true"
                aria-label={`${localize(language, "folderRenameAction")}: ${activeFolderPath}`}
                title={localize(language, "folderRenameAction")}
                onClick={() => openFolderRenamePrompt(activeFolderPath)}
              >
                <EditRenameIcon size={12} aria-hidden="true" />
              </button>
            ) : null}
            {canWriteResources && onCreateLibraryFolder ? (
              <button
                className="resources-finder-bar__add-folder"
                type="button"
                aria-label={localize(language, "folderSubfolderAction")}
                title={localize(language, "folderSubfolderAction")}
                onClick={() => openFolderCreatePrompt(activeFolderPath)}
              >
                <PlusIcon size={12} aria-hidden="true" />
              </button>
            ) : null}
            {canWriteResources && onImportToFolder ? (
              <button
                className="resources-finder-bar__action"
                type="button"
                data-finder-add-files-current="true"
                aria-label={t("addFiles")}
                title={t("addFiles")}
                onClick={() => onImportToFolder("files", activeFolderPath)}
              >
                <UploadIcon size={12} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </nav>
      ) : null}
      {!folderPrompt ||
      (folderPrompt.mode !== "create" &&
        folderPrompt.mode !== "subfolder" &&
        (folderPrompt.mode !== "rename" ||
          folderPrompt.path === activeFolderPath ||
          Boolean(findTreeNodeByFolderPath(displayedResourceTree, folderPrompt.path ?? ""))) &&
        (folderPrompt.mode !== "rename-resource" ||
          visibleResourceIds.has(folderPrompt.resourceId ?? "")))
        ? folderPrompt && folderPromptState?.message
          ? (
            <p
              className="resources-knowledge__folders-status"
              role="status"
              aria-live="polite"
              data-folder-prompt-phase={folderPromptState.phase}
            >
              {folderPromptState.message}
            </p>
          )
          : null
        : (
        <div
          className="resources-knowledge__folder-prompt"
          role="dialog"
          aria-modal="false"
          aria-labelledby="resources-folder-prompt-title"
          onKeyDown={(event) => {
            if (!event.nativeEvent.isComposing && event.keyCode !== 229 && event.key === "Escape") {
              event.preventDefault();
              setFolderPrompt(undefined);
              setFolderPromptState(undefined);
            }
          }}
        >
          <form
            className="resources-knowledge__folder-prompt-body"
            onSubmit={(event) => {
              event.preventDefault();
              submitFolderPrompt();
            }}
          >
            <label className="resources-knowledge__folder-prompt-field">
              <span id="resources-folder-prompt-title">
                {folderPrompt.mode === "rename-resource"
                  ? localize(language, "organizeRenameLabel")
                  : folderPrompt.mode === "rename"
                    ? `${localize(language, "folderPromptRenameTitle")}: ${libraryFolderName(folderPrompt.path ?? "") || folderPrompt.path}`
                    : folderPrompt.mode === "subfolder"
                      ? localizeValue(language, "folderPromptSubfolderTitle", folderPrompt.parentPath)
                      : localize(language, "folderPromptCreateTitle")}
              </span>
              <input
                type="text"
                autoFocus
                value={folderPrompt.value}
                onFocus={(event) => event.currentTarget.select()}
                onChange={(event) =>
                  setFolderPrompt((current) =>
                    current ? { ...current, value: event.target.value } : current,
                  )
                }
                placeholder={
                  folderPrompt.mode === "rename-resource"
                    ? localize(language, "organizeRenameLabel")
                    : localize(language, "folderNamePlaceholder")
                }
                aria-label={
                  folderPrompt.mode === "rename-resource"
                    ? localize(language, "organizeRenameLabel")
                    : localize(language, "folderNamePlaceholder")
                }
                disabled={folderPromptState?.phase === "busy"}
              />
            </label>
            {folderPromptState?.message ? (
              <p
                className="resources-knowledge__folders-status"
                role="status"
                aria-live="polite"
                data-folder-prompt-phase={folderPromptState.phase}
              >
                {folderPromptState.message}
              </p>
            ) : null}
            <div className="resources-knowledge__folder-prompt-actions">
              <button
                className="button button--compact"
                type="button"
                onClick={() => {
                  setFolderPrompt(undefined);
                  setFolderPromptState(undefined);
                }}
                disabled={folderPromptState?.phase === "busy"}
              >
                <span>{t("cancel")}</span>
              </button>
              <button
                className="button button--primary button--compact"
                type="submit"
                disabled={folderPromptState?.phase === "busy" || !folderPrompt.value.trim()}
                aria-busy={folderPromptState?.phase === "busy"}
              >
                <span>
                  {folderPrompt.mode === "rename-resource"
                    ? localize(language, "organizeRenameAction")
                    : folderPrompt.mode === "rename"
                      ? localize(language, "folderRenameConfirm")
                      : localize(language, "folderCreateConfirm")}
                </span>
              </button>
            </div>
          </form>
        </div>
        )}
      {folderMutationState?.message ? (
        <p
          className="resources-knowledge__folders-status"
          role="status"
          aria-live="polite"
          data-folder-mutation-phase={folderMutationState.phase}
        >
          {folderMutationState.message}
        </p>
      ) : null}
      {folderDeletePath ? (
        <div
          className="resources-knowledge__folder-delete-confirmation"
          role="alertdialog"
          aria-modal="false"
          aria-labelledby="resources-folder-delete-confirmation-message"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              setFolderDeletePath(null);
            }
          }}
        >
          <span id="resources-folder-delete-confirmation-message">
            {localizeValue(language, "folderDeleteConfirmation", folderDeletePath)}
          </span>
          <div className="resources-knowledge__delete-confirmation-actions">
            <button
              className="button button--compact"
              type="button"
              autoFocus
              onClick={() => setFolderDeletePath(null)}
              disabled={folderDeleteBusy}
            >
              <span>{t("cancel")}</span>
            </button>
            <button
              className="button button--compact resources-knowledge__confirm-delete-action"
              type="button"
              onClick={confirmFolderDelete}
              disabled={folderDeleteBusy}
              aria-busy={folderDeleteBusy}
            >
              <TrashIcon size={14} />
              <span>{t("confirm")}</span>
            </button>
          </div>
        </div>
      ) : null}
      <div
        className="resources-knowledge__tree"
        ref={treeRef}
        role="tree"
        data-resource-provenance="original_source"
        aria-label={localize(language, "title")}
        onKeyDown={handleTreeKeyDown}
      >
        {(
          <>
            {displayedResourceTree.map((node) => (
              <ResourceTreeItem
                key={node.id}
                node={node}
                depth={0}
                language={language}
                expandedIds={renderedExpandedCollectionIds}
                selectedResourceId={selectedResourceId}
                activeTreeItemId={resolvedActiveTreeItemId}
                dropTargetFolderPath={dropTargetFolderPath}
                canDragResources={canWriteResources && Boolean(onOrganizeResource)}
                editingFolderPath={folderPrompt?.mode === "rename" ? folderPrompt.path : undefined}
                editingResourceId={folderPrompt?.mode === "rename-resource" ? folderPrompt.resourceId : undefined}
                inlineRenameValue={folderPrompt?.value ?? ""}
                inlineRenameBusy={folderPromptState?.phase === "busy"}
                onInlineRenameChange={(value) =>
                  setFolderPrompt((current) => (current ? { ...current, value } : current))
                }
                onInlineRenameSubmit={submitFolderPrompt}
                onInlineRenameCancel={() => {
                  // The field the learner was typing in leaves the DOM here, and
                  // a focused element that is removed hands focus back to the
                  // document. Put it on the node that was being renamed.
                  setPendingTreeFocusId(activeTreeItemId);
                  setFolderPrompt(undefined);
                  setFolderPromptState(undefined);
                }}
                cancelLabel={t("cancel")}
                onToggle={toggleCollection}
                onOpen={openResourceInVsCode}
                onAsk={
                  onAskCoach
                    ? (resource) => {
                        const nextIds = isStreamFirst
                          ? Array.from(new Set([...effectiveAnchoredIds, resource.id]))
                          : [resource.id];
                        if (isStreamFirst) {
                          setShelfExpanded(false);
                        }
                        onAskCoach(nextIds);
                      }
                    : undefined
                }
                onMenu={openResourceRowMenu}
                onRenameResource={
                  canWriteResources && onOrganizeResource ? openResourceRenamePrompt : undefined
                }
                onEnterFolder={(folderPath) => setActiveFolderPath(folderPath)}
                onRenameFolder={
                  canWriteResources && onRenameLibraryFolder ? openFolderRenamePrompt : undefined
                }
                onFolderMenu={openFolderRowMenu}
                onQuickAddToFolder={
                  canWriteResources && onImportToFolder
                    ? (folderPath) => onImportToFolder("files", folderPath)
                    : undefined
                }
                quickAddFilesLabel={t("addFiles")}
                onResourceDragStart={(resource, event) => handleResourceDragStart(resource, event)}
                onResourceDragEnd={handleResourceDragEnd}
                onFolderDragOver={handleFolderDragOver}
                onFolderDragLeave={handleFolderDragLeave}
                onFolderDrop={handleFolderDrop}
                onActiveTreeItemChange={(id) => setActiveTreeItemId(id)}
                onMoveTreeFocus={moveTreeFocus}
              />
            ))}

            {activeFolderNode && displayedResourceTree.length === 0 && !hasSearchQuery ? (
              <div className="resources-empty-state resources-empty-state--compact" data-finder-empty-folder="true">
                <span className="resources-empty-state__icon" aria-hidden="true">
                  <FolderIcon size={16} />
                </span>
                <div className="resources-empty-state__copy">
                  <strong>{localize(language, "finderEmptyFolder")}</strong>
                  {canWriteResources && onImportToFolder && activeFolderPath ? (
                    <button
                      type="button"
                      className="resources-finder-empty-action"
                      onClick={() => onImportToFolder("files", activeFolderPath)}
                    >
                      + {t("addFiles")}
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}

            {/* The orientation card already covers the zero-resource guidance
                ("needs setup / library is empty" + import action); rendering
                this generic empty block too duplicated the same message. */}
            {resources.length === 0 && libraryFolderEntries.length === 0 && !hasSearchQuery && orientation?.state !== "needs_setup" ? (
              <div className="resources-empty-state" data-resources-empty="true">
                <span className="resources-empty-state__icon" aria-hidden="true">
                  <PageIcon size={18} />
                </span>
                <div className="resources-empty-state__copy">
                  <strong>{localize(language, "emptyTitle")}</strong>
                  <p>{localize(language, "emptyBody")}</p>
                  <p className="resources-empty-state__hint">{localize(language, "emptyOpenHint")}</p>
                </div>
              </div>
            ) : null}

            {shouldShowNoMatches ? (
              <SystemState kind="empty" title={localize(language, "noMatches")} />
            ) : null}
          </>
        )}

      {omitLeftoverLibrary || trashedResources.length === 0 ? null : (
        <ResourcesTrashPanel
          language={language}
          deletedResources={trashedResources}
          snapshotAvailable={trashSnapshotAvailable}
          open={trashOpen}
          onOpenChange={setTrashOpen}
          isRestorePending={isRestorePending}
          isDeletePending={isDeletePending}
          pendingRestoredResourceIds={pendingRestoredResourceIds}
          canWriteResources={canWriteResources}
          writeBlockedReason={resourceWriteBlockedReason}
          isBrowserPreview={isBrowserPreview}
          restoreUnavailableReason={restoreUnavailableReason}
          restoreAvailable={Boolean(onRestoreResources)}
          onRestore={restoreDeletedResource}
        />
      )}
      </div>
      </div>
      )}

      </div></section>
      {conversationSlot ? (
        <div className="resources-conversation-stage" data-resources-conversation-stage="true">
          {conversationSlot}
        </div>
      ) : null}

      {/* Delete confirmation lives at the root so it stays reachable while the
          reader is open — the Library container is hidden behind the reader. */}
      {deleteConfirmationResourceIds ? (
        <div
          className="resources-knowledge__delete-confirmation"
          role="alertdialog"
          aria-modal="false"
          aria-labelledby="resources-delete-confirmation-message"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              cancelDeleteSelectedResources();
            }
          }}
        >
          <span id="resources-delete-confirmation-message">
            {deleteConfirmationResourceIds.length === 1
              ? localize(language, "deleteResourceConfirmation")
              : localizeCount(language, "deleteConfirmation", deleteConfirmationResourceIds.length)}
          </span>
          <div className="resources-knowledge__delete-confirmation-actions">
            <button
              ref={deleteConfirmationFocusRef}
              className="button button--compact"
              type="button"
              onClick={cancelDeleteSelectedResources}
            >
              <span>{t("cancel")}</span>
            </button>
            <button
              className="button button--compact resources-knowledge__confirm-delete-action"
              type="button"
              onClick={confirmDeleteSelectedResources}
            >
              <TrashIcon size={14} />
              <span>{t("confirm")}</span>
            </button>
          </div>
        </div>
      ) : null}

      {rowMenu ? (() => {
        const resource = rowMenu.resource;
        const target = resolveResourceOpenTarget(resource);
        const isPdfResource = isPdfLibraryResource(resource);
        const isMarkdownResource = resource.kind !== "image" && !isPdfResource;
        const hasMarkdownNotes = Boolean(resource.canonicalMarkdownPath?.trim());
        const openLabel =
          target.kind === "unavailable"
            ? localize(language, "openUnavailable")
            : isPdfResource
              ? resourceRowOpenPdfReaderLabel[language]
              : isMarkdownResource
                ? resourceRowOpenPreviewLabel[language]
                : localize(language, "openInVsCode");
        return (
          <div
            ref={rowMenuRef}
            className="menu-list is-compact resources-row-menu"
            role="menu"
            aria-label={localize(language, "fileActionsTitle")}
            style={{ position: "fixed", left: rowMenu.x, top: rowMenu.y, zIndex: 60 }}
            onKeyDown={(event) => handlePopupMenuKeyDown(event, closeResourceRowMenu)}
          >
            <button
              className="menu-list__item"
              type="button"
              role="menuitem"
              disabled={!onOpenResource || target.kind === "unavailable"}
              onClick={() => {
                closeResourceRowMenu();
                openResourceInVsCode(resource);
              }}
            >
              <span className="menu-list__body"><strong>{openLabel}</strong></span>
            </button>
            {isPdfResource && hasMarkdownNotes && target.kind !== "unavailable" ? (
              <button
                className="menu-list__item"
                type="button"
                role="menuitem"
                onClick={() => {
                  closeResourceRowMenu();
                  postMessage({
                    type: "command/execute",
                    payload: {
                      commandId: trainerCommands.openResource,
                      payload: {
                        resourceId: resource.id,
                        openMarkdown: true,
                      },
                    },
                  });
                }}
              >
                <span className="menu-list__body"><strong>{resourceRowOpenMarkdownNotesLabel[language]}</strong></span>
              </button>
            ) : null}
            {isMarkdownResource && onOpenResource && target.kind !== "unavailable" ? (
              <button
                className="menu-list__item"
                type="button"
                role="menuitem"
                onClick={() => {
                  closeResourceRowMenu();
                  openResourceInVsCode(resource, { openSource: true });
                }}
              >
                <span className="menu-list__body"><strong>{resourceRowOpenSourceLabel[language]}</strong></span>
              </button>
            ) : null}
            {onAskCoach ? (
              <button
                className="menu-list__item"
                type="button"
                role="menuitem"
                onClick={() => {
                  closeResourceRowMenu();
                  onAskCoach([resource.id]);
                }}
              >
                <span className="menu-list__body"><strong>{templateCopy[language].askCoach}</strong></span>
              </button>
            ) : null}
            {onStartTrainingFromResource && resourceCanStartTraining(resource) ? (
              <button
                className="menu-list__item"
                type="button"
                role="menuitem"
                onClick={() => {
                  closeResourceRowMenu();
                  void onStartTrainingFromResource(resource.id).catch(() => undefined);
                }}
              >
                <span className="menu-list__body"><strong>{templateCopy[language].generatePractice}</strong></span>
              </button>
            ) : null}
            {onExportResource && canWriteResources ? (
              <>
                <button
                  className="menu-list__item"
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    closeResourceRowMenu();
                    exportSelectedResource(resource.id, resource.title, "markdown");
                  }}
                >
                  <span className="menu-list__body"><strong>{localize(language, "exportAction")}</strong></span>
                </button>
                <button
                  className="menu-list__item"
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    closeResourceRowMenu();
                    exportSelectedResource(resource.id, resource.title, "pdf");
                  }}
                >
                  <span className="menu-list__body"><strong>{localize(language, "exportPdfAction")}</strong></span>
                </button>
              </>
            ) : null}
            {onOrganizeResource && canWriteResources ? (
              <>
                <button
                  className="menu-list__item"
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    closeResourceRowMenu();
                    openResourceRenamePrompt(resource);
                  }}
                >
                  <span className="menu-list__body"><strong>{localize(language, "organizeRenameLabel")}</strong></span>
                </button>
                <div className="resources-row-menu__group">
                <button
                  className="menu-list__item"
                  type="button"
                  role="menuitem"
                  aria-expanded={rowMoveMenuOpen}
                  aria-controls={rowMoveMenuOpen ? rowMoveMenuId : undefined}
                  onClick={() => setRowMoveMenuOpen((open) => !open)}
                >
                  <span className="menu-list__body"><strong>{localize(language, "finderMoveTo")}</strong></span>
                  <span className="menu-list__state" aria-hidden="true">{rowMoveMenuOpen ? "▾" : "▸"}</span>
                </button>
                {rowMoveMenuOpen ? (
                  <div className="resources-row-menu__move-list" id={rowMoveMenuId} role="group" aria-label={localize(language, "finderMoveTo")}>
                    {(() => {
                      const currentFolder = resourceCurrentFolderPath(resource);
                      return (
                        <>
                    <button
                      className="menu-list__item"
                      type="button"
                      role="menuitem"
                      disabled={!currentFolder && !resource.collectionPath}
                      onClick={() => {
                        closeResourceRowMenu();
                        runOrganizeAction({ action: "set_group", group: "" }, resource.id);
                      }}
                    >
                      <span className="menu-list__body">{localize(language, "finderRoot")}</span>
                    </button>
                    {libraryFolderEntries.map((entry) => (
                      <button
                        key={entry.path}
                        className="menu-list__item"
                        type="button"
                        role="menuitem"
                        disabled={currentFolder === entry.path}
                        onClick={() => {
                          closeResourceRowMenu();
                          runOrganizeAction({ action: "set_group", group: entry.path }, resource.id);
                        }}
                      >
                        <span className="menu-list__body">{entry.path}</span>
                      </button>
                    ))}
                        </>
                      );
                    })()}
                    {onCreateLibraryFolder ? (
                      <button
                        className="menu-list__item"
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          closeResourceRowMenu();
                          openFolderCreatePrompt(activeFolderPath, resource.id);
                        }}
                      >
                        <span className="menu-list__body">+ {localize(language, "folderMoveToNew")}</span>
                      </button>
                    ) : null}
                  </div>
                ) : null}
                </div>
              </>
            ) : null}
            {onDeleteResources && canWriteResources ? (
              <button
                className="menu-list__item"
                type="button"
                role="menuitem"
                onClick={() => {
                  closeResourceRowMenu();
                  requestResourceDelete(resource.id);
                }}
              >
                <span className="menu-list__body"><strong>{localize(language, "deleteResource")}</strong></span>
              </button>
            ) : null}
          </div>
        );
      })() : null}
      {folderRowMenu ? (
        <div
          ref={folderRowMenuRef}
          className="menu-list is-compact resources-row-menu"
          role="menu"
          aria-label={localize(language, "finderActions")}
          style={{ position: "fixed", left: folderRowMenu.x, top: folderRowMenu.y, zIndex: 60 }}
          onKeyDown={(event) => handlePopupMenuKeyDown(event, closeFolderRowMenu)}
        >
          <button
            className="menu-list__item"
            type="button"
            role="menuitem"
            onClick={() => {
              const targetPath = folderRowMenu.folderPath;
              closeFolderRowMenu();
              setActiveFolderPath(targetPath);
            }}
          >
            <span className="menu-list__body"><strong>{localize(language, "finderOpenFolder")}</strong></span>
          </button>
          {!isBrowserSidePanelSurface() && canWriteResources && onImportFiles ? (
            <button
              className="menu-list__item"
              type="button"
              role="menuitem"
              onClick={() => {
                const targetPath = folderRowMenu.folderPath;
                closeFolderRowMenu();
                if (onImportToFolder) {
                  onImportToFolder("files", targetPath);
                } else {
                  onImportFiles();
                }
              }}
            >
              <span className="menu-list__body"><strong>{t("addFiles")}</strong></span>
            </button>
          ) : null}
          {!isBrowserSidePanelSurface() && canWriteResources && onImportWorkspace ? (
            <button
              className="menu-list__item"
              type="button"
              role="menuitem"
              onClick={() => {
                const targetPath = folderRowMenu.folderPath;
                closeFolderRowMenu();
                if (onImportToFolder) {
                  onImportToFolder("workspace", targetPath);
                } else {
                  onImportWorkspace();
                }
              }}
            >
              <span className="menu-list__body"><strong>{localize(language, "importWorkspace")}</strong></span>
            </button>
          ) : null}
          {canWriteResources && onCreateLibraryFolder ? (
            <button
              className="menu-list__item"
              type="button"
              role="menuitem"
              onClick={() => {
                const targetPath = folderRowMenu.folderPath;
                closeFolderRowMenu();
                openFolderCreatePrompt(targetPath);
              }}
            >
              <span className="menu-list__body"><strong>{localize(language, "folderSubfolderAction")}</strong></span>
            </button>
          ) : null}
          {canWriteResources && onRenameLibraryFolder ? (
            <button
              className="menu-list__item"
              type="button"
              role="menuitem"
              onClick={() => {
                const targetPath = folderRowMenu.folderPath;
                closeFolderRowMenu();
                openFolderRenamePrompt(targetPath);
              }}
            >
              <span className="menu-list__body"><strong>{localize(language, "folderRenameAction")}</strong></span>
            </button>
          ) : null}
          {canWriteResources && onDeleteLibraryFolder ? (
            <button
              className="menu-list__item"
              type="button"
              role="menuitem"
              onClick={() => {
                const targetPath = folderRowMenu.folderPath;
                closeFolderRowMenu();
                requestFolderDelete(targetPath);
              }}
            >
              <span className="menu-list__body"><strong>{localize(language, "folderDeleteAction")}</strong></span>
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
});

