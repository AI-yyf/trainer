import { resourceLibraryText as localize } from "../../../lib/i18n/segments/resourcesInlineText";
import { SystemState } from "../../common/WorkbenchStateBlocks";
import { FolderIcon, PageIcon, TrashIcon } from "../../icons";
import { ResourcesTrashPanel } from "../ResourcesTrashPanel";
import { ResourceTreeItem } from "../ResourceTreeItem";
import { localizeValue } from "../resourceWorkbenchHelpers";
import type { UseFolderPromptsAndOrganizeResult } from "./useFolderPromptsAndOrganize";
import type { UseResourceCoreStateResult } from "./useResourceCoreState";
import type { UseResourceMutationsAndMenusResult } from "./useResourceMutationsAndMenus";
import type { UseResourceTreeAndSearchResult } from "./useResourceTreeAndSearch";
import type { UseResourceTreeKeyboardResult } from "./useResourceTreeKeyboard";

interface ResourcesLibraryTreeProps {
  core: UseResourceCoreStateResult;
  tree: UseResourceTreeAndSearchResult;
  menus: UseResourceMutationsAndMenusResult;
  folders: UseFolderPromptsAndOrganizeResult;
  keyboard: UseResourceTreeKeyboardResult;
}

export function ResourcesLibraryTree({
  core,
  tree,
  menus,
  folders,
  keyboard,
}: ResourcesLibraryTreeProps) {
  const {
    activeFolderPath,
    activeTreeItemId,
    canWriteResources,
    dropTargetFolderPath,
    folderDeleteBusy,
    folderDeletePath,
    folderMutationState,
    folderPrompt,
    folderPromptState,
    isBrowserPreview,
    isStreamFirst,
    language,
    onAskCoach,
    onImportToFolder,
    onOrganizeResource,
    onRenameLibraryFolder,
    onRestoreResources,
    orientation,
    pendingRestoredResourceIds,
    resourceWriteBlockedReason,
    resources,
    restoreUnavailableReason,
    selectedResourceId,
    setActiveFolderPath,
    setActiveTreeItemId,
    setFolderDeletePath,
    setFolderPrompt,
    setFolderPromptState,
    setPendingTreeFocusId,
    setShelfExpanded,
    setTrashOpen,
    t,
    trashOpen,
    treeRef,
  } = core;
  const {
    activeFolderNode,
    displayedResourceTree,
    effectiveAnchoredIds,
    hasSearchQuery,
    isDeletePending,
    isRestorePending,
    libraryFolderEntries,
    renderedExpandedCollectionIds,
    resolvedActiveTreeItemId,
    shouldShowNoMatches,
    trashSnapshotAvailable,
    trashedResources,
  } = tree;
  const {
    handleFolderDragLeave,
    handleFolderDragOver,
    handleFolderDrop,
    handleResourceDragEnd,
    handleResourceDragStart,
    openFolderRowMenu,
    openResourceInVsCode,
    openResourceRowMenu,
    restoreDeletedResource,
  } = menus;
  const {
    confirmFolderDelete,
    openFolderRenamePrompt,
    openResourceRenamePrompt,
    submitFolderPrompt,
  } = folders;
  const { handleTreeKeyDown, moveTreeFocus, omitLeftoverLibrary, toggleCollection } = keyboard;
  return (
    <>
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
    </>
  );
}
