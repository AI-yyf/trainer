import type { AffectState, BootstrapData, CapabilityFlags, CoachAnswerMode, CoachDefaults, CoachingAdaptationProfile, CoachingState, CoachMemoryScope, CoachTurnSummary, ComposerLanguage, ConversationArtifact, ConversationMessage, EvaluationCheck, EvaluationReport, EvidenceItem, FirstLookSummary, GlobalPlan, GlobalPlanProjectLink, GlobalUserProfile, GoalActivity, GoalSession, ImplementationGuide, LatestTokenUsage, LearnerState, LearningPlan, LiveContext, ManagedDataFolder, MemorySnapshot, NextStepHint, PersonalMemoryItem, PersonalMemoryKind, PersonalMemoryProvenance, PersonalMemorySearchHit, PersonalMemoryStatus, PlanRuntimeStatus, PlanStage, PrincipleNote, ProjectAdaptationGuide, ProjectIdea, ProjectProfileOverride, ProjectSourceSuggestion, ProviderCapabilityEvidence, ProviderCapabilityVerificationState, ProviderConfig, ProviderConfigView, ProviderCredentialMode, ProviderLastTestResult, ProviderModelTokenLimit, ProviderProtocol, ProviderRequestDefaults, ProviderSummary, ProviderTaskBinding, RelationshipMaturityTier, RemoteWorkspaceType, ResearchCitationPin, ResourceCaptureReceipt, ResourceDetailRecord, ResourceRecord, ResourceSearchMode, ResourceTrainingHandoffResult, ResourceVersionCheckResult, ReviewCadence, ReviewQueueItem, ReviewReminderMode, SandboxPreview, SandboxState, StageMaterialItem, SubPlan, SuggestedAction, TaskSpec, TeachingDecision, TeachingStyle, ToneDecision, TopicThreadState, TrainerCustomSkill, TrainerProjectListEntry, TrainerProjectsList, TrainerStreamingState, TrainerWorkspaceAdmission, TrainerWorkspaceReconciliation, TrainingCardType, TrainingLearningFamily, TurnMemoryUpdate, UserIdentityFileInfo, UserIdentityFilesSnapshot, UserProfile, UserRelationshipMaturity, WorkingSetMode, WorkspaceAuthority, WorkspaceMemoryToggles, WorkspaceUnderstandingSnapshot } from '../../../shared/src/models';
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
import type { CompanionInstallState } from '../../../shared/src/companionInstallState';

export type { AffectState, BootstrapData, CapabilityFlags, CoachDefaults, CoachingAdaptationProfile, CoachingState, CoachMemoryScope, CoachTurnSummary, ComposerLanguage, EvaluationCheck, EvaluationReport, EvidenceItem, FirstLookSummary, GlobalPlan, GlobalPlanProjectLink, GlobalUserProfile, GoalActivity, GoalSession, ImplementationGuide, LatestTokenUsage, LearnerState, LearningPlan, MemorySnapshot, PersonalMemoryItem, PersonalMemoryKind, PersonalMemoryProvenance, PersonalMemorySearchHit, PersonalMemoryStatus, PlanStage, PrincipleNote, ProjectAdaptationGuide, ProjectIdea, ProjectProfileOverride, ProjectSourceSuggestion, ProviderCapabilityEvidence, ProviderCapabilityVerificationState, ProviderConfig, ProviderConfigView, ProviderCredentialMode, ProviderLastTestResult, ProviderModelTokenLimit, ProviderProtocol, ProviderRequestDefaults, ProviderSummary, ProviderTaskBinding, RelationshipMaturityTier, ResourceRecord, ResourceTrainingHandoffResult, ResourceVersionCheckResult, ReviewCadence, ReviewQueueItem, ReviewReminderMode, SandboxPreview, SandboxState, StageMaterialItem, SubPlan, SuggestedAction, TaskSpec, TeachingDecision, ToneDecision, TopicThreadState, TrainingCardType, TrainingLearningFamily, TurnMemoryUpdate, UserIdentityFileInfo, UserIdentityFilesSnapshot, UserProfile, UserRelationshipMaturity, WorkingSetMode, WorkspaceAuthority, WorkspaceMemoryToggles, WorkspaceUnderstandingSnapshot };

// Legacy host `*View` aliases preserved for internal extension callers & existing tests.
export type LiveContextView = LiveContext;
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
export type SubPlanView = SubPlan;
export type LearningPlanView = LearningPlan;
export type GlobalPlanView = GlobalPlan;
export type GlobalPlanProjectLinkView = GlobalPlanProjectLink;
export type PlanRuntimeStatusView = PlanRuntimeStatus;
export type TaskSpecView = TaskSpec;
export type EvaluationReportView = EvaluationReport;
export type ResourceRecordView = ResourceRecord;
export type ResourceDetailRecordView = ResourceDetailRecord;
export type ManagedDataFolderView = ManagedDataFolder;
export type TrainerWorkspaceReconciliationView = TrainerWorkspaceReconciliation;
export type TrainerWorkspaceAdmissionView = TrainerWorkspaceAdmission;
export type TrainerProjectListEntryView = TrainerProjectListEntry;
export type TrainerProjectsListView = TrainerProjectsList;
export type SandboxPreviewView = SandboxPreview;
export type MemorySnapshotView = MemorySnapshot;
export type EvidenceItemView = EvidenceItem;
export type ConversationMessageView = ConversationMessage;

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

type SidecarLifecycle =
  | 'idle'
  | 'starting'
  | 'ready'
  | 'stopped'
  | 'unavailable'
  | 'error';

/**
 * Machine-readable reason behind a {@link SidecarStatus}. Learners never see the
 * code itself; it selects the localized sentence in `sidecarStatusCopy.ts`.
 */
export type SidecarDetailCode =
  | 'notStarted'
  | 'healthProbeMissed'
  | 'notRunning'
  | 'stopTimedOut'
  | 'stopped'
  | 'launchUnavailable'
  | 'launchRuntimeMissing'
  | 'startFailed'
  | 'waitingForHealth'
  | 'stopFailedAfterInterrupt'
  | 'startFailedDirtyStop'
  | 'exited'
  | 'ready';

export interface SidecarStatus {
  lifecycle: SidecarLifecycle;
  host: string;
  port?: number;
  pid?: number;
  /**
   * Raw technical text only (process errors, stderr tails, exit code/signal).
   * Never display prose: the learner-facing sentence comes from `detailCode`
   * via `sidecarStatusMessage`.
   */
  detail?: string;
  /** Selects the localized learner-facing sentence; absent means legacy statuses. */
  detailCode?: SidecarDetailCode;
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
  surfaced?: boolean;
  data?: T;
  providerTest?: ProviderTestOutcomeSummary;
  ui?: {
    focusProviderApiKey?: boolean;
  };
}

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
  closedBookAssessment?: boolean;
  assessmentRevealedAnswer?: boolean;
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

interface TrainingPersistenceAck {
  requestId: string;
  commandId: string;
  ok: boolean;
  data?: unknown;
  message?: string;
}

export type TrainerWebviewMessage = TrainerWebviewMessageBody & { operation?: WebviewOperationIdentity };
type TrainerWebviewMessageBody =
  | { type: 'state/ack'; payload: WebviewSyncAck }
  | { type: 'webview/ready'; payload?: { language?: ComposerLanguage } }
  | { type: 'debug/error'; payload: { source: string; message: string; stack?: string } }
  | { type: 'debug/visibleFacts'; payload: DebugVisibleWorkbenchFacts }
  | { type: 'request/bootstrap' }
  | { type: 'settings/primeProviderModels' }
  | {
      type: 'ui/coachDraftPrefillApplied';
      payload: { draftId: string };
    }
  | { type: 'command/execute'; payload: { commandId: string; payload?: unknown } }
  | { type: 'provider/cancelTest'; payload: { requestId: string } } | { type: 'session/fetchBlob'; payload: { requestId: string; blobId: string } }
  | { type: 'session/sendMessage'; payload: SessionMessagePayload }
  | { type: 'session/sendStreamMessage'; payload: StreamMessagePayload }
  | { type: 'session/cancelStreamMessage'; payload?: { messageId?: string } }
  | { type: 'workspace/openFile'; payload: { path: string; line?: number; endLine?: number } }
  | { type: 'session/steerStreamMessage'; payload?: { text?: string; messageId?: string } }
  | { type: 'settings/saveCoach'; payload: CoachSettingsPayload }
  | { type: 'ui/liveFollow'; payload: { enabled: boolean } }
  | { type: 'ui/captureScreenshot' }
  | { type: 'ui/collapseToSidebar' }
  | { type: 'ui/openInVsCode'; payload?: { target?: string } }
  | { type: 'plan/generate' }
  | { type: 'plan/freeze'; payload: { frozen: boolean } }
  | { type: 'task/next' }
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
        page?: number;
        openSource?: boolean;
        researchCitation?: ResearchCitationPin;
      };
    }
  | { type: 'ui/focus'; payload: { target: 'conversation' | 'task' | 'evaluation' } };

interface StreamChunkPayload {
  messageId?: string;
  chunk: string;
}

interface StreamReasoningPayload {
  messageId?: string;
  delta: string;
  durationMs?: number;
  step?: number;
  reset?: boolean;
}

interface StreamProcessNotePayload {
  messageId?: string;
  step?: number;
  text: string;
  promotedFromText?: boolean;
}

interface StreamCompletePayload {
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
  latestTokenUsage?: LatestTokenUsage;
  memoryUpdates?: TurnMemoryUpdate[];
  reasoningDurationMs?: number;
  truncated?: boolean;
}

interface StreamErrorPayload {
  messageId?: string;
  error: string;
  category?: string;
  statusCode?: number;
  retryable?: boolean;
  reliabilityPhase?: string;
  reliabilityOutcome?: string;
}

/** Agent-loop SSE events surfaced to the webview. */
interface StreamAgentToolCallPayload {
  messageId?: string;
  id: string;
  name: string;
  arguments?: unknown;
  step?: number;
}

interface StreamAgentToolResultPayload {
  messageId?: string;
  id: string;
  name: string;
  ok: boolean;
  result?: unknown;
  step?: number;
  durationMs?: number;
}

interface StreamAgentStepPayload {
  messageId?: string;
  index: number;
  stop_reason?: string | null;
}

interface RestoreViewPayload {
  sessionId?: string;
  activeView?: string;
  focusProviderApiKey?: boolean;
  trainingSubmode?: string;
  trainingRestoreTarget?: 'next_hop';
  trainingCardId?: string;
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

interface DebugVisibleTrainingFacts {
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
  nextHopVisible?: boolean;
  nextHopTitle?: string;
  nextHopStatus?: string;
  nextHopContinueIn?: string;
  nextHopCandidateType?: string;
  nextHopTargetKind?: string;
  nextHopTargetId?: string;
  nextHopPlanEvidenceId?: string;
  singleCardImmersive?: boolean;
  routeStripCollapsedByDefault?: boolean;
  cardOnlyMode?: boolean;
  secondaryPanelsCollapsedByDefault?: boolean;
}

interface DebugVisibleResourcesFacts {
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

interface DebugVisibleWorkbenchFacts {
  activeView: string;
  training?: DebugVisibleTrainingFacts;
  resources?: DebugVisibleResourcesFacts;
}

/** Session row in the coach history list; snake_case as the sidecar sends it. */
export interface CoachSessionSummary {
  session_id: string;
  title?: string;
  summary: string;
  message_count: number;
  updated_at?: string | null;
  is_active?: boolean;
  latest_user_message?: string;
  latest_assistant_message?: string;
  /** A branch names the conversation and the message its side question was asked from. */
  parent_session_id?: string;
  branch_anchor_message_id?: string | null;
}

/** One Markdown-only library migration step: preview first, then one confirmation. */
export interface MarkdownOnlyMigrationSummary {
  status: 'preview' | 'confirmation_required' | 'complete' | 'partial';
  workspace_id?: string;
  dry_run?: boolean;
  resources?: number;
  originals_to_delete?: number;
  records_to_mark?: number;
  convertible?: number;
  /** Originals kept because no canonical Markdown stands behind them. */
  originals_kept?: number;
  kept_originals?: string[];
  manifest?: Array<Record<string, unknown>>;
  manifest_path?: string;
  failures?: Array<Record<string, unknown>>;
}

export type HostMessage = HostMessageBody & { scope?: WebviewSyncCursor; operation?: WebviewOperationIdentity; operationPhase?: WebviewOperationPhase };
type HostMessageBody =
  | { type: 'operation/lifecycle'; payload: { identity: WebviewOperationIdentity; phase: WebviewOperationPhase } }
  | { type: 'state/syncStatus'; payload: { status: WebviewSyncStatus; generation: number } }
  | { type: 'stageMaterials/settled'; payload: { workspaceId: string; planId: string; stageId: string } }
  | { type: 'skills/draftResult'; payload: { requestId: string; ok: boolean; draft?: unknown; message?: string } } | { type: 'session/blob'; payload: { requestId: string; blobId: string; ok: boolean; content?: string; error?: string } }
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
  | { type: 'ui/openReviewQueue' }
  | { type: 'ui/screenshotCaptured'; payload: { dataUrl: string; title?: string; url?: string; directAttach?: boolean } }
  | { type: 'ui/sessionForked'; payload: { sessionId: string; parentSessionId: string; anchorMessageId?: string } }
  | { type: 'stream/steerRejected'; payload: { text: string; reason?: string } }
  | { type: 'ui/coachPrompt'; payload: { draft: string; source?: 'commandPalette' | 'recovery'; submit?: boolean; preserveExistingDraft?: boolean; closedBookAssessment?: boolean; attachments?: MessageAttachmentPayload[] } }
  | { type: 'stream/start'; payload: { messageId: string } }
  | { type: 'stream/chunk'; payload: StreamChunkPayload }
  | { type: 'stream/reasoning'; payload: StreamReasoningPayload }
  | { type: 'stream/process_note'; payload: StreamProcessNotePayload }
  | { type: 'stream/complete'; payload: StreamCompletePayload }
  | { type: 'stream/error'; payload: StreamErrorPayload }
  | { type: 'stream/cancelled'; payload: { messageId?: string; partialContent?: string } }
  | { type: 'stream/tool_call'; payload: StreamAgentToolCallPayload }
  | { type: 'stream/tool_result'; payload: StreamAgentToolResultPayload }
  | { type: 'stream/step'; payload: StreamAgentStepPayload }
  | {
      type: 'stream/stage';
      payload: {
        messageId?: string;
        kind?: 'starting' | 'prepare' | 'think' | 'reason' | 'retrieve' | 'download' | 'organize' | 'cards' | 'finalize';
        toolName?: string;
        agentic?: boolean;
      };
    }
  | {
      type: 'resourceOrganization/pending';
      payload: { pending: boolean; operationCount?: number };
    }
  | { type: 'insights/localUsageResult'; payload: { requestId: string; ok: boolean; insights?: unknown; message?: string } }
  | {
      type: 'browserCapture/statusResult';
      payload: {
        prepared: boolean;
        paired: boolean;
        capturedCount: number | null;
        version?: string;
        zipPath?: string;
        targetDir?: string;
      };
    }
  | {
      type: 'browserCapture/installResult';
      payload: {
        ok: boolean;
        zipPath?: string;
        zipFileName?: string;
        targetDir?: string;
        version?: string;
        revealed?: boolean;
        openedBrowser?: string;
        extensionsUrl?: string;
        handshakeSeeded?: boolean;
        message?: string;
      };
    }
  | { type: 'provider/speedTest'; payload: { results: unknown[] } }
  | { type: 'session/list'; payload: { ok: boolean; sessions: CoachSessionSummary[]; message?: string } }
  | { type: 'ui/openResource'; resourceId: string }
  | { type: 'ui/coachDraftPrefill'; text: string; draftId?: string; workspaceId?: string; source?: { url: string; title: string; selection: string } }
  | { type: 'library/folders'; payload: { operationId?: string; ok: boolean; folders?: unknown; message?: string } }
  | { type: 'library/migration'; payload: { operationId?: string; ok: boolean; message?: string; summary?: MarkdownOnlyMigrationSummary } }
  | { type: 'resource/projectStructure'; payload: { requestId: string; ok: boolean; message?: string; structure?: unknown } }
  | { type: 'remoteVerification/started'; payload: { sessionId: string; cardId?: string; spec: { executable: string; args: string[] } } }
  | { type: 'remoteVerification/stream'; payload: { sessionId: string; cardId?: string; stream: 'stdout' | 'stderr'; text: string } }
  | {
      type: 'remoteVerification/finished';
      payload: {
        sessionId: string;
        cardId?: string;
        state: 'completed' | 'cancelled' | 'timed_out' | 'spawn_failed' | 'connection_lost';
        exitCode: number | null;
        passed?: boolean;
        summary: string;
      };
    }
  | { type: 'remoteCompanion/state'; payload: { state: CompanionInstallState; remoteName?: string } };
