import type { ReactNode } from "react";
import type { ComposerLanguage } from "../../lib/types";
import { CheckMarkIcon } from "../icons/CoachIcons";
import { browserSyncStatusCopy } from "./useBrowserCompanionStatus";

export function BrowserCompanionConnectedSummary({
  language,
  version,
  fixedFolderPath,
  copiedValue,
  copyDoneLabel,
  folderHintLabel,
  step1Busy,
  step1BusyLabel,
  onCopyFolder,
  onResyncFolder,
  children,
}: {
  language: ComposerLanguage;
  version?: string;
  fixedFolderPath: string;
  copiedValue: string | null;
  copyDoneLabel: string;
  folderHintLabel: string;
  step1Busy: boolean;
  step1BusyLabel: string;
  onCopyFolder: () => void;
  onResyncFolder: () => void;
  children: ReactNode;
}) {
  const syncCopy = browserSyncStatusCopy(language);
  return (
    <div className="browser-wizard__connected" data-testid="settings-browser-connected-summary">
      <p className="browser-wizard__step-detail">
        {syncCopy.autoSyncSummary}
        {version ? (
          <>
            {" "}
            <code className="browser-wizard__version">v{version}</code>
          </>
        ) : null}
      </p>
      <div className="browser-wizard__path-row">
        <span className="browser-wizard__step-detail">{folderHintLabel}</span>
        <button
          type="button"
          className="browser-wizard__url-chip browser-wizard__path-chip"
          onClick={onCopyFolder}
        >
          <code>{fixedFolderPath}</code>
          <span>
            {copiedValue === fixedFolderPath ? (
              <>
                <CheckMarkIcon size={12} aria-hidden="true" /> {copyDoneLabel}
              </>
            ) : (
              ""
            )}
          </span>
        </button>
      </div>
      <div className="browser-wizard__step-actions">
        <button
          type="button"
          className="button button--ghost button--compact"
          data-browser-capture-action="prepare-unpacked"
          data-testid="settings-browser-resync-unpacked"
          disabled={step1Busy}
          aria-busy={step1Busy}
          onClick={onResyncFolder}
        >
          {step1Busy ? step1BusyLabel : syncCopy.resyncFolder}
        </button>
      </div>
      <details className="browser-wizard__fallback" data-testid="settings-browser-setup-details">
        <summary>{syncCopy.setupStepsToggle}</summary>
        {children}
      </details>
    </div>
  );
}
