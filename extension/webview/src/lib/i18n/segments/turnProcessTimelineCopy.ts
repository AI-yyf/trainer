import type { ComposerLanguage } from "../../types";

export interface TurnProcessTimelineCopy {
  workingStep: string;
  workingNow: string;
  completedSteps: string;
  completedActions: string;
  thoughtShort: string;
  readFiles: string;
  verifiedOk: string;
  needsRetry: string;
  stepLabel: string;
  expandTimeline: string;
  collapseTimeline: string;
  expandDetail: string;
  collapseDetail: string;
  runningLabel: string;
  stopReasonPrefix: string;
}

export const TURN_PROCESS_TIMELINE_COPY: Record<ComposerLanguage, TurnProcessTimelineCopy> = {
  "zh-CN": {
    workingStep: "正在执行第 {n} 步…",
    workingNow: "正在处理…",
    completedSteps: "已完成 {n} 步",
    completedActions: "已完成 {n} 项操作",
    thoughtShort: "思考 {t}",
    readFiles: "查阅 {n} 个文件",
    verifiedOk: "验证通过",
    needsRetry: "{n} 步需重试",
    stepLabel: "步骤 {n}",
    expandTimeline: "展开执行过程",
    collapseTimeline: "收起执行过程",
    expandDetail: "查看此步内容",
    collapseDetail: "收起此步内容",
    runningLabel: "进行中",
    stopReasonPrefix: "结束原因：{reason}",
  },
  "en-US": {
    workingStep: "Working on step {n}…",
    workingNow: "Working…",
    completedSteps: "Completed {n} step{s}",
    completedActions: "Completed {n} action{s}",
    thoughtShort: "Thought {t}",
    readFiles: "Read {n} file{s}",
    verifiedOk: "Verified",
    needsRetry: "{n} need{s} retry",
    stepLabel: "Step {n}",
    expandTimeline: "Show process",
    collapseTimeline: "Hide process",
    expandDetail: "Inspect step output",
    collapseDetail: "Hide step output",
    runningLabel: "Running",
    stopReasonPrefix: "Stopped: {reason}",
  },
  "es-ES": {
    workingStep: "Ejecutando paso {n}…",
    workingNow: "Trabajando…",
    completedSteps: "{n} paso{s} completado{s}",
    completedActions: "{n} acción{es} completada{s}",
    thoughtShort: "Pensó {t}",
    readFiles: "{n} archivo{s} leído{s}",
    verifiedOk: "Verificado",
    needsRetry: "{n} requiere{n2} reintento",
    stepLabel: "Paso {n}",
    expandTimeline: "Mostrar proceso",
    collapseTimeline: "Ocultar proceso",
    expandDetail: "Ver contenido del paso",
    collapseDetail: "Ocultar contenido del paso",
    runningLabel: "En curso",
    stopReasonPrefix: "Motivo: {reason}",
  },
  "fr-FR": {
    workingStep: "Étape {n} en cours…",
    workingNow: "Traitement…",
    completedSteps: "{n} étape{s} terminée{s}",
    completedActions: "{n} action{s} terminée{s}",
    thoughtShort: "Réflexion {t}",
    readFiles: "{n} fichier{s} lu{s}",
    verifiedOk: "Vérifié",
    needsRetry: "{n} à retenter",
    stepLabel: "Étape {n}",
    expandTimeline: "Afficher le processus",
    collapseTimeline: "Masquer le processus",
    expandDetail: "Voir le détail de l’étape",
    collapseDetail: "Masquer le détail de l’étape",
    runningLabel: "En cours",
    stopReasonPrefix: "Arrêt : {reason}",
  },
  "de-DE": {
    workingStep: "Schritt {n} läuft…",
    workingNow: "Arbeitet…",
    completedSteps: "{n} Schritt{e} abgeschlossen",
    completedActions: "{n} Aktion{en} abgeschlossen",
    thoughtShort: "Gedacht {t}",
    readFiles: "{n} Datei{en} gelesen",
    verifiedOk: "Verifiziert",
    needsRetry: "{n} erneut versuchen",
    stepLabel: "Schritt {n}",
    expandTimeline: "Ablauf anzeigen",
    collapseTimeline: "Ablauf ausblenden",
    expandDetail: "Schrittdetails anzeigen",
    collapseDetail: "Schrittdetails ausblenden",
    runningLabel: "Läuft",
    stopReasonPrefix: "Grund: {reason}",
  },
  "ja-JP": {
    workingStep: "ステップ {n} を実行中…",
    workingNow: "処理中…",
    completedSteps: "{n} ステップ完了",
    completedActions: "{n} 件の操作を完了",
    thoughtShort: "思考 {t}",
    readFiles: "{n} 件のファイルを参照",
    verifiedOk: "検証合格",
    needsRetry: "{n} 件は再試行が必要",
    stepLabel: "ステップ {n}",
    expandTimeline: "実行プロセスを表示",
    collapseTimeline: "実行プロセスを隠す",
    expandDetail: "この手順の内容を見る",
    collapseDetail: "この手順の内容を隠す",
    runningLabel: "実行中",
    stopReasonPrefix: "終了理由：{reason}",
  },
  "ko-KR": {
    workingStep: "{n}단계 실행 중…",
    workingNow: "처리 중…",
    completedSteps: "{n}단계 완료",
    completedActions: "{n}개 작업 완료",
    thoughtShort: "사고 {t}",
    readFiles: "파일 {n}개 확인",
    verifiedOk: "검증 통과",
    needsRetry: "{n}단계 재시도 필요",
    stepLabel: "단계 {n}",
    expandTimeline: "진행 과정 보기",
    collapseTimeline: "진행 과정 숨기기",
    expandDetail: "이 단계 내용 보기",
    collapseDetail: "이 단계 내용 숨기기",
    runningLabel: "진행 중",
    stopReasonPrefix: "종료 사유: {reason}",
  },
  "pt-BR": {
    workingStep: "Executando etapa {n}…",
    workingNow: "Processando…",
    completedSteps: "{n} etapa{s} concluída{s}",
    completedActions: "{n} aç{ao} concluída{s}",
    thoughtShort: "Pensou {t}",
    readFiles: "{n} arquivo{s} lido{s}",
    verifiedOk: "Verificado",
    needsRetry: "{n} precisa{m} tentar de novo",
    stepLabel: "Etapa {n}",
    expandTimeline: "Mostrar processo",
    collapseTimeline: "Ocultar processo",
    expandDetail: "Ver conteúdo desta etapa",
    collapseDetail: "Ocultar conteúdo desta etapa",
    runningLabel: "Em andamento",
    stopReasonPrefix: "Motivo: {reason}",
  },
};

export function formatLocalizedCountTemplate(
  template: string,
  count: number,
  language: ComposerLanguage,
): string {
  const plural = count !== 1;
  return template
    .replace(/\{n\}/g, String(count))
    .replace(/\{s\}/g, plural ? "s" : "")
    .replace(/\{es\}/g, plural ? "es" : "")
    .replace(/\{e\}/g, plural ? "e" : "")
    .replace(/\{en\}/g, plural ? "en" : "")
    .replace(/\{n2\}/g, plural ? "n" : "")
    .replace(/\{m\}/g, plural ? "m" : "")
    .replace(/\{ao\}/g, language === "pt-BR" ? (plural ? "ões" : "ão") : "");
}
