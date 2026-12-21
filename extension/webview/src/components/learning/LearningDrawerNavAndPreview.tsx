import type { ComposerLanguage, LearningSection } from "../../lib/types";
import { trainingPolishCopy } from "../training/trainingPolishCopy";

interface LearningDrawerAssistCopy {
  navLabel: string;
  goalLabel: string;
  goalCaption: string;
  practiceLabel: string;
  practiceCaption: string;
  progressLabel: string;
  progressCaption: string;
  dueListLabel: string;
}

const ASSIST_COPY: Record<ComposerLanguage, LearningDrawerAssistCopy> = {
  "zh-CN": {
    navLabel: "学习分区导航",
    goalLabel: "计划",
    goalCaption: "学习与拆解当前主线",
    practiceLabel: "练习与复习",
    practiceCaption: "动手验证与间隔复习",
    progressLabel: "掌握",
    progressCaption: "仅根据已验证证据更新",
    dueListLabel: "待复习主题",
  },
  "en-US": {
    navLabel: "Learning sections",
    goalLabel: "Plan",
    goalCaption: "Learn & clarify the current step",
    practiceLabel: "Practice & Review",
    practiceCaption: "Active verification & spaced recall",
    progressLabel: "Mastery",
    progressCaption: "Updated only from verified checks",
    dueListLabel: "Due topics",
  },
  "es-ES": {
    navLabel: "Secciones de aprendizaje",
    goalLabel: "Plan",
    goalCaption: "Aprender y aclarar el paso actual",
    practiceLabel: "Práctica y repaso",
    practiceCaption: "Verificación activa y repaso espaciado",
    progressLabel: "Dominio",
    progressCaption: "Actualizado solo con comprobaciones verificadas",
    dueListLabel: "Temas pendientes",
  },
  "fr-FR": {
    navLabel: "Sections d'apprentissage",
    goalLabel: "Plan",
    goalCaption: "Apprendre et clarifier l'étape actuelle",
    practiceLabel: "Pratique et révision",
    practiceCaption: "Vérification active et rappel espacé",
    progressLabel: "Maîtrise",
    progressCaption: "Mis à jour uniquement après vérification",
    dueListLabel: "Sujets à revoir",
  },
  "de-DE": {
    navLabel: "Lernbereiche",
    goalLabel: "Plan",
    goalCaption: "Aktuellen Schritt verstehen und strukturieren",
    practiceLabel: "Übung & Wiederholung",
    practiceCaption: "Aktive Prüfung & verteilte Wiederholung",
    progressLabel: "Beherrschung",
    progressCaption: "Aktualisiert sich nur durch geprüfte Nachweise",
    dueListLabel: "Fällige Themen",
  },
  "ja-JP": {
    navLabel: "学習セクション",
    goalLabel: "計画",
    goalCaption: "現在のステップを学び整理する",
    practiceLabel: "練習と復習",
    practiceCaption: "実践検証と間隔反復",
    progressLabel: "習得",
    progressCaption: "検証済みの結果のみで更新",
    dueListLabel: "復習予定のトピック",
  },
  "ko-KR": {
    navLabel: "학습 섹션",
    goalLabel: "계획",
    goalCaption: "현재 단계를 학습하고 정리",
    practiceLabel: "연습 및 복습",
    practiceCaption: "직접 검증과 간격 복습",
    progressLabel: "숙달",
    progressCaption: "검증된 증거로만 업데이트",
    dueListLabel: "복습 예정 주제",
  },
  "pt-BR": {
    navLabel: "Seções de aprendizado",
    goalLabel: "Plano",
    goalCaption: "Aprender e esclarecer a etapa atual",
    practiceLabel: "Prática e revisão",
    practiceCaption: "Verificação ativa e revisão espaçada",
    progressLabel: "Domínio",
    progressCaption: "Atualizado apenas por verificações confirmadas",
    dueListLabel: "Tópicos pendentes",
  },
};

export function learningDrawerAssistCopy(language: ComposerLanguage): LearningDrawerAssistCopy {
  return ASSIST_COPY[language] ?? ASSIST_COPY["en-US"];
}

export function LearningDrawerJumpNav({
  language,
  activeSection,
  dueCount,
  onJump,
}: {
  language: ComposerLanguage;
  activeSection: LearningSection;
  dueCount: number;
  onJump: (section: LearningSection) => void;
}) {
  const copy = learningDrawerAssistCopy(language);
  const items: Array<{ id: LearningSection; label: string; count?: number }> = [
    { id: "goal", label: copy.goalLabel },
    { id: "practice", label: copy.practiceLabel, count: dueCount > 0 ? dueCount : undefined },
    { id: "progress", label: copy.progressLabel },
  ];
  return (
    <nav
      className="learning-drawer__jump-nav"
      aria-label={copy.navLabel}
      data-testid="learning-drawer-jump-nav"
    >
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          className={`learning-drawer__jump-pill${activeSection === item.id ? " is-active" : ""}`}
          aria-current={activeSection === item.id ? "location" : undefined}
          onClick={() => onJump(item.id)}
        >
          <span>{item.label}</span>
          {item.count ? (
            <span className="learning-drawer__jump-badge">{item.count}</span>
          ) : null}
        </button>
      ))}
    </nav>
  );
}

export interface LearningDrawerDueTopicItem {
  concept?: string;
  title: string;
  meta?: string;
  focusArea?: string;
  taskHint?: string;
}

export function LearningDrawerDuePreview({
  language,
  items,
  onStartItem,
}: {
  language: ComposerLanguage;
  items: LearningDrawerDueTopicItem[];
  onStartItem?: (item: LearningDrawerDueTopicItem) => void;
}) {
  const validItems = items.filter((item) => item.title.trim());
  const visible = validItems.slice(0, 3);
  const remaining = validItems.length - visible.length;
  if (visible.length === 0) {
    return null;
  }
  const copy = learningDrawerAssistCopy(language);
  const polish = trainingPolishCopy(language);
  return (
    <ul
      className="learning-drawer__due-preview"
      aria-label={copy.dueListLabel}
      data-testid="learning-drawer-due-preview"
    >
      {visible.map((item) => (
        <li key={item.concept ?? item.title} className="learning-drawer__due-preview-row">
          {onStartItem ? (
            <button
              type="button"
              className="button button--ghost button--compact learning-drawer__due-preview-title"
              data-due-topic-concept={item.concept ?? item.title}
              onClick={() => onStartItem(item)}
            >
              {item.title}
            </button>
          ) : (
            <span className="learning-drawer__due-preview-title">{item.title}</span>
          )}
          {item.meta ? (
            <span className="learning-drawer__due-preview-meta">{item.meta}</span>
          ) : null}
        </li>
      ))}
      {remaining > 0 ? (
        <li className="learning-drawer__due-preview-row learning-drawer__due-preview-more muted">
          {polish.moreDueCount(remaining)}
        </li>
      ) : null}
    </ul>
  );
}
