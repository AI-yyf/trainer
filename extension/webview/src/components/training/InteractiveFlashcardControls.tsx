import type {
  FlashRecallRating,
  InteractiveFlashcardCopy,
  NormalizedFlashAnswerMode,
} from "./interactiveFlashcardCopy";

const FSRS_RATINGS: readonly FlashRecallRating[] = ["again", "hard", "good", "easy"];

function choiceLetter(index: number): string {
  return index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
}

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
        <p className="template-metadata training-flash-panel__hint">{copy.chooseOneHint}</p>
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
                {`${choiceLetter(index)}. ${choice}`}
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
        <p className="template-metadata training-flash-panel__hint">{copy.chooseMultipleHint}</p>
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
                {`${choiceLetter(index)}. ${choice}`}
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
        <p className="template-metadata training-flash-panel__hint">{copy.fillBlankHint}</p>
        {Array.from({ length: blankCount }, (_, index) => (
          <label key={index} className="training-flash-panel__blank-row">
            <span>{copy.blankLabel(index)}</span>
            <input
              type="text"
              className="training-flash-panel__blank-input"
              data-flash-blank-index={index}
              value={blankValues[index] ?? ""}
              placeholder={copy.blankPlaceholder}
              disabled={busy}
              onChange={(event) => onChangeBlank(index, event.target.value)}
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
        <p className="template-metadata training-flash-panel__hint">{copy.sortingHint}</p>
        <ol className="training-card-list training-flash-panel__sort-list" data-flash-sort-list="true">
          {ordered.map((choiceIdx, position) => (
            <li
              key={`${choiceIdx}-${choices[choiceIdx] ?? ""}`}
              className="training-flash-panel__sort-item"
              data-flash-sort-position={position}
            >
              <span className="training-flash-panel__sort-label">{`${position + 1}. ${choices[choiceIdx] ?? ""}`}</span>
              <span className="training-flash-panel__sort-controls">
                <button
                  type="button"
                  className="button button--ghost button--micro"
                  data-flash-sort-move="up"
                  disabled={busy || position === 0}
                  onClick={() => onMoveSort(position, -1)}
                >
                  {copy.moveUp}
                </button>
                <button
                  type="button"
                  className="button button--ghost button--micro"
                  data-flash-sort-move="down"
                  disabled={busy || position === choices.length - 1}
                  onClick={() => onMoveSort(position, 1)}
                >
                  {copy.moveDown}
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

export function FlashcardFeedbackSection({
  copy,
  displayedLearnerAnswer,
  displayedExpectedAnswer,
  isRetryRequired,
  recordedRating,
  busy,
  onRetry,
  onRateRecall,
}: {
  copy: InteractiveFlashcardCopy;
  displayedLearnerAnswer?: string;
  displayedExpectedAnswer?: string;
  isRetryRequired: boolean;
  recordedRating: FlashRecallRating | null;
  busy: boolean;
  onRetry: () => void;
  onRateRecall: (rating: FlashRecallRating) => void;
}) {
  return (
    <section
      className="training-flash-panel__feedback"
      data-flash-feedback="true"
      data-flash-outcome={isRetryRequired ? "retry" : "ready"}
      aria-live="polite"
    >
      {displayedLearnerAnswer ? (
        <p className="template-metadata training-flash-panel__answer-row" data-flash-learner-answer="true">
          {`${copy.yourAnswer}: ${displayedLearnerAnswer}`}
        </p>
      ) : null}
      {displayedExpectedAnswer ? (
        <p className="template-metadata training-flash-panel__answer-row" data-flash-expected-answer="true">
          {`${copy.referenceAnswer}: ${displayedExpectedAnswer}`}
        </p>
      ) : null}
      {isRetryRequired ? (
        <div className="training-flash-panel__actions">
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
          <p className="template-metadata training-flash-panel__rating-prompt">
            {recordedRating ? copy.ratingRecorded : copy.rateRecallPrompt}
          </p>
          <div className="training-flash-panel__rating-grid">
            {FSRS_RATINGS.map((rating) => (
              <button
                key={rating}
                type="button"
                aria-pressed={recordedRating === rating}
                className={`training-flash-panel__rating-btn${recordedRating === rating ? " is-selected" : ""}`}
                data-flash-rating={rating}
                disabled={busy}
                onClick={() => onRateRecall(rating)}
              >
                {copy.ratings[rating]}
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
