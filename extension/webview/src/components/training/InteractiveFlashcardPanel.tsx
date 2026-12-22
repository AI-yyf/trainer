import { useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";

import { trainerCommands } from "../../../../../shared/src/commands";
import { useTrainingStore } from "../../stores";
import type { ComposerLanguage, TrainingCardCandidate } from "../../lib/types";
import { postMessage } from "../../lib/vscode";
import {
  detectBlankCount,
  isEditableKeyTarget,
  normalizeFlashAnswerMode,
  resolveFlashChoiceIndexFromKey,
  resolveFlashRatingFromKey,
  resolveNextRadioIndex,
} from "./flashcardHelpers";
import {
  FlashcardFeedbackSection,
  FlashcardRecallSection,
  FlashcardStructuredControls,
} from "./InteractiveFlashcardControls";
import {
  interactiveFlashcardCopy,
  type FlashRecallRating,
} from "./interactiveFlashcardCopy";
import { trainingPolishCopy } from "./trainingPolishCopy";

export { normalizeFlashAnswerMode };

export interface FlashcardAnswerSubmission {
  cardId: string;
  learnerAnswer: string;
  selectedOptionIndex?: number;
  selectedOptionIndices?: number[];
  fillBlankAnswers?: Record<number, string>;
  sortOrder?: number[];
  rating?: FlashRecallRating;
}

export interface InteractiveFlashcardPanelProps {
  language: ComposerLanguage;
  cardId?: string;
  promptText?: string;
  selectedCardStatus?: string;
  busy?: boolean;
  response?: ReactNode;
  cardOverride?: Pick<
    TrainingCardCandidate,
    "cardId" | "type" | "answerMode" | "choices" | "expectedAnswer" | "learnerAnswer" | "status" | "question"
  >;
  onSubmitAnswer?: (payload: FlashcardAnswerSubmission) => void | Promise<boolean>;
  onRetryCard?: (cardId: string) => void;
}

export function InteractiveFlashcardPanel({
  language,
  cardId,
  promptText,
  selectedCardStatus,
  busy = false,
  response,
  cardOverride,
  onSubmitAnswer,
  onRetryCard,
}: InteractiveFlashcardPanelProps) {
  const copy = interactiveFlashcardCopy(language);
  const storeCard = useTrainingStore((state) => {
    const training = state.workspaceTrainingState;
    if (!training || !cardId) return undefined;
    const candidate = training.trainingCardCandidates?.find((item) => item.cardId === cardId);
    if (candidate) return candidate;
    const routeCard = training.activeTrainingCardRouting?.selectedCard;
    return routeCard?.cardId === cardId ? routeCard : undefined;
  });

  const activeCard = cardOverride ?? storeCard;
  const resolvedCardId = cardId ?? activeCard?.cardId ?? "";
  const choices = useMemo(
    () => (activeCard?.choices ?? []).map((item) => item.trim()).filter(Boolean),
    [activeCard?.choices],
  );
  const mode = normalizeFlashAnswerMode(activeCard?.answerMode, choices);
  const blankCount = useMemo(
    () => (mode === "fill_blank" ? detectBlankCount(promptText ?? activeCard?.question) : 0),
    [activeCard?.question, mode, promptText],
  );

  const choicesKey = choices.join("\u0000");
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [selectedIndices, setSelectedIndices] = useState<number[]>([]);
  const [blankValues, setBlankValues] = useState<string[]>([]);
  const [sortOrder, setSortOrder] = useState<number[]>([]);
  const [lastSubmission, setLastSubmission] = useState<FlashcardAnswerSubmission | null>(null);
  const [recordedRating, setRecordedRating] = useState<FlashRecallRating | null>(null);
  const [answerRevealed, setAnswerRevealed] = useState(false);
  const [selfMarkedAgain, setSelfMarkedAgain] = useState(false);
  const [localBusy, setLocalBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const effectiveBusy = busy || localBusy;

  useEffect(() => {
    setSelectedIndex(null);
    setSelectedIndices([]);
    setBlankValues(Array.from({ length: Math.max(1, blankCount) }, () => ""));
    setSortOrder(choices.map((_, index) => index));
    setSubmitError(null);
  }, [resolvedCardId, blankCount, choicesKey]);

  useEffect(() => {
    setLastSubmission(null);
    setRecordedRating(null);
    setAnswerRevealed(false);
    setSelfMarkedAgain(false);
    setSubmitError(null);
  }, [resolvedCardId]);

  const cardStatus = activeCard && "status" in activeCard ? activeCard.status : undefined;
  const effectiveStatus = (selectedCardStatus ?? cardStatus ?? "").trim().toLowerCase();
  const isOpenAttempt = !effectiveStatus || effectiveStatus === "active" || effectiveStatus === "candidate";
  const isRetryRequired = effectiveStatus === "needs_primer";
  const hasSubmitted =
    !isOpenAttempt &&
    (effectiveStatus === "answered" || effectiveStatus === "reviewed" || isRetryRequired);

  const dispatchSubmission = async (payload: FlashcardAnswerSubmission): Promise<boolean> => {
    if (!payload.cardId || effectiveBusy) return false;
    setLastSubmission(payload);
    setSubmitError(null);
    if (onSubmitAnswer) {
      setLocalBusy(true);
      try {
        const ok = await onSubmitAnswer(payload);
        if (ok === false) {
          setSubmitError(trainingPolishCopy(language).flashSubmitFailed);
          return false;
        }
        return true;
      } catch {
        setSubmitError(trainingPolishCopy(language).flashSubmitFailed);
        return false;
      } finally {
        setLocalBusy(false);
      }
    }
    postMessage({
      type: "command/execute",
      payload: {
        commandId: trainerCommands.trainingFlashcardAnswer,
        payload,
      },
    });
    return true;
  };

  const handleSubmitStructured = () => {
    if (!resolvedCardId || effectiveBusy) return;
    if (mode === "single_choice" || mode === "true_false") {
      if (selectedIndex === null || selectedIndex < 0 || selectedIndex >= choices.length) return;
      void dispatchSubmission({
        cardId: resolvedCardId,
        selectedOptionIndex: selectedIndex,
        learnerAnswer: choices[selectedIndex] ?? "",
      });
      return;
    }
    if (mode === "multiple_choice") {
      const sorted = [...selectedIndices].sort((left, right) => left - right);
      if (sorted.length === 0) return;
      void dispatchSubmission({
        cardId: resolvedCardId,
        selectedOptionIndices: sorted,
        learnerAnswer: sorted.map((index) => choices[index] ?? "").filter(Boolean).join("; "),
      });
      return;
    }
    if (mode === "fill_blank") {
      const fillBlankAnswers: Record<number, string> = {};
      const cleaned: string[] = [];
      for (let index = 0; index < blankCount; index += 1) {
        const value = (blankValues[index] ?? "").trim();
        fillBlankAnswers[index] = value;
        if (value) cleaned.push(value);
      }
      if (cleaned.length === 0) return;
      void dispatchSubmission({
        cardId: resolvedCardId,
        fillBlankAnswers,
        learnerAnswer: cleaned.join(" | "),
      });
      return;
    }
    if (mode === "sorting") {
      const order = sortOrder.length === choices.length ? sortOrder : choices.map((_, index) => index);
      if (order.length === 0) return;
      void dispatchSubmission({
        cardId: resolvedCardId,
        sortOrder: order,
        learnerAnswer: order.map((index) => choices[index] ?? "").filter(Boolean).join(" -> "),
      });
    }
  };

  const handleRateRecall = (rating: FlashRecallRating) => {
    if (!resolvedCardId || effectiveBusy || isRetryRequired) return;
    const learnerAnswer = activeCard?.learnerAnswer?.trim() || lastSubmission?.learnerAnswer?.trim() || "";
    void dispatchSubmission({
      cardId: resolvedCardId,
      learnerAnswer,
      rating,
    }).then((ok) => {
      if (ok) setRecordedRating(rating);
    });
  };

  const handleRetry = () => {
    if (!resolvedCardId || effectiveBusy) return;
    setSelectedIndex(null);
    setSelectedIndices([]);
    setBlankValues(Array.from({ length: Math.max(1, blankCount) }, () => ""));
    setSortOrder(choices.map((_, index) => index));
    setRecordedRating(null);
    setAnswerRevealed(false);
    setSelfMarkedAgain(false);
    setSubmitError(null);
    if (onRetryCard) {
      onRetryCard(resolvedCardId);
      return;
    }
    postMessage({
      type: "command/execute",
      payload: {
        commandId: trainerCommands.trainingCardStatusTransition,
        payload: {
          cardId: resolvedCardId,
          newStatus: "active",
          reason: "retry_flashcard",
        },
      },
    });
  };

  const moveSortItem = (position: number, delta: -1 | 1) => {
    const target = position + delta;
    const base = sortOrder.length === choices.length ? [...sortOrder] : choices.map((_, index) => index);
    if (target < 0 || target >= base.length) return;
    const [moved] = base.splice(position, 1);
    base.splice(target, 0, moved);
    setSortOrder(base);
  };

  const toggleMultiChoice = (index: number) => {
    setSelectedIndices((current) =>
      current.includes(index) ? current.filter((item) => item !== index) : [...current, index],
    );
  };

  const handleChangeBlank = (index: number, nextValue: string) => {
    setBlankValues((current) => {
      const next = Array.from({ length: blankCount }, (_, idx) => current[idx] ?? "");
      next[index] = nextValue;
      return next;
    });
  };

  const canSubmitStructured =
    mode === "single_choice" || mode === "true_false"
      ? selectedIndex !== null
      : mode === "multiple_choice"
        ? selectedIndices.length > 0
        : mode === "fill_blank"
          ? blankValues.some((value) => value.trim().length > 0)
          : mode === "sorting"
            ? choices.length > 1
            : false;

  const showInteractiveControls = isOpenAttempt || isRetryRequired;
  const isTextRetryView = mode === "text" && (selfMarkedAgain || isRetryRequired);
  const showFeedback = hasSubmitted || (mode === "text" && selfMarkedAgain);
  const expectedAnswerText = activeCard?.expectedAnswer?.trim() || "";
  const canPeekAnswer = showInteractiveControls && !isTextRetryView && mode === "text" && Boolean(expectedAnswerText);
  const displayedLearnerAnswer =
    hasSubmitted && !selfMarkedAgain ? activeCard?.learnerAnswer?.trim() || lastSubmission?.learnerAnswer?.trim() : undefined;
  const displayedExpectedAnswer =
    hasSubmitted && !isRetryRequired && !selfMarkedAgain ? expectedAnswerText || undefined : undefined;

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (effectiveBusy || event.metaKey || event.ctrlKey || event.altKey || isEditableKeyTarget(event.target)) return;
    const targetEl = event.target as HTMLElement | null;
    const onControl = Boolean(targetEl?.closest?.("button, a, summary"));
    const optionBtn = targetEl?.closest?.("[data-flash-choice-index]") as HTMLElement | null;
    const optionIdx = optionBtn ? Number(optionBtn.dataset.flashChoiceIndex) : Number.NaN;
    const focusOption = (idx: number) =>
      event.currentTarget.querySelector?.<HTMLButtonElement>(`[data-flash-choice-index="${idx}"]`)?.focus();
    if (hasSubmitted && !isRetryRequired && !(mode === "text" && selfMarkedAgain)) {
      const rating = resolveFlashRatingFromKey(event.key);
      if (rating) { event.preventDefault(); handleRateRecall(rating); }
      return;
    }
    if (showInteractiveControls && (mode === "single_choice" || mode === "true_false" || mode === "multiple_choice")) {
      const index = resolveFlashChoiceIndexFromKey(event.key, choices.length);
      if (index !== null) {
        event.preventDefault();
        if (mode === "multiple_choice") toggleMultiChoice(index);
        else setSelectedIndex(index);
        focusOption(index);
        return;
      }
      if ((mode === "single_choice" || mode === "true_false") && (event.target === event.currentTarget || Boolean(optionBtn) || Boolean(targetEl?.closest?.('[role="radiogroup"]')))) {
        const nextIdx = resolveNextRadioIndex(event.key, selectedIndex ?? (Number.isInteger(optionIdx) ? optionIdx : null), choices.length);
        if (nextIdx !== null) { event.preventDefault(); setSelectedIndex(nextIdx); focusOption(nextIdx); return; }
      }
      const onSelectedOption = Boolean(optionBtn) && Number.isInteger(optionIdx) && (mode === "multiple_choice" ? selectedIndices.includes(optionIdx) : optionIdx === selectedIndex);
      if (event.key === "Enter" && canSubmitStructured && (event.target === event.currentTarget || onSelectedOption || !onControl)) {
        event.preventDefault();
        handleSubmitStructured();
      }
      return;
    }
    if (canPeekAnswer && event.key === " " && !onControl) { event.preventDefault(); setAnswerRevealed((current) => !current); }
  };

  return (
    <div
      className="training-flash-panel"
      data-interactive-flashcard="true"
      data-flash-mode={mode}
      data-flash-status={effectiveStatus || "active"}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
    >
      <div className="training-flash-panel__header">
        <span className="training-flash-panel__eyebrow" data-flash-badge="true">
          {copy.modeLabels[mode]}
        </span>
      </div>

      {showInteractiveControls && mode !== "text" ? (
        <FlashcardStructuredControls
          mode={mode}
          choices={choices}
          blankCount={blankCount}
          selectedIndex={selectedIndex}
          selectedIndices={selectedIndices}
          blankValues={blankValues}
          sortOrder={sortOrder}
          busy={effectiveBusy}
          canSubmit={canSubmitStructured}
          copy={copy}
          onSelectSingle={setSelectedIndex}
          onToggleMulti={toggleMultiChoice}
          onChangeBlank={handleChangeBlank}
          onMoveSort={moveSortItem}
          onSubmit={handleSubmitStructured}
        />
      ) : null}

      {submitError ? (
        <p className="training-flash-panel__error" role="alert" data-flash-error="true">
          {submitError}
        </p>
      ) : null}

      {showInteractiveControls && mode === "text" && !isTextRetryView ? (
        <FlashcardRecallSection
          copy={copy}
          response={response}
          canPeekAnswer={canPeekAnswer}
          answerRevealed={answerRevealed}
          expectedAnswerText={expectedAnswerText}
          busy={effectiveBusy}
          onToggleReveal={() => setAnswerRevealed((current) => !current)}
          onMarkNeedReview={() =>
            void dispatchSubmission({ cardId: resolvedCardId, learnerAnswer: "", rating: "again" }).then((ok) => {
              if (ok) { setSelfMarkedAgain(true); setRecordedRating("again"); setAnswerRevealed(false); }
            })
          }
        />
      ) : null}

      {showFeedback ? (
        <FlashcardFeedbackSection
          copy={copy}
          displayedLearnerAnswer={displayedLearnerAnswer}
          displayedExpectedAnswer={displayedExpectedAnswer}
          isRetryRequired={isRetryRequired || (mode === "text" && selfMarkedAgain)}
          statusNote={mode === "text" && selfMarkedAgain ? copy.ratingRecorded : undefined}
          recordedRating={recordedRating}
          busy={effectiveBusy}
          onRetry={handleRetry}
          onRateRecall={handleRateRecall}
        />
      ) : null}
    </div>
  );
}
