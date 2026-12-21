import type {
  ActiveWorkbenchView,
  CoachAnswerMode,
  CoachDefaults,
  ComposerLanguage,
  EvidenceQueue,
  LearningSection,
  PersonalMemoryKind,
  ProviderConfigView,
  ResourceRecord,
  ResourceSearchMode,
  TeachingStyle,
} from "./sharedModelTypes";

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

export interface TrainingPersistenceAck {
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

export interface StreamChunkEvent {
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
  durationMs?: number;
}

export interface StreamAgentStepEvent {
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

export interface BrowserComposerSource {
  id: string;
  url: string;
  title: string;
  selection: string;
  prefill?: string;
}

export const COACH_DRAFT_APPLIED_LIMIT = 64;
