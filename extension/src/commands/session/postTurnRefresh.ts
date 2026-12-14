import { sanitizeErrorSurfaceText } from '../../../../shared/src/errorSurfaceSanitizer';
import type { TrainerStreamingState } from '../../../../shared/src/protocol';
import type { CommandContext } from '../../core/commandContext';
import { mergeMemorySummarySnapshot } from '../../core/workbenchData';
import { refreshHumanCentricUserState } from '../memoryCommands';
import { getRuntimeWorkspaceId } from '../workspaceContext';
import { isLibraryMutatingActivity } from './organizationHooks';
import { fetchMemorySummaryForWorkspace } from './checkpointsAndSessions';

export interface PostTurnMutationNeeds {
  refreshMemorySummary: boolean;
  refreshUserIdentity: boolean;
}

const MUTATING_LEARNING_TASK_ACTIONS = new Set<string>([
  'specify_task',
  'next_task',
  'create_review_card',
  'create_practice_card',
  'schedule_review',
  'complete_task',
  'clear_learning_state',
  'clear_plan',
  'clear_training',
  'clear_reviews',
  'archive_card',
  'skip_card',
  'forget_memory',
  'update_goal',
  'clear_goal',
]);

const MUTATING_LEARNING_TOOL_NAMES = new Set<string>([
  'save_formal_plan',
  'record_learning_note',
  'remember_personal_memory',
  'manage_personal_memory',
  'generate_training_card',
  'generate_cards',
  'clear_plan',
  'clear_training',
  'clear_reviews',
  'clear_learning_state',
]);

const PERSONAL_MEMORY_TOOL_NAMES = new Set<string>([
  'remember_personal_memory',
  'manage_personal_memory',
  'forget_memory',
  'forget_personal_memory',
]);

interface ActivityLike {
  type?: unknown;
  name?: unknown;
  tool_name?: unknown;
  tool?: unknown;
  args?: unknown;
  arguments?: unknown;
  result?: unknown;
  status?: unknown;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readActivityAction(args?: Record<string, unknown>, result?: unknown): string {
  const fromArgs = args && typeof args === 'object' ? String(args.action ?? '').trim().toLowerCase() : '';
  if (fromArgs) {
    return fromArgs;
  }
  const resultRec = asRecord(result);
  return resultRec ? String(resultRec.action ?? '').trim().toLowerCase() : '';
}

export function isLearningStateMutatingActivity(
  toolName: string,
  args?: Record<string, unknown>,
  result?: unknown,
): boolean {
  const normalized = toolName.trim();
  if (!normalized) {
    return false;
  }
  if (isLibraryMutatingActivity(normalized, args, result)) {
    return true;
  }
  if (MUTATING_LEARNING_TOOL_NAMES.has(normalized)) {
    return true;
  }
  const action = readActivityAction(args, result);
  if (
    (normalized === 'manage_learning_task' || normalized === 'learning_action') &&
    MUTATING_LEARNING_TASK_ACTIONS.has(action)
  ) {
    return true;
  }
  const rec = asRecord(result);
  if (
    rec?.card_created === true ||
    rec?.cardCreated === true ||
    rec?.plan_cleared === true ||
    rec?.planCleared === true ||
    rec?.training_cleared === true ||
    rec?.trainingCleared === true ||
    rec?.reviews_cleared === true ||
    rec?.reviewsCleared === true ||
    rec?.goal_updated === true ||
    rec?.goalUpdated === true ||
    rec?.memory_updated === true ||
    rec?.memoryUpdated === true ||
    rec?.state_changed === true ||
    rec?.stateChanged === true
  ) {
    return true;
  }
  return false;
}

export function isPersonalMemoryMutatingActivity(
  toolName: string,
  args?: Record<string, unknown>,
  result?: unknown,
): boolean {
  const normalized = toolName.trim();
  if (!normalized) {
    return false;
  }
  if (PERSONAL_MEMORY_TOOL_NAMES.has(normalized)) {
    return true;
  }
  const action = readActivityAction(args, result);
  if (
    (normalized === 'manage_learning_task' || normalized === 'learning_action') &&
    action === 'forget_memory'
  ) {
    return true;
  }
  const rec = asRecord(result);
  return (
    rec?.memory_updated === true ||
    rec?.memoryUpdated === true ||
    rec?.personal_memory_updated === true ||
    rec?.personalMemoryUpdated === true
  );
}

function collectToolItems(list: unknown, out: ActivityLike[], onlyToolParts: boolean): void {
  if (!Array.isArray(list)) {
    return;
  }
  for (const entry of list) {
    const record = asRecord(entry);
    if (!record) {
      continue;
    }
    const entryType = String(record.type ?? '').trim();
    if (onlyToolParts && entryType !== 'tool_result' && entryType !== 'tool_call') {
      continue;
    }
    out.push(record as ActivityLike);
  }
}

function latestAssistantMessageRecord(snapshot: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  const messages = snapshot?.messages;
  if (!Array.isArray(messages)) {
    return undefined;
  }
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const record = asRecord(messages[index]);
    if (record && String(record.role ?? '').trim().toLowerCase() === 'assistant') {
      return record;
    }
  }
  return undefined;
}

function extractResponseActivities(response: unknown): ActivityLike[] {
  const rec = asRecord(response);
  if (!rec) {
    return [];
  }
  const collected: ActivityLike[] = [];
  for (const list of [
    rec.agent_activity,
    rec.agentActivity,
    rec.tool_activities,
    rec.toolActivities,
    rec.tool_calls,
    rec.toolCalls,
  ]) {
    collectToolItems(list, collected, false);
  }
  const agentMeta = asRecord(rec.agent_meta) ?? asRecord(rec.agentMeta) ?? asRecord(rec.agent);
  if (agentMeta) {
    collectToolItems(agentMeta.tool_events ?? agentMeta.toolEvents, collected, true);
  }
  const reply = asRecord(rec.reply);
  const replyMeta = asRecord(reply?.metadata);
  if (replyMeta) {
    collectToolItems(replyMeta.parts, collected, true);
  }
  const latestAssistant = latestAssistantMessageRecord(asRecord(rec.snapshot));
  if (latestAssistant) {
    collectToolItems(latestAssistant.parts, collected, true);
    const assistantMeta = asRecord(latestAssistant.metadata);
    if (assistantMeta) {
      collectToolItems(assistantMeta.parts, collected, true);
    }
  }
  return collected;
}

function hasNonEmptyMemoryUpdates(record: Record<string, unknown> | undefined): boolean {
  if (!record) {
    return false;
  }
  const updates = record.memory_updates ?? record.memoryUpdates;
  return Array.isArray(updates) && updates.length > 0;
}

function responseHasMemoryUpdates(response: unknown): boolean {
  const rec = asRecord(response);
  if (!rec) {
    return false;
  }
  if (hasNonEmptyMemoryUpdates(rec)) {
    return true;
  }
  const agentMeta = asRecord(rec.agent_meta) ?? asRecord(rec.agentMeta) ?? asRecord(rec.agent);
  if (hasNonEmptyMemoryUpdates(agentMeta)) {
    return true;
  }
  const replyMeta = asRecord(asRecord(rec.reply)?.metadata);
  if (hasNonEmptyMemoryUpdates(replyMeta)) {
    return true;
  }
  const latestAssistant = latestAssistantMessageRecord(asRecord(rec.snapshot));
  return hasNonEmptyMemoryUpdates(latestAssistant) || hasNonEmptyMemoryUpdates(asRecord(latestAssistant?.metadata));
}

export function detectPostTurnMutationNeeds(
  activities?: ReadonlyArray<ActivityLike> | TrainerStreamingState['agentActivity'],
  response?: unknown,
): PostTurnMutationNeeds {
  const allActivities: ActivityLike[] = [
    ...(Array.isArray(activities) ? activities : []),
    ...extractResponseActivities(response),
  ];
  let refreshMemorySummary = false;
  let refreshUserIdentity = responseHasMemoryUpdates(response);

  for (const item of allActivities) {
    if (item.status === 'failed' || item.status === 'skipped') {
      continue;
    }
    const resultRec = asRecord(item.result);
    if (resultRec?.ok === false) {
      continue;
    }
    const name = String(item.name ?? item.tool_name ?? item.tool ?? '').trim();
    if (!name) {
      continue;
    }
    const args = asRecord(item.args ?? item.arguments);
    if (isLearningStateMutatingActivity(name, args, item.result)) {
      refreshMemorySummary = true;
    }
    if (isPersonalMemoryMutatingActivity(name, args, item.result)) {
      refreshUserIdentity = true;
      refreshMemorySummary = true;
    }
  }

  return { refreshMemorySummary, refreshUserIdentity };
}

export async function refreshStateAfterCoachTurn(
  context: CommandContext,
  options: {
    activities?: ReadonlyArray<ActivityLike> | TrainerStreamingState['agentActivity'];
    response?: unknown;
    port?: number;
    isStillCurrent: () => boolean;
  },
): Promise<boolean> {
  const needs = detectPostTurnMutationNeeds(options.activities, options.response);
  if (!needs.refreshMemorySummary && !needs.refreshUserIdentity) {
    return false;
  }
  if (!options.isStillCurrent()) {
    return false;
  }

  const runtimeWorkspaceId = getRuntimeWorkspaceId(context);
  let refreshed = false;

  if (needs.refreshMemorySummary) {
    try {
      const summary = await fetchMemorySummaryForWorkspace(
        context,
        runtimeWorkspaceId,
        context.getSessionId(),
      );
      if (!options.isStillCurrent()) {
        return false;
      }
      await context.patchWorkbenchData(
        mergeMemorySummarySnapshot(
          context.getHostState().bootstrap,
          summary,
          runtimeWorkspaceId,
        ),
      );
      refreshed = true;
    } catch (error) {
      context.outputChannel?.appendLine(
        `[trainer] post-agent state refresh failed: ${sanitizeErrorSurfaceText(error)}`,
      );
    }
  }

  if (needs.refreshUserIdentity && options.isStillCurrent()) {
    const port = options.port ?? context.sidecarManager.getStatus().port;
    if (port) {
      try {
        await refreshHumanCentricUserState(context, port);
        refreshed = true;
      } catch (error) {
        context.outputChannel?.appendLine(
          `[trainer] post-agent identity refresh failed: ${sanitizeErrorSurfaceText(error)}`,
        );
      }
    }
  }

  if (refreshed && options.isStillCurrent()) {
    await context.workbench.syncState();
  }
  return refreshed;
}
