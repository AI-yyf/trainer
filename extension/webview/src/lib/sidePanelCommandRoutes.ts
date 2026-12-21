import { trainerCommands } from "../../../../shared/src/commands";
import { extractCardRubricPayload } from "../../../../shared/src/rubricContract";
import { normalizeTrainerCustomSkills } from "../../../../shared/src/skillCatalog";
import type { BootstrapData, ComposerLanguage } from "./types";
import {
  finiteNumber,
  isTrainingPersistenceCommand,
  nonEmptyString,
  omitUndefined,
} from "./chromeSidePanelHelpers";

export const PLAN_CLEAR_COMMAND = "trainer.plan.clear";
export const TRAINING_RESET_COMMAND = "trainer.training.reset";
export const TRAINING_REVIEWS_CLEAR_COMMAND = "trainer.training.reviewsClear";

export interface SidePanelLaneRequest {
  lanePath: string;
  body: Record<string, unknown>;
}

const cardLane = (op: string, fields: Record<string, unknown>): SidePanelLaneRequest => ({
  lanePath: "/training/cards",
  body: omitUndefined({ op, ...fields }),
});

const attemptLane = (op: string, fields: Record<string, unknown>): SidePanelLaneRequest => ({
  lanePath: "/training/attempts",
  body: omitUndefined({ op, ...fields }),
});

const pickString = (record: Record<string, unknown>, ...keys: string[]): string | undefined => {
  for (const key of keys) {
    if (typeof record[key] === "string") return record[key] as string;
  }
  return undefined;
};

function normalizeFillBlankAnswers(value: unknown): unknown {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.keys(record).length > 0 ? record : undefined;
  }
  return undefined;
}

function reliabilityPayloadFields(rawPayload: Record<string, unknown>, requestId: string): Record<string, unknown> {
  return omitUndefined({
    request_id: nonEmptyString(rawPayload.requestId ?? rawPayload.request_id) ?? (requestId || undefined),
    idempotency_key: nonEmptyString(rawPayload.idempotencyKey ?? rawPayload.idempotency_key),
    revision: finiteNumber(rawPayload.revision),
    timeout_ms: finiteNumber(rawPayload.timeoutMs ?? rawPayload.timeout_ms),
    cancel: typeof rawPayload.cancel === "boolean" ? rawPayload.cancel : undefined,
  });
}

export function isExtendedTrainingCommand(commandId: string, rawPayload: Record<string, unknown>): boolean {
  return (
    isTrainingPersistenceCommand(commandId, rawPayload) ||
    commandId === trainerCommands.reviewQueueAction ||
    commandId === TRAINING_RESET_COMMAND ||
    commandId === TRAINING_REVIEWS_CLEAR_COMMAND
  );
}

export function isPlanLaneCommand(commandId: string): boolean {
  return (
    commandId === PLAN_CLEAR_COMMAND ||
    commandId === trainerCommands.updatePlan ||
    commandId === trainerCommands.generatePlan ||
    commandId === "plan/freeze"
  );
}

/**
 * Single authoritative Side Panel training lane mapper aligned with
 * `/browser/chat/training/cards` and `/browser/chat/training/attempts`
 * using canonical op names (`transition`, `return`).
 */
export function buildExtendedTrainingLaneRequest(
  commandId: string,
  rawPayload: Record<string, unknown>,
  activeSessionId: string,
  requestId: string,
  language: ComposerLanguage,
): SidePanelLaneRequest | null {
  const cardId = rawPayload.cardId ?? rawPayload.card_id;

  if (commandId === trainerCommands.trainingAttemptStart) {
    return attemptLane("start", { card_id: cardId, session_id: activeSessionId || undefined });
  }
  if (commandId === trainerCommands.trainingAttemptUpdate) {
    return attemptLane("update", {
      attempt_id: rawPayload.attemptId ?? rawPayload.attempt_id,
      card_id: cardId,
      answer_draft: rawPayload.answerDraft ?? rawPayload.answer_draft,
      assistance_level: nonEmptyString(rawPayload.assistanceLevel ?? rawPayload.assistance_level),
    });
  }
  if (commandId === trainerCommands.trainingAttemptEvidence) {
    return attemptLane("evidence", {
      attempt_id: rawPayload.attemptId ?? rawPayload.attempt_id,
      artifact_hash: rawPayload.artifactHash ?? rawPayload.artifact_hash,
      result: String(rawPayload.result ?? ""),
      runner_version: rawPayload.runnerVersion ?? rawPayload.runner_version,
      execution_location: rawPayload.executionLocation ?? rawPayload.execution_location,
      limitations: Array.isArray(rawPayload.limitations) ? rawPayload.limitations : undefined,
    });
  }
  if (commandId === trainerCommands.trainingAttemptRecover) {
    return attemptLane("recover", { card_id: cardId });
  }
  if (commandId === trainerCommands.trainingAttemptClose) {
    return attemptLane("close", { attempt_id: rawPayload.attemptId ?? rawPayload.attempt_id });
  }
  if (commandId === trainerCommands.trainingFlashcardAnswer) {
    return cardLane("flashcard_answer", {
      card_id: cardId,
      learner_answer: rawPayload.learnerAnswer ?? rawPayload.answer ?? "",
      selected_option_index: typeof rawPayload.selectedOptionIndex === "number" ? rawPayload.selectedOptionIndex : undefined,
      selected_option_indices: Array.isArray(rawPayload.selectedOptionIndices) ? rawPayload.selectedOptionIndices : undefined,
      fill_blank_answers: normalizeFillBlankAnswers(rawPayload.fillBlankAnswers ?? rawPayload.fill_blank_answers),
      sort_order: Array.isArray(rawPayload.sortOrder) ? rawPayload.sortOrder : undefined,
      assistance_level: nonEmptyString(rawPayload.assistanceLevel ?? rawPayload.assistance_level),
      rating: nonEmptyString(rawPayload.rating),
    });
  }
  if (commandId === trainerCommands.trainingCardStatusTransition) {
    return cardLane("transition", {
      card_id: cardId,
      new_status: nonEmptyString(rawPayload.newStatus ?? rawPayload.new_status ?? rawPayload.status) ?? "active",
      reason: typeof rawPayload.reason === "string" ? rawPayload.reason : "",
      ...reliabilityPayloadFields(rawPayload, requestId),
    });
  }
  if (commandId === trainerCommands.trainingCardMarkImportant) {
    return cardLane("importance", { card_id: cardId, important: rawPayload.important === true });
  }
  if (commandId === trainerCommands.trainingCardSetPriority) {
    const parsedPriority = Number(rawPayload.priority);
    return cardLane("priority", {
      card_id: cardId,
      priority: Number.isFinite(parsedPriority) ? parsedPriority : rawPayload.priority,
    });
  }
  if (commandId === trainerCommands.trainingCardMerge) {
    const keepCardId = nonEmptyString(rawPayload.keepCardId ?? rawPayload.keep_card_id) ?? "";
    const rawDuplicates = rawPayload.duplicateCardIds ?? rawPayload.duplicate_card_ids;
    return cardLane("merge", { keep_card_id: keepCardId, duplicate_card_ids: Array.isArray(rawDuplicates) ? rawDuplicates : [] });
  }
  if (commandId === trainerCommands.trainingReviewQueueAction || commandId === trainerCommands.reviewQueueAction) {
    const rawAction = String(rawPayload.action ?? "").trim();
    return cardLane("review_queue", {
      concept: String(rawPayload.concept ?? ""),
      action: rawAction === "start" ? "accept" : rawAction,
      scope: nonEmptyString(rawPayload.scope) ?? "single",
      batch_limit: finiteNumber(rawPayload.batchLimit ?? rawPayload.batch_limit) ?? 4,
      focus_area: String(rawPayload.focusArea ?? rawPayload.focus_area ?? ""),
      task_hint: String(rawPayload.taskHint ?? rawPayload.task_hint ?? ""),
      note: String(rawPayload.note ?? ""),
    });
  }
  if (commandId === trainerCommands.trainingReflect) {
    return cardLane("reflect", {
      card_id: cardId,
      handoff_id: String(rawPayload.handoffId ?? rawPayload.handoff_id ?? ""),
      reflection: String(rawPayload.reflection ?? rawPayload.note ?? ""),
      ...reliabilityPayloadFields(rawPayload, requestId),
    });
  }
  if (
    commandId === trainerCommands.trainingReturn &&
    (rawPayload.handoffId !== undefined || rawPayload.handoff_id !== undefined || rawPayload.passed === undefined)
  ) {
    return cardLane("return", {
      card_id: cardId,
      handoff_id: String(rawPayload.handoffId ?? rawPayload.handoff_id ?? ""),
      ...reliabilityPayloadFields(rawPayload, requestId),
    });
  }
  if (commandId === trainerCommands.trainingPracticeReturn || commandId === trainerCommands.trainingReturn) {
    const rubric = extractCardRubricPayload(rawPayload);
    return cardLane("practice_return", {
      card_id: cardId,
      passed: rawPayload.passed === true,
      summary: String(rawPayload.summary ?? rawPayload.note ?? ""),
      next_step: String(rawPayload.nextStep ?? ""),
      focus_area: String(rawPayload.focusArea ?? ""),
      evidence_source: "learner_return",
      assistance_level: nonEmptyString(rawPayload.assistanceLevel ?? rawPayload.assistance_level),
      rubric_items: rubric.rubricItems,
      card_config: rubric.cardConfig,
      anchor_text: rubric.anchorText,
      subject_family: rubric.subjectFamily,
    });
  }
  if (commandId === trainerCommands.trainingCardLibrary) {
    const rawCriteria = rawPayload.acceptanceCriteria ?? rawPayload.acceptance_criteria;
    return cardLane("library", {
      card_id: cardId,
      action: String(rawPayload.action ?? ""),
      prompt: typeof rawPayload.prompt === "string" ? rawPayload.prompt : undefined,
      acceptance_criteria: Array.isArray(rawCriteria) ? rawCriteria : undefined,
    });
  }
  if (commandId === trainerCommands.trainingGenerateCard) {
    const requestedSubmode = typeof rawPayload.submode === "string" ? rawPayload.submode.trim() : undefined;
    const rawCardType = pickString(rawPayload, "cardType", "card_type")?.trim();
    const resolvedCardType = requestedSubmode === "flash" || rawCardType === "flashcard" ? "flash" : rawCardType || "practice";
    const contextHint = nonEmptyString(rawPayload.contextHint ?? rawPayload.context_hint);
    return cardLane("generate", {
      session_id: activeSessionId || undefined,
      source: String(rawPayload.source ?? "coach_reply"),
      card_type: resolvedCardType,
      submode: requestedSubmode || undefined,
      prompt: nonEmptyString(rawPayload.prompt) ?? contextHint,
      context_hint: contextHint,
      focus_area: pickString(rawPayload, "focusArea", "focus_area"),
      resource_id: pickString(rawPayload, "resourceId", "resource_id"),
      expected_resource_version: rawPayload.expectedResourceVersion ?? rawPayload.expected_resource_version,
      plan_binding: rawPayload.planBinding ?? rawPayload.plan_binding,
      response_language: typeof rawPayload.responseLanguage === "string" ? rawPayload.responseLanguage : language,
      request_id: requestId,
    });
  }
  if (commandId === TRAINING_RESET_COMMAND) {
    return cardLane("reset_training", {
      session_id: activeSessionId || undefined,
      include_reviews: rawPayload.includeReviews === true || rawPayload.include_reviews === true,
      reason: nonEmptyString(rawPayload.reason),
      response_language: language,
    });
  }
  if (commandId === TRAINING_REVIEWS_CLEAR_COMMAND) {
    return cardLane("clear_reviews", {
      session_id: activeSessionId || undefined,
      reason: nonEmptyString(rawPayload.reason),
      response_language: language,
    });
  }
  return null;
}

export { buildExtendedTrainingLaneRequest as buildTrainingLaneRequest };

/** Map formal plan commands onto `POST /browser/chat/plan`. */
export function buildPlanLaneRequest(
  commandId: string,
  rawPayload: Record<string, unknown>,
  activeSessionId: string,
  latestBootstrap: BootstrapData | null | undefined,
  language: ComposerLanguage,
): SidePanelLaneRequest | null {
  if (commandId === PLAN_CLEAR_COMMAND) {
    return {
      lanePath: "/plan",
      body: omitUndefined({
        op: "clear",
        session_id: activeSessionId || undefined,
        reason: nonEmptyString(rawPayload.reason),
        stage_id: nonEmptyString(rawPayload.stageId ?? rawPayload.stage_id),
        response_language: language,
      }),
    };
  }
  if (commandId === trainerCommands.updatePlan || commandId === "plan/freeze") {
    const frozen =
      typeof rawPayload.frozen === "boolean"
        ? rawPayload.frozen
        : typeof rawPayload.freeze === "boolean"
          ? rawPayload.freeze
          : commandId === "plan/freeze"
            ? true
            : undefined;
    const expectedRevision = finiteNumber(
      rawPayload.expectedRevision ?? rawPayload.expected_revision ?? latestBootstrap?.plan?.revision,
    );
    return {
      lanePath: "/plan",
      body: omitUndefined({
        op: "update",
        plan_id: nonEmptyString(rawPayload.planId ?? rawPayload.plan_id) ?? latestBootstrap?.plan?.id ?? "",
        instructions: nonEmptyString(rawPayload.instructions),
        freeze: frozen,
        frozen,
        title: nonEmptyString(rawPayload.title),
        weekly_cadence: rawPayload.weeklyCadence ?? rawPayload.weekly_cadence,
        formal_plan_mutation: true,
        expected_revision: expectedRevision,
        response_language: language,
      }),
    };
  }
  if (commandId === trainerCommands.generatePlan) {
    const goals = Array.isArray(rawPayload.goals)
      ? rawPayload.goals
      : nonEmptyString(rawPayload.goal)
        ? [String(rawPayload.goal).trim()]
        : [];
    const resourceIds = Array.isArray(rawPayload.resourceIds ?? rawPayload.resource_ids)
      ? (rawPayload.resourceIds ?? rawPayload.resource_ids)
      : undefined;
    return {
      lanePath: "/plan",
      body: omitUndefined({
        op: "generate",
        profile: rawPayload.profile ?? latestBootstrap?.memory?.globalUserProfile ?? {},
        goals,
        constraints: rawPayload.constraints,
        resource_ids: resourceIds,
        response_language: language,
        force_regenerate: rawPayload.forceRegenerate === true || rawPayload.force_regenerate === true,
      }),
    };
  }
  return null;
}

export type UserApiCommandRequest =
  | { kind: "ok"; path: string; method: "POST" | "PUT" | "PATCH" | "DELETE"; body?: Record<string, unknown>; failMessage: string }
  | { kind: "error"; message: string };

export function buildUserApiCommandRequest(
  commandId: string,
  payload: Record<string, unknown>,
): UserApiCommandRequest | null {
  if (commandId === trainerCommands.userProfileSave) {
    return { kind: "ok", path: "/browser/chat/user/profile", method: "PUT", body: payload, failMessage: "Failed updating coaching profile" };
  }
  if (commandId === trainerCommands.userSkillsSave) {
    return {
      kind: "ok",
      path: "/browser/chat/user/skills",
      method: "PUT",
      body: { skills: normalizeTrainerCustomSkills(payload.skills ?? payload.customSkills) ?? [] },
      failMessage: "Failed saving personal skills",
    };
  }
  if (commandId === trainerCommands.userMemoryCreate) {
    return {
      kind: "ok",
      path: "/browser/chat/user/memory",
      method: "POST",
      body: { ...payload, provenance: payload.provenance ?? "explicit_user" },
      failMessage: "Failed saving personal memory",
    };
  }
  if (commandId === trainerCommands.userSoulSave) {
    return {
      kind: "ok",
      path: "/browser/chat/user/soul",
      method: "PUT",
      body: { content: typeof payload.content === "string" ? payload.content : "" },
      failMessage: "Failed saving SOUL.md",
    };
  }
  if (
    commandId === trainerCommands.userMemoryUpdate ||
    commandId === trainerCommands.userMemoryConfirm ||
    commandId === trainerCommands.userMemoryDelete
  ) {
    const memoryId = String(payload.id ?? payload.memoryId ?? "").trim();
    if (!memoryId) return { kind: "error", message: "Memory item id is required." };
    const encodedId = encodeURIComponent(memoryId);
    if (commandId === trainerCommands.userMemoryUpdate) {
      const { id: _id, memoryId: _memoryId, ...updates } = payload;
      return { kind: "ok", path: `/browser/chat/user/memory/${encodedId}`, method: "PATCH", body: updates, failMessage: "Failed updating personal memory" };
    }
    if (commandId === trainerCommands.userMemoryConfirm) {
      return { kind: "ok", path: `/browser/chat/user/memory/${encodedId}/confirm`, method: "POST", body: { provenance: "explicit_user" }, failMessage: "Failed confirming personal memory" };
    }
    return { kind: "ok", path: `/browser/chat/user/memory/${encodedId}`, method: "DELETE", failMessage: "Failed deleting personal memory" };
  }
  return null;
}
