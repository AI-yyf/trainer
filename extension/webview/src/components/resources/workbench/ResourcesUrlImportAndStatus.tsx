import { resolveResourceOrganizationConfirmCopy } from "../../../lib/i18n/resourceComposerCopy";
import { resourceLibraryText as localize } from "../../../lib/i18n/segments/resourcesInlineText";
import { SystemState } from "../../common/WorkbenchStateBlocks";
import type { UseResourceCoreStateResult } from "./useResourceCoreState";
import type { UseResourceTreeAndSearchResult } from "./useResourceTreeAndSearch";
import type { UseUrlImportFormResult } from "./useUrlImportForm";

interface ResourcesUrlImportAndStatusProps {
  core: UseResourceCoreStateResult;
  tree: UseResourceTreeAndSearchResult;
  urlImport: UseUrlImportFormResult;
}

export function ResourcesUrlImportAndStatus({
  core,
  tree,
  urlImport,
}: ResourcesUrlImportAndStatusProps) {
  const {
    canWriteResources,
    captureFocusOptions,
    language,
    onCaptureResource,
    onOpenResource,
    onRefreshDeletedResources,
    onRevealSavedPath,
    organizationConfirm,
    setUrlImportFocusId,
    setUrlImportValue,
    t,
    urlImportFocusId,
    urlImportOpen,
    urlImportState,
    urlImportValue,
  } = core;
  const { mutationStatus, searchStatus } = tree;
  const { closeUrlImportForm, submitUrlImport } = urlImport;
  return (
    <>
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
    </>
  );
}
