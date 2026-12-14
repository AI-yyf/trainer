import * as vscode from 'vscode';

import type { ComposerLanguage } from '../../../shared/src/types';
import type { CommandContext } from './commandContext';
import { COMMAND_IDS } from './constants';

interface RecoveryActionCopy {
  manageTrust: string;
  chooseLearningFolder: string;
  addToTrainer: string;
  openTrainer: string;
  restartTrainer: string;
  configureModel: string;
}

export const COMMAND_RECOVERY_ACTION_COPY: Record<ComposerLanguage, RecoveryActionCopy> = {
  'zh-CN': {
    manageTrust: '管理工作区信任',
    chooseLearningFolder: '选择学习目录',
    addToTrainer: '加入 Trainer',
    openTrainer: '打开 Trainer',
    restartTrainer: '重启 Trainer',
    configureModel: '配置模型',
  },
  'en-US': {
    manageTrust: 'Manage Workspace Trust',
    chooseLearningFolder: 'Choose Learning Folder',
    addToTrainer: 'Add to Trainer',
    openTrainer: 'Open Trainer',
    restartTrainer: 'Restart Trainer',
    configureModel: 'Configure Model',
  },
  'es-ES': {
    manageTrust: 'Administrar confianza',
    chooseLearningFolder: 'Elegir carpeta de estudio',
    addToTrainer: 'Agregar a Trainer',
    openTrainer: 'Abrir Trainer',
    restartTrainer: 'Reiniciar Trainer',
    configureModel: 'Configurar modelo',
  },
  'fr-FR': {
    manageTrust: 'Gérer la confiance',
    chooseLearningFolder: 'Choisir le dossier d’étude',
    addToTrainer: 'Ajouter à Trainer',
    openTrainer: 'Ouvrir Trainer',
    restartTrainer: 'Redémarrer Trainer',
    configureModel: 'Configurer le modèle',
  },
  'de-DE': {
    manageTrust: 'Vertrauen verwalten',
    chooseLearningFolder: 'Lernordner wählen',
    addToTrainer: 'Zu Trainer hinzufügen',
    openTrainer: 'Trainer öffnen',
    restartTrainer: 'Trainer neu starten',
    configureModel: 'Modell einrichten',
  },
  'ja-JP': {
    manageTrust: 'ワークスペースの信頼を管理',
    chooseLearningFolder: '学習フォルダーを選択',
    addToTrainer: 'Trainer に追加',
    openTrainer: 'Trainer を開く',
    restartTrainer: 'Trainer を再起動',
    configureModel: 'モデルを設定',
  },
  'ko-KR': {
    manageTrust: '작업 공간 신뢰 관리',
    chooseLearningFolder: '학습 폴더 선택',
    addToTrainer: 'Trainer에 추가',
    openTrainer: 'Trainer 열기',
    restartTrainer: 'Trainer 다시 시작',
    configureModel: '모델 설정',
  },
  'pt-BR': {
    manageTrust: 'Gerenciar confiança',
    chooseLearningFolder: 'Escolher pasta de estudo',
    addToTrainer: 'Adicionar ao Trainer',
    openTrainer: 'Abrir Trainer',
    restartTrainer: 'Reiniciar Trainer',
    configureModel: 'Configurar modelo',
  },
};

export interface CommandRecoveryAction {
  label: string;
  commandId: string;
}

/**
 * Pick 1-Glance recovery button(s) for a palette/shortcut failure toast so the
 * learner never hits a dead-end warning when Trainer is blocked or paused.
 */
export function resolveCommandRecoveryActions(
  context: CommandContext | undefined,
  language: ComposerLanguage,
  result?: { ui?: { focusProviderApiKey?: boolean } },
): CommandRecoveryAction[] {
  const copy = COMMAND_RECOVERY_ACTION_COPY[language] ?? COMMAND_RECOVERY_ACTION_COPY['en-US'];
  if (!context) {
    return [];
  }
  if (vscode.workspace?.isTrusted === false) {
    return [{ label: copy.manageTrust, commandId: 'workbench.trust.manage' }];
  }
  if (result?.ui?.focusProviderApiKey) {
    return [{ label: copy.configureModel, commandId: COMMAND_IDS.configureProvider }];
  }
  const hostState = context.getHostState?.();
  const admissionStatus = hostState?.bootstrap?.memory?.workspace?.trainerWorkspace?.status;
  if (admissionStatus === 'root-missing' || (context.trainerWorkspace && !context.trainerWorkspace.getRoot())) {
    return [{ label: copy.chooseLearningFolder, commandId: COMMAND_IDS.chooseTrainerWorkspaceRoot }];
  }
  if (admissionStatus === 'project-found' || admissionStatus === 'browse' || admissionStatus === 'ignored') {
    return [
      { label: copy.addToTrainer, commandId: COMMAND_IDS.adoptWorkspaceProject },
      { label: copy.openTrainer, commandId: COMMAND_IDS.openWorkbench },
    ];
  }
  const sidecarLifecycle = context.sidecarManager?.getStatus?.()?.lifecycle ?? hostState?.sidecar?.lifecycle;
  if (sidecarLifecycle === 'stopped' || sidecarLifecycle === 'error' || sidecarLifecycle === 'unavailable') {
    return [{ label: copy.restartTrainer, commandId: COMMAND_IDS.restartSidecar }];
  }
  return [];
}

/**
 * Show a warning toast with 1-click contextual recovery buttons when invoked
 * from the Command Palette or a keyboard shortcut.
 */
export function showCommandFailureToastWithActions(
  message: string,
  context: CommandContext | undefined,
  language: ComposerLanguage,
  result?: { ui?: { focusProviderApiKey?: boolean } },
): void {
  const actions = resolveCommandRecoveryActions(context, language, result);
  const labels = actions.map((item) => item.label);
  const shown = vscode.window?.showWarningMessage?.(`Trainer: ${message}`, ...labels);
  if (shown && typeof shown.then === 'function' && actions.length > 0) {
    void shown.then((picked) => {
      const target = actions.find((item) => item.label === picked);
      if (target && typeof vscode.commands?.executeCommand === 'function') {
        void vscode.commands.executeCommand(target.commandId);
      }
    });
  }
}
