import { useId, type ReactNode } from "react";
import { choiceLetter, flashAnswersEquivalent } from "./flashcardHelpers";
import type {
  FlashRecallRating,
  InteractiveFlashcardCopy,
  NormalizedFlashAnswerMode,
} from "./interactiveFlashcardCopy";

const FSRS_RATINGS: readonly FlashRecallRating[] = ["again", "hard", "good", "easy"];

export function FlashcardStructuredControls({
  mode,
  choices,
  blankCount,
  selectedIndex,
  selectedIndices,
  blankValues,
  sortOrder,
  busy,
  canSubmit,
  copy,
  onSelectSingle,
  onToggleMulti,
  onChangeBlank,
  onMoveSort,
  onSubmit,
}: {
  mode: NormalizedFlashAnswerMode;
  choices: readonly string[];
  blankCount: number;
  selectedIndex: number | null;
  selectedIndices: readonly number[];
  blankValues: readonly string[];
  sortOrder: readonly number[];
  busy: boolean;
  canSubmit: boolean;
  copy: InteractiveFlashcardCopy;
  onSelectSingle: (index: number) => void;
  onToggleMulti: (index: number) => void;
  onChangeBlank: (index: number, value: string) => void;
  onMoveSort: (position: number, delta: -1 | 1) => void;
  onSubmit: () => void;
}) {
  if (mode === "single_choice" || mode === "true_false") {
    return (
      <div className="training-flash-panel__choices" role="radiogroup" aria-label={copy.modeLabels[mode]}>
        <div className="training-flash-panel__option-list">
          {choices.map((choice, index) => {
            const selected = selectedIndex === index;
            return (
              <button
                key={`${index}-${choice}`}
                type="button"
                role="radio"
                aria-checked={selected}
                className={`training-flash-panel__option${selected ? " is-selected" : ""}`}
                data-flash-choice-index={index}
                disabled={busy}
                onClick={() => onSelectSingle(index)}
              >
                <kbd className="training-flash-panel__keycap" aria-hidden="true">
                  {choiceLetter(index)}
                </kbd>
                <span className="training-flash-panel__option-text">{choice}</span>
              </button>
            );
          })}
        </div>
        <div className="training-flash-panel__actions">
          <button
            type="button"
            className="button button--primary"
            data-flash-submit="true"
            disabled={busy || !canSubmit}
            onClick={onSubmit}
          >
            {copy.submitAnswer}
          </button>
        </div>
      </div>
    );
  }

  if (mode === "multiple_choice") {
    return (
      <div className="training-flash-panel__choices" role="group" aria-label={copy.modeLabels[mode]}>
        <div className="training-flash-panel__option-list">
          {choices.map((choice, index) => {
            const checked = selectedIndices.includes(index);
            return (
              <button
                key={`${index}-${choice}`}
                type="button"
                role="checkbox"
                aria-checked={checked}
                className={`training-flash-panel__option training-flash-panel__option--multi${checked ? " is-selected" : ""}`}
                data-flash-choice-index={index}
                disabled={busy}
                onClick={() => onToggleMulti(index)}
              >
                <kbd className="training-flash-panel__keycap" aria-hidden="true">
                  {choiceLetter(index)}
                </kbd>
                <span className="training-flash-panel__option-text">{choice}</span>
                <span className="training-flash-panel__option-check" aria-hidden="true">
                  {checked ? "✓" : ""}
                </span>
              </button>
            );
          })}
        </div>
        <div className="training-flash-panel__actions">
          <button
            type="button"
            className="button button--primary"
            data-flash-submit="true"
            disabled={busy || !canSubmit}
            onClick={onSubmit}
          >
            {copy.submitAnswer}
          </button>
        </div>
      </div>
    );
  }

  if (mode === "fill_blank") {
    return (
      <div className="training-flash-panel__blanks" role="group" aria-label={copy.modeLabels[mode]}>
        {Array.from({ length: blankCount }, (_, index) => (
          <label key={index} className="training-flash-panel__blank-row">
            <span className="training-flash-panel__blank-label">{copy.blankLabel(index)}</span>
            <input
              type="text"
              className="training-flash-panel__blank-input"
              data-flash-blank-index={index}
              value={blankValues[index] ?? ""}
              placeholder={copy.blankPlaceholder}
              disabled={busy}
              onChange={(event) => onChangeBlank(index, event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && canSubmit && !busy) {
                  event.preventDefault();
                  onSubmit();
                }
              }}
            />
          </label>
        ))}
        <div className="training-flash-panel__actions">
          <button
            type="button"
            className="button button--primary"
            data-flash-submit="true"
            disabled={busy || !canSubmit}
            onClick={onSubmit}
          >
            {copy.submitAnswer}
          </button>
        </div>
      </div>
    );
  }

  if (mode === "sorting") {
    const ordered = sortOrder.length === choices.length ? sortOrder : choices.map((_, index) => index);
    return (
      <div className="training-flash-panel__sorting" role="group" aria-label={copy.modeLabels[mode]}>
        <ol className="training-flash-panel__sort-list" data-flash-sort-list="true">
          {ordered.map((choiceIdx, position) => (
            <li
              key={`${choiceIdx}-${choices[choiceIdx] ?? ""}`}
              className="training-flash-panel__sort-item"
              data-flash-sort-position={position}
            >
              <span className="training-flash-panel__keycap" aria-hidden="true">
                {position + 1}
              </span>
              <span className="training-flash-panel__sort-label">{choices[choiceIdx] ?? ""}</span>
              <span className="training-flash-panel__sort-controls">
                <button
                  type="button"
                  className="button button--ghost button--micro training-flash-panel__sort-btn"
                  data-flash-sort-move="up"
                  aria-label={copy.moveUp}
                  title={copy.moveUp}
                  disabled={busy || position === 0}
                  onClick={() => onMoveSort(position, -1)}
                >
                  <span aria-hidden="true">↑</span>
                </button>
                <button
                  type="button"
                  className="button button--ghost button--micro training-flash-panel__sort-btn"
                  data-flash-sort-move="down"
                  aria-label={copy.moveDown}
                  title={copy.moveDown}
                  disabled={busy || position === choices.length - 1}
                  onClick={() => onMoveSort(position, 1)}
                >
                  <span aria-hidden="true">↓</span>
                </button>
              </span>
            </li>
          ))}
        </ol>
        <div className="training-flash-panel__actions">
          <button
            type="button"
            className="button button--primary"
            data-flash-submit="true"
            disabled={busy || !canSubmit}
            onClick={onSubmit}
          >
            {copy.submitAnswer}
          </button>
        </div>
      </div>
    );
  }

  return null;
}

export function FlashcardRecallSection({
  copy,
  response,
  canPeekAnswer,
  answerRevealed,
  expectedAnswerText,
  busy,
  onToggleReveal,
  onMarkNeedReview,
}: {
  copy: InteractiveFlashcardCopy;
  response?: ReactNode;
  canPeekAnswer: boolean;
  answerRevealed: boolean;
  expectedAnswerText: string;
  busy: boolean;
  onToggleReveal: () => void;
  onMarkNeedReview: () => void;
}) {
  const backId = useId();
  return (
    <div className="training-flash-panel__recall">
      {response}
      {canPeekAnswer ? (
        <div className="training-flash-panel__reveal-bar">
          <button
            type="button"
            className="button button--ghost button--compact training-flash-panel__reveal-btn"
            data-flash-reveal="true"
            aria-expanded={answerRevealed}
            aria-controls={answerRevealed ? backId : undefined}
            disabled={busy}
            onClick={onToggleReveal}
          >
            {answerRevealed ? copy.hideAnswer : copy.showAnswer}
          </button>
        </div>
      ) : null}
      {canPeekAnswer && answerRevealed ? (
        <div
          id={backId}
          className="training-flash-panel__back"
          data-flash-revealed-back="true"
          aria-live="polite"
        >
          <span className="training-flash-panel__answer-label">{copy.referenceAnswer}</span>
          <p className="training-flash-panel__back-text">{expectedAnswerText}</p>
          <button
            type="button"
            className="button button--ghost button--compact training-flash-panel__mark-again"
            data-flash-mark-again="true"
            disabled={busy}
            onClick={onMarkNeedReview}
          >
            {copy.markNeedReview}
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function FlashcardFeedbackSection({
  copy,
  displayedLearnerAnswer,
  displayedExpectedAnswer,
  isRetryRequired,
  statusNote,
  recordedRating,
  busy,
  onRetry,
  onRateRecall,
}: {
  copy: InteractiveFlashcardCopy;
  displayedLearnerAnswer?: string;
  displayedExpectedAnswer?: string;
  isRetryRequired: boolean;
  statusNote?: string;
  recordedRating: FlashRecallRating | null;
  busy: boolean;
  onRetry: () => void;
  onRateRecall: (rating: FlashRecallRating) => void;
}) {
  const showLearnerAnswer =
    Boolean(displayedLearnerAnswer) &&
    !flashAnswersEquivalent(displayedLearnerAnswer, displayedExpectedAnswer);

  return (
    <section
      className="training-flash-panel__feedback"
      data-flash-feedback="true"
      data-flash-outcome={isRetryRequired ? "retry" : "ready"}
      aria-live="polite"
    >
      {showLearnerAnswer ? (
        <div className="training-flash-panel__answer-row" data-flash-learner-answer="true">
          <span className="training-flash-panel__answer-label">{copy.yourAnswer}</span>
          <span className="training-flash-panel__answer-value">{displayedLearnerAnswer}</span>
        </div>
      ) : null}
      {displayedExpectedAnswer ? (
        <div
          className="training-flash-panel__answer-row training-flash-panel__answer-row--expected"
          data-flash-expected-answer="true"
        >
          <span className="training-flash-panel__answer-label">{copy.referenceAnswer}</span>
          <span className="training-flash-panel__answer-value">{displayedExpectedAnswer}</span>
        </div>
      ) : null}
      {isRetryRequired ? (
        <div className="training-flash-panel__actions">
          {statusNote ? (
            <span className="training-flash-panel__rating-prompt" data-flash-status-note="true">
              {statusNote}
            </span>
          ) : null}
          <button
            type="button"
            className="button button--ghost button--compact"
            data-flash-retry="true"
            disabled={busy}
            onClick={onRetry}
          >
            {copy.retryCard}
          </button>
        </div>
      ) : (
        <div className="training-flash-panel__ratings" role="group" aria-label={copy.rateRecallPrompt}>
          <span className="training-flash-panel__rating-prompt">
            {recordedRating ? copy.ratingRecorded : copy.rateRecallPrompt}
          </span>
          <div className="training-flash-panel__rating-grid">
            {FSRS_RATINGS.map((rating, index) => (
              <button
                key={rating}
                type="button"
                aria-pressed={recordedRating === rating}
                className={`training-flash-panel__rating-btn${recordedRating === rating ? " is-selected" : ""}`}
                data-flash-rating={rating}
                disabled={busy}
                onClick={() => onRateRecall(rating)}
              >
                <kbd className="training-flash-panel__rating-key" aria-hidden="true">
                  {index + 1}
                </kbd>
                <span>{copy.ratings[rating]}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
