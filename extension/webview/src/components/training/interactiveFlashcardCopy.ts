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
  chooseOneHint: string;
  chooseMultipleHint: string;
  fillBlankHint: string;
  sortingHint: string;
  blankLabel: (index: number) => string;
  blankPlaceholder: string;
  moveUp: string;
  moveDown: string;
  submitAnswer: string;
  retryCard: string;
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
    chooseOneHint: "请选择一个最准确的选项后提交。",
    chooseMultipleHint: "可选择多个正确选项后提交。",
    fillBlankHint: "请依次填写空格内容后提交。",
    sortingHint: "请调整顺序使步骤正确后提交。",
    blankLabel: (index) => `空格 ${index + 1}`,
    blankPlaceholder: "填写答案",
    moveUp: "上移",
    moveDown: "下移",
    submitAnswer: "提交答案",
    retryCard: "重新作答",
    yourAnswer: "你的作答",
    referenceAnswer: "参考答案",
    rateRecallPrompt: "记录本次回忆熟练度（更新间隔复习）：",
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
    chooseOneHint: "Select the best option, then submit.",
    chooseMultipleHint: "Select all options that apply, then submit.",
    fillBlankHint: "Fill each blank in order, then submit.",
    sortingHint: "Arrange the items into the right order, then submit.",
    blankLabel: (index) => `Blank ${index + 1}`,
    blankPlaceholder: "Type answer",
    moveUp: "Move up",
    moveDown: "Move down",
    submitAnswer: "Submit answer",
    retryCard: "Try again",
    yourAnswer: "Your answer",
    referenceAnswer: "Reference answer",
    rateRecallPrompt: "Rate your recall to update spaced repetition:",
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
    chooseOneHint: "Elige la opción más precisa y envía.",
    chooseMultipleHint: "Selecciona todas las opciones correctas y envía.",
    fillBlankHint: "Completa cada hueco en orden y envía.",
    sortingHint: "Ordena los elementos correctamente y envía.",
    blankLabel: (index) => `Hueco ${index + 1}`,
    blankPlaceholder: "Escribe la respuesta",
    moveUp: "Subir",
    moveDown: "Bajar",
    submitAnswer: "Enviar respuesta",
    retryCard: "Intentar de nuevo",
    yourAnswer: "Tu respuesta",
    referenceAnswer: "Respuesta de referencia",
    rateRecallPrompt: "Evalúa tu recuerdo para ajustar el repaso espaciado:",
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
    chooseOneHint: "Sélectionnez la meilleure option puis envoyez.",
    chooseMultipleHint: "Sélectionnez toutes les bonnes options puis envoyez.",
    fillBlankHint: "Remplissez chaque champ dans l'ordre puis envoyez.",
    sortingHint: "Placez les éléments dans le bon ordre puis envoyez.",
    blankLabel: (index) => `Champ ${index + 1}`,
    blankPlaceholder: "Saisir la réponse",
    moveUp: "Monter",
    moveDown: "Descendre",
    submitAnswer: "Envoyer la réponse",
    retryCard: "Réessayer",
    yourAnswer: "Votre réponse",
    referenceAnswer: "Réponse de référence",
    rateRecallPrompt: "Évaluez votre rappel pour ajuster l'intervalle :",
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
    chooseOneHint: "Wähle die beste Option und sende sie ab.",
    chooseMultipleHint: "Wähle alle zutreffenden Optionen und sende sie ab.",
    fillBlankHint: "Fülle jede Lücke der Reihe nach aus und sende ab.",
    sortingHint: "Bringe die Einträge in die richtige Reihenfolge und sende ab.",
    blankLabel: (index) => `Lücke ${index + 1}`,
    blankPlaceholder: "Antwort eingeben",
    moveUp: "Nach oben",
    moveDown: "Nach unten",
    submitAnswer: "Antwort senden",
    retryCard: "Erneut versuchen",
    yourAnswer: "Deine Antwort",
    referenceAnswer: "Musterantwort",
    rateRecallPrompt: "Bewerte deinen Abruf für das nächste Intervall:",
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
    chooseOneHint: "最も適切な選択肢を選んで送信してください。",
    chooseMultipleHint: "該当する選択肢をすべて選んで送信してください。",
    fillBlankHint: "空欄を順に入力して送信してください。",
    sortingHint: "正しい順序に並べ替えて送信してください。",
    blankLabel: (index) => `空欄 ${index + 1}`,
    blankPlaceholder: "回答を入力",
    moveUp: "上へ",
    moveDown: "下へ",
    submitAnswer: "回答を送信",
    retryCard: "もう一度解く",
    yourAnswer: "あなたの回答",
    referenceAnswer: "参考回答",
    rateRecallPrompt: "想起の手応えを記録して復習間隔を更新：",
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
    chooseOneHint: "가장 정확한 선택지를 고른 뒤 제출하세요.",
    chooseMultipleHint: "해당하는 선택지를 모두 고른 뒤 제출하세요.",
    fillBlankHint: "빈칸을 순서대로 채운 뒤 제출하세요.",
    sortingHint: "항목을 올바른 순서로 정렬한 뒤 제출하세요.",
    blankLabel: (index) => `빈칸 ${index + 1}`,
    blankPlaceholder: "답안 입력",
    moveUp: "위로",
    moveDown: "아래로",
    submitAnswer: "답안 제출",
    retryCard: "다시 풀기",
    yourAnswer: "내 답안",
    referenceAnswer: "참고 답안",
    rateRecallPrompt: "회상 난이도를 기록해 복습 간격을 업데이트하세요:",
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
    chooseOneHint: "Selecione a melhor opção e envie.",
    chooseMultipleHint: "Selecione todas as opções corretas e envie.",
    fillBlankHint: "Preencha cada lacuna em ordem e envie.",
    sortingHint: "Organize os itens na ordem correta e envie.",
    blankLabel: (index) => `Lacuna ${index + 1}`,
    blankPlaceholder: "Digite a resposta",
    moveUp: "Subir",
    moveDown: "Descer",
    submitAnswer: "Enviar resposta",
    retryCard: "Tentar novamente",
    yourAnswer: "Sua resposta",
    referenceAnswer: "Resposta de referência",
    rateRecallPrompt: "Avalie sua recordação para atualizar o intervalo:",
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
