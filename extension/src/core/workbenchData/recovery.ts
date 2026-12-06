import { createEmptyTrainerStreamingState } from "../../../../shared/src/protocol";
import { resourceRecordIsAcknowledgedUpload } from "../../../../shared/src/resourcesOrientationGovernance";
import { normalizeProviderProtocol } from "../../../../shared/src/providerProtocols";
import { preferRecoveredCoachTaskChrome, preferRecoveredCoachTurnChrome, preferRecoveredTrainingFocusChrome, recoveredRuntimeIsNotLive, recoveredHandoffIsNotLive, independentTrainingSelectionIsLive, leftoverMintingSuggestedActionsAreNotLive, leftoverBoundPlanCompetingIdentityLabels, preferRecoveredTransferSkill, preferRecoveredTrainingHandoffChrome } from "../../../../shared/src/planOrientationGovernance";
import { sanitizeErrorSurfaceText } from "../../../../shared/src/errorSurfaceSanitizer";
import { normalizeProviderCapabilityRecovery, normalizeWorkspaceProjection, recoverStreamingCheckpointAfterRestart, selectPlanRuntimeForScope, selectProviderCapabilityForScope, selectStreamingCheckpointForScope, preferAuthoritativeProviderLastTest, isCurrentForWorkspace, trainingRecordMatchesWorkspace, type RecoveryScope } from "../../../../shared/src/workspaceRecoveryGovernance";
import type { BootstrapData, ProviderCapabilityVerificationState, ResourceRecordView } from "../types";
import { asRecord, asString, asText, type UnknownRecord } from "./coercion";
import { workspaceIdsChanged, emptyLivePlan, emptyLiveTask } from "./defaults";

function clearProjectedCardSelectionChrome(patch: Partial<BootstrapData>): Partial<BootstrapData> {
  const next: Partial<BootstrapData> = { ...patch };
  if (next.workspaceTrainingState) {
    next.workspaceTrainingState = {
      ...next.workspaceTrainingState,
      selectedCardId: undefined,
      selectedCardTitle: undefined,
      selectedCardStatus: undefined,
      latestTrainingSubmode: undefined,
      latestTrainingHandoff: undefined,
      latestTrainingNextHop: undefined,
      activeTrainingCardRouting: undefined,
    };
  }
  if (next.memory?.workspace?.liveTrainingSelection) {
    next.memory = {
      ...next.memory,
      workspace: {
        ...next.memory.workspace,
        liveTrainingSelection: undefined,
      },
    };
  }
  return next;
}

export function applyAuthoritativeWorkspaceProjection(
  current: BootstrapData,
  patch: Partial<BootstrapData>,
  rawProjection: unknown,
  incomingWorkspaceId?: string,
  currentWorkspaceId?: string,
): Partial<BootstrapData> {
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, currentWorkspaceId);
  const normalized = normalizeWorkspaceProjection(rawProjection);
  if (!normalized) {
    if (workspaceChanged) {
      return { ...patch, workspaceProjection: undefined };
    }
    if (current.workspaceProjection !== undefined) {
      return { ...patch, workspaceProjection: current.workspaceProjection };
    }
    return patch;
  }
  if (incomingWorkspaceId && normalized.workspaceId !== incomingWorkspaceId) {
    return workspaceChanged ? { ...patch, workspaceProjection: undefined } : patch;
  }
  let next: Partial<BootstrapData> = {
    ...patch,
    workspaceProjection: normalized,
  };
  if (normalized.stateSeq <= 0) {
    return next;
  }
  const epochAdvanced = Boolean(
    current.workspaceProjection &&
      current.workspaceProjection.workspaceId === normalized.workspaceId &&
      normalized.workspaceEpoch > current.workspaceProjection.workspaceEpoch,
  );
  if (epochAdvanced) {
    next.stageMaterials = {};
    if (next.task && next.task.id === current.task.id) {
      next.task = emptyLiveTask();
    }
  }
  if (normalized.hasPlanAuthority || normalized.recoveredWithoutLivePlan || epochAdvanced) {
    if (!normalized.hasLivePlan) {
      next.plan = emptyLivePlan();
      next.stageMaterials = {};
      if (normalized.recoveredWithoutLivePlan) {
        next.planRuntimeStatus = {
          reviewPoints: [],
          ...(next.planRuntimeStatus ?? {}),
          recovered: true,
        };
        next = clearProjectedCardSelectionChrome(next);
      }
    } else if (
      normalized.activePlanId &&
      next.plan?.id &&
      next.plan.id !== normalized.activePlanId
    ) {
      next.plan = emptyLivePlan();
      next.stageMaterials = {};
    }
  }
  if ((normalized.hasCardAuthority || epochAdvanced) && !normalized.recoveredWithoutLivePlan) {
    if (!normalized.selectedCardId) {
      next = clearProjectedCardSelectionChrome(next);
    } else if (next.workspaceTrainingState) {
      const cardChanged = Boolean(
        next.workspaceTrainingState.selectedCardId &&
          next.workspaceTrainingState.selectedCardId !== normalized.selectedCardId,
      );
      next.workspaceTrainingState = {
        ...next.workspaceTrainingState,
        selectedCardId: normalized.selectedCardId,
        ...(cardChanged
          ? {
              latestTrainingHandoff: undefined,
              latestTrainingNextHop: undefined,
            }
          : {}),
      };
    }
  }
  return next;
}

function asCapabilityVerificationState(
  value: string | undefined,
): ProviderCapabilityVerificationState | undefined {
  return value === 'verified' || value === 'unsupported' || value === 'unverified' || value === 'disabled'
    ? value
    : undefined;
}

function mapRecoveredProviderLastTest(
  workspace: BootstrapData['memory']['workspace'],
  scope?: RecoveryScope,
): BootstrapData['providerConfig']['lastTestResult'] {
  const record = scope
    ? selectProviderCapabilityForScope(workspace?.latestProviderCapability, scope)
    : normalizeProviderCapabilityRecovery(workspace?.latestProviderCapability);
  if (!record) {
    return undefined;
  }
  return {
    ok: record.ok,
    status: record.ok ? 'connected' : 'failed',
    detail: '',
    checkedAt: record.checkedAt,
    workspaceId: record.workspaceId,
    profileId: record.providerProfileId,
    providerName: record.providerName,
    baseUrl: record.baseUrl,
    model: record.model,
    protocol: record.protocol ? normalizeProviderProtocol(record.protocol) : undefined,
    capabilityEvidence: record.capabilityEvidence.flatMap((entry) => {
      const state = asCapabilityVerificationState(entry.state);
      return state
        ? [{ name: entry.name, declared: entry.declared, observed: entry.observed, state }]
        : [];
    }),
    toolsReady: record.toolsReady,
    toolProbeStatus: asCapabilityVerificationState(record.toolProbeStatus),
    streamingReady: record.streamingReady,
    streamProbeStatus: asCapabilityVerificationState(record.streamProbeStatus),
    visionReady: record.visionReady,
    visionProbeStatus: asCapabilityVerificationState(record.visionProbeStatus),
    thinkingReady: record.thinkingReady,
    thinkingProbeStatus: asCapabilityVerificationState(record.thinkingProbeStatus),
  };
}

export function mapRecoveredStreamingState(
  workspace: BootstrapData['memory']['workspace'],
  fallback: BootstrapData['streamingState'],
  scope?: RecoveryScope,
  previousWorkspaceId?: string,
): BootstrapData['streamingState'] {
  const incomingCheckpoint = recoverStreamingCheckpointAfterRestart(workspace?.latestStreamingCheckpoint);
  const recovered = scope
    ? selectStreamingCheckpointForScope(incomingCheckpoint, scope)
    : incomingCheckpoint;
  const leftoverInScope = leftoverStreamingIsCurrent(
    fallback,
    scope,
    previousWorkspaceId,
    Boolean(incomingCheckpoint) && !recovered,
  );
  if (fallback?.isStreaming && leftoverInScope) {
    return fallback;
  }
  if (!recovered || (recovered.phase !== 'interrupted' && recovered.phase !== 'cancelled')) {
    return leftoverInScope ? fallback : createEmptyTrainerStreamingState();
  }
  return {
    ...createEmptyTrainerStreamingState(),
    ...(leftoverInScope ? fallback : {}),
    isStreaming: false,
    streamError: sanitizeErrorSurfaceText(recovered.error || recovered.stopReason || recovered.phase),
    completionStopReason: recovered.phase,
    streamMessageId: recovered.streamMessageId,
  };
}

function leftoverStreamingIsCurrent(
  fallback: BootstrapData['streamingState'] | undefined,
  scope: RecoveryScope | undefined,
  previousWorkspaceId: string | undefined,
  incomingBelongsToAnotherProvider: boolean,
): boolean {
  if (!fallback) {
    return false;
  }
  if (scope?.workspaceId && previousWorkspaceId && previousWorkspaceId !== scope.workspaceId) {
    return false;
  }
  if (incomingBelongsToAnotherProvider) {
    return false;
  }
  return true;
}

export function lastTestForRecoveryScope(
  leftover: BootstrapData['providerConfig']['lastTestResult'],
  workspace: BootstrapData['memory']['workspace'],
  scope: RecoveryScope | undefined,
  previousWorkspaceId?: string,
): BootstrapData['providerConfig']['lastTestResult'] {
  const recovered = mapRecoveredProviderLastTest(workspace, scope);
  let scopedLeftover = leftover;
  if (!leftover) {
    scopedLeftover = undefined;
  } else if (scope?.workspaceId && previousWorkspaceId && previousWorkspaceId !== scope.workspaceId) {
    scopedLeftover = undefined;
  } else if (!scope?.workspaceId) {
    scopedLeftover = leftover.workspaceId ? undefined : leftover;
  } else if (!leftover.workspaceId || leftover.workspaceId !== scope.workspaceId) {
    scopedLeftover = undefined;
  } else if (scope.providerProfileId) {
    if (!leftover.profileId || leftover.profileId !== scope.providerProfileId) {
      scopedLeftover = undefined;
    }
  } else if (leftover.profileId) {
    scopedLeftover = undefined;
  }
  return preferAuthoritativeProviderLastTest(scopedLeftover, recovered);
}

function reviewQueueTextForScope(
  value: unknown,
  incomingWorkspaceId: string | undefined,
  workspaceChanged: boolean,
): string | undefined {
  const record = asRecord(value);
  if (record) {
    const stamp = asString(record.workspace_id) ?? asString(record.workspaceId);
    if (incomingWorkspaceId) {
      if (workspaceChanged) {
        if (!isCurrentForWorkspace({ workspaceId: stamp || undefined }, incomingWorkspaceId)) {
          return undefined;
        }
      } else if (!trainingRecordMatchesWorkspace(record, incomingWorkspaceId)) {
        return undefined;
      }
    }
    return (
      asString(record.summary) ??
      asString(record.review_queue_summary) ??
      asString(record.reviewQueueSummary) ??
      asString(record.due) ??
      asString(record.next_review_due) ??
      asString(record.nextReviewDue) ??
      asString(record.due_at) ??
      asString(record.dueAt)
    );
  }
  return asString(value);
}

export function mapReviewQueueChrome(
  summaryValue: unknown,
  dueValue: unknown,
  fallbackSummary: string | undefined,
  fallbackDue: string | undefined,
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): { reviewQueueSummary: string; nextReviewDue: string | undefined } {
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  const incomingSummary = reviewQueueTextForScope(summaryValue, incomingWorkspaceId, workspaceChanged);
  const incomingDue = reviewQueueTextForScope(dueValue, incomingWorkspaceId, workspaceChanged);
  if (workspaceChanged) {
    return {
      reviewQueueSummary: incomingSummary ?? '',
      nextReviewDue: incomingDue,
    };
  }
  return {
    reviewQueueSummary: incomingSummary ?? fallbackSummary ?? '',
    nextReviewDue: incomingDue ?? fallbackDue,
  };
}

export function applyRecoveryScopeToWorkspace(
  workspace: BootstrapData['memory']['workspace'],
  scope: RecoveryScope | undefined,
): BootstrapData['memory']['workspace'] {
  if (!workspace || !scope) {
    return workspace;
  }
  return {
    ...workspace,
    workspaceId: scope.workspaceId,
    latestPlanRuntime: selectPlanRuntimeForScope(workspace.latestPlanRuntime, scope),
    latestProviderCapability: selectProviderCapabilityForScope(workspace.latestProviderCapability, scope),
    latestStreamingCheckpoint: selectStreamingCheckpointForScope(workspace.latestStreamingCheckpoint, scope),
  };
}

export function recoveredPlanRuntimeFromSnapshot(snapshot: UnknownRecord | undefined): UnknownRecord | undefined {
  const workspace = asRecord(asRecord(snapshot?.memory)?.workspace);
  return asRecord(workspace?.latest_plan_runtime ?? workspace?.latestPlanRuntime);
}

export function applyLeftoverBoundPlanFiveViewOmit<
  T extends {
    plan?: BootstrapData['plan'];
    planRuntimeStatus?: BootstrapData['planRuntimeStatus'];
    task?: BootstrapData['task'];
    resources?: BootstrapData['resources'];
    memory?: BootstrapData['memory'];
    profile?: BootstrapData['profile'];
    workspaceTrainingState?: BootstrapData['workspaceTrainingState'];
    coachOrientation?: BootstrapData['coachOrientation'];
    suggestedActions?: BootstrapData['suggestedActions'];
  },
>(current: BootstrapData, patch: T): T {
  const liveId = patch.plan?.id ?? '';
  const liveStep = patch.planRuntimeStatus?.currentStep ?? patch.plan?.currentStep ?? '';
  const liveTitle = patch.plan?.title ?? '';
  const labels = leftoverBoundPlanCompetingIdentityLabels({
    livePlanId: liveId,
    liveCurrentStep: liveStep,
    livePlanTitle: liveTitle,
    leftoverPlanId: current.plan.id,
    leftoverPlanTitle: current.plan.title,
    leftoverPlanStep: current.plan.currentStep,
    leftoverCardTitles: [
      current.workspaceTrainingState?.selectedCardTitle,
      current.workspaceTrainingState?.latestTrainingHandoff?.cardTitle,
      current.memory.sandboxPreview?.title,
      current.profile?.onboardingRequest,
      current.profile?.projectContext,
      current.memory.workspace?.onboardingRequest,
      current.memory.workspace?.projectContext,
      current.task?.title,
      ...(current.resources ?? []).map((item) => item.title),
    ],
  });
  if (labels.length === 0) {
    return patch;
  }
  const competing = new Set(labels);
  const omitText = (value: string | undefined): string | undefined => {
    const item = value?.trim() ?? '';
    return item && competing.has(item) ? '' : value;
  };
  const sandboxTitle = patch.memory?.sandboxPreview?.title?.trim() ?? '';
  const selectedDetailTitle = patch.memory?.selectedResourceDetail?.title?.trim() ?? '';
  const handoffTitle = patch.workspaceTrainingState?.latestTrainingHandoff?.cardTitle?.trim() ?? '';
  const orientationLabel = patch.coachOrientation?.objectLabel?.trim() ?? '';
  return {
    ...patch,
    task: patch.task
      ? {
          ...patch.task,
          title: omitText(patch.task.title) ?? '',
        }
      : patch.task,
    resources: patch.resources
      ? patch.resources.filter((item) => !competing.has((item.title ?? '').trim()))
      : patch.resources,
    memory: patch.memory
      ? {
          ...patch.memory,
          sandboxPreview:
            sandboxTitle && competing.has(sandboxTitle) ? undefined : patch.memory.sandboxPreview,
          selectedResourceDetail:
            selectedDetailTitle && competing.has(selectedDetailTitle)
              ? undefined
              : patch.memory.selectedResourceDetail,
          workspace: patch.memory.workspace
            ? {
                ...patch.memory.workspace,
                onboardingRequest: omitText(patch.memory.workspace.onboardingRequest),
                projectContext: omitText(patch.memory.workspace.projectContext),
              }
            : patch.memory.workspace,
        }
      : patch.memory,
    profile: patch.profile
      ? {
          ...patch.profile,
          onboardingRequest: omitText(patch.profile.onboardingRequest),
          projectContext: omitText(patch.profile.projectContext),
        }
      : patch.profile,
    workspaceTrainingState: patch.workspaceTrainingState
      ? {
          ...patch.workspaceTrainingState,
          selectedCardTitle: omitText(patch.workspaceTrainingState.selectedCardTitle),
          latestTrainingHandoff: patch.workspaceTrainingState.latestTrainingHandoff
            ? {
                ...patch.workspaceTrainingState.latestTrainingHandoff,
                cardTitle: omitText(patch.workspaceTrainingState.latestTrainingHandoff.cardTitle),
                learningPhase: competing.has(handoffTitle)
                  ? ''
                  : patch.workspaceTrainingState.latestTrainingHandoff.learningPhase,
              }
            : patch.workspaceTrainingState.latestTrainingHandoff,
          latestTrainingNextHop: patch.workspaceTrainingState.latestTrainingNextHop
            ? {
                ...patch.workspaceTrainingState.latestTrainingNextHop,
                title: omitText(patch.workspaceTrainingState.latestTrainingNextHop.title),
                cardTitle: omitText(patch.workspaceTrainingState.latestTrainingNextHop.cardTitle),
              }
            : patch.workspaceTrainingState.latestTrainingNextHop,
          activeTrainingCardRouting: patch.workspaceTrainingState.activeTrainingCardRouting
            ? {
                ...patch.workspaceTrainingState.activeTrainingCardRouting,
                whyThisCard: omitText(patch.workspaceTrainingState.activeTrainingCardRouting.whyThisCard),
              }
            : patch.workspaceTrainingState.activeTrainingCardRouting,
        }
      : patch.workspaceTrainingState,
    coachOrientation:
      patch.coachOrientation && orientationLabel && competing.has(orientationLabel)
        ? {
            ...patch.coachOrientation,
            objectKind: patch.coachOrientation.objectKind === 'training' ? 'plan' : patch.coachOrientation.objectKind,
            objectLabel: liveStep || liveTitle || patch.coachOrientation.objectLabel,
          }
        : patch.coachOrientation,
    suggestedActions: patch.suggestedActions
      ? patch.suggestedActions.filter((item) => {
          const blob = `${item.action} ${item.label} ${item.rationale ?? ''} ${item.prompt ?? ''} ${item.focusArea ?? ''}`;
          return ![...competing].some((label) => blob.includes(label));
        })
      : patch.suggestedActions,
  };
}

export function applyLeftoverNotLiveTaskGuideFocus<
  T extends {
    implementationGuide?: BootstrapData['implementationGuide'];
    coachFocus?: BootstrapData['coachFocus'];
    coachTurn?: BootstrapData['coachTurn'];
    coachingState?: BootstrapData['coachingState'];
    evaluation?: BootstrapData['evaluation'];
    nextStepHint?: BootstrapData['nextStepHint'];
    planRuntimeStatus?: BootstrapData['planRuntimeStatus'];
    reviewQueueSummary?: BootstrapData['reviewQueueSummary'];
    learnerState?: BootstrapData['learnerState'];
    teachingDecision?: BootstrapData['teachingDecision'];
    workspaceTrainingState?: BootstrapData['workspaceTrainingState'];
    memory?: BootstrapData['memory'];
    profile?: BootstrapData['profile'];
    resources?: BootstrapData['resources'];
    conversation?: BootstrapData['conversation'];
    suggestedActions?: BootstrapData['suggestedActions'];
    plan?: BootstrapData['plan'];
    task?: BootstrapData['task'];
    coachOrientation?: BootstrapData['coachOrientation'];
    streamingState?: BootstrapData['streamingState'];
  },
>(patch: T, preserveSessionHistory = false): T {
  if (patch.planRuntimeStatus?.recovered !== true) {
    return patch;
  }
  if ((patch as { liveResourceFocus?: boolean }).liveResourceFocus === true) {
    // An explicit resource focus is live user work, not recovered plan chrome.
    return patch;
  }
  const chrome = preferRecoveredCoachTaskChrome({
    recovered: true,
    runtimeCurrentStep: patch.planRuntimeStatus.currentStep,
    ideaSummary: patch.implementationGuide?.ideaSummary,
    scopeBoundary: patch.implementationGuide?.scopeBoundary,
    guideCurrentStep: patch.implementationGuide?.currentStep,
    teachingGoal: patch.implementationGuide?.teachingGoal,
    successSignal: patch.implementationGuide?.successSignal,
    fallbackStep: patch.implementationGuide?.fallbackStep,
    currentFocus: patch.coachFocus?.currentFocus,
    activeTask: patch.coachFocus?.activeTask,
    nextStep: patch.coachFocus?.nextStep,
    activeStage: patch.coachFocus?.activeStage,
  });
  const turnChrome = preferRecoveredCoachTurnChrome({
    recovered: true,
    runtimeCurrentStep: patch.planRuntimeStatus.currentStep,
    coachTurnNextStep: patch.coachTurn?.nextStep,
    coachTurnSummary: patch.coachTurn?.summary,
    coachTurnTeachingGoal: patch.coachTurn?.teachingGoal,
    coachTurnEncouragement: patch.coachTurn?.encouragement,
    coachTurnActiveStage: patch.coachTurn?.activeStage,
    coachingStateNextStep: patch.coachingState?.nextStep,
    coachingStateSummary: patch.coachingState?.summary,
    coachingStateTeachingGoal: patch.coachingState?.teachingGoal,
    coachingStateEncouragement: patch.coachingState?.encouragement,
    evaluationNextStep: patch.evaluation?.nextStep,
    nextStepHintTitle: patch.nextStepHint?.title,
    nextStepHintSummary: patch.nextStepHint?.summary,
    resumeThread: patch.coachTurn?.resumeThread ?? patch.coachingState?.resumeThread,
    supportStrategy: patch.coachTurn?.supportStrategy ?? patch.coachingState?.supportStrategy,
    reviewQueueSummary:
      patch.coachTurn?.reviewQueueSummary ??
      patch.reviewQueueSummary ??
      patch.planRuntimeStatus?.reviewQueueSummary,
    continuitySummary: patch.coachFocus?.continuitySummary,
    coachJudgmentSummary: patch.planRuntimeStatus?.coachJudgment?.summary,
    coachJudgmentTeachingGoal: patch.planRuntimeStatus?.coachJudgment?.teachingGoal,
  });
  const runtimeCurrentStep = patch.planRuntimeStatus.currentStep;
  const leftoverChromeIdentity = {
    recovered: true as const,
    runtimeCurrentStep,
    runtimePlanId: patch.memory?.workspace?.latestPlanRuntime?.planId,
    planId: patch.plan?.id,
    planCurrentStep: patch.plan?.currentStep,
  };
  const independentTrainingSelectionLive = independentTrainingSelectionIsLive({
    workspaceId: patch.memory?.workspace?.workspaceId,
    selectedCardId: patch.workspaceTrainingState?.selectedCardId,
    selection: patch.memory?.workspace?.liveTrainingSelection,
  });
  const runtimeNotLive = recoveredRuntimeIsNotLive(leftoverChromeIdentity);
  const leftoverTrainingHandoffNotLive =
    recoveredHandoffIsNotLive(leftoverChromeIdentity) && !independentTrainingSelectionLive;
  const trainingFocusChrome = preferRecoveredTrainingFocusChrome({
    ...leftoverChromeIdentity,
    teachingDecisionFocusArea: patch.teachingDecision?.focusArea,
    learnerStateActiveFocus: patch.learnerState?.activeFocus,
    latestLearningFocusArea:
      patch.workspaceTrainingState?.latestLearningFocusArea ??
      patch.memory?.workspace?.latestLearningFocusArea,
  });
  const trainingHandoffChrome = preferRecoveredTrainingHandoffChrome({
    ...leftoverChromeIdentity,
    recovered: !independentTrainingSelectionLive,
    successSignal: patch.workspaceTrainingState?.latestTrainingHandoff?.successSignal,
    returnWith: patch.workspaceTrainingState?.latestTrainingHandoff?.returnWith,
    cardTitle: patch.workspaceTrainingState?.latestTrainingHandoff?.cardTitle,
    selectedCardTitle: patch.workspaceTrainingState?.selectedCardTitle,
    followup: patch.workspaceTrainingState?.latestLearningFollowup,
    blocker:
      patch.workspaceTrainingState?.latestLearningBlocker ??
      patch.workspaceTrainingState?.latestTrainingHandoff?.blockedBy,
    handoffSummary: patch.workspaceTrainingState?.latestTrainingHandoff?.handoffSummary,
    nextAfterCompletion: patch.workspaceTrainingState?.latestTrainingHandoff?.nextAfterCompletion,
    fallbackAction: patch.workspaceTrainingState?.latestTrainingHandoff?.fallbackAction,
    nextHopTitle: patch.workspaceTrainingState?.latestTrainingNextHop?.title,
    nextHopCardTitle: patch.workspaceTrainingState?.latestTrainingNextHop?.cardTitle,
    nextHopHandoffSummary: patch.workspaceTrainingState?.latestTrainingNextHop?.handoffSummary,
    nextHopNextAfterCompletion: patch.workspaceTrainingState?.latestTrainingNextHop?.nextAfterCompletion,
    nextHopFallbackAction: patch.workspaceTrainingState?.latestTrainingNextHop?.fallbackAction,
    routingNextAfterCompletion:
      patch.workspaceTrainingState?.activeTrainingCardRouting?.nextAfterCompletion,
    routingFallbackAction: patch.workspaceTrainingState?.activeTrainingCardRouting?.fallbackAction,
    whyThisCard: patch.workspaceTrainingState?.activeTrainingCardRouting?.whyThisCard,
    ledgerWhyThisCard: patch.workspaceTrainingState?.trainingEventLedger?.[0]?.whyThisCard,
    returnSummary: patch.workspaceTrainingState?.latestTrainingHandoff?.returnSummary,
    nextHopReturnSummary: patch.workspaceTrainingState?.latestTrainingNextHop?.returnSummary,
    nextHopSummary: patch.workspaceTrainingState?.latestTrainingNextHop?.summary,
    nextHopWhyNow: patch.workspaceTrainingState?.latestTrainingNextHop?.whyNow,
  });
  const normalizeRecoveredTransfer = <TTransfer extends Parameters<typeof preferRecoveredTransferSkill>[0]['transfer']>(
    transfer: TTransfer,
  ) =>
    runtimeNotLive
      ? preferRecoveredTransferSkill({
          recovered: true,
          runtimeCurrentStep,
          transfer,
          language: patch.memory?.workspace?.responseLanguage,
        })
      : transfer;
  const clearRhythmProfile = !preserveSessionHistory;
  const mintingActionsBlocked = leftoverMintingSuggestedActionsAreNotLive({
    ...leftoverChromeIdentity,
    taskTitle: patch.task?.title,
  });
  const leftoverHonestSuggestedActions = runtimeNotLive
    ? []
    : mintingActionsBlocked
      ? (patch.suggestedActions ?? []).filter(
          (item) => !['plan', 'task', 'next_task', 'card'].includes(String(item.action ?? '')),
        )
      : patch.suggestedActions;
  const clearStreamingCheckpoint = runtimeNotLive && !patch.streamingState?.isStreaming;
  return {
    ...patch,
    implementationGuide: patch.implementationGuide
      ? {
          ...patch.implementationGuide,
          ideaSummary: chrome.ideaSummary ?? '',
          scopeBoundary: chrome.scopeBoundary ?? '',
          currentStep: chrome.currentStep ?? '',
          teachingGoal: chrome.teachingGoal,
          successSignal: chrome.successSignal,
          fallbackStep: chrome.fallbackStep,
        }
      : patch.implementationGuide,
    coachFocus: patch.coachFocus
      ? {
          ...patch.coachFocus,
          currentFocus: chrome.currentFocus,
          activeTask: chrome.activeTask,
          nextStep: chrome.nextStep,
          activeStage: chrome.activeStage,
          continuitySummary: turnChrome.continuitySummary,
        }
      : patch.coachFocus,
    coachTurn: patch.coachTurn
      ? {
          ...patch.coachTurn,
          nextStep: turnChrome.coachTurnNextStep ?? '',
          summary: turnChrome.coachTurnSummary ?? '',
          teachingGoal: turnChrome.coachTurnTeachingGoal,
          encouragement: turnChrome.coachTurnEncouragement,
          activeStage: turnChrome.coachTurnActiveStage,
          resumeThread: turnChrome.resumeThread,
          supportStrategy: turnChrome.supportStrategy,
          reviewQueueSummary: turnChrome.reviewQueueSummary,
        }
      : patch.coachTurn,
    coachingState: patch.coachingState
      ? {
          ...patch.coachingState,
          nextStep: turnChrome.coachingStateNextStep ?? '',
          summary: turnChrome.coachingStateSummary ?? '',
          teachingGoal: turnChrome.coachingStateTeachingGoal,
          encouragement: turnChrome.coachingStateEncouragement,
          resumeThread: turnChrome.resumeThread,
          supportStrategy: turnChrome.supportStrategy,
        }
      : patch.coachingState,
    evaluation: patch.evaluation
      ? {
          ...patch.evaluation,
          nextStep: turnChrome.evaluationNextStep ?? '',
          headline: runtimeNotLive ? '' : patch.evaluation.headline,
        }
      : patch.evaluation,
    nextStepHint: patch.nextStepHint
      ? {
          ...patch.nextStepHint,
          title: turnChrome.nextStepHintTitle ?? '',
          summary: turnChrome.nextStepHintSummary,
        }
      : patch.nextStepHint,
    reviewQueueSummary: turnChrome.reviewQueueSummary ?? '',
    planRuntimeStatus: patch.planRuntimeStatus
      ? {
          ...patch.planRuntimeStatus,
          reviewQueueSummary: turnChrome.reviewQueueSummary,
          coachJudgment: patch.planRuntimeStatus.coachJudgment
            ? {
                ...patch.planRuntimeStatus.coachJudgment,
                resumeThread: turnChrome.resumeThread,
                supportStrategy: turnChrome.supportStrategy,
                summary: turnChrome.coachJudgmentSummary,
                teachingGoal: turnChrome.coachJudgmentTeachingGoal,
              }
            : patch.planRuntimeStatus.coachJudgment,
        }
      : patch.planRuntimeStatus,
    learnerState: patch.learnerState
      ? {
          ...patch.learnerState,
          activeFocus: trainingFocusChrome.learnerStateActiveFocus ?? '',
        }
      : patch.learnerState,
    teachingDecision: patch.teachingDecision
      ? {
          ...patch.teachingDecision,
          focusArea: trainingFocusChrome.teachingDecisionFocusArea ?? '',
        }
      : patch.teachingDecision,
    workspaceTrainingState: patch.workspaceTrainingState
      ? {
          ...patch.workspaceTrainingState,
          latestTransferState: normalizeRecoveredTransfer(patch.workspaceTrainingState.latestTransferState),
          latestLearningFocusArea: trainingFocusChrome.latestLearningFocusArea,
          selectedCardId: leftoverTrainingHandoffNotLive
            ? undefined
            : patch.workspaceTrainingState.selectedCardId,
          selectedCardTitle: independentTrainingSelectionLive
            ? patch.workspaceTrainingState.trainingCardCandidates?.find(
                card => card.cardId === patch.workspaceTrainingState?.selectedCardId,
              )?.title ?? patch.workspaceTrainingState.activeTrainingCardRouting?.selectedCard?.title ??
              patch.workspaceTrainingState.selectedCardTitle
            : trainingHandoffChrome.selectedCardTitle,
          latestLearningFollowup: trainingHandoffChrome.followup,
          latestLearningBlocker: trainingHandoffChrome.blocker,
          latestLearningVerifiedResult: leftoverTrainingHandoffNotLive
            ? undefined
            : patch.workspaceTrainingState.latestLearningVerifiedResult,
          latestLearningPartialProgress: leftoverTrainingHandoffNotLive
            ? undefined
            : patch.workspaceTrainingState.latestLearningPartialProgress,
          reviewArtifact: leftoverTrainingHandoffNotLive
            ? undefined
            : patch.workspaceTrainingState.reviewArtifact,
          latestTrainingHandoff: patch.workspaceTrainingState.latestTrainingHandoff
            ? {
                ...patch.workspaceTrainingState.latestTrainingHandoff,
                successSignal: trainingHandoffChrome.successSignal,
                returnWith: trainingHandoffChrome.returnWith,
                cardTitle: trainingHandoffChrome.cardTitle,
                blockedBy: trainingHandoffChrome.blocker,
                handoffSummary: trainingHandoffChrome.handoffSummary,
                nextAfterCompletion: trainingHandoffChrome.nextAfterCompletion,
                fallbackAction: trainingHandoffChrome.fallbackAction,
                returnSummary: trainingHandoffChrome.returnSummary,
              }
            : patch.workspaceTrainingState.latestTrainingHandoff,
          latestTrainingNextHop: patch.workspaceTrainingState.latestTrainingNextHop
            ? {
                ...patch.workspaceTrainingState.latestTrainingNextHop,
                title: trainingHandoffChrome.nextHopTitle,
                cardTitle: trainingHandoffChrome.nextHopCardTitle,
                handoffSummary: trainingHandoffChrome.nextHopHandoffSummary,
                nextAfterCompletion: trainingHandoffChrome.nextHopNextAfterCompletion,
                fallbackAction: trainingHandoffChrome.nextHopFallbackAction,
                returnSummary: trainingHandoffChrome.nextHopReturnSummary,
                summary: trainingHandoffChrome.nextHopSummary,
                whyNow: trainingHandoffChrome.nextHopWhyNow,
              }
            : patch.workspaceTrainingState.latestTrainingNextHop,
          activeTrainingCardRouting: patch.workspaceTrainingState.activeTrainingCardRouting
            ? {
                ...patch.workspaceTrainingState.activeTrainingCardRouting,
                nextAfterCompletion: trainingHandoffChrome.routingNextAfterCompletion,
                fallbackAction: trainingHandoffChrome.routingFallbackAction,
                whyThisCard: trainingHandoffChrome.whyThisCard,
              }
            : patch.workspaceTrainingState.activeTrainingCardRouting,
          trainingEventLedger: patch.workspaceTrainingState.trainingEventLedger?.length
            ? [
                {
                  ...patch.workspaceTrainingState.trainingEventLedger[0],
                  whyThisCard: trainingHandoffChrome.ledgerWhyThisCard,
                },
                ...patch.workspaceTrainingState.trainingEventLedger.slice(1),
              ]
            : patch.workspaceTrainingState.trainingEventLedger,
        }
      : patch.workspaceTrainingState,
    profile: clearRhythmProfile && patch.profile
      ? {
          ...patch.profile,
          preferredRhythm: undefined,
          preferredLearningMode: undefined,
        }
      : patch.profile,
    memory: patch.memory
      ? {
          ...patch.memory,
          activeThread: runtimeNotLive ? undefined : patch.memory.activeThread,
          selectedResourceDetail: undefined,
          sandboxPreview: undefined,
          sandboxState: !patch.memory.sandboxState?.authority?.authorityScope
            ? undefined
            : patch.memory.sandboxState,
          workspace: patch.memory.workspace
            ? {
                ...patch.memory.workspace,
                latestLearningFocusArea: trainingFocusChrome.latestLearningFocusArea,
                preferredRhythm: clearRhythmProfile ? undefined : patch.memory.workspace.preferredRhythm,
                preferredLearningMode: clearRhythmProfile
                  ? undefined
                  : patch.memory.workspace.preferredLearningMode,
                latestStreamingCheckpoint: clearStreamingCheckpoint
                  ? undefined
                  : patch.memory.workspace.latestStreamingCheckpoint,
                latestTransferState: normalizeRecoveredTransfer(patch.memory.workspace.latestTransferState),
              }
            : patch.memory.workspace,
          workspaceUnderstanding: runtimeNotLive && patch.memory.workspaceUnderstanding
            ? { ...patch.memory.workspaceUnderstanding, firstLookSummary: undefined }
            : patch.memory.workspaceUnderstanding,
        }
      : patch.memory,
    resources: patch.resources?.filter(resourceRecordIsAcknowledgedUpload),
    conversation: runtimeNotLive && !preserveSessionHistory ? [] : patch.conversation,
    suggestedActions: leftoverHonestSuggestedActions,
    coachOrientation:
      clearStreamingCheckpoint && patch.coachOrientation?.primaryAction === 'resume_checkpoint'
        ? undefined
        : patch.coachOrientation,
    streamingState: clearStreamingCheckpoint
      ? createEmptyTrainerStreamingState()
      : patch.streamingState,
  };
}

export function leftoverFallbackTitleIsNotLiveForBoundPlan(
  leftoverTitle: string | undefined,
  workspace: UnknownRecord | undefined,
): boolean {
  const runtime = asRecord(workspace?.latest_plan_runtime ?? workspace?.latestPlanRuntime);
  const leftover = leftoverTitle?.trim() ?? '';
  if (!runtime || !leftover) {
    return false;
  }
  const liveStep = asText(runtime.current_step) ?? asText(runtime.currentStep) ?? '';
  return leftover !== liveStep;
}

export function leftoverLibraryFallbackIsNotLiveForBoundPlan(
  fallback: ResourceRecordView[] | undefined,
  workspace: UnknownRecord | undefined,
): boolean {
  return (fallback ?? []).some((item) => leftoverFallbackTitleIsNotLiveForBoundPlan(item.title, workspace));
}
