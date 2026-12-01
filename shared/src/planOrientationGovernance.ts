import { applyTransferSkillToCoachOrientation, describeTransferSkillState, type TransferSkillStateRecord } from "./transferSkillGovernance";
import { type CoachOrientationState } from "./coachOrientationGovernance";
import { planOrientationCopy } from "./orientationCopy";
import type { PlanRuntimeResumeState } from "./workspaceRecoveryGovernance";

export type PlanOrientationAction =
  | "generate_plan"
  | "continue_without_plan"
  | "adopt_evidence"
  | "clear_blocker"
  | "continue_step"
  | "open_training"
  | "unfreeze_plan"
  | "wait";

export interface PlanOrientationInput {
  hasFormalPlan?: boolean;
  frozen?: boolean;
  planCurrentStep?: string;
  planId?: string;
  runtimePlanId?: string;
  blockedReason?: string;
  currentStep?: string;
  whyNow?: string;
  nextAfterCurrent?: string;
  evidenceBinding?: string;
  pendingEvidenceIds?: readonly string[];
  pendingEvidenceCount?: number;
  verifyMethod?: string[];
  recoveredRuntime?: boolean;
  resumeState?: PlanRuntimeResumeState;
  transferState?: TransferSkillStateRecord;
  firstLookRecommendedNext?: string;
  firstLookWhy?: string;
  language?: string;
}

export type PlanRuntimeDisplayFacts = {
  currentStep?: string;
  whyNow?: string;
  nextAfterCurrent?: string;
  blockedReason?: string;
  verifyMethod?: string[];
};

export interface PlanOrientationRecord {
  objectKind: "plan";
  objectLabel: string;
  state: CoachOrientationState;
  why: string;
  primaryAction: PlanOrientationAction;
  primaryActionLabel: string;
  nextStep: string;
  advancedWhere: string;
  source: "snapshot";
  revision: number;
}

export type EvidenceQueueBuckets<T extends { id?: string; concepts?: string[] }> = {
  pending: T[];
  deferred: T[];
  adopted: T[];
  rejected: T[];
  history?: T[];
  unscoped?: T[];
  totalCount?: number;
};

export type LivePlanStageChrome = {
  liveCurrent: string;
  stageIsCurrent: boolean;
};

type RecoveredRuntimeScope = {
  recovered?: boolean;
  runtimeCurrentStep?: string;
};

type FormalPlanIdentityInput = RecoveredRuntimeScope & {
  planCurrentStep?: string;
  runtimePlanId?: string;
  planId?: string;
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function cleanStringList(values: readonly string[] | undefined): string[] {
  return (values ?? []).map((item) => item.trim()).filter(Boolean);
}

/** True when a recovered runtime snapshot carries no live authoritative current_step. */
export function recoveredRuntimeIsNotLive(input: RecoveredRuntimeScope): boolean {
  return Boolean(input.recovered) && !text(input.runtimeCurrentStep);
}

export function preferRecoveredPlanRuntimeFacts(input: {
  recovered?: boolean;
  runtime?: PlanRuntimeDisplayFacts;
  plan?: PlanRuntimeDisplayFacts;
}): PlanRuntimeDisplayFacts {
  const runtimeStep = text(input.runtime?.currentStep);
  if (input.recovered && runtimeStep) {
    return {
      currentStep: runtimeStep,
      whyNow: text(input.runtime?.whyNow) || undefined,
      nextAfterCurrent: text(input.runtime?.nextAfterCurrent) || undefined,
      blockedReason: text(input.runtime?.blockedReason) || undefined,
      verifyMethod: cleanStringList(input.runtime?.verifyMethod),
    };
  }
  if (input.recovered) {
    return { verifyMethod: [] };
  }
  const planVerify = cleanStringList(input.plan?.verifyMethod);
  const runtimeVerify = cleanStringList(input.runtime?.verifyMethod);
  return {
    currentStep: runtimeStep || text(input.plan?.currentStep) || undefined,
    whyNow: text(input.runtime?.whyNow) || text(input.plan?.whyNow) || undefined,
    nextAfterCurrent: text(input.runtime?.nextAfterCurrent) || text(input.plan?.nextAfterCurrent) || undefined,
    blockedReason: text(input.runtime?.blockedReason) || text(input.plan?.blockedReason) || undefined,
    verifyMethod: runtimeVerify.length ? runtimeVerify : planVerify,
  };
}

export function lockRecoveredPlanVerifyItems(input: {
  recovered?: boolean;
  currentStep?: string;
  verifyMethod?: string[];
  fallbacks?: string[][];
}): string[] {
  const verify = cleanStringList(input.verifyMethod);
  if (input.recovered && text(input.currentStep)) {
    return verify;
  }
  for (const group of input.fallbacks ?? []) {
    const items = cleanStringList(group);
    if (items.length) return items;
  }
  return verify;
}

export function scopeEvidenceQueueToRuntimeStep<T extends {
  id?: string; concepts?: string[]; targetPlanStep?: string; targetPlanStageId?: string;
}>(input: {
  queue?: EvidenceQueueBuckets<T>;
  recovered?: boolean;
  currentStep?: string;
}): EvidenceQueueBuckets<T> & { history: T[]; totalCount: number } {
  const queue = input.queue ?? { pending: [], deferred: [], adopted: [], rejected: [], history: [], totalCount: 0 };
  const currentStep = text(input.currentStep);
  const totalCount =
    queue.totalCount ??
    queue.pending.length +
      queue.deferred.length +
      queue.adopted.length +
      queue.rejected.length +
      (queue.history?.length ?? 0) +
      (queue.unscoped?.length ?? 0);
  if (!input.recovered || !currentStep) {
    return {
      pending: queue.pending,
      deferred: queue.deferred,
      adopted: queue.adopted,
      rejected: queue.rejected,
      history: queue.history ?? [],
      ...(queue.unscoped ? { unscoped: queue.unscoped } : {}),
      totalCount,
    };
  }
  const bound = (item: T) =>
    item.targetPlanStep?.trim()
      ? item.targetPlanStep.trim() === currentStep
      : item.targetPlanStageId?.trim() === currentStep ||
        (item.concepts ?? []).some((concept) => concept.trim() === currentStep);
  const partition = (items: T[]): [T[], T[]] => {
    const live: T[] = [];
    const historic: T[] = [];
    for (const item of items) (bound(item) ? live : historic).push(item);
    return [live, historic];
  };
  const [pending, pendingHistory] = partition(queue.pending);
  const [deferred, deferredHistory] = partition(queue.deferred);
  const [adopted, adoptedHistory] = partition(queue.adopted);
  const [rejected, rejectedHistory] = partition(queue.rejected);
  const history: T[] = [];
  const seen = new Set<string>();
  for (const item of [
    ...(queue.history ?? []),
    ...pendingHistory,
    ...deferredHistory,
    ...adoptedHistory,
    ...rejectedHistory,
  ]) {
    const itemId = item.id?.trim() ?? "";
    if (itemId && seen.has(itemId)) continue;
    if (itemId) seen.add(itemId);
    history.push(item);
  }
  return {
    pending,
    deferred,
    adopted,
    rejected,
    history,
    ...(queue.unscoped ? { unscoped: queue.unscoped } : {}),
    totalCount,
  };
}

export function liveEvidenceBinding(input: {
  binding?: string;
  pendingIds?: readonly string[];
  recovered?: boolean;
  currentStep?: string;
}): string {
  const binding = text(input.binding);
  if (!binding) return "";
  if (input.recovered && !text(input.currentStep)) return "";
  return cleanStringList(input.pendingIds).includes(binding) ? binding : "";
}

export function formalPlanIsLiveRuntimeIdentity(input: FormalPlanIdentityInput): boolean {
  const runtimeStep = text(input.runtimeCurrentStep);
  const planStep = text(input.planCurrentStep);
  const runtimePlanId = text(input.runtimePlanId);
  const planId = text(input.planId);
  if (!input.recovered) return Boolean(planStep || planId);
  if (!runtimeStep) return false;
  if (planId) return runtimePlanId === planId && (!planStep || runtimeStep === planStep);
  if (planStep && runtimeStep !== planStep) return false;
  return Boolean(planStep);
}

export function formalCardIsLiveRuntimeIdentity(input: {
  cardId?: string;
  selectedCardId?: string;
  cardTitle?: string;
  runtimeCurrentStep?: string;
}): boolean {
  const formal = text(input.cardId);
  const carried = text(input.selectedCardId);
  return Boolean(formal && carried && formal === carried);
}

export function independentTrainingSelectionIsLive(input: {
  workspaceId?: string;
  selectedCardId?: string;
  selection?: { workspaceId?: string; cardId?: string; selectedAt?: string };
}): boolean {
  return Boolean(
    text(input.workspaceId) &&
      text(input.selection?.selectedAt) &&
      text(input.selection?.workspaceId) === text(input.workspaceId) &&
      formalCardIsLiveRuntimeIdentity({ cardId: input.selectedCardId, selectedCardId: input.selection?.cardId }),
  );
}

export function liveFormalPlanFrozen(input: FormalPlanIdentityInput & { frozen?: boolean }): boolean {
  return Boolean(input.frozen) && formalPlanIsLiveRuntimeIdentity(input);
}

export function liveFormalPlanTitle(input: FormalPlanIdentityInput & { planTitle?: string }): string {
  const runtimeStep = text(input.runtimeCurrentStep);
  return formalPlanIsLiveRuntimeIdentity(input) ? text(input.planTitle) || runtimeStep : runtimeStep;
}

export function liveFormalPlanSummary(input: FormalPlanIdentityInput & { planSummary?: string; planGoal?: string }): string {
  return formalPlanIsLiveRuntimeIdentity(input) ? text(input.planSummary) || text(input.planGoal) : "";
}

export const liveTrainingFormalSummary = liveFormalPlanSummary;

export function liveTrainingSourceFallback(input: FormalPlanIdentityInput & { planSummary?: string; planGoal?: string }): string {
  const liveSummary = liveFormalPlanSummary(input);
  if (liveSummary) return liveSummary;
  return formalPlanIsLiveRuntimeIdentity(input) ? "" : text(input.runtimeCurrentStep);
}

export function formalTaskIsLiveRuntimeIdentity(input: RecoveredRuntimeScope & { taskTitle?: string }): boolean {
  const runtimeStep = text(input.runtimeCurrentStep);
  const taskTitle = text(input.taskTitle);
  if (!input.recovered) return Boolean(taskTitle);
  return Boolean(runtimeStep && taskTitle && runtimeStep === taskTitle);
}

function resolveLiveTrainingScope(input: FormalPlanIdentityInput & { taskTitle?: string }) {
  const runtimeStep = text(input.runtimeCurrentStep);
  if (input.recovered && !runtimeStep) {
    return { runtimeStep: "", livePlan: false, liveTask: false, anyLive: false };
  }
  const livePlan = formalPlanIsLiveRuntimeIdentity(input);
  const liveTask = formalTaskIsLiveRuntimeIdentity({
    recovered: input.recovered,
    runtimeCurrentStep: runtimeStep,
    taskTitle: input.taskTitle,
  });
  return { runtimeStep, livePlan, liveTask, anyLive: livePlan || liveTask };
}

/** Suppress recovered chrome fields whose string value doesn't match the live runtime step. */
function filterRecoveredChromeFields<T extends Record<string, string | undefined>>(
  scope: RecoveredRuntimeScope,
  fields: T,
): T {
  const runtimeStep = text(scope.runtimeCurrentStep);
  if (scope.recovered && !runtimeStep) {
    return {} as T;
  }
  const result: Partial<T> = {};
  for (const [key, raw] of Object.entries(fields) as Array<[keyof T, string | undefined]>) {
    const candidate = text(raw);
    if (candidate && (!scope.recovered || candidate === runtimeStep)) {
      result[key] = candidate as T[keyof T];
    }
  }
  return result as T;
}

export function recoveredHandoffIsNotLive(input: FormalPlanIdentityInput): boolean {
  if (recoveredRuntimeIsNotLive(input)) return true;
  if (!input.recovered) return false;
  const runtimePlanId = text(input.runtimePlanId);
  const planId = text(input.planId);
  return !runtimePlanId || runtimePlanId !== planId || !formalPlanIsLiveRuntimeIdentity(input);
}

export function preferRecoveredCoachTaskChrome(
  input: RecoveredRuntimeScope & {
    taskTitle?: string;
    ideaSummary?: string;
    scopeBoundary?: string;
    guideCurrentStep?: string;
    teachingGoal?: string;
    successSignal?: string;
    fallbackStep?: string;
    currentFocus?: string;
    activeTask?: string;
    nextStep?: string;
    activeStage?: string;
  },
) {
  if (recoveredRuntimeIsNotLive(input)) {
    return { liveTaskTitle: "" } as {
      liveTaskTitle: string;
      ideaSummary?: string;
      scopeBoundary?: string;
      currentStep?: string;
      teachingGoal?: string;
      successSignal?: string;
      fallbackStep?: string;
      currentFocus?: string;
      activeTask?: string;
      nextStep?: string;
      activeStage?: string;
    };
  }
  const liveTask = formalTaskIsLiveRuntimeIdentity(input);
  return {
    liveTaskTitle: liveTask ? text(input.taskTitle) : "",
    ...filterRecoveredChromeFields(input, {
      ideaSummary: input.ideaSummary,
      scopeBoundary: input.scopeBoundary,
      currentStep: input.guideCurrentStep,
      teachingGoal: input.teachingGoal,
      successSignal: input.successSignal,
      fallbackStep: input.fallbackStep,
      currentFocus: input.currentFocus,
      activeTask: input.activeTask,
      nextStep: input.nextStep,
      activeStage: input.activeStage,
    }),
  };
}

export function preferRecoveredCoachTurnChrome(
  input: RecoveredRuntimeScope & {
    coachTurnNextStep?: string;
    coachTurnSummary?: string;
    coachTurnTeachingGoal?: string;
    coachTurnEncouragement?: string;
    coachTurnActiveStage?: string;
    coachingStateNextStep?: string;
    coachingStateSummary?: string;
    coachingStateTeachingGoal?: string;
    coachingStateEncouragement?: string;
    evaluationNextStep?: string;
    nextStepHintTitle?: string;
    nextStepHintSummary?: string;
    resumeThread?: string;
    supportStrategy?: string;
    reviewQueueSummary?: string;
    artifactTeaser?: string;
    artifactRationale?: string;
    continuitySummary?: string;
    coachJudgmentSummary?: string;
    coachJudgmentTeachingGoal?: string;
  },
) {
  const { recovered, runtimeCurrentStep, ...fields } = input;
  return filterRecoveredChromeFields({ recovered, runtimeCurrentStep }, fields);
}

export function preferRecoveredTrainingFocusChrome(
  input: FormalPlanIdentityInput & {
    teachingDecisionFocusArea?: string;
    learnerStateActiveFocus?: string;
    latestLearningFocusArea?: string;
    cardFocusArea?: string;
    taskFocusOverride?: string;
  },
) {
  if (recoveredHandoffIsNotLive(input)) {
    return {} as {
      teachingDecisionFocusArea?: string;
      learnerStateActiveFocus?: string;
      latestLearningFocusArea?: string;
      cardFocusArea?: string;
      taskFocusOverride?: string;
    };
  }
  return filterRecoveredChromeFields(input, {
    teachingDecisionFocusArea: input.teachingDecisionFocusArea,
    learnerStateActiveFocus: input.learnerStateActiveFocus,
    latestLearningFocusArea: input.latestLearningFocusArea,
    cardFocusArea: input.cardFocusArea,
    taskFocusOverride: input.taskFocusOverride,
  });
}

export function preferRecoveredTrainingHandoffChrome(
  input: FormalPlanIdentityInput & {
    successSignal?: string;
    returnWith?: string;
    cardTitle?: string;
    selectedCardTitle?: string;
    followup?: string;
    blocker?: string;
    handoffSummary?: string;
    nextAfterCompletion?: string;
    fallbackAction?: string;
    nextHopTitle?: string;
    nextHopCardTitle?: string;
    nextHopHandoffSummary?: string;
    nextHopNextAfterCompletion?: string;
    nextHopFallbackAction?: string;
    routingNextAfterCompletion?: string;
    routingFallbackAction?: string;
    whyThisCard?: string;
    ledgerWhyThisCard?: string;
    returnSummary?: string;
    nextHopReturnSummary?: string;
    nextHopSummary?: string;
    nextHopWhyNow?: string;
  },
) {
  if (recoveredHandoffIsNotLive(input)) {
    return {} as {
      successSignal?: string;
      returnWith?: string;
      cardTitle?: string;
      selectedCardTitle?: string;
      followup?: string;
      blocker?: string;
      handoffSummary?: string;
      nextAfterCompletion?: string;
      fallbackAction?: string;
      nextHopTitle?: string;
      nextHopCardTitle?: string;
      nextHopHandoffSummary?: string;
      nextHopNextAfterCompletion?: string;
      nextHopFallbackAction?: string;
      routingNextAfterCompletion?: string;
      routingFallbackAction?: string;
      whyThisCard?: string;
      ledgerWhyThisCard?: string;
      returnSummary?: string;
      nextHopReturnSummary?: string;
      nextHopSummary?: string;
      nextHopWhyNow?: string;
    };
  }
  const { recovered, runtimeCurrentStep, runtimePlanId: _rId, planId: _pId, planCurrentStep: _pStep, ...fields } = input;
  return filterRecoveredChromeFields({ recovered, runtimeCurrentStep }, fields);
}

export function leftoverBoundPlanCompetingIdentityLabels(input: {
  livePlanId?: string;
  liveCurrentStep?: string;
  livePlanTitle?: string;
  leftoverPlanId?: string;
  leftoverPlanTitle?: string;
  leftoverPlanStep?: string;
  leftoverCardTitles?: readonly (string | undefined)[];
}): string[] {
  const liveId = text(input.livePlanId);
  const liveStep = text(input.liveCurrentStep);
  const liveTitle = text(input.livePlanTitle);
  const leftoverId = text(input.leftoverPlanId);
  if (!leftoverId || leftoverId === liveId) return [];
  const labels = new Set<string>();
  const add = (value: string | undefined) => {
    const item = text(value);
    if (item && item !== liveStep && item !== liveTitle) labels.add(item);
  };
  add(input.leftoverPlanTitle);
  add(input.leftoverPlanStep);
  for (const title of input.leftoverCardTitles ?? []) add(title);
  return [...labels];
}

export function leftoverMintingSuggestedActionsAreNotLive(
  input: FormalPlanIdentityInput & { taskTitle?: string },
): boolean {
  return Boolean(input.recovered) && !resolveLiveTrainingScope(input).anyLive;
}

function hasRealMultiSceneTransferProof(transfer: TransferSkillStateRecord | undefined): boolean {
  if (!transfer) return false;
  const seen = new Set<string>();
  for (const value of transfer.workspaceIds ?? []) {
    const trimmed = value.trim().toLowerCase();
    if (trimmed) seen.add(trimmed);
  }
  return transfer.sceneCount >= 2 && seen.size >= 2;
}

export function preferRecoveredTransferSkill(
  input: RecoveredRuntimeScope & { transfer?: TransferSkillStateRecord },
): TransferSkillStateRecord | undefined {
  const transfer = input.transfer;
  if (!transfer) return undefined;
  if (!recoveredRuntimeIsNotLive(input) || hasRealMultiSceneTransferProof(transfer) || transfer.state !== "transferable") {
    return transfer;
  }
  const copy = describeTransferSkillState("awaiting_second_scene", transfer.concept);
  return {
    ...transfer,
    state: "awaiting_second_scene",
    sceneCount: Math.max(1, Math.min(transfer.sceneCount, 1)),
    why: copy.why,
    next: copy.next,
  };
}

export function streakAdaptsWithoutInventingLiveObjects(input: {
  failureStreak?: number;
  successStreak?: number;
  streakBlocksLiveObjectMint?: boolean;
  livePlan?: boolean;
  liveTask?: boolean;
  liveCard?: boolean;
}): boolean {
  if (input.streakBlocksLiveObjectMint === true) {
    return !input.livePlan && !input.liveTask && !input.liveCard;
  }
  if (Number(input.failureStreak || 0) >= 2 && !input.livePlan && !input.liveTask) return true;
  if (Number(input.successStreak || 0) >= 2 && !input.liveCard) return true;
  return false;
}

export function pressureAdaptsWithoutInventingLiveObjects(input: {
  timeBudget?: string;
  taskUrgency?: string;
  pressureBlocksLiveObjectMint?: boolean;
  livePlan?: boolean;
  liveTask?: boolean;
  liveCard?: boolean;
}): boolean {
  const compressed =
    input.pressureBlocksLiveObjectMint === true ||
    text(input.timeBudget).toLowerCase() === "tight" ||
    text(input.taskUrgency).toLowerCase() === "high";
  return compressed && !input.livePlan && !input.liveTask && !input.liveCard;
}

export function liveTrainingNextChallengeTitle(
  input: FormalPlanIdentityInput & { planTitle?: string; taskTitle?: string; cardTitle?: string },
): string {
  const scope = resolveLiveTrainingScope(input);
  if (input.recovered && !scope.runtimeStep) return "";
  if (input.recovered && scope.livePlan) return text(input.cardTitle);
  if (input.recovered && !scope.anyLive) return scope.runtimeStep;
  return text(input.cardTitle) || text(input.taskTitle) || text(input.planTitle) || scope.runtimeStep;
}

export function liveTrainingTitleFallback(
  input: FormalPlanIdentityInput & { planTitle?: string; taskTitle?: string },
): string {
  const scope = resolveLiveTrainingScope(input);
  if (input.recovered && !scope.runtimeStep) return "";
  if (!scope.anyLive) return scope.runtimeStep;
  if (scope.liveTask) return text(input.taskTitle) || scope.runtimeStep;
  return text(input.planTitle) || scope.runtimeStep;
}

export function liveTrainingFocusFallback(
  input: FormalPlanIdentityInput & { taskTitle?: string; coachFocus?: string; memoryFocus?: string },
): string {
  const scope = resolveLiveTrainingScope(input);
  if (input.recovered && !scope.runtimeStep) return "";
  if (!scope.anyLive) return scope.runtimeStep;
  return text(input.coachFocus) || text(input.memoryFocus) || scope.runtimeStep;
}

export function liveTrainingTargetSkill(
  input: FormalPlanIdentityInput & { taskTitle?: string; cardSkill?: string; liveFocus?: string },
): string {
  const cardSkill = text(input.cardSkill);
  if (cardSkill) return cardSkill;
  const scope = resolveLiveTrainingScope(input);
  return scope.anyLive ? text(input.liveFocus) : "";
}

export function liveTrainingWhyNow(
  input: FormalPlanIdentityInput & { taskTitle?: string; cardWhy?: string; liveWhy?: string },
): string {
  const scope = resolveLiveTrainingScope(input);
  if (input.recovered && !scope.runtimeStep) return "";
  const cardWhy = text(input.cardWhy);
  if (cardWhy) return cardWhy;
  return scope.anyLive ? text(input.liveWhy) : "";
}

export function liveTrainingCoachSummary(
  input: FormalPlanIdentityInput & { taskTitle?: string; coachSummary?: string },
): string {
  return resolveLiveTrainingScope(input).anyLive ? text(input.coachSummary) : "";
}

export function liveFormalPlanStages<T>(input: FormalPlanIdentityInput & { stages?: readonly T[] }): T[] {
  return formalPlanIsLiveRuntimeIdentity(input) ? [...(input.stages ?? [])] : [];
}

export function liveFormalPlanCadence(input: FormalPlanIdentityInput & { cadence?: string }): string {
  return formalPlanIsLiveRuntimeIdentity(input) ? text(input.cadence) : "";
}

export function resolveLivePlanStageChrome(
  input: FormalPlanIdentityInput & { planStageTitle?: string; planStageGoal?: string },
): LivePlanStageChrome {
  const runtimeStep = text(input.runtimeCurrentStep);
  const planStep = text(input.planCurrentStep);
  const stageTitle = text(input.planStageTitle);
  const stageGoal = text(input.planStageGoal);
  if (input.recovered && !runtimeStep) {
    return { liveCurrent: "", stageIsCurrent: false };
  }
  if (input.recovered && runtimeStep) {
    const isLive = formalPlanIsLiveRuntimeIdentity(input);
    return {
      liveCurrent: runtimeStep,
      stageIsCurrent: isLive && (runtimeStep === planStep || runtimeStep === stageTitle || runtimeStep === stageGoal),
    };
  }
  return {
    liveCurrent: planStep || stageTitle || stageGoal,
    stageIsCurrent: Boolean(planStep || stageTitle || stageGoal),
  };
}

function record(
  input: Omit<PlanOrientationRecord, "objectKind" | "source" | "revision"> & { revision?: number },
): PlanOrientationRecord {
  return { objectKind: "plan", source: "snapshot", revision: input.revision ?? 1, ...input };
}

export function derivePlanOrientation(input: PlanOrientationInput): PlanOrientationRecord {
  return applyTransferSkillToCoachOrientation(derivePlanOrientationBase(input), input.transferState);
}

function derivePlanOrientationBase(input: PlanOrientationInput): PlanOrientationRecord {
  const copy = planOrientationCopy(input.language);
  const currentStep = text(input.currentStep);
  const frozen = liveFormalPlanFrozen({
    recovered: input.recoveredRuntime,
    runtimeCurrentStep: currentStep,
    planCurrentStep: input.planCurrentStep,
    runtimePlanId: input.runtimePlanId,
    planId: input.planId,
    frozen: input.frozen,
  });
  const whyNow = text(input.whyNow);
  const blocked = text(input.blockedReason);
  const nextAfter = text(input.nextAfterCurrent);
  const pendingEvidence = input.pendingEvidenceCount ?? 0;
  const evidenceBinding = liveEvidenceBinding({
    binding: input.evidenceBinding,
    pendingIds: input.pendingEvidenceIds,
    recovered: input.recoveredRuntime,
    currentStep,
  });
  const verify = cleanStringList(input.verifyMethod);
  const verifyNext = verify[0] ? copy.thenVerify(verify[0]) : copy.finishThenVerify;
  const evidenceNext = evidenceBinding ? copy.confirmEvidence(evidenceBinding) : copy.confirmEvidenceThenStep;
  const waitingForStep = () =>
    record({
      objectLabel: copy.currentPlan,
      state: "waiting",
      why: copy.noAuthoritativeStep,
      primaryAction: "wait",
      primaryActionLabel: copy.waitForStep,
      nextStep: copy.waitRuntimeStep,
      advancedWhere: copy.planRuntime,
    });
  const clearBlockerRecord = (state: "working" | "blocked") =>
    record({
      objectLabel: currentStep || copy.currentPlan,
      state,
      why: blocked,
      primaryAction: "clear_blocker",
      primaryActionLabel: copy.clearBlocker,
      nextStep: currentStep ? copy.clearBlockerThenReturn(currentStep) : copy.clearThisBlocker,
      advancedWhere: copy.planEvidenceBlockers,
    });

  if (input.recoveredRuntime && !currentStep && (text(input.firstLookRecommendedNext) || input.hasFormalPlan)) {
    return waitingForStep();
  }
  if (frozen) {
    return record({
      objectLabel: currentStep || copy.frozenPlan,
      state: "waiting",
      why: copy.planFrozen,
      primaryAction: "unfreeze_plan",
      primaryActionLabel: copy.unfreeze,
      nextStep: currentStep || copy.frozenReviewOnly,
      advancedWhere: copy.planFrozenWhere,
    });
  }
  if (input.recoveredRuntime && currentStep) {
    const resumed = input.resumeState === "in_progress";
    if (blocked) return clearBlockerRecord(resumed ? "working" : "blocked");
    if (input.resumeState === "waiting") {
      return record({
        objectLabel: currentStep,
        state: "waiting",
        why: whyNow || copy.currentMainlineStep,
        primaryAction: pendingEvidence > 0 ? "adopt_evidence" : "wait",
        primaryActionLabel: pendingEvidence > 0 ? copy.reviewEvidence : copy.wait,
        nextStep: verify[0] ? copy.thenVerify(verify[0]) : copy.confirmEvidenceThenStep,
        advancedWhere: copy.planEvidenceQueue,
      });
    }
    if (pendingEvidence > 0) {
      return record({
        objectLabel: currentStep,
        state: "waiting",
        why: copy.pendingEvidence(pendingEvidence),
        primaryAction: "adopt_evidence",
        primaryActionLabel: copy.reviewEvidence,
        nextStep: evidenceBinding ? copy.confirmEvidence(evidenceBinding) : nextAfter || copy.confirmEvidenceThenStep,
        advancedWhere: copy.planEvidenceQueue,
      });
    }
    return record({
      objectLabel: currentStep,
      state: resumed ? "working" : "interrupted",
      why: whyNow || copy.currentMainlineStep,
      primaryAction: "continue_step",
      primaryActionLabel: copy.continueThisStep,
      nextStep: nextAfter || verifyNext,
      advancedWhere: copy.planRuntime,
    });
  }

  const firstLookNext = text(input.firstLookRecommendedNext);
  if (!input.hasFormalPlan && firstLookNext) {
    return record({
      objectLabel: copy.currentPlan,
      state: "ready",
      why: text(input.firstLookWhy) || copy.continueWithoutPlanWhy,
      primaryAction: "continue_without_plan",
      primaryActionLabel: copy.continueWithoutPlan,
      nextStep: firstLookNext,
      advancedWhere: copy.planFirstLook,
    });
  }
  if (!input.hasFormalPlan) {
    return record({
      objectLabel: copy.learningPlan,
      state: "needs_setup",
      why: copy.noFormalPlan,
      primaryAction: "generate_plan",
      primaryActionLabel: copy.generatePlan,
      nextStep: copy.generateMainline,
      advancedWhere: copy.planEmpty,
    });
  }
  if (blocked) return clearBlockerRecord("blocked");
  if (pendingEvidence > 0) {
    return record({
      objectLabel: currentStep || copy.reviewEvidence,
      state: "waiting",
      why: copy.pendingEvidence(pendingEvidence),
      primaryAction: "adopt_evidence",
      primaryActionLabel: copy.reviewEvidence,
      nextStep: evidenceNext,
      advancedWhere: copy.planEvidenceQueue,
    });
  }
  if (!currentStep) return waitingForStep();

  return record({
    objectLabel: currentStep,
    state: "ready",
    why: whyNow || copy.currentMainlineStep,
    primaryAction: "continue_step",
    primaryActionLabel: copy.continueThisStep,
    nextStep: nextAfter || verifyNext,
    advancedWhere: copy.planCurrentStep,
  });
}

export type RecoveredPlanResumeAction = "continue_step" | "clear_blocker";

export interface RecoveredPlanRuntimeFacts {
  recovered?: boolean;
  formalPlanMutation?: boolean;
  currentStep?: string;
  currentStepId?: string;
  blockedReason?: string;
  whyNow?: string;
}

export interface RecoveredPlanResumeTurn {
  action: RecoveredPlanResumeAction;
  recovered: true;
  formalPlanMutation: false;
  currentStep?: string;
  currentStepId?: string;
  blockedReason?: string;
  whyNow?: string;
}

export function buildRecoveredPlanResumeTurn(
  action: string,
  facts: RecoveredPlanRuntimeFacts | undefined,
): RecoveredPlanResumeTurn | undefined {
  if (facts?.recovered !== true || facts.formalPlanMutation === true) return undefined;
  if (action !== "continue_step" && action !== "clear_blocker") return undefined;
  const currentStep = text(facts.currentStep);
  const blockedReason = text(facts.blockedReason);
  if ((action === "continue_step" && !currentStep) || (action === "clear_blocker" && !blockedReason)) {
    return undefined;
  }
  return {
    action,
    recovered: true,
    formalPlanMutation: false,
    currentStep: currentStep || undefined,
    currentStepId: text(facts.currentStepId) || undefined,
    blockedReason: blockedReason || undefined,
    whyNow: text(facts.whyNow) || undefined,
  };
}

export function normalizeRecoveredPlanResumeTurn(value: unknown): RecoveredPlanResumeTurn | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  return buildRecoveredPlanResumeTurn(text(row.action), {
    recovered: row.recovered === true,
    formalPlanMutation: row.formalPlanMutation === true || row.formal_plan_mutation === true,
    currentStep: text(row.currentStep ?? row.current_step) || undefined,
    currentStepId: text(row.currentStepId ?? row.current_step_id) || undefined,
    blockedReason: text(row.blockedReason ?? row.blocked_reason) || undefined,
    whyNow: text(row.whyNow ?? row.why_now) || undefined,
  });
}

export function recoveredPlanResumeMessage(turn: RecoveredPlanResumeTurn, language?: string): string {
  const zh = (language ?? "").toLowerCase().startsWith("zh");
  if (turn.action === "clear_blocker") {
    const step = turn.currentStep
      ? zh ? ` 对应步骤：${turn.currentStep}。` : ` Current step: ${turn.currentStep}.`
      : "";
    return zh
      ? `继续处理当前卡点：${turn.blockedReason ?? ""}。${step}`.trim()
      : `Help me clear this blocker: ${turn.blockedReason ?? ""}.${step}`;
  }
  const why = turn.whyNow
    ? zh ? ` 为什么现在：${turn.whyNow}。` : ` Why now: ${turn.whyNow}.`
    : "";
  return zh
    ? `继续当前步骤：${turn.currentStep}。${why}`.trim()
    : `Continue this step: ${turn.currentStep}.${why}`;
}
