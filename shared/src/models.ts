import type { TrainerCommandCatalogItem } from "./commands";
import type { TrainerMessagePart, TrainerStreamingState } from "./protocol";
import type { ProviderCapabilityEvidence, ProviderCapabilityVerificationState } from "./providerTest";
import type { ProviderThinkingConfig } from "./providerThinking";
import type { RemoteWorkspaceType } from "./remoteWorkspace";
import type { ResearchBriefView, ResearchCitationPin, ResearchPreparation } from "./researchBrief";
import type { ResourceSearchMode } from "./resourceSearch";
import type { TrainerCustomSkill } from "./skillCatalog";
import type { StageMaterialItem } from "./stageMaterials";
import type { TransferSkillState, TransferSkillStateRecord } from "./transferSkillGovernance";
import type { ComposerLanguage } from "./types";
import type {
  PlanRuntimeRecoveryRecord,
  ProviderCapabilityRecoveryRecord,
  StreamingCheckpointRecord,
  WorkspaceProjectionRecord,
} from "./workspaceRecoveryGovernance";

export type {
  ComposerLanguage,
  PlanRuntimeRecoveryRecord,
  ProviderCapabilityEvidence,
  ProviderCapabilityRecoveryRecord,
  ProviderCapabilityVerificationState,
  ProviderThinkingConfig,
  RemoteWorkspaceType,
  ResearchBriefView,
  ResearchCitationPin,
  ResearchPreparation,
  ResourceSearchMode,
  StageMaterialItem,
  StreamingCheckpointRecord,
  TrainerCommandCatalogItem,
  TrainerCustomSkill,
  TrainerMessagePart,
  TrainerStreamingState,
  TransferSkillState,
  TransferSkillStateRecord,
  WorkspaceProjectionRecord,
};

export type CoachAnswerMode = "auto" | "coach-first" | "balanced" | "direct";
export type TeachingStyle = "auto" | "guided" | "concept-first" | "hands-on" | "challenging";

/** Normalize answer policy strings, converging legacy `"guided"` onto `"coach-first"`. */
export function normalizeCoachAnswerMode(
  value: string | null | undefined,
  fallback: CoachAnswerMode = "auto",
): CoachAnswerMode {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (normalized === "coach-first" || normalized === "guided") {
    return "coach-first";
  }
  if (normalized === "balanced" || normalized === "direct" || normalized === "auto") {
    return normalized;
  }
  return fallback;
}

/** Normalize teaching style values into the canonical webview/sidecar union. */
export function normalizeTeachingStyle(value: string | null | undefined): TeachingStyle {
  if (
    value === "auto" ||
    value === "guided" ||
    value === "concept-first" ||
    value === "hands-on" ||
    value === "challenging"
  ) {
    return value;
  }
  return "auto";
}

export function normalizeTopicThreadState(value: unknown): TopicThreadState | undefined {
  if (value === "fresh_topic" || value === "continuing" || value === "resuming") {
    return value;
  }
  return undefined;
}

export function normalizeUserRelationshipMaturity(
  value: unknown,
): UserRelationshipMaturity | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const tierRaw = typeof record.tier === "string" ? record.tier.trim() : "";
  const tier: RelationshipMaturityTier =
    tierRaw === "long_term" || tierRaw === "familiar" ? tierRaw : "new";
  const count = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
  return {
    tier,
    activeMemoryCount: count(record.activeMemoryCount ?? record.active_memory_count),
    sessionCount: count(record.sessionCount ?? record.session_count),
    workspaceCount: count(record.workspaceCount ?? record.workspace_count),
    hasExplicitProfile: Boolean(
      record.hasExplicitProfile ?? record.has_explicit_profile ?? false,
    ),
  };
}

export type CoachMemoryScope = "project" | "personal" | "session";
export type WorkingSetMode = "focused" | "balanced" | "broad";
export type ReviewCadence = "light" | "steady" | "active";
export type ReviewReminderMode = "due" | "ahead" | "digest";

export interface WorkspaceMemoryToggles {
  decisions: boolean;
  patterns: boolean;
  resources: boolean;
}

export interface CoachDefaults {
  memoryScope: CoachMemoryScope;
  workingSetMode: WorkingSetMode;
  reviewCadence: ReviewCadence;
  reviewReminderMode: ReviewReminderMode;
  workspaceMemoryToggles: WorkspaceMemoryToggles;
  /** User-authored `$trigger` skills, persisted globally / with coach defaults. */
  customSkills?: TrainerCustomSkill[];
}

export const WORKBENCH_ROUTES = [
  "coach",
  "plan",
  "resources",
  "training",
  "progress",
  "settings",
] as const;

/** @deprecated Route compatibility only; primary navigation uses PRIMARY_DESTINATIONS. */
export const COACH_FIRST_SIDEBAR_VIEWS = WORKBENCH_ROUTES;
export type SidebarView = (typeof WORKBENCH_ROUTES)[number];
export type ActiveWorkbenchView = SidebarView;

/** The three learning states live inside Chat, not in primary navigation. */
export type LearningSection = "goal" | "practice" | "progress";

export function normalizeLearningSection(
  value: SidebarView | string | null | undefined,
): LearningSection | null {
  if (value === "plan") return "goal";
  if (value === "training" || value === "practice") return "practice";
  if (value === "progress") return "progress";
  return null;
}

export function normalizeSidebarView(
  value: SidebarView | string | null | undefined,
): SidebarView {
  if (value === "resources" || value === "settings" || value === "coach") {
    return value;
  }
  return "coach";
}

export type ProviderProtocol =
  | "openai_responses"
  | "openai_chat_completions"
  | "anthropic_messages"
  | "openai_chat_completions_compatible"
  | "gemini_generate_content";

export type ProviderCredentialMode = "workspace_secret" | "ui_proxy";

export interface ProviderTaskBinding {
  alias: string;
  fallbackAliases: string[];
  requiredCapabilities: string[];
}

export type ProviderRequestDefaults = Record<string, unknown>;

export interface CapabilityFlags {
  chat: boolean;
  responses: boolean;
  vision: boolean;
  embeddings: boolean;
  tools: boolean;
  jsonSchema: boolean;
  structuredOutput: boolean;
  streaming: boolean;
  thinking?: boolean;
}

export interface ProviderModelTokenLimit {
  contextWindowTokens?: number;
  maxOutputTokens?: number;
}

export interface ProviderSummary {
  name: string;
  model: string;
  capabilities: CapabilityFlags;
  protocol?: ProviderProtocol;
  protocolFamily?: string;
}

export interface ProviderLastTestResult {
  ok: boolean;
  status: string;
  detail: string;
  checkedAt: string;
  workspaceId?: string;
  profileId?: string;
  providerName: string;
  baseUrl: string;
  model: string;
  protocol?: ProviderProtocol;
  protocolFamily?: string;
  errorCategory?: string;
  retryable?: boolean;
  statusCode?: number;
  responseLanguage?: ComposerLanguage | string;
  /** Provider-reported usage from the live probe; absent when not reported. */
  probeUsage?: {
    inputTokens?: number | null;
    outputTokens?: number | null;
    totalTokens?: number | null;
    inputCost?: number | null;
    outputCost?: number | null;
    totalCost?: number | null;
  };
  capabilityEvidence?: ProviderCapabilityEvidence[];
  toolsReady?: boolean;
  toolProbeStatus?: ProviderCapabilityVerificationState;
  streamingReady?: boolean;
  streamProbeStatus?: ProviderCapabilityVerificationState;
  thinkingReady?: boolean;
  thinkingProbeStatus?: ProviderCapabilityVerificationState;
  visionReady?: boolean;
  visionProbeStatus?: ProviderCapabilityVerificationState;
}

export interface ProviderConfig {
  name: string;
  baseUrl: string;
  apiKeyRef: string;
  model: string;
  protocol?: ProviderProtocol;
  label?: string;
  mode?: "direct" | "gateway";
  connectionType?: string;
  capabilities: CapabilityFlags;
  credentialMode?: ProviderCredentialMode;
  ignoreSystemProxy?: boolean;
  availableModels?: string[];
  catalogModels?: string[];
  allowedModels?: string[];
  deniedModels?: string[];
  modelAliases?: Record<string, string>;
  modelCapabilities?: Record<string, CapabilityFlags>;
  modelTokenLimits?: Record<string, ProviderModelTokenLimit>;
  taskBindings?: Record<string, unknown>;
  requestDefaults?: Record<string, unknown>;
  thinkingConfig?: ProviderThinkingConfig;
  contextWindowTokens?: number;
  maxOutputTokens?: number;
  embeddingModel?: string;
  catalogSource?: "provider_live" | "cached" | "manual";
  cacheTtlSeconds?: number;
  profileId?: string;
  profileLabel?: string;
  profileMode?: string;
  profileCount?: number;
  profileHistory?: Array<Record<string, unknown>>;
  providerProfiles?: Array<Record<string, unknown>>;
  providerDashboard?: Record<string, unknown>;
}

export interface ProviderProfileConfig
  extends Omit<ProviderConfig, "taskBindings" | "requestDefaults"> {
  taskBindings?: Record<string, ProviderTaskBinding>;
  requestDefaults?: ProviderRequestDefaults;
}

export interface ProviderConfigView {
  configured: boolean;
  name: string;
  baseUrl: string;
  model: string;
  contextWindowTokens?: number;
  maxOutputTokens?: number;
  apiKeyConfigured: boolean;
  capabilities: CapabilityFlags;
  requestDefaults?: Record<string, unknown>;
  thinkingConfig?: ProviderThinkingConfig;
  protocol?: ProviderProtocol;
  protocolFamily?: string;
  connectionType?: string;
  credentialMode?: ProviderCredentialMode;
  ignoreSystemProxy?: boolean;
  profileId?: string;
  profileLabel?: string;
  profileMode?: string;
  /** Saved connections, carried so the webview can list and switch between them. */
  profileCount?: number;
  availableModels: string[];
  catalogModels?: string[];
  allowedModels?: string[];
  deniedModels?: string[];
  modelAliases?: Record<string, string>;
  resolvedModel?: string;
  modelCapabilities?: Record<string, CapabilityFlags>;
  modelTokenLimits?: Record<string, ProviderModelTokenLimit>;
  taskBindings?: Record<string, unknown>;
  embeddingModel?: string;
  catalogSource?: "provider_live" | "cached" | "manual";
  cacheTtlSeconds?: number;
  modelListStatus: "idle" | "loading" | "ready" | "error";
  modelListDetail?: string;
  cacheFetchedAt?: string;
  cacheExpiresAt?: string;
  cacheSource?: "live" | "cache";
  modelErrorCategory?: string;
  modelStatusCode?: number;
  modelRetryable?: boolean;
  workspaceSecretConfigured?: boolean;
  protocolDiagnostic?: Record<string, unknown>;
  taskBindingDiagnostics?: Array<Record<string, unknown>>;
  modelDiagnostics?: Array<Record<string, unknown>>;
  modelTest?: Record<string, unknown>;
  modelListing?: Record<string, unknown>;
  diagnostics?: string[];
  warnings?: string[];
  profileHistory?: Array<Record<string, unknown>>;
  providerProfiles?: Array<Record<string, unknown>>;
  providerDashboard?: Record<string, unknown>;
  lastTestResult?: ProviderLastTestResult;
}

export interface ConnectionStatus {
  state: "starting" | "connected" | "offline";
  provider: ProviderSummary;
}

// ============================================================================
// Human-Centric Continuity: User Identity, Personal Memory, & Capability
// ============================================================================

export type RelationshipMaturityTier = "new" | "familiar" | "long_term";

export interface UserRelationshipMaturity {
  tier: RelationshipMaturityTier;
  activeMemoryCount: number;
  sessionCount: number;
  workspaceCount: number;
  hasExplicitProfile: boolean;
}

export type TopicThreadState = "fresh_topic" | "continuing" | "resuming";

export type PersonalMemoryKind =
  | "preference"
  | "cognitive_habit"
  | "shared_episode"
  | "coach_correction"
  | "teaching_insight";

export type PersonalMemoryProvenance =
  | "explicit_user"
  | "verified_outcome"
  | "model_inferred";

export type PersonalMemoryStatus = "active" | "superseded" | "deleted";

export interface PersonalMemoryItem {
  id: string;
  ownerId?: string;
  scope?: string;
  kind: PersonalMemoryKind;
  title?: string;
  content: string;
  summary?: string;
  evidenceSummary?: string;
  provenance: PersonalMemoryProvenance;
  status: PersonalMemoryStatus;
  confidence?: number;
  confirmedByUser?: boolean;
  sourceSessionId?: string | null;
  sourceWorkspaceId?: string | null;
  supersededBy?: string | null;
  supersededById?: string | null;
  supersedes?: string | null;
  tags?: string[];
  createdAt?: string;
  updatedAt?: string;
}

export interface PersonalMemorySearchHit {
  item: PersonalMemoryItem;
  score?: number;
  matchReasons?: string[];
}

export interface GlobalUserProfile {
  ownerId: string;
  name: string;
  background: string;
  longTermGoals: string[];
  weeklyHours: number;
  teachingStyle: TeachingStyle | string;
  answerPolicy: CoachAnswerMode | string;
  responseLanguage: ComposerLanguage | string;
  learnerInstructions: string;
  preferredLibraries: string[];
  customSkills: TrainerCustomSkill[];
  createdAt?: string;
  updatedAt?: string;
}

export interface ProjectProfileOverride {
  workspaceId?: string;
  targetProject?: string;
  projectContext?: string;
  focusAreas?: string[];
  preferredRhythm?: string;
  preferredLearningMode?: string;
  onboardingRequest?: string;
  updatedAt?: string;
}

export interface UserIdentityFileInfo {
  name: string;
  filename?: string;
  role?: string;
  path: string;
  exists: boolean;
  editable: boolean;
  readOnly: boolean;
  updatedAt?: string;
  byteSize?: number;
  content?: string;
}

export interface UserIdentityFilesSnapshot {
  identityDir: string;
  soul?: UserIdentityFileInfo;
  user?: UserIdentityFileInfo;
  memory?: UserIdentityFileInfo;
  teaching?: UserIdentityFileInfo;
}

export interface CapabilityProfileEntry {
  concept: string;
  verifiedCount: number;
  lastOutcome: string;
  lastVerifiedAt: string;
  workspaceIds: string[];
  sceneCount: number;
}

export interface CapabilityGrowthEvent {
  outcome: string;
  concepts: string[];
  verifiedAt: string;
}

export interface CrossDomainCapabilityOverview {
  ownerId?: string;
  capabilityProfile: Record<string, CapabilityProfileEntry>;
  growthHistory: CapabilityGrowthEvent[];
  teachingInsights: string[];
  userRelationshipMaturity?: UserRelationshipMaturity;
  longTermGoals: string[];
  preferences: string[];
}

export interface GlobalMemoryProjection {
  capabilityProfile?: Record<string, CapabilityProfileEntry>;
  growthHistory?: CapabilityGrowthEvent[];
  teachingInsights?: string[];
  preferences?: string[];
  longTermGoals?: string[];
  crossDomainSummary?: string;
}

export interface UserProfile {
  learnerName: string;
  goals: string[];
  weeklyHours: number;
  preferredStyle: string;
  answerPolicy: CoachAnswerMode;
  focusAreas: string[];
  targetProject?: string;
  preferredRhythm?: string;
  preferredLearningMode?: string;
  onboardingRequest?: string;
  projectContext?: string;
  name?: string;
  background?: string;
  longTermGoals?: string[];
  learnerInstructions?: string;
  preferredLibraries?: string[];
}

// ============================================================================
// Plans, Workspace Understanding, Tasks, & Evaluations
// ============================================================================

export interface PlanStage {
  id: string;
  title: string;
  objective: string;
  status: "done" | "active" | "queued";
  resourceIds?: string[];
}

export interface SubPlan {
  id: string;
  parentPlanId: string;
  title: string;
  description: string;
  stages: PlanStage[];
  status: "draft" | "active" | "completed" | "archived";
  progressPercent: number;
  createdAt: string;
  updatedAt: string;
}

export interface LearningPlan {
  id: string;
  title: string;
  frozen: boolean;
  cadence: string;
  summary: string;
  stages: PlanStage[];
  currentStageId?: string;
  currentStep?: string;
  whyNow?: string;
  verifyMethod?: string[];
  blockedReason?: string;
  nextAfterCurrent?: string;
  revision?: number;
}

export interface GlobalPlan {
  id: string;
  title: string;
  summary: string;
  goals: string[];
  stages: PlanStage[];
  frozen: boolean;
  currentProjectPlanId?: string;
  currentStageId?: string;
  currentStep?: string;
  whyNow?: string;
  verifyMethod?: string[];
  cadence?: string;
  focusAreas?: string[];
}

export interface GlobalPlanProjectLink {
  globalPlanId: string;
  workspaceId: string;
  projectPlanId: string;
  linkedAt: string;
  updatedAt: string;
}

export interface PlanRuntimeCurrentStage {
  id?: string;
  title?: string;
  goal?: string;
  status?: string;
}

export interface PlanRuntimeCurrentThread {
  scenario?: string;
  focusArea?: string;
  summary?: string;
  nextStep?: string;
  blocker?: string;
  currentStep?: string;
  whyNow?: string;
  verifyMethod?: string[];
  blockedReason?: string;
  nextAfterCurrent?: string;
  verifiedResult?: string;
}

export type FolderRole =
  | "empty_new_project"
  | "existing_engineering"
  | "algorithm_model"
  | "idea_scratchpad"
  | "learning_materials"
  | "mixed_uncertain";

export type ProjectTypeGuess =
  | "web_app"
  | "api_service"
  | "cli_tool"
  | "library_package"
  | "ml_model"
  | "notebook_research"
  | "mobile_app"
  | "desktop_app"
  | "embedded_iot"
  | "data_pipeline"
  | "monorepo"
  | "documentation"
  | "game"
  | "config_dotfiles"
  | "unknown";

export interface ActiveThread {
  scenario?: string;
  focusArea?: string;
  summary?: string;
  nextStep?: string;
  blocker?: string;
  verifiedResult?: string;
  decision?: string;
  teachingNote?: string;
  confidence?: string;
  evidence?: string[];
  updatedAt?: string;
}

export type ActiveThreadSnapshot = ActiveThread;

export interface FirstLookSummary {
  folderRole: FolderRole;
  projectTypeGuess: ProjectTypeGuess;
  /** P2 #24: heuristic-only subject family; `undefined` means code (fail-closed). */
  subjectFamily?: "code" | "literature";
  confidence: number;
  whyThisGuess: string;
  entryPoints: string[];
  directoryAnchors: string[];
  coreModulesOrMaterials: string[];
  riskZones: string[];
  trainingOpportunities: string[];
  unknowns: string[];
  recommendedNextStep: string;
  classificationMethod: "heuristic" | "llm_enhanced";
  classifiedAt: string;
}

export interface WorkspaceUnderstandingSnapshot {
  repoSummary: string;
  entryPoints: string[];
  featureLanes: string[];
  riskZones: string[];
  trainingOpportunities: string[];
  resourceBrief: string;
  firstLookSummary?: FirstLookSummary;
  updatedAt: string;
}

export interface PlanRuntimeReviewPoint {
  concept: string;
  reason: string;
  severity?: "low" | "medium" | "high";
  dueAt?: string;
  source?: string;
  surfaceMode?: "due" | "ahead" | "digest";
  taskHint?: string;
  focusArea?: string;
  reviewCount?: number;
  lastOutcome?: string;
  nextAction?: string;
  linkedContext?: string[];
  intervalDays?: number;
  masteryScore?: number;
  evidenceBasis?: "fsrs_recall" | "no_recall_evidence";
}

export interface PlanRuntimeCoachJudgment {
  summary?: string;
  teachingGoal?: string;
  interventionStrategy?: string;
  supportStrategy?: string;
  resumeThread?: string;
}

export type CoachAction =
  | "plan"
  | "next_task"
  | "review"
  | "hint"
  | "retry_review"
  | "task";

export type ConversationArtifactKind =
  | "task"
  | "plan"
  | "evaluation"
  | "note"
  | "idea_implementation"
  | "project_idea"
  | "project_adaptation"
  | "project_source"
  | "principle"
  | "review"
  | "plan_update"
  | "next_step";

export interface ConversationArtifact {
  kind: ConversationArtifactKind;
  title: string;
  summary?: string;
  content?: string;
  bullets?: string[];
  teaser?: string;
  recommendedAction?: CoachAction;
  rationale?: string;
  focusArea?: string;
  verification?: string[];
  metadata?: Record<string, unknown>;
}

export interface ConversationAttachment {
  label: string;
  value: string;
}

export interface NextStepHint {
  title: string;
  summary?: string;
  recommendedAction?: CoachAction;
  focusArea?: string;
  prompt?: string;
  resumeThread?: string;
  source?:
    | "agent_loop"
    | "coach_turn"
    | "active_thread"
    | "coaching_state"
    | "plan"
    | "implementation_guide"
    | "evaluation"
    | "task"
    | "review";
  mode?:
    | "coach"
    | "onboarding"
    | "idea_implementation"
    | "project_idea"
    | "project_adaptation"
    | "project_sourcing"
    | "principle"
    | "plan"
    | "task"
    | "review";
  continueIn?: "coach" | "plan" | "training";
  verification?: string[];
  /** Grounding downgrade marker for this next step (see CoachTurnSummary). */
  requiresConfirmation?: boolean;
}

export interface SuggestedAction {
  id: string;
  label: string;
  action: CoachAction;
  rationale?: string;
  artifactKind?: ConversationArtifactKind;
  prompt?: string;
  focusArea?: string;
}

export interface PlanRuntimeStatus {
  currentStage?: PlanRuntimeCurrentStage;
  currentMainThread?: PlanRuntimeCurrentThread;
  reviewPoints: PlanRuntimeReviewPoint[];
  coachJudgment?: PlanRuntimeCoachJudgment;
  nextTrainingAction?: string;
  reviewQueueSummary?: string;
  nextReviewDue?: string;
  currentStep?: string;
  currentStageId?: string;
  whyNow?: string;
  verifyMethod?: string[];
  blockedReason?: string;
  nextAfterCurrent?: string;
  nextStepHint?: NextStepHint;
  recovered?: boolean;
  resumeState?: "interrupted" | "in_progress" | "waiting";
  requestId?: string;
  revision?: number;
  verifyPlanAdvance?: {
    advanced?: boolean;
    what?: string;
    why?: string;
    next?: string;
    planId?: string | null;
  };
}

// ============================================================================
// Resources & Managed Sandbox
// ============================================================================

export const resourceVersionCheckStatuses = [
  "unchanged",
  "changed",
  "no_source",
  "no_baseline",
  "network_disabled",
  "fetch_failed",
  "stale",
  "missing",
] as const;

export const resourceVersionCheckBases = ["page", "pdf", "repository", "indexed_url"] as const;

export type ResourceVersionCheckResult = {
  resource_id: string;
  version_id: string;
  content_hash: string;
  status: (typeof resourceVersionCheckStatuses)[number];
  basis?: (typeof resourceVersionCheckBases)[number] | null;
};

export type ResourceVersionPin = { versionId: string; contentHash: string };

export type ResourceCaptureReceipt = Partial<ResourceVersionPin> & {
  resourceId: string;
  title?: string;
  deduped: boolean;
  focusBinding?: string;
};

export interface ResourceRecord {
  /** Real folders (workspace-relative or library-relative) this resource lives in. */
  library_paths?: string[];
  id: string;
  title: string;
  kind:
    | "pdf"
    | "epub"
    | "docx"
    | "pptx"
    | "html"
    | "image"
    | "markdown"
    | "text"
    | "code"
    | "url"
    | "video";
  status: "ready" | "indexing" | "attention";
  summary: string;
  source?: string;
  collectionPath?: string;
  collectionRoot?: string;
  canonicalSource?: string;
  sourceItems?: string[];
  tags?: string[];
  warnings?: string[];
  sourceType?: string;
  fileType?: string;
  projectScope?: string;
  trustState?: string;
  trustScore?: number;
  freshness?: "fresh" | "stale" | "unknown";
  indexState?: string;
  citationId?: string;
  versionId?: string;
  contentHash?: string;
  previewTier?: "rich" | "converted" | "metadata";
  previewKind?: string;
  rankScore?: number;
  rankReasons?: string[];
  matchSummary?: string;
  canInjectTrainingCard?: boolean;
  qualityFlags?: string[];
  sandboxPath?: string;
  sandboxOrigin?: string;
  sandboxSyncedAt?: string;
  sandboxDirty?: boolean;
  extractedArtifactPath?: string;
  canonicalMarkdownPath?: string | null;
  canonicalOriginalPath?: string | null;
  parser?: string;
  parserVersion?: string;
  pageCount?: number | null;
  slideCount?: number | null;
  /** Structured provenance of a search hit (page/slide/heading/line). */
  location?: Record<string, unknown>;
  updatedAt?: string;
}

export interface ResourceDetailRecord extends ResourceRecord {}

export type ResourceTrainingHandoffOutcome = "ready" | "blocked" | "not-current" | "failed";
export type ResourceTrainingHandoffReason =
  | "resource_missing"
  | "resource_needs_refresh"
  | "connection"
  | "unavailable";

export interface ResourceTrainingHandoffResult {
  requestId: string;
  resourceId: string;
  outcome: ResourceTrainingHandoffOutcome;
  reason?: ResourceTrainingHandoffReason;
  generatedCardId?: string;
  selectedCardId?: string;
}

export interface ResourceSearchState {
  requestId?: string;
  workspaceId?: string;
  query: string;
  total: number;
  rankingStrategy?: string;
  filters: Record<string, string>;
  hits: ResourceDetailRecord[];
}

export interface DeletedResource {
  resourceId: string;
  title: string;
  deletedAt?: string;
  collectionPath?: string;
  recoverable: boolean;
}

export interface SandboxPreview {
  path: string;
  relativePath?: string;
  title?: string;
  fileKind?: string;
  previewTier?: string;
  previewKind?: string;
  languageHint?: string;
  renderedFrom?: string;
  content?: string;
  excerpt?: string;
  html?: string;
  isBinary?: boolean;
  isEditable?: boolean;
  canNativeOpen?: boolean;
  structuredData?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  assetUri?: string;
}

export interface WorkspaceAuthority {
  activeWorkspaceRoot?: string;
  rootUri?: string;
  authoritySource?: string;
  remoteName?: string;
  authorityMode?: string;
  authorityScope?: "project" | "trainer_sandbox" | string;
  resourceWriteAllowed?: boolean;
  resourceWriteEvidence?: {
    operation?: string;
    scope?: string;
    targetRoot?: string;
    allowed?: boolean;
    reason?: string;
  };
  permissionLevel?: string;
  permissionLabel?: string;
  allowedOperations?: string[];
  mountedSources?: string[];
  ledgerEntryCount?: number;
  checkpointCount?: number;
  trashRoot?: string;
  nextSafeAction?: string;
  projectAuthority?: WorkspaceAuthority | null;
  sandboxAuthority?: WorkspaceAuthority | null;
}

export type TrainerProjectAdmissionStatus =
  | "root-missing"
  | "project-found"
  | "managed"
  | "browse"
  | "ignored";

export type TrainerWorkspaceReconciliationState = "waiting" | "retry-required";
export type TrainerWorkspaceReconciliationAction = "continue-waiting" | "retry" | "abandon";

export interface TrainerWorkspaceReconciliation {
  reason: string;
  jobId?: string;
  updatedAt: string;
  state: TrainerWorkspaceReconciliationState;
  availableActions: readonly TrainerWorkspaceReconciliationAction[];
}

export interface TrainerWorkspaceAdmission {
  status: TrainerProjectAdmissionStatus;
  rootPath?: string;
  rootId?: string;
  projectId?: string;
  contextId?: string;
  projectName?: string;
  projectPath?: string;
  canonicalProjectPath?: string;
  identityStatus?: "pending" | "verified" | "reconcile-required";
  manifestRevision?: number;
  pathRevision?: number;
  updatedAt?: string;
  reconciliation?: TrainerWorkspaceReconciliation;
}

/** One row of the Settings "added projects" list. */
export interface TrainerProjectListEntry {
  projectPath: string;
  projectName: string;
  adoptionMode: TrainerProjectAdmissionStatus;
  identityStatus?: "pending" | "verified" | "reconcile-required";
  isCurrent: boolean;
  updatedAt?: string;
}

export interface TrainerProjectsList {
  rootPath?: string;
  projects: TrainerProjectListEntry[];
}

export interface ManagedDataFolder {
  configuredPath?: string;
  effectivePath: string;
  defaultPath: string;
  source: "recommended" | "custom";
  status: "ready";
  storageTier?: "managed" | "workspace" | "temp_fallback" | string;
  userLibraryRoot?: string;
  authorityScope?: string;
  libraryWriteAllowed?: boolean;
  resourceWriteAllowed?: boolean;
}

export interface SandboxState {
  rootPath?: string;
  sandboxRootPath?: string;
  workspaceRootPath?: string;
  activeWorkspaceRoot?: string;
  trashRootPath?: string;
  managedRoots?: string[];
  ready?: boolean;
  linkedResourceCount?: number;
  totalFiles?: number;
  totalDirectories?: number;
  totalSizeBytes?: number;
  lastUpdatedAt?: string;
  selectedPath?: string;
  nodes?: Array<Record<string, unknown>>;
  notes?: string[];
  preview?: SandboxPreview;
  recentCommands?: Array<Record<string, unknown>>;
  latestCommand?: Record<string, unknown> | null;
  authority?: WorkspaceAuthority;
  capabilitySummary?: Record<string, unknown>;
  threatSummary?: Record<string, unknown>;
  sandboxRoot?: string;
  nextSafeAction?: string;
}

// ============================================================================
// Tasks, Evaluations, Reviews, & Coaching Signals
// ============================================================================

export interface TaskSpec {
  id: string;
  title: string;
  description: string;
  constraints: string[];
  acceptanceCriteria: string[];
  nextActionLabel: string;
}

export interface EvaluationCheck {
  id: string;
  label: string;
  status: "pass" | "fail" | "warn" | "pending";
  detail: string;
}

export interface EvaluationReport {
  headline: string;
  summary: string;
  passRate: number;
  updatedAt: string;
  checks: EvaluationCheck[];
  nextStep: string;
}

export interface ReviewQueueItem {
  concept: string;
  reason: string;
  dueAt?: string;
  source: "weakness" | "mastery" | "reflection" | "plan";
  severity: "low" | "medium" | "high";
  surfaceMode?: "due" | "ahead" | "digest";
  taskHint?: string;
  focusArea?: string;
  reviewCount?: number;
  lastOutcome?: string;
  nextAction?: string;
  linkedContext?: string[];
  intervalDays?: number;
  masteryScore?: number;
  evidenceBasis?: "fsrs_recall" | "no_recall_evidence";
}

export type ReviewQueueActionSnapshot = {
  action: "accept" | "snooze" | "done" | "skip" | "reset";
  outcome: "queued" | "completed" | "needs_more_practice" | "deferred" | "dismissed";
};

export type LearnerSignal = "steady" | "blocked" | "uncertain" | "curious";

export type CoachingScenario =
  | "general"
  | "onboarding"
  | "idea_implementation"
  | "project_idea"
  | "project_adaptation"
  | "project_sourcing"
  | "principle"
  | "remote_workspace"
  | "debug_loop"
  | "function_guidance"
  | "review"
  | "plan"
  | "task"
  | "next_task";

export interface CoachingState {
  scenario: CoachingScenario;
  answerMode: CoachAnswerMode | "guided";
  learnerSignal: LearnerSignal;
  summary: string;
  nextStep: string;
  encouragement: string;
  interventionStrategy?: string;
  teachingGoal?: string;
  resumeThread?: string;
  decision?: string;
  blocker?: string;
  teachingNote?: string;
  confidence?: string;
  evidence?: string[];
  supportStrategy?: string;
  updatedAt: string;
}

export interface CoachTurnSummary {
  scenario: CoachingScenario;
  learnerSignal: LearnerSignal;
  summary: string;
  nextStep: string;
  encouragement?: string;
  interventionStrategy?: string;
  teachingGoal?: string;
  resumeThread?: string;
  decision?: string;
  blocker?: string;
  teachingNote?: string;
  confidence?: string;
  evidence?: string[];
  supportStrategy?: string;
  decisionReason?: string;
  tone?: ToneDecision["tone"];
  verbosityBias?: ToneDecision["verbosityBias"];
  activeStage?: string;
  activeTask?: string;
  dueReviewCount?: number;
  reviewQueueSummary?: string;
  failingChecks?: string[];
  artifactKinds?: ConversationArtifactKind[];
  suggestedActionTypes?: CoachAction[];
  backgroundMode?: "embedded";
  /** Teaching-turn grounding downgrade: next step needs learner confirmation. */
  requiresConfirmation?: boolean;
}

export interface CoachOrientationView {
  objectKind?: "provider" | "workspace" | "conversation" | "plan" | "training";
  objectLabel?: string;
  state?: "needs_setup" | "waiting" | "working" | "blocked" | "ready" | "interrupted";
  why?: string;
  primaryAction?:
    | "open_settings"
    | "open_plan"
    | "open_training"
    | "compose"
    | "wait"
    | "retry"
    | "resume_checkpoint";
  primaryActionLabel?: string;
  nextStep?: string;
  advancedWhere?: string;
  source?: "snapshot";
  revision?: number;
  userRelationshipMaturity?: UserRelationshipMaturity;
  topicThreadState?: TopicThreadState;
}

export interface CoachFocusView {
  currentFocus?: string;
  reviewRhythm?: string;
  nextStep?: string;
  activeStage?: string;
  activeTask?: string;
  scenario?: CoachingScenario;
  relationshipStage?: "intake" | "active";
  firstTurnPriority?: string;
  strategyPreferenceSummary?: string;
  continuitySummary?: string;
  recentTeachingSignals?: string[];
  teachingObservations?: string[];
  recentWins?: string[];
  dueReviewCount?: number;
  language?: string;
  /** Turn stamp from backend `pressure_blocks_live_object_mint`. */
  pressureBlocksLiveObjectMint?: boolean;
  /** Turn stamp from backend `streak_blocks_live_object_mint`. */
  streakBlocksLiveObjectMint?: boolean;
  /** Turn stamp from backend `closed_loop_return_blocks_task_mint`. */
  closedLoopReturnBlocksTaskMint?: boolean;
}

export interface CoachingAdaptationProfile {
  challengeLevel?: "lower" | "steady" | "raise";
  hintDepth?: "direct" | "guided" | "lighter";
  reviewUrgency?: "high" | "normal" | "low";
  explanationMode?: "rebuild" | "grounded" | "transfer";
  nextStepBias?: "shrink" | "steady" | "widen";
  summary?: string;
  evidence?: string[];
  difficulty?: "easy" | "medium" | "hard";
  hintCount?: number;
  explanationDepth?: "rebuild" | "grounded" | "transfer";
  codeReveal?: "full" | "scaffold" | "withhold";
  practiceType?: "recover" | "focused" | "stretch";
  reviewFrequency?: "sooner" | "normal" | "later";
  materialRecommendation?: "simpler" | "current" | "transfer";
  nextPlanStep?: "shrink" | "hold" | "widen";
  shouldRevealCode?: boolean;
  successStreak?: number;
  failureStreak?: number;
  pedagogyMode?: "socratic" | "direct" | "debug_guide";
  transferSceneCount?: number;
  timeBudget?: "tight" | "normal" | "ample";
  projectComplexity?: "simple" | "moderate" | "complex";
  taskUrgency?: "low" | "medium" | "high";
  /** Turn stamp from backend `pressure_blocks_live_object_mint`. */
  pressureBlocksLiveObjectMint?: boolean;
  /** Turn stamp from backend `streak_blocks_live_object_mint`. */
  streakBlocksLiveObjectMint?: boolean;
  /** Turn stamp from backend `closed_loop_return_blocks_task_mint`. */
  closedLoopReturnBlocksTaskMint?: boolean;
}

export interface MemoryLayerView {
  layer: string;
  title: string;
  summary: string;
  status: "active" | "quiet" | "empty";
  evidenceCount: number;
  highlights: string[];
  canInjectTrainingCard?: boolean;
  resourceSignals?: Array<{ key: string; signal: string; sourceFocus?: string; scenario?: string }>;
  teachingAssets?: Array<{ id: string; title: string; focusArea?: string; trustScore?: number }>;
}

export interface EvidenceItem {
  id: string;
  workspaceId?: string;
  summary: string;
  source: string;
  sourceCardId?: string;
  concepts: string[];
  outcome: string;
  confidence: number;
  verified?: boolean;
  verificationSource?: string;
  timestamp?: string;
  targetPlanStageId?: string;
  targetPlanStep?: string;
  adopted?: boolean;
  adoptedAt?: string | null;
  deferredAt?: string | null;
  deferralReason?: string;
  rejectedAt?: string | null;
  rejectionReason?: string;
}

export interface EvidenceQueue {
  pending: EvidenceItem[];
  deferred: EvidenceItem[];
  adopted: EvidenceItem[];
  rejected: EvidenceItem[];
  history?: EvidenceItem[];
  unscoped?: EvidenceItem[];
  totalCount: number;
}

export type EvidenceQueueSnapshot = EvidenceQueue;

export interface PlanChangeCandidate {
  id: string;
  workspaceId?: string;
  planId?: string;
  reason: string;
  diff: Record<string, unknown>;
  impact: Record<string, unknown>;
  status: "pending" | "acknowledged" | "rejected";
  createdAt?: string;
  acknowledgedAt?: string | null;
  acknowledgementNote?: string;
}

export interface MemorySnapshot {
  learningActivity?: LearningActivity[];
  researchBriefs?: ResearchBriefView[];
  currentFocus: string;
  weakSpots: string[];
  recentWins: string[];
  reviewSummary: string;
  reviewRhythm: string;
  dueReviews: ReviewQueueItem[];
  teachingObservations: string[];
  coachingAdaptation?: CoachingAdaptationProfile;
  coachAnchor?: string;
  topWeakness?: string;
  lowestMasteryConcepts?: string[];
  dueReviewCount?: number;
  paceSignal?: string;
  activeThread?: ActiveThread;
  memoryEvidence: string[];
  evidenceQueue?: EvidenceQueue;
  flashDeck?: { selectedCardId?: string; selected_card_id?: string };
  planChangeCandidates?: PlanChangeCandidate[];
  subplans?: SubPlan[];
  providerDiagnostics?: Array<Record<string, unknown>>;
  selectedResourceDetail?: ResourceDetailRecord;
  sandboxPreview?: SandboxPreview;
  sandboxState?: SandboxState;
  workspaceUnderstanding?: WorkspaceUnderstandingSnapshot;
  /** Unified human-centric user profile & personal memory continuity. */
  globalUserProfile?: GlobalUserProfile;
  projectProfileOverride?: ProjectProfileOverride;
  personalMemoryItems?: PersonalMemoryItem[];
  userRelationshipMaturity?: UserRelationshipMaturity;
  identityFiles?: UserIdentityFilesSnapshot;
  globalMemory?: GlobalMemoryProjection;
  workspace?: {
    workspaceId?: string;
    windowTrusted?: boolean;
    responseLanguage?: ComposerLanguage;
    answerMode?: CoachAnswerMode;
    resourceSearchMode?: ResourceSearchMode;
    followCurrentFile?: boolean;
    contextDetail?: "focused" | "balanced" | "full";
    includeCurrentFile?: boolean;
    includeSelection?: boolean;
    includeDiagnostics?: boolean;
    includeRelatedFiles?: boolean;
    learnerName?: string;
    projectContext?: string;
    preferredRhythm?: string;
    preferredLearningMode?: string;
    onboardingRequest?: string;
    latestLearningFocusArea?: string;
    latest_learning_focus_area?: string;
    latestTransferState?: TransferSkillStateRecord;
    liveTrainingSelection?: { workspaceId?: string; cardId?: string; selectedAt?: string };
    latestPlanRuntime?: PlanRuntimeRecoveryRecord;
    latestProviderCapability?: ProviderCapabilityRecoveryRecord;
    latestStreamingCheckpoint?: StreamingCheckpointRecord;
    resourceSandbox?: ManagedDataFolder;
    trainerWorkspace?: TrainerWorkspaceAdmission;
    trainerProjects?: TrainerProjectsList;
    coachDefaults?: Omit<Partial<CoachDefaults>, "workspaceMemoryToggles"> & {
      workspaceMemoryToggles?: Partial<WorkspaceMemoryToggles>;
    };
  };
}

export interface LearnerState {
  currentConfidence: number;
  frustrationLevel: number;
  attemptCountRecent: number;
  needsRescue: boolean;
  needsReview: boolean;
  preferredHintDepth: string;
  learnerSignal: LearnerSignal;
  activeFocus: string;
  evidence: string[];
}

export type TeachingMode =
  | "onboarding"
  | "idea_implementation"
  | "project_idea_mining"
  | "project_adaptation"
  | "planning"
  | "concept_teaching"
  | "engineering_challenge"
  | "review_reflection"
  | "project_sourcing"
  | "principle_explanation"
  | "guided"
  | "scaffold"
  | "balanced"
  | "direct_rescue"
  | "challenge"
  | "reflection";

export type ToneProfile =
  | "steady"
  | "guided_build"
  | "proactive_coach"
  | "steady_migration"
  | "teaching_clarity"
  | "review_loop"
  | "concise_rescue";

export interface AffectState {
  frustrationLevel: number;
  confidenceLevel: number;
  momentumLevel: number;
  needsReassurance: boolean;
  urgencyLevel: "low" | "medium" | "high";
  recoverySignal?: "steady" | "recovering" | "fragile" | "overloaded";
}

export interface ToneDecision {
  tone: "steady" | "encouraging" | "concise_rescue" | "reflective";
  verbosityBias: "short" | "medium" | "expanded";
  acknowledgeProgress: boolean;
  avoidOverwhelm: boolean;
}

export interface TeachingDecision {
  mode: TeachingMode;
  reason: string;
  primaryGoal: string;
  lessonShape: string;
  exerciseShape?: string;
  teachingStrategy?: string;
  closingMove?: string;
  artifactPriority?: string[];
  shouldEndWithQuestion?: boolean;
  shouldGenerateExercise?: boolean;
  shouldRevealCode?: boolean;
  hintBudget?: number;
  revealStrategy?: string;
  explanationDepth?: string;
  shouldGenerateCard?: boolean;
  shouldSurfaceReview?: boolean;
  shouldChallengeLearner?: boolean;
  shouldPauseAdvancement?: boolean;
  shouldProducePlanArtifact: boolean;
  shouldTriggerDeepAnalysis: boolean;
  shouldFocusOnImplementationSteps: boolean;
  toneProfile: ToneProfile;
  focusArea?: string;
  /** A closed-book assessment is running: the coach withholds the answer until asked. */
  closedBookAssessment?: boolean;
  /** The learner asked for the answer during an assessment; the reply explains in full. */
  assessmentRevealedAnswer?: boolean;
}

export interface ImplementationGuide {
  ideaSummary: string;
  scopeBoundary: string;
  mvpDefinition: string;
  currentStep: string;
  nextSteps: string[];
  validationStrategy: string[];
  openQuestions: string[];
  codebaseEntryPoints?: string[];
  riskNotes?: string[];
  teachingGoal?: string;
  successSignal?: string;
  fallbackStep?: string;
}

export type ProjectIdeaKind =
  | "feature"
  | "refactor"
  | "test"
  | "architecture"
  | "developer_experience";

export interface ProjectIdea {
  id: string;
  title: string;
  summary: string;
  sourceArea: string;
  ideaKind: ProjectIdeaKind;
  learningValue: string;
  engineeringValue: string;
  difficulty: string;
  suggestedScope: string;
  firstStep: string;
  acceptanceSignals: string[];
  whyNow: string;
  prerequisites?: string[];
}

export interface ProjectAdaptationGuide {
  targetOutcome: string;
  currentConstraints: string[];
  affectedAreas: string[];
  preserveAreas: string[];
  firstMigrationStep: string;
  migrationSequence: string[];
  validationCheckpoints: string[];
  rollbackNotes: string[];
}

export interface ProjectSourceSuggestion {
  title: string;
  sourceKind: "reference_repo" | "reference_impl" | "training_repo";
  repoHint: string;
  fitReason: string;
  trainingValue: string;
  firstFilter: string;
  firstTask: string;
  caution: string;
  tags: string[];
  sourceUrl: string;
  retrievedAt: string;
  trustScore: number;
  qualityFlags: string[];
}

export interface PrincipleNote {
  currentPrinciple: string;
  whyItMatters: string;
  commonMistake: string;
  applyNow: string;
  transferTargets: string[];
  concreteAnchor?: string;
  transferableLesson?: string;
  relatedChecks?: string[];
  sourceAssetTitle?: string;
}

// ============================================================================
// Training Workbench & Skill Projection
// ============================================================================

export type TrainingConversationCandidateType =
  | "project_context_candidate"
  | "resource_import_candidate"
  | "evidence_candidate"
  | "flash_candidate"
  | "practice_candidate"
  | "coach_visible_status"
  | "micro_drill_prompt"
  | "card_invocation";

export type TrainingCardType = "practice" | "flash";
export type TrainingLearningFamily = "code" | "theory";
export type TrainingLearningSubtype = string;

export type TrainingNextHopCandidateType =
  | "evidence_candidate"
  | "flash_candidate"
  | "practice_candidate";

export type TrainingProjectScope =
  | "global"
  | "current_project"
  | "project_subplan"
  | "sandbox"
  | "unknown";

export interface TrainingBlockedCardCandidate {
  cardId: string;
  type: TrainingCardType;
  title: string;
  reasons: string[];
}

export interface TrainingHandoff {
  handoffId?: string;
  cardId?: string;
  reflection?: string;
  reflectedAt?: string;
  learningPhase?: "learn" | "try" | "verify" | "reflect" | "return";
  candidateId?: string;
  candidateType?: TrainingConversationCandidateType;
  targetKind?: string;
  targetId?: string;
  continueIn?: "chat" | "training" | "plan" | "resources" | "none";
  acceptedInto?: string;
  handoffStatus?: string;
  handoffSummary?: string;
  blockedBy?: string;
  coachOnly?: boolean;
  cardType?: TrainingCardType;
  cardTitle?: string;
  scenarioPack?: string;
  learnerDeliverables?: string[];
  verificationSteps?: string[];
  successSignal?: string;
  returnWith?: string;
  nextAfterCompletion?: string;
  fallbackAction?: string;
  returnMode?: "result" | "blocker" | "verification_required" | "reflection_required" | "return_required";
  returnSummary?: string;
  verificationState?: string;
  judgedAt?: string;
  sourceChain?: string[];
}

export interface TrainingNextHop {
  candidateId?: string;
  candidateType?: TrainingNextHopCandidateType;
  title?: string;
  summary?: string;
  whyNow?: string;
  projectScope?: TrainingProjectScope;
  continueIn?: "chat" | "training" | "plan";
  targetKind?: string;
  targetId?: string;
  acceptedInto?: string;
  status?:
    | "created"
    | "surfaced"
    | "accepted"
    | "continued_in_chat"
    | "verification_required"
    | "reflection_required"
    | "return_required"
    | "dismissed"
    | "deferred"
    | "blocked"
    | "expired"
    | "archived";
  statusReason?: string;
  blockedBy?: string;
  handoffStatus?: string;
  handoffSummary?: string;
  coachOnly?: boolean;
  cardType?: TrainingCardType;
  cardTitle?: string;
  scenarioPack?: string;
  returnMode?: "result" | "blocker" | "verification_required" | "reflection_required" | "return_required";
  returnSummary?: string;
  judgedAt?: string;
  reviewArtifactId?: string;
  reviewArtifactStatus?: string;
  reviewRecoveryMode?: string;
  planEvidenceId?: string;
  nextAfterCompletion?: string;
  fallbackAction?: string;
  sourceChain?: string[];
}

export interface TrainingCardCandidate {
  cardId: string;
  type: TrainingCardType;
  title: string;
  whyNow?: string;
  status?: string;
  reviewState?: "pending" | "deferred" | "saved" | "rejected";
  /** P1.4 candidate management: learner-controlled flags, server-owned. */
  important?: boolean;
  cardPriority?: number;
  mergedInto?: string;
  learningPhase?: "learn" | "try" | "verify" | "reflect" | "return";
  question?: string;
  choices?: string[];
  answerMode?: string;
  expectedAnswer?: string;
  learnerAnswer?: string;
  learningFamily?: TrainingLearningFamily;
  learningSubtype?: TrainingLearningSubtype;
  knowledgeType?: string;
  focusArea?: string;
  targetSkill?: string;
  scenarioPack?: string;
  scenario?: string;
  problemStatement?: string;
  suggestedWorkspaceAction?: string;
  apiHints?: string[];
  constraints?: string[];
  deliverable?: string;
  selfCheck?: string[];
  expectedAnswerShape?: string;
  validationMethod?: string;
  verificationMethod?: string;
  filesToTouch?: string[];
  learnerDeliverables?: string[];
  verificationSteps?: string[];
  acceptanceCriteria?: string[];
  successSignal?: string;
  expectedSymbols?: string[];
  returnWith?: string;
  nextAfterCompletion?: string;
  trainerReviewInput?: string;
  stuckRecovery?: string;
  reflectionPrompt?: string;
  hintLadder?: string[];
  commonMistakes?: string[];
}

export interface ActiveTrainingCardRouting {
  selectedCardId?: string;
  selectedCard?: {
    cardId?: string;
    title?: string;
    type?: TrainingCardType;
    learningPhase?: "learn" | "try" | "verify" | "reflect" | "return";
    question?: string;
    choices?: string[];
    answerMode?: string;
    expectedAnswer?: string;
    learnerAnswer?: string;
    learningFamily?: TrainingLearningFamily;
    learningSubtype?: TrainingLearningSubtype;
    knowledgeType?: string;
    focusArea?: string;
    targetSkill?: string;
    scenarioPack?: string;
    scenario?: string;
    problemStatement?: string;
    suggestedWorkspaceAction?: string;
    apiHints?: string[];
    constraints?: string[];
    deliverable?: string;
    selfCheck?: string[];
    expectedAnswerShape?: string;
    validationMethod?: string;
    verificationMethod?: string;
    filesToTouch?: string[];
    learnerDeliverables?: string[];
    verificationSteps?: string[];
    acceptanceCriteria?: string[];
    successSignal?: string;
    expectedSymbols?: string[];
    returnWith?: string;
    nextAfterCompletion?: string;
    trainerReviewInput?: string;
    stuckRecovery?: string;
    reflectionPrompt?: string;
    hintLadder?: string[];
    commonMistakes?: string[];
  };
  whyThisCard?: string;
  blockedCandidates?: TrainingBlockedCardCandidate[];
  fallbackAction?: string;
  nextAfterCompletion?: string;
  candidateCount?: number;
  eligibleCount?: number;
}

export interface TrainingEventLedgerEntry {
  eventId?: string;
  eventType?: string;
  candidateId?: string;
  candidateStatus?: string;
  candidateStatusReason?: string;
  candidateContinueIn?: "chat" | "training" | "plan" | "resources" | "none";
  candidateType?: TrainingConversationCandidateType;
  selectedCardId?: string;
  selectedCardType?: TrainingCardType;
  selectedCardTitle?: string;
  cardCandidateId?: string;
  cardCandidateType?: TrainingCardType;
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
  returnMode?: "result" | "blocker" | "verification_required" | "reflection_required" | "return_required";
  returnSummary?: string;
  candidateTargetKind?: string;
  candidateTargetId?: string;
  candidateProjectScope?: TrainingProjectScope;
  candidateBlockedBy?: string;
  candidateAcceptedInto?: string;
  candidateWhyNow?: string;
  candidateTitle?: string;
  statusSummary?: string;
  statusDetail?: string;
  statusKind?: string;
  blockedCandidates?: TrainingBlockedCardCandidate[];
  createdAt?: string;
}

export interface ReviewArtifactSummary {
  id?: string;
  title?: string;
  focusArea?: string;
  source?: string;
  status?: string;
  summary?: string;
  rootCause?: string;
  guardrail?: string;
  nextSelfImplementationRule?: string;
  recommendedRecoveryMode?: string;
  recommendedActions?: string[];
  verifiedResult?: string;
  blockedReason?: string;
  partialProgress?: string;
  lastAction?: string;
  updatedAt?: string;
}

export interface ScenarioLabSummary {
  id?: string;
  title?: string;
  summary?: string;
  focusArea?: string;
  learningPhase?: "learn" | "try" | "verify" | "return" | "reflect";
  learningFamily?: TrainingLearningFamily;
  learningSubtype?: string;
  filesToTouch?: string[];
  expectedSymbols?: string[];
  status?: string;
  successSignal?: string;
  reviewOutcome?: string;
  learnerDeliverables?: string[];
  verificationSteps?: string[];
  migrateBackGuidance?: string[];
  dependencyKeys?: string[];
  relatedApis?: string[];
  lastAction?: string;
  updatedAt?: string;
}

export interface TheoryDrillQuestion {
  id?: string;
  prompt: string;
  choices?: string[];
  answer?: string;
  explanation?: string;
}

export interface TheoryDrillSummary {
  id?: string;
  title?: string;
  focusArea?: string;
  status?: string;
  summary?: string;
  successSignal?: string;
  returnWith?: string;
  questions?: TheoryDrillQuestion[];
  lastAction?: string;
  updatedAt?: string;
}

export interface TrainingReliability {
  requestId?: string;
  idempotencyKey?: string;
  commandId?: string;
  cardId?: string;
  handoffId?: string;
  phase?:
    | "intent"
    | "pending"
    | "executing"
    | "succeeded"
    | "failed"
    | "acked"
    | "cancelled";
  revision?: number;
  snapshotRevision?: number;
  createdAt?: string;
  updatedAt?: string;
  ackedAt?: string;
  timeoutAt?: string;
  cancelRequested?: boolean;
  outcome?: "success" | "failure" | "cancelled" | "timeout" | "";
  error?: string;
  recoverable?: boolean;
  recoveryAction?: string;
  learningPhase?: string;
}

/** Phase-D capability model: one skill dimension projected from evidence. */
export interface TrainingSkillEvidenceRow {
  evidenceId?: string;
  attemptId?: string;
  timestamp?: string;
  result?: string;
  assistanceLevel?: string;
  trustLevel?: string;
  evidenceKind?: string;
  scenario?: string;
  recallDelayDays?: number;
  recallRating?: string;
  delayedRecallQualified?: boolean;
}

export interface TrainingSkillDimensionState {
  state: "not_verified" | "assisted" | "independent" | "repeat_verified" | "needs_review";
  score?: number;
  verifiedCount?: number;
  independentAttemptCount?: number;
  independentEvidenceCount?: number;
  cognitiveStage?: string;
  cardId?: string;
  /** drilldown rows answering "why this state" — newest first. */
  evidence?: TrainingSkillEvidenceRow[];
}

export type TrainingSkillDimensionKey =
  | "comprehension"
  | "implementation"
  | "debugging"
  | "expression"
  | "appreciation"
  | "transfer"
  | "delayed_recall";

export interface TrainingSkillProjection {
  workspaceId?: string;
  attemptId?: string;
  cardId?: string;
  subjectFamily?: string;
  updatedAt?: string;
  dimensions: Partial<Record<TrainingSkillDimensionKey, TrainingSkillDimensionState>>;
}

export interface WorkspaceTrainingState {
  workspaceId?: string;
  latestConversationHandoff?: TrainingHandoff;
  latestTrainingHandoff?: TrainingHandoff;
  latestTrainingReliability?: TrainingReliability;
  latestTransferState?: TransferSkillStateRecord;
  latestTrainingNextHop?: TrainingNextHop;
  latestTrainingSubmode?: string;
  latestLearningFocusArea?: string;
  latestLearningFollowup?: string;
  latestLearningVerifiedResult?: string;
  latestLearningBlocker?: string;
  latestLearningAbandonReason?: string;
  latestLearningPartialProgress?: string;
  selectedCardId?: string;
  selectedCardType?: TrainingCardType;
  selectedCardTitle?: string;
  selectedCardStatus?: string;
  trainingCardCandidates?: TrainingCardCandidate[];
  activeTrainingCardRouting?: ActiveTrainingCardRouting;
  trainingEventLedger?: TrainingEventLedgerEntry[];
  reviewArtifact?: ReviewArtifactSummary;
  scenarioLab?: ScenarioLabSummary;
  theoryDrill?: TheoryDrillSummary;
  dueReviews?: ReviewQueueItem[];
  skillProjection?: TrainingSkillProjection;
}

export interface TrainingPlanBinding {
  planId: string;
  stageId: string;
  step: string;
  revision?: number;
}

/** Server-owned continuous capability goal (GoalBar renders, never owns). */
export type GoalActivityKind = "evaluation" | "training_attempt" | "verification" | "review";
export type GoalActivityResult = "passed" | "failed" | "pending" | "completed" | "unknown";

export interface GoalActivity {
  activityId: string;
  kind: GoalActivityKind;
  summary: string;
  result: GoalActivityResult;
  concept: string;
  occurredAt: string;
  evidenceRefs: string[];
  eventKey?: string;
}

export interface GoalSession {
  goalId: string;
  workspaceId?: string;
  sessionId?: string | null;
  title: string;
  concept: string;
  capability: string;
  planId?: string | null;
  stageId?: string | null;
  status: "active" | "paused" | "completed";
  source: "user_explicit" | "coach_detected" | "plan_stage";
  currentPosition: string;
  latestActivity?: GoalActivity | null;
  activities: GoalActivity[];
  activityCount: number;
  evidenceCount: number;
  startedAt: string;
  updatedAt: string;
  lastActivityAt?: string | null;
  completedAt?: string | null;
}

export interface LearningActivity {
  id: string;
  kind: string;
  timestamp: string;
  title?: string;
  cardId?: string;
  resourceId?: string;
  nextDue?: string;
  trustLevel?: string;
  result?: string;
}

// ============================================================================
// Conversation, Live Context, Research Compatibility, & BootstrapData
// ============================================================================

export interface LiveContext {
  activeFile?: string;
  activeLanguageId?: string;
  selectionRange?: string;
  selectionPreview?: string;
  diagnosticsSummary: string;
  documentVersion?: number;
  recentFiles: string[];
  recentEditedFiles: string[];
  relatedFiles: string[];
  diagnosticErrors?: number;
  diagnosticWarnings?: number;
}

export interface ConversationMessage {
  id: string;
  role: "system" | "assistant" | "user";
  author: string;
  body: string;
  timestamp: string;
  sourceView?: ActiveWorkbenchView;
  sourceResourceIds?: string[];
  /** Wall-clock of the agent turn that wrote this reply, in milliseconds. */
  durationMs?: number;
  researchPreparation?: ResearchPreparation;
  parts?: TrainerMessagePart[];
  attachments?: ConversationAttachment[];
  imagePreviews?: Array<{
    id: string;
    name?: string;
    mimeType: string;
    dataUrl: string;
  }>;
  artifacts?: ConversationArtifact[];
  contextNote?: string;
  /** Visible source footnote of a sent turn (kept separate from internal `contextNote`). */
  sourceNote?: string;
  /** Server-side turn metadata (coach focus / next step / review rhythm). */
  metadata?: Record<string, unknown>;
  support?: {
    preview?: string;
    lines?: string[];
  };
}

export type AgentRole = "researcher" | "editor" | "critic" | "synthesizer";
export type ThemeStatus = "planning" | "active" | "paused" | "completed";
export type ScheduleCadence = "daily" | "weekly" | "biweekly" | "monthly";

export interface ResearchCheckpoint {
  id: string;
  label: string;
  due_date: string;
  completed: boolean;
}

export interface ResearchSchedule {
  start_date: string | null;
  end_date: string | null;
  cadence: ScheduleCadence | string | null;
  checkpoints: ResearchCheckpoint[];
}

export interface ResearchThread {
  id: string;
  angle: string;
  depth: "shallow" | "medium" | "deep" | string;
  status: string;
  findings_count: number;
}

export interface ResearchTheme {
  id: string;
  title: string;
  description: string;
  duration_weeks: number;
  status: ThemeStatus;
  schedule: ResearchSchedule;
  threads: ResearchThread[];
  artifacts_count: number;
  created_at: string;
  updated_at: string;
}

export interface ThinkingEntry {
  id: string;
  role: AgentRole;
  question: string;
  conclusion: string;
  created_at: string;
}

export interface AgentState {
  current_role: AgentRole;
  thinking_log: ThinkingEntry[];
  pending_questions: string[];
  self_review_count: number;
  current_iteration: number;
  max_review_rounds: number;
}

export interface ResearchApproval {
  id: string;
  title: string;
  description: string;
  created_at: string;
}

export interface ResearchScheduleThemeStatus {
  theme_id: string;
  theme_title: string;
  status: ThemeStatus;
  duration_weeks?: number;
  progress_percentage: number;
  time_elapsed_percentage: number;
  next_checkpoint?: ResearchCheckpoint | null;
  overdue_checkpoints?: ResearchCheckpoint[];
  threads_count?: number;
  artifacts_count?: number;
}

export interface ResearchScheduleStatus {
  themes: ResearchScheduleThemeStatus[];
  themes_needing_advance: string[];
  total_checkpoints?: number;
  completed_checkpoints?: number;
}

export interface ResearchWorkbenchGate {
  messages: ConversationMessage[];
  pending_approvals: string[];
  notifications: string[];
}

export interface ResearchProject {
  id: string;
  title: string;
  description: string;
  themes: ResearchTheme[];
  agent_state: AgentState;
  gate: ResearchWorkbenchGate;
  active_themes_count: number;
  created_at: string;
  updated_at: string;
}

export interface ResearchState {
  project: ResearchProject | null;
  scheduleStatus?: ResearchScheduleStatus;
  schedule_status?: ResearchScheduleStatus;
}

export interface BootstrapData {
  /** Host generation changes when the runtime database is replaced or switched. */
  runtimeDataGeneration?: string;
  /** History confirmed for the current workspace by a server session snapshot. */
  sessionHistoryRestored?: boolean;
  /** The learner explicitly focused a library document. */
  liveResourceFocus?: boolean;
  /** Machine-scoped opt-in anonymous telemetry consent. */
  telemetryOptIn?: boolean;
  workspaceName: string;
  sessionLabel: string;
  /** Remote-window identity for the webview (Remote-SSH/WSL/Tunnel/container). */
  workspace?: {
    remoteName?: string;
    isRemoteWorkspace?: boolean;
  };
  connection: ConnectionStatus;
  providerConfig: ProviderConfigView;
  liveContext: LiveContext;
  profile: UserProfile;
  globalUserProfile?: GlobalUserProfile;
  userRelationshipMaturity?: UserRelationshipMaturity;
  plan: LearningPlan;
  /** Server-owned continuous capability goal; GoalBar mirrors it. */
  goal?: GoalSession;
  globalPlan?: GlobalPlan;
  projectPlanLink?: GlobalPlanProjectLink;
  task: TaskSpec;
  evaluation: EvaluationReport;
  memory: MemorySnapshot;
  workspaceTrainingState?: WorkspaceTrainingState;
  stageMaterials?: Record<string, StageMaterialItem[]>;
  coachingState?: CoachingState;
  learnerState?: LearnerState;
  affectState?: AffectState;
  teachingDecision?: TeachingDecision;
  toneDecision?: ToneDecision;
  implementationGuide?: ImplementationGuide;
  projectIdeas?: ProjectIdea[];
  projectAdaptationGuide?: ProjectAdaptationGuide;
  projectSources?: ProjectSourceSuggestion[];
  principleNotes?: PrincipleNote;
  coachTurn?: CoachTurnSummary;
  coachFocus?: CoachFocusView;
  coachOrientation?: CoachOrientationView;
  planRuntimeStatus?: PlanRuntimeStatus;
  workspaceProjection?: WorkspaceProjectionRecord;
  nextStepHint?: NextStepHint;
  reviewQueueSummary: string;
  nextReviewDue?: string;
  streamingState: TrainerStreamingState;
  resources: ResourceRecord[];
  deletedResources?: DeletedResource[];
  resourceSearch?: ResourceSearchState;
  conversation: ConversationMessage[];
  suggestedActions: SuggestedAction[];
  commands: TrainerCommandCatalogItem[];
  /** Compatibility-only research state. */
  research?: ResearchState;
}
