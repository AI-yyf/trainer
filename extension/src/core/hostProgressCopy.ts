import type { ComposerLanguage } from '../../../shared/src/types';
import { COMMAND_IDS } from './constants';

type ProgressKey =
  | 'generatePlan'
  | 'uploadResource'
  | 'saveResearchBrief'
  | 'evaluateCurrentFile'
  | 'evaluateSelection'
  | 'trainingGenerateCard'
  | 'trainingFlashcardAnswer';

export const HOST_PROGRESS_COPY: Record<ComposerLanguage, Record<ProgressKey, string>> = {
  'zh-CN': {
    generatePlan: 'Trainer 正在拟定学习计划…',
    uploadResource: 'Trainer 正在导入学习资料…',
    saveResearchBrief: 'Trainer 正在整理研究简报…',
    evaluateCurrentFile: 'Trainer 正在校验当前文件…',
    evaluateSelection: 'Trainer 正在评估所选代码…',
    trainingGenerateCard: 'Trainer 正在生成练习卡…',
    trainingFlashcardAnswer: 'Trainer 正在评估回答…',
  },
  'en-US': {
    generatePlan: 'Trainer is drafting your plan…',
    uploadResource: 'Trainer is importing resources…',
    saveResearchBrief: 'Trainer is preparing the research brief…',
    evaluateCurrentFile: 'Trainer is evaluating the current file…',
    evaluateSelection: 'Trainer is evaluating the selection…',
    trainingGenerateCard: 'Trainer is generating a training card…',
    trainingFlashcardAnswer: 'Trainer is evaluating the answer…',
  },
  'es-ES': {
    generatePlan: 'Trainer está preparando tu plan…',
    uploadResource: 'Trainer está importando recursos…',
    saveResearchBrief: 'Trainer está preparando el informe de investigación…',
    evaluateCurrentFile: 'Trainer está evaluando el archivo actual…',
    evaluateSelection: 'Trainer está evaluando la selección…',
    trainingGenerateCard: 'Trainer está generando una tarjeta de práctica…',
    trainingFlashcardAnswer: 'Trainer está evaluando tu respuesta…',
  },
  'fr-FR': {
    generatePlan: 'Trainer prépare votre plan…',
    uploadResource: 'Trainer importe les ressources…',
    saveResearchBrief: 'Trainer prépare la synthèse de recherche…',
    evaluateCurrentFile: 'Trainer évalue le fichier actuel…',
    evaluateSelection: 'Trainer évalue la sélection…',
    trainingGenerateCard: 'Trainer génère une carte d’exercice…',
    trainingFlashcardAnswer: 'Trainer évalue votre réponse…',
  },
  'de-DE': {
    generatePlan: 'Trainer entwirft deinen Plan…',
    uploadResource: 'Trainer importiert Materialien…',
    saveResearchBrief: 'Trainer erstellt die Recherchezusammenfassung…',
    evaluateCurrentFile: 'Trainer prüft die aktuelle Datei…',
    evaluateSelection: 'Trainer prüft die Auswahl…',
    trainingGenerateCard: 'Trainer erstellt eine Übungskarte…',
    trainingFlashcardAnswer: 'Trainer bewertet die Antwort…',
  },
  'ja-JP': {
    generatePlan: 'Trainer が学習プランを作成しています…',
    uploadResource: 'Trainer が資料を取り込んでいます…',
    saveResearchBrief: 'Trainer がリサーチブリーフを作成しています…',
    evaluateCurrentFile: 'Trainer が現在のファイルを検証しています…',
    evaluateSelection: 'Trainer が選択範囲を評価しています…',
    trainingGenerateCard: 'Trainer が練習カードを作成しています…',
    trainingFlashcardAnswer: 'Trainer が回答を評価しています…',
  },
  'ko-KR': {
    generatePlan: 'Trainer가 학습 계획을 작성하고 있습니다…',
    uploadResource: 'Trainer가 자료를 가져오고 있습니다…',
    saveResearchBrief: 'Trainer가 리서치 브리프를 준비하고 있습니다…',
    evaluateCurrentFile: 'Trainer가 현재 파일을 검증하고 있습니다…',
    evaluateSelection: 'Trainer가 선택 영역을 평가하고 있습니다…',
    trainingGenerateCard: 'Trainer가 연습 카드를 만들고 있습니다…',
    trainingFlashcardAnswer: 'Trainer가 답변을 평가하고 있습니다…',
  },
  'pt-BR': {
    generatePlan: 'O Trainer está elaborando seu plano…',
    uploadResource: 'O Trainer está importando recursos…',
    saveResearchBrief: 'O Trainer está preparando o resumo de pesquisa…',
    evaluateCurrentFile: 'O Trainer está avaliando o arquivo atual…',
    evaluateSelection: 'O Trainer está avaliando a seleção…',
    trainingGenerateCard: 'O Trainer está gerando um cartão de prática…',
    trainingFlashcardAnswer: 'O Trainer está avaliando a resposta…',
  },
};

const COMMAND_TO_PROGRESS_KEY: Record<string, ProgressKey> = {
  [COMMAND_IDS.generatePlan]: 'generatePlan',
  [COMMAND_IDS.uploadResource]: 'uploadResource',
  [COMMAND_IDS.saveResearchBrief]: 'saveResearchBrief',
  [COMMAND_IDS.evaluateCurrentFile]: 'evaluateCurrentFile',
  [COMMAND_IDS.evaluateSelection]: 'evaluateSelection',
  [COMMAND_IDS.trainingGenerateCard]: 'trainingGenerateCard',
  [COMMAND_IDS.trainingFlashcardAnswer]: 'trainingFlashcardAnswer',
};

export function resolveCommandProgressTitle(
  commandId: string,
  language: ComposerLanguage,
): string | undefined {
  const key = COMMAND_TO_PROGRESS_KEY[commandId];
  if (!key) {
    return undefined;
  }
  const table = HOST_PROGRESS_COPY[language] ?? HOST_PROGRESS_COPY['en-US'];
  return table[key];
}

export type CheckpointNoticeKind = 'noSession' | 'none' | 'unavailable' | 'invalid';

export const CHECKPOINT_NOTICE_COPY: Record<ComposerLanguage, Record<CheckpointNoticeKind, string>> = {
  'zh-CN': {
    noSession: '当前还没有可恢复的教练对话。',
    none: '这段对话还没有已保存的教练检查点。',
    unavailable: '暂时无法读取已保存的教练进度，请稍后再试。',
    invalid: '找到了已保存的教练进度，但无法安全打开。',
  },
  'en-US': {
    noSession: 'There is no Coach conversation to restore yet.',
    none: 'There is no saved Coach checkpoint for this conversation yet.',
    unavailable: 'Trainer cannot reach saved Coach progress right now. Try again in a moment.',
    invalid: 'Trainer found saved Coach progress, but it cannot be opened safely.',
  },
  'es-ES': {
    noSession: 'Todavía no hay ninguna conversación con el Coach para restaurar.',
    none: 'Todavía no hay ningún punto guardado del Coach para esta conversación.',
    unavailable: 'Trainer no puede acceder al progreso guardado ahora mismo. Inténtalo en un momento.',
    invalid: 'Trainer encontró progreso guardado del Coach, pero no se puede abrir de forma segura.',
  },
  'fr-FR': {
    noSession: 'Aucune conversation avec le Coach n’est encore disponible à restaurer.',
    none: 'Aucun point d’étape enregistré du Coach n’existe encore pour cette conversation.',
    unavailable: 'Trainer ne peut pas accéder à la progression enregistrée pour le moment. Réessayez bientôt.',
    invalid: 'Trainer a trouvé une progression enregistrée, mais elle ne peut pas être ouverte en toute sécurité.',
  },
  'de-DE': {
    noSession: 'Es gibt noch keine Coach-Unterhaltung zum Wiederherstellen.',
    none: 'Für diese Unterhaltung gibt es noch keinen gespeicherten Coach-Zwischenstand.',
    unavailable: 'Trainer kann den gespeicherten Fortschritt gerade nicht erreichen. Versuch es gleich erneut.',
    invalid: 'Trainer hat gespeicherten Coach-Fortschritt gefunden, kann ihn aber nicht sicher öffnen.',
  },
  'ja-JP': {
    noSession: '復元できるコーチ会話はまだありません。',
    none: 'この会話には保存済みのコーチチェックポイントがまだありません。',
    unavailable: '保存されたコーチの進捗に今アクセスできません。少し待ってから再試行してください。',
    invalid: '保存されたコーチの進捗が見つかりましたが、安全に開けませんでした。',
  },
  'ko-KR': {
    noSession: '아직 복원할 코치 대화가 없습니다.',
    none: '이 대화에는 저장된 코치 체크포인트가 아직 없습니다.',
    unavailable: '지금은 저장된 코치 진행 상황에 접근할 수 없습니다. 잠시 후 다시 시도하세요.',
    invalid: '저장된 코치 진행 상황을 찾았지만 안전하게 열 수 없습니다.',
  },
  'pt-BR': {
    noSession: 'Ainda não há uma conversa com o Coach para restaurar.',
    none: 'Ainda não há um ponto salvo do Coach para esta conversa.',
    unavailable: 'O Trainer não consegue acessar o progresso salvo agora. Tente novamente em instantes.',
    invalid: 'O Trainer encontrou progresso salvo do Coach, mas não pode abri-lo com segurança.',
  },
};

export function checkpointNoticeCopy(
  kind: CheckpointNoticeKind,
  language: ComposerLanguage,
): string {
  const table = CHECKPOINT_NOTICE_COPY[language] ?? CHECKPOINT_NOTICE_COPY['en-US'];
  return table[kind];
}

export const SIDECAR_PORT_FALLBACK_COPY: Record<ComposerLanguage, (port: number) => string> = {
  'zh-CN': (port) => `Trainer：你配置的端口 ${port} 已被占用，本地服务已自动改用托管端口启动。`,
  'en-US': (port) => `Trainer: port ${port} is already in use, so the local engine started on a managed port instead.`,
  'es-ES': (port) => `Trainer: el puerto ${port} ya está en uso, así que el motor local se inició en un puerto gestionado.`,
  'fr-FR': (port) => `Trainer : le port ${port} est déjà utilisé ; le moteur local a démarré sur un port géré.`,
  'de-DE': (port) => `Trainer: Port ${port} ist bereits belegt, daher wurde die lokale Engine auf einem verwalteten Port gestartet.`,
  'ja-JP': (port) => `Trainer: ポート ${port} は使用中のため、ローカルエンジンを管理ポートで起動しました。`,
  'ko-KR': (port) => `Trainer: 포트 ${port}이(가) 이미 사용 중이므로 로컬 엔진을 관리 포트에서 시작했습니다.`,
  'pt-BR': (port) => `Trainer: a porta ${port} já está em uso, então o mecanismo local foi iniciado em uma porta gerenciada.`,
};

export function sidecarPortFallbackMessage(port: number, language: ComposerLanguage): string {
  const formatter = SIDECAR_PORT_FALLBACK_COPY[language] ?? SIDECAR_PORT_FALLBACK_COPY['en-US'];
  return formatter(port);
}
