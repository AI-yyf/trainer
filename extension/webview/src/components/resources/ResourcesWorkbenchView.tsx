import { resourceLibraryText as localize } from "../../lib/i18n/segments/resourcesInlineText";
import { TrashIcon } from "../icons";
import { localizeCount, type ResourcesWorkbenchViewProps } from "./resourceWorkbenchHelpers";
import { ResourcesFinderBar } from "./workbench/ResourcesFinderBar";
import { ResourcesFolderMenu } from "./workbench/ResourcesFolderMenu";
import { ResourcesImportMenuAndDialog } from "./workbench/ResourcesImportMenuAndDialog";
import { ResourcesLibraryTree } from "./workbench/ResourcesLibraryTree";
import { ResourcesRowMenu } from "./workbench/ResourcesRowMenu";
import { ResourcesToolbarAndShelfBar } from "./workbench/ResourcesToolbarAndShelfBar";
import { ResourcesUrlImportAndStatus } from "./workbench/ResourcesUrlImportAndStatus";
import { useFolderPromptsAndOrganize } from "./workbench/useFolderPromptsAndOrganize";
import { useImportMigrationAndExport } from "./workbench/useImportMigrationAndExport";
import { useResourceCoreState } from "./workbench/useResourceCoreState";
import { useResourceMutationsAndMenus } from "./workbench/useResourceMutationsAndMenus";
import { useResourceSearchEffects } from "./workbench/useResourceSearchEffects";
import { useResourceTreeAndSearch } from "./workbench/useResourceTreeAndSearch";
import { useResourceTreeKeyboard } from "./workbench/useResourceTreeKeyboard";
import { useUrlImportForm } from "./workbench/useUrlImportForm";
import { memo } from "react";

export type {
  ResourceCaptureInput,
  ResourceCaptureFocusOption,
  ResourceOrganizeInput,
  ResourceMutationOutcome,
  ResourceSearchRequest,
} from "./resourceWorkbenchHelpers";

export const ResourcesWorkbenchView = memo(function ResourcesWorkbenchView(
  props: ResourcesWorkbenchViewProps,
) {
  const core = useResourceCoreState(props);
  const tree = useResourceTreeAndSearch(core);
  useResourceSearchEffects(core, tree);
  const menus = useResourceMutationsAndMenus(core, tree);
  const urlImport = useUrlImportForm(core);
  const folders = useFolderPromptsAndOrganize(core, tree, menus);
  const migration = useImportMigrationAndExport(core, tree);
  const keyboard = useResourceTreeKeyboard(core, tree);
  const {
    conversationSlot,
    deleteConfirmationFocusRef,
    deleteConfirmationResourceIds,
    isStreamFirst,
    language,
    shelfRegionId,
    t,
  } = core;
  const { cancelDeleteSelectedResources, confirmDeleteSelectedResources } = menus;
  const { leftoverStoredNote, omitLeftoverLibrary, shelfOpen } = keyboard;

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
        <ResourcesToolbarAndShelfBar core={core} tree={tree} menus={menus} folders={folders} keyboard={keyboard} />
      )}</div><div>
          <ResourcesImportMenuAndDialog core={core} menus={menus} urlImport={urlImport} folders={folders} migration={migration} keyboard={keyboard} />
          <ResourcesUrlImportAndStatus core={core} tree={tree} urlImport={urlImport} />
          {omitLeftoverLibrary ? null : (
            <div className="resources-library-shell" id={shelfRegionId} hidden={!shelfOpen}>
              <ResourcesFinderBar core={core} tree={tree} menus={menus} folders={folders} />
              <ResourcesLibraryTree core={core} tree={tree} menus={menus} folders={folders} keyboard={keyboard} />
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

      <ResourcesRowMenu core={core} tree={tree} menus={menus} folders={folders} migration={migration} />
      <ResourcesFolderMenu core={core} menus={menus} folders={folders} />
    </section>
  );
});
