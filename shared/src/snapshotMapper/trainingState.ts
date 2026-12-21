import type { BootstrapData } from "../models";
import { asRawString, asRecord, pickRawStr, pickRawStrings } from "../snapshotMapperPrimitives";
import { selectTrainingChromeForScope, trainingRecordMatchesWorkspace } from "../workspaceRecoveryGovernance";
import { toTrainingCardType } from "./literals";
import { mapDueReviews } from "./reviewsAndTelemetry";
import {
  hasWorkspaceTrainingStateContent,
  mapActiveTrainingCardRouting,
  mapTrainingCardCandidates,
  mapTrainingEventLedger,
  mapTrainingHandoff,
  mapTrainingNextHop,
  mapTrainingReliability,
} from "./trainingRouting";
import {
  mapTrainingSkillProjection,
  scopedLatestTransferState,
  scopedTrainingSubmodeValue,
} from "./trainingSkills";
import type { WorkspaceTrainingStateView } from "./trainingTypes";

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
    asRawString(workspaceRecord?.workspace_id) ?? asRawString(workspaceRecord?.workspaceId);
  const fallbackWorkspaceId = fallback?.workspaceId;
  const sameWorkspace =
    Boolean(incomingWorkspaceId) &&
    Boolean(fallbackWorkspaceId) &&
    incomingWorkspaceId === fallbackWorkspaceId;
  const incomingSelectedCardId =
    asRawString(workspaceRecord?.selected_card_id) ?? asRawString(workspaceRecord?.selectedCardId);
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
    asRawString(workspaceRecord?.selected_card_title) ?? asRawString(workspaceRecord?.selectedCardTitle);
  const chromeSource =
    workspaceRecord?.latest_training_chrome ??
    workspaceRecord?.latestTrainingChrome ?? {
      workspaceId:
        asRawString(asRecord(scopedHandoff)?.workspace_id) ??
        asRawString(asRecord(scopedHandoff)?.workspaceId) ??
        asRawString(asRecord(scopedNextHop)?.workspace_id) ??
        asRawString(asRecord(scopedNextHop)?.workspaceId),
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
    ...pickRawStrings(
      workspaceRecord,
      [
        "latestTrainingSubmode",
        "latestLearningFocusArea",
        "latestLearningFollowup",
        "latestLearningVerifiedResult",
        "latestLearningBlocker",
        "latestLearningAbandonReason",
        "latestLearningPartialProgress",
        "selectedCardId",
        "selectedCardStatus",
      ] as const,
      chromeFallback,
    ),
    selectedCardType:
      toTrainingCardType(pickRawStr(workspaceRecord, "selectedCardType")) ??
      chromeFallback?.selectedCardType,
    selectedCardTitle: titleMismatched
      ? undefined
      : (scopedChrome?.selectedCardTitle ??
        incomingTitle ??
        (sameWorkspace ? fallback?.selectedCardTitle : undefined)),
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
    mapped.latestTrainingSubmode = mapped.selectedCardType;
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
  if (selectedCardChanged) {
    mapped.latestTrainingSubmode = mapped.selectedCardType;
  }

  return mapped;
}
