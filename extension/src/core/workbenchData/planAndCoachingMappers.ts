import { normalizeStageMaterials } from "../../../../shared/src/models";
import { normalizeNextStepHint } from "../../../../shared/src/protocol";
import { normalizeCoachOrientationRecord } from "../../../../shared/src/coachOrientationGovernance";
import { mergeCanonicalUserProfile } from "../../../../shared/src/snapshotMapper";
import { normalizePlanRuntimeResumeState, selectPlanRuntimeForScope, planRuntimeStatusFromRecovery, selectNextStepHintForScope, selectCoachingAdaptationForScope, isCurrentForWorkspace, trainingRecordMatchesWorkspace } from "../../../../shared/src/workspaceRecoveryGovernance";
import type { ComposerLanguage } from "../../../../shared/src/types";
import type { AffectStateView, BootstrapData, EvaluationReportView, GlobalPlanProjectLinkView, GlobalPlanView, ImplementationGuideView, LearnerStateView, LearningPlanView, NextStepHintView, PlanRuntimeStatusView, PrincipleNoteView, ProjectAdaptationGuideView, ProjectIdeaView, ProjectSourceSuggestion, SubPlanView, TaskSpecView, TeachingDecisionView, ToneDecisionView, UserProfileView } from "../types";
import { asRecord, asString, asText, asNumber, asBoolean, asStringArray, asRecordArray, formatTimestamp, toLinkedContext, toAnswerPolicy, toReviewSeverity, toReviewSurfaceMode, toCoachingScenario, toCoachingMode, toTeachingMode, toLearnerSignal, toToneProfile, toTone, toVerbosityBias, toUrgencyLevel, toProjectIdeaKind, mapArtifactKinds, mapSuggestedActionTypes, type UnknownRecord } from "./coercion";
import { coachSurfaceText, workspaceIdsChanged, emptyLivePlan, emptyLiveCoachingState, emptyLiveEvaluation, emptyLiveLearnerState, emptyLiveTeachingDecision, emptyLiveAffectState, emptyLiveToneDecision, emptyLiveImplementationGuide, emptyLiveAdaptationGuide, emptyLivePrincipleNotes, emptyLiveCoachTurn, emptyLiveCoachFocus, emptyLiveTask, emptyLiveNextStepHint, emptyLiveCoachingAdaptation } from "./defaults";
import { recoveredPlanRuntimeFromSnapshot } from "./recovery";
import { workbenchFallbackCopy } from "./fallbackCopy";

export function mapProfile(
  value: unknown,
  fallback: UserProfileView,
  workspaceChanged = false,
): UserProfileView {
  const record = asRecord(value);
  const workspaceRecord = asRecord(record?.workspace);
  const scopedFallback = workspaceChanged
    ? {
        ...fallback,
        focusAreas: [],
        projectContext: undefined,
        targetProject: undefined,
        preferredRhythm: undefined,
        preferredLearningMode: undefined,
        onboardingRequest: undefined,
      }
    : fallback;
  if (!record) {
    return scopedFallback;
  }
  const goals =
    asStringArray(record.long_term_goals) ??
    (asString(record.long_term_goal) ? [asString(record.long_term_goal)!] : scopedFallback.goals);
  const preferredStyle = asString(record.teaching_style) ?? scopedFallback.preferredStyle;
  const answerPolicy = toAnswerPolicy(asString(record.answer_policy), scopedFallback.answerPolicy);
  const learnerName =
    asString(workspaceRecord?.learner_name) ??
    asString(workspaceRecord?.learnerName) ??
    scopedFallback.learnerName;
  const projectContext =
    asString(workspaceRecord?.project_context) ??
    asString(workspaceRecord?.projectContext) ??
    scopedFallback.projectContext;
  return {
    learnerName,
    goals,
    weeklyHours: asNumber(record.weekly_hours) ?? scopedFallback.weeklyHours,
    preferredStyle,
    answerPolicy,
    focusAreas: asStringArray(record.preferred_libraries) ?? scopedFallback.focusAreas,
    targetProject: asString(record.target_project) ?? projectContext ?? scopedFallback.targetProject,
    preferredRhythm:
      asString(workspaceRecord?.preferred_rhythm) ??
      asString(workspaceRecord?.preferredRhythm) ??
      scopedFallback.preferredRhythm,
    preferredLearningMode:
      asString(workspaceRecord?.preferred_learning_mode) ??
      asString(workspaceRecord?.preferredLearningMode) ??
      scopedFallback.preferredLearningMode,
    onboardingRequest:
      asString(workspaceRecord?.onboarding_request) ??
      asString(workspaceRecord?.onboardingRequest) ??
      scopedFallback.onboardingRequest,
    projectContext,
  };
}

export function applyWorkspaceProfileHints(
  profile: UserProfileView,
  workspace: BootstrapData['memory']['workspace'],
  memory?: Pick<
    BootstrapData['memory'],
    'globalUserProfile' | 'projectProfileOverride'
  >,
  workspaceChanged = false,
): UserProfileView {
  return mergeCanonicalUserProfile({
    snapshotProfile: profile,
    globalUserProfile: memory?.globalUserProfile,
    projectOverride: memory?.projectProfileOverride,
    memoryWorkspace: workspace,
    fallback: profile,
    workspaceChanged,
  });
}

export function mapStageMaterials(
  snapshot: Record<string, unknown> | undefined,
  current: BootstrapData,
  incomingWorkspaceId?: string,
  currentWorkspaceId?: string,
): NonNullable<BootstrapData['stageMaterials']> {
  if (snapshot?.plan === null) return {};
  const plan = asRecord(snapshot?.plan);
  const planId = asString(plan?.id ?? plan?.plan_id);
  const materials = snapshot?.stage_materials ?? snapshot?.stageMaterials;
  if (materials !== undefined) return normalizeStageMaterials(materials);
  return workspaceIdsChanged(incomingWorkspaceId, currentWorkspaceId)
    || (planId && planId !== current.plan.id) ? {} : current.stageMaterials ?? {};
}

export function mapPlan(
  value: unknown,
  fallback: LearningPlanView,
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
  language: ComposerLanguage = 'zh-CN',
): LearningPlanView {
  // Fail-closed: explicit null means no live plan (leftover may stay stored server-side).
  if (value === null) {
    return emptyLivePlan();
  }
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  const record = asRecord(value);
  if (!record || (incomingWorkspaceId && !trainingRecordMatchesWorkspace(record, incomingWorkspaceId))) {
    return workspaceChanged ? emptyLivePlan() : fallback;
  }
  const useFallback = !workspaceChanged;
  const stages = Array.isArray(record.stages)
    ? record.stages
    : Array.isArray(record.phases)
      ? record.phases
      : [];
  return {
    id: asString(record.id) ?? asString(record.plan_id) ?? (useFallback ? fallback.id : ''),
    title: asString(record.title) ?? (useFallback ? fallback.title : ''),
    frozen: asBoolean(record.frozen) ?? (useFallback ? fallback.frozen : false),
    cadence: asString(record.cadence) ?? asString(record.weekly_cadence) ?? (useFallback ? fallback.cadence : ''),
    summary: asString(record.summary) ?? asString(record.objective) ?? (useFallback ? fallback.summary : ''),
    currentStageId: asString(record.current_stage_id) ?? (useFallback ? fallback.currentStageId : undefined),
    currentStep: asString(record.current_step) ?? (useFallback ? fallback.currentStep : undefined),
    whyNow: asString(record.why_now) ?? (useFallback ? fallback.whyNow : undefined),
    verifyMethod: asStringArray(record.verify_method) ?? (useFallback ? fallback.verifyMethod : undefined),
    blockedReason: asString(record.blocked_reason) ?? (useFallback ? fallback.blockedReason : undefined),
    nextAfterCurrent: asString(record.next_after_current) ?? (useFallback ? fallback.nextAfterCurrent : undefined),
    revision: asNumber(record._plan_revision) ?? asNumber(record.revision) ?? (useFallback ? fallback.revision : undefined),
    stages: stages.map((stage, index) => mapPlanStage(stage, index, language)),
  };
}

export function mapCurrentFocus(
  value: unknown,
  fallback: string,
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
  memoryRecord?: UnknownRecord,
): string {
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  const incomingFocus = asString(value);
  if (incomingFocus) {
    return incomingFocus;
  }
  const workspace = asRecord(memoryRecord?.workspace);
  const stored = workspace?.latest_coaching_focus ?? workspace?.latestCoachingFocus;
  if (incomingWorkspaceId && stored && trainingRecordMatchesWorkspace(stored, incomingWorkspaceId)) {
    return (
      asString(asRecord(stored)?.focus_area) ??
      asString(asRecord(stored)?.focusArea) ??
      asString(asRecord(stored)?.current_focus) ??
      ''
    );
  }
  return workspaceChanged ? '' : fallback;
}

export function resolveCurrentTaskPayload(
  snapshot: UnknownRecord | undefined,
  memoryRecord?: UnknownRecord,
): unknown {
  if (!snapshot) {
    return undefined;
  }
  // Explicit null from start/hydrate: do not fall back to leftover workspace task chrome.
  if (Object.prototype.hasOwnProperty.call(snapshot, 'current_task') && snapshot.current_task == null) {
    return null;
  }
  if (Object.prototype.hasOwnProperty.call(snapshot, 'currentTask') && snapshot.currentTask == null) {
    return null;
  }
  if (Object.prototype.hasOwnProperty.call(snapshot, 'task') && snapshot.task == null) {
    return null;
  }
  const workspace =
    asRecord(memoryRecord?.workspace) ?? asRecord(asRecord(snapshot?.memory)?.workspace);
  const candidates = [
    snapshot?.current_task,
    snapshot?.currentTask,
    workspace?.latest_current_task,
    workspace?.latestCurrentTask,
    workspace?.current_task,
    workspace?.currentTask,
  ];
  for (const candidate of candidates) {
    if (asRecord(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

export function mapPlanRuntimeStatus(
  value: unknown,
  snapshot: UnknownRecord | undefined,
  fallback: BootstrapData['planRuntimeStatus'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['planRuntimeStatus'] {
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  const scopedFallback = workspaceChanged ? undefined : fallback;
  let incomingRecord = asRecord(value);
  if (incomingWorkspaceId && incomingRecord) {
    const incomingWorkspaceStamp =
      asString(incomingRecord.workspace_id) ?? asString(incomingRecord.workspaceId);
    if (workspaceChanged) {
      if (
        !isCurrentForWorkspace(
          { workspaceId: incomingWorkspaceStamp || undefined },
          incomingWorkspaceId,
        )
      ) {
        incomingRecord = undefined;
      }
    } else if (!trainingRecordMatchesWorkspace(incomingRecord, incomingWorkspaceId)) {
      incomingRecord = undefined;
    }
  }
  const latestRuntime = recoveredPlanRuntimeFromSnapshot(snapshot);
  const latestOverlay = incomingWorkspaceId
    ? planRuntimeStatusFromRecovery(latestRuntime, incomingWorkspaceId)
    : undefined;
  const incomingOverlay =
    incomingWorkspaceId && incomingRecord
      ? planRuntimeStatusFromRecovery(incomingRecord, incomingWorkspaceId)
      : incomingRecord?.recovered === true
        ? planRuntimeStatusFromRecovery(
            incomingRecord,
            asString(incomingRecord.workspace_id) ?? asString(incomingRecord.workspaceId) ?? '',
          )
        : undefined;
  const overlay = latestOverlay ?? incomingOverlay;
  const recovered = incomingWorkspaceId
    ? selectPlanRuntimeForScope(latestRuntime, { workspaceId: incomingWorkspaceId })
    : latestRuntime;
  const record = incomingRecord ?? asRecord(recovered);
  if (!record) {
    if (!snapshot) {
      return scopedFallback;
    }
    const derivedCurrentStage = deriveCurrentStageFromSnapshot(snapshot);
    const reviewQueueSummary =
      asString(snapshot.review_queue_summary) ?? scopedFallback?.reviewQueueSummary;
    const nextReviewDue =
      asString(snapshot.next_review_due) ?? scopedFallback?.nextReviewDue;
    if (!derivedCurrentStage && !reviewQueueSummary && !nextReviewDue) {
      return scopedFallback;
    }
    return {
      currentStage: derivedCurrentStage ?? scopedFallback?.currentStage,
      currentMainThread: scopedFallback?.currentMainThread,
      reviewPoints: scopedFallback?.reviewPoints ?? [],
      coachJudgment: scopedFallback?.coachJudgment,
      nextTrainingAction: scopedFallback?.nextTrainingAction,
      reviewQueueSummary,
      nextReviewDue,
    };
  }

  const currentStage = asRecord(record.current_stage);
  const currentMainThread = asRecord(record.current_main_thread);
  const coachJudgment = asRecord(record.coach_judgment);
  const reviewPoints: PlanRuntimeStatusView['reviewPoints'] = Array.isArray(record.review_points)
    ? record.review_points.reduce<PlanRuntimeStatusView['reviewPoints']>((items, point) => {
        const pointRecord = asRecord(point);
        if (!pointRecord) {
          return items;
        }
        items.push({
          concept: asString(pointRecord.concept) ?? '',
          reason: asString(pointRecord.reason) ?? '',
          severity: toReviewSeverity(asString(pointRecord.severity)),
          dueAt: asString(pointRecord.due_at) ?? undefined,
          source: asString(pointRecord.source) ?? undefined,
          surfaceMode: toReviewSurfaceMode(asString(pointRecord.surface_mode)),
          taskHint: asString(pointRecord.task_hint) ?? undefined,
          focusArea: asString(pointRecord.focus_area) ?? undefined,
          linkedContext: toLinkedContext(pointRecord.linked_context),
          intervalDays: asNumber(pointRecord.interval_days) ?? undefined,
          masteryScore: asNumber(pointRecord.mastery_score) ?? undefined,
        });
        return items;
      }, [])
    : (scopedFallback?.reviewPoints ?? []);

  return {
    currentStage: overlay
      ? overlay.currentStep && currentStage
        ? {
            id: asString(currentStage.id) ?? undefined,
            title: asString(currentStage.title) ?? undefined,
            goal: asString(currentStage.goal) ?? undefined,
            status: asString(currentStage.status) ?? undefined,
          }
        : undefined
      : currentStage
      ? {
          id: asString(currentStage.id) ?? undefined,
          title: asString(currentStage.title) ?? undefined,
          goal: asString(currentStage.goal) ?? undefined,
          status: asString(currentStage.status) ?? undefined,
        }
      : deriveCurrentStageFromSnapshot(snapshot) ?? scopedFallback?.currentStage,
    currentMainThread: currentMainThread
      ? {
          scenario: asString(currentMainThread.scenario) ?? undefined,
          focusArea:
            overlay && !overlay.currentStep
              ? undefined
              : asString(currentMainThread.focus_area) ?? undefined,
          summary: asString(currentMainThread.summary) ?? undefined,
          nextStep: asString(currentMainThread.next_step) ?? undefined,
          blocker: overlay
            ? overlay.blockedReason
            : asString(currentMainThread.blocker) ?? undefined,
          currentStep: overlay
            ? overlay.currentStep
            : asString(currentMainThread.current_step) ??
              asString(record.current_step) ??
              undefined,
          whyNow: overlay
            ? overlay.whyNow
            : asString(currentMainThread.why_now) ?? asString(record.why_now) ?? undefined,
          verifyMethod: overlay
            ? overlay.verifyMethod
            : asStringArray(currentMainThread.verify_method) ??
              asStringArray(record.verify_method) ??
              undefined,
          blockedReason: overlay
            ? overlay.blockedReason
            : asString(currentMainThread.blocked_reason) ??
              asString(record.blocked_reason) ??
              asString(currentMainThread.blocker) ??
              undefined,
          nextAfterCurrent: overlay
            ? overlay.nextAfterCurrent
            : asString(currentMainThread.next_after_current) ??
              asString(record.next_after_current) ??
              undefined,
          verifiedResult: asString(currentMainThread.verified_result) ?? undefined,
        }
      : overlay
        ? undefined
        : scopedFallback?.currentMainThread,
    reviewPoints,
    coachJudgment: coachJudgment
      ? {
          summary: asString(coachJudgment.summary) ?? undefined,
          teachingGoal: coachSurfaceText(coachJudgment.teaching_goal) ?? undefined,
          interventionStrategy: coachSurfaceText(coachJudgment.intervention_strategy) ?? undefined,
          supportStrategy: coachSurfaceText(coachJudgment.support_strategy) ?? undefined,
          resumeThread: coachSurfaceText(coachJudgment.resume_thread) ?? undefined,
        }
      : scopedFallback?.coachJudgment,
    nextTrainingAction:
      overlay && !overlay.currentStep
        ? undefined
        : asString(record.next_training_action) ??
          (overlay ? undefined : scopedFallback?.nextTrainingAction),
    reviewQueueSummary:
      coachSurfaceText(record.review_queue_summary) ??
      coachSurfaceText(snapshot?.review_queue_summary) ??
      scopedFallback?.reviewQueueSummary,
    nextReviewDue:
      asString(record.next_review_due) ??
      asString(snapshot?.next_review_due) ??
      scopedFallback?.nextReviewDue,
    currentStep: overlay
      ? overlay.currentStep
      : asString(record.current_step) ??
        asString(currentMainThread?.current_step) ??
        (record.recovered === true ? undefined : scopedFallback?.currentStep),
    whyNow: overlay
      ? overlay.whyNow
      : asString(record.why_now) ??
        asString(currentMainThread?.why_now) ??
        (record.recovered === true ? undefined : scopedFallback?.whyNow),
    verifyMethod: overlay
      ? overlay.verifyMethod
      : asStringArray(record.verify_method) ??
        asStringArray(currentMainThread?.verify_method) ??
        (record.recovered === true ? undefined : scopedFallback?.verifyMethod),
    blockedReason: overlay
      ? overlay.blockedReason
      : asString(record.blocked_reason) ??
        asString(currentMainThread?.blocked_reason) ??
        asString(currentMainThread?.blocker) ??
        (record.recovered === true ? undefined : scopedFallback?.blockedReason),
    nextAfterCurrent: overlay
      ? overlay.nextAfterCurrent
      : asString(record.next_after_current) ??
        asString(currentMainThread?.next_after_current) ??
        (record.recovered === true ? undefined : scopedFallback?.nextAfterCurrent),
    nextStepHint: mapNextStepHint(
      record.next_step_hint,
      scopedFallback?.nextStepHint,
      incomingWorkspaceId,
      previousWorkspaceId,
    ),
    recovered: overlay ? true : record.recovered === true,
    currentStageId: overlay
      ? overlay.currentStep
        ? overlay.currentStageId
        : undefined
      : asString(record.current_stage_id) ??
        asString(record.currentStageId) ??
        undefined,
    resumeState:
      overlay?.resumeState ??
      normalizePlanRuntimeResumeState(record.resume_state ?? record.resumeState) ??
      (record.recovered === true || overlay ? 'interrupted' : undefined),
    requestId:
      overlay?.requestId ??
      asString(record.request_id) ??
      asString(record.requestId) ??
      undefined,
    revision: overlay?.revision ?? asNumber(record.revision) ?? undefined,
    verifyPlanAdvance: mapVerifyPlanAdvance(
      record.verify_plan_advance ?? record.verifyPlanAdvance,
      scopedFallback?.verifyPlanAdvance,
    ),
  } satisfies PlanRuntimeStatusView;
}

function mapVerifyPlanAdvance(
  value: unknown,
  fallback: PlanRuntimeStatusView['verifyPlanAdvance'],
): PlanRuntimeStatusView['verifyPlanAdvance'] {
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }
  const what = asString(record.what) ?? '';
  const why = asString(record.why) ?? '';
  const next = asString(record.next) ?? '';
  if (!what && !why && !next && record.advanced !== true && record.advanced !== false) {
    return fallback;
  }
  return {
    advanced: record.advanced === true,
    what: what || undefined,
    why: why || undefined,
    next: next || undefined,
    planId: asString(record.plan_id) ?? asString(record.planId) ?? null,
  };
}

export function mapNextStepHint(
  value: unknown,
  fallback: BootstrapData['nextStepHint'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
  turnRequiresConfirmation?: boolean,
): BootstrapData['nextStepHint'] {
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  if (workspaceChanged) {
    const scoped = incomingWorkspaceId
      ? selectNextStepHintForScope(value, { workspaceId: incomingWorkspaceId })
      : undefined;
    if (!scoped) {
      return emptyLiveNextStepHint();
    }
  }
  const record = asRecord(value);
  if (
    incomingWorkspaceId &&
    record &&
    !trainingRecordMatchesWorkspace(record, incomingWorkspaceId)
  ) {
    return workspaceChanged ? emptyLiveNextStepHint() : fallback;
  }
  const normalized = normalizeNextStepHint(value);
  if (!normalized) {
    return workspaceChanged ? emptyLiveNextStepHint() : fallback;
  }
  const useFallback = !workspaceChanged;
  return {
    title: normalized.title,
    summary: normalized.summary ?? (useFallback ? fallback?.summary : undefined),
    recommendedAction: normalized.recommendedAction ?? (useFallback ? fallback?.recommendedAction : undefined),
    focusArea: normalized.focusArea ?? (useFallback ? fallback?.focusArea : undefined),
    prompt: normalized.prompt ?? (useFallback ? fallback?.prompt : undefined),
    resumeThread: normalized.resumeThread ?? (useFallback ? fallback?.resumeThread : undefined),
    source: normalized.source ?? (useFallback ? fallback?.source : undefined),
    continueIn: normalized.continueIn ?? (useFallback ? fallback?.continueIn : undefined),
    verification: normalized.verification ?? (useFallback ? fallback?.verification : undefined),
    requiresConfirmation:
      turnRequiresConfirmation ?? (useFallback ? fallback?.requiresConfirmation : undefined),
  } satisfies NextStepHintView;
}

/**
 * Turn-level grounding downgrade marker, read from the payload's coach turn or
 * the agent_meta stamp (§2.5⑤). Shared by the next-step-hint carriers so a
 * downgraded turn shows the marker however the hint is populated.
 */
export function turnRequiresConfirmationFrom(
  record: UnknownRecord | undefined,
  snapshot: UnknownRecord | undefined,
): boolean | undefined {
  const coachTurnRecord =
    asRecord(record?.coach_turn) ??
    asRecord(record?.coachTurn) ??
    asRecord(snapshot?.coach_turn) ??
    asRecord(snapshot?.coachTurn);
  const agentMeta = asRecord(record?.agent_meta ?? record?.agentMeta ?? record?.agent);
  return (
    asBoolean(coachTurnRecord?.requires_confirmation) ??
    asBoolean(coachTurnRecord?.requiresConfirmation) ??
    asBoolean(agentMeta?.next_step_requires_confirmation) ??
    asBoolean(agentMeta?.nextStepRequiresConfirmation)
  );
}

function deriveCurrentStageFromSnapshot(snapshot: UnknownRecord | undefined) {
  const plan = asRecord(snapshot?.plan);
  const stages = Array.isArray(plan?.stages) ? plan.stages : [];
  const currentStageId = asString(plan?.current_stage_id);
  const activeStage = stages.find((stage) => {
    const record = asRecord(stage);
    const stageId = asString(record?.id);
    const status = asString(record?.status);
    return stageId === currentStageId || status === 'active';
  });
  const record = asRecord(activeStage);
  if (!record) {
    return undefined;
  }
  return {
    id: asString(record.id) ?? undefined,
    title: asString(record.title) ?? undefined,
    goal: asString(record.goal) ?? undefined,
    status: asString(record.status) ?? undefined,
  };
}

function mapPlanStage(
  value: unknown,
  index: number,
  language: ComposerLanguage = 'zh-CN',
) {
  const record = asRecord(value);
  const rawStatus = asString(record?.status);
  const resourceIds = asStringArray(record?.resources);
  return {
    id: asString(record?.id) ?? `stage-${index + 1}`,
    title: asString(record?.title) ?? workbenchFallbackCopy(language, 'planStageTitle', { index: index + 1 }),
    ...(resourceIds?.length ? { resourceIds } : {}),
    objective:
      asString(record?.goal) ??
      asString(record?.objective) ??
      asString(record?.completion_signal) ??
      workbenchFallbackCopy(language, 'planStageObjective'),
    status:
      rawStatus === 'completed'
        ? 'done'
        : rawStatus === 'active'
          ? 'active'
          : 'queued',
  } as const;
}

export function mapTask(
  value: unknown,
  fallback: TaskSpecView,
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
  language: ComposerLanguage = 'zh-CN',
): TaskSpecView {
  if (value === null) {
    return emptyLiveTask();
  }
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  const record = asRecord(value);
  if (!record || (incomingWorkspaceId && !trainingRecordMatchesWorkspace(record, incomingWorkspaceId))) {
    return workspaceChanged ? emptyLiveTask() : fallback;
  }
  const useFallback = !workspaceChanged;
  return {
    id: asString(record.id) ?? (useFallback ? fallback.id : ''),
    title: asString(record.title) ?? (useFallback ? fallback.title : ''),
    description:
      asString(record.natural_language_goal) ??
      asString(record.naturalLanguageGoal) ??
      asString(record.description) ??
      (useFallback ? fallback.description : ''),
    constraints: asStringArray(record.constraints) ?? (useFallback ? fallback.constraints : []),
    acceptanceCriteria:
      asStringArray(record.outputs) ??
      asStringArray(record.verification_strategy) ??
      (useFallback ? fallback.acceptanceCriteria : []),
    nextActionLabel: useFallback
      ? fallback.nextActionLabel || workbenchFallbackCopy(language, 'taskNextActionLabel')
      : '',
  };
}

export function mapEvaluation(
  value: unknown,
  fallback: EvaluationReportView,
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
  language: ComposerLanguage = 'zh-CN',
): EvaluationReportView {
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  const record = asRecord(value);
  if (!record || (incomingWorkspaceId && !trainingRecordMatchesWorkspace(record, incomingWorkspaceId))) {
    return workspaceChanged ? emptyLiveEvaluation() : fallback;
  }
  const useFallback = !workspaceChanged;
  const checks = [
    ...mapEvaluationChecks(record.static_checks, language),
    ...mapEvaluationChecks(record.dynamic_checks, language),
    ...mapEvaluationChecks(record.semantic_checks, language),
  ];
  const passCount = checks.filter((check) => check.status === 'pass').length;
  const passRate = checks.length === 0 ? 0 : passCount / checks.length;

  return {
    headline: checks.length
      ? workbenchFallbackCopy(language, 'evaluationChecksPassedHeadline', {
          passed: passCount,
          total: checks.length,
        })
      : (useFallback ? fallback.headline : ''),
    summary: asString(record.summary) ?? (useFallback ? fallback.summary : ''),
    passRate,
    updatedAt: formatTimestamp(new Date().toISOString()),
    checks,
    nextStep: asString(record.next_step) ?? (useFallback ? fallback.nextStep : ''),
  };
}

function mapEvaluationChecks(
  value: unknown,
  language: ComposerLanguage = 'zh-CN',
): EvaluationReportView['checks'] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map((item, index) => {
    const record = asRecord(item);
    const rawStatus = asString(record?.status);
    return {
      id: asString(record?.id) ?? `check-${index + 1}`,
      label: asString(record?.label) ?? workbenchFallbackCopy(language, 'evaluationCheckLabel', { index: index + 1 }),
      status:
        rawStatus === 'passed'
          ? 'pass'
          : rawStatus === 'failed'
            ? 'fail'
            : rawStatus === 'warning'
              ? 'warn'
              : 'pending',
      detail: asString(record?.detail) ?? '',
    } as const;
  });
}

export function mapCoachingAdaptation(
  value: unknown,
  fallback: BootstrapData['memory']['coachingAdaptation'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['memory']['coachingAdaptation'] {
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  if (workspaceChanged) {
    const scoped = incomingWorkspaceId
      ? selectCoachingAdaptationForScope(value, { workspaceId: incomingWorkspaceId })
      : undefined;
    if (!scoped) {
      return emptyLiveCoachingAdaptation();
    }
  }
  const record = asRecord(value);
  if (
    incomingWorkspaceId &&
    record &&
    !trainingRecordMatchesWorkspace(record, incomingWorkspaceId)
  ) {
    return workspaceChanged ? emptyLiveCoachingAdaptation() : fallback;
  }
  if (!record) {
    return workspaceChanged ? emptyLiveCoachingAdaptation() : fallback;
  }
  const useFallback = !workspaceChanged;
  const challenge = asText(record.challenge_level) ?? asText(record.challengeLevel);
  const hintDepth = asText(record.hint_depth) ?? asText(record.hintDepth);
  const reviewUrgency = asText(record.review_urgency) ?? asText(record.reviewUrgency);
  const explanationMode = asText(record.explanation_mode) ?? asText(record.explanationMode);
  const nextStepBias = asText(record.next_step_bias) ?? asText(record.nextStepBias);
  const difficulty = asText(record.difficulty);
  const explanationDepth = asText(record.explanation_depth) ?? asText(record.explanationDepth);
  const codeReveal = asText(record.code_reveal) ?? asText(record.codeReveal);
  const practiceType = asText(record.practice_type) ?? asText(record.practiceType);
  const reviewFrequency = asText(record.review_frequency) ?? asText(record.reviewFrequency);
  const materialRecommendation =
    asText(record.material_recommendation) ?? asText(record.materialRecommendation);
  const nextPlanStep = asText(record.next_plan_step) ?? asText(record.nextPlanStep);
  const pedagogyMode = asText(record.pedagogy_mode) ?? asText(record.pedagogyMode);
  const timeBudget = asText(record.time_budget) ?? asText(record.timeBudget);
  const projectComplexity = asText(record.project_complexity) ?? asText(record.projectComplexity);
  const taskUrgency = asText(record.task_urgency) ?? asText(record.taskUrgency);
  const pressureBlocksLiveObjectMint =
    asBoolean(record.pressure_blocks_live_object_mint) ??
    asBoolean(record.pressureBlocksLiveObjectMint);
  const streakBlocksLiveObjectMint =
    asBoolean(record.streak_blocks_live_object_mint) ??
    asBoolean(record.streakBlocksLiveObjectMint);
  const closedLoopReturnBlocksTaskMint =
    asBoolean(record.closed_loop_return_blocks_task_mint) ??
    asBoolean(record.closedLoopReturnBlocksTaskMint);
  return {
    challengeLevel:
      challenge === 'lower' || challenge === 'raise' || challenge === 'steady'
        ? challenge
        : useFallback
          ? fallback?.challengeLevel
          : undefined,
    hintDepth:
      hintDepth === 'direct' || hintDepth === 'guided' || hintDepth === 'lighter'
        ? hintDepth
        : useFallback
          ? fallback?.hintDepth
          : undefined,
    reviewUrgency:
      reviewUrgency === 'high' || reviewUrgency === 'normal' || reviewUrgency === 'low'
        ? reviewUrgency
        : useFallback
          ? fallback?.reviewUrgency
          : undefined,
    explanationMode:
      explanationMode === 'rebuild' || explanationMode === 'grounded' || explanationMode === 'transfer'
        ? explanationMode
        : useFallback
          ? fallback?.explanationMode
          : undefined,
    nextStepBias:
      nextStepBias === 'shrink' || nextStepBias === 'steady' || nextStepBias === 'widen'
        ? nextStepBias
        : useFallback
          ? fallback?.nextStepBias
          : undefined,
    summary: asString(record.summary) ?? (useFallback ? fallback?.summary : ''),
    evidence: asStringArray(record.evidence) ?? (useFallback ? fallback?.evidence : []),
    difficulty:
      difficulty === 'easy' || difficulty === 'medium' || difficulty === 'hard'
        ? difficulty
        : useFallback
          ? fallback?.difficulty
          : undefined,
    hintCount:
      asNumber(record.hint_count) ??
      asNumber(record.hintCount) ??
      (useFallback ? fallback?.hintCount : undefined),
    explanationDepth:
      explanationDepth === 'rebuild' || explanationDepth === 'grounded' || explanationDepth === 'transfer'
        ? explanationDepth
        : useFallback
          ? fallback?.explanationDepth
          : undefined,
    codeReveal:
      codeReveal === 'full' || codeReveal === 'scaffold' || codeReveal === 'withhold'
        ? codeReveal
        : useFallback
          ? fallback?.codeReveal
          : undefined,
    practiceType:
      practiceType === 'recover' || practiceType === 'focused' || practiceType === 'stretch'
        ? practiceType
        : useFallback
          ? fallback?.practiceType
          : undefined,
    reviewFrequency:
      reviewFrequency === 'sooner' || reviewFrequency === 'normal' || reviewFrequency === 'later'
        ? reviewFrequency
        : useFallback
          ? fallback?.reviewFrequency
          : undefined,
    materialRecommendation:
      materialRecommendation === 'simpler' ||
      materialRecommendation === 'current' ||
      materialRecommendation === 'transfer'
        ? materialRecommendation
        : useFallback
          ? fallback?.materialRecommendation
          : undefined,
    nextPlanStep:
      nextPlanStep === 'shrink' || nextPlanStep === 'hold' || nextPlanStep === 'widen'
        ? nextPlanStep
        : useFallback
          ? fallback?.nextPlanStep
          : undefined,
    shouldRevealCode:
      asBoolean(record.should_reveal_code) ??
      asBoolean(record.shouldRevealCode) ??
      (useFallback ? fallback?.shouldRevealCode : undefined),
    successStreak:
      asNumber(record.success_streak) ??
      asNumber(record.successStreak) ??
      (useFallback ? fallback?.successStreak : undefined),
    failureStreak:
      asNumber(record.failure_streak) ??
      asNumber(record.failureStreak) ??
      (useFallback ? fallback?.failureStreak : undefined),
    pedagogyMode:
      pedagogyMode === 'socratic' || pedagogyMode === 'direct' || pedagogyMode === 'debug_guide'
        ? pedagogyMode
        : useFallback
          ? fallback?.pedagogyMode
          : undefined,
    transferSceneCount:
      asNumber(record.transfer_scene_count) ??
      asNumber(record.transferSceneCount) ??
      (useFallback ? fallback?.transferSceneCount : undefined),
    timeBudget:
      timeBudget === 'tight' || timeBudget === 'normal' || timeBudget === 'ample'
        ? timeBudget
        : useFallback
          ? fallback?.timeBudget
          : undefined,
    projectComplexity:
      projectComplexity === 'simple' ||
      projectComplexity === 'moderate' ||
      projectComplexity === 'complex'
        ? projectComplexity
        : useFallback
          ? fallback?.projectComplexity
          : undefined,
    taskUrgency:
      taskUrgency === 'low' || taskUrgency === 'medium' || taskUrgency === 'high'
        ? taskUrgency
        : useFallback
          ? fallback?.taskUrgency
          : undefined,
    pressureBlocksLiveObjectMint:
      pressureBlocksLiveObjectMint === true
        ? true
        : useFallback
          ? fallback?.pressureBlocksLiveObjectMint
          : undefined,
    streakBlocksLiveObjectMint:
      streakBlocksLiveObjectMint === true
        ? true
        : useFallback
          ? fallback?.streakBlocksLiveObjectMint
          : undefined,
    closedLoopReturnBlocksTaskMint:
      closedLoopReturnBlocksTaskMint === true
        ? true
        : useFallback
          ? fallback?.closedLoopReturnBlocksTaskMint
          : undefined,
  };
}

export function mapGlobalPlan(
  value: unknown,
  fallback: BootstrapData['globalPlan'],
  language: ComposerLanguage = 'zh-CN',
): GlobalPlanView | undefined {
  if (value === null) {
    return undefined;
  }
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }
  const stages = Array.isArray(record.stages) ? record.stages : [];
  return {
    id: asString(record.id) ?? fallback?.id ?? '',
    title: asString(record.title) ?? fallback?.title ?? '',
    summary: asString(record.summary) ?? fallback?.summary ?? '',
    goals: asStringArray(record.goals) ?? fallback?.goals ?? [],
    stages: stages.map((stage, index) => mapPlanStage(stage, index, language)),
    frozen: asBoolean(record.frozen) ?? fallback?.frozen ?? false,
    currentProjectPlanId:
      asString(record.current_project_plan_id) ??
      asString(record.currentProjectPlanId) ??
      fallback?.currentProjectPlanId,
    currentStageId:
      asString(record.current_stage_id) ?? asString(record.currentStageId) ?? fallback?.currentStageId,
    currentStep:
      asString(record.current_step) ?? asString(record.currentStep) ?? fallback?.currentStep,
    whyNow: asString(record.why_now) ?? asString(record.whyNow) ?? fallback?.whyNow,
    verifyMethod:
      asStringArray(record.verify_method) ??
      asStringArray(record.verifyMethod) ??
      fallback?.verifyMethod,
  };
}

export function mapGlobalPlanProjectLink(
  value: unknown,
  fallback: BootstrapData['projectPlanLink'],
): GlobalPlanProjectLinkView | undefined {
  if (value === null) {
    return undefined;
  }
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }
  return {
    globalPlanId: asString(record.global_plan_id) ?? asString(record.globalPlanId) ?? '',
    workspaceId: asString(record.workspace_id) ?? asString(record.workspaceId) ?? '',
    projectPlanId: asString(record.project_plan_id) ?? asString(record.projectPlanId) ?? '',
    linkedAt: asString(record.linked_at) ?? asString(record.linkedAt) ?? '',
    updatedAt: asString(record.updated_at) ?? asString(record.updatedAt) ?? '',
  };
}

export function mapSubplans(
  value: unknown,
  fallback: BootstrapData['memory']['subplans'],
  language: ComposerLanguage = 'zh-CN',
): SubPlanView[] | undefined {
  const records = asRecordArray(value);
  if (!records) {
    return fallback;
  }
  return records.map((record, index) => {
    const rawStatus = asString(record.status);
    const progressPercent = asNumber(record.progress_percent ?? record.progressPercent) ?? 0;
    return {
      id: asString(record.id) ?? `subplan-${index + 1}`,
      parentPlanId:
        asString(record.parent_plan_id) ?? asString(record.parentPlanId) ?? '',
      title: asString(record.title) ?? workbenchFallbackCopy(language, 'subplanTitle', { index: index + 1 }),
      description: asString(record.description) ?? '',
      stages: Array.isArray(record.stages)
        ? record.stages.map((stage, stageIndex) => mapPlanStage(stage, stageIndex, language))
        : [],
      status:
        rawStatus === 'active' || rawStatus === 'completed' || rawStatus === 'archived'
          ? rawStatus
          : 'draft',
      progressPercent: Math.max(0, Math.min(100, progressPercent)),
      createdAt: asString(record.created_at) ?? asString(record.createdAt) ?? '',
      updatedAt: asString(record.updated_at) ?? asString(record.updatedAt) ?? '',
    };
  });
}

export function mapCoachingState(
  value: unknown,
  fallback: BootstrapData['coachingState'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['coachingState'] {
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  const record = asRecord(value);
  if (!record || (incomingWorkspaceId && !trainingRecordMatchesWorkspace(record, incomingWorkspaceId))) {
    return workspaceChanged ? emptyLiveCoachingState() : fallback;
  }
  const useFallback = !workspaceChanged;
  return {
    scenario: toCoachingScenario(asString(record.scenario)),
    answerMode: toCoachingMode(asString(record.answer_mode)),
    learnerSignal: toLearnerSignal(asString(record.learner_signal)),
    summary: coachSurfaceText(record.summary) ?? (useFallback ? fallback?.summary : undefined) ?? '',
    nextStep: coachSurfaceText(record.next_step) ?? (useFallback ? fallback?.nextStep : undefined) ?? '',
    encouragement:
      coachSurfaceText(record.encouragement) ?? (useFallback ? fallback?.encouragement : undefined) ?? '',
    interventionStrategy:
      coachSurfaceText(record.intervention_strategy) ??
      (useFallback ? fallback?.interventionStrategy : undefined),
    teachingGoal: coachSurfaceText(record.teaching_goal) ?? (useFallback ? fallback?.teachingGoal : undefined),
    resumeThread: coachSurfaceText(record.resume_thread) ?? (useFallback ? fallback?.resumeThread : undefined),
    decision: asString(record.decision) ?? (useFallback ? fallback?.decision : undefined),
    blocker: coachSurfaceText(record.blocker) ?? (useFallback ? fallback?.blocker : undefined),
    teachingNote: coachSurfaceText(record.teaching_note) ?? (useFallback ? fallback?.teachingNote : undefined),
    confidence: asString(record.confidence) ?? (useFallback ? fallback?.confidence : undefined),
    evidence: asStringArray(record.evidence) ?? (useFallback ? fallback?.evidence : undefined),
    supportStrategy:
      coachSurfaceText(record.support_strategy) ?? (useFallback ? fallback?.supportStrategy : undefined),
    updatedAt:
      asString(record.updated_at) ?? (useFallback ? fallback?.updatedAt : undefined) ?? new Date().toISOString(),
  };
}

export function mapLearnerState(
  value: unknown,
  fallback: BootstrapData['learnerState'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['learnerState'] {
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  const record = asRecord(value);
  if (!record || (incomingWorkspaceId && !trainingRecordMatchesWorkspace(record, incomingWorkspaceId))) {
    return workspaceChanged ? emptyLiveLearnerState() : fallback;
  }
  const useFallback = !workspaceChanged;
  return {
    currentConfidence: asNumber(record.current_confidence) ?? (useFallback ? fallback?.currentConfidence : undefined) ?? 0,
    frustrationLevel: asNumber(record.frustration_level) ?? (useFallback ? fallback?.frustrationLevel : undefined) ?? 0,
    attemptCountRecent:
      asNumber(record.attempt_count_recent) ?? (useFallback ? fallback?.attemptCountRecent : undefined) ?? 0,
    needsRescue: asBoolean(record.needs_rescue) ?? (useFallback ? fallback?.needsRescue : undefined) ?? false,
    needsReview: asBoolean(record.needs_review) ?? (useFallback ? fallback?.needsReview : undefined) ?? false,
    preferredHintDepth:
      asString(record.preferred_hint_depth) ?? (useFallback ? fallback?.preferredHintDepth : undefined) ?? 'guided',
    learnerSignal: toLearnerSignal(asString(record.learner_signal)),
    activeFocus: asString(record.active_focus) ?? (useFallback ? fallback?.activeFocus : undefined) ?? '',
    evidence: asStringArray(record.evidence) ?? (useFallback ? fallback?.evidence : undefined) ?? [],
  } satisfies LearnerStateView;
}

export function mapAffectState(
  value: unknown,
  fallback: BootstrapData['affectState'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['affectState'] {
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  const record = asRecord(value);
  if (!record || (incomingWorkspaceId && !trainingRecordMatchesWorkspace(record, incomingWorkspaceId))) {
    return workspaceChanged ? emptyLiveAffectState() : fallback;
  }
  const useFallback = !workspaceChanged;
  return {
    frustrationLevel: asNumber(record.frustration_level) ?? (useFallback ? fallback?.frustrationLevel : undefined) ?? 0,
    confidenceLevel: asNumber(record.confidence_level) ?? (useFallback ? fallback?.confidenceLevel : undefined) ?? 0.5,
    momentumLevel: asNumber(record.momentum_level) ?? (useFallback ? fallback?.momentumLevel : undefined) ?? 0.5,
    needsReassurance:
      asBoolean(record.needs_reassurance) ?? (useFallback ? fallback?.needsReassurance : undefined) ?? false,
    urgencyLevel: toUrgencyLevel(
      asString(record.urgency_level) ?? (useFallback ? fallback?.urgencyLevel : undefined),
    ),
  } satisfies AffectStateView;
}

export function mapTeachingDecision(
  value: unknown,
  fallback: BootstrapData['teachingDecision'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['teachingDecision'] {
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  const record = asRecord(value);
  if (!record || (incomingWorkspaceId && !trainingRecordMatchesWorkspace(record, incomingWorkspaceId))) {
    return workspaceChanged ? emptyLiveTeachingDecision() : fallback;
  }
  const useFallback = !workspaceChanged;
  return {
    mode: toTeachingMode(asString(record.mode)),
    reason: asString(record.reason) ?? (useFallback ? fallback?.reason : undefined) ?? '',
    primaryGoal: asString(record.primary_goal) ?? (useFallback ? fallback?.primaryGoal : undefined) ?? '',
    lessonShape: asString(record.lesson_shape) ?? (useFallback ? fallback?.lessonShape : undefined) ?? '',
    exerciseShape: asString(record.exercise_shape) ?? (useFallback ? fallback?.exerciseShape : undefined) ?? '',
    teachingStrategy: asString(record.teaching_strategy) ?? (useFallback ? fallback?.teachingStrategy : undefined) ?? '',
    closingMove: asString(record.closing_move) ?? (useFallback ? fallback?.closingMove : undefined) ?? '',
    artifactPriority:
      asStringArray(record.artifact_priority) ?? (useFallback ? fallback?.artifactPriority : undefined) ?? [],
    shouldEndWithQuestion:
      asBoolean(record.should_end_with_question) ??
      (useFallback ? fallback?.shouldEndWithQuestion : undefined) ??
      false,
    shouldGenerateExercise:
      asBoolean(record.should_generate_exercise) ??
      (useFallback ? fallback?.shouldGenerateExercise : undefined) ??
      false,
    shouldRevealCode:
      asBoolean(record.should_reveal_code) ?? (useFallback ? fallback?.shouldRevealCode : undefined) ?? false,
    shouldProducePlanArtifact:
      asBoolean(record.should_produce_plan_artifact) ??
      (useFallback ? fallback?.shouldProducePlanArtifact : undefined) ??
      false,
    shouldTriggerDeepAnalysis:
      asBoolean(record.should_trigger_deep_analysis) ??
      (useFallback ? fallback?.shouldTriggerDeepAnalysis : undefined) ??
      false,
    shouldFocusOnImplementationSteps:
      asBoolean(record.should_focus_on_implementation_steps) ??
      (useFallback ? fallback?.shouldFocusOnImplementationSteps : undefined) ??
      false,
    toneProfile: toToneProfile(asString(record.tone_profile)),
    focusArea:
      asString(record.focus_area) ??
      asString(record.focusArea) ??
      (useFallback ? fallback?.focusArea : undefined) ??
      '',
    // A new turn always states its own assessment flags; an older value is never carried over.
    closedBookAssessment: asBoolean(record.closed_book_assessment) ?? false,
    assessmentRevealedAnswer: asBoolean(record.assessment_revealed_answer) ?? false,
  } satisfies TeachingDecisionView;
}

export function mapToneDecision(
  value: unknown,
  fallback: BootstrapData['toneDecision'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['toneDecision'] {
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  const record = asRecord(value);
  if (!record || (incomingWorkspaceId && !trainingRecordMatchesWorkspace(record, incomingWorkspaceId))) {
    return workspaceChanged ? emptyLiveToneDecision() : fallback;
  }
  const useFallback = !workspaceChanged;
  return {
    tone: toTone(asString(record.tone)),
    verbosityBias: toVerbosityBias(asString(record.verbosity_bias)),
    acknowledgeProgress:
      asBoolean(record.acknowledge_progress) ??
      (useFallback ? fallback?.acknowledgeProgress : undefined) ??
      false,
    avoidOverwhelm:
      asBoolean(record.avoid_overwhelm) ?? (useFallback ? fallback?.avoidOverwhelm : undefined) ?? false,
  } satisfies ToneDecisionView;
}

export function mapImplementationGuide(
  value: unknown,
  fallback: BootstrapData['implementationGuide'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['implementationGuide'] {
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  const record = asRecord(value);
  if (!record || (incomingWorkspaceId && !trainingRecordMatchesWorkspace(record, incomingWorkspaceId))) {
    return workspaceChanged ? emptyLiveImplementationGuide() : fallback;
  }
  const useFallback = !workspaceChanged;
  return {
    ideaSummary: asString(record.idea_summary) ?? (useFallback ? fallback?.ideaSummary : undefined) ?? '',
    scopeBoundary: asString(record.scope_boundary) ?? (useFallback ? fallback?.scopeBoundary : undefined) ?? '',
    mvpDefinition: asString(record.mvp_definition) ?? (useFallback ? fallback?.mvpDefinition : undefined) ?? '',
    currentStep: asString(record.current_step) ?? (useFallback ? fallback?.currentStep : undefined) ?? '',
    nextSteps: asStringArray(record.next_steps) ?? (useFallback ? fallback?.nextSteps : undefined) ?? [],
    validationStrategy:
      asStringArray(record.validation_strategy) ?? (useFallback ? fallback?.validationStrategy : undefined) ?? [],
    openQuestions: asStringArray(record.open_questions) ?? (useFallback ? fallback?.openQuestions : undefined) ?? [],
    codebaseEntryPoints:
      asStringArray(record.codebase_entry_points) ?? (useFallback ? fallback?.codebaseEntryPoints : undefined),
    riskNotes: asStringArray(record.risk_notes) ?? (useFallback ? fallback?.riskNotes : undefined),
    teachingGoal: asString(record.teaching_goal) ?? (useFallback ? fallback?.teachingGoal : undefined),
    successSignal: asString(record.success_signal) ?? (useFallback ? fallback?.successSignal : undefined),
    fallbackStep: asString(record.fallback_step) ?? (useFallback ? fallback?.fallbackStep : undefined),
  } satisfies ImplementationGuideView;
}

export function mapProjectIdeas(
  value: unknown,
  fallback: BootstrapData['projectIdeas'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
  language: ComposerLanguage = 'zh-CN',
): BootstrapData['projectIdeas'] {
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  if (!Array.isArray(value)) {
    return workspaceChanged ? [] : fallback;
  }
  return value
    .map((item) => asRecord(item))
    .filter((item): item is UnknownRecord => Boolean(item))
    .map((item, index) => ({
      id: asString(item.id) ?? `project-idea-${index + 1}`,
      title: asString(item.title) ?? workbenchFallbackCopy(language, 'projectIdeaTitle'),
      summary: asString(item.summary) ?? '',
      sourceArea: asString(item.source_area) ?? '',
      ideaKind: toProjectIdeaKind(asString(item.idea_kind)),
      learningValue: asString(item.learning_value) ?? '',
      engineeringValue: asString(item.engineering_value) ?? '',
      difficulty: asString(item.difficulty) ?? '',
      suggestedScope: asString(item.suggested_scope) ?? '',
      firstStep: asString(item.first_step) ?? '',
      acceptanceSignals: asStringArray(item.acceptance_signals) ?? [],
      whyNow: asString(item.why_now) ?? '',
    }) satisfies ProjectIdeaView);
}

export function mapProjectAdaptationGuide(
  value: unknown,
  fallback: BootstrapData['projectAdaptationGuide'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['projectAdaptationGuide'] {
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  const record = asRecord(value);
  if (!record || (incomingWorkspaceId && !trainingRecordMatchesWorkspace(record, incomingWorkspaceId))) {
    return workspaceChanged ? emptyLiveAdaptationGuide() : fallback;
  }
  const useFallback = !workspaceChanged;
  return {
    targetOutcome: asString(record.target_outcome) ?? (useFallback ? fallback?.targetOutcome : undefined) ?? '',
    currentConstraints:
      asStringArray(record.current_constraints) ?? (useFallback ? fallback?.currentConstraints : undefined) ?? [],
    affectedAreas: asStringArray(record.affected_areas) ?? (useFallback ? fallback?.affectedAreas : undefined) ?? [],
    preserveAreas: asStringArray(record.preserve_areas) ?? (useFallback ? fallback?.preserveAreas : undefined) ?? [],
    firstMigrationStep:
      asString(record.first_migration_step) ?? (useFallback ? fallback?.firstMigrationStep : undefined) ?? '',
    migrationSequence:
      asStringArray(record.migration_sequence) ?? (useFallback ? fallback?.migrationSequence : undefined) ?? [],
    validationCheckpoints:
      asStringArray(record.validation_checkpoints) ??
      (useFallback ? fallback?.validationCheckpoints : undefined) ??
      [],
    rollbackNotes: asStringArray(record.rollback_notes) ?? (useFallback ? fallback?.rollbackNotes : undefined) ?? [],
  } satisfies ProjectAdaptationGuideView;
}

export function mapPrincipleNote(
  value: unknown,
  fallback: BootstrapData['principleNotes'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['principleNotes'] {
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  const record = asRecord(value);
  if (!record || (incomingWorkspaceId && !trainingRecordMatchesWorkspace(record, incomingWorkspaceId))) {
    return workspaceChanged ? emptyLivePrincipleNotes() : fallback;
  }
  const useFallback = !workspaceChanged;
  return {
    currentPrinciple: asString(record.current_principle) ?? (useFallback ? fallback?.currentPrinciple : undefined) ?? '',
    whyItMatters:
      asString(record.why_it_matters) ??
      asString(record.why_this_approach) ??
      (useFallback ? fallback?.whyItMatters : undefined) ??
      '',
    commonMistake:
      asString(record.common_mistake) ??
      asString(record.common_wrong_intuition) ??
      (useFallback ? fallback?.commonMistake : undefined) ??
      '',
    applyNow:
      asString(record.apply_now) ??
      asString(record.follow_up_exercise) ??
      (useFallback ? fallback?.applyNow : undefined) ??
      '',
    transferTargets:
      asStringArray(record.transfer_targets) ??
      asStringArray(record.related_checks) ??
      (useFallback ? fallback?.transferTargets : undefined) ??
      [],
    concreteAnchor: asString(record.concrete_anchor) ?? (useFallback ? fallback?.concreteAnchor : undefined) ?? '',
    transferableLesson:
      asString(record.transferable_lesson) ??
      asString(record.transfer_lesson) ??
      (useFallback ? fallback?.transferableLesson : undefined),
    relatedChecks: asStringArray(record.related_checks) ?? (useFallback ? fallback?.relatedChecks : undefined),
    sourceAssetTitle: asString(record.source_asset_title) ?? (useFallback ? fallback?.sourceAssetTitle : undefined),
  } satisfies PrincipleNoteView;
}

export function mapCoachTurn(
  value: unknown,
  reply: UnknownRecord | undefined,
  fallback: BootstrapData['coachTurn'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['coachTurn'] {
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  const direct = asRecord(value);
  const metadata = asRecord(reply?.metadata);
  const nested = asRecord(metadata?.coach_turn);
  const record = direct ?? nested;
  if (!record || (incomingWorkspaceId && !trainingRecordMatchesWorkspace(record, incomingWorkspaceId))) {
    return workspaceChanged ? emptyLiveCoachTurn() : fallback;
  }
  const useFallback = !workspaceChanged;

  return {
    scenario: toCoachingScenario(asString(record.scenario)),
    learnerSignal: toLearnerSignal(asString(record.learner_signal)),
    summary: coachSurfaceText(record.summary) ?? (useFallback ? fallback?.summary : undefined) ?? '',
    nextStep: coachSurfaceText(record.next_step) ?? (useFallback ? fallback?.nextStep : undefined) ?? '',
    encouragement: coachSurfaceText(record.encouragement) ?? (useFallback ? fallback?.encouragement : undefined),
    interventionStrategy:
      coachSurfaceText(record.intervention_strategy) ??
      (useFallback ? fallback?.interventionStrategy : undefined),
    teachingGoal: coachSurfaceText(record.teaching_goal) ?? (useFallback ? fallback?.teachingGoal : undefined),
    resumeThread: coachSurfaceText(record.resume_thread) ?? (useFallback ? fallback?.resumeThread : undefined),
    decision: asString(record.decision) ?? (useFallback ? fallback?.decision : undefined),
    blocker: coachSurfaceText(record.blocker) ?? (useFallback ? fallback?.blocker : undefined),
    teachingNote: coachSurfaceText(record.teaching_note) ?? (useFallback ? fallback?.teachingNote : undefined),
    confidence: asString(record.confidence) ?? (useFallback ? fallback?.confidence : undefined),
    evidence: asStringArray(record.evidence) ?? (useFallback ? fallback?.evidence : undefined),
    supportStrategy:
      coachSurfaceText(record.support_strategy) ?? (useFallback ? fallback?.supportStrategy : undefined),
    decisionReason: asString(record.decision_reason) ?? (useFallback ? fallback?.decisionReason : undefined),
    tone: toTone(asString(record.tone)),
    verbosityBias: toVerbosityBias(asString(record.verbosity_bias)),
    activeStage: asString(record.active_stage) ?? (useFallback ? fallback?.activeStage : undefined),
    activeTask: asString(record.active_task) ?? (useFallback ? fallback?.activeTask : undefined),
    dueReviewCount: asNumber(record.due_review_count) ?? (useFallback ? fallback?.dueReviewCount : undefined),
    reviewQueueSummary:
      coachSurfaceText(record.review_queue_summary) ?? (useFallback ? fallback?.reviewQueueSummary : undefined),
    failingChecks: asStringArray(record.failing_checks) ?? (useFallback ? fallback?.failingChecks : undefined),
    artifactKinds: mapArtifactKinds(record.artifact_kinds) ?? (useFallback ? fallback?.artifactKinds : undefined),
    suggestedActionTypes:
      mapSuggestedActionTypes(record.suggested_action_types) ??
      (useFallback ? fallback?.suggestedActionTypes : undefined),
    backgroundMode:
      asString(record.background_mode) === 'embedded'
        ? 'embedded'
        : useFallback
          ? fallback?.backgroundMode
          : undefined,
    requiresConfirmation:
      asBoolean(record.requires_confirmation) ??
      asBoolean(record.requiresConfirmation) ??
      (useFallback ? fallback?.requiresConfirmation : undefined),
  };
}

export function mapProjectSources(
  value: unknown,
  fallback: BootstrapData['projectSources'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['projectSources'] {
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  const envelope = asRecord(value);
  if (
    envelope &&
    !Array.isArray(value) &&
    incomingWorkspaceId &&
    !trainingRecordMatchesWorkspace(envelope, incomingWorkspaceId)
  ) {
    return workspaceChanged ? [] : fallback;
  }
  const items = Array.isArray(value) ? value : envelope?.sources;
  if (!Array.isArray(items)) {
    return workspaceChanged ? [] : fallback;
  }
  return items
    .map((item) => {
      const record = asRecord(item);
      if (!record || (incomingWorkspaceId && !trainingRecordMatchesWorkspace(record, incomingWorkspaceId))) {
        return undefined;
      }
      const title = asString(record.title);
      if (!title) {
        return undefined;
      }
      return {
        title,
        sourceKind:
          asString(record.source_kind) === 'reference_impl' ||
          asString(record.source_kind) === 'training_repo'
            ? (asString(record.source_kind) as ProjectSourceSuggestion['sourceKind'])
            : 'reference_repo',
        repoHint: asString(record.repo_hint) ?? '',
        fitReason: asString(record.fit_reason) ?? '',
        trainingValue: asString(record.training_value) ?? '',
        firstFilter: asString(record.first_filter) ?? '',
        firstTask: asString(record.first_task) ?? '',
        caution: asString(record.caution) ?? '',
        tags: asStringArray(record.tags) ?? [],
        sourceUrl: asString(record.source_url) ?? '',
        retrievedAt: asString(record.retrieved_at) ?? '',
        trustScore: asNumber(record.trust_score) ?? 0,
        qualityFlags: asStringArray(record.quality_flags) ?? [],
      } satisfies ProjectSourceSuggestion;
    })
    .filter((item): item is ProjectSourceSuggestion => item !== undefined);
}

export function mapCoachOrientation(
  value: unknown,
  fallback: BootstrapData['coachOrientation'],
): BootstrapData['coachOrientation'] {
  const record = asRecord(value);
  return (
    normalizeCoachOrientationRecord(value) ??
    normalizeCoachOrientationRecord(record?.coach_orientation) ??
    normalizeCoachOrientationRecord(record?.coachOrientation) ??
    normalizeCoachOrientationRecord(record?.latest_coach_orientation) ??
    normalizeCoachOrientationRecord(record?.latestCoachOrientation) ??
    fallback
  );
}

export function mapCoachFocus(
  value: unknown,
  reply: UnknownRecord | undefined,
  fallback: BootstrapData['coachFocus'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['coachFocus'] {
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  const metadata = asRecord(reply?.metadata);
  const record = asRecord(value) ?? asRecord(metadata?.coach_focus);
  if (!record || (incomingWorkspaceId && !trainingRecordMatchesWorkspace(record, incomingWorkspaceId))) {
    return workspaceChanged ? emptyLiveCoachFocus() : fallback;
  }
  const useFallback = !workspaceChanged;

  return {
    currentFocus: asString(record.current_focus) ?? (useFallback ? fallback?.currentFocus : undefined),
    reviewRhythm: asString(record.review_rhythm) ?? (useFallback ? fallback?.reviewRhythm : undefined),
    nextStep: asString(record.next_step) ?? (useFallback ? fallback?.nextStep : undefined),
    activeStage: asString(record.active_stage) ?? (useFallback ? fallback?.activeStage : undefined),
    activeTask: asString(record.active_task) ?? (useFallback ? fallback?.activeTask : undefined),
    scenario: toCoachingScenario(asString(record.scenario)),
    relationshipStage:
      asString(record.relationship_stage) === 'active'
        ? 'active'
        : asString(record.relationship_stage) === 'intake'
          ? 'intake'
          : useFallback
            ? fallback?.relationshipStage
            : undefined,
    firstTurnPriority:
      asString(record.first_turn_priority) ?? (useFallback ? fallback?.firstTurnPriority : undefined),
    strategyPreferenceSummary:
      asString(record.strategy_preference_summary) ??
      (useFallback ? fallback?.strategyPreferenceSummary : undefined),
    continuitySummary:
      asString(record.continuity_summary) ?? (useFallback ? fallback?.continuitySummary : undefined),
    recentTeachingSignals:
      asStringArray(record.recent_teaching_signals) ??
      (useFallback ? fallback?.recentTeachingSignals : undefined),
    teachingObservations:
      asStringArray(record.teaching_observations) ??
      (useFallback ? fallback?.teachingObservations : undefined),
    recentWins: asStringArray(record.recent_wins) ?? (useFallback ? fallback?.recentWins : undefined),
    dueReviewCount: asNumber(record.due_review_count) ?? (useFallback ? fallback?.dueReviewCount : undefined),
    language: asString(record.language) ?? (useFallback ? fallback?.language : undefined),
    pressureBlocksLiveObjectMint:
      asBoolean(record.pressure_blocks_live_object_mint) === true ||
      asBoolean(record.pressureBlocksLiveObjectMint) === true
        ? true
        : useFallback
          ? fallback?.pressureBlocksLiveObjectMint
          : undefined,
    streakBlocksLiveObjectMint:
      asBoolean(record.streak_blocks_live_object_mint) === true ||
      asBoolean(record.streakBlocksLiveObjectMint) === true
        ? true
        : useFallback
          ? fallback?.streakBlocksLiveObjectMint
          : undefined,
    closedLoopReturnBlocksTaskMint:
      asBoolean(record.closed_loop_return_blocks_task_mint) === true ||
      asBoolean(record.closedLoopReturnBlocksTaskMint) === true
        ? true
        : useFallback
          ? fallback?.closedLoopReturnBlocksTaskMint
          : undefined,
  };
}
