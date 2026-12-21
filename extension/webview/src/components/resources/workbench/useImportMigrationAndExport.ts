import { resourceLibraryText as localize } from "../../../lib/i18n/segments/resourcesInlineText";
import type { LibraryMigrationSummary } from "../../../lib/types";
import { localizeTemplate, localizeValue, thrownReasonText } from "../resourceWorkbenchHelpers";
import type { UseResourceCoreStateResult } from "./useResourceCoreState";
import type { UseResourceTreeAndSearchResult } from "./useResourceTreeAndSearch";

export function useImportMigrationAndExport(
  core: UseResourceCoreStateResult,
  tree: UseResourceTreeAndSearchResult,
) {
  const {
    exportState,
    language,
    migrationState,
    onExportResource,
    onMigrateLibrary,
    setExportState,
    setMigrationState,
  } = core;
  const { selectedResource } = tree;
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

  return {
    cancelLibraryMigration,
    confirmLibraryMigration,
    exportSelectedResource,
    migrationBusy,
    migrationSummaryText,
    previewLibraryMigration,
  };
}

export type UseImportMigrationAndExportResult = ReturnType<typeof useImportMigrationAndExport>;
