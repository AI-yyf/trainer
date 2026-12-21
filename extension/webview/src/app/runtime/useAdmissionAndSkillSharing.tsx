import { appUiCopy } from "../../lib/i18n/appUiCopy";
import { useWorkspaceAdmissionFlow } from "../useWorkspaceAdmissionController";
import type { AfterTrainingAttemptStage } from "./types";

export function useAdmissionAndSkillSharing(ctx: AfterTrainingAttemptStage) {
  const {
    data,
    layout,
    setComposerDraft,
    setOperationMessage,
    skillImportText,
    setSkillImportText,
    settingsActionState,
    setSettingsActionState,
    pendingPostAdmissionSendRef,
    trainerWorkspaceAdmission,
    workspaceSessionBlocked,
    runWorkspaceAdmissionCommand,
    providerDraft,
    setProviderDraft,
    streaming,
    isBrowserPreview,
    handleSubmitRef,
    sendTurnRef,
    openProviderSetup,
    setComposerAttachments,
    providerSendState,
    providerCanCoachNow,
    providerBlockReason,
    providerSetupState,
    firstLookSummary,
    liveSandboxState,
    customSkills,
    installCustomSkillFromPaste,
    copyCustomSkillShare,
    saveProviderDraft,
    capabilitySendBlocked,
  } = ctx;

  const renderSkillSharing = () => (
    <details className="template-disclosure">
      <summary>{appUiCopy(layout.composerLanguage, "分享")}</summary>
      <div>
        {customSkills.map((skill) => (
          <div className="template-context" key={skill.id}>
            <span>
              {skill.trigger} · {skill.title}
            </span>
            <button
              type="button"
              className="template-back"
              onClick={() => void copyCustomSkillShare(skill)}
            >
              {appUiCopy(layout.composerLanguage, "复制分享包")}
            </button>
          </div>
        ))}
        <textarea
          className="settings-skill-import"
          value={skillImportText}
          placeholder={appUiCopy(layout.composerLanguage, "粘贴技能分享包 JSON 进行安装")}
          aria-label={appUiCopy(layout.composerLanguage, "安装技能")}
          rows={2}
          onChange={(event) => setSkillImportText(event.target.value)}
        />
        <button
          type="button"
          className="button button--ghost"
          disabled={!skillImportText.trim()}
          onClick={installCustomSkillFromPaste}
        >
          {appUiCopy(layout.composerLanguage, "安装技能")}
        </button>
      </div>
    </details>
  );

  const providerSetupAction = {
    primary: { label: providerSetupState.actionLabel },
  };

  const { onboarding, onboardingWizard, workspaceAdmissionContent } = useWorkspaceAdmissionFlow({
    trainerWorkspaceAdmission,
    workspaceSessionBlocked,
    windowTrusted: data.memory.workspace?.windowTrusted === true,
    liveSandboxCapabilitySummary: liveSandboxState?.capabilitySummary as
      | Record<string, unknown>
      | undefined,
    firstLookSubjectFamily: firstLookSummary?.subjectFamily,
    providerConfig: data.providerConfig,
    providerSendBlocked: providerSendState.blocked,
    providerCanCoachNow,
    providerBlockReason,
    capabilitySendBlocked,
    isStreaming: streaming.isStreaming,
    isBrowserPreview,
    composerLanguage: layout.composerLanguage,
    providerDraft,
    setProviderDraft,
    settingsActionState,
    setSettingsActionState,
    setOperationMessage,
    setComposerDraft,
    setComposerAttachments,
    pendingPostAdmissionSendRef,
    handleSubmitRef,
    sendTurnRef,
    runWorkspaceAdmissionCommand,
    saveProviderDraft,
    openProviderSetup,
  });

  return {
    onboarding,
    onboardingWizard,
    workspaceAdmissionContent,
    renderSkillSharing,
    providerSetupAction,
  };
}
