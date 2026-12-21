import type { PersistedWorkbenchState } from "../lib/types";
import { useCoachStore } from "./coachStore";
import { useLibraryStore } from "./libraryStore";
import { useSettingsStore } from "./settingsStore";
import { useTrainingStore } from "./trainingStore";
import type { WorkbenchBootstrapState } from "./types";
import { useWorkspaceStore } from "./workspaceStore";

export function composeBootstrapData(): WorkbenchBootstrapState {
  const ws = useWorkspaceStore.getState();
  const coach = useCoachStore.getState();
  const training = useTrainingStore.getState();
  const library = useLibraryStore.getState();
  const settings = useSettingsStore.getState();
  return {
    runtimeDataGeneration: ws.runtimeDataGeneration,
    sessionHistoryRestored: ws.sessionHistoryRestored,
    liveResourceFocus: ws.liveResourceFocus,
    telemetryOptIn: ws.telemetryOptIn,
    workspaceName: ws.workspaceName,
    sessionLabel: ws.sessionLabel,
    workspace: ws.workspace,
    connection: ws.connection,
    providerConfig: settings.providerConfig,
    liveContext: ws.liveContext,
    profile: ws.profile,
    globalUserProfile: ws.globalUserProfile,
    userRelationshipMaturity: ws.userRelationshipMaturity,
    plan: training.plan,
    hasFormalPlan: training.hasFormalPlan,
    goal: coach.goal,
    globalPlan: training.globalPlan,
    projectPlanLink: training.projectPlanLink,
    task: training.task,
    evaluation: training.evaluation,
    memory: ws.memory,
    workspaceTrainingState: training.workspaceTrainingState,
    stageMaterials: training.stageMaterials,
    coachingState: ws.coachingState,
    learnerState: ws.learnerState,
    affectState: ws.affectState,
    teachingDecision: ws.teachingDecision,
    toneDecision: ws.toneDecision,
    implementationGuide: ws.implementationGuide,
    projectIdeas: ws.projectIdeas,
    projectAdaptationGuide: ws.projectAdaptationGuide,
    projectSources: ws.projectSources,
    principleNotes: ws.principleNotes,
    coachTurn: ws.coachTurn,
    coachFocus: ws.coachFocus,
    coachOrientation: ws.coachOrientation,
    planRuntimeStatus: training.planRuntimeStatus,
    workspaceProjection: ws.workspaceProjection,
    nextStepHint: ws.nextStepHint,
    reviewQueueSummary: training.reviewQueueSummary,
    nextReviewDue: training.nextReviewDue,
    streamingState: coach.streamingState,
    latestTokenUsage: ws.latestTokenUsage,
    resources: library.resources,
    deletedResources: library.deletedResources,
    resourceSearch: library.resourceSearch,
    conversation: coach.conversation,
    suggestedActions: ws.suggestedActions,
  };
}

export function composePersistedLayout(): PersistedWorkbenchState {
  const ws = useWorkspaceStore.getState();
  const coach = useCoachStore.getState();
  const library = useLibraryStore.getState();
  const settings = useSettingsStore.getState();
  return {
    themePreference: settings.themePreference,
    learningSurfaceAlignment: ws.learningSurfaceAlignment,
    activeView: ws.activeView,
    learningDrawerOpen: ws.learningDrawerOpen,
    learningSection: ws.learningSection,
    composerLanguage: settings.composerLanguage,
    composerAnswerMode: settings.composerAnswerMode,
    teachingStyle: settings.teachingStyle,
    resourceSearchMode: library.resourceSearchMode,
    includeCurrentFile: settings.includeCurrentFile,
    includeSelection: settings.includeSelection,
    includeDiagnostics: settings.includeDiagnostics,
    includeRelatedFiles: settings.includeRelatedFiles,
    contextDetail: settings.contextDetail,
    followCurrentFile: settings.followCurrentFile,
    coachDefaults: settings.coachDefaults,
    composerDraft: coach.composerDraft,
    composerDraftScope: coach.composerDraftScope,
    composerDrafts: coach.composerDrafts,
    composerSendPreference: coach.composerSendPreference,
    activityDrafts: coach.activityDrafts,
    appliedDraftIds: ws.appliedDraftIds,
    composerBrowserSources: coach.composerBrowserSources,
    composerResourceRefs: coach.composerResourceRefs,
    previewProviderConfig: settings.previewProviderConfig,
  };
}

export function applyLayoutToStores(nextLayout: PersistedWorkbenchState): void {
  useWorkspaceStore.setState({
    activeView: nextLayout.activeView,
    learningDrawerOpen: nextLayout.learningDrawerOpen === true,
    learningSection: nextLayout.learningSection ?? "goal",
    learningSurfaceAlignment: nextLayout.learningSurfaceAlignment,
    appliedDraftIds: nextLayout.appliedDraftIds ?? [],
  });
  useCoachStore.setState({
    composerDraft: nextLayout.composerDraft,
    composerDraftScope: nextLayout.composerDraftScope,
    composerDrafts: nextLayout.composerDrafts,
    composerSendPreference: nextLayout.composerSendPreference ?? "jump",
    activityDrafts: nextLayout.activityDrafts,
    composerBrowserSources: nextLayout.composerBrowserSources,
    composerResourceRefs: nextLayout.composerResourceRefs,
  });
  useLibraryStore.setState({
    resourceSearchMode: nextLayout.resourceSearchMode,
  });
  useSettingsStore.setState({
    themePreference: nextLayout.themePreference,
    composerLanguage: nextLayout.composerLanguage,
    composerAnswerMode: nextLayout.composerAnswerMode,
    teachingStyle: nextLayout.teachingStyle,
    includeCurrentFile: nextLayout.includeCurrentFile,
    includeSelection: nextLayout.includeSelection,
    includeDiagnostics: nextLayout.includeDiagnostics,
    includeRelatedFiles: nextLayout.includeRelatedFiles,
    contextDetail: nextLayout.contextDetail,
    followCurrentFile: nextLayout.followCurrentFile,
    coachDefaults: nextLayout.coachDefaults,
    previewProviderConfig: nextLayout.previewProviderConfig,
  });
}

export function applyBootstrapSnapshotToStores(data: WorkbenchBootstrapState): void {
  useWorkspaceStore.setState({
    runtimeDataGeneration: data.runtimeDataGeneration,
    sessionHistoryRestored: data.sessionHistoryRestored,
    liveResourceFocus: data.liveResourceFocus,
    telemetryOptIn: data.telemetryOptIn,
    workspaceName: data.workspaceName,
    sessionLabel: data.sessionLabel,
    workspace: data.workspace,
    connection: data.connection,
    liveContext: data.liveContext,
    profile: data.profile,
    globalUserProfile: data.globalUserProfile,
    userRelationshipMaturity: data.userRelationshipMaturity,
    memory: data.memory,
    coachingState: data.coachingState,
    learnerState: data.learnerState,
    affectState: data.affectState,
    teachingDecision: data.teachingDecision,
    toneDecision: data.toneDecision,
    implementationGuide: data.implementationGuide,
    projectIdeas: data.projectIdeas,
    projectAdaptationGuide: data.projectAdaptationGuide,
    projectSources: data.projectSources,
    principleNotes: data.principleNotes,
    coachTurn: data.coachTurn,
    coachFocus: data.coachFocus,
    coachOrientation: data.coachOrientation,
    workspaceProjection: data.workspaceProjection,
    nextStepHint: data.nextStepHint,
    suggestedActions: data.suggestedActions,
    latestTokenUsage: data.latestTokenUsage,
  });
  useCoachStore.setState({
    conversation: data.conversation,
    streamingState: data.streamingState,
    goal: data.goal,
  });
  useTrainingStore.setState({
    plan: data.plan,
    hasFormalPlan: data.hasFormalPlan,
    globalPlan: data.globalPlan,
    projectPlanLink: data.projectPlanLink,
    task: data.task,
    evaluation: data.evaluation,
    workspaceTrainingState: data.workspaceTrainingState,
    planRuntimeStatus: data.planRuntimeStatus,
    reviewQueueSummary: data.reviewQueueSummary,
    nextReviewDue: data.nextReviewDue,
  });
  useLibraryStore.setState({
    resources: data.resources,
    deletedResources: data.deletedResources,
    resourceSearch: data.resourceSearch,
  });
  useSettingsStore.setState({
    providerConfig: data.providerConfig,
  });
}
