import { memo } from "react";

import { trainerCommands } from "../../../../../shared/src/commands";
import type { TrainerMessagePart, TrainerToolActivity } from "../../../../../shared/src/protocol";
import { useTrainingStore, useWorkspaceStore } from "../../stores";
import type { ComposerLanguage } from "../../lib/types";
import { postMessage } from "../../lib/vscode";

export interface CoachInlineCardSummary {
  cardId?: string;
  cardType: "flash" | "practice";
  title: string;
  preview?: string;
  meta?: string;
}

interface CoachInlineCardCopy {
  reviewBadge: string;
  practiceBadge: string;
  openReview: string;
  openPractice: string;
  untitledReview: string;
  untitledPractice: string;
  choicesCount: (count: number) => string;
}

const COPY: Record<ComposerLanguage, CoachInlineCardCopy> = {
  "zh-CN": {
    reviewBadge: "复习卡",
    practiceBadge: "练习卡",
    openReview: "开始复习",
    openPractice: "打开练习",
    untitledReview: "复习卡片",
    untitledPractice: "练习卡片",
    choicesCount: (n) => `${n} 个选项`,
  },
  "en-US": {
    reviewBadge: "Review card",
    practiceBadge: "Practice card",
    openReview: "Start review",
    openPractice: "Open practice",
    untitledReview: "Review card",
    untitledPractice: "Practice card",
    choicesCount: (n) => `${n} choices`,
  },
  "es-ES": {
    reviewBadge: "Tarjeta de repaso",
    practiceBadge: "Tarjeta de práctica",
    openReview: "Iniciar repaso",
    openPractice: "Abrir práctica",
    untitledReview: "Tarjeta de repaso",
    untitledPractice: "Tarjeta de práctica",
    choicesCount: (n) => `${n} opciones`,
  },
  "fr-FR": {
    reviewBadge: "Carte de révision",
    practiceBadge: "Carte d'exercice",
    openReview: "Commencer la révision",
    openPractice: "Ouvrir l'exercice",
    untitledReview: "Carte de révision",
    untitledPractice: "Carte d'exercice",
    choicesCount: (n) => `${n} choix`,
  },
  "de-DE": {
    reviewBadge: "Wiederholungskarte",
    practiceBadge: "Übungskarte",
    openReview: "Wiederholung starten",
    openPractice: "Übung öffnen",
    untitledReview: "Wiederholungskarte",
    untitledPractice: "Übungskarte",
    choicesCount: (n) => `${n} Optionen`,
  },
  "ja-JP": {
    reviewBadge: "復習カード",
    practiceBadge: "練習カード",
    openReview: "復習を始める",
    openPractice: "練習を開く",
    untitledReview: "復習カード",
    untitledPractice: "練習カード",
    choicesCount: (n) => `${n} 件の選択肢`,
  },
  "ko-KR": {
    reviewBadge: "복습 카드",
    practiceBadge: "연습 카드",
    openReview: "복습 시작",
    openPractice: "연습 열기",
    untitledReview: "복습 카드",
    untitledPractice: "연습 카드",
    choicesCount: (n) => `선택지 ${n}개`,
  },
  "pt-BR": {
    reviewBadge: "Cartão de revisão",
    practiceBadge: "Cartão de prática",
    openReview: "Iniciar revisão",
    openPractice: "Abrir prática",
    untitledReview: "Cartão de revisão",
    untitledPractice: "Cartão de prática",
    choicesCount: (n) => `${n} opções`,
  },
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function cleanText(value: unknown, maxLength = 140): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.replace(/\s+/g, " ").trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxLength ? `${trimmed.slice(0, maxLength - 1).trimEnd()}…` : trimmed;
}

function normalizeCardType(rawType: unknown, action?: unknown): "flash" | "practice" {
  const lowered = typeof rawType === "string" ? rawType.trim().toLowerCase() : "";
  if (lowered === "flash" || lowered === "flashcard" || lowered === "review" || lowered === "quiz") {
    return "flash";
  }
  if (lowered === "practice" || lowered === "drill" || lowered === "exercise") {
    return "practice";
  }
  const act = typeof action === "string" ? action.trim().toLowerCase() : "";
  if (act === "create_review_card" || act === "schedule_review") {
    return "flash";
  }
  return "practice";
}

function summaryFromCardObject(
  card: Record<string, unknown>,
  fallbackType: "flash" | "practice",
  fallbackId: string | undefined,
  language: ComposerLanguage,
): CoachInlineCardSummary | undefined {
  const copy = COPY[language] ?? COPY["en-US"];
  const cardId =
    cleanText(card.cardId ?? card.card_id ?? card.id, 96) ?? fallbackId;
  const cardType = normalizeCardType(card.cardType ?? card.card_type ?? card.type, fallbackType);
  const title =
    cleanText(card.title ?? card.focusArea ?? card.focus_area ?? card.targetSkill ?? card.target_skill, 96) ??
    (cardType === "flash" ? copy.untitledReview : copy.untitledPractice);
  const preview = cleanText(
    card.question ??
      card.prompt ??
      card.problemStatement ??
      card.problem_statement ??
      card.deliverable ??
      card.whyNow ??
      card.why_now,
    140,
  );
  const options = Array.isArray(card.choices)
    ? card.choices
    : Array.isArray(card.options)
      ? card.options
      : undefined;
  const meta =
    options && options.length >= 2
      ? copy.choicesCount(options.length)
      : cleanText(card.focusArea ?? card.focus_area ?? card.targetSkill ?? card.target_skill, 64);
  if (!cardId && !preview && title === (cardType === "flash" ? copy.untitledReview : copy.untitledPractice)) {
    return undefined;
  }
  return {
    ...(cardId ? { cardId } : {}),
    cardType,
    title,
    ...(preview && preview !== title ? { preview } : {}),
    ...(meta && meta !== title ? { meta } : {}),
  };
}

function extractCardsFromToolPayload(
  payload: unknown,
  language: ComposerLanguage,
  args?: Record<string, unknown>,
): CoachInlineCardSummary[] {
  const rec = asRecord(payload);
  if (!rec || rec.ok === false || rec.skipped === true || rec.cancelled === true) {
    return [];
  }
  const action = rec.action ?? args?.action;
  const fallbackType = normalizeCardType(rec.card_type ?? rec.cardType ?? args?.card_type ?? args?.cardType, action);
  const fallbackId = cleanText(rec.card_id ?? rec.cardId, 96);
  const out: CoachInlineCardSummary[] = [];

  if (Array.isArray(rec.cards)) {
    for (const entry of rec.cards) {
      const cardRec = asRecord(entry);
      if (cardRec) {
        const item = summaryFromCardObject(cardRec, fallbackType, undefined, language);
        if (item) out.push(item);
      }
    }
  }
  const singleCard = asRecord(rec.card);
  if (singleCard) {
    const item = summaryFromCardObject(singleCard, fallbackType, fallbackId, language);
    if (item) out.push(item);
  } else if (
    rec.card_created === true ||
    rec.cardCreated === true ||
    fallbackId ||
    action === "create_review_card" ||
    action === "create_practice_card"
  ) {
    const copy = COPY[language] ?? COPY["en-US"];
    const title =
      cleanText(rec.title ?? args?.title ?? args?.focus_area ?? args?.topic, 96) ??
      (fallbackType === "flash" ? copy.untitledReview : copy.untitledPractice);
    const preview = cleanText(
      rec.question ??
        rec.prompt ??
        rec.problem_statement ??
        rec.deliverable ??
        args?.question ??
        args?.prompt ??
        args?.deliverable ??
        rec.summary,
      140,
    );
    if (fallbackId || rec.card_created === true || rec.cardCreated === true) {
      out.push({
        ...(fallbackId ? { cardId: fallbackId } : {}),
        cardType: fallbackType,
        title,
        ...(preview && preview !== title ? { preview } : {}),
      });
    }
  }
  return out;
}

/**
 * Extracts deduplicated Review & Practice cards created or attached during a
 * Coach turn so the learner sees interactive card entries inline in the feed.
 */
export function extractCoachInlineCards(
  parts: TrainerMessagePart[] | undefined,
  language: ComposerLanguage = "en-US",
  activities?: TrainerToolActivity[],
): CoachInlineCardSummary[] {
  const results: CoachInlineCardSummary[] = [];
  const seenKeys = new Set<string>();
  const push = (item: CoachInlineCardSummary | undefined) => {
    if (!item) return;
    const dedupKey = item.cardId
      ? `id:${item.cardId}`
      : `title:${item.cardType}:${item.title.toLowerCase()}`;
    if (seenKeys.has(dedupKey)) return;
    seenKeys.add(dedupKey);
    results.push(item);
  };

  for (const part of parts ?? []) {
    if (part.type === "training_card") {
      const raw = part as TrainerMessagePart & Record<string, unknown>;
      const cardType = normalizeCardType(raw.cardType ?? raw.card_type);
      const copy = COPY[language] ?? COPY["en-US"];
      const cardId = cleanText(part.cardId ?? raw.card_id, 96);
      const title =
        cleanText(part.title, 96) ??
        (cardType === "flash" ? copy.untitledReview : copy.untitledPractice);
      const preview = cleanText(part.deliverable ?? part.whyNow ?? part.validationMethod, 140);
      push({
        ...(cardId ? { cardId } : {}),
        cardType,
        title,
        ...(preview && preview !== title ? { preview } : {}),
      });
    } else if (part.type === "tool_result") {
      for (const item of extractCardsFromToolPayload(part.result, language)) {
        push(item);
      }
    }
  }

  for (const activity of activities ?? []) {
    if (activity.status === "failed" || activity.status === "skipped") continue;
    for (const item of extractCardsFromToolPayload(activity.result, language, activity.args)) {
      push(item);
    }
  }

  return results;
}

export function cardIdFromToolActivity(activity: TrainerToolActivity): string | undefined {
  const rec = asRecord(activity.result);
  if (!rec || rec.ok === false || rec.skipped === true || rec.cancelled === true) {
    return undefined;
  }
  const singleCard = asRecord(rec.card);
  return cleanText(
    rec.card_id ?? rec.cardId ?? singleCard?.cardId ?? singleCard?.card_id ?? singleCard?.id,
    96,
  );
}

/**
 * Activates a saved Review/Practice card and focuses the interactive card
 * surface (expanding the inline Coach practice slot when present, or opening
 * the Practice drawer as a fallback).
 */
export function openCoachTrainingCard(cardId?: string): void {
  const store = useWorkspaceStore.getState();
  store.closeLearningDrawer();
  if (cardId) {
    const selectedCardId = useTrainingStore.getState().workspaceTrainingState?.selectedCardId;
    useTrainingStore.setState({ requestedTrainingCardId: cardId });
    if (cardId !== selectedCardId && typeof window !== "undefined") {
      postMessage({
        type: "command/execute",
        payload: { commandId: trainerCommands.trainingCardLibrary, payload: { cardId, action: "start" } },
      });
    }
  }
  if (typeof document === "undefined") return;
  const expandAndScroll = (slot: HTMLElement) => {
    if (slot.dataset.inlinePracticeCollapsed === "true") {
      slot.querySelector<HTMLButtonElement>('[data-inline-practice-toggle="true"]')?.click();
    }
    const scroll = () => document.querySelector('[data-inline-practice="true"]')?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") window.requestAnimationFrame(scroll);
    else scroll();
  };
  const inlineSlot = document.querySelector<HTMLElement>('[data-inline-practice="true"]');
  if (inlineSlot) { expandAndScroll(inlineSlot); return; }
  if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
    store.openLearningDrawer("practice");
    return;
  }
  const waitForSlot = (framesLeft: number) => {
    const nextSlot = document.querySelector<HTMLElement>('[data-inline-practice="true"]');
    if (nextSlot) { expandAndScroll(nextSlot); return; }
    if (framesLeft > 0) window.requestAnimationFrame(() => waitForSlot(framesLeft - 1));
    else store.openLearningDrawer("practice");
  };
  window.requestAnimationFrame(() => waitForSlot(1));
}

export const CoachInlineCardStrip = memo(function CoachInlineCardStrip({
  cards,
  language = "en-US",
}: {
  cards: CoachInlineCardSummary[];
  language?: ComposerLanguage;
}) {
  if (cards.length === 0) return null;
  const copy = COPY[language] ?? COPY["en-US"];
  return (
    <div className="coach-inline-cards" data-testid="coach-inline-cards">
      {cards.map((card, index) => {
        const isReview = card.cardType === "flash";
        return (
          <div
            key={card.cardId ?? `${card.cardType}-${index}`}
            className={`coach-inline-card coach-inline-card--${card.cardType}`}
            data-testid="coach-inline-card"
            data-card-type={card.cardType}
            data-card-id={card.cardId}
          >
            <div className="coach-inline-card__body">
              <div className="coach-inline-card__head">
                <span className="coach-inline-card__eyebrow">
                  {isReview ? copy.reviewBadge : copy.practiceBadge}
                </span>
                {card.meta ? <span className="coach-inline-card__meta">{card.meta}</span> : null}
              </div>
              <strong className="coach-inline-card__title">{card.title}</strong>
              {card.preview ? <p className="coach-inline-card__preview">{card.preview}</p> : null}
            </div>
            <button
              type="button"
              className="coach-inline-card__action"
              data-testid="coach-inline-card-open"
              onClick={() => openCoachTrainingCard(card.cardId)}
            >
              <span>{isReview ? copy.openReview : copy.openPractice}</span>
              <span className="coach-inline-card__arrow" aria-hidden="true">→</span>
            </button>
          </div>
        );
      })}
    </div>
  );
});
