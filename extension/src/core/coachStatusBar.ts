import * as vscode from 'vscode';

import { isComposerLanguage, type ComposerLanguage } from '../../../shared/src/types';

import { getWebviewPreferredLanguage } from '../commands/hostLanguageState';
import { COMMAND_IDS } from './constants';
import type { BootstrapData } from './types';

/**
 * What the status bar may say about the coach: nothing, unless a practice is
 * waiting to be verified or reviews are due.
 */
type CoachStatusBarState = {
  awaitingVerification: boolean;
  dueReviews: number;
};

export function deriveCoachStatusBar(bootstrap: BootstrapData | undefined): CoachStatusBarState {
  const selected = bootstrap?.workspaceTrainingState?.activeTrainingCardRouting?.selectedCard;
  return {
    // The card the learner is on has reached its verify step: the coach is
    // waiting for the learner's change to be checked.
    awaitingVerification: selected?.learningPhase === 'verify',
    dueReviews: bootstrap?.memory?.dueReviews?.length ?? 0,
  };
}

/** Status bar copy in the workspace's response language (eight languages). */
export const COACH_STATUS_BAR_COPY = {
  "zh-CN": {
    verify: '待验证',
    reviews: (n: number) => `${n} 项待复习`,
    tooltipVerify: '有一个练习在等待验证。点击校验当前文件。',
    tooltipReviews: '有到期复习。点击打开复习队列。',
    tooltipBoth: '有一个练习在等待验证，也有到期复习。点击先校验当前文件。',
  },
  "en-US": {
    verify: 'verify',
    reviews: (n: number) => `${n} due`,
    tooltipVerify: 'A practice is waiting to be verified. Click to verify the current file.',
    tooltipReviews: 'Reviews are due. Click to open the review queue.',
    tooltipBoth: 'A practice is waiting to be verified and reviews are due. Click to verify the current file first.',
  },
  "es-ES": {
    verify: 'por verificar',
    reviews: (n: number) => `${n} repaso${n === 1 ? '' : 's'} pendiente${n === 1 ? '' : 's'}`,
    tooltipVerify: 'Una práctica espera verificación. Haz clic para verificar el archivo actual.',
    tooltipReviews: 'Hay repasos vencidos. Haz clic para abrir la cola de repaso.',
    tooltipBoth: 'Una práctica espera verificación y hay repasos vencidos. Haz clic para verificar primero el archivo actual.',
  },
  "fr-FR": {
    verify: 'à vérifier',
    reviews: (n: number) => `${n} révision${n === 1 ? '' : 's'} due${n === 1 ? '' : 's'}`,
    tooltipVerify: 'Un exercice attend sa vérification. Cliquez pour vérifier le fichier actuel.',
    tooltipReviews: 'Des révisions sont à faire. Cliquez pour ouvrir la file de révision.',
    tooltipBoth: 'Un exercice attend sa vérification et des révisions sont à faire. Cliquez pour vérifier d’abord le fichier actuel.',
  },
  "de-DE": {
    verify: 'zu prüfen',
    reviews: (n: number) => `${n} fällige Wiederholung${n === 1 ? '' : 'en'}`,
    tooltipVerify: 'Eine Übung wartet auf die Prüfung. Klicken, um die aktuelle Datei zu prüfen.',
    tooltipReviews: 'Wiederholungen sind fällig. Klicken, um die Wiederholungswarteschlange zu öffnen.',
    tooltipBoth: 'Eine Übung wartet auf die Prüfung und Wiederholungen sind fällig. Zuerst die aktuelle Datei prüfen.',
  },
  "ja-JP": {
    verify: '要確認',
    reviews: (n: number) => `復習 ${n} 件`,
    tooltipVerify: '演習の検証待ちがあります。クリックして現在のファイルを検証します。',
    tooltipReviews: '期限の来た復習があります。クリックして復習キューを開きます。',
    tooltipBoth: '演習の検証待ちと期限の来た復習があります。まず現在のファイルを検証します。',
  },
  "ko-KR": {
    verify: '확인 필요',
    reviews: (n: number) => `복습 ${n}건`,
    tooltipVerify: '검증을 기다리는 연습이 있습니다. 클릭하여 현재 파일을 검증하세요.',
    tooltipReviews: '기한이 된 복습이 있습니다. 클릭하여 복습 대기열을 여세요.',
    tooltipBoth: '검증을 기다리는 연습과 기한이 된 복습이 있습니다. 먼저 현재 파일을 검증하세요.',
  },
  "pt-BR": {
    verify: 'a verificar',
    reviews: (n: number) => `${n} revis${n === 1 ? 'ão pendente' : 'ões pendentes'}`,
    tooltipVerify: 'Um exercício aguarda verificação. Clique para verificar o arquivo atual.',
    tooltipReviews: 'Há revisões vencidas. Clique para abrir a fila de revisão.',
    tooltipBoth: 'Um exercício aguarda verificação e há revisões vencidas. Clique para verificar primeiro o arquivo atual.',
  },
} as const;

/** Quiet by default; one line appears only while there is something to do. */
export class CoachStatusBar {
  private readonly item: vscode.StatusBarItem;

  constructor() {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 10);
    this.item.show();
    this.set(0, false, 'en-US');
  }

  /** Returns the state shown, so a caller can act on a click. */
  set(dueReviews: number, awaitingVerification: boolean, language: ComposerLanguage): CoachStatusBarState {
    const state = { awaitingVerification, dueReviews };
    if (!awaitingVerification && dueReviews === 0) {
      this.hide();
      return state;
    }
    const copy = COACH_STATUS_BAR_COPY[language] ?? COACH_STATUS_BAR_COPY['en-US'];
    this.item.show();
    // A click goes straight to the thing asked for: the controlled check of
    // the file the learner is editing, or the review queue.
    this.item.command = awaitingVerification ? COMMAND_IDS.evaluateCurrentFile : COMMAND_IDS.openReviewQueue;
    const parts: string[] = [];
    if (awaitingVerification) parts.push(copy.verify);
    if (dueReviews > 0) parts.push(copy.reviews(dueReviews));
    this.item.text = `$(book) Trainer: ${parts.join(' · ')}`;
    this.item.tooltip =
      awaitingVerification && dueReviews > 0
        ? copy.tooltipBoth
        : awaitingVerification
          ? copy.tooltipVerify
          : copy.tooltipReviews;
    return state;
  }

  private hide(): void {
    this.item.command = undefined;
    this.item.tooltip = undefined;
    this.item.text = '';
    this.item.hide();
  }

  refresh(bootstrap: BootstrapData | undefined): CoachStatusBarState {
    const state = deriveCoachStatusBar(bootstrap);
    const responseLanguage = bootstrap?.memory?.workspace?.responseLanguage;
    const language: ComposerLanguage = isComposerLanguage(responseLanguage)
      ? responseLanguage
      : getWebviewPreferredLanguage() ?? 'en-US';
    return this.set(state.dueReviews, state.awaitingVerification, language);
  }

  dispose(): void {
    this.item.dispose();
  }
}
