import type { ComposerLanguage } from "../../lib/types";

export interface TrainingPolishCopy {
  useCardControlsHint: string;
  emptyReviewQueue: string;
  generateReviewCard: string;
  showAllReviews: (total: number) => string;
  collapseReviews: string;
  moreDueCount: (remaining: number) => string;
  flashSubmitFailed: string;
}

const COPY: Record<ComposerLanguage, TrainingPolishCopy> = {
  "zh-CN": {
    useCardControlsHint: "请直接在上方卡片控件中选择或填写并提交。",
    emptyReviewQueue: "当前没有到期复习项，你可以先生成一张巩固卡继续练习。",
    generateReviewCard: "生成巩固卡",
    showAllReviews: (total) => `展开全部（${total}）`,
    collapseReviews: "收起部分",
    moreDueCount: (remaining) => `另有 ${remaining} 项待复习`,
    flashSubmitFailed: "提交失败，请稍后重试。",
  },
  "en-US": {
    useCardControlsHint: "Use the controls on the card above to select or fill in your answer and submit.",
    emptyReviewQueue: "No reviews are due right now. Generate a quick practice card to keep going.",
    generateReviewCard: "Generate review card",
    showAllReviews: (total) => `Show all (${total})`,
    collapseReviews: "Show fewer",
    moreDueCount: (remaining) => `${remaining} more due`,
    flashSubmitFailed: "Could not submit your answer. Please retry.",
  },
  "es-ES": {
    useCardControlsHint: "Usa los controles de la tarjeta de arriba para responder y enviar.",
    emptyReviewQueue: "No hay repasos pendientes ahora. Genera una tarjeta para seguir practicando.",
    generateReviewCard: "Generar tarjeta",
    showAllReviews: (total) => `Ver todo (${total})`,
    collapseReviews: "Mostrar menos",
    moreDueCount: (remaining) => `${remaining} más pendientes`,
    flashSubmitFailed: "No se pudo enviar tu respuesta. Inténtalo de nuevo.",
  },
  "fr-FR": {
    useCardControlsHint: "Utilisez les contrôles de la carte ci-dessus pour répondre et valider.",
    emptyReviewQueue: "Aucune révision due pour le moment. Créez une carte pour continuer.",
    generateReviewCard: "Créer une carte",
    showAllReviews: (total) => `Tout afficher (${total})`,
    collapseReviews: "Réduire",
    moreDueCount: (remaining) => `${remaining} de plus à revoir`,
    flashSubmitFailed: "Impossible d’envoyer la réponse. Veuillez réessayer.",
  },
  "de-DE": {
    useCardControlsHint: "Nutze die Steuerelemente auf der Karte oben, um deine Antwort einzureichen.",
    emptyReviewQueue: "Aktuell sind keine Wiederholungen fällig. Erstelle eine Karte zum Weiterüben.",
    generateReviewCard: "Karte erstellen",
    showAllReviews: (total) => `Alle anzeigen (${total})`,
    collapseReviews: "Weniger anzeigen",
    moreDueCount: (remaining) => `${remaining} weitere fällig`,
    flashSubmitFailed: "Antwort konnte nicht gespeichert werden. Bitte erneut versuchen.",
  },
  "ja-JP": {
    useCardControlsHint: "上のカードの操作欄から選択または入力して送信してください。",
    emptyReviewQueue: "現在期限の復習はありません。確認用カードを作って練習を続けられます。",
    generateReviewCard: "復習カードを作成",
    showAllReviews: (total) => `すべて表示（${total}）`,
    collapseReviews: "折りたたむ",
    moreDueCount: (remaining) => `ほか ${remaining} 件`,
    flashSubmitFailed: "送信に失敗しました。もう一度お試しください。",
  },
  "ko-KR": {
    useCardControlsHint: "위 카드의 입력 컨트롤에서 선택하거나 작성한 뒤 제출하세요.",
    emptyReviewQueue: "지금 복습할 항목이 없습니다. 새 카드를 만들어 계속 연습할 수 있습니다.",
    generateReviewCard: "복습 카드 생성",
    showAllReviews: (total) => `모두 보기 (${total})`,
    collapseReviews: "간략히 보기",
    moreDueCount: (remaining) => `외 ${remaining}건 대기 중`,
    flashSubmitFailed: "제출에 실패했습니다. 다시 시도해 주세요.",
  },
  "pt-BR": {
    useCardControlsHint: "Use os controles do cartão acima para responder e enviar.",
    emptyReviewQueue: "Nenhuma revisão pendente agora. Gere um cartão para continuar praticando.",
    generateReviewCard: "Gerar cartão",
    showAllReviews: (total) => `Mostrar tudo (${total})`,
    collapseReviews: "Mostrar menos",
    moreDueCount: (remaining) => `Mais ${remaining} pendentes`,
    flashSubmitFailed: "Não foi possível enviar sua resposta. Tente novamente.",
  },
};

export function trainingPolishCopy(language: ComposerLanguage): TrainingPolishCopy {
  return COPY[language] ?? COPY["en-US"];
}
