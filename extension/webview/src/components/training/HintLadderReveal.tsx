import type { ComposerLanguage } from "../../lib/types";
import { trainingWorkbenchTextCopy, type TrainingWorkbenchTextKey } from "../../lib/i18n/segments/trainingInlineText";

function hintText(language: ComposerLanguage, key: TrainingWorkbenchTextKey): string {
  return trainingWorkbenchTextCopy[language]?.[key] ?? trainingWorkbenchTextCopy["en-US"][key];
}

export function HintLadderReveal({
  hints,
  revealed,
  onReveal,
  language,
}: {
  hints: string[];
  revealed: number;
  onReveal?: (hintLevel: number) => void;
  language: ComposerLanguage;
}) {
  const total = hints.length;
  const allRevealed = revealed >= total;
  return (
    <div
      className="training-hint-reveal"
      role="group"
      aria-label={hintText(language, "hintLadderLabel")}
    >
      {revealed > 0 ? (
        <ul className="training-hint-reveal__list">
          {hints.slice(0, revealed).map((hint, index) => (
            <li key={`${index}-${hint}`}>
              <span className="training-hint-reveal__index">{index + 1}</span>
              {hint}
            </li>
          ))}
        </ul>
      ) : null}
      {!allRevealed ? (
        <button
          type="button"
          className="toolbar-button training-hint-reveal__button"
          onClick={() => {
            const next = Math.min(revealed + 1, total);
            onReveal?.(next);
          }}
        >
          {`${hintText(language, "hintProgressPrefix")} ${revealed + 1}/${total}`}
        </button>
      ) : null}
    </div>
  );
}
