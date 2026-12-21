import { sanitizeErrorSurfaceText } from '../../../shared/src/errorSurfaceSanitizer';
import type { ComposerLanguage } from '../../../shared/src/types';
import type { CommandContext } from '../core/commandContext';
import { COMMAND_IDS } from '../core/constants';
import { sidecarStatusMessage } from '../core/sidecarStatusCopy';
import type { CommandExecutionResult } from '../core/types';
import { mergeMemorySummarySnapshot, mergeSessionStartSnapshot } from '../core/workbenchData';
import { hostCommandCopy, resolveHostCommandLanguage } from './hostCommandCopy';
import { fetchMemorySummaryForWorkspace } from './session/checkpointsAndSessions';
import {
  captureRuntimeIdentity,
  getRuntimeWorkspaceId,
  runtimeIdentityChanged,
} from './workspaceContext';

interface LearningClearCopy {
  trustRequired: string;
  planCleared: string;
  stageRemoved: string;
  trainingReset: string;
  reviewsCleared: string;
  actionFailed: string;
}

export const LEARNING_CLEAR_COPY: Record<ComposerLanguage, LearningClearCopy> = {
  'zh-CN': {
    trustRequired: '请先信任当前工作区，再清理学习计划或练习记录。',
    planCleared: '已清理当前学习计划。',
    stageRemoved: '已移除选中的计划阶段。',
    trainingReset: '已清理当前练习内容。',
    reviewsCleared: '已清空待复习队列。',
    actionFailed: '清理未能完成，请稍后重试。',
  },
  'en-US': {
    trustRequired: 'Trust this workspace before clearing your study plan or practice items.',
    planCleared: 'Cleared the current study plan.',
    stageRemoved: 'Removed the selected plan stage.',
    trainingReset: 'Cleared the current practice items.',
    reviewsCleared: 'Cleared the due review queue.',
    actionFailed: 'Could not complete the cleanup. Please try again.',
  },
  'es-ES': {
    trustRequired: 'Confía en este espacio de trabajo antes de limpiar tu plan o prácticas.',
    planCleared: 'Se limpió el plan de estudio actual.',
    stageRemoved: 'Se eliminó la etapa seleccionada del plan.',
    trainingReset: 'Se limpiaron las prácticas actuales.',
    reviewsCleared: 'Se vació la cola de repasos pendientes.',
    actionFailed: 'No se pudo completar la limpieza. Inténtalo de nuevo.',
  },
  'fr-FR': {
    trustRequired: 'Approuvez cet espace de travail avant de réinitialiser le plan ou les exercices.',
    planCleared: 'Le plan d’étude actuel a été effacé.',
    stageRemoved: 'L’étape sélectionnée du plan a été supprimée.',
    trainingReset: 'Les exercices actuels ont été effacés.',
    reviewsCleared: 'La file de révision a été vidée.',
    actionFailed: 'Impossible de terminer le nettoyage. Veuillez réessayer.',
  },
  'de-DE': {
    trustRequired: 'Vertraue diesem Arbeitsbereich, bevor du Lernplan oder Übungen zurücksetzt.',
    planCleared: 'Aktueller Lernplan wurde geleert.',
    stageRemoved: 'Ausgewählte Planstufe wurde entfernt.',
    trainingReset: 'Aktuelle Übungen wurden geleert.',
    reviewsCleared: 'Fällige Wiederholungen wurden geleert.',
    actionFailed: 'Bereinigung konnte nicht abgeschlossen werden. Bitte erneut versuchen.',
  },
  'ja-JP': {
    trustRequired: '学習計画や練習内容をクリアする前に、このワークスペースを信頼してください。',
    planCleared: '現在の学習計画をクリアしました。',
    stageRemoved: '選択した計画ステージを削除しました。',
    trainingReset: '現在の練習内容をクリアしました。',
    reviewsCleared: '復習待ちキューをクリアしました。',
    actionFailed: 'クリアを完了できませんでした。もう一度お試しください。',
  },
  'ko-KR': {
    trustRequired: '학습 계획이나 연습 항목을 정리하기 전에 이 작업 공간을 신뢰하세요.',
    planCleared: '현재 학습 계획을 정리했습니다.',
    stageRemoved: '선택한 계획 단계를 제거했습니다.',
    trainingReset: '현재 연습 항목을 정리했습니다.',
    reviewsCleared: '복습 대기열을 비웠습니다.',
    actionFailed: '정리를 완료하지 못했습니다. 잠시 후 다시 시도하세요.',
  },
  'pt-BR': {
    trustRequired: 'Confie neste espaço de trabalho antes de limpar o plano ou as práticas.',
    planCleared: 'O plano de estudo atual foi limpo.',
    stageRemoved: 'A etapa selecionada do plano foi removida.',
    trainingReset: 'Os itens de prática atuais foram limpos.',
    reviewsCleared: 'A fila de revisões pendentes foi limpa.',
    actionFailed: 'Não foi possível concluir a limpeza. Tente novamente.',
  },
};

function clearCopy(language: ComposerLanguage, key: keyof LearningClearCopy): string {
  return (LEARNING_CLEAR_COPY[language] ?? LEARNING_CLEAR_COPY['en-US'])[key];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readOptionalString(record: Record<string, unknown> | undefined, ...keys: string[]): string | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const raw = record[key];
    if (typeof raw === 'string' && raw.trim()) {
      return raw.trim();
    }
  }
  return undefined;
}

async function applyPostClearRefresh(
  context: CommandContext,
  port: number,
  workspaceId: string,
  response: unknown,
  identity: ReturnType<typeof captureRuntimeIdentity>,
): Promise<void> {
  if (runtimeIdentityChanged(context, identity)) {
    return;
  }
  const rec = asRecord(response);
  const snapshot = asRecord(rec?.snapshot);
  if (snapshot) {
    await context.patchWorkbenchData(
      mergeSessionStartSnapshot(context.getHostState().bootstrap, { snapshot }, workspaceId),
    );
  }
  try {
    const summary = await fetchMemorySummaryForWorkspace(context, workspaceId, context.getSessionId());
    if (runtimeIdentityChanged(context, identity)) {
      return;
    }
    await context.patchWorkbenchData(
      mergeMemorySummarySnapshot(context.getHostState().bootstrap, summary, workspaceId),
    );
  } catch (error) {
    context.outputChannel?.appendLine(
      `[learning] post-clear summary refresh skipped: ${sanitizeErrorSurfaceText(error)}`,
    );
  }
  if (!runtimeIdentityChanged(context, identity)) {
    await context.workbench.syncState();
  }
}

async function runLearningClearRoute(
  context: CommandContext,
  options: {
    route: string;
    body: Record<string, unknown>;
    fallbackSuccessKey: keyof LearningClearCopy;
  },
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  if (!(await context.trustGuard.ensureTrusted('clear Trainer learning state'))) {
    return { ok: false, message: clearCopy(lang, 'trustRequired') };
  }
  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return {
      ok: false,
      message: sidecarStatusMessage(status, lang) ?? hostCommandCopy(lang, 'sidecarUnavailable'),
    };
  }
  const workspaceId = getRuntimeWorkspaceId(context);
  const sessionId = context.getSessionId();
  const identity = captureRuntimeIdentity(context);
  try {
    const response = await context.sidecarClient.postJson<Record<string, unknown>>(
      status.port,
      options.route,
      {
        workspace_id: workspaceId,
        ...(sessionId ? { session_id: sessionId } : {}),
        response_language: lang,
        ...options.body,
      },
    );
    await applyPostClearRefresh(context, status.port, workspaceId, response, identity);
    const serverSummary =
      lang === 'zh-CN' || lang === 'en-US'
        ? readOptionalString(asRecord(response), 'summary')
        : undefined;
    return {
      ok: true,
      message: serverSummary ?? clearCopy(lang, options.fallbackSuccessKey),
      data: response,
    };
  } catch (error) {
    const safe = sanitizeErrorSurfaceText(error).trim();
    return {
      ok: false,
      message: safe || clearCopy(lang, 'actionFailed'),
    };
  }
}

export async function clearPlanCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const rec = asRecord(payload);
  const reason = readOptionalString(rec, 'reason');
  const stageId = readOptionalString(rec, 'stageId', 'stage_id');
  return runLearningClearRoute(context, {
    route: '/v1/learning/plan/action',
    body: {
      op: 'clear',
      ...(reason ? { reason } : {}),
      ...(stageId ? { stage_id: stageId } : {}),
    },
    fallbackSuccessKey: stageId ? 'stageRemoved' : 'planCleared',
  });
}

export async function resetTrainingCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const rec = asRecord(payload);
  const reason = readOptionalString(rec, 'reason');
  const includeReviews =
    typeof rec?.includeReviews === 'boolean'
      ? rec.includeReviews
      : typeof rec?.include_reviews === 'boolean'
        ? rec.include_reviews
        : undefined;
  return runLearningClearRoute(context, {
    route: '/v1/learning/training/cards',
    body: {
      op: 'reset',
      ...(reason ? { reason } : {}),
      ...(includeReviews !== undefined ? { include_reviews: includeReviews } : {}),
    },
    fallbackSuccessKey: 'trainingReset',
  });
}

export async function clearReviewsCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const rec = asRecord(payload);
  const reason = readOptionalString(rec, 'reason');
  return runLearningClearRoute(context, {
    route: '/v1/learning/training/cards',
    body: {
      op: 'clear_reviews',
      ...(reason ? { reason } : {}),
    },
    fallbackSuccessKey: 'reviewsCleared',
  });
}

export function buildLearningClearRegistrations() {
  return [
    { commandId: COMMAND_IDS.clearPlan, register: (ctx: CommandContext, payload?: unknown) => clearPlanCommand(ctx, payload) },
    { commandId: COMMAND_IDS.resetTraining, register: (ctx: CommandContext, payload?: unknown) => resetTrainingCommand(ctx, payload) },
    { commandId: COMMAND_IDS.clearReviews, register: (ctx: CommandContext, payload?: unknown) => clearReviewsCommand(ctx, payload) },
  ];
}
