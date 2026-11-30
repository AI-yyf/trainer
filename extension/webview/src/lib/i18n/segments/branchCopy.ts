/** A side question is asked on a branch of the conversation: its chrome copy, in eight languages. */

import type { ComposerLanguage } from "../../types";

export interface BranchCopy {
  /** Hover action on a message: ask a side question from this point. */
  startAction: string;
  /** The anchored message points at the branch that was opened from it. */
  marker: string;
  /** Composer line while a send will go on a branch; {excerpt} is the anchored message. */
  composerBanner: string;
  cancel: string;
  /** Shown on a branch conversation. */
  threadBanner: string;
  backToMain: string;
  historyTag: string;
}

export const BRANCH_COPY: Record<ComposerLanguage, BranchCopy> = {
  "zh-CN": {
    startAction: "从这里开一条支线",
    marker: "已分出支线",
    composerBanner: "支线：从「{excerpt}」分出，主线保持不变",
    cancel: "取消支线",
    threadBanner: "支线 · 分自主线",
    backToMain: "回到主线",
    historyTag: "支线",
  },
  "en-US": {
    startAction: "Start a side thread from here",
    marker: "Side thread opened",
    composerBanner: "Side thread from “{excerpt}” — the main line stays as it is",
    cancel: "Cancel side thread",
    threadBanner: "Side thread · branched from the main line",
    backToMain: "Back to the main line",
    historyTag: "Side thread",
  },
  "es-ES": {
    startAction: "Abrir un hilo aparte desde aquí",
    marker: "Hilo aparte abierto",
    composerBanner: "Hilo aparte desde «{excerpt}»: la línea principal no cambia",
    cancel: "Cancelar hilo aparte",
    threadBanner: "Hilo aparte · derivado de la línea principal",
    backToMain: "Volver a la línea principal",
    historyTag: "Hilo aparte",
  },
  "fr-FR": {
    startAction: "Ouvrir un fil à part d’ici",
    marker: "Fil à part ouvert",
    composerBanner: "Fil à part depuis « {excerpt} » — le fil principal reste inchangé",
    cancel: "Annuler le fil à part",
    threadBanner: "Fil à part · issu du fil principal",
    backToMain: "Revenir au fil principal",
    historyTag: "Fil à part",
  },
  "de-DE": {
    startAction: "Von hier einen Seitenfaden aufmachen",
    marker: "Seitenfaden geöffnet",
    composerBanner: "Seitenfaden von „{excerpt}“ – der Hauptfaden bleibt, wie er ist",
    cancel: "Seitenfaden verwerfen",
    threadBanner: "Seitenfaden · vom Hauptfaden abgezweigt",
    backToMain: "Zurück zum Hauptfaden",
    historyTag: "Seitenfaden",
  },
  "ja-JP": {
    startAction: "ここから脇線を立てる",
    marker: "脇線を作成済み",
    composerBanner: "脇線：「{excerpt}」から分岐。本体の会話は変わりません",
    cancel: "脇線をやめる",
    threadBanner: "脇線 · 本体から分岐",
    backToMain: "本体に戻る",
    historyTag: "脇線",
  },
  "ko-KR": {
    startAction: "여기서 가지 대화 시작",
    marker: "가지 대화 열림",
    composerBanner: "가지 대화: “{excerpt}”에서 갈라짐 — 본 대화는 그대로",
    cancel: "가지 대화 취소",
    threadBanner: "가지 대화 · 본 대화에서 갈라짐",
    backToMain: "본 대화로 돌아가기",
    historyTag: "가지 대화",
  },
  "pt-BR": {
    startAction: "Abrir um ramo daqui",
    marker: "Ramo aberto",
    composerBanner: "Ramo de “{excerpt}” — a linha principal continua como está",
    cancel: "Cancelar ramo",
    threadBanner: "Ramo · derivado da linha principal",
    backToMain: "Voltar à linha principal",
    historyTag: "Ramo",
  },
};

export function branchCopy(language: ComposerLanguage, key: keyof BranchCopy, values?: { excerpt?: string }): string {
  const template = (BRANCH_COPY[language] ?? BRANCH_COPY["en-US"])[key];
  return template.replace("{excerpt}", values?.excerpt ?? "");
}
