import type {
  ActiveThread,
  ActiveTrainingCardRouting,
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
  GoalActivity,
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
  PlanRuntimeRecoveryRecord,
  PlanRuntimeReviewPoint,
  PlanRuntimeStatus,
  PlanStage,
  PrincipleNote,
  ProjectAdaptationGuide,
  ProjectIdea,
  ProjectProfileOverride,
  ProjectSourceSuggestion,
  ProviderCapabilityEvidence,
  ProviderCapabilityRecoveryRecord,
  ProviderCapabilityVerificationState,
  ProviderConfig,
  ProviderConfigView,
  ProviderCredentialMode,
  ProviderLastTestResult,
  ProviderModelTokenLimit,
  ProviderProtocol,
  ProviderRequestDefaults,
  ProviderSummary,
  ProviderTaskBinding,
  ProviderThinkingConfig,
  RelationshipMaturityTier,
  RemoteWorkspaceType,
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
  ResearchWorkbenchGate,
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
  StreamingCheckpointRecord,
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
} from '../../../shared/src/models';
import type {
  TrainerOperationCode,
  TrainerResourceOperationKind,
} from '../../../shared/src/protocol';
import type {
  WebviewOperationIdentity,
  WebviewOperationPhase,
  WebviewSyncAck,
  WebviewSyncCursor,
  WebviewSyncEnvelope,
  WebviewSyncStatus,
} from '../../../shared/src/webviewSync';

export type {
  ActiveThread,
  ActiveTrainingCardRouting,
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
  GoalActivity,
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
  PlanRuntimeRecoveryRecord,
  PlanRuntimeReviewPoint,
  PlanRuntimeStatus,
  PlanStage,
  PrincipleNote,
  ProjectAdaptationGuide,
  ProjectIdea,
  ProjectProfileOverride,
  ProjectSourceSuggestion,
  ProviderCapabilityEvidence,
  ProviderCapabilityRecoveryRecord,
  ProviderCapabilityVerificationState,
  ProviderConfig,
  ProviderConfigView,
  ProviderCredentialMode,
  ProviderLastTestResult,
  ProviderModelTokenLimit,
  ProviderProtocol,
  ProviderRequestDefaults,
  ProviderSummary,
  ProviderTaskBinding,
  ProviderThinkingConfig,
  RelationshipMaturityTier,
  RemoteWorkspaceType,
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
  ResearchWorkbenchGate,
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
  StreamingCheckpointRecord,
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

// Legacy host `*View` aliases preserved for internal extension callers & existing tests.
export type FirstLookSummaryView = FirstLookSummary;
export type WorkspaceUnderstandingSnapshotView = WorkspaceUnderstandingSnapshot;
export type LiveContextView = LiveContext;
export type ConversationAttachmentView = ConversationAttachment;
export type CoachActionView = CoachAction;
export type ConversationArtifactView = ConversationArtifact;
export type NextStepHintView = NextStepHint;
export type LearnerStateView = LearnerState;
export type AffectStateView = AffectState;
export type ToneDecisionView = ToneDecision;
export type TeachingDecisionView = TeachingDecision;
export type ImplementationGuideView = ImplementationGuide;
export type ProjectIdeaView = ProjectIdea;
export type ProjectAdaptationGuideView = ProjectAdaptationGuide;
export type PrincipleNoteView = PrincipleNote;
export type SuggestedActionView = SuggestedAction;
export type UserProfileView = UserProfile;
export type PlanStageView = PlanStage;
export type SubPlanView = SubPlan;
export type LearningPlanView = LearningPlan;
export type GlobalPlanView = GlobalPlan;
export type GlobalPlanProjectLinkView = GlobalPlanProjectLink;
export type PlanRuntimeReviewPointView = PlanRuntimeReviewPoint;
export type PlanRuntimeStatusView = PlanRuntimeStatus;
export type TaskSpecView = TaskSpec;
export type EvaluationCheckView = EvaluationCheck;
export type EvaluationReportView = EvaluationReport;
export type ReviewQueueItemView = ReviewQueueItem;
export type CoachingStateView = CoachingState;
export type ResourceRecordView = ResourceRecord;
export type ResourceDetailRecordView = ResourceDetailRecord;
export type DeletedResourceView = DeletedResource;
export type ResourceSearchStateView = ResourceSearchState;
export type WorkspaceAuthorityView = WorkspaceAuthority;
export type ManagedDataFolderView = ManagedDataFolder;
export type TrainerWorkspaceReconciliationView = TrainerWorkspaceReconciliation;
export type TrainerWorkspaceAdmissionView = TrainerWorkspaceAdmission;
export type TrainerProjectListEntryView = TrainerProjectListEntry;
export type TrainerProjectsListView = TrainerProjectsList;
export type SandboxPreviewView = SandboxPreview;
export type SandboxStateView = SandboxState;
export type ActiveThreadView = ActiveThread;
export type MemorySnapshotView = MemorySnapshot;
export type EvidenceItemView = EvidenceItem;
export type EvidenceQueueView = EvidenceQueue;
export type TrainingConversationCandidateTypeView = TrainingConversationCandidateType;
export type TrainingCardTypeView = TrainingCardType;
export type TrainingNextHopCandidateTypeView = TrainingNextHopCandidateType;
export type TrainingProjectScopeView = TrainingProjectScope;
export type TrainingBlockedCardCandidateView = TrainingBlockedCardCandidate;
export type TrainingHandoffView = TrainingHandoff;
export type TrainingNextHopView = TrainingNextHop;
export type TrainingCardCandidateView = TrainingCardCandidate;
export type ActiveTrainingCardRoutingView = ActiveTrainingCardRouting;
export type ReviewArtifactSummaryView = ReviewArtifactSummary;
export type ScenarioLabSummaryView = ScenarioLabSummary;
export type TheoryDrillQuestionView = TheoryDrillQuestion;
export type TheoryDrillSummaryView = TheoryDrillSummary;
export type TrainingReliabilityView = TrainingReliability;
export type TrainingSkillEvidenceRowView = TrainingSkillEvidenceRow;
export type TrainingSkillDimensionStateView = TrainingSkillDimensionState;
export type TrainingSkillDimensionKeyView = TrainingSkillDimensionKey;
export type TrainingSkillProjectionView = TrainingSkillProjection;
export type WorkspaceTrainingStateView = WorkspaceTrainingState;
export type ConversationMessageView = ConversationMessage;
export type ResearchCheckpointView = ResearchCheckpoint;
export type ResearchScheduleView = ResearchSchedule;
export type ResearchThreadView = ResearchThread;
export type ResearchThemeView = ResearchTheme;
export type ThinkingEntryView = ThinkingEntry;
export type AgentStateView = AgentState;
export type WorkbenchGateView = ResearchWorkbenchGate;
export type ResearchProjectView = ResearchProject;
export type ResearchScheduleStatusThemeView = ResearchScheduleThemeStatus;
export type ResearchScheduleStatusView = ResearchScheduleStatus;
export type ResearchStateView = ResearchState;

// ============================================================================
// Extension Host Specific Runtime & Transport Types
// ============================================================================

export interface ResolvedProviderConfig extends ProviderConfig {
  apiKey?: string;
}

export interface ProviderModelCache {
  providerFingerprint: string;
  availableModels: string[];
  resolvedModel?: string;
  modelTokenLimits?: Record<string, ProviderModelTokenLimit>;
  fetchedAt: string;
  expiresAt: string;
  source: 'live' | 'cache';
  apiKeyDigest?: string;
  lastError?: string;
  lastErrorCategory?: string;
  lastStatusCode?: number;
  retryable?: boolean;
}

export interface ProviderProbeUsage {
  inputTokens?: number | null;
  outputTokens?: number | null;
  totalTokens?: number | null;
  inputCost?: number | null;
  outputCost?: number | null;
  totalCost?: number | null;
}

export type SidecarLifecycle =
  | 'idle'
  | 'starting'
  | 'ready'
  | 'stopped'
  | 'unavailable'
  | 'error';

export interface SidecarStatus {
  lifecycle: SidecarLifecycle;
  host: string;
  port?: number;
  pid?: number;
  detail?: string;
  commandLine?: string;
  canStart: boolean;
  lastHealthcheckAt?: string;
}

export interface WorkspaceSnapshot {
  trusted: boolean;
  /** Serialized workspace-folder URI. For remote workspaces this is the identity. */
  workspaceUri?: string;
  /** URI scheme for the active workspace folder (for example vscode-remote). */
  scheme?: string;
  /** URI authority for the active workspace folder (for example ssh-remote+host). */
  authority?: string;
  /** Human-readable URI path, kept separate from the legacy fsPath fields. */
  displayPath?: string;
  /** Detected workspace transport, with local retained as the default. */
  remoteType?: RemoteWorkspaceType;
  workspaceFolder?: string;
  activeWorkspaceRoot?: string;
  activeFile?: string;
  activeLanguageId?: string;
  remoteName?: string;
  isRemoteWorkspace?: boolean;
  selectionRange?: string;
  selectionText?: string;
  diagnosticErrors?: number;
  diagnosticWarnings?: number;
  documentVersion?: number;
  recentFiles?: string[];
  recentEditedFiles?: string[];
  relatedFiles?: string[];
}

export interface TrainerHostState {
  provider?: ProviderConfig;
  providerApiKeyConfigured: boolean;
  sidecar: SidecarStatus;
  workspace: WorkspaceSnapshot;
  sessionId?: string;
  streamingState: TrainerStreamingState;
  bootstrap: BootstrapData;
}

export interface ProviderTestOutcomeSummary {
  ok?: boolean;
  errorCategory?: string;
  statusCode?: number;
  retryable?: boolean;
}

export interface CommandExecutionResult<T = unknown> {
  ok: boolean;
  cancelled?: boolean;
  message?: string;
  code?: TrainerOperationCode;
  curated?: boolean;
  currentRevision?: string;
  gateKind?: 'no_live' | 'leftover';
  learningFeedbackRequestId?: string;
  surfaced?: boolean;
  data?: T;
  providerTest?: ProviderTestOutcomeSummary;
  ui?: {
    focusProviderApiKey?: boolean;
  };
}

export interface TrainingEventLedgerEntryView {
  eventId?: string;
  eventType?: string;
  candidateId?: string;
  candidateStatus?: string;
  candidateStatusReason?: string;
  candidateContinueIn?: 'chat' | 'training' | 'plan' | 'resources' | 'none';
  candidateType?: TrainingConversationCandidateTypeView;
  selectedCardId?: string;
  selectedCardType?: TrainingCardTypeView;
  selectedCardTitle?: string;
  cardCandidateId?: string;
  cardCandidateType?: TrainingCardTypeView;
  cardCandidateTitle?: string;
  whyThisCard?: string;
  learnerDeliverables?: string[];
  verificationSteps?: string[];
  successSignal?: string;
  expectedSymbols?: string[];
  filesToTouch?: string[];
  returnWith?: string;
  nextAfterCompletion?: string;
  fallbackAction?: string;
  planEvidenceId?: string;
  reviewArtifactId?: string;
  reviewArtifactStatus?: string;
  reviewRecoveryMode?: string;
  judgedAt?: string;
  sourceChain?: string[];
  returnMode?: 'result' | 'blocker' | 'verification_required' | 'reflection_required' | 'return_required';
  returnSummary?: string;
  candidateTargetKind?: string;
  candidateTargetId?: string;
  candidateProjectScope?: TrainingProjectScopeView;
  candidateBlockedBy?: string;
  candidateAcceptedInto?: string;
  candidateWhyNow?: string;
  candidateTitle?: string;
  statusSummary?: string;
  statusDetail?: string;
  statusKind?: string;
  blockedCandidates?: TrainingBlockedCardCandidateView[];
  createdAt?: string;
}

export type ResearchWebviewMessage =
  | { type: 'research/create'; payload: { title: string; description: string } }
  | {
      type: 'research/addTheme';
      payload: { projectId: string; title: string; description: string; duration_weeks?: number; cadence?: string };
    }
  | { type: 'research/activateTheme'; payload: { projectId: string; themeId: string } }
  | { type: 'research/advance'; payload: { projectId: string; themeId?: string } }
  | { type: 'research/message'; payload: { projectId: string; message: string } }
  | { type: 'research/streamMessage'; payload: { projectId: string; message: string } }
  | { type: 'research/approve'; payload: { projectId: string; approvalId: string; approved: boolean } }
  | { type: 'research/getStatus'; payload: { projectId: string } };

export interface MessageAttachmentPayload {
  id: string;
  kind: 'image' | 'file';
  mimeType: string;
  dataBase64?: string;
  sourcePath?: string;
  name?: string;
  caption?: string;
  byteSize?: number;
}

export interface SessionMessagePayload {
  text: string;
  intent?: 'coach' | 'next_task' | 'review' | 'plan' | 'task';
  /** Explicit action vs natural-language inference; only explicit may start formal flows. */
  intentSource?: 'explicit' | 'inferred' | 'none';
  goals?: string[];
  formalPlanMutation?: boolean;
  activeView?: 'coach' | 'plan' | 'resources' | 'training' | 'settings';
  resourceIds?: string[];
  includeCurrentFile?: boolean;
  includeSelection?: boolean;
  includeDiagnostics?: boolean;
  includeRelatedFiles?: boolean;
  contextDetail?: 'focused' | 'balanced' | 'full';
  responseLanguage?: ComposerLanguage;
  answerMode?: CoachAnswerMode;
  /** One small goal, learner does the work (no plan/evidence minting). */
  goalMode?: boolean;
  /** GoalBar title; the sidecar persists it as the server-owned GoalSession. */
  goalText?: string;
  branchFrom?: { anchorMessageId?: string };
  teachingStyle?: TeachingStyle;
  coachDefaults?: {
    memoryScope?: CoachMemoryScope;
    workingSetMode?: WorkingSetMode;
    reviewCadence?: ReviewCadence;
    reviewReminderMode?: ReviewReminderMode;
    workspaceMemoryToggles?: {
      decisions?: boolean;
      patterns?: boolean;
      resources?: boolean;
    };
    customSkills?: TrainerCustomSkill[];
  };
  attachments?: MessageAttachmentPayload[];
  useAgentLoop?: boolean;
  requestId?: string;
  planRuntimeRecovery?: {
    action: 'continue_step' | 'clear_blocker';
    recovered: true;
    formalPlanMutation: false;
    currentStep?: string;
    currentStepId?: string;
    blockedReason?: string;
    whyNow?: string;
  };
}

export interface CoachSettingsPayload {
  responseLanguage?: ComposerLanguage;
  answerMode?: CoachAnswerMode;
  resourceSearchMode?: ResourceSearchMode;
  teachingStyle?: TeachingStyle;
  coachDefaults?: {
    memoryScope?: CoachMemoryScope;
    workingSetMode?: WorkingSetMode;
    reviewCadence?: ReviewCadence;
    reviewReminderMode?: ReviewReminderMode;
    workspaceMemoryToggles?: {
      decisions?: boolean;
      patterns?: boolean;
      resources?: boolean;
    };
    customSkills?: TrainerCustomSkill[];
  };
  followCurrentFile?: boolean;
  contextDetail?: 'focused' | 'balanced' | 'full';
  includeCurrentFile?: boolean;
  includeSelection?: boolean;
  includeDiagnostics?: boolean;
  includeRelatedFiles?: boolean;
}

export interface StreamMessagePayload extends SessionMessagePayload {
  text: string;
  stream: true;
  sessionId?: string;
}

export interface TrainingPersistenceAck {
  requestId: string;
  commandId: string;
  ok: boolean;
  data?: unknown;
  message?: string;
}

export type TrainerWebviewMessage = TrainerWebviewMessageBody & { operation?: WebviewOperationIdentity };
type TrainerWebviewMessageBody =
  | { type: 'state/ack'; payload: WebviewSyncAck }
  | { type: 'webview/ready' }
  | { type: 'debug/error'; payload: { source: string; message: string; stack?: string } }
  | { type: 'debug/visibleFacts'; payload: DebugVisibleWorkbenchFacts }
  | { type: 'request/bootstrap' }
  | { type: 'settings/primeProviderModels' }
  | {
      type: 'ui/coachDraftPrefillApplied';
      payload: { draftId: string };
    }
  | { type: 'command/execute'; payload: { commandId: string; payload?: unknown } }
  | { type: 'provider/cancelTest'; payload: { requestId: string } }
  | { type: 'session/sendMessage'; payload: SessionMessagePayload }
  | { type: 'session/sendStreamMessage'; payload: StreamMessagePayload }
  | { type: 'session/cancelStreamMessage'; payload?: { messageId?: string } }
  | { type: 'workspace/openFile'; payload: { path: string; line?: number; endLine?: number } }
  | { type: 'session/steerStreamMessage'; payload?: { text?: string; messageId?: string } }
  | { type: 'settings/saveCoach'; payload: CoachSettingsPayload }
  | { type: 'ui/liveFollow'; payload: { enabled: boolean } }
  | { type: 'ui/collapseToSidebar' }
  | { type: 'ui/openInVsCode'; payload?: { target?: string } }
  | { type: 'plan/generate' }
  | { type: 'plan/freeze'; payload: { frozen: boolean } }
  | { type: 'task/specify'; payload: { text?: string } }
  | { type: 'task/next' }
  | { type: 'task/evaluateCurrentFile'; payload: { taskId?: string } }
  | {
      type: 'resource/upload';
      payload?: {
        mode?: 'files' | 'folder' | 'url';
        __trainerResourceOperationId?: string;
      };
    }
  | {
      type: 'resource/open';
      payload: {
        resourceId: string;
        line?: number;
        openSource?: boolean;
        researchCitation?: ResearchCitationPin;
      };
    }
  | { type: 'ui/focus'; payload: { target: 'conversation' | 'task' | 'evaluation' } }
  | ResearchWebviewMessage;

export interface StreamChunkPayload {
  messageId?: string;
  chunk: string;
}

export interface StreamCompletePayload {
  messageId?: string;
  tokens: number;
  agentic?: boolean;
  summary?: string;
  nextStep?: string;
  stopReason?: string;
  toolCount?: number;
  /** Grounding downgrade marker for the streamed next step (§2.5⑤). */
  nextStepRequiresConfirmation?: boolean;
  reliabilityPhase?: string;
  reliabilityOutcome?: string;
}

export interface StreamErrorPayload {
  messageId?: string;
  error: string;
  category?: string;
  statusCode?: number;
  retryable?: boolean;
  reliabilityPhase?: string;
  reliabilityOutcome?: string;
}

/** Agent-loop SSE events surfaced to the webview. */
export interface StreamAgentToolCallPayload {
  messageId?: string;
  id: string;
  name: string;
  arguments?: unknown;
  step?: number;
}

export interface StreamAgentToolResultPayload {
  messageId?: string;
  id: string;
  name: string;
  ok: boolean;
  result?: unknown;
  step?: number;
}

export interface StreamAgentStepPayload {
  messageId?: string;
  index: number;
  stop_reason?: string | null;
}

export interface RestoreViewPayload {
  sessionId?: string;
  activeView?: string;
  focusProviderApiKey?: boolean;
  trainingSubmode?: string;
  trainingRestoreTarget?: 'theory_drill' | 'scenario_lab' | 'review_artifact' | 'next_hop';
  trainingCardId?: string;
  theoryDrillId?: string;
  scenarioLabId?: string;
  reviewArtifactId?: string;
  latestTrainingNextHop?: Record<string, unknown>;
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
  surface: 'training';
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
  surface: 'resources';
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

export type HostMessage = HostMessageBody & { scope?: WebviewSyncCursor; operation?: WebviewOperationIdentity; operationPhase?: WebviewOperationPhase };
type HostMessageBody =
  | { type: 'operation/lifecycle'; payload: { identity: WebviewOperationIdentity; phase: WebviewOperationPhase } }
  | { type: 'state/syncStatus'; payload: { status: WebviewSyncStatus; generation: number } }
  | { type: 'stageMaterials/settled'; payload: { workspaceId: string; planId: string; stageId: string } }
  | { type: 'skills/draftResult'; payload: { requestId: string; ok: boolean; draft?: unknown; message?: string } }
  | { type: 'bootstrap'; payload: BootstrapData; sync?: WebviewSyncEnvelope }
  | { type: 'state/patch'; payload: Partial<BootstrapData>; sync?: WebviewSyncEnvelope }
  | {
      type: 'operation/status';
      payload: {
        tone: 'info' | 'success' | 'error';
        message: string;
        code?: TrainerOperationCode;
        curated?: boolean;
        currentRevision?: string;
        gateKind?: 'no_live' | 'leftover';
        resourceOperation?: { kind: TrainerResourceOperationKind; requestId: string };
        learningFeedbackRequestId?: string;
        phase?: string;
        surface?: 'global' | 'stream';
        providerTest?: ProviderTestOutcomeSummary;
        resourceCapture?: ResourceCaptureReceipt;
        resourceVersionResults?: ResourceVersionCheckResult[];
      };
    }
  | { type: 'training/resourceHandoff'; payload: ResourceTrainingHandoffResult }
  | { type: 'training/persistenceAck'; payload: TrainingPersistenceAck }
  | { type: 'ui/restoreView'; payload: RestoreViewPayload }
  | { type: 'ui/openInVsCode'; payload?: { target?: string } }
  | { type: 'ui/pageContext'; payload: { selection?: string; title?: string; url?: string } }
  | { type: 'ui/openReviewQueue' }
  | { type: 'ui/sessionForked'; payload: { sessionId: string; parentSessionId: string; anchorMessageId?: string } }
  | { type: 'stream/steerRejected'; payload: { text: string; reason?: string } }
  | {
      type: 'ui/coachPrompt';
      payload: { draft: string; source?: 'commandPalette' | 'recovery'; submit?: boolean };
    }
  | { type: 'stream/start'; payload: { messageId: string } }
  | { type: 'stream/chunk'; payload: StreamChunkPayload }
  | { type: 'stream/complete'; payload: StreamCompletePayload }
  | { type: 'stream/error'; payload: StreamErrorPayload }
  | { type: 'stream/cancelled'; payload: { messageId?: string } }
  | { type: 'stream/tool_call'; payload: StreamAgentToolCallPayload }
  | { type: 'stream/tool_result'; payload: StreamAgentToolResultPayload }
  | { type: 'stream/step'; payload: StreamAgentStepPayload }
  | {
      type: 'stream/stage';
      payload: {
        messageId: string;
        kind?: 'think' | 'reason' | 'retrieve' | 'download' | 'organize' | 'cards' | 'finalize';
        toolName?: string;
      };
    }
  | {
      type: 'resourceOrganization/pending';
      payload: { pending: boolean; operationCount?: number };
    };
