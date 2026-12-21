import { trainerCommands } from "../../../../shared/src/commands";
import type { ComposerLanguage } from "./types";

const omitUndefined = (record: Record<string, unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
};

const pickString = (record: Record<string, unknown>, ...keys: string[]): string | undefined => {
  for (const key of keys) {
    if (typeof record[key] === "string") return record[key] as string;
  }
  return undefined;
};

const readOptString = (record: Record<string, unknown>, ...keys: string[]): string | undefined => {
  const value = pickString(record, ...keys);
  return typeof value === "string" && value.trim() ? value : undefined;
};

const buildReliabilityFields = (rawPayload: Record<string, unknown>, requestId: string) => ({
  request_id: readOptString(rawPayload, "requestId", "request_id") ?? (requestId || undefined),
  idempotency_key: readOptString(rawPayload, "idempotencyKey", "idempotency_key"),
  revision: typeof rawPayload.revision === "number" ? rawPayload.revision : undefined,
  timeout_ms:
    typeof rawPayload.timeoutMs === "number"
      ? rawPayload.timeoutMs
      : typeof rawPayload.timeout_ms === "number"
        ? rawPayload.timeout_ms
        : undefined,
  cancel: rawPayload.cancel === true ? true : undefined,
});

export function buildTrainingLaneRequest(
  commandId: string,
  rawPayload: Record<string, unknown>,
  activeSessionId: string,
  requestId: string,
  language: ComposerLanguage,
): { lanePath: string; body: Record<string, unknown> } | null {
  const cardId = rawPayload.cardId ?? rawPayload.card_id;
  if (commandId === trainerCommands.trainingAttemptStart) {
    return {
      lanePath: "/training/attempts",
      body: omitUndefined({ op: "start", card_id: cardId, session_id: activeSessionId || undefined }),
    };
  }
  if (commandId === trainerCommands.trainingAttemptUpdate) {
    return {
      lanePath: "/training/attempts",
      body: omitUndefined({
        op: "update",
        attempt_id: rawPayload.attemptId ?? rawPayload.attempt_id,
        card_id: cardId,
        answer_draft: rawPayload.answerDraft ?? rawPayload.answer_draft,
        assistance_level: readOptString(rawPayload, "assistanceLevel", "assistance_level"),
      }),
    };
  }
  if (commandId === trainerCommands.trainingAttemptEvidence) {
    return {
      lanePath: "/training/attempts",
      body: omitUndefined({
        op: "evidence",
        attempt_id: rawPayload.attemptId ?? rawPayload.attempt_id,
        artifact_hash: rawPayload.artifactHash ?? rawPayload.artifact_hash,
        result: String(rawPayload.result ?? ""),
        runner_version: rawPayload.runnerVersion ?? rawPayload.runner_version,
        execution_location: rawPayload.executionLocation ?? rawPayload.execution_location,
        limitations: Array.isArray(rawPayload.limitations) ? rawPayload.limitations : undefined,
      }),
    };
  }
  if (commandId === trainerCommands.trainingAttemptRecover) {
    return {
      lanePath: "/training/attempts",
      body: omitUndefined({ op: "recover", card_id: cardId }),
    };
  }
  if (commandId === trainerCommands.trainingAttemptClose) {
    return {
      lanePath: "/training/attempts",
      body: omitUndefined({
        op: "close",
        attempt_id: rawPayload.attemptId ?? rawPayload.attempt_id,
      }),
    };
  }
  if (commandId === trainerCommands.trainingFlashcardAnswer) {
    return {
      lanePath: "/training/cards",
      body: omitUndefined({
        op: "flashcard_answer",
        card_id: cardId,
        learner_answer: rawPayload.learnerAnswer ?? rawPayload.answer ?? "",
        selected_option_index:
          typeof rawPayload.selectedOptionIndex === "number" ? rawPayload.selectedOptionIndex : undefined,
        selected_option_indices: Array.isArray(rawPayload.selectedOptionIndices) ? rawPayload.selectedOptionIndices : undefined,
        fill_blank_answers:
          rawPayload.fillBlankAnswers && typeof rawPayload.fillBlankAnswers === "object" && !Array.isArray(rawPayload.fillBlankAnswers)
            ? rawPayload.fillBlankAnswers
            : undefined,
        sort_order: Array.isArray(rawPayload.sortOrder) ? rawPayload.sortOrder : undefined,
        assistance_level: typeof rawPayload.assistanceLevel === "string" ? rawPayload.assistanceLevel : undefined,
        rating: typeof rawPayload.rating === "string" && rawPayload.rating.trim() ? rawPayload.rating.trim() : undefined,
      }),
    };
  }
  if (commandId === trainerCommands.trainingReturn) {
    return {
      lanePath: "/training/cards",
      body: omitUndefined({
        op: "return",
        card_id: cardId,
        handoff_id: rawPayload.handoffId ?? rawPayload.handoff_id,
        ...buildReliabilityFields(rawPayload, requestId),
      }),
    };
  }
  if (commandId === trainerCommands.trainingPracticeReturn) {
    return {
      lanePath: "/training/cards",
      body: omitUndefined({
        op: "practice_return",
        card_id: cardId,
        passed: rawPayload.passed === true,
        summary: String(rawPayload.summary ?? rawPayload.note ?? ""),
        next_step: String(rawPayload.nextStep ?? ""),
        focus_area: String(rawPayload.focusArea ?? ""),
        evidence_source: "learner_return",
        assistance_level: typeof rawPayload.assistanceLevel === "string" ? rawPayload.assistanceLevel : undefined,
      }),
    };
  }
  if (commandId === trainerCommands.trainingReflect) {
    return {
      lanePath: "/training/cards",
      body: omitUndefined({
        op: "reflect",
        card_id: cardId,
        handoff_id: rawPayload.handoffId ?? rawPayload.handoff_id,
        reflection: String(rawPayload.reflection ?? rawPayload.note ?? ""),
        ...buildReliabilityFields(rawPayload, requestId),
      }),
    };
  }
  if (commandId === trainerCommands.trainingCardStatusTransition) {
    return {
      lanePath: "/training/cards",
      body: omitUndefined({
        op: "transition",
        card_id: cardId,
        new_status: String(rawPayload.newStatus ?? rawPayload.new_status ?? "active"),
        reason: typeof rawPayload.reason === "string" ? rawPayload.reason : undefined,
        ...buildReliabilityFields(rawPayload, requestId),
      }),
    };
  }
  if (commandId === trainerCommands.trainingReviewQueueAction || commandId === trainerCommands.reviewQueueAction) {
    return {
      lanePath: "/training/cards",
      body: omitUndefined({
        op: "review_queue",
        concept: String(rawPayload.concept ?? ""),
        action: String(rawPayload.action ?? ""),
        scope: typeof rawPayload.scope === "string" ? rawPayload.scope : undefined,
        focus_area: readOptString(rawPayload, "focusArea", "focus_area"),
        task_hint: readOptString(rawPayload, "taskHint", "task_hint"),
        note: typeof rawPayload.note === "string" ? rawPayload.note : undefined,
        batch_limit:
          typeof rawPayload.batchLimit === "number"
            ? rawPayload.batchLimit
            : typeof rawPayload.batch_limit === "number"
              ? rawPayload.batch_limit
              : undefined,
      }),
    };
  }
  if (commandId === trainerCommands.trainingCardMarkImportant) {
    return {
      lanePath: "/training/cards",
      body: omitUndefined({
        op: "importance",
        card_id: cardId,
        important: rawPayload.important === true,
      }),
    };
  }
  if (commandId === trainerCommands.trainingCardSetPriority) {
    return {
      lanePath: "/training/cards",
      body: omitUndefined({
        op: "priority",
        card_id: cardId,
        priority: typeof rawPayload.priority === "number" ? rawPayload.priority : 0,
      }),
    };
  }
  if (commandId === trainerCommands.trainingCardMerge) {
    const keepCardId = readOptString(rawPayload, "keepCardId", "keep_card_id");
    const dupIds = Array.isArray(rawPayload.duplicateCardIds)
      ? rawPayload.duplicateCardIds
      : Array.isArray(rawPayload.duplicate_card_ids)
        ? rawPayload.duplicate_card_ids
        : [];
    return {
      lanePath: "/training/cards",
      body: omitUndefined({
        op: "merge",
        keepCardId,
        duplicateCardIds: dupIds,
      }),
    };
  }
  if (commandId === trainerCommands.trainingCardLibrary) {
    return {
      lanePath: "/training/cards",
      body: omitUndefined({
        op: "library",
        card_id: cardId,
        action: String(rawPayload.action ?? ""),
        prompt: typeof rawPayload.prompt === "string" ? rawPayload.prompt : undefined,
        acceptance_criteria: Array.isArray(rawPayload.acceptanceCriteria)
          ? rawPayload.acceptanceCriteria
          : Array.isArray(rawPayload.acceptance_criteria)
            ? rawPayload.acceptance_criteria
            : undefined,
      }),
    };
  }
  if (commandId === trainerCommands.trainingGenerateCard) {
    const requestedSubmode = typeof rawPayload.submode === "string" ? rawPayload.submode.trim() : undefined;
    const rawCardType = pickString(rawPayload, "cardType", "card_type")?.trim();
    const resolvedCardType =
      requestedSubmode === "flash"
        ? "flash"
        : rawCardType === "flashcard"
          ? "flash"
          : rawCardType || "practice";
    const promptText = readOptString(rawPayload, "prompt");
    const contextHint = readOptString(rawPayload, "contextHint", "context_hint");
    return {
      lanePath: "/training/cards",
      body: omitUndefined({
        op: "generate",
        session_id: activeSessionId || undefined,
        source: String(rawPayload.source ?? "coach_reply"),
        card_type: resolvedCardType,
        submode: requestedSubmode || undefined,
        prompt: promptText ?? contextHint,
        context_hint: contextHint,
        focus_area: pickString(rawPayload, "focusArea", "focus_area"),
        resource_id: pickString(rawPayload, "resourceId", "resource_id"),
        expected_resource_version: rawPayload.expectedResourceVersion ?? rawPayload.expected_resource_version,
        plan_binding: rawPayload.planBinding ?? rawPayload.plan_binding,
        response_language: typeof rawPayload.responseLanguage === "string" ? rawPayload.responseLanguage : language,
        request_id: requestId,
      }),
    };
  }
  return null;
}
