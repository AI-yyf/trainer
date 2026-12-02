import { useId } from "react";
import type { CopyKey } from "../../lib/i18n/copy";
import { useTranslation } from "../../lib/i18n/context";

type WorkspaceAdmissionStatus =
  | "root-missing"
  | "project-found"
  | "managed"
  | "browse"
  | "ignored";

interface WorkspaceAdmissionPanelProps {
  status: WorkspaceAdmissionStatus;
  projectName?: string;
  projectPath?: string;
  /** P2 #24: classifier subject profile; only "literature" changes the copy. */
  subjectFamily?: "code" | "literature";
  onSelectWorkspaceRoot?: () => void;
  onSelectProject?: () => void;
  /** Open a code folder on a Remote-SSH host; Remote-SSH owns the connection. */
  onConnectRemoteProject?: () => void;
  /** Start a study space that has no folder (study://). */
  onCreateStudyProject?: () => void;
  onAddProject?: () => void;
  onBrowseProject?: () => void;
  onIgnoreProject?: () => void;
  onDeleteProject?: () => void;
  reconciliation?: {
    reason: string;
    state: "waiting" | "retry-required";
    updatedAt: string;
    jobId?: string;
    availableActions: readonly ("continue-waiting" | "retry" | "abandon")[];
  };
  onRetryAdmission?: () => void;
  onContinueAdmission?: () => void;
  onAbandonAdmission?: () => void;
  disabled?: boolean;
}

interface AdmissionAction {
  label: CopyKey;
  onClick: () => void;
}

const STATUS_COPY = {
  "root-missing": {
    label: "workspaceAdmissionRootMissing",
    detail: "workspaceAdmissionRootMissingDetail",
  },
  "project-found": {
    label: "workspaceAdmissionProjectFound",
    detail: "workspaceAdmissionProjectFoundDetail",
  },
  managed: {
    label: "workspaceAdmissionManaged",
    detail: "workspaceAdmissionManagedDetail",
  },
  browse: {
    label: "workspaceAdmissionBrowse",
    detail: "workspaceAdmissionBrowseDetail",
  },
  ignored: {
    label: "workspaceAdmissionIgnored",
    detail: "workspaceAdmissionIgnoredDetail",
  },
} satisfies Record<WorkspaceAdmissionStatus, { label: CopyKey; detail: CopyKey }>;

function asAction(label: CopyKey, onClick: (() => void) | undefined): AdmissionAction | undefined {
  return onClick ? { label, onClick } : undefined;
}

function withoutPrimary(
  primary: AdmissionAction | undefined,
  candidates: Array<AdmissionAction | undefined>,
): AdmissionAction[] {
  return candidates.filter((candidate): candidate is AdmissionAction => Boolean(candidate && candidate !== primary));
}

function resolveActions(props: WorkspaceAdmissionPanelProps): {
  primary?: AdmissionAction;
  secondary: AdmissionAction[];
} {
  const selectRoot = asAction("workspaceAdmissionSelectRoot", props.onSelectWorkspaceRoot);
  const selectProject = asAction("workspaceAdmissionSelectProject", props.onSelectProject);
  const add = asAction("workspaceAdmissionAdd", props.onAddProject);
  const browse = asAction("workspaceAdmissionBrowseAction", props.onBrowseProject);
  const ignore = asAction("workspaceAdmissionIgnore", props.onIgnoreProject);
  const remove = asAction("workspaceAdmissionDelete", props.onDeleteProject);
  const retry = asAction("workspaceAdmissionAdd", props.onRetryAdmission);
  const continueWaiting = asAction("workspaceAdmissionBrowseAction", props.onContinueAdmission);
  const abandon = asAction("workspaceAdmissionIgnore", props.onAbandonAdmission);

  if (props.reconciliation) {
    const primary = props.reconciliation.state === "waiting" ? continueWaiting ?? retry : retry;
    return { primary, secondary: withoutPrimary(primary, [retry, continueWaiting, abandon]) };
  }

  switch (props.status) {
    case "root-missing":
      return { primary: selectRoot, secondary: selectProject ? [selectProject] : [] };
    case "project-found": {
      const hasResolvedProject = Boolean(props.projectPath?.trim());
      if (!hasResolvedProject) {
        const primary = selectProject ?? browse;
        return { primary, secondary: withoutPrimary(primary, [selectProject, browse, ignore]) };
      }
      const primary = add ?? selectProject ?? browse;
      return { primary, secondary: withoutPrimary(primary, [selectProject, add, browse, ignore]) };
    }
    case "managed":
      return { secondary: remove ? [remove] : [] };
    case "browse":
      return { primary: add, secondary: withoutPrimary(add, [ignore]) };
    case "ignored": {
      const primary = add ?? browse;
      return { primary, secondary: withoutPrimary(primary, [add, browse]) };
    }
  }
}

/** Localization labels for the reconciliation state enum; unknown runtime values fall back to neutral copy. */
const RECONCILIATION_STATE_LABEL: Record<string, CopyKey> = {
  waiting: "workspaceAdmissionReconciliationWaiting",
  "retry-required": "workspaceAdmissionReconciliationRetryRequired",
};

const RECONCILIATION_LOCALE_TAG: Record<string, string> = {
  "zh-CN": "zh-CN",
  "en-US": "en-US",
  "es-ES": "es-ES",
  "fr-FR": "fr-FR",
  "de-DE": "de-DE",
  "ja-JP": "ja-JP",
  "ko-KR": "ko-KR",
  "pt-BR": "pt-BR",
};

/**
 * The reconciliation state renders in learner language: a localized state
 * label, the host's engineering `reason` string is never rendered raw, and
 * the timestamp only appears when it is a real date (the host defaults to
 * epoch 0 when no reconciliation time is known).
 */
function buildReconciliationCopy(reconciliation: NonNullable<WorkspaceAdmissionPanelProps["reconciliation"]>, t: (key: string) => string, language: string) {
  const stateLabel = t(RECONCILIATION_STATE_LABEL[reconciliation.state] ?? "workspaceAdmissionReconciliationStateUnknown");
  const updatedAt = new Date(reconciliation.updatedAt);
  const timestamp =
    !Number.isNaN(updatedAt.getTime()) && updatedAt.getFullYear() >= 2000
      ? t("workspaceAdmissionReconciliationUpdatedAt").replace(
          "{time}",
          updatedAt.toLocaleString(RECONCILIATION_LOCALE_TAG[language] ?? "en-US"),
        )
      : undefined;
  const hint = t(
    reconciliation.state === "waiting"
      ? "workspaceAdmissionReconciliationWaitingHint"
      : "workspaceAdmissionReconciliationRetryHint",
  );
  return { stateLabel, timestamp, hint };
}

export function WorkspaceAdmissionPanel(props: WorkspaceAdmissionPanelProps) {
  const { t, language } = useTranslation();
  const titleId = useId();
  const stateCopy = STATUS_COPY[props.status];
  const actions = resolveActions(props);
  // The entry strip is for choosing where to work: it shows while no project
  // is admitted yet, not while one is being set up or reconciled.
  const showProjectEntries =
    !props.reconciliation &&
    props.status !== "managed" &&
    Boolean(props.onSelectProject || props.onConnectRemoteProject || props.onCreateStudyProject);
  const projectName = props.projectName?.trim();
  const projectPath = props.projectPath?.trim();
  const reconciliationCopy = props.reconciliation
    ? buildReconciliationCopy(props.reconciliation, t, language)
    : null;

  return (
    <section className="workspace-admission" aria-labelledby={titleId} data-status={props.status}>
      <div className="workspace-admission__status" aria-live="polite">
        <span
          className={`workspace-admission__status-dot workspace-admission__status-dot--${props.status}`}
          aria-hidden="true"
        />
        <div className="workspace-admission__status-copy">
          <h3 id={titleId} className="workspace-admission__title">
            {t(stateCopy.label)}
          </h3>
          <p className="workspace-admission__detail">{t(stateCopy.detail)}</p>
          {props.subjectFamily === "literature" ? (
            <p className="workspace-admission__detail workspace-admission__detail--note">
              {t("workspaceAdmissionSubjectLiterature")}
            </p>
          ) : null}
        </div>
      </div>

      {props.reconciliation && reconciliationCopy ? (
        <div className="workspace-admission__reconciliation" role="status">
          <strong className="workspace-admission__reconciliation-state">
            {reconciliationCopy.stateLabel}
            {reconciliationCopy.timestamp ? ` · ${reconciliationCopy.timestamp}` : ""}
          </strong>
          <p className="workspace-admission__reconciliation-hint">{reconciliationCopy.hint}</p>
        </div>
      ) : null}

      {projectName || projectPath ? (
        <dl className="workspace-admission__project">
          {projectName ? (
            <div className="workspace-admission__project-row">
              <dt className="sr-only">{t("workspaceAdmissionProjectName")}</dt>
              <dd className="workspace-admission__project-name">{projectName}</dd>
            </div>
          ) : null}
          {projectPath ? (
            <div className="workspace-admission__project-row">
              <dt className="sr-only">{t("workspaceAdmissionProjectPath")}</dt>
              <dd className="workspace-admission__path" title={projectPath}>
                {projectPath}
              </dd>
            </div>
          ) : null}
        </dl>
      ) : null}

      {showProjectEntries ? (
        // The three kinds of project sit side by side, each one step away.
        <div className="workspace-admission__entries" data-testid="workspace-admission-entries">
          <span className="workspace-admission__entries-title">{t("workspaceAdmissionEntryTitle")}</span>
          <div className="workspace-admission__entry-options">
            {[
              ["workspaceAdmissionEntryLocal", props.onSelectProject],
              ["workspaceAdmissionEntryRemote", props.onConnectRemoteProject],
              ["workspaceAdmissionEntryStudy", props.onCreateStudyProject],
            ].map(([key, handler]) =>
              handler ? (
                <button
                  key={key as CopyKey}
                  type="button"
                  className="button button--ghost workspace-admission__entry-option"
                  onClick={handler as () => void}
                  disabled={props.disabled}
                >
                  {t(key as CopyKey)}
                </button>
              ) : null,
            )}
          </div>
        </div>
      ) : null}

      {actions.primary || actions.secondary.length > 0 ? (
        <div className="workspace-admission__actions">
          {actions.primary ? (
            <button
              type="button"
              className="button button--accent workspace-admission__primary-action"
              onClick={actions.primary.onClick}
              disabled={props.disabled}
            >
              {t(actions.primary.label)}
            </button>
          ) : null}
          {actions.secondary.length > 0 ? (
            <div className="workspace-admission__secondary-actions">
              {actions.secondary.map((action) => (
                <button
                  key={action.label}
                  type="button"
                  className="button button--ghost workspace-admission__secondary-action"
                  onClick={action.onClick}
                  disabled={props.disabled}
                >
                  {t(action.label)}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
