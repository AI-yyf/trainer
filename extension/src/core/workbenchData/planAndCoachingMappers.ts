import { normalizeStageMaterials } from "../../../../shared/src/models";
import { normalizeNextStepHint } from "../../../../shared/src/protocol";
import { normalizeCoachOrientationRecord } from "../../../../shared/src/coachOrientationGovernance";
import {
  mapCoachFocus as mapCanonicalCoachFocus,
  mapCoachingState as mapCanonicalCoachingState,
  mapCoachTurn as mapCanonicalCoachTurn,
  mapImplementationGuide as mapCanonicalImplementationGuide,
  mapPlanRuntimeStatus as mapCanonicalPlanRuntimeStatus,
  mapPlanStage as mapCanonicalPlanStage,
  mapPrincipleNote as mapCanonicalPrincipleNote,
  mapProjectAdaptationGuide as mapCanonicalProjectAdaptationGuide,
  mapProjectIdeas as mapCanonicalProjectIdeas,
  mergeCanonicalUserProfile,
} from "../../../../shared/src/snapshotMapper";
import * as recoveryGov from "../../../../shared/src/workspaceRecoveryGovernance";
import type { ComposerLanguage } from "../../../../shared/src/types";
import type { AffectStateView, BootstrapData, EvaluationReportView, GlobalPlanProjectLinkView, GlobalPlanView, LearnerStateView, LearningPlanView, NextStepHintView, PlanRuntimeStatusView, ProjectSourceSuggestion, SubPlanView, TaskSpecView, TeachingDecisionView, ToneDecisionView, UserProfileView } from "../types";
import * as coercion from "./coercion";
import * as defaults from "./defaults";
import { recoveredPlanRuntimeFromSnapshot } from "./recovery";
import { workbenchFallbackCopy } from "./fallbackCopy";

function resolveScopedRecord<T>(
  value: unknown,
  fallback: T,
  empty: () => T,
  incomingWorkspaceId: string | undefined,
  previousWorkspaceId: string | undefined,
): { record: coercion.UnknownRecord; useFallback: boolean } | { result: T } {
  const workspaceChanged = defaults.workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  const record = coercion.asRecord(value);
  if (!record || (incomingWorkspaceId && !recoveryGov.trainingRecordMatchesWorkspace(record, incomingWorkspaceId))) {
    return { result: workspaceChanged ? empty() : fallback };
  }
  return { record, useFallback: !workspaceChanged };
}

export function mapProfile(
  value: unknown,
  fallback: UserProfileView,
  workspaceChanged = false,
): UserProfileView {
  const record = coercion.asRecord(value);
  const workspaceRecord = coercion.asRecord(record?.workspace);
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
  if (!record) return scopedFallback;
  const longTermGoal = coercion.asString(record.long_term_goal);
  const projectContext = coercion.pickRawStr(workspaceRecord, 'projectContext', scopedFallback.projectContext);
  return {
    learnerName: coercion.pickRawStr(workspaceRecord, 'learnerName', scopedFallback.learnerName) ?? '',
    goals: coercion.asStringArray(record.long_term_goals) ?? (longTermGoal ? [longTermGoal] : scopedFallback.goals),
    weeklyHours: coercion.asNumber(record.weekly_hours) ?? scopedFallback.weeklyHours,
    preferredStyle: coercion.asString(record.teaching_style) ?? scopedFallback.preferredStyle,
    answerPolicy: coercion.toAnswerPolicy(coercion.asString(record.answer_policy), scopedFallback.answerPolicy),
    focusAreas: coercion.asStringArray(record.preferred_libraries) ?? scopedFallback.focusAreas,
    targetProject: coercion.asString(record.target_project) ?? projectContext ?? scopedFallback.targetProject,
    preferredRhythm: coercion.pickRawStr(workspaceRecord, 'preferredRhythm', scopedFallback.preferredRhythm),
    preferredLearningMode: coercion.pickRawStr(workspaceRecord, 'preferredLearningMode', scopedFallback.preferredLearningMode),
    onboardingRequest: coercion.pickRawStr(workspaceRecord, 'onboardingRequest', scopedFallback.onboardingRequest),
    projectContext,
  };
}

export function applyWorkspaceProfileHints(
  profile: UserProfileView,
  workspace: BootstrapData['memory']['workspace'],
  memory?: Pick<BootstrapData['memory'], 'globalUserProfile' | 'projectProfileOverride'>,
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
  const plan = coercion.asRecord(snapshot?.plan);
  const planId = coercion.asString(plan?.id ?? plan?.plan_id);
  const materials = snapshot?.stage_materials ?? snapshot?.stageMaterials;
  if (materials !== undefined) return normalizeStageMaterials(materials);
  return defaults.workspaceIdsChanged(incomingWorkspaceId, currentWorkspaceId)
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
  if (value === null) return defaults.emptyLivePlan();
  const scoped = resolveScopedRecord(value, fallback, defaults.emptyLivePlan, incomingWorkspaceId, previousWorkspaceId);
  if ('result' in scoped) return scoped.result;
  const { record, useFallback } = scoped;
  const stages = Array.isArray(record.stages)
    ? record.stages
    : Array.isArray(record.phases)
      ? record.phases
      : [];
  const fb = useFallback ? fallback : undefined;
  return {
    id: coercion.asString(record.id) ?? coercion.asString(record.plan_id) ?? fb?.id ?? '',
    title: coercion.asString(record.title) ?? fb?.title ?? '',
    frozen: coercion.asBoolean(record.frozen) ?? fb?.frozen ?? false,
    cadence: coercion.asString(record.cadence) ?? coercion.asString(record.weekly_cadence) ?? fb?.cadence ?? '',
    summary: coercion.asString(record.summary) ?? coercion.asString(record.objective) ?? fb?.summary ?? '',
    currentStageId: coercion.asString(record.current_stage_id) ?? fb?.currentStageId,
    currentStep: coercion.asString(record.current_step) ?? fb?.currentStep,
    whyNow: coercion.asString(record.why_now) ?? fb?.whyNow,
    verifyMethod: coercion.asStringArray(record.verify_method) ?? fb?.verifyMethod,
    blockedReason: coercion.asString(record.blocked_reason) ?? fb?.blockedReason,
    nextAfterCurrent: coercion.asString(record.next_after_current) ?? fb?.nextAfterCurrent,
    revision: coercion.asNumber(record._plan_revision) ?? coercion.asNumber(record.revision) ?? fb?.revision,
    stages: stages.map((stage, index) => mapPlanStage(stage, index, language)),
  };
}

export function mapCurrentFocus(
  value: unknown,
  fallback: string,
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
  memoryRecord?: coercion.UnknownRecord,
): string {
  const workspaceChanged = defaults.workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  const incomingFocus = coercion.asString(value);
  if (incomingFocus) return incomingFocus;
  const workspace = coercion.asRecord(memoryRecord?.workspace);
  const stored = workspace?.latest_coaching_focus ?? workspace?.latestCoachingFocus;
  if (incomingWorkspaceId && stored && recoveryGov.trainingRecordMatchesWorkspace(stored, incomingWorkspaceId)) {
    const storedRec = coercion.asRecord(stored);
    return coercion.pickRawStr(storedRec, 'focusArea') ?? coercion.asString(storedRec?.current_focus) ?? '';
  }
  return workspaceChanged ? '' : fallback;
}

export function resolveCurrentTaskPayload(
  snapshot: coercion.UnknownRecord | undefined,
  memoryRecord?: coercion.UnknownRecord,
): unknown {
  if (!snapshot) return undefined;
  // Explicit null from start/hydrate: do not fall back to leftover workspace task chrome.
  for (const key of ['current_task', 'currentTask', 'task'] as const) {
    if (Object.prototype.hasOwnProperty.call(snapshot, key) && snapshot[key] == null) {
      return null;
    }
  }
  const workspace =
    coercion.asRecord(memoryRecord?.workspace) ?? coercion.asRecord(coercion.asRecord(snapshot?.memory)?.workspace);
  const candidates = [
    snapshot.current_task,
    snapshot.currentTask,
    workspace?.latest_current_task,
    workspace?.latestCurrentTask,
    workspace?.current_task,
    workspace?.currentTask,
  ];
  return candidates.find((candidate) => Boolean(coercion.asRecord(candidate)));
}

export function mapPlanRuntimeStatus(
  value: unknown,
  snapshot: coercion.UnknownRecord | undefined,
  fallback: BootstrapData['planRuntimeStatus'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['planRuntimeStatus'] {
  const workspaceChanged = defaults.workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  const scopedFallback = workspaceChanged ? undefined : fallback;
  let incomingRecord = coercion.asRecord(value);
  if (incomingWorkspaceId && incomingRecord) {
    const incomingWorkspaceStamp = coercion.pickRawStr(incomingRecord, 'workspaceId');
    if (workspaceChanged) {
      if (!recoveryGov.isCurrentForWorkspace({ workspaceId: incomingWorkspaceStamp || undefined }, incomingWorkspaceId)) {
        incomingRecord = undefined;
      }
    } else if (!recoveryGov.trainingRecordMatchesWorkspace(incomingRecord, incomingWorkspaceId)) {
      incomingRecord = undefined;
    }
  }
  const latestRuntime = recoveredPlanRuntimeFromSnapshot(snapshot);
  const latestOverlay = incomingWorkspaceId ? recoveryGov.planRuntimeStatusFromRecovery(latestRuntime, incomingWorkspaceId) : undefined;
  const incomingOverlay = incomingWorkspaceId && incomingRecord
    ? recoveryGov.planRuntimeStatusFromRecovery(incomingRecord, incomingWorkspaceId)
    : incomingRecord?.recovered === true
      ? recoveryGov.planRuntimeStatusFromRecovery(incomingRecord, coercion.pickRawStr(incomingRecord, 'workspaceId') ?? '')
      : undefined;
  const overlay = latestOverlay ?? incomingOverlay;
  const recovered = incomingWorkspaceId ? recoveryGov.selectPlanRuntimeForScope(latestRuntime, { workspaceId: incomingWorkspaceId }) : latestRuntime;
  const record = incomingRecord ?? coercion.asRecord(recovered);
  if (!record) {
    if (!snapshot) return scopedFallback;
    if (snapshot.plan_runtime_status === null || snapshot.planRuntimeStatus === null) return undefined;
    const derivedCurrentStage = deriveCurrentStageFromSnapshot(snapshot);
    const clearSummary = snapshot.review_queue_summary === null || snapshot.review_queue_summary === '';
    const clearDue = snapshot.next_review_due === null || snapshot.next_review_due === '';
    const reviewQueueSummary = coercion.asString(snapshot.review_queue_summary) ?? (clearSummary ? '' : scopedFallback?.reviewQueueSummary);
    const nextReviewDue = coercion.asString(snapshot.next_review_due) ?? (clearDue ? undefined : scopedFallback?.nextReviewDue);
    if (!derivedCurrentStage && !reviewQueueSummary && !nextReviewDue && !clearSummary && !clearDue) return scopedFallback;
    const keepPlan = snapshot.plan !== null;
    return {
      currentStage: derivedCurrentStage ?? (keepPlan ? scopedFallback?.currentStage : undefined),
      currentMainThread: keepPlan ? scopedFallback?.currentMainThread : undefined,
      reviewPoints: scopedFallback?.reviewPoints ?? [],
      coachJudgment: keepPlan ? scopedFallback?.coachJudgment : undefined,
      nextTrainingAction: keepPlan ? scopedFallback?.nextTrainingAction : undefined,
      reviewQueueSummary, nextReviewDue,
    };
  }

  const mapped = mapCanonicalPlanRuntimeStatus(record, coercion.asString, {
    defaultReviewSeverityLow: true,
    splitLinkedContextPipe: false,
    requireReviewPointConcept: false,
    normalizeJudgmentSummary: coercion.asString,
    normalizeInterventionStrategy: defaults.coachSurfaceText,
    normalizeNextReviewDue: coercion.asString,
  })!;
  const allowFb = !overlay && record.recovered !== true;
  const hasReviewPoints = Array.isArray(record.review_points ?? record.reviewPoints);

  return {
    currentStage: overlay
      ? overlay.currentStep ? mapped.currentStage : undefined
      : mapped.currentStage ?? deriveCurrentStageFromSnapshot(snapshot) ?? scopedFallback?.currentStage,
    currentMainThread: mapped.currentMainThread
      ? {
          ...mapped.currentMainThread,
          focusArea: overlay && !overlay.currentStep ? undefined : mapped.currentMainThread.focusArea,
          blocker: overlay ? overlay.blockedReason : mapped.currentMainThread.blocker,
          currentStep: overlay ? overlay.currentStep : mapped.currentMainThread.currentStep ?? mapped.currentStep,
          whyNow: overlay ? overlay.whyNow : mapped.currentMainThread.whyNow ?? mapped.whyNow,
          verifyMethod: overlay ? overlay.verifyMethod : mapped.currentMainThread.verifyMethod ?? mapped.verifyMethod,
          blockedReason: overlay ? overlay.blockedReason : mapped.currentMainThread.blockedReason ?? mapped.blockedReason,
          nextAfterCurrent: overlay ? overlay.nextAfterCurrent : mapped.currentMainThread.nextAfterCurrent ?? mapped.nextAfterCurrent,
        }
      : overlay
        ? undefined
        : scopedFallback?.currentMainThread,
    reviewPoints: hasReviewPoints ? mapped.reviewPoints : scopedFallback?.reviewPoints ?? [],
    coachJudgment: mapped.coachJudgment
      ? {
          summary: mapped.coachJudgment.summary,
          teachingGoal: defaults.coachSurfaceText(mapped.coachJudgment.teachingGoal),
          interventionStrategy: mapped.coachJudgment.interventionStrategy,
          supportStrategy: defaults.coachSurfaceText(mapped.coachJudgment.supportStrategy),
          resumeThread: defaults.coachSurfaceText(mapped.coachJudgment.resumeThread),
        }
      : scopedFallback?.coachJudgment,
    nextTrainingAction:
      overlay && !overlay.currentStep
        ? undefined
        : mapped.nextTrainingAction ?? (overlay ? undefined : scopedFallback?.nextTrainingAction),
    reviewQueueSummary:
      defaults.coachSurfaceText(mapped.reviewQueueSummary) ??
      defaults.coachSurfaceText(snapshot?.review_queue_summary) ??
      scopedFallback?.reviewQueueSummary,
    nextReviewDue:
      mapped.nextReviewDue ?? coercion.asString(snapshot?.next_review_due) ?? scopedFallback?.nextReviewDue,
    currentStep: overlay ? overlay.currentStep : mapped.currentStep ?? (allowFb ? scopedFallback?.currentStep : undefined),
    whyNow: overlay ? overlay.whyNow : mapped.whyNow ?? (allowFb ? scopedFallback?.whyNow : undefined),
    verifyMethod: overlay ? overlay.verifyMethod : mapped.verifyMethod ?? (allowFb ? scopedFallback?.verifyMethod : undefined),
    blockedReason: overlay ? overlay.blockedReason : mapped.blockedReason ?? (allowFb ? scopedFallback?.blockedReason : undefined),
    nextAfterCurrent: overlay ? overlay.nextAfterCurrent : mapped.nextAfterCurrent ?? (allowFb ? scopedFallback?.nextAfterCurrent : undefined),
    nextStepHint: mapNextStepHint(
      record.next_step_hint,
      scopedFallback?.nextStepHint,
      incomingWorkspaceId,
      previousWorkspaceId,
    ),
    recovered: overlay ? true : record.recovered === true,
    currentStageId: overlay ? (overlay.currentStep ? overlay.currentStageId : undefined) : mapped.currentStageId,
    resumeState: overlay?.resumeState ?? mapped.resumeState ?? (overlay ? 'interrupted' : undefined),
    requestId: overlay?.requestId ?? mapped.requestId,
    revision: overlay?.revision ?? mapped.revision,
    verifyPlanAdvance: mapped.verifyPlanAdvance ?? scopedFallback?.verifyPlanAdvance,
  } satisfies PlanRuntimeStatusView;
}

export function mapNextStepHint(
  value: unknown,
  fallback: BootstrapData['nextStepHint'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
  turnRequiresConfirmation?: boolean,
): BootstrapData['nextStepHint'] {
  const workspaceChanged = defaults.workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  if (workspaceChanged) {
    const scoped = incomingWorkspaceId
      ? recoveryGov.selectNextStepHintForScope(value, { workspaceId: incomingWorkspaceId })
      : undefined;
    if (!scoped) return defaults.emptyLiveNextStepHint();
  }
  const record = coercion.asRecord(value);
  if (incomingWorkspaceId && record && !recoveryGov.trainingRecordMatchesWorkspace(record, incomingWorkspaceId)) {
    return workspaceChanged ? defaults.emptyLiveNextStepHint() : fallback;
  }
  const normalized = normalizeNextStepHint(value);
  if (!normalized) return workspaceChanged ? defaults.emptyLiveNextStepHint() : fallback;
  const fb = workspaceChanged ? undefined : fallback;
  return {
    title: normalized.title,
    summary: normalized.summary ?? fb?.summary,
    recommendedAction: normalized.recommendedAction ?? fb?.recommendedAction,
    focusArea: normalized.focusArea ?? fb?.focusArea,
    prompt: normalized.prompt ?? fb?.prompt,
    resumeThread: normalized.resumeThread ?? fb?.resumeThread,
    source: normalized.source ?? fb?.source,
    continueIn: normalized.continueIn ?? fb?.continueIn,
    verification: normalized.verification ?? fb?.verification,
    requiresConfirmation: turnRequiresConfirmation ?? fb?.requiresConfirmation,
  } satisfies NextStepHintView;
}

/**
 * Turn-level grounding downgrade marker, read from the payload's coach turn or
 * the agent_meta stamp (§2.5⑤). Shared by the next-step-hint carriers so a
 * downgraded turn shows the marker however the hint is populated.
 */
export function turnRequiresConfirmationFrom(
  record: coercion.UnknownRecord | undefined,
  snapshot: coercion.UnknownRecord | undefined,
): boolean | undefined {
  const coachTurnRecord =
    coercion.asRecord(record?.coach_turn ?? record?.coachTurn ?? snapshot?.coach_turn ?? snapshot?.coachTurn);
  const agentMeta = coercion.asRecord(record?.agent_meta ?? record?.agentMeta ?? record?.agent);
  return (
    coercion.pickBool(coachTurnRecord, 'requiresConfirmation') ??
    coercion.pickBool(agentMeta, 'nextStepRequiresConfirmation')
  );
}

function deriveCurrentStageFromSnapshot(snapshot: coercion.UnknownRecord | undefined) {
  const plan = coercion.asRecord(snapshot?.plan);
  const stages = Array.isArray(plan?.stages) ? plan.stages : [];
  const currentStageId = coercion.asString(plan?.current_stage_id);
  const activeStage = stages.find((stage) => {
    const record = coercion.asRecord(stage);
    return coercion.asString(record?.id) === currentStageId || coercion.asString(record?.status) === 'active';
  });
  const record = coercion.asRecord(activeStage);
  return record
    ? { id: coercion.asString(record.id), title: coercion.asString(record.title), goal: coercion.asString(record.goal), status: coercion.asString(record.status) }
    : undefined;
}

function mapPlanStage(
  value: unknown,
  index: number,
  language: ComposerLanguage = 'zh-CN',
) {
  return mapCanonicalPlanStage(value, index, {
    defaultTitle: workbenchFallbackCopy(language, 'planStageTitle', { index: index + 1 }),
    defaultObjective: workbenchFallbackCopy(language, 'planStageObjective'),
    includeCompletionSignal: true,
  });
}

export function mapTask(
  value: unknown,
  fallback: TaskSpecView,
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
  language: ComposerLanguage = 'zh-CN',
): TaskSpecView {
  if (value === null) return defaults.emptyLiveTask();
  const scoped = resolveScopedRecord(value, fallback, defaults.emptyLiveTask, incomingWorkspaceId, previousWorkspaceId);
  if ('result' in scoped) return scoped.result;
  const { record, useFallback } = scoped;
  const fb = useFallback ? fallback : undefined;
  return {
    id: coercion.asString(record.id) ?? fb?.id ?? '',
    title: coercion.asString(record.title) ?? fb?.title ?? '',
    description: coercion.pickRawStr(record, 'naturalLanguageGoal') ?? coercion.asString(record.description) ?? fb?.description ?? '',
    constraints: coercion.asStringArray(record.constraints) ?? fb?.constraints ?? [],
    acceptanceCriteria:
      coercion.asStringArray(record.outputs) ?? coercion.asStringArray(record.verification_strategy) ?? fb?.acceptanceCriteria ?? [],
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
  const scoped = resolveScopedRecord(value, fallback, defaults.emptyLiveEvaluation, incomingWorkspaceId, previousWorkspaceId);
  if ('result' in scoped) return scoped.result;
  const { record, useFallback } = scoped;
  const checks = [
    ...mapEvaluationChecks(record.static_checks, language),
    ...mapEvaluationChecks(record.dynamic_checks, language),
    ...mapEvaluationChecks(record.semantic_checks, language),
  ];
  const passCount = checks.filter((check) => check.status === 'pass').length;
  return {
    headline: checks.length
      ? workbenchFallbackCopy(language, 'evaluationChecksPassedHeadline', { passed: passCount, total: checks.length })
      : useFallback ? fallback.headline : '',
    summary: coercion.asString(record.summary) ?? (useFallback ? fallback.summary : ''),
    passRate: checks.length === 0 ? 0 : passCount / checks.length,
    updatedAt: coercion.formatTimestamp(new Date().toISOString()),
    checks,
    nextStep: coercion.asString(record.next_step) ?? (useFallback ? fallback.nextStep : ''),
  };
}

function mapEvaluationChecks(
  value: unknown,
  language: ComposerLanguage = 'zh-CN',
): EvaluationReportView['checks'] {
  if (!Array.isArray(value)) return [];
  return value.map((item, index) => {
    const record = coercion.asRecord(item);
    const rawStatus = coercion.asString(record?.status);
    return {
      id: coercion.asString(record?.id) ?? `check-${index + 1}`,
      label: coercion.asString(record?.label) ?? workbenchFallbackCopy(language, 'evaluationCheckLabel', { index: index + 1 }),
      status:
        rawStatus === 'passed'
          ? 'pass'
          : rawStatus === 'failed'
            ? 'fail'
            : rawStatus === 'warning'
              ? 'warn'
              : 'pending',
      detail: coercion.asString(record?.detail) ?? '',
    } as const;
  });
}

export function mapCoachingAdaptation(
  value: unknown,
  fallback: BootstrapData['memory']['coachingAdaptation'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['memory']['coachingAdaptation'] {
  const workspaceChanged = defaults.workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  if (workspaceChanged) {
    const scoped = incomingWorkspaceId
      ? recoveryGov.selectCoachingAdaptationForScope(value, { workspaceId: incomingWorkspaceId })
      : undefined;
    if (!scoped) return defaults.emptyLiveCoachingAdaptation();
  }
  const scoped = resolveScopedRecord(value, fallback, defaults.emptyLiveCoachingAdaptation, incomingWorkspaceId, previousWorkspaceId);
  if ('result' in scoped) return scoped.result;
  const { record, useFallback } = scoped;
  const fb = useFallback ? fallback : undefined;
  const enumField = <T extends string>(camel: string, allowed: readonly T[], fbVal?: T) =>
    coercion.pickEnum(coercion.pickStr(record, camel), allowed, fbVal);
  const trueFlag = (camel: string, fbVal?: boolean) => (coercion.pickBool(record, camel) === true ? true : fbVal);

  return {
    challengeLevel: enumField('challengeLevel', ['lower', 'raise', 'steady'] as const, fb?.challengeLevel),
    hintDepth: enumField('hintDepth', ['direct', 'guided', 'lighter'] as const, fb?.hintDepth),
    reviewUrgency: enumField('reviewUrgency', ['high', 'normal', 'low'] as const, fb?.reviewUrgency),
    explanationMode: enumField('explanationMode', ['rebuild', 'grounded', 'transfer'] as const, fb?.explanationMode),
    nextStepBias: enumField('nextStepBias', ['shrink', 'steady', 'widen'] as const, fb?.nextStepBias),
    summary: coercion.asString(record.summary) ?? fb?.summary ?? '',
    evidence: coercion.asStringArray(record.evidence) ?? fb?.evidence ?? [],
    difficulty: enumField('difficulty', ['easy', 'medium', 'hard'] as const, fb?.difficulty),
    hintCount: coercion.pickNum(record, 'hintCount', fb?.hintCount),
    explanationDepth: enumField('explanationDepth', ['rebuild', 'grounded', 'transfer'] as const, fb?.explanationDepth),
    codeReveal: enumField('codeReveal', ['full', 'scaffold', 'withhold'] as const, fb?.codeReveal),
    practiceType: enumField('practiceType', ['recover', 'focused', 'stretch'] as const, fb?.practiceType),
    reviewFrequency: enumField('reviewFrequency', ['sooner', 'normal', 'later'] as const, fb?.reviewFrequency),
    materialRecommendation: enumField('materialRecommendation', ['simpler', 'current', 'transfer'] as const, fb?.materialRecommendation),
    nextPlanStep: enumField('nextPlanStep', ['shrink', 'hold', 'widen'] as const, fb?.nextPlanStep),
    shouldRevealCode: coercion.pickBool(record, 'shouldRevealCode', fb?.shouldRevealCode),
    successStreak: coercion.pickNum(record, 'successStreak', fb?.successStreak),
    failureStreak: coercion.pickNum(record, 'failureStreak', fb?.failureStreak),
    pedagogyMode: enumField('pedagogyMode', ['socratic', 'direct', 'debug_guide'] as const, fb?.pedagogyMode),
    transferSceneCount: coercion.pickNum(record, 'transferSceneCount', fb?.transferSceneCount),
    timeBudget: enumField('timeBudget', ['tight', 'normal', 'ample'] as const, fb?.timeBudget),
    projectComplexity: enumField('projectComplexity', ['simple', 'moderate', 'complex'] as const, fb?.projectComplexity),
    taskUrgency: enumField('taskUrgency', ['low', 'medium', 'high'] as const, fb?.taskUrgency),
    pressureBlocksLiveObjectMint: trueFlag('pressureBlocksLiveObjectMint', fb?.pressureBlocksLiveObjectMint),
    streakBlocksLiveObjectMint: trueFlag('streakBlocksLiveObjectMint', fb?.streakBlocksLiveObjectMint),
    closedLoopReturnBlocksTaskMint: trueFlag('closedLoopReturnBlocksTaskMint', fb?.closedLoopReturnBlocksTaskMint),
  };
}

export function mapGlobalPlan(
  value: unknown,
  fallback: BootstrapData['globalPlan'],
  language: ComposerLanguage = 'zh-CN',
): GlobalPlanView | undefined {
  if (value === null) return undefined;
  const record = coercion.asRecord(value);
  if (!record) return fallback;
  const stages = Array.isArray(record.stages) ? record.stages : [];
  return {
    id: coercion.asString(record.id) ?? fallback?.id ?? '',
    title: coercion.asString(record.title) ?? fallback?.title ?? '',
    summary: coercion.asString(record.summary) ?? fallback?.summary ?? '',
    goals: coercion.asStringArray(record.goals) ?? fallback?.goals ?? [],
    stages: stages.map((stage, index) => mapPlanStage(stage, index, language)),
    frozen: coercion.asBoolean(record.frozen) ?? fallback?.frozen ?? false,
    currentProjectPlanId: coercion.pickRawStr(record, 'currentProjectPlanId', fallback?.currentProjectPlanId),
    currentStageId: coercion.pickRawStr(record, 'currentStageId', fallback?.currentStageId),
    currentStep: coercion.pickRawStr(record, 'currentStep', fallback?.currentStep),
    whyNow: coercion.pickRawStr(record, 'whyNow', fallback?.whyNow),
    verifyMethod: coercion.pickRawStrArr(record, 'verifyMethod', fallback?.verifyMethod),
  };
}

export function mapGlobalPlanProjectLink(
  value: unknown,
  fallback: BootstrapData['projectPlanLink'],
): GlobalPlanProjectLinkView | undefined {
  if (value === null) return undefined;
  const record = coercion.asRecord(value);
  if (!record) return fallback;
  return {
    globalPlanId: coercion.pickRawStr(record, 'globalPlanId') ?? '',
    workspaceId: coercion.pickRawStr(record, 'workspaceId') ?? '',
    projectPlanId: coercion.pickRawStr(record, 'projectPlanId') ?? '',
    linkedAt: coercion.pickRawStr(record, 'linkedAt') ?? '',
    updatedAt: coercion.pickRawStr(record, 'updatedAt') ?? '',
  };
}

export function mapSubplans(
  value: unknown,
  fallback: BootstrapData['memory']['subplans'],
  language: ComposerLanguage = 'zh-CN',
): SubPlanView[] | undefined {
  const records = coercion.asRecordArray(value);
  if (!records) return fallback;
  return records.map((record, index) => {
    const progressPercent = coercion.pickNum(record, 'progressPercent') ?? 0;
    return {
      id: coercion.asString(record.id) ?? `subplan-${index + 1}`,
      parentPlanId: coercion.pickRawStr(record, 'parentPlanId') ?? '',
      title: coercion.asString(record.title) ?? workbenchFallbackCopy(language, 'subplanTitle', { index: index + 1 }),
      description: coercion.asString(record.description) ?? '',
      stages: Array.isArray(record.stages)
        ? record.stages.map((stage, stageIndex) => mapPlanStage(stage, stageIndex, language))
        : [],
      status: coercion.pickEnum(coercion.asString(record.status), ['active', 'completed', 'archived'] as const) ?? 'draft',
      progressPercent: Math.max(0, Math.min(100, progressPercent)),
      createdAt: coercion.pickRawStr(record, 'createdAt') ?? '',
      updatedAt: coercion.pickRawStr(record, 'updatedAt') ?? '',
    };
  });
}

export function mapCoachingState(
  value: unknown,
  fallback: BootstrapData['coachingState'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['coachingState'] {
  const scoped = resolveScopedRecord(value, fallback, defaults.emptyLiveCoachingState, incomingWorkspaceId, previousWorkspaceId);
  if ('result' in scoped) return scoped.result;
  return mapCanonicalCoachingState(scoped.record, defaults.coachSurfaceText, scoped.useFallback ? fallback : undefined, {
    strictScenario: true,
  });
}

export function mapLearnerState(
  value: unknown,
  fallback: BootstrapData['learnerState'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['learnerState'] {
  const scoped = resolveScopedRecord(value, fallback, defaults.emptyLiveLearnerState, incomingWorkspaceId, previousWorkspaceId);
  if ('result' in scoped) return scoped.result;
  const { record, useFallback } = scoped;
  const fb = useFallback ? fallback : undefined;
  return {
    currentConfidence: coercion.asNumber(record.current_confidence) ?? fb?.currentConfidence ?? 0,
    frustrationLevel: coercion.asNumber(record.frustration_level) ?? fb?.frustrationLevel ?? 0,
    attemptCountRecent: coercion.asNumber(record.attempt_count_recent) ?? fb?.attemptCountRecent ?? 0,
    needsRescue: coercion.asBoolean(record.needs_rescue) ?? fb?.needsRescue ?? false,
    needsReview: coercion.asBoolean(record.needs_review) ?? fb?.needsReview ?? false,
    preferredHintDepth: coercion.asString(record.preferred_hint_depth) ?? fb?.preferredHintDepth ?? 'guided',
    learnerSignal: coercion.toLearnerSignal(coercion.asString(record.learner_signal)),
    activeFocus: coercion.asString(record.active_focus) ?? fb?.activeFocus ?? '',
    evidence: coercion.asStringArray(record.evidence) ?? fb?.evidence ?? [],
  } satisfies LearnerStateView;
}

export function mapAffectState(
  value: unknown,
  fallback: BootstrapData['affectState'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['affectState'] {
  const scoped = resolveScopedRecord(value, fallback, defaults.emptyLiveAffectState, incomingWorkspaceId, previousWorkspaceId);
  if ('result' in scoped) return scoped.result;
  const { record, useFallback } = scoped;
  const fb = useFallback ? fallback : undefined;
  return {
    frustrationLevel: coercion.asNumber(record.frustration_level) ?? fb?.frustrationLevel ?? 0,
    confidenceLevel: coercion.asNumber(record.confidence_level) ?? fb?.confidenceLevel ?? 0.5,
    momentumLevel: coercion.asNumber(record.momentum_level) ?? fb?.momentumLevel ?? 0.5,
    needsReassurance: coercion.asBoolean(record.needs_reassurance) ?? fb?.needsReassurance ?? false,
    urgencyLevel: coercion.toUrgencyLevel(coercion.asString(record.urgency_level) ?? fb?.urgencyLevel),
  } satisfies AffectStateView;
}

export function mapTeachingDecision(
  value: unknown,
  fallback: BootstrapData['teachingDecision'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['teachingDecision'] {
  const scoped = resolveScopedRecord(value, fallback, defaults.emptyLiveTeachingDecision, incomingWorkspaceId, previousWorkspaceId);
  if ('result' in scoped) return scoped.result;
  const { record, useFallback } = scoped;
  const fb = useFallback ? fallback : undefined;
  return {
    mode: coercion.toTeachingMode(coercion.asString(record.mode)),
    reason: coercion.asString(record.reason) ?? fb?.reason ?? '',
    primaryGoal: coercion.asString(record.primary_goal) ?? fb?.primaryGoal ?? '',
    lessonShape: coercion.asString(record.lesson_shape) ?? fb?.lessonShape ?? '',
    exerciseShape: coercion.asString(record.exercise_shape) ?? fb?.exerciseShape ?? '',
    teachingStrategy: coercion.asString(record.teaching_strategy) ?? fb?.teachingStrategy ?? '',
    closingMove: coercion.asString(record.closing_move) ?? fb?.closingMove ?? '',
    artifactPriority: coercion.asStringArray(record.artifact_priority) ?? fb?.artifactPriority ?? [],
    shouldEndWithQuestion: coercion.asBoolean(record.should_end_with_question) ?? fb?.shouldEndWithQuestion ?? false,
    shouldGenerateExercise: coercion.asBoolean(record.should_generate_exercise) ?? fb?.shouldGenerateExercise ?? false,
    shouldRevealCode: coercion.asBoolean(record.should_reveal_code) ?? fb?.shouldRevealCode ?? false,
    shouldProducePlanArtifact: coercion.asBoolean(record.should_produce_plan_artifact) ?? fb?.shouldProducePlanArtifact ?? false,
    shouldTriggerDeepAnalysis: coercion.asBoolean(record.should_trigger_deep_analysis) ?? fb?.shouldTriggerDeepAnalysis ?? false,
    shouldFocusOnImplementationSteps:
      coercion.asBoolean(record.should_focus_on_implementation_steps) ?? fb?.shouldFocusOnImplementationSteps ?? false,
    toneProfile: coercion.toToneProfile(coercion.asString(record.tone_profile)),
    focusArea: coercion.pickRawStr(record, 'focusArea', fb?.focusArea) ?? '',
    // A new turn always states its own assessment flags; an older value is never carried over.
    closedBookAssessment: coercion.asBoolean(record.closed_book_assessment) ?? false,
    assessmentRevealedAnswer: coercion.asBoolean(record.assessment_revealed_answer) ?? false,
  } satisfies TeachingDecisionView;
}

export function mapToneDecision(
  value: unknown,
  fallback: BootstrapData['toneDecision'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['toneDecision'] {
  const scoped = resolveScopedRecord(value, fallback, defaults.emptyLiveToneDecision, incomingWorkspaceId, previousWorkspaceId);
  if ('result' in scoped) return scoped.result;
  const { record, useFallback } = scoped;
  const fb = useFallback ? fallback : undefined;
  return {
    tone: coercion.toTone(coercion.asString(record.tone)),
    verbosityBias: coercion.toVerbosityBias(coercion.asString(record.verbosity_bias)),
    acknowledgeProgress: coercion.asBoolean(record.acknowledge_progress) ?? fb?.acknowledgeProgress ?? false,
    avoidOverwhelm: coercion.asBoolean(record.avoid_overwhelm) ?? fb?.avoidOverwhelm ?? false,
  } satisfies ToneDecisionView;
}

export function mapImplementationGuide(
  value: unknown,
  fallback: BootstrapData['implementationGuide'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['implementationGuide'] {
  const scoped = resolveScopedRecord(value, fallback, defaults.emptyLiveImplementationGuide, incomingWorkspaceId, previousWorkspaceId);
  if ('result' in scoped) return scoped.result;
  return mapCanonicalImplementationGuide(scoped.record, coercion.asString, scoped.useFallback ? fallback : undefined, false);
}

export function mapProjectIdeas(
  value: unknown,
  fallback: BootstrapData['projectIdeas'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
  language: ComposerLanguage = 'zh-CN',
): BootstrapData['projectIdeas'] {
  const workspaceChanged = defaults.workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  if (!Array.isArray(value)) return workspaceChanged ? [] : fallback;
  return (
    mapCanonicalProjectIdeas(value, coercion.asString, {
      defaultTitle: workbenchFallbackCopy(language, 'projectIdeaTitle'),
      requireTitle: false,
      emptyAsUndefined: false,
    }) ?? []
  );
}

export function mapProjectAdaptationGuide(
  value: unknown,
  fallback: BootstrapData['projectAdaptationGuide'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['projectAdaptationGuide'] {
  const scoped = resolveScopedRecord(value, fallback, defaults.emptyLiveAdaptationGuide, incomingWorkspaceId, previousWorkspaceId);
  if ('result' in scoped) return scoped.result;
  return mapCanonicalProjectAdaptationGuide(scoped.record, scoped.useFallback ? fallback : undefined);
}

export function mapPrincipleNote(
  value: unknown,
  fallback: BootstrapData['principleNotes'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['principleNotes'] {
  const scoped = resolveScopedRecord(value, fallback, defaults.emptyLivePrincipleNotes, incomingWorkspaceId, previousWorkspaceId);
  if ('result' in scoped) return scoped.result;
  return mapCanonicalPrincipleNote(scoped.record, scoped.useFallback ? fallback : undefined, {
    defaultOptionalToEmpty: false,
  });
}

export function mapCoachTurn(
  value: unknown,
  reply: coercion.UnknownRecord | undefined,
  fallback: BootstrapData['coachTurn'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['coachTurn'] {
  const raw = coercion.asRecord(value) ?? coercion.asRecord(coercion.asRecord(reply?.metadata)?.coach_turn);
  const scoped = resolveScopedRecord(raw, fallback, defaults.emptyLiveCoachTurn, incomingWorkspaceId, previousWorkspaceId);
  if ('result' in scoped) return scoped.result;
  return mapCanonicalCoachTurn(scoped.record, defaults.coachSurfaceText, scoped.useFallback ? fallback : undefined, {
    strictScenario: true,
    requireSummaryOrNextStep: false,
    defaultBackgroundMode: undefined,
    defaultEmptyFailingChecks: false,
  });
}

export function mapProjectSources(
  value: unknown,
  fallback: BootstrapData['projectSources'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['projectSources'] {
  const workspaceChanged = defaults.workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  const envelope = coercion.asRecord(value);
  if (
    envelope &&
    !Array.isArray(value) &&
    incomingWorkspaceId &&
    !recoveryGov.trainingRecordMatchesWorkspace(envelope, incomingWorkspaceId)
  ) {
    return workspaceChanged ? [] : fallback;
  }
  const items = Array.isArray(value) ? value : envelope?.sources;
  if (!Array.isArray(items)) return workspaceChanged ? [] : fallback;
  return items
    .map((item) => {
      const record = coercion.asRecord(item);
      if (!record || (incomingWorkspaceId && !recoveryGov.trainingRecordMatchesWorkspace(record, incomingWorkspaceId))) {
        return undefined;
      }
      const title = coercion.asString(record.title);
      if (!title) return undefined;
      const sourceKind = coercion.pickEnum(coercion.asString(record.source_kind), ['reference_impl', 'training_repo'] as const) ?? 'reference_repo';
      return {
        title,
        sourceKind,
        repoHint: coercion.asString(record.repo_hint) ?? '',
        fitReason: coercion.asString(record.fit_reason) ?? '',
        trainingValue: coercion.asString(record.training_value) ?? '',
        firstFilter: coercion.asString(record.first_filter) ?? '',
        firstTask: coercion.asString(record.first_task) ?? '',
        caution: coercion.asString(record.caution) ?? '',
        tags: coercion.asStringArray(record.tags) ?? [],
        sourceUrl: coercion.asString(record.source_url) ?? '',
        retrievedAt: coercion.asString(record.retrieved_at) ?? '',
        trustScore: coercion.asNumber(record.trust_score) ?? 0,
        qualityFlags: coercion.asStringArray(record.quality_flags) ?? [],
      } satisfies ProjectSourceSuggestion;
    })
    .filter((item): item is ProjectSourceSuggestion => item !== undefined);
}

export function mapCoachOrientation(
  value: unknown,
  fallback: BootstrapData['coachOrientation'],
): BootstrapData['coachOrientation'] {
  const record = coercion.asRecord(value);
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
  reply: coercion.UnknownRecord | undefined,
  fallback: BootstrapData['coachFocus'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['coachFocus'] {
  const raw = coercion.asRecord(value) ?? coercion.asRecord(coercion.asRecord(reply?.metadata)?.coach_focus);
  const scoped = resolveScopedRecord(raw, fallback, defaults.emptyLiveCoachFocus, incomingWorkspaceId, previousWorkspaceId);
  if ('result' in scoped) return scoped.result;
  return mapCanonicalCoachFocus(scoped.record, coercion.asString, scoped.useFallback ? fallback : undefined, {
    strictScenario: true,
    defaultEmptyArrays: false,
    includeMintGuards: true,
    unwrapNested: false,
  });
}
