import { normalizeCoachOrientationRecord } from "../coachOrientationGovernance";
import type {
  BootstrapData,
  CoachingAdaptationProfile,
  CoachOrientationView,
  PlanStage,
  ProviderConfigView,
  WorkspaceTrainingState,
} from "../models";
import { createEmptyTrainerStreamingState } from "../protocol";
import { normalizeProviderProtocol, providerProtocolFamily } from "../providerProtocols";
import { mapResearchBriefCatalog } from "../researchBrief";
import {
  asBoolean,
  asNumber,
  asRawString,
  asRawStringArray,
  asRecord,
  asString,
  asStringArray,
  hasOwn,
  type MapSidecarSnapshotOptions,
  type RedactedWorkspaceProviderSummary,
} from "../snapshotMapperPrimitives";
import { mapTeachingDecisionFromSnapshot } from "../teachingDecisionMapper";
import { normalizeCoachingAdaptationIdentity } from "../workspaceRecoveryGovernance";
import {
  mapCoachFocus,
  mapCoachingState,
  mapCoachTurn,
  mapPlanRuntimeStatus,
  mapPlanStage,
} from "./coachingAndPlan";
import { mapActiveThread, mapConversationMessage } from "./conversation";
import { formatTabDisplayLabel, mapCapabilities } from "./primitives";
import { mapMemoryWorkspaceRecord, mapResourceRecord } from "./resourcesAndMemory";
import { mapDueReviews, normalizeGoalSession, normalizeLatestTokenUsage } from "./reviewsAndTelemetry";
import { mapWorkspaceTrainingState } from "./trainingState";
import { extractHumanCentricSnapshotState, mergeCanonicalUserProfile } from "./userProfileMerge";
import {
  mapImplementationGuide,
  mapPrincipleNote,
  mapProjectAdaptationGuide,
  mapProjectIdeas,
  mapSandboxPreview,
  mapWorkspaceUnderstanding,
} from "./workspaceGuides";

/**
 * Canonical Sidecar snapshot -> BootstrapData mapper used by Browser Side Panel
 * and Browser Preview (and aligned with VS Code host workbenchData.ts).
 */
export function mapCanonicalSidecarSnapshotToBootstrapData(
  snapshot: unknown,
  baseline: BootstrapData,
  options: MapSidecarSnapshotOptions,
): BootstrapData {
  const record = asRecord(snapshot);
  const memory = asRecord(record?.memory);
  const profile = asRecord(record?.profile);
  const plan = asRecord(record?.plan);
  const currentTask = asRecord(record?.current_task ?? record?.task);
  const evaluation = asRecord(record?.evaluation);
  const normalizeText = options.normalizeText ?? asRawString;
  const snapshotProvider = asRecord(record?.workspace_provider ?? record?.provider);
  const providerSummary =
    options.workspaceProvider ??
    (snapshotProvider as RedactedWorkspaceProviderSummary | undefined);

  const memoryWorkspaceRaw = asRecord(memory?.workspace);
  const workspaceId =
    asString(memoryWorkspaceRaw?.workspace_id ?? memoryWorkspaceRaw?.workspaceId) ??
    asString(record?.workspace_id ?? record?.workspaceId) ??
    options.workspaceId ??
    "browser-workspace";
  const workspaceName =
    options.workspaceName ||
    asString(record?.workspace_name ?? record?.workspaceName) ||
    workspaceId;

  const providerConfigured = Boolean(
    options.paired &&
      (providerSummary?.configured === true || Boolean(asString(providerSummary?.model))),
  );
  const protocol = normalizeProviderProtocol(
    asString(providerSummary?.protocol) ?? "openai_chat_completions_compatible",
  );
  const capabilities = mapCapabilities(
    asRecord(providerSummary?.capabilities),
    providerConfigured,
  );
  const modelName = asString(providerSummary?.model) ?? "";
  const providerName =
    asString(providerSummary?.name) ?? (providerConfigured ? "Trainer Host" : "");
  const checkedAt = new Date().toISOString();

  const providerConfig: ProviderConfigView = {
    configured: providerConfigured,
    name: providerName,
    baseUrl: providerConfigured ? "loopback://trainer-sidecar" : "",
    model: modelName,
    apiKeyConfigured:
      providerConfigured &&
      Boolean(providerSummary?.api_key_configured ?? providerSummary?.apiKeyConfigured ?? true),
    capabilities,
    availableModels: modelName ? [modelName] : [],
    resolvedModel: modelName || undefined,
    modelListStatus: providerConfigured ? "ready" : "idle",
    protocol,
    protocolFamily: providerProtocolFamily(protocol),
    credentialMode: "ui_proxy",
    ...(providerConfigured
      ? {
          lastTestResult: {
            ok: true,
            status: "connected",
            detail: "Paired with local Trainer workspace",
            checkedAt,
            workspaceId,
            providerName,
            baseUrl: "loopback://trainer-sidecar",
            model: modelName,
            protocol,
            protocolFamily: providerProtocolFamily(protocol),
            toolsReady: capabilities.tools,
            toolProbeStatus: capabilities.tools ? "verified" : "unverified",
            streamingReady: capabilities.streaming,
            streamProbeStatus: capabilities.streaming ? "verified" : "unverified",
            capabilityEvidence: [
              {
                name: "tools",
                declared: capabilities.tools,
                observed: capabilities.tools ? true : null,
                state: capabilities.tools ? "verified" : "unverified",
              },
            ],
          },
        }
      : {}),
  };

  const planStagesRaw = Array.isArray(plan?.stages) ? plan.stages : [];
  const mappedStages: PlanStage[] = planStagesRaw.map((stageItem, idx) =>
    mapPlanStage(stageItem, idx, { acceptDoneStatus: true, trimStrings: true }),
  );

  const rawMessages = Array.isArray(record?.messages)
    ? record.messages
    : Array.isArray(record?.conversation)
      ? record.conversation
      : [];
  const rawResources = Array.isArray(memory?.resources)
    ? memory.resources
    : Array.isArray(record?.resources)
      ? record.resources
      : [];

  const humanCentric = extractHumanCentricSnapshotState(record, memory);
  const memoryWorkspace = mapMemoryWorkspaceRecord(memoryWorkspaceRaw, humanCentric, {
    workspaceId,
    workspaceName,
    previewMode: options.previewMode,
  });

  const mergedProfile = mergeCanonicalUserProfile({
    snapshotProfile: profile,
    globalUserProfile: humanCentric.globalUserProfile,
    projectOverride: humanCentric.projectProfileOverride,
    memoryWorkspace,
    fallback: baseline.profile,
  });

  const activeThread = mapActiveThread(memory?.active_thread ?? memory?.activeThread, normalizeText);
  const mappedMemoryTraining = mapWorkspaceTrainingState(memory, undefined);
  const trainingRaw = asRecord(
    record?.workspace_training_state ??
      record?.workspaceTrainingState ??
      memory?.training_state ??
      memory?.workspaceTrainingState,
  );
  const workspaceTrainingState: WorkspaceTrainingState = mappedMemoryTraining
    ? {
        ...mappedMemoryTraining,
        workspaceId: mappedMemoryTraining.workspaceId ?? workspaceId,
      }
    : trainingRaw
      ? { ...(trainingRaw as unknown as WorkspaceTrainingState), workspaceId }
      : { workspaceId };

  const coachOrientation =
    (normalizeCoachOrientationRecord(
      record?.coach_orientation ?? record?.coachOrientation,
    ) as CoachOrientationView | undefined) ??
    (normalizeCoachOrientationRecord(
      memoryWorkspaceRaw?.latest_coach_orientation ??
        memoryWorkspaceRaw?.latestCoachOrientation,
    ) as CoachOrientationView | undefined);

  const coachingAdaptation = normalizeCoachingAdaptationIdentity(
    memory?.coaching_adaptation ?? memory?.coachingAdaptation,
  ) as CoachingAdaptationProfile | undefined;

  const sandboxRoot = `sandbox:/${workspaceId}`;
  const activeTabLabel = formatTabDisplayLabel(options.activeTab);
  const researchBriefs = mapResearchBriefCatalog(memory?.asset_catalog ?? memory?.assetCatalog);
  const sandboxPreview = mapSandboxPreview(memory?.sandbox_preview ?? memory?.sandboxPreview);
  const sandboxStateRaw = asRecord(memory?.sandbox_state ?? memory?.sandboxState);
  const sandboxCapabilitySummary =
    asRecord(sandboxStateRaw?.capability_summary ?? sandboxStateRaw?.capabilitySummary) ??
    asRecord(memory?.capability_summary ?? memory?.capabilitySummary);
  const authoritySource = options.previewMode ? "browser_preview" : "browser_sidepanel";
  const authorityReason = options.previewMode
    ? "browser_preview"
    : options.paired
      ? "paired_browser_sidepanel"
      : "unpaired_browser_sidepanel";
  const sandboxReady = options.previewMode ? true : options.paired;

  const latestTokenUsage = normalizeLatestTokenUsage(
    record?.latest_token_usage ??
      record?.latestTokenUsage ??
      memory?.latest_token_usage ??
      memory?.latestTokenUsage,
  );
  const hasGoalField = Boolean(record && hasOwn(record, "goal"));
  const normalizedGoal = hasGoalField ? normalizeGoalSession(record?.goal) : baseline.goal;

  const teachingDecision = mapTeachingDecisionFromSnapshot(
    record?.teaching_decision ?? record?.teachingDecision,
    baseline.teachingDecision,
  );
  return {
    ...baseline,
    ...(hasGoalField ? { goal: normalizedGoal } : {}),
    ...(latestTokenUsage ? { latestTokenUsage } : {}),
    ...(teachingDecision ? { teachingDecision } : {}),
    sessionHistoryRestored: options.previewMode ? baseline.sessionHistoryRestored : rawMessages.length > 0,
    workspaceName,
    sessionLabel: asString(record?.session_id ?? record?.sessionId) ?? baseline.sessionLabel,
    connection: {
      state: options.paired ? "connected" : "offline",
      provider: {
        name: providerName,
        model: modelName,
        capabilities,
        protocol,
        protocolFamily: providerProtocolFamily(protocol),
      },
    },
    providerConfig,
    liveContext: {
      activeFile: activeTabLabel,
      activeLanguageId: options.activeTab?.url ? "markdown" : undefined,
      selectionRange: options.activeTab?.selection
        ? `${options.activeTab.selection.length} chars`
        : undefined,
      selectionPreview: options.activeTab?.selection || undefined,
      diagnosticsSummary: "",
      recentFiles: options.activeTab?.url ? [options.activeTab.url] : [],
      recentEditedFiles: [],
      relatedFiles: [],
    },
    profile: mergedProfile,
    ...(humanCentric.globalUserProfile
      ? { globalUserProfile: humanCentric.globalUserProfile }
      : {}),
    ...(humanCentric.userRelationshipMaturity
      ? { userRelationshipMaturity: humanCentric.userRelationshipMaturity }
      : {}),
    plan: {
      id: asString(plan?.id ?? plan?.plan_id) ?? baseline.plan.id,
      title: asString(plan?.title) ?? baseline.plan.title,
      frozen: asBoolean(plan?.frozen) ?? false,
      cadence: asString(plan?.cadence) ?? "",
      summary: normalizeText(plan?.summary) ?? "",
      currentStageId: asString(plan?.current_stage_id ?? plan?.currentStageId),
      currentStep: normalizeText(plan?.current_step ?? plan?.currentStep),
      whyNow: normalizeText(plan?.why_now ?? plan?.whyNow),
      verifyMethod: asStringArray(plan?.verify_method ?? plan?.verifyMethod),
      blockedReason: normalizeText(plan?.blocked_reason ?? plan?.blockedReason),
      nextAfterCurrent: normalizeText(plan?.next_after_current ?? plan?.nextAfterCurrent),
      revision: asNumber(plan?._plan_revision ?? plan?.revision),
      stages: mappedStages,
    },
    task: {
      id: asString(currentTask?.id) ?? baseline.task.id,
      title: asString(currentTask?.title) ?? "",
      description:
        asString(currentTask?.natural_language_goal ?? currentTask?.description) ?? "",
      constraints: asStringArray(currentTask?.constraints) ?? [],
      acceptanceCriteria:
        asStringArray(currentTask?.verification_strategy ?? currentTask?.outputs ?? currentTask?.acceptanceCriteria) ??
        [],
      nextActionLabel: asString(currentTask?.next_action_label ?? currentTask?.nextActionLabel) ?? baseline.task.nextActionLabel,
    },
    evaluation: {
      headline: asString(evaluation?.summary ?? evaluation?.headline) ?? "",
      summary: asString(evaluation?.summary) ?? "",
      passRate: asNumber(evaluation?.pass_rate ?? evaluation?.passRate) ?? 0,
      updatedAt: asString(evaluation?.updated_at ?? evaluation?.updatedAt) ?? baseline.evaluation.updatedAt,
      checks: [],
      nextStep: asString(evaluation?.next_step ?? evaluation?.nextStep) ?? "",
    },
    memory: {
      ...(researchBriefs?.length || options.previewMode ? { researchBriefs: researchBriefs ?? [] } : {}),
      currentFocus:
        normalizeText(memory?.current_focus ?? memory?.recent_summary) ?? "",
      weakSpots: asStringArray(memory?.weaknesses ?? memory?.weakSpots) ?? [],
      recentWins: asStringArray(memory?.recent_wins ?? memory?.recentWins) ?? [],
      reviewSummary: normalizeText(memory?.review_rhythm ?? memory?.reviewSummary) ?? "",
      reviewRhythm: normalizeText(memory?.review_rhythm ?? memory?.reviewRhythm) ?? "",
      dueReviews: mapDueReviews(memory?.due_reviews ?? memory?.dueReviews, undefined, false, options.previewMode ? "review" : "复习项"),
      teachingObservations:
        asStringArray(memory?.teaching_observations ?? memory?.teachingObservations) ?? [],
      ...(asRawString(memory?.coach_anchor) ? { coachAnchor: asRawString(memory?.coach_anchor) } : {}),
      ...(asRawString(memory?.top_weakness) ? { topWeakness: asRawString(memory?.top_weakness) } : {}),
      ...(asRawStringArray(memory?.lowest_mastery_concepts)
        ? { lowestMasteryConcepts: asRawStringArray(memory?.lowest_mastery_concepts) }
        : options.previewMode
          ? { lowestMasteryConcepts: [] }
          : {}),
      ...(coachingAdaptation ? { coachingAdaptation } : {}),
      dueReviewCount: asNumber(memory?.due_review_count ?? memory?.dueReviewCount) ?? 0,
      ...(asRawString(memory?.pace_signal) ? { paceSignal: asRawString(memory?.pace_signal) } : {}),
      activeThread,
      memoryEvidence:
        asStringArray(memory?.memory_evidence ?? memory?.memoryEvidence) ?? [],
      workspaceUnderstanding: mapWorkspaceUnderstanding(
        memory?.workspace_understanding ?? memory?.workspaceUnderstanding,
      ),
      ...humanCentric,
      sandboxState: {
        ready: sandboxReady,
        rootPath: sandboxRoot,
        sandboxRootPath: sandboxRoot,
        activeWorkspaceRoot: sandboxRoot,
        ...(sandboxCapabilitySummary ? { capabilitySummary: sandboxCapabilitySummary } : {}),
        authority: {
          authoritySource,
          authorityMode: "trainer_sandbox",
          authorityScope: "trainer_sandbox",
          resourceWriteAllowed: sandboxReady,
          resourceWriteEvidence: {
            operation: "write",
            scope: "trainer_sandbox",
            targetRoot: sandboxRoot,
            allowed: sandboxReady,
            reason: authorityReason,
          },
          permissionLevel: "workspace",
          allowedOperations: sandboxReady ? ["read", "write"] : ["read"],
          nextSafeAction: "continue",
        },
      },
      ...(sandboxPreview ? { sandboxPreview } : {}),
      workspace: memoryWorkspace,
    },
    workspaceTrainingState,
    coachingState: mapCoachingState(record?.coaching_state, normalizeText),
    coachTurn: mapCoachTurn(record?.coach_turn ?? record?.coachTurn, normalizeText),
    coachFocus: mapCoachFocus(record?.coach_context ?? record?.coachFocus, normalizeText),
    coachOrientation,
    planRuntimeStatus: mapPlanRuntimeStatus(
      record?.plan_runtime_status ?? record?.planRuntimeStatus,
      normalizeText,
    ),
    implementationGuide: mapImplementationGuide(
      record?.implementation_guide ?? record?.implementationGuide,
      normalizeText,
    ),
    projectIdeas: mapProjectIdeas(record?.project_ideas ?? record?.projectIdeas, normalizeText) ?? (options.previewMode ? [] : undefined),
    projectAdaptationGuide: mapProjectAdaptationGuide(
      record?.project_adaptation_guide ?? record?.adaptation_guide ?? record?.projectAdaptationGuide,
    ),
    principleNotes: mapPrincipleNote(
      record?.principle_notes ?? record?.principle_note ?? record?.principleNotes,
    ),
    reviewQueueSummary: normalizeText(record?.review_queue_summary) ?? "",
    nextReviewDue: asString(record?.next_review_due),
    streamingState: createEmptyTrainerStreamingState(),
    resources: rawResources.map((item, idx) => mapResourceRecord(item, { index: idx })!),
    conversation: rawMessages.map((item, idx) =>
      mapConversationMessage(item, idx, { previewMode: options.previewMode, normalizeText }),
    ),
    suggestedActions: [],
  };
}
