import { useProviderReadinessState } from "../useCoachSettingsController";
import { useComposerProviderController } from "../useComposerProviderController";
import type { AfterHostStage } from "./types";

export function useProviderComposerSetup(ctx: AfterHostStage) {
  const {
    data,
    layout,
    setActiveView,
    setOperationMessage,
    workspaceAuthority,
    previewSessionId,
    setPreviewSessionId,
    setOpenMenu,
    isBrowserPreview,
    activeView,
    composerModelActionDensity,
    applyPreviewHostMessages,
  } = ctx;
  const {
    providerSendState,
    providerImageInputState,
    capabilityVerdict,
    providerCanCoachNow,
    providerSupportsFormalPlanTools,
    providerCanMutateFormalPlan,
    formalPlanCapabilityMessage,
    providerToolsExplicitlyUnsupported,
    agentToolsCapabilityMessage,
    providerBlockReason,
    blockedComposerGuidance,
    providerCoachNotice,
    providerSetupState,
    displayConnectionState,
  } = useProviderReadinessState({
    data,
    composerLanguage: layout.composerLanguage,
    activeView,
    workspaceAuthority,
  });
  const shouldShowNeutralEmptyState =
    data.conversation.length === 0 && (!providerCanCoachNow || Boolean(providerBlockReason));
  const coachWelcomeVisible =
    data.conversation.length === 0 && providerCanCoachNow && !shouldShowNeutralEmptyState;
  const hasDurableCoachContext = Boolean(
    data.memory.activeThread ||
      data.memory.memoryEvidence.length > 0 ||
      data.memory.workspaceUnderstanding ||
      data.plan?.id ||
      data.profile.goals.length > 0 ||
      data.profile.targetProject?.trim() ||
      data.profile.projectContext?.trim() ||
      data.memory.workspace?.projectContext?.trim(),
  );
  const isFirstCoachConversation =
    !data.conversation.some((message) => message.role === "user") &&
    !hasDurableCoachContext;
  const composerProvider = useComposerProviderController({
    providerConfig: data.providerConfig,
    composerLanguage: layout.composerLanguage,
    composerModelActionDensity,
    isBrowserPreview,
    previewSessionId,
    setPreviewSessionId,
    applyPreviewHostMessages,
    setActiveView,
    setOpenMenu,
    setOperationMessage,
  });

  return {
    providerSendState,
    providerImageInputState,
    capabilityVerdict,
    providerCanCoachNow,
    providerSupportsFormalPlanTools,
    providerCanMutateFormalPlan,
    formalPlanCapabilityMessage,
    providerToolsExplicitlyUnsupported,
    agentToolsCapabilityMessage,
    providerBlockReason,
    blockedComposerGuidance,
    providerCoachNotice,
    providerSetupState,
    displayConnectionState,
    composerHasSavedProfiles: composerProvider.composerHasSavedProfiles,
    composerProviderCopy: composerProvider.composerProviderCopy,
    composerModelButtonDisplayLabel: composerProvider.composerModelButtonDisplayLabel,
    composerModelButtonTitle: composerProvider.composerModelButtonTitle,
    composerProviderMenuItems: composerProvider.composerProviderMenuItems,
    composerModelQuery: composerProvider.composerModelQuery,
    setComposerModelQuery: composerProvider.setComposerModelQuery,
    filteredComposerProviderMenuItems: composerProvider.filteredComposerProviderMenuItems,
    toggleComposerModelMenu: composerProvider.toggleComposerModelMenu,
    refreshComposerProviderModels: composerProvider.refreshComposerProviderModels,
    switchComposerProviderModel: composerProvider.switchComposerProviderModel,
    switchComposerProviderModelForProfile: composerProvider.switchComposerProviderModelForProfile,
    setComposerProviderThinking: composerProvider.setComposerProviderThinking,
    shouldShowNeutralEmptyState,
    coachWelcomeVisible,
    isFirstCoachConversation,
  };
}
