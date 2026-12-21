import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import type { PersistedWorkbenchState } from "../lib/types";
import { beginWorkbenchReview, navigateWorkbenchView } from "./actions";
import { useCoachStore } from "./coachStore";
import { applyHostMessageToStores } from "./hostMessageDispatcher";
import { useLibraryStore } from "./libraryStore";
import { useSettingsStore } from "./settingsStore";
import { useTrainingStore } from "./trainingStore";
import type { WorkbenchBootstrapState } from "./types";
import { useWorkspaceStore } from "./workspaceStore";

/**
 * Composed bootstrap snapshot hook with shallow slice selection.
 * Deliberately excludes `coachStore.streaming` (per-chunk updates never re-render App).
 */
export function useComposedBootstrapData(): WorkbenchBootstrapState {
  const ws = useWorkspaceStore(
    useShallow((s) => ({
      runtimeDataGeneration: s.runtimeDataGeneration,
      sessionHistoryRestored: s.sessionHistoryRestored,
      liveResourceFocus: s.liveResourceFocus,
      telemetryOptIn: s.telemetryOptIn,
      workspaceName: s.workspaceName,
      sessionLabel: s.sessionLabel,
      workspace: s.workspace,
      connection: s.connection,
      liveContext: s.liveContext,
      profile: s.profile,
      globalUserProfile: s.globalUserProfile,
      userRelationshipMaturity: s.userRelationshipMaturity,
      memory: s.memory,
      coachingState: s.coachingState,
      learnerState: s.learnerState,
      affectState: s.affectState,
      teachingDecision: s.teachingDecision,
      toneDecision: s.toneDecision,
      implementationGuide: s.implementationGuide,
      projectIdeas: s.projectIdeas,
      projectAdaptationGuide: s.projectAdaptationGuide,
      projectSources: s.projectSources,
      principleNotes: s.principleNotes,
      coachTurn: s.coachTurn,
      coachFocus: s.coachFocus,
      coachOrientation: s.coachOrientation,
      workspaceProjection: s.workspaceProjection,
      nextStepHint: s.nextStepHint,
      suggestedActions: s.suggestedActions,
      latestTokenUsage: s.latestTokenUsage,
    })),
  );
  const coach = useCoachStore(
    useShallow((s) => ({
      conversation: s.conversation,
      streamingState: s.streamingState,
      goal: s.goal,
    })),
  );
  const training = useTrainingStore(
    useShallow((s) => ({
      plan: s.plan,
      hasFormalPlan: s.hasFormalPlan,
      globalPlan: s.globalPlan,
      projectPlanLink: s.projectPlanLink,
      task: s.task,
      evaluation: s.evaluation,
      workspaceTrainingState: s.workspaceTrainingState,
      planRuntimeStatus: s.planRuntimeStatus,
      reviewQueueSummary: s.reviewQueueSummary,
      nextReviewDue: s.nextReviewDue,
      stageMaterials: s.stageMaterials,
    })),
  );
  const library = useLibraryStore(
    useShallow((s) => ({
      resources: s.resources,
      deletedResources: s.deletedResources,
      resourceSearch: s.resourceSearch,
    })),
  );
  const providerConfig = useSettingsStore((s) => s.providerConfig);

  return useMemo(
    () => ({
      ...ws,
      providerConfig,
      ...training,
      ...library,
      ...coach,
    }),
    [ws, providerConfig, training, library, coach],
  );
}

export function useComposedPersistedLayout(): PersistedWorkbenchState {
  const ws = useWorkspaceStore(
    useShallow((s) => ({
      learningSurfaceAlignment: s.learningSurfaceAlignment,
      activeView: s.activeView,
      learningDrawerOpen: s.learningDrawerOpen,
      learningSection: s.learningSection,
      appliedDraftIds: s.appliedDraftIds,
    })),
  );
  const coach = useCoachStore(
    useShallow((s) => ({
      composerDraft: s.composerDraft,
      composerDraftScope: s.composerDraftScope,
      composerDrafts: s.composerDrafts,
      composerSendPreference: s.composerSendPreference,
      activityDrafts: s.activityDrafts,
      composerBrowserSources: s.composerBrowserSources,
      composerResourceRefs: s.composerResourceRefs,
    })),
  );
  const resourceSearchMode = useLibraryStore((s) => s.resourceSearchMode);
  const settings = useSettingsStore(
    useShallow((s) => ({
      themePreference: s.themePreference,
      composerLanguage: s.composerLanguage,
      composerAnswerMode: s.composerAnswerMode,
      teachingStyle: s.teachingStyle,
      includeCurrentFile: s.includeCurrentFile,
      includeSelection: s.includeSelection,
      includeDiagnostics: s.includeDiagnostics,
      includeRelatedFiles: s.includeRelatedFiles,
      contextDetail: s.contextDetail,
      followCurrentFile: s.followCurrentFile,
      coachDefaults: s.coachDefaults,
      previewProviderConfig: s.previewProviderConfig,
    })),
  );

  return useMemo(
    () => ({
      ...settings,
      ...ws,
      resourceSearchMode,
      ...coach,
    }),
    [settings, ws, resourceSearchMode, coach],
  );
}

export function useFoundationStoreBindings() {
  const data = useComposedBootstrapData();
  const layout = useComposedPersistedLayout();
  const workspace = useWorkspaceStore(
    useShallow((s) => ({
      hasReceivedHostState: s.hasReceivedHostState,
      syncStatus: s.syncStatus,
      syncCursor: s.syncCursor,
      openLearningDrawer: s.openLearningDrawer,
      closeLearningDrawer: s.closeLearningDrawer,
      setLearningSection: s.setLearningSection,
      clearDockReturnNotice: s.clearDockReturnNotice,
    })),
  );
  const library = useLibraryStore(
    useShallow((s) => ({
      resourceOrganizationPending: s.resourceOrganizationPending,
      resourceRestoreContext: s.resourceRestoreContext,
      setResourceRestoreContext: s.setResourceRestoreContext,
    })),
  );
  const training = useTrainingStore(
    useShallow((s) => ({
      trainingRestoreContext: s.trainingRestoreContext,
      trainingReviewQueueRequested: s.trainingReviewQueueRequested,
    })),
  );
  const settings = useSettingsStore(
    useShallow((s) => ({
      setComposerLanguage: s.setComposerLanguage,
      setComposerAnswerMode: s.setComposerAnswerMode,
      setContextDetail: s.setContextDetail,
      setIncludeCurrentFile: s.setIncludeCurrentFile,
      setIncludeSelection: s.setIncludeSelection,
      setIncludeDiagnostics: s.setIncludeDiagnostics,
      setIncludeRelatedFiles: s.setIncludeRelatedFiles,
      setFollowCurrentFile: s.setFollowCurrentFile,
      setCoachDefaults: s.setCoachDefaults,
    })),
  );
  const coach = useCoachStore(
    useShallow((s) => ({
      setComposerDraft: s.setComposerDraft,
      goalMode: s.goalMode,
      goalText: s.goalText,
      goalPaused: s.goalPaused,
      startGoal: s.startGoal,
      pauseGoal: s.pauseGoal,
      resumeGoal: s.resumeGoal,
      clearGoal: s.clearGoal,
      restoreGoalForSession: s.restoreGoalForSession,
      applyServerGoal: s.applyServerGoal,
      streamingIsStreaming: s.streaming.isStreaming,
      streamingStreamMessageId: s.streaming.streamMessageId,
      streamingStreamError: s.streaming.streamError,
      streamingCompletionStopReason: s.streaming.completionStopReason,
      streamingReliabilityPhase: s.streaming.reliabilityPhase,
      streamingReliabilityOutcome: s.streaming.reliabilityOutcome,
      streamingCompletionNextStepRequiresConfirmation:
        s.streaming.completionNextStepRequiresConfirmation === true,
      streamingAgentic: s.streaming.agentic === true,
    })),
  );
  return {
    data,
    layout,
    ...workspace,
    ...library,
    ...training,
    ...settings,
    ...coach,
    setActiveView: navigateWorkbenchView,
    beginTrainingReview: beginWorkbenchReview,
    applyRawHostMessage: applyHostMessageToStores,
  };
}
