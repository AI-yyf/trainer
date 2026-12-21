import type {
  CoachFocusView,
  CoachingState,
  CoachTurnSummary,
  PlanRuntimeReviewPoint,
  PlanRuntimeStatus,
  PlanStage,
} from "../models";
import { normalizeNextStepHint } from "../protocol";
import {
  asBoolean,
  asNumber,
  asRawString,
  asRawStringArray,
  asRecord,
  asString,
  asStringArray,
  pickBool,
  pickNum,
  pickRawStr,
  pickRawStrArr,
} from "../snapshotMapperPrimitives";
import { normalizePlanRuntimeResumeState } from "../workspaceRecoveryGovernance";
import {
  mapArtifactKinds,
  mapSuggestedActionTypes,
  toCoachingMode,
  toCoachingScenario,
  toLearnerSignal,
  toLinkedContext,
  toReviewSeverity,
  toReviewSurfaceMode,
  toTone,
  toVerbosityBias,
} from "./literals";

function mapCoachScenarioValue(
  value: unknown,
  strict = false,
): CoachingState["scenario"] {
  const scenario = asRawString(value);
  return !strict &&
    (scenario === "remote_workspace" || scenario === "debug_loop" || scenario === "function_guidance")
    ? scenario
    : toCoachingScenario(scenario);
}

function mapCoachSharedFields(
  record: Record<string, unknown>,
  normalizeText: (v: unknown) => string | undefined,
  fallback?: Partial<Pick<
    CoachingState,
    | "summary" | "nextStep" | "encouragement" | "interventionStrategy" | "teachingGoal"
    | "resumeThread" | "decision" | "blocker" | "teachingNote" | "confidence"
    | "evidence" | "supportStrategy"
  >>,
) {
  return {
    learnerSignal: toLearnerSignal(pickRawStr(record, "learnerSignal")),
    summary: normalizeText(record.summary) ?? fallback?.summary ?? "",
    nextStep: normalizeText(record.next_step ?? record.nextStep) ?? fallback?.nextStep ?? "",
    encouragement: normalizeText(record.encouragement) ?? fallback?.encouragement,
    interventionStrategy:
      normalizeText(record.intervention_strategy ?? record.interventionStrategy) ?? fallback?.interventionStrategy,
    teachingGoal: normalizeText(record.teaching_goal ?? record.teachingGoal) ?? fallback?.teachingGoal,
    resumeThread: normalizeText(record.resume_thread ?? record.resumeThread) ?? fallback?.resumeThread,
    decision: asRawString(record.decision) ?? fallback?.decision,
    blocker: normalizeText(record.blocker) ?? fallback?.blocker,
    teachingNote: normalizeText(record.teaching_note ?? record.teachingNote) ?? fallback?.teachingNote,
    confidence: asRawString(record.confidence) ?? fallback?.confidence,
    evidence: asRawStringArray(record.evidence) ?? fallback?.evidence,
    supportStrategy: normalizeText(record.support_strategy ?? record.supportStrategy) ?? fallback?.supportStrategy,
  };
}

export function mapCoachingState(
  value: unknown,
  normalizeText: (v: unknown) => string | undefined = asRawString,
  fallback?: CoachingState,
  options?: { strictScenario?: boolean },
): CoachingState | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const shared = mapCoachSharedFields(record, normalizeText, fallback);
  return {
    ...shared,
    scenario: mapCoachScenarioValue(record.scenario, options?.strictScenario),
    answerMode: toCoachingMode(pickRawStr(record, "answerMode")),
    encouragement: shared.encouragement ?? "",
    updatedAt: pickRawStr(record, "updatedAt", fallback?.updatedAt) ?? new Date().toISOString(),
  };
}

export function mapCoachTurn(
  raw: unknown,
  normalizeText: (v: unknown) => string | undefined = asRawString,
  fallback?: CoachTurnSummary,
  options?: {
    strictScenario?: boolean;
    requireSummaryOrNextStep?: boolean;
    defaultBackgroundMode?: "embedded";
    defaultEmptyFailingChecks?: boolean;
  },
): CoachTurnSummary | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  const requireSummary = options?.requireSummaryOrNextStep ?? (normalizeText === asRawString);
  const rawSummary = normalizeText(record.summary);
  const rawNextStep = normalizeText(record.next_step ?? record.nextStep);
  if (requireSummary && !rawSummary && !rawNextStep) return undefined;
  const shared = mapCoachSharedFields(record, normalizeText, fallback);
  const defaultBg = options && "defaultBackgroundMode" in options ? options.defaultBackgroundMode : "embedded";
  const defaultEmptyFailing = options?.defaultEmptyFailingChecks ?? true;
  const requiresConfirmation = pickBool(record, "requiresConfirmation", fallback?.requiresConfirmation);
  const backgroundMode =
    defaultBg ??
    (pickRawStr(record, "backgroundMode") === "embedded" ? "embedded" : fallback?.backgroundMode);
  return {
    ...shared,
    scenario: mapCoachScenarioValue(record.scenario, options?.strictScenario),
    decisionReason: pickRawStr(record, "decisionReason", fallback?.decisionReason),
    tone: toTone(asRawString(record.tone)),
    verbosityBias: toVerbosityBias(pickRawStr(record, "verbosityBias")),
    activeStage: pickRawStr(record, "activeStage", fallback?.activeStage),
    activeTask: pickRawStr(record, "activeTask", fallback?.activeTask),
    dueReviewCount: pickNum(record, "dueReviewCount", fallback?.dueReviewCount),
    reviewQueueSummary:
      normalizeText(record.review_queue_summary ?? record.reviewQueueSummary) ?? fallback?.reviewQueueSummary,
    failingChecks:
      pickRawStrArr(record, "failingChecks", fallback?.failingChecks) ?? (defaultEmptyFailing ? [] : undefined),
    artifactKinds: mapArtifactKinds(record.artifact_kinds ?? record.artifactKinds) ?? fallback?.artifactKinds,
    suggestedActionTypes:
      mapSuggestedActionTypes(record.suggested_action_types ?? record.suggestedActionTypes) ??
      fallback?.suggestedActionTypes,
    backgroundMode,
    ...(requiresConfirmation !== undefined ? { requiresConfirmation } : {}),
  };
}

export function mapCoachFocus(
  value: unknown,
  normalizeText: (v: unknown) => string | undefined = asRawString,
  fallback?: CoachFocusView,
  options?: {
    strictScenario?: boolean;
    defaultEmptyArrays?: boolean;
    includeMintGuards?: boolean;
    unwrapNested?: boolean;
  },
): CoachFocusView | undefined {
  const source = asRecord(value);
  const focus = (options?.unwrapNested ?? true) ? asRecord(source?.coach_focus ?? value) : source;
  if (!focus) return undefined;
  const relStage = pickRawStr(focus, "relationshipStage");
  const defaultEmpty = options?.defaultEmptyArrays ?? true;
  const mintGuard = (snake: string, camel: string, fb: boolean | undefined) =>
    asBoolean(focus[snake]) === true || asBoolean(focus[camel]) === true ? true : fb;
  return {
    currentFocus: normalizeText(focus.current_focus ?? focus.currentFocus) ?? fallback?.currentFocus,
    reviewRhythm: normalizeText(focus.review_rhythm ?? focus.reviewRhythm) ?? fallback?.reviewRhythm,
    nextStep: normalizeText(focus.next_step ?? focus.nextStep) ?? fallback?.nextStep,
    activeStage: pickRawStr(focus, "activeStage", fallback?.activeStage),
    activeTask: pickRawStr(focus, "activeTask", fallback?.activeTask),
    scenario: mapCoachScenarioValue(focus.scenario, options?.strictScenario),
    relationshipStage:
      relStage === "active" || relStage === "intake" ? relStage : fallback?.relationshipStage,
    firstTurnPriority: pickRawStr(focus, "firstTurnPriority", fallback?.firstTurnPriority),
    strategyPreferenceSummary:
      normalizeText(focus.strategy_preference_summary ?? focus.strategyPreferenceSummary) ??
      fallback?.strategyPreferenceSummary,
    continuitySummary:
      normalizeText(focus.continuity_summary ?? focus.continuitySummary) ?? fallback?.continuitySummary,
    recentTeachingSignals:
      pickRawStrArr(focus, "recentTeachingSignals", fallback?.recentTeachingSignals) ??
      (defaultEmpty ? [] : undefined),
    teachingObservations:
      pickRawStrArr(focus, "teachingObservations", fallback?.teachingObservations) ??
      (defaultEmpty ? [] : undefined),
    recentWins:
      pickRawStrArr(focus, "recentWins", fallback?.recentWins) ?? (defaultEmpty ? [] : undefined),
    dueReviewCount: pickNum(focus, "dueReviewCount", fallback?.dueReviewCount),
    language: asRawString(focus.language) ?? fallback?.language,
    ...(options?.includeMintGuards
      ? {
          pressureBlocksLiveObjectMint: mintGuard(
            "pressure_blocks_live_object_mint",
            "pressureBlocksLiveObjectMint",
            fallback?.pressureBlocksLiveObjectMint,
          ),
          streakBlocksLiveObjectMint: mintGuard(
            "streak_blocks_live_object_mint",
            "streakBlocksLiveObjectMint",
            fallback?.streakBlocksLiveObjectMint,
          ),
          closedLoopReturnBlocksTaskMint: mintGuard(
            "closed_loop_return_blocks_task_mint",
            "closedLoopReturnBlocksTaskMint",
            fallback?.closedLoopReturnBlocksTaskMint,
          ),
        }
      : {}),
  };
}

export function mapPlanStage(
  value: unknown,
  index: number,
  options?: {
    defaultTitle?: string;
    defaultObjective?: string;
    includeCompletionSignal?: boolean;
    acceptDoneStatus?: boolean;
    trimStrings?: boolean;
  },
): PlanStage {
  const record = asRecord(value);
  const read = options?.trimStrings ? asString : asRawString;
  const readArr = options?.trimStrings ? asStringArray : asRawStringArray;
  const rawStatus = read(record?.status);
  const resourceIds = readArr(record?.resources ?? record?.resourceIds);
  const isDone = rawStatus === "completed" || (Boolean(options?.acceptDoneStatus) && rawStatus === "done");
  return {
    id: read(record?.id) ?? `stage-${index + 1}`,
    title: read(record?.title) ?? options?.defaultTitle ?? `Stage ${index + 1}`,
    ...(resourceIds?.length ? { resourceIds } : {}),
    objective:
      read(record?.goal) ??
      read(record?.objective) ??
      (options?.includeCompletionSignal ? read(record?.completion_signal) : undefined) ??
      options?.defaultObjective ??
      "",
    status: isDone ? "done" : rawStatus === "active" ? "active" : "queued",
  };
}

export function mapVerifyPlanAdvance(
  value: unknown,
  fallback?: PlanRuntimeStatus["verifyPlanAdvance"],
): PlanRuntimeStatus["verifyPlanAdvance"] {
  const record = asRecord(value);
  if (!record) return fallback;
  const what = asRawString(record.what) ?? "";
  const why = asRawString(record.why) ?? "";
  const next = asRawString(record.next) ?? "";
  if (!what && !why && !next && record.advanced !== true && record.advanced !== false) {
    return fallback;
  }
  return {
    advanced: record.advanced === true,
    what: what || undefined,
    why: why || undefined,
    next: next || undefined,
    planId: pickRawStr(record, "planId") ?? null,
  };
}

export function mapPlanRuntimeStatus(
  raw: unknown,
  normalizeText: (v: unknown) => string | undefined = asRawString,
  options?: {
    defaultReviewSeverityLow?: boolean;
    splitLinkedContextPipe?: boolean;
    requireReviewPointConcept?: boolean;
    normalizeJudgmentSummary?: (v: unknown) => string | undefined;
    normalizeInterventionStrategy?: (v: unknown) => string | undefined;
    normalizeNextReviewDue?: (v: unknown) => string | undefined;
  },
): PlanRuntimeStatus | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  const currentStage = asRecord(record.current_stage ?? record.currentStage);
  const currentMainThread = asRecord(record.current_main_thread ?? record.currentMainThread);
  const coachJudgment = asRecord(record.coach_judgment ?? record.coachJudgment);
  const rawReviewPoints = record.review_points ?? record.reviewPoints;
  const requireConcept = options?.requireReviewPointConcept ?? (normalizeText === asRawString);
  const splitPipe = options?.splitLinkedContextPipe ?? true;
  const reviewPoints: PlanRuntimeReviewPoint[] = Array.isArray(rawReviewPoints)
    ? rawReviewPoints
        .map((point): PlanRuntimeReviewPoint | undefined => {
          const r = asRecord(point);
          if (!r) return undefined;
          const concept = asRawString(r.concept);
          if (!concept && requireConcept) return undefined;
          const severityRaw = asRawString(r.severity);
          const severity: "low" | "medium" | "high" | undefined = options?.defaultReviewSeverityLow
            ? toReviewSeverity(severityRaw)
            : severityRaw === "low" || severityRaw === "medium" || severityRaw === "high"
              ? severityRaw
              : undefined;
          return {
            concept: concept ?? "",
            reason: asRawString(r.reason) ?? "",
            severity,
            dueAt: pickRawStr(r, "dueAt"),
            source: asRawString(r.source),
            surfaceMode: toReviewSurfaceMode(pickRawStr(r, "surfaceMode")),
            taskHint: pickRawStr(r, "taskHint"),
            focusArea: pickRawStr(r, "focusArea"),
            linkedContext: toLinkedContext(r.linked_context ?? r.linkedContext, splitPipe),
            intervalDays: pickNum(r, "intervalDays"),
            masteryScore: pickNum(r, "masteryScore"),
          };
        })
        .filter((p): p is PlanRuntimeReviewPoint => p !== undefined)
    : [];
  const normJudgmentSummary = options?.normalizeJudgmentSummary ?? normalizeText;
  const normIntervention = options?.normalizeInterventionStrategy ?? asRawString;
  const normDue = options?.normalizeNextReviewDue ?? normalizeText;
  const verifyPlanAdvance = mapVerifyPlanAdvance(record.verify_plan_advance ?? record.verifyPlanAdvance);
  return {
    ...(currentStage
      ? {
          currentStage: {
            id: asRawString(currentStage.id),
            title: asRawString(currentStage.title),
            goal: asRawString(currentStage.goal),
            status: asRawString(currentStage.status),
          },
        }
      : {}),
    ...(currentMainThread
      ? {
          currentMainThread: {
            scenario: asRawString(currentMainThread.scenario),
            focusArea: normalizeText(currentMainThread.focus_area ?? currentMainThread.focusArea),
            summary: normalizeText(currentMainThread.summary),
            nextStep: normalizeText(currentMainThread.next_step ?? currentMainThread.nextStep),
            blocker: normalizeText(currentMainThread.blocker),
            currentStep: normalizeText(currentMainThread.current_step ?? currentMainThread.currentStep),
            whyNow: normalizeText(currentMainThread.why_now ?? currentMainThread.whyNow),
            verifyMethod: pickRawStrArr(currentMainThread, "verifyMethod"),
            blockedReason:
              normalizeText(currentMainThread.blocked_reason ?? currentMainThread.blockedReason) ??
              normalizeText(currentMainThread.blocker),
            nextAfterCurrent: normalizeText(currentMainThread.next_after_current ?? currentMainThread.nextAfterCurrent),
            verifiedResult: normalizeText(currentMainThread.verified_result ?? currentMainThread.verifiedResult),
          },
        }
      : {}),
    reviewPoints,
    ...(coachJudgment
      ? {
          coachJudgment: {
            summary: normJudgmentSummary(coachJudgment.summary),
            teachingGoal: normalizeText(coachJudgment.teaching_goal ?? coachJudgment.teachingGoal),
            interventionStrategy: normIntervention(
              coachJudgment.intervention_strategy ?? coachJudgment.interventionStrategy,
            ),
            supportStrategy: normalizeText(coachJudgment.support_strategy ?? coachJudgment.supportStrategy),
            resumeThread: normalizeText(coachJudgment.resume_thread ?? coachJudgment.resumeThread),
          },
        }
      : {}),
    nextStepHint: normalizeNextStepHint(record.next_step_hint ?? record.nextStepHint),
    nextTrainingAction: pickRawStr(record, "nextTrainingAction"),
    reviewQueueSummary: normalizeText(record.review_queue_summary ?? record.reviewQueueSummary),
    nextReviewDue: normDue(record.next_review_due ?? record.nextReviewDue),
    currentStageId: pickRawStr(record, "currentStageId"),
    currentStep:
      normalizeText(record.current_step ?? record.currentStep) ??
      normalizeText(currentMainThread?.current_step ?? currentMainThread?.currentStep),
    whyNow:
      normalizeText(record.why_now ?? record.whyNow) ??
      normalizeText(currentMainThread?.why_now ?? currentMainThread?.whyNow),
    verifyMethod:
      pickRawStrArr(record, "verifyMethod") ?? pickRawStrArr(currentMainThread, "verifyMethod"),
    blockedReason:
      normalizeText(record.blocked_reason ?? record.blockedReason) ??
      normalizeText(currentMainThread?.blocked_reason ?? currentMainThread?.blockedReason) ??
      normalizeText(currentMainThread?.blocker),
    nextAfterCurrent:
      normalizeText(record.next_after_current ?? record.nextAfterCurrent) ??
      normalizeText(currentMainThread?.next_after_current ?? currentMainThread?.nextAfterCurrent),
    recovered: asBoolean(record.recovered),
    resumeState:
      normalizePlanRuntimeResumeState(record.resume_state ?? record.resumeState) ??
      (record.recovered === true ? "interrupted" : undefined),
    requestId: pickRawStr(record, "requestId"),
    revision: asNumber(record.revision),
    ...(verifyPlanAdvance ? { verifyPlanAdvance } : {}),
  };
}
