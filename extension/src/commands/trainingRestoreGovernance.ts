import {
  asNumber,
  asRecord,
  asString as asNonEmptyString,
} from '../../../shared/src/snapshotMapper';

type TrainingNextHopView = {
  candidateId?: string;
  candidateType?: string;
  continueIn?: string;
  targetKind?: string;
  targetId?: string;
  status?: string;
  nextAfterCompletion?: string;
  cardTitle?: string;
  summary?: string;
};

export { asNonEmptyString, asNumber, asRecord };

export function buildMemorySummaryQueryPath(workspaceId: string, sessionId?: string): string {
  const params = new URLSearchParams();
  params.set('workspace_id', workspaceId);
  if (sessionId) {
    params.set('session_id', sessionId);
  }
  return `/v1/learning/memory?view=summary&${params.toString()}`;
}

export function resolveLatestTrainingNextHopFromSummary(
  summary: unknown,
): TrainingNextHopView | undefined {
  const memoryRecord = asRecord(asRecord(summary)?.memory);
  const workspaceRecord = asRecord(memoryRecord?.workspace);
  const rawNextHop = asRecord(workspaceRecord?.latest_training_next_hop);

  let nextHop = rawNextHop && Object.keys(rawNextHop).length > 0 ? rawNextHop : undefined;

  if (!nextHop && Array.isArray(memoryRecord?.training_event_ledger)) {
    const ledger = memoryRecord.training_event_ledger as Array<Record<string, unknown>>;
    const hopEvent = [...ledger].reverse().find(
      (event) =>
        event.event_type === 'training_next_hop_materialized' ||
        event.candidate_id,
    );
    if (hopEvent) {
      nextHop = {
        candidate_id: hopEvent.candidate_id,
        candidate_type: hopEvent.candidate_type,
        continue_in: hopEvent.candidate_continue_in ?? hopEvent.continue_in,
        target_kind: hopEvent.candidate_target_kind ?? hopEvent.target_kind,
        target_id: hopEvent.candidate_target_id ?? hopEvent.target_id,
        status: hopEvent.candidate_status ?? hopEvent.status ?? hopEvent.status_kind,
        next_after_completion: hopEvent.next_after_completion,
        card_title: hopEvent.candidate_title,
        status_summary: hopEvent.status_summary,
      };
    }
  }

  if (!nextHop) {
    return undefined;
  }

  return {
    candidateId: asNonEmptyString(nextHop.candidate_id),
    candidateType: asNonEmptyString(nextHop.candidate_type),
    continueIn: asNonEmptyString(nextHop.continue_in),
    targetKind: asNonEmptyString(nextHop.target_kind),
    targetId: asNonEmptyString(nextHop.target_id),
    status: asNonEmptyString(nextHop.status),
    nextAfterCompletion: asNonEmptyString(nextHop.next_after_completion),
    cardTitle: asNonEmptyString(nextHop.card_title),
    summary: asNonEmptyString(nextHop.status_summary),
  };
}
