import { resourceLibraryText as localize } from "../../../lib/i18n/segments/resourcesInlineText";
import { isBrowserSidePanelSurface } from "../../../lib/vscode";
import type { UseFolderPromptsAndOrganizeResult } from "./useFolderPromptsAndOrganize";
import type { UseResourceCoreStateResult } from "./useResourceCoreState";
import type { UseResourceMutationsAndMenusResult } from "./useResourceMutationsAndMenus";

interface ResourcesFolderMenuProps {
  core: UseResourceCoreStateResult;
  menus: UseResourceMutationsAndMenusResult;
  folders: UseFolderPromptsAndOrganizeResult;
}

export function ResourcesFolderMenu({
  core,
  menus,
  folders,
}: ResourcesFolderMenuProps) {
  const {
    canWriteResources,
    folderRowMenu,
    folderRowMenuRef,
    language,
    onCreateLibraryFolder,
    onDeleteLibraryFolder,
    onImportFiles,
    onImportToFolder,
    onImportWorkspace,
    onRenameLibraryFolder,
    setActiveFolderPath,
    t,
  } = core;
  const { closeFolderRowMenu, handlePopupMenuKeyDown } = menus;
  const { openFolderCreatePrompt, openFolderRenamePrompt, requestFolderDelete } = folders;
  return (
    <>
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
    </>
  );
}
