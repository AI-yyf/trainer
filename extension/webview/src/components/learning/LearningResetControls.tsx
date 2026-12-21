import { useId, useState, type ReactNode } from "react";
import { useTrainingStore } from "../../stores";
import type { ComposerLanguage } from "../../lib/types";
import { postMessage } from "../../lib/vscode";

export type LearningResetKind = "plan" | "practice" | "reviews";

interface ResetCopy {
  clearPlan: string;
  clearPlanPrompt: string;
  resetPractice: string;
  resetPracticePrompt: string;
  clearReviews: string;
  clearReviewsPrompt: string;
  manage: string;
  done: string;
  confirm: string;
  cancel: string;
}

const RESET_COPY: Record<ComposerLanguage, ResetCopy> = {
  "zh-CN": {
    clearPlan: "清空计划",
    clearPlanPrompt: "清空当前正式学习计划？之后随时可以重新制定。",
    resetPractice: "重置练习",
    resetPracticePrompt: "清空当前练习卡片？不会删除已记录的掌握证据。",
    clearReviews: "清空待复习",
    clearReviewsPrompt: "清空所有待复习条目？",
    manage: "管理",
    done: "收起",
    confirm: "确认",
    cancel: "取消",
  },
  "en-US": {
    clearPlan: "Clear plan",
    clearPlanPrompt: "Clear the active learning plan? You can create a new one anytime.",
    resetPractice: "Reset practice",
    resetPracticePrompt: "Clear current practice cards? Verified progress stays intact.",
    clearReviews: "Clear due reviews",
    clearReviewsPrompt: "Clear all due review items?",
    manage: "Manage",
    done: "Hide",
    confirm: "Confirm",
    cancel: "Cancel",
  },
  "es-ES": {
    clearPlan: "Borrar plan",
    clearPlanPrompt: "¿Borrar el plan de aprendizaje actual? Puedes crear uno nuevo cuando quieras.",
    resetPractice: "Reiniciar práctica",
    resetPracticePrompt: "¿Limpiar las tarjetas de práctica actuales? El progreso verificado se conserva.",
    clearReviews: "Limpiar repasos",
    clearReviewsPrompt: "¿Limpiar todos los repasos pendientes?",
    manage: "Gestionar",
    done: "Ocultar",
    confirm: "Confirmar",
    cancel: "Cancelar",
  },
  "fr-FR": {
    clearPlan: "Effacer le plan",
    clearPlanPrompt: "Effacer le plan d'apprentissage actif ? Vous pourrez en créer un nouveau à tout moment.",
    resetPractice: "Réinitialiser la pratique",
    resetPracticePrompt: "Effacer les cartes d'exercice en cours ? Les progrès vérifiés sont conservés.",
    clearReviews: "Effacer les révisions",
    clearReviewsPrompt: "Effacer tous les éléments à revoir ?",
    manage: "Gérer",
    done: "Masquer",
    confirm: "Confirmer",
    cancel: "Annuler",
  },
  "de-DE": {
    clearPlan: "Plan löschen",
    clearPlanPrompt: "Aktuellen Lernplan löschen? Du kannst jederzeit einen neuen erstellen.",
    resetPractice: "Übungen zurücksetzen",
    resetPracticePrompt: "Aktuelle Übungskarten leeren? Geprüfte Fortschritte bleiben erhalten.",
    clearReviews: "Fällige leeren",
    clearReviewsPrompt: "Alle fälligen Wiederholungen leeren?",
    manage: "Verwalten",
    done: "Ausblenden",
    confirm: "Bestätigen",
    cancel: "Abbrechen",
  },
  "ja-JP": {
    clearPlan: "計画をクリア",
    clearPlanPrompt: "現在の学習計画をクリアしますか？いつでも作り直せます。",
    resetPractice: "練習をリセット",
    resetPracticePrompt: "現在の練習カードをクリアしますか？検証済みの記録は残ります。",
    clearReviews: "復習予定をクリア",
    clearReviewsPrompt: "すべての復習予定をクリアしますか？",
    manage: "管理",
    done: "閉じる",
    confirm: "確定",
    cancel: "キャンセル",
  },
  "ko-KR": {
    clearPlan: "계획 비우기",
    clearPlanPrompt: "현재 학습 계획을 비울까요? 언제든 새로 만들 수 있습니다.",
    resetPractice: "연습 초기화",
    resetPracticePrompt: "현재 연습 카드를 비울까요? 검증된 기록은 유지됩니다.",
    clearReviews: "복습 목록 비우기",
    clearReviewsPrompt: "예정된 복습 항목을 모두 비울까요?",
    manage: "관리",
    done: "접기",
    confirm: "확인",
    cancel: "취소",
  },
  "pt-BR": {
    clearPlan: "Limpar plano",
    clearPlanPrompt: "Limpar o plano de aprendizado atual? Você pode criar outro quando quiser.",
    resetPractice: "Redefinir prática",
    resetPracticePrompt: "Limpar os cartões de prática atuais? O progresso verificado permanece.",
    clearReviews: "Limpar revisões",
    clearReviewsPrompt: "Limpar todos os itens pendentes de revisão?",
    manage: "Gerenciar",
    done: "Ocultar",
    confirm: "Confirmar",
    cancel: "Cancelar",
  },
};

export function LearningResetAction({
  language,
  kind,
}: {
  language: ComposerLanguage;
  kind: LearningResetKind;
}) {
  const [confirming, setConfirming] = useState(false);
  const copy = RESET_COPY[language] ?? RESET_COPY["en-US"];
  const label =
    kind === "plan"
      ? copy.clearPlan
      : kind === "practice"
        ? copy.resetPractice
        : copy.clearReviews;
  const prompt =
    kind === "plan"
      ? copy.clearPlanPrompt
      : kind === "practice"
        ? copy.resetPracticePrompt
        : copy.clearReviewsPrompt;

  const dispatch = () => {
    setConfirming(false);
    if (kind === "plan") {
      postMessage({
        type: "command/execute",
        payload: { commandId: "trainer.plan.clear", payload: { reason: "learner_clear_ui" } },
      });
      return;
    }
    if (kind === "practice") {
      postMessage({
        type: "command/execute",
        payload: {
          commandId: "trainer.training.reset",
          payload: { includeReviews: false, reason: "learner_reset_ui" },
        },
      });
      return;
    }
    postMessage({
      type: "command/execute",
      payload: { commandId: "trainer.training.reviewsClear", payload: { reason: "learner_clear_reviews_ui" } },
    });
  };

  if (confirming) {
    return (
      <div className="learning-drawer__confirm-bar" role="status" data-learning-reset-confirm={kind}>
        <span className="learning-drawer__confirm-text">{prompt}</span>
        <button
          type="button"
          className="button button--ghost button--compact learning-drawer__danger-btn"
          data-learning-reset-confirm-ok={kind}
          onClick={dispatch}
        >
          {copy.confirm}
        </button>
        <button
          type="button"
          className="button button--ghost button--compact"
          data-learning-reset-confirm-cancel={kind}
          onClick={() => setConfirming(false)}
        >
          {copy.cancel}
        </button>
      </div>
    );
  }

  return (
    <button
      type="button"
      className="button button--ghost button--compact learning-drawer__danger-btn"
      data-learning-reset={kind}
      onClick={() => setConfirming(true)}
    >
      {label}
    </button>
  );
}

function LearningManageDisclosure({
  language,
  scope,
  children,
}: {
  language: ComposerLanguage;
  scope: "plan" | "practice";
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const copy = RESET_COPY[language] ?? RESET_COPY["en-US"];
  return (
    <div className="learning-drawer__manage-wrap" data-learning-manage-scope={scope}>
      <div id={panelId} className="learning-drawer__manage-actions" hidden={!open}>
        {open ? children : null}
      </div>
      <button
        type="button"
        className="learning-drawer__manage-toggle"
        aria-expanded={open}
        aria-controls={panelId}
        data-learning-manage-toggle={scope}
        onClick={() => setOpen((prev) => !prev)}
      >
        {open ? copy.done : copy.manage}
      </button>
    </div>
  );
}

/** Reactive wrapper so `useLearningDrawerSections` stays hook-free and pure. */
export function LearningDrawerPlanReset({ language }: { language: ComposerLanguage }) {
  const hasFormalPlan = useTrainingStore((state) => Boolean(state.hasFormalPlan));
  return hasFormalPlan ? (
    <LearningManageDisclosure language={language} scope="plan">
      <LearningResetAction language={language} kind="plan" />
    </LearningManageDisclosure>
  ) : null;
}

export function LearningDrawerPracticeReset({
  language,
  dueCount,
}: {
  language: ComposerLanguage;
  dueCount: number;
}) {
  const hasResettablePractice = useTrainingStore((state) => {
    const training = state.workspaceTrainingState;
    return Boolean(
      training?.selectedCardId ||
      (Array.isArray(training?.trainingCardCandidates) && training.trainingCardCandidates.length > 0),
    );
  });
  if (!hasResettablePractice && dueCount <= 0) return null;
  return (
    <LearningManageDisclosure language={language} scope="practice">
      {hasResettablePractice ? <LearningResetAction language={language} kind="practice" /> : null}
      {dueCount > 0 ? <LearningResetAction language={language} kind="reviews" /> : null}
    </LearningManageDisclosure>
  );
}
