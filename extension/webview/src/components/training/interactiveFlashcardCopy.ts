import type { ComposerLanguage } from "../../lib/types";

export type NormalizedFlashAnswerMode =
  | "single_choice"
  | "multiple_choice"
  | "true_false"
  | "fill_blank"
  | "sorting"
  | "text";

export type FlashRecallRating = "again" | "hard" | "good" | "easy";

export interface InteractiveFlashcardCopy {
  reviewCardBadge: string;
  modeLabels: Record<NormalizedFlashAnswerMode, string>;
  blankLabel: (index: number) => string;
  blankPlaceholder: string;
  moveUp: string;
  moveDown: string;
  submitAnswer: string;
  retryCard: string;
  showAnswer: string;
  hideAnswer: string;
  markNeedReview: string;
  yourAnswer: string;
  referenceAnswer: string;
  rateRecallPrompt: string;
  ratingRecorded: string;
  ratings: Record<FlashRecallRating, string>;
}

export const INTERACTIVE_FLASHCARD_COPY: Record<ComposerLanguage, InteractiveFlashcardCopy> = {
  "zh-CN": {
    reviewCardBadge: "复习卡",
    modeLabels: {
      single_choice: "单选题",
      multiple_choice: "多选题",
      true_false: "判断题",
      fill_blank: "填空题",
      sorting: "排序题",
      text: "主动回忆",
    },
    blankLabel: (index) => `空格 ${index + 1}`,
    blankPlaceholder: "填写答案",
    moveUp: "上移",
    moveDown: "下移",
    submitAnswer: "提交答案",
    retryCard: "重新作答",
    showAnswer: "显示答案",
    hideAnswer: "收起答案",
    markNeedReview: "没记住，稍后重练",
    yourAnswer: "你的作答",
    referenceAnswer: "参考答案",
    rateRecallPrompt: "回忆熟练度",
    ratingRecorded: "已更新复习计划",
    ratings: {
      again: "重来",
      hard: "困难",
      good: "良好",
      easy: "轻松",
    },
  },
  "en-US": {
    reviewCardBadge: "Review card",
    modeLabels: {
      single_choice: "Single choice",
      multiple_choice: "Multiple choice",
      true_false: "True / False",
      fill_blank: "Fill in the blank",
      sorting: "Ordering",
      text: "Active recall",
    },
    blankLabel: (index) => `Blank ${index + 1}`,
    blankPlaceholder: "Type answer",
    moveUp: "Move up",
    moveDown: "Move down",
    submitAnswer: "Submit answer",
    retryCard: "Try again",
    showAnswer: "Show answer",
    hideAnswer: "Hide answer",
    markNeedReview: "Missed it — review again",
    yourAnswer: "Your answer",
    referenceAnswer: "Reference answer",
    rateRecallPrompt: "Rate recall",
    ratingRecorded: "Review schedule updated",
    ratings: {
      again: "Again",
      hard: "Hard",
      good: "Good",
      easy: "Easy",
    },
  },
  "es-ES": {
    reviewCardBadge: "Tarjeta de repaso",
    modeLabels: {
      single_choice: "Opción única",
      multiple_choice: "Opción múltiple",
      true_false: "Verdadero / Falso",
      fill_blank: "Completar huecos",
      sorting: "Ordenar",
      text: "Recuerdo activo",
    },
    blankLabel: (index) => `Hueco ${index + 1}`,
    blankPlaceholder: "Escribe la respuesta",
    moveUp: "Subir",
    moveDown: "Bajar",
    submitAnswer: "Enviar respuesta",
    retryCard: "Intentar de nuevo",
    showAnswer: "Mostrar respuesta",
    hideAnswer: "Ocultar respuesta",
    markNeedReview: "No lo recordé — repetir",
    yourAnswer: "Tu respuesta",
    referenceAnswer: "Respuesta de referencia",
    rateRecallPrompt: "Evalúa tu recuerdo",
    ratingRecorded: "Calendario de repaso actualizado",
    ratings: {
      again: "Repetir",
      hard: "Difícil",
      good: "Bien",
      easy: "Fácil",
    },
  },
  "fr-FR": {
    reviewCardBadge: "Carte de révision",
    modeLabels: {
      single_choice: "Choix unique",
      multiple_choice: "Choix multiple",
      true_false: "Vrai / Faux",
      fill_blank: "Texte à trous",
      sorting: "Ordre",
      text: "Rappel actif",
    },
    blankLabel: (index) => `Champ ${index + 1}`,
    blankPlaceholder: "Saisir la réponse",
    moveUp: "Monter",
    moveDown: "Descendre",
    submitAnswer: "Envoyer la réponse",
    retryCard: "Réessayer",
    showAnswer: "Afficher la réponse",
    hideAnswer: "Masquer la réponse",
    markNeedReview: "À revoir",
    yourAnswer: "Votre réponse",
    referenceAnswer: "Réponse de référence",
    rateRecallPrompt: "Évaluer le rappel",
    ratingRecorded: "Calendrier de révision mis à jour",
    ratings: {
      again: "À revoir",
      hard: "Difficile",
      good: "Bien",
      easy: "Facile",
    },
  },
  "de-DE": {
    reviewCardBadge: "Wiederholungskarte",
    modeLabels: {
      single_choice: "Einzelauswahl",
      multiple_choice: "Mehrfachauswahl",
      true_false: "Wahr / Falsch",
      fill_blank: "Lückentext",
      sorting: "Reihenfolge",
      text: "Aktiver Abruf",
    },
    blankLabel: (index) => `Lücke ${index + 1}`,
    blankPlaceholder: "Antwort eingeben",
    moveUp: "Nach oben",
    moveDown: "Nach unten",
    submitAnswer: "Antwort senden",
    retryCard: "Erneut versuchen",
    showAnswer: "Antwort zeigen",
    hideAnswer: "Antwort ausblenden",
    markNeedReview: "Nochmals üben",
    yourAnswer: "Deine Antwort",
    referenceAnswer: "Musterantwort",
    rateRecallPrompt: "Abruf bewerten",
    ratingRecorded: "Wiederholungsplan aktualisiert",
    ratings: {
      again: "Nochmal",
      hard: "Schwer",
      good: "Gut",
      easy: "Leicht",
    },
  },
  "ja-JP": {
    reviewCardBadge: "復習カード",
    modeLabels: {
      single_choice: "単一選択",
      multiple_choice: "複数選択",
      true_false: "正誤問題",
      fill_blank: "穴埋め",
      sorting: "並べ替え",
      text: "アクティブ想起",
    },
    blankLabel: (index) => `空欄 ${index + 1}`,
    blankPlaceholder: "回答を入力",
    moveUp: "上へ",
    moveDown: "下へ",
    submitAnswer: "回答を送信",
    retryCard: "もう一度解く",
    showAnswer: "答えを表示",
    hideAnswer: "答えを隠す",
    markNeedReview: "覚え直す",
    yourAnswer: "あなたの回答",
    referenceAnswer: "参考回答",
    rateRecallPrompt: "想起の手応え",
    ratingRecorded: "復習スケジュールを更新しました",
    ratings: {
      again: "もう一度",
      hard: "難しい",
      good: "良い",
      easy: "簡単",
    },
  },
  "ko-KR": {
    reviewCardBadge: "복습 카드",
    modeLabels: {
      single_choice: "단일 선택",
      multiple_choice: "다중 선택",
      true_false: "참 / 거짓",
      fill_blank: "빈칸 채우기",
      sorting: "순서 맞추기",
      text: "능동 회상",
    },
    blankLabel: (index) => `빈칸 ${index + 1}`,
    blankPlaceholder: "답안 입력",
    moveUp: "위로",
    moveDown: "아래로",
    submitAnswer: "답안 제출",
    retryCard: "다시 풀기",
    showAnswer: "정답 보기",
    hideAnswer: "정답 숨기기",
    markNeedReview: "다시 복습",
    yourAnswer: "내 답안",
    referenceAnswer: "참고 답안",
    rateRecallPrompt: "회상 난이도",
    ratingRecorded: "복습 일정이 업데이트되었습니다",
    ratings: {
      again: "다시",
      hard: "어려움",
      good: "보통",
      easy: "쉬움",
    },
  },
  "pt-BR": {
    reviewCardBadge: "Cartão de revisão",
    modeLabels: {
      single_choice: "Escolha única",
      multiple_choice: "Múltipla escolha",
      true_false: "Verdadeiro / Falso",
      fill_blank: "Preencher lacunas",
      sorting: "Ordenação",
      text: "Recordação ativa",
    },
    blankLabel: (index) => `Lacuna ${index + 1}`,
    blankPlaceholder: "Digite a resposta",
    moveUp: "Subir",
    moveDown: "Descer",
    submitAnswer: "Enviar resposta",
    retryCard: "Tentar novamente",
    showAnswer: "Mostrar resposta",
    hideAnswer: "Ocultar resposta",
    markNeedReview: "Revisar novamente",
    yourAnswer: "Sua resposta",
    referenceAnswer: "Resposta de referência",
    rateRecallPrompt: "Avalie a recordação",
    ratingRecorded: "Agenda de revisão atualizada",
    ratings: {
      again: "Novamente",
      hard: "Difícil",
      good: "Bom",
      easy: "Fácil",
    },
  },
};

export function interactiveFlashcardCopy(language: ComposerLanguage): InteractiveFlashcardCopy {
  return INTERACTIVE_FLASHCARD_COPY[language] ?? INTERACTIVE_FLASHCARD_COPY["en-US"];
}
