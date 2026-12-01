/**
 * Trainer 核心国际化翻译表
 * 支持 8 种语言：zh-CN, en-US, es-ES, fr-FR, de-DE, ja-JP, ko-KR, pt-BR
 */

import type { ComposerLanguage } from "../types";
import type { Copy,CopyTable } from "./copyTypes";
import { deDE } from "./locales/de-DE";
import { enUS } from "./locales/en-US";
import { esES } from "./locales/es-ES";
import { frFR } from "./locales/fr-FR";
import { jaJP } from "./locales/ja-JP";
import { koKR } from "./locales/ko-KR";
import { ptBR } from "./locales/pt-BR";
import { zhCN } from "./locales/zh-CN";

export type { Copy,CopyKey } from "./copyTypes";

// =============================================================================
// 翻译表
// =============================================================================

export const copyTable = {
  "zh-CN": zhCN,
  "en-US": enUS,
  "es-ES": esES,
  "fr-FR": frFR,
  "de-DE": deDE,
  "ja-JP": jaJP,
  "ko-KR": koKR,
  "pt-BR": ptBR,
} satisfies CopyTable;

const defaultCopy = copyTable["en-US"];

const resourceViewLocaleOverrides: Partial<Record<ComposerLanguage, Partial<Copy>>> = {
  "es-ES": {
    addFiles: "Agregar archivos",
    addFolder: "Agregar carpeta",
    addUrl: "Agregar URL",
    resourcesEmpty: "La biblioteca está vacía. Empieza importando aquí",
    resourcesMenu: "Menú de recursos",
  },
  "fr-FR": {
    addFiles: "Ajouter des fichiers",
    addFolder: "Ajouter un dossier",
    addUrl: "Ajouter une URL",
    resourcesEmpty: "La bibliothèque est vide. Commencez l'import ici",
    resourcesMenu: "Menu des ressources",
  },
  "de-DE": {
    addFiles: "Dateien hinzufügen",
    addFolder: "Ordner hinzufügen",
    addUrl: "URL hinzufügen",
    resourcesEmpty: "Die Bibliothek ist leer. Hier mit dem Import beginnen",
    resourcesMenu: "Ressourcenmenü",
  },
  "ja-JP": {
    addFiles: "ファイルを追加",
    addFolder: "フォルダを追加",
    addUrl: "URL を追加",
    resourcesEmpty: "ライブラリは空です。ここから取り込みを始めてください",
    resourcesMenu: "リソースメニュー",
  },
  "ko-KR": {
    addFiles: "파일 추가",
    addFolder: "폴더 추가",
    addUrl: "URL 추가",
    resourcesEmpty: "라이브러리가 비어 있습니다. 여기서 가져오기를 시작하세요",
    resourcesMenu: "리소스 메뉴",
  },
  "pt-BR": {
    addFiles: "Adicionar arquivos",
    addFolder: "Adicionar pasta",
    addUrl: "Adicionar URL",
    resourcesEmpty: "A biblioteca está vazia. Comece a importar aqui",
    resourcesMenu: "Menu de recursos",
  },
};

type ContextRailCopy = Pick<
  Copy,
  | "openCoach"
  | "openSettings"
  | "composerPlaceholder"
  | "composerPlaceholderPlan"
  | "streaming"
  | "viewContextWorking"
  | "viewContextBlocker"
  | "viewContextLatest"
  | "viewContextCoach"
>;

const contextRailLocaleOverrides: Record<ComposerLanguage, ContextRailCopy> = {
  "zh-CN": {
    openSettings: "打开设置",
    composerPlaceholder: "问教练",
    composerPlaceholderPlan: "写下这一步",
    streaming: "教练正在思考…",
    openCoach: "\u6253\u5f00\u6559\u7ec3",
    viewContextWorking: "\u6b63\u5728\u5904\u7406",
    viewContextBlocker: "\u53d7\u963b",
    viewContextLatest: "\u6700\u8fd1\u7ed3\u679c",
    viewContextCoach: "\u6559\u7ec3\u4e0a\u4e0b\u6587",
  },
  "en-US": {
    openSettings: "Open Settings",
    composerPlaceholder: "Ask the coach",
    composerPlaceholderPlan: "Write the next step",
    streaming: "Coach thinking…",
    openCoach: "Open Coach",
    viewContextWorking: "Working",
    viewContextBlocker: "Blocker",
    viewContextLatest: "Latest",
    viewContextCoach: "Coach context",
  },
  "es-ES": {
    openSettings: "Abrir Ajustes",
    composerPlaceholder: "Dile al entrenador qué quieres construir o dónde estás bloqueado.",
    composerPlaceholderPlan: "Explica cómo ajustar este plan o cuál debería ser el siguiente paso.",
    streaming: "El entrenador está pensando…",
    openCoach: "Abrir Coach",
    viewContextWorking: "En curso",
    viewContextBlocker: "Bloqueado",
    viewContextLatest: "\u00daltimo resultado",
    viewContextCoach: "Contexto del coach",
  },
  "fr-FR": {
    openSettings: "Ouvrir les réglages",
    composerPlaceholder: "Dites au coach ce que vous voulez construire ou où vous êtes bloqué.",
    composerPlaceholderPlan: "Expliquez comment ajuster ce plan ou clarifiez la prochaine étape.",
    streaming: "Le coach réfléchit…",
    openCoach: "Ouvrir le coach",
    viewContextWorking: "En cours",
    viewContextBlocker: "Bloqu\u00e9",
    viewContextLatest: "Dernier r\u00e9sultat",
    viewContextCoach: "Contexte du coach",
  },
  "de-DE": {
    openSettings: "Einstellungen öffnen",
    composerPlaceholder: "Sag dem Coach, was du bauen möchtest oder wo du festhängst.",
    composerPlaceholderPlan: "Besprich, wie dieser Plan angepasst werden soll, oder kläre den nächsten Schritt.",
    streaming: "Coach denkt nach…",
    openCoach: "Coach \u00f6ffnen",
    viewContextWorking: "Wird verarbeitet",
    viewContextBlocker: "Blockiert",
    viewContextLatest: "Neuestes Ergebnis",
    viewContextCoach: "Coach-Kontext",
  },
  "ja-JP": {
    openSettings: "設定を開く",
    composerPlaceholder: "作りたいものや、行き詰まっている箇所をコーチに伝えてください。",
    composerPlaceholderPlan: "この計画の調整方法や次の一歩をコーチと整理してください。",
    streaming: "コーチが考えています…",
    openCoach: "\u30b3\u30fc\u30c1\u3092\u958b\u304f",
    viewContextWorking: "\u51e6\u7406\u4e2d",
    viewContextBlocker: "\u30d6\u30ed\u30c3\u30af\u4e2d",
    viewContextLatest: "\u6700\u65b0\u306e\u7d50\u679c",
    viewContextCoach: "\u30b3\u30fc\u30c1\u306e\u30b3\u30f3\u30c6\u30ad\u30b9\u30c8",
  },
  "ko-KR": {
    openSettings: "설정 열기",
    composerPlaceholder: "만들고 싶은 것 또는 막힌 지점을 코치에게 알려 주세요.",
    composerPlaceholderPlan: "이 계획을 어떻게 조정할지 또는 다음 단계를 코치와 정리하세요.",
    streaming: "코치가 생각 중입니다…",
    openCoach: "\ucf54\uce58 \uc5f4\uae30",
    viewContextWorking: "\ucc98\ub9ac \uc911",
    viewContextBlocker: "\ucc28\ub2e8\ub428",
    viewContextLatest: "\ucd5c\uadfc \uacb0\uacfc",
    viewContextCoach: "\ucf54\uce58 \ucee8\ud14d\uc2a4\ud2b8",
  },
  "pt-BR": {
    openSettings: "Abrir configurações",
    composerPlaceholder: "Diga ao coach o que você quer construir ou onde está bloqueado.",
    composerPlaceholderPlan: "Explique como ajustar este plano ou esclareça o próximo passo.",
    streaming: "O coach está pensando…",
    openCoach: "Abrir coach",
    viewContextWorking: "Em andamento",
    viewContextBlocker: "Bloqueado",
    viewContextLatest: "Resultado recente",
    viewContextCoach: "Contexto do coach",
  },
};

type TrainingUiCopy = Pick<
  Copy,
  | "nextCard"
  | "trainingOpenCurrentCard"
  | "trainingReturnToCoach"
  | "trainingRecordStep"
  | "trainingEmptyTitle"
  | "trainingEmptyDescription"
>;

const trainingUiLocaleOverrides: Record<ComposerLanguage, TrainingUiCopy> = {
  "zh-CN": {
    nextCard: "下一张",
    trainingOpenCurrentCard: "\u7ee7\u7eed\uff1a\u6253\u5f00\u5f53\u524d\u5361\u7247",
    trainingReturnToCoach: "\u5e26\u7ed3\u679c\u56de\u5230\u6559\u7ec3",
    trainingRecordStep: "\u8bb0\u5f55\u8fd9\u4e00\u6b65",
    trainingEmptyTitle: "\u8fd8\u6ca1\u6709\u660e\u786e\u7684\u8bad\u7ec3\u5361\u7247",
    trainingEmptyDescription:
      "\u5f00\u59cb\u8bad\u7ec3\u540e\uff0c\u4f1a\u6309\u5f53\u524d\u91cd\u70b9\u751f\u6210\u4e00\u5f20\u5c0f\u800c\u53ef\u9a8c\u8bc1\u7684\u4efb\u52a1\u3002",
  },
  "en-US": {
    nextCard: "Next card",
    trainingOpenCurrentCard: "Continue: Open current card",
    trainingReturnToCoach: "Return result to Coach",
    trainingRecordStep: "Record this step",
    trainingEmptyTitle: "No training card yet",
    trainingEmptyDescription: "Start training to create one small, verifiable task from your current focus.",
  },
  "es-ES": {
    nextCard: "Siguiente tarjeta",
    trainingOpenCurrentCard: "Continuar: abrir la tarjeta actual",
    trainingReturnToCoach: "Volver al coach con el resultado",
    trainingRecordStep: "Registrar este paso",
    trainingEmptyTitle: "A\u00fan no hay una tarjeta de entrenamiento",
    trainingEmptyDescription:
      "Inicia el entrenamiento para crear una tarea peque\u00f1a y verificable a partir de tu enfoque actual.",
  },
  "fr-FR": {
    nextCard: "Carte suivante",
    trainingOpenCurrentCard: "Continuer : ouvrir la carte actuelle",
    trainingReturnToCoach: "Ramener le r\u00e9sultat au coach",
    trainingRecordStep: "Noter cette \u00e9tape",
    trainingEmptyTitle: "Aucune carte d'entra\u00eenement pour le moment",
    trainingEmptyDescription:
      "Commencez l'entra\u00eenement pour cr\u00e9er une petite t\u00e2che v\u00e9rifiable depuis votre objectif actuel.",
  },
  "de-DE": {
    nextCard: "Nächste Karte",
    trainingOpenCurrentCard: "Weiter: Aktuelle Karte \u00f6ffnen",
    trainingReturnToCoach: "Ergebnis zum Coach zur\u00fcckbringen",
    trainingRecordStep: "Diesen Schritt festhalten",
    trainingEmptyTitle: "Noch keine Trainingskarte",
    trainingEmptyDescription:
      "Starte das Training, um aus deinem aktuellen Fokus eine kleine, \u00fcberpr\u00fcfbare Aufgabe zu erstellen.",
  },
  "ja-JP": {
    nextCard: "次のカード",
    trainingOpenCurrentCard: "\u7d9a\u3051\u308b\uff1a\u73fe\u5728\u306e\u30ab\u30fc\u30c9\u3092\u958b\u304f",
    trainingReturnToCoach: "\u7d50\u679c\u3092\u30b3\u30fc\u30c1\u306b\u623b\u3059",
    trainingRecordStep: "\u3053\u306e\u30b9\u30c6\u30c3\u30d7\u3092\u8a18\u9332\u3059\u308b",
    trainingEmptyTitle: "\u307e\u3060\u30c8\u30ec\u30fc\u30cb\u30f3\u30b0\u30ab\u30fc\u30c9\u304c\u3042\u308a\u307e\u305b\u3093",
    trainingEmptyDescription:
      "\u958b\u59cb\u3059\u308b\u3068\u3001\u73fe\u5728\u306e\u5b66\u7fd2\u306e\u7126\u70b9\u304b\u3089\u5c0f\u3055\u304f\u78ba\u8a8d\u3067\u304d\u308b\u8ab2\u984c\u3092\u4e00\u3064\u4f5c\u308a\u307e\u3059\u3002",
  },
  "ko-KR": {
    nextCard: "다음 카드",
    trainingOpenCurrentCard: "\uacc4\uc18d: \ud604\uc7ac \uce74\ub4dc \uc5f4\uae30",
    trainingReturnToCoach: "\uacb0\uacfc\ub97c \ucf54\uce58\uc5d0\uac8c \uac00\uc838\uac00\uae30",
    trainingRecordStep: "\uc774 \ub2e8\uacc4 \uae30\ub85d\ud558\uae30",
    trainingEmptyTitle: "\uc544\uc9c1 \ud6c8\ub828 \uce74\ub4dc\uac00 \uc5c6\uc2b5\ub2c8\ub2e4",
    trainingEmptyDescription:
      "\uc2dc\uc791\ud558\uba74 \ud604\uc7ac \ud559\uc2b5 \ucd08\uc810\uc5d0\uc11c \uc791\uace0 \ud655\uc778 \uac00\ub2a5\ud55c \uacfc\uc81c \ud558\ub098\ub97c \ub9cc\ub4ed\ub2c8\ub2e4.",
  },
  "pt-BR": {
    nextCard: "Próximo cartão",
    trainingOpenCurrentCard: "Continuar: abrir o cart\u00e3o atual",
    trainingReturnToCoach: "Levar o resultado ao coach",
    trainingRecordStep: "Registrar esta etapa",
    trainingEmptyTitle: "Ainda n\u00e3o h\u00e1 um cart\u00e3o de treinamento",
    trainingEmptyDescription:
      "Inicie o treino para criar uma tarefa pequena e verific\u00e1vel a partir do seu foco atual.",
  },
};

type ComposerAccessibilityCopy = Pick<Copy, "composerAccessibility">;

type OrientationRailCopy = Pick<
  Copy,
  | "orientationStateWaiting"
  | "orientationStateWorking"
  | "orientationStateBlocked"
  | "orientationStateReady"
  | "orientationStateInterrupted"
>;

const orientationRailLocaleOverrides: Record<ComposerLanguage, OrientationRailCopy> = {
  "zh-CN": {
    orientationStateWaiting: "等待",
    orientationStateWorking: "进行中",
    orientationStateBlocked: "受阻",
    orientationStateReady: "就绪",
    orientationStateInterrupted: "中断",
  },
  "en-US": {
    orientationStateWaiting: "Waiting",
    orientationStateWorking: "Working",
    orientationStateBlocked: "Blocked",
    orientationStateReady: "Ready",
    orientationStateInterrupted: "Interrupted",
  },
  "es-ES": {
    orientationStateWaiting: "Esperando",
    orientationStateWorking: "En curso",
    orientationStateBlocked: "Bloqueado",
    orientationStateReady: "Listo",
    orientationStateInterrupted: "Interrumpido",
  },
  "fr-FR": {
    orientationStateWaiting: "En attente",
    orientationStateWorking: "En cours",
    orientationStateBlocked: "Bloqué",
    orientationStateReady: "Prêt",
    orientationStateInterrupted: "Interrompu",
  },
  "de-DE": {
    orientationStateWaiting: "Warten",
    orientationStateWorking: "Läuft",
    orientationStateBlocked: "Blockiert",
    orientationStateReady: "Bereit",
    orientationStateInterrupted: "Unterbrochen",
  },
  "ja-JP": {
    orientationStateWaiting: "待機",
    orientationStateWorking: "進行中",
    orientationStateBlocked: "停止",
    orientationStateReady: "準備完了",
    orientationStateInterrupted: "中断",
  },
  "ko-KR": {
    orientationStateWaiting: "대기",
    orientationStateWorking: "진행 중",
    orientationStateBlocked: "차단됨",
    orientationStateReady: "준비됨",
    orientationStateInterrupted: "중단됨",
  },
  "pt-BR": {
    orientationStateWaiting: "Aguardando",
    orientationStateWorking: "Em andamento",
    orientationStateBlocked: "Bloqueado",
    orientationStateReady: "Pronto",
    orientationStateInterrupted: "Interrompido",
  },
};

const composerAccessibilityLocaleOverrides: Record<ComposerLanguage, ComposerAccessibilityCopy> = {
  "zh-CN": { composerAccessibility: "\u6d88\u606f\u8f93\u5165\u6846" },
  "en-US": { composerAccessibility: "Message composer" },
  "es-ES": { composerAccessibility: "Campo de mensaje" },
  "fr-FR": { composerAccessibility: "Zone de message" },
  "de-DE": { composerAccessibility: "Nachrichtenfeld" },
  "ja-JP": { composerAccessibility: "\u30e1\u30c3\u30bb\u30fc\u30b8\u5165\u529b\u6b04" },
  "ko-KR": { composerAccessibility: "\uba54\uc2dc\uc9c0 \uc785\ub825\ub780" },
  "pt-BR": { composerAccessibility: "Campo de mensagem" },
};

type LeftoverHonestyCopy = Pick<Copy, "leftoverNotLive">;

const leftoverHonestyLocaleOverrides: Record<ComposerLanguage, LeftoverHonestyCopy> = {
  "zh-CN": {
    leftoverNotLive: "还没有正式计划。先用当前这一步继续，或从模板开始。",
  },
  "en-US": {
    leftoverNotLive: "No formal plan yet. Continue with the current step, or start from a template.",
  },
  "es-ES": {
    leftoverNotLive: "Aún no hay un plan formal. Continúa con este paso o empieza con una plantilla.",
  },
  "fr-FR": {
    leftoverNotLive: "Pas encore de plan formel. Continuez cette étape ou partez d’un modèle.",
  },
  "de-DE": {
    leftoverNotLive: "Noch kein formeller Plan. Mach mit diesem Schritt weiter oder starte mit einer Vorlage.",
  },
  "ja-JP": {
    leftoverNotLive: "正式な計画はまだありません。このステップを続けるか、テンプレートから始めてください。",
  },
  "ko-KR": {
    leftoverNotLive: "아직 공식 계획이 없습니다. 지금 단계를 계속하거나 템플릿에서 시작하세요.",
  },
  "pt-BR": {
    leftoverNotLive: "Ainda não há um plano formal. Continue com este passo ou comece com um modelo.",
  },
};

// Resolved copies are treated as immutable, so cache one object per language.
// Callers (and useMemo deps) rely on reference stability across renders.
const resolveCopyCache = new Map<ComposerLanguage, Copy>();

export function resolveCopy(language: ComposerLanguage): Copy {
  const cached = resolveCopyCache.get(language);
  if (cached) {
    return cached;
  }
  const resolved: Copy = {
    ...defaultCopy,
    ...(copyTable[language] ?? {}),
    ...(resourceViewLocaleOverrides[language] ?? {}),
    ...contextRailLocaleOverrides[language],
    ...trainingUiLocaleOverrides[language],
    ...composerAccessibilityLocaleOverrides[language],
    ...orientationRailLocaleOverrides[language],
    ...leftoverHonestyLocaleOverrides[language],
  };
  resolveCopyCache.set(language, resolved);
  return resolved;
}
