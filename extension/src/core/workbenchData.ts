import { randomUUID } from "node:crypto";
import type { BootstrapData, ResourceRecordView, TrainerHostState } from "./types";
import type { ComposerLanguage } from "../../../shared/src/types";
import type { UnknownRecord } from "./workbenchData/coercion";
import { asRecord, asString, asNumber, asStringArray, firstPresentRecordValue, toComposerLanguage } from "./workbenchData/coercion";
import { createDefaultBootstrapData, recoveryScopeFromProvider, workspaceIdsChanged, emptyLiveCoachingAdaptation } from "./workbenchData/defaults";
import * as wdRecovery from "./workbenchData/recovery";
import { mapWorkspaceTrainingState, normalizeGoalSession, normalizeLatestTokenUsage } from "../../../shared/src/snapshotMapper";
import * as planMappers from "./workbenchData/planAndCoachingMappers";
import { mapMemory, mapActiveThread, mapResources, mapResource, mergeDefinedResourceFields, mapConversation, mapSuggestedActions, ensureLiveTurnBodies, createConversationMessage } from "./workbenchData/memoryAndResourceMappers";

/**
 * The language the coach answers in, as reported by the sidecar in the
 * workspace record. Placeholders the sidecar leaves empty are rendered in
 * that same language, so a learner never sees a Chinese or English
 * placeholder inside a Spanish conversation. `undefined` means the sidecar has
 * not reported one yet; the mappers then fall back to the shipped zh-CN
 * default.
 */
function learnerResponseLanguage(current: BootstrapData): ComposerLanguage | undefined {
  return toComposerLanguage(current.memory.workspace?.responseLanguage);
}

export function mergeSessionMessage(
  current: BootstrapData,
  payload: unknown,
  userMessage: string,
  fallbackReplyText = "",
): { sessionId?: string; patch: Partial<BootstrapData> } {
  const record = asRecord(payload);
  const snapshot = asRecord(record?.snapshot);
  const reply = asRecord(record?.reply);
  const replyMetadata = asRecord(reply?.metadata);
  const coachContext = asRecord(record?.coach_context ?? replyMetadata?.coach_context);
  const agentMeta = asRecord(record?.agent_meta ?? record?.agentMeta ?? record?.agent);
  const language = learnerResponseLanguage(current);
  const pressureBlocksLiveObjectMint =
    coachContext?.pressure_blocks_live_object_mint === true ||
    coachContext?.pressureBlocksLiveObjectMint === true ||
    agentMeta?.pressure_blocks_live_object_mint === true ||
    agentMeta?.pressureBlocksLiveObjectMint === true;
  const streakBlocksLiveObjectMint =
    coachContext?.streak_blocks_live_object_mint === true ||
    coachContext?.streakBlocksLiveObjectMint === true ||
    agentMeta?.streak_blocks_live_object_mint === true ||
    agentMeta?.streakBlocksLiveObjectMint === true;
  const closedLoopReturnBlocksTaskMint =
    coachContext?.closed_loop_return_blocks_task_mint === true ||
    coachContext?.closedLoopReturnBlocksTaskMint === true ||
    agentMeta?.closed_loop_return_blocks_task_mint === true ||
    agentMeta?.closedLoopReturnBlocksTaskMint === true;
  const snapshotPlanRuntimeStatus = asRecord(snapshot?.plan_runtime_status);
  const nextStepHintValue =
    record?.next_step_hint ??
    replyMetadata?.next_step_hint ??
    coachContext?.next_step_hint ??
    asRecord(record?.plan_runtime_status)?.next_step_hint ??
    snapshotPlanRuntimeStatus?.next_step_hint;
  const sessionId = asString(record?.session_id) ?? asString(record?.sessionId);
  const content = asString(reply?.content);
  const replyBody = content?.trim() ? content : fallbackReplyText;
  const replyId = asString(reply?.id);
  const fallbackConversation = [
    ...current.conversation,
    createConversationMessage('user', '你', userMessage),
    { ...createConversationMessage('assistant', 'Trainer', replyBody), ...(replyId ? { id: replyId } : {}) },
  ];
  const incomingWorkspaceId =
    asString(snapshot?.context_id) ??
    asString(snapshot?.contextId) ??
    asString(asRecord(asRecord(snapshot?.memory)?.workspace)?.workspace_id) ??
    asString(asRecord(asRecord(snapshot?.memory)?.workspace)?.workspaceId);
  const currentWorkspaceId =
    current.workspaceTrainingState?.workspaceId ?? current.memory.workspace?.workspaceId;
  const mappedMemory = snapshot
    ? mapMemory(snapshot.memory, current.memory, incomingWorkspaceId, currentWorkspaceId, snapshot, language)
    : current.memory;
  const memoryWithPressureStamp =
    pressureBlocksLiveObjectMint === true ||
    streakBlocksLiveObjectMint === true ||
    closedLoopReturnBlocksTaskMint === true
      ? {
          ...mappedMemory,
          coachingAdaptation: {
            ...(mappedMemory.coachingAdaptation ?? emptyLiveCoachingAdaptation()),
            ...(pressureBlocksLiveObjectMint === true
              ? { pressureBlocksLiveObjectMint: true }
              : {}),
            ...(streakBlocksLiveObjectMint === true
              ? { streakBlocksLiveObjectMint: true }
              : {}),
            ...(closedLoopReturnBlocksTaskMint === true
              ? { closedLoopReturnBlocksTaskMint: true }
              : {}),
          },
        }
      : mappedMemory;
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, currentWorkspaceId);
  const mappedProfile = snapshot
    ? planMappers.applyWorkspaceProfileHints(
        planMappers.mapProfile(snapshot.profile, current.profile, workspaceChanged),
        memoryWithPressureStamp.workspace,
        memoryWithPressureStamp,
        workspaceChanged,
      )
    : current.profile;
  const memoryEvidence =
    asStringArray(record?.memory_evidence) ??
    asStringArray(coachContext?.memory_evidence) ??
    memoryWithPressureStamp.memoryEvidence;
  const activeThread =
    mapActiveThread(record?.active_thread, undefined, incomingWorkspaceId, currentWorkspaceId) ??
    mapActiveThread(coachContext?.active_thread, undefined, incomingWorkspaceId, currentWorkspaceId) ??
    (workspaceIdsChanged(incomingWorkspaceId, currentWorkspaceId)
      ? undefined
      : memoryWithPressureStamp.activeThread);

  const mappedConversation = snapshot
    ? mapConversation(
        snapshot.messages,
        workspaceIdsChanged(incomingWorkspaceId, currentWorkspaceId) ? [] : fallbackConversation,
        incomingWorkspaceId,
        currentWorkspaceId,
      )
    : workspaceIdsChanged(incomingWorkspaceId, currentWorkspaceId)
      ? []
      : fallbackConversation;
  const conversation = ensureLiveTurnBodies(
    mappedConversation,
    userMessage,
    replyBody,
    replyId,
  );
  const incomingLatestTokenUsage = normalizeLatestTokenUsage(
    record?.latest_token_usage ??
      record?.latestTokenUsage ??
      snapshot?.latest_token_usage ??
      snapshot?.latestTokenUsage ??
      asRecord(snapshot?.memory)?.latest_token_usage ??
      asRecord(snapshot?.memory)?.latestTokenUsage ??
      record?.usage ??
      replyMetadata?.usage,
  );
  const patch: Partial<BootstrapData> = {
    conversation,
    ...(incomingLatestTokenUsage
      ? { latestTokenUsage: incomingLatestTokenUsage }
      : workspaceChanged
        ? { latestTokenUsage: undefined }
        : {}),
    memory: {
      ...memoryWithPressureStamp,
      activeThread,
      memoryEvidence,
    },
    workspaceTrainingState: snapshot
      ? mapWorkspaceTrainingState(snapshot.memory, current.workspaceTrainingState)
      : current.workspaceTrainingState,
    profile: mappedProfile,
    ...(memoryWithPressureStamp.globalUserProfile
      ? { globalUserProfile: memoryWithPressureStamp.globalUserProfile }
      : {}),
    ...(memoryWithPressureStamp.userRelationshipMaturity
      ? { userRelationshipMaturity: memoryWithPressureStamp.userRelationshipMaturity }
      : {}),
    stageMaterials: planMappers.mapStageMaterials(snapshot, current, incomingWorkspaceId, currentWorkspaceId),
    plan: snapshot
      ? planMappers.mapPlan(snapshot.plan, current.plan, incomingWorkspaceId, currentWorkspaceId, language)
      : current.plan,
    goal: snapshot
      ? Object.prototype.hasOwnProperty.call(snapshot, 'goal')
        ? normalizeGoalSession(snapshot.goal)
        : workspaceIdsChanged(incomingWorkspaceId, currentWorkspaceId)
          ? undefined
          : current.goal
      : current.goal,
    globalPlan: snapshot
      ? planMappers.mapGlobalPlan(
          firstPresentRecordValue(snapshot, ['global_plan', 'globalPlan']),
          current.globalPlan,
          language,
        )
      : current.globalPlan,
    projectPlanLink: snapshot
      ? planMappers.mapGlobalPlanProjectLink(
          firstPresentRecordValue(snapshot, ['project_plan_link', 'projectPlanLink']),
          current.projectPlanLink,
        )
      : current.projectPlanLink,
    task: snapshot
      ? planMappers.mapTask(
          planMappers.resolveCurrentTaskPayload(snapshot, asRecord(snapshot.memory)),
          current.task,
          incomingWorkspaceId,
          currentWorkspaceId,
          language,
        )
      : current.task,
    resources: snapshot
      ? mapResources(
          asRecord(snapshot.memory)?.resources ?? snapshot.resources,
          wdRecovery.leftoverLibraryFallbackIsNotLiveForBoundPlan(
            current.resources,
            asRecord(asRecord(snapshot.memory)?.workspace),
          )
            ? []
            : current.resources,
          incomingWorkspaceId,
          currentWorkspaceId,
          language,
        )
      : current.resources,
    evaluation: snapshot
      ? planMappers.mapEvaluation(snapshot.evaluation, current.evaluation, incomingWorkspaceId, currentWorkspaceId, language)
      : current.evaluation,
    coachingState: snapshot
      ? planMappers.mapCoachingState(
          snapshot.coaching_state,
          current.coachingState,
          incomingWorkspaceId,
          currentWorkspaceId,
        )
      : current.coachingState,
    learnerState: planMappers.mapLearnerState(
      record?.learner_state ?? snapshot?.learner_state,
      current.learnerState,
      incomingWorkspaceId,
      currentWorkspaceId,
    ),
    affectState: planMappers.mapAffectState(
      record?.affect_state ?? snapshot?.affect_state,
      current.affectState,
      incomingWorkspaceId,
      currentWorkspaceId,
    ),
    teachingDecision: planMappers.mapTeachingDecision(
      record?.teaching_decision ?? snapshot?.teaching_decision,
      current.teachingDecision,
      incomingWorkspaceId,
      currentWorkspaceId,
    ),
    toneDecision: planMappers.mapToneDecision(
      record?.tone_decision ?? snapshot?.tone_decision,
      current.toneDecision,
      incomingWorkspaceId,
      currentWorkspaceId,
    ),
    implementationGuide: planMappers.mapImplementationGuide(
      record?.implementation_guide ??
        snapshot?.implementation_guide ??
        asRecord(record?.pedagogy)?.implementation_guide,
      current.implementationGuide,
      incomingWorkspaceId,
      currentWorkspaceId,
    ),
    projectIdeas: planMappers.mapProjectIdeas(
      record?.project_ideas ??
        snapshot?.project_ideas ??
        asRecord(record?.pedagogy)?.project_ideas,
      current.projectIdeas,
      incomingWorkspaceId,
      currentWorkspaceId,
      language,
    ),
    projectAdaptationGuide: planMappers.mapProjectAdaptationGuide(
      record?.project_adaptation_guide ??
        record?.adaptation_guide ??
        snapshot?.project_adaptation_guide ??
        snapshot?.adaptation_guide ??
        asRecord(record?.pedagogy)?.project_adaptation_guide ??
        asRecord(record?.pedagogy)?.adaptation_guide,
      current.projectAdaptationGuide,
      incomingWorkspaceId,
      currentWorkspaceId,
    ),
    projectSources: planMappers.mapProjectSources(
      record?.project_sources ??
        snapshot?.project_sources ??
        asRecord(record?.pedagogy)?.project_sources,
      current.projectSources,
      incomingWorkspaceId,
      currentWorkspaceId,
    ),
    principleNotes: planMappers.mapPrincipleNote(
      record?.principle_notes ??
        record?.principle_note ??
        snapshot?.principle_notes ??
        snapshot?.principle_note ??
        asRecord(record?.pedagogy)?.principle_notes ??
        asRecord(record?.pedagogy)?.principle_note,
      current.principleNotes,
      incomingWorkspaceId,
      currentWorkspaceId,
    ),
    coachTurn: planMappers.mapCoachTurn(
      record?.coach_turn,
      reply,
      current.coachTurn,
      incomingWorkspaceId,
      currentWorkspaceId,
    ),
    coachFocus: planMappers.mapCoachFocus(
      record?.coach_focus ?? snapshot?.coach_focus,
      reply,
      current.coachFocus,
      incomingWorkspaceId,
      currentWorkspaceId,
    ),
    coachOrientation: planMappers.mapCoachOrientation(
      record?.coach_orientation ??
        snapshot?.coach_orientation ??
        snapshot?.coachOrientation ??
        asRecord(snapshot?.memory)?.workspace,
      workspaceIdsChanged(incomingWorkspaceId, currentWorkspaceId) ? undefined : current.coachOrientation,
    ),
    planRuntimeStatus: planMappers.mapPlanRuntimeStatus(
      record?.plan_runtime_status ?? snapshotPlanRuntimeStatus,
      snapshot,
      current.planRuntimeStatus,
      incomingWorkspaceId,
      currentWorkspaceId,
    ),
    nextStepHint: planMappers.mapNextStepHint(
      nextStepHintValue,
      current.nextStepHint,
      incomingWorkspaceId,
      currentWorkspaceId,
      planMappers.turnRequiresConfirmationFrom(record, snapshot),
    ),
    ...wdRecovery.mapReviewQueueChrome(
      snapshot?.review_queue_summary ?? snapshot?.reviewQueueSummary,
      snapshot?.next_review_due ?? snapshot?.nextReviewDue,
      workspaceIdsChanged(incomingWorkspaceId, currentWorkspaceId) ? undefined : current.reviewQueueSummary,
      workspaceIdsChanged(incomingWorkspaceId, currentWorkspaceId) ? undefined : current.nextReviewDue,
      incomingWorkspaceId,
      currentWorkspaceId,
    ),
    suggestedActions: mapSuggestedActions(
      firstPresentRecordValue(record, ['suggested_actions', 'suggestedActions']) ??
        firstPresentRecordValue(snapshot, ['suggested_actions', 'suggestedActions']),
      workspaceIdsChanged(incomingWorkspaceId, currentWorkspaceId) ? [] : current.suggestedActions,
    ),
  };

  const preserveHistory = snapshot?.session_history_restored === true ||
    snapshot?.sessionHistoryRestored === true ||
    (!workspaceIdsChanged(incomingWorkspaceId, currentWorkspaceId) && current.sessionHistoryRestored === true);
  patch.sessionHistoryRestored = preserveHistory;
  patch.liveResourceFocus = current.liveResourceFocus === true;
  const projectedPatch = wdRecovery.applyAuthoritativeWorkspaceProjection(
    current,
    patch,
    record?.workspace_projection ??
      record?.workspaceProjection ??
      snapshot?.workspace_projection ??
      snapshot?.workspaceProjection,
    incomingWorkspaceId,
    currentWorkspaceId,
  );
  return { sessionId, patch: wdRecovery.applyLeftoverBoundPlanFiveViewOmit(current,
    wdRecovery.applyLeftoverNotLiveTaskGuideFocus(projectedPatch, preserveHistory)) };
}

export function mergePlanResult(
  current: BootstrapData,
  payload: unknown,
): Partial<BootstrapData> {
  const record = asRecord(payload);
  const snapshot = asRecord(record?.snapshot);
  const incomingWorkspaceId =
    asString(snapshot?.context_id) ??
    asString(snapshot?.contextId) ??
    asString(record?.context_id) ??
    asString(record?.contextId) ??
    asString(asRecord(asRecord(snapshot?.memory)?.workspace)?.workspace_id) ??
    asString(asRecord(asRecord(snapshot?.memory)?.workspace)?.workspaceId);
  const currentWorkspaceId =
    current.workspaceTrainingState?.workspaceId ?? current.memory.workspace?.workspaceId;
  const planPayload = record?.plan ?? snapshot?.plan ?? payload;
  const globalPlanValue = firstPresentRecordValue(record, ['global_plan', 'globalPlan']);
  const projectPlanLinkValue = firstPresentRecordValue(record, [
    'project_plan_link',
    'projectPlanLink',
  ]);
  const language = learnerResponseLanguage(current);
  return {
    plan: planMappers.mapPlan(planPayload, current.plan, undefined, undefined, language),
    globalPlan: planMappers.mapGlobalPlan(
      globalPlanValue === undefined
        ? firstPresentRecordValue(snapshot, ['global_plan', 'globalPlan'])
        : globalPlanValue,
      current.globalPlan,
      language,
    ),
    projectPlanLink: planMappers.mapGlobalPlanProjectLink(
      projectPlanLinkValue === undefined
        ? firstPresentRecordValue(snapshot, ['project_plan_link', 'projectPlanLink'])
        : projectPlanLinkValue,
      current.projectPlanLink,
    ),
    planRuntimeStatus: planMappers.mapPlanRuntimeStatus(
      // Slim stream frames carry the runtime status only inside the refetched
      // snapshot; reading the top-level record alone kept the previous
      // first-look runtime and made a freshly committed plan look leftover.
      record?.plan_runtime_status ??
        snapshot?.plan_runtime_status ??
        snapshot?.planRuntimeStatus,
      snapshot,
      current.planRuntimeStatus,
      incomingWorkspaceId,
      currentWorkspaceId,
    ),
    coachOrientation: planMappers.mapCoachOrientation(
      record?.coach_orientation ?? snapshot?.coach_orientation ?? snapshot?.coachOrientation,
      current.coachOrientation,
    ),
    coachTurn: planMappers.mapCoachTurn(
      record?.coach_turn,
      undefined,
      current.coachTurn,
      incomingWorkspaceId,
      currentWorkspaceId,
    ),
    nextStepHint: planMappers.mapNextStepHint(
      record?.next_step_hint ?? asRecord(record?.plan_runtime_status)?.next_step_hint,
      current.nextStepHint,
      incomingWorkspaceId,
      currentWorkspaceId,
      planMappers.turnRequiresConfirmationFrom(record, snapshot),
    ),
    suggestedActions: mapSuggestedActions(
      firstPresentRecordValue(record, ['suggested_actions', 'suggestedActions']) ??
        firstPresentRecordValue(snapshot, ['suggested_actions', 'suggestedActions']),
      current.suggestedActions,
    ),
  };
}

function planCandidateFromPayload(payload: unknown): unknown {
  const record = asRecord(payload);
  if (!record) {
    return undefined;
  }
  const snapshot = asRecord(record.snapshot);
  let candidate: unknown;
  if (record.plan !== undefined) {
    candidate = record.plan;
  } else if (snapshot?.plan !== undefined) {
    candidate = snapshot.plan;
  } else if (
    asString(record.id) !== undefined ||
    asString(record.plan_id) !== undefined ||
    asString(record.planId) !== undefined ||
    asString(record.title) !== undefined ||
    Array.isArray(record.stages) ||
    Array.isArray(record.phases)
  ) {
    candidate = payload;
  } else {
    return undefined;
  }
  // /plan/update reports the new optimistic-lock head at the top level;
  // stamp it onto the plan so the next formal save bases on it.
  const candidateRecord = asRecord(candidate);
  const topRevision = asNumber(record.plan_revision);
  if (candidateRecord && topRevision !== undefined && asNumber(candidateRecord._plan_revision) === undefined) {
    return { ...candidateRecord, _plan_revision: topRevision };
  }
  return candidate;
}

function taskCandidateFromPayload(payload: unknown): unknown {
  const record = asRecord(payload);
  if (!record) {
    return undefined;
  }
  const snapshot = asRecord(record.snapshot);
  const nested =
    record.current_task ??
    record.currentTask ??
    record.task ??
    snapshot?.current_task ??
    snapshot?.currentTask ??
    snapshot?.task;
  if (nested !== undefined) {
    return nested;
  }
  if (
    asString(record.natural_language_goal) !== undefined ||
    asString(record.naturalLanguageGoal) !== undefined ||
    ((asString(record.id) !== undefined || asString(record.title) !== undefined) &&
      record.plan === undefined &&
      snapshot?.plan === undefined &&
      !Array.isArray(record.stages) &&
      !Array.isArray(record.phases))
  ) {
    return payload;
  }
  return undefined;
}

export function mergePlanResultSnapshot(
  current: BootstrapData,
  payload: unknown,
  incomingWorkspaceId?: string,
): Partial<BootstrapData> {
  const patch = mergePlanResult(current, payload);
  const planCandidate = planCandidateFromPayload(payload);
  const taskCandidate = taskCandidateFromPayload(payload);
  const stamped = mergeWorkspaceStampedSnapshot(
    current,
    {
      context_id: incomingWorkspaceId,
      plan: planCandidate,
      current_task: taskCandidate,
    },
    incomingWorkspaceId,
  );
  const record = asRecord(payload);
  const livePlan = stamped.plan ?? current.plan;
  const generatedId = livePlan.id;
  const boundNewLivePlan = Boolean(generatedId) && generatedId !== current.plan.id;
  const next: Partial<BootstrapData> = {
    ...patch,
    plan: livePlan,
    ...(taskCandidate !== undefined ? { task: stamped.task } : {}),
  };
  if (record?.memory !== undefined || record?.coach_orientation !== undefined || record?.coachOrientation !== undefined) {
    const summaryPatch = mergeMemorySummary(current, {
      context_id: incomingWorkspaceId,
      plan: planCandidate,
      current_task: taskCandidate,
      plan_runtime_status: record.plan_runtime_status ?? record.planRuntimeStatus,
      coach_orientation: record.coach_orientation ?? record.coachOrientation,
      suggested_actions: record.suggested_actions ?? record.suggestedActions,
      memory: record.memory,
    });
    return wdRecovery.applyLeftoverBoundPlanFiveViewOmit(current, {
      ...summaryPatch,
      ...next,
      plan: livePlan,
      ...(taskCandidate !== undefined ? { task: stamped.task } : {}),
    });
  }
  if (!boundNewLivePlan) {
    return next;
  }
  const liveStep = next.planRuntimeStatus?.currentStep ?? livePlan.currentStep;
  return wdRecovery.applyLeftoverBoundPlanFiveViewOmit(
    current,
    wdRecovery.applyLeftoverNotLiveTaskGuideFocus({
      ...current,
      ...next,
      plan: livePlan,
      planRuntimeStatus: {
        ...current.planRuntimeStatus,
        ...next.planRuntimeStatus,
        recovered: true,
        currentStep: liveStep,
        reviewPoints:
          next.planRuntimeStatus?.reviewPoints ?? current.planRuntimeStatus?.reviewPoints ?? [],
      },
      memory: {
        ...current.memory,
        workspace: {
          ...current.memory.workspace,
          latestPlanRuntime: {
            revision: 1,
            frozen: false,
            verifyMethod: [],
            ...current.memory.workspace?.latestPlanRuntime,
            planId: generatedId,
            currentStep: liveStep,
            workspaceId: incomingWorkspaceId ?? current.memory.workspace?.workspaceId,
            resumeState: 'in_progress',
          },
        },
      },
    }),
  );
}

export function mergeTaskResultSnapshot(
  current: BootstrapData,
  payload: unknown,
  incomingWorkspaceId?: string,
): Partial<BootstrapData> {
  const stamped = mergeWorkspaceStampedSnapshot(
    current,
    {
      context_id: incomingWorkspaceId,
      current_task: taskCandidateFromPayload(payload),
    },
    incomingWorkspaceId,
  );
  return {
    task: stamped.task,
  };
}

export function mergeEvaluationResultSnapshot(
  current: BootstrapData,
  payload: unknown,
  incomingWorkspaceId?: string,
): Partial<BootstrapData> {
  const record = asRecord(payload) ?? {};
  const stamp = asString(record.workspace_id) ?? asString(record.workspaceId);
  const incomingId = incomingWorkspaceId?.trim() || undefined;
  const scopedPayload = incomingId && stamp === incomingId ? payload : undefined;
  const currentWorkspaceId =
    current.workspaceTrainingState?.workspaceId ?? current.memory.workspace?.workspaceId;
  return {
    evaluation: planMappers.mapEvaluation(
      scopedPayload,
      current.evaluation,
      incomingId,
      currentWorkspaceId,
      learnerResponseLanguage(current),
    ),
  };
}

export function mergeMemorySummary(
  current: BootstrapData,
  payload: unknown,
): Partial<BootstrapData> {
  const snapshot = asRecord(payload);
  const memoryRecord = asRecord(snapshot?.memory);
  const incomingWorkspaceId =
    asString(snapshot?.context_id) ??
    asString(snapshot?.contextId) ??
    asString(asRecord(memoryRecord?.workspace)?.workspace_id) ??
    asString(asRecord(memoryRecord?.workspace)?.workspaceId);
  const currentWorkspaceId =
    current.workspaceTrainingState?.workspaceId ?? current.memory.workspace?.workspaceId;
  const language = learnerResponseLanguage(current);
  const mappedMemory = mapMemory(
    memoryRecord,
    current.memory,
    incomingWorkspaceId,
    currentWorkspaceId,
    snapshot,
    language,
  );
  const scopedWorkspaceFacts = wdRecovery.applyRecoveryScopeToWorkspace(
    mappedMemory.workspace,
    recoveryScopeFromProvider(incomingWorkspaceId, current.providerConfig),
  );
  mappedMemory.workspace = scopedWorkspaceFacts;
  const planRuntimeStatus = asRecord(
    snapshot?.plan_runtime_status ??
      snapshot?.planRuntimeStatus ??
      asRecord(payload)?.plan_runtime_status ??
      asRecord(payload)?.planRuntimeStatus,
  );
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, currentWorkspaceId);
  const mappedProfile = planMappers.applyWorkspaceProfileHints(
    planMappers.mapProfile(snapshot?.profile, current.profile, workspaceChanged),
    mappedMemory.workspace,
    mappedMemory,
    workspaceChanged,
  );
  const planExplicitlyNull =
    Boolean(snapshot) &&
    Object.prototype.hasOwnProperty.call(snapshot, 'plan') &&
    snapshot!.plan == null;
  const hadStoredLeftoverPlan = Boolean(
    current.plan.id?.trim() ||
      current.plan.title?.trim() ||
      current.plan.currentStep?.trim() ||
      (current.plan.stages?.length ?? 0) > 0,
  );
  const mappedPlan = planMappers.mapPlan(snapshot?.plan, current.plan, incomingWorkspaceId, currentWorkspaceId, language);
  let mappedPlanRuntimeStatus = planMappers.mapPlanRuntimeStatus(
    planRuntimeStatus,
    snapshot,
    current.planRuntimeStatus,
    incomingWorkspaceId,
    currentWorkspaceId,
  );
  // Same-workspace start with plan:null clears live plan; if host still held stored leftover
  // and recovery did not already mark recovered, surface leftover-not-live for five-view overlay.
  if (
    planExplicitlyNull &&
    hadStoredLeftoverPlan &&
    !workspaceIdsChanged(incomingWorkspaceId, currentWorkspaceId) &&
    mappedPlanRuntimeStatus?.recovered !== true
  ) {
    mappedPlanRuntimeStatus = {
      reviewPoints: [],
      ...(mappedPlanRuntimeStatus ?? {}),
      recovered: true,
    };
  }
  const incomingLatestTokenUsage = normalizeLatestTokenUsage(
    snapshot?.latest_token_usage ??
      snapshot?.latestTokenUsage ??
      asRecord(payload)?.latest_token_usage ??
      asRecord(payload)?.latestTokenUsage ??
      memoryRecord?.latest_token_usage ??
      memoryRecord?.latestTokenUsage,
  );
  const usageExplicitlyNull =
    Boolean(snapshot) &&
    ((Object.prototype.hasOwnProperty.call(snapshot, 'latest_token_usage') &&
      snapshot!.latest_token_usage == null) ||
      (Object.prototype.hasOwnProperty.call(snapshot, 'latestTokenUsage') &&
        snapshot!.latestTokenUsage == null));
  const mapped: Partial<BootstrapData> = {
    conversation: mapConversation(
      snapshot?.messages,
      current.conversation,
      incomingWorkspaceId,
      currentWorkspaceId,
    ),
    ...(incomingLatestTokenUsage
      ? { latestTokenUsage: incomingLatestTokenUsage }
      : usageExplicitlyNull || workspaceChanged
        ? { latestTokenUsage: undefined }
        : {}),
    profile: mappedProfile,
    ...(mappedMemory.globalUserProfile
      ? { globalUserProfile: mappedMemory.globalUserProfile }
      : {}),
    ...(mappedMemory.userRelationshipMaturity
      ? { userRelationshipMaturity: mappedMemory.userRelationshipMaturity }
      : {}),
    plan: mappedPlan,
    stageMaterials: planMappers.mapStageMaterials(snapshot, current, incomingWorkspaceId, currentWorkspaceId),
    globalPlan: planMappers.mapGlobalPlan(
      firstPresentRecordValue(snapshot, ['global_plan', 'globalPlan']),
      current.globalPlan,
      language,
    ),
    projectPlanLink: planMappers.mapGlobalPlanProjectLink(
      firstPresentRecordValue(snapshot, ['project_plan_link', 'projectPlanLink']),
      current.projectPlanLink,
    ),
    task: planMappers.mapTask(
      planMappers.resolveCurrentTaskPayload(snapshot, memoryRecord),
      current.task,
      incomingWorkspaceId,
      currentWorkspaceId,
      language,
    ),
    evaluation: planMappers.mapEvaluation(
      snapshot?.evaluation,
      current.evaluation,
      incomingWorkspaceId,
      currentWorkspaceId,
      language,
    ),
    memory: {
      ...mappedMemory,
      activeThread:
        mapActiveThread(
          memoryRecord?.active_thread,
          workspaceIdsChanged(incomingWorkspaceId, currentWorkspaceId)
            ? undefined
            : mappedMemory.activeThread,
          incomingWorkspaceId,
          currentWorkspaceId,
        ) ??
        (workspaceIdsChanged(incomingWorkspaceId, currentWorkspaceId)
          ? undefined
          : mappedMemory.activeThread),
      memoryEvidence:
        asStringArray(memoryRecord?.memory_evidence) ?? mappedMemory.memoryEvidence,
    },
    workspaceTrainingState: mapWorkspaceTrainingState(memoryRecord, current.workspaceTrainingState),
    coachingState: planMappers.mapCoachingState(
      snapshot?.coaching_state,
      current.coachingState,
      incomingWorkspaceId,
      currentWorkspaceId,
    ),
    learnerState: planMappers.mapLearnerState(
      snapshot?.learner_state ?? asRecord(payload)?.learner_state,
      current.learnerState,
      incomingWorkspaceId,
      currentWorkspaceId,
    ),
    affectState: planMappers.mapAffectState(
      snapshot?.affect_state ?? asRecord(payload)?.affect_state,
      current.affectState,
      incomingWorkspaceId,
      currentWorkspaceId,
    ),
    teachingDecision: planMappers.mapTeachingDecision(
      snapshot?.teaching_decision ?? asRecord(payload)?.teaching_decision,
      current.teachingDecision,
      incomingWorkspaceId,
      currentWorkspaceId,
    ),
    toneDecision: planMappers.mapToneDecision(
      snapshot?.tone_decision ?? asRecord(payload)?.tone_decision,
      current.toneDecision,
      incomingWorkspaceId,
      currentWorkspaceId,
    ),
    implementationGuide: planMappers.mapImplementationGuide(
      snapshot?.implementation_guide ?? asRecord(payload)?.implementation_guide,
      current.implementationGuide,
      incomingWorkspaceId,
      currentWorkspaceId,
    ),
    projectIdeas: planMappers.mapProjectIdeas(
      snapshot?.project_ideas ?? asRecord(payload)?.project_ideas,
      current.projectIdeas,
      incomingWorkspaceId,
      currentWorkspaceId,
      language,
    ),
    projectAdaptationGuide: planMappers.mapProjectAdaptationGuide(
      snapshot?.project_adaptation_guide ??
        snapshot?.adaptation_guide ??
        asRecord(payload)?.project_adaptation_guide ??
        asRecord(payload)?.adaptation_guide,
      current.projectAdaptationGuide,
      incomingWorkspaceId,
      currentWorkspaceId,
    ),
    projectSources: planMappers.mapProjectSources(
      snapshot?.project_sources ?? asRecord(payload)?.project_sources,
      current.projectSources,
      incomingWorkspaceId,
      currentWorkspaceId,
    ),
    principleNotes: planMappers.mapPrincipleNote(
      snapshot?.principle_notes ??
        snapshot?.principle_note ??
        asRecord(payload)?.principle_notes ??
        asRecord(payload)?.principle_note,
      current.principleNotes,
      incomingWorkspaceId,
      currentWorkspaceId,
    ),
    coachTurn: planMappers.mapCoachTurn(
      asRecord(payload)?.coach_turn,
      undefined,
      current.coachTurn,
      incomingWorkspaceId,
      currentWorkspaceId,
    ),
    coachFocus: planMappers.mapCoachFocus(
      snapshot?.coach_focus ?? asRecord(payload)?.coach_focus,
      undefined,
      current.coachFocus,
      incomingWorkspaceId,
      currentWorkspaceId,
    ),
    coachOrientation: planMappers.mapCoachOrientation(
      snapshot?.coach_orientation ?? snapshot?.coachOrientation ?? asRecord(snapshot?.memory)?.workspace,
      workspaceIdsChanged(incomingWorkspaceId, currentWorkspaceId) ? undefined : current.coachOrientation,
    ),
    planRuntimeStatus: mappedPlanRuntimeStatus,
    nextStepHint: planMappers.mapNextStepHint(
      asRecord(payload)?.next_step_hint ?? planRuntimeStatus?.next_step_hint,
      current.nextStepHint,
      incomingWorkspaceId,
      currentWorkspaceId,
      planMappers.turnRequiresConfirmationFrom(asRecord(payload), snapshot),
    ),
    ...wdRecovery.mapReviewQueueChrome(
      snapshot?.review_queue_summary ?? snapshot?.reviewQueueSummary,
      snapshot?.next_review_due ?? snapshot?.nextReviewDue,
      workspaceIdsChanged(incomingWorkspaceId, currentWorkspaceId) ? undefined : current.reviewQueueSummary,
      workspaceIdsChanged(incomingWorkspaceId, currentWorkspaceId) ? undefined : current.nextReviewDue,
      incomingWorkspaceId,
      currentWorkspaceId,
    ),
    resources: mapResources(
      snapshot?.memory ? asRecord(snapshot.memory)?.resources : snapshot?.resources,
      wdRecovery.leftoverLibraryFallbackIsNotLiveForBoundPlan(current.resources, asRecord(memoryRecord?.workspace))
        ? []
        : current.resources,
      incomingWorkspaceId,
      currentWorkspaceId,
      language,
    ),
    suggestedActions: mapSuggestedActions(
      firstPresentRecordValue(snapshot, ['suggested_actions', 'suggestedActions']) ??
        firstPresentRecordValue(asRecord(payload), ['suggested_actions', 'suggestedActions']),
      workspaceIdsChanged(incomingWorkspaceId, currentWorkspaceId) ? [] : current.suggestedActions,
    ),
    providerConfig: {
      ...current.providerConfig,
      lastTestResult: wdRecovery.lastTestForRecoveryScope(
        current.providerConfig.lastTestResult,
        mappedMemory.workspace,
        recoveryScopeFromProvider(incomingWorkspaceId, current.providerConfig),
        currentWorkspaceId,
      ),
    },
    streamingState: wdRecovery.mapRecoveredStreamingState(
      mappedMemory.workspace,
      current.streamingState,
      recoveryScopeFromProvider(incomingWorkspaceId, current.providerConfig),
      currentWorkspaceId,
    ),
  };
  const preserveHistory = snapshot?.session_history_restored === true ||
    snapshot?.sessionHistoryRestored === true ||
    (!workspaceIdsChanged(incomingWorkspaceId, currentWorkspaceId) && current.sessionHistoryRestored === true);
  mapped.sessionHistoryRestored = preserveHistory;
  // A live library focus survives snapshot refreshes; it is content the
  // learner opened, not plan chrome.
  mapped.liveResourceFocus = current.liveResourceFocus === true;
  const projectedMapped = wdRecovery.applyAuthoritativeWorkspaceProjection(
    current,
    mapped,
    snapshot?.workspace_projection ?? snapshot?.workspaceProjection,
    incomingWorkspaceId,
    currentWorkspaceId,
  );
  return wdRecovery.applyLeftoverBoundPlanFiveViewOmit(current,
    wdRecovery.applyLeftoverNotLiveTaskGuideFocus(projectedMapped, preserveHistory));
}

const EMPTY_WORKSPACE_TRANSFER_ID = '__trainer_empty_workspace__';

export function resetWorkbenchAfterRuntimeDataChange(
  state: TrainerHostState,
  incomingWorkspaceId?: string,
): Partial<BootstrapData> {
  // Backups retain context IDs. A different database must not inherit even
  // same-context fallbacks from the previous dataset.
  const current = state.bootstrap;
  const reset = createDefaultBootstrapData(
    state.workspace,
    state.provider,
    state.sidecar,
    state.bootstrap.memory.workspace?.responseLanguage,
  );
  return {
    ...reset,
    runtimeDataGeneration: randomUUID(),
    workspaceProjection: undefined,
    globalPlan: undefined,
    projectPlanLink: undefined,
    stageMaterials: undefined,
    deletedResources: undefined,
    resourceSearch: undefined,
    connection: current.connection,
    providerConfig: current.providerConfig,
    liveContext: current.liveContext,
    plan: { ...reset.plan, id: '', title: '', summary: '' },
    task: { ...reset.task, id: '', title: '', description: '' },
    memory: {
      ...reset.memory,
      workspace: {
        workspaceId: incomingWorkspaceId,
        responseLanguage: current.memory.workspace?.responseLanguage,
        windowTrusted: state.workspace.trusted,
        trainerWorkspace: current.memory.workspace?.trainerWorkspace,
        resourceSandbox: current.memory.workspace?.resourceSandbox,
      },
    },
    workspaceTrainingState: { workspaceId: incomingWorkspaceId },
    sessionLabel: '',
    sessionHistoryRestored: false,
    latestTokenUsage: undefined,
  };
}

export function failClosedWorkbenchAfterWorkspaceTransfer(
  current: BootstrapData,
  incomingWorkspaceId?: string,
): Partial<BootstrapData> {
  const previousWorkspaceId =
    current.workspaceTrainingState?.workspaceId ?? current.memory.workspace?.workspaceId;
  const incomingId = incomingWorkspaceId?.trim() || undefined;
  const previousId = previousWorkspaceId?.trim() || undefined;
  const sameWorkspace = Boolean(incomingId) && Boolean(previousId) && incomingId === previousId;
  const unscopedCurrent = Boolean(incomingId) && !previousId;
  if (sameWorkspace || unscopedCurrent) {
    const scopedCurrent = unscopedCurrent
      ? {
          ...current,
          memory: {
            ...current.memory,
            workspace: {
              ...current.memory.workspace,
              workspaceId: incomingId,
            },
          },
        }
      : current;
    return mergeMemorySummary(scopedCurrent, {
      context_id: incomingId,
      plan_runtime_status: {
        revision: 1,
      },
      memory: {
        workspace: {
          workspace_id: incomingId,
        },
      },
    });
  }

  const stampedCurrent: BootstrapData = {
    ...current,
    memory: {
      ...current.memory,
      workspace: {
        ...current.memory.workspace,
        workspaceId: previousId || `${EMPTY_WORKSPACE_TRANSFER_ID}-previous`,
      },
    },
    workspaceTrainingState: {
      ...(current.workspaceTrainingState ?? {}),
      workspaceId: previousId || `${EMPTY_WORKSPACE_TRANSFER_ID}-previous`,
    },
  };
  const scopedIncomingId = incomingId ?? EMPTY_WORKSPACE_TRANSFER_ID;
  const patch = mergeMemorySummary(stampedCurrent, {
    context_id: scopedIncomingId,
    plan_runtime_status: {
      revision: 1,
    },
    memory: {
      workspace: {
        workspace_id: scopedIncomingId,
      },
    },
  });
  if (incomingId) {
    return patch;
  }
  const mappedMemory = patch.memory ?? current.memory;
  return {
    ...patch,
    memory: {
      ...mappedMemory,
      workspace: {
        ...mappedMemory.workspace,
        workspaceId: undefined,
      },
    },
    workspaceTrainingState: patch.workspaceTrainingState
      ? {
          ...patch.workspaceTrainingState,
          workspaceId: undefined,
        }
        : {
          workspaceId: undefined,
        },
  };
}

function mergeWorkspaceStampedSnapshot(
  current: BootstrapData,
  payload: unknown,
  incomingWorkspaceId?: string,
): Partial<BootstrapData> {
  const record = asRecord(payload) ?? {};
  const incomingId =
    incomingWorkspaceId?.trim() ||
    asString(record.context_id) ||
    asString(record.contextId) ||
    undefined;
  // Explicit null from /session/start (leftover stored, not live) must clear — not fall back.
  const planExplicitlyNull =
    Object.prototype.hasOwnProperty.call(record, 'plan') && record.plan == null;
  const taskKey = Object.prototype.hasOwnProperty.call(record, 'current_task')
    ? 'current_task'
    : Object.prototype.hasOwnProperty.call(record, 'currentTask')
      ? 'currentTask'
      : Object.prototype.hasOwnProperty.call(record, 'task')
        ? 'task'
        : undefined;
  const taskExplicitlyNull = Boolean(taskKey && record[taskKey] == null);
  const plan = asRecord(record.plan);
  const task = asRecord(record.current_task ?? record.currentTask ?? record.task);
  const planStamp = asString(plan?.workspace_id) ?? asString(plan?.workspaceId);
  const taskStamp = asString(task?.workspace_id) ?? asString(task?.workspaceId);
  const scopedPlan = incomingId && plan && planStamp === incomingId ? record.plan : undefined;
  const scopedTask =
    incomingId && task && taskStamp === incomingId
      ? (record.current_task ?? record.currentTask ?? record.task)
      : undefined;
  const memoryRecord = asRecord(record.memory);
  // Never inject plan/current_task:undefined — hasOwn+==null is treated as explicit
  // leftover clear and strips live training chrome on /memory/summary refresh.
  const stamped: UnknownRecord = {
    ...record,
    context_id: incomingId,
    ...(memoryRecord
      ? {
          memory: {
            ...memoryRecord,
            workspace: {
              ...(asRecord(memoryRecord.workspace) ?? {}),
              workspace_id: incomingId,
            },
          },
        }
      : {}),
  };
  if (planExplicitlyNull) {
    stamped.plan = null;
  } else if (scopedPlan !== undefined) {
    stamped.plan = scopedPlan;
  } else {
    delete stamped.plan;
  }
  if (taskExplicitlyNull) {
    stamped.current_task = null;
    delete stamped.currentTask;
    delete stamped.task;
  } else if (scopedTask !== undefined) {
    stamped.current_task = scopedTask;
    delete stamped.currentTask;
    delete stamped.task;
  } else {
    delete stamped.current_task;
    delete stamped.currentTask;
    delete stamped.task;
  }
  const merged = mergeMemorySummary(current, stamped);
  if (Object.prototype.hasOwnProperty.call(record, 'goal')) {
    merged.goal = normalizeGoalSession(record.goal);
  }
  return merged;
}

export function mergeSessionStartSnapshot(
  current: BootstrapData,
  payload: unknown,
  incomingWorkspaceId?: string,
): Partial<BootstrapData> {
  return mergeWorkspaceStampedSnapshot(current, payload, incomingWorkspaceId);
}

export function mergeMemorySummarySnapshot(
  current: BootstrapData,
  payload: unknown,
  incomingWorkspaceId?: string,
): Partial<BootstrapData> {
  return mergeWorkspaceStampedSnapshot(current, payload, incomingWorkspaceId);
}

export function mergeSessionMessageSnapshot(
  current: BootstrapData,
  payload: unknown,
  userMessage: string,
  incomingWorkspaceId?: string,
  streamedReplyText = "",
): { sessionId?: string; patch: Partial<BootstrapData> } {
  const { sessionId, patch } = mergeSessionMessage(
    current,
    payload,
    userMessage,
    streamedReplyText,
  );
  const record = asRecord(payload) ?? {};
  const rawSnapshot = asRecord(record.snapshot) ?? record;
  const topProjection = record.workspace_projection ?? record.workspaceProjection;
  const snapshot =
    topProjection !== undefined &&
    rawSnapshot.workspace_projection === undefined &&
    rawSnapshot.workspaceProjection === undefined
      ? { ...rawSnapshot, workspace_projection: topProjection }
      : rawSnapshot;
  const stamped = mergeWorkspaceStampedSnapshot(current, snapshot, incomingWorkspaceId);
  return {
    sessionId,
    patch: {
      ...patch,
      plan: stamped.plan,
      task: stamped.task,
      ...(patch.latestTokenUsage === undefined && stamped.latestTokenUsage !== undefined
        ? { latestTokenUsage: stamped.latestTokenUsage }
        : {}),
      ...(stamped.workspaceProjection !== undefined
        ? { workspaceProjection: stamped.workspaceProjection }
        : {}),
    },
  };
}

export function mergeResourceRecords(
  current: BootstrapData,
  payload: unknown,
): Partial<BootstrapData> {
  const list = Array.isArray(payload) ? payload : [payload];
  const language = learnerResponseLanguage(current);
  return {
    resources: list
      .map((item) => mapResource(item, language))
      .filter((item): item is ResourceRecordView => item !== undefined)
      .reduce<ResourceRecordView[]>((accumulator, resource) => {
        const existingIndex = accumulator.findIndex((item) => item.id === resource.id);
        if (existingIndex >= 0) {
          accumulator[existingIndex] = mergeDefinedResourceFields(accumulator[existingIndex], resource);
        } else {
          accumulator.push(resource);
        }
        return accumulator;
      }, [...current.resources]),
  };
}

export function patchHostState(
  state: TrainerHostState,
  patch: Partial<BootstrapData>,
): TrainerHostState {
  const streamingState =
    patch.streamingState ?? state.streamingState ?? state.bootstrap.streamingState;
  return {
    ...state,
    streamingState,
    bootstrap: {
      ...state.bootstrap,
      ...patch,
      streamingState,
    },
  };
}

export { createDefaultBootstrapData, applyDerivedHostState, toBootstrapPayload, toOperationStatus, toLiveContext } from "./workbenchData/defaults";

export { mapResourceTrash, mapWorkspaceAuthority } from "./workbenchData/memoryAndResourceMappers";

export { normalizeGoalSession } from "../../../shared/src/snapshotMapper";
