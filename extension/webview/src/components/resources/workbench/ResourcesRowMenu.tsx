import { trainerCommands } from "../../../../../../shared/src/commands";
import { resolveResourceOpenTarget } from "../../../../../../shared/src/resourceOpen";
import { templateCopy } from "../../../lib/i18n/appUiCopy";
import {
  resourceLibraryText as localize,
  resourceRowOpenMarkdownNotesLabel,
  resourceRowOpenPdfReaderLabel,
  resourceRowOpenPreviewLabel,
  resourceRowOpenSourceLabel,
} from "../../../lib/i18n/segments/resourcesInlineText";
import { postMessage } from "../../../lib/vscode";
import {
  isPdfLibraryResource,
  resourceCanStartTraining,
  resourceCurrentFolderPath,
} from "../resourceWorkbenchHelpers";
import type { UseFolderPromptsAndOrganizeResult } from "./useFolderPromptsAndOrganize";
import type { UseImportMigrationAndExportResult } from "./useImportMigrationAndExport";
import type { UseResourceCoreStateResult } from "./useResourceCoreState";
import type { UseResourceMutationsAndMenusResult } from "./useResourceMutationsAndMenus";
import type { UseResourceTreeAndSearchResult } from "./useResourceTreeAndSearch";

interface ResourcesRowMenuProps {
  core: UseResourceCoreStateResult;
  tree: UseResourceTreeAndSearchResult;
  menus: UseResourceMutationsAndMenusResult;
  folders: UseFolderPromptsAndOrganizeResult;
  migration: UseImportMigrationAndExportResult;
}

export function ResourcesRowMenu({
  core,
  tree,
  menus,
  folders,
  migration,
}: ResourcesRowMenuProps) {
  const {
    activeFolderPath,
    canWriteResources,
    language,
    onAskCoach,
    onCreateLibraryFolder,
    onDeleteResources,
    onExportResource,
    onOpenResource,
    onOrganizeResource,
    onStartTrainingFromResource,
    rowMenu,
    rowMenuRef,
    rowMoveMenuId,
    rowMoveMenuOpen,
    setRowMoveMenuOpen,
  } = core;
  const { libraryFolderEntries } = tree;
  const {
    closeResourceRowMenu,
    handlePopupMenuKeyDown,
    openResourceInVsCode,
    requestResourceDelete,
    runOrganizeAction,
  } = menus;
  const { openFolderCreatePrompt, openResourceRenamePrompt } = folders;
  const { exportSelectedResource } = migration;
  return (
    <>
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
    </>
  );
}
