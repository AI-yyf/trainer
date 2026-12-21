import type { BootstrapData, GoalActivity, GoalSession, LatestTokenUsage } from "../models";
import {
  asNumber,
  asRawString,
  asRawStringArray,
  asRecord,
  asRecordArray,
  asString,
} from "../snapshotMapperPrimitives";
import { isCurrentForWorkspace, trainingRecordMatchesWorkspace } from "../workspaceRecoveryGovernance";
import { toLinkedContext, toReviewSeverity, toReviewSource, toReviewSurfaceMode } from "./literals";
import type { UnknownRecord } from "./primitives";

export function mapDueReviews(
  value: unknown,
  incomingWorkspaceId?: string,
  workspaceChanged = false,
  defaultConcept = '复习项',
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
        const stamp = asRawString(item.workspace_id) ?? asRawString(item.workspaceId);
        if (!stamp) {
          return Boolean(asRawString(item.concept) || asRawString(item.reason));
        }
        return isCurrentForWorkspace({ workspaceId: stamp }, incomingWorkspaceId);
      }
      return trainingRecordMatchesWorkspace(item, incomingWorkspaceId);
    })
    .map((item) => ({
      concept: asRawString(item.concept) ?? defaultConcept,
      reason: asRawString(item.reason) ?? '',
      dueAt: asRawString(item.due_at ?? item.dueAt),
      source: toReviewSource(asRawString(item.source)),
      severity: toReviewSeverity(asRawString(item.severity)),
      surfaceMode: toReviewSurfaceMode(asRawString(item.surface_mode ?? item.surfaceMode)),
      taskHint: asRawString(item.task_hint ?? item.taskHint) ?? undefined,
      focusArea: asRawString(item.focus_area ?? item.focusArea) ?? undefined,
      linkedContext: toLinkedContext(item.linked_context ?? item.linkedContext),
      intervalDays: asNumber(item.interval_days ?? item.intervalDays) ?? undefined,
      masteryScore: asNumber(item.mastery_score ?? item.master_score ?? item.masteryScore) ?? undefined,
    }));
}

function normalizeGoalActivity(value: unknown): GoalActivity | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const activityId = asRawString(record.activity_id) ?? asRawString(record.activityId);
  if (!activityId?.trim()) return undefined;
  const kindValue = asRawString(record.kind)?.trim();
  const kind: GoalActivity['kind'] =
    kindValue === 'training_attempt' || kindValue === 'verification' || kindValue === 'review'
      ? kindValue
      : 'evaluation';
  const resultValue = asRawString(record.result)?.trim();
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
    summary: asRawString(record.summary) ?? '',
    result,
    concept: asRawString(record.concept) ?? '',
    occurredAt: asRawString(record.occurred_at) ?? asRawString(record.occurredAt) ?? '',
    evidenceRefs: asRawStringArray(record.evidence_refs ?? record.evidenceRefs) ?? [],
    ...(asRawString(record.event_key ?? record.eventKey)
      ? { eventKey: asRawString(record.event_key ?? record.eventKey) }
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
  const goalId = (asRawString(record.goal_id) ?? asRawString(record.goalId))?.trim();
  const title = asRawString(record.title)?.trim();
  if (!goalId || !title) return undefined;
  const statusValue = asRawString(record.status)?.trim();
  const status: GoalSession['status'] =
    statusValue === 'paused' || statusValue === 'completed' ? statusValue : 'active';
  const sourceValue = asRawString(record.source)?.trim();
  const source: GoalSession['source'] =
    sourceValue === 'coach_detected' || sourceValue === 'plan_stage' ? sourceValue : 'user_explicit';
  const activities = (asRecordArray(record.activities) ?? [])
    .map(normalizeGoalActivity)
    .filter((item): item is GoalActivity => Boolean(item));
  const latestValue = record.latest_activity ?? record.latestActivity;
  const latestActivity = latestValue === null ? undefined : normalizeGoalActivity(latestValue);
  const planId = asRawString(record.plan_id) ?? asRawString(record.planId);
  const stageId = asRawString(record.stage_id) ?? asRawString(record.stageId);
  const sessionId = asRawString(record.session_id) ?? asRawString(record.sessionId);
  const lastActivityAt = asRawString(record.last_activity_at) ?? asRawString(record.lastActivityAt);
  const completedAt = asRawString(record.completed_at) ?? asRawString(record.completedAt);
  return {
    goalId,
    workspaceId: asRawString(record.workspace_id) ?? asRawString(record.workspaceId) ?? '',
    sessionId: sessionId ?? null,
    title,
    concept: asRawString(record.concept) ?? '',
    capability: asRawString(record.capability) ?? '',
    planId: planId ?? null,
    stageId: stageId ?? null,
    status,
    source,
    currentPosition: asRawString(record.current_position) ?? asRawString(record.currentPosition) ?? '',
    latestActivity,
    activities,
    activityCount: asNumber(record.activity_count ?? record.activityCount) ?? activities.length,
    evidenceCount: asNumber(record.evidence_count ?? record.evidenceCount) ?? 0,
    startedAt: asRawString(record.started_at) ?? asRawString(record.startedAt) ?? '',
    updatedAt: asRawString(record.updated_at) ?? asRawString(record.updatedAt) ?? '',
    lastActivityAt: lastActivityAt ?? null,
    completedAt: completedAt ?? null,
  };
}


export function normalizeLatestTokenUsage(value: unknown): LatestTokenUsage | undefined {
  const record = asRecord(value);
  if (!record) {
    return undefined;
  }
  const readCount = (...candidates: unknown[]): number | undefined => {
    for (const candidate of candidates) {
      const numeric = asNumber(candidate);
      if (numeric !== undefined && numeric >= 0) {
        return Math.floor(numeric);
      }
    }
    return undefined;
  };
  const promptTokens = readCount(
    record.promptTokens,
    record.prompt_tokens,
    record.inputTokens,
    record.input_tokens,
  );
  const completionTokens = readCount(
    record.completionTokens,
    record.completion_tokens,
    record.outputTokens,
    record.output_tokens,
  );
  const cachedTokens =
    readCount(
      record.cachedTokens,
      record.cached_tokens,
      record.cacheReadInputTokens,
      record.cache_read_input_tokens,
    ) ?? 0;
  const explicitTotal = readCount(record.totalTokens, record.total_tokens);
  if (
    promptTokens === undefined &&
    completionTokens === undefined &&
    explicitTotal === undefined
  ) {
    return undefined;
  }
  const totalTokens =
    explicitTotal ?? (promptTokens ?? 0) + (completionTokens ?? 0);
  if (totalTokens <= 0 && (promptTokens ?? 0) <= 0 && (completionTokens ?? 0) <= 0) {
    return undefined;
  }
  const model = asString(record.model);
  const updatedAt = asString(record.updatedAt ?? record.updated_at);
  return {
    promptTokens: promptTokens ?? 0,
    completionTokens: completionTokens ?? 0,
    cachedTokens,
    totalTokens,
    ...(model ? { model } : {}),
    ...(updatedAt ? { updatedAt } : {}),
  };
}
