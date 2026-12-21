import type { CompanionInstallState } from "../../../../shared/src/companionInstallState";
import { normalizeLearningSection, normalizeSidebarView, normalizeTeachingStyle, type ActiveWorkbenchView, type AffectState, type BootstrapData, type CapabilityFlags, type CoachAnswerMode, type CoachDefaults, type CoachFocusView, type CoachingAdaptationProfile, type CoachingState, type CoachMemoryScope, type CoachTurnSummary, type ComposerLanguage, type ConversationArtifactKind, type ConversationMessage, type DeletedResource, type EvaluationCheck, type EvaluationReport, type EvidenceItem, type EvidenceQueue, type FirstLookSummary, type GlobalPlan, type GlobalPlanProjectLink, type GlobalUserProfile, type GoalSession, type ImplementationGuide, type LearnerState, type LearningPlan, type LearningSection, type ManagedDataFolder, type MemorySnapshot, type PersonalMemoryItem, type PersonalMemoryKind, type PersonalMemoryProvenance, type PersonalMemorySearchHit, type PersonalMemoryStatus, type PlanRuntimeReviewPoint, type PlanRuntimeStatus, type PlanStage, type PrincipleNote, type ProjectAdaptationGuide, type ProjectIdea, type ProjectProfileOverride, type ProjectSourceSuggestion, type ProviderCapabilityEvidence, type ProviderConfig, type ProviderConfigView, type ProviderLastTestResult, type ProviderModelTokenLimit, type ProviderProtocol, type ProviderSummary, type RelationshipMaturityTier, type ResearchCitationPin, type ResourceCaptureReceipt, type ResourceDetailRecord, type ResourceRecord, type ResourceSearchMode, type ResourceSearchState, type ResourceTrainingHandoffResult, type ResourceVersionCheckResult, type ReviewCadence, type ReviewQueueItem, type ReviewReminderMode, type SandboxPreview, type SandboxState, type SidebarView, type StageMaterialItem, type SubPlan, type SuggestedAction, type TaskSpec, type TeachingDecision, type TeachingStyle, type ToneDecision, type TopicThreadState, type TrainerProjectsList, type TrainerWorkspaceAdmission, type TrainingCardCandidate, type TrainingCardType, type TrainingLearningFamily, type TrainingNextHop, type TrainingReliability, type TrainingSkillDimensionKey, type TrainingSkillDimensionState, type TrainingSkillProjection, type UserIdentityFileInfo, type UserIdentityFilesSnapshot, type UserProfile, type UserRelationshipMaturity, type WorkingSetMode, type WorkspaceAuthority, type WorkspaceMemoryToggles, type WorkspaceTrainingState, type WorkspaceUnderstandingSnapshot } from "../../../../shared/src/models";
import type {
  TrainerOperationCode,
  TrainerResourceOperationKind,
} from "../../../../shared/src/protocol";
import type { ProviderProbeUsage } from "../../../../shared/src/providerTest";
import type { ProviderEndpointSpeedTestResult } from "../../../../shared/src/providerStatus";
import type {
  WebviewOperationIdentity,
  WebviewOperationPhase,
  WebviewSyncAck,
  WebviewSyncCursor,
  WebviewSyncEnvelope,
  WebviewSyncStatus,
} from "../../../../shared/src/webviewSync";

export { normalizeLearningSection, normalizeSidebarView, normalizeTeachingStyle };

export type { ActiveWorkbenchView, AffectState, BootstrapData, CapabilityFlags, CoachAnswerMode, CoachDefaults, CoachFocusView, CoachingAdaptationProfile, CoachingState, CoachMemoryScope, CoachTurnSummary, ComposerLanguage, ConversationArtifactKind, ConversationMessage, DeletedResource, EvaluationCheck, EvaluationReport, EvidenceItem, FirstLookSummary, GlobalPlan, GlobalPlanProjectLink, GlobalUserProfile, GoalSession, ImplementationGuide, LearnerState, LearningPlan, LearningSection, ManagedDataFolder, MemorySnapshot, PersonalMemoryItem, PersonalMemoryKind, PersonalMemoryProvenance, PersonalMemorySearchHit, PersonalMemoryStatus, PlanRuntimeReviewPoint, PlanRuntimeStatus, PlanStage, PrincipleNote, ProjectAdaptationGuide, ProjectIdea, ProjectProfileOverride, ProjectSourceSuggestion, ProviderCapabilityEvidence, ProviderConfig, ProviderConfigView, ProviderLastTestResult, ProviderModelTokenLimit, ProviderProbeUsage, ProviderProtocol, ProviderSummary, RelationshipMaturityTier, ResourceDetailRecord, ResourceRecord, ResourceSearchState, ResourceTrainingHandoffResult, ResourceVersionCheckResult, ReviewCadence, ReviewQueueItem, ReviewReminderMode, SandboxPreview, SandboxState, SidebarView, StageMaterialItem, SubPlan, SuggestedAction, TaskSpec, TeachingDecision, TeachingStyle, ToneDecision, TopicThreadState, TrainerProjectsList, TrainerWorkspaceAdmission, TrainingCardCandidate, TrainingCardType, TrainingLearningFamily, TrainingReliability, TrainingSkillDimensionKey, TrainingSkillDimensionState, TrainingSkillProjection, UserIdentityFileInfo, UserIdentityFilesSnapshot, UserProfile, UserRelationshipMaturity, WorkingSetMode, WorkspaceAuthority, WorkspaceMemoryToggles, WorkspaceTrainingState, WorkspaceUnderstandingSnapshot };

// Webview compatibility aliases pointing to SSOT types.
export type EvidenceQueueView = EvidenceQueue;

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

const RESOURCE_COMPOSER_INTENT_MODES = [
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
  closedBookAssessment?: boolean;
  assessmentRevealedAnswer?: boolean;
  intentSource?: "explicit" | "inferred" | "none";
  goalMode?: boolean;
  goalText?: string;
  coachDefaults?: CoachDefaults;
  attachments?: MessageAttachment[];
  useAgentLoop?: boolean;
  requestId?: string;
  branchFrom?: { anchorMessageId?: string };
  pageContext?: { selection?: string; url?: string; title?: string; content?: string; anchor?: string };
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

interface TrainingPersistenceAck {
  requestId: string;
  commandId: string;
  ok: boolean;
  data?: unknown;
  message?: string;
  continueInVsCode?: boolean;
}

export type ProviderThinkingEffortLevel = "low" | "medium" | "high" | "xhigh";
export type ProviderThinkingPresetLevel = "auto" | "disabled" | ProviderThinkingEffortLevel;

export interface ThinkingConfigInput {
  mode: "disabled" | "enabled" | "auto";
  budgetTokens?: number | "auto";
  reasoningEffort?: ProviderThinkingEffortLevel;
}

export interface LatestTokenUsage {
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  totalTokens: number;
  model?: string;
  updatedAt?: string;
}

export interface TurnMemoryUpdate {
  id: string;
  kind: PersonalMemoryKind | string;
  content: string;
  action: "added" | "updated";
}

interface StreamChunkEvent {
  messageId?: string;
  chunk: string;
}

export interface StreamReasoningEvent {
  messageId?: string;
  delta: string;
  durationMs?: number;
  step?: number;
  reset?: boolean;
}

export interface StreamProcessNoteEvent {
  messageId?: string;
  step?: number;
  text: string;
  promotedFromText?: boolean;
}

export interface StreamCompleteEvent {
  messageId?: string;
  tokens?: number;
  agentic?: boolean;
  summary?: string;
  nextStep?: string;
  stopReason?: string;
  toolCount?: number;
  nextStepRequiresConfirmation?: boolean;
  reliabilityPhase?: string;
  reliabilityOutcome?: string;
  latestTokenUsage?: LatestTokenUsage;
  memoryUpdates?: TurnMemoryUpdate[];
  reasoningDurationMs?: number;
  truncated?: boolean;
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

interface StreamAgentToolCallEvent {
  messageId?: string;
  id: string;
  name: string;
  arguments?: unknown;
  step?: number;
}

interface StreamAgentToolResultEvent {
  messageId?: string;
  id: string;
  name: string;
  ok: boolean;
  result?: unknown;
  step?: number;
  durationMs?: number;
}

interface StreamAgentStepEvent {
  messageId?: string;
  index: number;
  stop_reason?: string | null;
}

interface UiLayoutState {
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

interface BrowserComposerSource {
  id: string;
  url: string;
  title: string;
  selection: string;
  prefill?: string;
}

export const COACH_DRAFT_APPLIED_LIMIT = 64;

interface RestoreViewPayload {
  sessionId?: string;
  activeView?: string;
  focusProviderApiKey?: boolean;
  trainingSubmode?: string;
  trainingRestoreTarget?: "next_hop";
  trainingCardId?: string;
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
  | { type: "provider/cancelTest"; payload: { requestId: string } } | { type: "session/fetchBlob"; payload: { requestId: string; blobId: string } }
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
  | { type: "task/next" }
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
        page?: number;
        openSource?: boolean;
        researchCitation?: ResearchCitationPin;
      };
    }
  | { type: "ui/focus"; payload: { target: "conversation" | "task" | "evaluation" } }
  | { type: "ui/collapseToSidebar" };

export type { ProviderEndpointSpeedTestResult };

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
  | { type: "skills/draftResult"; payload: { requestId: string; ok: boolean; draft?: { trigger: string; title: string; detail: string; prompt: string; source: "model" | "template" }; message?: string } } | { type: "session/blob"; payload: { requestId: string; blobId: string; ok: boolean; content?: string; error?: string } }
  | { type: "insights/localUsageResult"; payload: { requestId: string; ok: boolean; insights?: LocalUsageInsights; message?: string } }
  | {
      type: "browserCapture/statusResult";
      payload: {
        prepared: boolean;
        paired: boolean;
        capturedCount?: number | null;
        version?: string;
        zipPath?: string;
        targetDir?: string;
      };
    }
  | {
      type: "browserCapture/installResult";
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
  | { type: "ui/pageContext"; payload: { selection?: string; title?: string; url?: string; includePage?: boolean } }
  | { type: "ui/sessionForked"; payload: { sessionId: string; parentSessionId: string; anchorMessageId?: string } }
  | { type: "ui/sidePanelProjects"; payload: SidePanelProjectsPayload }
  | { type: "stream/steerRejected"; payload: { text: string; reason?: string } }
  | {
      type: "ui/coachPrompt";
      payload: {
        draft: string;
        source?: "commandPalette" | "recovery";
        submit?: boolean;
        closedBookAssessment?: boolean;
      };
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
  | { type: "stream/reasoning"; payload: StreamReasoningEvent }
  | { type: "stream/process_note"; payload: StreamProcessNoteEvent }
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
        kind?: "starting" | "prepare" | "think" | "reason" | "retrieve" | "download" | "organize" | "cards" | "finalize";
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
