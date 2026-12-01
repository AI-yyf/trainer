import { normalizeAssistanceLevel } from "../../../../shared/src/assistanceLevel";
import { sanitizeErrorSurfaceText } from "../../../../shared/src/errorSurfaceSanitizer";
import { normalizeTransferSkillStateRecord } from "../../../../shared/src/transferSkillGovernance";
import type { GoalActivity, GoalSession } from "../../../../shared/src/models";
import { selectTrainingChromeForScope, isCurrentForWorkspace, trainingRecordMatchesWorkspace } from "../../../../shared/src/workspaceRecoveryGovernance";
import type { TrainingSkillEvidenceRowView, BootstrapData, TrainerProjectListEntryView, TrainerProjectsListView } from "../types";
import type { UnknownRecord, WorkspaceTrainingStateView, TrainingHandoffStateView, TrainingNextHopStateView, TrainingCardCandidateStateView, ActiveTrainingCardRoutingStateView, TrainingBlockedCardCandidateStateView, TrainingEventLedgerEntryStateView, ReviewArtifactStateView, ScenarioLabStateView, TheoryDrillStateView, TheoryDrillQuestionStateView, TrainerWorkspaceAdmissionStateView } from "./types";
import { asRecord, asString, asNumber, asBoolean, asStringArray, asRecordArray, toLinkedContext, toReviewSource, toReviewSeverity, toReviewSurfaceMode, toTrainingConversationCandidateType, toTrainingCardType, toTrainingLearningPhase, toTrainingContinueIn, toTrainingNextHopCandidateType, toTrainingProjectScope, toTrainingNextHopContinueIn, toTrainingNextHopStatus, toTrainingReturnMode } from "./coercion";

export function scopedTrainingSubmodeValue(
  value: unknown,
  incomingWorkspaceId: string | undefined,
  sameWorkspace: boolean,
): unknown {
  if (value === undefined || value === null) {
    return value;
  }
  if (Array.isArray(value)) {
    if (!incomingWorkspaceId) {
      return value;
    }
    return value.filter((item) => {
      const record = asRecord(item);
      if (!record) {
        return false;
      }
      if (!sameWorkspace) {
        const stamp = asString(record.workspace_id) ?? asString(record.workspaceId);
        if (!stamp) {
          return Boolean(
            asString(record.title) ||
              asString(record.card_id) ||
              asString(record.cardId) ||
              asString(record.event_id) ||
              asString(record.eventId) ||
              asString(record.selected_card_id) ||
              asString(record.selectedCardId) ||
              asString(record.selected_card_title) ||
              asString(record.selectedCardTitle) ||
              asString(record.why_this_card) ||
              asString(record.whyThisCard) ||
              asString(record.card_candidate_id) ||
              asString(record.cardCandidateId),
          );
        }
        return isCurrentForWorkspace({ workspaceId: stamp }, incomingWorkspaceId);
      }
      return trainingRecordMatchesWorkspace(record, incomingWorkspaceId);
    });
  }
  const record = asRecord(value);
  if (!record || !incomingWorkspaceId) {
    return value;
  }
  if (!sameWorkspace) {
    const stamp = asString(record.workspace_id) ?? asString(record.workspaceId);
    if (!stamp) {
      return value;
    }
    return isCurrentForWorkspace({ workspaceId: stamp }, incomingWorkspaceId) ? value : undefined;
  }
  return trainingRecordMatchesWorkspace(record, incomingWorkspaceId) ? value : undefined;
}

export function scopedLatestTransferState(
  value: unknown,
  incomingWorkspaceId: string | undefined,
  sameWorkspace: boolean,
): ReturnType<typeof normalizeTransferSkillStateRecord> {
  const incoming = normalizeTransferSkillStateRecord(value);
  if (!incoming) {
    return undefined;
  }
  if (incoming.workspaceIds.length === 0 && incoming.state === 'transferable') {
    return undefined;
  }
  if (!incomingWorkspaceId) {
    return sameWorkspace ? incoming : undefined;
  }
  if (sameWorkspace) {
    return incoming;
  }
  if (incoming.workspaceIds.length === 0) {
    return undefined;
  }
  return incoming.workspaceIds.includes(incomingWorkspaceId) ? incoming : undefined;
}

const SKILL_DIMENSION_KEYS = [
  'comprehension',
  'implementation',
  'debugging',
  'expression',
  'appreciation',
  'transfer',
  'delayed_recall',
] as const;

const SKILL_STATE_VALUES = new Set([
  'not_verified',
  'assisted',
  'independent',
  'repeat_verified',
  'needs_review',
]);

function mapTrainingSkillProjection(
  value: unknown,
  fallback: WorkspaceTrainingStateView['skillProjection'],
  incomingWorkspaceId: string | undefined,
): WorkspaceTrainingStateView['skillProjection'] {
  const record = asRecord(value);
  const dimensionsRecord = asRecord(record?.dimensions);
  if (!record || !dimensionsRecord) {
    return fallback;
  }
  // Workspace scoping: a projection recorded under another workspace must
  // never leak into this workspace's view (same contract as training handoffs).
  const projectionWorkspaceId = asString(record.workspace_id) ?? asString(record.workspaceId);
  if (incomingWorkspaceId && projectionWorkspaceId && projectionWorkspaceId !== incomingWorkspaceId) {
    return undefined;
  }
  const dimensions: NonNullable<WorkspaceTrainingStateView['skillProjection']>['dimensions'] = {};
  let hasDimension = false;
  for (const dimension of SKILL_DIMENSION_KEYS) {
    const raw = asRecord(dimensionsRecord[dimension]);
    if (!raw) {
      continue;
    }
    const state = asString(raw.state);
    if (!state || !SKILL_STATE_VALUES.has(state)) {
      continue;
    }
    const evidenceRows: TrainingSkillEvidenceRowView[] = [];
    const rawEvidence = Array.isArray(raw.evidence) ? raw.evidence : [];
    for (const row of rawEvidence) {
      const rowRecord = asRecord(row);
      if (!rowRecord) {
        continue;
      }
      evidenceRows.push({
        evidenceId: asString(rowRecord.evidence_id) ?? asString(rowRecord.evidenceId),
        attemptId: asString(rowRecord.attempt_id) ?? asString(rowRecord.attemptId),
        timestamp: asString(rowRecord.timestamp),
        result: asString(rowRecord.result),
        assistanceLevel: normalizeAssistanceLevel(
          asString(rowRecord.assistance_level) ?? asString(rowRecord.assistanceLevel),
        ),
        trustLevel: asString(rowRecord.trust_level) ?? asString(rowRecord.trustLevel),
        evidenceKind: asString(rowRecord.evidence_kind) ?? asString(rowRecord.evidenceKind),
        scenario: asString(rowRecord.scenario),
        recallDelayDays:
          typeof rowRecord.recall_delay_days === 'number'
            ? rowRecord.recall_delay_days
            : undefined,
        recallRating: asString(rowRecord.recall_rating) ?? asString(rowRecord.recallRating),
        delayedRecallQualified:
          typeof rowRecord.delayed_recall_qualified === 'boolean'
            ? rowRecord.delayed_recall_qualified
            : undefined,
      });
    }
    const rawIndependentAttempts =
      typeof raw.independent_attempt_count === 'number'
        ? raw.independent_attempt_count
        : typeof raw.independentAttemptCount === 'number'
          ? raw.independentAttemptCount
          : undefined;
    const rawIndependentEvidence =
      typeof raw.independent_evidence_count === 'number'
        ? raw.independent_evidence_count
        : typeof raw.independentEvidenceCount === 'number'
          ? raw.independentEvidenceCount
          : undefined;
    const dimensionView: NonNullable<
      WorkspaceTrainingStateView['skillProjection']
    >['dimensions'][typeof dimension] = {
      state: state as 'not_verified' | 'assisted' | 'independent' | 'repeat_verified' | 'needs_review',
      score: typeof raw.score === 'number' ? raw.score : undefined,
      verifiedCount: typeof raw.verified_count === 'number' ? raw.verified_count : undefined,
      independentAttemptCount: rawIndependentAttempts,
      independentEvidenceCount: rawIndependentEvidence,
      cognitiveStage: asString(raw.cognitive_stage) ?? asString(raw.cognitiveStage),
      cardId: asString(raw.card_id),
      evidence: evidenceRows,
    };
    hasDimension = true;
    dimensions[dimension] = dimensionView;
  }
  if (!hasDimension) {
    const incomingWorkspaceId = asString(record.workspace_id) ?? asString(record.workspaceId);
    const fallbackWorkspaceId = fallback?.workspaceId;
    if (
      fallback &&
      incomingWorkspaceId &&
      fallbackWorkspaceId &&
      incomingWorkspaceId === fallbackWorkspaceId
    ) {
      return fallback;
    }
    return undefined;
  }
  return {
    workspaceId: asString(record.workspace_id) ?? asString(record.workspaceId),
    attemptId: asString(record.attempt_id) ?? asString(record.attemptId),
    cardId: asString(record.card_id) ?? asString(record.cardId),
    subjectFamily: asString(record.subject_family) ?? asString(record.subjectFamily),
    updatedAt: asString(record.updated_at) ?? asString(record.updatedAt),
    dimensions,
  };
}

export function mapWorkspaceTrainingState(
  value: unknown,
  fallback: BootstrapData['workspaceTrainingState'],
): BootstrapData['workspaceTrainingState'] {
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }

  const workspaceRecord = asRecord(record.workspace);
  const incomingWorkspaceId =
    asString(workspaceRecord?.workspace_id) ?? asString(workspaceRecord?.workspaceId);
  const fallbackWorkspaceId = fallback?.workspaceId;
  const sameWorkspace =
    Boolean(incomingWorkspaceId) &&
    Boolean(fallbackWorkspaceId) &&
    incomingWorkspaceId === fallbackWorkspaceId;
  const incomingSelectedCardId =
    asString(workspaceRecord?.selected_card_id) ?? asString(workspaceRecord?.selectedCardId);
  const hasIncomingSelectedCardId = Boolean(
    workspaceRecord &&
      (Object.prototype.hasOwnProperty.call(workspaceRecord, "selected_card_id") ||
        Object.prototype.hasOwnProperty.call(workspaceRecord, "selectedCardId")),
  );
  // An explicitly empty selected_card_id is a server release (skip/archive),
  // not "no information". It must not inherit the previous card chrome.
  const selectionExplicitlyCleared =
    hasIncomingSelectedCardId && !incomingSelectedCardId;
  const sameSelectedCard = !incomingSelectedCardId || incomingSelectedCardId === fallback?.selectedCardId;
  const chromeFallback = sameWorkspace && sameSelectedCard && !selectionExplicitlyCleared
    ? fallback
    : undefined;
  const rawHandoff = workspaceRecord?.latest_training_handoff ?? workspaceRecord?.latestTrainingHandoff;
  const rawNextHop = workspaceRecord?.latest_training_next_hop ?? workspaceRecord?.latestTrainingNextHop;
  const scopedHandoff =
    !incomingWorkspaceId || trainingRecordMatchesWorkspace(rawHandoff, incomingWorkspaceId ?? "")
      ? rawHandoff
      : undefined;
  const scopedNextHop =
    !incomingWorkspaceId || trainingRecordMatchesWorkspace(rawNextHop, incomingWorkspaceId ?? "")
      ? rawNextHop
      : undefined;
  const incomingTitle =
    asString(workspaceRecord?.selected_card_title) ?? asString(workspaceRecord?.selectedCardTitle);
  const chromeSource =
    workspaceRecord?.latest_training_chrome ??
    workspaceRecord?.latestTrainingChrome ?? {
      workspaceId:
        asString(asRecord(scopedHandoff)?.workspace_id) ??
        asString(asRecord(scopedHandoff)?.workspaceId) ??
        asString(asRecord(scopedNextHop)?.workspace_id) ??
        asString(asRecord(scopedNextHop)?.workspaceId),
      selectedCardTitle: incomingTitle,
    };
  const scopedChrome = incomingWorkspaceId
    ? selectTrainingChromeForScope(chromeSource, { workspaceId: incomingWorkspaceId })
    : undefined;
  const titleMismatched =
    Boolean(incomingWorkspaceId) &&
    !trainingRecordMatchesWorkspace(chromeSource, incomingWorkspaceId ?? "");
  const mapped: WorkspaceTrainingStateView = {
    workspaceId: incomingWorkspaceId ?? (sameWorkspace ? fallbackWorkspaceId : undefined),
    latestConversationHandoff: mapTrainingHandoff(
      workspaceRecord?.latest_conversation_handoff ?? workspaceRecord?.latestConversationHandoff,
      chromeFallback?.latestConversationHandoff,
    ),
    latestTrainingHandoff: mapTrainingHandoff(
      scopedHandoff,
      chromeFallback?.latestTrainingHandoff,
    ),
    latestTrainingReliability: mapTrainingReliability(
      scopedTrainingSubmodeValue(
        workspaceRecord?.latest_training_reliability ?? workspaceRecord?.latestTrainingReliability,
        incomingWorkspaceId,
        sameWorkspace,
      ),
      chromeFallback?.latestTrainingReliability,
    ),
    latestTransferState:
      scopedLatestTransferState(
        workspaceRecord?.latest_transfer_state ?? workspaceRecord?.latestTransferState,
        incomingWorkspaceId,
        sameWorkspace,
      ) ?? chromeFallback?.latestTransferState,
    latestTrainingNextHop: mapTrainingNextHop(
      scopedNextHop,
      chromeFallback?.latestTrainingNextHop,
    ),
    latestTrainingSubmode:
      asString(workspaceRecord?.latest_training_submode) ??
      asString(workspaceRecord?.latestTrainingSubmode) ??
      chromeFallback?.latestTrainingSubmode,
    latestLearningFocusArea:
      asString(workspaceRecord?.latest_learning_focus_area) ??
      asString(workspaceRecord?.latestLearningFocusArea) ??
      chromeFallback?.latestLearningFocusArea,
    latestLearningFollowup:
      asString(workspaceRecord?.latest_learning_followup) ??
      asString(workspaceRecord?.latestLearningFollowup) ??
      chromeFallback?.latestLearningFollowup,
    latestLearningVerifiedResult:
      asString(workspaceRecord?.latest_learning_verified_result) ??
      asString(workspaceRecord?.latestLearningVerifiedResult) ??
      chromeFallback?.latestLearningVerifiedResult,
    latestLearningBlocker:
      asString(workspaceRecord?.latest_learning_blocker) ??
      asString(workspaceRecord?.latestLearningBlocker) ??
      chromeFallback?.latestLearningBlocker,
    latestLearningAbandonReason:
      asString(workspaceRecord?.latest_learning_abandon_reason) ??
      asString(workspaceRecord?.latestLearningAbandonReason) ??
      chromeFallback?.latestLearningAbandonReason,
    latestLearningPartialProgress:
      asString(workspaceRecord?.latest_learning_partial_progress) ??
      asString(workspaceRecord?.latestLearningPartialProgress) ??
      chromeFallback?.latestLearningPartialProgress,
    selectedCardId:
      asString(workspaceRecord?.selected_card_id) ??
      asString(workspaceRecord?.selectedCardId) ??
      chromeFallback?.selectedCardId,
    selectedCardType:
      toTrainingCardType(asString(workspaceRecord?.selected_card_type) ?? asString(workspaceRecord?.selectedCardType)) ??
      chromeFallback?.selectedCardType,
    selectedCardTitle: titleMismatched
      ? undefined
      : (scopedChrome?.selectedCardTitle ??
        incomingTitle ??
        (sameWorkspace ? fallback?.selectedCardTitle : undefined)),
    selectedCardStatus:
      asString(workspaceRecord?.selected_card_status) ??
      asString(workspaceRecord?.selectedCardStatus) ??
      chromeFallback?.selectedCardStatus,
    trainingCardCandidates: mapTrainingCardCandidates(
      scopedTrainingSubmodeValue(
        record.training_card_candidates ?? record.trainingCardCandidates,
        incomingWorkspaceId,
        sameWorkspace,
      ),
      chromeFallback?.trainingCardCandidates,
    ),
    activeTrainingCardRouting: mapActiveTrainingCardRouting(
      scopedTrainingSubmodeValue(
        record.active_training_card_routing ?? record.activeTrainingCardRouting,
        incomingWorkspaceId,
        sameWorkspace,
      ),
      chromeFallback?.activeTrainingCardRouting,
    ),
    trainingEventLedger: mapTrainingEventLedger(
      scopedTrainingSubmodeValue(
        record.training_event_ledger ?? record.trainingEventLedger,
        incomingWorkspaceId,
        sameWorkspace,
      ),
      chromeFallback?.trainingEventLedger,
    ),
    reviewArtifact: mapReviewArtifact(
      scopedTrainingSubmodeValue(
        record.review_artifact ?? record.reviewArtifact,
        incomingWorkspaceId,
        sameWorkspace,
      ),
      chromeFallback?.reviewArtifact,
    ),
    scenarioLab: mapScenarioLab(
      scopedTrainingSubmodeValue(
        record.scenario_lab ?? record.scenarioLab,
        incomingWorkspaceId,
        sameWorkspace,
      ),
      chromeFallback?.scenarioLab,
    ),
    theoryDrill: mapTheoryDrill(
      scopedTrainingSubmodeValue(
        record.theory_drill ?? record.theoryDrill,
        incomingWorkspaceId,
        sameWorkspace,
      ),
      chromeFallback?.theoryDrill,
    ),
    dueReviews:
      record.due_reviews === undefined && record.dueReviews === undefined
        ? chromeFallback?.dueReviews ?? []
        : mapDueReviews(
            record.due_reviews ?? record.dueReviews,
            incomingWorkspaceId,
            !sameWorkspace,
          ),
    skillProjection: mapTrainingSkillProjection(
      workspaceRecord?.training_skill_projection ?? workspaceRecord?.trainingSkillProjection,
      sameWorkspace ? fallback?.skillProjection : undefined,
      incomingWorkspaceId,
    ),
  };

  if (!hasWorkspaceTrainingStateContent(mapped)) {
    return fallback;
  }

  const selectedCardId = mapped.selectedCardId?.trim();
  const handoffCardId = mapped.latestTrainingHandoff?.cardId?.trim();
  const selectedCard = mapped.trainingCardCandidates?.find(card => card.cardId === selectedCardId) ??
    (mapped.activeTrainingCardRouting?.selectedCard?.cardId === selectedCardId
      ? mapped.activeTrainingCardRouting?.selectedCard : undefined);
  const handoffMismatched = Boolean(handoffCardId) && (
    (Boolean(selectedCardId) && selectedCardId !== handoffCardId) ||
    selectionExplicitlyCleared
  );
  if (handoffMismatched) {
    // Stored handoffs remain historical facts. They cannot supply completion,
    // proof, or a Return action for a different newly selected card, and an
    // explicitly released selection (skip/archive) must not be resurrected by
    // a stale handoff fallback.
    mapped.latestTrainingHandoff = undefined;
    mapped.latestTrainingNextHop = undefined;
    mapped.latestLearningVerifiedResult = undefined;
    mapped.latestLearningFollowup = undefined;
    mapped.latestLearningBlocker = undefined;
    mapped.latestLearningPartialProgress = undefined;
    mapped.latestLearningAbandonReason = undefined;
    mapped.latestTrainingSubmode = mapped.reviewArtifact?.id === selectedCardId
      ? mapped.latestTrainingSubmode : mapped.selectedCardType;
    mapped.selectedCardTitle = selectedCard?.title;
  }
  if (selectionExplicitlyCleared) {
    // The server released the selection (skip/archive). Keep candidates and
    // the event ledger as history, but never let stale fallbacks resurrect an
    // unactionable Training card.
    mapped.latestTrainingHandoff = undefined;
    mapped.latestTrainingNextHop = undefined;
    mapped.activeTrainingCardRouting = undefined;
    mapped.selectedCardTitle = undefined;
    mapped.selectedCardStatus = undefined;
    mapped.latestTrainingSubmode = undefined;
  }
  const selectedCardChanged = Boolean(
    sameWorkspace && fallback?.selectedCardId && incomingSelectedCardId && !sameSelectedCard,
  );
  if (selectedCardChanged && mapped.reviewArtifact?.id !== selectedCardId) {
    mapped.latestTrainingSubmode = mapped.selectedCardType;
  }

  return mapped;
}

function toTrainingReliabilityPhase(
  value: string | undefined,
): NonNullable<WorkspaceTrainingStateView['latestTrainingReliability']>['phase'] {
  if (
    value === "intent" ||
    value === "pending" ||
    value === "executing" ||
    value === "succeeded" ||
    value === "failed" ||
    value === "acked" ||
    value === "cancelled"
  ) {
    return value;
  }
  return undefined;
}

function toTrainingReliabilityOutcome(
  value: string | undefined,
): NonNullable<WorkspaceTrainingStateView['latestTrainingReliability']>['outcome'] {
  if (
    value === "success" ||
    value === "failure" ||
    value === "cancelled" ||
    value === "timeout" ||
    value === ""
  ) {
    return value;
  }
  return undefined;
}

function mapTrainingReliability(
  value: unknown,
  fallback: WorkspaceTrainingStateView['latestTrainingReliability'],
): WorkspaceTrainingStateView['latestTrainingReliability'] {
  if (value === undefined || value === null) {
    return fallback;
  }
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }
  const requestId =
    asString(record.request_id) ?? asString(record.requestId) ?? fallback?.requestId;
  if (!requestId) {
    return fallback;
  }
  return {
    requestId,
    idempotencyKey:
      asString(record.idempotency_key) ?? asString(record.idempotencyKey) ?? fallback?.idempotencyKey,
    commandId: asString(record.command_id) ?? asString(record.commandId) ?? fallback?.commandId,
    cardId: asString(record.card_id) ?? asString(record.cardId) ?? fallback?.cardId,
    handoffId: asString(record.handoff_id) ?? asString(record.handoffId) ?? fallback?.handoffId,
    phase:
      toTrainingReliabilityPhase(asString(record.phase)) ?? fallback?.phase,
    revision: asNumber(record.revision) ?? fallback?.revision,
    snapshotRevision:
      asNumber(record.snapshot_revision) ?? asNumber(record.snapshotRevision) ?? fallback?.snapshotRevision,
    createdAt: asString(record.created_at) ?? asString(record.createdAt) ?? fallback?.createdAt,
    updatedAt: asString(record.updated_at) ?? asString(record.updatedAt) ?? fallback?.updatedAt,
    ackedAt: asString(record.acked_at) ?? asString(record.ackedAt) ?? fallback?.ackedAt,
    timeoutAt: asString(record.timeout_at) ?? asString(record.timeoutAt) ?? fallback?.timeoutAt,
    cancelRequested:
      asBoolean(record.cancel_requested) ?? asBoolean(record.cancelRequested) ?? fallback?.cancelRequested,
    outcome:
      toTrainingReliabilityOutcome(asString(record.outcome)) ?? fallback?.outcome,
    error: (() => {
      const rawError = asString(record.error) ?? fallback?.error;
      return rawError ? sanitizeErrorSurfaceText(rawError) : undefined;
    })(),
    recoverable: asBoolean(record.recoverable) ?? fallback?.recoverable,
    recoveryAction:
      asString(record.recovery_action) ?? asString(record.recoveryAction) ?? fallback?.recoveryAction,
    learningPhase:
      asString(record.learning_phase) ?? asString(record.learningPhase) ?? fallback?.learningPhase,
  };
}

function mapTrainingHandoff(
  value: unknown,
  fallback: WorkspaceTrainingStateView['latestTrainingHandoff'],
): WorkspaceTrainingStateView['latestTrainingHandoff'] {
  if (value === undefined || value === null) {
    return fallback;
  }
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }

  const incomingHandoffId = asString(record.handoff_id) ?? asString(record.handoffId);
  const incomingCardId = asString(record.card_id) ?? asString(record.cardId);
  const incomingCandidateId = asString(record.candidate_id) ?? asString(record.candidateId);
  const sameHandoff = (!incomingHandoffId || incomingHandoffId === fallback?.handoffId) &&
    (!incomingCardId || incomingCardId === fallback?.cardId) &&
    (!incomingCandidateId || incomingCandidateId === fallback?.candidateId);
  const mapped: TrainingHandoffStateView = {
    cardId: incomingCardId ?? (sameHandoff ? fallback?.cardId : undefined),
    reflection: asString(record.reflection) ?? (sameHandoff ? fallback?.reflection : undefined),
    reflectedAt:
      asString(record.reflected_at) ?? asString(record.reflectedAt) ??
      (sameHandoff ? fallback?.reflectedAt : undefined),
    handoffId:
      asString(record.handoff_id) ??
      asString(record.handoffId) ??
      fallback?.handoffId,
    learningPhase:
      toTrainingLearningPhase(asString(record.learning_phase) ?? asString(record.learningPhase)) ??
      fallback?.learningPhase,
    candidateId: asString(record.candidate_id) ?? asString(record.candidateId) ?? fallback?.candidateId,
    candidateType:
      toTrainingConversationCandidateType(
        asString(record.candidate_type) ?? asString(record.candidateType),
      ) ?? fallback?.candidateType,
    targetKind: asString(record.target_kind) ?? asString(record.targetKind) ?? fallback?.targetKind,
    targetId: asString(record.target_id) ?? asString(record.targetId) ?? fallback?.targetId,
    continueIn:
      toTrainingContinueIn(asString(record.continue_in) ?? asString(record.continueIn)) ??
      fallback?.continueIn,
    acceptedInto:
      asString(record.accepted_into) ?? asString(record.acceptedInto) ?? fallback?.acceptedInto,
    handoffStatus:
      asString(record.handoff_status) ?? asString(record.handoffStatus) ?? fallback?.handoffStatus,
    handoffSummary:
      asString(record.handoff_summary) ?? asString(record.handoffSummary) ?? fallback?.handoffSummary,
    blockedBy: asString(record.blocked_by) ?? asString(record.blockedBy) ?? fallback?.blockedBy,
    coachOnly: asBoolean(record.coach_only) ?? asBoolean(record.coachOnly) ?? fallback?.coachOnly,
    cardType:
      toTrainingCardType(asString(record.card_type) ?? asString(record.cardType)) ??
      fallback?.cardType,
    cardTitle: asString(record.card_title) ?? asString(record.cardTitle) ?? fallback?.cardTitle,
    scenarioPack:
      asString(record.scenario_pack) ?? asString(record.scenarioPack) ?? fallback?.scenarioPack,
    learnerDeliverables:
      asStringArray(record.learner_deliverables ?? record.learnerDeliverables) ??
      fallback?.learnerDeliverables,
    verificationSteps:
      asStringArray(record.verification_steps ?? record.verificationSteps) ??
      fallback?.verificationSteps,
    successSignal:
      asString(record.success_signal) ?? asString(record.successSignal) ?? fallback?.successSignal,
    returnWith: asString(record.return_with) ?? asString(record.returnWith) ?? fallback?.returnWith,
    nextAfterCompletion:
      asString(record.next_after_completion) ??
      asString(record.nextAfterCompletion) ??
      fallback?.nextAfterCompletion,
    fallbackAction:
      asString(record.fallback_action) ?? asString(record.fallbackAction) ?? fallback?.fallbackAction,
    returnMode:
      toTrainingReturnMode(asString(record.return_mode) ?? asString(record.returnMode)) ??
      fallback?.returnMode,
    returnSummary:
      asString(record.return_summary) ?? asString(record.returnSummary) ?? fallback?.returnSummary,
    verificationState:
      asString(record.verification_state) ??
      asString(record.verificationState) ??
      (sameHandoff ? fallback?.verificationState : undefined),
    judgedAt:
      asString(record.judged_at) ??
      asString(record.judgedAt) ??
      asString(record.fed_back_at) ??
      asString(record.fedBackAt) ??
      fallback?.judgedAt,
    sourceChain:
      asStringArray(record.source_chain ?? record.sourceChain) ?? fallback?.sourceChain,
  };

  return hasTrainingHandoffContent(mapped) ? mapped : undefined;
}

function mapTrainingNextHop(
  value: unknown,
  fallback: WorkspaceTrainingStateView['latestTrainingNextHop'],
): WorkspaceTrainingStateView['latestTrainingNextHop'] {
  if (value === undefined || value === null) {
    return fallback;
  }
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }

  const mapped: TrainingNextHopStateView = {
    candidateId: asString(record.candidate_id) ?? asString(record.candidateId) ?? fallback?.candidateId,
    candidateType:
      toTrainingNextHopCandidateType(
        asString(record.candidate_type) ?? asString(record.candidateType),
      ) ?? fallback?.candidateType,
    title: asString(record.title) ?? fallback?.title,
    summary: asString(record.summary) ?? fallback?.summary,
    whyNow: asString(record.why_now) ?? asString(record.whyNow) ?? fallback?.whyNow,
    projectScope:
      toTrainingProjectScope(asString(record.project_scope) ?? asString(record.projectScope)) ??
      fallback?.projectScope,
    continueIn:
      toTrainingNextHopContinueIn(asString(record.continue_in) ?? asString(record.continueIn)) ??
      fallback?.continueIn,
    targetKind: asString(record.target_kind) ?? asString(record.targetKind) ?? fallback?.targetKind,
    targetId: asString(record.target_id) ?? asString(record.targetId) ?? fallback?.targetId,
    acceptedInto:
      asString(record.accepted_into) ?? asString(record.acceptedInto) ?? fallback?.acceptedInto,
    status:
      toTrainingNextHopStatus(asString(record.status)) ??
      fallback?.status,
    statusReason:
      asString(record.status_reason) ?? asString(record.statusReason) ?? fallback?.statusReason,
    blockedBy: asString(record.blocked_by) ?? asString(record.blockedBy) ?? fallback?.blockedBy,
    handoffStatus:
      asString(record.handoff_status) ?? asString(record.handoffStatus) ?? fallback?.handoffStatus,
    handoffSummary:
      asString(record.handoff_summary) ?? asString(record.handoffSummary) ?? fallback?.handoffSummary,
    coachOnly: asBoolean(record.coach_only) ?? asBoolean(record.coachOnly) ?? fallback?.coachOnly,
    cardType:
      toTrainingCardType(asString(record.card_type) ?? asString(record.cardType)) ??
      fallback?.cardType,
    cardTitle: asString(record.card_title) ?? asString(record.cardTitle) ?? fallback?.cardTitle,
    scenarioPack:
      asString(record.scenario_pack) ?? asString(record.scenarioPack) ?? fallback?.scenarioPack,
    returnMode:
      toTrainingReturnMode(asString(record.return_mode) ?? asString(record.returnMode)) ??
      fallback?.returnMode,
    returnSummary:
      asString(record.return_summary) ?? asString(record.returnSummary) ?? fallback?.returnSummary,
    judgedAt:
      asString(record.judged_at) ?? asString(record.judgedAt) ?? fallback?.judgedAt,
    reviewArtifactId:
      asString(record.review_artifact_id) ??
      asString(record.reviewArtifactId) ??
      fallback?.reviewArtifactId,
    reviewArtifactStatus:
      asString(record.review_artifact_status) ??
      asString(record.reviewArtifactStatus) ??
      fallback?.reviewArtifactStatus,
    reviewRecoveryMode:
      asString(record.review_recovery_mode) ??
      asString(record.reviewRecoveryMode) ??
      fallback?.reviewRecoveryMode,
    planEvidenceId:
      asString(record.plan_evidence_id) ?? asString(record.planEvidenceId) ?? fallback?.planEvidenceId,
    nextAfterCompletion:
      asString(record.next_after_completion) ??
      asString(record.nextAfterCompletion) ??
      fallback?.nextAfterCompletion,
    fallbackAction:
      asString(record.fallback_action) ?? asString(record.fallbackAction) ?? fallback?.fallbackAction,
    sourceChain:
      asStringArray(record.source_chain ?? record.sourceChain) ?? fallback?.sourceChain,
  };

  return hasTrainingNextHopContent(mapped) ? mapped : undefined;
}

function mapTrainingCardCandidates(
  value: unknown,
  fallback: WorkspaceTrainingStateView['trainingCardCandidates'],
): WorkspaceTrainingStateView['trainingCardCandidates'] {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (!Array.isArray(value)) {
    return fallback;
  }

  return value.reduce<TrainingCardCandidateStateView[]>((items, entry) => {
    const record = asRecord(entry);
    const cardId = asString(record?.card_id) ?? asString(record?.cardId) ?? asString(record?.id);
    const title = asString(record?.title);
    const type = toTrainingCardType(asString(record?.card_type) ?? asString(record?.cardType) ?? asString(record?.type));
    if (!cardId || !title || !type) {
      return items;
    }
    const reviewState = record?.review_state ?? record?.reviewState;
    items.push({
      cardId,
      type,
      title,
      whyNow: asString(record?.why_now) ?? asString(record?.whyNow) ?? undefined,
      status: asString(record?.status) ?? undefined,
      reviewState: reviewState === "pending" || reviewState === "deferred" ||
        reviewState === "saved" || reviewState === "rejected" ? reviewState : undefined,
      important: asBoolean(record?.important),
      cardPriority: asNumber(record?.card_priority ?? record?.cardPriority) ?? undefined,
      mergedInto: asString(record?.merged_into ?? record?.mergedInto) ?? undefined,
      learningPhase:
        toTrainingLearningPhase(
          asString(record?.learning_phase) ?? asString(record?.learningPhase),
        ) ?? undefined,
      ...mapTrainingCardVerificationFields(record),
    });
    return items;
  }, []);
}

type TrainingCardVerificationFields = Pick<
  TrainingCardCandidateStateView,
  | 'learningPhase'
  | 'question'
  | 'choices'
  | 'answerMode'
  | 'expectedAnswer'
  | 'learnerAnswer'
  | 'learningFamily'
  | 'learningSubtype'
  | 'knowledgeType'
  | 'focusArea'
  | 'targetSkill'
  | 'scenarioPack'
  | 'scenario'
  | 'problemStatement'
  | 'suggestedWorkspaceAction'
  | 'apiHints'
  | 'constraints'
  | 'deliverable'
  | 'selfCheck'
  | 'expectedAnswerShape'
  | 'validationMethod'
  | 'verificationMethod'
  | 'filesToTouch'
  | 'learnerDeliverables'
  | 'verificationSteps'
  | 'acceptanceCriteria'
  | 'successSignal'
  | 'expectedSymbols'
  | 'returnWith'
  | 'nextAfterCompletion'
  | 'trainerReviewInput'
  | 'stuckRecovery'
  | 'reflectionPrompt'
  | 'hintLadder'
  | 'commonMistakes'
>;

function mapTrainingCardVerificationFields(
  record: Record<string, unknown> | undefined,
  fallback?: Partial<TrainingCardVerificationFields>,
): Partial<TrainingCardVerificationFields> {
  if (!record) {
    return fallback ?? {};
  }
  return {
    learningPhase:
      toTrainingLearningPhase(
        asString(record.learning_phase) ?? asString(record.learningPhase),
      ) ?? fallback?.learningPhase,
    question: asString(record.question) ?? fallback?.question,
    choices: asStringArray(record.choices ?? record.options) ?? fallback?.choices,
    answerMode:
      asString(record.answer_mode) ??
      asString(record.answerMode) ??
      fallback?.answerMode,
    expectedAnswer:
      asString(record.expected_answer) ??
      asString(record.expectedAnswer) ??
      fallback?.expectedAnswer,
    learnerAnswer:
      asString(record.learner_answer) ?? asString(record.learnerAnswer) ?? fallback?.learnerAnswer,
    learningFamily:
      (asString(record.learning_family) ?? asString(record.learningFamily)) === 'code'
        ? 'code'
        : (asString(record.learning_family) ?? asString(record.learningFamily)) === 'theory'
          ? 'theory'
          : fallback?.learningFamily,
    learningSubtype:
      asString(record.learning_subtype) ?? asString(record.learningSubtype) ?? fallback?.learningSubtype,
    knowledgeType:
      asString(record.knowledge_type) ?? asString(record.knowledgeType) ?? fallback?.knowledgeType,
    focusArea: asString(record.focus_area) ?? asString(record.focusArea) ?? fallback?.focusArea,
    targetSkill: asString(record.target_skill) ?? asString(record.targetSkill) ?? fallback?.targetSkill,
    scenarioPack:
      asString(record.scenario_pack) ?? asString(record.scenarioPack) ?? fallback?.scenarioPack,
    scenario: asString(record.scenario) ?? fallback?.scenario,
    problemStatement:
      asString(record.problem_statement) ?? asString(record.problemStatement) ?? fallback?.problemStatement,
    suggestedWorkspaceAction:
      asString(record.suggested_workspace_action) ??
      asString(record.suggestedWorkspaceAction) ??
      fallback?.suggestedWorkspaceAction,
    apiHints: asStringArray(record.api_hints ?? record.apiHints) ?? fallback?.apiHints,
    constraints: asStringArray(record.constraints) ?? fallback?.constraints,
    deliverable: asString(record.deliverable) ?? fallback?.deliverable,
    selfCheck: asStringArray(record.self_check ?? record.selfCheck) ?? fallback?.selfCheck,
    expectedAnswerShape:
      asString(record.expected_answer_shape) ??
      asString(record.expectedAnswerShape) ??
      fallback?.expectedAnswerShape,
    validationMethod:
      asString(record.validation_method) ??
      asString(record.validationMethod) ??
      fallback?.validationMethod,
    verificationMethod:
      asString(record.verification_method) ??
      asString(record.verificationMethod) ??
      fallback?.verificationMethod,
    filesToTouch:
      asStringArray(record.files_to_touch ?? record.filesToTouch) ?? fallback?.filesToTouch,
    learnerDeliverables:
      asStringArray(record.learner_deliverables ?? record.learnerDeliverables) ??
      fallback?.learnerDeliverables,
    verificationSteps:
      asStringArray(record.verification_steps ?? record.verificationSteps) ??
      fallback?.verificationSteps,
    acceptanceCriteria:
      asStringArray(record.acceptance_criteria ?? record.acceptanceCriteria) ??
      fallback?.acceptanceCriteria,
    successSignal:
      asString(record.success_signal) ?? asString(record.successSignal) ?? fallback?.successSignal,
    expectedSymbols:
      asStringArray(record.expected_symbols ?? record.expectedSymbols) ?? fallback?.expectedSymbols,
    returnWith:
      asString(record.return_with) ?? asString(record.returnWith) ?? fallback?.returnWith,
    nextAfterCompletion:
      asString(record.next_after_completion) ??
      asString(record.nextAfterCompletion) ??
      fallback?.nextAfterCompletion,
    trainerReviewInput:
      asString(record.trainer_review_input) ??
      asString(record.trainerReviewInput) ??
      fallback?.trainerReviewInput,
    stuckRecovery:
      asString(record.stuck_recovery) ?? asString(record.stuckRecovery) ?? fallback?.stuckRecovery,
    reflectionPrompt:
      asString(record.reflection_prompt) ??
      asString(record.reflectionPrompt) ??
      fallback?.reflectionPrompt,
    hintLadder:
      asStringArray(record.hint_ladder ?? record.hintLadder) ?? fallback?.hintLadder,
    commonMistakes:
      asStringArray(record.common_mistakes ?? record.commonMistakes) ?? fallback?.commonMistakes,
  };
}

export function mapTrainerWorkspaceAdmission(
  value: unknown,
  fallback: TrainerWorkspaceAdmissionStateView | undefined,
): TrainerWorkspaceAdmissionStateView | undefined {  const record = asRecord(value);
  if (!record) {
    return fallback;
  }

  const status = asString(record.status);
  if (
    status !== 'root-missing' &&
    status !== 'project-found' &&
    status !== 'managed' &&
    status !== 'browse' &&
    status !== 'ignored'
  ) {
    return fallback;
  }

  return {
    status,
    rootPath: asString(record.root_path) ?? asString(record.rootPath) ?? fallback?.rootPath,
    projectId: asString(record.project_id) ?? asString(record.projectId) ?? fallback?.projectId,
    projectName: asString(record.project_name) ?? asString(record.projectName) ?? fallback?.projectName,
    projectPath: asString(record.project_path) ?? asString(record.projectPath) ?? fallback?.projectPath,
    updatedAt: asString(record.updated_at) ?? asString(record.updatedAt) ?? fallback?.updatedAt,
    reconciliation: (() => {
      const reconciliation = asRecord(record.reconciliation);
      const state = asString(reconciliation?.state);
      if (!reconciliation || (state !== 'waiting' && state !== 'retry-required')) return fallback?.reconciliation;
      return {
        reason: asString(reconciliation.reason) ?? 'Workspace admission needs reconciliation.',
        jobId: asString(reconciliation.job_id) ?? asString(reconciliation.jobId),
        updatedAt: asString(reconciliation.updated_at) ?? asString(reconciliation.updatedAt) ?? new Date(0).toISOString(),
        state,
        availableActions: Array.isArray(reconciliation.available_actions)
          ? reconciliation.available_actions.filter((action): action is 'continue-waiting' | 'retry' | 'abandon' => action === 'continue-waiting' || action === 'retry' || action === 'abandon')
          : [],
      };
    })(),
  };
}

export function mapTrainerProjectsList(
  value: unknown,
  fallback: TrainerProjectsListView | undefined,
): TrainerProjectsListView | undefined {
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }
  const rawProjects = Array.isArray(record.projects) ? record.projects : [];
  const projects = rawProjects
    .map((entry) => {
      const project = asRecord(entry);
      if (!project) {
        return undefined;
      }
      const projectPath =
        asString(project.project_path) ?? asString(project.projectPath) ?? undefined;
      if (!projectPath?.trim()) {
        return undefined;
      }
      const adoptionMode =
        asString(project.adoption_mode) ?? asString(project.adoptionMode) ?? undefined;
      const identityStatus =
        asString(project.identity_status) ?? asString(project.identityStatus) ?? undefined;
      const normalizedAdoptionMode: TrainerProjectListEntryView['adoptionMode'] =
        adoptionMode === 'managed' || adoptionMode === 'browse' || adoptionMode === 'ignored'
          ? adoptionMode
          : 'managed';
      const normalizedIdentityStatus: TrainerProjectListEntryView['identityStatus'] =
        identityStatus === 'pending' ||
        identityStatus === 'verified' ||
        identityStatus === 'reconcile-required'
          ? identityStatus
          : undefined;
      return {
        projectPath,
        projectName:
          asString(project.project_name) ?? asString(project.projectName) ?? projectPath,
        adoptionMode: normalizedAdoptionMode,
        identityStatus: normalizedIdentityStatus,
        isCurrent: asBoolean(project.is_current) ?? asBoolean(project.isCurrent) ?? false,
        updatedAt: asString(project.updated_at) ?? asString(project.updatedAt) ?? undefined,
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
  if (projects.length === 0 && !asString(record.root_path) && !asString(record.rootPath)) {
    return fallback;
  }
  return {
    rootPath: asString(record.root_path) ?? asString(record.rootPath) ?? fallback?.rootPath,
    projects: projects.length > 0 ? projects : fallback?.projects ?? [],
  };
}

function mapActiveTrainingCardRouting(
  value: unknown,
  fallback: WorkspaceTrainingStateView['activeTrainingCardRouting'],
): WorkspaceTrainingStateView['activeTrainingCardRouting'] {
  if (value === undefined || value === null) {
    return fallback;
  }
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }

  const selectedCard = asRecord(record.selected_card ?? record.selectedCard);
  const mapped: ActiveTrainingCardRoutingStateView = {
    selectedCardId:
      asString(record.selected_card_id) ?? asString(record.selectedCardId) ?? fallback?.selectedCardId,
    selectedCard: selectedCard
      ? {
          cardId:
            asString(selectedCard.card_id) ??
            asString(selectedCard.cardId) ??
            fallback?.selectedCard?.cardId,
          title: asString(selectedCard.title) ?? fallback?.selectedCard?.title,
          type:
            toTrainingCardType(asString(selectedCard.type) ?? asString(selectedCard.card_type)) ??
            fallback?.selectedCard?.type,
          ...mapTrainingCardVerificationFields(selectedCard, fallback?.selectedCard),
        }
      : fallback?.selectedCard,
    whyThisCard:
      asString(record.why_this_card) ?? asString(record.whyThisCard) ?? fallback?.whyThisCard,
    nextAfterCompletion:
      asString(record.next_after_completion) ??
      asString(record.nextAfterCompletion) ??
      fallback?.nextAfterCompletion,
    blockedCandidates: mapTrainingBlockedCandidates(
      record.blocked_candidates ?? record.blockedCandidates,
      fallback?.blockedCandidates,
    ),
    fallbackAction:
      asString(record.fallback_action) ?? asString(record.fallbackAction) ?? fallback?.fallbackAction,
    candidateCount:
      asNumber(record.candidate_count) ?? asNumber(record.candidateCount) ?? fallback?.candidateCount,
    eligibleCount:
      asNumber(record.eligible_count) ?? asNumber(record.eligibleCount) ?? fallback?.eligibleCount,
  };

  return hasActiveTrainingCardRoutingContent(mapped) ? mapped : undefined;
}

function mapTrainingBlockedCandidates(
  value: unknown,
  fallback: ActiveTrainingCardRoutingStateView['blockedCandidates'],
): ActiveTrainingCardRoutingStateView['blockedCandidates'] {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (!Array.isArray(value)) {
    return fallback;
  }

  return value.reduce<TrainingBlockedCardCandidateStateView[]>((items, entry) => {
    const record = asRecord(entry);
    const cardId = asString(record?.card_id) ?? asString(record?.cardId);
    const title = asString(record?.title);
    const type = toTrainingCardType(asString(record?.type) ?? asString(record?.card_type));
    if (!cardId || !title || !type) {
      return items;
    }
    items.push({
      cardId,
      type,
      title,
      reasons: asStringArray(record?.reasons) ?? [],
    });
    return items;
  }, []);
}

function mapTrainingEventLedger(
  value: unknown,
  fallback: WorkspaceTrainingStateView['trainingEventLedger'],
): WorkspaceTrainingStateView['trainingEventLedger'] {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (!Array.isArray(value)) {
    return fallback;
  }

  return value.reduce<TrainingEventLedgerEntryStateView[]>((items, entry) => {
    const record = asRecord(entry);
    if (!record) {
      return items;
    }
    const mapped: TrainingEventLedgerEntryStateView = {
      eventId: asString(record.event_id) ?? asString(record.eventId) ?? undefined,
      eventType: asString(record.event_type) ?? asString(record.eventType) ?? undefined,
      candidateId: asString(record.candidate_id) ?? asString(record.candidateId) ?? undefined,
      candidateStatus:
        asString(record.candidate_status) ?? asString(record.candidateStatus) ?? undefined,
      candidateStatusReason:
        asString(record.candidate_status_reason) ??
        asString(record.candidateStatusReason) ??
        undefined,
      candidateContinueIn:
        toTrainingContinueIn(
          asString(record.candidate_continue_in) ?? asString(record.candidateContinueIn),
        ) ?? undefined,
      candidateType:
        toTrainingConversationCandidateType(
          asString(record.candidate_type) ?? asString(record.candidateType),
        ) ?? undefined,
      selectedCardId:
        asString(record.selected_card_id) ?? asString(record.selectedCardId) ?? undefined,
      selectedCardType:
        toTrainingCardType(asString(record.selected_card_type) ?? asString(record.selectedCardType)) ??
        undefined,
      selectedCardTitle:
        asString(record.selected_card_title) ?? asString(record.selectedCardTitle) ?? undefined,
      cardCandidateId:
        asString(record.card_candidate_id) ?? asString(record.cardCandidateId) ?? undefined,
      cardCandidateType:
        toTrainingCardType(asString(record.card_candidate_type) ?? asString(record.cardCandidateType)) ??
        undefined,
      cardCandidateTitle:
        asString(record.card_candidate_title) ?? asString(record.cardCandidateTitle) ?? undefined,
      whyThisCard:
        asString(record.why_this_card) ?? asString(record.whyThisCard) ?? undefined,
      learnerDeliverables:
        asStringArray(record.learner_deliverables ?? record.learnerDeliverables) ?? undefined,
      verificationSteps:
        asStringArray(record.verification_steps ?? record.verificationSteps) ?? undefined,
      successSignal:
        asString(record.success_signal) ?? asString(record.successSignal) ?? undefined,
      expectedSymbols:
        asStringArray(record.expected_symbols ?? record.expectedSymbols) ?? undefined,
      filesToTouch:
        asStringArray(record.files_to_touch ?? record.filesToTouch) ?? undefined,
      returnWith:
        asString(record.return_with) ?? asString(record.returnWith) ?? undefined,
      nextAfterCompletion:
        asString(record.next_after_completion) ??
        asString(record.nextAfterCompletion) ??
        undefined,
      fallbackAction:
        asString(record.fallback_action) ?? asString(record.fallbackAction) ?? undefined,
      planEvidenceId:
        asString(record.plan_evidence_id) ?? asString(record.planEvidenceId) ?? undefined,
      reviewArtifactId:
        asString(record.review_artifact_id) ?? asString(record.reviewArtifactId) ?? undefined,
      reviewArtifactStatus:
        asString(record.review_artifact_status) ??
        asString(record.reviewArtifactStatus) ??
        undefined,
      reviewRecoveryMode:
        asString(record.review_recovery_mode) ??
        asString(record.reviewRecoveryMode) ??
        undefined,
      judgedAt: asString(record.judged_at) ?? asString(record.judgedAt) ?? undefined,
      sourceChain:
        asStringArray(record.source_chain ?? record.sourceChain) ?? undefined,
      returnMode:
        toTrainingReturnMode(asString(record.return_mode) ?? asString(record.returnMode)) ??
        undefined,
      returnSummary:
        asString(record.return_summary) ?? asString(record.returnSummary) ?? undefined,
      candidateTargetKind:
        asString(record.candidate_target_kind) ?? asString(record.candidateTargetKind) ?? undefined,
      candidateTargetId:
        asString(record.candidate_target_id) ?? asString(record.candidateTargetId) ?? undefined,
      candidateProjectScope:
        toTrainingProjectScope(
          asString(record.candidate_project_scope) ?? asString(record.candidateProjectScope),
        ) ?? undefined,
      candidateBlockedBy:
        asString(record.candidate_blocked_by) ?? asString(record.candidateBlockedBy) ?? undefined,
      candidateAcceptedInto:
        asString(record.candidate_accepted_into) ??
        asString(record.candidateAcceptedInto) ??
        undefined,
      candidateWhyNow:
        asString(record.candidate_why_now) ?? asString(record.candidateWhyNow) ?? undefined,
      candidateTitle:
        asString(record.candidate_title) ?? asString(record.candidateTitle) ?? undefined,
      statusSummary:
        asString(record.status_summary) ?? asString(record.statusSummary) ?? undefined,
      statusDetail:
        asString(record.status_detail) ?? asString(record.statusDetail) ?? undefined,
      statusKind:
        asString(record.status_kind) ?? asString(record.statusKind) ?? undefined,
      blockedCandidates: mapTrainingBlockedCandidates(
        record.blocked_candidates ?? record.blockedCandidates,
        undefined,
      ),
      createdAt: asString(record.created_at) ?? asString(record.createdAt) ?? undefined,
    };

    if (hasTrainingEventLedgerEntryContent(mapped)) {
      items.push(mapped);
    }
    return items;
  }, []);
}

function mapReviewArtifact(
  value: unknown,
  fallback: WorkspaceTrainingStateView['reviewArtifact'],
): WorkspaceTrainingStateView['reviewArtifact'] {
  if (value === undefined || value === null) {
    return fallback;
  }
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }

  const mapped: ReviewArtifactStateView = {
    id: asString(record.id) ?? fallback?.id,
    title: asString(record.title) ?? fallback?.title,
    focusArea: asString(record.focus_area) ?? asString(record.focusArea) ?? fallback?.focusArea,
    source: asString(record.source) ?? fallback?.source,
    status: asString(record.status) ?? fallback?.status,
    summary: asString(record.summary) ?? fallback?.summary,
    rootCause: asString(record.root_cause) ?? asString(record.rootCause) ?? fallback?.rootCause,
    guardrail: asString(record.guardrail) ?? fallback?.guardrail,
    nextSelfImplementationRule:
      asString(record.next_self_implementation_rule) ??
      asString(record.nextSelfImplementationRule) ??
      fallback?.nextSelfImplementationRule,
    recommendedRecoveryMode:
      asString(record.recommended_recovery_mode) ??
      asString(record.recommendedRecoveryMode) ??
      fallback?.recommendedRecoveryMode,
    recommendedActions:
      asStringArray(record.recommended_actions ?? record.recommendedActions) ??
      fallback?.recommendedActions,
    verifiedResult:
      asString(record.verified_result) ?? asString(record.verifiedResult) ?? fallback?.verifiedResult,
    blockedReason:
      asString(record.blocked_reason) ?? asString(record.blockedReason) ?? fallback?.blockedReason,
    partialProgress:
      asString(record.partial_progress) ??
      asString(record.partialProgress) ??
      fallback?.partialProgress,
    lastAction:
      asString(record.last_action) ?? asString(record.lastAction) ?? fallback?.lastAction,
    updatedAt:
      asString(record.updated_at) ?? asString(record.updatedAt) ?? fallback?.updatedAt,
  };

  return hasReviewArtifactContent(mapped) ? mapped : undefined;
}

function mapScenarioLab(
  value: unknown,
  fallback: WorkspaceTrainingStateView['scenarioLab'],
): WorkspaceTrainingStateView['scenarioLab'] {
  if (value === undefined || value === null) {
    return fallback;
  }
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }

  const incomingId = asString(record.id);
  // Partial refreshes may retain facts only for the same scenario. An explicit
  // new identity must never inherit the previous task's authored content.
  const inherited = incomingId === undefined || incomingId === fallback?.id ? fallback : undefined;

  const mapped: ScenarioLabStateView = {
    id: incomingId ?? inherited?.id,
    title: asString(record.title) ?? inherited?.title,
    summary: asString(record.summary) ?? inherited?.summary,
    focusArea: asString(record.focus_area) ?? asString(record.focusArea) ?? inherited?.focusArea,
    status: asString(record.status) ?? inherited?.status,
    successSignal:
      asString(record.success_signal) ?? asString(record.successSignal) ?? inherited?.successSignal,
    reviewOutcome:
      asString(record.review_outcome) ?? asString(record.reviewOutcome) ?? inherited?.reviewOutcome,
    learnerDeliverables:
      asStringArray(record.learner_deliverables ?? record.learnerDeliverables) ??
      inherited?.learnerDeliverables,
    verificationSteps:
      asStringArray(record.verification_steps ?? record.verificationSteps) ??
      inherited?.verificationSteps,
    migrateBackGuidance:
      asStringArray(record.migrate_back_guidance ?? record.migrateBackGuidance) ??
      inherited?.migrateBackGuidance,
    dependencyKeys:
      asStringArray(record.dependency_keys ?? record.dependencyKeys) ?? inherited?.dependencyKeys,
    relatedApis:
      asStringArray(record.related_apis ?? record.relatedApis) ?? inherited?.relatedApis,
    lastAction:
      asString(record.last_action) ?? asString(record.lastAction) ?? inherited?.lastAction,
    updatedAt:
      asString(record.updated_at) ?? asString(record.updatedAt) ?? inherited?.updatedAt,
  };

  return hasScenarioLabContent(mapped) ? mapped : undefined;
}

function mapTheoryDrill(
  value: unknown,
  fallback: WorkspaceTrainingStateView['theoryDrill'],
): WorkspaceTrainingStateView['theoryDrill'] {
  if (value === undefined || value === null) {
    return fallback;
  }
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }

  const mapped: TheoryDrillStateView = {
    id: asString(record.id) ?? fallback?.id,
    title: asString(record.title) ?? fallback?.title,
    focusArea: asString(record.focus_area) ?? asString(record.focusArea) ?? fallback?.focusArea,
    status: asString(record.status) ?? fallback?.status,
    summary: asString(record.summary) ?? fallback?.summary,
    successSignal:
      asString(record.success_signal) ?? asString(record.successSignal) ?? fallback?.successSignal,
    returnWith:
      asString(record.return_with) ?? asString(record.returnWith) ?? fallback?.returnWith,
    questions: mapTheoryDrillQuestions(record.questions, fallback?.questions),
    lastAction:
      asString(record.last_action) ?? asString(record.lastAction) ?? fallback?.lastAction,
    updatedAt:
      asString(record.updated_at) ?? asString(record.updatedAt) ?? fallback?.updatedAt,
  };

  return hasTheoryDrillContent(mapped) ? mapped : undefined;
}

function mapTheoryDrillQuestions(
  value: unknown,
  fallback: TheoryDrillStateView['questions'],
): TheoryDrillStateView['questions'] {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (!Array.isArray(value)) {
    return fallback;
  }

  return value.reduce<TheoryDrillQuestionStateView[]>((items, entry) => {
    const record = asRecord(entry);
    const prompt = asString(record?.prompt);
    if (!prompt) {
      return items;
    }
    items.push({
      id: asString(record?.question_id) ?? asString(record?.questionId) ?? asString(record?.id),
      prompt,
      choices: asStringArray(record?.choices) ?? asStringArray(record?.options) ?? undefined,
      answer: asString(record?.answer) ?? undefined,
      explanation: asString(record?.explanation) ?? undefined,
    });
    return items;
  }, []);
}

function hasWorkspaceTrainingStateContent(value: WorkspaceTrainingStateView): boolean {
  return Boolean(
    value.workspaceId ||
      value.latestConversationHandoff ||
      value.latestTrainingHandoff ||
      value.latestTrainingReliability ||
      value.latestTrainingNextHop ||
      value.latestTrainingSubmode ||
      value.latestLearningFocusArea ||
      value.latestLearningFollowup ||
      value.latestLearningVerifiedResult ||
      value.latestLearningBlocker ||
      value.latestLearningAbandonReason ||
      value.latestLearningPartialProgress ||
      value.selectedCardId ||
      value.selectedCardTitle ||
      value.selectedCardStatus ||
      value.trainingCardCandidates?.length ||
      value.activeTrainingCardRouting ||
      value.trainingEventLedger?.length ||
      value.reviewArtifact ||
      value.scenarioLab ||
      value.theoryDrill ||
      value.dueReviews?.length ||
      value.skillProjection,
  );
}

function hasTrainingHandoffContent(value: TrainingHandoffStateView): boolean {
  return Boolean(
    value.candidateId ||
      value.candidateType ||
      value.targetKind ||
      value.targetId ||
      value.continueIn ||
      value.acceptedInto ||
      value.handoffStatus ||
      value.handoffSummary ||
      value.blockedBy ||
      value.cardType ||
      value.cardTitle ||
      value.scenarioPack ||
      value.learnerDeliverables?.length ||
      value.verificationSteps?.length ||
      value.successSignal ||
      value.returnWith ||
      value.nextAfterCompletion ||
      value.fallbackAction ||
      value.returnMode ||
      value.returnSummary ||
      value.judgedAt ||
      value.sourceChain?.length ||
      value.coachOnly ||
      value.learningPhase ||
      value.handoffId,
  );
}

function hasTrainingNextHopContent(value: TrainingNextHopStateView): boolean {
  return Boolean(
    value.candidateId ||
      value.candidateType ||
      value.title ||
      value.summary ||
      value.whyNow ||
      value.projectScope ||
      value.continueIn ||
      value.targetKind ||
      value.targetId ||
      value.acceptedInto ||
      value.status ||
      value.statusReason ||
      value.blockedBy ||
      value.handoffStatus ||
      value.handoffSummary ||
      value.cardType ||
      value.cardTitle ||
      value.scenarioPack ||
      value.returnMode ||
      value.returnSummary ||
      value.judgedAt ||
      value.reviewArtifactId ||
      value.reviewArtifactStatus ||
      value.reviewRecoveryMode ||
      value.planEvidenceId ||
      value.nextAfterCompletion ||
      value.fallbackAction ||
      value.sourceChain?.length ||
      value.coachOnly,
  );
}

function hasActiveTrainingCardRoutingContent(value: ActiveTrainingCardRoutingStateView): boolean {
  return Boolean(
      value.selectedCardId ||
      value.selectedCard?.title ||
      value.selectedCard?.type ||
      value.selectedCard?.scenarioPack ||
      value.selectedCard?.nextAfterCompletion ||
      value.selectedCard?.expectedSymbols?.length ||
      value.selectedCard?.apiHints?.length ||
      value.selectedCard?.learnerDeliverables?.length ||
      value.selectedCard?.verificationSteps?.length ||
      value.selectedCard?.successSignal ||
      value.whyThisCard ||
      value.nextAfterCompletion ||
      value.blockedCandidates?.length ||
      value.fallbackAction ||
      value.candidateCount ||
      value.eligibleCount,
  );
}

function hasTrainingEventLedgerEntryContent(value: TrainingEventLedgerEntryStateView): boolean {
  return Boolean(
    value.eventId ||
      value.eventType ||
      value.candidateId ||
      value.candidateStatus ||
      value.selectedCardId ||
      value.cardCandidateId ||
      value.whyThisCard ||
      value.learnerDeliverables?.length ||
      value.verificationSteps?.length ||
      value.successSignal ||
      value.expectedSymbols?.length ||
      value.filesToTouch?.length ||
      value.returnWith ||
      value.nextAfterCompletion ||
      value.fallbackAction ||
      value.reviewArtifactId ||
      value.planEvidenceId ||
      value.statusSummary ||
      value.statusDetail ||
      value.createdAt,
  );
}

function hasReviewArtifactContent(value: ReviewArtifactStateView): boolean {
  return Boolean(
    value.id ||
      value.title ||
      value.focusArea ||
      value.source ||
      value.status ||
      value.summary ||
      value.rootCause ||
      value.guardrail ||
      value.nextSelfImplementationRule ||
      value.recommendedRecoveryMode ||
      value.recommendedActions?.length ||
      value.verifiedResult ||
      value.blockedReason ||
      value.partialProgress ||
      value.lastAction ||
      value.updatedAt,
  );
}

function hasScenarioLabContent(value: ScenarioLabStateView): boolean {
  return Boolean(
    value.id ||
      value.title ||
      value.summary ||
      value.focusArea ||
      value.status ||
      value.successSignal ||
      value.reviewOutcome ||
      value.learnerDeliverables?.length ||
      value.verificationSteps?.length ||
      value.migrateBackGuidance?.length ||
      value.dependencyKeys?.length ||
      value.relatedApis?.length ||
      value.lastAction ||
      value.updatedAt,
  );
}

function hasTheoryDrillContent(value: TheoryDrillStateView): boolean {
  return Boolean(
    value.id ||
      value.title ||
      value.focusArea ||
      value.status ||
      value.summary ||
      value.successSignal ||
      value.returnWith ||
      value.questions?.length ||
      value.lastAction ||
      value.updatedAt,
  );
}

export function mapDueReviews(
  value: unknown,
  incomingWorkspaceId?: string,
  workspaceChanged = false,
): BootstrapData['memory']['dueReviews'] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map((item) => asRecord(item))
    .filter((item): item is UnknownRecord => Boolean(item))
    .filter((item) => {
      if (!incomingWorkspaceId) {
        return true;
      }
      if (workspaceChanged) {
        const stamp = asString(item.workspace_id) ?? asString(item.workspaceId);
        if (!stamp) {
          return Boolean(asString(item.concept) || asString(item.reason));
        }
        return isCurrentForWorkspace({ workspaceId: stamp }, incomingWorkspaceId);
      }
      return trainingRecordMatchesWorkspace(item, incomingWorkspaceId);
    })
    .map((item) => ({
      concept: asString(item.concept) ?? '复习项',
      reason: asString(item.reason) ?? '',
      dueAt: asString(item.due_at),
      source: toReviewSource(asString(item.source)),
      severity: toReviewSeverity(asString(item.severity)),
      surfaceMode: toReviewSurfaceMode(asString(item.surface_mode)),
      taskHint: asString(item.task_hint) ?? undefined,
      focusArea: asString(item.focus_area) ?? undefined,
      linkedContext: toLinkedContext(item.linked_context),
      intervalDays: asNumber(item.interval_days) ?? undefined,
      masteryScore: asNumber(item.mastery_score) ?? undefined,
    }));
}

function normalizeGoalActivity(value: unknown): GoalActivity | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const activityId = asString(record.activity_id) ?? asString(record.activityId);
  if (!activityId?.trim()) return undefined;
  const kindValue = asString(record.kind)?.trim();
  const kind: GoalActivity['kind'] =
    kindValue === 'training_attempt' || kindValue === 'verification' || kindValue === 'review'
      ? kindValue
      : 'evaluation';
  const resultValue = asString(record.result)?.trim();
  const result: GoalActivity['result'] =
    resultValue === 'passed' ||
    resultValue === 'failed' ||
    resultValue === 'pending' ||
    resultValue === 'completed'
      ? resultValue
      : 'unknown';
  return {
    activityId,
    kind,
    summary: asString(record.summary) ?? '',
    result,
    concept: asString(record.concept) ?? '',
    occurredAt: asString(record.occurred_at) ?? asString(record.occurredAt) ?? '',
    evidenceRefs: asStringArray(record.evidence_refs ?? record.evidenceRefs) ?? [],
    ...(asString(record.event_key ?? record.eventKey)
      ? { eventKey: asString(record.event_key ?? record.eventKey) }
      : {}),
  };
}

/**
 * Normalize the server-owned GoalSession from either alias shape:
 * `/session/start` emits camelCase, `/snapshot` emits snake_case.
 */
export function normalizeGoalSession(value: unknown): GoalSession | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const goalId = (asString(record.goal_id) ?? asString(record.goalId))?.trim();
  const title = asString(record.title)?.trim();
  if (!goalId || !title) return undefined;
  const statusValue = asString(record.status)?.trim();
  const status: GoalSession['status'] =
    statusValue === 'paused' || statusValue === 'completed' ? statusValue : 'active';
  const sourceValue = asString(record.source)?.trim();
  const source: GoalSession['source'] =
    sourceValue === 'coach_detected' || sourceValue === 'plan_stage' ? sourceValue : 'user_explicit';
  const activities = (asRecordArray(record.activities) ?? [])
    .map(normalizeGoalActivity)
    .filter((item): item is GoalActivity => Boolean(item));
  const latestValue = record.latest_activity ?? record.latestActivity;
  const latestActivity = latestValue === null ? undefined : normalizeGoalActivity(latestValue);
  const planId = asString(record.plan_id) ?? asString(record.planId);
  const stageId = asString(record.stage_id) ?? asString(record.stageId);
  const sessionId = asString(record.session_id) ?? asString(record.sessionId);
  const lastActivityAt = asString(record.last_activity_at) ?? asString(record.lastActivityAt);
  const completedAt = asString(record.completed_at) ?? asString(record.completedAt);
  return {
    goalId,
    workspaceId: asString(record.workspace_id) ?? asString(record.workspaceId) ?? '',
    sessionId: sessionId ?? null,
    title,
    concept: asString(record.concept) ?? '',
    capability: asString(record.capability) ?? '',
    planId: planId ?? null,
    stageId: stageId ?? null,
    status,
    source,
    currentPosition: asString(record.current_position) ?? asString(record.currentPosition) ?? '',
    latestActivity,
    activities,
    activityCount: asNumber(record.activity_count ?? record.activityCount) ?? activities.length,
    evidenceCount: asNumber(record.evidence_count ?? record.evidenceCount) ?? 0,
    startedAt: asString(record.started_at) ?? asString(record.startedAt) ?? '',
    updatedAt: asString(record.updated_at) ?? asString(record.updatedAt) ?? '',
    lastActivityAt: lastActivityAt ?? null,
    completedAt: completedAt ?? null,
  };
}
