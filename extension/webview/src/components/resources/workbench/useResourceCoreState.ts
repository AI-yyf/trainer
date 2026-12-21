import { useTranslation } from "../../../lib/i18n/context";
import type { LibraryFolderNode } from "../../../lib/libraryFolders";
import type { LibraryMigrationSummary, ResourceRecord } from "../../../lib/types";
import {
  readPersistedExpandedCollectionIds,
  type ResourceMutationResult,
  resourceReadOnlyNotice,
  type ResourceSearchRequestState,
  type ResourcesWorkbenchViewProps,
} from "../resourceWorkbenchHelpers";
import { useEffect, useId, useRef, useState } from "react";

export function useResourceCoreState({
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

  return {
    activeFolderPath,
    activeTreeItemId,
    anchoredResourceIds,
    canWriteResources,
    captureDialogBusy,
    captureDialogMessage,
    captureDialogOpen,
    captureFocusOptions,
    conversationSlot,
    deleteConfirmationFocusRef,
    deleteConfirmationResourceIds,
    deletedResources,
    didRevealFirstResourcePath,
    draggedResourceId,
    dropTargetFolderPath,
    expandToEditorLabel,
    expandedCollectionIds,
    exportState,
    folderDeleteBusy,
    folderDeletePath,
    folderListInFlightRef,
    folderMutationState,
    folderPrompt,
    folderPromptState,
    folderRowMenu,
    folderRowMenuRef,
    folderRowMenuTriggerRef,
    importMenuId,
    importMenuRef,
    importMenuTriggerRef,
    indexRefreshInFlightRef,
    initialResourceContextIds,
    isBrowserPreview,
    isImportMenuOpen,
    isLiveBrowserPreview,
    isStreamFirst,
    language,
    leftoverNote,
    libraryFolders,
    localSearchQuery,
    migrationState,
    mutationResult,
    onAnchoredResourceIdsChange,
    onAskCoach,
    onCaptureResource,
    onClearSearch,
    onCreateLibraryFolder,
    onDebugVisibleFacts,
    onDeleteLibraryFolder,
    onDeleteResources,
    onExpandToEditor,
    onExportResource,
    onImportFiles,
    onImportFolder,
    onImportToFolder,
    onImportUrlAction,
    onImportWorkspace,
    onListLibraryFolders,
    onMigrateLibrary,
    onOpenResource,
    onOrganizeResource,
    onOrientationAction,
    onRefreshDeletedResources,
    onRefreshResources,
    onRenameLibraryFolder,
    onResourceSelectionChange,
    onRestoreContextChange,
    onRestoreResources,
    onRevealSavedPath,
    onSearchQueryChange,
    onSearchResources,
    onStartTrainingFromResource,
    organizationConfirm,
    orientation,
    pendingDeletedResourceIds,
    pendingRestoredResourceIds,
    pendingTreeFocusId,
    resourceSearch,
    resourceWriteAccess,
    resourceWriteBlockedReason,
    resources,
    restoreContext,
    restoreUnavailableReason,
    rowMenu,
    rowMenuRef,
    rowMenuTriggerRef,
    rowMoveMenuId,
    rowMoveMenuOpen,
    sandboxState,
    searchCollapsedCollectionIds,
    searchProjectOnly,
    searchRefreshRevision,
    searchRequestSequenceRef,
    searchRequestState,
    selectedResourceId,
    setActiveFolderPath,
    setActiveTreeItemId,
    setCaptureDialogBusy,
    setCaptureDialogMessage,
    setCaptureDialogOpen,
    setDeleteConfirmationResourceIds,
    setDraggedResourceId,
    setDropTargetFolderPath,
    setExpandedCollectionIds,
    setExpandedFolderPaths,
    setExportState,
    setFolderDeleteBusy,
    setFolderDeletePath,
    setFolderMutationState,
    setFolderPrompt,
    setFolderPromptState,
    setFolderRowMenu,
    setIsImportMenuOpen,
    setLibraryFolders,
    setLibraryFoldersState,
    setLocalSearchQuery,
    setMigrationState,
    setMutationResult,
    setPendingDeletedResourceIds,
    setPendingRestoredResourceIds,
    setPendingTreeFocusId,
    setResourceDetail,
    setRowMenu,
    setRowMoveMenuOpen,
    setSearchCollapsedCollectionIds,
    setSearchProjectOnly,
    setSearchRefreshRevision,
    setSearchRequestState,
    setSelectedFolderPath,
    setSelectedResourceId,
    setShelfExpanded,
    setTrashOpen,
    setUrlImportFocusId,
    setUrlImportOpen,
    setUrlImportState,
    setUrlImportValue,
    shelfExpanded,
    shelfRegionId,
    submittedSearchQuery,
    t,
    trashOpen,
    treeRef,
    urlImportFocusId,
    urlImportOpen,
    urlImportState,
    urlImportValue,
  };
}

export type UseResourceCoreStateResult = ReturnType<typeof useResourceCoreState>;
