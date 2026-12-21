import { sanitizeErrorSurfaceText } from "../errorSurfaceSanitizer";
import { extractCardRubricPayload } from "../rubricContract";
import {
  asBoolean,
  asNumber,
  asRawString,
  asRawStringArray,
  asRecord,
  pickBool,
  pickEnum,
  pickNum,
  pickRawStr,
  pickRawStrArr,
  pickRawStringArrays,
  pickRawStrings,
} from "../snapshotMapperPrimitives";
import {
  toTrainingCardType,
  toTrainingContinueIn,
  toTrainingConversationCandidateType,
  toTrainingLearningPhase,
  toTrainingNextHopCandidateType,
  toTrainingNextHopContinueIn,
  toTrainingNextHopStatus,
  toTrainingProjectScope,
  toTrainingReturnMode,
} from "./literals";
import { hasAnyPopulatedField } from "./primitives";
import type {
  ActiveTrainingCardRoutingStateView,
  TrainingBlockedCardCandidateStateView,
  TrainingCardCandidateStateView,
  TrainingEventLedgerEntryStateView,
  TrainingHandoffStateView,
  TrainingNextHopStateView,
  WorkspaceTrainingStateView,
} from "./trainingTypes";

const TRAINING_RELIABILITY_PHASES = [
  "intent", "pending", "executing", "succeeded", "failed", "acked", "cancelled",
] as const;
const TRAINING_RELIABILITY_OUTCOMES = ["success", "failure", "cancelled", "timeout", ""] as const;

export function mapTrainingReliability(
  value: unknown,
  fallback: WorkspaceTrainingStateView['latestTrainingReliability'],
): WorkspaceTrainingStateView['latestTrainingReliability'] {
  const record = asRecord(value);
  const requestId = pickRawStr(record, "requestId", fallback?.requestId);
  if (!record || !requestId) return fallback;
  const rawError = asRawString(record.error) ?? fallback?.error;
  return {
    requestId,
    ...pickRawStrings(
      record,
      [
        "idempotencyKey", "commandId", "cardId", "handoffId", "createdAt",
        "updatedAt", "ackedAt", "timeoutAt", "recoveryAction", "learningPhase",
      ] as const,
      fallback,
    ),
    phase: pickEnum(asRawString(record.phase), TRAINING_RELIABILITY_PHASES, fallback?.phase),
    revision: asNumber(record.revision) ?? fallback?.revision,
    snapshotRevision: pickNum(record, "snapshotRevision", fallback?.snapshotRevision),
    cancelRequested: pickBool(record, "cancelRequested", fallback?.cancelRequested),
    outcome: pickEnum(asRawString(record.outcome), TRAINING_RELIABILITY_OUTCOMES, fallback?.outcome),
    error: rawError ? sanitizeErrorSurfaceText(rawError) : undefined,
    recoverable: asBoolean(record.recoverable) ?? fallback?.recoverable,
  };
}

export function mapTrainingHandoff(
  value: unknown,
  fallback: WorkspaceTrainingStateView['latestTrainingHandoff'],
): WorkspaceTrainingStateView['latestTrainingHandoff'] {
  const record = asRecord(value);
  if (!record) return fallback;
  const incomingHandoffId = pickRawStr(record, "handoffId");
  const incomingCardId = pickRawStr(record, "cardId");
  const incomingCandidateId = pickRawStr(record, "candidateId");
  const sameHandoff = (!incomingHandoffId || incomingHandoffId === fallback?.handoffId) &&
    (!incomingCardId || incomingCardId === fallback?.cardId) &&
    (!incomingCandidateId || incomingCandidateId === fallback?.candidateId);
  const mapped: TrainingHandoffStateView = {
    ...pickRawStrings(
      record,
      [
        "handoffId", "candidateId", "targetKind", "targetId", "acceptedInto",
        "handoffStatus", "handoffSummary", "blockedBy", "cardTitle", "scenarioPack",
        "successSignal", "returnWith", "nextAfterCompletion", "fallbackAction", "returnSummary",
      ] as const,
      fallback,
    ),
    ...pickRawStringArrays(record, ["learnerDeliverables", "verificationSteps", "sourceChain"] as const, fallback),
    cardId: incomingCardId ?? (sameHandoff ? fallback?.cardId : undefined),
    reflection: asRawString(record.reflection) ?? (sameHandoff ? fallback?.reflection : undefined),
    reflectedAt: pickRawStr(record, "reflectedAt", sameHandoff ? fallback?.reflectedAt : undefined),
    learningPhase: toTrainingLearningPhase(pickRawStr(record, "learningPhase")) ?? fallback?.learningPhase,
    candidateType: toTrainingConversationCandidateType(pickRawStr(record, "candidateType")) ?? fallback?.candidateType,
    continueIn: toTrainingContinueIn(pickRawStr(record, "continueIn")) ?? fallback?.continueIn,
    coachOnly: pickBool(record, "coachOnly", fallback?.coachOnly),
    cardType: toTrainingCardType(pickRawStr(record, "cardType")) ?? fallback?.cardType,
    returnMode: toTrainingReturnMode(pickRawStr(record, "returnMode")) ?? fallback?.returnMode,
    verificationState: pickRawStr(record, "verificationState", sameHandoff ? fallback?.verificationState : undefined),
    judgedAt: pickRawStr(record, "judgedAt") ?? pickRawStr(record, "fedBackAt", fallback?.judgedAt),
  };
  return hasTrainingHandoffContent(mapped) ? mapped : undefined;
}

export function mapTrainingNextHop(
  value: unknown,
  fallback: WorkspaceTrainingStateView['latestTrainingNextHop'],
): WorkspaceTrainingStateView['latestTrainingNextHop'] {
  const record = asRecord(value);
  if (!record) return fallback;
  const mapped: TrainingNextHopStateView = {
    ...pickRawStrings(
      record,
      [
        "candidateId", "title", "summary", "whyNow", "targetKind", "targetId", "acceptedInto",
        "statusReason", "blockedBy", "handoffStatus", "handoffSummary", "cardTitle", "scenarioPack",
        "returnSummary", "judgedAt", "reviewRecoveryMode", "planEvidenceId", "nextAfterCompletion",
        "fallbackAction",
      ] as const,
      fallback,
    ),
    candidateType: toTrainingNextHopCandidateType(pickRawStr(record, "candidateType")) ?? fallback?.candidateType,
    projectScope: toTrainingProjectScope(pickRawStr(record, "projectScope")) ?? fallback?.projectScope,
    continueIn: toTrainingNextHopContinueIn(pickRawStr(record, "continueIn")) ?? fallback?.continueIn,
    status: toTrainingNextHopStatus(asRawString(record.status)) ?? fallback?.status,
    coachOnly: pickBool(record, "coachOnly", fallback?.coachOnly),
    cardType: toTrainingCardType(pickRawStr(record, "cardType")) ?? fallback?.cardType,
    returnMode: toTrainingReturnMode(pickRawStr(record, "returnMode")) ?? fallback?.returnMode,
    sourceChain: pickRawStrArr(record, "sourceChain", fallback?.sourceChain),
  };
  return hasTrainingNextHopContent(mapped) ? mapped : undefined;
}

export function mapTrainingCardCandidates(
  value: unknown,
  fallback: WorkspaceTrainingStateView['trainingCardCandidates'],
): WorkspaceTrainingStateView['trainingCardCandidates'] {
  if (!Array.isArray(value)) return fallback;
  return value.reduce<TrainingCardCandidateStateView[]>((items, entry) => {
    const record = asRecord(entry);
    const cardId = pickRawStr(record, "cardId") ?? asRawString(record?.id);
    const title = asRawString(record?.title);
    const type = toTrainingCardType(pickRawStr(record, "cardType") ?? asRawString(record?.type));
    if (!cardId || !title || !type) return items;
    const reviewState = pickEnum(pickRawStr(record, "reviewState"), ["pending", "deferred", "saved", "rejected"] as const);
    items.push({
      cardId,
      type,
      title,
      whyNow: pickRawStr(record, "whyNow"),
      status: asRawString(record?.status),
      reviewState,
      important: asBoolean(record?.important),
      cardPriority: pickNum(record, "cardPriority"),
      mergedInto: pickRawStr(record, "mergedInto"),
      learningPhase: toTrainingLearningPhase(pickRawStr(record, "learningPhase")),
      ...mapTrainingCardVerificationFields(record),
    });
    return items;
  }, []);
}

const TRAINING_CARD_VERIFICATION_STRING_KEYS = [
  "question", "answerMode", "expectedAnswer", "learnerAnswer", "learningSubtype",
  "knowledgeType", "focusArea", "targetSkill", "scenarioPack", "scenario",
  "problemStatement", "suggestedWorkspaceAction", "deliverable", "expectedAnswerShape",
  "validationMethod", "verificationMethod", "successSignal", "returnWith",
  "nextAfterCompletion", "trainerReviewInput", "stuckRecovery", "reflectionPrompt",
] as const;

const TRAINING_CARD_VERIFICATION_ARRAY_KEYS = [
  "apiHints", "constraints", "selfCheck", "filesToTouch", "learnerDeliverables",
  "verificationSteps", "acceptanceCriteria", "expectedSymbols", "hintLadder", "commonMistakes",
] as const;

type TrainingCardVerificationFields = Pick<
  TrainingCardCandidateStateView,
  | "learningPhase" | "choices" | "learningFamily"
  | "subjectFamily" | "anchorText" | "rubricItems" | "cardConfig"
  | (typeof TRAINING_CARD_VERIFICATION_STRING_KEYS)[number]
  | (typeof TRAINING_CARD_VERIFICATION_ARRAY_KEYS)[number]
>;

function mapTrainingCardVerificationFields(
  record: Record<string, unknown> | undefined,
  fallback?: Partial<TrainingCardVerificationFields>,
): Partial<TrainingCardVerificationFields> {
  if (!record) return fallback ?? {};
  const rubric = extractCardRubricPayload(record);
  return {
    ...pickRawStrings(record, TRAINING_CARD_VERIFICATION_STRING_KEYS, fallback),
    ...pickRawStringArrays(record, TRAINING_CARD_VERIFICATION_ARRAY_KEYS, fallback),
    learningPhase: toTrainingLearningPhase(pickRawStr(record, "learningPhase")) ?? fallback?.learningPhase,
    choices: asRawStringArray(record.choices ?? record.options) ?? fallback?.choices,
    learningFamily: pickEnum(pickRawStr(record, "learningFamily"), ["code", "theory"] as const, fallback?.learningFamily),
    subjectFamily: rubric.subjectFamily ?? fallback?.subjectFamily,
    anchorText: rubric.anchorText ?? fallback?.anchorText,
    rubricItems: rubric.rubricItems ?? fallback?.rubricItems,
    cardConfig: rubric.cardConfig ?? fallback?.cardConfig,
  };
}

export function mapActiveTrainingCardRouting(
  value: unknown,
  fallback: WorkspaceTrainingStateView['activeTrainingCardRouting'],
): WorkspaceTrainingStateView['activeTrainingCardRouting'] {
  const record = asRecord(value);
  if (!record) return fallback;
  const selectedCard = asRecord(record.selected_card ?? record.selectedCard);
  const mapped: ActiveTrainingCardRoutingStateView = {
    ...pickRawStrings(record, ["selectedCardId", "whyThisCard", "nextAfterCompletion", "fallbackAction"] as const, fallback),
    selectedCard: selectedCard
      ? {
          cardId: pickRawStr(selectedCard, "cardId", fallback?.selectedCard?.cardId),
          title: asRawString(selectedCard.title) ?? fallback?.selectedCard?.title,
          type: toTrainingCardType(asRawString(selectedCard.type) ?? asRawString(selectedCard.card_type)) ?? fallback?.selectedCard?.type,
          ...mapTrainingCardVerificationFields(selectedCard, fallback?.selectedCard),
        }
      : fallback?.selectedCard,
    blockedCandidates: mapTrainingBlockedCandidates(record.blocked_candidates ?? record.blockedCandidates, fallback?.blockedCandidates),
    candidateCount: pickNum(record, "candidateCount", fallback?.candidateCount),
    eligibleCount: pickNum(record, "eligibleCount", fallback?.eligibleCount),
  };
  return hasActiveTrainingCardRoutingContent(mapped) ? mapped : undefined;
}

function mapTrainingBlockedCandidates(
  value: unknown,
  fallback: ActiveTrainingCardRoutingStateView['blockedCandidates'],
): ActiveTrainingCardRoutingStateView['blockedCandidates'] {
  if (!Array.isArray(value)) return fallback;
  return value.reduce<TrainingBlockedCardCandidateStateView[]>((items, entry) => {
    const record = asRecord(entry);
    const cardId = pickRawStr(record, "cardId");
    const title = asRawString(record?.title);
    const type = toTrainingCardType(asRawString(record?.type) ?? asRawString(record?.card_type));
    if (!cardId || !title || !type) return items;
    items.push({ cardId, type, title, reasons: asRawStringArray(record?.reasons) ?? [] });
    return items;
  }, []);
}

export function mapTrainingEventLedger(
  value: unknown,
  fallback: WorkspaceTrainingStateView['trainingEventLedger'],
): WorkspaceTrainingStateView['trainingEventLedger'] {
  if (!Array.isArray(value)) return fallback;
  return value.reduce<TrainingEventLedgerEntryStateView[]>((items, entry) => {
    const record = asRecord(entry);
    if (!record) return items;
    const mapped: TrainingEventLedgerEntryStateView = {
      ...pickRawStrings(record, [
        "eventId", "eventType", "candidateId", "candidateStatus", "candidateStatusReason",
        "selectedCardId", "selectedCardTitle", "cardCandidateId", "cardCandidateTitle",
        "whyThisCard", "successSignal", "returnWith", "nextAfterCompletion", "fallbackAction",
        "planEvidenceId", "reviewRecoveryMode", "judgedAt", "returnSummary", "candidateTargetKind",
        "candidateTargetId", "candidateBlockedBy", "candidateAcceptedInto", "candidateWhyNow",
        "candidateTitle", "statusSummary", "statusDetail", "statusKind", "createdAt",
      ] as const),
      ...pickRawStringArrays(record, [
        "learnerDeliverables", "verificationSteps", "expectedSymbols", "filesToTouch", "sourceChain",
      ] as const),
      candidateContinueIn: toTrainingContinueIn(pickRawStr(record, "candidateContinueIn")),
      candidateType: toTrainingConversationCandidateType(pickRawStr(record, "candidateType")),
      selectedCardType: toTrainingCardType(pickRawStr(record, "selectedCardType")),
      cardCandidateType: toTrainingCardType(pickRawStr(record, "cardCandidateType")),
      returnMode: toTrainingReturnMode(pickRawStr(record, "returnMode")),
      candidateProjectScope: toTrainingProjectScope(pickRawStr(record, "candidateProjectScope")),
      blockedCandidates: mapTrainingBlockedCandidates(record.blocked_candidates ?? record.blockedCandidates, undefined),
    };
    if (hasTrainingEventLedgerEntryContent(mapped)) items.push(mapped);
    return items;
  }, []);
}

export function hasWorkspaceTrainingStateContent(value: WorkspaceTrainingStateView): boolean {
  return hasAnyPopulatedField(value, [
    "workspaceId", "latestConversationHandoff", "latestTrainingHandoff", "latestTrainingReliability",
    "latestTrainingNextHop", "latestTrainingSubmode", "latestLearningFocusArea",
    "latestLearningFollowup", "latestLearningVerifiedResult", "latestLearningBlocker",
    "latestLearningAbandonReason", "latestLearningPartialProgress", "selectedCardId",
    "selectedCardTitle", "selectedCardStatus", "trainingCardCandidates",
    "activeTrainingCardRouting", "trainingEventLedger", "dueReviews", "skillProjection",
  ]);
}

function hasTrainingHandoffContent(value: TrainingHandoffStateView): boolean {
  return hasAnyPopulatedField(value, [
    "candidateId", "candidateType", "targetKind", "targetId", "continueIn", "acceptedInto",
    "handoffStatus", "handoffSummary", "blockedBy", "cardType", "cardTitle", "scenarioPack",
    "learnerDeliverables", "verificationSteps", "successSignal", "returnWith",
    "nextAfterCompletion", "fallbackAction", "returnMode", "returnSummary", "judgedAt",
    "sourceChain", "coachOnly", "learningPhase", "handoffId",
  ]);
}

function hasTrainingNextHopContent(value: TrainingNextHopStateView): boolean {
  return hasAnyPopulatedField(value, [
    "candidateId", "candidateType", "title", "summary", "whyNow", "projectScope", "continueIn",
    "targetKind", "targetId", "acceptedInto", "status", "statusReason", "blockedBy",
    "handoffStatus", "handoffSummary", "cardType", "cardTitle", "scenarioPack", "returnMode",
    "returnSummary", "judgedAt", "reviewRecoveryMode", "planEvidenceId", "nextAfterCompletion",
    "fallbackAction", "sourceChain", "coachOnly",
  ]);
}

function hasActiveTrainingCardRoutingContent(value: ActiveTrainingCardRoutingStateView): boolean {
  return (
    hasAnyPopulatedField(value, [
      "selectedCardId", "whyThisCard", "nextAfterCompletion", "blockedCandidates",
      "fallbackAction", "candidateCount", "eligibleCount",
    ]) ||
    (value.selectedCard !== undefined &&
      hasAnyPopulatedField(value.selectedCard, [
        "title", "type", "scenarioPack", "nextAfterCompletion", "expectedSymbols",
        "apiHints", "learnerDeliverables", "verificationSteps", "successSignal",
      ]))
  );
}

function hasTrainingEventLedgerEntryContent(value: TrainingEventLedgerEntryStateView): boolean {
  return hasAnyPopulatedField(value, [
    "eventId", "eventType", "candidateId", "candidateStatus", "selectedCardId",
    "cardCandidateId", "whyThisCard", "learnerDeliverables", "verificationSteps",
    "successSignal", "expectedSymbols", "filesToTouch", "returnWith", "nextAfterCompletion",
    "fallbackAction", "planEvidenceId", "statusSummary", "statusDetail", "createdAt",
  ]);
}
