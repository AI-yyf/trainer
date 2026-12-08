import { create } from "zustand";
import {
  appliedWebviewSyncCursor,
  decideWebviewSync,
  emptyWebviewSyncCursor,
  isCurrentStreamEvent,
  operationMatchesWebviewScope,webviewOperationTargetKey,
  type WebviewOperationIdentity,type WebviewOperationPhase,
  type WebviewSyncCursor,type WebviewSyncStatus,
} from "../../../../shared/src/webviewSync";

import { trainerCommands } from "../../../../shared/src/commands";
import { sanitizeErrorSurfaceText } from "../../../../shared/src/errorSurfaceSanitizer";
import { stripProviderSnapshotSecrets } from "../../../../shared/src/hostLastTestGovernance";
import type { GoalSession } from "../../../../shared/src/models";
import {
  mapStreamStatusToReliabilityPhase,
  normalizeOperationReliabilityOutcome,
  normalizeOperationReliabilityPhase,
} from "../../../../shared/src/operationReliabilityGovernance";
import {
  createEmptyTrainerStreamingState,
  deriveTrainerStreamingOperationMessage,
  normalizeTrainerStreamingState,
  toolResultWasSkipped,
  upsertTrainerToolActivity,
  type TrainerOperationMessage,
  type TrainerToolActivity,
} from "../../../../shared/src/protocol";
import { parseToolCallArguments } from "../../../../shared/src/turnProcessTimeline";
import {
  formalPlanIdentityIsLive,
  normalizeWorkspaceProjection,
  resolveProjectionAuthority,
} from "../../../../shared/src/workspaceRecoveryGovernance";
import { composerDockDraftScope } from "../lib/composerDock";
import {
  applyStreamProcessNoteToSlice,
  applyStreamReasoningToSlice,
  mergeTurnProcessNotes,
  mergeTurnReasoningSegments,
} from "./streamingTimelineReducer";
import { appUiCopy } from "../lib/i18n/appUiCopy";
import { createNeutralBootstrapData } from "../lib/neutralBootstrap";
import {
  resolveOperationMessageSurface,
  type OperationMessageSurface,
} from "../lib/operationMessageGovernance";
import { setRemoteImageLanguageResolver } from "../lib/remoteImages";
import { trainerStageKindForTool } from "../lib/trainerStage";
import type {
  ActiveWorkbenchView,
  BootstrapData,
  CoachDefaults,
  ComposerLanguage,
  ConversationMessage,
  HostMessage,
  LearningSection,
  LearningSurfaceAlignment,
  PersistedWorkbenchState,
  ProviderConfigView,
  ProviderSummary,
  StageMaterialItem,
  TeachingStyle,
  ThemePreference,
  CoachSessionSummary,
  SidePanelProjectsPayload,
} from "../lib/types";
import { COACH_DRAFT_APPLIED_LIMIT,normalizeLearningSection,normalizeSidebarView,normalizeTeachingStyle } from "../lib/types";
import {
  sanitizeVisibleData,
  sanitizeVisibleText,
  splitSafeVisibleStreamText,
} from "../lib/visibleText";
import {
  adoptHostSyncScope,
  getInjectedBootstrapState,
  getPersistedState,
  inVsCodeWebview,
  postMessage,
  setPersistedState,
} from "../lib/vscode";

export interface WorkbenchLatestTokenUsage {
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  totalTokens: number;
  model?: string;
  updatedAt?: string;
}

export interface WorkbenchTurnMemoryUpdate {
  id: string;
  kind: string;
  content: string;
  action: "added" | "updated";
}

function asNonNegativeInt(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return undefined;
  }
  return Math.round(value);
}

function normalizeLatestTokenUsageLocal(value: unknown): WorkbenchLatestTokenUsage | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const promptTokens = asNonNegativeInt(record.promptTokens ?? record.prompt_tokens) ?? 0;
  const completionTokens = asNonNegativeInt(record.completionTokens ?? record.completion_tokens) ?? 0;
  const cachedTokens = asNonNegativeInt(record.cachedTokens ?? record.cached_tokens) ?? 0;
  const rawTotal = asNonNegativeInt(record.totalTokens ?? record.total_tokens);
  const totalTokens = rawTotal ?? promptTokens + completionTokens;
  if (promptTokens <= 0 && completionTokens <= 0 && totalTokens <= 0) {
    return undefined;
  }
  const model = typeof record.model === "string" && record.model.trim() ? record.model.trim() : undefined;
  const updatedAtRaw = record.updatedAt ?? record.updated_at;
  const updatedAt = typeof updatedAtRaw === "string" && updatedAtRaw.trim() ? updatedAtRaw.trim() : undefined;
  return {
    promptTokens,
    completionTokens,
    cachedTokens,
    totalTokens,
    ...(model ? { model } : {}),
    ...(updatedAt ? { updatedAt } : {}),
  };
}

function normalizeTurnMemoryUpdatesLocal(value: unknown): WorkbenchTurnMemoryUpdate[] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    return undefined;
  }
  const items: WorkbenchTurnMemoryUpdate[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const content = sanitizeVisibleText(record.content).trim();
    if (!content) {
      continue;
    }
    const id = typeof record.id === "string" && record.id.trim() ? record.id.trim() : `mem-${items.length}`;
    const kind = typeof record.kind === "string" && record.kind.trim() ? record.kind.trim() : "fact";
    const action = record.action === "updated" ? "updated" : "added";
    items.push({ id, kind, content, action });
  }
  return items.length > 0 ? items : undefined;
}

type WorkbenchMemoryState = BootstrapData["memory"] & {
  memoryEvidence: string[];
};

type WorkbenchBootstrapState = Omit<BootstrapData, "memory"> & {
  memory: WorkbenchMemoryState;
  // Keep an empty fallback plan from being presented as a saved learning plan.
  hasFormalPlan: boolean;
  latestTokenUsage?: WorkbenchLatestTokenUsage;
};

type WorkbenchBootstrapInput = Omit<Partial<BootstrapData>, "plan"> & {
  hasFormalPlan?: boolean;
  plan?: BootstrapData["plan"] | null;
  latestTokenUsage?: WorkbenchLatestTokenUsage | null;
  latest_token_usage?: unknown;
};

const persisted = getPersistedState();
const injectedBootstrap =
  getInjectedBootstrapState<WorkbenchBootstrapInput>() ??
  buildNeutralBootstrapData();
const initialData = normalizeBootstrapData(injectedBootstrap);

const defaultPersistedState: PersistedWorkbenchState = {
  themePreference: inVsCodeWebview() ? "system" : "dark",
  learningSurfaceAlignment: "left",
  activeView: "coach",
  composerLanguage:
    typeof navigator !== "undefined" && navigator.language.toLowerCase().startsWith("zh")
      ? "zh-CN"
      : "en-US",
  composerAnswerMode: "auto",
  teachingStyle: "auto",
  resourceSearchMode: "lexical",
  includeCurrentFile: true,
  includeSelection: true,
  includeDiagnostics: true,
  includeRelatedFiles: true,
  contextDetail: "balanced",
  followCurrentFile: true,
  coachDefaults: {
    memoryScope: "personal",
    workingSetMode: "balanced",
    reviewCadence: "steady",
    reviewReminderMode: "due",
    workspaceMemoryToggles: {
      decisions: true,
      patterns: true,
      resources: true,
    },
  },
  composerDraft: "",
  composerSendPreference: "jump",
};

// A persisted legacy route (plan/training/progress) is a learning intent, not
// a surface. Restore it as Chat + the matching drawer section.
const persistedLegacyLearningSection = normalizeLearningSection(persisted?.activeView);
const initialUi: PersistedWorkbenchState = {
  ...defaultPersistedState,
  ...persisted,
  composerDraft: sanitizeVisibleText(persisted?.composerDraft).trim(),
  learningSurfaceAlignment: persisted?.learningSurfaceAlignment === "right" ? "right" : "left",
  activeView: normalizeSidebarView(persisted?.activeView),
  learningDrawerOpen: persistedLegacyLearningSection
    ? true
    : persisted?.learningDrawerOpen === true,
  learningSection:
    normalizeLearningSection(persisted?.learningSection) ??
    persistedLegacyLearningSection ??
    "goal",
};

function buildNeutralBootstrapData(): WorkbenchBootstrapState {
  return {
    ...createNeutralBootstrapData(inVsCodeWebview() ? "starting" : "offline"),
    hasFormalPlan: false,
  };
}

/** The connection summary is a projection of the single ProviderFacts record. */
function providerSummaryFromFacts(facts: ProviderConfigView): ProviderSummary {
  return {
    name: facts.name,
    model: facts.model,
    capabilities: facts.capabilities,
    protocol: facts.protocol,
    protocolFamily: facts.protocolFamily,
  };
}

function normalizeBootstrapData(
  value: WorkbenchBootstrapInput | undefined,
  fallbackState: WorkbenchBootstrapState = buildNeutralBootstrapData(),
): WorkbenchBootstrapState {
  const fallback = fallbackState;
  const source = sanitizeVisibleData(value ?? {}) as WorkbenchBootstrapInput;
  const workspaceSettings = source.memory?.workspace;
  const fallbackWorkspaceSettings = fallback.memory.workspace;
  const fallbackMemoryEvidence =
    "memoryEvidence" in fallback.memory && Array.isArray(fallback.memory.memoryEvidence)
      ? fallback.memory.memoryEvidence.filter((item): item is string => typeof item === "string")
      : [];
  const memoryEvidence = Array.isArray(source.memory?.memoryEvidence)
    ? source.memory.memoryEvidence.filter((item): item is string => typeof item === "string")
    : fallbackMemoryEvidence;
  const hasProjectionField = Object.prototype.hasOwnProperty.call(source, "workspaceProjection");
  const workspaceProjection = hasProjectionField
    ? normalizeWorkspaceProjection(source.workspaceProjection)
    : fallback.workspaceProjection;
  const projectionAuthority = resolveProjectionAuthority({
    projection: workspaceProjection,
    planId: source.plan?.id ?? fallback.plan.id,
  });
  const hasFormalPlan =
    projectionAuthority.formalPlanLiveOverride !== undefined
      ? projectionAuthority.formalPlanLiveOverride
      : source.plan === null
        ? false
        : source.plan !== undefined
          ? formalPlanIdentityIsLive(source.plan)
          : typeof source.hasFormalPlan === "boolean"
            ? source.hasFormalPlan
            : fallback.hasFormalPlan;

  // Single ProviderFacts owner: `providerConfig` is the one record; the
  // connection summary below is a projection of it, never merged beside it, so
  // the two copies cannot drift apart field by field.
  const mergedProviderConfig = {
    ...fallback.providerConfig,
    ...(source.providerConfig ?? {}),
    capabilities: {
      ...fallback.providerConfig.capabilities,
      ...(source.providerConfig?.capabilities ?? {}),
    },
  };

  const hasLatestTokenUsageField =
    Object.prototype.hasOwnProperty.call(source, "latestTokenUsage") ||
    Object.prototype.hasOwnProperty.call(source, "latest_token_usage");
  const normalizedLatestTokenUsage = normalizeLatestTokenUsageLocal(
    source.latestTokenUsage ?? source.latest_token_usage,
  );
  const nextConversation = Array.isArray(source.conversation)
    ? source.conversation
    : fallback.conversation;
  const resolvedLatestTokenUsage = hasLatestTokenUsageField
    ? normalizedLatestTokenUsage
    : nextConversation.length === 0
      ? undefined
      : fallback.latestTokenUsage;

  return {
    ...fallback,
    ...source,
    latestTokenUsage: resolvedLatestTokenUsage,
    workspaceProjection,
    workspaceTrainingState:
      source.workspaceTrainingState ?? fallback.workspaceTrainingState,
    connection: {
      ...fallback.connection,
      ...(source.connection ?? {}),
      state:
        source.connection?.state === "connected" ||
        source.connection?.state === "starting" ||
        source.connection?.state === "offline"
          ? source.connection.state
          : fallback.connection.state,
      provider: providerSummaryFromFacts(mergedProviderConfig),
    },
    providerConfig: mergedProviderConfig,
    liveContext: {
      ...fallback.liveContext,
      ...(source.liveContext ?? {}),
      recentFiles: source.liveContext?.recentFiles ?? fallback.liveContext.recentFiles,
      recentEditedFiles:
        source.liveContext?.recentEditedFiles ?? fallback.liveContext.recentEditedFiles,
      relatedFiles: source.liveContext?.relatedFiles ?? fallback.liveContext.relatedFiles,
    },
    profile: {
      ...fallback.profile,
      ...(source.profile ?? {}),
      goals: source.profile?.goals ?? fallback.profile.goals,
      focusAreas: source.profile?.focusAreas ?? fallback.profile.focusAreas,
    },
    globalUserProfile: source.globalUserProfile ?? fallback.globalUserProfile,
    userRelationshipMaturity:
      source.userRelationshipMaturity ?? fallback.userRelationshipMaturity,
    plan: {
      ...fallback.plan,
      ...(source.plan ?? {}),
      stages: source.plan?.stages ?? fallback.plan.stages,
    },
    hasFormalPlan,
    task: {
      ...fallback.task,
      ...(source.task ?? {}),
      constraints: source.task?.constraints ?? fallback.task.constraints,
      acceptanceCriteria:
        source.task?.acceptanceCriteria ?? fallback.task.acceptanceCriteria,
    },
    evaluation: {
      ...fallback.evaluation,
      ...(source.evaluation ?? {}),
      checks: source.evaluation?.checks ?? fallback.evaluation.checks,
    },
    memory: {
      ...fallback.memory,
      ...(source.memory ?? {}),
      weakSpots: source.memory?.weakSpots ?? fallback.memory.weakSpots,
      recentWins: source.memory?.recentWins ?? fallback.memory.recentWins,
      dueReviews: source.memory?.dueReviews ?? fallback.memory.dueReviews,
      teachingObservations:
        source.memory?.teachingObservations ?? fallback.memory.teachingObservations,
      lowestMasteryConcepts:
        source.memory?.lowestMasteryConcepts ?? fallback.memory.lowestMasteryConcepts,
      activeThread: source.memory?.activeThread ?? fallback.memory.activeThread,
      memoryEvidence,
      globalUserProfile:
        source.memory?.globalUserProfile ??
        source.globalUserProfile ??
        fallback.memory.globalUserProfile,
      projectProfileOverride:
        source.memory?.projectProfileOverride ?? fallback.memory.projectProfileOverride,
      personalMemoryItems:
        source.memory?.personalMemoryItems ?? fallback.memory.personalMemoryItems,
      userRelationshipMaturity:
        source.memory?.userRelationshipMaturity ??
        source.userRelationshipMaturity ??
        fallback.memory.userRelationshipMaturity,
      identityFiles: source.memory?.identityFiles ?? fallback.memory.identityFiles,
      globalMemory: source.memory?.globalMemory ?? fallback.memory.globalMemory,
      workspace: workspaceSettings
        ? {
            ...(fallbackWorkspaceSettings ?? {}),
            ...workspaceSettings,
            coachDefaults: workspaceSettings.coachDefaults
              ? {
                  ...(fallbackWorkspaceSettings?.coachDefaults ?? {}),
                  ...workspaceSettings.coachDefaults,
                  workspaceMemoryToggles: workspaceSettings.coachDefaults
                    .workspaceMemoryToggles
                    ? {
                        ...(fallbackWorkspaceSettings?.coachDefaults
                          ?.workspaceMemoryToggles ?? {}),
                        ...workspaceSettings.coachDefaults.workspaceMemoryToggles,
                      }
                    : fallbackWorkspaceSettings?.coachDefaults?.workspaceMemoryToggles,
                }
              : fallbackWorkspaceSettings?.coachDefaults,
          }
        : source.memory?.workspace ?? fallback.memory.workspace,
    },
    conversation: Array.isArray(source.conversation)
      ? source.conversation
      : fallback.conversation,
    resources: Array.isArray(source.resources) ? source.resources : fallback.resources,
    suggestedActions: Array.isArray(source.suggestedActions)
      ? source.suggestedActions
      : fallback.suggestedActions,
    projectIdeas: source.projectIdeas ?? fallback.projectIdeas,
    stageMaterials: source.stageMaterials ?? fallback.stageMaterials,
  };
}

export type AgentToolActivity = TrainerToolActivity;
type StreamingState = ReturnType<typeof normalizeTrainerStreamingState> & {
  streamedReasoning: string;
  reasoningStartedAt?: number;
  reasoningDurationMs?: number;
  latestMemoryUpdates?: WorkbenchTurnMemoryUpdate[];
  latestMemoryUpdatesMessageId?: string;
  pendingVisibleContent?: string;
  hasRejectedVisibleContent?: boolean;
  /**
   * Grounding downgrade marker from the streaming terminal frame
   * (`stream/complete.nextStepRequiresConfirmation`). Captured per turn so the
   * assistant turn that just finished renders its next step as
   * "confirm before acting". A recovered streaming snapshot does not carry it
   * yet (host-side persistence is a runtime hop), where the confirmed message
   * artifacts carry the same marker instead.
   */
  completionNextStepRequiresConfirmation?: boolean;
  /** True when the just-completed turn hit the output-length ceiling even after continuations. */
  completionTruncated?: boolean;
  /**
   * Message id for which a `stream/complete` event has already been applied.
   * Tracks deduplication independently of host `syncState()` setting
   * `isStreaming: false, reliabilityPhase: "acked"` before `stream/complete`.
   */
  completionAppliedMessageId?: string;
  /** Last assistant row before this turn. Null means the transcript had no reply yet. */
  previousAssistantId?: string | null;
};
type OperationMessage = TrainerOperationMessage;

interface ResourceRestoreContext {
  surface: "detail" | "sandbox";
  resourceId?: string;
  focusArea?: string;
  sandboxPath?: string;
  previewPath?: string;
  summary?: string;
}

export interface TrainingRestoreContext {
  target?: "next_hop";
}

interface WorkbenchStore {
  trainingReviewQueueRequested: boolean;
  openTrainingReviewQueue: () => void;
  beginTrainingReview: () => void;
  /**
   * One-shot deep link into a Settings section. The caller sets it (e.g.
   * `requestSettingsCategory("connection")`) right before switching the active
   * view to "settings"; CoachSettingsView consumes and clears it. Never
   * persisted.
   */
  settingsCategoryRequest: string | null;
  requestSettingsCategory: (category: string) => void;
  consumeSettingsCategoryRequest: () => void;
  data: WorkbenchBootstrapState;
  layout: PersistedWorkbenchState;
  /** Local language intent remains visible until the host echoes the same value. */
  pendingComposerLanguage?: ComposerLanguage;
  operationMessage?: OperationMessage;
  /**
   * §四十四: the surface owns every operation message. Message and surface are
   * written together (single channel), so a domain-scoped message can never
   * inherit another domain's scope and a later global message resets it.
   */
  operationMessageSurface: OperationMessageSurface;
  streaming: StreamingState;
  /**
   * Browser side panel only: the page being read and the selection staged as
   * the learner's pending question. `includePage` is the learner's toggle for
   * attaching the page; a staged selection is attached to the next message once.
   */
  pageContext: {
    selection?: string;
    title?: string;
    url?: string;
    includePage: boolean;
  };
  setPageContextIncludePage: (includePage: boolean) => void;
  clearPageSelection: () => void;
  /**
   * Browser side panel only: the project this panel answers for — its name,
   * whether it is reachable and the project it is locked to. Null on every
   * other surface, which is what keeps the header's project chip out of them.
   */
  sidePanelProjects: SidePanelProjectsPayload | null;
  requestSidePanelProjects: () => void;
  /** Lock the panel to one project; "" goes back to following the focused window. */
  pinSidePanelProject: (workspaceId: string) => void;
  /**
   * A side question is asked on a branch of the conversation. This is the
   * record of which main line (and message) each branch came from, keyed by
   * the branch's session id; the conversation list is its source.
   */
  branchLinks: Record<string, { parentSessionId: string; anchorMessageId?: string }>;
  /** Set when the learner asked to branch from a message: the next send goes on the branch. */
  branchDraft: { anchorMessageId: string; excerpt: string } | null;
  /** Interjections the running reply could not take; the composer queues each as the next message. */
  rejectedSteers: string[];
  /**
   * The practice a deep link names (`vscode://…/training?cardId=`), waiting
   * for the training surface to be the one on screen. Consumed once.
   */
  requestedTrainingCardId: string | null;
  startBranchFrom: (anchor: { anchorMessageId: string; excerpt: string }) => void;
  cancelBranch: () => void;
  recordBranchLinks: (sessions: CoachSessionSummary[]) => void;
  /**
   * §3.7 red line 5 (stay mode): the dock surface whose send is waiting on
   * the next non-cancelled stream completion. Transient — never persisted.
   */
  dockStaySendSurface: "plan" | "resources" | null;
  /**
   * §3.7 red line 5: actionable returnToSurface notice owned by one dock
   * surface ("View reply" follows the answer into Coach). Transient.
   */
  dockReturnNotice: "plan" | "resources" | null;
  /** Active learning goal mirrored from server GoalSession truth. */
  goalMode: boolean;
  goalText: string;
  goalPaused: boolean;
  goalStartedAt: string | null;
  resourceOrganizationPending?: { pending: true; operationCount?: number };
  resourceRestoreContext?: ResourceRestoreContext;
  trainingRestoreContext?: TrainingRestoreContext;
  latestOperationRequests: Record<string, string>;
  operations: Record<string, { identity: WebviewOperationIdentity; phase: WebviewOperationPhase }>;
  syncCursor: WebviewSyncCursor;
  syncStatus: WebviewSyncStatus;
  clearOperationMessage: (expected: OperationMessage) => void;
  hasReceivedHostState: boolean;
  /** Generated stage learning materials keyed by plan stage id. */
  stageMaterials: Record<string, StageMaterialItem[]>;
  /** Per-stage generation in-flight flags (optimistic, cleared on host response). */
  stageMaterialGenerating: Record<string, boolean>;
  setThemePreference: (theme: ThemePreference) => void;
  setLearningSurfaceAlignment: (alignment: LearningSurfaceAlignment) => void;
  setActiveView: (view: ActiveWorkbenchView) => void;
  /** Open the single learning drawer without leaving Chat. */
  openLearningDrawer: (section?: LearningSection) => void;
  closeLearningDrawer: () => void;
  setLearningSection: (section: LearningSection) => void;
  setResourceRestoreContext: (context?: ResourceRestoreContext) => void;
  setComposerLanguage: (language: ComposerLanguage) => void;
  setComposerAnswerMode: (mode: "auto" | "coach-first" | "balanced" | "direct") => void;
  setTeachingStyle: (style: TeachingStyle) => void;
  setIncludeCurrentFile: (enabled: boolean) => void;
  setIncludeSelection: (enabled: boolean) => void;
  setIncludeDiagnostics: (enabled: boolean) => void;
  setIncludeRelatedFiles: (enabled: boolean) => void;
  setContextDetail: (detail: "focused" | "balanced" | "full") => void;
  setFollowCurrentFile: (enabled: boolean) => void;
  setCoachDefaults: (defaults: Partial<CoachDefaults>) => void;
  setComposerDraft: (draft: string, scope?: string) => void;
  clearComposerBrowserSource: (scope: string, id: string) => void;
  writeComposerResourceRefs: (scope: string, ids: string[], mode?: "merge" | "replace") => void;
  selectComposerDraftScope: (scope: string) => void;
  setComposerSendPreference: (preference: "jump" | "stay") => void;
  markDockStaySend: (surface: "plan" | "resources") => void;
  clearDockReturnNotice: () => void;
  startGoal: (text: string) => void;
  pauseGoal: () => void;
  resumeGoal: () => void;
  clearGoal: () => void;
  restoreGoalForSession: (sessionId: string) => void;
  /** Server snapshot is authoritative; local goal state only mirrors it. */
  applyServerGoal: (goal: GoalSession | undefined) => void;
  rememberSurfaceScroll: (key: string, position: number) => void;
  setActivityDraft: (key: string, draft: string) => void;
  setOperationMessage: (message?: OperationMessage, surface?: OperationMessageSurface) => void;
  patchData: (patch: WorkbenchBootstrapInput) => void;
  /**
   * Applies a host message. `options.operationSurface` carries the surface the
   * caller derived from the RAW message (before sanitization rewrites the
   * markers), so a scoped status keeps its owning view.
   */
  applyHostMessage: (
    message: HostMessage,
    options?: { operationSurface?: OperationMessageSurface },
  ) => void;
  requestStageMaterialGeneration: (planId: string, stageId: string) => void;
  applyStageMaterials: (stageId: string, materials: StageMaterialItem[]) => void;
  setStageMaterialGenerating: (stageId: string, busy: boolean) => void;
  /** Enter the live working indicator at t=0 before host `stream/start` lands. */
  beginOptimisticStream: () => void;
  startStream: (messageId: string) => void;
  appendChunk: (chunk: string) => void;
  endStream: () => void;
  resetStream: () => void;
  dismissMemoryUpdates: (id?: string) => void;
  coachScrolledUp: boolean;
  coachScrollToBottomNonce: number;
  setCoachScrolledUp: (scrolledUp: boolean) => void;
  requestCoachScrollToBottom: () => void;
}

// Live selection authority (T-0024): stale closures that persist the whole
// layout (language/theme writers) must never overwrite the active view the
// learner has since moved to. Only setActiveView/applyHostMessage update this.
let liveActiveView: ActiveWorkbenchView = "coach";
// T-0043: a reload restores the persisted view in memory — liveActiveView
// must agree from the start, or the first layout-only persist (scroll,
// theme, draft flush) quietly rewrites persistence back to the old view.
liveActiveView = initialUi.activeView;

// Scroll offsets are persisted across reloads and view switches without
// replacing `state.layout` in Zustand, preventing whole-workbench App()
// re-renders on scroll or pane unmount.
const persistedSurfaceScrollPositions: Record<string, number> = {
  ...(initialUi.surfaceScrollPositions ?? {}),
};

export function getPersistedSurfaceScrollPositions(): Readonly<Record<string, number>> {
  return persistedSurfaceScrollPositions;
}

function withPersistedSurfaceScroll(next: PersistedWorkbenchState): PersistedWorkbenchState {
  return {
    ...next,
    activeView: liveActiveView,
    surfaceScrollPositions: { ...persistedSurfaceScrollPositions },
  };
}

function persistLayout(next: PersistedWorkbenchState): PersistedWorkbenchState {
  setPersistedState(withPersistedSurfaceScroll(next));
  return next;
}


// The learner's own words are written on every change. A learner who typed and
// then quit used to lose the draft: only a page-exit flush could have saved it,
// and a closing webview does not reliably run one (a restart restored the
// practice card and an empty composer). One write per change costs one
// `setState` call on the VS Code webview API, one `chrome.storage.local.set` in
// the browser side panel — an area with a size quota and no write-rate cap,
// unlike `sync` — and one localStorage write in the DOM preview, so the draft is
// durable before the learner can quit and nothing is left pending for an exit
// that may never run.

function isTerminalAgentActivityStatus(status: TrainerToolActivity["status"]): boolean {
  return status === "succeeded" || status === "failed" || status === "skipped";
}

function hasNonEmptyActivityArgs(args: Record<string, unknown> | undefined): boolean {
  return Boolean(args && typeof args === "object" && !Array.isArray(args) && Object.keys(args).length > 0);
}

function hasNonEmptyActivityResult(result: unknown): boolean {
  if (result === undefined || result === null) {
    return false;
  }
  if (typeof result === "string") {
    return result.trim().length > 0;
  }
  if (Array.isArray(result)) {
    return result.length > 0;
  }
  if (typeof result === "object") {
    return Object.keys(result as Record<string, unknown>).length > 0;
  }
  return true;
}

/**
 * Merge live tool activity timelines by `id` without losing terminal tool
 * outcomes or non-empty arguments/results when a lagging host `state/patch`
 * or `bootstrap` overlaps with live SSE frames.
 */
export function mergeAgentActivities(
  current: readonly TrainerToolActivity[] | undefined,
  incoming: readonly TrainerToolActivity[] | undefined,
): TrainerToolActivity[] {
  const result: TrainerToolActivity[] = [];
  const indexById = new Map<string, number>();

  for (const item of current ?? []) {
    if (!item?.id) continue;
    const existingIdx = indexById.get(item.id);
    if (existingIdx !== undefined) {
      result[existingIdx] = { ...item };
    } else {
      indexById.set(item.id, result.length);
      result.push({ ...item });
    }
  }

  for (const inc of incoming ?? []) {
    if (!inc?.id) continue;
    const existingIdx = indexById.get(inc.id);
    if (existingIdx === undefined) {
      indexById.set(inc.id, result.length);
      result.push({ ...inc });
      continue;
    }
    const cur = result[existingIdx];
    const curTerminal = isTerminalAgentActivityStatus(cur.status);
    const incTerminal = isTerminalAgentActivityStatus(inc.status);
    let status: TrainerToolActivity["status"] = cur.status;
    if (curTerminal && !incTerminal) {
      status = cur.status;
    } else if (!curTerminal && incTerminal) {
      status = inc.status;
    } else if (curTerminal && incTerminal) {
      status =
        !hasNonEmptyActivityResult(cur.result) && hasNonEmptyActivityResult(inc.result)
          ? inc.status
          : cur.status;
    }
    const mergedArgs =
      hasNonEmptyActivityArgs(cur.args) && hasNonEmptyActivityArgs(inc.args)
        ? { ...inc.args, ...cur.args }
        : hasNonEmptyActivityArgs(cur.args)
          ? cur.args
          : hasNonEmptyActivityArgs(inc.args)
            ? inc.args
            : (cur.args ?? inc.args);
    const mergedResult =
      status === inc.status && hasNonEmptyActivityResult(inc.result)
        ? inc.result
        : hasNonEmptyActivityResult(cur.result)
          ? cur.result
          : hasNonEmptyActivityResult(inc.result)
            ? inc.result
            : (cur.result ?? inc.result);
    const mergedStep =
      typeof cur.step === "number" && typeof inc.step === "number"
        ? Math.max(cur.step, inc.step)
        : (cur.step ?? inc.step);
    result[existingIdx] = {
      id: cur.id,
      name: cur.name?.trim() ? cur.name : inc.name,
      status,
      ...(mergedArgs !== undefined ? { args: mergedArgs } : {}),
      ...(mergedResult !== undefined ? { result: mergedResult } : {}),
      ...(mergedStep !== undefined ? { step: mergedStep } : {}),
    };
  }

  return result;
}

export function lastTranscriptAssistant(messages: ConversationMessage[]): ConversationMessage | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index].role === "assistant") return messages[index];
  }
  return undefined;
}

function mergeLiveStreamingStates(
  current: StreamingState,
  incoming: StreamingState,
  retainedMemoryUpdates: Pick<
    StreamingState,
    "latestMemoryUpdates" | "latestMemoryUpdatesMessageId"
  >,
): StreamingState {
  const currentDuration = current.reasoningDurationMs;
  const incomingDuration = incoming.reasoningDurationMs;
  const mergedDuration =
    typeof currentDuration === "number" && typeof incomingDuration === "number"
      ? Math.max(currentDuration, incomingDuration)
      : (currentDuration ?? incomingDuration);
  const mergedStep =
    typeof current.agentStep === "number" && typeof incoming.agentStep === "number"
      ? Math.max(current.agentStep, incoming.agentStep)
      : (current.agentStep ?? incoming.agentStep);
  const mergedStageKind =
    current.liveStageKind && current.liveStageKind !== "starting" && current.liveStageKind !== "prepare" && current.liveStageKind !== "think"
      ? current.liveStageKind
      : (incoming.liveStageKind ?? current.liveStageKind);
  return {
    ...incoming,
    previousAssistantId: current.previousAssistantId !== undefined ? current.previousAssistantId : incoming.previousAssistantId,
    streamedContent:
      current.streamedContent.length >= incoming.streamedContent.length
        ? current.streamedContent
        : incoming.streamedContent,
    streamedReasoning:
      current.streamedReasoning.length >= incoming.streamedReasoning.length
        ? current.streamedReasoning
        : incoming.streamedReasoning,
    reasoningStartedAt: current.reasoningStartedAt ?? incoming.reasoningStartedAt,
    reasoningDurationMs: mergedDuration,
    reasoningSegments: mergeTurnReasoningSegments(current.reasoningSegments, incoming.reasoningSegments),
    processNotes: mergeTurnProcessNotes(current.processNotes, incoming.processNotes),
    agentActivity: mergeAgentActivities(current.agentActivity, incoming.agentActivity),
    agentStep: mergedStep,
    liveStageKind: mergedStageKind,
    pendingVisibleContent: current.pendingVisibleContent,
    hasRejectedVisibleContent: current.hasRejectedVisibleContent,
    completionAppliedMessageId: current.completionAppliedMessageId,
    ...retainedMemoryUpdates,
  };
}

function incomingPatchHasTerminalStreamOutcome(
  prevConversation: ConversationMessage[],
  nextConversation: ConversationMessage[],
  prevStreaming: StreamingState,
  incomingStreaming: StreamingState,
): boolean {
  if (!prevStreaming.streamMessageId || incomingStreaming.streamMessageId !== prevStreaming.streamMessageId) {
    return false;
  }
  const lastPrev = prevConversation[prevConversation.length - 1];
  const lastNext = nextConversation[nextConversation.length - 1];
  const appendedAssistantReply =
    nextConversation.length > prevConversation.length &&
    lastNext?.role === "assistant" &&
    lastNext.id !== lastPrev?.id;
  return Boolean(
    incomingStreaming.completionStopReason ||
      incomingStreaming.streamError ||
      incomingStreaming.completionAppliedMessageId === prevStreaming.streamMessageId ||
      appendedAssistantReply,
  );
}

function resolvePatchedStreamingState(params: {
  prevStreaming: StreamingState;
  incomingStreaming: StreamingState | undefined;
  prevConversation: ConversationMessage[];
  nextConversation: ConversationMessage[];
  streamScopeChanged: boolean;
  resetOnWorkspaceChange?: boolean;
}): StreamingState {
  const {
    prevStreaming,
    incomingStreaming: hostStreaming,
    prevConversation,
    nextConversation,
    streamScopeChanged,
    resetOnWorkspaceChange = false,
  } = params;
  const incomingStreaming = hostStreaming?.isStreaming
    ? {
        ...hostStreaming,
        previousAssistantId: lastTranscriptAssistant(streamScopeChanged ? nextConversation : prevConversation)?.id ?? null,
      }
    : hostStreaming;
  const retainedMemoryUpdates = !streamScopeChanged
    ? {
        latestMemoryUpdates: prevStreaming.latestMemoryUpdates,
        latestMemoryUpdatesMessageId: prevStreaming.latestMemoryUpdatesMessageId,
      }
    : {};

  if (resetOnWorkspaceChange) {
    return freshStreamingState();
  }
  if (!incomingStreaming) {
    return streamScopeChanged ? freshStreamingState() : prevStreaming;
  }
  if (streamScopeChanged) {
    return {
      ...incomingStreaming,
      ...retainedMemoryUpdates,
    };
  }

  // Protect an active optimistic or live stream on the SAME workspace + session:
  // a concurrent host state/patch or bootstrap refresh carrying a new user message
  // or idle snapshot (`isStreaming: false`) must NEVER wipe live process messages,
  // reasoning, or stages until a real terminal outcome arrives for that stream.
  if (prevStreaming.isStreaming) {
    if (incomingStreaming.isStreaming) {
      if (
        !prevStreaming.streamMessageId ||
        !incomingStreaming.streamMessageId ||
        incomingStreaming.streamMessageId === prevStreaming.streamMessageId
      ) {
        return mergeLiveStreamingStates(prevStreaming, incomingStreaming, retainedMemoryUpdates);
      }
      return {
        ...incomingStreaming,
        ...retainedMemoryUpdates,
      };
    }

    if (
      incomingPatchHasTerminalStreamOutcome(
        prevConversation,
        nextConversation,
        prevStreaming,
        incomingStreaming,
      )
    ) {
      return mergeLiveStreamingStates(prevStreaming, incomingStreaming, retainedMemoryUpdates);
    }

    if (prevStreaming.streamMessageId && incomingStreaming.streamMessageId === prevStreaming.streamMessageId) {
      return mergeLiveStreamingStates(
        prevStreaming,
        { ...incomingStreaming, isStreaming: true },
        retainedMemoryUpdates,
      );
    }
    return prevStreaming;
  }

  // A completed SSE frame can precede the transcript fetch. An idle refresh
  // in that gap has no turn id and no replacement for the text on screen.
  if (prevStreaming.completionAppliedMessageId && incomingStreaming.isStreaming &&
      incomingStreaming.streamMessageId === prevStreaming.completionAppliedMessageId) {
    return prevStreaming;
  }
  if (prevStreaming.completionAppliedMessageId && prevStreaming.reliabilityOutcome === "success" &&
      prevStreaming.previousAssistantId !== undefined && !incomingStreaming.isStreaming && !incomingStreaming.streamMessageId) {
    const last = lastTranscriptAssistant(nextConversation);
    if (!last || last.id === prevStreaming.previousAssistantId || !last.body.trim()) {
      return prevStreaming;
    }
  }

  const preserveCancelledPartial = Boolean(
    prevStreaming.completionStopReason === "cancelled" &&
      prevStreaming.streamedContent &&
      !incomingStreaming.isStreaming &&
      incomingStreaming.completionStopReason === "cancelled" &&
      incomingStreaming.streamMessageId === prevStreaming.streamMessageId &&
      incomingStreaming.streamedContent.length < prevStreaming.streamedContent.length,
  );
  if (preserveCancelledPartial) {
    return {
      ...incomingStreaming,
      streamedContent: prevStreaming.streamedContent,
      streamedReasoning: prevStreaming.streamedReasoning,
      reasoningDurationMs: prevStreaming.reasoningDurationMs,
      ...retainedMemoryUpdates,
    };
  }

  if (
    prevStreaming.streamMessageId &&
    incomingStreaming.streamMessageId === prevStreaming.streamMessageId
  ) {
    return mergeLiveStreamingStates(prevStreaming, incomingStreaming, retainedMemoryUpdates);
  }
  return {
    ...incomingStreaming,
    ...retainedMemoryUpdates,
  };
}

function normalizeWorkbenchStreamingState(value: unknown): StreamingState {
  const base = normalizeTrainerStreamingState(value);
  const record =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  const rawReasoning =
    typeof record?.streamedReasoning === "string"
      ? record.streamedReasoning
      : typeof record?.streamed_reasoning === "string"
        ? record.streamed_reasoning
        : "";
  const rawStartedAt = record?.reasoningStartedAt ?? record?.reasoning_started_at;
  const reasoningStartedAt =
    typeof rawStartedAt === "number" && Number.isFinite(rawStartedAt) && rawStartedAt > 0
      ? Math.round(rawStartedAt)
      : base.reasoningStartedAt;
  const rawDuration = record?.reasoningDurationMs ?? record?.reasoning_duration_ms;
  const reasoningDurationMs =
    typeof rawDuration === "number" && Number.isFinite(rawDuration) && rawDuration >= 0
      ? Math.round(rawDuration)
      : undefined;
  return {
    ...base,
    streamedReasoning: rawReasoning,
    reasoningStartedAt,
    reasoningDurationMs,
    latestMemoryUpdates: undefined,
    latestMemoryUpdatesMessageId: undefined,
  };
}

function freshStreamingState(): StreamingState {
  return {
    ...createEmptyTrainerStreamingState(),
    streamedReasoning: "",
    reasoningStartedAt: undefined,
    reasoningDurationMs: undefined,
    latestMemoryUpdates: undefined,
    latestMemoryUpdatesMessageId: undefined,
  };
}

function sameOperationMessage(left?: OperationMessage, right?: OperationMessage): boolean {
  if (!left || !right) {
    return left === right;
  }
  return left.tone === right.tone && left.message === right.message;
}

/**
 * §四十四 single-channel write: the operation banner and its surface travel
 * together. An explicit surface wins; otherwise the message text decides
 * (trainer markers auto-scope to their owning view). A message without a
 * surface is never written, so a stale scope cannot leak onto the next notice.
 */
function operationBannerState(
  operationMessage: OperationMessage | undefined,
  surface?: OperationMessageSurface,
): { operationMessage: OperationMessage | undefined; operationMessageSurface: OperationMessageSurface } {
  return {
    operationMessage,
    operationMessageSurface: resolveOperationMessageSurface(operationMessage, surface),
  };
}

function deriveRecoveredStreamingOperationMessage(
  language: ComposerLanguage,
  nextStreaming: StreamingState,
): OperationMessage | undefined {
  return deriveTrainerStreamingOperationMessage(language, nextStreaming);
}

function adoptRecoveredStreamingOperationMessage(
  language: ComposerLanguage,
  nextStreaming: StreamingState,
  currentOperationMessage?: OperationMessage,
  currentStreaming?: StreamingState,
): OperationMessage | undefined {
  const nextRecovered = deriveRecoveredStreamingOperationMessage(language, nextStreaming);
  if (!currentOperationMessage) {
    return nextRecovered;
  }
  const currentRecovered = deriveRecoveredStreamingOperationMessage(
    language,
    currentStreaming ?? freshStreamingState(),
  );
  return sameOperationMessage(currentOperationMessage, currentRecovered)
    ? nextRecovered
    : currentOperationMessage;
}

function prefersChinese(language: ComposerLanguage): boolean {
  return language === "zh-CN";
}

function localizeUi(language: ComposerLanguage, english: string, chinese: string): string {
  return prefersChinese(language) ? chinese : english;
}

function unreadableVisibleText(language: ComposerLanguage): string {
  return localizeUi(
    language,
    "This content could not be shown clearly.",
    "\u8fd9\u6bb5\u5185\u5bb9\u6ca1\u6709\u663e\u793a\u6e05\u695a\u3002",
  );
}

function streamEncodingRecoveryText(language: ComposerLanguage): string {
  return localizeUi(
    language,
    "Part of this reply could not be shown clearly. Please retry this message.",
    "这次回复有一部分显示异常，请重新发送这条消息。",
  );
}

function appendSafeStreamContent(
  streaming: StreamingState,
  chunk: string,
): Pick<
  StreamingState,
  "streamedContent" | "pendingVisibleContent" | "hasRejectedVisibleContent"
> {
  if (streaming.hasRejectedVisibleContent) {
    return {
      streamedContent: streaming.streamedContent,
      pendingVisibleContent: undefined,
      hasRejectedVisibleContent: true,
    };
  }
  const split = splitSafeVisibleStreamText(streaming.pendingVisibleContent ?? "", chunk);
  return {
    streamedContent: streaming.streamedContent + split.visible,
    pendingVisibleContent: split.pending || undefined,
    hasRejectedVisibleContent: split.rejected || undefined,
  };
}

function mergeBootstrapPatch(
  current: WorkbenchBootstrapState,
  patch: WorkbenchBootstrapInput,
): WorkbenchBootstrapInput {
  const hasPlanPatch = Object.prototype.hasOwnProperty.call(patch, "plan");
  return {
    ...current,
    ...patch,
    hasFormalPlan: hasPlanPatch
      ? formalPlanIdentityIsLive(patch.plan)
      : patch.hasFormalPlan ?? current.hasFormalPlan,
  };
}

function mergeStageMaterials(
  current: Record<string, StageMaterialItem[]>,
  incoming: Record<string, StageMaterialItem[]> | undefined,
): Record<string, StageMaterialItem[]> {
  if (!incoming) {
    return current;
  }
  const merged: Record<string, StageMaterialItem[]> = { ...current };
  for (const [stageId, materials] of Object.entries(incoming)) {
    if (Array.isArray(materials)) {
      merged[stageId] = materials;
    }
  }
  return merged;
}

function clearStageMaterialGenerating(
  current: Record<string, boolean>,
  settledStageIds: ReadonlySet<string>,
): Record<string, boolean> {
  const next: Record<string, boolean> = {};
  let changed = false;
  for (const [stageId, busy] of Object.entries(current)) {
    if (settledStageIds.has(stageId)) {
      changed = true;
      continue;
    }
    next[stageId] = busy;
  }
  return changed ? next : current;
}

function finishSafeStreamContent(
  streaming: StreamingState,
): Pick<
  StreamingState,
  "streamedContent" | "pendingVisibleContent" | "hasRejectedVisibleContent"
> {
  return {
    streamedContent:
      streaming.streamedContent + sanitizeVisibleText(streaming.pendingVisibleContent ?? ""),
    pendingVisibleContent: undefined,
    hasRejectedVisibleContent: undefined,
  };
}

function visibleCompletionText(value: unknown): string | undefined {
  const normalized = sanitizeVisibleText(value).trim();
  return normalized || undefined;
}

function workspaceChromeAllowsLeftoverFill(
  incomingWorkspaceId: string | undefined,
  previousWorkspaceId: string | undefined,
): boolean {
  if (!incomingWorkspaceId) {
    return true;
  }
  return Boolean(previousWorkspaceId) && incomingWorkspaceId === previousWorkspaceId;
}

function resolveComposerLanguage(
  incomingLanguage: ComposerLanguage | undefined,
  fallbackLanguage: ComposerLanguage,
  pendingLanguage?: ComposerLanguage,
): ComposerLanguage {
  if (pendingLanguage !== undefined && incomingLanguage !== pendingLanguage) {
    return pendingLanguage;
  }
  return incomingLanguage ?? fallbackLanguage;
}

function reconcilePendingComposerLanguage(
  pendingLanguage: ComposerLanguage | undefined,
  incomingLanguage: ComposerLanguage | undefined,
): ComposerLanguage | undefined {
  if (pendingLanguage === undefined || incomingLanguage === pendingLanguage) {
    return undefined;
  }
  return pendingLanguage;
}

function workspaceIdentityChanged(
  incomingWorkspaceId: string | undefined,
  previousWorkspaceId: string | undefined,
): boolean {
  const incomingId = incomingWorkspaceId?.trim() ?? "";
  const previousId = previousWorkspaceId?.trim() ?? "";
  return Boolean(incomingId && previousId && incomingId !== previousId);
}

function syncLayoutFromBootstrap(
  layout: PersistedWorkbenchState,
  data: BootstrapData,
  previousWorkspaceId?: string,
  pendingComposerLanguage?: ComposerLanguage,
): PersistedWorkbenchState {
  const workspace = data.memory.workspace;
  const leftoverFill = workspaceChromeAllowsLeftoverFill(
    workspace?.workspaceId,
    previousWorkspaceId,
  );
  const layoutChrome = leftoverFill ? layout : defaultPersistedState;
  const nextLanguage = resolveComposerLanguage(
    workspace?.responseLanguage,
    layoutChrome.composerLanguage,
    pendingComposerLanguage,
  );
  const nextAnswerMode = workspace?.answerMode ?? layoutChrome.composerAnswerMode;
  const nextResourceSearchMode = workspace?.resourceSearchMode ?? layoutChrome.resourceSearchMode;
  const nextTeachingStyle = data.profile?.preferredStyle?.trim()
    ? normalizeTeachingStyle(data.profile.preferredStyle)
    : layoutChrome.teachingStyle;
  const nextFollowCurrentFile = workspace?.followCurrentFile ?? layoutChrome.followCurrentFile;
  const nextContextDetail = workspace?.contextDetail ?? layoutChrome.contextDetail;
  const nextIncludeCurrentFile = workspace?.includeCurrentFile ?? layoutChrome.includeCurrentFile;
  const nextIncludeSelection = workspace?.includeSelection ?? layoutChrome.includeSelection;
  const nextIncludeDiagnostics = workspace?.includeDiagnostics ?? layoutChrome.includeDiagnostics;
  const nextIncludeRelatedFiles = workspace?.includeRelatedFiles ?? layoutChrome.includeRelatedFiles;
  const nextCoachDefaults = workspace?.coachDefaults
    ? {
        ...layoutChrome.coachDefaults,
        ...workspace.coachDefaults,
        workspaceMemoryToggles: workspace.coachDefaults.workspaceMemoryToggles
          ? {
              ...layoutChrome.coachDefaults.workspaceMemoryToggles,
              ...workspace.coachDefaults.workspaceMemoryToggles,
            }
          : layoutChrome.coachDefaults.workspaceMemoryToggles,
      }
    : layoutChrome.coachDefaults;

  const nextLayout: PersistedWorkbenchState = {
    ...layout,
    composerLanguage: nextLanguage,
    composerAnswerMode: nextAnswerMode,
    resourceSearchMode: nextResourceSearchMode,
    teachingStyle: nextTeachingStyle,
    followCurrentFile: nextFollowCurrentFile,
    contextDetail: nextContextDetail,
    includeCurrentFile: nextIncludeCurrentFile,
    includeSelection: nextIncludeSelection,
    includeDiagnostics: nextIncludeDiagnostics,
    includeRelatedFiles: nextIncludeRelatedFiles,
    coachDefaults: nextCoachDefaults,
    previewProviderConfig: stripProviderSnapshotSecrets(data.providerConfig),
  };
  return persistLayout(nextLayout);
}

const initialStreamingState = normalizeWorkbenchStreamingState(initialData.streamingState);
if (initialStreamingState.isStreaming) {
  initialStreamingState.previousAssistantId = lastTranscriptAssistant(initialData.conversation)?.id ?? null;
}
const initialOperationBanner = operationBannerState(
  deriveRecoveredStreamingOperationMessage(initialUi.composerLanguage, initialStreamingState),
);

const GOAL_STORAGE_KEY = "trainer.goal.v1";
type PersistedGoal = { text: string; paused: boolean };

function readGoalStore(): Record<string, PersistedGoal> {
  if (typeof localStorage === "undefined") {
    return {};
  }
  try {
    const raw = localStorage.getItem(GOAL_STORAGE_KEY);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const entries = Object.entries(parsed as Record<string, unknown>)
      .filter(
        (entry): entry is [string, PersistedGoal] => {
          const value = entry[1] as { text?: unknown; paused?: unknown } | undefined;
          return Boolean(value && typeof value.text === "string" && value.text.trim());
        },
      )
      .map(([sessionId, value]) => [sessionId, { text: value.text, paused: value.paused === true }]);
    return Object.fromEntries(entries.slice(-24));
  } catch {
    return {};
  }
}

function writeGoalStore(store: Record<string, PersistedGoal>): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  try {
    localStorage.setItem(GOAL_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Storage can be unavailable in restricted webviews; goal mode still works
    // for the current session.
  }
}

function persistGoalState(
  sessionId: string | undefined,
  snapshot: { goalMode: boolean; goalText: string; goalPaused: boolean },
): void {
  const resolvedSessionId = sessionId?.trim();
  if (!resolvedSessionId) {
    return;
  }
  const store = readGoalStore();
  if (!snapshot.goalMode || !snapshot.goalText.trim()) {
    if (!store[resolvedSessionId]) {
      return;
    }
    delete store[resolvedSessionId];
  } else {
    store[resolvedSessionId] = { text: snapshot.goalText, paused: snapshot.goalPaused };
  }
  writeGoalStore(store);
}

function readGoalState(sessionId: string | undefined): PersistedGoal | undefined {
  const resolvedSessionId = sessionId?.trim();
  return resolvedSessionId ? readGoalStore()[resolvedSessionId] : undefined;
}

/**
 * The identity an unsent composer draft belongs to.
 *
 * The session id comes from the bootstrap when the host names one, and from
 * the sync envelope otherwise: the browser panel carries its conversation
 * identity there. Without it a draft written in one conversation would follow
 * the learner into the next one.
 */
export function composerSessionKeyFor(data: WorkbenchBootstrapState, sessionId?: string): string {
  const workspace = data.memory.workspace;
  const session = String(data.sessionLabel ?? "").trim() || String(sessionId ?? "").trim();
  return `${workspace?.resourceSandbox?.effectivePath ?? workspace?.workspaceId ?? data.workspaceName}\u0000${session}`;
}

function switchComposerScope(layout: PersistedWorkbenchState, scope: string): PersistedWorkbenchState {
  if (layout.composerDraftScope === scope) return layout;
  const previous = layout.composerDraftScope;
  const drafts = previous
    ? { ...layout.composerDrafts, [previous]: layout.composerDraft }
    : layout.composerDrafts ?? {};
  return { ...layout, composerDraftScope: scope, composerDrafts: drafts,
    composerDraft: drafts[scope] ?? (previous ? "" : layout.composerDraft) };
}

export const useWorkbenchState = create<WorkbenchStore>((set, get) => ({
  trainingReviewQueueRequested: false,
  // Both review entries are authoritative view moves: keep liveActiveView in
  // sync or a reload reopens the previous view (T-0038, T-0024 family).
  setPageContextIncludePage: (includePage) => set((state) => ({
    pageContext: { ...(state.pageContext ?? {}), includePage },
  })),
  clearPageSelection: () => {
    postMessage({ type: "ui/dismissPageSelection" });
    set((state) => {
      const { selection: _selection, ...rest } = state.pageContext ?? {};
      return { pageContext: { ...rest, includePage: state.pageContext?.includePage ?? false } };
    });
  },
  requestSidePanelProjects: () => postMessage({ type: "ui/requestSidePanelProjects" }),
  startBranchFrom: (anchor) => set({
    branchDraft: { anchorMessageId: anchor.anchorMessageId, excerpt: anchor.excerpt },
  }),
  cancelBranch: () => set({ branchDraft: null }),
  recordBranchLinks: (sessions) => set((state) => {
    let next = state.branchLinks;
    for (const session of sessions) {
      if (!session.parent_session_id) continue;
      const link = { parentSessionId: session.parent_session_id, ...(session.branch_anchor_message_id ? { anchorMessageId: session.branch_anchor_message_id } : {}) };
      const existing = next[session.session_id];
      if (existing && existing.parentSessionId === link.parentSessionId && existing.anchorMessageId === link.anchorMessageId) continue;
      next = { ...next, [session.session_id]: link };
    }
    return next === state.branchLinks ? {} : { branchLinks: next };
  }),
  pinSidePanelProject: (workspaceId) => postMessage({ type: "ui/pinSidePanelProject", payload: { workspaceId } }),
  openTrainingReviewQueue: () => set((state) => {
    liveActiveView = "coach";
    return {
      trainingReviewQueueRequested: true,
      layout: persistLayout({
        ...state.layout,
        activeView: "coach",
        learningDrawerOpen: true,
        learningSection: "practice",
      }),
    };
  }),
  settingsCategoryRequest: null,
  requestSettingsCategory: (category) => set({ settingsCategoryRequest: category }),
  consumeSettingsCategoryRequest: () => set({ settingsCategoryRequest: null }),
  beginTrainingReview: () => set((state) => {
    liveActiveView = "coach";
    return {
      trainingReviewQueueRequested: false,
      trainingRestoreContext: undefined,
      layout: persistLayout({
        ...state.layout,
        activeView: "coach",
        learningDrawerOpen: true,
        learningSection: "practice",
      }),
    };
  }),
  data: initialData,
  layout: initialUi,
  pendingComposerLanguage: undefined,
  ...initialOperationBanner,
  streaming: initialStreamingState,
  coachScrolledUp: false,
  coachScrollToBottomNonce: 0,
  setCoachScrolledUp: (coachScrolledUp) =>
    set((state) => (state.coachScrolledUp === coachScrolledUp ? {} : { coachScrolledUp })),
  requestCoachScrollToBottom: () =>
    set((state) => ({
      coachScrolledUp: false,
      coachScrollToBottomNonce: state.coachScrollToBottomNonce + 1,
    })),
  dismissMemoryUpdates: (id) =>
    set((state) => {
      const current = state.streaming.latestMemoryUpdates;
      if (!current || current.length === 0) {
        return {};
      }
      if (!id) {
        return {
          streaming: {
            ...state.streaming,
            latestMemoryUpdates: undefined,
            latestMemoryUpdatesMessageId: undefined,
          },
        };
      }
      const next = current.filter((item) => item.id !== id);
      return {
        streaming: {
          ...state.streaming,
          latestMemoryUpdates: next.length > 0 ? next : undefined,
          latestMemoryUpdatesMessageId: next.length > 0 ? state.streaming.latestMemoryUpdatesMessageId : undefined,
        },
      };
    }),
  pageContext: { includePage: false },
  sidePanelProjects: null,
  branchLinks: {},
  branchDraft: null,
  rejectedSteers: [],
  requestedTrainingCardId: null,
  dockStaySendSurface: null,
  dockReturnNotice: null,
  goalMode: false,
  goalText: "",
  goalPaused: false,
  goalStartedAt: null,
  resourceOrganizationPending: undefined,
  resourceRestoreContext: undefined,
  trainingRestoreContext: undefined,
  latestOperationRequests: {},
  operations: {},
  syncCursor: emptyWebviewSyncCursor(),
  // The host injects its stale-while-revalidate bootstrap before React
  // mounts. If it already carries a plan, render that cached plan
  // immediately instead of replacing the card with a full restoring state;
  // the authoritative patch still lands right after.
  syncStatus: inVsCodeWebview() && !initialData.plan?.id ? "recovering" : "current",
  clearOperationMessage: (expected) => set(state => state.operationMessage === expected ? { operationMessage: undefined, operationMessageSurface: "global" as const } : {}),
  hasReceivedHostState: !inVsCodeWebview(),
  stageMaterials: initialData.stageMaterials ?? {},
  stageMaterialGenerating: {},
  setThemePreference: (themePreference) =>
    set((state) => ({
      layout: persistLayout({
        ...state.layout,
        themePreference,
      }),
    })),
  setLearningSurfaceAlignment: (learningSurfaceAlignment) =>
    set((state) => ({
      layout: persistLayout({
        ...state.layout,
        learningSurfaceAlignment,
      }),
    })),
  setActiveView: (activeView) =>
    set((state) => {
      // Legacy learning routes are intents: land on Chat and open the drawer
      // on the matching section, never mount a Learning surface.
      const legacySection = normalizeLearningSection(activeView);
      const normalized = normalizeSidebarView(activeView);
      liveActiveView = normalized;
      if (typeof window !== "undefined" && normalized === "settings") {
        const holder = window as typeof window & {
          __TRAINER_SETTINGS_SWITCH_STACKS__?: string[];
        };
        holder.__TRAINER_SETTINGS_SWITCH_STACKS__ = holder.__TRAINER_SETTINGS_SWITCH_STACKS__ || [];
        if (holder.__TRAINER_SETTINGS_SWITCH_STACKS__.length < 3) {
          holder.__TRAINER_SETTINGS_SWITCH_STACKS__.push(
            new Error("settings-switch").stack?.split("\n").slice(1, 10).join(" | ") || "no-stack",
          );
        }
      }
      return {
        trainingReviewQueueRequested: (activeView === "training" || legacySection === "practice") && state.trainingReviewQueueRequested,
        layout: persistLayout({
          ...switchComposerScope(state.layout, composerDockDraftScope(normalized, composerSessionKeyFor(state.data))),
          activeView: normalized,
          learningDrawerOpen: legacySection ? true : false,
          learningSection: legacySection ?? state.layout.learningSection ?? "goal",
        }),
      };
    }),
  openLearningDrawer: (section) =>
    set((state) => ({
      layout: persistLayout({
        ...state.layout,
        learningDrawerOpen: true,
        learningSection: section ?? state.layout.learningSection ?? "goal",
      }),
    })),
  closeLearningDrawer: () =>
    set((state) => ({
      layout: persistLayout({ ...state.layout, learningDrawerOpen: false }),
    })),
  setLearningSection: (section) =>
    set((state) => ({
      layout: persistLayout({ ...state.layout, learningSection: section }),
    })),
  setResourceRestoreContext: (resourceRestoreContext) => set({ resourceRestoreContext }),
  setComposerLanguage: (composerLanguage) =>
    set((state) => ({
      layout: persistLayout({
        ...state.layout,
        composerLanguage,
      }),
      pendingComposerLanguage: composerLanguage,
    })),
  setComposerAnswerMode: (composerAnswerMode) =>
    set((state) => ({
      layout: persistLayout({
        ...state.layout,
        composerAnswerMode,
      }),
    })),
  setTeachingStyle: (teachingStyle) =>
    set((state) => ({
      layout: persistLayout({
        ...state.layout,
        teachingStyle,
      }),
    })),
  setIncludeCurrentFile: (includeCurrentFile) =>
    set((state) => ({
      layout: persistLayout({
        ...state.layout,
        includeCurrentFile,
      }),
    })),
  setIncludeSelection: (includeSelection) =>
    set((state) => ({
      layout: persistLayout({
        ...state.layout,
        includeSelection,
      }),
    })),
  setIncludeDiagnostics: (includeDiagnostics) =>
    set((state) => ({
      layout: persistLayout({
        ...state.layout,
        includeDiagnostics,
      }),
    })),
  setIncludeRelatedFiles: (includeRelatedFiles) =>
    set((state) => ({
      layout: persistLayout({
        ...state.layout,
        includeRelatedFiles,
      }),
    })),
  setContextDetail: (contextDetail) =>
    set((state) => ({
      layout: persistLayout({
        ...state.layout,
        contextDetail,
      }),
    })),
  setFollowCurrentFile: (followCurrentFile) =>
    set((state) => ({
      layout: persistLayout({
        ...state.layout,
        followCurrentFile,
      }),
    })),
  setCoachDefaults: (coachDefaults) =>
    set((state) => ({
      layout: persistLayout({
        ...state.layout,
        coachDefaults: {
          ...state.layout.coachDefaults,
          ...coachDefaults,
          workspaceMemoryToggles: coachDefaults.workspaceMemoryToggles
            ? {
                ...state.layout.coachDefaults.workspaceMemoryToggles,
                ...coachDefaults.workspaceMemoryToggles,
              }
            : state.layout.coachDefaults.workspaceMemoryToggles,
        },
      }),
    })),
  setComposerDraft: (composerDraft, requestedScope) =>
    set((state) => {
      const selectedScope = state.layout.composerDraftScope;
      const scope = requestedScope ?? selectedScope;
      const nextLayout: PersistedWorkbenchState = {
        ...state.layout,
        composerDraft: scope === selectedScope ? composerDraft : state.layout.composerDraft,
        composerDrafts: scope
          ? { ...state.layout.composerDrafts, [scope]: composerDraft }
          : state.layout.composerDrafts,
      };
      // Durable before the learner can quit: no debounce window, and nothing
      // left for a page exit that may never run.
      setPersistedState(withPersistedSurfaceScroll(nextLayout));
      return { layout: nextLayout };
    }),
  selectComposerDraftScope: (scope) => set((state) => {
    const layout = switchComposerScope(state.layout, scope);
    return layout === state.layout ? state : { layout: persistLayout(layout) };
  }),
  clearComposerBrowserSource: (scope, id) => set((state) => {
    if (state.layout.composerBrowserSources?.[scope]?.id !== id) return state;
    const sources = { ...state.layout.composerBrowserSources };
    delete sources[scope];
    return { layout: persistLayout({ ...state.layout, composerBrowserSources: sources }) };
  }),
  writeComposerResourceRefs: (scope, ids, mode = "merge") => set((state) => {
    const references = state.layout.composerResourceRefs ?? {};
    const retained = mode === "merge" ? references[scope] ?? [] : [];
    const scoped = [...new Set([...retained, ...ids])].slice(-12);
    return { layout: persistLayout({ ...state.layout, composerResourceRefs: { ...references, [scope]: scoped } }) };
  }),
  setComposerSendPreference: (preference) =>
    set((state) => ({
      layout: persistLayout({ ...state.layout, composerSendPreference: preference }),
    })),
  markDockStaySend: (surface) => set({ dockStaySendSurface: surface, dockReturnNotice: null }),
  clearDockReturnNotice: () => set({ dockReturnNotice: null }),
  startGoal: (goalText) =>
    set((state) => {
      const startedAt = new Date().toISOString();
      if (!inVsCodeWebview()) {
        persistGoalState(state.syncCursor.sessionId, {
          goalMode: true,
          goalText,
          goalPaused: false,
        });
      }
      return {
        goalMode: true,
        goalText,
        goalPaused: false,
        goalStartedAt: startedAt,
      };
    }),
  pauseGoal: () =>
    set((state) => {
      if (!state.goalMode || state.goalPaused) {
        return {};
      }
      if (!inVsCodeWebview()) {
        persistGoalState(state.syncCursor.sessionId, {
          goalMode: state.goalMode,
          goalText: state.goalText,
          goalPaused: true,
        });
      }
      return { goalPaused: true };
    }),
  resumeGoal: () =>
    set((state) => {
      if (!state.goalMode || !state.goalPaused) {
        return {};
      }
      if (!inVsCodeWebview()) {
        persistGoalState(state.syncCursor.sessionId, {
          goalMode: state.goalMode,
          goalText: state.goalText,
          goalPaused: false,
        });
      }
      return {
        goalPaused: false,
      };
    }),
  clearGoal: () =>
    set((state) => {
      if (!inVsCodeWebview()) {
        persistGoalState(state.syncCursor.sessionId, {
          goalMode: false,
          goalText: "",
          goalPaused: false,
        });
      }
      return {
        goalMode: false,
        goalText: "",
        goalPaused: false,
        goalStartedAt: null,
      };
    }),
  restoreGoalForSession: (sessionId) =>
    set((state) => {
      if (inVsCodeWebview()) {
        return {};
      }
      const stored = readGoalState(sessionId);
      if (!stored) {
        if (!state.goalMode && !state.goalText) {
          return {};
        }
        return {
          goalMode: false,
          goalText: "",
          goalPaused: false,
          goalStartedAt: null,
        };
      }
      if (
        state.goalMode &&
        state.goalText === stored.text &&
        state.goalPaused === stored.paused
      ) {
        return {};
      }
      return {
        goalMode: true,
        goalText: stored.text,
        goalPaused: stored.paused,
      };
    }),
  applyServerGoal: (goal) =>
    set((state) => {
      const activeGoal = goal && goal.status !== "completed" ? goal : undefined;
      const paused = activeGoal?.status === "paused";
      const title = activeGoal?.title ?? "";
      const startedAt = activeGoal?.startedAt ?? null;
      if (
        state.goalMode === Boolean(activeGoal) &&
        state.goalText === title &&
        state.goalPaused === paused &&
        state.goalStartedAt === startedAt
      ) {
        return {};
      }
      return {
        goalMode: Boolean(activeGoal),
        goalText: title,
        goalPaused: paused,
        goalStartedAt: startedAt,
      };
    }),
  rememberSurfaceScroll: (key, position) => {
    if (persistedSurfaceScrollPositions[key] === position) {
      return;
    }
    persistedSurfaceScrollPositions[key] = position;
    setPersistedState(withPersistedSurfaceScroll(get().layout));
  },
  setActivityDraft: (key, draft) =>
    set((state) => ({
      layout: persistLayout({
        ...state.layout,
        activityDrafts: { ...state.layout.activityDrafts, [key]: draft },
      }),
    })),
  setOperationMessage: (operationMessage, surface) =>
    set(operationBannerState(operationMessage, surface)),
  patchData: (patch) =>
    set((state) => {
      const nextData = normalizeBootstrapData(mergeBootstrapPatch(state.data, patch));
      const nextStreaming =
        patch.streamingState !== undefined
          ? normalizeWorkbenchStreamingState(nextData.streamingState)
          : state.streaming;
      return {
        data: nextData,
        streaming: nextStreaming,
        ...(patch.streamingState !== undefined
          ? operationBannerState(
              adoptRecoveredStreamingOperationMessage(
                state.layout.composerLanguage,
                nextStreaming,
                state.operationMessage,
                state.streaming,
              ),
            )
          : {}),
      };
    }),
  applyHostMessage: (message, options) => {
    performance.mark("trainer:host-state-message");
    const versionedState = (message.type === "bootstrap" || message.type === "state/patch") ? message.sync : undefined;
    const current = get();
    if (message.scope && current.syncCursor.generation > 0 &&
        (message.scope.generation !== current.syncCursor.generation ||
         message.scope.workspaceId !== current.syncCursor.workspaceId || message.scope.sessionId !== current.syncCursor.sessionId)) return;
    if (message.operation && current.syncCursor.generation > 0 && !operationMatchesWebviewScope(message.operation, current.syncCursor)) return;
    if (message.operation && message.type === "operation/status") {
      const latest = current.latestOperationRequests[webviewOperationTargetKey(message.operation)];
      if (latest && latest !== message.operation.requestId) return;
    }
    if (versionedState) {
      postMessage({ type: "state/ack", payload: { ...versionedState,
        status: "received", appliedRevision: current.syncCursor.revision,
      } });
      const decision = decideWebviewSync(current.syncCursor, versionedState);
      if (decision !== "apply") {
        if (decision === "recover") set({ syncStatus: "recovering" });
        postMessage({ type: "state/ack", payload: { ...versionedState,
          status: decision === "duplicate" ? "duplicate" : "rejected", appliedRevision: current.syncCursor.revision,
        } });
        return;
      }
    } else if ((message.type === "bootstrap" || message.type === "state/patch") &&
        current.syncCursor.generation > 0 && inVsCodeWebview()) {
      // Legacy fixtures never enter the production versioned transport.
      return;
    }
    if (message.type === "ui/coachDraftPrefill") {
      // Browser-captured draft: prefill only, never auto-send, and never
      // disturb an unrelated status banner (same contract as ui/coachPrompt).
      // The host retries until it gets the applied receipt, so a delivery for
      // a draft id that is already in the composer is a no-op — except that
      // it still confirms delivery again.
      const draft = sanitizeVisibleText(message.text).trim();
      const workspaceId = current.syncCursor.workspaceId || current.data.memory.workspace?.workspaceId;
      if (message.workspaceId && message.workspaceId !== workspaceId) return;
      const draftId = typeof message.draftId === "string" ? message.draftId.trim() : "";
      const appliedDraftIds = current.layout.appliedDraftIds ?? [];
      const alreadyApplied = Boolean(draftId) && appliedDraftIds.includes(draftId);
      if (draft && !alreadyApplied) {
        const currentView = current.layout.activeView;
        const targetView = !message.source || currentView === "settings" ? "coach"
          : currentView === "training" || currentView === "progress" ? "plan" : currentView;
        liveActiveView = targetView;
        set((state) => {
          const targetScope = composerDockDraftScope(targetView, composerSessionKeyFor(state.data));
          const previousScope = state.layout.composerDraftScope;
          const drafts = previousScope
            ? { ...state.layout.composerDrafts, [previousScope]: state.layout.composerDraft }
            : { ...(state.layout.composerDrafts ?? {}) };
          const existingDraft = String(drafts[targetScope] ?? "").trim();
          // A browser selection must never destroy words the learner already
          // typed. Keep both, with the selection after the existing draft; a
          // retry of the same selection is idempotent.
          const nextDraft =
            existingDraft && !existingDraft.includes(draft)
              ? `${existingDraft}\n\n${draft}`
              : existingDraft || draft;
          drafts[targetScope] = nextDraft;
          return {
            layout: persistLayout({
              ...state.layout,
              activeView: targetView,
              ...(!message.source ? { learningDrawerOpen: false } : {}),
              composerDraftScope: targetScope,
              composerDrafts: drafts,
              composerDraft: nextDraft,
              ...(message.source && draftId ? { composerBrowserSources: {
                ...state.layout.composerBrowserSources,
                [targetScope]: { ...message.source, id: draftId, prefill: draft },
              } } : {}),
              ...(draftId
                ? {
                    appliedDraftIds: [...(state.layout.appliedDraftIds ?? []), draftId].slice(
                      -COACH_DRAFT_APPLIED_LIMIT,
                    ),
                  }
                : {}),
            }),
          };
        });
      }
      if (draftId) {
        // Confirm delivery only after the prefill reached the composer: the
        // host turns this receipt into the sidecar queue acknowledgement.
        postMessage({ type: "ui/coachDraftPrefillApplied", payload: { draftId } });
      }
      return;
    }
    set((state) => {
      if (message.type === "operation/lifecycle") {
        const { identity, phase } = message.payload;
        if (!operationMatchesWebviewScope(identity, state.syncCursor)) return {};
        const previous = state.operations[identity.requestId];
        if (previous && (!["pending", "running"].includes(previous.phase) || previous.phase === "running" && phase === "pending")) return {};
        const entries = Object.entries(state.operations).slice(-127);
        const clearPendingOptimisticStream =
          state.streaming.isStreaming &&
          !state.streaming.streamMessageId &&
          (identity.commandId === trainerCommands.sendStreamMessage ||
            identity.commandId === trainerCommands.sendMessage) &&
          (phase === "failed" ||
            phase === "cancelled" ||
            phase === "interrupted" ||
            (identity.commandId === trainerCommands.sendMessage && phase === "succeeded"));
        return { operations: { ...Object.fromEntries(entries), [identity.requestId]: { identity, phase } },
          latestOperationRequests: phase === "pending" ? { ...Object.fromEntries(Object.entries(state.latestOperationRequests).slice(-127)),
            [webviewOperationTargetKey(identity)]: identity.requestId } : state.latestOperationRequests,
          ...(clearPendingOptimisticStream ? { streaming: freshStreamingState() } : {}),
        };
      }
      if (message.type === "state/syncStatus") {
        return message.payload.generation >= state.syncCursor.generation ? { syncStatus: message.payload.status } : {};
      }
      if (message.type === "bootstrap") {
        const nextData = normalizeBootstrapData(message.payload as WorkbenchBootstrapInput);
        const runtimeDataChanged = nextData.runtimeDataGeneration !== state.data.runtimeDataGeneration;
        const previousWorkspaceId = state.data.memory.workspace?.workspaceId;
        const incomingWorkspaceId = nextData.memory.workspace?.workspaceId;
        const effectiveWorkspaceId = incomingWorkspaceId ?? previousWorkspaceId;
        const scopedPendingComposerLanguage = runtimeDataChanged || workspaceIdentityChanged(
          effectiveWorkspaceId,
          previousWorkspaceId,
        )
          ? undefined
          : state.pendingComposerLanguage;
        const nextLayout = syncLayoutFromBootstrap(
          state.layout,
          nextData,
          runtimeDataChanged ? undefined : previousWorkspaceId,
          scopedPendingComposerLanguage,
        );
        const nextPendingComposerLanguage = reconcilePendingComposerLanguage(
          scopedPendingComposerLanguage,
          nextData.memory.workspace?.responseLanguage,
        );
        const restoredNextHop =
          state.trainingRestoreContext?.target === "next_hop"
            ? state.data.workspaceTrainingState?.latestTrainingNextHop
            : undefined;
        const restoredTargetId = restoredNextHop?.targetId ?? restoredNextHop?.candidateId;
        const incomingTrainingState = nextData.workspaceTrainingState;
        // Practice lives in Chat + the learning drawer now. A legacy training
        // route is normalized before this point, so accept both shapes.
        const practiceSurfaceActive =
          nextLayout.activeView === "training" ||
          (nextLayout.activeView === "coach" &&
            nextLayout.learningDrawerOpen === true &&
            nextLayout.learningSection === "practice");
        const shouldPreserveRestoredNextHop = Boolean(
          !runtimeDataChanged && practiceSurfaceActive &&
            restoredNextHop &&
            !incomingTrainingState?.latestTrainingNextHop &&
            (!incomingTrainingState?.selectedCardId ||
              !restoredTargetId ||
              incomingTrainingState.selectedCardId === restoredTargetId),
        );
        const resolvedData = shouldPreserveRestoredNextHop
          ? normalizeBootstrapData({
              ...nextData,
              workspaceTrainingState: {
                ...(incomingTrainingState ?? {}),
                latestTrainingNextHop: restoredNextHop,
                selectedCardId:
                  restoredTargetId ??
                  incomingTrainingState?.selectedCardId ??
                  state.data.workspaceTrainingState?.selectedCardId,
                selectedCardType:
                  restoredNextHop?.cardType ??
                  incomingTrainingState?.selectedCardType ??
                  state.data.workspaceTrainingState?.selectedCardType,
                selectedCardTitle:
                  restoredNextHop?.cardTitle ??
                  restoredNextHop?.title ??
                  incomingTrainingState?.selectedCardTitle ??
                  state.data.workspaceTrainingState?.selectedCardTitle,
                selectedCardStatus:
                  incomingTrainingState?.selectedCardStatus ??
                  state.data.workspaceTrainingState?.selectedCardStatus,
              },
            })
          : nextData;
        const incomingStreaming = normalizeWorkbenchStreamingState(resolvedData.streamingState);
        const bootstrapWorkspaceChanged =
          runtimeDataChanged ||
          workspaceIdentityChanged(effectiveWorkspaceId, previousWorkspaceId) ||
          Boolean(
            versionedState &&
              state.syncCursor.workspaceId &&
              versionedState.workspaceId !== state.syncCursor.workspaceId,
          );
        const bootstrapSessionChanged = versionedState
          ? Boolean(state.syncCursor.sessionId && versionedState.sessionId !== state.syncCursor.sessionId)
          : Boolean(!state.streaming.isStreaming && state.data.sessionLabel && resolvedData.sessionLabel &&
              state.data.sessionLabel !== resolvedData.sessionLabel);
        // Never wipe live streaming state on a same-workspace, same-session
        // generation bump; only an actual workspace/session scope switch resets it.
        const streamScopeChanged = bootstrapWorkspaceChanged || bootstrapSessionChanged;
        const nextStreaming: StreamingState = resolvePatchedStreamingState({
          prevStreaming: state.streaming,
          incomingStreaming,
          prevConversation: state.data.conversation,
          nextConversation: resolvedData.conversation,
          streamScopeChanged,
        });
        return {
          data: resolvedData,
          layout: nextLayout,
          pendingComposerLanguage: nextPendingComposerLanguage,
          streaming: nextStreaming,
          // A full bootstrap replaces session state; stage materials follow the host truth.
          stageMaterials: resolvedData.stageMaterials ?? {},
          stageMaterialGenerating: {},
          resourceRestoreContext: runtimeDataChanged ? undefined : state.resourceRestoreContext,
          trainingRestoreContext: runtimeDataChanged ? undefined : state.trainingRestoreContext,
          trainingReviewQueueRequested: runtimeDataChanged ? false : state.trainingReviewQueueRequested,
          ...(runtimeDataChanged
            ? operationBannerState(undefined)
            : operationBannerState(
                adoptRecoveredStreamingOperationMessage(
                  nextLayout.composerLanguage,
                  nextStreaming,
                  state.operationMessage,
                  state.streaming,
                ),
              )),
          latestOperationRequests: versionedState && versionedState.generation !== state.syncCursor.generation ? {} : state.latestOperationRequests,
          operations: versionedState && versionedState.generation !== state.syncCursor.generation ? {} : state.operations,
          syncCursor: versionedState ? appliedWebviewSyncCursor(versionedState) : state.syncCursor,
          syncStatus: "current" as const,
          hasReceivedHostState: true,
        };
      }

      if (message.type === "state/patch") {
        const nextData = normalizeBootstrapData(
          mergeBootstrapPatch(state.data, message.payload as WorkbenchBootstrapInput),
        );
        const previousWorkspaceId = state.data.memory.workspace?.workspaceId;
        const incomingWorkspaceId = nextData.memory.workspace?.workspaceId;
        const effectiveWorkspaceId = incomingWorkspaceId ?? previousWorkspaceId;
        const previousEpoch = state.data.workspaceProjection?.workspaceEpoch ?? 0;
        const incomingEpoch = nextData.workspaceProjection?.workspaceEpoch ?? previousEpoch;
        const workspaceEpochBumped = Boolean(
          nextData.workspaceProjection &&
            state.data.workspaceProjection &&
            incomingEpoch > previousEpoch,
        );
        const workspaceChanged =
          workspaceIdentityChanged(effectiveWorkspaceId, previousWorkspaceId) || workspaceEpochBumped;
        const scopedPendingComposerLanguage = workspaceChanged
          ? undefined
          : state.pendingComposerLanguage;
        const nextLayout = syncLayoutFromBootstrap(
          state.layout,
          nextData,
          previousWorkspaceId,
          scopedPendingComposerLanguage,
        );
        const nextPendingComposerLanguage = reconcilePendingComposerLanguage(
          scopedPendingComposerLanguage,
          nextData.memory.workspace?.responseLanguage,
        );
        // Stream events can finish between host snapshots. An unrelated patch
        // must not restore the older in-flight state from the last snapshot,
        // and a background idle snapshot must not wipe an optimistic pending
        // turn before the host emits stream/start.
        const incomingStreaming =
          message.payload.streamingState !== undefined
            ? normalizeWorkbenchStreamingState(message.payload.streamingState)
            : undefined;
        const patchWorkspaceChanged =
          workspaceChanged ||
          Boolean(
            versionedState &&
              state.syncCursor.workspaceId &&
              versionedState.workspaceId !== state.syncCursor.workspaceId,
          );
        const patchSessionChanged = versionedState
          ? Boolean(state.syncCursor.sessionId && versionedState.sessionId !== state.syncCursor.sessionId)
          : Boolean(!state.streaming.isStreaming && state.data.sessionLabel && nextData.sessionLabel &&
              state.data.sessionLabel !== nextData.sessionLabel);
        // Never wipe live streaming state just because generation bumped on the
        // same workspaceId and same sessionId.
        const streamScopeChanged = patchWorkspaceChanged || patchSessionChanged;
        const nextStreaming: StreamingState = resolvePatchedStreamingState({
          prevStreaming: state.streaming,
          incomingStreaming,
          prevConversation: state.data.conversation,
          nextConversation: nextData.conversation,
          streamScopeChanged,
          resetOnWorkspaceChange: patchWorkspaceChanged,
        });
        const patchedStageMaterials = message.payload.stageMaterials;
        const stageScopeChanged = workspaceChanged || nextData.plan.id !== state.data.plan.id;
        return {
          data: nextData,
          layout: nextLayout,
          pendingComposerLanguage: nextPendingComposerLanguage,
          streaming: nextStreaming,
          stageMaterials: stageScopeChanged ? patchedStageMaterials ?? {}
            : patchedStageMaterials ?? state.stageMaterials,
          stageMaterialGenerating: stageScopeChanged ? {} : state.stageMaterialGenerating,
          // §四十四: the recovered streaming notice goes through the same atomic
          // channel as every other banner write (message + surface together).
          ...operationBannerState(
            adoptRecoveredStreamingOperationMessage(
              nextLayout.composerLanguage,
              nextStreaming,
              state.operationMessage,
              state.streaming,
            ),
          ),
          latestOperationRequests: versionedState && versionedState.generation !== state.syncCursor.generation ? {} : state.latestOperationRequests,
          operations: versionedState && versionedState.generation !== state.syncCursor.generation ? {} : state.operations,
          // A patch that bumps workspace epoch or selects a different card
          // retires stale restore intents.
          resourceRestoreContext: workspaceEpochBumped ? undefined : state.resourceRestoreContext,
          trainingRestoreContext:
            workspaceEpochBumped ||
            (state.trainingRestoreContext &&
              nextData.workspaceTrainingState?.selectedCardId !== state.data.workspaceTrainingState?.selectedCardId)
              ? undefined
              : state.trainingRestoreContext,
          syncCursor: versionedState ? appliedWebviewSyncCursor(versionedState) : state.syncCursor,
          syncStatus: "current" as const,
          hasReceivedHostState: true,
        };
      }

      if (message.type === "stageMaterials/settled") {
        if (message.payload.workspaceId !== state.data.memory.workspace?.workspaceId
          || message.payload.planId !== state.data.plan.id) return {};
        return { stageMaterialGenerating: clearStageMaterialGenerating(
          state.stageMaterialGenerating, new Set([message.payload.stageId]),
        ) };
      }

      if (message.type === "stream/start") {
        if (
          state.streaming.isStreaming &&
          state.streaming.streamMessageId &&
          state.streaming.streamMessageId !== message.payload.messageId
        ) {
          return {};
        }
        // If an optimistic stream already adopted this messageId via an early
        // stream/reasoning or stream/stage event, preserve the buffered progress.
        if (
          state.streaming.isStreaming &&
          state.streaming.streamMessageId === message.payload.messageId
        ) {
          return {
            streaming: {
              ...state.streaming,
              liveStageKind:
                state.streaming.liveStageKind === "starting"
                  ? "prepare"
                  : state.streaming.liveStageKind,
              reliabilityPhase: state.streaming.reliabilityPhase ?? "pending",
            },
            ...operationBannerState(undefined),
          };
        }
        return {
          streaming: {
            ...freshStreamingState(),
            isStreaming: true,
            streamMessageId: message.payload.messageId,
            previousAssistantId: state.streaming.isStreaming && state.streaming.previousAssistantId !== undefined
              ? state.streaming.previousAssistantId : lastTranscriptAssistant(state.data.conversation)?.id ?? null,
            reliabilityPhase: "pending",
          },
          ...operationBannerState(undefined),
        };
      }

      const rawStreamMessage = message as { type: string; payload?: Record<string, unknown> };
      if (rawStreamMessage.type === "stream/reasoning") {
        const payload = rawStreamMessage.payload ?? {};
        const messageId = typeof payload.messageId === "string" ? payload.messageId : undefined;
        if (!isCurrentStreamEvent(state.streaming, messageId)) {
          return {};
        }
        const adoptedMessageId =
          state.streaming.streamMessageId ?? (messageId?.trim() ? messageId : undefined);
        const nextStreaming = applyStreamReasoningToSlice(state.streaming, payload, adoptedMessageId);
        return nextStreaming ? { streaming: nextStreaming } : {};
      }

      if (rawStreamMessage.type === "stream/process_note") {
        const payload = rawStreamMessage.payload ?? {};
        const messageId = typeof payload.messageId === "string" ? payload.messageId : undefined;
        if (!isCurrentStreamEvent(state.streaming, messageId)) {
          return {};
        }
        const adoptedMessageId =
          state.streaming.streamMessageId ?? (messageId?.trim() ? messageId : undefined);
        const nextStreaming = applyStreamProcessNoteToSlice(state.streaming, payload, adoptedMessageId);
        return nextStreaming ? { streaming: nextStreaming } : {};
      }

      if (message.type === "stream/chunk") {
        if (!isCurrentStreamEvent(state.streaming, message.payload.messageId)) {
          return {};
        }
        const adoptedMessageId =
          state.streaming.streamMessageId ??
          (message.payload.messageId?.trim() ? message.payload.messageId : undefined);
        const hadVisibleBody = state.streaming.streamedContent.trim().length > 0;
        const safeContent = appendSafeStreamContent(state.streaming, message.payload.chunk);
        const nowHasVisibleBody = safeContent.streamedContent.trim().length > 0;
        const settledReasoningDurationMs =
          !hadVisibleBody && nowHasVisibleBody && state.streaming.reasoningStartedAt !== undefined
            ? Math.max(
                state.streaming.reasoningDurationMs ?? 0,
                Date.now() - state.streaming.reasoningStartedAt,
              )
            : state.streaming.reasoningDurationMs;
        const hasNewEncodingIssue = Boolean(
          safeContent.hasRejectedVisibleContent && !state.streaming.hasRejectedVisibleContent,
        );
        const recoveryMessage = hasNewEncodingIssue
          ? streamEncodingRecoveryText(state.layout.composerLanguage)
          : undefined;
        const nextLiveStageKind =
          !hadVisibleBody &&
          nowHasVisibleBody &&
          (!state.streaming.liveStageKind || state.streaming.liveStageKind === "starting" || state.streaming.liveStageKind === "prepare" || state.streaming.liveStageKind === "think" || state.streaming.liveStageKind === "reason")
            ? "finalize"
            : state.streaming.liveStageKind;
        return {
          streaming: {
            ...state.streaming,
            ...(adoptedMessageId ? { streamMessageId: adoptedMessageId } : {}),
            ...safeContent,
            liveStageKind: nextLiveStageKind,
            reasoningDurationMs: settledReasoningDurationMs,
            streamError: recoveryMessage ?? state.streaming.streamError,
          },
          ...(recoveryMessage
            ? operationBannerState({ tone: "error", message: recoveryMessage })
            : { operationMessage: state.operationMessage, operationMessageSurface: state.operationMessageSurface }),
        };
      }

      if (message.type === "stream/tool_call") {
        if (!isCurrentStreamEvent(state.streaming, message.payload.messageId)) {
          return {};
        }
        const adoptedMessageId =
          state.streaming.streamMessageId ??
          (message.payload.messageId?.trim() ? message.payload.messageId : undefined);
        const safeToolName =
          sanitizeVisibleText(message.payload.name).trim() ||
          appUiCopy(state.layout.composerLanguage, "工具操作");
        const parsedArgs = parseToolCallArguments(message.payload.arguments);
        const safeArgs = parsedArgs ? sanitizeVisibleData(parsedArgs) : undefined;
        const next = upsertTrainerToolActivity(state.streaming.agentActivity, {
          id: message.payload.id,
          name: safeToolName,
          status: "running",
          args: safeArgs,
          step: message.payload.step,
          startedAt: Date.now(),
        });
        return {
          streaming: {
            ...state.streaming,
            ...(adoptedMessageId ? { streamMessageId: adoptedMessageId } : {}),
            agentActivity: next,
            liveStageKind: trainerStageKindForTool(safeToolName, safeArgs),
          },
        };
      }

      if (message.type === "stream/tool_result") {
        if (!isCurrentStreamEvent(state.streaming, message.payload.messageId)) {
          return {};
        }
        const adoptedMessageId =
          state.streaming.streamMessageId ??
          (message.payload.messageId?.trim() ? message.payload.messageId : undefined);
        const safeToolName =
          sanitizeVisibleText(message.payload.name).trim() ||
          appUiCopy(state.layout.composerLanguage, "工具操作");
        const existingActivity = state.streaming.agentActivity.find((item) => item.id === message.payload.id);
        const resolvedDurationMs =
          asNonNegativeInt(message.payload.durationMs) ??
          (existingActivity?.startedAt !== undefined
            ? Math.max(0, Date.now() - existingActivity.startedAt)
            : undefined);
        const next = upsertTrainerToolActivity(state.streaming.agentActivity, {
          id: message.payload.id,
          name: safeToolName,
          // A step the turn was not allowed to run is not a failure to retry.
          status: message.payload.ok
            ? "succeeded"
            : toolResultWasSkipped(message.payload.result)
              ? "skipped"
              : "failed",
          result: sanitizeVisibleData(message.payload.result),
          step: message.payload.step,
          ...(resolvedDurationMs !== undefined ? { durationMs: resolvedDurationMs } : {}),
        });
        const hasRemainingRunning = next.some((activity) => activity.status === "running");
        return {
          streaming: {
            ...state.streaming,
            ...(adoptedMessageId ? { streamMessageId: adoptedMessageId } : {}),
            agentActivity: next,
            ...(!hasRemainingRunning ? { liveStageKind: "finalize" } : {}),
          },
        };
      }

      if (message.type === "stream/step") {
        if (!isCurrentStreamEvent(state.streaming, message.payload.messageId)) {
          return {};
        }
        const adoptedMessageId =
          state.streaming.streamMessageId ??
          (message.payload.messageId?.trim() ? message.payload.messageId : undefined);
        return {
          streaming: {
            ...state.streaming,
            ...(adoptedMessageId ? { streamMessageId: adoptedMessageId } : {}),
            agentStep: message.payload.index,
          },
        };
      }

      if (message.type === "stream/stage") {
        if (!isCurrentStreamEvent(state.streaming, message.payload.messageId)) {
          return {};
        }
        const adoptedMessageId =
          state.streaming.streamMessageId ??
          (message.payload.messageId?.trim() ? message.payload.messageId : undefined);
        const liveStageKind = message.payload.toolName
          ? trainerStageKindForTool(message.payload.toolName)
          : (message.payload.kind ?? state.streaming.liveStageKind);
        return {
          streaming: {
            ...state.streaming,
            ...(adoptedMessageId ? { streamMessageId: adoptedMessageId } : {}),
            liveStageKind,
            ...(message.payload.agentic ? { agentic: true } : {}),
          },
        };
      }

      if (message.type === "resourceOrganization/pending") {
        return {
          resourceOrganizationPending: message.payload.pending
            ? {
                pending: true as const,
                operationCount:
                  typeof message.payload.operationCount === "number"
                    ? message.payload.operationCount
                    : undefined,
              }
            : undefined,
        };
      }

      if (message.type === "stream/complete") {
        // Apply complete through isStreaming for the current streamMessageId —
        // owner/waiter first complete must reach pending→acked even while the
        // streaming flag is still true. Stale other messageIds stay ignored.
        if (!isCurrentStreamEvent(state.streaming, message.payload.messageId)) {
          return {};
        }
        // Owner already applied this streamMessageId — ignore waiter/replay duplicate complete.
        // Track applied completion explicitly so a preceding host `syncState()`
        // (which sets isStreaming=false, reliabilityPhase="acked") never drops
        // the authoritative `stream/complete` metadata (tokens, summary, nextStep,
        // dockReturnNotice, nextStepRequiresConfirmation).
        const resolvedCompleteMessageId =
          message.payload.messageId ?? state.streaming.streamMessageId;
        if (
          resolvedCompleteMessageId &&
          state.streaming.completionAppliedMessageId === resolvedCompleteMessageId
        ) {
          return {};
        }
        const language = state.layout.composerLanguage;
        const hadEncodingIssue = Boolean(state.streaming.hasRejectedVisibleContent);
        const completedContent = finishSafeStreamContent(state.streaming);
        const summary = visibleCompletionText(message.payload.summary);
        const nextStep = visibleCompletionText(message.payload.nextStep);
        const stopReason = visibleCompletionText(message.payload.stopReason);
        const toolCount =
          typeof message.payload.toolCount === "number"
            ? message.payload.toolCount
            : state.streaming.agentActivity.length > 0
              ? state.streaming.agentActivity.length
              : undefined;
        const rawCompletePayload = message.payload as unknown as Record<string, unknown>;
        const completeTokenUsage = normalizeLatestTokenUsageLocal(
          rawCompletePayload.latestTokenUsage ?? rawCompletePayload.latest_token_usage,
        );
        const completeMemoryUpdates = normalizeTurnMemoryUpdatesLocal(
          rawCompletePayload.memoryUpdates ?? rawCompletePayload.memory_updates,
        );
        const completeReasoningDurationMs =
          asNonNegativeInt(
            rawCompletePayload.reasoningDurationMs ?? rawCompletePayload.reasoning_duration_ms,
          ) ??
          state.streaming.reasoningDurationMs ??
          (state.streaming.reasoningStartedAt !== undefined
            ? Math.max(0, Date.now() - state.streaming.reasoningStartedAt)
            : undefined);
        const nextStreaming: StreamingState = {
          ...state.streaming,
          ...completedContent,
          isStreaming: false,
          reasoningDurationMs: completeReasoningDurationMs,
          latestMemoryUpdates: completeMemoryUpdates,
          latestMemoryUpdatesMessageId: completeMemoryUpdates ? resolvedCompleteMessageId : undefined,
          completionAppliedMessageId: resolvedCompleteMessageId,
          completionSummary: summary,
          completionNextStep: nextStep,
          completionNextStepRequiresConfirmation:
            message.payload.nextStepRequiresConfirmation === true ? true : undefined,
          completionTruncated: message.payload.truncated === true ? true : undefined,
          completionStopReason: stopReason,
          toolCount,
          agentic: message.payload.agentic,
          streamError: hadEncodingIssue
            ? streamEncodingRecoveryText(language)
            : state.streaming.streamError,
          reliabilityPhase:
            normalizeOperationReliabilityPhase(message.payload.reliabilityPhase) ?? "acked",
          reliabilityOutcome:
            normalizeOperationReliabilityOutcome(message.payload.reliabilityOutcome) ??
            (hadEncodingIssue ? "failure" : "success"),
        };
        // §3.7 red line 5 (stay mode): the completed stay-mode send raises the
        // returnToSurface notice in the same synchronous batch that ends the
        // stream — render-time transition detection would miss batched
        // completions (fixture streams and fast real streams alike).
        const dockStaySurface = state.dockStaySendSurface;
        const dockNoticePatch =
          dockStaySurface && nextStreaming.completionStopReason !== "cancelled"
            ? { dockReturnNotice: dockStaySurface, dockStaySendSurface: null }
            : dockStaySurface
              ? { dockStaySendSurface: null }
              : {};
        return {
          ...(completeTokenUsage
            ? {
                data: {
                  ...state.data,
                  latestTokenUsage: completeTokenUsage,
                },
              }
            : {}),
          streaming: nextStreaming,
          ...dockNoticePatch,
          ...operationBannerState(
            hadEncodingIssue
              ? {
                  tone: "error",
                  message: streamEncodingRecoveryText(language),
                }
              : deriveTrainerStreamingOperationMessage(language, nextStreaming, {
                  completionTokens: message.payload.tokens,
                }),
          ),
        };
      }

      if (message.type === "stream/error") {
        if (!isCurrentStreamEvent(state.streaming, message.payload.messageId)) {
          return {};
        }
        const language = state.layout.composerLanguage;
        const nextStreaming = {
          ...state.streaming,
          isStreaming: false,
          pendingVisibleContent: undefined,
          streamError: sanitizeErrorSurfaceText(
            sanitizeVisibleText(message.payload.error, unreadableVisibleText(language)),
            language,
          ),
          reliabilityPhase:
            normalizeOperationReliabilityPhase(message.payload.reliabilityPhase) ?? "acked",
          reliabilityOutcome:
            normalizeOperationReliabilityOutcome(message.payload.reliabilityOutcome) ?? "failure",
        };
        return {
          streaming: nextStreaming,
          // §3.7 stay mode: a failed stream delivers no answer — drop the
          // pending dock marker without raising the returnToSurface notice.
          dockStaySendSurface: null,
          ...operationBannerState(
            deriveTrainerStreamingOperationMessage(language, nextStreaming, {
              errorCategory: message.payload.category,
            }),
          ),
        };
      }

      if (message.type === "stream/cancelled") {
        if (!isCurrentStreamEvent(state.streaming, message.payload.messageId)) {
          return {};
        }
        const flushedContent = finishSafeStreamContent(state.streaming);
        const incomingPartial = sanitizeVisibleText(message.payload.partialContent ?? "");
        const preservedContent =
          flushedContent.streamedContent.length >= incomingPartial.length
            ? flushedContent.streamedContent
            : incomingPartial;
        const cancelledMessage = appUiCopy(
          state.layout.composerLanguage,
          "已取消本轮回复，已保留已生成内容。",
        );
        return {
          streaming: {
            ...state.streaming,
            ...flushedContent,
            streamedContent: preservedContent,
            isStreaming: false,
            pendingVisibleContent: undefined,
            streamError: undefined,
            completionStopReason: "cancelled",
            // Fail-closed: authoritative ack is failure, not silent success. Draft untouched.
            reliabilityPhase: "acked",
            reliabilityOutcome: "failure",
          },
          // §3.7 stay mode: a cancelled stream delivers no answer — drop the
          // pending dock marker without raising the returnToSurface notice.
          dockStaySendSurface: null,
          ...operationBannerState({
            tone: "info",
            message: cancelledMessage,
          }),
        };
      }

      if (message.type === "operation/status") {
        const reliabilityPhase = mapStreamStatusToReliabilityPhase(message.payload.phase);
        const streamScopedStatus = message.payload.surface === "stream";
        const clearPendingOptimisticStream = Boolean(
          message.payload.tone === "error" &&
          state.streaming.isStreaming &&
          !state.streaming.streamMessageId,
        );
        return {
          streaming: clearPendingOptimisticStream
            ? freshStreamingState()
            : reliabilityPhase
              ? {
                  ...state.streaming,
                  reliabilityPhase,
                  reliabilityOutcome:
                    reliabilityPhase === "failed"
                      ? "failure"
                      : reliabilityPhase === "cancelled"
                        ? "cancelled"
                        : state.streaming.reliabilityOutcome,
                }
              : state.streaming,
          ...operationBannerState(
            streamScopedStatus && message.payload.tone !== "error"
              ? undefined
              : {
                  ...message.payload,
                  message: sanitizeErrorSurfaceText(
                    sanitizeVisibleText(
                      message.payload.message,
                      unreadableVisibleText(state.layout.composerLanguage),
                    ),
                    state.layout.composerLanguage,
                  ),
                },
            // The caller derived the scope from the RAW message (sanitization
            // rewrites markers); fall back to marker detection on the text.
            options?.operationSurface,
          ),
        };
      }

      if (message.type === "ui/restoreView") {
        const payload = sanitizeVisibleData(message.payload);
        const rawRequestedView =
          payload.activeView === "practice"
            ? "training"
            : typeof payload.activeView === "string"
              ? payload.activeView
              : state.layout.activeView;
        const requestedSection = normalizeLearningSection(rawRequestedView);
        const requestedView = normalizeSidebarView(rawRequestedView);
        const restoredNextHop = payload.latestTrainingNextHop;
        const restoredTrainingState =
          rawRequestedView === "training"
            ? {
                ...state.data.workspaceTrainingState,
                latestTrainingSubmode:
                  payload.trainingSubmode ??
                  state.data.workspaceTrainingState?.latestTrainingSubmode,
                latestLearningFocusArea:
                  payload.focusArea ??
                  state.data.workspaceTrainingState?.latestLearningFocusArea,
                latestTrainingNextHop:
                  restoredNextHop ?? state.data.workspaceTrainingState?.latestTrainingNextHop,
                selectedCardId:
                  restoredNextHop?.targetId ?? state.data.workspaceTrainingState?.selectedCardId,
                selectedCardType:
                  restoredNextHop?.cardType ??
                  state.data.workspaceTrainingState?.selectedCardType ??
                  "practice",
                selectedCardTitle:
                  restoredNextHop?.cardTitle ??
                  restoredNextHop?.title ??
                  state.data.workspaceTrainingState?.selectedCardTitle,
                selectedCardStatus:
                  state.data.workspaceTrainingState?.selectedCardStatus ?? "active",
              }
            : state.data.workspaceTrainingState;
        const trainingRestoreContext =
          rawRequestedView === "training" &&
          (payload.trainingRestoreTarget || restoredNextHop)
            ? {
                target:
                  payload.trainingRestoreTarget ??
                  (restoredNextHop ? "next_hop" : undefined),
              }
            : undefined;
        const resourceRestoreContext =
          requestedView === "resources" && payload.resourceSurface === "detail"
            ? {
                surface: "detail" as const,
                resourceId: payload.resourceDetailId ?? payload.resourceId,
                focusArea: payload.focusArea,
                summary: payload.latestSummary,
              }
            : requestedView === "resources" && payload.resourceSurface === "sandbox"
              ? {
                  surface: "sandbox" as const,
                  focusArea: payload.focusArea,
                  sandboxPath: payload.sandboxPath,
                  previewPath: payload.previewPath,
                  summary: payload.latestSummary,
                }
              : undefined;
        liveActiveView = requestedView as ActiveWorkbenchView;
        return {
          data:
            restoredTrainingState === state.data.workspaceTrainingState
              ? state.data
              : normalizeBootstrapData({
                  ...state.data,
                  workspaceTrainingState: restoredTrainingState,
                }),
          resourceRestoreContext:
            requestedView === "resources" ? resourceRestoreContext : state.resourceRestoreContext,
          trainingRestoreContext:
            rawRequestedView === "training" ? trainingRestoreContext : state.trainingRestoreContext,
          layout: persistLayout({
            ...state.layout,
            activeView: requestedView,
            // A legacy learning route opens the drawer instead of a surface.
            learningDrawerOpen: requestedSection ? true : false,
            learningSection: requestedSection ?? state.layout.learningSection ?? "goal",
            // restoreView IS an authoritative view move (ui/restoreView).
            // Keep liveActiveView in sync so later stale layout persists do
            // not flip the learner back (T-0024).
          }),
          // A deep link may name the practice to continue with.
          requestedTrainingCardId:
            typeof payload.trainingCardId === "string" && payload.trainingCardId.trim()
              ? payload.trainingCardId.trim()
              : null,
        };
      }

      if (message.type === "ui/coachPrompt") {
        const draft = sanitizeVisibleText(message.payload.draft).trim();
        if (!draft) {
          return {};
        }
        liveActiveView = "coach"; // authoritative move (T-0038)
        const coachScope = composerDockDraftScope(
          "coach",
          `${state.data.memory.workspace?.resourceSandbox?.effectivePath
            ?? state.data.memory.workspace?.workspaceId
            ?? state.data.workspaceName}\u0000${state.data.sessionLabel}`,
        );
        if (message.payload.submit === true) {
          // An editor command asks its own question directly without
          // overwriting whatever unsent draft the learner has in the composer.
          return {
            layout: persistLayout({
              ...switchComposerScope(state.layout, coachScope),
              activeView: "coach",
              learningDrawerOpen: false,
            }),
          };
        }
        const previousScope = state.layout.composerDraftScope;
        const drafts = previousScope
          ? { ...state.layout.composerDrafts, [previousScope]: state.layout.composerDraft }
          : { ...(state.layout.composerDrafts ?? {}) };
        drafts[coachScope] = draft;
        return {
          layout: persistLayout({
            ...state.layout,
            activeView: "coach",
            learningDrawerOpen: false,
            composerDraftScope: coachScope,
            composerDrafts: drafts,
            composerDraft: draft,
          }),
        };
      }

      if (message.type === "ui/pageContext") {
        const selection = message.payload.selection?.trim() || undefined;
        const nextTitle =
          typeof message.payload.title === "string"
            ? message.payload.title.trim() || undefined
            : state.pageContext?.title;
        const nextUrl =
          typeof message.payload.url === "string"
            ? message.payload.url.trim() || undefined
            : state.pageContext?.url;
        return {
          pageContext: {
            ...(state.pageContext ?? { includePage: false }),
            selection,
            ...(typeof message.payload.includePage === "boolean"
              ? { includePage: message.payload.includePage }
              : {}),
            title: nextTitle,
            url: nextUrl,
          },
        };
      }

      if (message.type === "stream/steerRejected") {
        const text = message.payload.text.trim();
        if (!text) {
          return {};
        }
        return { rejectedSteers: [...state.rejectedSteers, text] };
      }

      if (message.type === "ui/sessionForked") {
        const { sessionId, parentSessionId, anchorMessageId } = message.payload;
        return {
          branchDraft: null,
          branchLinks: {
            ...state.branchLinks,
            [sessionId]: { parentSessionId, ...(anchorMessageId ? { anchorMessageId } : {}) },
          },
        };
      }

      if (message.type === "ui/sidePanelProjects") {
        // Status updates arrive without a window list; the last list stands
        // until the learner opens the chip again.
        return {
          sidePanelProjects: {
            ...message.payload,
            projects: message.payload.projects ?? state.sidePanelProjects?.projects,
          },
        };
      }

      if (message.type === "ui/openReviewQueue") {
        // The store action sets the queue flag and moves to the coach view.
        get().openTrainingReviewQueue();
        return {};
      }

      if (message.type === "ui/openResource") {
        // Deep link landing point: open Library and focus the resource. A
        // resource that no longer exists is reported honestly instead of
        // opening an empty reader.
        const resourceId = String(message.resourceId ?? "").trim();
        if (!resourceId) {
          return {};
        }
        const exists = state.data.resources.some((resource) => resource.id === resourceId);
        if (!exists) {
          liveActiveView = "resources"; // authoritative move (T-0043)
          return {
            ...operationBannerState(
              {
                tone: "info",
                message: appUiCopy(
                  state.layout.composerLanguage,
                  "\u8fd9\u6761\u8d44\u6599\u5df2\u4e0d\u5728\u8d44\u6599\u5e93\u4e2d\u3002\u53ef\u4ee5\u5237\u65b0\u8d44\u6599\u5e93\uff0c\u6216\u91cd\u65b0\u91c7\u96c6\u8fd9\u4e2a\u9875\u9762\u3002",
                ),
              },
              "resources",
            ),
            layout: persistLayout({
              ...state.layout,
              activeView: "resources",
              learningDrawerOpen: false,
            }),
            resourceRestoreContext: undefined,
          };
        }
        liveActiveView = "resources"; // authoritative move (T-0043)
        return {
          ...operationBannerState(undefined),
          resourceRestoreContext: {
            surface: "detail" as const,
            resourceId,
          },
          layout: persistLayout({
            ...state.layout,
            activeView: "resources",
            learningDrawerOpen: false,
          }),
        };
      }

      return {};
    });
    if (versionedState) {
      adoptHostSyncScope(get().syncCursor);
      postMessage({ type: "state/ack", payload: {
        ...versionedState, status: "applied", appliedRevision: get().syncCursor.revision,
      } });
    }
  },
  requestStageMaterialGeneration: (planId, stageId) => {
    const normalizedStageId = stageId.trim();
    if (!normalizedStageId || get().stageMaterialGenerating[normalizedStageId]) {
      return;
    }
    set((state) => ({
      stageMaterialGenerating: {
        ...state.stageMaterialGenerating,
        [normalizedStageId]: true,
      },
    }));
    const workspaceId = get().data.memory.workspace?.workspaceId;
    postMessage({
      type: "command/execute",
      payload: {
        commandId: trainerCommands.stageMaterialGenerate,
        payload: {
          planId,
          stageId: normalizedStageId,
          ...(workspaceId ? { workspaceId } : {}),
        },
      },
    });
  },
  applyStageMaterials: (stageId, materials) =>
    set((state) => ({
      stageMaterials: mergeStageMaterials(state.stageMaterials, {
        [stageId]: materials,
      }),
      stageMaterialGenerating: clearStageMaterialGenerating(
        state.stageMaterialGenerating,
        new Set([stageId]),
      ),
    })),
  setStageMaterialGenerating: (stageId, busy) =>
    set((state) => ({
      stageMaterialGenerating: busy
        ? { ...state.stageMaterialGenerating, [stageId]: true }
        : clearStageMaterialGenerating(state.stageMaterialGenerating, new Set([stageId])),
    })),
  beginOptimisticStream: () =>
    set((state) => {
      if (state.streaming.isStreaming) {
        return {};
      }
      return {
        streaming: {
          ...freshStreamingState(),
          isStreaming: true,
          streamMessageId: undefined,
          previousAssistantId: lastTranscriptAssistant(state.data.conversation)?.id ?? null,
          reliabilityPhase: "pending",
          liveStageKind: "think",
        },
        ...operationBannerState(undefined),
      };
    }),
  startStream: (messageId) =>
    set((state) => ({
      streaming: {
        ...freshStreamingState(),
        isStreaming: true,
        streamMessageId: messageId,
        previousAssistantId: lastTranscriptAssistant(state.data.conversation)?.id ?? null,
        reliabilityPhase: "pending",
      },
      ...operationBannerState(undefined),
    })),
  appendChunk: (chunk) =>
    set((state) => {
      const safeContent = appendSafeStreamContent(state.streaming, chunk);
      return {
        streaming: {
          ...state.streaming,
          ...safeContent,
        },
      };
    }),
  endStream: () =>
    set((state) => ({
      streaming: {
        ...state.streaming,
        ...finishSafeStreamContent(state.streaming),
        isStreaming: false,
      },
    })),
  resetStream: () => set({ streaming: freshStreamingState() }),
}));

// Sanitized HTML previews are plain markup, outside React: they read the UI
// language for their remote-image placeholders from here.
setRemoteImageLanguageResolver(() => useWorkbenchState.getState().layout.composerLanguage);
