import { resourceLibraryText as localize } from "../../../lib/i18n/segments/resourcesInlineText";
import { localizeValue, thrownReasonText } from "../resourceWorkbenchHelpers";
import type { UseResourceCoreStateResult } from "./useResourceCoreState";

export function useUrlImportForm(
  core: UseResourceCoreStateResult,
) {
  const {
    activeFolderPath,
    canWriteResources,
    language,
    onCaptureResource,
    onImportUrlAction,
    onOrganizeResource,
    setUrlImportFocusId,
    setUrlImportOpen,
    setUrlImportState,
    setUrlImportValue,
    urlImportFocusId,
    urlImportState,
    urlImportValue,
  } = core;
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

  return {
    closeUrlImportForm,
    onImportUrl,
    submitUrlImport,
  };
}

export type UseUrlImportFormResult = ReturnType<typeof useUrlImportForm>;
