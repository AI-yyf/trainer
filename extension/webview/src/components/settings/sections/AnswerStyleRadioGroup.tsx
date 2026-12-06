import { useRef, type KeyboardEvent } from "react";

import { nextRovingIndex } from "../../../lib/rovingFocus";

export interface AnswerStyleOption<T extends string> {
  value: T;
  label: string;
}

/**
 * Answer-style picker.
 *
 * The pills are radios, so exactly one of them is in the tab order and the
 * arrow keys move between them, selecting as they go. Every pill stays
 * reachable by Tab for a pointer-free learner who tabs through the sheet, but
 * only the checked one is a tab stop.
 */
export function AnswerStyleRadioGroup<T extends string>({
  label,
  hint,
  value,
  options,
  onSelect,
}: {
  label: string;
  hint: string;
  value: T;
  options: ReadonlyArray<AnswerStyleOption<T>>;
  onSelect: (value: T) => void;
}) {
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const checkedIndex = options.findIndex((option) => option.value === value);
  // A group whose value is not one of its options still needs a tab stop.
  const tabStopIndex = checkedIndex >= 0 ? checkedIndex : 0;

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const focusedIndex = optionRefs.current.findIndex((node) => node === document.activeElement);
    const next = nextRovingIndex(
      event.key,
      focusedIndex >= 0 ? focusedIndex : tabStopIndex,
      options.length,
      "horizontal",
    );
    if (next === null) {
      return;
    }
    const option = options[next];
    if (!option) {
      return;
    }
    event.preventDefault();
    onSelect(option.value);
    optionRefs.current[next]?.focus();
  };

  return (
    <div
      className="settings-answer-style"
      role="radiogroup"
      aria-label={label}
      data-settings-answer-style={value}
      onKeyDown={handleKeyDown}
    >
      <span className="eyebrow">{label}</span>
      <div className="settings-answer-style__options">
        {options.map((option, index) => (
          <button
            key={option.value}
            ref={(node) => {
              optionRefs.current[index] = node;
            }}
            type="button"
            role="radio"
            aria-checked={value === option.value}
            tabIndex={index === tabStopIndex ? 0 : -1}
            className={`toolbar-button settings-sheet__choice-pill settings-answer-style__option${
              value === option.value ? " is-active" : ""
            }`}
            onClick={() => onSelect(option.value)}
          >
            <span>{option.label}</span>
          </button>
        ))}
      </div>
      <p className="settings-sheet__note settings-sheet__note--compact">{hint}</p>
    </div>
  );
}
