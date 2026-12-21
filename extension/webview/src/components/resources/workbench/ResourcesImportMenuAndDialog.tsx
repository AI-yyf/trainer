import { trainerCommands } from "../../../../../../shared/src/commands";
import {
  resourceLibraryText as localize,
  resourceImportPdfLabel,
} from "../../../lib/i18n/segments/resourcesInlineText";
import { isBrowserSidePanelSurface, postMessage } from "../../../lib/vscode";
import { SystemState } from "../../common/WorkbenchStateBlocks";
import { FolderIcon, LinkIcon, PageIcon, PlusIcon, RefreshIcon, UploadIcon } from "../../icons";
import { resourceSurfaceCopy } from "../LibraryBoundaryNote";
import { ResourceCaptureDialog } from "../ResourceCaptureDialog";
import type { UseFolderPromptsAndOrganizeResult } from "./useFolderPromptsAndOrganize";
import type { UseImportMigrationAndExportResult } from "./useImportMigrationAndExport";
import type { UseResourceCoreStateResult } from "./useResourceCoreState";
import type { UseResourceMutationsAndMenusResult } from "./useResourceMutationsAndMenus";
import type { UseResourceTreeKeyboardResult } from "./useResourceTreeKeyboard";
import type { UseUrlImportFormResult } from "./useUrlImportForm";

interface ResourcesImportMenuAndDialogProps {
  core: UseResourceCoreStateResult;
  menus: UseResourceMutationsAndMenusResult;
  urlImport: UseUrlImportFormResult;
  folders: UseFolderPromptsAndOrganizeResult;
  migration: UseImportMigrationAndExportResult;
  keyboard: UseResourceTreeKeyboardResult;
}

export function ResourcesImportMenuAndDialog({
  core,
  menus,
  urlImport,
  folders,
  migration,
  keyboard,
}: ResourcesImportMenuAndDialogProps) {
  const {
    activeFolderPath,
    canWriteResources,
    captureDialogBusy,
    captureDialogMessage,
    captureDialogOpen,
    importMenuId,
    importMenuRef,
    isBrowserPreview,
    isImportMenuOpen,
    isLiveBrowserPreview,
    language,
    libraryFolders,
    migrationState,
    onCaptureResource,
    onCreateLibraryFolder,
    onImportFiles,
    onImportFolder,
    onImportWorkspace,
    onMigrateLibrary,
    onOrientationAction,
    orientation,
    resources,
    setCaptureDialogBusy,
    setCaptureDialogMessage,
    setCaptureDialogOpen,
    setMigrationState,
    t,
  } = core;
  const { closeImportMenu, handleImportMenuKeyDown, runImportAction } = menus;
  const { onImportUrl } = urlImport;
  const { openFolderCreatePrompt } = folders;
  const {
    cancelLibraryMigration,
    confirmLibraryMigration,
    migrationBusy,
    migrationSummaryText,
    previewLibraryMigration,
  } = migration;
  const { leftoverStoredNote, orientationCanAct, orientationState, orientationTone } = keyboard;
  return (
    <>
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
    </>
  );
}
