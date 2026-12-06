/** Copy shown while a plan or training action is still being prepared (eight languages). */

import type { ComposerLanguage } from "../../types";

/**
 * "Still working on it" copy for the three actions that mint or update state
 * before the coach can stream a reply.
 *
 * These three tables used to live inside `app/appHelpers.tsx` as local
 * `Record<ComposerLanguage, string>` records, which put them outside the i18n
 * completeness gate: a locale could be dropped or left as English and nothing
 * would notice. They are segments now, and the gate checks all eight.
 */
export const LIVE_PLAN_TASK_MINT_PENDING_COPY: Record<ComposerLanguage, string> = {
  "zh-CN": "正在按当前正式计划准备任务…",
  "en-US": "Preparing a task from the live plan…",
  "es-ES": "Preparando una tarea desde el plan en vivo…",
  "fr-FR": "Préparation d'une tâche à partir du plan actif…",
  "de-DE": "Aufgabe wird aus dem live-Plan vorbereitet…",
  "ja-JP": "正式な計画からタスクを準備しています…",
  "ko-KR": "현재 계획으로 과제를 준비하는 중…",
  "pt-BR": "Preparando uma tarefa a partir do plano ao vivo…",
};

export const LIVE_PLAN_UPDATE_PENDING_COPY: Record<ComposerLanguage, string> = {
  "zh-CN": "正在按当前正式计划更新…",
  "en-US": "Updating the live plan…",
  "es-ES": "Actualizando el plan en vivo…",
  "fr-FR": "Mise à jour du plan actif…",
  "de-DE": "Live-Plan wird aktualisiert…",
  "ja-JP": "正式な計画を更新しています…",
  "ko-KR": "현재 계획을 업데이트하는 중…",
  "pt-BR": "Atualizando o plano ao vivo…",
};

export const TRAINING_GENERATE_CARD_PENDING_COPY: Record<ComposerLanguage, string> = {
  "zh-CN": "正在生成训练卡…",
  "en-US": "Preparing a training card…",
  "es-ES": "Preparando una tarjeta de entrenamiento…",
  "fr-FR": "Préparation d'une carte d'entraînement…",
  "de-DE": "Trainingskarte wird vorbereitet…",
  "ja-JP": "トレーニングカードを準備しています…",
  "ko-KR": "훈련 카드를 준비하는 중…",
  "pt-BR": "Preparando um cartão de treino…",
};
