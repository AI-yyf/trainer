import { sanitizeErrorSurfaceText } from '../../../shared/src/errorSurfaceSanitizer';
import type { CommandContext } from '../core/commandContext';
import type { CommandExecutionResult } from '../core/types';
import { normalizeGoalSession } from '../core/workbenchData';
import { getRuntimeWorkspaceId } from './workspaceContext';
import { hostCommandCopy, resolveHostCommandLanguage } from './hostCommandCopy';
import { sidecarStatusMessage } from '../core/sidecarStatusCopy';
import { trainingHostCopy } from './trainingHostCopy';

type GoalAction = 'start' | 'pause' | 'resume' | 'complete';

type GoalControlPayload = {
  action?: unknown;
  title?: unknown;
  goalId?: unknown;
};

const GOAL_ACTIONS = new Set<GoalAction>(['start', 'pause', 'resume', 'complete']);

export async function goalControlCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  if (!(await context.trustGuard.ensureTrusted('control the Trainer learning goal'))) {
    return { ok: false, message: trainingHostCopy(lang, 'trustRequiredControlGoal') };
  }
  const input = (payload && typeof payload === 'object' ? payload : {}) as GoalControlPayload;
  const action = String(input.action ?? '').trim().toLowerCase();
  if (!GOAL_ACTIONS.has(action as GoalAction)) {
    return { ok: false, message: trainingHostCopy(lang, 'goalActionRequired') };
  }
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (action === 'start' && !title) {
    return { ok: false, message: trainingHostCopy(lang, 'goalTitleRequired') };
  }
  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? hostCommandCopy(lang, 'sidecarUnavailable') };
  }
  try {
    const result = await context.sidecarClient.postJson<{ goal?: unknown }>(
      status.port,
      '/v1/learning/goal/action',
      {
        session_id: context.getSessionId(),
        workspace_id: getRuntimeWorkspaceId(context),
        action,
        ...(title ? { title } : {}),
        ...(typeof input.goalId === 'string' && input.goalId.trim()
          ? { goal_id: input.goalId.trim() }
          : {}),
      },
    );
    await context.patchWorkbenchData({ goal: normalizeGoalSession(result.goal) });
    await context.workbench?.syncState?.();
    return { ok: true, message: '', data: result };
  } catch (error) {
    return {
      ok: false,
      message: sanitizeErrorSurfaceText(error).trim() || hostCommandCopy(lang, 'actionFailed'),
    };
  }
}
