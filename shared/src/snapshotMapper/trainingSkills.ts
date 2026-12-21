import { normalizeAssistanceLevel } from "../assistanceLevel";
import type { TrainingSkillEvidenceRow } from "../models";
import { asRawString, asRecord } from "../snapshotMapperPrimitives";
import { normalizeTransferSkillStateRecord } from "../transferSkillGovernance";
import { isCurrentForWorkspace, trainingRecordMatchesWorkspace } from "../workspaceRecoveryGovernance";
import type { WorkspaceTrainingStateView } from "./trainingTypes";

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
        const stamp = asRawString(record.workspace_id) ?? asRawString(record.workspaceId);
        if (!stamp) {
          return Boolean(
            asRawString(record.title) ||
              asRawString(record.card_id) ||
              asRawString(record.cardId) ||
              asRawString(record.event_id) ||
              asRawString(record.eventId) ||
              asRawString(record.selected_card_id) ||
              asRawString(record.selectedCardId) ||
              asRawString(record.selected_card_title) ||
              asRawString(record.selectedCardTitle) ||
              asRawString(record.why_this_card) ||
              asRawString(record.whyThisCard) ||
              asRawString(record.card_candidate_id) ||
              asRawString(record.cardCandidateId),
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
    const stamp = asRawString(record.workspace_id) ?? asRawString(record.workspaceId);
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

export function mapTrainingSkillProjection(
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
  const projectionWorkspaceId = asRawString(record.workspace_id) ?? asRawString(record.workspaceId);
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
    const state = asRawString(raw.state);
    if (!state || !SKILL_STATE_VALUES.has(state)) {
      continue;
    }
    const evidenceRows: TrainingSkillEvidenceRow[] = [];
    const rawEvidence = Array.isArray(raw.evidence) ? raw.evidence : [];
    for (const row of rawEvidence) {
      const rowRecord = asRecord(row);
      if (!rowRecord) {
        continue;
      }
      evidenceRows.push({
        evidenceId: asRawString(rowRecord.evidence_id) ?? asRawString(rowRecord.evidenceId),
        attemptId: asRawString(rowRecord.attempt_id) ?? asRawString(rowRecord.attemptId),
        timestamp: asRawString(rowRecord.timestamp),
        result: asRawString(rowRecord.result),
        assistanceLevel: normalizeAssistanceLevel(
          asRawString(rowRecord.assistance_level) ?? asRawString(rowRecord.assistanceLevel),
        ),
        trustLevel: asRawString(rowRecord.trust_level) ?? asRawString(rowRecord.trustLevel),
        evidenceKind: asRawString(rowRecord.evidence_kind) ?? asRawString(rowRecord.evidenceKind),
        scenario: asRawString(rowRecord.scenario),
        recallDelayDays:
          typeof rowRecord.recall_delay_days === 'number'
            ? rowRecord.recall_delay_days
            : undefined,
        recallRating: asRawString(rowRecord.recall_rating) ?? asRawString(rowRecord.recallRating),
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
      cognitiveStage: asRawString(raw.cognitive_stage) ?? asRawString(raw.cognitiveStage),
      cardId: asRawString(raw.card_id),
      evidence: evidenceRows,
    };
    hasDimension = true;
    dimensions[dimension] = dimensionView;
  }
  if (!hasDimension) {
    const incomingWorkspaceId = asRawString(record.workspace_id) ?? asRawString(record.workspaceId);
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
    workspaceId: asRawString(record.workspace_id) ?? asRawString(record.workspaceId),
    attemptId: asRawString(record.attempt_id) ?? asRawString(record.attemptId),
    cardId: asRawString(record.card_id) ?? asRawString(record.cardId),
    subjectFamily: asRawString(record.subject_family) ?? asRawString(record.subjectFamily),
    updatedAt: asRawString(record.updated_at) ?? asRawString(record.updatedAt),
    dimensions,
  };
}
