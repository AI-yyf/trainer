import { resourceLibraryText as localize } from "../../../lib/i18n/segments/resourcesInlineText";
import { libraryFolderName, libraryFolderParentPath } from "../../../lib/libraryFolders";
import { CheckMarkIcon, EditRenameIcon, PlusIcon, UploadIcon, XMarkIcon } from "../../icons";
import { selectRenameInputText } from "../ResourceTreeItem";
import { findTreeNodeByFolderPath, localizeValue } from "../resourceWorkbenchHelpers";
import type { UseFolderPromptsAndOrganizeResult } from "./useFolderPromptsAndOrganize";
import type { UseResourceCoreStateResult } from "./useResourceCoreState";
import type { UseResourceMutationsAndMenusResult } from "./useResourceMutationsAndMenus";
import type { UseResourceTreeAndSearchResult } from "./useResourceTreeAndSearch";

interface ResourcesFinderBarProps {
  core: UseResourceCoreStateResult;
  tree: UseResourceTreeAndSearchResult;
  menus: UseResourceMutationsAndMenusResult;
  folders: UseFolderPromptsAndOrganizeResult;
}

export function ResourcesFinderBar({
  core,
  tree,
  menus,
  folders,
}: ResourcesFinderBarProps) {
  const {
    activeFolderPath,
    canWriteResources,
    dropTargetFolderPath,
    folderPrompt,
    folderPromptState,
    language,
    onCreateLibraryFolder,
    onImportToFolder,
    onRenameLibraryFolder,
    setActiveFolderPath,
    setFolderPrompt,
    setFolderPromptState,
    t,
  } = core;
  const { activeFolderBreadcrumbs, displayedResourceTree, hasSearchQuery, visibleResourceIds } = tree;
  const { handleFolderDragLeave, handleFolderDragOver, handleFolderDrop } = menus;
  const { openFolderCreatePrompt, openFolderRenamePrompt, submitFolderPrompt } = folders;
  return (
    <>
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
    </>
  );
}
