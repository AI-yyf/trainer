import type { StageMaterialItem } from './models';
import type { AffectState, CoachingState, EvaluationReport, GlobalPlan, GlobalPlanProjectLink, ImplementationGuide, LatestTokenUsage, LearnerState, LearningPlan, MemorySnapshot, PlanRuntimeStatus, PrincipleNote, ProviderConfig, ProjectAdaptationGuide, ProjectIdea, ProjectSourceSuggestion, TaskSpec, TeachingDecision, ToneDecision, TurnMemoryUpdate, UserProfile } from "./models";
export type { LatestTokenUsage, TurnMemoryUpdate };
import type { ComposerLanguage } from "./types";
import { providerQuotaRecovery } from "./providerStatus";
import {
  normalizeOperationReliabilityOutcome,
  normalizeOperationReliabilityPhase,
  operationReliabilityLooksSuccessful,
} from "./operationReliabilityGovernance";
import {
  normalizeProcessNotes,
  normalizeReasoningSegments,
  type TurnProcessNote,
  type TurnReasoningSegment,
} from "./turnProcessTimeline";
export type { TurnProcessNote, TurnReasoningSegment };

type WorkbenchPanel = "coach" | "plan" | "settings";

export type CoachActionType =
  | "plan"
  | "next_task"
  | "review"
  | "hint"
  | "retry_review"
  | "task";

export type CoachArtifactKind =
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

export type ChatMessage = {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: string;
};

type NextStepHintSource =
  | "agent_loop"
  | "coach_turn"
  | "active_thread"
  | "coaching_state"
  | "plan"
  | "implementation_guide"
  | "evaluation"
  | "task"
  | "review";

type NextStepHintContinueIn = "coach" | "plan" | "training";

type NextStepHint = {
  title: string;
  summary?: string;
  recommendedAction?: CoachActionType;
  focusArea?: string;
  prompt?: string;
  resumeThread?: string;
  source?: NextStepHintSource;
  continueIn?: NextStepHintContinueIn;
  verification?: string[];
};

type WorkbenchSuggestedAction = {
  id: string;
  label: string;
  action: string;
  rationale?: string;
  prompt?: string;
  focusArea?: string;
};

export type WorkbenchSnapshot = {
  sidecarStatus: "unknown" | "starting" | "ready" | "error";
  activePanel: WorkbenchPanel;
  messages: ChatMessage[];
  profile?: UserProfile;
  plan?: LearningPlan;
  globalPlan?: GlobalPlan;
  projectPlanLink?: GlobalPlanProjectLink;
  currentTask?: TaskSpec;
  evaluation?: EvaluationReport;
  memory: MemorySnapshot;
  provider?: ProviderConfig;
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
  reviewQueueSummary: string;
  nextReviewDue?: string;
  planRuntimeStatus?: PlanRuntimeStatus;
  suggestedActions?: WorkbenchSuggestedAction[];
  stageMaterials?: Record<string, StageMaterialItem[]>;
  latestTokenUsage?: LatestTokenUsage;
};

export type SessionMessageRequest = {
  sessionId?: string;
  message: string;
  formalPlanMutation?: boolean;
  activeView?: "coach" | "plan" | "resources" | "training" | "progress" | "settings";
  resourceIds?: string[];
  currentFile?: {
    path: string;
    languageId: string;
    content: string;
    contentExcerpt?: string;
    contentLineSpan?: string;
    contentStrategy?: string;
    selectionText?: string;
    selectionRange?: string;
    diagnostics?: string[];
    recentFiles?: string[];
    recentEditedFiles?: string[];
    relatedFiles?: Array<Record<string, string>>;
  };
  responseLanguage?: string;
  answerMode?: "auto" | "coach-first" | "guided" | "balanced" | "direct";
  closedBookAssessment?: boolean;
  assessmentRevealedAnswer?: boolean;
  coachDefaults?: {
    memoryScope?: "project" | "personal" | "session";
    workingSetMode?: "focused" | "balanced" | "broad";
    reviewCadence?: "light" | "steady" | "active";
    reviewReminderMode?: "due" | "ahead" | "digest";
    workspaceMemoryToggles?: {
      decisions?: boolean;
      patterns?: boolean;
      resources?: boolean;
    };
  };
};

export type ProviderTestRequest = {
  provider: ProviderConfig;
  apiKey?: string;
  responseLanguage?: string;
};

// =============================================================================
// Typed message parts
// =============================================================================

const trainerMessagePartTypes = [
  "markdown",
  "code",
  "diff",
  "math",
  "mermaid",
  "table",
  "citation",
  "tool_call",
  "tool_result",
  "reasoning",
  "process_note",
  "coach_visible_status",
  "training_card",
  "plan_update",
  "test_result",
  "file_preview",
  "checklist",
  "alert",
] as const;

type TrainerMessagePartType = (typeof trainerMessagePartTypes)[number];

type MarkdownPart = {
  type: "markdown";
  content: string;
};

type CodePart = {
  type: "code";
  code: string;
  language?: string;
  path?: string;
};

type DiffPart = {
  type: "diff";
  patch: string;
  language?: string;
};

type MathPart = {
  type: "math";
  tex: string;
  display?: boolean;
};

type MermaidPart = {
  type: "mermaid";
  source: string;
};

type TablePart = {
  type: "table";
  columns: string[];
  rows: Array<Array<string | number | boolean | null>>;
};

export type CitationPart = {
  type: "citation";
  resourceId: string;
  versionId?: string;
  contentHash?: string;
  location?: Record<string, unknown>;
  displayLocation?: string;
  chunkId?: string;
  label: string;
  title?: string;
  source?: string;
  /** Real citation identity recorded by the library when one exists. */
  citationId?: string;
  /** Web sources open by URL instead of resolving a library resource id. */
  url?: string;
  snippet?: string;
  summary?: string;
  sourceType?: string;
  freshness?: string;
  referenceOrigin?: "library" | "library_auto" | "web_research" | string;
  fetchedAt?: string;
  whyItMatters?: string;
  trustScore?: number;
  /** The indexed/cited version is older than the resource's current head. */
  stale?: boolean;
  currentVersionId?: string;
  currentContentHash?: string;
};

type ToolCallPart = {
  type: "tool_call";
  id: string;
  name: string;
  status: "pending" | "called" | "completed" | "failed" | "cancelled";
  args: Record<string, unknown>;
  step?: number;
};

type ToolResultPart = {
  type: "tool_result";
  callId: string;
  name?: string;
  result?: unknown;
  error?: string;
  step?: number;
  durationMs?: number;
  displayKind?: "practice_verification";
  status?: string;
  summary?: string;
  detail?: string;
  nextStep?: string;
  passed?: boolean;
  path?: string;
};

export type TrainerToolActivity = {
  id: string;
  name: string;
  /** `skipped`: the turn was not allowed to run this step (a gate said no). */
  status: "running" | "succeeded" | "failed" | "skipped";
  args?: Record<string, unknown>;
  result?: unknown;
  step?: number;
  startedAt?: number;
  durationMs?: number;
};

type TrainerToolActivityUpdate = {
  id: string;
  name?: string;
  status: TrainerToolActivity["status"];
  args?: Record<string, unknown>;
  result?: unknown;
  step?: number;
  startedAt?: number;
  durationMs?: number;
};

export type TrainerStreamingState = {
  isStreaming: boolean;
  streamedContent: string;
  streamedReasoning?: string;
  reasoningStartedAt?: number;
  reasoningDurationMs?: number;
  reasoningSegments?: TurnReasoningSegment[];
  processNotes?: TurnProcessNote[];
  streamMessageId?: string;
  streamError?: string;
  agentActivity: TrainerToolActivity[];
  agentStep?: number;
  liveStageKind?:
    | "starting"
    | "prepare"
    | "think"
    | "reason"
    | "retrieve"
    | "download"
    | "organize"
    | "cards"
    | "finalize";
  completionSummary?: string;
  completionNextStep?: string;
  completionStopReason?: string;
  toolCount?: number;
  agentic?: boolean;
  reliabilityPhase?:
    | "intent"
    | "pending"
    | "executing"
    | "succeeded"
    | "failed"
    | "acked"
    | "cancelled";
  reliabilityOutcome?: "success" | "failure" | "cancelled" | "timeout" | "";
};

export type TrainerResourceOperationKind =
  | "delete"
  | "restore"
  | "search"
  | "index"
  | "upload"
  | "save-research-brief"
  | "capture"
  | "link-learning"
  | "check-versions"
  | "organize"
  | "export";

export type TrainerOperationCode =
  | "operation_completed"
  | "operation_scope_changed"
  | "plan_revision_conflict"
  | "live_plan_task_gate"
  | "training_card_generation_failed"
  | "training_verification_target_mismatch"
  | "attestation_undelivered";

export type TrainerOperationMessage = {
  tone: "info" | "success" | "error";
  message: string;
  /** Structured status classification replacing legacy bracketed text markers. */
  code?: TrainerOperationCode;
  /** True when the host/command layer authored localized, path-free copy to display verbatim. */
  curated?: boolean;
  /** Plan revision reported on `plan_revision_conflict`. */
  currentRevision?: string;
  /** Gate detail reported on `live_plan_task_gate`. */
  gateKind?: "no_live" | "leftover";
  /** Correlates an async resource command invocation with its webview waiter. */
  resourceOperation?: { kind: TrainerResourceOperationKind; requestId: string };
  /**
   * Structured provider outcome attached by the host for connection actions.
   * Surfaces use it to tell "saved but not verified" apart from a clean pass
   * without string-matching the message text.
   */
  providerTest?: {
    ok?: boolean;
    errorCategory?: string;
    statusCode?: number;
    retryable?: boolean;
  };
  /**
   * Browser side panel: a step that writes or tests local code belongs in VS
   * Code. The banner offers one button that opens the coach there.
   */
  openInVsCode?: string;
};

export type ReasoningPart = {
  type: "reasoning";
  text?: string;
  durationMs?: number;
  segments?: TurnReasoningSegment[];
  summary?: string;
  detail?: string;
  redacted?: boolean;
  sourceChain?: string[];
  hintLadder?: string[];
  verificationSteps?: string[];
};

export type ProcessNotePart = {
  type: "process_note";
  text: string;
  step?: number;
};

type CoachVisibleStatusPart = {
  type: "coach_visible_status";
  status: "working" | "done" | "blocked" | "degraded";
  summary: string;
  detail?: string;
  nextStep?: string;
  resumeThread?: string;
  stopReason?: string;
  source?: "agent_loop" | "coach" | "system";
  toolNames?: string[];
  stepCount?: number;
  displayKind?: "practice_verification";
  decision?: string;
  blocker?: string;
  teachingNote?: string;
  confidence?: string;
  evidence?: string[];
};

type TrainingCardPart = {
  type: "training_card";
  cardId: string;
  cardType?: "practice" | "flash";
  title?: string;
  focusArea?: string;
  scenarioPack?: string;
  targetSkill?: string;
  difficulty?: "easy" | "medium" | "hard";
  status?: string;
  whyNow?: string;
  problemStatement?: string;
  deliverable?: string;
  validationMethod?: string;
  successSignal?: string;
  fallbackAction?: string;
  nextAfterCompletion?: string;
  dueAt?: string;
  intervalDays?: number;
  masteryScore?: number;
  stability?: number;
  fsrsDifficulty?: number;
  retrievability?: number;
  fsrsState?: string;
  reviewSource?: string;
  hintLadder?: string[];
  verificationSteps?: string[];
  sourceChain?: string[];
};

type PlanUpdatePart = {
  type: "plan_update";
  planId: string;
  changes: unknown[];
};

type TestResultPart = {
  type: "test_result";
  command: string;
  status: "pass" | "fail" | "unknown";
  outputRef?: string;
  detail?: string;
};

export type FilePreviewPart = {
  type: "file_preview";
  resourceId: string;
  path: string;
  title?: string;
  content?: string;
  html?: string;
  assetUri?: string;
  previewTier?: "rich" | "converted" | "metadata";
  previewKind?: string;
  canNativeOpen?: boolean;
  structuredData?: Record<string, unknown>;
  truncated?: boolean;
};

type ChecklistPart = {
  type: "checklist";
  items: Array<{ label: string; done: boolean }>;
};

type AlertPart = {
  type: "alert";
  level: "info" | "warn" | "error";
  title: string;
  detail?: string;
};

export type TrainerMessagePart =
  | MarkdownPart
  | CodePart
  | DiffPart
  | MathPart
  | MermaidPart
  | TablePart
  | CitationPart
  | ToolCallPart
  | ToolResultPart
  | ReasoningPart
  | ProcessNotePart
  | CoachVisibleStatusPart
  | TrainingCardPart
  | PlanUpdatePart
  | TestResultPart
  | FilePreviewPart
  | ChecklistPart
  | AlertPart;

export interface NormalizeTurnMemoryUpdatesOptions {
  defaultKind?: string;
  allowGeneratedId?: boolean;
  sanitizeText?: (raw: unknown) => string;
}

export function normalizeTurnMemoryUpdates(
  value: unknown,
  options?: NormalizeTurnMemoryUpdatesOptions,
): TurnMemoryUpdate[] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    return undefined;
  }
  const defaultKind = options?.defaultKind ?? "teaching_insight";
  const allowGeneratedId = options?.allowGeneratedId === true;
  const sanitizeText = options?.sanitizeText;
  const updates: TurnMemoryUpdate[] = [];
  for (const entry of value) {
    const row = asObjectRecord(entry);
    if (!row) {
      continue;
    }
    const rawContent = sanitizeText ? sanitizeText(row.content) : asString(row.content);
    const content = (rawContent ?? "").trim();
    if (!content) {
      continue;
    }
    const rawId = asString(row.id)?.trim();
    const id = rawId || (allowGeneratedId ? `mem-${updates.length}` : "");
    if (!id) {
      continue;
    }
    const kind = asString(row.kind)?.trim() || defaultKind;
    const rawAction = asString(row.action)?.trim().toLowerCase();
    const action: TurnMemoryUpdate["action"] =
      rawAction === "updated" ? "updated" : "added";
    updates.push({ id, kind, content, action });
  }
  return updates.length > 0 ? updates : undefined;
}

export function normalizeTrainerMessageParts(value: unknown): TrainerMessagePart[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const normalized = value
    .map((item) => normalizeTrainerMessagePart(item))
    .filter((item): item is TrainerMessagePart => Boolean(item));
  return normalized.length > 0 ? normalized : undefined;
}

export function findCoachVisibleStatusPart(
  parts: TrainerMessagePart[] | undefined,
): CoachVisibleStatusPart | undefined {
  if (!Array.isArray(parts) || parts.length === 0) {
    return undefined;
  }
  return parts.find(
    (part): part is CoachVisibleStatusPart => part.type === "coach_visible_status",
  );
}

export function deriveTrainerToolActivity(
  parts: TrainerMessagePart[] | undefined,
): TrainerToolActivity[] {
  if (!Array.isArray(parts) || parts.length === 0) {
    return [];
  }

  let activities: TrainerToolActivity[] = [];

  for (const part of parts) {
    if (part.type === "tool_call") {
      activities = upsertTrainerToolActivity(activities, {
        id: part.id,
        name: part.name,
        status: mapToolCallPartStatus(part.status),
        args: part.args,
        step: part.step,
      });
      continue;
    }

    if (part.type === "tool_result") {
      activities = upsertTrainerToolActivity(activities, {
        id: part.callId,
        name: part.name,
        status: part.error ? "failed" : "succeeded",
        result: part.result,
        step: part.step,
        durationMs: part.durationMs,
      });
    }
  }

  return activities;
}

/** Whether a tool result says the step was not run: the turn was not allowed to. */
export function toolResultWasSkipped(result: unknown): boolean {
  return typeof result === "object" && result !== null && (result as { skipped?: unknown }).skipped === true;
}

export function upsertTrainerToolActivity(
  activities: TrainerToolActivity[] | undefined,
  update: TrainerToolActivityUpdate,
): TrainerToolActivity[] {
  const list = Array.isArray(activities) ? [...activities] : [];
  const existingIndex = list.findIndex((item) => item.id === update.id);
  const current = existingIndex >= 0 ? list[existingIndex] : undefined;
  const next: TrainerToolActivity = {
    id: update.id,
    name: update.name ?? current?.name ?? humanizeToolIdentifier(update.id),
    status: update.status ?? current?.status ?? "running",
  };
  const nextArgs =
    Object.prototype.hasOwnProperty.call(update, "args") ? update.args : current?.args;
  const nextResult =
    Object.prototype.hasOwnProperty.call(update, "result") ? update.result : current?.result;
  const nextStep =
    Object.prototype.hasOwnProperty.call(update, "step")
      ? update.step ?? current?.step
      : current?.step;
  const nextStartedAt =
    Object.prototype.hasOwnProperty.call(update, "startedAt")
      ? update.startedAt ?? current?.startedAt
      : current?.startedAt;
  const nextDurationMs =
    Object.prototype.hasOwnProperty.call(update, "durationMs")
      ? update.durationMs ?? current?.durationMs
      : current?.durationMs;

  if (nextArgs !== undefined) {
    next.args = nextArgs;
  }
  if (nextResult !== undefined) {
    next.result = nextResult;
  }
  if (nextStep !== undefined) {
    next.step = nextStep;
  }
  if (nextStartedAt !== undefined) {
    next.startedAt = nextStartedAt;
  }
  if (nextDurationMs !== undefined) {
    next.durationMs = nextDurationMs;
  }

  if (existingIndex >= 0) {
    list[existingIndex] = next;
    return list;
  }

  list.push(next);
  return list;
}

export function createEmptyTrainerStreamingState(): TrainerStreamingState {
  return {
    isStreaming: false,
    streamedContent: "",
    streamError: undefined,
    streamMessageId: undefined,
    agentActivity: [],
    agentStep: undefined,
    liveStageKind: undefined,
    completionSummary: undefined,
    completionNextStep: undefined,
    completionStopReason: undefined,
    toolCount: undefined,
    agentic: undefined,
    reliabilityPhase: undefined,
    reliabilityOutcome: undefined,
  };
}

export function normalizeTrainerStreamingState(value: unknown): TrainerStreamingState {
  const fallback = createEmptyTrainerStreamingState();
  const record = asObjectRecord(value);
  if (!record) {
    return fallback;
  }

  const rawActivities = Array.isArray(record.agentActivity)
    ? record.agentActivity
    : Array.isArray(record.agent_activity)
      ? record.agent_activity
      : [];
  const agentActivity = rawActivities.reduce<TrainerToolActivity[]>((items, item) => {
    const row = asObjectRecord(item);
    const id = asString(row?.id);
    const status = normalizeTrainerToolActivityStatus(asString(row?.status));
    if (!id || !status) {
      return items;
    }
    return upsertTrainerToolActivity(items, {
      id,
      name: asString(row?.name),
      status,
      args: asObjectRecord(row?.args) ?? asObjectRecord(row?.arguments),
      result: row?.result,
      step: asNumber(row?.step),
      startedAt: asNumber(row?.startedAt) ?? asNumber(row?.started_at),
      durationMs: asNumber(row?.durationMs) ?? asNumber(row?.duration_ms),
    });
  }, []);
  const toolCount =
    asNumber(record.toolCount) ??
    asNumber(record.tool_count) ??
    (agentActivity.length > 0 ? agentActivity.length : undefined);

  const streamedReasoning =
    asString(record.streamedReasoning) ?? asString(record.streamed_reasoning);
  const reasoningStartedAt =
    asNumber(record.reasoningStartedAt) ?? asNumber(record.reasoning_started_at);
  const reasoningDurationMs =
    asNumber(record.reasoningDurationMs) ?? asNumber(record.reasoning_duration_ms);
  const reasoningSegments = normalizeReasoningSegments(
    record.reasoningSegments ?? record.reasoning_segments,
  );
  const processNotes = normalizeProcessNotes(
    record.processNotes ?? record.process_notes,
  );

  return {
    isStreaming:
      asBoolean(record.isStreaming) ?? asBoolean(record.is_streaming) ?? fallback.isStreaming,
    streamedContent:
      asString(record.streamedContent) ??
      asString(record.streamed_content) ??
      fallback.streamedContent,
    ...(streamedReasoning !== undefined ? { streamedReasoning } : {}),
    ...(reasoningStartedAt !== undefined ? { reasoningStartedAt } : {}),
    ...(reasoningDurationMs !== undefined ? { reasoningDurationMs } : {}),
    ...(reasoningSegments !== undefined ? { reasoningSegments } : {}),
    ...(processNotes !== undefined ? { processNotes } : {}),
    streamMessageId:
      asString(record.streamMessageId) ?? asString(record.stream_message_id),
    streamError: asString(record.streamError) ?? asString(record.stream_error),
    agentActivity,
    agentStep: asNumber(record.agentStep) ?? asNumber(record.agent_step),
    liveStageKind:
      record.liveStageKind === "starting" ||
      record.liveStageKind === "prepare" ||
      record.liveStageKind === "think" ||
      record.liveStageKind === "reason" ||
      record.liveStageKind === "retrieve" ||
      record.liveStageKind === "download" ||
      record.liveStageKind === "organize" ||
      record.liveStageKind === "cards" ||
      record.liveStageKind === "finalize"
        ? record.liveStageKind
        : undefined,
    completionSummary:
      asString(record.completionSummary) ?? asString(record.completion_summary),
    completionNextStep:
      asString(record.completionNextStep) ?? asString(record.completion_next_step),
    completionStopReason:
      asString(record.completionStopReason) ?? asString(record.completion_stop_reason),
    toolCount,
    agentic: asBoolean(record.agentic),
    reliabilityPhase: normalizeOperationReliabilityPhase(
      asString(record.reliabilityPhase) ?? asString(record.reliability_phase),
    ),
    reliabilityOutcome: normalizeOperationReliabilityOutcome(
      asString(record.reliabilityOutcome) ?? asString(record.reliability_outcome),
    ),
  };
}

/** One learner-visible streaming phrase in all eight languages. */
type TrainerStreamingCopy = Record<ComposerLanguage, string>;

function localizeTrainerStreamingCopy(
  language: ComposerLanguage,
  copy: TrainerStreamingCopy,
): string {
  return copy[language] ?? copy["en-US"];
}

export function describeTrainerStopReason(
  stopReason: string | undefined,
  language: ComposerLanguage,
): string | undefined {
  const normalized = stopReason?.trim();
  if (!normalized || normalized === "completed" || normalized === "stop") {
    return undefined;
  }

  const labels: Record<string, Record<ComposerLanguage, string>> = {
    cancelled: {
      "zh-CN": "已取消",
      "en-US": "Cancelled",
      "es-ES": "Cancelado",
      "fr-FR": "Annulé",
      "de-DE": "Abgebrochen",
      "ja-JP": "キャンセル",
      "ko-KR": "취소됨",
      "pt-BR": "Cancelado",
    },
    coach_finalize: {
      "zh-CN": "教练收束",
      "en-US": "Coach wrapped up",
      "es-ES": "El coach cerró la ronda",
      "fr-FR": "Le coach a conclu",
      "de-DE": "Coach abgeschlossen",
      "ja-JP": "コーチが収束しました",
      "ko-KR": "코치가 마무리했습니다",
      "pt-BR": "O coach encerrou a rodada",
    },
    no_progress: {
      "zh-CN": "没有新证据",
      "en-US": "No new evidence",
      "es-ES": "Sin evidencia nueva",
      "fr-FR": "Aucune nouvelle preuve",
      "de-DE": "Keine neuen Belege",
      "ja-JP": "新しい証拠がありません",
      "ko-KR": "새로운 증거가 없습니다",
      "pt-BR": "Sem novas evidências",
    },
    timeout: {
      "zh-CN": "超时",
      "en-US": "Took too long",
      "es-ES": "Tardó demasiado",
      "fr-FR": "Trop long",
      "de-DE": "Hat zu lange gedauert",
      "ja-JP": "時間がかかりました",
      "ko-KR": "시간이 너무 오래 걸렸습니다",
      "pt-BR": "Demorou demais",
    },
    provider_error: {
      "zh-CN": "模型错误",
      "en-US": "Model error",
      "es-ES": "Error del modelo",
      "fr-FR": "Erreur du modèle",
      "de-DE": "Modellfehler",
      "ja-JP": "モデルエラー",
      "ko-KR": "모델 오류",
      "pt-BR": "Erro do modelo",
    },
    invalid_key_or_permission: {
      "zh-CN": "API key 被拒绝",
      "en-US": "API key blocked",
      "es-ES": "API key bloqueada",
      "fr-FR": "Clé API bloquée",
      "de-DE": "API-Schlüssel blockiert",
      "ja-JP": "API キーがブロックされました",
      "ko-KR": "API 키 차단됨",
      "pt-BR": "API key bloqueada",
    },
    quota_exhausted: {
      "zh-CN": "服务商额度已用完",
      "en-US": "Provider quota exhausted",
      "es-ES": "Cuota del provider agotada",
      "fr-FR": "Quota du provider épuisé",
      "de-DE": "Provider-Kontingent aufgebraucht",
      "ja-JP": "provider の利用枠を使い切りました",
      "ko-KR": "provider 할당량 소진",
      "pt-BR": "Cota do provider esgotada",
    },
    model_unsupported: {
      "zh-CN": "模型不可用",
      "en-US": "Model unsupported",
      "es-ES": "Modelo no compatible",
      "fr-FR": "Modèle non pris en charge",
      "de-DE": "Modell nicht unterstützt",
      "ja-JP": "モデルが未対応です",
      "ko-KR": "지원되지 않는 모델",
      "pt-BR": "Modelo sem suporte",
    },
    model_not_found: {
      "zh-CN": "模型无通道",
      "en-US": "Model unavailable",
      "es-ES": "Modelo no disponible",
      "fr-FR": "Modèle indisponible",
      "de-DE": "Modell nicht verfügbar",
      "ja-JP": "モデルを利用できません",
      "ko-KR": "모델을 사용할 수 없음",
      "pt-BR": "Modelo indisponível",
    },
    malformed_response: {
      "zh-CN": "protocol 不匹配",
      "en-US": "Protocol mismatch",
      "es-ES": "Protocolo no coincide",
      "fr-FR": "Protocole incompatible",
      "de-DE": "Protokoll passt nicht",
      "ja-JP": "protocol が一致しません",
      "ko-KR": "protocol 불일치",
      "pt-BR": "Protocolo incompatível",
    },
    rate_limit: {
      "zh-CN": "rate limit",
      "en-US": "Rate limited",
      "es-ES": "Límite de peticiones",
      "fr-FR": "Limite de débit atteinte",
      "de-DE": "Ratenlimit erreicht",
      "ja-JP": "レート制限に達しました",
      "ko-KR": "요청 한도 초과",
      "pt-BR": "Limite de requisições",
    },
    network: {
      "zh-CN": "网络问题",
      "en-US": "Network issue",
      "es-ES": "Problema de red",
      "fr-FR": "Problème réseau",
      "de-DE": "Netzwerkproblem",
      "ja-JP": "ネットワークの問題",
      "ko-KR": "네트워크 문제",
      "pt-BR": "Problema de rede",
    },
    agent_error: {
      "zh-CN": "执行错误",
      "en-US": "Execution error",
      "es-ES": "Error de ejecución",
      "fr-FR": "Erreur d'exécution",
      "de-DE": "Ausführungsfehler",
      "ja-JP": "実行エラー",
      "ko-KR": "실행 오류",
      "pt-BR": "Erro de execução",
    },
    max_steps: {
      "zh-CN": "步数上限",
      "en-US": "Step cap reached",
      "es-ES": "Se alcanzó el límite de pasos",
      "fr-FR": "Limite d'étapes atteinte",
      "de-DE": "Schrittlimit erreicht",
      "ja-JP": "上限ステップ数に達しました",
      "ko-KR": "단계 한도 도달",
      "pt-BR": "Limite de etapas atingido",
    },
    local_guided_training: {
      "zh-CN": "本地引导训练（未调用模型）",
      "en-US": "Local guided training (no model call)",
      "es-ES": "Entrenamiento guiado local (sin llamada al modelo)",
      "fr-FR": "Entraînement guidé local (sans appel au modèle)",
      "de-DE": "Lokales geführtes Training (kein Modellaufruf)",
      "ja-JP": "ローカルのガイド学習（モデル呼び出しなし）",
      "ko-KR": "로컬 가이드 학습(모델 호출 없음)",
      "pt-BR": "Treino guiado local (sem chamada ao modelo)",
    },
  };

  const repairedZhLabels: Partial<Record<keyof typeof labels, string>> = {
    coach_finalize: "教练收束",
    no_progress: "没有新证据",
    timeout: "超时",
    provider_error: "模型错误",
    invalid_key_or_permission: "API key 被拦截",
    model_unsupported: "模型不可用",
    model_not_found: "模型无通道",
    malformed_response: "protocol 不匹配",
    network: "网络问题",
    agent_error: "执行错误",
    max_steps: "步数上限",
    local_guided_training: "本地引导训练（未调用模型）",
  };
  for (const [key, value] of Object.entries(repairedZhLabels)) {
    if (value) {
      labels[key as keyof typeof labels]["zh-CN"] = value;
    }
  }

  const entry = labels[normalized.split(":", 1)[0].trim()] ?? labels[normalized];
  if (entry) {
    return entry[language] ?? entry["en-US"];
  }

  const humanized = normalized.replace(/[_-]+/g, " ").trim();
  return humanized.length > 0 ? humanized : undefined;
}

function normalizeTrainerStreamingNoticeText(value: unknown): string | undefined {
  const normalized = asString(value)?.trim();
  return normalized && normalized.length > 0 ? normalized : undefined;
}

function hasRecoverableTrainerStreamingCompletion(state: TrainerStreamingState): boolean {
  if (state.isStreaming || normalizeTrainerStreamingNoticeText(state.streamError)) {
    return false;
  }
  if (
    normalizeTrainerStreamingNoticeText(state.completionSummary) ||
    normalizeTrainerStreamingNoticeText(state.completionNextStep) ||
    normalizeTrainerStreamingNoticeText(state.completionStopReason)
  ) {
    return true;
  }
  if (typeof state.toolCount === "number" || state.agentic !== undefined) {
    return true;
  }
  if (state.agentActivity.length > 0) {
    return true;
  }
  return Boolean(
    state.streamMessageId && normalizeTrainerStreamingNoticeText(state.streamedContent),
  );
}

function buildTrainerStreamingCompletionMessage(
  language: ComposerLanguage,
  payload: {
    tokens?: number;
    agentic?: boolean;
    summary?: string;
    nextStep?: string;
    toolCount?: number;
  },
): string {
  const summary = normalizeTrainerStreamingNoticeText(payload.summary);
  const nextStep = normalizeTrainerStreamingNoticeText(payload.nextStep);
  if (summary && nextStep) {
    return localizeTrainerStreamingCopy(language, {
      "zh-CN": `本轮教练收口：${summary} 下一步：${nextStep}`,
      "en-US": `${summary} Next: ${nextStep}`,
      "es-ES": `${summary} Siguiente: ${nextStep}`,
      "fr-FR": `${summary} Suite : ${nextStep}`,
      "de-DE": `${summary} Nächster Schritt: ${nextStep}`,
      "ja-JP": `${summary} 次のステップ：${nextStep}`,
      "ko-KR": `${summary} 다음 단계: ${nextStep}`,
      "pt-BR": `${summary} Próximo: ${nextStep}`,
    });
  }
  if (summary) {
    return localizeTrainerStreamingCopy(language, {
      "zh-CN": `本轮教练收口：${summary}`,
      "en-US": `Coach loop closed: ${summary}`,
      "es-ES": `Ciclo del coach cerrado: ${summary}`,
      "fr-FR": `Boucle du coach terminée : ${summary}`,
      "de-DE": `Coach-Runde abgeschlossen: ${summary}`,
      "ja-JP": `コーチ往復の締め：${summary}`,
      "ko-KR": `코치 라운드 마무리: ${summary}`,
      "pt-BR": `Ciclo do coach encerrado: ${summary}`,
    });
  }
  if (nextStep) {
    return localizeTrainerStreamingCopy(language, {
      "zh-CN": `下一步：${nextStep}`,
      "en-US": `Next step: ${nextStep}`,
      "es-ES": `Siguiente paso: ${nextStep}`,
      "fr-FR": `Étape suivante : ${nextStep}`,
      "de-DE": `Nächster Schritt: ${nextStep}`,
      "ja-JP": `次のステップ：${nextStep}`,
      "ko-KR": `다음 단계: ${nextStep}`,
      "pt-BR": `Próximo passo: ${nextStep}`,
    });
  }

  const toolCount = typeof payload.toolCount === "number" ? payload.toolCount : undefined;
  if ((toolCount ?? 0) > 0) {
    return localizeTrainerStreamingCopy(language, {
      "zh-CN": `教练回合已完成，共执行 ${toolCount} 个工具步骤。`,
      "en-US": `Coach loop completed after ${toolCount} tool step${toolCount === 1 ? "" : "s"}.`,
      "es-ES": `Ciclo del coach completado tras ${toolCount} paso${toolCount === 1 ? "" : "s"} de herramienta.`,
      "fr-FR": `Boucle du coach terminée après ${toolCount} étape${toolCount === 1 ? "" : "s"} d'outil.`,
      "de-DE": `Coach-Runde abgeschlossen nach ${toolCount} Tool-Schritt${toolCount === 1 ? "" : "en"}.`,
      "ja-JP": `コーチ往復は ${toolCount} 件のツールステップで完了しました。`,
      "ko-KR": `코치 라운드가 도구 단계 ${toolCount}개로 완료되었습니다.`,
      "pt-BR": `Ciclo do coach concluído após ${toolCount} passo${toolCount === 1 ? "" : "s"} de ferramenta.`,
    });
  }
  if (payload.agentic) {
    return localizeTrainerStreamingCopy(language, {
      "zh-CN": "教练回合已完成。",
      "en-US": "Coach loop completed.",
      "es-ES": "Ciclo del coach completado.",
      "fr-FR": "Boucle du coach terminée.",
      "de-DE": "Coach-Runde abgeschlossen.",
      "ja-JP": "コーチ往復が完了しました。",
      "ko-KR": "코치 라운드가 완료되었습니다.",
      "pt-BR": "Ciclo do coach concluído.",
    });
  }
  if (typeof payload.tokens === "number") {
    return localizeTrainerStreamingCopy(language, {
      "zh-CN": `流式回复已完成（${payload.tokens} tokens）。`,
      "en-US": `Stream completed (${payload.tokens} tokens)`,
      "es-ES": `Flujo completado (${payload.tokens} tokens)`,
      "fr-FR": `Flux terminé (${payload.tokens} tokens)`,
      "de-DE": `Stream abgeschlossen (${payload.tokens} Tokens)`,
      "ja-JP": `ストリーム完了（${payload.tokens} tokens）。`,
      "ko-KR": `스트리밍 완료 (${payload.tokens} tokens).`,
      "pt-BR": `Stream concluído (${payload.tokens} tokens)`,
    });
  }
  return localizeTrainerStreamingCopy(language, {
    "zh-CN": "本轮教练回复已完成。",
    "en-US": "Coach reply completed.",
    "es-ES": "Respuesta del coach completada.",
    "fr-FR": "Réponse du coach terminée.",
    "de-DE": "Coach-Antwort abgeschlossen.",
    "ja-JP": "コーチの返信が完了しました。",
    "ko-KR": "코치 답변이 완료되었습니다.",
    "pt-BR": "Resposta do coach concluída.",
  });
}

export function buildTrainerStreamingErrorMessage(
  language: ComposerLanguage,
  error: string,
  category?: string,
): string {
  const normalizedError = error.trim();
  const normalizedCategory = category?.trim().toLowerCase();
  if (normalizedCategory === "quota_exhausted") {
    return providerQuotaRecovery(language);
  }
  const invalidProviderError =
    category === "invalid_key_or_permission" ||
    /401|403|invalid[_\s-]?api[_\s-]?key|incorrect api key|invalid_key_or_permission|unauthorized|forbidden/i.test(
      normalizedError,
    );
  if (invalidProviderError) {
    return localizeTrainerStreamingCopy(language, {
      "zh-CN": "当前 API key 无效，或没有访问这个模型的权限。请打开设置并更新 provider 连接。",
      "en-US": "The current API key is invalid or does not have access to this model. Open Settings and update the provider connection.",
      "es-ES": "La API key actual no es válida o no tiene acceso a este modelo. Abre Ajustes y actualiza la conexión del provider.",
      "fr-FR": "La clé API actuelle n'est pas valide ou n'a pas accès à ce modèle. Ouvrez Réglages et mettez à jour la connexion du provider.",
      "de-DE": "Der aktuelle API-Schlüssel ist ungültig oder hat keinen Zugriff auf dieses Modell. Öffne Einstellungen und aktualisiere die provider-Verbindung.",
      "ja-JP": "現在の API キーが無効か、このモデルにアクセスする権限がありません。設定を開いて provider 接続を更新してください。",
      "ko-KR": "현재 API 키가 잘못되었거나 이 모델에 접근할 권한이 없습니다. 설정을 열고 provider 연결을 업데이트하세요.",
      "pt-BR": "A API key atual é inválida ou não tem acesso a este modelo. Abra Configurações e atualize a conexão do provider.",
    });
  }

  const unsupportedModelError =
    category === "model_unsupported" ||
    /model_unsupported|unsupported model|model_not_found|does not exist.*model/i.test(
      normalizedError,
    );
  if (unsupportedModelError) {
    return localizeTrainerStreamingCopy(language, {
      "zh-CN": "当前模型不被这个 provider 接受。请打开设置并选择可用模型。",
      "en-US": "The current model is not accepted by this provider. Open Settings and choose a supported model.",
      "es-ES": "El modelo actual no lo acepta este provider. Abre Ajustes y elige un modelo compatible.",
      "fr-FR": "Le modèle actuel n'est pas accepté par ce provider. Ouvrez Réglages et choisissez un modèle pris en charge.",
      "de-DE": "Das aktuelle Modell wird von diesem provider nicht akzeptiert. Öffne Einstellungen und wähle ein unterstütztes Modell.",
      "ja-JP": "現在のモデルはこの provider では受け付けられていません。設定を開いて対応しているモデルを選んでください。",
      "ko-KR": "현재 모델은 이 provider에서 받아들이지 않습니다. 설정을 열고 지원되는 모델을 선택하세요.",
      "pt-BR": "O modelo atual não é aceito por este provider. Abra Configurações e escolha um modelo compatível.",
    });
  }

  if (
    normalizedCategory === "rate_limit" ||
    /rate[_\s-]?limit|too many requests/i.test(normalizedError)
  ) {
    return localizeTrainerStreamingCopy(language, {
      "zh-CN": "模型现在比较忙。等一会儿再试一次。",
      "en-US": "The model is busy right now. Wait a moment, then try again.",
      "es-ES": "El modelo está ocupado ahora mismo. Espera un momento y vuelve a intentarlo.",
      "fr-FR": "Le modèle est occupé pour le moment. Patientez un instant, puis réessayez.",
      "de-DE": "Das Modell ist gerade ausgelastet. Warte einen Moment und versuche es erneut.",
      "ja-JP": "現在モデルは混み合っています。しばらく待ってからもう一度試してください。",
      "ko-KR": "지금은 모델이 바쁩니다. 잠시 기다린 뒤 다시 시도하세요.",
      "pt-BR": "O modelo está ocupado agora. Espere um momento e tente de novo.",
    });
  }

  if (
    normalizedCategory === "timeout" ||
    /timed out|timeout|deadline exceeded/i.test(normalizedError)
  ) {
    return localizeTrainerStreamingCopy(language, {
      "zh-CN": "这次回复花的时间太久了。等一会儿再试一次。",
      "en-US": "This reply took too long to finish. Try again in a moment.",
      "es-ES": "Esta respuesta tardó demasiado en terminar. Vuelve a intentarlo en un momento.",
      "fr-FR": "Cette réponse a mis trop de temps à se terminer. Réessayez dans un instant.",
      "de-DE": "Diese Antwort hat zu lange gebraucht. Versuche es gleich noch einmal.",
      "ja-JP": "この返信の終了に時間がかかりすぎました。しばらくしてからもう一度試してください。",
      "ko-KR": "이 답변이 끝나기에 너무 오래 걸렸습니다. 잠시 후 다시 시도하세요.",
      "pt-BR": "Esta resposta demorou demais para terminar. Tente de novo em um momento.",
    });
  }

  if (
    normalizedCategory === "network" ||
    /network|fetch failed|econn|connection refused|dns/i.test(normalizedError)
  ) {
    return localizeTrainerStreamingCopy(language, {
      "zh-CN": "Trainer 暂时连不上模型。检查连接后再试一次。",
      "en-US": "Trainer could not reach the model. Check the connection and try again.",
      "es-ES": "Trainer no pudo conectar con el modelo. Revisa la conexión y vuelve a intentarlo.",
      "fr-FR": "Trainer n'a pas pu joindre le modèle. Vérifiez la connexion et réessayez.",
      "de-DE": "Trainer konnte das Modell nicht erreichen. Prüfe die Verbindung und versuche es erneut.",
      "ja-JP": "Trainer はモデルに接続できませんでした。接続を確認してからもう一度試してください。",
      "ko-KR": "Trainer가 모델에 연결하지 못했습니다. 연결을 확인한 뒤 다시 시도하세요.",
      "pt-BR": "O Trainer não conseguiu alcançar o modelo. Verifique a conexão e tente de novo.",
    });
  }

  if (
    normalizedCategory === "context_length" ||
    /context[_\s-]?(?:length|window)|maximum context|too many tokens|prompt is too long|token limit/i.test(
      normalizedError,
    )
  ) {
    return localizeTrainerStreamingCopy(language, {
      "zh-CN": "当前对话内容超过模型上下文上限。请新建对话或精简附件后再试。",
      "en-US": "This conversation exceeded the model context limit. Start a new thread or trim attachments, then try again.",
      "es-ES": "Esta conversación superó el límite de contexto del modelo. Inicia un nuevo hilo o reduce los adjuntos e inténtalo de nuevo.",
      "fr-FR": "Cette conversation dépasse la limite de contexte du modèle. Ouvrez un nouveau fil ou réduisez les pièces jointes, puis réessayez.",
      "de-DE": "Diese Unterhaltung überschreitet das Kontextlimit des Modells. Starte einen neuen Verlauf oder kürze Anhänge und versuche es erneut.",
      "ja-JP": "会話がモデルのコンテキスト上限を超えました。新しいスレッドを開くか添付を減らして再試行してください。",
      "ko-KR": "대화가 모델의 컨텍스트 한도를 초과했습니다. 새 대화를 시작하거나 첨부를 줄인 뒤 다시 시도하세요.",
      "pt-BR": "Esta conversa excedeu o limite de contexto do modelo. Inicie uma nova conversa ou reduza os anexos e tente de novo.",
    });
  }

  if (
    normalizedCategory === "pairing" ||
    /pairing|paired|browser[_\s-]?chat|not running|local service|sidecar|token expired|unpaired/i.test(
      normalizedError,
    )
  ) {
    return localizeTrainerStreamingCopy(language, {
      "zh-CN": "本地服务未连接或配对已失效。请确认 VS Code 中的 Trainer 正在运行并重新配对。",
      "en-US": "The local service is disconnected or pairing expired. Make sure Trainer is running in VS Code and reconnect.",
      "es-ES": "El servicio local está desconectado o el emparejamiento expiró. Asegúrate de que Trainer esté activo en VS Code y vuelve a conectar.",
      "fr-FR": "Le service local est déconnecté ou l'appairage a expiré. Vérifiez que Trainer fonctionne dans VS Code puis reconnectez-vous.",
      "de-DE": "Der lokale Dienst ist getrennt oder die Kopplung ist abgelaufen. Prüfe, ob Trainer in VS Code läuft, und verbinde neu.",
      "ja-JP": "ローカルサービスが切断されたかペアリングが期限切れです。VS Code で Trainer が起動しているか確認して再接続してください。",
      "ko-KR": "로컬 서비스 연결이 끊겼거나 페어링이 만료되었습니다. VS Code에서 Trainer가 실행 중인지 확인한 뒤 다시 연결하세요.",
      "pt-BR": "O serviço local foi desconectado ou o pareamento expirou. Verifique se o Trainer está em execução no VS Code e reconecte.",
    });
  }

  const upstreamStatusMatch = normalizedError.match(/\b(?:HTTP\s*)?(500|502|503|504)\b/i);
  if (
    normalizedCategory === "upstream_error" ||
    normalizedCategory === "server_error" ||
    Boolean(upstreamStatusMatch) ||
    /bad gateway|service unavailable|overloaded|upstream.*(?:error|failed|unavailable)/i.test(
      normalizedError,
    )
  ) {
    const codeSuffix = upstreamStatusMatch ? ` (HTTP ${upstreamStatusMatch[1]})` : "";
    return localizeTrainerStreamingCopy(language, {
      "zh-CN": `上游模型服务暂时异常${codeSuffix}。请稍后重试或切换可用模型。`,
      "en-US": `The upstream model service returned an error${codeSuffix}. Try again shortly or switch models.`,
      "es-ES": `El servicio del modelo devolvió un error temporal${codeSuffix}. Vuelve a intentarlo pronto o cambia de modelo.`,
      "fr-FR": `Le service du modèle a renvoyé une erreur temporaire${codeSuffix}. Réessayez bientôt ou changez de modèle.`,
      "de-DE": `Der Modelldienst meldete einen vorübergehenden Fehler${codeSuffix}. Versuche es gleich erneut oder wechsle das Modell.`,
      "ja-JP": `モデルサービス側で一時的なエラーが発生しました${codeSuffix}。しばらくしてから再試行するかモデルを切り替えてください。`,
      "ko-KR": `상위 모델 서비스에서 일시적인 오류가 발생했습니다${codeSuffix}. 잠시 후 다시 시도하거나 모델을 전환하세요.`,
      "pt-BR": `O serviço do modelo retornou um erro temporário${codeSuffix}. Tente de novo em breve ou troque de modelo.`,
    });
  }

  if (
    normalizedCategory === "empty_response" ||
    normalizedCategory === "malformed_response" ||
    normalizedCategory === "stream_stalled" ||
    /empty[_\s-]?(?:response|reply)|stream[_\s-]?(?:stalled|interrupted|ended)|unexpected end|流式.*中断|流式.*断开|未返回.*内容/i.test(
      normalizedError,
    )
  ) {
    return localizeTrainerStreamingCopy(language, {
      "zh-CN": "模型流式中途中断或未返回可见内容。请重试一次，或切换更稳定的模型。",
      "en-US": "The model stream broke mid-reply or returned no visible output. Try again or switch to a steadier model.",
      "es-ES": "El flujo del modelo se interrumpió o no devolvió contenido visible. Vuelve a intentarlo o cambia a un modelo más estable.",
      "fr-FR": "Le flux du modèle s'est interrompu ou n'a renvoyé aucun contenu visible. Réessayez ou changez de modèle.",
      "de-DE": "Der Modell-Stream brach ab oder lieferte keine sichtbare Ausgabe. Versuche es erneut oder wechsle das Modell.",
      "ja-JP": "モデルのストリームが途中で切断されたか、表示可能な応答がありませんでした。再試行するか別のモデルに切り替えてください。",
      "ko-KR": "모델 스트림이 중간에 끊겼거나 표시할 응답이 없었습니다. 다시 시도하거나 더 안정적인 모델로 전환하세요.",
      "pt-BR": "O fluxo do modelo foi interrompido ou não retornou conteúdo visível. Tente de novo ou troque para um modelo mais estável.",
    });
  }

  if (
    normalizedCategory === "conflict" &&
    normalizedError &&
    !/^\s*[\[{]/.test(normalizedError) &&
    !/\bHTTP\s+\d{3}\b/i.test(normalizedError)
  ) {
    return normalizedError;
  }

  // Surface a concise, safe, human-readable error message directly when available
  // instead of hiding every unexpected failure behind an opaque generic fallback.
  if (
    normalizedError.length >= 4 &&
    normalizedError.length <= 160 &&
    !/^\s*[\[{<]/.test(normalizedError) &&
    !/\b(?:HTTP\s+\d{3}|Traceback|TypeError:|ReferenceError:|SyntaxError:|at\s+\S+\s*\(|Bearer\s+|sk-[A-Za-z0-9])\b/i.test(
      normalizedError,
    ) &&
    !/^[a-z0-9_.:-]+$/i.test(normalizedError)
  ) {
    return normalizedError;
  }

  return localizeTrainerStreamingCopy(language, {
    "zh-CN": "Trainer 这次没有完成回复。等一会儿再试一次。",
    "en-US": "Trainer could not finish this reply. Try again in a moment.",
    "es-ES": "Trainer no pudo completar esta respuesta. Vuelve a intentarlo en un momento.",
    "fr-FR": "Trainer n'a pas pu terminer cette réponse. Réessayez dans un instant.",
    "de-DE": "Trainer konnte diese Antwort nicht abschließen. Versuche es gleich noch einmal.",
    "ja-JP": "Trainer はこの返信を完了できませんでした。しばらくしてからもう一度試してください。",
    "ko-KR": "Trainer가 이 답변이 끝내지 못했습니다. 잠시 후 다시 시도하세요.",
    "pt-BR": "O Trainer não conseguiu finalizar esta resposta. Tente de novo em um momento.",
  });
}

export function isNominalTrainerStopReason(stopReason: string | undefined): boolean {
  const normalized = stopReason?.trim().toLowerCase();
  return (
    !normalized ||
    normalized === "completed" ||
    normalized === "stop" ||
    normalized === "coach_finalize"
  );
}

export function deriveTrainerStreamingOperationMessage(
  language: ComposerLanguage,
  value: unknown,
  options?: {
    completionTokens?: number;
    errorCategory?: string;
  },
): TrainerOperationMessage | undefined {
  const state = normalizeTrainerStreamingState(value);
  const streamError = normalizeTrainerStreamingNoticeText(state.streamError);
  if (streamError) {
    return {
      tone: "error",
      message: buildTrainerStreamingErrorMessage(language, streamError, options?.errorCategory),
    };
  }
  if (state.isStreaming) {
    return undefined;
  }
  if (state.completionStopReason?.trim().toLowerCase() === "cancelled") {
    return {
      tone: "info",
      message: localizeTrainerStreamingCopy(language, {
        "zh-CN": "已取消本轮回复，已保留已生成内容。",
        "en-US": "This reply was cancelled. The generated content is still here.",
        "es-ES": "Se canceló esta respuesta. El contenido generado sigue aquí.",
        "fr-FR": "Cette réponse a été annulée. Le contenu généré est toujours là.",
        "de-DE": "Diese Antwort wurde abgebrochen. Der erzeugte Inhalt ist noch da.",
        "ja-JP": "この返信はキャンセルされました。生成済みの内容は残っています。",
        "ko-KR": "이 답변이 취소되었습니다. 생성된 내용은 그대로 남아 있습니다.",
        "pt-BR": "Esta resposta foi cancelada. O conteúdo gerado continua aqui.",
      }),
    };
  }
  if (!hasRecoverableTrainerStreamingCompletion(state)) {
    return undefined;
  }
  const hasReliability =
    state.reliabilityPhase !== undefined || state.reliabilityOutcome !== undefined;
  const looksSuccessful = hasReliability
    ? operationReliabilityLooksSuccessful({
        phase: state.reliabilityPhase,
        outcome: state.reliabilityOutcome,
        stopReason: state.completionStopReason,
      })
    : true;
  const reliabilityLooksFailed =
    state.reliabilityOutcome === "failure" ||
    state.reliabilityPhase === "failed" ||
    !looksSuccessful;
  const nominalStop = isNominalTrainerStopReason(state.completionStopReason);
  // A successful nominal reply (including normal agentic coach_finalize) is its
  // own confirmation in the conversation thread; summary, next step, and tool
  // trail render inline inside the reply card. Surface a top banner only when
  // reliability failed or the turn stopped for a non-nominal reason (e.g.
  // max_steps, no_progress, local_guided_training).
  if (!reliabilityLooksFailed && nominalStop) {
    return undefined;
  }
  const stopReason = describeTrainerStopReason(state.completionStopReason, language);
  const message = buildTrainerStreamingCompletionMessage(language, {
    tokens: options?.completionTokens,
    agentic: state.agentic,
    summary: state.completionSummary,
    nextStep: state.completionNextStep,
    toolCount: state.toolCount,
  });
  if (reliabilityLooksFailed) {
    return {
      tone: "error",
      message: stopReason ? `${message} (${stopReason})` : message,
    };
  }
  return {
    tone: "info",
    message: stopReason ? `${message} (${stopReason})` : message,
  };
}

export function normalizeNextStepHint(value: unknown): NextStepHint | undefined {
  const record = asObjectRecord(value);
  if (!record) {
    return undefined;
  }
  const title =
    asString(record.title) ??
    asString(record.label) ??
    asString(record.nextStep) ??
    asString(record.next_step);
  if (!title) {
    return undefined;
  }
  return {
    title,
    summary: asString(record.summary) ?? asString(record.detail),
    recommendedAction: normalizeCoachActionType(
      asString(record.recommendedAction) ?? asString(record.recommended_action),
    ),
    focusArea: asString(record.focusArea) ?? asString(record.focus_area),
    prompt: asString(record.prompt),
    resumeThread: asString(record.resumeThread) ?? asString(record.resume_thread),
    source: normalizeNextStepHintSource(asString(record.source)),
    continueIn: normalizeNextStepHintContinueIn(
      asString(record.continueIn) ?? asString(record.continue_in),
    ),
    verification: asStringArray(record.verification),
  };
}

function normalizeTrainerMessagePart(value: unknown): TrainerMessagePart | undefined {
  const record = asObjectRecord(value);
  if (!record) {
    return undefined;
  }
  const rawType = asString(record.type);
  const type = normalizePartType(rawType);
  if (!type) {
    return undefined;
  }

  switch (type) {
    case "markdown": {
      const content = asString(record.content);
      return content ? { type, content } : undefined;
    }
    case "code": {
      const code = asString(record.code) ?? asString(record.content);
      return code
        ? {
            type,
            code,
            language: asString(record.language),
            path: asString(record.path),
          }
        : undefined;
    }
    case "diff": {
      const patch = asString(record.patch) ?? asString(record.diff);
      return patch
        ? {
            type,
            patch,
            language: asString(record.language),
          }
        : undefined;
    }
    case "math": {
      const tex = asString(record.tex) ?? asString(record.content);
      return tex
        ? {
            type,
            tex,
            display: asBoolean(record.display),
          }
        : undefined;
    }
    case "mermaid": {
      const source = asString(record.source) ?? asString(record.content);
      return source ? { type, source } : undefined;
    }
    case "table": {
      const columns = asStringArray(record.columns) ?? [];
      const rows = Array.isArray(record.rows)
        ? record.rows.map((row) =>
            Array.isArray(row)
              ? row.map((cell) =>
                  typeof cell === "string" ||
                  typeof cell === "number" ||
                  typeof cell === "boolean" ||
                  cell === null
                    ? cell
                    : JSON.stringify(cell),
                )
              : [],
          )
        : [];
      return columns.length > 0 || rows.length > 0 ? { type, columns, rows } : undefined;
    }
    case "citation": {
      const resourceId = asString(record.resourceId) ?? asString(record.resource_id);
      const label = asString(record.label) ?? asString(record.title) ?? asString(record.source);
      return resourceId && label
        ? {
            type,
            resourceId,
            versionId: asString(record.versionId) ?? asString(record.version_id),
            contentHash: asString(record.contentHash) ?? asString(record.content_hash),
            location:
              asObjectRecord(record.location) ??
              (asString(record.path) ? { path: asString(record.path) } : undefined),
            displayLocation:
              asString(record.displayLocation) ?? asString(record.display_location),
            chunkId: asString(record.chunkId) ?? asString(record.chunk_id),
            label,
            title: asString(record.title),
            source: asString(record.source),
            citationId: asString(record.citationId) ?? asString(record.citation_id),
            url: asString(record.url),
            snippet: asString(record.snippet),
            summary: asString(record.summary),
            sourceType: asString(record.sourceType) ?? asString(record.source_type),
            freshness: asString(record.freshness),
            referenceOrigin:
              asString(record.referenceOrigin) ?? asString(record.reference_origin),
            fetchedAt: asString(record.fetchedAt) ?? asString(record.fetched_at),
            whyItMatters: asString(record.whyItMatters) ?? asString(record.why_it_matters),
            trustScore: asNumber(record.trustScore) ?? asNumber(record.trust_score),
            stale: asBoolean(record.stale),
            currentVersionId:
              asString(record.currentVersionId) ?? asString(record.current_version_id),
            currentContentHash:
              asString(record.currentContentHash) ?? asString(record.current_content_hash),
          }
        : undefined;
    }
    case "tool_call": {
      const id = asString(record.id) ?? asString(record.callId) ?? asString(record.call_id);
      const name = asString(record.name);
      return id && name
        ? {
            type,
            id,
            name,
            status: normalizeToolCallStatus(
              asString(record.status) ?? asString(record.state),
            ),
            args:
              asObjectRecord(record.args) ??
              asObjectRecord(record.arguments) ??
              asObjectRecord(record.parameters) ??
              {},
            step: asNumber(record.step),
          }
        : undefined;
    }
    case "tool_result": {
      const callId = asString(record.callId) ?? asString(record.call_id) ?? asString(record.id);
      const output = record.result ?? record.output;
      const error =
        asString(record.error) ??
        (asObjectRecord(output) && asString(asObjectRecord(output)?.error));
      const durationMs = asNumber(record.durationMs) ?? asNumber(record.duration_ms);
      return callId
        ? {
            type,
            callId,
            name:
              asString(record.name) ??
              asString(record.toolName) ??
              asString(record.tool_name),
            result: output,
            error,
            step: asNumber(record.step),
            ...(durationMs !== undefined ? { durationMs } : {}),
          }
        : undefined;
    }
    case "reasoning": {
      const text = asString(record.text);
      const summary = asString(record.summary) ?? asString(record.content);
      const body = text || summary;
      const durationMs = asNumber(record.durationMs) ?? asNumber(record.duration_ms);
      const segments = normalizeReasoningSegments(record.segments);
      return body
        ? {
            type,
            text: text ?? summary,
            summary: summary ?? text,
            ...(durationMs !== undefined ? { durationMs } : {}),
            ...(segments !== undefined ? { segments } : {}),
            detail: asString(record.detail),
            redacted: asBoolean(record.redacted),
            sourceChain: asStringArray(record.sourceChain) ?? asStringArray(record.source_chain),
            hintLadder: asStringArray(record.hintLadder) ?? asStringArray(record.hint_ladder),
            verificationSteps:
              asStringArray(record.verificationSteps) ?? asStringArray(record.verification_steps),
          }
        : undefined;
    }
    case "process_note": {
      const text = asString(record.text) ?? asString(record.content);
      return text
        ? {
            type,
            text,
            step: asNumber(record.step),
          }
        : undefined;
    }
    case "coach_visible_status": {
      const summary = asString(record.summary) ?? asString(record.content);
      return summary
        ? {
            type,
            status: normalizeCoachVisibleStatus(
              asString(record.status) ?? asString(record.state),
            ),
            summary,
            detail: asString(record.detail),
            nextStep: asString(record.nextStep) ?? asString(record.next_step),
            resumeThread:
              asString(record.resumeThread) ?? asString(record.resume_thread),
            stopReason: asString(record.stopReason) ?? asString(record.stop_reason),
            source: normalizeCoachVisibleStatusSource(asString(record.source)),
            toolNames: asStringArray(record.toolNames) ?? asStringArray(record.tool_names),
            stepCount: asNumber(record.stepCount) ?? asNumber(record.step_count),
            displayKind:
              asString(record.displayKind) === "practice_verification" ||
              asString(record.display_kind) === "practice_verification"
                ? "practice_verification"
                : undefined,
            decision: asString(record.decision) ?? undefined,
            blocker: asString(record.blocker) ?? undefined,
            teachingNote:
              asString(record.teachingNote) ?? asString(record.teaching_note) ?? undefined,
            confidence: asString(record.confidence) ?? undefined,
            evidence: asStringArray(record.evidence) ?? undefined,
          }
        : undefined;
    }
    case "training_card": {
      const cardId = asString(record.cardId) ?? asString(record.card_id);
      return cardId
        ? {
            type,
            cardId,
            cardType: normalizeTrainingCardType(
              asString(record.cardType) ?? asString(record.card_type),
            ),
            title: asString(record.title),
            focusArea: asString(record.focusArea) ?? asString(record.focus_area),
            scenarioPack: asString(record.scenarioPack) ?? asString(record.scenario_pack),
            targetSkill: asString(record.targetSkill) ?? asString(record.target_skill),
            difficulty: normalizeTrainingDifficulty(asString(record.difficulty)),
            status: asString(record.status),
            whyNow: asString(record.whyNow) ?? asString(record.why_now),
            problemStatement:
              asString(record.problemStatement) ?? asString(record.problem_statement),
            deliverable: asString(record.deliverable),
            validationMethod:
              asString(record.validationMethod) ?? asString(record.validation_method),
            successSignal: asString(record.successSignal) ?? asString(record.success_signal),
            fallbackAction:
              asString(record.fallbackAction) ?? asString(record.fallback_action),
            nextAfterCompletion:
              asString(record.nextAfterCompletion) ?? asString(record.next_after_completion),
            dueAt: asString(record.dueAt) ?? asString(record.due_at),
            intervalDays: asNumber(record.intervalDays) ?? asNumber(record.interval_days),
            masteryScore: asNumber(record.masteryScore) ?? asNumber(record.mastery_score),
            stability: asNumber(record.stability),
            fsrsDifficulty:
              asNumber(record.fsrsDifficulty) ?? asNumber(record.fsrs_difficulty),
            retrievability: asNumber(record.retrievability),
            fsrsState: asString(record.fsrsState) ?? asString(record.fsrs_state),
            reviewSource: asString(record.reviewSource) ?? asString(record.review_source),
            hintLadder: asStringArray(record.hintLadder) ?? asStringArray(record.hint_ladder),
            verificationSteps:
              asStringArray(record.verificationSteps) ?? asStringArray(record.verification_steps),
            sourceChain: asStringArray(record.sourceChain) ?? asStringArray(record.source_chain),
          }
        : undefined;
    }
    case "plan_update": {
      const planId = asString(record.planId) ?? asString(record.plan_id);
      const changes = Array.isArray(record.changes)
        ? record.changes
        : record.change !== undefined
          ? [record.change]
          : [];
      return planId ? { type, planId, changes } : undefined;
    }
    case "test_result": {
      const command = asString(record.command);
      return command
        ? {
            type,
            command,
            status: normalizeTestStatus(asString(record.status)),
            outputRef: asString(record.outputRef) ?? asString(record.output_ref),
            detail: asString(record.detail),
          }
        : undefined;
    }
    case "file_preview": {
      const resourceId = asString(record.resourceId) ?? asString(record.resource_id);
      const filePath = asString(record.path);
      return resourceId && filePath
        ? {
            type,
            resourceId,
            path: filePath,
            title: asString(record.title),
            content: asString(record.content),
            html: asString(record.html),
            assetUri: asString(record.assetUri) ?? asString(record.asset_uri),
            previewTier: normalizePreviewTier(
              asString(record.previewTier) ?? asString(record.preview_tier),
            ),
            previewKind: asString(record.previewKind) ?? asString(record.preview_kind),
            canNativeOpen:
              asBoolean(record.canNativeOpen) ?? asBoolean(record.can_native_open),
            structuredData:
              asObjectRecord(record.structuredData) ?? asObjectRecord(record.structured_data),
            truncated: asBoolean(record.truncated),
          }
        : undefined;
    }
    case "checklist": {
      const rawItems = Array.isArray(record.items)
        ? record.items
        : Array.isArray(record.checklist)
          ? record.checklist
          : [];
      const items = rawItems
        .map((item) => {
          if (typeof item === "string") {
            return { label: item, done: false };
          }
          const row = asObjectRecord(item);
          const label = asString(row?.label) ?? asString(row?.text);
          if (!label) {
            return undefined;
          }
          return {
            label,
            done: asBoolean(row?.done) ?? false,
          };
        })
        .filter((item): item is { label: string; done: boolean } => Boolean(item));
      return items.length > 0 ? { type, items } : undefined;
    }
    case "alert": {
      const title = asString(record.title);
      return title
        ? {
            type,
            level: normalizeAlertLevel(asString(record.level) ?? asString(record.severity)),
            title,
            detail: asString(record.detail),
          }
        : undefined;
    }
    default:
      return undefined;
  }
}

function normalizePartType(value: string | undefined): TrainerMessagePartType | undefined {
  const normalized = value?.trim();
  if (!normalized) {
    return undefined;
  }
  const aliases: Record<string, TrainerMessagePartType> = {
    markdown: "markdown",
    code: "code",
    diff: "diff",
    math: "math",
    mermaid: "mermaid",
    table: "table",
    citation: "citation",
    tool_call: "tool_call",
    toolcall: "tool_call",
    toolCall: "tool_call",
    tool_result: "tool_result",
    toolresult: "tool_result",
    toolResults: "tool_result",
    reasoning: "reasoning",
    reasoningSummary: "reasoning",
    process_note: "process_note",
    processNote: "process_note",
    coach_visible_status: "coach_visible_status",
    coachVisibleStatus: "coach_visible_status",
    training_card: "training_card",
    trainingCard: "training_card",
    plan_update: "plan_update",
    planUpdate: "plan_update",
    test_result: "test_result",
    testResult: "test_result",
    file_preview: "file_preview",
    filePreview: "file_preview",
    checklist: "checklist",
    checkList: "checklist",
    alert: "alert",
  };
  return aliases[normalized];
}

function normalizeToolCallStatus(
  value: string | undefined,
): ToolCallPart["status"] {
  if (
    value === "pending" ||
    value === "completed" ||
    value === "failed" ||
    value === "cancelled"
  ) {
    return value;
  }
  return value === "called" ? value : "called";
}

function mapToolCallPartStatus(
  value: ToolCallPart["status"],
): TrainerToolActivity["status"] {
  if (value === "completed") {
    return "succeeded";
  }
  if (value === "failed" || value === "cancelled") {
    return "failed";
  }
  return "running";
}

function normalizeTrainerToolActivityStatus(
  value: string | undefined,
): TrainerToolActivity["status"] | undefined {
  if (value === "running" || value === "succeeded" || value === "failed" || value === "skipped") {
    return value;
  }
  return undefined;
}

function normalizeCoachVisibleStatus(
  value: string | undefined,
): CoachVisibleStatusPart["status"] {
  if (
    value === "working" ||
    value === "blocked" ||
    value === "degraded"
  ) {
    return value;
  }
  return value === "done" ? value : "done";
}

function normalizeCoachVisibleStatusSource(
  value: string | undefined,
): CoachVisibleStatusPart["source"] {
  if (value === "coach" || value === "system") {
    return value;
  }
  return value === "agent_loop" ? value : undefined;
}

function normalizeCoachActionType(value: string | undefined): CoachActionType | undefined {
  if (
    value === "plan" ||
    value === "next_task" ||
    value === "review" ||
    value === "hint" ||
    value === "retry_review" ||
    value === "task"
  ) {
    return value;
  }
  return undefined;
}

function normalizeNextStepHintSource(
  value: string | undefined,
): NextStepHint["source"] {
  if (
    value === "agent_loop" ||
    value === "coach_turn" ||
    value === "active_thread" ||
    value === "coaching_state" ||
    value === "plan" ||
    value === "implementation_guide" ||
    value === "evaluation" ||
    value === "task" ||
    value === "review"
  ) {
    return value;
  }
  return undefined;
}

function normalizeNextStepHintContinueIn(
  value: string | undefined,
): NextStepHint["continueIn"] {
  if (value === "coach" || value === "plan" || value === "training") {
    return value;
  }
  return undefined;
}

function normalizeTrainingCardType(
  value: string | undefined,
): TrainingCardPart["cardType"] {
  if (value === "flash") {
    return "flash";
  }
  return value === "practice" ? value : undefined;
}

function normalizeTrainingDifficulty(
  value: string | undefined,
): TrainingCardPart["difficulty"] {
  if (value === "easy" || value === "hard") {
    return value;
  }
  return value === "medium" ? value : undefined;
}

function normalizeTestStatus(value: string | undefined): TestResultPart["status"] {
  if (value === "pass" || value === "fail") {
    return value;
  }
  return "unknown";
}

function normalizePreviewTier(
  value: string | undefined,
): FilePreviewPart["previewTier"] {
  if (value === "rich" || value === "converted") {
    return value;
  }
  return value === "metadata" ? value : undefined;
}

function normalizeAlertLevel(value: string | undefined): AlertPart["level"] {
  if (value === "warn" || value === "error") {
    return value;
  }
  return "info";
}

function humanizeToolIdentifier(value: string): string {
  const normalized = value.replace(/[_-]+/g, " ").trim();
  return normalized.length > 0 ? normalized : "tool";
}

function asObjectRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function asStringArray(value: unknown): string[] | undefined {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : undefined;
}
