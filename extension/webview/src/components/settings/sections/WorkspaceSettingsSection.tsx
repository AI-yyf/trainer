import {
  SummaryCard
} from "../SettingsControls";

import { trainerCommands } from "../../../../../../shared/src/commands";
import { resolveCopy as resolveWorkbenchCopy } from "../../../lib/i18n/copy";
import { REMOTE_SUPPORT_COPY,remoteSupportStateView } from "../../../lib/i18n/segments/remoteSupportCopy";
import { isBrowserSidePanelSurface, postMessage as postWebviewMessage } from "../../../lib/vscode";
import { browserSyncStatusCopy } from "../useBrowserCompanionStatus";
import { useWorkbenchState } from "../../../app/useWorkbenchState";
import { WorkspaceAuthoritySummary } from "../../coach/parts/WorkspaceAuthoritySummary";
import { ActionButton } from "../../common/ActionButton";
import { FileIcon, RefreshIcon, RemoteIcon, UploadIcon } from "../../icons";
import { DataFolderIcon,ReloadIcon } from "../../icons/inline";
import { SettingsPreferencesIcon } from "../../icons/navigation/settingsNav";
import {
  settingsStatusPhrase
} from "../coachSettingsHelpers";
import { settingsText } from "../settingsText";
import type { CoachSettingsSheetController } from "../useCoachSettingsSheetController";
import { WorkspaceRootRecoveryPanel } from "../WorkspaceRootRecoveryPanel";

const KERNEL_UNAVAILABLE_COPY: Record<string, string> = {
  "zh-CN": "当前系统暂不支持内核级隔离执行环境（如 Windows），脚本运行已自动禁用以保障安全；资料阅读、笔记整理与项目测试检查仍可正常使用。",
  "en-US": "OS kernel isolation is unavailable on this platform (such as Windows), so script execution is safely disabled; reading, notes, and project checks work normally.",
  "es-ES": "El aislamiento del núcleo no está disponible en esta plataforma (como Windows), por lo que la ejecución de scripts está desactivada; la lectura y comprobaciones funcionan con normalidad.",
  "fr-FR": "L'isolation au niveau du noyau n'est pas disponible sur ce système (comme Windows), l'exécution de scripts est désactivée ; la lecture et les vérifications restent disponibles.",
  "de-DE": "Kernel-Isolation ist auf dieser Plattform (etwa Windows) nicht verfügbar; Skriptausführung ist deaktiviert, Lesen, Notizen und Projektprüfungen funktionieren wie gewohnt.",
  "ja-JP": "この環境（Windows など）では OS カーネル分離を利用できないためスクリプト実行は無効化されています。資料閲覧・ノート・プロジェクト検証は通常どおり利用できます。",
  "ko-KR": "현재 운영체제(Windows 등)에서는 커널 격리 실행을 지원하지 않아 스크립트 실행이 안전하게 비활성화되어 있으며, 자료 열람·노트·프로젝트 검사는 정상 작동합니다.",
  "pt-BR": "O isolamento de núcleo não está disponível nesta plataforma (como Windows), portanto a execução de scripts fica desativada; leitura, notas e verificações funcionam normalmente.",
};

interface WorkspaceSettingsSectionProps {
  controller: CoachSettingsSheetController;
}

export function WorkspaceSettingsSection({ controller }: WorkspaceSettingsSectionProps) {
  const {
    workspaceAuthority,
    companionInstallState,
    resourceSandbox,
    trainerWorkspace,
    remoteWorkspaceName,
    language,
    onRefreshWorkspaceAuthority,
    onChooseTrainerWorkspaceRoot,
    onMigrateTrainerWorkspaceRoot,
    onBackupTrainerWorkspace,
    onRestoreTrainerWorkspaceBackup,
    onChooseManagedDataFolder,
    onResetManagedDataFolder,
    onRemoveTrainerProject,
    onMoveManagedDataUnderRoot,
    copy,
    settingsGlobalCopy,
    managedDataSourceLabel,
    showManagedDataRecommendedCard,
    showManagedDataCustomCard,
    showManagedDataFallbackNote,
    managedDataUnderRoot,
    addedProjectRows,
  } = controller;
  const workspaceName = useWorkbenchState((state) => state.data.workspaceName);
  const capabilitySummary = useWorkbenchState((state) => state.data.memory.sandboxState?.capabilitySummary);
  if (isBrowserSidePanelSurface()) {
    const sidePanelCopy = browserSyncStatusCopy(language);
    return (
      <>
        <header className="settings-section-head">
          <span id="settings-section-workspace-title" className="eyebrow">
            {resolveWorkbenchCopy(language).workspaceRootControl}
          </span>
        </header>
        <div className="settings-sheet__minor-body">
          <section className="settings-sheet__workspace-card" data-testid="sidepanel-workspace-settings">
            <div className="settings-sheet__authority-block-head">
              <span className="eyebrow">{sidePanelCopy.sidePanelWorkspaceTitle}</span>
            </div>
            {workspaceName ? (
              <div className="settings-sheet__summary-grid">
                <SummaryCard label={copy.currentWorkspace} value={workspaceName} />
              </div>
            ) : null}
            <p className="settings-sheet__note settings-sheet__note--compact">
              {sidePanelCopy.sidePanelWorkspaceHint}
            </p>
            <div className="settings-actions settings-actions--compact">
              <button
                type="button"
                className="button button--accent"
                data-testid="sidepanel-workspace-open-vscode"
                onClick={() =>
                  postWebviewMessage({ type: "ui/openInVsCode", payload: { target: "settings" } })
                }
              >
                {sidePanelCopy.openSettingsInVsCode}
              </button>
            </div>
          </section>
        </div>
      </>
    );
  }
  const skillRuntime =
    capabilitySummary && typeof capabilitySummary.skill_runtime_status === "object"
      ? (capabilitySummary.skill_runtime_status as Record<string, unknown>)
      : undefined;
  const execCapability =
    capabilitySummary && typeof capabilitySummary.library_exec_status === "object"
      ? (capabilitySummary.library_exec_status as Record<string, unknown>)
      : undefined;
  const kernelSandboxUnavailable =
    skillRuntime?.reason_code === "kernel_sandbox_unavailable" ||
    execCapability?.reason_code === "kernel_sandbox_unavailable";

  return (
    <>
          <header className="settings-section-head">
            <span id="settings-section-workspace-title" className="eyebrow">
              {resolveWorkbenchCopy(language).workspaceRootControl}
            </span>
          </header>
          <div className="settings-sheet__minor-body">
            <WorkspaceRootRecoveryPanel
              trainerWorkspace={trainerWorkspace}
              onChooseRoot={onChooseTrainerWorkspaceRoot}
            />
            {resourceSandbox ? (
              <section className="settings-sheet__workspace-card" data-settings-subsection="data-area">
                <div className="settings-sheet__authority-block-head">
                  <span className="eyebrow">{copy.workspaceDataArea}</span>
                </div>
                <p className="settings-sheet__note settings-sheet__note--compact">
                  {managedDataUnderRoot
                    ? copy.workspaceDataUnderRoot
                    : copy.workspaceDataInAppFolder}
                </p>
                {!managedDataUnderRoot ? (
                  <div className="settings-actions settings-actions--compact">
                    <ActionButton
                      fullWidth={false}
                      icon={<DataFolderIcon size={14} />}
                      label={copy.workspaceDataMoveUnderRoot}
                      detail={settingsText(language, "移动数据并重启后端", "Move data and restart")}
                      onClick={onMoveManagedDataUnderRoot}
                    />
                  </div>
                ) : null}
              </section>
            ) : null}

            <section className="settings-sheet__workspace-card" data-settings-subsection="added-projects">
              <div className="settings-sheet__authority-block-head">
                <span className="eyebrow">{copy.addedProjects}</span>
              </div>
              {addedProjectRows.length === 0 ? (
                <p className="settings-sheet__note settings-sheet__note--compact">
                  {copy.addedProjectsEmpty}
                </p>
              ) : (
                <ul className="settings-added-projects" role="list">
                  {addedProjectRows.map((project) => (
                    <li
                      key={project.projectPath}
                      className="settings-added-projects__row"
                      data-added-project-current={project.isCurrent ? "true" : undefined}
                    >
                      <div className="settings-added-projects__copy">
                        <span className="settings-added-projects__name" title={project.projectPath}>
                          {project.projectName}
                          {project.isCurrent ? (
                            <span className="settings-added-projects__badge">
                              {copy.addedProjectsCurrent}
                            </span>
                          ) : project.adoptionMode === "browse" ? (
                            <span className="settings-added-projects__badge settings-added-projects__badge--browse">
                              {copy.addedProjectsBrowse}
                            </span>
                          ) : null}
                        </span>
                        <span
                          className="settings-sheet__path-value settings-added-projects__path"
                          title={project.projectPath}
                        >
                          {project.projectPath}
                        </span>
                      </div>
                      {onRemoveTrainerProject ? (
                        <button
                          type="button"
                          className="toolbar-button settings-added-projects__remove"
                          onClick={() => onRemoveTrainerProject(project.projectPath)}
                        >
                          {copy.projectRemove}
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
              <p className="settings-sheet__note settings-sheet__note--compact">
                {copy.projectRemoveNote}
              </p>
            </section>
            {remoteWorkspaceName ? <section className="settings-sheet__workspace-card" data-settings-subsection="remote-support">
                {(() => {
                  const remoteSupportCopy = REMOTE_SUPPORT_COPY[language];
                  const view = remoteSupportStateView(language, companionInstallState);
                  return (
                    <>
                <div className="settings-sheet__authority-block-head">
                  <span className="eyebrow">
                    <RemoteIcon size={12} />
                    {remoteSupportCopy.sectionTitle}
                  </span>
                </div>
                <div className="settings-sheet__summary-grid">
                  <SummaryCard
                    label={remoteSupportCopy.remoteHost}
                    value={remoteWorkspaceName}
                  />
                </div>
                <p className="settings-sheet__note settings-sheet__note--compact">
                  {remoteSupportCopy.intro}
                </p>
                                      {view.note ? (
                        <p className="settings-sheet__note settings-sheet__note--compact">{view.note}</p>
                      ) : null}
                      <button
                        type="button"
                        className="toolbar-button"
                        disabled={view.disabled}
                        onClick={() =>
                          postWebviewMessage({
                            type: "command/execute",
                            payload: { commandId: trainerCommands.remoteInstallCompanion },
                          })
                        }
                      >
                        {view.button}
                      </button>
                    </>
                  );
                })()}
            </section> : null}

            <details className="settings-sheet__workspace-card settings-workspace-advanced" data-settings-subsection="workspace-advanced">
              <summary>{copy.workspaceAdvanced}</summary>
              <div className="settings-sheet__stack settings-sheet__stack--tight">
                {resourceSandbox ? (
                  <>
                    <div className="settings-actions settings-actions--compact">
                      <ActionButton
                        fullWidth={false}
                        icon={<DataFolderIcon size={14} />}
                        label={copy.managedDataFolderChoose}
                        detail={settingsText(language, "切换并重启后端", "Switch and restart")}
                        onClick={onChooseManagedDataFolder}
                      />
                      <ActionButton
                        fullWidth={false}
                        icon={<ReloadIcon size={14} />}
                        label={copy.managedDataFolderReset}
                        detail={settingsText(language, "回到推荐目录", "Return to recommended")}
                        onClick={onResetManagedDataFolder}
                      />
                    </div>
                    <div className="settings-sheet__summary-grid">
                      <SummaryCard
                        label={copy.effectiveNow}
                        value={
                          <span
                            className="settings-sheet__path-value"
                            title={resourceSandbox.effectivePath}
                          >
                            {resourceSandbox.effectivePath}
                          </span>
                        }
                        detail={managedDataSourceLabel}
                      />
                      {showManagedDataRecommendedCard ? (
                        <SummaryCard
                          label={copy.managedDataFolderRecommended}
                          value={
                            <span
                              className="settings-sheet__path-value"
                              title={resourceSandbox.defaultPath}
                            >
                              {resourceSandbox.defaultPath}
                            </span>
                          }
                        />
                      ) : null}
                      {showManagedDataCustomCard ? (
                        <SummaryCard
                          label={copy.managedDataFolderCustom}
                          value={
                            <span
                              className="settings-sheet__path-value"
                              title={resourceSandbox.configuredPath}
                            >
                              {resourceSandbox.configuredPath}
                            </span>
                          }
                        />
                      ) : null}
                    </div>
                    {showManagedDataFallbackNote ? (
                      <p className="settings-sheet__note settings-sheet__note--compact">
                        {copy.managedDataFolderFallbackNote}
                      </p>
                    ) : null}
                  </>
                ) : null}
                <div className="settings-actions settings-actions--compact">
                  <ActionButton
                    fullWidth={false}
                    icon={<RefreshIcon size={14} />}
                    label={settingsGlobalCopy.workspaceRootMigrate}
                    detail={settingsGlobalCopy.workspaceRootMigrateDetail}
                    onClick={onMigrateTrainerWorkspaceRoot}
                  />
                  <ActionButton
                    fullWidth={false}
                    icon={<FileIcon size={14} />}
                    label={settingsGlobalCopy.workspaceRootBackup}
                    detail={settingsGlobalCopy.workspaceRootBackupDetail}
                    onClick={onBackupTrainerWorkspace}
                  />
                  <ActionButton
                    fullWidth={false}
                    icon={<UploadIcon size={14} />}
                    label={settingsGlobalCopy.workspaceRootRestore}
                    detail={settingsGlobalCopy.workspaceRootRestoreDetail}
                    onClick={onRestoreTrainerWorkspaceBackup}
                  />
                </div>
                <div className="settings-sheet__authority-block">
                  <div className="settings-sheet__authority-block-head">
                    <span className="eyebrow">{copy.currentWorkspace}</span>
                    <ActionButton
                      fullWidth={false}
                      icon={<ReloadIcon size={14} />}
                      label={copy.refreshWorkspaceAuthority}
                      detail={settingsStatusPhrase(language, "rereadSandboxBoundary")}
                      onClick={onRefreshWorkspaceAuthority}
                    />
                  </div>
                  {kernelSandboxUnavailable ? (
                    <p
                      className="settings-sheet__note settings-sheet__note--compact"
                      data-testid="settings-kernel-sandbox-unavailable"
                    >
                      {KERNEL_UNAVAILABLE_COPY[language] ?? KERNEL_UNAVAILABLE_COPY["en-US"]}
                    </p>
                  ) : null}
                  {workspaceAuthority ? (
                    <WorkspaceAuthoritySummary
                      language={language}
                      authority={workspaceAuthority}
                      className="workspace-authority-summary--compact"
                    />
                  ) : (
                    <div className="empty-state settings-sheet__authority-empty">
                      <span className="empty-state__icon" aria-hidden="true">
                        <SettingsPreferencesIcon size={16} />
                      </span>
                      <span className="empty-state__title">{copy.workspaceAuthorityEmpty}</span>
                    </div>
                  )}
                </div>
              </div>
            </details>
          </div>
    </>
  );
}
