import type { CompanionInstallState } from "../../../../shared/src/companionInstallState";
import {
  COACH_FIRST_SIDEBAR_VIEWS,
  normalizeLearningSection,
  normalizeSidebarView,
  normalizeTeachingStyle,
  WORKBENCH_ROUTES,
  type ActiveThread,
  type ActiveTrainingCardRouting,
  type ActiveWorkbenchView,
  type AffectState,
  type AgentRole,
  type AgentState,
  type BootstrapData,
  type CapabilityFlags,
  type CapabilityGrowthEvent,
  type CapabilityProfileEntry,
  type CoachAction,
  type CoachAnswerMode,
  type CoachDefaults,
  type CoachFocusView,
  type CoachingAdaptationProfile,
  type CoachingState,
  type CoachMemoryScope,
  type CoachOrientationView,
  type CoachTurnSummary,
  type ComposerLanguage,
  type ConnectionStatus,
  type ConversationArtifact,
  type ConversationArtifactKind,
  type ConversationAttachment,
  type ConversationMessage,
  type CrossDomainCapabilityOverview,
  type DeletedResource,
  type EvaluationCheck,
  type EvaluationReport,
  type EvidenceItem,
  type EvidenceQueue,
  type FirstLookSummary,
  type GlobalMemoryProjection,
  type GlobalPlan,
  type GlobalPlanProjectLink,
  type GlobalUserProfile,
  type GoalSession,
  type ImplementationGuide,
  type LearnerState,
  type LearningActivity,
  type LearningPlan,
  type LearningSection,
  type LiveContext,
  type ManagedDataFolder,
  type MemoryLayerView,
  type MemorySnapshot,
  type NextStepHint,
  type PersonalMemoryItem,
  type PersonalMemoryKind,
  type PersonalMemoryProvenance,
  type PersonalMemorySearchHit,
  type PersonalMemoryStatus,
  type PlanChangeCandidate,
  type PlanRuntimeReviewPoint,
  type PlanRuntimeStatus,
  type PlanStage,
  type PrincipleNote,
  type ProjectAdaptationGuide,
  type ProjectIdea,
  type ProjectProfileOverride,
  type ProjectSourceSuggestion,
  type ProviderCapabilityEvidence,
  type ProviderCapabilityVerificationState,
  type ProviderConfig,
  type ProviderConfigView,
  type ProviderLastTestResult,
  type ProviderModelTokenLimit,
  type ProviderProtocol,
  type ProviderSummary,
  type ProviderThinkingConfig,
  type RelationshipMaturityTier,
  type ResearchApproval,
  type ResearchBriefView,
  type ResearchCheckpoint,
  type ResearchCitationPin,
  type ResearchPreparation,
  type ResearchProject,
  type ResearchSchedule,
  type ResearchScheduleStatus,
  type ResearchScheduleThemeStatus,
  type ResearchState,
  type ResearchTheme,
  type ResearchThread,
  type ResourceCaptureReceipt,
  type ResourceDetailRecord,
  type ResourceRecord,
  type ResourceSearchMode,
  type ResourceSearchState,
  type ResourceTrainingHandoffOutcome,
  type ResourceTrainingHandoffReason,
  type ResourceTrainingHandoffResult,
  type ResourceVersionCheckResult,
  type ReviewArtifactSummary,
  type ReviewCadence,
  type ReviewQueueItem,
  type ReviewReminderMode,
  type SandboxPreview,
  type SandboxState,
  type ScenarioLabSummary,
  type ScheduleCadence,
  type SidebarView,
  type StageMaterialItem,
  type SubPlan,
  type SuggestedAction,
  type TaskSpec,
  type TeachingDecision,
  type TeachingStyle,
  type ThemeStatus,
  type TheoryDrillQuestion,
  type TheoryDrillSummary,
  type ThinkingEntry,
  type ToneDecision,
  type TopicThreadState,
  type TrainerCommandCatalogItem,
  type TrainerCustomSkill,
  type TrainerMessagePart,
  type TrainerProjectAdmissionStatus,
  type TrainerProjectListEntry,
  type TrainerProjectsList,
  type TrainerStreamingState,
  type TrainerWorkspaceAdmission,
  type TrainerWorkspaceReconciliation,
  type TrainerWorkspaceReconciliationAction,
  type TrainerWorkspaceReconciliationState,
  type TrainingBlockedCardCandidate,
  type TrainingCardCandidate,
  type TrainingCardType,
  type TrainingConversationCandidateType,
  type TrainingEventLedgerEntry,
  type TrainingHandoff,
  type TrainingLearningFamily,
  type TrainingLearningSubtype,
  type TrainingNextHop,
  type TrainingNextHopCandidateType,
  type TrainingProjectScope,
  type TrainingReliability,
  type TrainingSkillDimensionKey,
  type TrainingSkillDimensionState,
  type TrainingSkillEvidenceRow,
  type TrainingSkillProjection,
  type TransferSkillState,
  type TransferSkillStateRecord,
  type UserIdentityFileInfo,
  type UserIdentityFilesSnapshot,
  type UserProfile,
  type UserRelationshipMaturity,
  type WorkingSetMode,
  type WorkspaceAuthority,
  type WorkspaceMemoryToggles,
  type WorkspaceProjectionRecord,
  type WorkspaceTrainingState,
  type WorkspaceUnderstandingSnapshot,
} from "../../../../shared/src/models";
import type {
  TrainerOperationCode,
  TrainerResourceOperationKind,
} from "../../../../shared/src/protocol";
import type { ProviderProbeUsage } from "../../../../shared/src/providerTest";
import type {
  WebviewOperationIdentity,
  WebviewOperationPhase,
  WebviewSyncAck,
  WebviewSyncCursor,
  WebviewSyncEnvelope,
  WebviewSyncStatus,
} from "../../../../shared/src/webviewSync";

export {
  COACH_FIRST_SIDEBAR_VIEWS,
  normalizeLearningSection,
  normalizeSidebarView,
  normalizeTeachingStyle,
  WORKBENCH_ROUTES,
};

export type {
  ActiveThread,
  ActiveTrainingCardRouting,
  ActiveWorkbenchView,
  AffectState,
  AgentRole,
  AgentState,
  BootstrapData,
  CapabilityFlags,
  CapabilityGrowthEvent,
  CapabilityProfileEntry,
  CoachAction,
  CoachAnswerMode,
  CoachDefaults,
  CoachFocusView,
  CoachingAdaptationProfile,
  CoachingState,
  CoachMemoryScope,
  CoachOrientationView,
  CoachTurnSummary,
  ComposerLanguage,
  ConnectionStatus,
  ConversationArtifact,
  ConversationArtifactKind,
  ConversationAttachment,
  ConversationMessage,
  CrossDomainCapabilityOverview,
  DeletedResource,
  EvaluationCheck,
  EvaluationReport,
  EvidenceItem,
  EvidenceQueue,
  FirstLookSummary,
  GlobalMemoryProjection,
  GlobalPlan,
  GlobalPlanProjectLink,
  GlobalUserProfile,
  GoalSession,
  ImplementationGuide,
  LearnerState,
  LearningActivity,
  LearningPlan,
  LearningSection,
  LiveContext,
  ManagedDataFolder,
  MemoryLayerView,
  MemorySnapshot,
  NextStepHint,
  PersonalMemoryItem,
  PersonalMemoryKind,
  PersonalMemoryProvenance,
  PersonalMemorySearchHit,
  PersonalMemoryStatus,
  PlanChangeCandidate,
  PlanRuntimeReviewPoint,
  PlanRuntimeStatus,
  PlanStage,
  PrincipleNote,
  ProjectAdaptationGuide,
  ProjectIdea,
  ProjectProfileOverride,
  ProjectSourceSuggestion,
  ProviderCapabilityEvidence,
  ProviderCapabilityVerificationState,
  ProviderConfig,
  ProviderConfigView,
  ProviderLastTestResult,
  ProviderModelTokenLimit,
  ProviderProbeUsage,
  ProviderProtocol,
  ProviderSummary,
  ProviderThinkingConfig,
  RelationshipMaturityTier,
  ResearchApproval,
  ResearchBriefView,
  ResearchCheckpoint,
  ResearchCitationPin,
  ResearchPreparation,
  ResearchProject,
  ResearchSchedule,
  ResearchScheduleStatus,
  ResearchScheduleThemeStatus,
  ResearchState,
  ResearchTheme,
  ResearchThread,
  ResourceCaptureReceipt,
  ResourceDetailRecord,
  ResourceRecord,
  ResourceSearchMode,
  ResourceSearchState,
  ResourceTrainingHandoffOutcome,
  ResourceTrainingHandoffReason,
  ResourceTrainingHandoffResult,
  ResourceVersionCheckResult,
  ReviewArtifactSummary,
  ReviewCadence,
  ReviewQueueItem,
  ReviewReminderMode,
  SandboxPreview,
  SandboxState,
  ScenarioLabSummary,
  ScheduleCadence,
  SidebarView,
  StageMaterialItem,
  SubPlan,
  SuggestedAction,
  TaskSpec,
  TeachingDecision,
  TeachingStyle,
  ThemeStatus,
  TheoryDrillQuestion,
  TheoryDrillSummary,
  ThinkingEntry,
  ToneDecision,
  TopicThreadState,
  TrainerCommandCatalogItem,
  TrainerCustomSkill,
  TrainerMessagePart,
  TrainerProjectAdmissionStatus,
  TrainerProjectListEntry,
  TrainerProjectsList,
  TrainerStreamingState,
  TrainerWorkspaceAdmission,
  TrainerWorkspaceReconciliation,
  TrainerWorkspaceReconciliationAction,
  TrainerWorkspaceReconciliationState,
  TrainingBlockedCardCandidate,
  TrainingCardCandidate,
  TrainingCardType,
  TrainingConversationCandidateType,
  TrainingEventLedgerEntry,
  TrainingHandoff,
  TrainingLearningFamily,
  TrainingLearningSubtype,
  TrainingNextHop,
  TrainingNextHopCandidateType,
  TrainingProjectScope,
  TrainingReliability,
  TrainingSkillDimensionKey,
  TrainingSkillDimensionState,
  TrainingSkillEvidenceRow,
  TrainingSkillProjection,
  TransferSkillState,
  TransferSkillStateRecord,
  UserIdentityFileInfo,
  UserIdentityFilesSnapshot,
  UserProfile,
  UserRelationshipMaturity,
  WorkingSetMode,
  WorkspaceAuthority,
  WorkspaceMemoryToggles,
  WorkspaceProjectionRecord,
  WorkspaceTrainingState,
  WorkspaceUnderstandingSnapshot,
};

// Webview compatibility aliases pointing to SSOT types.
export type TransferSkillStateView = TransferSkillStateRecord;
export type CoachingAdaptationView = CoachingAdaptationProfile;
export type ActiveThreadView = ActiveThread;
export type CoachTurnSummaryView = CoachTurnSummary;
export type EvidenceItemView = EvidenceItem;
export type EvidenceQueueView = EvidenceQueue;
export type PlanChangeCandidateView = PlanChangeCandidate;

export type ThemePreference = "system" | "light" | "dark";
export type LearningSurfaceAlignment = "left" | "right";

/** Local usage insights payload from GET /insights/local-usage (P1 #12, §6.1). */
export interface LocalUsageInsights {
  window_days: number;
  window_start: string;
  window_end: string;
  total_events: number;
  active_days: number;
  streak_days: number;
  totals: Record<string, number>;
  daily: Array<{
    date: string;
    practice_submissions: number;
    stage_advances: number;
    evidence_adopted: number;
    resources_indexed: number;
    any_activity: boolean;
  }>;
  last_activity_at: string | null;
}

export const RESOURCE_COMPOSER_INTENT_MODES = [
  "locate",
  "analyze",
  "download",
  "organize",
  "cards",
] as const;
export type ResourceComposerIntentMode = (typeof RESOURCE_COMPOSER_INTENT_MODES)[number];

export interface ResourceComposerIntent {
  mode: ResourceComposerIntentMode;
  resourceIds?: string[];
}

export interface MessageAttachment {
  id: string;
  kind: "image" | "file";
  mimeType: string;
  dataBase64?: string;
  sourcePath?: string;
  name?: string;
  caption?: string;
  byteSize?: number;
}

export interface SessionMessageRequest {
  text: string;
  intent?: "coach" | "next_task" | "review" | "plan" | "task" | "resources";
  goals?: string[];
  formalPlanMutation?: boolean;
  planComposerMode?: "explain" | "generate" | "evidence" | "blocker";
  activeView?: ActiveWorkbenchView;
  resourceIds?: string[];
  resourceComposerIntent?: ResourceComposerIntent;
  includeCurrentFile?: boolean;
  includeSelection?: boolean;
  includeDiagnostics?: boolean;
  includeRelatedFiles?: boolean;
  contextDetail?: "focused" | "balanced" | "full";
  responseLanguage?: ComposerLanguage;
  answerMode?: CoachAnswerMode;
  teachingStyle?: TeachingStyle;
  coachDefaults?: CoachDefaults;
  attachments?: MessageAttachment[];
  useAgentLoop?: boolean;
  requestId?: string;
  branchFrom?: { anchorMessageId?: string };
  pageContext?: { selection: string; url?: string; title?: string };
  planRuntimeRecovery?: {
    action: "continue_step" | "clear_blocker";
    recovered: true;
    formalPlanMutation: false;
    currentStep?: string;
    currentStepId?: string;
    blockedReason?: string;
    whyNow?: string;
  };
}

export interface CoachSettingsRequest {
  responseLanguage?: ComposerLanguage;
  answerMode?: CoachAnswerMode;
  resourceSearchMode?: ResourceSearchMode;
  teachingStyle?: TeachingStyle;
  coachDefaults?: CoachDefaults;
  followCurrentFile?: boolean;
  contextDetail?: "focused" | "balanced" | "full";
  includeCurrentFile?: boolean;
  includeSelection?: boolean;
  includeDiagnostics?: boolean;
  includeRelatedFiles?: boolean;
}

export interface BrowserUploadResourceInput {
  name: string;
  kind: ResourceRecord["kind"];
  content: string;
  contentEncoding?: "utf-8" | "base64";
  source?: string;
  tags?: string[];
}

export interface StreamMessageRequest extends SessionMessageRequest {
  stream: true;
  sessionId?: string;
}

export interface CoachSessionSummary {
  session_id: string;
  summary: string;
  message_count: number;
  updated_at?: string | null;
  is_active?: boolean;
  latest_user_message?: string;
  latest_assistant_message?: string;
  parent_session_id?: string;
  branch_anchor_message_id?: string | null;
}

export interface TrainingPersistenceAck {
  requestId: string;
  commandId: string;
  ok: boolean;
  data?: unknown;
  message?: string;
  continueInVsCode?: boolean;
}

export interface StreamChunkEvent {
  messageId?: string;
  chunk: string;
}

export interface StreamCompleteEvent {
  messageId?: string;
  tokens: number;
  agentic?: boolean;
  summary?: string;
  nextStep?: string;
  stopReason?: string;
  toolCount?: number;
  nextStepRequiresConfirmation?: boolean;
  reliabilityPhase?: string;
  reliabilityOutcome?: string;
}

export interface StreamErrorEvent {
  messageId?: string;
  error: string;
  category?: string;
  statusCode?: number;
  retryable?: boolean;
  reliabilityPhase?: string;
  reliabilityOutcome?: string;
}

export interface StreamAgentToolCallEvent {
  messageId?: string;
  id: string;
  name: string;
  arguments?: unknown;
  step?: number;
}

export interface StreamAgentToolResultEvent {
  messageId?: string;
  id: string;
  name: string;
  ok: boolean;
  result?: unknown;
  step?: number;
}

export interface StreamAgentStepEvent {
  messageId?: string;
  index: number;
  stop_reason?: string | null;
}

export interface UiLayoutState {
  themePreference: ThemePreference;
  learningSurfaceAlignment: LearningSurfaceAlignment;
  activeView: ActiveWorkbenchView;
  composerLanguage: ComposerLanguage;
  composerAnswerMode: CoachAnswerMode;
  teachingStyle: TeachingStyle;
  resourceSearchMode: ResourceSearchMode;
  includeCurrentFile: boolean;
  includeSelection: boolean;
  includeDiagnostics: boolean;
  includeRelatedFiles: boolean;
  contextDetail: "focused" | "balanced" | "full";
  followCurrentFile: boolean;
  coachDefaults: CoachDefaults;
}

export interface PersistedWorkbenchState extends UiLayoutState {
  learningDrawerOpen?: boolean;
  learningSection?: LearningSection;
  composerDraft: string;
  composerDraftScope?: string;
  composerDrafts?: Record<string, string>;
  composerSendPreference?: "jump" | "stay";
  surfaceScrollPositions?: Record<string, number>;
  activityDrafts?: Record<string, string>;
  appliedDraftIds?: string[];
  composerBrowserSources?: Record<string, BrowserComposerSource>;
  composerResourceRefs?: Record<string, string[]>;
  previewProviderConfig?: Partial<ProviderConfigView>;
}

export interface BrowserComposerSource {
  id: string;
  url: string;
  title: string;
  selection: string;
  prefill?: string;
}

export const COACH_DRAFT_APPLIED_LIMIT = 64;

export interface RestoreViewPayload {
  sessionId?: string;
  activeView?: string;
  focusProviderApiKey?: boolean;
  trainingSubmode?: string;
  trainingRestoreTarget?: "theory_drill" | "scenario_lab" | "review_artifact" | "next_hop";
  trainingCardId?: string;
  theoryDrillId?: string;
  scenarioLabId?: string;
  reviewArtifactId?: string;
  latestTrainingNextHop?: TrainingNextHop;
  resourceSurface?: string;
  resourceId?: string;
  resourceDetailId?: string;
  sandboxPath?: string;
  previewPath?: string;
  workspaceLabel?: string;
  resumeReason?: string;
  focusArea?: string;
  currentStageTitle?: string;
  latestSummary?: string;
}

export interface DebugVisibleTrainingFacts {
  surface: "training";
  activeView: string;
  restoreKind?: string;
  surfaceMode?: string;
  activeSubmode?: string;
  visibleTitle?: string;
  visibleSummary?: string;
  visibleMeta?: string;
  visibleCaption?: string;
  latestReviewQueueActionSummary?: string;
  latestReviewQueueEventType?: string;
  latestReviewQueueAttemptKind?: string;
  latestReviewQueueAuthoritySource?: string;
  latestReviewQueueCurrentSubmode?: string;
  theoryDrillVisible?: boolean;
  theoryDrillId?: string;
  theoryDrillTitle?: string;
  theoryDrillStatus?: string;
  theoryQuestionPrompt?: string;
  scenarioLabVisible?: boolean;
  scenarioLabId?: string;
  scenarioLabTitle?: string;
  scenarioLabStatus?: string;
  scenarioLabScenario?: string;
  reviewArtifactVisible?: boolean;
  reviewArtifactId?: string;
  reviewArtifactStatus?: string;
  nextHopVisible?: boolean;
  nextHopTitle?: string;
  nextHopStatus?: string;
  nextHopContinueIn?: string;
  nextHopCandidateType?: string;
  nextHopTargetKind?: string;
  nextHopTargetId?: string;
  nextHopReviewArtifactId?: string;
  nextHopPlanEvidenceId?: string;
  singleCardImmersive?: boolean;
  routeStripCollapsedByDefault?: boolean;
  cardOnlyMode?: boolean;
  secondaryPanelsCollapsedByDefault?: boolean;
}

export interface DebugVisibleResourcesFacts {
  surface: "resources";
  activeView: string;
  activeSurface?: string;
  visibleTitle?: string;
  visibleSummary?: string;
  visibleMeta?: string;
  resourceDetailVisible?: boolean;
  resourceDetailId?: string;
  resourceDetailTitle?: string;
  selectedResourceId?: string;
  selectedSandboxPath?: string;
  previewPath?: string;
  capabilityHeadline?: string;
  capabilityFacts?: string[];
  networkCapabilityFacts?: string[];
  degradationNote?: string;
  skillGateStatusText?: string;
  skillGateOperationText?: string;
  permissionState?: string;
  networkExecutionStatus?: string;
  networkReasonCode?: string;
  diagnosticsDefaultOpen?: boolean;
  singleWorkbenchSurface?: boolean;
  compactMode?: boolean;
  modebarHiddenInCompact?: boolean;
  detailPaneVisible?: boolean;
  sandboxPaneVisible?: boolean;
  previewPaneVisible?: boolean;
}

export interface DebugVisibleWorkbenchFacts {
  activeView: string;
  training?: DebugVisibleTrainingFacts;
  resources?: DebugVisibleResourcesFacts;
}

export interface SidePanelProject {
  workspaceId: string;
  workspaceName: string;
  focused: boolean;
}

export interface SidePanelProjectsPayload {
  connection: "connected" | "offline" | "needs-pairing";
  workspaceId: string;
  workspaceName: string;
  pinnedWorkspaceId: string;
  projects?: SidePanelProject[];
}

export type WebviewAction = WebviewActionBody & { operation?: WebviewOperationIdentity };
type WebviewActionBody =
  | { type: "state/ack"; payload: WebviewSyncAck }
  | { type: "request/bootstrap" }
  | { type: "settings/primeProviderModels" }
  | { type: "command/execute"; payload: { commandId: string; payload?: unknown } }
  | { type: "provider/cancelTest"; payload: { requestId: string } }
  | { type: "session/sendMessage"; payload: SessionMessageRequest }
  | { type: "session/sendStreamMessage"; payload: StreamMessageRequest }
  | { type: "session/cancelStreamMessage"; payload?: { messageId?: string } }
  | { type: "session/steerStreamMessage"; payload?: { text: string } }
  | { type: "ui/dismissPageSelection" }
  | { type: "ui/openInVsCode"; payload?: { target?: string } }
  | { type: "ui/requestSidePanelProjects" }
  | { type: "ui/pinSidePanelProject"; payload?: { workspaceId?: string } }
  | { type: "workspace/openFile"; payload: { path: string; line?: number; endLine?: number } }
  | { type: "settings/saveCoach"; payload: CoachSettingsRequest }
  | { type: "ui/liveFollow"; payload: { enabled: boolean } }
  | { type: "ui/coachDraftPrefillApplied"; payload: { draftId: string } }
  | { type: "plan/generate" }
  | { type: "plan/freeze"; payload: { frozen: boolean } }
  | { type: "task/specify"; payload: { text?: string } }
  | { type: "task/next" }
  | { type: "task/evaluateCurrentFile"; payload: { taskId: string } }
  | {
      type: "resource/upload";
      payload?: {
        mode?: "files" | "folder" | "workspace" | "url";
        __trainerResourceOperationId?: string;
      };
    }
  | {
      type: "resource/open";
      payload: {
        resourceId: string;
        line?: number;
        openSource?: boolean;
        researchCitation?: ResearchCitationPin;
      };
    }
  | { type: "ui/focus"; payload: { target: "conversation" | "task" | "evaluation" } }
  | { type: "ui/collapseToSidebar" }
  | { type: "research/create"; payload: { title: string; description: string } }
  | { type: "research/addTheme"; payload: { projectId: string; title: string; description: string; duration_weeks?: number; cadence?: string } }
  | { type: "research/activateTheme"; payload: { projectId: string; themeId: string } }
  | { type: "research/advance"; payload: { projectId: string; themeId?: string } }
  | { type: "research/message"; payload: { projectId: string; message: string } }
  | { type: "research/streamMessage"; payload: { projectId: string; message: string } }
  | { type: "research/approve"; payload: { projectId: string; approvalId: string; approved: boolean } }
  | { type: "research/getStatus"; payload: { projectId: string } };

export interface ProviderEndpointSpeedTestResult {
  url: string;
  latencyMs: number | null;
  status: number | null;
  error: string | null;
}

export interface HostProviderTestSummary {
  ok?: boolean;
  errorCategory?: string;
  statusCode?: number;
  retryable?: boolean;
}

export interface LibraryMigrationSummary {
  status?: "preview" | "confirmation_required" | "complete" | "partial";
  workspace_id?: string;
  dry_run?: boolean;
  resources?: number;
  originals_to_delete?: number;
  records_to_mark?: number;
  convertible?: number;
  originals_kept?: number;
  kept_originals?: string[];
  manifest?: Array<Record<string, unknown>>;
  manifest_path?: string;
  failures?: Array<Record<string, unknown>>;
}

export interface LibraryMigrationHostAnswer {
  ok: boolean;
  message: string;
  summary?: LibraryMigrationSummary;
  unconfirmed?: boolean;
}

export type HostMessage = HostMessageBody & { scope?: WebviewSyncCursor; operation?: WebviewOperationIdentity; operationPhase?: WebviewOperationPhase };
type HostMessageBody =
  | { type: "operation/lifecycle"; payload: { identity: WebviewOperationIdentity; phase: WebviewOperationPhase } }
  | { type: "state/syncStatus"; payload: { status: WebviewSyncStatus; generation: number } }
  | { type: "stageMaterials/settled"; payload: { workspaceId: string; planId: string; stageId: string } }
  | { type: "skills/draftResult"; payload: { requestId: string; ok: boolean; draft?: { trigger: string; title: string; detail: string; prompt: string; source: "model" | "template" }; message?: string } }
  | { type: "insights/localUsageResult"; payload: { requestId: string; ok: boolean; insights?: LocalUsageInsights; message?: string } }
  | { type: "browserCapture/statusResult"; payload: { prepared: boolean; paired: boolean; capturedCount?: number | null; version?: string } }
  | { type: "bootstrap"; payload: BootstrapData; sync?: WebviewSyncEnvelope }
  | { type: "state/patch"; payload: Partial<BootstrapData>; sync?: WebviewSyncEnvelope }
  | {
      type: "operation/status";
      payload: {
        tone: "info" | "success" | "error";
        message: string;
        code?: TrainerOperationCode;
        curated?: boolean;
        currentRevision?: string;
        gateKind?: "no_live" | "leftover";
        resourceOperation?: { kind: TrainerResourceOperationKind; requestId: string };
        learningFeedbackRequestId?: string;
        phase?: string;
        surface?: "global" | "stream";
        providerTest?: HostProviderTestSummary;
        openInVsCode?: string;
        resourceCapture?: ResourceCaptureReceipt;
        resourceVersionResults?: ResourceVersionCheckResult[];
      };
    }
  | { type: "training/resourceHandoff"; payload: ResourceTrainingHandoffResult }
  | { type: "training/persistenceAck"; payload: TrainingPersistenceAck }
  | { type: "provider/speedTest"; payload: { results: ProviderEndpointSpeedTestResult[] } }
  | {
      type: "session/list";
      payload: { ok: boolean; sessions: CoachSessionSummary[]; message?: string };
    }
  | { type: "ui/restoreView"; payload: RestoreViewPayload }
  | { type: "ui/openReviewQueue" }
  | { type: "ui/pageContext"; payload: { selection?: string; title?: string; url?: string } }
  | { type: "ui/sessionForked"; payload: { sessionId: string; parentSessionId: string; anchorMessageId?: string } }
  | { type: "ui/sidePanelProjects"; payload: SidePanelProjectsPayload }
  | { type: "stream/steerRejected"; payload: { text: string; reason?: string } }
  | {
      type: "ui/coachPrompt";
      payload: { draft: string; source?: "commandPalette" | "recovery"; submit?: boolean };
    }
  | { type: "ui/openResource"; resourceId: string }
  | { type: "ui/coachDraftPrefill"; text: string; draftId?: string; workspaceId?: string; source?: Omit<BrowserComposerSource, "id"> }
  | {
      type: "library/folders";
      payload: { operationId?: string; ok: boolean; folders?: unknown; message?: string };
    }
  | {
      type: "library/migration";
      payload: {
        operationId?: string;
        ok: boolean;
        message?: string;
        summary?: LibraryMigrationSummary;
      };
    }
  | {
      type: "resource/projectStructure";
      payload: { requestId: string; ok: boolean; message?: string; structure?: unknown };
    }
  | { type: "stream/start"; payload: { messageId: string } }
  | { type: "stream/chunk"; payload: StreamChunkEvent }
  | { type: "stream/complete"; payload: StreamCompleteEvent }
  | { type: "stream/error"; payload: StreamErrorEvent }
  | { type: "stream/cancelled"; payload: { messageId?: string; partialContent?: string } }
  | { type: "stream/tool_call"; payload: StreamAgentToolCallEvent }
  | { type: "stream/tool_result"; payload: StreamAgentToolResultEvent }
  | { type: "stream/step"; payload: StreamAgentStepEvent }
  | {
      type: "stream/stage";
      payload: {
        messageId?: string;
        kind?: "think" | "reason" | "retrieve" | "download" | "organize" | "cards" | "finalize";
        toolName?: string;
        agentic?: boolean;
      };
    }
  | {
      type: "resourceOrganization/pending";
      payload: { pending: boolean; operationCount?: number };
    }
  | {
      type: "remoteVerification/started";
      payload: { sessionId: string; cardId?: string; spec: { executable: string; args: string[] } };
    }
  | {
      type: "remoteVerification/stream";
      payload: { sessionId: string; cardId?: string; stream: "stdout" | "stderr"; text: string };
    }
  | {
      type: "remoteCompanion/state";
      payload: { state: CompanionInstallState; remoteName?: string };
    }
  | {
      type: "remoteVerification/finished";
      payload: {
        sessionId: string;
        cardId?: string;
        state: "completed" | "cancelled" | "timed_out" | "spawn_failed" | "connection_lost";
        exitCode: number | null;
        passed?: boolean;
        summary: string;
      };
    };
