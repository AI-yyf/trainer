import type { CommandContext } from '../core/commandContext';
import type { CommandExecutionResult } from '../core/types';
import { mergeEvaluationResultSnapshot, mergeMemorySummarySnapshot } from '../core/workbenchData';
import { extractCardRubricPayload } from '../../../shared/src/rubricContract';
import { sidecarStatusMessage } from '../core/sidecarStatusCopy';
import { hostCommandCopy, resolveHostCommandLanguage } from './hostCommandCopy';
import { trainingHostCopy } from './trainingHostCopy';
import { getRuntimeWorkspaceId, withWorkspaceQuery } from './workspaceContext';

export function isNonCodeTrainingSubmissionPayload(payload: unknown): payload is Record<string, unknown> {
  if (!payload || typeof payload !== 'object') return false;
  const record = payload as Record<string, unknown>;
  return record.nonCodeSubmission === true && typeof record.content === 'string';
}

export async function evaluateNonCodeSubmissionCommand(
  context: CommandContext,
  record: Record<string, unknown>,
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  const content = String(record.content ?? '').trim();
  if (!content) {
    return { ok: false, message: trainingHostCopy(lang, 'noSelectionToEvaluate') };
  }
  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? hostCommandCopy(lang, 'sidecarUnavailable') };
  }
  const rubric = extractCardRubricPayload(record);
  const acceptanceCriteria = Array.isArray(record.acceptanceCriteria ?? record.acceptance_criteria)
    ? (record.acceptanceCriteria ?? record.acceptance_criteria)
    : [];
  const response = await context.sidecarClient.postJson<unknown>(
    status.port,
    '/v1/verify/evaluate',
    {
      target: 'snippet',
      session_id: context.getSessionId(),
      workspace_id: getRuntimeWorkspaceId(context),
      language_id: typeof record.languageId === 'string' && record.languageId.trim() ? record.languageId.trim() : 'markdown',
      content,
      diagnostics: [],
      evaluation_source: 'training',
      training_card_id: typeof record.cardId === 'string' ? record.cardId : undefined,
      training_card_title: typeof record.cardTitle === 'string' ? record.cardTitle : undefined,
      training_phase: typeof record.trainingPhase === 'string' ? record.trainingPhase : 'verify',
      acceptance_criteria: acceptanceCriteria,
      ...(rubric.rubricItems ? { rubric_items: rubric.rubricItems } : {}),
      ...(rubric.cardConfig ? { card_config: rubric.cardConfig } : {}),
      ...(rubric.anchorText ? { anchor_text: rubric.anchorText } : {}),
      ...(rubric.subjectFamily ? { subject_family: rubric.subjectFamily } : {}),
    },
    { timeoutMs: 75_000 },
  );
  await context.patchWorkbenchData(
    mergeEvaluationResultSnapshot(context.getHostState().bootstrap, response, getRuntimeWorkspaceId(context)),
  );
  try {
    const summary = await context.sidecarClient.getJson<unknown>(
      status.port,
      withWorkspaceQuery('/v1/learning/memory?view=summary', context),
    );
    await context.patchWorkbenchData(
      mergeMemorySummarySnapshot(context.getHostState().bootstrap, summary, getRuntimeWorkspaceId(context)),
    );
  } catch (error) {
    context.outputChannel?.appendLine?.(`[evaluation] Memory refresh skipped: ${error instanceof Error ? error.message : String(error)}`);
  }
  await context.workbench?.syncState?.();
  return { ok: true, message: trainingHostCopy(lang, 'evaluationCompleted'), data: response };
}
