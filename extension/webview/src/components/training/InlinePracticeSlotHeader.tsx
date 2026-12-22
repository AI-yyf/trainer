import { appUiCopy } from "../../lib/i18n/appUiCopy";
import type { ComposerLanguage } from "../../lib/types";

export type InlinePracticeSlotKind = "review" | "practice" | "queue" | "library";

const SLOT_KIND_COPY: Record<ComposerLanguage, Record<InlinePracticeSlotKind, string>> = {
  "zh-CN": {
    review: "复习卡",
    practice: "练习卡",
    queue: "待复习",
    library: "练习列表",
  },
  "en-US": {
    review: "Review card",
    practice: "Practice card",
    queue: "Due review",
    library: "Practice list",
  },
  "es-ES": {
    review: "Tarjeta de repaso",
    practice: "Tarjeta de práctica",
    queue: "Repaso pendiente",
    library: "Lista de práctica",
  },
  "fr-FR": {
    review: "Carte de révision",
    practice: "Carte d'exercice",
    queue: "À revoir",
    library: "Liste d'exercices",
  },
  "de-DE": {
    review: "Wiederholungskarte",
    practice: "Übungskarte",
    queue: "Fällige Wiederholung",
    library: "Übungsliste",
  },
  "ja-JP": {
    review: "復習カード",
    practice: "練習カード",
    queue: "復習予定",
    library: "練習リスト",
  },
  "ko-KR": {
    review: "복습 카드",
    practice: "연습 카드",
    queue: "복습 예정",
    library: "연습 목록",
  },
  "pt-BR": {
    review: "Cartão de revisão",
    practice: "Cartão de prática",
    queue: "Revisão pendente",
    library: "Lista de práticas",
  },
};

export interface InlinePracticeSlotHeaderProps {
  language: ComposerLanguage;
  collapsed: boolean;
  kind: InlinePracticeSlotKind;
  summaryPrefix?: string;
  title?: string;
  contentId?: string;
  onToggle: (nextCollapsed: boolean) => void;
}

/**
 * Unified top bar for the inline practice/review slot beneath the conversation.
 * Both collapsed and expanded states live inside the same bordered card frame
 * with a 1-glance kind pill + truncated title + non-shrinking toggle button,
 * preventing an orphaned floating toggle from being bisected by the composer.
 */
export function InlinePracticeSlotHeader({
  language,
  collapsed,
  kind,
  summaryPrefix,
  title,
  contentId,
  onToggle,
}: InlinePracticeSlotHeaderProps) {
  const kindLabel = (SLOT_KIND_COPY[language] ?? SLOT_KIND_COPY["en-US"])[kind];
  const cleanTitle = title?.trim() || "";
  const headingText = summaryPrefix?.trim() || kindLabel;
  const fullSummary = cleanTitle ? `${headingText} · ${cleanTitle}` : headingText;
  const toggleLabel = appUiCopy(language, collapsed ? "展开练习" : "收起练习");

  return (
    <div
      className={`inline-practice-slot__header${collapsed ? "" : " inline-practice-slot__header--expanded"}`}
      data-inline-practice-kind={kind}
    >
      <div className="inline-practice-slot__meta" title={collapsed ? fullSummary : kindLabel}>
        <span className="inline-practice-slot__badge" data-inline-practice-badge={kind}>
          {kindLabel}
        </span>
        {collapsed ? (
          cleanTitle ? (
            <span className="inline-practice-slot__summary">{cleanTitle}</span>
          ) : summaryPrefix?.trim() && summaryPrefix.trim() !== kindLabel ? (
            <span className="inline-practice-slot__summary">{summaryPrefix.trim()}</span>
          ) : null
        ) : null}
      </div>
      <button
        type="button"
        className="inline-practice-slot__toggle"
        data-inline-practice-toggle="true"
        aria-expanded={collapsed ? "false" : "true"}
        aria-controls={!collapsed ? contentId : undefined}
        onClick={() => onToggle(!collapsed)}
      >
        {toggleLabel}
      </button>
    </div>
  );
}
